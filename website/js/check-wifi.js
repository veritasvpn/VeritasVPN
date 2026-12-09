import {
  setStatus,
  setCheckBusy,
  setOutcome,
  showResultSkeletons,
  clearResults,
  addResult,
  getPublicIp,
  detectWebRtcCandidates,
  collectBrowserFacts,
  fetchEgressStatus,
  checkStrings,
  describeCheckError,
} from "/js/check-common.js";
import { probeDnsResolvers } from "/js/check-dns-probe.js";
import {
  connectionPresentation,
  dnsBlurb,
  formatCandidate,
  isLeakCandidate,
  parseCdnTrace,
  sessionVerdict,
  sniVisibility,
  summarizeResolvers,
  verdictPresentation,
  veritasConnection,
} from "/js/check-verdict.js";

const status = document.getElementById("status");
const results = document.getElementById("results");
const outcome = document.getElementById("outcome");
const btn = document.getElementById("runCheck");

async function readSni() {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), 4000);
  try {
    const response = await fetch("/cdn-cgi/trace", { cache: "no-store", signal: controller.signal });
    if (!response.ok) return "unknown";
    const fields = parseCdnTrace(await response.text());
    return sniVisibility(fields.sni);
  } catch {
    return "unknown";
  } finally {
    window.clearTimeout(timer);
  }
}

function placeLine(ipInfo, pack) {
  const parts = [ipInfo.city, ipInfo.region, ipInfo.country].filter(Boolean);
  return parts.length ? parts.join(", ") : pack.wifi.placeUnknown;
}

async function run() {
  if (!btn) return;
  const pack = checkStrings();
  setCheckBusy(btn, true, pack.wifi.busy);
  setOutcome(outcome, null);
  showResultSkeletons(results, 8);
  setStatus(status, "running", pack.wifi.running);
  try {
    const facts = collectBrowserFacts();
    const [ipInfo, rtc, egress, sni] = await Promise.all([
      getPublicIp(),
      detectWebRtcCandidates(),
      fetchEgressStatus(),
      readSni(),
    ]);
    let resolvers = [];
    try {
      const probe = await probeDnsResolvers((done, total) => {
        setStatus(status, "running", pack.wifi.probing, { progress: done, total });
      });
      resolvers = probe.resolvers;
    } catch {
      resolvers = [];
    }

    const connection = veritasConnection(ipInfo.ip, egress);
    const shown = connectionPresentation(connection, pack.connection);
    const leaks = rtc.filter(isLeakCandidate);
    const dns = summarizeResolvers(resolvers);
    const sniText = sni === "visible" ? pack.sni.visible : sni === "hidden" ? pack.sni.hidden : pack.sni.unknown;

    clearResults(results);
    addResult(results, pack.wifi.rowVeritas, shown.body, { prose: true });
    addResult(results, pack.wifi.rowIp, ipInfo.ip);
    addResult(results, pack.wifi.rowIsp, ipInfo.asOrganization || ipInfo.country || pack.wifi.placeUnknown);
    addResult(results, pack.wifi.rowCity, placeLine(ipInfo, pack));
    addResult(results, pack.wifi.rowTzIp, ipInfo.timezone || pack.wifi.placeUnknown);
    addResult(results, pack.wifi.rowLanguage, facts.language);
    addResult(results, pack.wifi.rowTzBrowser, facts.timezone);
    addResult(results, pack.wifi.rowScreen, facts.screen);
    addResult(results, pack.wifi.rowPlatform, facts.platform);
    addResult(
      results,
      pack.wifi.rowWebrtc,
      rtc.length ? rtc.map((item) => formatCandidate(item, pack.webrtcKind)).join(", ") : pack.wifi.webrtcNone,
      { prose: true }
    );
    addResult(results, pack.wifi.rowDns, resolvers.length ? resolvers.map((item) => item.ip).join(", ") : pack.wifi.dnsNone);
    addResult(results, pack.wifi.rowDnsPath, dnsBlurb(dns.kind, connection.status, pack.dnsPath), { prose: true });
    addResult(results, pack.wifi.rowSni, sniText, { prose: true });

    const key = sessionVerdict({
      connection: connection.status,
      dns: dns.kind,
      webLeak: leaks.length > 0,
      ipv6Mismatch: false,
    });
    const presented = verdictPresentation(key, pack);
    setStatus(status, presented.state === "ok" ? "ok" : "warn", pack.wifi.statusDone);
    setOutcome(outcome, {
      ...presented,
      body: `${presented.body} ${pack.wifi.fingerprintNote}`,
    });
  } catch (err) {
    clearResults(results);
    setStatus(status, "bad", describeCheckError(err, { ...pack.common, checkFailed: pack.wifi.failed }));
    setOutcome(outcome, { state: "bad", title: pack.common.whatThisMeans, body: pack.wifi.failedBody });
  } finally {
    setCheckBusy(btn, false);
  }
}

btn?.addEventListener("click", () => void run());
