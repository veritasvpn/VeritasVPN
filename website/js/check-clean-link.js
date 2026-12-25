// Tracking-link cleaner (zero-cost features plan, item 12).
// Pure string logic, unit-tested in Node. Never fetches the pasted link.

// Exact parameter names (lower case) that exist only to track clicks or campaigns.
const TRACKING_EXACT = new Set([
  "fbclid", "gclid", "gclsrc", "dclid", "gbraid", "wbraid", "gad_source", "gad_campaignid", "srsltid",
  "msclkid", "mc_eid", "mc_cid", "igshid", "igsh", "ttclid", "twclid", "yclid", "_openstat",
  "si", "feature", "pp", "ref_src", "ref_url", "refsrc", "s_cid", "scid", "cmpid", "campaign_id",
  "oly_anon_id", "oly_enc_id", "vero_id", "vero_conv", "_hsenc", "_hsmi", "__hssc", "__hstc", "__hsfp",
  "hsctatracking", "mkt_tok", "ml_subscriber", "ml_subscriber_hash", "wickedid", "rb_clickid",
  "irclickid", "irgwc", "cjevent", "awc", "zanpid", "spm", "scm", "trk", "trkcampaign", "trkinfo",
  "li_fat_id", "epik", "sccid", "s_kwcid", "ef_id", "yclid", "ysclid", "_openstat", "fb_action_ids",
  "fb_action_types", "fb_source", "action_object_map", "action_type_map", "action_ref_map",
  "gs_l", "ved", "ei", "usg", "sa", "source", "ust", "opi", "sca_esv", "sxsrf", "uact", "gs_lp",
  "ncid", "cmpid", "ns_mchannel", "ns_source", "ns_campaign", "ns_linkname", "ns_fee",
  "xtor", "xtref", "at_medium", "at_campaign", "at_custom1", "at_custom2", "at_custom3", "at_custom4",
  "ito", "itm_source", "itm_medium", "itm_campaign", "icid", "intcmp", "icn", "ncid",
  "share_id", "shareid", "share_source", "share_medium", "shared_from", "sharing_channel",
  "sender_device", "sender_web_id", "is_from_webapp", "checksum", "sec_uid", "u_code",
  "_branch_match_id", "_branch_referrer", "fb_ref", "soc_src", "soc_trk", "wt_mc", "wt_zmc",
  "pk_campaign", "pk_kwd", "pk_source", "pk_medium", "piwik_campaign", "piwik_kwd",
  "matomo_campaign", "matomo_kwd", "mtm_campaign", "mtm_kwd", "mtm_source", "mtm_medium",
  "hsa_acc", "hsa_cam", "hsa_grp", "hsa_ad", "hsa_src", "hsa_tgt", "hsa_kw", "hsa_mt", "hsa_net", "hsa_ver",
  "dm_i", "dm_t", "trk_contact", "trk_msg", "trk_module", "trk_sid", "mc_phishing_protection_id",
  "oly_anon_id", "guce_referrer", "guce_referrer_sig", "guccounter", "soc_trk", "__twitter_impression",
  "ref", "ref_", "referrer", "referer", "spm_id_from", "algo_pvid", "btsid", "ws_ab_test",
  "pd_rd_r", "pd_rd_w", "pd_rd_wg", "pd_rd_i", "pf_rd_p", "pf_rd_r", "pf_rd_s", "pf_rd_t", "pf_rd_i", "pf_rd_m",
  "_encoding", "psc", "content-id", "dib", "dib_tag", "qid", "sr", "sprefix", "crid", "keywords",
  "th", "linkcode", "camp", "creative", "creativeasin", "ascsubtag", "smid",
]);

// Prefixes that mark tracking parameters.
const TRACKING_PREFIX = ["utm_", "pk_", "piwik_", "matomo_", "mtm_", "hsa_", "oly_", "vero_", "ga_", "_ga", "mc_", "ns_", "at_"];

