import assert from "node:assert/strict";
import test from "node:test";
import { EGRESS_STALE_MS, egressState } from "./status.js";
import { checkMessages } from "./check-messages.js";
import {
  classifyIceCandidate,
  classifyResolver,
  connectedSentence,
  dnsBlurb,
  expectedExits,
  isLeakCandidate,
  parseCdnTrace,
  sessionVerdict,
  sniVisibility,
  summarizeResolvers,
  veritasConnection,
} from "./check-verdict.js";

const now = Date.parse("2026-09-30T17:00:00Z");
const fresh = new Date(now - 60 * 1000).toISOString();
const stale = new Date(now - EGRESS_STALE_MS - 1).toISOString();
const en = checkMessages("en").connection;
const es = checkMessages("es").connection;

function body(extra) {
  return {
    ok: true,
    observed_ip: "203.0.113.10",
    expected_ip: "203.0.113.10",
    checked_at: fresh,
    error: "",
    ...extra,
  };
}

test("message catalogs have the same shape and do not call a mismatch unprotected", () => {
  function leaves(value, prefix = "") {
    if (value && typeof value === "object" && !Array.isArray(value)) {
      return Object.keys(value).flatMap((key) => leaves(value[key], prefix ? `${prefix}.${key}` : key));
    }
    return [prefix];
  }
  const english = checkMessages("en");
  const spanish = checkMessages("es");
  assert.deepEqual(leaves(english).sort(), leaves(spanish).sort());
  const blob = JSON.stringify(english) + JSON.stringify(spanish);
  assert.equal(blob.toLowerCase().includes("unprotected"), false);
  assert.equal(blob.toLowerCase().includes("desproteg"), false);
  assert.equal(/\(\d{3}\)/.test(blob), false);
});

test("a fresh matching exit is connected, including a future list", () => {
  const single = veritasConnection("203.0.113.10", body(), now);
  assert.equal(single.status, "connected");
  assert.equal(connectedSentence(single.matched, single.exits, en), en.connectedParaguay);
  assert.equal(connectedSentence(single.matched, single.exits, es), es.connectedParaguay);

  const listed = veritasConnection("203.0.113.20", body({
    expected_ip: ["203.0.113.10", "203.0.113.20"],
    location: "",
  }), now);
  assert.equal(listed.status, "connected");
  assert.equal(listed.exits.length, 2);
  assert.equal(connectedSentence(listed.matched, listed.exits, en), en.connectedGeneric);

  const labeled = veritasConnection("2001:db8::10", body({
    expected_ip: "203.0.113.10",
    exits: [{ ip: "2001:db8::10", label: "Chile" }],
  }), now);
  assert.equal(labeled.status, "connected");
  assert.match(connectedSentence(labeled.matched, labeled.exits, en), /Chile/);
  assert.equal(expectedExits(body({ expected_ips: "198.51.100.8, 203.0.113.10" })).length, 2);
});

test("a mismatch is not detected, and stale or failed probes cannot tell", () => {
  const mismatch = veritasConnection("198.51.100.8", body(), now);
  assert.equal(mismatch.status, "not-detected");
  assert.equal(mismatch.matched, null);

  const old = veritasConnection("203.0.113.10", body({ checked_at: stale }), now);
  assert.equal(old.status, "unknown");
  assert.equal(egressState(body({ checked_at: stale }), now).className, "is-degraded");

  const failed = veritasConnection("203.0.113.10", body({ ok: false, error: "wireguard interface wg0 is down" }), now);
  assert.equal(failed.status, "unknown");

  const missing = veritasConnection("", body(), now);
  assert.equal(missing.status, "unknown");

  const junk = veritasConnection("203.0.113.10", null, now);
  assert.equal(junk.status, "unknown");
});

