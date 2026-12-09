import {
  setStatus,
  setCheckBusy,
  setOutcome,
  showResultSkeletons,
  clearResults,
  addResult,
  getPublicIp,
  detectWebRtcCandidates,
  detectIPv6,
  fetchEgressStatus,
  checkStrings,
  describeCheckError,
} from "/js/check-common.js";
import {
  connectionPresentation,
  formatCandidate,
  isLeakCandidate,
  veritasConnection,
} from "/js/check-verdict.js";

const status = document.getElementById("status");
const results = document.getElementById("results");
const outcome = document.getElementById("outcome");
const btn = document.getElementById("runCheck");

async function run() {
  if (!btn) return;
  const pack = checkStrings();
  setCheckBusy(btn, true, pack.vpn.busy);
  setOutcome(outcome, null);
  showResultSkeletons(results, 5);
  setStatus(status, "running", pack.vpn.running);
  try {
    const [ipInfo, rtc, v6, egress] = await Promise.all([
      getPublicIp(),
      detectWebRtcCandidates(),
      detectIPv6(),
      fetchEgressStatus(),
    ]);
    const connection = veritasConnection(ipInfo.ip, egress);
    const shown = connectionPresentation(connection, pack.connection);
    const leaks = rtc.filter(isLeakCandidate);
    const ipv6Mismatch = Boolean(v6 && ipInfo.ip && v6 !== ipInfo.ip);
    const findings = [];
    if (leaks.length) findings.push(pack.vpn.findingWebrtc);
    if (ipv6Mismatch) findings.push(pack.vpn.findingIpv6);
    if (!findings.length) findings.push(pack.vpn.findingQuiet);

    clearResults(results);
    addResult(results, pack.vpn.rowVeritas, shown.body, { prose: true });
    addResult(results, pack.vpn.rowIp, ipInfo.ip);
    addResult(results, pack.vpn.rowNetwork, ipInfo.asOrganization || ipInfo.country);
    addResult(
      results,
      pack.vpn.rowWebrtc,
      rtc.length ? rtc.map((item) => formatCandidate(item, pack.webrtcKind)).join(", ") : pack.webrtcKind.none,
      { prose: true }
    );
    addResult(results, pack.vpn.rowIpv6, v6 || pack.vpn.ipv6None);
    addResult(results, pack.vpn.rowFindings, findings.join(" · "), { prose: true });

    const links = [
      { href: "/learn/what-is-webrtc-leak", label: pack.verdict.webrtcLeakLink },
      { href: "/learn/what-is-dns-leak", label: pack.verdict.dnsLeakLink },
    ];
    if (leaks.length || ipv6Mismatch) {
      const body = connection.status === "connected" ? pack.verdict.possibleLeakBody : pack.vpn.leakBody;
      setStatus(status, "warn", pack.vpn.statusLeak);
      setOutcome(outcome, { state: "warn", title: pack.common.whatThisMeans, body, links });
    } else if (connection.status === "connected") {
      setStatus(status, "ok", pack.vpn.statusQuiet);
      setOutcome(outcome, {
        state: "ok",
        title: pack.common.whatThisMeans,
        body: pack.verdict.connectedQuietBody,
        links,
      });
    } else if (connection.status === "not-detected") {
      setStatus(status, "warn", pack.vpn.statusNotDetected);
      setOutcome(outcome, {
        state: "warn",
        title: pack.common.whatThisMeans,
        body: pack.vpn.quietOffVpn,
        links,
      });
    } else {
      setStatus(status, "warn", pack.vpn.statusUnknown);
      setOutcome(outcome, {
        state: "warn",
        title: pack.common.whatThisMeans,
        body: pack.connection.unknownBody,
        links,
      });
    }
  } catch (err) {
    clearResults(results);
    setStatus(status, "bad", describeCheckError(err, { ...pack.common, checkFailed: pack.vpn.failed }));
    setOutcome(outcome, { state: "bad", title: pack.common.whatThisMeans, body: pack.vpn.failedBody });
  } finally {
    setCheckBusy(btn, false);
  }
}

btn?.addEventListener("click", () => void run());
