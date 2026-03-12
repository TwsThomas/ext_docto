"use strict";

const STORAGE_PANEL_ENABLED = "doctolib_panel_enabled";
const LAST_UPDATE = "12 mars 2025";

const toggleEl = document.getElementById("toggle");
const versionEl = document.getElementById("version");
const updatedEl = document.getElementById("updated");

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