// Hosts where "si" / "feature" / "pp" are share-tracking ids. On other hosts those short names can be functional.
const SHARE_ID_HOSTS = [/(^|\.)youtube\.com$/, /(^|\.)youtu\.be$/, /(^|\.)spotify\.com$/, /(^|\.)reddit\.com$/];
const HOST_ONLY = new Set(["si", "feature", "pp", "ref", "ref_", "source", "keywords", "sr", "qid", "th", "psc", "_encoding", "dib", "dib_tag", "sprefix", "crid", "linkcode", "camp", "creative", "creativeasin", "smid", "content-id", "ascsubtag", "sa", "ved", "ei", "usg", "ust", "opi", "sca_esv", "sxsrf", "uact", "gs_l", "gs_lp", "checksum", "referrer", "referer"]);
const AMAZON = /(^|\.)amazon\.[a-z.]+$/;
const GOOGLE = /(^|\.)google\.[a-z.]+$/;

function hostMatches(host, list) { return list.some((re) => re.test(host)); }

export function isTrackingParam(name, host) {
  const n = String(name).toLowerCase();
  const h = String(host || "").toLowerCase();
  if (HOST_ONLY.has(n)) {
    if (n === "si" || n === "feature" || n === "pp") return hostMatches(h, SHARE_ID_HOSTS);
    if (AMAZON.test(h)) return true;
    if (GOOGLE.test(h)) return ["sa", "ved", "ei", "usg", "source", "ust", "opi", "sca_esv", "sxsrf", "uact", "gs_l", "gs_lp"].includes(n);
    return false;
  }
  if (TRACKING_EXACT.has(n)) return true;
  return TRACKING_PREFIX.some((p) => n.startsWith(p));
}

function splitQuery(search) {
  const q = search.startsWith("?") ? search.slice(1) : search;
  if (!q) return [];
  return q.split("&").filter((p) => p.length > 0).map((p) => {
    const eq = p.indexOf("=");
    const rawName = eq < 0 ? p : p.slice(0, eq);
    let name = rawName;
    try { name = decodeURIComponent(rawName.replace(/\+/g, " ")); } catch { /* keep raw */ }
    return { raw: p, name, value: eq < 0 ? "" : p.slice(eq + 1) };
  });
}

function decodeValue(v) {
  try { return decodeURIComponent(v.replace(/\+/g, " ")); } catch { return v; }
}

/** Unwrap known redirect wrappers: l.facebook.com/l.php?u=, google.com/url?q=|url=, l.instagram.com, away.vk.com, youtube redirect, out.reddit.com, href.li, t.umblr, slack. */
export function unwrapRedirect(url) {
  const host = url.hostname.toLowerCase();
  const path = url.pathname;
  const params = splitQuery(url.search);
  const get = (k) => { const p = params.find((x) => x.name === k); return p ? decodeValue(p.value) : null; };
  let target = null;
  if (/^l[a-z]*\.facebook\.com$/.test(host) || host === "lm.facebook.com" || host === "l.facebook.com") target = get("u");
  else if (/^l\.instagram\.com$/.test(host)) target = get("u");
  else if (/^l\.messenger\.com$/.test(host)) target = get("u");
  else if (GOOGLE.test(host) && path === "/url") target = get("q") || get("url");
  else if (/(^|\.)youtube\.com$/.test(host) && path === "/redirect") target = get("q");
  else if (host === "out.reddit.com") target = get("url");
  else if (/^away\.vk\.(com|ru)$/.test(host)) target = get("to");
  else if (host === "href.li" || host === "anonym.to") target = decodeValue(url.search.slice(1)) || null;
  else if (host === "www.linkedin.com" && path.startsWith("/redir/redirect")) target = get("url");
  else if (host === "slack-redir.net" || host === "t.umblr.com") target = get("url");
  else if (host === "steamcommunity.com" && path === "/linkfilter/") target = get("u");
  if (!target) return null;
  if (!/^https?:\/\//i.test(target)) {
    if (/^https?%3a/i.test(target)) target = decodeValue(target);
    else return null;
  }
  try { return new URL(target); } catch { return null; }
}

