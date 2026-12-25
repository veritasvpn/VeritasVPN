// 90-day uptime bars, recent incidents and the Stealth row on /status and /es/status
// (zero-cost features plan, item 9). Reads the same-origin /api/status-history route only.
// Renders with DOM APIs and classes, never inline styles. Shows plain sentences, never raw errors.

export const CHECK_ORDER = ["website", "readyz", "billing", "egress", "stealth"];

const COPY = {
  en: {
    names: { website: "Website", readyz: "Account and VPN API", billing: "Bitcoin checkout readiness", egress: "VPN egress (Paraguay exit)", stealth: "Stealth (TCP 443)", downloads: "Client downloads" },
    uptime: (p) => p + "% uptime",
    noData: "No data",
    dayLabel: (date, name, pct) => date + ": " + name + " " + (pct == null ? "no data" : pct + "% up"),
    notMonitored: "Not monitored by the uptime history.",
    building: "Uptime history is still building. Daily bars appear here once the monitoring service has recorded data.",
    unavailable: "Uptime history is not available right now. The live checks above still work.",
    recorded: (n) => "History recorded for " + n + " of the last 90 days.",
    none: "No incidents recorded",
    ongoing: "Ongoing",
    resolved: "Resolved",
    stealthUnknown: "Not reported yet",
    stealthUp: "Operational",
    stealthDown: "Failing at last check",
    locale: "en-US",
  },
  es: {
    names: { website: "Sitio web", readyz: "API de cuenta y VPN", billing: "Disponibilidad del pago con Bitcoin", egress: "Salida de la VPN (Paraguay)", stealth: "Stealth (TCP 443)", downloads: "Descargas de clientes" },
    uptime: (p) => p + " % de disponibilidad",
    noData: "Sin datos",
    dayLabel: (date, name, pct) => date + ": " + name + " " + (pct == null ? "sin datos" : pct + " % disponible"),
    notMonitored: "No se incluye en el historial de disponibilidad.",
    building: "El historial de disponibilidad todavía se está generando. Las barras diarias aparecerán aquí cuando el servicio de monitoreo haya registrado datos.",
    unavailable: "El historial de disponibilidad no está disponible en este momento. Las comprobaciones en vivo de arriba siguen funcionando.",
    recorded: (n) => "Historial registrado durante " + n + (n === 1 ? " día" : " días") + " de los últimos 90 días",
    none: "Sin incidentes registrados",
    ongoing: "En curso",
    resolved: "Resuelto",
    stealthUnknown: "Todavía sin datos",
    stealthUp: "Operativo",
    stealthDown: "Fallando en la última comprobación",
    locale: "es-ES",
  },
};

export function levelFor(pct) {
  if (pct == null) return "none";
  if (pct >= 99.9) return "up";
  if (pct >= 95) return "partial";
  return "down";
}

export function formatPct(pct, lang = "en") {
  if (pct == null) return COPY[lang].noData;
  const rounded = Math.round(pct * 100) / 100;
  const text = Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(2);
  return COPY[lang].uptime(lang === "es" ? text.replace(".", ",") : text);
}

/** Latest Stealth result: look at today's bucket is not per-minute, so use the most recent day with data. */
export function latestStealth(history) {
  if (!history || !Array.isArray(history.history)) return null;
  for (let i = history.history.length - 1; i >= 0; i--) {
    const c = history.history[i].checks && history.history[i].checks.stealth;
    if (c && c.total > 0) return c;
  }
  return null;
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

function formatTime(iso, lang) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleString(COPY[lang].locale, { year: "numeric", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", timeZone: "UTC" }) + " UTC";
}

export function renderHistory(root, data, lang = "en") {
  const t = COPY[lang] || COPY.en;
  const bars = root.querySelector("#uptimeBars");
  const note = root.querySelector("#uptimeNote");
  const list = root.querySelector("#incidentList");
  const stealth = document.querySelector("#stealth");
  const ok = data && data.available === true && Array.isArray(data.history);

  if (stealth) {
    const latest = ok ? latestStealth(data) : null;
    stealth.classList.remove("is-up", "is-down", "is-degraded");
    if (!latest) {
      stealth.textContent = t.stealthUnknown;
    } else if (latest.up === latest.total) {
      stealth.classList.add("is-up");
      stealth.textContent = t.stealthUp;
    } else if (latest.up === 0) {
      stealth.classList.add("is-down");
      stealth.textContent = t.stealthDown;
    } else {
      stealth.classList.add("is-degraded");
      stealth.textContent = formatPct(latest.pct, lang);
    }
  }

  if (bars) {
    if (ok) {
      bars.replaceChildren();
      for (const check of CHECK_ORDER) {
        const row = el("div", "st-uptime-row");
        row.dataset.check = check;
        const head = el("div", "st-uptime-head");
        head.append(el("span", "st-uptime-name", t.names[check]));
        const summary = data.summary && data.summary[check];
        head.append(el("span", "st-uptime-pct", formatPct(summary ? summary.pct : null, lang)));
        const bar = el("div", "st-bars");
        bar.setAttribute("role", "img");
        const label = t.names[check] + ", " + formatPct(summary ? summary.pct : null, lang);
        bar.setAttribute("aria-label", label);
        for (const day of data.history) {
          const c = day.checks && day.checks[check];
          const pct = c && c.total > 0 ? c.pct : null;
          const cell = el("span", "st-bar st-bar--" + levelFor(pct));
          const text = t.dayLabel(day.date, t.names[check], pct);
          cell.title = text;
          cell.dataset.label = text;
          bar.append(cell);
        }
        row.append(head, bar);
        bars.append(row);
      }
    }
    bars.hidden = false;
  }
  if (note) {
    if (ok) note.textContent = t.recorded(Number(data.recordedDays) || 0);
    else note.textContent = data && data.unavailable ? t.unavailable : t.building;
  }
  if (list) {
    list.replaceChildren();
    const incidents = ok && Array.isArray(data.incidents) ? data.incidents : [];
    if (!incidents.length) {
      list.append(el("li", "st-incident st-incident--none", t.none));
    } else {
      for (const inc of incidents) {
        const li = el("li", "st-incident");
        li.append(el("strong", "st-incident-name", t.names[inc.check] || inc.check));
        const range = formatTime(inc.start, lang) + (inc.end ? " → " + formatTime(inc.end, lang) : "");
        li.append(el("span", "st-incident-time", range));
        li.append(el("span", "st-incident-state " + (inc.end ? "is-resolved" : "is-ongoing"), inc.end ? t.resolved : t.ongoing));
        list.append(li);
      }
    }
  }
}

async function load() {
  const root = document.querySelector("[data-status-history]");
  if (!root) return;
  const lang = document.documentElement.lang === "es" ? "es" : "en";
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  let data;
  try {
    const res = await fetch("/api/status-history", { cache: "no-store", signal: controller.signal, headers: { accept: "application/json" } });
    if (!res.ok) data = { available: false, unavailable: true };
    else data = await res.json();
  } catch {
    data = { available: false, unavailable: true };
  } finally {
    clearTimeout(timer);
  }
  renderHistory(root, data, lang);
}

if (typeof document !== "undefined") load();
