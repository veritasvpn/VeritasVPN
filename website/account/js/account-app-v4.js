import {
  auth,
  onAuthStateChanged,
  signOutHandler,
  sendPasswordResetEmail,
  apiFetch,
} from '/js/auth.js?v=cookieBootstrap1';
import {
  fetchBillingStatus,
  hasPendingBitcoinConfirmation,
  startPremiumCheckout,
  cancelSubscription,
  fetchWaitlist,
  joinWaitlist,
  leaveWaitlist,
  billingErrorSentence,
  isBillingSessionExpired,
} from '/js/billing.js?v=9';
import { paymentStateSentence } from '/js/billing-copy.js';
import { TURNSTILE_SITE_KEY } from '/js/config.js';

const content = document.getElementById('accountContent');
const shell = document.getElementById('accountShell');
const boot = document.getElementById('accountBoot');
const emailEl = document.getElementById('accountEmail');
const upgradeBtn = document.getElementById('headerUpgradeBtn');
const signOutBtn = document.getElementById('accountSignOut');
const signOutAllBtn = document.getElementById('accountSignOutAll');
const mobileNavBtn = document.getElementById('accountMobileNav');
const sidebar = document.querySelector('.account-sidebar');

let billingStatus = null;
let waitlistState = null; // { joined, launch_banner } or null when unavailable
let waitlistLoaded = false;
let waitlistError = "";
let purchaseHistoryError = null;
let flash = null;

async function authApiFetch(url, options = {}) {
  const response = await apiFetch(url, options);
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(data.error || `Request failed (${response.status})`);
  }
  return data;
}

function shortId(id) {
  if (!id) return '—';
  return id.length <= 10 ? id : id.slice(0, 8) + '…';
}

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

