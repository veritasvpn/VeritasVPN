import {
  setStatus,
  setCheckBusy,
  setOutcome,
  showResultSkeletons,
  clearResults,
  addResult,
  checkStrings,
  describeCheckError,
} from "/js/check-common.js";
import { probeDnsResolvers } from "/js/check-dns-probe.js";

const status = document.getElementById("status");
const results = document.getElementById("results");
const outcome = document.getElementById("outcome");
const btn = document.getElementById("runCheck");

async function run() {
  if (!btn) return;
  const pack = checkStrings();
  setCheckBusy(btn, true, pack.dns.busy);
  setOutcome(outcome, null);
  showResultSkeletons(results, 6);
  setStatus(status, "running", pack.dns.probingSession);
  try {
    const probe = await probeDnsResolvers((done, total) => {
      setStatus(status, "running", pack.dns.probing, { progress: done, total });
    });
    const resolvers = probe.resolvers;
    clearResults(results);
    if (!resolvers.length) {
      setStatus(status, "warn", pack.dns.noneStatus);
      addResult(results, pack.dns.session, probe.sessionId);
      addResult(results, pack.dns.notice, pack.dns.methodBody, { prose: true });
      setOutcome(outcome, { state: "warn", title: pack.common.whatThisMeans, body: pack.dns.noneBody });
      return;
    }
    resolvers.forEach((item, idx) => {
      addResult(
        results,
        `${pack.dns.resolver} ${idx + 1}`,
        `${item.ip}${item.geo ? ` (${item.geo})` : ""} · ${pack.dns.seen} ${item.hits}×`
      );
    });
    addResult(results, pack.dns.session, probe.sessionId);
    addResult(results, pack.dns.method, pack.dns.methodBody, { prose: true });
    setStatus(status, "warn", pack.dns.foundStatus);
    setOutcome(outcome, { state: "warn", title: pack.common.whatThisMeans, body: pack.dns.foundBody });
  } catch (err) {
    clearResults(results);
    setStatus(status, "bad", describeCheckError(err, { ...pack.common, checkFailed: pack.dns.failed }));
    setOutcome(outcome, { state: "bad", title: pack.common.whatThisMeans, body: pack.dns.noneBody });
  } finally {
    setCheckBusy(btn, false);
  }
}

btn?.addEventListener("click", () => void run());
