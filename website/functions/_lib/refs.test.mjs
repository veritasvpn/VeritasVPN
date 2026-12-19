import assert from "node:assert/strict";
import test from "node:test";
import { REFS, FALLBACK_PATH, refTarget, refCountName, sendCount, countRun } from "./refs.js";
import { onRequest as onRef } from "../r/[slug].js";

const SECRET = "s".repeat(64);

test("known slugs map to fixed internal check pages", () => {
  assert.equal(refTarget("cafe-wifi"), "/check/wifi");
  assert.equal(refTarget("dns-leak"), "/check/dns");
  assert.equal(refCountName("cafe-wifi"), "ref:cafe-wifi");
});

test("unknown or odd slugs fall back to /check/ and are not counted", () => {
  for (const slug of ["", "unknown", "constructor", "__proto__", "toString", "CAFE-WIFI", "cafe-wifi/", ["cafe-wifi"], undefined]) {
    assert.equal(refTarget(slug), FALLBACK_PATH);
    assert.equal(refCountName(slug), null);
  }
});

test("every target is a same-origin internal path", () => {
  for (const path of [...Object.values(REFS), FALLBACK_PATH]) {
    assert.match(path, /^\/(?!\/)/);
    const url = new URL(path, "https://veritasvpn.cloud/r/x");
    assert.equal(url.origin, "https://veritasvpn.cloud");
  }
});

function ctx(url, slug, method = "GET") {
  const pending = [];
  return {
    pending,
    context: {
      request: new Request(url, { method }),
      params: { slug },
      env: { TOOLS_RATE_LIMIT_SECRET: SECRET },
      waitUntil: (p) => pending.push(p),
    },
  };
}

test("/r/<slug> redirects 302 to the mapped path and drops the query string", async () => {
  const { context } = ctx("https://veritasvpn.cloud/r/cafe-wifi?utm_source=video&next=https://evil.example", "cafe-wifi");
  const res = onRef(context);
  assert.equal(res.status, 302);
  assert.equal(res.headers.get("Location"), "/check/wifi");
  assert.equal(res.headers.get("Cache-Control"), "no-store");
});

test("/r/<unknown> redirects to /check/", () => {
  const { context } = ctx("https://veritasvpn.cloud/r/%2F%2Fevil.example", "//evil.example");
  const res = onRef(context);
  assert.equal(res.status, 302);
  assert.equal(res.headers.get("Location"), "/check/");
});

test("/r/ rejects other methods", () => {
  const { context } = ctx("https://veritasvpn.cloud/r/cafe-wifi", "cafe-wifi", "POST");
  assert.equal(onRef(context).status, 405);
});

test("counting is scheduled with waitUntil and does not delay the redirect", async () => {
  const original = globalThis.fetch;
  let release = () => {};
  globalThis.fetch = () => new Promise((resolve) => { release = () => resolve(new Response(null, { status: 204 })); });
  try {
    const { context, pending } = ctx("https://veritasvpn.cloud/r/dns-leak", "dns-leak");
    const res = onRef(context);
    assert.equal(res.headers.get("Location"), "/check/dns");
    assert.equal(pending.length, 1);
    await new Promise((r) => setTimeout(r, 50));
    release();
    await Promise.all(pending);
  } finally {
    globalThis.fetch = original;
  }
});

test("HEAD and unknown slugs are not counted", () => {
  const head = ctx("https://veritasvpn.cloud/r/dns-leak", "dns-leak", "HEAD");
  onRef(head.context);
  assert.equal(head.pending.length, 0);
  const unknown = ctx("https://veritasvpn.cloud/r/nope", "nope");
  onRef(unknown.context);
  assert.equal(unknown.pending.length, 0);
});

test("sendCount posts only the name, signed like tool-count", async () => {
  let seen;
  await sendCount({ TOOLS_RATE_LIMIT_SECRET: SECRET }, "run:ip", async (url, init) => {
    seen = { url, init };
    return new Response(null, { status: 204 });
  });
  assert.equal(seen.url, "https://api.veritasvpn.cloud/api/v1/auth/tool-count");
  assert.deepEqual(JSON.parse(seen.init.body), { name: "run:ip" });
  const ts = seen.init.headers["X-Tool-Timestamp"];
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(SECRET), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${ts}\ntool-count\nrun:ip`));
  const hex = [...new Uint8Array(mac)].map((b) => b.toString(16).padStart(2, "0")).join("");
  assert.equal(seen.init.headers["X-Tool-Signature"], hex);
});

test("sendCount never throws and skips when the secret is missing", async () => {
  await sendCount({ TOOLS_RATE_LIMIT_SECRET: SECRET }, "run:ip", async () => { throw new Error("network"); });
  let called = false;
  await sendCount({}, "run:ip", async () => { called = true; return new Response(null); });
  assert.equal(called, false);
});

test("countRun ignores unknown tools", () => {
  const pending = [];
  const context = { env: {}, waitUntil: (p) => pending.push(p) };
  countRun(context, "apps");
  assert.equal(pending.length, 0);
  countRun(context, "site");
  assert.equal(pending.length, 1);
});
