/**
 * Shared OpenStreetMap (Leaflet) helper for /check IP views.
 * Leaflet (self-hosted, ~190 KB) is loaded only when a result has coordinates,
 * so the IP and report pages stay light until a map is actually drawn.
 */

import { checkCopy } from "/js/check-common.js";

let activeMap = null;
let leafletPromise = null;
let renderToken = 0;

const LEAFLET_JS = "/assets/leaflet/leaflet.js";
const LEAFLET_CSS = "/assets/leaflet/leaflet.css";

/** Load the self-hosted Leaflet script and stylesheet once. Resolves to true when window.L is ready. */
export function loadLeaflet() {
  if (typeof window.L !== "undefined") return Promise.resolve(true);
  if (leafletPromise) return leafletPromise;
  leafletPromise = new Promise((resolve) => {
    if (!document.querySelector(`link[href="${LEAFLET_CSS}"]`)) {
      const css = document.createElement("link");
      css.rel = "stylesheet";
      css.href = LEAFLET_CSS;
      document.head.appendChild(css);
    }
    const script = document.createElement("script");
    script.src = LEAFLET_JS;
    script.async = true;
    const timer = window.setTimeout(() => fail(), 8000);
    function fail() {
      window.clearTimeout(timer);
      leafletPromise = null; // allow a later retry
      resolve(false);
    }
    script.onload = () => {
      window.clearTimeout(timer);
      resolve(typeof window.L !== "undefined");
    };
    script.onerror = fail;
    document.head.appendChild(script);
  });
  return leafletPromise;
}

function buildLabel({ ip, city, region, country } = {}, fallback = "Approximate location") {
  const place = [city, region, country].filter(Boolean).join(", ");
  if (ip && place) return `${ip} · ${place}`;
  if (ip) return String(ip);
  return place || fallback;
}

/**
 * @param {HTMLElement | null} container
 * @param {{ latitude?: number|null, longitude?: number|null, ip?: string|null, city?: string|null, region?: string|null, country?: string|null }} data
 * @param {{ unavailableEl?: HTMLElement | null }} [opts]
 * @returns {Promise<boolean>} whether a map was rendered
 */
export async function renderIpMap(container, data = {}, opts = {}) {
  const unavailableEl = opts.unavailableEl || null;
  const copy = checkCopy();
  const lat = Number(data.latitude);
  const lng = Number(data.longitude);
  const hasCoords = Number.isFinite(lat) && Number.isFinite(lng);

  if (!container) return false;

  // Only the latest call may draw; an older call that is still loading Leaflet stops here.
  const token = ++renderToken;
  const libraryReady = hasCoords ? await loadLeaflet() : false;
  if (token !== renderToken) return false;

  if (!hasCoords || !libraryReady) {
    container.hidden = true;
    container.replaceChildren();
    if (unavailableEl) {
      unavailableEl.textContent = hasCoords
        ? copy.map.libraryFailed
        : copy.map.unavailable;
      unavailableEl.classList.add("is-visible");
    }
    if (activeMap) {
      activeMap.remove();
      activeMap = null;
    }
    return false;
  }

  if (unavailableEl) {
    unavailableEl.classList.remove("is-visible");
    unavailableEl.textContent = "";
  }
  container.hidden = false;

  if (activeMap) {
    activeMap.remove();
    activeMap = null;
  }
  container.replaceChildren();

  // Prefer L.icon() over Icon.Default — Default prepends imagePath onto
  // absolute URLs and breaks self-hosted marker assets.
  const markerIcon = window.L.icon({
    iconUrl: "/assets/leaflet/images/marker-icon.png",
    iconRetinaUrl: "/assets/leaflet/images/marker-icon-2x.png",
    shadowUrl: "/assets/leaflet/images/marker-shadow.png",
    iconSize: [25, 41],
    iconAnchor: [12, 41],
    popupAnchor: [1, -34],
    tooltipAnchor: [16, -28],
    shadowSize: [41, 41],
  });

  const map = window.L.map(container, {
    zoomControl: true,
    attributionControl: true,
    scrollWheelZoom: false,
  }).setView([lat, lng], 10);

  window.L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
    maxZoom: 18,
    attribution:
      '&copy; <a href="https://www.openstreetmap.org/copyright" rel="noopener noreferrer" target="_blank">OpenStreetMap</a>',
  }).addTo(map);

  const label = buildLabel(data, copy.map.fallbackLabel);
  window.L.marker([lat, lng], { icon: markerIcon }).addTo(map).bindPopup(label);

  // Ensure correct sizing after becoming visible.
  window.setTimeout(() => map.invalidateSize(), 0);
  activeMap = map;
  return true;
}
