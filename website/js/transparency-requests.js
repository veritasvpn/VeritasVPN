// Single source of truth for the "Requests received" section on /transparency and /es/transparency.
// Update the values below by hand whenever a transparency count is confirmed or changes.
// Start date (2026-07-28) matches the service's Terms of Service effective date (website/terms.html).

export const REQUESTS_REPORT = {
  since: "2026-07-28",
  confirmed: true,
  received: 0,
  complied: 0,
  noDataProvided: 0,
};

const COPY = {
  en: {
    pending: "Pending confirmation",
  },
  es: {
    pending: "Pendiente de confirmación",
  },
};

export function formatRequestCount(value, lang = "en") {
  if (typeof value === "number" && Number.isInteger(value) && value >= 0) {
    return String(value);
  }
  return (COPY[lang] || COPY.en).pending;
}

function init() {
  const card = document.querySelector("[data-requests-card]");
  if (!card) return;
  const lang = document.documentElement.lang === "es" ? "es" : "en";
  const sinceEl = card.querySelector("#requestsSince");
  if (sinceEl && REQUESTS_REPORT.since) {
    sinceEl.textContent = REQUESTS_REPORT.since;
    sinceEl.setAttribute("datetime", REQUESTS_REPORT.since);
  }
  const fields = [
    ["#requestsReceived", REQUESTS_REPORT.received],
    ["#requestsComplied", REQUESTS_REPORT.complied],
    ["#requestsNoData", REQUESTS_REPORT.noDataProvided],
  ];
  for (const [selector, val] of fields) {
    const el = card.querySelector(selector);
    if (el) el.textContent = formatRequestCount(val, lang);
  }
}

if (typeof document !== "undefined") init();
