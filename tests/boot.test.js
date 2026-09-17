"use strict";

/**
 * Integration tests for content.js as a *content script*.
 *
 * These exist because of a real failure: the data layer used to live in a second
 * content script file, Chrome served a stale manifest that did not list it, and
 * the only symptom was "ReferenceError: DoctolibApi is not defined" with nothing
 * else in the console to explain it. The first test below boots the file the way
 * Chrome would, so that class of breakage fails loudly here instead.
 */

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.join(__dirname, "..");
const CONTENT = path.join(ROOT, "extension", "content.js");
const FIX = path.join(__dirname, "fixtures");

const MANIFEST = JSON.parse(
  fs.readFileSync(path.join(ROOT, "extension", "manifest.json"), "utf8")
);
const load = (f) => JSON.parse(fs.readFileSync(path.join(FIX, f), "utf8"));
const PAGE_STATE_HTML = fs.readFileSync(path.join(FIX, "page_state.html"), "utf8");
const SEARCH_RESPONSE = load("search_response.json");
const AVAIL_WITH_SLOTS = load("avail_with_slots.json");

// A URL that is NOT a search page, so init() takes the light "toggle button"
// branch and the test focuses on boot + the collection pipeline.
const NON_SEARCH_URL = "https://www.doctolib.fr/masseur-kinesitherapeute/paris/quelqu-un";

function fakeElement() {
  const el = {
    id: "", textContent: "", title: "", innerHTML: "", dataset: {},
    style: {}, children: [],
    classList: { add() {}, remove() {}, toggle() {} },
    addEventListener() {}, setAttribute() {}, removeAttribute() {},
    appendChild(child) { el.children.push(child); return child; },
    remove() {}, closest() { return null; },
    querySelector() { return null; },
    querySelectorAll() { return []; },
  };
  return el;
}

function installExtensionStubs() {
  const logged = [];
  const realLog = console.log;
  const realWarn = console.warn;
  console.log = (...a) => logged.push(a.join(" "));
  console.warn = (...a) => logged.push(a.join(" "));

  global.window = { location: new URL(NON_SEARCH_URL) };
  global.document = {
    readyState: "complete",
    body: fakeElement(),
    documentElement: fakeElement(),
    createElement: () => fakeElement(),
    getElementById: () => null,
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener() {},
  };
  global.chrome = {
    runtime: {
      id: "test-extension-id",
      getManifest: () => MANIFEST,
      sendMessage() {},
    },
    storage: {
      local: { get: (keys, cb) => cb({}), set: () => {}, remove: () => {} },
      onChanged: { addListener() {} },
    },
  };

  return {
    logged,
    restore() {
      console.log = realLog;
      console.warn = realWarn;
      delete global.window;
      delete global.document;
      delete global.chrome;
    },
  };
}

function freshRequire() {
  delete require.cache[require.resolve(CONTENT)];
  return require(CONTENT);
}

// init() keeps running after require() returns. Let its tail finish before the
// stubs are torn down, or it lands on a missing document and the failure is
// reported as stray async activity rather than as a test failure.
function settle() {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

test("content.js boots in an extension runtime and announces its version", async () => {
  const stub = installExtensionStubs();
  try {
    const mod = freshRequire();
    await settle();

    // The data layer must be reachable from the same file - this is what used
    // to be undefined when the module lived in a separate content script.
    assert.ok(mod.api, "content.js must expose its data layer");
    assert.equal(typeof mod.api.extractPageState, "function");

    const bootLine = stub.logged.find((l) => l.includes("Content script chargé"));
    assert.ok(
      bootLine,
      `expected a boot line so the loaded build is identifiable, got: ${JSON.stringify(stub.logged)}`
    );
    assert.ok(
      bootLine.includes(MANIFEST.version),
      `boot line should carry manifest version ${MANIFEST.version}, got: ${bootLine}`
    );
  } finally {
    stub.restore();
  }
});

test("collection pipeline: search API -> availability -> dated doctors", async () => {
  const stub = installExtensionStubs();
  // readPageStateHtml() scans inline <script> text for window.place.
  global.document.querySelectorAll = (sel) =>
    sel === "script:not([src])" ? [{ textContent: PAGE_STATE_HTML }] : [];

  const calls = [];
  global.fetch = async (url) => {
    calls.push(url);
    if (url.includes("hcp/search")) {
      return { ok: true, status: 200, json: async () => SEARCH_RESPONSE };
    }
    if (url.includes("availabilities.json")) {
      return { ok: true, status: 200, json: async () => AVAIL_WITH_SLOTS };
    }
    throw new Error("unexpected URL: " + url);
  };

  try {
    const { fetchProviders, fillAvailabilities } = freshRequire();

    const doctors = await fetchProviders(1);
    assert.equal(doctors.length, 20, "one page of the fixture is 20 providers");
    assert.equal(doctors[0].nom, "Maxime DE LABEAU");
    assert.equal(doctors[0].prochainRdv, "null", "dates are filled in a second pass");

    await fillAvailabilities(doctors);
    assert.equal(doctors[0].prochainRdv, "jeudi 17 septembre 2026 15:00");
    assert.ok(
      doctors.every((d) => d.prochainRdv !== "null"),
      "no doctor should be left unresolved"
    );

    // Missing any of these three makes the API answer 200 with a bogus
    // "Aucune disponibilité en ligne", so they must be on every request.
    const availCall = calls.find((u) => u.includes("availabilities.json"));
    assert.match(availCall, /visit_motive_id=\d+/);
    assert.match(availCall, /agenda_ids%5B%5D=\d+/);
    assert.match(availCall, /practice_ids=\d+/);
    assert.ok(!availCall.includes(","), "a comma-joined agenda list answers 400");

    await settle();
  } finally {
    stub.restore();
    delete global.fetch;
  }
});
