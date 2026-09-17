"use strict";

const STORAGE_PANEL_ENABLED = "doctolib_panel_enabled";
const MAX_PAGES_KEY = "doctolib_max_pages";
const LAST_UPDATE = "17 septembre 2026";

const toggleEl = document.getElementById("toggle");
const versionEl = document.getElementById("version");
const updatedEl = document.getElementById("updated");
const maxPagesEl = document.getElementById("max-pages");
const pagesHintEl = document.getElementById("pages-hint");

// The popup cannot share code with the content script, so these mirror the
// constants of the same name in content.js - keep them in sync.
const PAGE_SIZE = 20;
const MAX_MAX_PAGES = 25;
const DEFAULT_MAX_PAGES = 5;

function sanitizeMaxPages(value) {
  const n = typeof value === "string" ? parseInt(value, 10) : value;
  if (typeof n !== "number" || !isFinite(n)) return DEFAULT_MAX_PAGES;
  return Math.max(1, Math.min(MAX_MAX_PAGES, Math.floor(n)));
}

function describePages(pages) {
  const doctors = pages * PAGE_SIZE;
  return pages === 1 ? "20 médecins" : `jusqu'à ${doctors} médecins`;
}

chrome.storage.local.get([MAX_PAGES_KEY], (result) => {
  const pages = sanitizeMaxPages(result[MAX_PAGES_KEY]);
  maxPagesEl.value = String(pages);
  maxPagesEl.max = String(MAX_MAX_PAGES);
  pagesHintEl.textContent = describePages(pages);
});

function saveMaxPages() {
  const pages = sanitizeMaxPages(maxPagesEl.value);
  maxPagesEl.value = String(pages);
  pagesHintEl.textContent = describePages(pages);
  chrome.storage.local.set({ [MAX_PAGES_KEY]: pages });
}

maxPagesEl.addEventListener("change", saveMaxPages);
maxPagesEl.addEventListener("blur", saveMaxPages);

chrome.storage.local.get([STORAGE_PANEL_ENABLED], (result) => {
  const enabled = result[STORAGE_PANEL_ENABLED] !== false;
  toggleEl.classList.toggle("on", enabled);
  toggleEl.setAttribute("aria-checked", enabled);
});

toggleEl.addEventListener("click", () => {
  const isOn = toggleEl.classList.toggle("on");
  toggleEl.setAttribute("aria-checked", isOn);
  chrome.storage.local.set({ [STORAGE_PANEL_ENABLED]: isOn }, () => {
    chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
      if (tabs[0] && tabs[0].id) chrome.tabs.reload(tabs[0].id);
    });
  });
});

const manifest = chrome.runtime.getManifest();
versionEl.textContent = "Version " + (manifest.version || "—");
updatedEl.textContent = "Mise à jour " + LAST_UPDATE;
