/**
 * VeritasVPN shared premium kit (old-pages rework, PR 1). First-party, no dependencies.
 * Opt-in only: each helper runs only when the page contains its hook, so loading this
 * file on a page without hooks changes nothing.
 *
 * Hooks:
 *   .pp-progress                 reading progress bar (JS fallback when CSS scroll timelines are missing)
 *   [data-pp-toc] a[href^="#"]   table of contents: marks the section in view with aria-current="location"
 *   details.pp-toc-mobile         opened on wide screens, left as a disclosure on phones
 *   svg.pp-draw                  line-draw illustration: measures each shape so it can draw on reveal
 *   [data-pp-count]              counts up to the number in the attribute when scrolled into view
 *   .pp-steps > .pp-step         progress line fills as steps enter the viewport
 *   .pp-magnetic                 primary buttons follow the pointer slightly (fine pointer, full tier)
 *   .pp-tilt                     cards tilt at most 4 degrees (fine pointer, full tier)
 *   [data-pp-copy]               adds .is-copied for 1.6 s after the button is clicked (visual only)
 *
 * Motion tiers come from /js/motion.js (html.motion-ok / motion-lite / motion-reduced).
 * Pointer effects are skipped for reduced motion, the lite tier and coarse pointers.
 * CSS custom properties are set with element.style.setProperty, as motion.js already does.
 */

import { countUp } from "./motion.js?v=motion1";

/** 0 at the top of the page, 1 at the bottom. Pure, for tests. */
export function progressRatio(scrollY, scrollHeight, innerHeight) {
  const max = scrollHeight - innerHeight;
  if (!(max > 0)) return 0;
  return Math.min(1, Math.max(0, scrollY / max));
}

/** Tilt angles in degrees for a pointer inside a box, clamped to maxDeg. Pure, for tests. */
export function tiltAngles(offsetX, offsetY, width, height, maxDeg = 4) {
  if (!(width > 0) || !(height > 0)) return { x: 0, y: 0 };
  const px = Math.min(1, Math.max(0, offsetX / width)) - 0.5;
  const py = Math.min(1, Math.max(0, offsetY / height)) - 0.5;
  const clamp = (v) => Math.min(maxDeg, Math.max(-maxDeg, v));
  return { x: clamp(-py * 2 * maxDeg), y: clamp(px * 2 * maxDeg) };
}

/**
 * Index of the active section: the last one whose top is at or above the reading line.
 * tops are viewport-relative. Returns 0 before the first section. Pure, for tests.
 */
export function activeSectionIndex(tops, line) {
  let active = 0;
  for (let i = 0; i < tops.length; i++) {
    if (tops[i] <= line) active = i;
  }
  return active;
}

/** Fraction of steps that are active (0..1). Pure, for tests. */
export function stepsProgress(activeCount, total) {
  if (!(total > 0)) return 1;
  return Math.min(1, Math.max(0, activeCount / total));
}

const html = typeof document !== "undefined" ? document.documentElement : null;
const motionAllowed = () => html.classList.contains("motion-ok");
const fullTier = () => motionAllowed() && !html.classList.contains("motion-lite");
const finePointer = () => window.matchMedia("(pointer: fine)").matches;

function rafThrottle(fn) {
  let queued = false;
  return () => {
    if (queued) return;
    queued = true;
    window.requestAnimationFrame(() => { queued = false; fn(); });
  };
}

function initProgress() {
  const bar = document.querySelector(".pp-progress");
  if (!bar) return;
  if (window.CSS && CSS.supports && CSS.supports("animation-timeline: scroll()")) return;
  const update = () => {
    const doc = document.documentElement;
    bar.style.setProperty("--pp-progress", progressRatio(window.scrollY, doc.scrollHeight, window.innerHeight).toFixed(4));
  };
  update();
  window.addEventListener("scroll", rafThrottle(update), { passive: true });
  window.addEventListener("resize", rafThrottle(update), { passive: true });
}

function initToc() {
  const tocs = document.querySelectorAll("[data-pp-toc]");
  if (!tocs.length) return;
  const links = Array.from(tocs).flatMap((toc) => Array.from(toc.querySelectorAll('a[href^="#"]')));
  const ids = Array.from(new Set(links.map((a) => decodeURIComponent(a.getAttribute("href").slice(1))))).filter(Boolean);
  const sections = ids.map((id) => document.getElementById(id));
  if (!sections.some(Boolean)) return;
  const update = () => {
    const tops = sections.map((s) => (s ? s.getBoundingClientRect().top : Infinity));
    // Sections that do not exist never become active.
    const line = Math.min(window.innerHeight * 0.3, 220);
    let index = activeSectionIndex(tops, line);
    while (index > 0 && !sections[index]) index--;
    const activeId = sections[index] ? ids[index] : null;
    links.forEach((a) => {
      const on = activeId !== null && decodeURIComponent(a.getAttribute("href").slice(1)) === activeId;
      if (on) a.setAttribute("aria-current", "location");
      else a.removeAttribute("aria-current");
    });
  };
  update();
  window.addEventListener("scroll", rafThrottle(update), { passive: true });
  window.addEventListener("resize", rafThrottle(update), { passive: true });
}

