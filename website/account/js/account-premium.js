// PR 6: visual-only premium polish for /account/. Adds pp- classes and hooks to
// markup that account-app-v4.js renders. It never changes IDs, data-action
// attributes, handlers, or text owned by the app, and never reads or writes
// account data. The Account ID copy button added here only copies the visible ID.

const COPY_LABELS = {
  en: { idle: "Copy", done: "Copied", aria: "Copy Account ID", ok: "Account ID copied to the clipboard.", fail: "Could not copy. Select the Account ID and copy it manually." },
  es: { idle: "Copiar", done: "Copiado", aria: "Copiar el ID de cuenta", ok: "ID de cuenta copiado al portapapeles.", fail: "No se pudo copiar. Selecciona el ID de cuenta y cópialo manualmente." },
};
const labels = () => COPY_LABELS[document.documentElement.lang === "es" ? "es" : "en"];
const CHECK_SVG = '<svg class="pp-copied-check" viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>';
const SWAP = CHECK_SVG + '<span class="pp-swap"><span data-pp-swap-idle></span><span data-pp-swap-done></span></span>';

function pulseDot() {
  const dot = document.createElement("span");
  dot.className = "pp-pulse pp-account-dot";
  dot.setAttribute("aria-hidden", "true");
  return dot;
}

function decorateCards(root) {
  root.querySelectorAll(".account-card, .download-tile").forEach((card) => {
    if (card.classList.contains("pp-account-card")) return;
    card.classList.add("pp-card", "pp-account-card");
    card.setAttribute("data-spotlight", "");
  });
  root.querySelectorAll(".account-card.plan-card, .account-card.upgrade-card").forEach((card) => {
    card.classList.add("pp-border", "pp-account-featured");
  });
  root.querySelectorAll(".account-card.router-result").forEach((card) => card.classList.add("pp-account-reveal"));
}

function decorateButtons(root) {
  root.querySelectorAll(".btn.btn-primary").forEach((btn) => btn.classList.add("pp-shine"));
}

function decorateStatus(root) {
  // Online devices render a leading dot before the connection text; use a pulsing dot.
  root.querySelectorAll(".device-card .device-meta-first").forEach((meta) => {
    if (meta.querySelector(".pp-pulse") || !/^\s*\u25cf\s/.test(meta.textContent)) return;
    const text = meta.textContent.replace(/^\s*\u25cf\s+/, "");
    meta.textContent = text;
    meta.prepend(pulseDot());
  });
  // Active subscription on Home: the plan card shows an expiration line only while Premium.
  root.querySelectorAll(".plan-card .plan-card-title").forEach((title) => {
    const card = title.closest(".plan-card");
    if (!card || title.querySelector(".pp-pulse")) return;
    if (!card.querySelector(".plan-expiration")) return;
    title.prepend(pulseDot());
  });
  // Active subscription on the Subscription page.
  root.querySelectorAll(".account-card .plan-card-meta strong").forEach((strong) => {
    if (strong.querySelector(".pp-pulse")) return;
    if (!/^(active|activa)$/i.test(strong.textContent.trim())) return;
    strong.prepend(pulseDot());
  });
}

function decorateRouterCopy(root) {
  root.querySelectorAll('[data-action="router-copy"]').forEach((btn) => {
    if (btn.hasAttribute("data-pp-copy")) return;
    const text = btn.textContent;
    btn.textContent = "";
    btn.insertAdjacentHTML("beforeend", SWAP);
    btn.querySelector("[data-pp-swap-idle]").textContent = text;
    btn.querySelector("[data-pp-swap-done]").textContent = labels().done;
    btn.classList.add("pp-account-copy");
    btn.setAttribute("data-pp-copy", "");
    // The kit only binds [data-pp-copy] buttons present at load, and this button is rendered later.
    btn.addEventListener("click", () => {
      // The app writes its own plain status line after the clipboard settles.
      // Show the check only once that line reports success.
      const status = document.querySelector("[data-router-status]");
      if (!status) return;
      let timer = 0;
      const watch = new MutationObserver(check);
      function succeed() {
        watch.disconnect();
        window.clearTimeout(timer);
        btn.classList.add("is-copied");
        window.setTimeout(() => btn.classList.remove("is-copied"), 1600);
      }
      function check() {
        const msg = status.textContent.trim();
        if (!msg) return;
        if (/fail|did not work|no se pudo|error/i.test(msg)) {
          watch.disconnect();
          window.clearTimeout(timer);
          btn.classList.remove("is-copied");
          return;
        }
        if (/copied|copiad/i.test(msg)) succeed();
      }
      watch.observe(status, { childList: true, characterData: true, subtree: true });
      timer = window.setTimeout(() => watch.disconnect(), 4000);
    });
  });
}

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

