import {
  setStatus,
  setCheckBusy,
  fetchJson,
  checkCopy,
  checkError,
  describeCheckError,
} from "/js/check-common.js";
import {
  fill,
  toolLang,
  setRunState,
  renderSteps,
  hideSteps,
  showTileSkeletons,
  renderTiles,
  setVerdict,
} from "/js/check-ui.js?v=tool1";
import { toolCopy } from "/js/check-tool-copy.js?v=tool3";
import { toolCopy7 } from "/js/check-tool-copy7.js?v=tool3";
import { createHumanCheck } from "/js/check-human.js?v=tool3";

const root = document.querySelector(".tool-page");
const status = document.getElementById("status");
const results = document.getElementById("results");
const verdictCard = document.getElementById("outcome");
const form = document.getElementById("breachForm");
const btn = document.getElementById("runCheck");
const steps = document.getElementById("steps");
const countEl = document.getElementById("breachCount");
const chips = document.getElementById("breachChips");
const cards = document.getElementById("breachCards");
const cardsTitle = document.getElementById("cardsTitle");
const detailsTitle = document.getElementById("detailsTitle");
const emailInput = document.getElementById("email");

const MAX_CARDS = 12;
const lang = toolLang();
const T = { ...toolCopy[lang], ...toolCopy7[lang] };

const human = createHumanCheck({
  el: document.getElementById("breachTurnstile"),
  card: document.getElementById("humanCard"),
  note: document.getElementById("humanNote"),
  button: btn,
  t: T.human,
  lang,
});

function renderCards(names) {
  if (!cards) return;
  cards.replaceChildren();
  const shown = names.slice(0, MAX_CARDS);
  shown.forEach((name, i) => {
    const li = document.createElement("li");
    li.className = "tool-breach";
    li.style.setProperty("--i", String(i));
    const title = document.createElement("strong");
    title.textContent = name;
    const chip = document.createElement("span");
    chip.className = "tool-breach-chip";
    chip.textContent = T.breach.cardChip;
    li.append(title, chip);
    cards.append(li);
  });
  if (names.length > shown.length) {
    const li = document.createElement("li");
    li.className = "tool-breach tool-breach--more";
    li.style.setProperty("--i", String(shown.length));
    li.textContent = fill(T.breach.more, { n: names.length - shown.length });
    cards.append(li);
  }
  if (cardsTitle) cardsTitle.hidden = names.length === 0;
}

function renderChips(names) {
  if (!chips) return;
  chips.replaceChildren();
  names.slice(0, 3).forEach((name) => {
    const li = document.createElement("li");
    li.className = "tool-chip";
    li.textContent = name;
    chips.append(li);
  });
}

function clearOutput() {
  results.classList.remove("is-loading");
  results.replaceChildren();
  renderCards([]);
  renderChips([]);
  if (detailsTitle) detailsTitle.hidden = true;
}

form?.addEventListener("submit", async (event) => {
  event.preventDefault();
  const copy = checkCopy();
  const t = copy.breach;
  const tb = T.breach;
  const email = emailInput?.value.trim() || "";
  human.setBusy(true);
  setCheckBusy(btn, true, t.busy);
  setRunState(root, "checking");
  setVerdict(verdictCard, null);
  clearOutput();
  if (countEl) countEl.textContent = tb.countChecking;
  showTileSkeletons(results, 3);
  renderSteps(steps, tb.steps, 0, T);
  setStatus(status, "running", t.running);
  try {
    await human.ensure();
    if (human.enabled && !human.token()) {
      throw checkError("verifyNeeded");
    }
    renderSteps(steps, tb.steps, 1, T);
    const data = await fetchJson("/api/check/breach", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, turnstile_token: human.token() || undefined }),
    });
    renderSteps(steps, tb.steps, 2, T);
    const names = Array.isArray(data.breaches) ? data.breaches.map(String) : [];
    const count = Number(data.breachCount) || names.length;
    if (countEl) countEl.textContent = String(count);
    renderChips(names);
    renderCards(names);
    if (detailsTitle) detailsTitle.hidden = false;
    renderTiles(results, [
      { label: t.labels.breached, value: data.breached ? t.yes : t.none },
      { label: t.labels.count, value: count },
      { label: t.labels.notice, value: t.notice },
    ], T);
    if (data.breached) {
      setRunState(root, "warn");
      setStatus(status, "warn", t.warnStatus);
      setVerdict(verdictCard, { state: "warn", title: count === 1 ? tb.warnTitleOne : fill(tb.warnTitleMany, { n: count }), body: t.warnBody, history: { tool: "breach", results: { breach: "warn" }, vpnMatch: null } });
    } else {
      setRunState(root, "ok");
      setStatus(status, "ok", t.okStatus);
      setVerdict(verdictCard, { state: "ok", title: tb.okTitle, body: t.okBody, history: { tool: "breach", results: { breach: "pass" }, vpnMatch: null } });
    }
  } catch (err) {
    const message = describeCheckError(err, copy);
    clearOutput();
    if (countEl) countEl.textContent = tb.countIdle;
    setRunState(root, "bad");
    setStatus(status, "bad", message);
    setVerdict(verdictCard, {
      state: "bad",
      title: T.errorTitle,
      body: message + " " + t.failBody,
      actions: [{ label: T.tryAgain, primary: true, onClick: () => { emailInput?.focus(); emailInput?.scrollIntoView({ block: "center" }); } }],
    });
  } finally {
    hideSteps(steps);
    human.reset();
    setCheckBusy(btn, false);
    human.setBusy(false);
  }
});
