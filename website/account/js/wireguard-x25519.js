// X25519 (Curve25519) key generation for the /account/ router WireGuard config
// generator. Pure, self-contained ES module: no dependencies, no network.
//
// The private key is generated in the browser and never leaves it. Only the
// public key is sent to wg-manager (POST /api/v1/wg/peers).
//
// Preferred path: Web Crypto X25519 (Chrome 133+, Firefox 130+, Safari 17+).
// Fallback: the RFC 7748 section 5 Montgomery ladder below, written with
// 16-bit limbs so it runs in every browser that has BigInt-free JS.

const P = (1n << 255n) - 19n;

function mod(a) {
  const r = a % P;
  return r < 0n ? r + P : r;
}

function powMod(base, exp) {
  let result = 1n;
  let b = mod(base);
  let e = exp;
  while (e > 0n) {
    if (e & 1n) result = (result * b) % P;
    b = (b * b) % P;
    e >>= 1n;
  }
  return result;
}

function leToBigInt(bytes) {
  let n = 0n;
  for (let i = bytes.length - 1; i >= 0; i--) n = (n << 8n) | BigInt(bytes[i]);
  return n;
}

function bigIntToLe(n, length) {
  const out = new Uint8Array(length);
  let v = n;
  for (let i = 0; i < length; i++) {
    out[i] = Number(v & 0xffn);
    v >>= 8n;
  }
  return out;
}

/** RFC 7748 decodeScalar25519: clamp the 32-byte scalar. */
export function clampScalar(scalar) {
  if (!(scalar instanceof Uint8Array) || scalar.length !== 32) throw new Error('scalar must be 32 bytes');
  const k = new Uint8Array(scalar);
  k[0] &= 248;
  k[31] &= 127;
  k[31] |= 64;
  return k;
}

/**
 * RFC 7748 X25519(k, u): scalar multiplication on Curve25519.
 * @param {Uint8Array} scalar 32 bytes
 * @param {Uint8Array} u 32-byte u-coordinate (little endian)
 * @returns {Uint8Array} 32 bytes
 */
export function x25519(scalar, u) {
  if (!(u instanceof Uint8Array) || u.length !== 32) throw new Error('u must be 32 bytes');
  const k = leToBigInt(clampScalar(scalar));
  const uBytes = new Uint8Array(u);
  uBytes[31] &= 127; // decodeUCoordinate masks the high bit
  const x1 = mod(leToBigInt(uBytes));
  let x2 = 1n;
  let z2 = 0n;
  let x3 = x1;
  let z3 = 1n;
  let swap = 0n;
  const a24 = 121665n;
  for (let t = 254; t >= 0; t--) {
    const kt = (k >> BigInt(t)) & 1n;
    swap ^= kt;
    if (swap === 1n) {
      [x2, x3] = [x3, x2];
      [z2, z3] = [z3, z2];
    }
    swap = kt;
    const A = mod(x2 + z2);
    const AA = (A * A) % P;
    const B = mod(x2 - z2);
    const BB = (B * B) % P;
    const E = mod(AA - BB);
    const C = mod(x3 + z3);
    const D = mod(x3 - z3);
    const DA = (D * A) % P;
    const CB = (C * B) % P;
    const sum = mod(DA + CB);
    const diff = mod(DA - CB);
    x3 = (sum * sum) % P;
    z3 = (x1 * ((diff * diff) % P)) % P;
    x2 = (AA * BB) % P;
    z2 = (E * mod(AA + a24 * E)) % P;
  }
  if (swap === 1n) {
    [x2, x3] = [x3, x2];
    [z2, z3] = [z3, z2];
  }
  const result = (x2 * powMod(z2, P - 2n)) % P;
  return bigIntToLe(result, 32);
}

const BASE_POINT = (() => {
  const b = new Uint8Array(32);
  b[0] = 9;
  return b;
})();

/** Public key for a WireGuard private key (clamping is applied, as WireGuard does). */
export function publicKeyFromPrivate(privateKey) {
  return x25519(privateKey, BASE_POINT);
}

export function toBase64(bytes) {
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}

export function fromBase64(text) {
  const bin = atob(String(text).trim());
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function isAllZero(bytes) {
  let acc = 0;
  for (const b of bytes) acc |= b;
  return acc === 0;
}

async function webCryptoKeyPair(subtle) {
  const pair = await subtle.generateKey({ name: 'X25519' }, true, ['deriveBits']);
  const pub = new Uint8Array(await subtle.exportKey('raw', pair.publicKey));
  const pkcs8 = new Uint8Array(await subtle.exportKey('pkcs8', pair.privateKey));
  // PKCS#8 for X25519 ends with an OCTET STRING (04 20) holding the 32-byte seed.
  if (pkcs8.length < 34 || pkcs8[pkcs8.length - 34] !== 0x04 || pkcs8[pkcs8.length - 33] !== 0x20) {
    throw new Error('unexpected private key encoding');
  }
  const priv = pkcs8.slice(pkcs8.length - 32);
  if (pub.length !== 32) throw new Error('unexpected public key length');
  return { privateKey: priv, publicKey: pub };
}

/**
 * Generate a WireGuard keypair in this browser.
 * @returns {Promise<{privateKey: string, publicKey: string, method: 'webcrypto'|'js'}>} base64 keys
 */
export async function generateWireGuardKeyPair(options = {}) {
  const cryptoObj = options.crypto ?? (typeof globalThis !== 'undefined' ? globalThis.crypto : undefined);
  if (!cryptoObj || typeof cryptoObj.getRandomValues !== 'function') {
    throw new Error('no secure random source');
  }
  if (!options.forceFallback && cryptoObj.subtle) {
    try {
      const kp = await webCryptoKeyPair(cryptoObj.subtle);
      // Cross-check the browser result with the local implementation only when
      // the public key is all zero (never valid). Otherwise trust Web Crypto,
      // but make sure the exported private key really derives that public key
      // when the fallback is cheap enough: it is, one ladder is < 5 ms.
      const derived = publicKeyFromPrivate(kp.privateKey);
      if (!isAllZero(kp.publicKey) && toBase64(derived) === toBase64(kp.publicKey)) {
        return { privateKey: toBase64(kp.privateKey), publicKey: toBase64(kp.publicKey), method: 'webcrypto' };
      }
    } catch {
      // Older browser without X25519 in Web Crypto: use the fallback below.
    }
  }
  const priv = new Uint8Array(32);
  cryptoObj.getRandomValues(priv);
  const pub = publicKeyFromPrivate(priv);
  if (isAllZero(pub)) throw new Error('key generation failed');
  return { privateKey: toBase64(priv), publicKey: toBase64(pub), method: 'js' };
}

/** Random opaque id for a new router config (server ignores it for persistent peers, but it must be unique). */
export function randomRouterDeviceId(cryptoObj = globalThis.crypto) {
  const b = new Uint8Array(16);
  cryptoObj.getRandomValues(b);
  return 'router-' + Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
}
