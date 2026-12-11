// Shared exit-probe rule for /status and the check pages.
// status.js imports this. Check pages must not import status.js: that module
// probes the status page as soon as it loads in a browser.

export const EGRESS_URL = 'https://api.veritasvpn.cloud/api/v1/status/egress';
export const EGRESS_STALE_MS = 15 * 60 * 1000;

/**
 * True when the published exit probe cannot be trusted.
 * Missing or unparseable checked_at, older than 15 minutes, or more than
 * two minutes in the future (clock skew). Same rule egressState uses.
 */
export function isEgressStale(body, nowMs = Date.now(), staleMs = EGRESS_STALE_MS) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return true;
  const checkedAt = Date.parse(body.checked_at);
  const age = nowMs - checkedAt;
  return !Number.isFinite(checkedAt) || age > staleMs || age < -2 * 60 * 1000;
}
