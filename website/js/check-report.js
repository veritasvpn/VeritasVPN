import {
  setStatus,
  setCheckBusy,
  collectBrowserFacts,
  checkCopy,
  describeCheckError,
} from "/js/check-common.js";
import { renderIpMap } from "/js/check-map.js?v=reportfix1";
import {
  connectionLine,
  formatResolvers,
  formatWebRtc,
  verdictText,
  reportAreas,
  reportCount,
  reportStandOut,
  reportSnapshot,
  reportCompare,
} from "/js/check-verdict.js";
import { collectLeakSignals } from "/js/check-leak.js";
import { toResultState } from "/js/check-history.js";
import {
  fill,
  toolLang,
  formatLocalTime,
  setRunState,
  renderSteps,
  setStepProgress,
  hideSteps,
  showTileSkeletons,
  renderTiles,
  setVerdict,
  bindHideSwitch,
} from "/js/check-ui.js?v=reportfix1";
import { toolCopy } from "/js/check-tool-copy.js?v=tool3";
import { toolCopy8 } from "/js/check-tool-copy8.js?v=report1";

const STORE_KEY = "veritas-report-v1";
const root = document.querySelector(".tool-page");
const status = document.getElementById("status");
const verdictCard = document.getElementById("outcome");
const btn = document.getElementById("runCheck");
const steps = document.getElementById("steps");
const ring = document.getElementById("reportRing");
const ringValue = document.getElementById("ringValue");
const ringCaption = document.getElementById("ringCaption");
const legend = document.getElementById("ringLegend");
const standOutWrap = document.getElementById("standOutWrap");
const standOut = document.getElementById("standOut");
const sections = document.getElementById("reportSections");
const netTiles = document.getElementById("results");
const browserTiles = document.getElementById("results2");
const actions = document.getElementById("reportActions");
const copyBtn = document.getElementById("copySummary");
const pdfBtn = document.getElementById("savePdf");
const compareCard = document.getElementById("compare");
const mapCard = document.getElementById("mapCard");
const mapEl = document.getElementById("ipMap");
const mapUnavailable = document.getElementById("ipMapUnavailable");

const lang = toolLang();
const T = { ...toolCopy[lang], ...toolCopy8[lang] };
const tr = T.report;
let summaryText = "";

bindHideSwitch(document.getElementById("hideIp"), root);

function readStore() {
  try {
    return JSON.parse(window.sessionStorage.getItem(STORE_KEY) || "null");
  } catch {
    return null;
  }
}
function writeStore(value) {
  try {
    if (value) window.sessionStorage.setItem(STORE_KEY, JSON.stringify(value));
    else window.sessionStorage.removeItem(STORE_KEY);
  } catch {
    /* storage off: compare just doesn't show */
  }
}

function paintRing(areas) {
  if (!ring) return;
  ring.querySelectorAll(".tool-ring-seg").forEach((seg) => {
    const area = areas && areas.find((a) => a.key === seg.dataset.area);
    seg.dataset.state = area ? area.state : "idle";
  });
  legend?.querySelectorAll("li").forEach((li) => {
    const area = areas && areas.find((a) => a.key === li.dataset.area);
    li.dataset.state = area ? area.state : "idle";
    const s = li.querySelector(".tool-legend-state");
    if (s) s.textContent = area ? tr.states[area.state] : "";
  });
  if (areas) {
    const { ok, total } = reportCount(areas);
    const label = fill(tr.ringLabel, { ok, total });
    ring.setAttribute("aria-label", label);
    if (ringValue) ringValue.textContent = ok + "/" + total;
    if (ringCaption) ringCaption.textContent = tr.ringCaption;
  }
}

function standOutText(a) {
  if (a.key === "webrtc" && a.state === "ok" && a.sameAsPublic) return tr.standOut.webrtc.same;
  return tr.standOut[a.key][a.state];
}

function renderStandOut(areas) {
  if (!standOut) return;
  standOut.replaceChildren();
  reportStandOut(areas).forEach((a, i) => {
    const li = document.createElement("li");
    li.className = "tool-standout";
    li.dataset.state = a.state;
    li.style.setProperty("--i", String(i));
    const mark = document.createElement("span");
    mark.className = "tool-standout-mark";
    mark.setAttribute("aria-hidden", "true");
    mark.textContent = a.state === "ok" ? "✓" : a.state === "warn" ? "!" : "–";
    const name = document.createElement("strong");
    name.textContent = tr.areas[a.key];
    const text = document.createElement("span");
    text.textContent = standOutText(a);
    li.append(mark, name, text);
    standOut.append(li);
  });
  if (standOutWrap) standOutWrap.hidden = false;
}

