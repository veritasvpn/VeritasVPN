import {
  setStatus,
  setCheckBusy,
  setOutcome,
  showResultSkeletons,
  clearResults,
  addResult,
  collectBrowserFacts,
  checkCopy,
} from "/js/check-common.js";

const status = document.getElementById("status");
const results = document.getElementById("results");
const outcome = document.getElementById("outcome");
const btn = document.getElementById("runCheck");

function run() {
  if (!btn) return;
  const copy = checkCopy();
  const t = copy.browser;
  const labels = t.labels;
  setCheckBusy(btn, true, t.busy);
  setOutcome(outcome, null);
  showResultSkeletons(results, 5);
  setStatus(status, "running", t.running);
  window.requestAnimationFrame(() => {
    window.setTimeout(() => {
      clearResults(results);
      const facts = collectBrowserFacts();
      addResult(results, labels.userAgent, facts.userAgent);
      addResult(results, labels.language, facts.language);
      addResult(results, labels.languages, facts.languages);
      addResult(results, labels.platform, facts.platform);
      addResult(results, labels.timezone, facts.timezone);
      addResult(results, labels.tzOffset, facts.timezoneOffsetMin);
      addResult(results, labels.screen, facts.screen);
      addResult(results, labels.viewport, facts.viewport);
      addResult(results, labels.cores, facts.hardwareConcurrency);
      addResult(results, labels.memory, facts.deviceMemory);
      addResult(results, labels.touch, facts.touchPoints);
      addResult(results, labels.cookies, facts.cookieEnabled ? t.yes : t.no);
      addResult(results, labels.dnt, facts.doNotTrack || t.unset);
      addResult(results, labels.network, facts.connection || t.unavailable);
      setStatus(status, "ok", t.done);
      setOutcome(outcome, {
        state: "ok",
        title: t.title,
        body: t.body,
      });
      setCheckBusy(btn, false);
    }, 180);
  });
}

btn?.addEventListener("click", run);
run();
