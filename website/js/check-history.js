/* Privacy score history, kept on this device only (plan v2, A2).
   Records hold only a schema version, a time, the tool name, pass/warn/unknown
   per check, the score, the unknown count and whether the address matched a
   VeritasVPN exit. They are built from an allowlist, so an IP address, resolver,
   email or URL can never be stored. Nothing here sends data anywhere.
   Storage: IndexedDB "veritas-check-history", with localStorage as a fallback.
   The pure helpers at the top can be unit-tested in Node. */

export const SCHEMA_VERSION = 1;
export const MAX_RECORDS = 200;
export const DB_NAME = "veritas-check-history";
export const STORE_NAME = "records";
export const LS_KEY = "veritas-check-history";

export const TOOLS = ["report", "ip", "dns", "vpn", "wifi", "browser", "breach", "phishing", "site"];
export const CHECK_IDS = ["address", "dns", "webrtc", "ipv6", "browser", "sni", "breach", "phishing", "site"];
export const RESULT_STATES = ["pass", "warn", "unknown"];
const INPUT_KEYS = ["tool", "results", "vpnMatch"];
const RECORD_KEYS = ["v", "ts", "tool", "results", "score", "unknownCount", "vpnMatch"];

/** Page verdict states (ok, warn, neutral) to stored states. */
export function toResultState(state) {
  if (state === "ok" || state === "pass") return "pass";
  if (state === "warn" || state === "bad") return "warn";
  return "unknown";
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

/** One point per passing check; unknowns are counted apart. */
export function scoreResults(results) {
  let score = 0;
  let unknownCount = 0;
  let total = 0;
  for (const id of CHECK_IDS) {
    if (!(id in results)) continue;
    total += 1;
    if (results[id] === "pass") score += 1;
    else if (results[id] === "unknown") unknownCount += 1;
  }
  return { score, unknownCount, total };
}

/**
 * Build a schema v1 record from { tool, results, vpnMatch }.
 * Throws when any key is not on the allowlist or a value is not allowed,
 * so unexpected data (an IP, email or URL) is refused instead of stored.
 */
export function buildRecord(input, now = Date.now()) {
  if (!isPlainObject(input)) throw new Error("history input must be an object");
  for (const key of Object.keys(input)) {
    if (!INPUT_KEYS.includes(key)) throw new Error("history input has a key that is not allowed");
  }
  if (!TOOLS.includes(input.tool)) throw new Error("history input has an unknown tool");
  if (!isPlainObject(input.results)) throw new Error("history results must be an object");
  const ids = Object.keys(input.results);
  if (!ids.length) throw new Error("history results are empty");
  const results = {};
  for (const id of CHECK_IDS) {
    if (!(id in input.results)) continue;
    const state = input.results[id];
    if (!RESULT_STATES.includes(state)) throw new Error("history result state is not allowed");
    results[id] = state;
  }
  if (Object.keys(results).length !== ids.length) throw new Error("history results have a check that is not allowed");
  const vpnMatch = input.vpnMatch === true ? true : input.vpnMatch === false ? false : null;
  if (input.vpnMatch !== undefined && input.vpnMatch !== null && typeof input.vpnMatch !== "boolean") {
    throw new Error("history vpnMatch is not allowed");
  }
  const { score, unknownCount } = scoreResults(results);
  return { v: SCHEMA_VERSION, ts: new Date(now).toISOString(), tool: input.tool, results, score, unknownCount, vpnMatch };
}

/** True when a stored value is a well-formed v1 record with only allowed keys and values. */
export function isValidRecord(record) {
  if (!isPlainObject(record)) return false;
  const keys = Object.keys(record);
  if (keys.length !== RECORD_KEYS.length || !keys.every((k) => RECORD_KEYS.includes(k))) return false;
  if (record.v !== SCHEMA_VERSION) return false;
  if (typeof record.ts !== "string" || Number.isNaN(Date.parse(record.ts))) return false;
  if (!TOOLS.includes(record.tool)) return false;
  if (!isPlainObject(record.results)) return false;
  const ids = Object.keys(record.results);
  if (!ids.length) return false;
  for (const id of ids) {
    if (!CHECK_IDS.includes(id) || !RESULT_STATES.includes(record.results[id])) return false;
  }
  const { score, unknownCount } = scoreResults(record.results);
  if (record.score !== score || record.unknownCount !== unknownCount) return false;
  return record.vpnMatch === true || record.vpnMatch === false || record.vpnMatch === null;
}

/** Keep only valid records, oldest first, at most MAX_RECORDS (oldest dropped). */
export function normalizeRecords(list) {
  const valid = (Array.isArray(list) ? list : []).filter(isValidRecord);
  valid.sort((a, b) => Date.parse(a.ts) - Date.parse(b.ts));
  return valid.slice(Math.max(0, valid.length - MAX_RECORDS));
}

export function appendRecord(list, record) {
  return normalizeRecords([...normalizeRecords(list), record]);
}

/** JSON for the Export button: made in the browser, never uploaded. */
export function exportJson(list) {
  return JSON.stringify({ v: SCHEMA_VERSION, exportedAt: new Date().toISOString(), records: normalizeRecords(list) }, null, 2);
}

// ---------------------------------------------------------------- storage

function openDb(idb) {
  return new Promise((resolve, reject) => {
    let req;
    try { req = idb.open(DB_NAME, 1); } catch (err) { reject(err); return; }
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) db.createObjectStore(STORE_NAME, { keyPath: "id", autoIncrement: true });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error("indexedDB open failed"));
    req.onblocked = () => reject(new Error("indexedDB blocked"));
  });
}

