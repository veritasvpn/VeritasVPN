/**
 * Homepage section motion (website rework step 10). First-party, no dependencies.
 * Loaded only by the homepage, as a module, after the page's own scripts.
 *
 * - Network: a decorative route line on the panel map draws itself as the map scrolls
 *   into view (CSS scroll-driven animation where supported, otherwise a one-time draw).
 * - Veritas Shield: example domain pills drift toward a shield. Made-up example names
 *   only; the strip is decorative (aria-hidden) and explains blocking, it counts nothing.
 * - How it works: marks the steps as they scroll in so the progress line fills and the
 *   step numbers light up in turn.
 * - Pricing: spotlight position for fine pointers (via motion.css data-spotlight).
 * - Final call to action: the main button leans toward the pointer, at most 6 px.
 *
 * Motion follows the tier set by /js/motion.js: nothing moves with reduced motion,
 * and the lite tier skips the looping Shield animation and the pointer effects.
 * Without JavaScript every section is shown in its finished state.
 */

const html = document.documentElement;
const SVG_NS = "http://www.w3.org/2000/svg";
const motionOff = () => html.classList.contains("motion-reduced");
const lite = () => html.classList.contains("motion-lite");
const finePointer = window.matchMedia("(pointer: fine)").matches;
const supportsViewTimeline = typeof CSS !== "undefined" && CSS.supports && CSS.supports("animation-timeline: view()");

/* —— Network: route line on the panel map —— */
// Decorative route from Southern California (Los Angeles area, on land) to the live
// Paraguay marker. Both ends use the map's equirectangular projection on the
// 1000x500 viewBox (see project() in network-map.js), and the end is read from the
// rendered marker so the line always meets the centre of the egress pin.
const ROUTE_START = { lat: 34.05, lng: -118.24 };
function project(lat, lng) {
  return { x: ((lng + 180) / 360) * 1000, y: ((90 - lat) / 180) * 500 };
}
function routePath(svg) {
  const s = project(ROUTE_START.lat, ROUTE_START.lng);
  const core = svg.querySelector(".marker.live .marker-core");
  const e = core
    ? { x: Number(core.getAttribute("cx")), y: Number(core.getAttribute("cy")) }
    : project(-25.3, -57.6);
  const f = (n) => n.toFixed(1);
  // Control points bow the line west over the Pacific, echoing the old curve.
  const d = `M${f(s.x)} ${f(s.y)} C ${f(s.x - 22)} ${f(s.y + 95)}, ${f(e.x - 100)} ${f(e.y)}, ${f(e.x)} ${f(e.y)}`;
  return { d, s };
}
function addPanelRoute(wrap) {
  const svg = wrap.querySelector("svg.network-map");
  if (!svg || svg.querySelector(".panel-route-layer")) return;
  const route = routePath(svg);
  const layer = document.createElementNS(SVG_NS, "g");
  layer.setAttribute("class", "panel-route-layer");
  layer.setAttribute("aria-hidden", "true");
  const base = document.createElementNS(SVG_NS, "path");
  base.setAttribute("class", "panel-route-base");
  base.setAttribute("d", route.d);
  const line = document.createElementNS(SVG_NS, "path");
  line.setAttribute("class", "panel-route");
  line.setAttribute("d", route.d);
  line.setAttribute("pathLength", "1");
  const start = document.createElementNS(SVG_NS, "circle");
  start.setAttribute("class", "panel-route-start");
  start.setAttribute("cx", route.s.x.toFixed(1));
  start.setAttribute("cy", route.s.y.toFixed(1));
  start.setAttribute("r", "4");
  layer.append(base, line, start);
  const markers = svg.querySelector(".markers");
  if (markers) svg.insertBefore(layer, markers); else svg.append(layer);
  wrap.classList.add("has-route");
  if (!supportsViewTimeline) {
    // Fallback: draw once when the map scrolls into view.
    if (typeof IntersectionObserver === "undefined") { wrap.classList.add("is-drawn"); return; }
    const io = new IntersectionObserver((entries) => {
      entries.forEach((e) => { if (e.isIntersecting) { wrap.classList.add("is-drawn"); io.disconnect(); } });
    }, { threshold: 0.35 });
    io.observe(wrap);
  }
}
function initPanelRoute() {
  const wrap = document.getElementById("panelMap");
  if (!wrap) return;
  if (wrap.querySelector("svg.network-map")) { addPanelRoute(wrap); return; }
  // The map itself loads right after the first paint (step 9), so wait for it.
  const mo = new MutationObserver(() => {
    if (wrap.querySelector("svg.network-map")) { addPanelRoute(wrap); mo.disconnect(); }
  });
  mo.observe(wrap, { childList: true });
}

