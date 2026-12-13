/**
 * VeritasVPN motion helpers (website rework step 3). First-party, no dependencies.
 *
 * - Picks a motion tier: "full", "lite" (low-end device or Data Saver) or "reduced"
 *   (prefers-reduced-motion), and mirrors it on <html> as motion-ok / motion-lite /
 *   motion-reduced so CSS can follow.
 * - Reveals [data-reveal] elements as they scroll into view, staggering children
 *   of [data-stagger].
 * - Keeps --mx / --my on [data-spotlight] elements for fine pointers.
 * - Marks sections that are off-screen with data-offscreen so ambient loops pause.
 * - Skips page-to-page transitions in the lite tier.
 *
 * Testing override: ?motion=full | lite | reduced (not stored anywhere).
 */

const MAX_STAGGER = 8;

/**
 * @param {{ reduced?: boolean, deviceMemory?: number, cores?: number, saveData?: boolean }} env
 * @returns {"full" | "lite" | "reduced"}
 */
export function motionTier({ reduced = false, deviceMemory, cores, saveData = false } = {}) {
  if (reduced) return "reduced";
  if (saveData) return "lite";
  // deviceMemory is Chromium-only (bucketed: 0.25 … 8). Safari reports a masked
  // core count, so cores alone only demotes clearly weak devices.
  if (typeof deviceMemory === "number" && deviceMemory <= 4) return "lite";
  if (typeof cores === "number" && cores <= 2) return "lite";
  return "full";
}

let tier = "full";

/** Current tier after init ("full" before init or outside a browser). */
export function currentMotionTier() {
  return tier;
}

function readOverride() {
  try {
    const value = new URLSearchParams(window.location.search).get("motion");
    return value === "full" || value === "lite" || value === "reduced" ? value : null;
  } catch {
    return null;
  }
}

function applyTier(html, reducedQuery) {
  const nav = window.navigator || {};
  tier = readOverride() || motionTier({
    reduced: reducedQuery.matches,
    deviceMemory: nav.deviceMemory,
    cores: nav.hardwareConcurrency,
    saveData: Boolean(nav.connection && nav.connection.saveData),
  });
  html.classList.toggle("motion-ok", tier !== "reduced");
  html.classList.toggle("motion-lite", tier === "lite");
  html.classList.toggle("motion-reduced", tier === "reduced");
}

let revealObserver = null;

/** Show an element now (no animation when motion is reduced). */
export function reveal(el) {
  if (el) el.classList.add("is-in");
}

/** Start watching [data-reveal] elements inside root (also for content added later). */
export function observeReveals(root = document) {
  const items = root.querySelectorAll ? root.querySelectorAll("[data-reveal]:not(.is-in)") : [];
  root.querySelectorAll && root.querySelectorAll("[data-stagger]").forEach((group) => {
    Array.from(group.children).forEach((child, index) => {
      child.style.setProperty("--i", String(Math.min(index, MAX_STAGGER)));
    });
  });
  if (tier === "reduced" || typeof IntersectionObserver === "undefined") {
    items.forEach(reveal);
    return;
  }
  if (!revealObserver) {
    revealObserver = new IntersectionObserver((entries) => {
      entries.forEach((entry) => {
        if (entry.isIntersecting) {
          reveal(entry.target);
          revealObserver.unobserve(entry.target);
        }
      });
    }, { threshold: 0.12, rootMargin: "0px 0px -40px 0px" });
  }
  items.forEach((el) => revealObserver.observe(el));
}

function initSpotlight() {
  if (tier === "reduced" || !window.matchMedia("(pointer: fine)").matches) return;
  let frame = 0;
  let pending = null;
  document.addEventListener("pointermove", (event) => {
    const target = event.target instanceof Element ? event.target.closest("[data-spotlight]") : null;
    if (!target) return;
    pending = { target, x: event.clientX, y: event.clientY };
    if (frame) return;
    frame = window.requestAnimationFrame(() => {
      frame = 0;
      if (!pending) return;
      const box = pending.target.getBoundingClientRect();
      pending.target.style.setProperty("--mx", (pending.x - box.left).toFixed(0) + "px");
      pending.target.style.setProperty("--my", (pending.y - box.top).toFixed(0) + "px");
      pending = null;
    });
  }, { passive: true });
}

function initOffscreenPause() {
  if (typeof IntersectionObserver === "undefined") return;
  const sections = document.querySelectorAll("main > section, main > header, [data-ambient]");
  if (!sections.length) return;
  const observer = new IntersectionObserver((entries) => {
    entries.forEach((entry) => {
      if (entry.isIntersecting) entry.target.removeAttribute("data-offscreen");
      else entry.target.setAttribute("data-offscreen", "");
    });
  }, { rootMargin: "120px 0px" });
  sections.forEach((section) => observer.observe(section));
}

/**
 * Count a number up inside el (e.g. a score). Instant when motion is reduced.
 * @param {HTMLElement} el
 * @param {number} to
 * @param {{ from?: number, duration?: number, format?: (n: number) => string }} [opts]
 */
export function countUp(el, to, { from = 0, duration = 900, format = (n) => String(Math.round(n)) } = {}) {
  if (!el) return;
  el.setAttribute("aria-label", format(to));
  if (tier === "reduced") {
    el.textContent = format(to);
    return;
  }
  const start = performance.now();
  const step = (now) => {
    const t = Math.min(1, (now - start) / duration);
    const eased = 1 - Math.pow(1 - t, 3);
    el.textContent = format(from + (to - from) * eased);
    if (t < 1) window.requestAnimationFrame(step);
  };
  window.requestAnimationFrame(step);
}

function init() {
  const html = document.documentElement;
  const reducedQuery = window.matchMedia("(prefers-reduced-motion: reduce)");
  applyTier(html, reducedQuery);
  if (reducedQuery.addEventListener) {
    reducedQuery.addEventListener("change", () => {
      applyTier(html, reducedQuery);
      if (tier === "reduced") document.querySelectorAll("[data-reveal]").forEach(reveal);
    });
  }
  observeReveals(document);
  initSpotlight();
  initOffscreenPause();
  // Lite tier: no page-to-page transition (the outgoing page decides).
  window.addEventListener("pageswap", (event) => {
    if (tier !== "full" && event.viewTransition) event.viewTransition.skipTransition();
  });
  // Back/forward cache restores: never leave content hidden.
  window.addEventListener("pageshow", (event) => {
    if (event.persisted) document.querySelectorAll("[data-reveal]").forEach(reveal);
  });
}

if (typeof document !== "undefined" && typeof window !== "undefined" && window.matchMedia) {
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();
}
