// WireGuard .conf builder and API response checks for the /account/ router
// config generator. Pure ES module, no dependencies.
//
// The format matches the Android app (WireGuardSession.buildConfig) and the
// Linux CLI (clients/cli/cmd/main.go):
//   [Interface] PrivateKey, Address, DNS, MTU = 1280
//   [Peer] PublicKey, PresharedKey (when issued), Endpoint, AllowedIPs, PersistentKeepalive = 25

import { fromBase64 } from './wireguard-x25519.js';

export const DEFAULT_MTU = 1280;
export const ETHERNET_MTU = 1420;
export const ALLOWED_MTUS = Object.freeze([DEFAULT_MTU, ETHERNET_MTU]);
export const DEFAULT_ALLOWED_IPS = Object.freeze(['0.0.0.0/0', '::/0']);
export const DEFAULT_KEEPALIVE = 25;
export const MAX_DEVICES = 5;
export const ROUTER_PLATFORM = 'Router';

/** A plain failure the UI maps to a translated sentence. Never shown raw. */
export class RouterConfigError extends Error {
  constructor(kind) {
    super(kind);
    this.name = 'RouterConfigError';
    this.kind = kind;
  }
}

export function isWireGuardKey(value) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9+/]{43}=$/.test(value)) return false;
  try {
    return fromBase64(value).length === 32;
  } catch {
    return false;
  }
}

function isIPv4(value) {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(value);
  return Boolean(m) && m.slice(1).every((o) => Number(o) <= 255 && String(Number(o)) === o);
}

function isIPv6(value) {
  if (!/^[0-9A-Fa-f:.]+$/.test(value) || !value.includes(':')) return false;
  try {
    // URL parsing validates IPv6 literals.
    return new URL('http://[' + value + ']/').hostname.length > 2;
  } catch {
    return false;
  }
}

function isIpOrCidr(value, { allowV6 = true } = {}) {
  const [addr, prefix, ...rest] = String(value).split('/');
  if (rest.length) return false;
  const v4 = isIPv4(addr);
  const v6 = allowV6 && isIPv6(addr);
  if (!v4 && !v6) return false;
  if (prefix === undefined) return true;
  if (!/^\d{1,3}$/.test(prefix)) return false;
  return Number(prefix) <= (v4 ? 32 : 128);
}