function initDraw() {
  document.querySelectorAll("svg.pp-draw").forEach((svg) => {
    const shapes = svg.querySelectorAll("path, line, polyline, polygon, circle, ellipse, rect");
    shapes.forEach((shape, i) => {
      let length = 0;
      try { length = typeof shape.getTotalLength === "function" ? shape.getTotalLength() : 0; } catch { length = 0; }
      if (length > 0) shape.style.setProperty("--pp-len", length.toFixed(2));
      shape.style.setProperty("--pp-draw-i", String(Math.min(i, 10)));
    });
    svg.setAttribute("data-pp-draw-ready", "");
    if (!svg.hasAttribute("data-reveal") && "IntersectionObserver" in window && motionAllowed()) {
      const observer = new IntersectionObserver((entries) => {
        entries.forEach((entry) => {
          if (entry.isIntersecting) {
            svg.classList.add("is-drawn");
            observer.disconnect();
          }
        });
      }, { threshold: 0.2 });
      observer.observe(svg);
    } else if (!svg.hasAttribute("data-reveal")) {
      svg.classList.add("is-drawn");
    }
  });
}

function initCounters() {
  const items = Array.from(document.querySelectorAll("[data-pp-count]"));
  if (!items.length) return;
  const run = (el) => {
    const to = Number(el.getAttribute("data-pp-count"));
    if (!Number.isFinite(to)) return;
    const decimals = Number(el.getAttribute("data-pp-count-decimals") || 0);
    const locale = document.documentElement.lang === "es" ? "es" : "en";
    const format = (n) => n.toLocaleString(locale, { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
    countUp(el, to, { format });
  };
  if (!("IntersectionObserver" in window) || !motionAllowed()) {
    items.forEach(run);
    return;
  }
  const observer = new IntersectionObserver((entries) => {
    entries.forEach((entry) => {
      if (!entry.isIntersecting) return;
      observer.unobserve(entry.target);
      run(entry.target);
    });
  }, { threshold: 0.4 });
  items.forEach((el) => observer.observe(el));
}

function initSteps() {
  document.querySelectorAll(".pp-steps").forEach((list) => {
    const steps = Array.from(list.querySelectorAll(":scope > .pp-step"));
    if (!steps.length) return;
    const update = () => {
      const line = window.innerHeight * 0.6;
      let active = 0;
      steps.forEach((step) => {
        const on = step.getBoundingClientRect().top <= line;
        step.classList.toggle("is-active", on);
        if (on) active++;
      });
      list.style.setProperty("--pp-steps", stepsProgress(active, steps.length).toFixed(3));
    };
    update();
    window.addEventListener("scroll", rafThrottle(update), { passive: true });
    window.addEventListener("resize", rafThrottle(update), { passive: true });
  });
}

function initMagnetic() {
  if (!finePointer()) return;
  const max = 6;
  document.querySelectorAll(".pp-magnetic").forEach((btn) => {
    btn.addEventListener("pointermove", (event) => {
      if (!fullTier()) return;
      const box = btn.getBoundingClientRect();
      const dx = ((event.clientX - box.left) / box.width - 0.5) * 2 * max;
      const dy = ((event.clientY - box.top) / box.height - 0.5) * 2 * max;
      btn.style.setProperty("--pp-mag-x", Math.max(-max, Math.min(max, dx)).toFixed(1) + "px");
      btn.style.setProperty("--pp-mag-y", Math.max(-max, Math.min(max, dy)).toFixed(1) + "px");
    }, { passive: true });
    btn.addEventListener("pointerleave", () => {
      btn.style.setProperty("--pp-mag-x", "0px");
      btn.style.setProperty("--pp-mag-y", "0px");
    });
  });
}

function initTilt() {
  if (!finePointer()) return;
  document.querySelectorAll(".pp-tilt").forEach((card) => {
    card.addEventListener("pointermove", (event) => {
      if (!fullTier()) return;
      const box = card.getBoundingClientRect();
      const { x, y } = tiltAngles(event.clientX - box.left, event.clientY - box.top, box.width, box.height, 4);
      card.style.setProperty("--pp-tilt-x", x.toFixed(2) + "deg");
      card.style.setProperty("--pp-tilt-y", y.toFixed(2) + "deg");
    }, { passive: true });
    card.addEventListener("pointerleave", () => {
      card.style.setProperty("--pp-tilt-x", "0deg");
      card.style.setProperty("--pp-tilt-y", "0deg");
    });
  });
}

function initTocDisclosure() {
  const items = document.querySelectorAll("details.pp-toc-mobile");
  if (!items.length) return;
  const wide = window.matchMedia("(min-width: 1100px)");
  // Desktop shows the list beside the article; phones keep the collapsed "On this page" disclosure.
  const sync = () => items.forEach((d) => { if (wide.matches) d.open = true; });
  sync();
  if (wide.addEventListener) wide.addEventListener("change", sync);
}

function initCopied() {
  document.querySelectorAll("[data-pp-copy]").forEach((btn) => {
    let timer = 0;
    btn.addEventListener("click", () => {
      btn.classList.add("is-copied");
      window.clearTimeout(timer);
      timer = window.setTimeout(() => btn.classList.remove("is-copied"), 1600);
    });
  });
}

function init() {
  initProgress();
  initToc();
  initTocDisclosure();
  initDraw();
  initCounters();
  initSteps();
  initMagnetic();
  initTilt();
  initCopied();
}

if (html && typeof window !== "undefined" && window.matchMedia) {
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();
}
