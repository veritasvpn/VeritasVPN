import {
  setStatus,
  setCheckBusy,
  checkCopy,
  describeCheckError,
} from "/js/check-common.js";
import { connectionLine, formatResolvers, formatWebRtc, verdictText } from "/js/check-verdict.js";
import { collectLeakSignals } from "/js/check-leak.js";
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
import { toolCopy6 } from "/js/check-tool-copy6.js?v=tool3";
import { toResultState } from "/js/check-history.js";

const VERDICT_STATE = { ok: "ok", warn: "warn", bad: "warn" };

export function formatCountry(code, lang, fallback) {
  const clean = typeof code === "string" ? code.trim().toUpperCase() : "";
  if (!clean) return fallback || "";
  try {
    const label = new Intl.DisplayNames([lang || "en"], { type: "region" }).of(clean);
    if (label && label !== clean) return label;
  } catch {
    // Fall back to the two-letter region code when Intl.DisplayNames is unavailable.
  }
  return clean;
}

function setLane(lanes, key, state, text, index) {
  const lane = lanes && lanes.querySelector('[data-lane="' + key + '"]');
  if (!lane) return;
  lane.dataset.state = state;
  lane.style.setProperty("--i", String(index || 0));
  const value = lane.querySelector(".tool-lane-value");
  if (value) value.textContent = text;
}

function laneResults(signals, tv) {
  const v = tv.values;
  const conn = signals.connection.state;
  const dnsKind = signals.verdict.dns;
  return [
    ["address", conn === "connected" ? "ok" : conn === "not_detected" ? "warn" : "neutral", v.address[conn === "connected" ? "ok" : conn === "not_detected" ? "warn" : "neutral"]],
    ["dns", dnsKind === "cf_google" ? "ok" : dnsKind === "other" ? "warn" : "neutral", v.dns[dnsKind === "cf_google" ? "ok" : dnsKind === "other" ? "warn" : dnsKind === "public" ? "public" : "none"]],
    ["webrtc", signals.verdict.publicWebRtc ? "warn" : "ok", v.webrtc[signals.verdict.publicWebRtc ? "warn" : "ok"]],
    ["ipv6", signals.verdict.ipv6Mismatch ? "warn" : "ok", v.ipv6[signals.verdict.ipv6Mismatch ? "warn" : "ok"]],
  ];
}

function init() {
  const root = document.querySelector(".tool-page");
  const status = document.getElementById("status");
  const results = document.getElementById("results");
  const verdictCard = document.getElementById("outcome");
  const btn = document.getElementById("runCheck");
  const steps = document.getElementById("steps");
  const lanes = document.getElementById("lanes");
  if (!btn) return;

  async function run() {
    const lang = toolLang();
    const copy = checkCopy();
    const t = { ...toolCopy[lang], ...toolCopy6[lang] };
    const tv = t.vpn;
    setRunState(root, "checking");
    setCheckBusy(btn, true, copy.vpn.busy);
    setVerdict(verdictCard, null);
    showTileSkeletons(results, 7);
    ["address", "dns", "webrtc", "ipv6"].forEach((k, i) => setLane(lanes, k, "checking", tv.laneChecking, i));
    renderSteps(steps, tv.steps, 0, t);
    setStatus(status, "running", copy.vpn.collect);
    try {
      const signals = await collectLeakSignals((done, total) => {
        renderSteps(steps, tv.steps, 1, t);
        setStatus(status, "running", copy.vpn.dns, { progress: done, total });
      });
      renderSteps(steps, tv.steps, 2, t);
      const text = verdictText(signals.verdict, copy);
      const state = VERDICT_STATE[text.state] || "neutral";
      laneResults(signals, tv).forEach(([k, s, label], i) => setLane(lanes, k, s, label, i));
      const labels = copy.vpn.labels;
      renderTiles(results, [
        { label: labels.veritas, value: connectionLine(signals.connection.state, signals.connection.exits.length, copy) },
        { label: labels.ip, value: signals.ipInfo.ip || copy.notReported, copy: Boolean(signals.ipInfo.ip), sensitive: true },
        { label: labels.country, value: formatCountry(signals.ipInfo.country, lang, copy.notReported) },
        { label: labels.network, value: signals.ipInfo.asOrganization || copy.notReported },
        { label: labels.dns, value: formatResolvers(signals.dns.resolvers, copy) },
        { label: labels.webrtc, value: formatWebRtc(signals.webRtc, copy) },
        { label: labels.ipv6, value: signals.ipv6 || copy.ipv6None },
      ], t);
      setRunState(root, state);
      setStatus(status, text.state, text.status);
      const laneRows = laneResults(signals, tv);
      setVerdict(verdictCard, {
        state,
        title: text.status,
        body: text.body,
        actions: (text.links || []).map((l) => ({ label: l.label, href: l.href })),
        history: {
          tool: "vpn",
          results: Object.fromEntries(laneRows.map(([k, s]) => [k, toResultState(s)])),
          vpnMatch: signals.connection.state === "connected" ? true : signals.connection.state === "not_detected" ? false : null,
        },
      });
    } catch (err) {
      const message = describeCheckError(err, copy);
      results.classList.remove("is-loading");
      results.replaceChildren();
      ["address", "dns", "webrtc", "ipv6"].forEach((k, i) => setLane(lanes, k, "idle", tv.laneIdle, i));
      setRunState(root, "bad");
      setStatus(status, "bad", message);
      setVerdict(verdictCard, { state: "bad", title: t.errorTitle, body: message, actions: [{ label: t.tryAgain, primary: true, onClick: () => void run() }] });
    } finally {
      hideSteps(steps);
      setCheckBusy(btn, false);
    }
  }

  btn.addEventListener("click", () => void run());
}

if (typeof document !== "undefined") init();
