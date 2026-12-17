import {
  setStatus,
  setCheckBusy,
  collectBrowserFacts,
  checkCopy,
} from "/js/check-common.js";
import { toolLang, setRunState, showTileSkeletons, renderTiles, setVerdict } from "/js/check-ui.js?v=tool1";
import { toolCopy } from "/js/check-tool-copy.js?v=tool3";
import { toolCopy6 } from "/js/check-tool-copy6.js?v=tool3";

const root = document.querySelector(".tool-page");
const status = document.getElementById("status");
const results = document.getElementById("results");
const verdictCard = document.getElementById("outcome");
const btn = document.getElementById("runCheck");
const flipGrid = document.getElementById("flipGrid");

function fillCards(values) {
  if (!flipGrid) return;
  flipGrid.querySelectorAll(".tool-flip-card").forEach((card, i) => {
    card.classList.remove("is-flipped");
    const v = card.querySelector(".tool-flip-value");
    if (v) v.textContent = values[card.dataset.key] ?? "—";
    card.style.setProperty("--i", String(i));
  });
  void flipGrid.offsetWidth;
  flipGrid.querySelectorAll(".tool-flip-card").forEach((card) => card.classList.add("is-flipped"));
}

function run() {
  if (!btn) return;
  const lang = toolLang();
  const copy = checkCopy();
  const t = copy.browser;
  const tt = { ...toolCopy[lang], ...toolCopy6[lang] };
  const labels = t.labels;
  setRunState(root, "checking");
  setCheckBusy(btn, true, t.busy);
  setVerdict(verdictCard, null);
  showTileSkeletons(results, 6);
  setStatus(status, "running", t.running);
  window.requestAnimationFrame(() => {
    window.setTimeout(() => {
      const facts = collectBrowserFacts();
      fillCards({
        language: facts.language || "—",
        timezone: facts.timezone || "—",
        screen: facts.screen || "—",
        platform: facts.platform || "—",
        cores: facts.hardwareConcurrency || "—",
        touch: String(facts.touchPoints),
      });
      renderTiles(results, [
        { label: labels.userAgent, value: facts.userAgent, copy: true },
        { label: labels.language, value: facts.language },
        { label: labels.languages, value: facts.languages },
        { label: labels.platform, value: facts.platform },
        { label: labels.timezone, value: facts.timezone },
        { label: labels.tzOffset, value: facts.timezoneOffsetMin },
        { label: labels.screen, value: facts.screen },
        { label: labels.viewport, value: facts.viewport },
        { label: labels.cores, value: facts.hardwareConcurrency },
        { label: labels.memory, value: facts.deviceMemory },
        { label: labels.touch, value: facts.touchPoints },
        { label: labels.cookies, value: facts.cookieEnabled ? t.yes : t.no },
        { label: labels.dnt, value: facts.doNotTrack || t.unset },
        { label: labels.network, value: facts.connection || t.unavailable },
      ], tt);
      setRunState(root, "neutral");
      setStatus(status, "ok", t.done);
      setVerdict(verdictCard, { state: "neutral", title: tt.browser.doneTitle, body: t.body, history: { tool: "browser", results: { browser: "unknown" }, vpnMatch: null } });
      setCheckBusy(btn, false);
    }, 180);
  });
}

btn?.addEventListener("click", run);
run();