async function deleteCurrentAccount({ password, turnstileToken } = {}) {
  const body = {};
  if (password) body.password = password;
  if (turnstileToken) body.turnstile_token = turnstileToken;
  await authApiFetch("https://api.veritasvpn.cloud/api/v1/auth/account", {
    method: "DELETE",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  await signOutHandler();
}

async function logoutAllSessions({ password, turnstileToken } = {}) {
  const body = {};
  if (password) body.password = password;
  if (turnstileToken) body.turnstile_token = turnstileToken;
  await authApiFetch("https://api.veritasvpn.cloud/api/v1/auth/logout-all", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  await signOutHandler();
}

async function fetchPeers() {
  const data = await authApiFetch("https://api.veritasvpn.cloud/api/v1/wg/peers");
  return Array.isArray(data.peers) ? data.peers : [];
}

async function revokePeer(peerId) {
  await authApiFetch("https://api.veritasvpn.cloud/api/v1/wg/peers/" + encodeURIComponent(peerId), {
    method: "DELETE",
  });
}

async function updatePeerMetadata(peerId, metadata) {
  return authApiFetch("https://api.veritasvpn.cloud/api/v1/wg/peers/" + encodeURIComponent(peerId), {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(metadata),
  });
}

async function confirmSensitiveAction(label) {
  const user = auth.currentUser;
  if (user?.email) {
    const password = window.prompt(`${label}\nEnter your password to confirm:`) || '';
    if (!password) throw new Error('Password required.');
    return { password, turnstileToken: '' };
  }
  if (!TURNSTILE_SITE_KEY) {
    throw new Error('Verification is required but Turnstile is not configured.');
  }
  return new Promise((resolve, reject) => {
    const overlay = document.createElement('div');
    overlay.className = 'turnstile-confirm-overlay';
    overlay.innerHTML = `<div class="turnstile-confirm-dialog">
      <p class="turnstile-confirm-title">${escapeHtml(label)}</p>
      <p class="turnstile-confirm-help">Complete the check to continue.</p>
      <div id="accountConfirmTurnstile"></div>
      <button type="button" data-cancel class="btn btn-outline turnstile-confirm-cancel">Cancel</button>
    </div>`;
    document.body.appendChild(overlay);
    const cleanup = () => overlay.remove();
    overlay.querySelector('[data-cancel]')?.addEventListener('click', () => {
      cleanup();
      reject(new Error('Cancelled.'));
    });
    const script = document.createElement('script');
    script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
    script.onload = () => {
      window.turnstile.render('#accountConfirmTurnstile', {
        sitekey: TURNSTILE_SITE_KEY,
        theme: 'dark',
        callback: (token) => {
          cleanup();
          resolve({ password: '', turnstileToken: token });
        },
        'error-callback': () => {
          cleanup();
          reject(new Error('Verification failed.'));
        },
      });
    };
    script.onerror = () => {
      cleanup();
      reject(new Error('Could not load verification.'));
    };
    document.head.appendChild(script);
  });
}

let peersCache = [];
let peersLoaded = false;
let billingPollTimer = null;

function route() {
  const hash = window.location.hash.replace(/^#/, '') || '/';
  return hash.startsWith('/') ? hash : `/${hash}`;
}

function setActiveNav(path) {
  document.querySelectorAll('.account-nav-link').forEach((link) => {
    const r = link.dataset.route || '/';
    link.classList.toggle('is-active', r === path || (path === '' && r === '/'));
  });
}

function formatDate(iso) {
  if (!iso) return '';
  try {
    return new Date(iso).toLocaleDateString(undefined, {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
    });
  } catch {
    return iso;
  }
}

function showFlash(message, type = 'ok') {
  flash = { message, type };
}

function renderFlash() {
  if (!flash) return '';
  return `<div class="account-flash ${escapeHtml(flash.type)}">${escapeHtml(flash.message)}</div>`;
}

function planName(status) {
  if (hasPendingBitcoinConfirmation(status)) return 'Bitcoin payment pending';
  return status?.is_premium ? 'Veritas Premium' : 'No active subscription';
}

function renderPaymentPending(status) {
  if (!hasPendingBitcoinConfirmation(status)) return '';
  return `<p class="plan-card-meta"><strong>Payment status:</strong> ${escapeHtml(paymentStateSentence(status.payment_state))}</p>`;
}

function paymentPendingTitle(status) {
  if (status?.payment_state === 'awaiting_confirmation') return 'Payment received';
  if (status?.payment_state === 'awaiting_payment') return 'Waiting for payment';
  return 'Checking payment';
}

function renderPlanExpiry(status) {
  const periodEnd = status?.current_period_end;
  const end = formatDate(periodEnd);
  if (!status?.is_premium || !periodEnd || !end) return '';
  return `
    <div class="plan-expiration">
      <span>PREMIUM ACCESS EXPIRES</span>
      <time datetime="${escapeHtml(periodEnd)}">Expires on ${escapeHtml(end)}</time>
      ${status.cancel_at_period_end ? '<em>Cancellation scheduled</em>' : ''}
    </div>`;
}

async function refreshBilling() {
  billingStatus = await fetchBillingStatus();
  purchaseHistoryError = null;
  if (upgradeBtn) {
    upgradeBtn.hidden = Boolean(billingStatus?.is_premium) || hasPendingBitcoinConfirmation(billingStatus);
  }
}

function renderHome() {
  const premium = Boolean(billingStatus?.is_premium);
  const paymentPending = hasPendingBitcoinConfirmation(billingStatus);
  const cancelAtEnd = Boolean(billingStatus?.cancel_at_period_end);
  const showCheckout = (!premium && !paymentPending) || cancelAtEnd;
  return `
    ${renderFlash()}
    <section class="account-section">
      <div class="account-section-header">
        <div>
          <h1>Home</h1>
          <p>Your plan and privacy status.</p>
        </div>
      </div>
      <div class="account-card plan-card">
        <div>
          <div class="plan-card-title">${planName(billingStatus)}</div>
          ${premium ? renderPlanExpiry(billingStatus) : paymentPending ? renderPaymentPending(billingStatus) : '<div class="plan-card-meta">Subscription required · Pay with Bitcoin</div>'}
        </div>
        <div class="plan-limits">
          ${
            premium
              ? `
            <div class="plan-limit">Current network</div>
            <div class="plan-limit">Up to 5 devices</div>
            <div class="plan-limit">Private Bitcoin billing</div>`
              : paymentPending
                ? `<div class="plan-limit">${escapeHtml(paymentPendingTitle(billingStatus))}</div><div class="plan-limit">${billingStatus?.payment_state === 'awaiting_confirmation' ? 'Awaiting confirmation' : 'Status updating'}</div>`
                : `
            <div class="plan-limit">Current network</div>
            <div class="plan-limit">Payment required</div>`
          }
        </div>
      </div>
    </section>

    <section class="account-section">
      <div class="account-section-header">
        <div>
          <h2>Upgrade your privacy</h2>
          <p>${
            premium
              ? 'You are on Premium. Renew before expiry to stay protected.'
              : 'One plan. Pay with Bitcoin.'
          }</p>
        </div>
        <a href="#/subscription">Manage subscription →</a>
      </div>
      <div class="account-card upgrade-card">
        <div>
          <div class="upgrade-price">$3 <span>/ month</span></div>
          <p class="plan-card-meta upgrade-price-meta">Bitcoin · prepaid, no auto-renewal</p>
          <div class="account-plan-options"><button type="button" class="btn btn-outline" data-action="checkout" data-payment-method="btcpay" data-plan-id="premium_monthly">$3 monthly</button><button type="button" class="btn btn-primary" data-action="checkout" data-payment-method="btcpay" data-plan-id="premium_annual">$30 annual <small>save $6</small></button></div>
        </div>
        <ul class="upgrade-features">
          <li>Access to the current network</li>
          <li>Up to 5 WireGuard devices</li>
          <li>Veritas Shield DNS security (Android &amp; Linux)</li>
          <li>Stealth (Android &amp; Linux)</li>
          <li>Kill switch always on (Linux firewall; Android Always-on + lockdown required to connect)</li>
          <li>Split tunnel</li>
          <li>Pay with Bitcoin (no card)</li>
          <li>Priority support while we expand</li>
        </ul>
        <div class="account-actions">
          ${showCheckout ? `<div class="account-plan-actions"><button type="button" class="btn btn-outline" data-action="checkout" data-payment-method="btcpay" data-plan-id="premium_monthly">$3 monthly</button><button type="button" class="btn btn-primary" data-action="checkout" data-payment-method="btcpay" data-plan-id="premium_annual">$30 annual · save $6</button></div>` : ""}
        </div>
      </div>
    </section>
  `;
}

function formatPurchaseAmount(cents, currency) {
  const amount = Number(cents);
  if (!Number.isFinite(amount)) return '—';
  const sign = amount < 0 ? '-' : '';
  const abs = Math.abs(Math.trunc(amount));
  const dollars = Math.floor(abs / 100);
  const remainder = abs % 100;
  const value = remainder === 0 ? String(dollars) : `${dollars}.${String(remainder).padStart(2, '0')}`;
  if (String(currency || 'usd').toLowerCase() === 'usd') return `${sign}$${value}`;
  return `${sign}${value} ${String(currency).toUpperCase()}`;
}

function purchasePlanLabel(plan) {
  if (plan === 'annual') return 'Annual';
  if (plan === 'monthly') return 'Monthly';
  return '—';
}

function purchaseStatusLabel(status) {
  switch (status) {
    case 'completed': return 'Confirmed';
    case 'pending': return 'Pending';
    case 'failed': return 'Failed';
    case 'refunded': return 'Refunded';
    default: return 'Pending';
  }
}

function purchaseStatusClass(status) {
  switch (status) {
    case 'completed': return 'is-confirmed';
    case 'failed': return 'is-failed';
    case 'refunded': return 'is-refunded';
    default: return 'is-pending';
  }
}

function renderPurchaseHistory(status) {
  const payments = status?.payments;
  if (!Array.isArray(payments)) {
    if (purchaseHistoryError || !status) {
      return '<p class="purchase-empty">Purchase history could not be loaded.</p>';
    }
    return '<p class="purchase-empty">This billing service has not sent purchase history yet.</p>';
  }
  if (payments.length === 0) {
    return '<p class="purchase-empty">No past payments yet.</p>';
  }
  const rows = payments.map((payment) => {
    const date = formatDate(payment?.created_at) || '—';
    return `<li class="purchase-history-row">
      <span class="purchase-history-date">${escapeHtml(date)}</span>
      <span class="purchase-history-amount">${escapeHtml(formatPurchaseAmount(payment?.amount_cents, payment?.currency))}</span>
      <span class="purchase-history-plan">${escapeHtml(purchasePlanLabel(payment?.plan))}</span>
      <span class="purchase-status ${purchaseStatusClass(payment?.status)}">${escapeHtml(purchaseStatusLabel(payment?.status))}</span>
    </li>`;
  }).join('');
  return `<ul class="purchase-history-list">${rows}</ul>`;
}

// Stablecoin checkout waitlist (plan B1): Account ID and join time only.
async function refreshWaitlist() {
  try {
    waitlistState = await fetchWaitlist();
    waitlistError = "";
  } catch (err) {
    if (isBillingSessionExpired(err)) throw err;
    waitlistState = null;
    waitlistError = "The waitlist could not be loaded right now. Please try again later.";
  }
}

function renderWaitlist() {
  let body;
  if (waitlistError) {
    body = `<p class="plan-card-meta" role="status">${escapeHtml(waitlistError)}</p>`;
  } else if (waitlistState?.joined) {
    body = `<p class="plan-card-meta">You are on the waitlist. We will show it here when USDC and USDT checkout opens.</p>
        <div class="account-actions"><button type="button" class="btn btn-outline" data-action="waitlist-leave">Leave the waitlist</button></div>`;
  } else {
    body = `<p class="plan-card-meta">USDC and USDT checkout is not open yet. Join the waitlist to see it here when it opens.</p>
        <div class="account-actions"><button type="button" class="btn btn-outline" data-action="waitlist-join">Tell me when USDC and USDT checkout opens</button></div>`;
  }
  const banner = waitlistState?.joined && waitlistState?.launch_banner
    ? '<p class="plan-card-meta" role="status"><strong>USDC and USDT checkout is now open.</strong></p>'
    : "";
  return `
    <section class="account-section" id="waitlist">
      <div class="account-section-header">
        <div>
          <h2>USDC and USDT checkout</h2>
          <p>The waitlist stores only your Account ID and the time you joined. <a href="/pay-stablecoin">Learn more</a></p>
        </div>
      </div>
      <div class="account-card">
        ${banner}
        ${body}
      </div>
    </section>
  `;
}

function renderSubscription() {
  const premium = Boolean(billingStatus?.is_premium);
  const paymentPending = hasPendingBitcoinConfirmation(billingStatus);
  const cancelAtEnd = Boolean(billingStatus?.cancel_at_period_end);
  const showCheckout = (!premium && !paymentPending) || cancelAtEnd;
  return `
    ${renderFlash()}
    <section class="account-section">
      <div class="account-section-header">
        <div>
          <h1>Subscription</h1>
          <p>Manage your paid subscription.</p>
        </div>
      </div>
      <div class="account-card">
        <div class="plan-card-title">${planName(billingStatus)}</div>
        <p class="plan-card-meta">
          Status: <strong>${billingStatus?.status || '—'}</strong>
        </p>
        ${premium ? renderPlanExpiry(billingStatus) : ''}
        ${renderPaymentPending(billingStatus)}
        <div class="account-actions">
          ${showCheckout ? `<div class="account-plan-actions"><button type="button" class="btn btn-outline" data-action="checkout" data-payment-method="btcpay" data-plan-id="premium_monthly">$3 monthly</button><button type="button" class="btn btn-primary" data-action="checkout" data-payment-method="btcpay" data-plan-id="premium_annual">$30 annual · save $6</button></div>` : ""}
          ${
            premium && !cancelAtEnd
              ? `<button type="button" class="btn btn-outline" data-action="cancel">Cancel at period end</button>`
              : ''
          }
        </div>
      </div>
    </section>
    <section class="account-section">
      <div class="account-section-header">
        <div>
          <h2>Purchase history</h2>
          <p>Bitcoin payments recorded for this account.</p>
        </div>
      </div>
      <div class="account-card">
        ${renderPurchaseHistory(billingStatus)}
      </div>
    </section>
    ${renderWaitlist()}
  `;
}

function renderDownloads() {
  return `
    ${renderFlash()}
    <section class="account-section">
      <div class="account-section-header">
        <div>
          <h1>Downloads</h1>
          <p>Install VeritasVPN on your devices.</p>
        </div>
      </div>
      <div class="download-grid">
        <a class="download-tile" href="/install/linux">
          <h3>Linux</h3>
          <p>Full-device protection with the .deb or AppImage release.</p>
          <span class="btn btn-primary btn-sm">Download for Linux</span>
        </a>
        <article class="download-tile">
          <h3>Android</h3>
          <p>Full-device WireGuard protection for Android phones and tablets. Google Play is the recommended install.</p>
          <a class="play-badge" href="https://play.google.com/store/apps/details?id=cloud.veritasvpn" target="_blank" rel="noopener"><img src="/assets/google-play-badge.png" alt="Get it on Google Play" width="646" height="250"></a>
          <a class="install-notes-link" href="/install/android">Installation steps</a>
        </article>
      </div>
    </section>
  `;
}

function activePlaySubscription(status) {
  return Boolean(status?.is_premium) && status?.payment_method === 'google_play';
}

function playSubscriptionUrl(status) {
  const packageName = 'cloud.veritasvpn';
  const sku = status?.plan_id;
  if (sku === 'premium_monthly' || sku === 'premium_annual') {
    return `https://play.google.com/store/account/subscriptions?sku=${encodeURIComponent(sku)}&package=${packageName}`;
  }
  return `https://play.google.com/store/account/subscriptions?package=${packageName}`;
}

function playDeletionNote() {
  if (!activePlaySubscription(billingStatus)) return '';
  const url = playSubscriptionUrl(billingStatus);
  return `<p>Deleting this account does not cancel your Google Play subscription. Google can keep charging you until you cancel it in Google Play. <a href="${url}" rel="noopener noreferrer">Manage subscription in Google Play</a></p>`;
}

function renderAccount(user) {
  const isAnonymous = !user.email;

  return `
    ${renderFlash()}
    <section class="account-section">
      <div class="account-section-header">
        <div>
          <h1>Account</h1>
          <p>Profile and sign-in.</p>
        </div>
      </div>
      <div class="account-card">
        ${!isAnonymous ? `
        <p class="plan-card-meta">Email</p>
        <div class="plan-card-title account-email-value">${escapeHtml(user.email)}</div>
        ` : ''}
        <p class="plan-card-meta${isAnonymous ? '' : ' account-id-label-spaced'}">Account ID</p>
        <code class="account-id-value">${
          escapeHtml(user.account_id || '—')
        }</code>
        <div class="account-actions">
          ${!isAnonymous ? '<button type="button" class="btn btn-outline" data-action="reset-password">Send password reset email</button>' : ''}
          <button type="button" class="btn account-signout-btn" data-action="logout-all">Sign out from all devices</button>
          <button type="button" class="btn account-signout-btn" data-action="signout">Sign out from this device</button>
        </div>
      </div>
    </section>

    <section class="account-section account-danger-zone">
      <div class="account-section-header">
        <div>
          <h2>Delete account</h2>
          <p>Permanently delete your VeritasVPN account, revoke sign-in sessions, and tear down active VPN peers.</p>
        </div>
      </div>
      <div class="account-card account-danger-card">
        <div>
          <strong>This action cannot be undone.</strong>
          <p>Your Account ID, email sign-in, and access to VeritasVPN will no longer work. In the live database we delete the account, sessions, VPN peers, the subscription row, and payment records.</p>
          <p>Encrypted backups can keep a copy for about 3 months. BTCPay invoices tagged with the Account ID are not deleted.</p>
          ${playDeletionNote()}
        </div>
        <button type="button" class="btn account-delete-button" data-action="delete-account">Delete my account</button>
      </div>
    </section>
  `;
}

function renderDevices() {
  const rows = peersCache.map((p) => {
    const id = p.id || p.peer_id || '';
    const short = id ? id.slice(0, 8) + '…' : '—';
    const ip = p.assigned_ip || '—';
    const friendlyName = String(p.device_name || '').trim();
    const platform = String(p.device_platform || '').trim();
    const model = String(p.device_model || '').trim();
    const osVersion = String(p.device_os_version || '').trim();
    const clientVersion = String(p.client_version || '').trim();
    const fallbackName = [platform, model].filter(Boolean).join(' · ') || `Unnamed device ${short}`;
    const name = friendlyName || fallbackName;
    const handshake = Number(p.last_handshake_at || 0);
    const online = handshake > 0 && (Date.now() / 1000 - handshake) < 180;
    const connection = online ? 'Connected now' : (handshake ? `Last connected ${formatDate(new Date(handshake * 1000).toISOString())}` : 'Not connected yet');
    const blocked = Number(p.dns_blocked_count || 0);
    const created = p.created_at ? formatDate(typeof p.created_at === 'string' ? p.created_at : new Date(p.created_at * 1000).toISOString()) : '';
    const technical = [osVersion, clientVersion ? `App ${clientVersion}` : ''].filter(Boolean).join(' · ');
    return `
      <div class="account-card device-card">
        <div class="device-card-layout">
          <div>
            <strong>${escapeHtml(name)}</strong>
            <p class="plan-card-meta device-meta device-meta-first">${online ? '● ' : ''}${escapeHtml(connection)}${created ? ' · Added ' + escapeHtml(created) : ''}</p>
            ${technical ? `<p class="plan-card-meta device-meta">${escapeHtml(technical)}</p>` : ''}
            <p class="plan-card-meta device-meta">Tunnel IP ${escapeHtml(ip)} · Device ID ${escapeHtml(short)}</p>
            <p class="plan-card-meta device-meta">Veritas Shield blocked: ${escapeHtml(blocked)}</p>
          </div>
          <div class="device-actions">
            <button type="button" class="btn btn-outline btn-sm" data-action="rename-peer" data-peer-id="${escapeHtml(id)}" data-peer-name="${escapeHtml(friendlyName)}" data-peer-fallback="${escapeHtml(fallbackName)}">Rename</button>
            <button type="button" class="btn btn-outline btn-sm" data-action="revoke-peer" data-peer-id="${escapeHtml(id)}" data-peer-name="${escapeHtml(name)}">Revoke</button>
          </div>
        </div>
      </div>`;
  }).join('');
  return `
    ${renderFlash()}
    <section class="account-section">
      <div class="account-section-header">
        <div>
          <h1>Devices</h1>
          <p>WireGuard peers on your Premium plan (up to 5). Revoke a device to free a slot.</p>
        </div>
        <button type="button" class="btn btn-outline btn-sm" data-action="refresh-peers">Refresh</button>
      </div>
      ${!peersLoaded ? '<p class="account-loading">Loading devices…</p>' : ''}
      ${peersLoaded && !peersCache.length ? '<div class="account-card"><p>No active devices. Connect from the Linux or Android app to create one.</p></div>' : ''}
      ${rows}
    </section>
  `;
}

function renderSecurity() {
  return `
    ${renderFlash()}
    <section class="account-section">
      <div class="account-section-header">
        <div>
          <h1>Security &amp; privacy</h1>
          <p>How VeritasVPN protects you.</p>
        </div>
      </div>
      <div class="account-card">
        <ul class="upgrade-features">
          <li>WireGuard-only protocol</li>
          <li>Veritas Shield DNS security for Android &amp; Linux</li>
          <li>Stealth (Android &amp; Linux)</li>
          <li>Kill switch always on (Linux firewall; Android Always-on + lockdown required to connect)</li>
          <li>Split tunnel</li>
          <li>No browsing or traffic-content logs — see the Privacy Policy for operational data</li>
          <li>Bitcoin on the website and Linux app. The Google Play app uses Google Play Billing.</li>
          <li><a href="/canary.txt">Warrant canary</a> · <a href="/privacy">Privacy</a> · <a href="/terms">Terms</a></li>
        </ul>
        <div class="account-actions">
          <a class="btn btn-outline" href="/#transparency">Transparency</a>
          <a class="btn btn-outline" href="https://github.com/veritasvpn/VeritasVPN" target="_blank" rel="noopener">GitHub</a>
        </div>
      </div>
    </section>
  `;
}

function render() {
  if (billingPollTimer !== null) {
    window.clearTimeout(billingPollTimer);
    billingPollTimer = null;
  }
  const path = route();
  setActiveNav(path === '' ? '/' : path);
  const user = auth.currentUser;
  if (!user) return;

  let html = '';
  switch (path) {
    case '/subscription':
      html = renderSubscription();
      if (!waitlistLoaded) {
        waitlistLoaded = true;
        refreshWaitlist().catch(() => {}).then(() => {
          if (route() === '/subscription') render();
        });
      }
      break;
    case '/downloads':
      html = renderDownloads();
      break;
    case '/devices':
      html = renderDevices();
      if (!peersLoaded) {
        fetchPeers().then((peers) => {
          peersCache = peers;
          peersLoaded = true;
          if (route() === '/devices') render();
        }).catch((err) => {
          peersLoaded = true;
          showFlash(err.message || 'Could not load devices', 'error');
          if (route() === '/devices') render();
        });
      }
      break;
    case '/account':
      html = renderAccount(user);
      break;
    case '/security':
      html = renderSecurity();
      break;
    case '/':
    default:
      html = renderHome();
      break;
  }
  content.innerHTML = html;
  flash = null;
  if (hasPendingBitcoinConfirmation(billingStatus)) {
    const seconds = Number(billingStatus?.poll_after_seconds) || 10;
    const delay = Math.min(Math.max(seconds, 3), 30) * 1000;
    billingPollTimer = window.setTimeout(async () => {
      if (!auth.currentUser || !hasPendingBitcoinConfirmation(billingStatus)) return;
      try {
        await refreshBilling();
      } catch {
        // A transient refresh failure must not discard an already-paid checkout.
      }
      render();
    }, delay);
  }
}

async function onAction(action, btn) {
  try {
    if (action === 'checkout') {
      btn.disabled = true;
      btn.textContent = 'Starting checkout…';
      await startPremiumCheckout(btn.dataset.paymentMethod || 'btcpay', btn.dataset.planId || 'premium_monthly');
      return;
    }
    if (action === 'cancel') {
      if (!confirm('Cancel Premium at the end of the current period?')) return;
      btn.disabled = true;
      await cancelSubscription();
      showFlash('Premium will cancel at period end.', 'ok');
      await refreshBilling();
      render();
      return;
    }
    if (action === 'waitlist-join' || action === 'waitlist-leave') {
      btn.disabled = true;
      try {
        if (action === 'waitlist-join') {
          waitlistState = await joinWaitlist();
          showFlash('You are on the waitlist for USDC and USDT checkout.', 'ok');
        } else {
          await leaveWaitlist();
          waitlistState = { joined: false };
          showFlash('You left the waitlist.', 'ok');
        }
        waitlistError = "";
      } catch (err) {
        if (isBillingSessionExpired(err)) throw err;
        showFlash(action === 'waitlist-join'
          ? 'We could not add you to the waitlist right now. Please try again later.'
          : 'We could not remove you from the waitlist right now. Please try again later.', 'error');
      }
      render();
      return;
    }
    if (action === 'reset-password') {
      const user = auth.currentUser;
      if (!user?.email) return;
      await sendPasswordResetEmail(user.email);
      showFlash('Password reset email sent.', 'ok');
      render();
      return;
    }
    if (action === 'delete-account') {
      const playNote = activePlaySubscription(billingStatus)
        ? '\n\nThis does not cancel your Google Play subscription. Cancel it in Google Play or charges can continue.'
        : '';
      if (!confirm(`Delete your account permanently? This cannot be undone.${playNote}`)) return;
      const { password, turnstileToken } = await confirmSensitiveAction('Confirm account deletion');
      btn.disabled = true;
      btn.textContent = 'Deleting account…';
      await deleteCurrentAccount({ password, turnstileToken });
      window.location.replace('/?account_deleted=1');
      return;
    }
    if (action === 'logout-all') {
      if (!confirm('Sign out of VeritasVPN on all devices and browsers?')) return;
      const { password, turnstileToken } = await confirmSensitiveAction('Confirm sign-out everywhere');
      btn.disabled = true;
      await logoutAllSessions({ password, turnstileToken });
      window.location.href = '/';
      return;
    }
    if (action === 'refresh-peers') {
      peersLoaded = false;
      peersCache = [];
      render();
      return;
    }
    if (action === 'revoke-peer') {
      const peerId = btn.dataset.peerId;
      const name = btn.dataset.peerName || 'this device';
      if (!peerId || !confirm(`Revoke ${name}?\n\nIts WireGuard access will be removed immediately, disconnecting it from VeritasVPN. This does not delete the app, your account, or your Premium plan.`)) return;
      btn.disabled = true;
      await revokePeer(peerId);
      peersCache = peersCache.filter((p) => (p.id || p.peer_id) !== peerId);
      showFlash(`${name} was revoked. It no longer has VPN access and its device slot is free.`, 'ok');
      render();
      return;
    }
    if (action === 'rename-peer') {
      const peerId = btn.dataset.peerId;
      if (!peerId) return;
      const current = btn.dataset.peerName || '';
      const suggestion = btn.dataset.peerFallback || 'My device';
      const name = window.prompt('Name this device. This is only shown in your account dashboard.', current || suggestion);
      if (name === null) return;
      const cleaned = name.trim().slice(0, 80);
      btn.disabled = true;
      const updated = await updatePeerMetadata(peerId, { device_name: cleaned });
      peersCache = peersCache.map((p) => (p.id || p.peer_id) === peerId ? { ...p, ...updated } : p);
      showFlash(cleaned ? 'Device name updated.' : 'Custom device name removed.', 'ok');
      render();
      return;
    }
    if (action === 'signout') {
      await signOutHandler();
      window.location.href = '/';
    }
  } catch (err) {
    const billingAction = action === 'checkout' || action === 'cancel';
    showFlash(billingAction
      ? billingErrorSentence(err, action === 'cancel'
        ? 'We could not cancel your subscription. Please try again in a few minutes.'
        : 'We could not start the Bitcoin checkout. Please try again in a few minutes.')
      : (err.message || 'Something went wrong'), 'error');
    render();
  }
}

content.addEventListener('click', async (e) => {
  const btn = e.target.closest('[data-action]');
  if (!btn) return;
  e.preventDefault();
  await onAction(btn.dataset.action, btn);
});

upgradeBtn?.addEventListener('click', () => {
  window.location.hash = '#/subscription';
});

signOutBtn?.addEventListener('click', async () => {
  await signOutHandler();
  window.location.href = '/';
});

signOutAllBtn?.addEventListener('click', async () => {
  if (!confirm('Sign out of VeritasVPN on all devices and browsers?')) return;
  try {
    const { password, turnstileToken } = await confirmSensitiveAction('Confirm sign-out everywhere');
    await logoutAllSessions({ password, turnstileToken });
    window.location.href = '/';
  } catch (err) {
    showFlash(err.message || 'Could not sign out everywhere', 'error');
    render();
  }
});

mobileNavBtn?.addEventListener('click', () => {
  sidebar?.classList.toggle('is-open');
});

document.querySelectorAll('.account-nav-link').forEach((link) => {
  link.addEventListener('click', () => sidebar?.classList.remove('is-open'));
});

window.addEventListener('hashchange', () => render());

onAuthStateChanged(async (user) => {
  if (!user) {
    if (billingPollTimer !== null) {
      window.clearTimeout(billingPollTimer);
      billingPollTimer = null;
    }
    if (boot) boot.hidden = true;
    const pub = document.getElementById('accountPublic');
    if (pub) pub.hidden = false;
    return;
  }

  const signedInPublic = document.getElementById('accountPublic');
  if (signedInPublic) signedInPublic.hidden = true;
  if (boot) boot.hidden = false;

  emailEl.textContent = user.email || user.account_id;

  try {
    await refreshBilling();
  } catch (err) {
    purchaseHistoryError = billingErrorSentence(err, 'Could not load subscription status');
    showFlash(purchaseHistoryError, 'error');
    billingStatus = { is_premium: false, tier: 'inactive', status: 'unknown' };
  }
  render();
  shell.hidden = false;
  if (boot) boot.hidden = true;
});
