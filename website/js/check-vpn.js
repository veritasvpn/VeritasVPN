import {
  setStatus,
  setCheckBusy,
  setOutcome,
  showResultSkeletons,
  clearResults,
  addResult,
  checkCopy,
  describeCheckError,
} from "/js/check-common.js";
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

async function run() {
  if (!btn) return;
  const copy = checkCopy();
  setCheckBusy(btn, true, copy.vpn.busy);
  setOutcome(outcome, null);
  showResultSkeletons(results, 6);
  setStatus(status, "running", copy.vpn.collect);
  try {
    const signals = await collectLeakSignals((done, total) => {
      setStatus(status, "running", copy.vpn.dns, { progress: done, total });
    });
    const text = verdictText(signals.verdict, copy);
    const place = signals.ipInfo.asOrganization || signals.ipInfo.country || copy.notReported;
    clearResults(results);
    addResult(results, copy.vpn.labels.veritas, connectionLine(signals.connection.state, signals.connection.exits.length, copy));
    addResult(results, copy.vpn.labels.ip, signals.ipInfo.ip || copy.notReported);
    addResult(results, copy.vpn.labels.network, place);
    addResult(results, copy.vpn.labels.dns, formatResolvers(signals.dns.resolvers, copy));
    addResult(results, copy.vpn.labels.webrtc, formatWebRtc(signals.webRtc, copy));
    addResult(results, copy.vpn.labels.ipv6, signals.ipv6 || copy.ipv6None);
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
  } finally {
    setCheckBusy(btn, false);
  }
}

btn?.addEventListener("click", () => void run());
