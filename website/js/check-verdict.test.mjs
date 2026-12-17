import assert from "node:assert/strict";
import test from "node:test";
import { EGRESS_STALE_MS, egressState, isEgressStale as staleFromStatus } from "./status.js";
import { isEgressStale as staleFromProbe } from "./egress-probe.js";
import { copy as en } from "./check-copy.en.js";
import { copy as es } from "./check-copy.es.js";
import {
  classifyIceCandidate,
  classifyResolver,
  connectionLine,
  connectionVerdict,
  dnsVisibility,
  expectedExitIps,
  formatWebRtc,
  isPrivateIP,
  isPublicWebRtc,
  knownPublicAddresses,
  isLeakingWebRtc,
  normalizeIp,
  reportAreas,
  parseSni,
  sessionVerdict,
  verdictText,
} from "./check-verdict.js";

const now = Date.parse("2026-09-30T17:00:00Z");
const fresh = new Date(now - 60 * 1000).toISOString();
const justInside = new Date(now - EGRESS_STALE_MS).toISOString();
const justStale = new Date(now - EGRESS_STALE_MS - 1).toISOString();

function keys(value, prefix = "") {
  if (!value || typeof value !== "object" || Array.isArray(value)) return [prefix];
  return Object.keys(value).flatMap((key) => keys(value[key], prefix ? `${prefix}.${key}` : key));
}

test("status page and check pages share one staleness function", () => {
  assert.equal(staleFromStatus, staleFromProbe);
  const samples = [
    null,
    [],
    { ok: true, checked_at: fresh },
    { ok: true, checked_at: justInside },
    { ok: true, checked_at: justStale },
    { ok: true, observed_ip: "203.0.113.10" },
    { ok: true, checked_at: new Date(now + 3 * 60 * 1000).toISOString() },
    { ok: false, checked_at: fresh },
  ];
  for (const body of samples) {
    const stale = staleFromProbe(body, now);
    const state = egressState(body, now);
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      assert.equal(stale, true);
      assert.equal(state.className, "is-down");
    } else if (stale) {
      assert.equal(state.className, "is-degraded");
      assert.equal(state.label, "Stale");
    } else {
      assert.notEqual(state.label, "Stale");
    }
  }
});

test("exit list accepts one address or several future shapes", () => {
  assert.deepEqual(expectedExitIps({ expected_ip: "203.0.113.10" }), ["203.0.113.10"]);
  assert.deepEqual(
    expectedExitIps({ expected_ip: ["203.0.113.10", "203.0.113.11", "not-an-ip"] }),
    ["203.0.113.10", "203.0.113.11"]
  );
  const many = expectedExitIps({
    expected_ips: ["2001:db8::10"],
    expected_ip: "203.0.113.10",
    exits: [{ ip: "203.0.113.12" }],
  });
  assert.deepEqual(many, [normalizeIp("2001:db8::10"), "203.0.113.10", "203.0.113.12"]);
});

test("visitor address matches any published exit and ignores a stale or failed probe", () => {
  const one = connectionVerdict("203.0.113.10", {
    ok: true,
    expected_ip: "203.0.113.10",
    checked_at: fresh,
  }, now);
  assert.equal(one.state, "connected");
  assert.equal(connectionLine(one.state, one.exits.length, en), en.connectedOne);
  assert.equal(connectionLine(one.state, one.exits.length, en).includes("Paraguay"), true);

  const mapped = connectionVerdict("::ffff:203.0.113.10", {
    ok: true,
    expected_ip: "203.0.113.10",
    checked_at: fresh,
  }, now);
  assert.equal(mapped.state, "connected");

  const v6 = connectionVerdict("2001:0db8:0000:0000:0000:0000:0000:0010", {
    ok: true,
    expected_ip: ["203.0.113.10", "2001:db8::10"],
    checked_at: fresh,
  }, now);
  assert.equal(v6.state, "connected");
  assert.equal(connectionLine(v6.state, v6.exits.length, en), en.connectedMany);
  assert.equal(en.connectedMany.includes("Paraguay"), false);

  const miss = connectionVerdict("198.51.100.8", {
    ok: true,
    expected_ip: "203.0.113.10",
    checked_at: fresh,
  }, now);
  assert.equal(miss.state, "not_detected");
  assert.equal(connectionLine(miss.state, miss.exits.length, en), "VeritasVPN was not detected.");
  assert.equal(/unprotected/i.test(en.notDetected), false);

  const stale = connectionVerdict("203.0.113.10", {
    ok: true,
    expected_ip: "203.0.113.10",
    checked_at: justStale,
  }, now);
  assert.equal(stale.state, "unknown");

  const failed = connectionVerdict("203.0.113.10", {
    ok: false,
    expected_ip: "203.0.113.10",
    checked_at: fresh,
    error: "egress mismatch",
  }, now);
  assert.equal(failed.state, "unknown");

  const missing = connectionVerdict("203.0.113.10", { ok: true, checked_at: fresh }, now);
  assert.equal(missing.state, "unknown");
  assert.equal(connectionVerdict("203.0.113.10", null, now).state, "unknown");
});

