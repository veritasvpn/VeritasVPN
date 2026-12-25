// Unit tests for the browser-only photo metadata scrubber (item 11).
import test from "node:test";
import assert from "node:assert/strict";
import { deflateSync, crc32 } from "node:zlib";
import { scrubImage, detectFormat, cleanFileName } from "./check-photo-metadata.js";

// --- fixture builders (no external files) ---
function tiffExif({ little = true } = {}) {
  const w16 = (n) => { const b = Buffer.alloc(2); little ? b.writeUInt16LE(n) : b.writeUInt16BE(n); return b; };
  const w32 = (n) => { const b = Buffer.alloc(4); little ? b.writeUInt32LE(n) : b.writeUInt32BE(n); return b; };
  const ifd = (entries) => Buffer.concat([w16(entries.length), ...entries.map(([tag, typ, cnt, val]) => Buffer.concat([w16(tag), w16(typ), w32(cnt), val])), w32(0)]);
  const ifd0Count = 7, exifCount = 1, gpsCount = 4;
  const ifd0Off = 8;
  const exifOff = ifd0Off + 2 + 12 * ifd0Count + 4;
  const gpsOff = exifOff + 2 + 12 * exifCount + 4;
  let dataOff = gpsOff + 2 + 12 * gpsCount + 4;
  const blobs = [];
  const add = (buf) => { const off = dataOff; blobs.push(buf); dataOff += buf.length; return w32(off); };
  const make = add(Buffer.from("VeritasCam\0"));
  const model = add(Buffer.from("TestPhone 9\0"));
  const soft = add(Buffer.from("TestSoft 1.0\0"));
  const date = add(Buffer.from("2026:12:25 10:00:00\0"));
  const dto = add(Buffer.from("2026:12:24 09:30:00\0"));
  const rat = (...n) => Buffer.concat(n.map(w32));
  const lat = add(rat(25, 1, 16, 1, 0, 1));
  const lon = add(rat(57, 1, 38, 1, 0, 1));
  const ifd0 = ifd([
    [0x010f, 2, 11, make], [0x0110, 2, 12, model], [0x0112, 3, 1, Buffer.concat([w16(6), Buffer.alloc(2)])],
    [0x0131, 2, 13, soft], [0x0132, 2, 20, date], [0x8769, 4, 1, w32(exifOff)], [0x8825, 4, 1, w32(gpsOff)],
  ]);
  const exif = ifd([[0x9003, 2, 20, dto]]);
  const gps = ifd([[0x0001, 2, 2, Buffer.from("S\0\0\0")], [0x0002, 5, 3, lat], [0x0003, 2, 2, Buffer.from("W\0\0\0")], [0x0004, 5, 3, lon]]);
  return Buffer.concat([Buffer.from(little ? "II" : "MM"), w16(42), w32(8), ifd0, exif, gps, ...blobs]);
}

const seg = (marker, payload) => Buffer.concat([Buffer.from([0xff, marker]), Buffer.from([(payload.length + 2) >> 8, (payload.length + 2) & 0xff]), payload]);

// A tiny but structurally valid JPEG skeleton: SOI, APP0 JFIF, DQT, SOF0, DHT, SOS, scan, EOI.
function baseJpeg() {
  return Buffer.concat([
    Buffer.from([0xff, 0xd8]),
    seg(0xe0, Buffer.from("JFIF\0\x01\x02\0\0\x01\0\x01\0\0", "latin1")),
    seg(0xdb, Buffer.concat([Buffer.from([0]), Buffer.alloc(64, 1)])),
    seg(0xc0, Buffer.from([8, 0, 1, 0, 1, 1, 1, 0x11, 0])),
    seg(0xc4, Buffer.concat([Buffer.from([0]), Buffer.alloc(16, 0), Buffer.from([0])])),
    Buffer.from([0xff, 0xda, 0, 8, 1, 1, 0, 0, 0x3f, 0]),
    Buffer.from([0x3f, 0xff, 0x00, 0x12]), // entropy data with a stuffed FF00
    Buffer.from([0xff, 0xd9]),
  ]);
}

