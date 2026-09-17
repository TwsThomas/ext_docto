"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const FIX = path.join(__dirname, "fixtures");
const load = (f) => JSON.parse(fs.readFileSync(path.join(FIX, f), "utf8"));
const loadText = (f) => fs.readFileSync(path.join(FIX, f), "utf8");

// content.js holds the whole extension: the pure data layer plus the DOM/chrome
// code, which only boots when a real extension runtime is present. Requiring it
// in Node therefore just hands back the pure API.
const Api = require("../extension/content.js").api;

const PAGE_STATE_HTML = loadText("page_state.html");
const SEARCH_REQUEST = load("search_request.json");
const PROVIDER = load("provider.json");

// ─────────────────────────────────────────────────────────────────────────────
test("extractPageState reads window.place / window.keyword from inline script", () => {
  const state = Api.extractPageState(PAGE_STATE_HTML);
  assert.ok(state, "should extract page state");
  assert.equal(state.place.slug, "75011-paris");
  assert.equal(state.place.zipcodes[0], "75011");
  assert.equal(state.place.gpsPoint.lat, 48.85799300000001);
  assert.equal(state.place.gpsPoint.lng, 2.3811530000000403);
  assert.equal(state.keyword.slug, "masseur-kinesitherapeute-osteopathe");
});

test("extractPageState returns null when the page has no place", () => {
  assert.equal(Api.extractPageState("<html><body>nothing</body></html>"), null);
});

// ─────────────────────────────────────────────────────────────────────────────
test("buildSearchBody reproduces byte-for-byte the body the page itself sent", () => {
  const state = Api.extractPageState(PAGE_STATE_HTML);
  const body = Api.buildSearchBody(state);
  assert.deepEqual(body, SEARCH_REQUEST);
});

test("buildSearchUrl paginates from 0", () => {
  assert.equal(
    Api.buildSearchUrl(0),
    "https://www.doctolib.fr/patient-health-search/api/v1/hcp/search?page=0"
  );
  assert.equal(
    Api.buildSearchUrl(7),
    "https://www.doctolib.fr/patient-health-search/api/v1/hcp/search?page=7"
  );
});

// ─────────────────────────────────────────────────────────────────────────────
test("buildAvailabilitiesUrl sends agenda_ids as an array (bracket form)", () => {
  // The page used a bare `agenda_ids=` because it only ever had one agenda. The
  // bracket form is the general one: it works for one agenda AND for many.
  const url = Api.buildAvailabilitiesUrl({
    practiceId: 371486,
    agendaIds: [224215],
    visitMotiveId: 1428420,
    startDateTime: "2026-09-17T10:02:07+02:00",
  });
  assert.equal(
    url,
    "https://www.doctolib.fr/search/availabilities.json?telehealth=false&limit=3" +
      "&start_date_time=2026-09-17T10%3A02%3A07%2B02%3A00" +
      "&visit_motive_id=1428420&agenda_ids%5B%5D=224215&practice_ids=371486"
  );
});

test("every agenda id is carried, and never comma-joined", () => {
  // A comma-joined list answers 400 ("agenda_ids: must be an array") and a
  // partial list silently answers "Aucune disponibilité en ligne".
  const agendaIds = [300705, 227532, 1788194, 639570, 78646];
  const url = Api.buildAvailabilitiesUrl({
    practiceId: 29065,
    agendaIds: agendaIds,
    visitMotiveId: 472514,
    startDateTime: "2026-09-17T10:02:07+02:00",
  });
  assert.ok(!url.includes(","), `comma-joined list would 400: ${url}`);
  for (const id of agendaIds) {
    assert.ok(url.includes(`agenda_ids%5B%5D=${id}`), `missing agenda ${id} in ${url}`);
  }
  assert.equal(
    url.match(/agenda_ids%5B%5D=/g).length,
    agendaIds.length,
    "one parameter per agenda id"
  );
});