test("WebRTC classification separates mDNS, server-reflexive, and private host addresses", () => {
  const mdns = classifyIceCandidate(
    "candidate:3 1 udp 2122260223 8f1c0a2e-1b2c-4d3e-9f00-aabbccddeeff.local 54321 typ host generation 0"
  );
  assert.equal(mdns.kind, "mdns");
  assert.equal(isPublicWebRtc(mdns), false);

  const srflx = classifyIceCandidate(
    "candidate:2 1 udp 1686052607 203.0.113.8 54321 typ srflx raddr 192.168.0.2 rport 54321"
  );
  assert.equal(srflx.kind, "srflx");
  assert.equal(isPublicWebRtc(srflx), true);

  const host = classifyIceCandidate(
    "candidate:1 1 udp 2122260223 192.168.0.2 54321 typ host generation 0"
  );
  assert.equal(host.kind, "host-private");
  assert.equal(isPublicWebRtc(host), false);

  const relay = classifyIceCandidate(
    "candidate:4 1 udp 41885695 198.51.100.20 3478 typ relay raddr 0.0.0.0 rport 0"
  );
  assert.equal(relay.kind, "relay");
  assert.equal(isPublicWebRtc(relay), false);

  const typed = classifyIceCandidate({
    candidate: "",
    address: "203.0.113.9",
    type: "srflx",
  });
  assert.equal(typed.kind, "srflx");

  const line = formatWebRtc([mdns, srflx, host], en);
  assert.match(line, /mDNS \(\.local\)/);
  assert.match(line, /Server-reflexive 203\.0\.113\.8/);
  assert.match(line, /Private 192\.168\.0\.2/);
  assert.equal(formatWebRtc([], en), en.webrtcNone);
});

test("private ranges include mapped and expanded IPv6", () => {
  assert.equal(isPrivateIP("10.1.2.3"), true);
  assert.equal(isPrivateIP("::ffff:192.168.1.5"), true);
  assert.equal(isPrivateIP("::1"), true);
  assert.equal(isPrivateIP("fc00::1"), true);
  assert.equal(isPrivateIP("fe80::1"), true);
  assert.equal(isPrivateIP("203.0.113.10"), false);
  assert.equal(isPrivateIP("2001:db8::10"), false);
  assert.equal(normalizeIp("2001:0db8::10"), normalizeIp("2001:db8:0:0:0:0:0:10"));
});

