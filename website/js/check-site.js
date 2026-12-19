/* "What does this site know about me?" scanner (plan v2, A3b). */

import {
  checkCopy,
  checkError,
  describeCheckError,
  fetchJson,
  fillCopy,
  pageLang,
  setCheckBusy,
  setStatus,
} from "/js/check-common.js";
import { toolCopy } from "/js/check-tool-copy.js?v=tool3";
import { toolCopy7 } from "/js/check-tool-copy7.js?v=site1";
import {
  hideSteps,
  renderSteps,
  renderTiles,
  setRunState,
  setVerdict,
  showTileSkeletons,
} from "/js/check-ui.js?v=retest1";
import { createHumanCheck } from "/js/check-human.js?v=tool3";
import { toResultState } from "/js/check-history.js?v=history1";

const lang = pageLang();
const T = { ...toolCopy[lang], ...toolCopy7[lang] };

const root = document.getElementById("main");
const form = document.getElementById("siteForm");
const input = document.getElementById("url");
const button = document.getElementById("runCheck");
const status = document.getElementById("status");
const steps = document.getElementById("steps");
const verdictCard = document.getElementById("outcome");
const scopeNotice = document.getElementById("scopeNotice");
const signalsTitle = document.getElementById("signalsTitle");
const signalsList = document.getElementById("signals");
const detailsTitle = document.getElementById("detailsTitle");
const results = document.getElementById("results");
const meterValue = document.getElementById("meterValue");

const human = createHumanCheck({
  el: document.getElementById("siteTurnstile"),
  card: document.getElementById("humanCard"),
  note: document.getElementById("humanNote"),
  button,
  t: T.human,
  lang,
});

function normalizeInputUrl(raw) {
  const trimmed = String(raw || "").trim();
  if (!trimmed) return "";
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(trimmed)) return trimmed;
  return "https://" + trimmed;
}

function classifyPosture(data) {
  if (!data.https || data.trackerCount >= 4) return ["heavy", "high", "warn"];
  const missingSecurity = !data.hsts || !data.headers?.csp;
  if (data.trackerCount > 0 || data.cookieCount > 0 || missingSecurity) return ["some", "medium", "warn"];
  return ["clean", "low", "ok"];
}

function formatCookie(c) {
  const flags = [];
  if (c.secure) flags.push("Secure");
  if (c.httpOnly) flags.push("HttpOnly");
  if (c.sameSite) flags.push("SameSite=" + c.sameSite);
  return flags.length ? c.name + " (" + flags.join(", ") + ")" : c.name;
}

function renderSignals(data) {
  if (!signalsList) return;
  const ts = T.site;
  const rows = [
    ["https", data.https ? "ok" : "warn", data.https ? ts.signalOk : ts.signalWarn],
    ["hsts", data.hsts ? "ok" : "warn", data.hsts ? ts.signalOk : ts.signalWarn],
    ["csp", data.headers?.csp ? "ok" : "warn", data.headers?.csp ? ts.signalOk : ts.signalWarn],
    ["referrerPolicy", data.headers?.referrerPolicy ? "ok" : "warn", data.headers?.referrerPolicy ? ts.signalOk : ts.signalWarn],
    ["permissionsPolicy", data.headers?.permissionsPolicy ? "ok" : "warn", data.headers?.permissionsPolicy ? ts.signalOk : ts.signalWarn],
    ["cookies", data.cookieCount === 0 ? "ok" : "warn", data.cookieCount === 0 ? ts.signalNone : fillCopy(ts.signalFound, { n: data.cookieCount })],
    ["trackers", data.trackerCount === 0 ? "ok" : "warn", data.trackerCount === 0 ? ts.signalNone : fillCopy(ts.signalFound, { n: data.trackerCount })],
  ];
  signalsList.replaceChildren();
  rows.forEach(([key, state, label], i) => {
    const li = document.createElement("li");
    li.className = "tool-signal";
    li.dataset.state = state;
    li.style.setProperty("--i", String(i));
    const mark = document.createElement("span");
    mark.className = "tool-signal-mark";
    mark.setAttribute("aria-hidden", "true");
    mark.textContent = state === "ok" ? "✓" : "!";
    const name = document.createElement("span");
    name.className = "tool-signal-name";
    name.textContent = ts.signals[key];
    const value = document.createElement("span");
    value.className = "tool-signal-value";
    value.textContent = label;
    li.append(mark, name, value);
    signalsList.append(li);
  });
  if (signalsTitle) signalsTitle.hidden = false;
}

function clearOutput() {
  results.classList.remove("is-loading");
  results.replaceChildren();
  signalsList?.replaceChildren();
  if (scopeNotice) scopeNotice.hidden = true;
  if (signalsTitle) signalsTitle.hidden = true;
  if (detailsTitle) detailsTitle.hidden = true;
  if (root) delete root.dataset.risk;
}

