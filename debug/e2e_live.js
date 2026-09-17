"use strict";
/**
 * End-to-end test against production Doctolib, using the REAL extension module.
 *
 * Loads content.js's data layer from disk, fetches the live search page, extracts the
 * page state, walks the search API, then resolves every doctor's next slot -
 * exactly the pipeline the content script runs.
 *
 * Usage: node debug/e2e_live.js [maxPages]
 */
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.join(__dirname, "..");
// content.js exports its pure data layer when required outside an extension runtime.
const Api = require(path.join(ROOT, "extension/content.js")).api;

const MAX_PAGES = Math.max(1, parseInt(process.argv[2] || "2", 10));
const SEARCH_URL =
  process.argv[3] ||
  "https://www.doctolib.fr/search?keyword=masseur-kinesitherapeute-osteopathe&location=75011-paris";

// Browser headers, taken from the recorded session: Cloudflare (error 1010)
// rejects anything that does not look like a real browser.
const har = JSON.parse(fs.readFileSync(path.join(ROOT, "data/Docto_nav/www.doctolib.fr.har"), "utf8"));
const sample = har.log.entries.find((e) => e.request.url.includes("hcp/search"));
const SKIP = new Set([":authority", ":method", ":path", ":scheme", "accept-encoding", "content-length", "host", "connection", "content-type"]);
const BROWSER_HEADERS = {};
for (const h of sample.request.headers) {
  if (!h.name.startsWith(":") && !SKIP.has(h.name.toLowerCase())) BROWSER_HEADERS[h.name] = h.value;
}

async function fetchJson(url, options) {
  const res = await fetch(url, Object.assign({ headers: BROWSER_HEADERS }, options));
  if (!res.ok) throw new Error(`HTTP ${res.status} ${url}`);
  return res.json();
}

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

(async () => {
  console.log(`\n=== 1. Fetching live search page ===`);
  const pageRes = await fetch(SEARCH_URL, { headers: BROWSER_HEADERS });
  const html = await pageRes.text();
  console.log(`  HTTP ${pageRes.status}, ${html.length} bytes`);

  const state = Api.extractPageState(html);
  if (!state) throw new Error("extractPageState returned null on the LIVE page");
  console.log(`  place: ${state.place.slug} (${state.place.zipcodes.join(",")}) gps=${JSON.stringify(state.place.gpsPoint)}`);
  console.log(`  keyword: ${state.keyword.slug}`);

  console.log(`\n=== 2. Walking the search API (${MAX_PAGES} page(s)) ===`);
  const scrapedDate = new Date().toISOString().slice(0, 10);
  const doctors = [];
  let total = null;
  const body = JSON.stringify(Api.buildSearchBody(state));

  for (let page = 0; page < MAX_PAGES; page++) {
    const payload = await fetchJson(Api.buildSearchUrl(page), {
      method: "POST",
      headers: { ...BROWSER_HEADERS, "content-type": "application/json" },
      body,
    });
    total = payload.total;
    const providers = payload.healthcareProviders || [];
    providers.forEach((p) => doctors.push(Api.providerToDoctor(p, scrapedDate)));
    console.log(`  page ${page}: +${providers.length} (running total ${doctors.length}/${total})`);
    if (providers.length === 0 || doctors.length >= total) break;
  }

  console.log(`\n=== 3. Resolving availability for ${doctors.length} doctors ===`);
  const startDateTime = Api.localIsoDateTime(new Date());
  let cursor = 0, done = 0, failed = 0;
  async function worker() {
    while (cursor < doctors.length) {
      const d = doctors[cursor++];
      try {
        const payload = await fetchJson(
          Api.buildAvailabilitiesUrl({
            practiceId: d.practiceId, agendaIds: d.agendaIds,
            visitMotiveId: d.visitMotiveId, startDateTime,
          })
        );
        d.prochainRdv = Api.nextRdvFromAvailability(payload);
      } catch (err) {
        failed++;
        d.prochainRdv = "null";
      }
      done++;
      if (done % 10 === 0) process.stdout.write(`  ${done}/${doctors.length}\r`);
      await sleep(120);
    }
  }
  await Promise.all([worker(), worker(), worker(), worker()]);
  console.log(`  done: ${done} (${failed} failed)`);

  console.log(`\n=== 4. Result sample ===`);
  const dated = doctors.filter((d) => d.prochainRdv !== "null" && d.prochainRdv !== "∞");
  console.log(`  ${dated.length}/${doctors.length} have a bookable date, ${doctors.filter(d=>d.prochainRdv==="∞").length} none, ${doctors.filter(d=>d.prochainRdv==="null").length} unknown\n`);
  doctors.slice(0, 12).forEach((d) => {
    console.log(`  ${d.nom.padEnd(30).slice(0, 30)} | ${d.codePostal} | ${d.secteur.padEnd(26).slice(0,26)} | ${d.prochainRdv}`);
  });

  console.log(`\n=== 5. Cross-check against the recorded DOM baseline (page 0) ===`);
  const baseline = JSON.parse(fs.readFileSync(path.join(ROOT, "tests/fixtures/search_response.json"), "utf8")).healthcareProviders;
  const expected = baseline.map((p) => Api.providerToDoctor(p, scrapedDate).nom);
  const actual = doctors.slice(0, expected.length).map((d) => d.nom);
  const same = JSON.stringify(expected) === JSON.stringify(actual);
  console.log(`  recorded (${expected.length}): ${expected.slice(0, 3).join(", ")} ...`);
  console.log(`  live     (${actual.length}): ${actual.slice(0, 3).join(", ")} ...`);
  console.log(`  ${same ? "MATCH - ordering is stable between recorded and live" : "DIFFERS - results are re-ranked live, which is expected"}`);

  console.log(`\n=== 6. Sanity: no doctor left with a missing core field ===`);
  const broken = doctors.filter((d) => !d.nom || !d.href || !d.profession || !d.codePostal || !d.adresse);
  console.log(`  ${broken.length === 0 ? "OK - all " + doctors.length + " complete" : "BROKEN: " + JSON.stringify(broken.slice(0,3), null, 1)}`);
})().catch((err) => {
  console.error("\nE2E FAILED:", err);
  process.exit(1);
});