/** Clean one link. Returns { ok, input, url, removed: [{name, value}], unwrapped: [hosts], reason }. */
export function cleanLink(input) {
  const raw = String(input || "").trim();
  if (!raw) return { ok: false, reason: "empty" };
  let candidate = raw;
  if (!/^[a-z][a-z0-9+.-]*:/i.test(candidate)) candidate = "https://" + candidate;
  let url;
  try { url = new URL(candidate); } catch { return { ok: false, reason: "invalid" }; }
  if (url.protocol !== "http:" && url.protocol !== "https:") return { ok: false, reason: "scheme" };
  if (!url.hostname || !url.hostname.includes(".")) {
    if (url.hostname !== "localhost") return { ok: false, reason: "invalid" };
  }
  const unwrapped = [];
  for (let depth = 0; depth < 5; depth++) {
    const next = unwrapRedirect(url);
    if (!next || (next.protocol !== "http:" && next.protocol !== "https:")) break;
    unwrapped.push(url.hostname);
    url = next;
  }
  const removed = [];
  const kept = [];
  for (const p of splitQuery(url.search)) {
    if (isTrackingParam(p.name, url.hostname)) removed.push({ name: p.name, value: decodeValue(p.value) });
    else kept.push(p.raw);
  }
  // Amazon product links: keep only the product path (/dp/ASIN), drop /ref=... path segments.
  let path = url.pathname;
  if (AMAZON.test(url.hostname.toLowerCase())) {
    const m = path.match(/^(.*?\/(?:dp|gp\/product|gp\/aw\/d)\/[A-Z0-9]{10})(?:\/.*)?$/i);
    if (m && m[1] !== path) {
      removed.push({ name: "ref (path)", value: path.slice(m[1].length) });
      path = m[1];
    }
  }
  // Tracking fragments such as #:~:text= are left alone; fragments like #xtor= or #utm_ are rare.
  let hash = url.hash;
  if (/^#(?:utm_|fbclid|xtor)/i.test(hash)) { removed.push({ name: hash.slice(1).split("=")[0] + " (fragment)", value: hash }); hash = ""; }
  const search = kept.length ? "?" + kept.join("&") : "";
  const clean = url.origin + path + search + hash;
  return { ok: true, input: raw, url: clean, removed, unwrapped, changed: clean !== raw };
}

/** Clean a block of text that may contain several links (one per line or separated by spaces). */
export function cleanText(text) {
  const lines = String(text || "").split(/\r?\n/);
  return lines.map((line) => {
    const trimmed = line.trim();
    if (!trimmed) return { line, results: [] };
    const tokens = trimmed.split(/\s+/);
    return { line, results: tokens.map((t) => cleanLink(t)) };
  });
}

// ---------- Page wiring ----------

const COPY = {
  en: {
    empty: "Paste a link first.",
    invalid: "That does not look like a web link. Paste a full address, such as https://example.com/page.",
    scheme: "Only web links that start with http:// or https:// can be cleaned.",
    removedN: (n) => "Removed " + n + (n === 1 ? " tracking parameter." : " tracking parameters."),
    none: "No tracking parameters were found. The link is already clean.",
    unwrapped: "Unwrapped a redirect through ",
    copied: "Copied the clean link.",
    copyFail: "Copying did not work in this browser. The clean link is selected, so you can copy it with your keyboard.",
    multi: (n) => "Cleaned " + n + " links.",
  },
  es: {
    empty: "Primero pega un enlace.",
    invalid: "Eso no parece un enlace web. Pega una dirección completa, como https://ejemplo.com/pagina.",
    scheme: "Solo se pueden limpiar enlaces web que empiezan por http:// o https://.",
    removedN: (n) => (n === 1 ? "Se eliminó 1 parámetro de seguimiento." : "Se eliminaron " + n + " parámetros de seguimiento."),
    none: "No se encontraron parámetros de seguimiento. El enlace ya está limpio.",
    unwrapped: "Se quitó una redirección a través de ",
    copied: "Enlace limpio copiado.",
    copyFail: "Este navegador no permitió copiar. El enlace limpio está seleccionado, así que puedes copiarlo con el teclado.",
    multi: (n) => "Se limpiaron " + n + " enlaces.",
  },
};

async function copyText(text, fallbackEl) {
  try {
    if (navigator.clipboard && window.isSecureContext) { await navigator.clipboard.writeText(text); return true; }
  } catch { /* fall through */ }
  try {
    if (fallbackEl) {
      fallbackEl.focus();
      fallbackEl.select();
      return document.execCommand("copy");
    }
  } catch { /* ignore */ }
  return false;
}

function initPage() {
  const root = document.querySelector("[data-link-tool]");
  if (!root) return;
  const lang = document.documentElement.lang === "es" ? "es" : "en";
  const t = COPY[lang];
  const form = root.querySelector("#ptForm");
  const input = root.querySelector("#ptInput");
  const status = root.querySelector("#ptStatus");
  const result = root.querySelector("#ptResult");
  const out = root.querySelector("#ptOutput");
  const removedList = root.querySelector("#ptRemoved");
  const summary = root.querySelector("#ptSummary");
  const unwrap = root.querySelector("#ptUnwrapped");
  const copyBtn = root.querySelector("#ptCopy");
  const copyStatus = root.querySelector("#ptCopyStatus");

  function run() {
    const lines = input.value.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    copyStatus.textContent = "";
    if (!lines.length) { status.textContent = t.empty; status.dataset.tone = "bad"; result.hidden = true; return; }
    const results = lines.map((l) => cleanLink(l));
    const bad = results.find((r) => !r.ok);
    if (bad && results.length === 1) {
      status.textContent = t[bad.reason] || t.invalid;
      status.dataset.tone = "bad";
      result.hidden = true;
      return;
    }
    const good = results.filter((r) => r.ok);
    if (!good.length) { status.textContent = t.invalid; status.dataset.tone = "bad"; result.hidden = true; return; }
    out.value = good.map((r) => r.url).join("\n");
    removedList.replaceChildren();
    let count = 0;
    const unwrapped = [];
    for (const r of good) {
      for (const p of r.removed) {
        count++;
        const li = document.createElement("li");
        const code = document.createElement("code");
        code.textContent = p.name;
        li.append(code);
        if (p.value && !/path|fragment/.test(p.name)) {
          const v = document.createElement("span");
          v.className = "pt-removed-value";
          v.textContent = " = " + (p.value.length > 60 ? p.value.slice(0, 60) + "…" : p.value);
          li.append(v);
        }
        removedList.append(li);
      }
      unwrapped.push(...r.unwrapped);
    }
    removedList.hidden = count === 0;
    const parts = [];
    if (good.length > 1) parts.push(t.multi(good.length));
    parts.push(count ? t.removedN(count) : t.none);
    summary.textContent = parts.join(" ");
    unwrap.hidden = unwrapped.length === 0;
    unwrap.textContent = unwrapped.length ? t.unwrapped + [...new Set(unwrapped)].join(", ") + "." : "";
    status.textContent = "";
    status.dataset.tone = "";
    result.hidden = false;
    result.dataset.removed = String(count);
  }

  form.addEventListener("submit", (e) => { e.preventDefault(); run(); });
  input.addEventListener("paste", () => { window.setTimeout(run, 0); });
  copyBtn.addEventListener("click", async () => {
    const ok = await copyText(out.value, out);
    copyStatus.textContent = ok ? t.copied : t.copyFail;
    if (!ok) { out.focus(); out.select(); }
  });
  const clear = root.querySelector("#ptClear");
  if (clear) clear.addEventListener("click", () => { input.value = ""; result.hidden = true; status.textContent = ""; input.focus(); });
}

if (typeof document !== "undefined") initPage();
