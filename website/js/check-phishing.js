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
import {
  toolLang,
  setRunState,
  renderSteps,
  hideSteps,
  showTileSkeletons,
  renderTiles,
  setVerdict,
} from "/js/check-ui.js?v=tool1";
import { toolCopy } from "/js/check-tool-copy.js?v=tool3";
import { toolCopy7 } from "/js/check-tool-copy7.js?v=tool3";
import { createHumanCheck } from "/js/check-human.js?v=tool3";
import { toResultState } from "/js/check-history.js";

const root = document.querySelector(".tool-page");
const form = document.getElementById("phishingForm");
const input = document.getElementById("url");
const button = document.getElementById("runCheck");
const status = document.getElementById("status");
const verdictCard = document.getElementById("outcome");
const results = document.getElementById("results");
const steps = document.getElementById("steps");
const meterValue = document.getElementById("meterValue");
const signalsList = document.getElementById("signals");
const signalsTitle = document.getElementById("signalsTitle");
const detailsTitle = document.getElementById("detailsTitle");

const lang = toolLang();
const T = { ...toolCopy[lang], ...toolCopy7[lang] };

/** Finding codes from the phishing checker, grouped into the rows the page shows. */
const SIGNAL_GROUPS = [
  ["https", ["no_https"]],
  ["address", ["ip_address_host"]],
  ["lookalike", ["punycode", "brand_lookalike", "many_hyphens"]],
  ["structure", ["many_subdomains", "long_url", "encoded_url"]],
  ["wording", ["credential_language"]],
  ["certificate", ["tls_unverified", "tls_expiring"]],
];
const RISK = { no_obvious_signals: ["low", "ok"], suspicious: ["medium", "warn"], high_risk: ["high", "warn"] };

const human = createHumanCheck({
  el: document.getElementById("phishingTurnstile"),
  card: document.getElementById("humanCard"),
  note: document.getElementById("humanNote"),
  button,
  t: T.human,
  lang,
});

function titleCase(value) {
  return String(value || "").replaceAll("_", " ").replace(/\b\w/g, (letter) => letter.toUpperCase());
}

/** The server sends a fixed English sentence and a stable code. Show the copy for that code. */
function findingText(finding, t) {
  const template = t.findings[finding.code];
  if (!template) return pageLang() === "en" ? finding.message : t.findingOther;
  const brand = /mentions (.+?) but is not an official/.exec(String(finding.message || ""));
  return fillCopy(template, { brand: brand ? brand[1] : "" });
}

function renderSignals(data) {
  if (!signalsList) return;
  const tp = T.phishing;
  const codes = new Set((data.findings || []).map((f) => f.code));
  signalsList.replaceChildren();
  SIGNAL_GROUPS.forEach(([key, group], i) => {
    const hit = group.some((c) => codes.has(c));
    const unknown = !hit && key === "certificate" && !data.tls;
    const li = document.createElement("li");
    li.className = "tool-signal";
    li.dataset.state = hit ? "warn" : unknown ? "unknown" : "ok";
    li.style.setProperty("--i", String(i));
    const mark = document.createElement("span");
    mark.className = "tool-signal-mark";
    mark.setAttribute("aria-hidden", "true");
    mark.textContent = hit ? "!" : unknown ? "–" : "✓";
    const name = document.createElement("span");
    name.className = "tool-signal-name";
    name.textContent = tp.signals[key];
    const value = document.createElement("span");
    value.className = "tool-signal-value";
    value.textContent = hit ? tp.signalWarn : unknown ? tp.signalUnknown : tp.signalOk;
    li.append(mark, name, value);
    signalsList.append(li);
  });
  if (signalsTitle) signalsTitle.hidden = false;
}

function clearOutput() {
  results.classList.remove("is-loading");
  results.replaceChildren();
  signalsList?.replaceChildren();
  if (signalsTitle) signalsTitle.hidden = true;
  if (detailsTitle) detailsTitle.hidden = true;
  if (root) delete root.dataset.risk;
}

form?.addEventListener("submit", async (event) => {
  event.preventDefault();
  const copy = checkCopy();
  const t = copy.phishing;
  const tp = T.phishing;
  const url = input.value.trim();
  human.setBusy(true);
  setCheckBusy(button, true, t.busy);
  setRunState(root, "checking");
  setVerdict(verdictCard, null);
  clearOutput();
  if (meterValue) meterValue.textContent = tp.levels.checking;
  showTileSkeletons(results, 3);
  renderSteps(steps, tp.steps, 0, T);
  setStatus(status, "running", t.running);
  try {
    await human.ensure();
    if (human.enabled && !human.token()) {
      throw checkError("verifyNeeded");
    }
    renderSteps(steps, tp.steps, 1, T);
    const data = await fetchJson("https://api.veritasvpn.cloud/api/v1/phishing/check", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url, turnstile_token: human.token() || undefined }),
    });
    renderSteps(steps, tp.steps, 2, T);
    const verdict = t.verdicts[data.verdict] || t.verdicts.suspicious;
    const [level, runState] = RISK[data.verdict] || RISK.suspicious;
    if (root) root.dataset.risk = level;
    if (meterValue) meterValue.textContent = tp.levels[level];
    renderSignals(data);
    const tiles = [
      { label: t.labels.assessment, value: verdict.label },
      { label: t.labels.host, value: data.hostname, copy: Boolean(data.hostname) },
      { label: t.labels.ips, value: (data.resolvedIps || []).join(", ") || t.notAvailable },
    ];
    if (data.tls) {
      tiles.push({
        label: t.labels.tls,
        value: data.tls.verified ? (data.tls.issuer ? fillCopy(t.tlsVerifiedBy, { issuer: data.tls.issuer }) : t.tlsVerified) : t.tlsUnverified,
      });
      if (data.tls.expiresAt) {
        tiles.push({ label: t.labels.expires, value: new Date(data.tls.expiresAt).toLocaleString(pageLang()) });
      }
    }
    for (const finding of data.findings || []) {
      tiles.push({ label: t.severity[finding.severity] || titleCase(finding.severity), value: findingText(finding, t) });
    }
    tiles.push({ label: t.labels.privacy, value: t.notice });
    if (detailsTitle) detailsTitle.hidden = false;
    renderTiles(results, tiles, T);
    setRunState(root, runState);
    setStatus(status, verdict.state, verdict.label);
    setVerdict(verdictCard, { state: runState, title: verdict.label, body: verdict.body, history: { tool: "phishing", results: { phishing: toResultState(runState) }, vpnMatch: null } });
  } catch (error) {
    const message = describeCheckError(error, copy);
    clearOutput();
    if (meterValue) meterValue.textContent = tp.levels.ready;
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
