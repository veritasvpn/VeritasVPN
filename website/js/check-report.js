import {
  setStatus,
  setCheckBusy,
  setOutcome,
  showResultSkeletons,
  clearResults,
  addResult,
  collectBrowserFacts,
  checkCopy,
  describeCheckError,
} from "/js/check-common.js";
import { renderIpMap } from "/js/check-map.js";
import {
  connectionLine,
  formatResolvers,
  formatWebRtc,
  verdictText,
} from "/js/check-verdict.js";
import { collectLeakSignals } from "/js/check-leak.js";

const status = document.getElementById("status");
const results = document.getElementById("results");
const outcome = document.getElementById("outcome");
const btn = document.getElementById("runCheck");
const mapEl = document.getElementById("ipMap");
const mapUnavailable = document.getElementById("ipMapUnavailable");

function waitForLeaflet(timeoutMs = 4000) {
  if (typeof window.L !== "undefined") return Promise.resolve();
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const timer = window.setInterval(() => {
      if (typeof window.L !== "undefined") {
        window.clearInterval(timer);
        resolve();
      } else if (Date.now() - started > timeoutMs) {
        window.clearInterval(timer);
        reject(new Error("map"));
      }
    }, 50);
  });
}

async function run() {
  if (!btn) return;
  const copy = checkCopy();
  setCheckBusy(btn, true, copy.report.busy);
  setOutcome(outcome, null);
  showResultSkeletons(results, 6);
  setStatus(status, "running", copy.report.starting);
  try {
    const signals = await collectLeakSignals((done, total) => {
      setStatus(status, "running", copy.vpn.dns, { progress: done, total });
    });
    setStatus(status, "running", copy.report.assembling);
    const facts = collectBrowserFacts();
    const text = verdictText(signals.verdict, copy);
    const place = signals.ipInfo.asOrganization || signals.ipInfo.country || copy.notReported;
    clearResults(results);
    addResult(results, copy.vpn.labels.veritas, connectionLine(signals.connection.state, signals.connection.exits.length, copy));
    addResult(results, copy.vpn.labels.ip, signals.ipInfo.ip || copy.notReported);
    addResult(results, copy.vpn.labels.network, place);
    addResult(results, copy.vpn.labels.dns, formatResolvers(signals.dns.resolvers, copy));
    addResult(results, copy.vpn.labels.webrtc, formatWebRtc(signals.webRtc, copy));
    addResult(results, copy.vpn.labels.ipv6, signals.ipv6 || copy.ipv6None);
    addResult(results, copy.report.labels.timezone, facts.timezone || copy.notReported);
    addResult(results, copy.report.labels.language, facts.language || copy.notReported);
    addResult(results, copy.report.labels.platform, facts.platform || copy.notReported);

    try {
      setStatus(status, "running", copy.report.mapping);
      await waitForLeaflet();
      renderIpMap(mapEl, signals.ipInfo, { unavailableEl: mapUnavailable });
    } catch {
      renderIpMap(mapEl, {}, { unavailableEl: mapUnavailable });
      if (mapUnavailable) {
        mapUnavailable.textContent = copy.report.mapFailed;
        mapUnavailable.classList.add("is-visible");
      }
    }

    setStatus(status, text.state, text.status);
    setOutcome(outcome, text);
  } catch (err) {
    clearResults(results);
    const message = describeCheckError(err, copy);
    setStatus(status, "bad", message);
    setOutcome(outcome, {
      state: "bad",
      title: copy.verdicts.cant_tell.title,
      body: message,
    });
    renderIpMap(mapEl, {}, { unavailableEl: mapUnavailable });
  } finally {
    setCheckBusy(btn, false);
  }
}

btn?.addEventListener("click", () => void run());