function idbRequest(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error("indexedDB request failed"));
  });
}

function localStore(win) {
  try {
    const ls = win.localStorage;
    const probe = LS_KEY + "-probe";
    ls.setItem(probe, "1");
    ls.removeItem(probe);
    return ls;
  } catch {
    return null;
  }
}

function readLocal(ls) {
  try { return normalizeRecords(JSON.parse(ls.getItem(LS_KEY) || "[]")); } catch { return []; }
}

/**
 * History store. kind is "indexeddb", "localstorage" or "none".
 * Every method resolves; callers read { ok } to show a plain sentence.
 */
export async function openHistoryStore(win = window) {
  let db = null;
  try {
    if (win.indexedDB) db = await openDb(win.indexedDB);
  } catch {
    db = null;
  }
  if (db) {
    const tx = (mode, fn) => new Promise((resolve, reject) => {
      const t = db.transaction(STORE_NAME, mode);
      const store = t.objectStore(STORE_NAME);
      let result;
      Promise.resolve(fn(store)).then((r) => { result = r; }, reject);
      t.oncomplete = () => resolve(result);
      t.onerror = () => reject(t.error || new Error("indexedDB transaction failed"));
      t.onabort = () => reject(t.error || new Error("indexedDB transaction aborted"));
    });
    const strip = (row) => { if (!row || typeof row !== "object") return row; const { id, ...rest } = row; return rest; };
    const readAll = async () => normalizeRecords((await tx("readonly", (s) => idbRequest(s.getAll()))).map(strip));
    return {
      kind: "indexeddb",
      async list() { try { return { ok: true, records: await readAll() }; } catch { return { ok: false, records: [] }; } },
      async add(record) {
        try {
          if (!isValidRecord(record)) return { ok: false };
          await tx("readwrite", async (s) => {
            s.add(record);
            const all = (await idbRequest(s.getAll())).map((row) => ({ ...strip(row), id: row.id }));
            const valid = all.filter((row) => isValidRecord(strip(row))).sort((a, b) => Date.parse(a.ts) - Date.parse(b.ts) || a.id - b.id);
            const drop = new Set(valid.slice(0, Math.max(0, valid.length - MAX_RECORDS)).map((r) => r.id));
            for (const row of all) if (!isValidRecord(strip(row)) || drop.has(row.id)) s.delete(row.id);
          });
          return { ok: true };
        } catch {
          return { ok: false };
        }
      },
      async clear() { try { await tx("readwrite", (s) => { s.clear(); }); return { ok: true }; } catch { return { ok: false }; } },
    };
  }
  const ls = localStore(win);
  if (ls) {
    return {
      kind: "localstorage",
      async list() { return { ok: true, records: readLocal(ls) }; },
      async add(record) {
        try {
          if (!isValidRecord(record)) return { ok: false };
          ls.setItem(LS_KEY, JSON.stringify(appendRecord(readLocal(ls), record)));
          return { ok: true };
        } catch {
          return { ok: false };
        }
      },
      async clear() { try { ls.removeItem(LS_KEY); return { ok: true }; } catch { return { ok: false }; } },
    };
  }
  return {
    kind: "none",
    async list() { return { ok: false, records: [] }; },
    async add() { return { ok: false }; },
    async clear() { return { ok: false }; },
  };
}

// ---------------------------------------------------------------- copy