test("buildAvailabilitiesUrl handles a missing motive and no agendas", () => {
  const url = Api.buildAvailabilitiesUrl({
    practiceId: 775497,
    agendaIds: [],
    visitMotiveId: null,
    startDateTime: "2026-09-17T10:02:07+02:00",
  });
  assert.equal(
    url,
    "https://www.doctolib.fr/search/availabilities.json?telehealth=false&limit=3" +
      "&start_date_time=2026-09-17T10%3A02%3A07%2B02%3A00&practice_ids=775497"
  );
});

test("localIsoDateTime emits a local ISO string with offset that round-trips", () => {
  const d = new Date(2026, 8, 17, 10, 2, 7);
  const s = Api.localIsoDateTime(d);
  assert.match(s, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}[+-]\d{2}:\d{2}$/, s);
  assert.equal(Math.round(new Date(s).getTime() / 1000), Math.round(d.getTime() / 1000));
});

// ─────────────────────────────────────────────────────────────────────────────
test("nextRdvFromAvailability: real response with slots", () => {
  assert.equal(
    Api.nextRdvFromAvailability(load("avail_with_slots.json")),
    "jeudi 17 septembre 2026 15:00"
  );
});

test("nextRdvFromAvailability: real response with only a next_slot", () => {
  assert.equal(
    Api.nextRdvFromAvailability(load("avail_next_slot.json")),
    "à partir du vendredi 16 octobre 2026"
  );
});

test("nextRdvFromAvailability: real 'no availability' response", () => {
  assert.equal(Api.nextRdvFromAvailability(load("avail_none.json")), "∞");
});

test("nextRdvFromAvailability: unusable payloads degrade to 'null', never throw", () => {
  assert.equal(Api.nextRdvFromAvailability(null), "null");
  assert.equal(Api.nextRdvFromAvailability(undefined), "null");
  assert.equal(Api.nextRdvFromAvailability({}), "null");
  assert.equal(Api.nextRdvFromAvailability("boom"), "null");
});

test("the produced strings stay sortable by the panel's existing logic", () => {
  // content.js rdvToTimestamp() must be able to order these.
  const re = /(\d{1,2})\s+([\wéû]+)\s+(\d{4})/;
  const withSlots = Api.nextRdvFromAvailability(load("avail_with_slots.json"));
  const nextSlot = Api.nextRdvFromAvailability(load("avail_next_slot.json"));
  assert.ok(re.test(withSlots), `unparseable: ${withSlots}`);
  assert.ok(re.test(nextSlot), `unparseable: ${nextSlot}`);
});

// ─────────────────────────────────────────────────────────────────────────────
test("providerToDoctor maps a real provider onto the panel's doctor shape", () => {
  const d = Api.providerToDoctor(PROVIDER, "2026-09-17");
  assert.equal(d.nom, "Maxime DE LABEAU");
  assert.equal(d.href, "https://www.doctolib.fr/masseur-kinesitherapeute/paris/maxime-de-labeau?pid=practice-371486");
  assert.equal(d.profession, "Masseur-kinésithérapeute");
  assert.equal(d.adresse, "24 Rue Oberkampf");
  assert.equal(d.codePostal, "75011");
  assert.equal(d.secteur, "Conventionné");
  assert.equal(d.prochainRdv, "null");
  assert.equal(d.scrapedDate, "2026-09-17");
  assert.equal(d.practiceId, 371486);
  assert.equal(d.visitMotiveId, 1428420);
  assert.deepEqual(d.agendaIds, [224215]);
});

test("civility follows the page's M. / Mme convention", () => {
  assert.equal(Api.civility("male"), "M.");
  assert.equal(Api.civility("female"), "Mme");
  assert.equal(Api.civility(null), "");
  assert.equal(Api.civility(undefined), "");
});

