(function () {
  "use strict";

  const STORAGE_KEY = "doctolib_doctors";
  const RATINGS_KEY = "doctolib_ratings";
  const HOME_ADDR = "";

  // Selected filter tags (Sets). Empty = no filter on that dimension; otherwise doctor must match one of the selected values.
  let selectedSecteurs = new Set();
  let selectedCp = new Set();
  let selectedProf = new Set();

  // ── Pure data layer ───────────────────────────────────────────────────
  //
  // Everything the scraper knows about Doctolib's JSON APIs: no DOM, no
  // `chrome.*`, no network - just transforms, so it is unit-tested against
  // fixtures recorded from a real browsing session (see tests/).
  //
  // It deliberately lives in this file rather than in a second content script.
  // Two files would depend on Chrome injecting both from an up-to-date
  // manifest, and a stale manifest leaves the shared global silently undefined
  // ("DoctolibApi is not defined") with nothing else in the console to explain
  // it. A single self-contained file cannot fail that way.
  //
  // The search page renders only 20 doctors and hydrates their appointment
  // dates asynchronously, so the DOM is both incomplete and racy. The page's
  // own APIs are not:
  //
  //   POST /patient-health-search/api/v1/hcp/search?page=N
  //        -> { total, healthcareProviders: [...] }  (20 per page, all fields)
  //   GET  /search/availabilities.json?practice_ids=..&agenda_ids=..&visit_motive_id=..
  //        -> { availabilities: [{ date, slots: [iso] }], next_slot, reason }
  //
  // The hcp/search body needs the searched `place` (with a gpsPoint); the page
  // publishes it as `window.place` in an inline script, which an isolated
  // content script can read through the DOM even though it cannot read the global.

  const DoctolibApi = (function () {
    const ORIGIN = "https://www.doctolib.fr";
    const SEARCH_PATH = "/patient-health-search/api/v1/hcp/search";
    const AVAIL_PATH = "/search/availabilities.json";
    const PAGE_SIZE = 20;

    const DEFAULT_MAX_PAGES = 5;
    const MAX_MAX_PAGES = 25;

    const WEEKDAYS = [
      "dimanche", "lundi", "mardi", "mercredi", "jeudi", "vendredi", "samedi",
    ];
    const MONTHS = [
      "janvier", "février", "mars", "avril", "mai", "juin",
      "juillet", "août", "septembre", "octobre", "novembre", "décembre",
    ];

    // ── Page state ──

    /**
     * Read the object literal assigned to `window.<name>` out of raw HTML.
     * Scans with brace/quote awareness so nested objects (viewport, gpsPoint) survive.
     */
    function extractAssignedObject(text, name) {
      const re = new RegExp("window\\." + name + "\\s*=\\s*");
      const m = re.exec(text);
      if (!m) return null;

      const start = m.index + m[0].length;
      if (text.charAt(start) !== "{") return null;

      let depth = 0;
      let inString = false;
      let quote = "";
      let escaped = false;

      for (let i = start; i < text.length; i++) {
        const c = text.charAt(i);

        if (inString) {
          if (escaped) escaped = false;
          else if (c === "\\") escaped = true;
          else if (c === quote) inString = false;
          continue;
        }
        if (c === '"' || c === "'") {
          inString = true;
          quote = c;
          continue;
        }
        if (c === "{") {
          depth++;
        } else if (c === "}") {
          depth--;
          if (depth === 0) {
            try {
              return JSON.parse(text.slice(start, i + 1));
            } catch (e) {
              return null;
            }
          }
        }
      }
      return null;
    }

    /** Pull the search context (place + keyword) the page embedded in its HTML. */
    function extractPageState(html) {
      if (typeof html !== "string" || html.indexOf("window.place") === -1) return null;
      const place = extractAssignedObject(html, "place");
      const keyword = extractAssignedObject(html, "keyword");
      if (!place || !keyword) return null;
      return { place: place, keyword: keyword };
    }

    // ── Request building ──

    function buildSearchUrl(page) {
      return ORIGIN + SEARCH_PATH + "?page=" + encodeURIComponent(page);
    }

    function buildSearchBody(state) {
      return {
        keyword: state.keyword.slug,
        location: { place: state.place },
        filters: {},
      };
    }

    /**
     * Availability lookup. Every id is mandatory, and agenda_ids must be sent as a
     * real array. Measured against the live API:
     *
     *   agenda_ids=1,2,3        -> HTTP 400 "agenda_ids: must be an array"
     *   agenda_ids=1&agenda_ids=2 -> HTTP 200 but only agenda 1 is read, and the
     *                              answer is a bogus "Aucune disponibilité en ligne"
     *   agenda_ids[]=1&agenda_ids[]=2 -> correct
     *
     * Specialists with a single agenda (most kinés) hide the difference, which is
     * why the comma form looked fine until a 30-agenda imaging centre hit it.
     * Dropping agendas never fails loudly: it silently reports "no availability".
     */
    function buildAvailabilitiesUrl(opts) {
      const parts = [
        "telehealth=false",
        "limit=3",
        "start_date_time=" + encodeURIComponent(opts.startDateTime),
      ];
      if (opts.visitMotiveId != null) {
        parts.push("visit_motive_id=" + encodeURIComponent(opts.visitMotiveId));
      }
      (opts.agendaIds || []).forEach((id) => {
        parts.push("agenda_ids%5B%5D=" + encodeURIComponent(id));
      });
      parts.push("practice_ids=" + encodeURIComponent(opts.practiceId));
      return ORIGIN + AVAIL_PATH + "?" + parts.join("&");
    }

    // ── Formatting ──

    /** "2026-09-17T15:00:00.000+02:00" -> "jeudi 17 septembre 2026 15:00" */
    function formatSlot(iso) {
      const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(String(iso));
      if (!m) return null;
      const year = Number(m[1]);
      const month = Number(m[2]);
      const day = Number(m[3]);
      const hh = m[4];
      const mm = m[5];
      if (month < 1 || month > 12) return null;
      const weekday = WEEKDAYS[new Date(Date.UTC(year, month - 1, day)).getUTCDay()];
      return (
        weekday + " " + day + " " + MONTHS[month - 1] + " " + year + " " + hh + ":" + mm
      );
    }

    function pad2(n) {
      return String(Math.abs(n)).padStart(2, "0");
    }

    /**
     * "2026-09-17T10:02:07+02:00" - the local-time form `start_date_time` expects.
     * Built by hand rather than via toISOString(), which would emit UTC and shift
     * the "from now on" cutoff by the timezone offset.
     */
    function localIsoDateTime(date) {
      const offsetMinutes = -date.getTimezoneOffset();
      const sign = offsetMinutes >= 0 ? "+" : "-";
      return (
        date.getFullYear() + "-" + pad2(date.getMonth() + 1) + "-" + pad2(date.getDate()) +
        "T" + pad2(date.getHours()) + ":" + pad2(date.getMinutes()) + ":" + pad2(date.getSeconds()) +
        sign + pad2(Math.floor(Math.abs(offsetMinutes) / 60)) + ":" + pad2(Math.abs(offsetMinutes) % 60)
      );
    }

    /**
     * Turn an availabilities.json payload into the panel's `prochainRdv` string.
     * Never throws: anything unusable degrades to "null" (= unknown).
     */
    function nextRdvFromAvailability(json) {
      if (!json || typeof json !== "object") return "null";

      let best = null;
      const availabilities = Array.isArray(json.availabilities) ? json.availabilities : [];
      for (let i = 0; i < availabilities.length; i++) {
        const slots = availabilities[i] && availabilities[i].slots;
        if (!Array.isArray(slots)) continue;
        for (let j = 0; j < slots.length; j++) {
          if (best === null || String(slots[j]) < String(best)) best = slots[j];
        }
      }
      if (best !== null) {
        const formatted = formatSlot(best);
        return formatted === null ? "null" : formatted;
      }

      if (json.next_slot) {
        const next = formatSlot(json.next_slot);
        if (next !== null) {
          // Keep the leading day word, drop the time: "à partir du vendredi 16 octobre 2026"
          return "à partir du " + next.replace(/\s+\d{2}:\d{2}$/, "");
        }
      }

      if (json.total === 0 || json.reason) return "∞";
      return "null";
    }

    // ── Provider -> doctor ──

    function civility(gender) {
      if (gender === "male") return "M.";
      if (gender === "female") return "Mme";
      return "";
    }

    function secteurLabel(regulationSector) {
      if (regulationSector === "contracted") return "Conventionné";
      if (regulationSector === "non_contracted") return "Secteur 3 (non-conventionné)";
      return "";
    }

    function providerToDoctor(provider, scrapedDate) {
      const location = provider.location || {};
      const speciality = provider.speciality || {};
      const references = provider.references || {};
      const motive = provider.matchedVisitMotive || {};
      const booking = provider.onlineBooking || {};

      const nom = [civility(provider.gender), provider.firstName, provider.name]
        .filter(Boolean)
        .join(" ")
        .trim();

      return {
        nom: nom,
        href: provider.link ? ORIGIN + provider.link : "",
        profession: speciality.name || "",
        adresse: location.address || "",
        codePostal: location.zipcode || "",
        secteur: secteurLabel(provider.regulationSector),
        prochainRdv: "null",
        scrapedDate: scrapedDate,
        // ids needed to ask for the appointment dates
        practiceId: references.practiceId != null ? references.practiceId : null,
        visitMotiveId: motive.visitMotiveId != null ? motive.visitMotiveId : null,
        agendaIds: Array.isArray(booking.agendaIds) ? booking.agendaIds.slice() : [],
      };
    }

    // ── Misc ──

    function sanitizeMaxPages(value) {
      const n = typeof value === "string" ? parseInt(value, 10) : value;
      // Only a genuinely absent value falls back to the default; a number the user
      // did provide gets clamped, so 0 means "1 page" rather than "surprise me".
      if (typeof n !== "number" || !isFinite(n)) return DEFAULT_MAX_PAGES;
      return Math.max(1, Math.min(MAX_MAX_PAGES, Math.floor(n)));
    }

    /** Same contract as before: a fresh scrape replaces a doctor but keeps its tarifs. */
    function mergeDoctors(existing, fresh) {
      const map = new Map();
      (existing || []).forEach((d) => map.set(d.href, d));
      (fresh || []).forEach((d) => {
        const prev = map.get(d.href);
        if (prev) {
          if (prev.tarifMin != null && d.tarifMin == null) d.tarifMin = prev.tarifMin;
          if (prev.tarifMax != null && d.tarifMax == null) d.tarifMax = prev.tarifMax;
        }
        map.set(d.href, d);
      });
      return Array.from(map.values());
    }

    return {
      ORIGIN: ORIGIN,
      PAGE_SIZE: PAGE_SIZE,
      DEFAULT_MAX_PAGES: DEFAULT_MAX_PAGES,
      MAX_MAX_PAGES: MAX_MAX_PAGES,

      extractPageState: extractPageState,
      buildSearchUrl: buildSearchUrl,
      buildSearchBody: buildSearchBody,
      buildAvailabilitiesUrl: buildAvailabilitiesUrl,
      nextRdvFromAvailability: nextRdvFromAvailability,
      formatSlot: formatSlot,
      localIsoDateTime: localIsoDateTime,
      civility: civility,
      secteurLabel: secteurLabel,
      providerToDoctor: providerToDoctor,
      sanitizeMaxPages: sanitizeMaxPages,
      mergeDoctors: mergeDoctors,
    };
  })();

  function logScrapeStatus(topic, ok, details) {
    const level = ok ? "log" : "warn";
    const prefix = ok ? "[OK]" : "[FAIL]";
    console[level](
      `[DoctolibScraper] ${prefix} ${topic}${details ? " - " + details : ""}`
    );
  }

  // Verbose tracing meant to be read while iterating on the extension.
  // Flip to false to quieten the console once things behave.
  const DEBUG_VERBOSE = true;

  function logDebug(...args) {
    if (DEBUG_VERBOSE) console.log("[DoctolibScraper][debug]", ...args);
  }

  // ── Collection via Doctolib's own JSON APIs ───────────────────────────
  //
  // The search page only ever renders 20 cards and hydrates their appointment
  // dates asynchronously, so scraping the DOM is both incomplete (20 of up to
  // several hundred results) and racy (dates land after the scroll stops).
  // These are the endpoints the page itself calls; the pure request/response
  // transforms live in the DoctolibApi block above.

  const AVAIL_CONCURRENCY = 4;
  const AVAIL_PAUSE_MS = 120;

  // The page publishes `window.place` in an inline script. Content scripts run
  // in an isolated world and cannot read that global, but they can read the
  // script's text through the DOM.
  function readPageStateHtml() {
    const scripts = document.querySelectorAll("script:not([src])");
    for (const s of scripts) {
      const text = s.textContent || "";
      if (text.includes("window.place")) return text;
    }
    return "";
  }

  async function fetchJson(url, options) {
    logDebug("->", (options && options.method) || "GET", url);
    const res = await fetch(
      url,
      Object.assign({ credentials: "same-origin" }, options)
    );
    if (!res.ok) {
      // The response body carries the reason ("agenda_ids: must be an array");
      // dropping it is what made a 400 look like an unexplained failure.
      const body = await res.text().catch(() => "");
      throw new Error(
        `HTTP ${res.status} ${url}${body ? " -> " + body.slice(0, 200) : ""}`
      );
    }
    logDebug("<-", res.status, url.slice(0, 120));
    return res.json();
  }

  // Walk the search API for up to `maxPages` pages (20 doctors each).
  async function fetchProviders(maxPages, onProgress) {
    const stateHtml = readPageStateHtml();
    const state = DoctolibApi.extractPageState(stateHtml);
    if (!state) {
      logScrapeStatus(
        "Search API page state",
        false,
        stateHtml
          ? "script inline trouvé mais window.place/window.keyword illisible"
          : "aucun script inline contenant window.place (page de recherche ?)"
      );
      logDebug("URL de la page:", window.location.href);
      logDebug("scripts inline examinés:", document.querySelectorAll("script:not([src])").length);
      return null;
    }
    logDebug(
      "état de page: keyword =",
      state.keyword.slug,
      "| place =",
      state.place.slug,
      "| gps =",
      JSON.stringify(state.place.gpsPoint)
    );

    const body = JSON.stringify(DoctolibApi.buildSearchBody(state));
    const scrapedDate = new Date().toISOString().slice(0, 10);
    const doctors = [];
    let total = null;

    for (let page = 0; page < maxPages; page++) {
      const payload = await fetchJson(DoctolibApi.buildSearchUrl(page), {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json",
        },
        body,
      });

      total = payload.total;
      const providers = payload.healthcareProviders || [];
      providers.forEach((p) =>
        doctors.push(DoctolibApi.providerToDoctor(p, scrapedDate))
      );
      logDebug(
        `page ${page}: ${providers.length} résultat(s), total=${total}, cumul=${doctors.length}`
      );
      if (onProgress) onProgress(doctors.length, total);

      if (providers.length === 0) {
        logDebug(`page ${page} vide, arrêt`);
        break;
      }
      if (total != null && doctors.length >= total) {
        logDebug("tous les résultats sont récupérés, arrêt");
        break;
      }
    }

    logScrapeStatus(
      "Search API",
      true,
      `${doctors.length}/${total} médecin(s) sur ${maxPages} page(s)`
    );
    return doctors;
  }

  // Ask availabilities.json for each doctor's next slot, with bounded concurrency.
  async function fillAvailabilities(doctors, onProgress) {
    const startDateTime = DoctolibApi.localIsoDateTime(new Date());
    let cursor = 0;
    let done = 0;
    let failures = 0;

    logDebug(
      `recherche des disponibilités pour ${doctors.length} médecin(s), à partir de ${startDateTime}`
    );

    async function worker() {
      while (cursor < doctors.length) {
        const doctor = doctors[cursor++];

        if (doctor.practiceId == null) {
          logDebug(`dispo ${doctor.nom}: pas de practiceId, ignoré`);
          doctor.prochainRdv = "null";
        } else {
          try {
            const payload = await fetchJson(
              DoctolibApi.buildAvailabilitiesUrl({
                practiceId: doctor.practiceId,
                agendaIds: doctor.agendaIds,
                visitMotiveId: doctor.visitMotiveId,
                startDateTime,
              })
            );
            doctor.prochainRdv = DoctolibApi.nextRdvFromAvailability(payload);
            logDebug(
              `dispo ${doctor.nom}: motive=${doctor.visitMotiveId} ` +
                `${doctor.agendaIds.length} agenda(s) -> ${doctor.prochainRdv}`
            );
          } catch (err) {
            failures++;
            logScrapeStatus(
              `Dispo ${doctor.nom} (motive=${doctor.visitMotiveId}, ` +
                `${doctor.agendaIds.length} agenda(s))`,
              false,
              String(err)
            );
            doctor.prochainRdv = "null";
          }
        }

        done++;
        if (onProgress) onProgress(done, doctors.length);
        if (AVAIL_PAUSE_MS) await sleep(AVAIL_PAUSE_MS);
      }
    }

    const workers = Math.min(AVAIL_CONCURRENCY, Math.max(1, doctors.length));
    await Promise.all(Array.from({ length: workers }, worker));

    const dated = doctors.filter(
      (d) => d.prochainRdv !== "null" && d.prochainRdv !== "∞"
    ).length;
    const none = doctors.filter((d) => d.prochainRdv === "∞").length;
    logScrapeStatus(
      "Disponibilités",
      failures === 0,
      `${dated} avec date, ${none} sans dispo, ${failures} échec(s)`
    );
  }

  // Full flow: list the doctors, then their dates, then persist.
  // onProgress(phase, done, total) with phase in {"list", "avail"}.
  async function collectDoctors(maxPages, onProgress) {
    const report = (phase) => (done, total) => {
      if (onProgress) onProgress(phase, done, total);
    };

    const fresh = await fetchProviders(maxPages, report("list"));
    if (!fresh) return false;

    await fillAvailabilities(fresh, report("avail"));

    const existing = await loadDoctors();
    allDoctors = DoctolibApi.mergeDoctors(existing, fresh);
    await saveDoctors(allDoctors);
    populateFilters();
    renderTable(sortDoctors(getFilteredDoctors()));
    return true;
  }

  // ── Date sorting ──────────────────────────────────────────────────────

  const FRENCH_MONTHS = {
    janvier: 0, février: 1, mars: 2, avril: 3, mai: 4, juin: 5,
    juillet: 6, août: 7, septembre: 8, octobre: 9, novembre: 10, décembre: 11,
  };

  function rdvToTimestamp(rdv) {
    if (!rdv || rdv === "null") return Infinity + 1;
    if (rdv === "∞") return Infinity;

    const m = rdv.match(/(\d{1,2})\s+([\wéû]+)\s+(\d{4})/);
    if (m) {
      const day = parseInt(m[1], 10);
      const month = FRENCH_MONTHS[m[2].toLowerCase()];
      const year = parseInt(m[3], 10);
      if (month !== undefined) return new Date(year, month, day).getTime();
    }

    const m2 = rdv.match(/(\d{1,2})\s+([\wéû]+)/);
    if (m2) {
      const day = parseInt(m2[1], 10);
      const month = FRENCH_MONTHS[m2[2].toLowerCase()];
      if (month !== undefined) {
        const now = new Date();
        let year = now.getFullYear();
        const candidate = new Date(year, month, day);
        if (candidate < new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1)) {
          year++;
        }
        return new Date(year, month, day).getTime();
      }
    }

    return Infinity;
  }

  // Proximity to Paris 75011: 11 first, then 12, 10, 3, 4, 20, then other arrondissements
  const PARIS_11_PROXIMITY = [
    "75011", "75012", "75010", "75003", "75004", "75020",
    "75005", "75002", "75019", "75013", "75018", "75009", "75008", "75001",
    "75017", "75016", "75116", "75006", "75014", "75007", "75015",
  ];

  function secteurSortKey(s) {
    if (!s) return 5;
    const low = s.toLowerCase();
    if (low.includes("secteur 1") && low.includes("optam")) return 1;
    if (low.includes("secteur 1")) return 0;
    if (low.includes("secteur 2") && low.includes("optam")) return 3;
    if (low.includes("secteur 2")) return 2;
    if (low.includes("secteur 3")) return 4;
    return 5;
  }

  function cpProximityRank(cp) {
    if (!cp) return 999;
    const idx = PARIS_11_PROXIMITY.indexOf(cp);
    return idx >= 0 ? idx : 999;
  }

  function getRatingScore(d) {
    const r = ratingsCache[d.nom.toLowerCase().trim()];
    if (!r || r.score == null) return -1;
    const n = parseFloat(String(r.score).replace(",", "."));
    return Number.isNaN(n) ? -1 : n;
  }

  function sortDoctors(doctors) {
    const dir = sortDir;
    const col = sortColumn;
    return doctors.slice().sort((a, b) => {
      let cmp = 0;
      if (col === "nom") {
        cmp = (a.nom || "").localeCompare(b.nom || "");
      } else if (col === "prochainRdv") {
        const ta = rdvToTimestamp(a.prochainRdv);
        const tb = rdvToTimestamp(b.prochainRdv);
        if (ta !== tb) {
          if (Number.isFinite(ta) && !Number.isFinite(tb)) cmp = -1;
          else if (!Number.isFinite(ta) && Number.isFinite(tb)) cmp = 1;
          else if (!Number.isFinite(ta) && !Number.isFinite(tb)) {
            if (a.prochainRdv === "∞" && b.prochainRdv === "null") cmp = -1;
            else if (a.prochainRdv === "null" && b.prochainRdv === "∞") cmp = 1;
          } else cmp = ta - tb;
        }
      } else if (col === "tarifs") {
        const va = a.tarifMin != null ? a.tarifMin : Infinity;
        const vb = b.tarifMin != null ? b.tarifMin : Infinity;
        cmp = va - vb;
      } else if (col === "secteur") {
        cmp = secteurSortKey(a.secteur) - secteurSortKey(b.secteur);
      } else if (col === "adresse") {
        cmp = cpProximityRank(a.codePostal) - cpProximityRank(b.codePostal);
      } else if (col === "profession") {
        cmp = (a.profession || "").localeCompare(b.profession || "");
        if (cmp === 0) cmp = getRatingScore(b) - getRatingScore(a);
      }
      return dir * (cmp < 0 ? -1 : cmp > 0 ? 1 : 0);
    });
  }

  // ── Chrome Storage ────────────────────────────────────────────────────

  function saveDoctors(doctors) {
    logDebug(`storage: écriture de ${doctors.length} médecin(s)`);
    return chrome.storage.local.set({ [STORAGE_KEY]: doctors });
  }

  function loadDoctors() {
    return new Promise((resolve) => {
      chrome.storage.local.get([STORAGE_KEY], (result) => {
        const raw = result[STORAGE_KEY] || [];
        const today = new Date().toISOString().slice(0, 10);
        const kept = raw.filter((d) => d.scrapedDate === today);
        // Doctors scraped on an earlier day are dropped here. If the panel looks
        // empty while storage is not, this is why.
        logDebug(
          `storage: ${kept.length} médecin(s) du jour sur ${raw.length} stocké(s)` +
            (raw.length !== kept.length ? " (les autres datent d'un jour précédent)" : "")
        );
        resolve(kept);
      });
    });
  }

  function clearDoctors() {
    return chrome.storage.local.remove(STORAGE_KEY);
  }

  function loadRatings() {
    return new Promise((resolve) => {
      chrome.storage.local.get([RATINGS_KEY], (result) => {
        resolve(result[RATINGS_KEY] || {});
      });
    });
  }

  // ── Toast ──────────────────────────────────────────────────────────────

  function showToast(msg) {
    let container = document.getElementById("dtlb-toast-container");
    if (!container) {
      container = document.createElement("div");
      container.id = "dtlb-toast-container";
      Object.assign(container.style, {
        position: "fixed",
        bottom: "20px",
        left: "20px",
        zIndex: "999999",
        display: "flex",
        flexDirection: "column",
        gap: "8px",
        pointerEvents: "none",
      });
      document.body.appendChild(container);
    }
    const toast = document.createElement("div");
    Object.assign(toast.style, {
      background: "#313244",
      color: "#cdd6f4",
      padding: "10px 16px",
      borderRadius: "6px",
      fontSize: "13px",
      fontFamily: "-apple-system, BlinkMacSystemFont, sans-serif",
      boxShadow: "0 4px 12px rgba(0,0,0,0.4)",
      borderLeft: "3px solid #89b4fa",
      opacity: "0",
      transition: "opacity 0.3s ease",
      maxWidth: "360px",
      wordBreak: "break-word",
    });
    toast.textContent = msg;
    container.appendChild(toast);
    requestAnimationFrame(() => { toast.style.opacity = "1"; });
    setTimeout(() => {
      toast.style.opacity = "0";
      setTimeout(() => toast.remove(), 300);
    }, 4000);
  }

  // ── Tarif scraping (individual doctor page) ───────────────────────────

  // The profile page exposes stable `data-test` hooks for its fee rows. The old
  // `.dl-profile-fee-tag` class no longer exists anywhere on the page.
  const FEE_PRICE_SELECTOR = '[data-test="profiles-details-fees-price"]';
  const FEE_NAME_SELECTOR = '[data-test="profiles-details-fees-name"]';

  function scrapeTarifs() {
    const priceRows = document.querySelectorAll(FEE_PRICE_SELECTOR);
    if (priceRows.length === 0) {
      logScrapeStatus("Tarifs", false, `aucun "${FEE_PRICE_SELECTOR}" sur cette page`);
      return null;
    }

    const nameRows = document.querySelectorAll(FEE_NAME_SELECTOR);
    const prices = [];

    priceRows.forEach((row, idx) => {
      const label = nameRows[idx] ? nameRows[idx].textContent.trim() : `ligne ${idx + 1}`;
      const text = row.textContent.trim();
      const found = text.match(/\d+[.,]?\d*/g) || [];
      found.forEach((m) => prices.push(parseFloat(m.replace(",", "."))));
      logDebug(`tarif ligne ${idx + 1}: "${label}" = "${text}" -> [${found.join(", ")}]`);
    });

    if (prices.length === 0) {
      logScrapeStatus("Tarifs", false, `${priceRows.length} ligne(s) mais aucun nombre extrait`);
      return null;
    }

    const min = Math.min(...prices);
    const max = Math.max(...prices);
    logScrapeStatus("Tarifs", true, `${priceRows.length} ligne(s) -> ${min}-${max} EUR`);
    return { min, max };
  }

  function currentPathMatchesHref(href) {
    if (!href) return false;
    try {
      const storedPath = new URL(href).pathname;
      return window.location.pathname === storedPath;
    } catch {
      return false;
    }
  }

  async function tryScrapeTarifs() {
    logDebug("page profil détectée:", window.location.pathname);
    const tarifs = scrapeTarifs();
    if (!tarifs) {
      logScrapeStatus("Tarifs scrape", false, "aucun tarif extrait de cette page");
      return;
    }

    const doctors = await loadDoctors();
    let matched = false;

    doctors.forEach((d) => {
      if (currentPathMatchesHref(d.href)) {
        d.tarifMin = tarifs.min;
        d.tarifMax = tarifs.max;
        matched = true;
        logDebug(`tarif rattaché à "${d.nom}" (${d.href})`);
      }
    });

    if (matched) {
      await saveDoctors(doctors);
      logScrapeStatus("Tarifs", true, `${tarifs.min}-${tarifs.max} EUR enregistrés`);
      showToast(
        "Tarifs trouvés : " + tarifs.min + " € – " + tarifs.max + " €"
      );
    } else {
      // Most often: the doctor was never collected, so there is nothing to attach to.
      logScrapeStatus(
        "Tarifs",
        false,
        `aucun des ${doctors.length} médecin(s) en storage ne correspond à ${window.location.pathname}`
      );
    }
  }

  function sleep(ms) {
    return new Promise((r) => setTimeout(r, ms));
  }

  // ── Panel UI ──────────────────────────────────────────────────────────

  let panelEl = null;
  let allDoctors = [];
  let ratingsCache = {};
  let sortColumn = "prochainRdv";
  let sortDir = 1;
  let collectionRunning = false;

  const MAX_PAGES_KEY = "doctolib_max_pages";

  function loadMaxPages() {
    return new Promise((resolve) => {
      chrome.storage.local.get([MAX_PAGES_KEY], (result) => {
        resolve(DoctolibApi.sanitizeMaxPages(result[MAX_PAGES_KEY]));
      });
    });
  }

  function setCollectionBusy(busy) {
    ["dtlb-scroll", "dtlb-maxiscroll"].forEach((id) => {
      const btn = document.getElementById(id);
      if (btn) btn.disabled = busy;
    });
  }

  function setCountText(text) {
    const el = document.getElementById("dtlb-count");
    if (el) el.textContent = text;
  }

  function showProgress(phase, done, total) {
    const label = phase === "list" ? "Liste" : "Disponibilités";
    setCountText(`${label}… ${done}${total ? " / " + total : ""}`);
  }

  async function runCollection(maxPages) {
    if (collectionRunning) return;
    collectionRunning = true;
    setCollectionBusy(true);
    try {
      const pages = maxPages != null ? maxPages : await loadMaxPages();
      await collectDoctors(pages, showProgress);
    } catch (err) {
      logScrapeStatus("Collecte", false, String(err));
      showToast("Erreur de collecte : " + err.message);
    } finally {
      collectionRunning = false;
      setCollectionBusy(false);
      setCountText(getFilteredDoctors().length + " médecin(s)");
    }
  }

  function createPanel() {
    if (panelEl) panelEl.remove();

    panelEl = document.createElement("div");
    panelEl.id = "dtlb-panel";
    panelEl.innerHTML = `
      <div id="dtlb-resize-handle"></div>
      <div id="dtlb-header">
        <div id="dtlb-header-start">
          <span id="dtlb-title">Doctolib Scanner</span>
          <div id="dtlb-buttons">
            <div class="dtlb-actions-wrap">
              <div class="dtlb-split-group">
                <button type="button" id="dtlb-scroll" class="dtlb-main-btn" title="Récupérer les médecins de cette page et leurs dates de rendez-vous">
                  <svg class="dtlb-icon-eye" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 12s4-7 10-7 10 7 10 7-4 7-10 7-10-7-10-7z"/><circle cx="12" cy="12" r="3.25"/></svg>
                </button>
                <button type="button" id="dtlb-menu-toggle" title="Autres actions" aria-expanded="false" aria-haspopup="true" aria-controls="dtlb-dropdown">
                  <svg class="dtlb-icon-chevron" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.25" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg>
                </button>
              </div>
              <div id="dtlb-dropdown" role="menu">
                <button type="button" id="dtlb-maxiscroll" role="menuitem" title="Clic : récupérer autant de pages que le réglage. Clic droit : tout récupérer.">
                  <svg class="dtlb-icon-five-eyes" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 22 22" fill="none" stroke="currentColor" stroke-width="1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><g transform="translate(0.35,1.15)"><path d="M0 3.2s0.9-2.25 2.75-2.25 2.75 2.25 2.75 2.25-0.9 2.25-2.75 2.25-2.75-2.25-2.75-2.25z"/><circle cx="2.75" cy="3.2" r="0.82" fill="currentColor" stroke="none"/></g><g transform="translate(14.15,1.15)"><path d="M0 3.2s0.9-2.25 2.75-2.25 2.75 2.25 2.75 2.25-0.9 2.25-2.75 2.25-2.75-2.25-2.75-2.25z"/><circle cx="2.75" cy="3.2" r="0.82" fill="currentColor" stroke="none"/></g><g transform="translate(7.25,7.75)"><path d="M0 3.2s0.9-2.25 2.75-2.25 2.75 2.25 2.75 2.25-0.9 2.25-2.75 2.25-2.75-2.25-2.75-2.25z"/><circle cx="2.75" cy="3.2" r="0.82" fill="currentColor" stroke="none"/></g><g transform="translate(0.35,14.35)"><path d="M0 3.2s0.9-2.25 2.75-2.25 2.75 2.25 2.75 2.25-0.9 2.25-2.75 2.25-2.75-2.25-2.75-2.25z"/><circle cx="2.75" cy="3.2" r="0.82" fill="currentColor" stroke="none"/></g><g transform="translate(14.15,14.35)"><path d="M0 3.2s0.9-2.25 2.75-2.25 2.75 2.25 2.75 2.25-0.9 2.25-2.75 2.25-2.75-2.25-2.75-2.25z"/><circle cx="2.75" cy="3.2" r="0.82" fill="currentColor" stroke="none"/></g></svg>
                </button>
                <button type="button" id="dtlb-clear" role="menuitem" title="Effacer le storage">&#x1f5d1;</button>
                <button type="button" id="dtlb-export" role="menuitem" title="Exporter CSV">&#x2913;</button>
                <button type="button" id="dtlb-eye" role="menuitem" title="Ouvrir Google + Doctolib par lots pour récupérer notes et tarifs">
                  <svg class="dtlb-icon-google" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" aria-hidden="true"><path fill="#4285F4" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"/><path fill="#34A853" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"/><path fill="#FBBC05" d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z"/><path fill="#EA4335" d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z"/></svg>
                </button>
              </div>
            </div>
          </div>
        </div>
        <button type="button" id="dtlb-close" title="Fermer">&times;</button>
      </div>
      <div id="dtlb-filters">
        <div class="dtlb-filter-row">
          <span class="dtlb-filter-label">Secteurs</span>
          <div id="dtlb-filter-secteur" class="dtlb-tag-list"></div>
        </div>
        <div class="dtlb-filter-row">
          <span class="dtlb-filter-label">Codes postaux</span>
          <div id="dtlb-filter-cp" class="dtlb-tag-list"></div>
        </div>
        <div class="dtlb-filter-row">
          <span class="dtlb-filter-label">Professions</span>
          <div id="dtlb-filter-prof" class="dtlb-tag-list"></div>
        </div>
      </div>
      <div id="dtlb-table-wrap">
        <table id="dtlb-table">
          <thead>
            <tr>
              <th class="dtlb-th-sort" data-column="nom">Nom</th>
              <th class="dtlb-th-sort" data-column="prochainRdv">Prochain RDV</th>
              <th class="dtlb-th-sort" data-column="tarifs">Tarifs</th>
              <th class="dtlb-th-sort" data-column="secteur">Secteur</th>
              <th class="dtlb-th-sort" data-column="adresse">Adresse</th>
              <th class="dtlb-th-sort" data-column="profession">Profession</th>
            </tr>
          </thead>
          <tbody id="dtlb-tbody"></tbody>
        </table>
      </div>
      <div id="dtlb-count"></div>
    `;
    document.body.appendChild(panelEl);

    // ── Button handlers ──

    document.getElementById("dtlb-close").addEventListener("click", () => {
      panelEl.classList.add("dtlb-hidden");
    });

    document.getElementById("dtlb-scroll").addEventListener("click", () => {
      // "This page": the 20 doctors of the current result page, dates included.
      runCollection(1);
    });

    document
      .getElementById("dtlb-clear")
      .addEventListener("click", async () => {
        await clearDoctors();
        allDoctors = [];
        populateFilters();
        renderTable([]);
      });

    document.getElementById("dtlb-export").addEventListener("click", () => {
      exportCSV(sortDoctors(getFilteredDoctors()));
    });

    document.getElementById("dtlb-eye").addEventListener("click", async () => {
      const doctors = sortDoctors(getFilteredDoctors());
      if (doctors.length === 0) return;
      const btn = document.getElementById("dtlb-eye");
      if (btn) btn.disabled = true;
      try {
        const res = await chrome.runtime.sendMessage({
          action: "openDoctoBatch",
          doctors,
        });
        if (res && res.ok) {
          allDoctors = await loadDoctors();
          populateFilters();
          renderTable(sortDoctors(getFilteredDoctors()));
        }
      } finally {
        if (btn) btn.disabled = false;
      }
    });

    (function initMoreMenu() {
      const toggle = document.getElementById("dtlb-menu-toggle");
      const dropdown = document.getElementById("dtlb-dropdown");
      let menuOpen = false;
      function setMenuOpen(v) {
        menuOpen = v;
        if (dropdown) dropdown.classList.toggle("dtlb-dropdown-open", v);
        if (toggle) toggle.setAttribute("aria-expanded", v ? "true" : "false");
      }
      if (toggle && dropdown) {
        toggle.addEventListener("click", (e) => {
          e.stopPropagation();
          setMenuOpen(!menuOpen);
        });
        dropdown.addEventListener("click", () => setMenuOpen(false));
        document.addEventListener("click", (e) => {
          if (!menuOpen) return;
          if (toggle.contains(e.target) || dropdown.contains(e.target)) return;
          setMenuOpen(false);
        });
        document.addEventListener("keydown", (e) => {
          if (e.key === "Escape" && menuOpen) setMenuOpen(false);
        });
      }
    })();

    (function initCollectManyHandler() {
      const btn = document.getElementById("dtlb-maxiscroll");
      // Click: the configured page cap. Right-click: everything the search has.
      btn.addEventListener("click", () => runCollection(null));
      btn.addEventListener("contextmenu", (e) => {
        e.preventDefault();
        runCollection(DoctolibApi.MAX_MAX_PAGES);
      });
    })();

    document.querySelectorAll("#dtlb-table .dtlb-th-sort").forEach((th) => {
      th.addEventListener("click", () => {
        const col = th.dataset.column;
        if (sortColumn === col) sortDir *= -1;
        else {
          sortColumn = col;
          sortDir = 1;
        }
        updateSortHeaders();
        renderTable(sortDoctors(getFilteredDoctors()));
      });
    });

    // ── Resize handle ──

    initResize();
  }

  function updateSortHeaders() {
    document.querySelectorAll("#dtlb-table .dtlb-th-sort").forEach((th) => {
      th.classList.remove("dtlb-sort-asc", "dtlb-sort-desc");
      if (th.dataset.column === sortColumn) {
        th.classList.add(sortDir === 1 ? "dtlb-sort-asc" : "dtlb-sort-desc");
      }
    });
  }

  // ── Resizable panel ───────────────────────────────────────────────────

  function initResize() {
    const handle = document.getElementById("dtlb-resize-handle");
    let startX, startW;

    handle.addEventListener("mousedown", (e) => {
      e.preventDefault();
      startX = e.clientX;
      startW = panelEl.offsetWidth;
      document.addEventListener("mousemove", onMouseMove);
      document.addEventListener("mouseup", onMouseUp);
      document.body.style.cursor = "col-resize";
      document.body.style.userSelect = "none";
    });

    function onMouseMove(e) {
      const delta = startX - e.clientX;
      const newW = Math.max(320, Math.min(startW + delta, window.innerWidth - 100));
      panelEl.style.width = newW + "px";
    }

    function onMouseUp() {
      document.removeEventListener("mousemove", onMouseMove);
      document.removeEventListener("mouseup", onMouseUp);
      document.body.style.cursor = "";
      document.body.style.userSelect = "";
    }
  }

  // ── Filters ───────────────────────────────────────────────────────────

  function uniqueValues(key) {
    return [...new Set(allDoctors.map((d) => d[key]).filter(Boolean))].sort();
  }

  function formatSecteurLabel(s) {
    if (!s) return s;
    return s.replace(/\bConventionné\s+secteur\b/gi, "Secteur");
  }

  function formatCpLabel(cp) {
    if (!cp) return cp;
    const m = cp.match(/^75\d(\d{2})$/);
    if (!m) return cp;
    const n = parseInt(m[1], 10);
    if (n === 1) return "1er";
    return n + "eme";
  }

  function populateFilters() {
    const secteurs = uniqueValues("secteur");
    const cps = uniqueValues("codePostal");
    const profs = uniqueValues("profession");

    // New values get selected by default
    secteurs.forEach((v) => selectedSecteurs.add(v));
    cps.forEach((v) => selectedCp.add(v));
    profs.forEach((v) => selectedProf.add(v));

    fillTagList("dtlb-filter-secteur", secteurs, selectedSecteurs, formatSecteurLabel, (v, selected) => {
      if (selected) selectedSecteurs.add(v);
      else selectedSecteurs.delete(v);
      renderTable(sortDoctors(getFilteredDoctors()));
    });
    fillTagList("dtlb-filter-cp", cps, selectedCp, formatCpLabel, (v, selected) => {
      if (selected) selectedCp.add(v);
      else selectedCp.delete(v);
      renderTable(sortDoctors(getFilteredDoctors()));
    });
    fillTagList("dtlb-filter-prof", profs, selectedProf, (v) => v, (v, selected) => {
      if (selected) selectedProf.add(v);
      else selectedProf.delete(v);
      renderTable(sortDoctors(getFilteredDoctors()));
    });
  }

  function fillTagList(containerId, values, selectedSet, displayFn, onToggle) {
    const container = document.getElementById(containerId);
    container.innerHTML = "";
    values.forEach((v) => {
      const tag = document.createElement("span");
      tag.className = "dtlb-tag " + (selectedSet.has(v) ? "dtlb-tag-selected" : "dtlb-tag-deselected");
      tag.dataset.value = v;
      tag.textContent = displayFn ? displayFn(v) : v;
      tag.addEventListener("click", () => {
        const selected = !selectedSet.has(v);
        if (selected) selectedSet.add(v);
        else selectedSet.delete(v);
        tag.className = "dtlb-tag " + (selected ? "dtlb-tag-selected" : "dtlb-tag-deselected");
        onToggle(v, selected);
      });
      tag.addEventListener("contextmenu", (e) => {
        e.preventDefault();
        selectedSet.clear();
        selectedSet.add(v);
        container.querySelectorAll(".dtlb-tag").forEach((t) => {
          t.classList.toggle("dtlb-tag-selected", t.dataset.value === v);
          t.classList.toggle("dtlb-tag-deselected", t.dataset.value !== v);
        });
        onToggle(v, true);
      });
      container.appendChild(tag);
    });
  }

  function getFilteredDoctors() {
    return allDoctors.filter((d) => {
      if (selectedSecteurs.size > 0 && !selectedSecteurs.has(d.secteur)) return false;
      if (selectedCp.size > 0 && !selectedCp.has(d.codePostal)) return false;
      if (selectedProf.size > 0 && !selectedProf.has(d.profession)) return false;
      return true;
    });
  }

  // ── Table rendering ───────────────────────────────────────────────────
  // Column order: Nom, Prochain RDV, Secteur, Code Postal, Adresse, Profession

  function secteurClass(s) {
    const low = s.toLowerCase();
    if (low.includes("secteur 1") && low.includes("optam")) return "dtlb-sect-1-optam";
    if (low.includes("secteur 1")) return "dtlb-sect-1";
    if (low.includes("secteur 2") && low.includes("optam")) return "dtlb-sect-2-optam";
    if (low.includes("secteur 2")) return "dtlb-sect-2";
    if (low.includes("secteur 3")) return "dtlb-sect-3";
    return "";
  }

  function googleNoteClass(scoreStr) {
    const n = parseFloat(String(scoreStr).replace(",", "."));
    if (Number.isNaN(n)) return "dtlb-note-none";
    if (n >= 4.5) return "dtlb-note-high";
    if (n >= 4) return "dtlb-note-good";
    if (n >= 3.5) return "dtlb-note-mid";
    if (n >= 3) return "dtlb-note-low";
    return "dtlb-note-poor";
  }

  function renderTable(doctors) {
    updateSortHeaders();
    const tbody = document.getElementById("dtlb-tbody");
    tbody.innerHTML = "";

    doctors.forEach((d) => {
      const tr = document.createElement("tr");

      // Nom (link, max 45 chars + ellipsis)
      const tdNom = document.createElement("td");
      const a = document.createElement("a");
      a.href = d.href;
      a.target = "_blank";
      a.rel = "noopener";
      const displayNom = (d.nom && d.nom.length > 45) ? d.nom.slice(0, 45) + "…" : (d.nom || "");
      a.textContent = displayNom;
      if (d.nom && d.nom.length > 45) a.title = d.nom;
      tdNom.appendChild(a);
      tr.appendChild(tdNom);

      // Prochain RDV (click cycles green/red; opens href + Google in background)
      const tdRdv = document.createElement("td");
      tdRdv.textContent = d.prochainRdv;
      tdRdv.classList.add("dtlb-rdv-cell");
      if (d.prochainRdv === "∞") tdRdv.classList.add("dtlb-rdv-cell-infinity");
      if (d.prochainRdv === "null") tdRdv.classList.add("dtlb-rdv-cell-null");
      tdRdv.addEventListener("click", (e) => {
        e.stopPropagation();
        if (tdRdv.classList.contains("dtlb-rdv-green")) {
          tdRdv.classList.remove("dtlb-rdv-green");
          tdRdv.classList.add("dtlb-rdv-red");
        } else if (tdRdv.classList.contains("dtlb-rdv-red")) {
          tdRdv.classList.remove("dtlb-rdv-red");
        } else {
          tdRdv.classList.add("dtlb-rdv-green");
        }
        if (d.href || d.nom) {
          chrome.runtime.sendMessage({
            action: "openDoctorInfoTabs",
            href: d.href,
            nom: d.nom,
          });
        }
      });
      tr.appendChild(tdRdv);

      // Tarifs (two lines to save horizontal space)
      const tdTarif = document.createElement("td");
      tdTarif.classList.add("dtlb-tarif-cell");
      if (d.tarifMin != null && d.tarifMax != null) {
        const line1 = document.createElement("span");
        line1.className = "dtlb-tarif-line";
        line1.textContent = d.tarifMin + " €";
        tdTarif.appendChild(line1);
        if (d.tarifMin !== d.tarifMax) {
          tdTarif.appendChild(document.createElement("br"));
          const line2 = document.createElement("span");
          line2.className = "dtlb-tarif-line";
          line2.textContent = d.tarifMax + " €";
          tdTarif.appendChild(line2);
        }
      }
      tr.appendChild(tdTarif);

      // Secteur (border color only; display "Conventionné secteur" as "Secteur")
      const tdSect = document.createElement("td");
      tdSect.textContent = formatSecteurLabel(d.secteur);
      tdSect.classList.add("dtlb-sect-cell");
      const sc = secteurClass(d.secteur);
      if (sc) tdSect.classList.add(sc);
      tr.appendChild(tdSect);

      // Adresse + code postal (click opens Google Maps bike directions)
      const tdAddr = document.createElement("td");
      tdAddr.classList.add("dtlb-addr-cell");
      tdAddr.textContent = d.codePostal
        ? d.adresse + ", " + d.codePostal
        : d.adresse;
      if (d.codePostal === "75011") tdAddr.classList.add("dtlb-cp-highlight");
      tdAddr.addEventListener("click", () => {
        const fullAddr = d.adresse + ", " + d.codePostal;
        const dest = encodeURIComponent(fullAddr);
        const origin = HOME_ADDR
          ? encodeURIComponent(HOME_ADDR)
          : "";
        let url = "https://www.google.com/maps/dir/?api=1&travelmode=bicycling&destination=" + dest;
        if (origin) url += "&origin=" + origin;
        window.open(url, "_blank");
      });
      tr.appendChild(tdAddr);

      // Profession (click opens Google search + shows rating)
      const tdProf = document.createElement("td");
      tdProf.classList.add("dtlb-prof-cell");
      const ratingKey = d.nom.toLowerCase().trim();
      const cached = ratingsCache[ratingKey];
      if (cached) {
        const noteClass = googleNoteClass(cached.score);
        tdProf.innerHTML =
          escapeHtml(d.profession) +
          '<span class="dtlb-rating ' + escapeHtml(noteClass) + '">' +
          escapeHtml(cached.score) +
          " (" +
          escapeHtml(cached.count) +
          ")</span>";
      } else {
        tdProf.textContent = d.profession;
      }
      tdProf.addEventListener("click", () => {
        chrome.runtime.sendMessage({
          action: "openGoogleRatingSearch",
          nom: d.nom,
        });
      });
      tr.appendChild(tdProf);

      tbody.appendChild(tr);
    });

    document.getElementById("dtlb-count").textContent =
      doctors.length + " médecin(s)";
  }

  function textCell(text) {
    const td = document.createElement("td");
    td.textContent = text || "";
    return td;
  }

  function escapeHtml(s) {
    const d = document.createElement("div");
    d.textContent = s || "";
    return d.innerHTML;
  }

  // ── CSV Export ─────────────────────────────────────────────────────────

  function exportCSV(doctors) {
    const headers = [
      "Nom",
      "Lien",
      "Prochain RDV",
      "Tarif Min",
      "Tarif Max",
      "Secteur",
      "Code Postal",
      "Adresse",
      "Profession",
      "Note Google",
      "Avis Google",
    ];
    const rows = doctors.map((d) => {
      const rk = d.nom.toLowerCase().trim();
      const r = ratingsCache[rk];
      return [
        d.nom,
        d.href,
        d.prochainRdv,
        d.tarifMin != null ? d.tarifMin : "",
        d.tarifMax != null ? d.tarifMax : "",
        d.secteur,
        d.codePostal,
        d.adresse,
        d.profession,
        r ? r.score : "",
        r ? r.count : "",
      ];
    });

    const csvContent = [headers, ...rows]
      .map((row) =>
        row
          .map((cell) => '"' + String(cell).replace(/"/g, '""') + '"')
          .join(",")
      )
      .join("\n");

    const blob = new Blob(["\uFEFF" + csvContent], {
      type: "text/csv;charset=utf-8;",
    });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = "doctolib_medecins.csv";
    anchor.click();
    URL.revokeObjectURL(url);
  }

  // ── Listen for rating updates from Google pages ───────────────────────

  function listenForStorageUpdates() {
    chrome.storage.onChanged.addListener((changes) => {
      if (changes[RATINGS_KEY]) {
        ratingsCache = changes[RATINGS_KEY].newValue || {};
        renderTable(sortDoctors(getFilteredDoctors()));
      }
      if (changes[STORAGE_KEY]) {
        allDoctors = changes[STORAGE_KEY].newValue || [];
        populateFilters();
        renderTable(sortDoctors(getFilteredDoctors()));
      }
    });
  }

  // ── Toggle button (non-search pages) ────────────────────────────────

  function createToggleButton() {
    const btn = document.createElement("button");
    btn.id = "dtlb-toggle";
    btn.textContent = "DS";
    btn.title = "Ouvrir Doctolib Scraper";
    btn.addEventListener("click", async () => {
      if (!panelEl) {
        await initPanel();
      }
      panelEl.classList.remove("dtlb-hidden");
    });
    document.body.appendChild(btn);
  }

  // ── Init ───────────────────────────────────────────────────────────────

  async function initPanel() {
    createPanel();

    ratingsCache = await loadRatings();

    // Paint what is already stored, then refresh the current result page in the
    // background. Fetching many pages stays an explicit click.
    allDoctors = await loadDoctors();
    populateFilters();
    renderTable(sortDoctors(getFilteredDoctors()));
    listenForStorageUpdates();

    runCollection(1);
  }

  async function init() {
    logDebug("init sur", window.location.href);

    const params = new URLSearchParams(window.location.search);
    if (params.get("dtlb_fetch") === "1") {
      logDebug("mode dtlb_fetch=1 (page profil pour récupérer les tarifs)");
      await tryScrapeTarifs();
      chrome.runtime.sendMessage({ action: "doctolibTabDone" });
      return;
    }

    const prefs = await new Promise((r) =>
      chrome.storage.local.get(["doctolib_panel_enabled"], r)
    );
    const panelEnabled = prefs.doctolib_panel_enabled !== false;

    // What the panel needs is the search context, not a particular URL shape:
    // the page publishes window.place on every result page. Matching on
    // "search?" in the URL was a proxy that assumed one URL layout.
    const hasSearchContext =
      DoctolibApi.extractPageState(readPageStateHtml()) !== null;

    logDebug(
      `panel: activé=${panelEnabled}, contexte de recherche=${hasSearchContext}`
    );

    if (panelEnabled && hasSearchContext) {
      await initPanel();
    } else {
      logDebug(
        hasSearchContext
          ? "panel désactivé dans le popup -> bouton DS uniquement"
          : "pas de contexte de recherche ici -> bouton DS uniquement"
      );
      createToggleButton();
    }

    tryScrapeTarifs();
  }

  // Unit tests load this file in Node, where there is no extension runtime.
  if (typeof module !== "undefined" && module.exports) {
    module.exports = {
      api: DoctolibApi,
      fetchProviders: fetchProviders,
      fillAvailabilities: fillAvailabilities,
    };
  }

  // Boot only inside a real extension page, so the file stays loadable as a
  // plain script (tests, tooling) without side effects.
  if (typeof chrome !== "undefined" && chrome.runtime && chrome.runtime.id) {
    logScrapeStatus(
      "Content script chargé",
      true,
      "v" + chrome.runtime.getManifest().version
    );
    // Surface any boot failure in the console instead of leaving an unhandled
    // rejection that is invisible unless the user opens the right tab.
    const boot = () => {
      init().catch((err) => {
        logScrapeStatus("Init", false, (err && err.stack) || String(err));
      });
    };
    if (document.readyState === "loading") {
      document.addEventListener("DOMContentLoaded", boot);
    } else {
      boot();
    }
  }
})();
