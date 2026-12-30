// 90-day uptime bars, 30-day per-server response-time history, recent incidents,
// and the Stealth row on /status and /es/status (item 9 & 12-ideas plan idea 3).
// Reads the same-origin /api/status-history route only.
// Renders with DOM APIs and classes, never inline styles. Shows plain sentences, never raw errors.

export const CHECK_ORDER = ["website", "readyz", "billing", "egress", "stealth"];
export const SERVER_HISTORY_DAYS = 30;
const DEFAULT_SERVERS = [{ id: "py-1", location: "Paraguay", checks: ["readyz", "billing", "egress", "stealth"] }];

const COPY = {
  en: {
    names: { website: "Website", readyz: "Account and VPN API", billing: "Bitcoin checkout readiness", egress: "VPN egress (Paraguay exit)", stealth: "Stealth (TCP 443)", downloads: "Client downloads" },
    uptime: (p) => p + "% uptime",
    noData: "No data",
    dayLabel: (date, name, pct) => date + ": " + name + " " + (pct == null ? "no data" : pct + "% up"),
    speedDayLabel: (date, name, ms) => date + ": " + name + " " + (ms == null ? "no data" : ms + " ms median"),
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
    serverUptimeEgress: "VPN egress (30d)",
    serverUptimeStealth: "Stealth (30d)",
    serverSpeedApi: "API response time",
    serverSpeedEgress: "VPN egress response time",
    medianPrefix: "Median: ",
    speedBuilding: "Response-time history is still building.",
    speedUnavailable: "Response-time history is not available right now. The live checks above still work.",
    speedRecorded: (n) => "Response times recorded for " + n + " of the last 30 days. Time for our monitor to get an answer; this is not a download speed test.",
    locale: "en-US",
  },
  es: {
    names: { website: "Sitio web", readyz: "API de cuenta y VPN", billing: "Disponibilidad del pago con Bitcoin", egress: "Salida de la VPN (Paraguay)", stealth: "Stealth (TCP 443)", downloads: "Descargas de clientes" },
    uptime: (p) => p + " % de disponibilidad",
    noData: "Sin datos",
    dayLabel: (date, name, pct) => date + ": " + name + " " + (pct == null ? "sin datos" : pct + " % disponible"),
    speedDayLabel: (date, name, ms) => date + ": " + name + " " + (ms == null ? "sin datos" : "mediana de " + ms + " ms"),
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
    serverUptimeEgress: "Salida VPN (30 d)",
    serverUptimeStealth: "Stealth (30 d)",
    serverSpeedApi: "Tiempo de respuesta de la API",
    serverSpeedEgress: "Tiempo de respuesta de salida VPN",
    medianPrefix: "Mediana: ",
    speedBuilding: "El historial de tiempos de respuesta todavía se está generando.",
    speedUnavailable: "El historial de tiempos de respuesta no está disponible en este momento. Las comprobaciones en vivo de arriba siguen funcionando.",
    speedRecorded: (n) => "Tiempos de respuesta registrados durante " + n + (n === 1 ? " día" : " días") + " de los últimos 30 días. Tiempo que tarda nuestro monitor en recibir respuesta; esto no es una prueba de velocidad de descarga.",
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

export function formatMs(ms, lang = "en") {
  if (typeof ms !== "number" || !Number.isFinite(ms) || ms < 0) return (COPY[lang] || COPY.en).noData;
  return Math.round(ms) + " ms";
}

export function latencyLevel(ms) {
  if (typeof ms !== "number" || !Number.isFinite(ms) || ms < 0) return "none";
  if (ms <= 250) return "fast";
  if (ms <= 750) return "mid";
  return "slow";
}

export function heightTier(ms, maxMs) {
  if (typeof ms !== "number" || !Number.isFinite(ms) || ms < 0) return "st-speed-h1";
  const top = Math.max(100, Number(maxMs) || 0);
  const ratio = Math.max(0.1, Math.min(1, ms / top));
  const step = Math.max(1, Math.min(10, Math.round(ratio * 10)));
  return "st-speed-h" + step;
}

function medianOf(values) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor((sorted.length - 1) / 2)];
}

