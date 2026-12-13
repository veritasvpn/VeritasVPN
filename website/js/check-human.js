/* Human check (Cloudflare Turnstile) for the breach and phishing tools.
   Same script URL, same site key and same server verification as before; this
   module only adds the card state around the widget. The widget's container is
   never moved, scaled or animated: the card fades a shimmer out behind it. */
import { checkError } from "/js/check-common.js";
import { TURNSTILE_SITE_KEY } from "/js/config.js";

const SCRIPT_URL = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
let scriptPromise = null;

function loadTurnstile() {
  if (window.turnstile) return Promise.resolve();
  if (scriptPromise) return scriptPromise;
  scriptPromise = new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = SCRIPT_URL;
    script.async = true;
    script.onload = () => resolve();
    script.onerror = () => {
      scriptPromise = null;
      reject(checkError("verifyLoad"));
    };
    document.head.appendChild(script);
  });
  return scriptPromise;
}

/**
 * @param {{ el: HTMLElement, card: HTMLElement, note: HTMLElement, button: HTMLButtonElement, t: object, lang: string }} opts
 */
export function createHumanCheck({ el, card, note, button, t, lang }) {
  let widgetId = null;
  let token = "";
  let state = "loading";
  let busy = false;
  const enabled = Boolean(el && TURNSTILE_SITE_KEY);
  const idleLabel = button ? button.textContent.trim() : "";
  if (button) button.dataset.idleLabel = idleLabel;

  function paint() {
    if (card) card.dataset.state = state;
    if (note) note.textContent = state === "ready" ? t.ready : state === "failed" ? t.failed : state === "waiting" ? t.waiting : t.loading;
    if (!button || busy) return;
    // Waiting for a token: say so on the button. Failed: keep the button usable so a
    // press explains the problem in plain words instead of doing nothing.
    const wait = enabled && !token && state !== "failed";
    button.disabled = wait;
    button.classList.toggle("is-waiting", wait);
    button.textContent = wait ? t.waiting : idleLabel;
    if (!wait) button.dataset.idleLabel = idleLabel;
  }

  function set(next) {
    state = next;
    paint();
  }

  async function ensure() {
    if (!enabled) return;
    await loadTurnstile();
    el.hidden = false;
    if (widgetId != null) return;
    widgetId = window.turnstile.render(el, {
      sitekey: TURNSTILE_SITE_KEY,
      theme: "dark",
      size: "flexible",
      language: lang === "es" ? "es" : "en",
      callback: (value) => {
        token = value;
        set("ready");
      },
      "expired-callback": () => {
        token = "";
        set("waiting");
      },
      "error-callback": () => {
        token = "";
        set("failed");
      },
    });
    if (!token) set("waiting");
  }

  function reset() {
    token = "";
    if (widgetId != null && window.turnstile) {
      try {
        window.turnstile.reset(widgetId);
      } catch {
        /* ignore */
      }
      set("waiting");
    }
  }

  if (!enabled) {
    if (card) card.hidden = true;
  } else {
    paint();
    void ensure().catch(() => set("failed"));
  }

  return {
    enabled,
    ensure,
    reset,
    token: () => token,
    /** Call around a run so the button label is owned by setCheckBusy while busy. */
    setBusy(value) {
      busy = value;
      if (!value) paint();
    },
  };
}
