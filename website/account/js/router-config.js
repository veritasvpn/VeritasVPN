// "Add router or other device" flow on /account/ #/devices (EN + ES).
// Generates a WireGuard keypair in this browser, registers only the public key
// as a persistent peer, and builds the .conf file and QR code locally.
// The private key lives only in this module's memory until the result is closed
// or the user leaves the Devices page. It is never sent, stored or logged.

import { generateWireGuardKeyPair, randomRouterDeviceId } from './wireguard-x25519.js';
import { encodeQr, qrSvg } from './wireguard-qr.js';
import {
  RouterConfigError,
  MAX_DEVICES,
  DEFAULT_MTU,
  ETHERNET_MTU,
  normalizePeerResponse,
  buildWireGuardConfig,
  configFileName,
  cleanDeviceName,
  classifyApiFailure,
  errorCopyKey,
  serverChoices,
  createRouterPeerBody,
} from './wireguard-config.js';

const API = 'https://api.veritasvpn.cloud/api/v1/wg';

const DEFAULT_SHIELD = Object.freeze({ block_malicious: true, block_ads: false, block_adult: false, block_trackers: true });
const SHIELD_KEYS = Object.freeze(['block_malicious', 'block_ads', 'block_adult', 'block_trackers']);

export function createRouterConfigController({ t, escapeHtml, apiFetch, fetchPeers, isPremium, onPeersChanged, rerender }) {
  const state = {
    open: false,
    busy: false,
    errorKind: '',
    name: '',
    region: '',
    mtu: DEFAULT_MTU,
    shieldCustom: false,
    shield: { ...DEFAULT_SHIELD },
    servers: null, // null = not loaded, [] = none
    serversFailed: false,
  };
  // Holds the one-time result: { config, fileName, name, peerId, qrMarkup }.
  let result = null;
  let downloadUrl = '';
  let statusText = '';

  function clearResult() {
    if (downloadUrl) {
      try { URL.revokeObjectURL(downloadUrl); } catch { /* ignore */ }
    }
    downloadUrl = '';
    result = null;
    statusText = '';
  }

  function reset() {
    clearResult();
    state.open = false;
    state.busy = false;
    state.errorKind = '';
    state.name = '';
    state.region = '';
    state.mtu = DEFAULT_MTU;
    state.shieldCustom = false;
    state.shield = { ...DEFAULT_SHIELD };
  }

  async function readJson(response) {
    try {
      return await response.json();
    } catch {
      return {};
    }
  }

  async function loadServers() {
    try {
      const response = await apiFetch(API + '/servers');
      const payload = await readJson(response);
      if (!response.ok) throw new Error('servers');
      state.servers = serverChoices(payload.servers);
      state.serversFailed = false;
    } catch {
      state.servers = [];
      state.serversFailed = true;
    }
  }

  function usageText(peers) {
    const used = Array.isArray(peers) ? peers.length : 0;
    return t('router_usage', { used: Math.min(used, MAX_DEVICES), max: MAX_DEVICES });
  }

  function renderServerOptions() {
    const choices = state.servers || [];
    const opts = ['<option value=""' + (state.region ? '' : ' selected') + '>' + escapeHtml(t('router_server_auto')) + '</option>'];
    for (const c of choices) {
      opts.push('<option value="' + escapeHtml(c.region) + '"' + (state.region === c.region ? ' selected' : '') + '>' + escapeHtml(c.label) + '</option>');
    }
    return opts.join('');
  }

  function renderShield() {
    const boxes = SHIELD_KEYS.map((key) => '<label class="router-check"><input type="checkbox" data-router-shield="' + key + '"'
      + (state.shield[key] ? ' checked' : '') + (state.shieldCustom ? '' : ' disabled') + '> <span>' + escapeHtml(t('router_shield_' + key)) + '</span></label>').join('');
    return '<fieldset class="router-fieldset"><legend>' + escapeHtml(t('router_shield_legend')) + '</legend>'
      + '<label class="router-check"><input type="checkbox" id="routerShieldCustom" data-router-field="shieldCustom"' + (state.shieldCustom ? ' checked' : '') + '> <span>' + escapeHtml(t('router_shield_custom')) + '</span></label>'
      + '<div class="router-checks">' + boxes + '</div>'
      + '<p class="plan-card-meta">' + escapeHtml(t('router_shield_hint')) + '</p></fieldset>';
  }

  function renderForm(peers) {
    const premium = isPremium();
    const full = Array.isArray(peers) && peers.length >= MAX_DEVICES;
    const error = state.errorKind ? '<p class="router-error" role="alert">' + escapeHtml(t(errorCopyKey(state.errorKind))) + '</p>' : '';
    let blocked = '';
    if (!premium) blocked = '<p class="router-note" role="note">' + escapeHtml(t('router_err_subscription_required')) + '</p>';
    else if (full) blocked = '<p class="router-note" role="note">' + escapeHtml(t('router_err_device_limit')) + '</p>';
    const disabled = state.busy || !premium || full;
    return '<div class="account-card router-panel" id="routerPanel">'
      + '<h2 id="routerFormTitle">' + escapeHtml(t('router_form_title')) + '</h2>'
      + '<p>' + escapeHtml(t('router_form_intro')) + '</p>'
      + '<p class="plan-card-meta" data-router-usage>' + escapeHtml(usageText(peers)) + '</p>'
      + blocked + error
      + '<form id="routerConfigForm" class="router-form" aria-labelledby="routerFormTitle" novalidate>'
      + '<div class="router-field"><label for="routerName">' + escapeHtml(t('router_name_label')) + '</label>'
      + '<input type="text" id="routerName" name="routerName" maxlength="80" autocomplete="off" required value="' + escapeHtml(state.name) + '" placeholder="' + escapeHtml(t('router_name_placeholder')) + '" aria-describedby="routerNameHint">'
      + '<p class="plan-card-meta" id="routerNameHint">' + escapeHtml(t('router_name_hint')) + '</p></div>'
      + '<div class="router-field"><label for="routerServer">' + escapeHtml(t('router_server_label')) + '</label>'
      + '<select id="routerServer" name="routerServer">' + renderServerOptions() + '</select>'
      + (state.serversFailed ? '<p class="plan-card-meta">' + escapeHtml(t('router_servers_unavailable')) + '</p>' : '')
      + '</div>'
      + '<fieldset class="router-fieldset"><legend>' + escapeHtml(t('router_mtu_legend')) + '</legend>'
      + '<label class="router-check"><input type="radio" name="routerMtu" value="1280" data-router-field="mtu"' + (Number(state.mtu) !== ETHERNET_MTU ? ' checked' : '') + '> <span>' + escapeHtml(t('router_mtu_1280')) + '</span></label>'
      + '<label class="router-check"><input type="radio" name="routerMtu" value="1420" data-router-field="mtu"' + (Number(state.mtu) === ETHERNET_MTU ? ' checked' : '') + '> <span>' + escapeHtml(t('router_mtu_1420')) + '</span></label>'
      + '</fieldset>'
      + renderShield()
      + '<ul class="router-notes">'
      + '<li>' + escapeHtml(t('router_note_private_key')) + '</li>'
      + '<li>' + escapeHtml(t('router_note_slot')) + '</li>'
      + '<li>' + escapeHtml(t('router_note_stealth')) + '</li>'
      + '<li>' + escapeHtml(t('router_note_keepalive')) + '</li>'
      + '</ul>'
      + '<div class="account-actions router-actions">'
      + '<button type="submit" class="btn btn-primary" id="routerGenerateBtn"' + (disabled ? ' disabled' : '') + '>' + escapeHtml(state.busy ? t('router_generating') : t('router_generate')) + '</button>'
      + '<button type="button" class="btn btn-outline" data-action="router-cancel"' + (state.busy ? ' disabled' : '') + '>' + escapeHtml(t('router_cancel')) + '</button>'
      + '</div></form></div>';
  }

  function renderResult() {
    return '<div class="account-card router-panel router-result" id="routerResult" tabindex="-1" aria-labelledby="routerResultTitle">'
      + '<h2 id="routerResultTitle">' + escapeHtml(t('router_result_title', { name: result.name })) + '</h2>'
      + '<p class="router-warning" role="note"><strong>' + escapeHtml(t('router_once_title')) + '</strong> ' + escapeHtml(t('router_once_body')) + '</p>'
      + '<div class="router-result-layout">'
      + '<figure class="router-qr">' + result.qrMarkup + '<figcaption class="plan-card-meta">' + escapeHtml(t('router_qr_caption')) + '</figcaption></figure>'
      + '<div class="router-result-side">'
      + '<ol class="router-steps"><li>' + escapeHtml(t('router_step_download')) + '</li><li>' + escapeHtml(t('router_step_import')) + '</li><li>' + escapeHtml(t('router_step_close')) + '</li></ol>'
      + '<div class="account-actions router-actions">'
      + '<button type="button" class="btn btn-primary" data-action="router-download">' + escapeHtml(t('router_download')) + '</button>'
      + '<button type="button" class="btn btn-outline" data-action="router-copy">' + escapeHtml(t('router_copy')) + '</button>'
      + '</div>'
      + '<p class="plan-card-meta" role="status" aria-live="polite" data-router-status>' + escapeHtml(statusText) + '</p>'
      + '<details class="router-details"><summary>' + escapeHtml(t('router_show_text')) + '</summary>'
      + '<label class="router-config-label" for="routerConfigText">' + escapeHtml(t('router_config_text_label')) + '</label>'
      + '<textarea id="routerConfigText" class="router-config-text" readonly rows="14" spellcheck="false">' + escapeHtml(result.config) + '</textarea></details>'
      + '<p class="plan-card-meta">' + escapeHtml(t('router_lost_hint')) + '</p>'
      + '<div class="account-actions"><button type="button" class="btn btn-outline" data-action="router-done">' + escapeHtml(t('router_done')) + '</button></div>'
      + '</div></div></div>';
  }

  /** HTML for the Devices page: entry button, form or one-time result. */
  function renderSection(peers, peersLoaded) {
    if (result) return renderResult();
    if (state.open) return renderForm(peers);
    const usage = peersLoaded ? '<span class="plan-card-meta" data-router-usage>' + escapeHtml(usageText(peers)) + '</span>' : '';
    return '<div class="account-card router-entry">'
      + '<div class="device-card-layout"><div><strong>' + escapeHtml(t('router_entry_title')) + '</strong>'
      + '<p class="plan-card-meta device-meta">' + escapeHtml(t('router_entry_body')) + '</p></div>'
      + '<div class="device-actions">' + usage
      + '<button type="button" class="btn btn-primary btn-sm" data-action="router-open">' + escapeHtml(t('router_add_button')) + '</button>'
      + '</div></div></div>';
  }

  function captureForm() {
    const form = document.getElementById('routerConfigForm');
    if (!form) return;
    state.name = form.querySelector('#routerName')?.value ?? state.name;
    state.region = form.querySelector('#routerServer')?.value ?? state.region;
    const mtu = form.querySelector('input[name="routerMtu"]:checked')?.value;
    if (mtu) state.mtu = Number(mtu);
    state.shieldCustom = Boolean(form.querySelector('#routerShieldCustom')?.checked);
    for (const key of SHIELD_KEYS) {
      const box = form.querySelector('[data-router-shield="' + key + '"]');
      if (box) state.shield[key] = Boolean(box.checked);
    }
  }

  async function generate(peers) {
    captureForm();
    state.errorKind = '';
    const name = cleanDeviceName(state.name);
    if (!name) {
      state.errorKind = 'name_required';
      rerender();
      document.getElementById('routerName')?.focus();
      return;
    }
    if (!isPremium()) {
      state.errorKind = 'subscription_required';
      rerender();
      return;
    }
    state.busy = true;
    rerender();
    let created = null;
    try {
      let keys;
      try {
        keys = await generateWireGuardKeyPair();
      } catch {
        throw new RouterConfigError('keygen_failed');
      }
      const body = createRouterPeerBody({
        publicKey: keys.publicKey,
        deviceName: name,
        deviceId: randomRouterDeviceId(),
        region: state.region,
        shield: state.shieldCustom ? state.shield : null,
      });
      let response;
      let sessionGone = false;
      const onExpired = () => { sessionGone = true; };
      window.addEventListener('veritas-session-expired', onExpired);
      try {
        response = await apiFetch(API + '/peers', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        });
      } catch {
        window.removeEventListener('veritas-session-expired', onExpired);
        // Network failures land here too.
        // apiFetch throws when the session is gone (it then redirects to sign in).
        throw new RouterConfigError(sessionGone ? 'session_expired' : 'network');
      }
      const payload = await readJson(response);
      if (!response.ok) {
        throw new RouterConfigError(classifyApiFailure({ status: response.status, code: typeof payload.code === 'string' ? payload.code : '' }));
      }
      created = payload;
      const peer = normalizePeerResponse(payload);
      const config = buildWireGuardConfig({ privateKey: keys.privateKey, peer, mtu: state.mtu, name });
      let qrMarkup = '';
      try {
        qrMarkup = qrSvg(encodeQr(config, { ecl: 'M' }), { label: t('router_qr_alt', { name }) });
      } catch {
        qrMarkup = '<p class="plan-card-meta">' + escapeHtml(t('router_qr_failed')) + '</p>';
      }
      clearResult();
      result = { config, fileName: configFileName(name), name, peerId: peer.peerId, qrMarkup };
      state.open = false;
      state.name = '';
    } catch (err) {
      state.errorKind = err instanceof RouterConfigError ? err.kind : 'generic';
      if (created && created.peer_id) {
        // The peer exists on the server but the config could not be built. Remove it so no slot is wasted.
        try {
          await apiFetch(API + '/peers/' + encodeURIComponent(created.peer_id), { method: 'DELETE' });
        } catch { /* the user can revoke it from the list */ }
      }
    } finally {
      state.busy = false;
      try {
        const fresh = await fetchPeers();
        onPeersChanged(fresh);
      } catch { /* list refresh is best effort */ }
      rerender();
      if (result) document.getElementById('routerResult')?.focus();
    }
  }

  function download() {
    if (!result) return;
    try {
      if (downloadUrl) URL.revokeObjectURL(downloadUrl);
      const blob = new Blob([result.config], { type: 'text/plain;charset=utf-8' });
      downloadUrl = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = downloadUrl;
      a.download = result.fileName;
      a.rel = 'noopener';
      document.body.appendChild(a);
      a.click();
      a.remove();
      statusText = t('router_downloaded', { file: result.fileName });
    } catch {
      statusText = t('router_download_failed');
    }
    const el = document.querySelector('[data-router-status]');
    if (el) el.textContent = statusText;
  }

  async function copy() {
    if (!result) return;
    let ok = false;
    try {
      await navigator.clipboard.writeText(result.config);
      ok = true;
    } catch {
      const area = document.getElementById('routerConfigText');
      if (area) {
        area.closest('details')?.setAttribute('open', '');
        area.focus();
        area.select();
        try { ok = document.execCommand('copy'); } catch { ok = false; }
      }
    }
    statusText = ok ? t('router_copied') : t('router_copy_failed');
    const el = document.querySelector('[data-router-status]');
    if (el) el.textContent = statusText;
  }

  /** Returns true when the action belonged to this controller. */
  async function handleAction(action, peers) {
    if (action === 'router-open') {
      state.open = true;
      state.errorKind = '';
      rerender();
      if (state.servers === null) {
        await loadServers();
        if (state.open && !result) {
          captureForm();
          rerender();
        }
      }
      document.getElementById('routerName')?.focus();
      return true;
    }
    if (action === 'router-cancel') {
      captureForm();
      state.open = false;
      state.errorKind = '';
      rerender();
      return true;
    }
    if (action === 'router-download') { download(); return true; }
    if (action === 'router-copy') { await copy(); return true; }
    if (action === 'router-done') {
      if (!window.confirm(t('router_done_confirm'))) return true;
      clearResult();
      rerender();
      return true;
    }
    return false;
  }

  function bindForm() {
    const form = document.getElementById('routerConfigForm');
    if (!form || form.dataset.bound === '1') return;
    form.dataset.bound = '1';
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      if (state.busy) return;
      generate();
    });
    form.addEventListener('change', (e) => {
      if (e.target && e.target.id === 'routerShieldCustom') {
        captureForm();
        rerender();
      }
    });
  }

  /** Called after every Devices render. */
  function afterRender() {
    bindForm();
  }

  /** Called when a peer is revoked: if it is the one just created, drop the one-time result. */
  function onPeerRevoked(peerId) {
    if (result && result.peerId && result.peerId === peerId) clearResult();
  }

  function hasResult() {
    return Boolean(result);
  }

  return { renderSection, handleAction, afterRender, reset, clearResult, onPeerRevoked, hasResult, captureForm, isOpen: () => state.open };
}