export const historyCopy = {
  en: {
    save: "Save this result on this device",
    saved: "Saved on this device.",
    viewHistory: "View history",
    saveFailed: "This browser does not allow saving here. Nothing was saved.",
    nothingToSave: "There is no finished result to save.",
    title: "Your privacy score history",
    empty: "No saved results yet. Run a check, then choose \"Save this result on this device\" under the result.",
    emptyCta: "Run the full report",
    loadFailed: "This browser does not allow saving here, so there is no history to show.",
    exportBtn: "Export",
    exported: "The history file was created in this browser.",
    exportFailed: "The history file could not be created in this browser.",
    deleteBtn: "Delete all history",
    confirmText: "Delete all saved results from this device? This cannot be undone.",
    confirmYes: "Yes, delete all",
    confirmNo: "Keep history",
    deleted: "All history was deleted from this device.",
    deleteFailed: "The history could not be deleted in this browser.",
    score: "Score {score} of {total}",
    unknown: "{n} unknown",
    vpnOn: "VeritasVPN on",
    colDate: "Date",
    tools: { report: "Full report", ip: "IP check", dns: "DNS leak test", vpn: "VPN leak test", wifi: "Wi-Fi check", browser: "Browser check", breach: "Email breach check", phishing: "Phishing link check", site: "Site tracker check" },
    checks: { address: "Address", dns: "DNS", webrtc: "WebRTC", ipv6: "IPv6", browser: "Browser", sni: "Site names (SNI)", breach: "Email breach", phishing: "Phishing link", site: "Site trackers" },
    states: { pass: "Looks private", warn: "Worth a look", unknown: "Unknown" },
    count: "{n} saved",
    countOne: "1 saved",
  },
  es: {
    save: "Guardar este resultado en este dispositivo",
    saved: "Guardado en este dispositivo.",
    viewHistory: "Ver historial",
    saveFailed: "Este navegador no permite guardar aquí. No se guardó nada.",
    nothingToSave: "No hay un resultado terminado para guardar.",
    title: "Tu historial de puntuación de privacidad",
    empty: "Todavía no hay resultados guardados. Haz una prueba y luego elige \"Guardar este resultado en este dispositivo\" debajo del resultado.",
    emptyCta: "Hacer el informe completo",
    loadFailed: "Este navegador no permite guardar aquí, así que no hay historial para mostrar.",
    exportBtn: "Exportar",
    exported: "El archivo del historial se creó en este navegador.",
    exportFailed: "No se pudo crear el archivo del historial en este navegador.",
    deleteBtn: "Borrar todo el historial",
    confirmText: "¿Borrar todos los resultados guardados de este dispositivo? Esto no se puede deshacer.",
    confirmYes: "Sí, borrar todo",
    confirmNo: "Conservar el historial",
    deleted: "Se borró todo el historial de este dispositivo.",
    deleteFailed: "No se pudo borrar el historial en este navegador.",
    score: "Puntuación {score} de {total}",
    unknown: "{n} sin determinar",
    vpnOn: "VeritasVPN activado",
    colDate: "Fecha",
    tools: { report: "Informe completo", ip: "Prueba de IP", dns: "Prueba de fugas de DNS", vpn: "Prueba de fugas de la VPN", wifi: "Prueba de Wi-Fi", browser: "Prueba del navegador", breach: "Prueba de filtraciones de correo", phishing: "Prueba de enlaces de phishing", site: "Prueba de rastreadores de sitios" },
    checks: { address: "Dirección", dns: "DNS", webrtc: "WebRTC", ipv6: "IPv6", browser: "Navegador", sni: "Nombres de sitios (SNI)", breach: "Filtración de correo", phishing: "Enlace de phishing", site: "Rastreadores del sitio" },
    states: { pass: "Parece privado", warn: "Vale la pena revisarlo", unknown: "Sin determinar" },
    count: "{n} guardados",
    countOne: "1 guardado",
  },
};

function fillText(text, values = {}) {
  return String(text).replace(/\{(\w+)\}/g, (m, k) => (k in values ? String(values[k]) : m));
}

