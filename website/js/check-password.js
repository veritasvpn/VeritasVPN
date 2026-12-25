// Local password and passphrase generator (zero-cost features plan, item 13).
// Uses crypto.getRandomValues with rejection sampling, so no value is favored (no modulo bias).
// Nothing is stored, sent, or put in the URL.
import { WORDS } from "./passphrase-words.js";

export const SETS = {
  lower: "abcdefghijkmnopqrstuvwxyz",
  upper: "ABCDEFGHJKLMNPQRSTUVWXYZ",
  digits: "23456789",
  symbols: "!#$%&()*+,-./:;<=>?@[]^_{|}~",
};
export const AMBIGUOUS = { lower: "l", upper: "IO", digits: "01", symbols: "" };
export const FULL = { lower: "abcdefghijklmnopqrstuvwxyz", upper: "ABCDEFGHIJKLMNOPQRSTUVWXYZ", digits: "0123456789" };

export const LIMITS = { minLength: 4, maxLength: 128, minWords: 3, maxWords: 12 };

function randomBytes(n, rng) {
  const buf = new Uint8Array(n);
  if (rng) return rng(buf);
  const c = globalThis.crypto;
  if (!c || typeof c.getRandomValues !== "function") throw new Error("no-crypto");
  // getRandomValues accepts at most 65536 bytes per call.
  for (let i = 0; i < n; i += 65536) c.getRandomValues(buf.subarray(i, Math.min(n, i + 65536)));
  return buf;
}

/** Uniform integer in [0, max) by rejection sampling on 32-bit draws. */
export function randomInt(max, rng) {
  if (!Number.isInteger(max) || max < 1 || max > 0x100000000) throw new Error("bad-range");
  if (max === 1) return 0;
  const limit = Math.floor(0x100000000 / max) * max;
  for (;;) {
    const b = randomBytes(4, rng);
    const v = ((b[0] << 24) | (b[1] << 16) | (b[2] << 8) | b[3]) >>> 0;
    if (v < limit) return v % max;
  }
}

export function charsetFor(options = {}) {
  const avoid = options.avoidAmbiguous !== false;
  let chars = "";
  const used = [];
  for (const key of ["lower", "upper", "digits", "symbols"]) {
    if (!options[key]) continue;
    let set = SETS[key];
    if (!avoid && FULL[key]) set = FULL[key];
    chars += set;
    used.push(set);
  }
  return { chars, groups: used };
}

export function generatePassword(options = {}, rng) {
  const length = Math.min(LIMITS.maxLength, Math.max(LIMITS.minLength, Math.floor(Number(options.length) || 20)));
  const { chars, groups } = charsetFor(options);
  if (!chars) throw new Error("no-charset");
  for (let attempt = 0; attempt < 200; attempt++) {
    let out = "";
    for (let i = 0; i < length; i++) out += chars[randomInt(chars.length, rng)];
    // Make sure every chosen set appears at least once when the length allows it.
    if (groups.length <= length && groups.every((g) => [...out].some((ch) => g.includes(ch)))) {
      return { value: out, length, poolSize: chars.length, entropy: passwordEntropy(length, chars.length) };
    }
  }
  throw new Error("no-charset");
}

export function passwordEntropy(length, poolSize) {
  return length * Math.log2(poolSize);
}

export const WORDLIST = WORDS;

export function generatePassphrase(options = {}, rng) {
  const count = Math.min(LIMITS.maxWords, Math.max(LIMITS.minWords, Math.floor(Number(options.words) || 6)));
  const sep = typeof options.separator === "string" ? options.separator.slice(0, 3) : "-";
  const words = [];
  for (let i = 0; i < count; i++) {
    let w = WORDS[randomInt(WORDS.length, rng)];
    if (options.capitalize) w = w[0].toUpperCase() + w.slice(1);
    words.push(w);
  }
  let value = words.join(sep);
  let extraBits = 0;
  if (options.addDigit) {
    const d = String(randomInt(10, rng));
    value += sep + d;
    extraBits = Math.log2(10);
  }
  return { value, words: count, entropy: count * Math.log2(WORDS.length) + extraBits, listSize: WORDS.length };
}

/** Strength bucket from entropy bits. */
export function strengthLevel(bits) {
  if (bits < 40) return "weak";
  if (bits < 60) return "fair";
  if (bits < 80) return "strong";
  if (bits < 110) return "very-strong";
  return "excellent";
}

/** Rough offline crack time for display, assuming 100 billion guesses per second. */
export function crackSeconds(bits) {
  return Math.pow(2, bits - 1) / 1e11;
}

const COPY = {
  en: {
    levels: { weak: "Weak", fair: "Fair", strong: "Strong", "very-strong": "Very strong", excellent: "Excellent" },
    bits: (b) => Math.round(b) + " bits of entropy",
    crack: "Estimated time to crack offline: ",
    units: { second: "seconds", minute: "minutes", hour: "hours", day: "days", year: "years" },
    instant: "instantly",
    forever: "billions of years",
    copied: "Copied.",
    copyFail: "Copying did not work in this browser. The value is selected, so you can copy it with your keyboard.",
    noCharset: "Choose at least one kind of character.",
    noCrypto: "This browser does not offer secure random numbers, so no password was generated.",
    cleared: "Cleared because the page was hidden.",
  },
  es: {
    levels: { weak: "Débil", fair: "Aceptable", strong: "Fuerte", "very-strong": "Muy fuerte", excellent: "Excelente" },
    bits: (b) => Math.round(b) + " bits de entropía",
    crack: "Tiempo estimado para descifrarla sin conexión: ",
    units: { second: "segundos", minute: "minutos", hour: "horas", day: "días", year: "años" },
    instant: "al instante",
    forever: "miles de millones de años",
    copied: "Copiado.",
    copyFail: "Este navegador no permitió copiar. El valor está seleccionado, así que puedes copiarlo con el teclado.",
    noCharset: "Elige al menos un tipo de carácter.",
    noCrypto: "Este navegador no ofrece números aleatorios seguros, así que no se generó ninguna contraseña.",
    cleared: "Se borró porque la página quedó oculta.",
  },
};

