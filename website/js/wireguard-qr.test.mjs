import assert from "node:assert/strict";
import test from "node:test";
import { encodeQr, qrSvg } from "../account/js/wireguard-qr.js";

// Published format information strings (ISO/IEC 18004 Annex C), 15 bits, most significant first.
const FORMAT = {
  L: ["111011111000100", "111001011110011", "111110110101010", "111100010011101", "110011000101111", "110001100011000", "110110001000001", "110100101110110"],
  M: ["101010000010010", "101000100100101", "101111001111100", "101101101001011", "100010111111001", "100000011001110", "100111110010111", "100101010100000"],
  Q: ["011010101011111", "011000001101000", "011111100110001", "011101000000110", "010010010110100", "010000110000011", "010111011011010", "010101111101101"],
  H: ["001011010001001", "001001110111110", "001110011100111", "001100111010000", "000011101100010", "000001001010101", "000110100001100", "000100000111011"],
};

function readFormatBits(qr) {
  const m = qr.modules;
  const size = qr.size;
  const first = [];
  for (let i = 0; i <= 5; i++) first.push(m[i][8]);
  first.push(m[7][8], m[8][8], m[8][7]);
  for (let i = 9; i < 15; i++) first.push(m[8][14 - i]);
  const second = [];
  for (let i = 0; i < 8; i++) second.push(m[8][size - 1 - i]);
  for (let i = 8; i < 15; i++) second.push(m[size - 15 + i][8]);
  const toStr = (bits) => bits.map((b) => (b ? "1" : "0")).join("");
  return [toStr(first), toStr(second)];
}

test("format information matches the published table for every level and mask", () => {
  for (const ecl of ["L", "M", "Q", "H"]) {
    for (let mask = 0; mask < 8; mask++) {
      const qr = encodeQr("VeritasVPN format check", { ecl, mask });
      // The placement order above runs from the least significant bit; compare most significant first.
      const rev = (x) => x.split("").reverse().join("");
      const [ra, rb] = readFormatBits(qr);
      const [a, b] = [rev(ra), rev(rb)];
      assert.equal(a, FORMAT[ecl][mask], ecl + " mask " + mask + " copy 1");
      assert.equal(b, FORMAT[ecl][mask], ecl + " mask " + mask + " copy 2");
    }
  }
});

test("finder patterns, timing patterns and the dark module are placed correctly", () => {
  const qr = encodeQr("finder", { ecl: "M" });
  const m = qr.modules;
  const n = qr.size;
  for (const [ox, oy] of [[0, 0], [n - 7, 0], [0, n - 7]]) {
    for (let y = 0; y < 7; y++) {
      for (let x = 0; x < 7; x++) {
        const edge = x === 0 || y === 0 || x === 6 || y === 6;
        const core = x >= 2 && x <= 4 && y >= 2 && y <= 4;
        assert.equal(m[oy + y][ox + x], edge || core, "finder " + ox + "," + oy + " at " + x + "," + y);
      }
    }
  }
  for (let i = 8; i < n - 8; i++) {
    assert.equal(m[6][i], i % 2 === 0);
    assert.equal(m[i][6], i % 2 === 0);
  }
  assert.equal(m[n - 8][8], true);
});

test("versions grow with content and sizes follow 4v+17", () => {
  const small = encodeQr("abc", { ecl: "M" });
  assert.equal(small.version, 1);
  assert.equal(small.size, 21);
  let last = 0;
  for (const len of [10, 50, 120, 250, 500, 1000, 2000]) {
    const qr = encodeQr("x".repeat(len), { ecl: "M" });
    assert.equal(qr.size, qr.version * 4 + 17);
    assert.ok(qr.version >= last);
    last = qr.version;
  }
  assert.throws(() => encodeQr("x".repeat(3000), { ecl: "M" }));
  assert.throws(() => encodeQr("x", { ecl: "Z" }));
});

test("known capacities: byte mode version limits", () => {
  // Version 1-M holds 14 data bytes: 4 mode bits + 8 count bits + 14*8 = 124 <= 128 bits.
  assert.equal(encodeQr("x".repeat(14), { ecl: "M" }).version, 1);
  assert.equal(encodeQr("x".repeat(15), { ecl: "M" }).version, 2);
  // Version 9 to 10 switches the count field to 16 bits.
  const v9max = encodeQr("x".repeat(180), { ecl: "M" });
  assert.equal(v9max.version, 9);
  assert.equal(encodeQr("x".repeat(181), { ecl: "M" }).version, 10);
});

test("a WireGuard config fits in a QR code that phone cameras can scan", () => {
  const conf = [
    "# VeritasVPN: Travel router",
    "[Interface]",
    "PrivateKey = " + "A".repeat(43) + "=",
    "Address = 10.0.0.7/32",
    "DNS = 10.0.0.1",
    "MTU = 1280",
    "",
    "[Peer]",
    "PublicKey = " + "B".repeat(43) + "=",
    "PresharedKey = " + "C".repeat(43) + "=",
    "Endpoint = vpn-py-1.veritasvpn.cloud:51820",
    "AllowedIPs = 0.0.0.0/0, ::/0",
    "PersistentKeepalive = 25",
    "",
  ].join("\n");
  const qr = encodeQr(conf, { ecl: "M" });
  assert.ok(qr.version <= 15, "version " + qr.version);
});

test("qrSvg is CSP-safe inline SVG: no style attributes, no external references, labelled", () => {
  const qr = encodeQr("[Interface]", { ecl: "M" });
  const svg = qrSvg(qr, { label: 'QR "code" <x>' });
  assert.match(svg, /^<svg /);
  assert.doesNotMatch(svg, /style=/i);
  assert.doesNotMatch(svg, /<script|href=|url\(/i);
  assert.match(svg, /role="img"/);
  assert.match(svg, /aria-label="QR &quot;code&quot; &lt;x&gt;"/);
  assert.match(svg, /class="wg-qr-light"/);
  assert.match(svg, /class="wg-qr-dark"/);
  const dim = qr.size + 8;
  assert.match(svg, new RegExp('viewBox="0 0 ' + dim + ' ' + dim + '"'));
  assert.match(qrSvg(qr), /aria-hidden="true"/);
});
