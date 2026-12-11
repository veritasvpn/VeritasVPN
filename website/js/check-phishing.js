import {
  addResult,
  checkCopy,
  checkError,
  clearResults,
  describeCheckError,
  fetchJson,
  fillCopy,
  pageLang,
  setCheckBusy,
  setOutcome,
  setStatus,
  showResultSkeletons,
} from "/js/check-common.js";
import { TURNSTILE_SITE_KEY } from "/js/config.js";

const form = document.getElementById("phishingForm");
const input = document.getElementById("url");
const button = document.getElementById("runCheck");
const status = document.getElementById("status");
const outcome = document.getElementById("outcome");
const results = document.getElementById("results");
const turnstileEl = document.getElementById("phishingTurnstile");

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
  /* widget stays hidden until the next attempt reports the error */
});

function titleCase(value) {
  return String(value || "").replaceAll("_", " ").replace(/\b\w/g, (letter) => letter.toUpperCase());
}

/** The server sends a fixed English sentence and a stable code. Show the copy for that code. */
function findingText(finding, t) {
  const template = t.findings[finding.code];
  if (!template) return pageLang() === "en" ? finding.message : t.findingOther;
  const brand = /mentions (.+?) but is not an official/.exec(String(finding.message || ""));
  return fillCopy(template, { brand: brand ? brand[1] : "" });
}

form?.addEventListener("submit", async (event) => {
  event.preventDefault();
  const copy = checkCopy();
  const t = copy.phishing;
  const url = input.value.trim();
  clearResults(results);
  setOutcome(outcome, null);
  setStatus(status, "running", t.running);
  showResultSkeletons(results, 3);
  setCheckBusy(button, true, t.busy);
  try {
    await ensureTurnstile();
    if (TURNSTILE_SITE_KEY && !turnstileToken) {
      throw checkError("verifyNeeded");
    }
    const data = await fetchJson("https://api.veritasvpn.cloud/api/v1/phishing/check", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url, turnstile_token: turnstileToken || undefined }),
    });
    const verdict = t.verdicts[data.verdict] || t.verdicts.suspicious;
    clearResults(results);
    addResult(results, t.labels.assessment, verdict.label);
    addResult(results, t.labels.host, data.hostname);
    addResult(results, t.labels.ips, (data.resolvedIps || []).join(", ") || t.notAvailable);
    if (data.tls) {
      addResult(
        results,
        t.labels.tls,
        data.tls.verified
          ? data.tls.issuer
            ? fillCopy(t.tlsVerifiedBy, { issuer: data.tls.issuer })
            : t.tlsVerified
          : t.tlsUnverified,
      );
      if (data.tls.expiresAt) {
        addResult(results, t.labels.expires, new Date(data.tls.expiresAt).toLocaleString(pageLang()));
      }
    }
    for (const finding of data.findings || []) {
      addResult(results, t.severity[finding.severity] || titleCase(finding.severity), findingText(finding, t));
    }
    addResult(results, t.labels.privacy, t.notice);
    setStatus(status, verdict.state, verdict.label);
    setOutcome(outcome, { state: verdict.state, title: t.title, body: verdict.body });
  } catch (error) {
    clearResults(results);
    setStatus(status, "bad", describeCheckError(error, copy));
    setOutcome(outcome, { state: "bad", title: t.failTitle, body: t.failBody });
  } finally {
    resetTurnstile();
    setCheckBusy(button, false);
  }
});