function renderCompare(rows, previous) {
  if (!compareCard) return;
  compareCard.replaceChildren();
  const head = document.createElement("div");
  head.className = "tool-compare-head";
  const h = document.createElement("h2");
  if (!rows) {
    h.textContent = tr.compareTitle;
    const p = document.createElement("p");
    p.textContent = tr.compareHint + " " + tr.compareNote;
    head.append(h, p);
    compareCard.append(head);
    compareCard.dataset.mode = "hint";
    compareCard.hidden = false;
    return;
  }
  h.textContent = tr.compareTitle;
  const when = document.createElement("p");
  when.textContent = fill(tr.compareAt, { time: formatLocalTime(new Date(previous.at).toISOString(), lang) }) + " · " + tr.compareNote;
  head.append(h, when);
  const list = document.createElement("ul");
  list.className = "tool-compare-list";
  rows.forEach((r, i) => {
    const li = document.createElement("li");
    li.dataset.changed = r.changed ? "true" : "false";
    li.style.setProperty("--i", String(i));
    const name = document.createElement("strong");
    name.textContent = tr.areas[r.key];
    const from = document.createElement("span");
    from.className = "tool-compare-pill";
    from.dataset.state = r.from || "neutral";
    from.textContent = r.from ? tr.states[r.from] : "—";
    const arrow = document.createElement("span");
    arrow.className = "tool-compare-arrow";
    arrow.setAttribute("aria-hidden", "true");
    arrow.textContent = "→";
    const to = document.createElement("span");
    to.className = "tool-compare-pill";
    to.dataset.state = r.to;
    to.textContent = tr.states[r.to];
    li.append(name, from, arrow, to);
    if (!r.changed) {
      const same = document.createElement("span");
      same.className = "tool-compare-same";
      same.textContent = tr.compareSame;
      li.append(same);
    }
    list.append(li);
  });
  const forget = document.createElement("button");
  forget.type = "button";
  forget.className = "btn btn-outline tool-compare-forget";
  forget.textContent = tr.compareForget;
  forget.addEventListener("click", () => {
    const current = readStore();
    writeStore(current && current.current ? { current: current.current } : null);
    renderCompare(null);
  });
  compareCard.append(head, list, forget);
  compareCard.dataset.mode = "compare";
  compareCard.hidden = false;
}

function buildSummary(areas, text, at) {
  const { ok, total } = reportCount(areas);
  const lines = [
    tr.summaryHeader + " · " + formatLocalTime(new Date(at).toISOString(), lang),
    fill(tr.ringLabel, { ok, total }),
    text.status,
    "",
    ...reportStandOut(areas).map((a) => "- " + tr.areas[a.key] + ": " + standOutText(a)),
    "",
    tr.summaryNoIp,
    location.origin + location.pathname,
  ];
  return lines.join("\n");
}

async function copySummary() {
  if (!summaryText || !copyBtn) return;
  let ok = false;
  try {
    await navigator.clipboard.writeText(summaryText);
    ok = true;
  } catch {
    ok = false;
  }
  const label = copyBtn.querySelector("span:last-child") || copyBtn;
  label.textContent = ok ? tr.copied : tr.copyFailed;
  copyBtn.classList.toggle("is-copied", ok);
  window.setTimeout(() => {
    label.textContent = tr.copySummary;
    copyBtn.classList.remove("is-copied");
  }, 1800);
}

