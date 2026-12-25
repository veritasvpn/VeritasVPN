// Inline warrant canary card on /transparency and /es/transparency (zero-cost features plan, item 10).
// Reads the same-origin /canary.txt and shows its Published and Next expected update dates.
// The page already contains the dates, so a failed read leaves them as published.

export function parseCanary(text) {
  const src = String(text || "");
  const published = src.match(/^Published:\s*(\d{4}-\d{2}-\d{2})\s*$/m);
  const next = src.match(/^Next expected update:\s*on or before\s*(\d{4}-\d{2}-\d{2})\s*$/m);
  if (!published || !next) return null;
  return { published: published[1], next: next[1] };
}

export function canaryState(next, nowMs = Date.now()) {
  const end = Date.parse(next + "T23:59:59Z");
  if (Number.isNaN(end)) return "unknown";
  return nowMs > end ? "overdue" : "current";
}

const COPY = {
  en: { current: "The canary is within its update window.", overdue: "The next update date has passed. Treat that as a potential warning and check the canary and the repository for an explanation." },
  es: { current: "El canario está dentro de su plazo de actualización.", overdue: "La fecha de la próxima actualización ya pasó. Considéralo una posible advertencia y revisa el canario y el repositorio para encontrar una explicación." },
};

async function init() {
  const card = document.querySelector("[data-canary-card]");
  if (!card) return;
  const lang = document.documentElement.lang === "es" ? "es" : "en";
  try {
    const res = await fetch("/canary.txt", { cache: "no-cache" });
    if (!res.ok) return;
    const dates = parseCanary(await res.text());
    if (!dates) return;
    const pub = card.querySelector("#canaryPublished");
    const next = card.querySelector("#canaryNext");
    const state = card.querySelector("#canaryState");
    if (pub) { pub.textContent = dates.published; pub.setAttribute("datetime", dates.published); }
    if (next) { next.textContent = dates.next; next.setAttribute("datetime", dates.next); }
    if (state) {
      const s = canaryState(dates.next);
      state.textContent = s === "overdue" ? COPY[lang].overdue : COPY[lang].current;
      state.dataset.state = s;
    }
  } catch {
    // Keep the dates already printed on the page.
  }
}

if (typeof document !== "undefined") init();
