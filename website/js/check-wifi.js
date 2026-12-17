import {
  setStatus,
  setCheckBusy,
  checkCopy,
  describeCheckError,
  getPublicIp,
  detectWebRtcCandidates,
  probeDnsResolvers,
  readSni,
  collectBrowserFacts,
} from "/js/check-common.js";
import { dnsVisibility, formatResolvers, formatWebRtc } from "/js/check-verdict.js";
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

const root = document.querySelector(".tool-page");
const status = document.getElementById("status");
const results = document.getElementById("results");
const results2 = document.getElementById("results2");
const verdictCard = document.getElementById("outcome");
const btn = document.getElementById("runCheck");
const steps = document.getElementById("steps");
const seenList = document.getElementById("sortSeen");
const hiddenList = document.getElementById("sortHidden");
const pendingList = document.getElementById("sortPending");

function placeLine(ipInfo, copy) {
  const parts = [ipInfo.city, ipInfo.region, ipInfo.country].filter(Boolean);
  return parts.length ? parts.join(", ") : copy.wifi.placeUnknown;
}
function sniLine(value, copy) {
  if (value === "plaintext") return copy.wifi.sniPlaintext;
  if (value === "encrypted") return copy.wifi.sniEncrypted;
  return copy.wifi.sniUnknown;
}
function dnsLine(kind, copy) {
  if (kind === "likely_plain") return copy.wifi.dnsLikelyPlain;
  if (kind === "maybe_encrypted") return copy.wifi.dnsMaybeEncrypted;
  return copy.wifi.dnsUnknown;
}

/** Move a sortable item (dns, sni) into the column it belongs to; the lock closes in the hidden column. */
function sortItem(key, where, t) {
  const item = document.querySelector('.tool-sort-item[data-item="' + key + '"]');
  if (!item) return;
  item.classList.remove("is-sorted", "is-unknown");
  const note = item.querySelector(".tool-sort-note");
  if (where === "seen") seenList?.append(item);
  else if (where === "hidden") hiddenList?.append(item);
  else { pendingList?.append(item); item.classList.add("is-unknown"); }
  if (note) note.textContent = where === "unknown" ? t.wifi.cantTell : "";
  void item.offsetWidth;
  item.classList.add("is-sorted");
}

function resetSort() {
  ["dns", "sni"].forEach((key) => {
    const item = document.querySelector('.tool-sort-item[data-item="' + key + '"]');
    if (!item) return;
    item.classList.remove("is-sorted", "is-unknown");
    const note = item.querySelector(".tool-sort-note");
    if (note) note.textContent = "";
    pendingList?.append(item);
  });
}

async function run() {
  if (!btn) return;
  const lang = toolLang();
  const copy = checkCopy();
  const t = { ...toolCopy[lang], ...toolCopy6[lang] };
  const tw = t.wifi;
  setRunState(root, "checking");
  setCheckBusy(btn, true, copy.wifi.busy);
  setVerdict(verdictCard, null);
  showTileSkeletons(results, 6);
  showTileSkeletons(results2, 3);
  resetSort();
  renderSteps(steps, tw.steps, 0, t);
  setStatus(status, "running", copy.wifi.running);
  try {
    const [ipInfo, webRtc, sni, dns] = await Promise.all([
      getPublicIp(),
      detectWebRtcCandidates(),
      readSni(),
      probeDnsResolvers((done, total) => {
        renderSteps(steps, tw.steps, 1, t);
        setStatus(status, "running", copy.wifi.dns, { progress: done, total });
      }),
    ]);
    renderSteps(steps, tw.steps, 2, t);
    const facts = collectBrowserFacts();
    const kind = dnsVisibility(dns.resolvers);
    sortItem("dns", kind === "likely_plain" ? "seen" : kind === "maybe_encrypted" ? "hidden" : "unknown", t);
    window.setTimeout(() => sortItem("sni", sni === "plaintext" ? "seen" : sni === "encrypted" ? "hidden" : "unknown", t), 260);
    const L = tw.labels;
    renderTiles(results, [
      { label: L.ip, value: ipInfo.ip || copy.notReported, copy: Boolean(ipInfo.ip), sensitive: true },
      { label: L.network, value: ipInfo.asOrganization || copy.notReported },
      { label: L.place, value: placeLine(ipInfo, copy) },
      { label: L.netTz, value: ipInfo.timezone || copy.notReported },
      { label: L.language, value: facts.language || copy.notReported },
      { label: L.tz, value: facts.timezone || copy.notReported },
      { label: L.screen, value: facts.screen || copy.notReported },
      { label: L.platform, value: facts.platform || copy.notReported },
      { label: L.webrtc, value: formatWebRtc(webRtc, copy) },
    ], t);
    renderTiles(results2, [
      { label: L.dns, value: formatResolvers(dns.resolvers, copy) },
      { label: L.dnsEnc, value: tw.dnsEnc[kind] || tw.dnsEnc.unknown, hint: dnsLine(kind, copy) },
      { label: L.sni, value: tw.sni[sni] || tw.sni.unknown, hint: sniLine(sni, copy) },
      { label: L.dest, value: tw.dest, hint: copy.wifi.destination },
    ], t);
    setRunState(root, "neutral");
    setStatus(status, "", copy.wifi.doneStatus);
    setVerdict(verdictCard, {
      state: "neutral",
      title: tw.doneTitle,
      body: copy.wifi.doneBody,
      history: {
        tool: "wifi",
        results: {
          dns: kind === "maybe_encrypted" ? "pass" : kind === "likely_plain" ? "warn" : "unknown",
          sni: sni === "encrypted" ? "pass" : sni === "plaintext" ? "warn" : "unknown",
        },
        vpnMatch: null,
      },
    });
  } catch (err) {
    const message = describeCheckError(err, copy);
    [results, results2].forEach((l) => { l.classList.remove("is-loading"); l.replaceChildren(); });
    resetSort();
    setRunState(root, "bad");
    setStatus(status, "bad", message);
    setVerdict(verdictCard, { state: "bad", title: t.errorTitle, body: message, actions: [{ label: t.tryAgain, primary: true, onClick: () => void run() }] });
  } finally {
    hideSteps(steps);
    setCheckBusy(btn, false);
  }
}

btn?.addEventListener("click", () => void run());
