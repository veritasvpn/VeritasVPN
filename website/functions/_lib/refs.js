/**
 * /r/<slug> short links and anonymous daily counts (plan A4).
 *
 * REFS is a fixed map from slug to an internal path. Targets are always
 * same-origin paths that start with a single "/"; the request's query string
 * is never passed on, so /r/ can never redirect to another site.
 *
 * Counting sends only a counter name (ref:<slug> or run:<tool>) to auth-svc,
 * signed with the same secret and headers as the tool-limit hop. No IP, user
 * agent, URL, or account is sent or stored. Counting never delays or blocks
 * the response: it runs in context.waitUntil and every error is ignored.
 */

export const REFS = Object.freeze({
  "cafe-wifi": "/check/wifi",
  "dns-leak": "/check/dns",
});

export const FALLBACK_PATH = "/check/";

const RUN_TOOLS = Object.freeze(["ip", "dns", "breach", "site"]);

function isInternalPath(path) {
  return typeof path === "string" && /^\/(?!\/)[A-Za-z0-9\-._~/]*$/.test(path);
}

/** Internal path for a slug; unknown or unsafe slugs go to /check/. */
export function refTarget(slug) {
  if (typeof slug !== "string" || !Object.prototype.hasOwnProperty.call(REFS, slug)) return FALLBACK_PATH;
  const path = REFS[slug];
  return isInternalPath(path) ? path : FALLBACK_PATH;
}

/** Counter name for a known slug, or null for an unknown one. */
export function refCountName(slug) {
  return typeof slug === "string" && Object.prototype.hasOwnProperty.call(REFS, slug) ? `ref:${slug}` : null;
}

async function signCount(secret, timestamp, name) {
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const bytes = await crypto.subtle.sign("HMAC", key, encoder.encode(`${timestamp}\ntool-count\n${name}`));
  return [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Best-effort increment. Resolves (never rejects) whatever happens. */
export async function sendCount(env, name, fetchImpl = fetch) {
  try {
    const secret = env?.TOOLS_RATE_LIMIT_SECRET || "";
    if (secret.length < 32) return;
    const timestamp = String(Math.floor(Date.now() / 1000));
    const signature = await signCount(secret, timestamp, name);
    const response = await fetchImpl("https://api.veritasvpn.cloud/api/v1/auth/tool-count", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "User-Agent": "VeritasVPN-CheckTools/1.0",
        "X-Tool-Timestamp": timestamp,
        "X-Tool-Signature": signature,
      },
      body: JSON.stringify({ name }),
      signal: AbortSignal.timeout(4000),
      redirect: "manual",
    });
    await response.body?.cancel();
  } catch {
    /* counting is best effort */
  }
}

function schedule(context, name) {
  if (!name) return;
  const pending = sendCount(context.env, name);
  if (typeof context.waitUntil === "function") context.waitUntil(pending);
}

/** Count a short-link visit for a known slug. */
export function countRef(context, slug) {
  schedule(context, refCountName(slug));
}

/** Count one run of a check tool. */
export function countRun(context, tool) {
  if (!RUN_TOOLS.includes(tool)) return;
  schedule(context, `run:${tool}`);
}