function isEndpoint(value) {
  const s = String(value || '');
  if (/[\s\r\n#]/.test(s)) return false;
  let m = /^\[([0-9A-Fa-f:.]+)\]:(\d{1,5})$/.exec(s);
  if (m) return isIPv6(m[1]) && Number(m[2]) > 0 && Number(m[2]) <= 65535;
  m = /^([A-Za-z0-9.-]+):(\d{1,5})$/.exec(s);
  if (!m) return false;
  const host = m[1];
  const port = Number(m[2]);
  if (!(port > 0 && port <= 65535)) return false;
  if (/^[\d.]+$/.test(host)) return isIPv4(host);
  return /^[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?(\.[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?)*$/.test(host);
}

/** Normalize an interface address: add /32 to a bare IPv4 address. */
export function normalizeAddress(value) {
  const s = String(value || '').trim();
  if (!s) return '';
  if (isIPv4(s)) return s + '/32';
  return s;
}

/**
 * Validate and normalize the POST /api/v1/wg/peers response.
 * Throws RouterConfigError('bad_response') when a required field is missing or malformed.
 */
export function normalizePeerResponse(resp) {
  const r = resp && typeof resp === 'object' ? resp : {};
  const serverPublicKey = String(r.server_public_key || '').trim();
  const endpoint = String(r.server_endpoint || r.server_endpoint_wan || '').trim();
  const address = normalizeAddress(r.assigned_ip || r.address);
  const dns = String(r.dns_server || '').trim();
  const psk = String(r.preshared_key || '').trim();
  let allowed = Array.isArray(r.client_allowed_ips) ? r.client_allowed_ips : [];
  allowed = allowed.map((x) => String(x).trim()).filter(Boolean);
  if (!allowed.length) allowed = [...DEFAULT_ALLOWED_IPS];
  const keepalive = Number(r.persistent_keepalive) > 0 ? Math.trunc(Number(r.persistent_keepalive)) : DEFAULT_KEEPALIVE;
  if (!isWireGuardKey(serverPublicKey)) throw new RouterConfigError('bad_response');
  if (!isEndpoint(endpoint)) throw new RouterConfigError('bad_response');
  if (!address || !address.split(',').map((a) => a.trim()).every((a) => isIpOrCidr(a))) throw new RouterConfigError('bad_response');
  // Same rule as the apps: never fall back to public DNS when the server sent no DNS gateway.
  if (!dns || !dns.split(',').map((d) => d.trim()).every((d) => isIPv4(d) || isIPv6(d))) throw new RouterConfigError('bad_response');
  if (psk && !isWireGuardKey(psk)) throw new RouterConfigError('bad_response');
  if (!allowed.every((a) => isIpOrCidr(a))) throw new RouterConfigError('bad_response');
  if (keepalive > 65535) throw new RouterConfigError('bad_response');
  return {
    peerId: String(r.peer_id || r.id || ''),
    serverId: String(r.server_id || ''),
    serverHostname: String(r.server_hostname || ''),
    serverPublicKey,
    endpoint,
    address,
    dns,
    presharedKey: psk,
    allowedIps: allowed,
    keepalive,
    persistent: r.persistent === true,
    stealthAvailable: r.stealth_available === true,
  };
}

/** Build the WireGuard configuration text. */
export function buildWireGuardConfig({ privateKey, peer, mtu = DEFAULT_MTU, name = '' }) {
  if (!isWireGuardKey(privateKey)) throw new RouterConfigError('keygen_failed');
  const mtuValue = ALLOWED_MTUS.includes(Number(mtu)) ? Number(mtu) : DEFAULT_MTU;
  const lines = [];
  const safeName = String(name || '').replace(/[\r\n]+/g, ' ').trim();
  if (safeName) lines.push('# VeritasVPN: ' + safeName);
  lines.push('[Interface]');
  lines.push('PrivateKey = ' + privateKey);
  lines.push('Address = ' + peer.address);
  lines.push('DNS = ' + peer.dns);
  lines.push('MTU = ' + mtuValue);
  lines.push('');
  lines.push('[Peer]');
  lines.push('PublicKey = ' + peer.serverPublicKey);
  if (peer.presharedKey) lines.push('PresharedKey = ' + peer.presharedKey);
  lines.push('Endpoint = ' + peer.endpoint);
  lines.push('AllowedIPs = ' + peer.allowedIps.join(', '));
  lines.push('PersistentKeepalive = ' + peer.keepalive);
  return lines.join('\n') + '\n';
}

/** Safe download file name: veritas-<name>.conf (WireGuard uses the file name as the tunnel name). */
export function configFileName(name) {
  const slug = String(name || '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 15)
    .replace(/-+$/g, '');
  return (slug ? 'veritas-' + slug : 'veritas-router') + '.conf';
}

/** Clean a device name the way wg-manager stores it (max 80 characters). */
export function cleanDeviceName(name) {
  return Array.from(String(name || '').replace(/[\u0000-\u001f\u007f-\u009f]/g, '').trim()).slice(0, 80).join('');
}

/**
 * Map a failed request to a plain error kind. status 0 means the network failed.
 * code is the machine code from the JSON body, when present.
 */
export function classifyApiFailure({ status = 0, code = '', network = false } = {}) {
  if (network) return 'network';
  if (status === 401) return 'session_expired';
  if (status === 409 || code === 'persistent_peer_conflict') return 'conflict';
  if (code === 'plan_device_limit' || code === 'plan_device_limit_free') return 'device_limit';
  if (code === 'subscription_required') return 'subscription_required';
  if (code === 'plan_region_denied' || status === 404) return 'server_unavailable';
  if (status === 429) return 'rate_limited';
  if (status === 400 && /region/i.test(String(code))) return 'server_unavailable';
  if (status >= 500) return 'server_unavailable';
  return 'generic';
}

/** Copy key for an error kind, in the account copy tables. */
export function errorCopyKey(kind) {
  const known = ['network', 'session_expired', 'conflict', 'device_limit', 'subscription_required', 'server_unavailable', 'rate_limited', 'bad_response', 'keygen_failed', 'name_required', 'servers_failed', 'generic'];
  return 'router_err_' + (known.includes(kind) ? kind : 'generic');
}

/** Server choices for the location picker, grouped by region (the API selects by region). */
export function serverChoices(servers) {
  const list = Array.isArray(servers) ? servers : [];
  const seen = new Set();
  const out = [];
  for (const s of list) {
    if (!s || typeof s !== 'object') continue;
    if (s.status && String(s.status).toLowerCase() !== 'online') continue;
    const region = String(s.region || '').trim();
    if (!region || seen.has(region)) continue;
    seen.add(region);
    const place = [s.city, s.country].map((x) => String(x || '').trim()).filter(Boolean).join(', ');
    out.push({ region, label: place || String(s.hostname || region) });
  }
  return out;
}

/** Body for POST /api/v1/wg/peers for a router / manual config. Never includes the private key. */
export function createRouterPeerBody({ publicKey, deviceName, deviceId, region = '', shield = null }) {
  if (!isWireGuardKey(publicKey)) throw new RouterConfigError('keygen_failed');
  const body = {
    public_key: publicKey,
    device_id: String(deviceId || ''),
    device_name: cleanDeviceName(deviceName),
    device_platform: ROUTER_PLATFORM,
    persistent: true,
  };
  if (region) body.region = String(region);
  if (shield) {
    body.shield = {
      block_malicious: Boolean(shield.block_malicious),
      block_ads: Boolean(shield.block_ads),
      block_adult: Boolean(shield.block_adult),
      block_trackers: Boolean(shield.block_trackers),
    };
  }
  return body;
}