export function computeServer30d(history) {
  const days = Array.isArray(history) ? history.slice(-SERVER_HISTORY_DAYS) : [];
  const uptimeFor = (check) => {
    let up = 0;
    let total = 0;
    for (const day of days) {
      const c = day && day.checks && day.checks[check];
      if (c && c.total > 0) {
        up += Number(c.up) || 0;
        total += Number(c.total) || 0;
      }
    }
    return total > 0 ? Math.round((up / total) * 10000) / 100 : null;
  };
  const seriesFor = (check) => {
    const points = days.map((day) => {
      const c = day && day.checks && day.checks[check];
      const ms = c && typeof c.medianMs === "number" && Number.isFinite(c.medianMs) && c.medianMs >= 0 ? Math.round(c.medianMs) : null;
      return { date: day ? day.date : "", ms };
    });
    const valid = points.map((p) => p.ms).filter((v) => v !== null);
    return {
      points,
      medianMs: medianOf(valid),
      maxMs: valid.length ? Math.max(...valid) : 0,
      recordedDays: valid.length,
    };
  };
  const api = seriesFor("readyz");
  const egressSpeed = seriesFor("egress");
  const recordedTimingDays = days.filter((day) => {
    const r = day && day.checks && day.checks.readyz;
    const e = day && day.checks && day.checks.egress;
    return (r && typeof r.medianMs === "number") || (e && typeof e.medianMs === "number");
  }).length;
  return {
    egressUptime: uptimeFor("egress"),
    stealthUptime: uptimeFor("stealth"),
    api,
    egressSpeed,
    recordedTimingDays,
  };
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

function renderSpeedRow(title, series, t, lang) {
  const row = el("div", "st-speed-row");
  const head = el("div", "st-uptime-head");
  head.append(el("span", "st-uptime-name", title));
  const summaryText = series.medianMs !== null ? t.medianPrefix + formatMs(series.medianMs, lang) : t.noData;
  head.append(el("span", "st-uptime-pct", summaryText));

  const bars = el("div", "st-speed-bars");
  bars.setAttribute("role", "img");
  bars.setAttribute("aria-label", title + ", " + summaryText);
  const scaleMax = Math.max(series.maxMs, 250);
  const count = series.points.length || SERVER_HISTORY_DAYS;
  for (let i = 0; i < count; i++) {
    const p = series.points[i] || { date: "", ms: null };
    const lvl = latencyLevel(p.ms);
    const hClass = p.ms === null ? "st-speed-h1" : heightTier(p.ms, scaleMax);
    const bar = el("span", "st-speed-bar st-speed-bar--" + lvl + " " + hClass);
    const label = t.speedDayLabel(p.date || "", title, p.ms);
    bar.title = label;
    bar.dataset.label = label;
    bars.append(bar);
  }
  row.append(head, bars);
  return row;
}

function renderServerHistory(scope, data, ok, lang) {
  const t = COPY[lang] || COPY.en;
  const grid = scope.querySelector("#serverHistoryCards");
  const note = scope.querySelector("#serverHistoryNote");
  if (!grid && !note) return;

  const servers = Array.isArray(data && data.servers) && data.servers.length ? data.servers : DEFAULT_SERVERS;
  const metrics = ok ? computeServer30d(data.history) : null;

  if (grid) {
    grid.replaceChildren();
    for (const srv of servers) {
      const card = el("article", "st-server-card");
      card.dataset.server = srv.id || "server";
      const head = el("div", "st-server-head");
      head.append(el("h3", "st-server-name", srv.location || "Paraguay"));

      const stats = el("dl", "st-server-metrics");
      const addMetric = (label, value) => {
        const wrap = el("div");
        wrap.append(el("dt", "", label), el("dd", "", value));
        stats.append(wrap);
      };
      addMetric(t.serverUptimeEgress, metrics ? formatPct(metrics.egressUptime, lang) : t.noData);
      addMetric(t.serverUptimeStealth, metrics ? formatPct(metrics.stealthUptime, lang) : t.noData);
      head.append(stats);
      card.append(head);

      if (metrics && metrics.recordedTimingDays > 0) {
        card.append(
          renderSpeedRow(t.serverSpeedApi, metrics.api, t, lang),
          renderSpeedRow(t.serverSpeedEgress, metrics.egressSpeed, t, lang),
        );
      } else {
        card.append(el("p", "st-history-note", data && data.unavailable ? t.speedUnavailable : t.speedBuilding));
      }
      grid.append(card);
    }
  }

  if (note) {
    if (metrics && metrics.recordedTimingDays > 0) {
      note.textContent = t.speedRecorded(metrics.recordedTimingDays);
    } else {
      note.textContent = data && data.unavailable ? t.speedUnavailable : t.speedBuilding;
    }
  }
}

export function renderHistory(root, data, lang = "en") {
  const t = COPY[lang] || COPY.en;
  const bars = root.querySelector("#uptimeBars");
  const note = root.querySelector("#uptimeNote");
  const list = root.querySelector("#incidentList");
  const stealth = typeof document !== "undefined" ? document.querySelector("#stealth") : null;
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

  const serverScope = (typeof document !== "undefined" ? document : root);
  renderServerHistory(serverScope, data, ok, lang);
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
