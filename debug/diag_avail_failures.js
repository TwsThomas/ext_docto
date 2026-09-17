"use strict";
/**
 * Why do availability lookups fail on some searches?
 * Prints the constructed URL and the raw response for each provider.
 *
 * Usage: node debug/diag_avail_failures.js [searchUrl]
 */
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.join(__dirname, "..");
const Api = require(path.join(ROOT, "extension/content.js")).api;

const SEARCH_URL =
  process.argv[2] ||
  "https://www.doctolib.fr/search?keyword=radiologue&location=75011-paris";

const har = JSON.parse(fs.readFileSync(path.join(ROOT, "data/Docto_nav/www.doctolib.fr.har"), "utf8"));
const sample = har.log.entries.find((e) => e.request.url.includes("hcp/search"));
const SKIP = new Set([":authority", ":method", ":path", ":scheme", "accept-encoding",
  "content-length", "host", "connection", "content-type"]);
const BROWSER_HEADERS = {};
for (const h of sample.request.headers) {
  if (!h.name.startsWith(":") && !SKIP.has(h.name.toLowerCase())) BROWSER_HEADERS[h.name] = h.value;
}

(async () => {
  const html = await (await fetch(SEARCH_URL, { headers: BROWSER_HEADERS })).text();
  const state = Api.extractPageState(html);
  if (!state) throw new Error("no page state");
  console.log("keyword:", state.keyword.slug, "| place:", state.place.slug);

  const search = await (await fetch(Api.buildSearchUrl(0), {
    method: "POST",
    headers: { ...BROWSER_HEADERS, "content-type": "application/json" },
    body: JSON.stringify(Api.buildSearchBody(state)),
  })).json();

  const startDateTime = Api.localIsoDateTime(new Date());
  console.log("start_date_time:", startDateTime, "\n");

  let ok = 0, ko = 0;
  for (const p of search.healthcareProviders.slice(0, 8)) {
    const d = Api.providerToDoctor(p, "2026-09-17");
    const url = Api.buildAvailabilitiesUrl({
      practiceId: d.practiceId, agendaIds: d.agendaIds,
      visitMotiveId: d.visitMotiveId, startDateTime,
    });
    let line;
    try {
      const res = await fetch(url, { headers: BROWSER_HEADERS });
      const text = await res.text();
      if (res.ok) {
        const j = JSON.parse(text);
        line = `HTTP ${res.status} total=${j.total} next=${j.next_slot} reason=${j.reason}`;
        ok++;
      } else {
        line = `HTTP ${res.status} BODY=${text.slice(0, 160)}`;
        ko++;
      }
    } catch (err) {
      line = `THREW ${err.message}`;
      ko++;
    }
    console.log(`${d.nom.slice(0, 34).padEnd(34)} | motive=${String(d.visitMotiveId).padEnd(9)} agendas=[${d.agendaIds}] practice=${d.practiceId}`);
    console.log(`   ${line}`);
    await new Promise((r) => setTimeout(r, 150));
  }
  console.log(`\nok=${ok} ko=${ko}`);
})().catch((e) => { console.error("FAILED:", e); process.exit(1); });
