import assert from "node:assert/strict";
import test from "node:test";
import {
  RouterConfigError,
  normalizePeerResponse,
  buildWireGuardConfig,
  configFileName,
  cleanDeviceName,
  classifyApiFailure,
  errorCopyKey,
  serverChoices,
  createRouterPeerBody,
  isWireGuardKey,
  normalizeAddress,
} from "../account/js/wireguard-config.js";
import { generateWireGuardKeyPair, fromBase64, toBase64 } from "../account/js/wireguard-x25519.js";
import en from "./account-copy.en.js";
import es from "./account-copy.es.js";

const SERVER_KEY = toBase64(new Uint8Array(32).fill(7));
const PSK = toBase64(new Uint8Array(32).fill(9));

// Shape returned by wg-manager POST /api/v1/wg/peers (handler/http.go).
function peerResponse(extra = {}) {
  return {
    peer_id: "0b7d3c1e-1111-4222-8333-444455556666",
    server_id: "srv-1",
    server_hostname: "py-1",
    server_public_key: SERVER_KEY,
    server_endpoint: "vpn.example.net:51820",
    server_endpoint_lan: "",
    server_endpoint_wan: "vpn.example.net:51820",
    stealth_endpoint: "",
    stealth_available: true,
    assigned_ip: "10.0.0.7/32",
    address: "10.0.0.7/32",
    dns_server: "10.0.0.1",
    preshared_key: PSK,
    allowed_ips: ["10.0.0.7/32"],
    client_allowed_ips: ["0.0.0.0/0", "::/0"],
    persistent_keepalive: 25,
    device_platform: "Router",
    persistent: true,
    ...extra,
  };
}

test("builds the same .conf layout as the Android app and Linux CLI", async () => {
  const keys = await generateWireGuardKeyPair();
  const peer = normalizePeerResponse(peerResponse());
  const conf = buildWireGuardConfig({ privateKey: keys.privateKey, peer, mtu: 1280 });
  assert.equal(conf, [
    "[Interface]",
    "PrivateKey = " + keys.privateKey,
    "Address = 10.0.0.7/32",
    "DNS = 10.0.0.1",
    "MTU = 1280",
    "",
    "[Peer]",
    "PublicKey = " + SERVER_KEY,
    "PresharedKey = " + PSK,
    "Endpoint = vpn.example.net:51820",
    "AllowedIPs = 0.0.0.0/0, ::/0",
    "PersistentKeepalive = 25",
    "",
  ].join("\n"));
});

test("optional comment line names the device, MTU 1420 is allowed, other MTUs fall back to 1280", async () => {
  const keys = await generateWireGuardKeyPair();
  const peer = normalizePeerResponse(peerResponse());
  const conf = buildWireGuardConfig({ privateKey: keys.privateKey, peer, mtu: 1420, name: "Casa\nrouter" });
  assert.ok(conf.startsWith("# VeritasVPN: Casa router\n[Interface]\n"));
  assert.match(conf, /^MTU = 1420$/m);
  assert.match(buildWireGuardConfig({ privateKey: keys.privateKey, peer, mtu: 9000 }), /^MTU = 1280$/m);
});

test("PresharedKey line is omitted when the server issued none", async () => {
  const keys = await generateWireGuardKeyPair();
  const peer = normalizePeerResponse(peerResponse({ preshared_key: "" }));
  assert.doesNotMatch(buildWireGuardConfig({ privateKey: keys.privateKey, peer }), /PresharedKey/);
});

test("AllowedIPs follows client_allowed_ips from the server, defaulting to full tunnel", () => {
  assert.deepEqual(normalizePeerResponse(peerResponse({ client_allowed_ips: [] })).allowedIps, ["0.0.0.0/0", "::/0"]);
  assert.deepEqual(normalizePeerResponse(peerResponse({ client_allowed_ips: ["0.0.0.0/0"] })).allowedIps, ["0.0.0.0/0"]);
});

test("addresses without a prefix get /32, endpoints may be IPv6 literals or hostnames", () => {
  assert.equal(normalizeAddress("10.0.0.9"), "10.0.0.9/32");
  assert.equal(normalizePeerResponse(peerResponse({ assigned_ip: "10.0.0.9", address: "10.0.0.9" })).address, "10.0.0.9/32");
  assert.equal(normalizePeerResponse(peerResponse({ server_endpoint: "[2001:db8::1]:51820" })).endpoint, "[2001:db8::1]:51820");
});

test("bad or incomplete server responses are rejected instead of writing a broken config", () => {
  for (const bad of [
    { server_public_key: "nope" },
    { server_endpoint: "vpn.example.net" },
    { server_endpoint: "vpn.example.net:70000" },
    { server_endpoint: "bad host:51820", server_endpoint_wan: "" },
    { dns_server: "" },
    { dns_server: "dns.example" },
    { assigned_ip: "", address: "" },
    { assigned_ip: "10.0.0.999/32", address: "" },
    { preshared_key: "short" },
    { client_allowed_ips: ["0.0.0.0/0", "junk"] },
  ]) {
    assert.throws(() => normalizePeerResponse(peerResponse(bad)), (e) => e instanceof RouterConfigError && e.kind === "bad_response", JSON.stringify(bad));
  }
  assert.throws(() => normalizePeerResponse(null), RouterConfigError);
});