function decorateAccountId(root) {
  root.querySelectorAll("code.account-id-value").forEach((code) => {
    if (code.parentElement.querySelector(".pp-account-id-copy")) return;
    const value = code.textContent.trim();
    if (!value || value === "\u2014") return;
    const l = labels();
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "btn btn-outline btn-sm pp-account-copy pp-account-id-copy";
    btn.setAttribute("data-pp-copy", "");
    btn.setAttribute("aria-label", l.aria);
    btn.insertAdjacentHTML("beforeend", SWAP);
    btn.querySelector("[data-pp-swap-idle]").textContent = l.idle;
    btn.querySelector("[data-pp-swap-done]").textContent = l.done;
    const status = document.createElement("span");
    status.className = "pp-account-copy-status";
    status.setAttribute("role", "status");
    status.setAttribute("aria-live", "polite");
    btn.addEventListener("click", async () => {
      const ok = await copyText(code.textContent.trim());
      btn.classList.toggle("is-copied", ok);
      if (ok) window.setTimeout(() => btn.classList.remove("is-copied"), 1600);
      status.textContent = ok ? labels().ok : labels().fail;
    });
    code.insertAdjacentElement("afterend", btn);
    btn.insertAdjacentElement("afterend", status);
  });
}

function decorateSections(root) {
  root.querySelectorAll(":scope > .account-section").forEach((section) => section.classList.add("pp-account-section"));
}

function decorateNav() {
  const nav = document.querySelector(".account-nav");
  if (!nav) return;
  let bar = nav.querySelector(".pp-account-nav-indicator");
  if (!bar) {
    bar = document.createElement("span");
    bar.className = "pp-account-nav-indicator";
    bar.setAttribute("aria-hidden", "true");
    nav.prepend(bar);
  }
  const active = nav.querySelector(".account-nav-link.is-active");
  if (!active || !active.offsetHeight) return;
  // Only write when something changed: rewriting the class attribute would retrigger the nav observer.
  const height = active.offsetHeight + "px";
  const transform = "translateY(" + active.offsetTop + "px)";
  if (bar.style.height !== height) bar.style.height = height;
  if (bar.style.transform !== transform) bar.style.transform = transform;
  if (!bar.classList.contains("is-ready")) bar.classList.add("is-ready");
}

function decorate() {
  const content = document.getElementById("accountContent");
  if (!content) return;
  decorateCards(content);
  decorateButtons(content);
  decorateStatus(content);
  decorateRouterCopy(content);
  decorateAccountId(content);
  decorateSections(content);
  decorateNav();
}

const content = document.getElementById("accountContent");
if (content) {
  let queued = false;
  new MutationObserver(() => {
    if (queued) return;
    queued = true;
    queueMicrotask(() => {
      queued = false;
      decorate();
    });
  }).observe(content, { childList: true, subtree: true });
  decorate();
}

const nav = document.querySelector(".account-nav");
if (nav) {
  new MutationObserver(() => decorateNav()).observe(nav, { attributes: true, subtree: true, attributeFilter: ["class"] });
  window.addEventListener("resize", () => decorateNav());
  decorateNav();
}
const boot = document.getElementById("accountBoot");
if (boot && !boot.querySelector(".pp-account-shimmer")) {
  const shimmer = document.createElement("div");
  shimmer.className = "pp-account-shimmer";
  shimmer.setAttribute("aria-hidden", "true");
  boot.append(shimmer);
}