async function run() {
  if (!btn) return;
  const copy = checkCopy();
  setRunState(root, "checking");
  setCheckBusy(btn, true, copy.report.busy);
  setVerdict(verdictCard, null);
  paintRing(null);
  if (ringValue) ringValue.textContent = tr.ringChecking;
  if (ringCaption) ringCaption.textContent = "";
  if (standOutWrap) standOutWrap.hidden = true;
  if (actions) actions.hidden = true;
  if (sections) sections.hidden = false;
  showTileSkeletons(netTiles, 6);
  showTileSkeletons(browserTiles, 3);
  renderSteps(steps, tr.steps, 0, T);
  setStatus(status, "running", copy.report.starting);
  try {
    // The status line keeps a general message; the DNS step itself carries the
    // counter, so "Probing DNS resolvers" appears once and counts up.
    let dnsStarted = false;
    let dnsDone = 0;
    const signals = await collectLeakSignals((done, total) => {
      const finished = Number(done) || 0;
      if (!dnsStarted) {
        dnsStarted = true;
        renderSteps(steps, tr.steps, 1, T);
        setStatus(status, "running", copy.report.starting);
      }
      // Each probe reports when it starts (i) and when it comes back (i + 1).
      // Only finished probes move the counter, and it never goes backwards.
      if (finished > dnsDone) {
        dnsDone = finished;
        setStepProgress(steps, 1, finished, total);
      }
    });
    renderSteps(steps, tr.steps, 2, T);
    setStatus(status, "running", copy.report.assembling);
    const facts = collectBrowserFacts();
    const text = verdictText(signals.verdict, copy);
    const at = Date.now();
    const areas = reportAreas({
      connection: signals.connection.state,
      verdict: signals.verdict,
      networkTz: signals.ipInfo.timezone,
      browserTz: facts.timezone,
    });
    const state = text.state === "ok" ? "ok" : text.state === "warn" || text.state === "bad" ? "warn" : "neutral";
    paintRing(areas);
    renderStandOut(areas);
    const labels = copy.vpn.labels;
    renderTiles(netTiles, [
      { label: labels.veritas, value: connectionLine(signals.connection.state, signals.connection.exits.length, copy) },
      { label: labels.ip, value: signals.ipInfo.ip || copy.notReported, copy: Boolean(signals.ipInfo.ip), sensitive: true },
      { label: labels.network, value: signals.ipInfo.asOrganization || signals.ipInfo.country || copy.notReported },
      { label: labels.dns, value: formatResolvers(signals.dns.resolvers, copy) },
      { label: labels.webrtc, value: formatWebRtc(signals.webRtc, copy) },
      { label: labels.ipv6, value: signals.ipv6 || copy.ipv6None },
    ], T);
    renderTiles(browserTiles, [
      { label: copy.report.labels.timezone, value: facts.timezone || copy.notReported },
      { label: tr.netTz, value: signals.ipInfo.timezone || copy.notReported },
      { label: copy.report.labels.language, value: facts.language || copy.notReported },
      { label: copy.report.labels.platform, value: facts.platform || copy.notReported },
    ], T);

    // Before/after: compare with the run kept in this tab, then keep this one.
    const stored = readStore();
    const previous = stored && stored.current;
    renderCompare(reportCompare(previous, areas), previous);
    writeStore({ current: reportSnapshot(areas, at) });

    summaryText = buildSummary(areas, text, at);
    if (actions) actions.hidden = false;

    renderSteps(steps, tr.steps, 3, T);
    if (mapCard) mapCard.hidden = false;
    try {
      setStatus(status, "running", copy.report.mapping);
      await renderIpMap(mapEl, signals.ipInfo, { unavailableEl: mapUnavailable, theme: "dark" });
    } catch {
      renderIpMap(mapEl, {}, { unavailableEl: mapUnavailable, theme: "dark" });
      if (mapUnavailable) {
        mapUnavailable.textContent = copy.report.mapFailed;
        mapUnavailable.classList.add("is-visible");
      }
    }

    setRunState(root, state);
    setStatus(status, text.state, text.status);
    setVerdict(verdictCard, {
      state,
      title: text.status,
      body: text.body,
      actions: (text.links || []).map((l) => ({ label: l.label, href: l.href })),
      history: {
        tool: "report",
        results: Object.fromEntries(areas.map((a) => [a.key, toResultState(a.state)])),
        vpnMatch: signals.connection.state === "connected" ? true : signals.connection.state === "not_detected" ? false : null,
      },
    });
  } catch (err) {
    const message = describeCheckError(err, copy);
    [netTiles, browserTiles].forEach((l) => { l.classList.remove("is-loading"); l.replaceChildren(); });
    if (sections) sections.hidden = true;
    paintRing(null);
    if (ringValue) ringValue.textContent = tr.ringIdle;
    if (ringCaption) ringCaption.textContent = "";
    if (mapCard) mapCard.hidden = true;
    setRunState(root, "bad");
    setStatus(status, "bad", message);
    setVerdict(verdictCard, { state: "bad", title: T.errorTitle, body: message, actions: [{ label: T.tryAgain, primary: true, onClick: () => void run() }] });
  } finally {
    hideSteps(steps);
    setCheckBusy(btn, false);
  }
}

btn?.addEventListener("click", () => void run());
copyBtn?.addEventListener("click", () => void copySummary());
pdfBtn?.addEventListener("click", () => window.print());