function jpegWithMetadata(opts) {
  const b = baseJpeg();
  const meta = Buffer.concat([
    seg(0xe1, Buffer.concat([Buffer.from("Exif\0\0", "latin1"), tiffExif(opts)])),
    seg(0xe1, Buffer.from("http://ns.adobe.com/xap/1.0/\0<x:xmpmeta><photoshop:DateCreated>2026</photoshop:DateCreated></x:xmpmeta>", "latin1")),
    seg(0xfe, Buffer.from("secret comment")),
    seg(0xed, Buffer.from("Photoshop 3.0\0", "latin1")),
    seg(0xe2, Buffer.from("ICC_PROFILE\0\x01\x01profile-data", "latin1")),
  ]);
  return Buffer.concat([b.subarray(0, 2), meta, b.subarray(2)]);
}

const pngChunk = (type, data) => {
  const t = Buffer.from(type, "latin1");
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(Buffer.concat([t, data])) >>> 0);
  return Buffer.concat([len, t, data, crc]);
};

function basePng() {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(1, 0); ihdr.writeUInt32BE(1, 4); ihdr[8] = 8; ihdr[9] = 2;
  const idat = deflateSync(Buffer.from([0, 255, 0, 0]));
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), pngChunk("IHDR", ihdr), pngChunk("IDAT", idat), pngChunk("IEND", Buffer.alloc(0))]);
}

function pngWithMetadata() {
  const b = basePng();
  const ihdrEnd = 8 + 12 + 13;
  return Buffer.concat([
    b.subarray(0, ihdrEnd),
    pngChunk("eXIf", tiffExif()),
    pngChunk("tEXt", Buffer.from("Comment\0hello there", "latin1")),
    pngChunk("iTXt", Buffer.from("XML:com.adobe.xmp\0\0\0\0\0<x:xmpmeta GPSLatitude=\"1\"/>", "latin1")),
    pngChunk("tIME", Buffer.from([0x07, 0xea, 12, 25, 10, 0, 0])),
    b.subarray(ihdrEnd),
  ]);
}

function webpChunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32LE(data.length);
  return Buffer.concat([Buffer.from(type, "latin1"), len, data, data.length & 1 ? Buffer.from([0]) : Buffer.alloc(0)]);
}

function webpWithMetadata({ metadata = true } = {}) {
  const vp8l = Buffer.concat([Buffer.from([0x2f]), Buffer.from([0, 0, 0, 0]), Buffer.from([1, 2, 3])]);
  const vp8x = Buffer.alloc(10);
  if (metadata) vp8x[0] |= 0x0c;
  const body = Buffer.concat([
    webpChunk("VP8X", vp8x), webpChunk("VP8L", vp8l),
    ...(metadata ? [webpChunk("EXIF", tiffExif()), webpChunk("XMP ", Buffer.from("<x:xmpmeta/>"))] : []),
  ]);
  const payload = Buffer.concat([Buffer.from("WEBP"), body]);
  const size = Buffer.alloc(4); size.writeUInt32LE(payload.length);
  return Buffer.concat([Buffer.from("RIFF"), size, payload]);
}

const kinds = (res) => new Set(res.found.map((f) => f.kind));
const has = (buf, text) => Buffer.from(buf).includes(Buffer.from(text, "latin1"));

test("detects JPEG, PNG, WebP, HEIC and unknown files", () => {
  assert.equal(detectFormat(baseJpeg()), "jpeg");
  assert.equal(detectFormat(basePng()), "png");
  assert.equal(detectFormat(webpWithMetadata()), "webp");
  assert.equal(detectFormat(Buffer.from("\0\0\0\x18ftypheic\0\0\0\0", "latin1")), "heic");
  assert.equal(detectFormat(Buffer.from("hello")), "unknown");
});

