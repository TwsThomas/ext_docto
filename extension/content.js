(function () {
  "use strict";

  const STORAGE_KEY = "doctolib_doctors";
  const RATINGS_KEY = "doctolib_ratings";
  const HOME_ADDR = "";

  // Selected filter tags (Sets). Empty = no filter on that dimension; otherwise doctor must match one of the selected values.
  let selectedSecteurs = new Set();
  let selectedCp = new Set();
  let selectedProf = new Set();

  // ── Scraping ──────────────────────────────────────────────────────────

  function scrapeDoctors() {
    const cards = document.querySelectorAll(".dl-card");
    const doctors = [];

    cards.forEach((card) => {
      const h2 = card.querySelector("h2.dl-text-primary-110");
      if (!h2) return;

      const linkEl = h2.closest("a");
      const nom = h2.textContent.trim();
      const href = linkEl ? linkEl.getAttribute("href") : "";

      const profP = h2.closest(".flex.flex-col")?.querySelector("p");
      const profession = profP ? profP.textContent.trim() : "";

      const locIcon = card.querySelector(
        '[data-icon-name="regular/location-dot"]'
      );
      const addrContainer = locIcon
        ?.closest(".gap-8")
        ?.querySelector(".flex.flex-wrap.gap-x-4");
      const addrPs = addrContainer
        ? addrContainer.querySelectorAll("p")
        : [];
      const addrParts = Array.from(addrPs).map((p) => p.textContent.trim());

      let adresse = "";
      let codePostal = "";
      addrParts.forEach((part) => {
        const m = part.match(/^(\d{5})\s+/);
        if (m) {
          codePostal = m[1];
        } else {
          adresse = adresse ? adresse + ", " + part : part;
        }
      });

      const euroIcon = card.querySelector(
        '[data-icon-name="regular/euro-sign"]'
      );
      const secteurContainer = euroIcon
        ?.closest(".gap-8")
        ?.querySelector(".flex.flex-wrap.gap-x-4");
      const secteurPs = secteurContainer
        ? secteurContainer.querySelectorAll("p")
        : [];
      const secteur =
        Array.from(secteurPs)
          .map((p) => p.textContent.trim())
          .join(" ") || "";

      const prochainRdv = parseNextRdv(card);

      doctors.push({
        nom,
        href: href ? "https://www.doctolib.fr" + href : "",
        profession,
        adresse,
        codePostal,
        secteur,
        prochainRdv,
        scrapedDate: new Date().toISOString().slice(0, 10),
      });
    });

    return doctors;
  }

  function parseNextRdv(card) {
    const container = card.querySelector(
      '[data-test-id="availabilities-container"]'
    );
    if (!container) return "null";

    const containerText = container.textContent || "";
    if (
      containerText.includes("Aucune disponibilité en ligne") ||
      containerText.includes("patients déjà suivis")
    ) {
      return "∞";
    }

    const strongEl = container.querySelector("strong");
    if (strongEl) return strongEl.textContent.trim();

    const slotBtn = container.querySelector(
      '[data-test-id="slot-button"]'
    );
    if (slotBtn) {
      const slotTime = slotBtn.textContent.trim();
      const slotId = slotBtn.getAttribute("id") || "";
      const parts = slotId.split("-");
      const colIdx = parts[1];
      const practiceId = parts[3];
      const dateHeader = container.querySelector(
        `#date-${colIdx}-${practiceId}`
      );
      if (dateHeader) {
        const spans = dateHeader.querySelectorAll("span");
        const dateParts = Array.from(spans).map((s) =>
          s.textContent.trim()
        );
        return dateParts.join(" ") + " " + slotTime;
      }
      return slotTime;
    }

    return "null";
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

  function sortDoctorsByRdv(doctors) {
    return doctors.slice().sort((a, b) => {
      const ta = rdvToTimestamp(a.prochainRdv);
      const tb = rdvToTimestamp(b.prochainRdv);
      if (ta === tb) return 0;
      if (Number.isFinite(ta) && !Number.isFinite(tb)) return -1;
      if (!Number.isFinite(ta) && Number.isFinite(tb)) return 1;
      if (!Number.isFinite(ta) && !Number.isFinite(tb)) {
        if (a.prochainRdv === "∞" && b.prochainRdv === "null") return -1;
        if (a.prochainRdv === "null" && b.prochainRdv === "∞") return 1;
        return 0;
      }
      return ta - tb;
    });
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
    return chrome.storage.local.set({ [STORAGE_KEY]: doctors });
  }

  function loadDoctors() {
    return new Promise((resolve) => {
      chrome.storage.local.get([STORAGE_KEY], (result) => {
        const raw = result[STORAGE_KEY] || [];
        const today = new Date().toISOString().slice(0, 10);
        resolve(raw.filter((d) => d.scrapedDate === today));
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

  function mergeDoctors(existing, fresh) {
    const map = new Map();
    existing.forEach((d) => map.set(d.href, d));
    fresh.forEach((d) => {
      const prev = map.get(d.href);
      if (prev) {
        if (prev.tarifMin != null && d.tarifMin == null) d.tarifMin = prev.tarifMin;
        if (prev.tarifMax != null && d.tarifMax == null) d.tarifMax = prev.tarifMax;
      }
      map.set(d.href, d);
    });
    return Array.from(map.values());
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

  function scrapeTarifs() {
    const feeTags = document.querySelectorAll(".dl-profile-fee-tag");
    if (feeTags.length === 0) return null;

    const prices = [];
    feeTags.forEach((tag) => {
      const matches = tag.textContent.match(/[\d]+[.,]?\d*/g);
      if (matches) {
        matches.forEach((m) => {
          prices.push(parseFloat(m.replace(",", ".")));
        });
      }
    });

    if (prices.length === 0) return null;
    return {
      min: Math.min(...prices),
      max: Math.max(...prices),
    };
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
    const tarifs = scrapeTarifs();
    if (!tarifs) return;

    const doctors = await loadDoctors();
    let matched = false;

    doctors.forEach((d) => {
      if (currentPathMatchesHref(d.href)) {
        d.tarifMin = tarifs.min;
        d.tarifMax = tarifs.max;
        matched = true;
      }
    });

    if (matched) {
      await saveDoctors(doctors);
      showToast(
        "Tarifs trouvés : " + tarifs.min + " € – " + tarifs.max + " €"
      );
    }
  }

  // ── Auto-scroll ───────────────────────────────────────────────────────

  async function runMaxiScrollPageFlow() {
    await autoScroll();
    const fresh = scrapeDoctors();
    const existing = await loadDoctors();
    const merged = mergeDoctors(existing, fresh);
    await saveDoctors(merged);
    chrome.runtime.sendMessage({ action: "maxiScrollTabDone" });
  }

  async function autoScroll() {
    const btn = document.getElementById("dtlb-scroll");
    if (btn) btn.disabled = true;

    const distance = 600;
    const delay = 400;
    let lastHeight = document.body.scrollHeight;
    let unchanged = 0;

    while (unchanged < 5) {
      window.scrollBy(0, distance);
      await sleep(delay);
      const newHeight = document.body.scrollHeight;
      if (newHeight === lastHeight) {
        unchanged++;
      } else {
        unchanged = 0;
        lastHeight = newHeight;
      }
    }

    window.scrollTo(0, 0);
    if (btn) btn.disabled = false;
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
                <button type="button" id="dtlb-scroll" class="dtlb-main-btn" title="Scroller la page et mettre à jour les données">
                  <svg class="dtlb-icon-eye" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 12s4-7 10-7 10 7 10 7-4 7-10 7-10-7-10-7z"/><circle cx="12" cy="12" r="3.25"/></svg>
                </button>
                <button type="button" id="dtlb-menu-toggle" title="Autres actions" aria-expanded="false" aria-haspopup="true" aria-controls="dtlb-dropdown">
                  <svg class="dtlb-icon-chevron" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.25" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg>
                </button>
              </div>
              <div id="dtlb-dropdown" role="menu">
                <button type="button" id="dtlb-maxiscroll" role="menuitem" title="Clic : 5 pages. Clic droit : 10 pages. Scroll + scrape puis fermer.">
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

    document
      .getElementById("dtlb-scroll")
      .addEventListener("click", async () => {
        await autoScroll();
        const fresh = scrapeDoctors();
        const existing = await loadDoctors();
        allDoctors = mergeDoctors(existing, fresh);
        await saveDoctors(allDoctors);
        populateFilters();
        renderTable(sortDoctors(getFilteredDoctors()));
      });

    const refreshBtn = document.getElementById("dtlb-refresh");
    if (refreshBtn) {
      refreshBtn.addEventListener("click", async () => {
        const fresh = scrapeDoctors();
        const existing = await loadDoctors();
        allDoctors = mergeDoctors(existing, fresh);
        await saveDoctors(allDoctors);
        populateFilters();
        renderTable(sortDoctors(getFilteredDoctors()));
      });
    }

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

    (function addMaxiScrollHandlers() {
      const btn = document.getElementById("dtlb-maxiscroll");
      function buildUrls(pageCount) {
        const u = new URL(window.location.href);
        u.searchParams.delete("page");
        u.searchParams.delete("dtlb_autoscroll");
        const urls = [];
        for (let p = 1; p <= 1 + pageCount; p++) {
          u.searchParams.set("page", String(p));
          u.searchParams.set("dtlb_autoscroll", "1");
          urls.push(u.toString());
        }
        return urls;
      }
      async function runMaxiScroll(pageCount) {
        btn.disabled = true;
        try {
          await chrome.runtime.sendMessage({
            action: "maxiScroll",
            urls: buildUrls(pageCount),
          });
        } finally {
          btn.disabled = false;
        }
      }
      btn.addEventListener("click", () => runMaxiScroll(5));
      btn.addEventListener("contextmenu", (e) => {
        e.preventDefault();
        runMaxiScroll(10);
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

    const fresh = scrapeDoctors();
    const existing = await loadDoctors();
    allDoctors = mergeDoctors(existing, fresh);
    await saveDoctors(allDoctors);

    populateFilters();
    renderTable(sortDoctors(getFilteredDoctors()));
    listenForStorageUpdates();
  }

  async function init() {
    const params = new URLSearchParams(window.location.search);
    if (params.get("dtlb_autoscroll") === "1") {
      await runMaxiScrollPageFlow();
      return;
    }
    if (params.get("dtlb_fetch") === "1") {
      await tryScrapeTarifs();
      chrome.runtime.sendMessage({ action: "doctolibTabDone" });
      return;
    }

    const isSearchPage = window.location.href.includes("search?");
    const prefs = await new Promise((r) =>
      chrome.storage.local.get(["doctolib_panel_enabled"], r)
    );
    const panelEnabled = prefs.doctolib_panel_enabled !== false;

    if (panelEnabled && isSearchPage) {
      await initPanel();
    } else {
      createToggleButton();
    }

    tryScrapeTarifs();
  }

  chrome.runtime.onMessage.addListener((msg) => {
    if (msg.action === "refreshPanel") {
      (async () => {
        allDoctors = await loadDoctors();
        populateFilters();
        renderTable(sortDoctors(getFilteredDoctors()));
      })();
    }
  });

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
