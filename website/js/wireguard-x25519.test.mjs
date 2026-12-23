import assert from "node:assert/strict";
import test from "node:test";
import {
  x25519,
  clampScalar,
  publicKeyFromPrivate,
  generateWireGuardKeyPair,
  toBase64,
  fromBase64,
  randomRouterDeviceId,
} from "../account/js/wireguard-x25519.js";

const hex = (s) => Uint8Array.from(s.match(/../g).map((x) => parseInt(x, 16)));
const h = (b) => Buffer.from(b).toString("hex");

test("RFC 7748 section 5.2: X25519 test vectors", () => {
  assert.equal(
    h(x25519(hex("a546e36bf0527c9d3b16154b82465edd62144c0ac1fc5a18506a2244ba449ac4"), hex("e6db6867583030db3594c1a424b15f7c726624ec26b3353b10a903a6d0ab1c4c"))),
    "c3da55379de9c6908e94ea4df28d084f32eccf03491c71f754b4075577a28552",
  );
  assert.equal(
    h(x25519(hex("4b66e9d4d1b4673c5ad22691957d6af5c11b6421e0ea01d42ca4169e7918ba0d"), hex("e5210f12786811d3f4b7959d0538ae2c31dbe7106fc03c3efc4cd549c715a493"))),
    "95cbde9476e8907d7aade45cb4b873f88b595a68799fa152e6f8f7647aac7957",
  );
});

test("RFC 7748 section 5.2: 1 and 1000 iterations", () => {
  let k = new Uint8Array(32);
  k[0] = 9;
  let u = k.slice();
  const step = () => {
    const r = x25519(k, u);
    u = k;
    k = r;
  };
  step();
  assert.equal(h(k), "422c8e7a6227d7bca1350b3e2bb7279f7897b87bb6854b783c60e80311ae3079");
  for (let i = 1; i < 1000; i++) step();
  assert.equal(h(k), "684cf59ba83309552800ef566f2f4d3c1c3887c49360e3875f2eb94d99532c51");
});

test("RFC 7748 section 6.1: Diffie-Hellman public keys and shared secret", () => {
  const alicePriv = hex("77076d0a7318a57d3c16c17251b26645df4c2f87ebc0992ab177fba51db92c2a");
  const bobPriv = hex("5dab087e624a8a4b79e17f8b83800ee66f3bb1292618b6fd1c2f8b27ff88e0eb");
  const alicePub = publicKeyFromPrivate(alicePriv);
  const bobPub = publicKeyFromPrivate(bobPriv);
  assert.equal(h(alicePub), "8520f0098930a754748b7ddcb43ef75a0dbf3a0d26381af4eba4a98eaa9b4e6a");
  assert.equal(h(bobPub), "de9edb7d7b7dc1b4d35b61c2ece435373f8343c85b78674dadfc7e146f882b4f");
  assert.equal(h(x25519(alicePriv, bobPub)), "4a5d9d5ba4ce2de1728e3bf480350f25e07e21c947d19e3376f09b3c1e161742");
  assert.equal(h(x25519(bobPriv, alicePub)), "4a5d9d5ba4ce2de1728e3bf480350f25e07e21c947d19e3376f09b3c1e161742");
});

test("clamping follows RFC 7748 and does not mutate the input", () => {
  const input = new Uint8Array(32).fill(0xff);
  const k = clampScalar(input);
  assert.equal(k[0], 248);
  assert.equal(k[31], 127);
  assert.equal(input[0], 0xff);
  assert.throws(() => clampScalar(new Uint8Array(31)));
  assert.throws(() => x25519(new Uint8Array(32), new Uint8Array(16)));
});

test("fallback public keys match Node crypto X25519 (independent implementation)", async () => {
  const { generateKeyPairSync, createPublicKey, createPrivateKey, diffieHellman } = await import("node:crypto");
  for (let i = 0; i < 8; i++) {
    const priv = new Uint8Array(32);
    globalThis.crypto.getRandomValues(priv);
    // Node clamps the scalar itself, as WireGuard does.
    const pkcs8 = Buffer.concat([Buffer.from("302e020100300506032b656e04220420", "hex"), Buffer.from(priv)]);
    const key = createPrivateKey({ key: pkcs8, format: "der", type: "pkcs8" });
    const spki = createPublicKey(key).export({ format: "der", type: "spki" });
    assert.equal(h(publicKeyFromPrivate(priv)), spki.subarray(spki.length - 32).toString("hex"));
    // Shared secret with a random Node peer equals X25519(priv, peerPub).
    const peer = generateKeyPairSync("x25519");
    const peerSpki = peer.publicKey.export({ format: "der", type: "spki" });
    const shared = diffieHellman({ privateKey: key, publicKey: peer.publicKey });
    assert.equal(h(x25519(priv, new Uint8Array(peerSpki.subarray(peerSpki.length - 32)))), shared.toString("hex"));
  }
});

test("generateWireGuardKeyPair uses Web Crypto and its keys are consistent", async () => {
  const kp = await generateWireGuardKeyPair();
  assert.equal(kp.method, "webcrypto");
  assert.match(kp.privateKey, /^[A-Za-z0-9+/]{43}=$/);
  assert.match(kp.publicKey, /^[A-Za-z0-9+/]{43}=$/);
  assert.equal(toBase64(publicKeyFromPrivate(fromBase64(kp.privateKey))), kp.publicKey);
});

test("generateWireGuardKeyPair falls back to pure JS without Web Crypto X25519", async () => {
  const noSubtle = { getRandomValues: (a) => globalThis.crypto.getRandomValues(a) };
  const kp = await generateWireGuardKeyPair({ crypto: noSubtle });
  assert.equal(kp.method, "js");
  assert.equal(toBase64(publicKeyFromPrivate(fromBase64(kp.privateKey))), kp.publicKey);

  const brokenSubtle = { ...noSubtle, subtle: { generateKey: async () => { throw new Error("X25519 not supported"); } } };
  const kp2 = await generateWireGuardKeyPair({ crypto: brokenSubtle });
  assert.equal(kp2.method, "js");

  const forced = await generateWireGuardKeyPair({ forceFallback: true });
  assert.equal(forced.method, "js");
});

test("generated keys are random and need a secure random source", async () => {
  const seen = new Set();
  for (let i = 0; i < 20; i++) seen.add((await generateWireGuardKeyPair({ forceFallback: true })).privateKey);
  assert.equal(seen.size, 20);
  await assert.rejects(() => generateWireGuardKeyPair({ crypto: {} }));
});

test("base64 helpers round-trip 32 bytes", () => {
  const b = new Uint8Array(32).map((_, i) => (i * 37) & 0xff);
  assert.deepEqual(fromBase64(toBase64(b)), b);
});

test("router device ids are unique and prefixed", () => {
  const ids = new Set(Array.from({ length: 50 }, () => randomRouterDeviceId()));
  assert.equal(ids.size, 50);
  for (const id of ids) assert.match(id, /^router-[0-9a-f]{32}$/);
});
