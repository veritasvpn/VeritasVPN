/**
 * Shared OpenStreetMap (Leaflet) helper for /check IP views.
 * Expects Leaflet globals from /assets/leaflet/leaflet.js.
 */

let activeMap = null;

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
 * @returns {boolean} whether a map was rendered
 */
export function renderIpMap(container, data = {}, opts = {}) {
  const unavailableEl = opts.unavailableEl || null;
  const mapFailed = opts.mapFailed || "Map library failed to load.";
  const mapMissing = opts.mapUnavailable || "Map unavailable for this request.";
  const approximateLabel = opts.approximateLabel || "Approximate location";
  const lat = Number(data.latitude);
  const lng = Number(data.longitude);
  const hasCoords = Number.isFinite(lat) && Number.isFinite(lng);

  if (!container) return false;

  if (!hasCoords || typeof window.L === "undefined") {
    container.hidden = true;
    container.replaceChildren();
    if (unavailableEl) {
      unavailableEl.textContent = hasCoords ? mapFailed : mapMissing;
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

  const label = buildLabel(data, approximateLabel);
  window.L.marker([lat, lng], { icon: markerIcon }).addTo(map).bindPopup(label);

  // Ensure correct sizing after becoming visible.
  window.setTimeout(() => map.invalidateSize(), 0);
  activeMap = map;
  return true;
}