test("WebRTC classification separates mDNS, server-reflexive, private, and relay", () => {
  const mdns = classifyIceCandidate(
    "candidate:1 1 udp 2122260223 a1b2c3d4-e5f6-7890-abcd-ef1234567890.local 53644 typ host generation 0"
  );
  assert.equal(mdns.kind, "mdns");
  assert.equal(isLeakCandidate(mdns), false);

  const srflx = classifyIceCandidate(
    "candidate:2 1 udp 1686052607 203.0.113.8 53644 typ srflx raddr 192.168.1.5 rport 53644"
  );
  assert.equal(srflx.kind, "server-reflexive");
  assert.equal(srflx.address, "203.0.113.8");
  assert.equal(isLeakCandidate(srflx), true);

  const local = classifyIceCandidate("candidate:3 1 udp 2122260223 192.168.1.5 53644 typ host generation 0");
  assert.equal(local.kind, "private");
  assert.equal(isLeakCandidate(local), false);

  const relay = classifyIceCandidate("candidate:4 1 udp 41885695 203.0.113.50 53644 typ relay raddr 0.0.0.0 rport 0");
  assert.equal(relay.kind, "relay");
  assert.equal(isLeakCandidate(relay), false);

  const prflx = classifyIceCandidate("candidate:5 1 udp 1686052607 2001:db8::8 53644 typ prflx");
  assert.equal(prflx.kind, "server-reflexive");
  assert.equal(classifyIceCandidate("not a candidate"), null);
});

test("resolver summary treats Cloudflare and Google as the Shield pair", () => {
  assert.equal(classifyResolver("8.8.8.8", "").name, "Google");
  assert.equal(summarizeResolvers([{ ip: "1.1.1.1", geo: "" }, { ip: "8.8.4.4", geo: "Google" }]).kind, "shield");
  assert.equal(summarizeResolvers([{ ip: "9.9.9.9", geo: "Quad9" }]).kind, "public");
  assert.equal(summarizeResolvers([{ ip: "200.40.30.20", geo: "Paraguay - ISP" }]).kind, "isp");
  assert.equal(summarizeResolvers([
    { ip: "1.1.1.1", geo: "Cloudflare" },
    { ip: "200.40.30.20", geo: "Paraguay - ISP" },
  ]).kind, "mixed");
  assert.equal(summarizeResolvers([]).kind, "unknown");

  const pack = checkMessages("en").dnsPath;
  assert.match(dnsBlurb("shield", "connected", pack), /consistent with Veritas Shield/);
  assert.match(dnsBlurb("shield", "not-detected", pack), /does not show Veritas Shield/);
  assert.match(dnsBlurb("isp", "not-detected", pack), /likely plain DNS/);
  assert.equal(/\bis plain DNS\b/i.test(dnsBlurb("isp", "connected", pack)), false);
});

test("session verdict stays inside the four honest readings", () => {
  assert.equal(sessionVerdict({ connection: "connected", dns: "shield", webLeak: false, ipv6Mismatch: false }), "consistent");
  assert.equal(sessionVerdict({ connection: "not-detected", dns: "isp" }), "isp-normal");
  assert.equal(sessionVerdict({ connection: "connected", dns: "isp", webLeak: false }), "possible-leak");
  assert.equal(sessionVerdict({ connection: "connected", dns: "shield", webLeak: true }), "possible-leak");
  assert.equal(sessionVerdict({ connection: "connected", dns: "shield", ipv6Mismatch: true }), "possible-leak");
  assert.equal(sessionVerdict({ connection: "unknown", dns: "unknown" }), "cant-tell");
  assert.equal(sessionVerdict({ connection: "not-detected", dns: "unknown" }), "not-detected");
  assert.equal(sessionVerdict({ connection: "connected", dns: "skip" }), "connected-quiet");
});

test("SNI trace keeps known values and drops anything else", () => {
  const fields = parseCdnTrace("h=veritasvpn.cloud\nsni=plaintext\ntls=TLSv1.3\n");
  assert.equal(fields.sni, "plaintext");
  assert.equal(sniVisibility(fields.sni), "visible");
  assert.equal(sniVisibility("encrypted"), "hidden");
  assert.equal(sniVisibility("ECH"), "hidden");
  assert.equal(sniVisibility("something-else"), "unknown");
  assert.equal(sniVisibility(""), "unknown");
});
