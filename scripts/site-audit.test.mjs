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
const ANDROID_SHA = "fa35911058e4db426fb58d587a9d4fc7194d326b194c0d3a3f88e87e18880599";

test("Android pin is 0.2.100, Linux pin is 0.2.99, and Windows pin is 0.2.102", () => {
  const android = DOWNLOADS["veritasvpn-android.apk"];
  assert.equal(android.tag, "android-v0.2.100");
  assert.equal(android.sha256, ANDROID_SHA);
  assert.equal(android.sha256.startsWith("fa359110"), true);
  assert.equal(android.sha256.endsWith("80599"), true);
  assert.equal(DOWNLOADS["veritasvpn-linux.deb"].tag, "linux-v0.2.99");
  assert.equal(DOWNLOADS["veritasvpn-linux.AppImage"].tag, "linux-v0.2.99");
  assert.equal(DOWNLOADS["veritasvpn-linux.deb"].sha256, "c253eb4fe8902c38b52f35c8e6bcea9b38d9599fb8fcec65a96633923169fe4e");
  assert.equal(windowsPinReady(), true);
  assert.equal(WINDOWS_INSTALLER.tag, "windows-v0.2.102");
  assert.equal(WINDOWS_INSTALLER.sha256, "25b86817b1c990ce48805c0634007b296c74d34d2f68c5dd9eb7a0b75396edf2");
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
    for (const href of FOOTER_LINKS) {
      assert.ok(html.includes(`href="${href}"`), `${path} missing ${href}`);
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
  assert.match(sitemap, /https:\/\/veritasvpn\.cloud\/account\/</);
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

test("Chrome extension is labeled not yet available and is not given a store link", () => {
  for (const path of ["website/privacy.html", "website/terms.html", "website/support.html", "website/downloads.html"]) {
    const html = read(path);
    assert.match(html, /not yet available/, path);
    assert.equal(linksChromeWebStore(html), false, path);
    assert.equal(html.includes("veritasvpn-chrome.zip"), false, path);
  }
});
