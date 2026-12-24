/**
 * PR 2 page helpers for the legacy utility pages and billing return pages (EN + ES).
 * First-party, no dependencies. Each helper only acts on hooks that exist on the page,
 * and nothing here changes the auth, reset, verify or billing logic of the page scripts.
 *
 *   .pp-lang-switch a[data-pp-keep]   language links keep the query string and #token fragment
 *   [data-pp-404]                    the shared 404 page shows Spanish when the missing path is /es/...
 *   .pp-auth [data-pp-state-from]    auth card state (pending / ok / error) follows the status text
 *   #resetForm + .pp-reqs            password strength meter follows the requirement ticks
 *   [data-pp-refresh]                status page: reload to run the checks again
 *   [data-pp-checked]                status page: translate the "Checked …" timestamp on Spanish pages
 *   [data-pp-tr]                     Spanish pages: fixed English sentences written by the page scripts are translated
 */

const html = document.documentElement;
const isEs = () => html.lang === "es" || html.getAttribute("data-pp-lang") === "es";

function keepQueryAndHash() {
  const suffix = location.search + location.hash;
  if (!suffix) return;
  document.querySelectorAll(".pp-lang-switch a[data-pp-keep]").forEach((a) => {
    const base = a.getAttribute("href").split(/[?#]/)[0];
    a.setAttribute("href", base + suffix);
  });
}

const NOT_FOUND_ES = {
  title: "Página no encontrada · VeritasVPN",
  kicker: "Error 404",
  heading: "Página no encontrada",
  lede: "La página que solicitaste no existe o cambió de lugar.",
  home: "Volver a VeritasVPN",
  recover: "O prueba una de estas páginas",
  cards: [
    ["Comprobación de privacidad", "Comprueba tu IP, DNS, WebRTC y fugas del navegador."],
    ["Aprender", "Guías claras sobre VPN, DNS y privacidad en línea."],
    ["Descargas", "Obtén VeritasVPN para Android, Linux y Windows."],
    ["Soporte", "Respuestas listas para copiar y cómo contactarnos."],
  ],
  links: ["/es/check/", "/es/learn/", "/downloads", "/support"],
};

function setText(el, text) { if (el) el.textContent = text; }

/** Switch the shared 404 page to Spanish. Keeps every element and link working. */
export function applySpanishNotFound(doc = document) {
  const root = doc.querySelector("[data-pp-404]");
  if (!root || doc.documentElement.getAttribute("data-pp-lang") === "es") return false;
  doc.documentElement.lang = "es";
  doc.documentElement.setAttribute("data-pp-lang", "es");
  doc.title = NOT_FOUND_ES.title;
  const logo = doc.querySelector(".navbar .logo");
  if (logo) logo.setAttribute("href", "/es/");
  setText(root.querySelector("[data-pp-404-kicker]"), NOT_FOUND_ES.kicker);
  setText(root.querySelector("[data-pp-404-heading]"), NOT_FOUND_ES.heading);
  setText(root.querySelector("[data-pp-404-lede]"), NOT_FOUND_ES.lede);
  setText(root.querySelector("[data-pp-404-home]"), NOT_FOUND_ES.home);
  const home = root.querySelector("[data-pp-404-home]");
  if (home) home.setAttribute("href", "/es/");
  setText(root.querySelector("[data-pp-404-recover]"), NOT_FOUND_ES.recover);
  root.querySelectorAll("[data-pp-404-card]").forEach((card, i) => {
    const copy = NOT_FOUND_ES.cards[i];
    if (!copy) return;
    const strong = card.querySelector("strong");
    if (strong && strong.firstChild) strong.firstChild.nodeValue = copy[0];
    setText(card.querySelector("small"), copy[1]);
    if (NOT_FOUND_ES.links[i]) card.setAttribute("href", NOT_FOUND_ES.links[i]);
  });
  const sw = doc.querySelector(".pp-lang-switch");
  if (sw) {
    sw.setAttribute("aria-label", "Idioma");
    sw.querySelectorAll("a").forEach((a) => {
      if (a.getAttribute("hreflang") === "es") a.setAttribute("aria-current", "true");
      else a.removeAttribute("aria-current");
    });
  }
  const footer = doc.querySelector("footer.footer");
  if (footer) footer.setAttribute("lang", "es");
  return true;
}

function init404() {
  if (!document.querySelector("[data-pp-404]")) return;
  const forced = new URLSearchParams(location.search).get("lang");
  if (location.pathname.startsWith("/es/") || location.pathname === "/es" || forced === "es") applySpanishNotFound();
  // The ES switch on the 404 page keeps the missing address in the URL and only changes the language.
  document.querySelectorAll("[data-pp-404-lang]").forEach((a) => {
    a.addEventListener("click", (event) => {
      if (a.getAttribute("hreflang") !== "es" || location.pathname.startsWith("/es")) return;
      event.preventDefault();
      applySpanishNotFound();
    });
  });
}

function initAuthState() {
  document.querySelectorAll(".pp-auth[data-pp-state-from]").forEach((card) => {
    const source = document.getElementById(card.getAttribute("data-pp-state-from"));
    if (!source) return;
    const form = card.querySelector("#resetForm");
    const update = () => {
      const text = (source.textContent || "").trim();
      let state = card.getAttribute("data-pp-pending") === text || /…$/.test(text) ? "pending" : "";
      if (form && form.hidden && !source.classList.contains("ok")) state = "missing";
      else if (source.classList.contains("ok")) state = "ok";
      else if (!state && text && card.hasAttribute("data-pp-message-state")) state = "error";
      if (!state && card.hasAttribute("data-pp-status-state")) {
        state = card.getAttribute("data-pp-ok") === text ? "ok" : text ? "error" : "pending";
      }
      if (state) card.setAttribute("data-pp-state", state);
    };
    update();
    new MutationObserver(update).observe(source, { childList: true, characterData: true, subtree: true, attributes: true });
    if (form) new MutationObserver(update).observe(form, { attributes: true, attributeFilter: ["hidden"] });
  });
}

function initStrength() {
  const form = document.getElementById("resetForm");
  const meter = document.querySelector(".pp-meter");
  const reqs = document.querySelector(".pp-reqs");
  if (!form || !meter || !reqs) return;
  const items = Array.from(reqs.querySelectorAll("li"));
  const update = () => {
    const met = items.filter((li) => li.classList.contains("ok")).length;
    meter.style.setProperty("--pp-strength", (items.length ? met / items.length : 0).toFixed(2));
  };
  update();
  new MutationObserver(update).observe(reqs, { attributes: true, subtree: true, attributeFilter: ["class"] });
}

function initStatusRefresh() {
  document.querySelectorAll("[data-pp-refresh]").forEach((btn) => {
    btn.addEventListener("click", () => location.reload());
  });
}

const ES_TEXT = new Map(Object.entries({
  "Operational": "Operativo",
  "Unavailable": "No disponible",
  "Temporarily gated": "Temporalmente limitado",
  "Stale": "Desactualizado",
  "Exit check failed": "Falló la comprobación de salida",
  "Checking…": "Comprobando…",
  "Paraguay exit": "Salida de Paraguay",
  "Verifying your email…": "Verificando tu correo…",
  "Please keep this page open for a moment.": "Mantén esta página abierta un momento.",
  "Email verified": "Correo verificado",
  "Your account is active. You can now sign in from the website or any VeritasVPN app.": "Tu cuenta está activa. Ya puedes iniciar sesión desde el sitio web o desde cualquier app de VeritasVPN.",
  "This link is invalid or expired": "Este enlace no es válido o ha caducado",
  "Enter your email below and we will send a fresh single-use verification link.": "Escribe tu correo abajo y te enviaremos un nuevo enlace de verificación de un solo uso.",
  "If this account is awaiting verification, a new link has been sent.": "Si esta cuenta está pendiente de verificación, se ha enviado un nuevo enlace.",
  "This reset link is missing or invalid.": "Este enlace para restablecer la contraseña falta o no es válido.",
  "Use a password that meets all requirements.": "Usa una contraseña que cumpla todos los requisitos.",
  "Passwords do not match.": "Las contraseñas no coinciden.",
  "Updating password…": "Actualizando la contraseña…",
  "Your password has been updated. You can now sign in.": "Tu contraseña se ha actualizado. Ya puedes iniciar sesión.",
  "This reset link is invalid or expired.": "Este enlace para restablecer la contraseña no es válido o ha caducado.",
  "Could not update your password.": "No se pudo actualizar tu contraseña.",
  "Set new password": "Guardar nueva contraseña",
  "Returning to the app now…": "Volviendo a la app…",
  "If VeritasVPN did not open, tap Open VeritasVPN.": "Si VeritasVPN no se abrió, toca Abrir VeritasVPN.",
}));

/** Spanish pages: translate the fixed English sentences the unchanged page scripts write. */
export function spanishText(text) {
  const trimmed = String(text || "").trim();
  if (ES_TEXT.has(trimmed)) return ES_TEXT.get(trimmed);
  if (trimmed.startsWith("Paraguay exit · ")) return "Salida de Paraguay · " + trimmed.slice("Paraguay exit · ".length);
  return null;
}

function initSpanishText() {
  if (!isEs()) return;
  const targets = document.querySelectorAll("[data-pp-tr]");
  const translate = (el) => {
    const next = spanishText(el.textContent);
    if (next !== null && next !== el.textContent) el.textContent = next;
  };
  targets.forEach((el) => {
    translate(el);
    new MutationObserver(() => translate(el)).observe(el, { childList: true, characterData: true, subtree: true });
  });
}

function initCheckedAt() {
  const el = document.querySelector("[data-pp-checked]");
  if (!el || !isEs()) return;
  const translate = () => {
    const text = el.textContent || "";
    if (text.startsWith("Checked ")) {
      el.textContent = "Comprobado: " + new Date().toLocaleString("es");
    }
  };
  translate();
  new MutationObserver(translate).observe(el, { childList: true, characterData: true, subtree: true });
}

function init() {
  keepQueryAndHash();
  init404();
  initAuthState();
  initStrength();
  initStatusRefresh();
  initCheckedAt();
  initSpanishText();
}

if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
else init();
