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
  collectBrowserFacts,
  fetchEgressStatus,
  checkStrings,
  describeCheckError,
} from "/js/check-common.js";
import { probeDnsResolvers } from "/js/check-dns-probe.js";
import { renderIpMap } from "/js/check-map.js";
import {
  connectionPresentation,
  dnsBlurb,
  formatCandidate,
  isLeakCandidate,
  sessionVerdict,
  summarizeResolvers,
  verdictPresentation,
  veritasConnection,
} from "/js/check-verdict.js";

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
  const pack = checkStrings();
  setCheckBusy(btn, true, pack.report.busy);
  setOutcome(outcome, null);
  showResultSkeletons(results, 8);
  setStatus(status, "running", pack.report.starting);
  try {
    setStatus(status, "running", pack.report.collecting);
    const [ipInfo, rtc, v6, egress] = await Promise.all([
      getPublicIp(),
      detectWebRtcCandidates(),
      detectIPv6(),
      fetchEgressStatus(),
    ]);
    let resolvers = [];
    try {
      const probe = await probeDnsResolvers((done, total) => {
        setStatus(status, "running", pack.report.probing, { progress: done, total });
      });
      resolvers = probe.resolvers;
    } catch {
      resolvers = [];
    }

    setStatus(status, "running", pack.report.assembling);
    const facts = collectBrowserFacts();
    const connection = veritasConnection(ipInfo.ip, egress);
    const shown = connectionPresentation(connection, pack.connection);
    const leaks = rtc.filter(isLeakCandidate);
    const dns = summarizeResolvers(resolvers);
    const ipv6Mismatch = Boolean(v6 && ipInfo.ip && v6 !== ipInfo.ip);
    const findings = [];
    if (resolvers.length) findings.push(`${pack.report.dnsVisible}: ${resolvers.map((item) => item.ip).join(", ")}`);
    else findings.push(pack.report.dnsBlocked);
    if (leaks.length) findings.push(`${pack.report.webrtcPublic}: ${leaks.map((item) => item.address).join(", ")}`);
    if (v6) findings.push(`${pack.report.ipv6Observed}: ${v6}`);

    clearResults(results);
    addResult(results, pack.report.rowVeritas, shown.body, { prose: true });
    addResult(results, pack.report.rowIp, ipInfo.ip);
    addResult(results, pack.report.rowNetwork, ipInfo.asOrganization || ipInfo.country || pack.report.dash);
    addResult(results, pack.report.rowDns, resolvers.length ? resolvers.map((item) => item.ip).join(", ") : pack.report.dnsNone);
    addResult(results, pack.report.rowDnsPath, dnsBlurb(dns.kind, connection.status, pack.dnsPath), { prose: true });
    addResult(
      results,
      pack.report.rowWebrtc,
      rtc.length ? rtc.map((item) => formatCandidate(item, pack.webrtcKind)).join(", ") : pack.report.none,
      { prose: true }
    );
    addResult(results, pack.report.rowIpv6, v6 || pack.report.none);
    addResult(results, pack.report.rowTimezone, facts.timezone);
    addResult(results, pack.report.rowLanguage, facts.language);
    addResult(results, pack.report.rowPlatform, facts.platform);
    addResult(results, pack.report.rowSummary, findings.join(" · "), { prose: true });

    try {
      setStatus(status, "running", pack.report.mapping);
      await waitForLeaflet();
      renderIpMap(mapEl, ipInfo, {
        unavailableEl: mapUnavailable,
        mapFailed: pack.report.mapFailed,
        mapUnavailable: pack.report.mapUnavailable,
        approximateLabel: pack.report.mapLabel,
      });
    } catch {
      renderIpMap(mapEl, {}, {
        unavailableEl: mapUnavailable,
        mapFailed: pack.report.mapFailed,
        mapUnavailable: pack.report.mapUnavailable,
      });
    }

    const key = sessionVerdict({
      connection: connection.status,
      dns: dns.kind,
      webLeak: leaks.length > 0,
      ipv6Mismatch,
    });
    const presented = verdictPresentation(key, pack);
    setStatus(status, presented.state === "ok" ? "ok" : "warn", presented.state === "ok" ? pack.report.statusQuiet : pack.report.statusWarn);
    setOutcome(outcome, presented);
  } catch (err) {
    clearResults(results);
    setStatus(status, "bad", describeCheckError(err, { ...pack.common, checkFailed: pack.report.failed }));
    setOutcome(outcome, { state: "bad", title: pack.common.whatThisMeans, body: pack.report.failedBody });
    renderIpMap(mapEl, {}, {
      unavailableEl: mapUnavailable,
      mapFailed: pack.report.mapFailed,
      mapUnavailable: pack.report.mapUnavailable,
    });
  } finally {
    setCheckBusy(btn, false);
  }
}

btn?.addEventListener("click", () => void run());
