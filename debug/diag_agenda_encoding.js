"use strict";
/**
 * Determine the encoding the availability API accepts for agenda_ids, using the
 * FULL agenda list of a provider (a partial list silently returns "no availability").
 */
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.join(__dirname, "..");
const Api = require(path.join(ROOT, "extension/content.js")).api;

const SEARCH_URL = "https://www.doctolib.fr/search?keyword=radiologue&location=75011-paris";

const har = JSON.parse(fs.readFileSync(path.join(ROOT, "data/Docto_nav/www.doctolib.fr.har"), "utf8"));
const sample = har.log.entries.find((e) => e.request.url.includes("hcp/search"));
const SKIP = new Set([":authority", ":method", ":path", ":scheme", "accept-encoding",
  "content-length", "host", "connection", "content-type"]);
const H = {};
for (const h of sample.request.headers) {
  if (!h.name.startsWith(":") && !SKIP.has(h.name.toLowerCase())) H[h.name] = h.value;
}

const ORIGIN = "https://www.doctolib.fr";
const PATH_AVAIL = "/search/availabilities.json";

function base(now) {
  return PATH_AVAIL + "?telehealth=false&limit=3&start_date_time=" + encodeURIComponent(now);
}

async function call(url) {
  const res = await fetch(ORIGIN + url, { headers: H });
  const text = await res.text();
  if (!res.ok) return `HTTP ${res.status} ${text.slice(0, 90)}`;
  const j = JSON.parse(text);
  const slots = (j.availabilities || []).flatMap((a) => a.slots || []);
  return `HTTP ${res.status} total=${j.total} next=${j.next_slot} reason=${JSON.stringify(j.reason)} slots=${slots.length ? slots.slice(0, 2) : "[]"}`;
}

(async () => {
  const html = await (await fetch(SEARCH_URL, { headers: H })).text();
  const state = Api.extractPageState(html);
  const search = await (await fetch(Api.buildSearchUrl(0), {
    method: "POST",
    headers: { ...H, "content-type": "application/json" },
    body: JSON.stringify(Api.buildSearchBody(state)),
  })).json();

  const now = Api.localIsoDateTime(new Date());

  for (const target of ["Centre Radiologie 104", "IMFM", "AL AHMAR"]) {
    const p = search.healthcareProviders.find((x) =>
      `${x.firstName || ""} ${x.name}`.includes(target));
    if (!p) { console.log(`\n${target}: not found on page 0`); continue; }

    const d = Api.providerToDoctor(p, "2026-09-17");
    const ags = d.agendaIds;
    console.log(`\n=== ${d.nom} | motive=${d.visitMotiveId} | practice=${d.practiceId} | ${ags.length} agenda(s) ===`);

    const q = (extra) => base(now) + `&visit_motive_id=${d.visitMotiveId}` + extra + `&practice_ids=${d.practiceId}`;

    const variants = {
      "comma-joined (CURRENT CODE)": q("&agenda_ids=" + ags.join(",")),
      "repeated params            ": q(ags.map((a) => "&agenda_ids=" + a).join("")),
      "bracket form               ": q(ags.map((a) => "&agenda_ids%5B%5D=" + a).join("")),
      "first agenda only          ": q("&agenda_ids=" + ags[0]),
    };
    for (const [label, url] of Object.entries(variants)) {
      console.log(`  ${label} -> ${await call(url)}`);
      await new Promise((r) => setTimeout(r, 150));
    }
  }
})().catch((e) => { console.error("FAILED:", e); process.exit(1); });