/* —— Veritas Shield: example pills —— */
const PILLS = [
  ["news-site.example", "pass"],
  ["tracker.example", "block"],
  ["weather.example", "pass"],
  ["malware-drop.example", "block"],
  ["bank.example", "pass"],
  ["ad-network.example", "block"],
];
function initShield() {
  const section = document.getElementById("dns");
  const steps = section && section.querySelector(".steps");
  if (!steps) return;
  const strip = document.createElement("div");
  strip.className = "shield-demo";
  strip.setAttribute("aria-hidden", "true");
  const lane = document.createElement("div");
  lane.className = "shield-lane";
  PILLS.forEach(([name, kind], i) => {
    const pill = document.createElement("span");
    pill.className = "shield-pill shield-pill--" + kind;
    pill.style.setProperty("--n", String(i));
    pill.textContent = name;
    lane.append(pill);
  });
  const shield = document.createElement("span");
  shield.className = "shield-demo-mark";
  shield.innerHTML = '<svg viewBox="0 0 24 24" fill="none"><path d="M12 3l7 3v5c0 4.6-2.9 8.2-7 10-4.1-1.8-7-5.4-7-10V6l7-3z" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"/><path class="shield-demo-check" d="M9 12l2 2 4-4" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  const caption = document.createElement("span");
  caption.className = "shield-demo-caption";
  caption.textContent = "Example: blocked domains bounce off, allowed ones pass.";
  strip.append(lane, shield, caption);
  steps.before(strip);
  section.setAttribute("data-ambient", "");
}

/* —— How it works: progress line and step numbers —— */
function initSteps() {
  const steps = document.querySelector("#how-it-works .steps");
  if (!steps) return;
  steps.classList.add("steps--progress");
  if (motionOff() || typeof IntersectionObserver === "undefined") { steps.classList.add("is-in"); return; }
  const io = new IntersectionObserver((entries) => {
    entries.forEach((e) => { if (e.isIntersecting) { steps.classList.add("is-in"); io.disconnect(); } });
  }, { threshold: 0.3 });
  io.observe(steps);
}

/* —— Pricing: spotlight —— */
function initPricing() {
  const card = document.querySelector("#pricing .pricing-card");
  if (!card) return;
  card.classList.add("pricing-card--glow");
  if (!motionOff() && !lite() && finePointer) card.setAttribute("data-spotlight", "");
}

/* —— Final call to action: magnetic button —— */
function initMagnetic() {
  const section = document.querySelector(".cta-section");
  if (!section) return;
  section.classList.add("cta-section--aurora");
  const btn = section.querySelector(".cta-actions .btn-primary");
  if (!btn || !finePointer) return;
  btn.classList.add("btn--magnetic");
  const max = 6;
  btn.addEventListener("pointermove", (event) => {
    if (motionOff() || lite()) return;
    const box = btn.getBoundingClientRect();
    const dx = ((event.clientX - box.left) / box.width - 0.5) * 2 * max;
    const dy = ((event.clientY - box.top) / box.height - 0.5) * 2 * max;
    btn.style.setProperty("--mag-x", Math.max(-max, Math.min(max, dx)).toFixed(1) + "px");
    btn.style.setProperty("--mag-y", Math.max(-max, Math.min(max, dy)).toFixed(1) + "px");
  }, { passive: true });
  btn.addEventListener("pointerleave", () => {
    btn.style.setProperty("--mag-x", "0px");
    btn.style.setProperty("--mag-y", "0px");
  });
}

function init() {
  initPanelRoute();
  initShield();
  initSteps();
  initPricing();
  initMagnetic();
}
if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
else init();
