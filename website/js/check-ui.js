/* Shared result components for the new /check tool-page template
   (website rework step 5: verdict card, detail tiles, step list, states).
   No imports, so the pure helpers can be unit-tested in Node. Pages pass in
   their strings from /js/check-tool-copy.js. Nothing here builds inline
   styles: per-item values go through CSS custom properties (CSSOM), which the
   Content-Security-Policy allows. Never shows a status code or raw error. */

const SVG_NS = "http://www.w3.org/2000/svg";

/** Fill {name} placeholders. */
export function fill(text, values = {}) {
  return String(text).replace(/\{(\w+)\}/g, (m, k) => (k in values ? String(values[k]) : m));
}

export function toolLang(doc = typeof document === "undefined" ? null : document) {
  const lang = String((doc && doc.documentElement.lang) || "en").toLowerCase();
  return lang.startsWith("es") ? "es" : "en";
}

/** "13 Dec 2026, 06:46" (en) or "13 dic 2026, 06:46" (es), in the visitor's time zone. */
export function formatLocalTime(iso, lang = "en", timeZone) {
  const date = new Date(iso);
  if (!iso || Number.isNaN(date.getTime())) return "";
  const opts = { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23" };
  if (timeZone) opts.timeZone = timeZone;
  return new Intl.DateTimeFormat(lang === "es" ? "es" : "en-GB", opts).format(date).replace(/\.(?=\s|,|$)/g, "");
}

// Cloudflare edge codes are airport codes. Common ones get their city; others show the code alone.
const EDGE_CITIES = {
  ASU: "Asunción", EZE: "Buenos Aires", COR: "Córdoba", MVD: "Montevideo", GRU: "São Paulo", GIG: "Rio de Janeiro",
  CWB: "Curitiba", POA: "Porto Alegre", FOR: "Fortaleza", SCL: "Santiago", LIM: "Lima", BOG: "Bogotá", UIO: "Quito",
  GYE: "Guayaquil", PTY: "Panama City", SJO: "San José", MEX: "Mexico City", QRO: "Querétaro", MIA: "Miami",
  IAD: "Ashburn", ATL: "Atlanta", ORD: "Chicago", DFW: "Dallas", IAH: "Houston", DEN: "Denver", LAX: "Los Angeles",
  SJC: "San Jose", SEA: "Seattle", EWR: "Newark", BOS: "Boston", YYZ: "Toronto", YUL: "Montréal", LHR: "London",
  AMS: "Amsterdam", FRA: "Frankfurt", CDG: "Paris", MAD: "Madrid", BCN: "Barcelona", LIS: "Lisbon", MXP: "Milan",
  FCO: "Rome", WAW: "Warsaw", ARN: "Stockholm", ZRH: "Zurich", VIE: "Vienna", DUB: "Dublin", BRU: "Brussels",
  CPH: "Copenhagen", PRG: "Prague", SIN: "Singapore", NRT: "Tokyo", HKG: "Hong Kong", SYD: "Sydney",
  BOM: "Mumbai", DEL: "New Delhi", JNB: "Johannesburg", DXB: "Dubai",
};

export function edgeName(code) {
  const c = String(code || "").trim().toUpperCase();
  if (!c) return "";
  return EDGE_CITIES[c] ? EDGE_CITIES[c] + " (" + c + ")" : c;
}

export function prefersReducedMotion() {
  try {
    return window.matchMedia("(prefers-reduced-motion: reduce)").matches || document.documentElement.classList.contains("motion-reduced");
  } catch {
    return false;
  }
}

/** ready | checking | ok | warn | neutral | bad, on the page root, for the instrument and button styles. */
export function setRunState(root, state) {
  if (root) root.dataset.run = state || "ready";
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

function svg(paths, className) {
  const s = document.createElementNS(SVG_NS, "svg");
  s.setAttribute("viewBox", "0 0 24 24");
  s.setAttribute("aria-hidden", "true");
  s.setAttribute("class", className);
  for (const d of paths) {
    const p = document.createElementNS(SVG_NS, "path");
    p.setAttribute("d", d);
    p.setAttribute("pathLength", "1");
    s.append(p);
  }
  return s;
}

const VERDICT_ICONS = {
  ok: ["M5 12.5l4.5 4.5L19 7.5"],
  warn: ["M12 7v6", "M12 16.6v.4"],
  neutral: ["M12 11v6", "M12 7.4v.4"],
  bad: ["M8 12h8"],
};

/**
 * Step list while a check runs. Steps before activeIndex are done; the active
 * one shows progress; activeIndex >= steps.length marks all done.
 */
export function renderSteps(listEl, labels, activeIndex, t) {
  if (!listEl) return;
  listEl.hidden = false;
  listEl.replaceChildren();
  labels.forEach((label, i) => {
    const state = i < activeIndex ? "done" : i === activeIndex ? "active" : "todo";
    const li = el("li", "tool-step is-" + state);
    li.append(el("span", "tool-step-dot"), el("span", "tool-step-label", label));
    if (state !== "todo") li.append(el("span", "visually-hidden", " (" + (state === "done" ? t.stepDone : t.stepActive) + ")"));
    listEl.append(li);
  });
}

/**
 * Show "done of total" next to one step's label (the report's DNS step).
 * Updates the existing item in place, so the list is not rebuilt on each probe.
 */
export function setStepProgress(listEl, index, done, total) {
  if (!listEl) return;
  const li = listEl.children[index];
  const label = li && li.querySelector(".tool-step-label");
  const t = Number(total);
  const d = Number(done);
  if (!label || !Number.isFinite(t) || t <= 0 || !Number.isFinite(d)) return;
  const lang = toolLang();
  let count = li.querySelector(".tool-step-count");
  if (!count) {
    count = el("span", "tool-step-count");
    li.append(count);
  }
  count.textContent = Math.max(0, Math.min(d, t)) + (lang === "es" ? " de " : " of ") + t;
}

export function hideSteps(listEl) {
  if (listEl) listEl.hidden = true;
}

export function showTileSkeletons(listEl, count = 4) {
  if (!listEl) return;
  listEl.classList.add("is-loading");
  listEl.replaceChildren();
  for (let i = 0; i < count; i += 1) {
    const li = el("li", "tool-tile tool-tile--skeleton");
    li.setAttribute("aria-hidden", "true");
    li.append(el("span", "tool-skel tool-skel--sm"), el("span", "tool-skel"));
    listEl.append(li);
  }
}

async function copyText(text) {
  if (navigator.clipboard && window.isSecureContext) {
    await navigator.clipboard.writeText(text);
    return true;
  }
  return false;
}

/**
 * Detail tiles. Each tile: { label, value, hint?, copy?, sensitive? }.
 * sensitive values blur when the page has the "hide my IP" switch on.
 * Tiles enter one by one through --i (50 ms apart in CSS).
 */
export function renderTiles(listEl, tiles, t) {
  if (!listEl) return;
  listEl.classList.remove("is-loading");
  listEl.replaceChildren();
  tiles.forEach((tile, i) => {
    const value = tile.value == null || tile.value === "" ? "—" : String(tile.value);
    const li = el("li", "tool-tile");
    li.style.setProperty("--i", String(Math.min(i, 8)));
    const head = el("div", "tool-tile-head");
    head.append(el("span", "tool-tile-label", tile.label));
    const val = el("span", "tool-tile-value" + (tile.sensitive ? " is-sensitive" : ""), value);
    li.append(head, val);
    if (tile.hint) li.append(el("span", "tool-tile-hint", tile.hint));
    if (tile.copy && value !== "—") {
      const btn = el("button", "tool-copy");
      btn.type = "button";
      btn.setAttribute("aria-label", fill(t.copyLabel, { label: tile.label }));
      btn.append(svg(["M9 9h10v10H9z", "M5 15V5h10"], "tool-copy-icon"), el("span", "tool-copy-text", t.copy));
      btn.addEventListener("click", async () => {
        let ok = false;
        try { ok = await copyText(value); } catch { ok = false; }
        const label = btn.querySelector(".tool-copy-text");
        label.textContent = ok ? t.copied : t.copyFailed;
        btn.classList.toggle("is-copied", ok);
        window.setTimeout(() => { label.textContent = t.copy; btn.classList.remove("is-copied"); }, 1600);
      });
      head.append(btn);
    }
    listEl.append(li);
  });
}

/**
 * Verdict card: icon that draws itself, headline in plain words, one body
 * sentence and optional actions. body may hold {name} placeholders; values
 * listed in sensitive are wrapped so the "hide my IP" switch can blur them.
 */
export function setVerdict(card, verdict) {
  if (!card) return;
  if (!verdict) {
    card.hidden = true;
    card.dataset.state = "";
    card.replaceChildren();
    return;
  }
  const state = verdict.state || "neutral";
  card.hidden = false;
  card.dataset.state = state;
  card.replaceChildren();
  const icon = el("div", "tool-verdict-icon");
  icon.append(svg(VERDICT_ICONS[state] || VERDICT_ICONS.neutral, "tool-verdict-svg"));
  const text = el("div", "tool-verdict-text");
  text.append(el("h2", "tool-verdict-title", verdict.title));
  const body = el("p", "tool-verdict-body");
  const values = verdict.values || {};
  const sensitive = new Set(verdict.sensitive || []);
  String(verdict.body || "").split(/(\{\w+\})/).forEach((part) => {
    const m = /^\{(\w+)\}$/.exec(part);
    if (m && m[1] in values) {
      const span = el("span", "tool-verdict-value" + (sensitive.has(m[1]) ? " is-sensitive" : ""), String(values[m[1]]));
      body.append(span);
    } else if (part) {
      body.append(document.createTextNode(part));
    }
  });
  text.append(body);
  if (Array.isArray(verdict.actions) && verdict.actions.length) {
    const row = el("div", "tool-verdict-actions");
    verdict.actions.forEach((a) => {
      const node = a.href ? el("a", "btn " + (a.primary ? "btn-primary" : "btn-outline"), a.label) : el("button", "btn " + (a.primary ? "btn-primary" : "btn-outline"), a.label);
      if (a.href) node.href = a.href;
      else { node.type = "button"; node.addEventListener("click", a.onClick); }
      row.append(node);
    });
    text.append(row);
  }
  card.append(icon, text);
  // Restart the entrance on every new verdict (also after a back/forward restore).
  card.classList.remove("is-in");
  void card.offsetWidth;
  card.classList.add("is-in");
}

/** "Hide my IP for screenshots": a pressed-state button that blurs sensitive values. */
export function bindHideSwitch(button, root) {
  if (!button || !root) return;
  button.addEventListener("click", () => {
    const on = button.getAttribute("aria-pressed") !== "true";
    button.setAttribute("aria-pressed", on ? "true" : "false");
    root.classList.toggle("is-ip-hidden", on);
  });
}