for (const little of [true, false]) {
  test("JPEG (" + (little ? "little" : "big") + "-endian EXIF): finds GPS, camera, dates, software and removes metadata segments", () => {
    const input = jpegWithMetadata({ little });
    const res = scrubImage(new Uint8Array(input));
    assert.equal(res.format, "jpeg");
    const k = kinds(res);
    for (const kind of ["gps", "camera", "date", "software", "comment", "iptc", "xmp"]) assert.ok(k.has(kind), "found " + kind);
    assert.ok(res.found.some((f) => f.label === "Camera maker" && f.value === "VeritasCam"));
    assert.equal(res.orientation, 6);
    for (const text of ["VeritasCam", "TestPhone 9", "TestSoft", "2026:12:24", "secret comment", "Photoshop 3.0", "xmpmeta"]) assert.equal(has(res.output, text), false, text + " removed");
    assert.ok(has(res.output, "ICC_PROFILE"), "ICC color profile kept");
    assert.ok(has(res.output, "JFIF"));
    // Image data after SOS is unchanged.
    const sos = Buffer.from(input).indexOf(Buffer.from([0xff, 0xda]));
    assert.ok(Buffer.from(res.output).subarray(-8).equals(input.subarray(-8)));
    assert.ok(sos > 0);
    assert.ok(res.outputBytes < res.originalBytes);
  });
}

test("JPEG without metadata is returned byte-identical", () => {
  const b = baseJpeg();
  const res = scrubImage(new Uint8Array(b));
  assert.ok(Buffer.from(res.output).equals(b));
  assert.deepEqual(res.removed, []);
  assert.equal(res.found.length, 0);
});

test("PNG: removes eXIf, text and tIME chunks and keeps image chunks", () => {
  const input = pngWithMetadata();
  const res = scrubImage(new Uint8Array(input));
  assert.equal(res.format, "png");
  const k = kinds(res);
  for (const kind of ["gps", "camera", "comment", "date", "xmp"]) assert.ok(k.has(kind), "found " + kind);
  for (const text of ["VeritasCam", "hello there", "eXIf", "tEXt", "iTXt", "tIME"]) assert.equal(has(res.output, text), false, text + " removed");
  assert.ok(Buffer.from(res.output).equals(basePng()), "clean PNG equals the PNG without metadata chunks");
});

test("WebP: removes EXIF and XMP chunks, clears VP8X flags and fixes the RIFF size", () => {
  const res = scrubImage(new Uint8Array(webpWithMetadata()));
  assert.equal(res.format, "webp");
  assert.ok(kinds(res).has("gps"));
  assert.equal(has(res.output, "EXIF"), false);
  assert.equal(has(res.output, "XMP "), false);
  assert.equal(has(res.output, "VeritasCam"), false);
  const out = Buffer.from(res.output);
  assert.equal(out.readUInt32LE(4), out.length - 8);
  assert.equal(out[20] & 0x0c, 0, "VP8X EXIF/XMP flags cleared");
  assert.ok(out.equals(webpWithMetadata({ metadata: false })));
});

test("scrubbing twice changes nothing more", () => {
  for (const f of [jpegWithMetadata(), pngWithMetadata(), webpWithMetadata()]) {
    const once = scrubImage(new Uint8Array(f)).output;
    const twice = scrubImage(once).output;
    assert.ok(Buffer.from(twice).equals(Buffer.from(once)));
  }
});

test("unsupported and damaged files fail with internal codes only", () => {
  assert.throws(() => scrubImage(new Uint8Array(Buffer.from("GIF89a...."))), (e) => e.message === "unsupported");
  assert.throws(() => scrubImage(new Uint8Array(Buffer.from([0xff, 0xd8, 0xff, 0xe1, 0x7f, 0xff]))), (e) => e.message === "jpeg-structure");
  assert.throws(() => scrubImage(new Uint8Array(basePng().subarray(0, 20))), (e) => e.message === "png-structure");
});

test("clean file names keep the base name and format extension", () => {
  assert.equal(cleanFileName("IMG_0001.JPG", "jpeg"), "IMG_0001-clean.jpg");
  assert.equal(cleanFileName("a/b.png", "png"), "a-b-clean.png");
  assert.equal(cleanFileName("", "webp"), "photo-clean.webp");
});
