import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { DOWNLOADS, WINDOWS_INSTALLER, windowsPinReady } from "../website/functions/_lib/releases.js";

const root = new URL("..", import.meta.url);
const website = new URL("../website/", import.meta.url);

function read(path) {
  return readFileSync(new URL(path, root), "utf8");
}

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) {
      if (name === "content" || name === "downloads" || name === "functions") continue;
      walk(path, out);
    } else if (name.endsWith(".html")) out.push(path);
  }
  return out;
}

const SKIP = new Set([
  "googleac84ed7d76983bca.html",
  "turnstile-mobile.html",
  "turnstile-mobile-v2.html",
]);

const FOOTER_LINKS = ["/privacy", "/terms", "/transparency", "/cookies", "/contact"];
const ANDROID_SHA = "aad9eadc3e6e2daeb96bdb22411c1128fd2b22f94a291ebe6f370fb1b108d430";

test("Android pin is 0.2.103, Linux pin is 0.2.109, and Windows pin is 0.2.109", () => {
  const android = DOWNLOADS["veritasvpn-android.apk"];
  assert.equal(android.tag, "android-v0.2.103");
  assert.equal(android.sha256, ANDROID_SHA);
  assert.equal(android.sha256.startsWith("aad9eadc"), true);
  assert.equal(android.sha256.endsWith("08d430"), true);
  assert.equal(DOWNLOADS["veritasvpn-linux.deb"].tag, "linux-v0.2.109");
  assert.equal(DOWNLOADS["veritasvpn-linux.AppImage"].tag, "linux-v0.2.109");
  assert.equal(DOWNLOADS["veritasvpn-linux.deb"].sha256, "c185c4ee8a7613b134c3bc1ff58b1188d65215b777889cf0ee9c52a52c95620d");
  assert.equal(windowsPinReady(), true);
  assert.equal(WINDOWS_INSTALLER.tag, "windows-v0.2.109");
  assert.equal(WINDOWS_INSTALLER.sha256, "4f14a9529e5bcb4d32ef5edc1771755d259e75cf9db682de40a26c88e1f1a921");
});

test("canary names the business only and is not a signed blob", () => {
  const canary = read("website/canary.txt");
  assert.match(canary, /^Operator: VERITAS ARK, Asunción, Paraguay$/m);
  assert.equal(canary.includes("RUC"), false);
  assert.equal(canary.includes("5111281"), false);
  const published = canary.match(/^Published: (\d{4}-\d{2}-\d{2})$/m);
  const next = canary.match(/^Next expected update: on or before (\d{4}-\d{2}-\d{2})$/m);
  assert.ok(published, "canary has a Published date");
  assert.ok(next, "canary has a Next expected update date");
  const publishedMs = Date.parse(`${published[1]}T00:00:00Z`);
  const nextMs = Date.parse(`${next[1]}T00:00:00Z`);
  assert.ok(Number.isFinite(publishedMs) && Number.isFinite(nextMs));
  assert.ok(publishedMs <= nextMs, "published is not after next expected update");
  assert.ok((nextMs - publishedMs) / 86400000 <= 40, "canary update window is at most 40 days");
  assert.match(canary, /^Proof of freshness\n-+\n/m);
  assert.match(canary, /^Bitcoin block \d+ at publication$/m);
  assert.match(canary, /^Hash: [0-9a-f]{64}$/m);
  assert.match(canary, /https:\/\/veritasvpn\.cloud\/transparency/);
  assert.equal(canary.includes("Juan"), false);
  assert.equal(canary.includes("García"), false);
  assert.equal(canary.includes("Vacchetta"), false);
  assert.equal(canary.includes("BEGIN PGP"), false);
  assert.match(canary, /Cryptographic signing of canary\s+updates may be added later/);
});

test("the site does not publish the personal name, street, phone handle, or personal email", () => {
  const banned = ["Juan Pablo", "García", "Vacchetta", "Franconi", "Fragnaud", "Recoleta", "4261", "jpgtv19", "veritasvpn19"];
  const textExt = new Set([".html", ".js", ".css", ".txt", ".xml", ".md", ".json", ".svg"]);
  function walkText(dir, out = []) {
    for (const name of readdirSync(dir)) {
      const path = join(dir, name);
      if (statSync(path).isDirectory()) {
        if (name === "downloads" || name === "fonts") continue;
        walkText(path, out);
      } else if (textExt.has(name.slice(name.lastIndexOf(".")))) out.push(path);
    }
    return out;
  }
  for (const path of walkText(website.pathname)) {
    const text = readFileSync(path, "utf8");
    for (const word of banned) {
      assert.equal(text.includes(word), false, `${path} contains ${word}`);
    }
  }
});

test("public pages use the shared footer, favicon, and clean canonicals", () => {
  const pages = walk(website.pathname);
  assert.ok(pages.length > 20);
  for (const path of pages) {
    const name = path.split("/").pop();
    if (SKIP.has(name)) continue;
    const html = readFileSync(path, "utf8");
    const spanish = path.includes("/website/es/");
    for (const href of FOOTER_LINKS) {
      // PR 8: Spanish pages link their footer to the Spanish legal/contact pages.
      const want = spanish ? "/es" + href : href;
      assert.ok(html.includes(`href="${want}"`), `${path} missing ${want}`);
    }
    assert.match(html, /rel="icon" href="\/favicon\.ico"/, path);
    assert.equal(/rel="canonical"[^>]+\\.html/.test(html), false, path);
    assert.equal(/href="https:\/\/veritasvpn\.cloud\/[^"]+\.html/.test(html), false, path);
  }
  const linux = read("website/install/linux.html");
  const account = read("website/account/index.html");
  assert.match(linux, /name="description"/);
  assert.match(account, /name="description"/);
  const home = read("website/index.html");
  assert.match(home, /property="og:image" content="https:\/\/veritasvpn\.cloud\/assets\/og-image\.png"/);
  assert.match(home, /name="twitter:image" content="https:\/\/veritasvpn\.cloud\/assets\/og-image\.png"/);
  assert.match(home, /name="twitter:card" content="summary_large_image"/);
  const sitemap = read("website/sitemap.xml");
  assert.equal(sitemap.includes(".html"), false);
  assert.match(sitemap, /https:\/\/veritasvpn\.cloud\/privacy</);
  assert.match(sitemap, /https:\/\/veritasvpn\.cloud\/learn\/what-is-a-vpn</);
  const sitemapLocs = new Set([...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]));
  assert.equal(sitemapLocs.has("https://veritasvpn.cloud/account/"), false, "account page excluded from sitemap");
  assert.equal(sitemapLocs.has("https://veritasvpn.cloud/canary.txt"), false, "canary.txt excluded from sitemap");
  assert.match(sitemap, /https:\/\/veritasvpn\.cloud\/es\/</);
  assert.match(sitemap, /https:\/\/veritasvpn\.cloud\/install\/windows</);
  assert.match(sitemap, /https:\/\/veritasvpn\.cloud\/status</);
});

