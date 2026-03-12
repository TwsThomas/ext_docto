"use strict";

const BATCH_SIZE = 2;
const WAIT_MS = 10000;

let maxiScrollRequestingTabId = null;
let maxiScrollTabIds = [];
let maxiScrollDoneCount = 0;

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.action === "openDoctoBatch") {
    const doctors = message.doctors || [];
    (async () => {
      try {
        for (let i = 0; i < doctors.length; i += BATCH_SIZE) {
          const batch = doctors.slice(i, i + BATCH_SIZE);
          const tabIds = [];
          for (const d of batch) {
            const gUrl =
              "https://www.google.com/search?q=" +
              encodeURIComponent(d.nom) +
              "&ext_doctolib=1";
            const t1 = await chrome.tabs.create({ url: gUrl, active: false });
            tabIds.push(t1.id);
            if (d.href) {
              const t2 = await chrome.tabs.create({
                url: d.href,
                active: false,
              });
              tabIds.push(t2.id);
            }
          }
          if (tabIds.length > 0) {
            const groupId = await chrome.tabs.group({ tabIds });
            await chrome.tabGroups.update(groupId, {
              title: "Docto",
              color: "blue",
            });
          }
          await new Promise((r) => setTimeout(r, WAIT_MS));
          await chrome.tabs.remove(tabIds);
        }
        sendResponse({ ok: true });
      } catch (err) {
        sendResponse({ ok: false, error: String(err) });
      }
    })();
    return true;
  }

  if (message.action === "maxiScroll") {
    const urls = message.urls || [];
    if (urls.length === 0 || !sender.tab || !sender.tab.id) {
      sendResponse({ ok: false });
      return true;
    }
    maxiScrollRequestingTabId = sender.tab.id;
    maxiScrollTabIds = [];
    maxiScrollDoneCount = 0;
    (async () => {
      try {
        for (const url of urls) {
          const tab = await chrome.tabs.create({ url, active: false });
          maxiScrollTabIds.push(tab.id);
        }
        sendResponse({ ok: true });
      } catch (err) {
        sendResponse({ ok: false, error: String(err) });
      }
    })();
    return true;
  }

  if (message.action === "openGoogleRatingSearch") {
    const nom = message.nom;
    if (nom == null) return true;
    const url =
      "https://www.google.com/search?q=" +
      encodeURIComponent(nom) +
      "&ext_doctolib=1";
    chrome.tabs.create({ url, active: false });
    return true;
  }

  if (message.action === "openDoctorInfoTabs") {
    const href = message.href;
    const nom = message.nom;
    if (href) {
      const doctoUrl = href.includes("?")
        ? href + "&dtlb_fetch=1"
        : href + "?dtlb_fetch=1";
      chrome.tabs.create({ url: doctoUrl, active: false });
    }
    if (nom != null) {
      const gUrl =
        "https://www.google.com/search?q=" +
        encodeURIComponent(nom) +
        "&ext_doctolib=1";
      chrome.tabs.create({ url: gUrl, active: false });
    }
    return true;
  }

  if (message.action === "doctolibTabDone") {
    if (sender.tab && sender.tab.id) {
      chrome.tabs.remove(sender.tab.id);
    }
    return true;
  }

  if (message.action === "googleRatingDone") {
    if (sender.tab && sender.tab.id) {
      chrome.tabs.remove(sender.tab.id);
    }
    return true;
  }

  if (message.action === "maxiScrollTabDone") {
    if (!sender.tab || !maxiScrollTabIds.length) {
      return true;
    }
    const id = sender.tab.id;
    if (maxiScrollTabIds.includes(id)) {
      maxiScrollDoneCount += 1;
      if (maxiScrollDoneCount >= maxiScrollTabIds.length) {
        const tabIds = [...maxiScrollTabIds];
        const requestingId = maxiScrollRequestingTabId;
        maxiScrollTabIds = [];
        maxiScrollRequestingTabId = null;
        maxiScrollDoneCount = 0;
        (async () => {
          await chrome.tabs.remove(tabIds);
          if (requestingId != null) {
            try {
              await chrome.tabs.sendMessage(requestingId, {
                action: "refreshPanel",
              });
            } catch (_) {}
          }
        })();
      }
    }
    return true;
  }

  sendResponse({ ok: false });
  return true;
});
