import {
  setStatus,
  setCheckBusy,
  setOutcome,
  showResultSkeletons,
  clearResults,
  addResult,
  getPublicIp,
  detectWebRtcCandidates,
  probeDnsResolvers,
  readSni,
  collectBrowserFacts,
  checkCopy,
  describeCheckError,
} from "/js/check-common.js";
import { dnsVisibility, formatResolvers, formatWebRtc } from "/js/check-verdict.js";

const status = document.getElementById("status");
const results = document.getElementById("results");
const outcome = document.getElementById("outcome");
const btn = document.getElementById("runCheck");

function placeLine(ipInfo, copy) {
  const parts = [ipInfo.city, ipInfo.region, ipInfo.country].filter(Boolean);
  return parts.length ? parts.join(", ") : copy.wifi.placeUnknown;
}

function sniLine(value, copy) {
  if (value === "plaintext") return copy.wifi.sniPlaintext;
  if (value === "encrypted") return copy.wifi.sniEncrypted;
  return copy.wifi.sniUnknown;
}

function dnsLine(resolvers, copy) {
  const kind = dnsVisibility(resolvers);
  if (kind === "likely_plain") return copy.wifi.dnsLikelyPlain;
  if (kind === "maybe_encrypted") return copy.wifi.dnsMaybeEncrypted;
  return copy.wifi.dnsUnknown;
}

async function run() {
  if (!btn) return;
  const copy = checkCopy();
  const labels = copy.wifi.labels;
  setCheckBusy(btn, true, copy.wifi.busy);
  setOutcome(outcome, null);
  showResultSkeletons(results, 8);
  setStatus(status, "running", copy.wifi.running);
  try {
    const [ipInfo, webRtc, sni, dns] = await Promise.all([
      getPublicIp(),
      detectWebRtcCandidates(),
      readSni(),
      probeDnsResolvers((done, total) => {
        setStatus(status, "running", copy.wifi.dns, { progress: done, total });
      }),
    ]);
    const facts = collectBrowserFacts();
    clearResults(results);
    addResult(results, labels.ip, ipInfo.ip || copy.notReported);
    addResult(results, labels.network, ipInfo.asOrganization || copy.notReported);
    addResult(results, labels.place, placeLine(ipInfo, copy));
    addResult(results, labels.netTz, ipInfo.timezone || copy.notReported);
    addResult(results, labels.language, facts.language || copy.notReported);
    addResult(results, labels.tz, facts.timezone || copy.notReported);
    addResult(results, labels.screen, facts.screen || copy.notReported);
    addResult(results, labels.platform, facts.platform || copy.notReported);
    addResult(results, labels.webrtc, formatWebRtc(webRtc, copy));
    addResult(results, labels.dns, formatResolvers(dns.resolvers, copy));
    addResult(results, labels.dnsEnc, dnsLine(dns.resolvers, copy));
    addResult(results, labels.sni, sniLine(sni, copy));
    addResult(results, labels.dest, copy.wifi.destination);
    setStatus(status, "", copy.wifi.doneStatus);
    setOutcome(outcome, {
      state: "",
      title: copy.wifi.doneTitle,
      body: copy.wifi.doneBody,
    });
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