test("favicon and social image exist at the published sizes", () => {
  const ico = readFileSync(new URL("../website/favicon.ico", import.meta.url));
  assert.equal(ico.readUInt16LE(0), 0);
  assert.equal(ico.readUInt16LE(2), 1);
  const png = readFileSync(new URL("../website/assets/og-image.png", import.meta.url));
  assert.equal(png.subarray(0, 8).toString("binary"), "\x89PNG\r\n\x1a\n");
  assert.equal(png.readUInt32BE(16), 1200);
  assert.equal(png.readUInt32BE(20), 630);
});

test("API host does not serve the marketing site and www redirects at the origin", () => {
  const nginx = read("deploy/k8s/base/nginx-configmap.yaml");
  assert.match(nginx, /location @api_miss/);
  assert.match(nginx, /return 404 '\{"error":"not_found"\}/);
  assert.match(nginx, /if \(\$host = api\.veritasvpn\.cloud\)/);
  assert.match(nginx, /server_name www\.veritasvpn\.cloud/);
  assert.match(nginx, /return 301 https:\/\/veritasvpn\.cloud\$request_uri/);
  assert.match(nginx, /location = \/healthz[\s\S]*return 200 "ok\\n"/);
  assert.match(nginx, /location \/api\/v1\/billing\//);
  assert.match(nginx, /location \/api\/v1\/auth\//);
  assert.match(nginx, /location \/api\/v1\/wg\//);
});

function linksChromeWebStore(html) {
  const tokens = html.split(/[\s"'<>]+/);
  for (const token of tokens) {
    const trimmed = token.replace(/[),.;]+$/g, "");
    if (trimmed === "") continue;
    let absolute = trimmed;
    if (absolute.startsWith("//")) absolute = `https:${absolute}`;
    else if (!absolute.includes("://")) absolute = `https://${absolute}`;
    try {
      if (new URL(absolute).hostname === "chrome.google.com") return true;
    } catch {
      // Not an absolute URL. Keep scanning.
    }
  }
  return false;
}

test("check pages name the VeritasVPN result, the Wi-Fi page, and Spanish mirrors", () => {
  const pairs = [
    ["website/check/index.html", "website/es/check/index.html", "https://veritasvpn.cloud/check/", "https://veritasvpn.cloud/es/check/"],
    ["website/check/vpn.html", "website/es/check/vpn.html", "https://veritasvpn.cloud/check/vpn", "https://veritasvpn.cloud/es/check/vpn"],
    ["website/check/dns.html", "website/es/check/dns.html", "https://veritasvpn.cloud/check/dns", "https://veritasvpn.cloud/es/check/dns"],
    ["website/check/report.html", "website/es/check/report.html", "https://veritasvpn.cloud/check/report", "https://veritasvpn.cloud/es/check/report"],
    ["website/check/wifi.html", "website/es/check/wifi.html", "https://veritasvpn.cloud/check/wifi", "https://veritasvpn.cloud/es/check/wifi"],
    ["website/check/ip.html", "website/es/check/ip.html", "https://veritasvpn.cloud/check/ip", "https://veritasvpn.cloud/es/check/ip"],
    ["website/check/browser.html", "website/es/check/browser.html", "https://veritasvpn.cloud/check/browser", "https://veritasvpn.cloud/es/check/browser"],
    ["website/check/breach.html", "website/es/check/breach.html", "https://veritasvpn.cloud/check/breach", "https://veritasvpn.cloud/es/check/breach"],
    ["website/check/phishing.html", "website/es/check/phishing.html", "https://veritasvpn.cloud/check/phishing", "https://veritasvpn.cloud/es/check/phishing"],
    ["website/learn/what-can-wifi-owner-see.html", "website/es/learn/what-can-wifi-owner-see.html", "https://veritasvpn.cloud/learn/what-can-wifi-owner-see", "https://veritasvpn.cloud/es/learn/what-can-wifi-owner-see"],
  ];
  const sitemap = read("website/sitemap.xml");
  assert.match(sitemap, /xmlns:xhtml="http:\/\/www\.w3\.org\/1999\/xhtml"/);
  assert.match(sitemap, /https:\/\/veritasvpn\.cloud\/check\/phishing</);
  for (const [enPath, esPath, enUrl, esUrl] of pairs) {
    const en = read(enPath);
    const es = read(esPath);
    assert.match(en, /<html lang="en">/, enPath);
    assert.match(es, /<html lang="es">/, esPath);
    assert.ok(en.includes(`hreflang="es" href="${esUrl}"`), enPath);
    assert.ok(en.includes(`hreflang="en" href="${enUrl}"`), enPath);
    assert.ok(en.includes(`hreflang="x-default" href="${enUrl}"`), enPath);
    assert.ok(es.includes(`hreflang="en" href="${enUrl}"`), esPath);
    assert.ok(es.includes(`hreflang="es" href="${esUrl}"`), esPath);
    assert.ok(es.includes(`rel="canonical" href="${esUrl}"`), esPath);
    assert.equal(/unprotected/i.test(en), false, enPath);
    assert.equal(/unprotected/i.test(es), false, esPath);
    assert.equal(es.includes("desprotegido"), false, esPath);
    assert.ok(sitemap.includes(`<loc>${enUrl}</loc>`), enUrl);
    assert.ok(sitemap.includes(`<loc>${esUrl}</loc>`), esUrl);
  }
  const wifi = read("website/check/wifi.html");
  assert.match(wifi, /What Does This Wi-Fi Know About You\?/);
  assert.match(wifi, /edns\.ip-api\.com/);
  assert.match(wifi, /plaintext \(SNI\)/);
  assert.match(wifi, /Wi-Fi name/);
  assert.match(wifi, /href="\/learn\/what-can-wifi-owner-see"/);
  assert.match(wifi, /href="\/learn\/vpn-logging-explained"/);
  assert.match(wifi, /href="\/privacy"/);
  assert.match(wifi, /Connect to VeritasVPN and run this again to compare/);
  assert.equal(/you are exposed/i.test(wifi), false);
  const vpn = read("website/check/vpn.html");
  assert.match(vpn, /VPN Leak Test: IP, DNS, WebRTC and IPv6 \| VeritasVPN/);
  assert.match(vpn, /mDNS \.local/);
  assert.match(vpn, /server-reflexive/);
  const hub = read("website/check/index.html");
  assert.match(hub, /href="\/check\/wifi"/);
  assert.match(read("website/learn/content/what-can-wifi-owner-see.md"), /is-public-wifi-safe/);
  assert.match(read("website/learn/content/what-can-wifi-owner-see.md"), /how-to-secure-your-wifi/);
});

function nextTag(html, tag, from) {
  const lower = html.toLowerCase();
  const open = `<${tag}`;
  let at = from;
  while (at < html.length) {
    const start = lower.indexOf(open, at);
    if (start === -1) return null;
    const boundary = lower[start + open.length];
    if (boundary !== ">" && boundary !== "/" && !/\s/.test(boundary || "")) {
      at = start + open.length;
      continue;
    }
    const openEnd = html.indexOf(">", start);
    if (openEnd === -1) return null;
    const close = lower.indexOf(`</${tag}`, openEnd + 1);
    if (close === -1) return null;
    const closeEnd = html.indexOf(">", close);
    if (closeEnd === -1) return null;
    return {
      start,
      attrs: html.slice(start + open.length, openEnd),
      body: html.slice(openEnd + 1, close),
      next: closeEnd + 1,
    };
  }
  return null;
}

function visibleFaq(html) {
  const pairs = [];
  let from = 0;
  while (from < html.length) {
    const summary = nextTag(html, "summary", from);
    if (!summary) break;
    const answer = nextTag(html, "p", summary.next);
    if (!answer) break;
    const between = html.slice(summary.next, answer.start);
    if (between.trim() === "") pairs.push([summary.body, answer.body]);
    from = summary.next;
  }
  return pairs;
}

test("JSON-LD blocks are data and match the visible questions", () => {
  const pages = walk(website.pathname);
  let jsonLd = 0;
  for (const path of pages) {
    const html = readFileSync(path, "utf8");
    let from = 0;
    while (from < html.length) {
      const script = nextTag(html, "script", from);
      if (!script) break;
      from = script.next;
      const body = script.body.trim();
      if (/\bsrc\s*=/.test(script.attrs)) {
        assert.equal(body, "", `${path} script with src has a body`);
        continue;
      }
      assert.match(script.attrs, /type\s*=\s*"application\/ld\+json"/, path);
      const data = JSON.parse(body);
      jsonLd += 1;
      const graph = data["@graph"] || [data];
      const faq = graph.find((node) => node["@type"] === "FAQPage");
      if (!faq) continue;
      const fromLd = faq.mainEntity.map((q) => [q.name, q.acceptedAnswer.text]);
      // Compare decoded text: pages may write an apostrophe as &#x27; in HTML while the
      // JSON-LD holds the plain character. Both render as the same visible question.
      const decodeEntities = (text) => text
        .replace(/&#x27;/gi, "'")
        .replace(/&#39;/g, "'")
        .replace(/&quot;/g, '"')
        .replace(/&lt;/g, "<")
        .replace(/&gt;/g, ">")
        .replace(/&amp;/g, "&");
      const decodePairs = (pairs) => pairs.map((pair) => pair.map(decodeEntities));
      assert.deepEqual(decodePairs(visibleFaq(html)), decodePairs(fromLd), path);
    }
  }
  assert.ok(jsonLd >= 8, "expected JSON-LD on the English and Spanish check tools");
});

test("check tools add no third party, no limiter bucket, and no raw status text", () => {
  const headers = read("website/_headers");
  assert.match(headers, /connect-src 'self' https:\/\/api\.veritasvpn\.cloud https:\/\/btcpay-mainnet\.veritasvpn\.cloud https:\/\/cloudflareinsights\.com https:\/\/challenges\.cloudflare\.com https:\/\/edns\.ip-api\.com https:\/\/\*\.edns\.ip-api\.com https:\/\/api64\.ipify\.org https:\/\/tile\.openstreetmap\.org stun:/);
  assert.equal(headers.includes("movieofthenight"), false);
  assert.equal(headers.includes("leak.veritasvpn"), false);
  const security = read("website/functions/_lib/security.js");
  assert.match(security, /\["check-ip", "check-dns-session", "check-breach", "check-site", "check-apps"\]/);
  assert.equal(security.includes("check-streaming"), false);
  const privacy = read("website/privacy.html");
  assert.match(privacy, /Asunción, Paraguay/);
  assert.match(privacy, /contact@veritasvpn\.cloud/);
  assert.match(privacy, /edns\.ip-api\.com/);
  assert.match(privacy, /api64\.ipify\.org/);
  assert.match(privacy, /Are you on VeritasVPN\?[^<]*SHA-256 hash of your IP for one minute/);
  for (const name of ["check-vpn.js", "check-dns.js", "check-report.js", "check-wifi.js", "check-leak.js", "check-ip.js", "check-browser.js", "check-breach.js", "check-phishing.js"]) {
    const js = read(`website/js/${name}`);
    assert.equal(js.includes("err.message"), false, name);
    assert.equal(js.includes("Request failed"), false, name);
  }
  assert.equal(read("website/js/check-vpn.js").includes("/js/status.js"), false);
  assert.match(read("website/js/check-vpn.js"), /check-verdict\.js/);
});

test("Chrome extension is labeled not yet available and is not given a store link", () => {
  for (const path of ["website/privacy.html", "website/terms.html", "website/support.html", "website/downloads.html"]) {
    const html = read(path);
    assert.match(html, /not yet available/, path);
    assert.equal(linksChromeWebStore(html), false, path);
    assert.equal(html.includes("veritasvpn-chrome.zip"), false, path);
  }
});

test("SEO Phase 1: Spanish homepage, hreflang, AI search robots, social cards, and noindex hygiene", () => {
  const enHome = read("website/index.html");
  const esHome = read("website/es/index.html");
  assert.match(enHome, /<html lang="en">/);
  assert.match(esHome, /<html lang="es">/);
  assert.ok(enHome.includes('hreflang="es" href="https://veritasvpn.cloud/es/"'));
  assert.ok(enHome.includes('hreflang="en" href="https://veritasvpn.cloud/"'));
  assert.ok(enHome.includes('hreflang="x-default" href="https://veritasvpn.cloud/"'));
  assert.ok(esHome.includes('rel="canonical" href="https://veritasvpn.cloud/es/"'));
  assert.ok(esHome.includes('hreflang="en" href="https://veritasvpn.cloud/"'));
  assert.ok(esHome.includes('hreflang="es" href="https://veritasvpn.cloud/es/"'));
  const enDesc = enHome.match(/<meta name="description" content="([^"]+)"/);
  const esDesc = esHome.match(/<meta name="description" content="([^"]+)"/);
  assert.ok(enDesc && enDesc[1].length <= 160, "EN home meta description <= 160 chars");
  assert.ok(esDesc && esDesc[1].length <= 160, "ES home meta description <= 160 chars");

  const enLearn = read("website/learn/index.html");
  const esLearn = read("website/es/learn/index.html");
  assert.ok(enLearn.includes('hreflang="es" href="https://veritasvpn.cloud/es/learn/"'));
  assert.ok(esLearn.includes('hreflang="en" href="https://veritasvpn.cloud/learn/"'));

  const robots = read("website/robots.txt");
  for (const bot of ["OAI-SearchBot", "ChatGPT-User", "PerplexityBot", "Claude-SearchBot"]) {
    assert.ok(robots.includes(`User-agent: ${bot}`), `robots.txt mentions ${bot}`);
  }
  assert.match(robots, /^Sitemap: https:\/\/veritasvpn\.cloud\/sitemap\.xml$/m);

  const headers = read("website/_headers");
  assert.match(headers, /X-Robots-Tag: noindex, follow/);
  for (const util of ["website/account/index.html", "website/verify-email.html", "website/reset-password.html", "website/turnstile-mobile.html", "website/turnstile-mobile-v2.html"]) {
    assert.match(read(util), /name="robots" content="noindex, follow"/, util);
  }

  for (const card of ["og-image.png", "og-es.png", "og-check.png", "og-check-es.png", "og-check-dns.png", "og-check-vpn.png", "og-check-wifi.png", "og-check-report.png", "og-learn.png"]) {
    const png = readFileSync(new URL(`../website/assets/${card}`, import.meta.url));
    assert.equal(png.subarray(0, 8).toString("binary"), "\x89PNG\r\n\x1a\n", card);
    assert.equal(png.readUInt32BE(16), 1200, card);
    assert.equal(png.readUInt32BE(20), 630, card);
  }
});

test("SEO Phase 2: 6 niche landing pages, 10 Spanish Learn guides, hreflang pairs, and expanded /check/ tools", () => {
  const sitemap = read("website/sitemap.xml");
  const locs = new Set([...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]));

  const nichePairs = [
    ["website/anonymous-vpn.html", "website/es/vpn-sin-correo.html", "https://veritasvpn.cloud/anonymous-vpn", "https://veritasvpn.cloud/es/vpn-sin-correo"],
    ["website/crypto-vpn.html", "website/es/vpn-bitcoin.html", "https://veritasvpn.cloud/crypto-vpn", "https://veritasvpn.cloud/es/vpn-bitcoin"],
    ["website/paraguay-vpn.html", "website/es/vpn-paraguay.html", "https://veritasvpn.cloud/paraguay-vpn", "https://veritasvpn.cloud/es/vpn-paraguay"],
  ];
  for (const [enFile, esFile, enUrl, esUrl] of nichePairs) {
    const en = read(enFile);
    const es = read(esFile);
    assert.match(en, /<html lang="en">/, enFile);
    assert.match(es, /<html lang="es">/, esFile);
    assert.ok(en.includes(`rel="canonical" href="${enUrl}"`), enFile);
    assert.ok(es.includes(`rel="canonical" href="${esUrl}"`), esFile);
    assert.ok(en.includes(`hreflang="es" href="${esUrl}"`), enFile);
    assert.ok(es.includes(`hreflang="en" href="${enUrl}"`), esFile);
    assert.ok(en.includes('property="og:title"'), enFile);
    assert.ok(es.includes('property="og:title"'), esFile);
    assert.ok(en.includes("FAQPage"), enFile);
    assert.ok(es.includes("FAQPage"), esFile);
    assert.equal(locs.has(enUrl), true, `sitemap contains ${enUrl}`);
    assert.equal(locs.has(esUrl), true, `sitemap contains ${esUrl}`);
  }

  const esLearnPairs = [
    ["what-is-dns-leak", "que-es-una-fuga-dns"],
    ["what-is-webrtc-leak", "que-es-una-fuga-webrtc"],
    ["is-public-wifi-safe", "es-seguro-el-wifi-publico"],
    ["what-is-wireguard", "que-es-wireguard"],
    ["vpn-logging-explained", "politica-sin-registros-vpn"],
    ["what-is-an-ip-address", "que-es-una-direccion-ip"],
    ["why-server-location-matters", "por-que-importa-la-ubicacion-del-servidor-vpn"],
    ["what-is-a-kill-switch", "que-es-un-kill-switch-vpn"],
    ["what-is-veritas-shield", "que-es-veritas-shield"],
    ["what-can-wifi-owner-see", "what-can-wifi-owner-see"],
  ];
  for (const [enSlug, esSlug] of esLearnPairs) {
    const enUrl = `https://veritasvpn.cloud/learn/${enSlug}`;
    const esUrl = `https://veritasvpn.cloud/es/learn/${esSlug}`;
    const en = read(`website/learn/${enSlug}.html`);
    const es = read(`website/es/learn/${esSlug}.html`);
    assert.ok(en.includes(`hreflang="es" href="${esUrl}"`), enSlug);
    assert.ok(es.includes(`hreflang="en" href="${enUrl}"`), esSlug);
    assert.equal(locs.has(esUrl), true, `sitemap contains ${esUrl}`);
  }

  for (const tool of ["ip", "breach", "browser", "phishing"]) {
    assert.match(read(`website/check/${tool}.html`), /What this proves/, tool);
    assert.match(read(`website/check/${tool}.html`), /class="tool-related"/, tool);
    assert.match(read(`website/es/check/${tool}.html`), /Qué demuestra esta prueba/, `es/${tool}`);
    assert.match(read(`website/es/check/${tool}.html`), /class="tool-related"/, `es/${tool}`);
  }
});

test("SEO Phase 3: honest EN/ES comparison pages, hreflang, sitemap, and /check/trackers redirects", () => {
  const sitemap = read("website/sitemap.xml");
  const locs = new Set([...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]));

  const pairs = [
    ["website/compare/index.html", "website/es/comparar/index.html", "https://veritasvpn.cloud/compare/", "https://veritasvpn.cloud/es/comparar/"],
    ["website/compare/mullvad.html", "website/es/comparar/mullvad.html", "https://veritasvpn.cloud/compare/mullvad", "https://veritasvpn.cloud/es/comparar/mullvad"],
    ["website/compare/ivpn.html", "website/es/comparar/ivpn.html", "https://veritasvpn.cloud/compare/ivpn", "https://veritasvpn.cloud/es/comparar/ivpn"],
    ["website/compare/proton.html", "website/es/comparar/proton.html", "https://veritasvpn.cloud/compare/proton", "https://veritasvpn.cloud/es/comparar/proton"],
  ];
  for (const [enFile, esFile, enUrl, esUrl] of pairs) {
    const en = read(enFile);
    const es = read(esFile);
    assert.match(en, /<html lang="en">/, enFile);
    assert.match(es, /<html lang="es">/, esFile);
    assert.ok(en.includes(`rel="canonical" href="${enUrl}"`), enFile);
    assert.ok(es.includes(`rel="canonical" href="${esUrl}"`), esFile);
    assert.ok(en.includes(`hreflang="es" href="${esUrl}"`), enFile);
    assert.ok(es.includes(`hreflang="en" href="${enUrl}"`), esFile);
    assert.ok(en.includes('property="og:title"'), enFile);
    assert.ok(es.includes('property="og:title"'), esFile);
    assert.equal(locs.has(enUrl), true, `sitemap contains ${enUrl}`);
    assert.equal(locs.has(esUrl), true, `sitemap contains ${esUrl}`);
    if (!enFile.endsWith("index.html")) {
      assert.ok(en.includes("FAQPage"), enFile);
      assert.ok(es.includes("FAQPage"), esFile);
    }
  }

  const redirects = read("website/_redirects");
  assert.match(redirects, /^\/check\/trackers\s+\/check\/site\s+301$/m);
  assert.match(redirects, /^\/es\/check\/trackers\s+\/es\/check\/site\s+301$/m);
});

test("Spanish pages link Spanish Learn guides instead of the English versions", () => {
  const esWifi = read("website/es/learn/what-can-wifi-owner-see.html");
  const esWifiMd = read("website/learn/content/es/what-can-wifi-owner-see.md");
  const esHome = read("website/es/index.html");
  // The EN/ES language switch links to the English counterpart on purpose.
  assert.doesNotMatch(esWifi.replace(/<nav class="pp-lang-switch"[\s\S]*?<\/nav>/g, ""), /href="\/learn\//);
  assert.doesNotMatch(esWifiMd, /\]\(\/learn\//);
  assert.match(esWifi, /href="\/es\/learn\/politica-sin-registros-vpn"/);
  assert.match(esWifiMd, /\]\(\/es\/learn\/politica-sin-registros-vpn\)/);
  assert.doesNotMatch(esHome, /href="\/learn\//);
  assert.match(esHome, /href="\/es\/learn\/que-es-veritas-shield"/);
  for (const target of ["politica-sin-registros-vpn", "que-es-veritas-shield"]) {
    assert.ok(read("website/es/learn/" + target + ".html").length > 0, target);
  }
});

test("LatAm privacy mini-study: EN/ES pages, hreflang, sitemap, Learn hubs, and no inline styles/scripts", () => {
  const enUrl = "https://veritasvpn.cloud/learn/latam-website-privacy-study-2026";
  const esUrl = "https://veritasvpn.cloud/es/learn/estudio-privacidad-web-latam-2026";
  const en = read("website/learn/latam-website-privacy-study-2026.html");
  const es = read("website/es/learn/estudio-privacidad-web-latam-2026.html");
  const sitemap = read("website/sitemap.xml");
  const locs = [...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);

  assert.match(en, /<html lang="en">/);
  assert.match(es, /<html lang="es">/);
  assert.ok(en.includes(`rel="canonical" href="${enUrl}"`));
  assert.ok(es.includes(`rel="canonical" href="${esUrl}"`));
  for (const [page, label] of [[en, "en"], [es, "es"]]) {
    assert.ok(page.includes(`hreflang="en" href="${enUrl}"`), `${label} hreflang en`);
    assert.ok(page.includes(`hreflang="es" href="${esUrl}"`), `${label} hreflang es`);
    assert.ok(page.includes(`hreflang="x-default" href="${enUrl}"`), `${label} hreflang x-default`);
    assert.ok(page.includes('"@type": "Article"'), `${label} Article JSON-LD`);
    assert.equal((page.match(/class="compare-table-wrap learn-table-wrap"/g) || []).length, 4, `${label} renders 4 scrollable tables`);
    assert.doesNotMatch(page, /<style|style="/, `${label} has no inline styles`);
    assert.doesNotMatch(page, /<script(?![^>]*\bsrc=)(?![^>]*\btype="application\/ld\+json")/, `${label} has no inline scripts`);
  }

  assert.equal(locs.filter((l) => l === enUrl).length, 1, "EN study listed once in sitemap");
  assert.equal(locs.filter((l) => l === esUrl).length, 1, "ES study listed once in sitemap");
  assert.equal(locs.length, 116, "sitemap has 116 URLs (108 after PR 7 + 8 privacy tool pages, EN + ES)");

  assert.ok(read("website/learn/index.html").includes('href="/learn/latam-website-privacy-study-2026"'));
  assert.ok(read("website/es/learn/index.html").includes('href="/es/learn/estudio-privacidad-web-latam-2026"'));

  assert.ok(en.includes('href="/check/site"'), "EN study links the EN site scanner");
  assert.ok(es.includes('href="/es/check/site"'), "ES study links the ES site scanner");
  assert.doesNotMatch(es.replace(/<nav class="pp-lang-switch"[\s\S]*?<\/nav>/g, ""), /href="\/learn\//, "ES study has no English Learn links");
  assert.doesNotMatch(es, /href="\/check\//, "ES study has no English check links");

  // Headline figures match the study dataset.
  for (const fig of ["76% (19/25)", "48% (12/25)", "72% (18/25)", "26 (52%)", "21 (42%)", "20 (40%)"]) {
    assert.ok(en.includes(fig), `EN study contains ${fig}`);
    assert.ok(es.includes(fig), `ES study contains ${fig}`);
  }
  assert.ok(read("website/learn/content/latam-website-privacy-study-2026.md").includes("latam-website-privacy-study-2026"));
  assert.ok(read("website/learn/content/es/estudio-privacidad-web-latam-2026.md").includes("en_slug: latam-website-privacy-study-2026"));
});

test("HTML pages never escape a closing tag, so every script element ends and the page body renders", () => {
  // SEO Phase 2/3 pages shipped a literal "<\/script>" (backslash before the slash).
  // In HTML that does not close a <script> element, so the JSON-LD block swallowed the
  // whole <body> and 14 landing/comparison pages rendered blank. Catch it for every tag.
  const pages = walk(website.pathname);
  assert.ok(pages.length > 20);
  const escapedClosingTag = /<\\\/[a-zA-Z]/;
  for (const path of pages) {
    const html = readFileSync(path, "utf8");
    assert.equal(escapedClosingTag.test(html), false, path + " contains an escaped closing tag such as <\\/script>");
  }
  // Every <script> element that opens must be closed by a real </script>, and no
  // <script> in <head> may stay open, which would hide the page body.
  for (const path of pages) {
    const html = readFileSync(path, "utf8");
    const opens = (html.match(/<script\b/gi) || []).length;
    const closes = (html.match(/<\/script\s*>/gi) || []).length;
    assert.equal(closes, opens, path + " has " + opens + " <script> openings but " + closes + " </script> closings");
    const body = html.search(/<body\b/i);
    if (body < 0) continue; // verification files without a body
    const head = html.slice(0, body);
    const headOpens = (head.match(/<script\b/gi) || []).length;
    const headCloses = (head.match(/<\/script\s*>/gi) || []).length;
    assert.equal(headCloses, headOpens, path + " leaves a <script> open in <head>, which hides the page body");
  }
});

test("API edge CORS preflight allows PATCH for device Shield edits", () => {
  const methodsOf = (value) => value.split(",").map((m) => m.trim().toUpperCase());
  const configs = [
    ["deploy/k8s/base/nginx-configmap.yaml", /add_header Access-Control-Allow-Methods "([^"]+)"/g],
    ["deploy/nginx/nginx.prod.conf", /add_header Access-Control-Allow-Methods "([^"]+)"/g],
    ["website/nginx.conf", /add_header Access-Control-Allow-Methods "([^"]+)"/g],
  ];
  for (const [path, pattern] of configs) {
    const matches = [...read(path).matchAll(pattern)];
    assert.ok(matches.length > 0, `${path} declares Access-Control-Allow-Methods`);
    for (const match of matches) {
      const methods = methodsOf(match[1]);
      for (const required of ["GET", "POST", "PATCH", "DELETE", "OPTIONS"]) {
        assert.ok(methods.includes(required), `${path} CORS methods must include ${required}: ${match[1]}`);
      }
      assert.ok(!methods.includes("*"), `${path} must not allow every method`);
    }
  }
  // The CORS origin allow-list and credential handling stay unchanged.
  const k8s = read("deploy/k8s/base/nginx-configmap.yaml");
  assert.match(k8s, /add_header Access-Control-Allow-Origin \$cors_origin always;/);
  assert.match(k8s, /add_header Access-Control-Allow-Credentials "true" always;/);
  assert.doesNotMatch(k8s, /Access-Control-Allow-Origin "\*"/);
  assert.match(k8s, /map \$http_origin \$cors_origin \{\s*default "";/);
});

test("PR 4: Learn hub and articles use the premium shell, separated breadcrumbs, TOC, and 10 new Spanish articles", () => {
  const newPairs = [
    ["can-isp-see-vpn-traffic", "puede-tu-proveedor-ver-el-trafico-vpn"],
    ["can-vpn-see-your-history", "puede-una-vpn-ver-tu-historial"],
    ["how-does-a-vpn-work", "como-funciona-una-vpn"],
    ["how-to-choose-a-vpn", "como-elegir-una-vpn"],
    ["vpn-vs-proxy", "vpn-vs-proxy"],
    ["vpn-vs-tor", "vpn-vs-tor"],
    ["what-is-a-vpn", "que-es-una-vpn"],
    ["what-is-encryption", "que-es-el-cifrado"],
    ["what-is-protected-dns", "que-es-dns-protegido"],
    ["what-is-split-tunneling", "que-es-el-tunel-dividido"],
  ];
  const sitemap = read("website/sitemap.xml");
  const esHub = read("website/es/learn/index.html");
  for (const [enSlug, esSlug] of newPairs) {
    const enUrl = "https://veritasvpn.cloud/learn/" + enSlug;
    const esUrl = "https://veritasvpn.cloud/es/learn/" + esSlug;
    const en = read("website/learn/" + enSlug + ".html");
    const es = read("website/es/learn/" + esSlug + ".html");
    assert.match(es, /<html lang="es">/, esSlug);
    assert.ok(es.includes('rel="canonical" href="' + esUrl + '"'), esSlug + " canonical");
    assert.ok(en.includes('hreflang="es" href="' + esUrl + '"'), enSlug + " hreflang es");
    assert.ok(es.includes('hreflang="en" href="' + enUrl + '"'), esSlug + " hreflang en");
    assert.ok(en.includes('class="pp-lang-switch"') && en.includes('href="/es/learn/' + esSlug + '" hreflang="es"'), enSlug + " EN switch to ES");
    assert.ok(es.includes('href="/learn/' + enSlug + '" hreflang="en"'), esSlug + " ES switch to EN");
    assert.ok(esHub.includes('href="/es/learn/' + esSlug + '"'), "ES hub lists " + esSlug);
    assert.ok(sitemap.includes("<loc>" + esUrl + "</loc>"), "sitemap lists " + esUrl);
    assert.match(es, /"@type": "Article"/, esSlug + " keeps Article JSON-LD");
    assert.doesNotMatch(es.replace(/<nav class="pp-lang-switch"[\s\S]*?<\/nav>/g, ""), /href="\/learn\//, esSlug + " links Spanish Learn pages");
  }

  const learnPages = [];
  for (const dir of ["website/learn", "website/es/learn"]) {
    for (const f of readdirSync(new URL(dir + "/", root))) if (f.endsWith(".html")) learnPages.push(dir + "/" + f);
  }
  assert.equal(learnPages.length, 48, "2 hubs + 23 EN + 23 ES articles");
  for (const path of learnPages) {
    const page = read(path);
    assert.match(page, /\/css\/premium-pages\.css/, path + " loads the kit CSS");
    assert.match(page, /\/js\/premium-pages\.js/, path + " loads the kit JS");
    assert.match(page, /class="pp-backdrop"/, path + " has the aurora backdrop");
    assert.match(page, /class="pp-lang-switch"/, path + " has the EN/ES switch");
    assert.doesNotMatch(page, /<\\\//, path + " has no escaped closing tags");
    assert.doesNotMatch(page, /<style|\sstyle="/, path + " has no inline styles");
    if (path.endsWith("/index.html")) continue;
    assert.match(page, /<div class="pp-learn-crumbs">\s*<a class="learn-back[^"]*" href="\/(es\/)?learn\/">/, path + " separates the back link");
    assert.match(page, /<span class="learn-kicker pp-learn-kicker">/, path + " shows the category pill");
    assert.match(page, /class="pp-progress"/, path + " has the reading progress bar");
    assert.match(page, /data-pp-toc/, path + " has the On this page TOC");
    assert.match(page, /<h2 id="[^"]+">/, path + " gives headings ids for the TOC");
  }
});

test("PR 7: legal, transparency, cookies, support and contact pages use the premium shell, and the 5 missing Spanish pages exist", () => {
  const pairs = [
    ["privacy", "privacy"], ["terms", "terms"], ["transparency", "transparency"], ["cookies", "cookies"],
    ["contact", "contact"], ["support", "support"], ["pay-stablecoin", "pay-stablecoin"],
  ];
  const sitemap = read("website/sitemap.xml");
  for (const [en, es] of pairs) {
    const enUrl = "https://veritasvpn.cloud/" + en;
    const esUrl = "https://veritasvpn.cloud/es/" + es;
    const enHtml = read("website/" + en + ".html");
    const esHtml = read("website/es/" + es + ".html");
    for (const [html, path] of [[enHtml, en], [esHtml, "es/" + es]]) {
      assert.match(html, /\/css\/premium-pages\.css/, path + " loads the kit CSS");
      assert.match(html, /class="pp-progress"/, path + " has the reading progress bar");
      assert.match(html, /class="pp-lang-switch"/, path + " has the EN/ES switch");
      assert.ok(html.includes('hreflang="es" href="' + esUrl + '"'), path + " hreflang es");
      assert.ok(html.includes('hreflang="en" href="' + enUrl + '"'), path + " hreflang en");
    }
    assert.match(esHtml, /<html lang="es">/, es + " is Spanish");
    assert.ok(esHtml.includes('rel="canonical" href="' + esUrl + '"'), es + " canonical");
    assert.ok(enHtml.includes('href="/es/' + es + '" hreflang="es"'), en + " EN switch to ES");
    assert.ok(esHtml.includes('href="/' + en + '" hreflang="en"'), es + " ES switch to EN");
    assert.ok(sitemap.includes("<loc>" + esUrl + "</loc>"), "sitemap lists " + esUrl);
  }
  for (const path of ["website/privacy.html", "website/terms.html", "website/transparency.html", "website/cookies.html", "website/support.html", "website/es/privacy.html", "website/es/terms.html", "website/es/transparency.html", "website/es/cookies.html", "website/es/support.html"]) {
    assert.match(read(path), /data-pp-toc/, path + " has the On this page TOC");
  }
  for (const path of ["website/es/privacy.html", "website/es/transparency.html", "website/es/contact.html"]) {
    const html = read(path);
    assert.match(html, /Asunción, Paraguay/, path);
    assert.match(html, /contact@veritasvpn\.cloud/, path);
    for (const banned of ["García", "Vacchetta", "5111281", "RUC"]) assert.equal(html.includes(banned), false, path + " must not publish " + banned);
  }
  assert.match(read("website/es/transparency.html"), /5 de noviembre de 2026/);
  assert.match(read("website/es/transparency.html"), /24 de octubre de 2026/);
});

// Regression: a template expression written inside a plain '...' or "..."
// string is shown literally (e.g. the /account/ button that rendered
// ${escapeHtml(t("reset_password"))} instead of "Send password reset email").
function uninterpolatedTemplateHits(source, kind) {
  const hits = [];
  const n = source.length;
  let line = 1;
  const regexAllowedAfter = "(,=:[!&|?{};+-*%<>~^";
  const regexKeywords = /^(return|typeof|case|do|else|in|of|new|delete|void|throw|instanceof|yield|await)$/;

  function scanJs(start, stopAtClosingBrace) {
    let i = start;
    let depth = 0;
    let prevSig = "";
    let prevWord = "";
    while (i < n) {
      const c = source[i];
      if (c === "\n") line++;
      if (stopAtClosingBrace && c === "}" && depth === 0) return i + 1;
      if (c === "{") { depth++; prevSig = c; prevWord = ""; i++; continue; }
      if (c === "}") { depth--; prevSig = c; prevWord = ""; i++; continue; }
      if (c === "/" && source[i + 1] === "/") { while (i < n && source[i] !== "\n") i++; continue; }
      if (c === "/" && source[i + 1] === "*") {
        i += 2;
        while (i < n && !(source[i] === "*" && source[i + 1] === "/")) { if (source[i] === "\n") line++; i++; }
        i += 2;
        continue;
      }
      if (c === "/" && (prevSig === "" || regexAllowedAfter.includes(prevSig) || regexKeywords.test(prevWord))) {
        i++;
        let inClass = false;
        while (i < n && (inClass || source[i] !== "/")) {
          if (source[i] === "\\") i++;
          else if (source[i] === "[") inClass = true;
          else if (source[i] === "]") inClass = false;
          else if (source[i] === "\n") break;
          i++;
        }
        i++;
        prevSig = "/";
        prevWord = "";
        continue;
      }
      if (c === "'" || c === '"') {
        const quote = c;
        const startLine = line;
        let body = "";
        i++;
        while (i < n && source[i] !== quote) {
          if (source[i] === "\\") { body += source[i] + (source[i + 1] ?? ""); i += 2; continue; }
          if (source[i] === "\n") { line++; break; }
          body += source[i];
          i++;
        }
        i++;
        if (body.includes("${")) hits.push({ line: startLine, text: body.trim().slice(0, 120) });
        prevSig = quote;
        prevWord = "";
        continue;
      }
      if (c === "`") {
        i++;
        while (i < n) {
          if (source[i] === "\\") { i += 2; continue; }
          if (source[i] === "\n") line++;
          if (source[i] === "`") { i++; break; }
          if (source[i] === "$" && source[i + 1] === "{") { i = scanJs(i + 2, true); continue; }
          i++;
        }
        prevSig = "`";
        prevWord = "";
        continue;
      }
      if (/[A-Za-z_$]/.test(c)) {
        let j = i;
        while (j < n && /[\w$]/.test(source[j])) j++;
        prevWord = source.slice(i, j);
        prevSig = "a";
        i = j;
        continue;
      }
      if (!/\s/.test(c)) { prevSig = c; prevWord = ""; }
      i++;
    }
    return i;
  }

  if (kind === "js") {
    scanJs(0, false);
    return hits;
  }

  const lineOf = (index) => source.slice(0, index).split("\n").length;
  // Find <script> blocks by index scanning (closing tags may contain
  // whitespace or attributes, e.g. "<\/script >"). scriptMask marks every
  // character that belongs to a script element, including its tags.
  const scriptMask = new Uint8Array(source.length);
  const scriptBlocks = [];
  {
    const lower = source.toLowerCase();
    let from = 0;
    while (true) {
      const open = lower.indexOf("<script", from);
      if (open < 0) break;
      const after = lower[open + 7] ?? "";
      const tagEnd = source.indexOf(">", open + 7);
      if (tagEnd < 0) break;
      if (after !== "" && !/[\s/>]/.test(after)) { from = open + 7; continue; }
      let close = lower.indexOf("<\/script", tagEnd + 1);
      let closeEnd;
      if (close < 0) {
        close = source.length;
        closeEnd = source.length;
      } else {
        const gt = source.indexOf(">", close + 8);
        closeEnd = gt < 0 ? source.length : gt + 1;
      }
      for (let i = open; i < closeEnd; i++) scriptMask[i] = 1;
      scriptBlocks.push({ attrs: source.slice(open + 7, tagEnd), body: source.slice(tagEnd + 1, close), bodyStart: tagEnd + 1 });
      from = closeEnd;
    }
  }
  const masked = source
    .replace(/<!--[\s\S]*?-->/g, (m) => m.replace(/[^\n]/g, " "))
    .replace(/[^]/g, (c, i) => (scriptMask[i] && c !== "\n" ? " " : c));
  // Inline script bodies (none are allowed by CSP, but scan them anyway).
  let m;
  for (const block of scriptBlocks) {
    if (/\bsrc\s*=/i.test(block.attrs) || /type\s*=\s*["']application\/(ld\+json|json)["']/i.test(block.attrs)) continue;
    const sub = uninterpolatedTemplateHits(block.body, "js");
    for (const h of sub) hits.push({ line: lineOf(block.bodyStart) + h.line - 1, text: h.text });
  }
  const attrRe = /\s[\w:.-]+\s*=\s*("[^"]*"|'[^']*')/g;
  while ((m = attrRe.exec(masked))) {
    if (m[1].includes("${")) hits.push({ line: lineOf(m.index), text: m[1].slice(0, 120) });
  }
  const textRe = />([^<]*)</g;
  while ((m = textRe.exec(masked))) {
    if (m[1].includes("${")) hits.push({ line: lineOf(m.index), text: m[1].trim().slice(0, 120) });
  }
  return hits;
}

function websiteSourceFiles(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) {
      if (name === "downloads" || name === "node_modules") continue;
      websiteSourceFiles(path, out);
    } else if (/\.(m?js|html)$/.test(name) && !name.endsWith(".test.mjs")) {
      out.push(path);
    }
  }
  return out;
}

test("no uninterpolated \${...} template expression in plain quoted strings or HTML", () => {
  const files = websiteSourceFiles(new URL("../website/", import.meta.url).pathname);
  assert.ok(files.length > 20, "found website sources");
  const problems = [];
  for (const path of files) {
    const kind = path.endsWith(".html") ? "html" : "js";
    for (const hit of uninterpolatedTemplateHits(readFileSync(path, "utf8"), kind)) {
      problems.push(path.slice(path.indexOf("website/")) + ":" + hit.line + ": " + hit.text);
    }
  }
  assert.deepEqual(problems, []);
});

test("the uninterpolated-template scanner catches plain strings but not template literals", () => {
  const bad = "const a = '<button>\${escapeHtml(t(\"reset_password\"))}</button>';";
  assert.equal(uninterpolatedTemplateHits(bad, "js").length, 1);
  assert.equal(uninterpolatedTemplateHits('const a = "<b>\${x}</b>";', "js").length, 1);
  assert.equal(uninterpolatedTemplateHits("const a = `<b>\${x}</b>`;", "js").length, 0);
  assert.equal(uninterpolatedTemplateHits("const a = `outer \${cond ? 'plain' : `in \${y}`} end`;", "js").length, 0);
  assert.equal(uninterpolatedTemplateHits("const a = `x \${ '\"quoted\"' } y \${z}`; const b = '\${oops}';", "js").length, 1);
  assert.equal(uninterpolatedTemplateHits("const re = /['\"]/g; const s = 'fine';", "js").length, 0);
  assert.equal(uninterpolatedTemplateHits("// '\${comment}'\nconst s = 1;", "js").length, 0);
  assert.equal(uninterpolatedTemplateHits('<p title="\${x}">ok</p>', "html").length, 1);
  assert.equal(uninterpolatedTemplateHits("<p>\${x}</p>", "html").length, 1);
  assert.equal(uninterpolatedTemplateHits("<p>ok</p>", "html").length, 0);
});

test("/account/ polish: reset button, code inputs, Windows download, and signed-out sign-in", () => {
  const app = read("website/account/js/account-app-v4.js");
  assert.ok(app.includes(`data-action="reset-password">\${escapeHtml(t('reset_password'))}</button>\``), "reset button uses a template literal");
  for (const id of ["referralCodeInput", "voucherCodeInput"]) {
    assert.match(app, new RegExp('class="account-code-input" id="' + id + '"'), id);
    assert.match(app, new RegExp('<label class="account-code-label" for="' + id + '"'), id + " label");
  }
  assert.match(app, /installPath\('\/install\/windows'\)/);
  assert.match(app, /downloads_windows_btn/);

  const css = read("website/account/css/account-v3.css");
  assert.match(css, /\.account-code-input \{/);
  assert.match(css, /\.download-tile a\.play-badge \{\s*background: transparent;/);
  assert.match(css, /\.account-public a\.btn-primary[\s\S]*?color: #ffffff;/);

  const html = read("website/account/index.html");
  assert.match(html, /account-v3\.css\?v=11/);
  assert.match(html, /account-app-v4\.js\?v=23/);
  const signIn = html.indexOf('data-copy="public_signin_cta"');
  const deletion = html.indexOf('id="delete-account"');
  assert.ok(signIn > 0 && deletion > signIn, "sign-in section comes before the deletion instructions");
  assert.match(html, /data-copy="public_signin_cta">Sign in to your account</);
  assert.match(html, /href="\/\?signin=1&amp;next=account" data-copy="public_signin_cta"/);
  assert.match(html, /data-copy="public_sign_in">Sign in to delete this account</);
  assert.doesNotMatch(html, /<style|style="/);
});
