import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import en from "./account-copy.en.js";
import es from "./account-copy.es.js";

const read = (p) => readFileSync(new URL(p, import.meta.url), "utf8");
const app = read("../account/js/account-app-v4.js");
const ui = read("../account/js/router-config.js");
const modules = ["wireguard-x25519.js", "wireguard-qr.js", "wireguard-config.js", "router-config.js"].map((f) => [f, read("../account/js/" + f)]);
const html = read("../account/index.html");
const css = read("../account/css/account-v3.css");

test("Devices page wires in the router generator and labels router peers", () => {
  assert.match(app, /import\(.\/account\/js\/router-config\.js/);
  assert.match(app, /routerConfig \? routerConfig\.renderSection\(peersCache, peersLoaded\)/);
  assert.match(app, /device_router_badge/);
  assert.match(app, /p\.persistent === true/);
});

test("every copy key used by the generator exists in EN and ES", () => {
  const keys = new Set();
  for (const src of [ui, app]) {
    for (const m of src.matchAll(/t\('((?:router_|device_router_|revoke_failed|rename_failed|devices_network_error)[a-z_]*)'/g)) if (!m[1].endsWith('_')) keys.add(m[1]);
  }
  for (const k of ["block_malicious", "block_ads", "block_adult", "block_trackers"]) keys.add("router_shield_" + k);
  for (const k of ["network", "session_expired", "conflict", "device_limit", "subscription_required", "server_unavailable", "rate_limited", "bad_response", "keygen_failed", "name_required", "servers_failed", "generic"]) keys.add("router_err_" + k);
  assert.ok(keys.size > 50, "found " + keys.size);
  for (const key of keys) {
    assert.equal(typeof en[key], "string", "EN missing " + key);
    assert.equal(typeof es[key], "string", "ES missing " + key);
  }
});

test("dynamic key prefixes resolve to real copy", () => {
  assert.match(ui, /router_shield_' \+ key/);
  assert.match(ui, /errorCopyKey\(state\.errorKind\)/);
});

test("no external libraries, CDNs, inline styles or inline event handlers", () => {
  for (const [name, src] of modules) {
    for (const m of src.matchAll(/from\s+'([^']+)'/g)) {
      assert.match(m[1], /^\.\//, name + " imports " + m[1]);
    }
    for (const m of src.matchAll(/https?:\/\/[^'"\s)]*/g)) {
      assert.ok(m[0] === "https://api.veritasvpn.cloud/api/v1/wg" || m[0] === "http://[" || m[0] === "http://www.w3.org/2000/svg", name + " references " + m[0]);
    }
    assert.doesNotMatch(src, /<script|importScripts|cdn/i, name);
    assert.doesNotMatch(src, /style=|\.style\.|setAttribute\(['"]style|cssText/, name + " uses inline styles");
    assert.doesNotMatch(src, /\son[a-z]+=["']/, name + " uses inline handlers");
    assert.doesNotMatch(src, /eval\(|new Function/, name);
  }
  assert.doesNotMatch(html, /<script(?![^>]*src=)/i);
  assert.doesNotMatch(html, /style="/);
});

test("the private key is generated locally and only the public key is sent", () => {
  assert.match(ui, /generateWireGuardKeyPair\(\)/);
  assert.match(ui, /publicKey: keys\.publicKey/);
  assert.doesNotMatch(ui, /privateKey: keys\.privateKey[^}]*}\s*,\s*\{\s*method: 'POST'/);
  // The request body builder has no private key field.
  const cfg = read("../account/js/wireguard-config.js");
  const body = cfg.slice(cfg.indexOf("export function createRouterPeerBody"), cfg.indexOf("export function createRouterPeerBody") + 1200);
  assert.doesNotMatch(body, /private/i);
  assert.match(body, /persistent: true/);
  // Nothing persists the key or config in browser storage.
  for (const [name, src] of modules) assert.doesNotMatch(src, /localStorage|sessionStorage|indexedDB|document\.cookie/, name);
  assert.doesNotMatch(ui, /console\./);
});

test("the generator never shows raw server errors or status numbers", () => {
  assert.doesNotMatch(ui, /data\.error|payload\.error|Request failed|err\.message/);
  assert.doesNotMatch(ui, /alert\(/);
  assert.match(ui, /classifyApiFailure/);
  // Device revoke/rename failures on the account page are plain sentences too.
  assert.match(app, /deviceActionErrorText\(action, err\)/);
  const fn = app.slice(app.indexOf("function deviceActionErrorText"));
  assert.doesNotMatch(fn.slice(0, fn.indexOf("\n}\n")), /err\.message/);
});

test("one-time result warns that the key cannot be shown again and is cleared when leaving Devices", () => {
  assert.match(ui, /router_once_body/);
  assert.match(app, /lastRenderedPath === '\/devices' && path !== '\/devices'\) routerConfig\?\.reset\(\)/);
  assert.match(ui, /router-done/);
});

test("QR colours come from CSS classes and no animation is added", () => {
  assert.match(css, /\.wg-qr-light\{fill:#fff\}/);
  assert.match(css, /\.wg-qr-dark\{fill:#000\}/);
  const routerCss = css.slice(css.indexOf("Router / manual WireGuard config generator"));
  assert.doesNotMatch(routerCss, /animation|transition/);
});

test("account page loads the cache-busted app version", () => {
  assert.match(html, /account-app-v4\.js\?v=22/);
});