form?.addEventListener("submit", async (event) => {
  event.preventDefault();
  const copy = checkCopy();
  const t = copy.site;
  const ts = T.site;
  const url = normalizeInputUrl(input.value);
  human.setBusy(true);
  setCheckBusy(button, true, t.busy);
  setRunState(root, "checking");
  setVerdict(verdictCard, null);
  clearOutput();
  if (meterValue) meterValue.textContent = ts.levels.checking;
  showTileSkeletons(results, 4);
  renderSteps(steps, ts.steps, 0, T);
  setStatus(status, "running", t.running);
  try {
    await human.ensure();
    if (human.enabled && !human.token()) {
      throw checkError("verifyNeeded");
    }
    renderSteps(steps, ts.steps, 1, T);
    const data = await fetchJson("/api/check/site", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url, turnstile_token: human.token() || undefined }),
    });
    renderSteps(steps, ts.steps, 2, T);

    const [verdictKey, level, runState] = classifyPosture(data);
    const verdict = t.verdicts[verdictKey];
    if (root) root.dataset.risk = level;
    if (meterValue) meterValue.textContent = ts.levels[level];

    renderSignals(data);

    const presentHeaders = [];
    if (data.headers?.csp) presentHeaders.push("Content-Security-Policy");
    if (data.headers?.referrerPolicy) presentHeaders.push("Referrer-Policy");
    if (data.headers?.permissionsPolicy) presentHeaders.push("Permissions-Policy");

    const cookies = Array.isArray(data.cookies) ? data.cookies : [];
    const cookieList = cookies.length
      ? cookies.slice(0, 12).map(formatCookie).join(", ") + (cookies.length > 12 ? " " + fillCopy(t.more, { n: cookies.length - 12 }) : "")
      : t.noCookies;

    const hosts = Array.isArray(data.thirdPartyHosts) ? data.thirdPartyHosts : [];
    const trackers = hosts.filter((h) => h.tracker);
    const others = hosts.filter((h) => !h.tracker);

    const trackerList = trackers.length
      ? trackers
          .slice(0, 15)
          .map((h) => h.host + " — " + h.tracker.name + " (" + (t.categories[h.tracker.category] || h.tracker.category) + ")")
          .join(", ") + (trackers.length > 15 ? " " + fillCopy(t.more, { n: trackers.length - 15 }) : "")
      : t.noTrackers;

    const otherList = others.length
      ? others
          .slice(0, 15)
          .map((h) => h.host + (Array.isArray(h.tags) && h.tags.length ? " (" + h.tags.join(", ") + ")" : ""))
          .join(", ") + (others.length > 15 ? " " + fillCopy(t.more, { n: others.length - 15 }) : "")
      : t.noOtherThirdParty;

    const transportText = data.https ? (data.hsts ? t.httpsWithHsts : t.httpsNoHsts) : t.httpOnly;
    const scopeParts = [t.firstLoadNotice];
    if (!data.isHtml) scopeParts.push(t.notHtmlNotice);
    if (data.truncated) scopeParts.push(t.truncatedNotice);

    if (scopeNotice) {
      scopeNotice.textContent = scopeParts.join(" ");
      scopeNotice.hidden = false;
    }

    const tiles = [
      { label: t.labels.finalHost, value: data.finalHost, copy: Boolean(data.finalHost) },
      { label: t.labels.transport, value: transportText },
      { label: t.labels.securityHeaders, value: presentHeaders.length ? presentHeaders.join(", ") : t.none },
      { label: t.labels.cookies, value: cookieList },
      { label: t.labels.trackers, value: trackerList },
      { label: t.labels.otherThirdParty, value: otherList },
      { label: t.labels.scope, value: scopeParts.join(" ") },
      { label: t.labels.privacy, value: t.privacyNotice },
    ];
    if (detailsTitle) detailsTitle.hidden = false;
    renderTiles(results, tiles, T);

    const bodyText = fillCopy(verdict.body, {
      host: data.finalHost || "",
      cookies: data.cookieCount || 0,
      trackers: data.trackerCount || 0,
      thirdParty: data.thirdPartyCount || 0,
    });
    setRunState(root, runState);
    setStatus(status, verdict.state, verdict.title);
    setVerdict(verdictCard, {
      state: runState,
      title: verdict.title,
      body: bodyText,
      history: { tool: "site", results: { site: toResultState(runState) }, vpnMatch: null },
    });
  } catch (error) {
    const message = describeCheckError(error, copy);
    clearOutput();
    if (meterValue) meterValue.textContent = ts.levels.ready;
    setRunState(root, "bad");
    setStatus(status, "bad", message);
    setVerdict(verdictCard, {
      state: "bad",
      title: T.errorTitle,
      body: message + " " + t.failBody,
      actions: [{ label: T.tryAgain, primary: true, onClick: () => { input?.focus(); input?.scrollIntoView({ block: "center" }); } }],
    });
  } finally {
    hideSteps(steps);
    human.reset();
    setCheckBusy(button, false);
    human.setBusy(false);
  }
});