test("a config is never built with an invalid private key", () => {
  const peer = normalizePeerResponse(peerResponse());
  assert.throws(() => buildWireGuardConfig({ privateKey: "abc", peer }), (e) => e.kind === "keygen_failed");
  assert.equal(isWireGuardKey(SERVER_KEY), true);
  assert.equal(isWireGuardKey(SERVER_KEY.slice(0, 43)), false);
  assert.equal(fromBase64(SERVER_KEY).length, 32);
});

test("POST body sends the public key, persistent: true, Router platform and a device id, never a private key", async () => {
  const keys = await generateWireGuardKeyPair();
  const body = createRouterPeerBody({ publicKey: keys.publicKey, deviceName: "  Travel router  ", deviceId: "router-abc", region: "py", shield: { block_malicious: true, block_ads: 1, block_adult: false } });
  assert.deepEqual(body, {
    public_key: keys.publicKey,
    device_id: "router-abc",
    device_name: "Travel router",
    device_platform: "Router",
    persistent: true,
    region: "py",
    shield: { block_malicious: true, block_ads: true, block_adult: false, block_trackers: false },
  });
  assert.equal(JSON.stringify(body).includes(keys.privateKey), false);
  const minimal = createRouterPeerBody({ publicKey: keys.publicKey, deviceName: "x", deviceId: "router-1" });
  assert.equal("region" in minimal, false);
  assert.equal("shield" in minimal, false);
  assert.throws(() => createRouterPeerBody({ publicKey: keys.privateKey.slice(1), deviceName: "x", deviceId: "y" }));
});

test("device names are trimmed, stripped of control characters and limited to 80 characters", () => {
  assert.equal(cleanDeviceName("  a\u0000b\n  "), "ab");
  assert.equal(Array.from(cleanDeviceName("ñ".repeat(100))).length, 80);
});

test("download file names are safe tunnel names", () => {
  assert.equal(configFileName("Travel router"), "veritas-travel-router.conf");
  assert.equal(configFileName("Router de viaje ñandú"), "veritas-router-de-viaje.conf");
  assert.equal(configFileName("../../etc/passwd"), "veritas-etc-passwd.conf");
  assert.equal(configFileName("!!!"), "veritas-router.conf");
  assert.ok(configFileName("a".repeat(50)).length <= "veritas-".length + 15 + ".conf".length);
});

test("API failures map to plain error kinds", () => {
  assert.equal(classifyApiFailure({ network: true }), "network");
  assert.equal(classifyApiFailure({ status: 401 }), "session_expired");
  assert.equal(classifyApiFailure({ status: 409, code: "persistent_peer_conflict" }), "conflict");
  assert.equal(classifyApiFailure({ status: 403, code: "plan_device_limit" }), "device_limit");
  assert.equal(classifyApiFailure({ status: 403, code: "plan_device_limit_free" }), "device_limit");
  assert.equal(classifyApiFailure({ status: 403, code: "subscription_required" }), "subscription_required");
  assert.equal(classifyApiFailure({ status: 403, code: "plan_region_denied" }), "server_unavailable");
  assert.equal(classifyApiFailure({ status: 400 }), "generic");
  assert.equal(classifyApiFailure({ status: 429 }), "rate_limited");
  assert.equal(classifyApiFailure({ status: 502 }), "server_unavailable");
  assert.equal(classifyApiFailure({ status: 500 }), "server_unavailable");
});

test("every error kind has a plain EN and ES sentence without codes or status numbers", () => {
  const kinds = ["network", "session_expired", "conflict", "device_limit", "subscription_required", "server_unavailable", "rate_limited", "bad_response", "keygen_failed", "name_required", "servers_failed", "generic", "unknown_kind"];
  for (const kind of kinds) {
    const key = errorCopyKey(kind);
    for (const [lang, table] of [["en", en], ["es", es]]) {
      const text = table[key];
      assert.equal(typeof text, "string", lang + " " + key);
      assert.doesNotMatch(text, /\b[1-5]\d\d\b/, lang + " " + key + " shows a status number");
      assert.doesNotMatch(text, /_|persistent_peer_conflict|plan_device_limit|subscription_required|error:/i, lang + " " + key + " shows a raw code");
    }
  }
});

test("server choices group online servers by region", () => {
  const choices = serverChoices([
    { region: "py", city: "Asunción", country: "Paraguay", status: "online" },
    { region: "py", city: "Asunción", country: "Paraguay", status: "online" },
    { region: "de", hostname: "de-1", status: "offline" },
    { region: "br", hostname: "br-1", status: "online" },
    null,
  ]);
  assert.deepEqual(choices, [{ region: "py", label: "Asunción, Paraguay" }, { region: "br", label: "br-1" }]);
  assert.deepEqual(serverChoices(undefined), []);
});