function pageLang() {
  try { return String(document.documentElement.lang || "en").toLowerCase().startsWith("es") ? "es" : "en"; } catch { return "en"; }
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

// ---------------------------------------------------------------- save button (tool pages)

/**
 * Put the opt-in "Save this result on this device" button under a finished result.
 * input: { tool, results, vpnMatch } or null to remove the button.
 */
export function offerSave(card, input) {
  if (!card) return;
  const retest = card.nextElementSibling && card.nextElementSibling.classList.contains("tool-retest") ? card.nextElementSibling : null;
  const anchor = retest || card;
  let box = anchor.nextElementSibling && anchor.nextElementSibling.classList.contains("tool-history-save") ? anchor.nextElementSibling : null;
  // A leftover box in the other position (re-test block added later) is removed.
  const other = (retest ? card : card.nextElementSibling);
  if (other && other.nextElementSibling && other.nextElementSibling !== box && other.nextElementSibling.classList && other.nextElementSibling.classList.contains("tool-history-save")) other.nextElementSibling.remove();
  if (!input || card.hidden) { if (box) box.remove(); return; }
  let record;
  try { record = buildRecord(input); } catch { if (box) box.remove(); return; }
  const lang = pageLang();
  const t = historyCopy[lang];
  if (!box) {
    box = el("div", "tool-history-save");
    anchor.after(box);
  }
  box.replaceChildren();
  const btn = el("button", "btn btn-outline", t.save);
  btn.type = "button";
  const status = el("p", "tool-history-status");
  status.setAttribute("role", "status");
  btn.addEventListener("click", async () => {
    btn.disabled = true;
    const store = await openHistoryStore(window);
    const result = store.kind === "none" ? { ok: false } : await store.add(buildRecord(input));
    status.replaceChildren();
    if (result.ok) {
      status.append(document.createTextNode(t.saved + " "));
      const link = el("a", "", t.viewHistory);
      link.href = (lang === "es" ? "/es" : "") + "/check/history";
      status.append(link);
      btn.hidden = true;
    } else {
      status.textContent = t.saveFailed;
      btn.disabled = false;
    }
  });
  box.append(btn, status);
}

// ---------------------------------------------------------------- history page

function formatDate(iso, lang) {
  try {
    return new Intl.DateTimeFormat(lang === "es" ? "es" : "en-GB", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(iso)).replace(/\.(?=\s|,|$)/g, "");
  } catch {
    return "";
  }
}

function renderList(root, records, lang) {
  const t = historyCopy[lang];
  const list = root.querySelector("#historyList");
  const empty = root.querySelector("#historyEmpty");
  const actions = root.querySelector("#historyActions");
  const count = root.querySelector("#historyCount");
  list.replaceChildren();
  const newestFirst = [...records].reverse();
  empty.hidden = newestFirst.length > 0;
  actions.hidden = newestFirst.length === 0;
  if (count) count.textContent = newestFirst.length ? (newestFirst.length === 1 ? t.countOne : fillText(t.count, { n: newestFirst.length })) : "";
  for (const r of newestFirst) {
    const li = el("li", "history-item");
    const head = el("div", "history-item-head");
    const time = el("time", "history-date", formatDate(r.ts, lang));
    time.dateTime = r.ts;
    head.append(time, el("span", "history-tool", t.tools[r.tool] || ""));
    if (r.vpnMatch === true) head.append(el("span", "history-vpn", t.vpnOn));
    li.append(head);
    const { total } = scoreResults(r.results);
    const score = el("p", "history-score", fillText(t.score, { score: r.score, total }));
    if (r.unknownCount) score.append(el("span", "history-unknown", " · " + fillText(t.unknown, { n: r.unknownCount })));
    li.append(score);
    const checks = el("ul", "history-checks");
    for (const id of CHECK_IDS) {
      if (!(id in r.results)) continue;
      const item = el("li", "history-check");
      item.dataset.state = r.results[id];
      item.append(el("span", "history-check-name", t.checks[id]), el("span", "history-check-state", t.states[r.results[id]]));
      checks.append(item);
    }
    li.append(checks);
    list.append(li);
  }
}

async function initHistoryPage() {
  const root = document.querySelector("[data-history-page]");
  if (!root) return;
  const lang = pageLang();
  const t = historyCopy[lang];
  const status = root.querySelector("#historyStatus");
  const say = (text) => { if (status) status.textContent = text; };
  const store = await openHistoryStore(window);
  let records = [];
  const reload = async () => {
    const res = await store.list();
    records = res.records;
    if (!res.ok && store.kind === "none") {
      root.querySelector("#historyEmpty").hidden = false;
      root.querySelector("#historyEmptyText").textContent = t.loadFailed;
      root.querySelector("#historyActions").hidden = true;
      return;
    }
    renderList(root, records, lang);
  };
  await reload();

  const exportBtn = root.querySelector("#historyExport");
  exportBtn?.addEventListener("click", () => {
    try {
      const blob = new Blob([exportJson(records)], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = el("a");
      a.href = url;
      a.download = "veritasvpn-privacy-history.json";
      document.body.append(a);
      a.click();
      a.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      say(t.exported);
    } catch {
      say(t.exportFailed);
    }
  });

  const deleteBtn = root.querySelector("#historyDelete");
  const confirmBox = root.querySelector("#historyConfirm");
  deleteBtn?.addEventListener("click", () => {
    confirmBox.hidden = false;
    deleteBtn.hidden = true;
    root.querySelector("#historyConfirmYes")?.focus();
  });
  root.querySelector("#historyConfirmNo")?.addEventListener("click", () => {
    confirmBox.hidden = true;
    deleteBtn.hidden = false;
    deleteBtn.focus();
  });
  root.querySelector("#historyConfirmYes")?.addEventListener("click", async () => {
    const res = await store.clear();
    confirmBox.hidden = true;
    deleteBtn.hidden = false;
    say(res.ok ? t.deleted : t.deleteFailed);
    await reload();
  });
}

if (typeof document !== "undefined") {
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", () => { void initHistoryPage(); });
  else void initHistoryPage();
}
