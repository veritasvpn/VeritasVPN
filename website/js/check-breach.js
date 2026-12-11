import {
  setStatus,
  setCheckBusy,
  setOutcome,
  showResultSkeletons,
  clearResults,
  addResult,
  fetchJson,
  checkCopy,
  checkError,
  describeCheckError,
} from "/js/check-common.js";
import { TURNSTILE_SITE_KEY } from "/js/config.js";

const status = document.getElementById("status");
const results = document.getElementById("results");
const outcome = document.getElementById("outcome");
const form = document.getElementById("breachForm");
const btn = document.getElementById("runCheck");
const turnstileEl = document.getElementById("breachTurnstile");

let turnstileWidgetId = null;
let turnstileToken = "";
let turnstileScriptPromise = null;

function loadTurnstile() {
  if (window.turnstile) return Promise.resolve();
  if (turnstileScriptPromise) return turnstileScriptPromise;
  turnstileScriptPromise = new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
    script.async = true;
    script.onload = () => resolve();
    script.onerror = () => reject(checkError("verifyLoad"));
    document.head.appendChild(script);
  });
  return turnstileScriptPromise;
}

async function ensureTurnstile() {
  if (!turnstileEl || !TURNSTILE_SITE_KEY) return;
  await loadTurnstile();
  turnstileEl.hidden = false;
  if (turnstileWidgetId != null) return;
  turnstileWidgetId = window.turnstile.render(turnstileEl, {
    sitekey: TURNSTILE_SITE_KEY,
    callback: (token) => {
      turnstileToken = token;
    },
    "expired-callback": () => {
      turnstileToken = "";
    },
    "error-callback": () => {
      turnstileToken = "";
    },
  });
}

function resetTurnstile() {
  turnstileToken = "";
  if (turnstileWidgetId != null && window.turnstile) {
    try {
      window.turnstile.reset(turnstileWidgetId);
    } catch {
      /* ignore */
    }
  }
}

void ensureTurnstile().catch(() => {
  /* widget optional until submit */
});

form?.addEventListener("submit", async (event) => {
  event.preventDefault();
  const copy = checkCopy();
  const t = copy.breach;
  const email = document.getElementById("email")?.value.trim() || "";
  setCheckBusy(btn, true, t.busy);
  setOutcome(outcome, null);
  showResultSkeletons(results, 3);
  setStatus(status, "running", t.running);
  try {
    await ensureTurnstile();
    if (TURNSTILE_SITE_KEY && !turnstileToken) {
      throw checkError("verifyNeeded");
    }
    const data = await fetchJson("/api/check/breach", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, turnstile_token: turnstileToken || undefined }),
    });
    clearResults(results);
    addResult(results, t.labels.breached, data.breached ? t.yes : t.none);
    addResult(results, t.labels.count, data.breachCount);
    if (data.breaches && data.breaches.length) {
      addResult(results, t.labels.sources, data.breaches.join(", "));
    }
    addResult(results, t.labels.notice, t.notice);
    if (data.breached) {
      setStatus(status, "warn", t.warnStatus);
      setOutcome(outcome, { state: "warn", title: t.title, body: t.warnBody });
    } else {
      setStatus(status, "ok", t.okStatus);
      setOutcome(outcome, { state: "ok", title: t.title, body: t.okBody });
    }
  } catch (err) {
    clearResults(results);
    setStatus(status, "bad", describeCheckError(err, copy));
    setOutcome(outcome, { state: "bad", title: t.title, body: t.failBody });
  } finally {
    resetTurnstile();
    setCheckBusy(btn, false);
  }
});
