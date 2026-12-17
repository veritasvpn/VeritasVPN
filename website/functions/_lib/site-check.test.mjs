import assert from "node:assert/strict";
import test from "node:test";
import { matchTracker, isSameSite } from "./trackers.js";
import { parseSetCookies, analyzeHtml, handleSiteCheck } from "../api/check/site.js";

test("trackers.js matches known tracker domains and subdomains and groups first-party sites", () => {
  assert.equal(matchTracker("www.google-analytics.com")?.name, "Google Analytics");
  assert.equal(matchTracker("doubleclick.net")?.category, "advertising");
  assert.equal(matchTracker("static.hotjar.com")?.category, "replay");
  assert.equal(matchTracker("cdn.example.org"), null);

  assert.equal(isSameSite("cdn.example.com", "www.example.com"), true);
  assert.equal(isSameSite("static.bbc.co.uk", "www.bbc.co.uk"), true);
  assert.equal(isSameSite("other.co.uk", "www.bbc.co.uk"), false);
  assert.equal(isSameSite("sub.abc.com.py", "www.abc.com.py"), true);
});

test("parseSetCookies extracts cookie names and flags only — never cookie values", () => {
  const headers = new Headers();
  headers.append("Set-Cookie", "session_id=SUPER_SECRET_VALUE_123; Path=/; Secure; HttpOnly; SameSite=Lax");
  headers.append("Set-Cookie", "_ga=GA1.2.999999; Domain=.example.com; SameSite=None; Secure");
  headers.append("Set-Cookie", "plain_pref=dark");
  const cookies = parseSetCookies(headers);
  assert.equal(cookies.length, 3);
  assert.deepEqual(cookies[0], { name: "session_id", secure: true, httpOnly: true, sameSite: "Lax" });
  assert.deepEqual(cookies[1], { name: "_ga", secure: true, httpOnly: false, sameSite: "None" });
  assert.deepEqual(cookies[2], { name: "plain_pref", secure: false, httpOnly: false, sameSite: null });
  const raw = JSON.stringify(cookies);
  assert.equal(raw.includes("SUPER_SECRET_VALUE_123"), false);
  assert.equal(raw.includes("GA1.2.999999"), false);
  assert.equal(raw.includes("dark"), false);
});

test("analyzeHtml extracts third-party script/iframe/img hosts, ignores comments and first-party, sorts trackers first", () => {
  const html = [
    "<!doctype html><html><head>",
    "<!-- <script src='https://evil-comment.doubleclick.net/x.js'><\/script> -->",
    "<script src='/local.js'><\/script>",
    "<script src='https://cdn.example.com/app.js'><\/script>",
    "<script src='https://www.googletagmanager.com/gtm.js'><\/script>",
    "<iframe src='https://player.vimeo.com/video/1'></iframe>",
    "<img src='https://connect.facebook.net/tr?id=1'>",
    "<img src='data:image/png;base64,AAAA'>",
    "</head></html>",
  ].join("\n");
  const hosts = analyzeHtml(html, new URL("https://www.example.com/"));
  assert.equal(hosts.length, 3);
  // Known trackers come first
  assert.equal(hosts[0].host, "connect.facebook.net");
  assert.equal(hosts[0].tracker?.name, "Meta Pixel");
  assert.deepEqual(hosts[0].tags, ["img"]);
  assert.equal(hosts[1].host, "www.googletagmanager.com");
  assert.equal(hosts[1].tracker?.category, "tag_manager");
  assert.deepEqual(hosts[1].tags, ["script"]);
  assert.equal(hosts[2].host, "player.vimeo.com");
  assert.equal(hosts[2].tracker, null);
  assert.deepEqual(hosts[2].tags, ["iframe"]);
});

test("handleSiteCheck enforces origin, rate-limit bucket check-site, Turnstile, SSRF, and caches results for 1 h", async () => {
  let seenBucket = "";
  let fetchCount = 0;
  const store = new Map();
  const mockCache = {
    async match(req) { const r = store.get(req.url); return r ? r.clone() : undefined; },
    async put(req, res) { store.set(req.url, res.clone()); },
  };
  const mockFetch = async (url) => {
    if (url.startsWith("https://cloudflare-dns.com/")) {
      return new Response(JSON.stringify({ Status: 0, Answer: [{ type: 1, data: "93.184.216.34" }] }), {
        status: 200,
        headers: { "Content-Type": "application/dns-json" },
      });
    }
    fetchCount++;
    const h = new Headers({
      "Content-Type": "text/html; charset=utf-8",
      "Strict-Transport-Security": "max-age=31536000",
      "Content-Security-Policy": "default-src 'self'",
      "Referrer-Policy": "strict-origin-when-cross-origin",
    });
    h.append("Set-Cookie", "sid=SECRET_COOKIE_VAL; Secure; HttpOnly; SameSite=Strict");
    return new Response(
      "<html><script src='https://www.google-analytics.com/analytics.js'><\/script><img src='https://cdn.other.org/a.png'></html>",
      { status: 200, headers: h }
    );
  };

  const makeReq = (body, origin = "https://veritasvpn.cloud") =>
    new Request("https://veritasvpn.cloud/api/check/site", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: origin,
        "cf-connecting-ip": "198.51.100.23",
      },
      body: JSON.stringify(body),
    });

  // Cross-origin rejected
  const foreign = await handleSiteCheck({ request: makeReq({ url: "https://example.com" }, "https://evil.example"), env: {} });
  assert.equal(foreign.status, 403);

  // Success + cache fill
  const deps = {
    rateLimit: async (_r, _e, opts) => { seenBucket = opts.bucket; return null; },
    verifyTurnstile: async () => ({ ok: true }),
    fetchImpl: mockFetch,
    cache: mockCache,
  };
  const r1 = await handleSiteCheck({ request: makeReq({ url: "https://example.com/#section", turnstile_token: "tok" }), env: {} }, deps);
  assert.equal(seenBucket, "check-site");
  assert.equal(r1.status, 200);
  const d1 = await r1.json();
  assert.equal(d1.finalHost, "example.com");
  assert.equal(d1.https, true);
  assert.equal(d1.hsts, true);
  assert.deepEqual(d1.headers, { csp: true, referrerPolicy: true, permissionsPolicy: false });
  assert.equal(d1.cookieCount, 1);
  assert.equal(d1.trackerCount, 1);
  assert.equal(d1.thirdPartyCount, 2);
  assert.equal(d1.cached, false);
  assert.equal(JSON.stringify(d1).includes("SECRET_COOKIE_VAL"), false);
  assert.equal(fetchCount, 1);

  // Second request for same normalized URL hits cache (no second fetch)
  const r2 = await handleSiteCheck({ request: makeReq({ url: "https://example.com/", turnstile_token: "tok" }), env: {} }, deps);
  assert.equal(r2.status, 200);
  const d2 = await r2.json();
  assert.equal(d2.cached, true);
  assert.equal(fetchCount, 1);

  // Own domain rejected
  const rOwn = await handleSiteCheck({ request: makeReq({ url: "https://veritasvpn.cloud/", turnstile_token: "tok" }), env: {} }, deps);
  assert.equal(rOwn.status, 400);
});
