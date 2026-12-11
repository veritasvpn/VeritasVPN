import {
  setStatus,
  setCheckBusy,
  setOutcome,
  showResultSkeletons,
  clearResults,
  addResult,
  getPublicIp,
  checkCopy,
  describeCheckError,
  fillCopy,
} from "/js/check-common.js";
import { renderIpMap } from "/js/check-map.js";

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
        reject(new Error("map-library"));
      }
    }, 50);
  });
}

async function run() {
  if (!btn) return;
  const copy = checkCopy();
  const t = copy.ip;
  const labels = t.labels;
  setCheckBusy(btn, true, t.busy);
  setOutcome(outcome, null);
  showResultSkeletons(results, 5);
  setStatus(status, "running", t.running);
  try {
    const data = await getPublicIp();
    clearResults(results);
    addResult(results, labels.ip, data.ip);
    addResult(results, labels.country, data.country);
    addResult(results, labels.network, data.asOrganization);
    addResult(results, labels.city, data.city);
    addResult(results, labels.region, data.region);
    addResult(results, labels.colo, data.colo);
    addResult(results, labels.checkedAt, data.checkedAt);
    setStatus(status, "ok", t.done);
    setOutcome(outcome, {
      state: "ok",
      title: t.title,
      body: data.ip ? fillCopy(t.body, { ip: data.ip }) : t.noIp,
    });

    try {
      setStatus(status, "running", t.mapLoading);
      await waitForLeaflet();
      renderIpMap(mapEl, data, { unavailableEl: mapUnavailable });
      setStatus(status, "ok", t.done);
    } catch {
      renderIpMap(mapEl, {}, { unavailableEl: mapUnavailable });
      if (mapUnavailable) {
        mapUnavailable.textContent = copy.map.libraryFailed;
        mapUnavailable.classList.add("is-visible");
      }
      setStatus(status, "ok", t.done);
    }
  } catch (err) {
    clearResults(results);
    setStatus(status, "bad", describeCheckError(err, copy));
    setOutcome(outcome, {
      state: "bad",
      title: t.title,
      body: t.failBody,
    });
    renderIpMap(mapEl, {}, { unavailableEl: mapUnavailable });
  } finally {
    setCheckBusy(btn, false);
  }
}

btn?.addEventListener("click", () => void run());
void run();
