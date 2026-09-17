(function () {
  "use strict";

  const RATINGS_KEY = "doctolib_ratings";

  function logScrapeStatus(topic, ok, details) {
    const level = ok ? "log" : "warn";
    const prefix = ok ? "[OK]" : "[FAIL]";
    console[level](
      `[DoctolibScraper] ${prefix} ${topic}${details ? " - " + details : ""}`
    );
  }

  function showToast(msg) {
    let container = document.getElementById("dtlb-toast-container");
    if (!container) {
      container = document.createElement("div");
      container.id = "dtlb-toast-container";
      Object.assign(container.style, {
        position: "fixed",
        bottom: "20px",
        right: "20px",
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

    requestAnimationFrame(() => {
      toast.style.opacity = "1";
    });
    setTimeout(() => {
      toast.style.opacity = "0";
      setTimeout(() => toast.remove(), 300);
    }, 4000);
  }

  function extractRating() {
    const scoreEl = document.querySelector(".bBvbCc");
    const countEl = document.querySelector(".Rq4Jaf");
    logScrapeStatus(
      "Google note div selection",
      Boolean(scoreEl || countEl),
      `scoreEl=${Boolean(scoreEl)}, countEl=${Boolean(countEl)}`
    );

    const rawScore = scoreEl ? scoreEl.textContent.trim() : "";
    const rawCount = countEl ? countEl.textContent.trim() : "";

    const scoreMatch = rawScore.match(/[\d]+[.,]?\d*/);
    const score = scoreMatch ? scoreMatch[0].replace(",", ".") : "0";

    const countMatch = rawCount.match(/[\d]+/);
    const count = countMatch ? countMatch[0] : "0";

    const hasRating = score !== "0";
    logScrapeStatus(
      "Google note extraction",
      hasRating,
      hasRating ? `${score}/5 (${count} avis)` : "score not found (stored 0)"
    );
    return { score, count };
  }

  function doctorNameFromQuery() {
    const params = new URLSearchParams(window.location.search);
    const q = params.get("q") || "";
    return q.toLowerCase().trim();
  }

  async function storeRating(name, rating) {
    const existing = await new Promise((resolve) => {
      chrome.storage.local.get([RATINGS_KEY], (r) => {
        resolve(r[RATINGS_KEY] || {});
      });
    });
    existing[name] = rating;
    await chrome.storage.local.set({ [RATINGS_KEY]: existing });
    logScrapeStatus("Google note store", true, `stored for "${name}"`);
  }

  async function init() {
    const params = new URLSearchParams(window.location.search);
    if (!params.has("ext_doctolib")) return;

    const name = doctorNameFromQuery();
    if (!name) return;

    showToast("Doctolib Scraper : recherche de la note pour « " + name + " »…");

    const rating = extractRating();
    await storeRating(name, rating);

    if (rating.score !== "0") {
      showToast("Note trouvée : " + rating.score + "/5 (" + rating.count + " avis)");
    } else {
      showToast("Aucune note Google trouvée pour « " + name + " » (stocké 0)");
    }

    chrome.runtime.sendMessage({ action: "googleRatingDone" });
  }

  document.addEventListener("keydown", (e) => {
    if (e.shiftKey && e.code === "Space") {
      e.preventDefault();
      init();
    }
  });

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