test("the nom matches the DOM's prefixing for every real provider", () => {
  const providers = load("search_response.json").healthcareProviders;
  const expected = [
    "Maxime DE LABEAU", "M. Karim BENALIKHOUDJA", "M. Cedric Geneste",
    "LAETITIA TABERLET RICHARD", "M. Orphée Synodinos", "M. PIERRE MORQUIN",
    "Marion BOURGINEAU", "Mme LEÏLA BEN AYED", "Mme Sarah SIN",
    "Mme Laura CHAUFFOUR", "Bastien Lutfalla", "M. Stevens KANGNI-FOLI",
    "M. JEAN-MARC GARDIL", "ROMAIN TOESCA", "Mme marianne Vilain",
    "M. Vincent VAFIADES", "Mme Elisabeth ZIER",
    "Mme ISABELLE COLET GUILLEBON", "Mme CLAIRE ROBQUIN", "GUILLAUME PANZANI",
  ];
  assert.deepEqual(
    providers.map((p) => Api.providerToDoctor(p, "2026-09-17").nom),
    expected
  );
});

test("secteur labels match what the page renders", () => {
  assert.equal(Api.secteurLabel("contracted"), "Conventionné");
  assert.equal(Api.secteurLabel("non_contracted"), "Secteur 3 (non-conventionné)");
  assert.equal(Api.secteurLabel(null), "");
});

test("all 20 real providers convert without missing core fields", () => {
  const providers = load("search_response.json").healthcareProviders;
  for (const p of providers) {
    const d = Api.providerToDoctor(p, "2026-09-17");
    assert.ok(d.nom, `nom missing for ${JSON.stringify(p.id)}`);
    assert.ok(d.href.startsWith("https://www.doctolib.fr/"), `href bad: ${d.href}`);
    assert.ok(d.profession, `profession missing for ${d.nom}`);
    assert.ok(d.codePostal, `codePostal missing for ${d.nom}`);
    assert.ok(d.adresse, `adresse missing for ${d.nom}`);
  }
});

test("every real provider exposes the ids needed to fetch its availability", () => {
  const providers = load("search_response.json").healthcareProviders;
  // Bastien Lutfalla genuinely has no bookable motive - the only allowed gap.
  const withoutMotive = providers.filter(
    (p) => !(p.matchedVisitMotive && p.matchedVisitMotive.visitMotiveId)
  );
  assert.deepEqual(withoutMotive.map((p) => p.name), ["Lutfalla"]);
  for (const p of providers) {
    assert.ok(p.references && p.references.practiceId, `no practiceId for ${p.name}`);
  }
});

// ─────────────────────────────────────────────────────────────────────────────
test("sanitizeMaxPages clamps to a sane range", () => {
  assert.equal(Api.sanitizeMaxPages(5), 5);
  assert.equal(Api.sanitizeMaxPages(0), 1);
  assert.equal(Api.sanitizeMaxPages(-3), 1);
  assert.equal(Api.sanitizeMaxPages(9999), Api.MAX_MAX_PAGES);
  assert.equal(Api.sanitizeMaxPages("4"), 4);
  assert.equal(Api.sanitizeMaxPages(undefined), Api.DEFAULT_MAX_PAGES);
  assert.equal(Api.sanitizeMaxPages(NaN), Api.DEFAULT_MAX_PAGES);
});

test("mergeDoctors keeps previously scraped tarifs and drops duplicates by href", () => {
  const existing = [
    { href: "https://x/a", nom: "A", tarifMin: 30, tarifMax: 50, prochainRdv: "null" },
  ];
  const fresh = [
    { href: "https://x/a", nom: "A", prochainRdv: "jeudi 17 septembre 2026 15:00" },
    { href: "https://x/b", nom: "B", prochainRdv: "∞" },
  ];
  const merged = Api.mergeDoctors(existing, fresh);
  assert.equal(merged.length, 2);
  const a = merged.find((d) => d.href === "https://x/a");
  assert.equal(a.tarifMin, 30);
  assert.equal(a.tarifMax, 50);
  assert.equal(a.prochainRdv, "jeudi 17 septembre 2026 15:00");
});
