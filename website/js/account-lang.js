// Account page language choice (plan B2c).
//
// One URL (/account/). The choice is saved in this browser only, under the
// localStorage key "veritas-lang". With no saved choice, a browser whose
// language starts with "es" gets Spanish, otherwise English. The switch sets
// <html lang>. Static text uses data-copy (text), data-copy-html (markup from
// the copy files only) and data-copy-aria (aria-label).
import en from './account-copy.en.js';
import es from './account-copy.es.js';

export const LANG_STORAGE_KEY = 'veritas-lang';
export const SUPPORTED_LANGS = Object.freeze(['en', 'es']);
const COPY = { en, es };

export function normalizeLang(value) {
  return SUPPORTED_LANGS.includes(value) ? value : null;
}

/** Saved choice wins; otherwise Spanish when the browser language starts with "es". */
export function pickLang(saved, browserLanguages) {
  const chosen = normalizeLang(saved);
  if (chosen) return chosen;
  const list = Array.isArray(browserLanguages) ? browserLanguages : [browserLanguages];
  const first = list.find((l) => typeof l === 'string' && l.trim() !== '');
  return first && first.trim().toLowerCase().startsWith('es') ? 'es' : 'en';
}

function readSaved() {
  try {
    return window.localStorage.getItem(LANG_STORAGE_KEY);
  } catch {
    return null;
  }
}

function browserLangs() {
  const nav = typeof navigator !== 'undefined' ? navigator : {};
  return Array.isArray(nav.languages) && nav.languages.length ? nav.languages : [nav.language];
}

let current = pickLang(readSaved(), browserLangs());
const listeners = new Set();

export function getLang() {
  return current;
}

/** Locale for dates: Latin American Spanish or English. */
export function dateLocale() {
  return current === 'es' ? 'es-419' : 'en';
}

function escapeText(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Copy string for `key` in the current language. Placeholders {name} are
 * replaced with escaped values. With `html`, the copy itself may contain
 * markup (links) and is returned as written.
 */
export function t(key, vars, { html = false } = {}) {
  const table = COPY[current] || en;
  let text = Object.prototype.hasOwnProperty.call(table, key) ? table[key] : en[key];
  if (typeof text !== 'string') return '';
  if (vars) {
    for (const [name, value] of Object.entries(vars)) {
      text = text.split(`{${name}}`).join(html ? escapeText(value) : String(value ?? ''));
    }
  }
  return text;
}

/** Sentence for a B2 billing reason in the current language. */
export function billingReasonText(reason, fallbackKey = 'billing_generic') {
  const key = typeof reason === 'string' ? `billing_${reason}` : '';
  const table = COPY[current] || en;
  if (key && Object.prototype.hasOwnProperty.call(en, key) && typeof table[key] === 'string') return table[key];
  return t(fallbackKey);
}

export function paymentStateText(state) {
  const key = `payment_state_${state}`;
  if (typeof state === 'string' && Object.prototype.hasOwnProperty.call(en, key)) return t(key);
  return t('payment_state_checking');
}

export function applyStaticCopy(root = document) {
  root.querySelectorAll('[data-copy]').forEach((el) => {
    el.textContent = t(el.getAttribute('data-copy'));
  });
  root.querySelectorAll('[data-copy-html]').forEach((el) => {
    el.innerHTML = t(el.getAttribute('data-copy-html'), null, { html: true });
  });
  root.querySelectorAll('[data-copy-aria]').forEach((el) => {
    el.setAttribute('aria-label', t(el.getAttribute('data-copy-aria')));
  });
  document.documentElement.lang = current;
  document.title = t('doc_title');
  document.querySelectorAll('[data-lang-choice]').forEach((btn) => {
    const active = btn.getAttribute('data-lang-choice') === current;
    if (active) btn.setAttribute('aria-current', 'true');
    else btn.removeAttribute('aria-current');
  });
}

export function setLang(lang) {
  const next = normalizeLang(lang);
  if (!next) return;
  try {
    window.localStorage.setItem(LANG_STORAGE_KEY, next);
  } catch {
    // Storage blocked: the choice still applies until the page is reloaded.
  }
  if (next === current) {
    applyStaticCopy();
    return;
  }
  current = next;
  applyStaticCopy();
  listeners.forEach((fn) => fn(current));
}

export function onLangChange(fn) {
  listeners.add(fn);
}

export function initLangSwitch() {
  document.querySelectorAll('[data-lang-choice]').forEach((btn) => {
    btn.addEventListener('click', () => setLang(btn.getAttribute('data-lang-choice')));
  });
  applyStaticCopy();
}