test("resolver and SNI wording stays likely, and the session verdict matches the plan", () => {
  assert.equal(classifyResolver({ ip: "1.1.1.1", geo: "" }), "cloudflare");
  assert.equal(classifyResolver({ ip: "2606:4700:4700::1111", geo: "" }), "cloudflare");
  assert.equal(classifyResolver({ ip: "8.8.8.8", geo: "" }), "google");
  assert.equal(classifyResolver({ ip: "192.0.2.5", geo: "Example ISP" }), "other");
  assert.equal(dnsVisibility([{ ip: "192.0.2.5", geo: "Example ISP" }]), "likely_plain");
  assert.equal(dnsVisibility([{ ip: "1.1.1.1", geo: "Cloudflare" }]), "maybe_encrypted");
  assert.equal(dnsVisibility([]), "unknown");
  assert.match(en.wifi.dnsLikelyPlain, /Likely/);
  assert.match(en.wifi.dnsLikelyPlain, /not certain/);
  assert.equal(/\bis encrypted\b/i.test(en.wifi.dnsMaybeEncrypted), false);
  assert.match(es.wifi.dnsLikelyPlain, /probabilidad/);
  assert.equal(es.wifi.dnsMaybeEncrypted.includes("no es seguro"), false);

  const consistent = sessionVerdict({
    connection: "connected",
    resolvers: [{ ip: "8.8.8.8", geo: "Google" }],
    webRtc: [classifyIceCandidate("candidate:1 1 udp 2122260223 192.168.0.2 9 typ host")],
    ipv6: "",
    httpsIp: "203.0.113.10",
  });
  assert.equal(consistent.code, "consistent");
  const consistentText = verdictText(consistent, en);
  assert.match(consistentText.body, /Looks consistent with VeritasVPN/);
  assert.match(consistentText.body, /Not a full guarantee/);
  assert.match(consistentText.body, /does not prove Veritas Shield/);

  const leak = sessionVerdict({
    connection: "connected",
    resolvers: [{ ip: "192.0.2.5", geo: "Example ISP" }],
    webRtc: [],
    ipv6: "2001:db8::20",
    httpsIp: "203.0.113.10",
  });
  assert.equal(leak.code, "possible_leak");
  const leakText = verdictText(leak, en);
  assert.match(leakText.body, /Possible leak/);
  assert.equal(leakText.links.some((link) => link.href === "/learn/what-is-dns-leak"), true);

  const isp = sessionVerdict({
    connection: "not_detected",
    resolvers: [{ ip: "192.0.2.8", geo: "Example ISP" }],
    webRtc: [],
    ipv6: "",
    httpsIp: "198.51.100.8",
  });
  assert.equal(isp.code, "isp_normal");
  assert.match(verdictText(isp, en).body, /Your ISP sees your lookups/);
  assert.equal(/unprotected/i.test(verdictText(isp, en).body), false);
  assert.equal(verdictText(isp, es).body.includes("desprotegido"), false);

  const blocked = sessionVerdict({
    connection: "unknown",
    resolvers: [],
    webRtc: [],
    ipv6: "",
    httpsIp: "",
  });
  assert.equal(blocked.code, "cant_tell");
  assert.match(verdictText(blocked, en).body, /can't tell right now/i);
});

test("SNI trace parsing only accepts plaintext or encrypted", () => {
  assert.equal(parseSni("ip=203.0.113.10\r\nsni=plaintext\r\n"), "plaintext");
  assert.equal(parseSni("sni=encrypted\n"), "encrypted");
  assert.equal(parseSni("sni=something-else\n"), "unknown");
  assert.equal(parseSni(""), "unknown");
});

test("English and Spanish check copy expose the same keys", () => {
  assert.deepEqual(keys(en), keys(es));
  assert.equal(/unprotected/i.test(JSON.stringify(en)), false);
  assert.equal(JSON.stringify(es).includes("desprotegido"), false);
});

test("every phishing finding code and server message has an English and a Spanish sentence", async () => {
  const { readFileSync } = await import("node:fs");
  const source = readFileSync("services/phishing-checker/main.go", "utf8");
  const codes = [...source.matchAll(/add\("([a-z_]+)",/g)].map((m) => m[1]);
  assert.ok(codes.length >= 11);
  for (const code of codes) {
    assert.equal(typeof en.phishing.findings[code], "string", `en ${code}`);
    assert.equal(typeof es.phishing.findings[code], "string", `es ${code}`);
    assert.equal(es.phishing.findings[code], es.phishing.findings[code].trim());
  }
  for (const verdict of ["high_risk", "suspicious", "no_obvious_signals"]) {
    assert.ok(source.includes(`"${verdict}"`), verdict);
    assert.ok(es.phishing.verdicts[verdict].label.length > 0);
  }
  const common = readFileSync("website/js/check-common.js", "utf8");
  const ids = [...common.matchAll(/^\s+"[^"]+": "([A-Za-z]+)",$/gm)].map((m) => m[1]);
  assert.ok(ids.length >= 20);
  for (const id of new Set(ids)) {
    assert.equal(typeof en[id], "string", `en ${id}`);
    assert.equal(typeof es[id], "string", `es ${id}`);
  }
  const goErrors = [...source.matchAll(/errors\.New\("([^"]+)"\)/g)].map((m) => m[1]).filter((m) => /^[A-Z]/.test(m));
  for (const message of goErrors) {
    assert.ok(common.includes(`"${message}"`), `check-common maps "${message}"`);
  }
});


test("report areas come from the existing verdict, in a fixed order", async () => {
  const { reportAreas, reportCount } = await import("./check-verdict.js");
  const on = reportAreas({ connection: "connected", verdict: { dns: "cf_google", publicWebRtc: false, ipv6Mismatch: false }, networkTz: "America/Asuncion", browserTz: "America/Asuncion" });
  assert.deepEqual(on.map((a) => a.key), ["address", "dns", "webrtc", "ipv6", "browser"]);
  assert.deepEqual(reportCount(on), { ok: 5, total: 5 });
  const off = reportAreas({ connection: "not_detected", verdict: { dns: "other", publicWebRtc: true, ipv6Mismatch: true }, networkTz: "Europe/Rome", browserTz: "America/Asuncion" }, new Date("2026-12-13T12:00:00Z"));
  assert.deepEqual(off.map((a) => a.state), ["warn", "warn", "warn", "warn", "warn"]);
  assert.deepEqual(reportCount(off), { ok: 0, total: 5 });
  const unknown = reportAreas({ connection: "unknown", verdict: { dns: "none" } });
  assert.deepEqual(unknown.map((a) => a.state), ["neutral", "neutral", "ok", "ok", "neutral"]);
  assert.equal(reportAreas({ verdict: { dns: "public" } })[1].state, "neutral");
});

test("browser area compares UTC offsets, so zone aliases still match", async () => {
  const { reportAreas, zoneOffset } = await import("./check-verdict.js");
  const d = new Date("2026-12-13T12:00:00Z");
  assert.equal(zoneOffset("America/Asuncion", d), -180);
  assert.equal(zoneOffset("UTC", d), 0);
  assert.equal(zoneOffset("Not/AZone", d), null);
  assert.equal(zoneOffset("", d), null);
  const alias = reportAreas({ connection: "connected", verdict: {}, networkTz: "America/Buenos_Aires", browserTz: "America/Argentina/Buenos_Aires" }, d);
  assert.equal(alias[4].state, "ok");
});

test("what stands out lists warnings first by importance, then unknowns, then good news", async () => {
  const { reportStandOut } = await import("./check-verdict.js");
  const order = reportStandOut([
    { key: "address", state: "ok" }, { key: "dns", state: "neutral" }, { key: "webrtc", state: "warn" },
    { key: "ipv6", state: "ok" }, { key: "browser", state: "warn" },
  ]).map((a) => a.key);
  assert.deepEqual(order, ["webrtc", "browser", "dns", "address", "ipv6"]);
});

test("report before/after keeps no IP and ignores bad stored data", async () => {
  const { reportAreas, reportSnapshot, reportCompare } = await import("./check-verdict.js");
  const before = reportAreas({ connection: "not_detected", verdict: { dns: "other" } });
  const after = reportAreas({ connection: "connected", verdict: { dns: "cf_google" } });
  const snap = reportSnapshot(before, 1000);
  assert.deepEqual(Object.keys(snap), ["at", "areas"]);
  assert.equal(JSON.stringify(snap).includes("."), false);
  const rows = reportCompare(snap, after);
  assert.deepEqual(rows.filter((r) => r.changed).map((r) => r.key), ["address", "dns"]);
  assert.equal(reportCompare(null, after), null);
  assert.equal(reportCompare({ areas: "x" }, after), null);
  assert.equal(reportCompare({ areas: { address: "maybe" } }, after), null);
});


test("WebRTC server-reflexive address equal to the public IP is not a leak; a different one is", () => {
  const mdns = classifyIceCandidate(
    "candidate:3 1 udp 2122260223 8f1c0a2e-1b2c-4d3e-9f00-aabbccddeeff.local 54321 typ host generation 0"
  );
  const srflxSame = classifyIceCandidate(
    "candidate:2 1 udp 1686052607 203.0.113.10 54321 typ srflx raddr 0.0.0.0 rport 0 generation 0"
  );
  const srflxOther = classifyIceCandidate(
    "candidate:2 1 udp 1686052607 198.51.100.77 54321 typ srflx raddr 0.0.0.0 rport 0 generation 0"
  );
  const base = { connection: "connected", resolvers: [{ ip: "1.1.1.1", geo: "Cloudflare" }], ipv6: "" };

  const same = sessionVerdict({ ...base, webRtc: [mdns, srflxSame], httpsIp: "203.0.113.10" });
  assert.equal(same.publicWebRtc, false);
  assert.equal(same.webRtcSameAsPublic, true);
  assert.equal(same.code, "consistent");
  assert.equal(/Possible leak/.test(verdictText(same, en).status + verdictText(same, en).body), false);

  const diff = sessionVerdict({ ...base, webRtc: [mdns, srflxOther], httpsIp: "203.0.113.10" });
  assert.equal(diff.publicWebRtc, true);
  assert.equal(diff.webRtcSameAsPublic, false);
  assert.equal(diff.code, "possible_leak");
  assert.match(verdictText(diff, en).body, /WebRTC showed a public or server-reflexive address/);

  // Mixed: one candidate matches, another differs -> still a possible leak.
  const mixed = sessionVerdict({ ...base, webRtc: [srflxSame, srflxOther], httpsIp: "203.0.113.10" });
  assert.equal(mixed.publicWebRtc, true);

  // No public address known to compare against: keep the cautious result.
  const unknown = sessionVerdict({ ...base, webRtc: [srflxSame], httpsIp: "" });
  assert.equal(unknown.publicWebRtc, true);

  // Report area follows the same rule and marks the same-address case.
  const areasSame = reportAreas({ connection: "connected", verdict: same });
  const rtcSame = areasSame.find((a) => a.key === "webrtc");
  assert.equal(rtcSame.state, "ok");
  assert.equal(rtcSame.sameAsPublic, true);
  const rtcDiff = reportAreas({ connection: "connected", verdict: diff }).find((a) => a.key === "webrtc");
  assert.equal(rtcDiff.state, "warn");
  assert.equal(rtcDiff.sameAsPublic, undefined);
});

test("WebRTC comparison handles IPv6 forms, mapped IPv4 and the separate IPv6 lookup", () => {
  const srflx6 = classifyIceCandidate({ candidate: "", address: "2001:DB8:0:0:0:0:0:10", type: "srflx" });
  const known = knownPublicAddresses("2001:db8::10", "");
  assert.deepEqual(known, ["2001:db8:0:0:0:0:0:10"]);
  assert.equal(isLeakingWebRtc(srflx6, known), false);

  const same6 = sessionVerdict({
    connection: "connected",
    resolvers: [{ ip: "1.1.1.1", geo: "Cloudflare" }],
    webRtc: [srflx6],
    ipv6: "",
    httpsIp: "2001:db8::10",
  });
  assert.equal(same6.publicWebRtc, false);
  assert.equal(same6.webRtcSameAsPublic, true);

  const diff6 = sessionVerdict({
    connection: "connected",
    resolvers: [{ ip: "1.1.1.1", geo: "Cloudflare" }],
    webRtc: [classifyIceCandidate({ candidate: "", address: "2001:db8::99", type: "srflx" })],
    ipv6: "",
    httpsIp: "2001:db8::10",
  });
  assert.equal(diff6.publicWebRtc, true);
  assert.equal(diff6.code, "possible_leak");

  // srflx IPv4 that matches the separate IPv6-endpoint lookup? Different families: differs.
  // But an IPv4 srflx equal to an IPv4 public IP written as IPv4-mapped IPv6 matches.
  const mapped = sessionVerdict({
    connection: "connected",
    resolvers: [{ ip: "1.1.1.1", geo: "Cloudflare" }],
    webRtc: [classifyIceCandidate({ candidate: "", address: "203.0.113.10", type: "srflx" })],
    ipv6: "",
    httpsIp: "::ffff:203.0.113.10",
  });
  assert.equal(mapped.publicWebRtc, false);

  // Public HTTPS address is IPv4, IPv6 lookup found the IPv6 address WebRTC shows.
  const viaV6 = sessionVerdict({
    connection: "connected",
    resolvers: [{ ip: "1.1.1.1", geo: "Cloudflare" }],
    webRtc: [srflx6],
    ipv6: "2001:db8::10",
    httpsIp: "203.0.113.10",
  });
  assert.equal(viaV6.publicWebRtc, false);
});
