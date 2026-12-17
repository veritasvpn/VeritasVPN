import {
  setStatus,
  setCheckBusy,
  getPublicIp,
  fetchEgress,
  checkCopy,
  describeCheckError,
} from "/js/check-common.js";
import { connectionVerdict } from "/js/check-verdict.js";
import { renderIpMap } from "/js/check-map.js?v=reportfix1";
import {
  toolLang,
  setRunState,
  renderSteps,
  hideSteps,
  showTileSkeletons,
  renderTiles,
  setVerdict,
  bindHideSwitch,
  formatLocalTime,
  edgeName,
} from "/js/check-ui.js?v=tool1";
import { toolCopy } from "/js/check-tool-copy.js?v=tool3";
import { toResultState } from "/js/check-history.js";

const root = document.querySelector(".tool-page");
const status = document.getElementById("status");
const results = document.getElementById("results");
const verdictCard = document.getElementById("outcome");
const btn = document.getElementById("runCheck");
const steps = document.getElementById("steps");
const meterValue = document.getElementById("meterValue");
const mapEl = document.getElementById("ipMap");
const mapUnavailable = document.getElementById("ipMapUnavailable");
const mapCard = document.getElementById("mapCard");

bindHideSwitch(document.getElementById("hideIp"), root);

function countryName(code, lang) {
  if (!code) return "";
  try {
    return new Intl.DisplayNames([lang], { type: "region" }).of(code) || code;
  } catch {
    return code;
  }
}

function setMeter(text) {
  if (meterValue) meterValue.textContent = text;
}

async function run() {
  if (!btn) return;
  const lang = toolLang();
  const copy = checkCopy();
  const t = toolCopy[lang];
  const ti = t.ip;
  setRunState(root, "checking");
  setMeter(ti.meterChecking);
  setCheckBusy(btn, true, copy.ip.busy);
  setVerdict(verdictCard, null);
  showTileSkeletons(results, 6);
  renderSteps(steps, ti.steps, 0, t);
  setStatus(status, "running", copy.ip.running);
  try {
    const [data, egress] = await Promise.all([getPublicIp(), fetchEgress()]);
    renderSteps(steps, ti.steps, 1, t);
    const connection = connectionVerdict(data && data.ip, egress).state;
    const ip = data && data.ip;
    let verdict;
    let runState;
    if (!ip) {
      runState = "neutral";
      verdict = { state: "neutral", title: ti.noIpTitle, body: copy.ip.noIp };
      setMeter(ti.meterError);
    } else if (connection === "connected") {
      runState = "ok";
      verdict = { state: "ok", title: ti.connectedTitle, body: ti.connectedBody };
      setMeter(ti.meterHidden);
    } else if (connection === "not_detected") {
      runState = "warn";
      verdict = {
        state: "warn",
        title: ti.visibleTitle,
        body: ti.visibleBody,
        actions: [
          { label: t.getVeritas, href: "/downloads", primary: true },
          { label: t.runVpnTest, href: (lang === "es" ? "/es" : "") + "/check/vpn" },
        ],
      };
      setMeter(ti.meterVisible);
    } else {
      runState = "neutral";
      verdict = { state: "neutral", title: ti.unknownTitle, body: ti.unknownBody };
      setMeter(ti.meterUnknown);
    }
    verdict.values = { ip: ip || "" };
    verdict.sensitive = ["ip"];
    const place = [data.city, data.region].filter(Boolean).join(", ");
    renderTiles(results, [
      { label: ti.tiles.ip, value: ip, hint: ti.hints.ip, copy: true, sensitive: true },
      { label: ti.tiles.network, value: data.asOrganization, hint: ti.hints.network, copy: true },
      { label: ti.tiles.place, value: place, hint: ti.hints.place },
      { label: ti.tiles.country, value: countryName(data.country, lang) },
      { label: ti.tiles.edge, value: edgeName(data.colo), hint: ti.hints.edge },
      { label: ti.tiles.checkedAt, value: formatLocalTime(data.checkedAt, lang), hint: ti.hints.checkedAt },
    ], t);
    verdict.history = {
      tool: "ip",
      results: { address: toResultState(runState) },
      vpnMatch: connection === "connected" ? true : connection === "not_detected" ? false : null,
    };
    setRunState(root, runState);
    setVerdict(verdictCard, verdict);
    setStatus(status, runState === "warn" ? "warn" : "ok", copy.ip.done);

    renderSteps(steps, ti.steps, 2, t);
    if (mapCard) mapCard.hidden = false;
    try {
      await renderIpMap(mapEl, data, { unavailableEl: mapUnavailable, theme: "dark" });
    } catch {
      renderIpMap(mapEl, {}, { unavailableEl: mapUnavailable, theme: "dark" });
      if (mapUnavailable) {
        mapUnavailable.textContent = copy.map.libraryFailed;
        mapUnavailable.classList.add("is-visible");
      }
    }
    hideSteps(steps);
  } catch (err) {
    const message = describeCheckError(err, copy);
    hideSteps(steps);
    results.classList.remove("is-loading");
    results.replaceChildren();
    setRunState(root, "bad");
    setMeter(ti.meterError);
    setStatus(status, "bad", message);
    setVerdict(verdictCard, {
      state: "bad",
      title: t.errorTitle,
      body: message,
      actions: [{ label: t.tryAgain, primary: true, onClick: () => void run() }],
    });
    if (mapCard) mapCard.hidden = true;
  } finally {
    setCheckBusy(btn, false);
  }
}

btn?.addEventListener("click", () => void run());
void run();