export function crackTimeText(bits, lang = "en") {
  const t = COPY[lang] || COPY.en;
  const s = crackSeconds(bits);
  if (s < 1) return t.instant;
  const units = [[1, "second"], [60, "minute"], [3600, "hour"], [86400, "day"], [31557600, "year"]];
  let chosen = units[0];
  for (const u of units) if (s >= u[0]) chosen = u;
  const n = s / chosen[0];
  if (chosen[1] === "year" && n > 1e12) return t.forever;
  const fmt = n >= 1000 ? n.toExponential(1).replace("e+", " × 10^") : n >= 10 ? String(Math.round(n)) : n.toFixed(1);
  return fmt + " " + t.units[chosen[1]];
}

async function copyText(text, fallbackEl) {
  try {
    if (navigator.clipboard && window.isSecureContext) { await navigator.clipboard.writeText(text); return true; }
  } catch { /* fall through */ }
  try {
    if (fallbackEl) { fallbackEl.focus(); fallbackEl.select(); return document.execCommand("copy"); }
  } catch { /* ignore */ }
  return false;
}

function initPage() {
  const root = document.querySelector("[data-password-tool]");
  if (!root) return;
  const lang = document.documentElement.lang === "es" ? "es" : "en";
  const t = COPY[lang];
  const out = root.querySelector("#ptOutput");
  const status = root.querySelector("#ptStatus");
  const bitsEl = root.querySelector("#ptBits");
  const levelEl = root.querySelector("#ptLevel");
  const crackEl = root.querySelector("#ptCrack");
  const meter = root.querySelector("#ptMeter");
  const copyBtn = root.querySelector("#ptCopy");
  const copyStatus = root.querySelector("#ptCopyStatus");
  const modeInputs = root.querySelectorAll("input[name='ptMode']");
  const pwOpts = root.querySelector("#ptPasswordOptions");
  const ppOpts = root.querySelector("#ptPassphraseOptions");

  const val = (id) => root.querySelector("#" + id);
  const syncLabels = () => {
    val("ptLengthOut").textContent = val("ptLength").value;
    val("ptWordsOut").textContent = val("ptWords").value;
  };

  function mode() {
    const m = [...modeInputs].find((i) => i.checked);
    return m ? m.value : "password";
  }

  function generate() {
    syncLabels();
    const isPw = mode() === "password";
    pwOpts.hidden = !isPw;
    ppOpts.hidden = isPw;
    copyStatus.textContent = "";
    let res;
    try {
      if (isPw) {
        res = generatePassword({
          length: val("ptLength").value,
          lower: val("ptLower").checked,
          upper: val("ptUpper").checked,
          digits: val("ptDigits").checked,
          symbols: val("ptSymbols").checked,
          avoidAmbiguous: val("ptAvoid").checked,
        });
      } else {
        res = generatePassphrase({
          words: val("ptWords").value,
          separator: val("ptSeparator").value,
          capitalize: val("ptCapitalize").checked,
          addDigit: val("ptAddDigit").checked,
        });
      }
    } catch (e) {
      out.value = "";
      status.textContent = e && e.message === "no-crypto" ? t.noCrypto : t.noCharset;
      status.dataset.tone = "bad";
      bitsEl.textContent = "";
      levelEl.textContent = "";
      crackEl.textContent = "";
      meter.dataset.level = "none";
      return;
    }
    out.value = res.value;
    const level = strengthLevel(res.entropy);
    bitsEl.textContent = t.bits(res.entropy);
    levelEl.textContent = t.levels[level];
    crackEl.textContent = t.crack + crackTimeText(res.entropy, lang);
    meter.dataset.level = level;
    root.dataset.mode = isPw ? "password" : "passphrase";
    status.textContent = "";
    status.dataset.tone = "";
  }

  root.querySelector("#ptGenerate").addEventListener("click", generate);
  root.querySelectorAll("input, select").forEach((el) => {
    if (el === out) return;
    el.addEventListener("input", generate);
    el.addEventListener("change", generate);
  });
  const reveal = root.querySelector("#ptReveal");
  reveal.addEventListener("click", () => {
    const hidden = out.type === "password";
    out.type = hidden ? "text" : "password";
    reveal.setAttribute("aria-pressed", hidden ? "true" : "false");
    reveal.textContent = hidden ? reveal.dataset.hide : reveal.dataset.show;
  });
  copyBtn.addEventListener("click", async () => {
    if (!out.value) return;
    const was = out.type;
    out.type = "text";
    const ok = await copyText(out.value, out);
    out.type = was;
    copyStatus.textContent = ok ? t.copied : t.copyFail;
  });
  // Clear the generated value when the page is hidden.
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden" && out.value) {
      out.value = "";
      copyStatus.textContent = "";
      status.textContent = t.cleared;
    }
  });
  generate();
}

if (typeof document !== "undefined") initPage();
