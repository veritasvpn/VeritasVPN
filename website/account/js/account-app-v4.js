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
  leaveWaitlist,
  isBillingSessionExpired,
  fetchBillingMethods,
  fetchReferral,
  applyReferral,
  redeemVoucher,
  startGiftCheckout,
  fetchGiftOrders,
  claimGiftOrder,
} from '/js/billing.js?v=10';
import {
  paymentChoicesFromMethods,
  hasStablecoinChoice,
  resolvePaymentChoice,
  paymentReviewCopyKey,
  statusPollDelayMs,
} from '/js/stablecoin-checkout.js';
import { t, getLang, dateLocale, billingReasonText, paymentStateText, onLangChange, applyStaticCopy } from '/js/account-lang.js';
import { earlyRenewalState, formatExtendBlockMessage } from '/js/early-renewal.js';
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
// B9 payment choice. /methods decides which options exist; while the
// stablecoin switch is off only Bitcoin is offered and nothing new is shown.
let paymentMethods = null;
let methodsLoaded = false;
let paymentChoice = 'bitcoin';
// Set after a checkout tab was opened, so /status keeps being polled with the
// server's poll_after_seconds until the payment settles or the checkout ends.
let checkoutOpenedAt = 0;
const CHECKOUT_POLL_WINDOW_MS = 65 * 60 * 1000;

function currentPaymentChoices() {
  return paymentChoicesFromMethods(paymentMethods);
}

async function refreshPaymentMethods() {
  try {
    paymentMethods = await fetchBillingMethods();
  } catch (err) {
    if (isBillingSessionExpired(err)) throw err;
    paymentMethods = null;
  }
}

function checkoutInProgress() {
  if (hasPendingBitcoinConfirmation(billingStatus)) return true;
  return checkoutOpenedAt > 0 && Date.now() - checkoutOpenedAt < CHECKOUT_POLL_WINDOW_MS;
}

async function authApiFetch(url, options = {}) {
  const response = await apiFetch(url, options);
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const failure = new Error(data.error || `Request failed (${response.status})`);
    // Kept for callers that map failures to plain sentences; never displayed.
    failure.status = response.status;
    failure.code = typeof data.code === 'string' ? data.code : '';
    throw failure;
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
    const password = window.prompt(t('password_prompt', { label })) || '';
    if (!password) throw new Error(t('password_required'));
    return { password, turnstileToken: '' };
  }
  if (!TURNSTILE_SITE_KEY) {
    throw new Error(t('turnstile_missing'));
  }
  return new Promise((resolve, reject) => {
    const overlay = document.createElement('div');
    overlay.className = 'turnstile-confirm-overlay';
    overlay.innerHTML = `<div class="turnstile-confirm-dialog">
      <p class="turnstile-confirm-title">${escapeHtml(label)}</p>
      <p class="turnstile-confirm-help">${escapeHtml(t('turnstile_help'))}</p>
      <div id="accountConfirmTurnstile"></div>
      <button type="button" data-cancel class="btn btn-outline turnstile-confirm-cancel">${escapeHtml(t('cancel_word'))}</button>
    </div>`;
    document.body.appendChild(overlay);
    const cleanup = () => overlay.remove();
    overlay.querySelector('[data-cancel]')?.addEventListener('click', () => {
      cleanup();
      reject(new Error(t('cancelled')));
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
          reject(new Error(t('verification_failed')));
        },
      });
    };
    script.onerror = () => {
      cleanup();
      reject(new Error(t('verification_load_failed')));
    };
    document.head.appendChild(script);
  });
}

let peersCache = [];

// Router / manual WireGuard config generator (Devices page).
// The generator (and its key and QR code modules) loads only when Devices opens.
let routerConfig = null;
let routerConfigLoading = null;
function ensureRouterConfig() {
  if (routerConfig || routerConfigLoading) return;
  routerConfigLoading = import('/account/js/router-config.js?v=1').then(({ createRouterConfigController }) => {
    routerConfig = createRouterConfigController({
      t,
      escapeHtml,
      apiFetch,
      fetchPeers: () => fetchPeers(),
      isPremium: () => Boolean(billingStatus?.is_premium),
      onPeersChanged: (peers) => {
        peersCache = peers;
        peersLoaded = true;
      },
      rerender: () => {
        if (route() === '/devices') render();
      },
    });
    if (route() === '/devices') render();
  }).catch(() => {
    routerConfigLoading = null;
    showFlash(t('router_module_failed'), 'error');
    if (route() === '/devices') render();
  });
}
let lastRenderedPath = null;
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
    return new Date(iso).toLocaleDateString(dateLocale(), {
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

function statusLabel(status) {
  const key = `status_${String(status || '').toLowerCase()}`;
  if (status && ['active', 'pending', 'inactive', 'expired', 'cancelled', 'canceled'].includes(String(status).toLowerCase())) return t(key);
  return status ? t('status_unknown') : '—';
}

// Billing failures carry a B2 reason; show the sentence for it in the page language.
function accountBillingErrorText(err, fallbackKey) {
  if (isBillingSessionExpired(err)) return t('billing_session_expired');
  if (err && err.name === 'BillingError') return billingReasonText(err.reason, fallbackKey);
  return t(fallbackKey);
}

function planName(status) {
  if (hasPendingBitcoinConfirmation(status)) return t('plan_pending_name');
  return status?.is_premium ? t('plan_premium_name') : t('plan_none_name');
}

// Payment choice Bitcoin / USDC (Solana) / USDT (Solana). Rendered only when
// /methods offers at least one stablecoin; hidden while the switch is off.
function renderPaymentChoice() {
  const choices = currentPaymentChoices();
  if (!hasStablecoinChoice(choices)) return '';
  const selected = resolvePaymentChoice(paymentChoice, choices);
  const buttons = choices.map((choice) => {
    const on = choice === selected;
    return '<button type="button" class="btn ' + (on ? 'btn-primary' : 'btn-outline') + '" data-action="pay-choice" data-pay-choice="' + choice + '" aria-pressed="' + (on ? 'true' : 'false') + '">' + escapeHtml(t('pay_choice_' + choice)) + '</button>';
  }).join('');
  const stable = selected === 'usdc' || selected === 'usdt';
  return '<div class="account-pay-choice" role="group" aria-label="' + escapeHtml(t('pay_choice_label')) + '">'
    + '<p class="plan-card-meta"><strong>' + escapeHtml(t('pay_choice_label')) + '</strong></p>'
    + '<div class="account-plan-options">' + buttons + '</div>'
    + (stable ? '<p class="plan-card-meta" role="note">' + escapeHtml(t('pay_choice_stablecoin_note')) + '</p>' : '')
    + '</div>';
}

// Plain sentence for /status last_payment_review, in the page language.
function renderPaymentReview(status) {
  const key = paymentReviewCopyKey(status?.last_payment_review);
  if (!key) return '';
  return '<p class="plan-card-meta" role="status" data-payment-review>' + escapeHtml(t(key)) + '</p>';
}

function renderPaymentPending(status) {
  if (!hasPendingBitcoinConfirmation(status)) return '';
  return `<p class="plan-card-meta"><strong>${escapeHtml(t('payment_status_label'))}</strong> ${escapeHtml(paymentStateText(status.payment_state))}</p>`;
}

function paymentPendingTitle(status) {
  if (status?.payment_state === 'awaiting_confirmation') return t('pending_received');
  if (status?.payment_state === 'awaiting_payment') return t('pending_waiting');
  return t('pending_checking');
}

function renderPlanExpiry(status) {
  const periodEnd = status?.current_period_end;
  const end = formatDate(periodEnd);
  if (!status?.is_premium || !periodEnd || !end) return '';
  return `
    <div class="plan-expiration">
      <span>${escapeHtml(t('expires_label'))}</span>
      <time datetime="${escapeHtml(periodEnd)}">${escapeHtml(t('expires_on', { date: end }))}</time>
      ${status.cancel_at_period_end ? `<em>${escapeHtml(t('cancellation_scheduled'))}</em>` : ''}
    </div>`;
}

function renderRenewalExtensionBlock(status) {
  const state = earlyRenewalState(status);
  const parts = [];
  if (state.pendingExtension) {
    parts.push(`<p class="plan-card-meta" role="status"><strong>${escapeHtml(t('pending_extension_title'))}</strong> — ${escapeHtml(paymentStateText(status?.payment_state))}</p>`);
  }
  if (state.blockReason) {
    const msg = formatExtendBlockMessage(status, t, formatDate);
    if (msg) {
      parts.push(`<p class="plan-card-meta" role="status">${escapeHtml(msg)}</p>`);
    }
  } else if (state.isPremium && state.canExtend) {
    const end = formatDate(status?.current_period_end);
    parts.push(`<p class="plan-card-meta"><strong>${escapeHtml(t('add_more_time'))}</strong>${end ? ' · ' + escapeHtml(t('extend_starts_on', { date: end })) : ''}</p>`);
  }
  return parts.join('');
}

async function refreshBilling() {
  billingStatus = await fetchBillingStatus();
  purchaseHistoryError = null;
  if (upgradeBtn) {
    const state = earlyRenewalState(billingStatus);
    upgradeBtn.hidden = !state.showCheckout;
    if (state.isPremium && state.canExtend) {
      upgradeBtn.textContent = t('add_more_time');
    } else {
      upgradeBtn.textContent = t('header_upgrade');
    }
  }
}

function renderHome() {
  const renewal = earlyRenewalState(billingStatus);
  const premium = renewal.isPremium;
  const paymentPending = hasPendingBitcoinConfirmation(billingStatus);
  const showCheckout = renewal.showCheckout;
  return `
    ${renderFlash()}
    <section class="account-section">
      <div class="account-section-header">
        <div>
          <h1>${escapeHtml(t('home_title'))}</h1>
          <p>${escapeHtml(t('home_sub'))}</p>
        </div>
      </div>
      <div class="account-card plan-card">
        <div>
          <div class="plan-card-title">${planName(billingStatus)}</div>
          ${premium ? renderPlanExpiry(billingStatus) : paymentPending ? renderPaymentPending(billingStatus) : `<div class="plan-card-meta">${escapeHtml(t('home_no_plan'))}</div>`}
          ${renderPaymentReview(billingStatus)}
        </div>
        <div class="plan-limits">
          ${
            premium
              ? `
            <div class="plan-limit">${escapeHtml(t('limit_network'))}</div>
            <div class="plan-limit">${escapeHtml(t('limit_devices'))}</div>
            <div class="plan-limit">${escapeHtml(t('limit_bitcoin'))}</div>`
              : paymentPending
                ? `<div class="plan-limit">${escapeHtml(paymentPendingTitle(billingStatus))}</div><div class="plan-limit">${billingStatus?.payment_state === 'awaiting_confirmation' ? escapeHtml(t('pending_awaiting_confirmation')) : escapeHtml(t('pending_status_updating'))}</div>`
                : `
            <div class="plan-limit">${escapeHtml(t('limit_network'))}</div>
            <div class="plan-limit">${escapeHtml(t('limit_payment_required'))}</div>`
          }
        </div>
      </div>
    </section>

    <section class="account-section">
      <div class="account-section-header">
        <div>
          <h2>${escapeHtml(t('upgrade_title'))}</h2>
          <p>${
            premium
              ? escapeHtml(t('upgrade_premium_sub'))
              : escapeHtml(t('upgrade_free_sub'))
          }</p>
        </div>
        <a href="#/subscription">${escapeHtml(t('manage_subscription'))}</a>
      </div>
      <div class="account-card upgrade-card">
        <div>
          <div class="upgrade-price">$3 <span>${escapeHtml(t('per_month'))}</span></div>
          <p class="plan-card-meta upgrade-price-meta">${escapeHtml(t('upgrade_price_meta'))}</p>
          ${renderRenewalExtensionBlock(billingStatus)}
          ${showCheckout ? renderPaymentChoice() : ''}
          ${showCheckout ? `<div class="account-plan-options"><button type="button" class="btn btn-outline" data-action="checkout" data-payment-method="btcpay" data-plan-id="premium_monthly">${escapeHtml(t('monthly_price'))}</button><button type="button" class="btn btn-primary" data-action="checkout" data-payment-method="btcpay" data-plan-id="premium_annual">${t('annual_save', null, { html: true })}</button></div>` : ''}
        </div>
        <ul class="upgrade-features">
          <li>${escapeHtml(t('feature_network'))}</li>
          <li>${escapeHtml(t('feature_devices'))}</li>
          <li>${t('feature_shield', null, { html: true })}</li>
          <li>${t('feature_stealth', null, { html: true })}</li>
          <li>${escapeHtml(t('feature_killswitch'))}</li>
          <li>${escapeHtml(t('feature_split'))}</li>
          <li>${escapeHtml(t('feature_bitcoin'))}</li>
          <li>${escapeHtml(t('feature_support'))}</li>
        </ul>
        <div class="account-actions">
          ${showCheckout ? `<div class="account-plan-actions"><button type="button" class="btn btn-outline" data-action="checkout" data-payment-method="btcpay" data-plan-id="premium_monthly">${escapeHtml(t('monthly_price'))}</button><button type="button" class="btn btn-primary" data-action="checkout" data-payment-method="btcpay" data-plan-id="premium_annual">${escapeHtml(t('annual_save_dot'))}</button></div>` : ""}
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
  if (plan === 'annual') return t('plan_annual');
  if (plan === 'monthly') return t('plan_monthly');
  return '—';
}

function purchaseStatusLabel(status) {
  switch (status) {
    case 'completed': return t('purchase_confirmed');
    case 'pending': return t('purchase_pending');
    case 'failed': return t('purchase_failed');
    case 'refunded': return t('purchase_refunded');
    default: return t('purchase_pending');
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
      return `<p class="purchase-empty">${escapeHtml(t('history_failed'))}</p>`;
    }
    return `<p class="purchase-empty">${escapeHtml(t('history_not_sent'))}</p>`;
  }
  if (payments.length === 0) {
    return `<p class="purchase-empty">${escapeHtml(t('history_empty'))}</p>`;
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
    waitlistError = t('waitlist_load_failed');
  }
}

// The waitlist card is shown only to accounts that joined before checkout opened,
// so they can leave it. Everyone else already sees the live payment options.
function renderWaitlist() {
  if (waitlistError || !waitlistState?.joined) return '';
  const body = `<p class="plan-card-meta">${escapeHtml(t('waitlist_joined'))}</p>
        <div class="account-actions"><button type="button" class="btn btn-outline" data-action="waitlist-leave">${escapeHtml(t('waitlist_leave'))}</button></div>`;
  const banner = waitlistState?.joined && waitlistState?.launch_banner
    ? `<p class="plan-card-meta" role="status"><strong>${escapeHtml(t('waitlist_banner'))}</strong></p>`
    : "";
  return `
    <section class="account-section" id="waitlist">
      <div class="account-section-header">
        <div>
          <h2>${escapeHtml(t('waitlist_title'))}</h2>
          <p>${t('waitlist_sub', null, { html: true })}</p>
        </div>
      </div>
      <div class="account-card">
        ${banner}
        ${body}
      </div>
    </section>
  `;
}


let referralInfo = null;
let referralLoaded = false;
let referralMessage = '';
let voucherMessage = '';
let referralInput = '';
let voucherInput = '';
let referralCopied = false;
let giftOrders = [];
let giftsLoaded = false;
let giftMessage = '';
let revealedGift = null;
let giftCopied = false;

function codeErrorText(err, prefix, fallbackKey) {
  const reason = err && typeof err.reason === 'string' ? err.reason : '';
  const key = reason && reason.startsWith(prefix) ? reason : '';
  if (key) {
    const text = t(key);
    if (text) return text;
  }
  return t(fallbackKey);
}

function giftStatusLabel(order) {
  if (order?.redeemed) return t('gift_status_redeemed');
  switch (order?.status) {
    case 'paid': return t('gift_status_paid');
    case 'issued': return t('gift_status_issued');
    case 'expired': return t('gift_status_expired');
    case 'refunded': return t('gift_status_refunded');
    default: return t('gift_status_pending');
  }
}

function giftStatusClass(order) {
  if (order?.redeemed || order?.status === 'paid' || order?.status === 'issued') return 'is-confirmed';
  if (order?.status === 'expired' || order?.status === 'refunded') return 'is-failed';
  return 'is-pending';
}

function renderGiftCodes() {
  const revealBox = revealedGift
    ? `<div class="gift-reveal-box" role="region" aria-label="${escapeHtml(t('gift_title'))}">
        <p class="gift-save-note">${escapeHtml(t('gift_save_note'))}</p>
        <div class="gift-code-row">
          <code class="gift-code-value" id="revealedGiftCode">${escapeHtml(revealedGift.code)}</code>
          <button type="button" class="btn btn-outline btn-sm" data-action="gift-copy">
            ${giftCopied ? '<span aria-hidden="true">✓</span> ' + escapeHtml(t('gift_copied')) : escapeHtml(t('gift_copy'))}
          </button>
        </div>
      </div>`
    : '';

  const rows = giftOrders.length === 0
    ? `<p class="purchase-empty">${escapeHtml(t('gift_list_empty'))}</p>`
    : `<ul class="gift-order-list">${giftOrders.map((o) => {
        const planLabel = o.plan_id === 'premium_annual' ? t('gift_plan_annual') : t('gift_plan_monthly');
        const amount = o.amount_cents ? ('$' + (o.amount_cents / 100).toFixed(0)) : (o.plan_id === 'premium_annual' ? '$30' : '$3');
        const dateStr = o.created_at ? formatDate(o.created_at) : '';
        const actionBtn = o.status === 'paid'
          ? `<button type="button" class="btn btn-primary btn-sm" data-action="gift-claim" data-gift-id="${escapeHtml(o.id)}">${escapeHtml(t('gift_reveal'))}</button>`
          : '';
        return `<li class="gift-order-row">
          <span class="purchase-history-date">${escapeHtml(dateStr)}</span>
          <span class="purchase-history-plan">${escapeHtml(planLabel)}</span>
          <span class="purchase-history-amount">${escapeHtml(amount)}</span>
          <span class="purchase-status ${giftStatusClass(o)}">${escapeHtml(giftStatusLabel(o))}</span>
          ${actionBtn ? `<span class="gift-order-action">${actionBtn}</span>` : ''}
        </li>`;
      }).join('')}</ul>`;

  return `
    <section class="account-card gift-card">
      <h2>${escapeHtml(t('gift_title'))}</h2>
      <p>${escapeHtml(t('gift_sub'))}</p>
      ${renderPaymentChoice()}
      <div class="account-plan-options">
        <button type="button" class="btn btn-primary" data-action="gift-checkout" data-plan-id="premium_monthly">${escapeHtml(t('gift_buy_monthly'))}</button>
        <button type="button" class="btn btn-outline" data-action="gift-checkout" data-plan-id="premium_annual">${escapeHtml(t('gift_buy_annual'))}</button>
      </div>
      ${giftMessage ? `<p class="gift-message" role="status">${escapeHtml(giftMessage)}</p>` : ''}
      ${revealBox}
      <div class="gift-list-head">
        <h3>${escapeHtml(t('gift_list_title'))}</h3>
        <button type="button" class="btn btn-outline btn-sm" data-action="gift-refresh">${escapeHtml(t('gift_refresh'))}</button>
      </div>
      ${rows}
      <p class="plan-card-meta gift-refund-note">${escapeHtml(t('gift_refund_note'))}</p>
    </section>`;
}

function renderReferralAndVoucher() {
  const code = referralInfo?.code || '';
  const applied = referralInfo?.applied_code
    ? `<p>${escapeHtml(t('referral_applied', { code: referralInfo.applied_code, status: referralInfo.applied_status || '' }))}</p>`
    : `<div class="account-code-form">
         <label class="account-code-label" for="referralCodeInput">${escapeHtml(t('referral_apply_label'))}</label>
         <div class="account-code-row">
           <input class="account-code-input" id="referralCodeInput" type="text" autocomplete="off" autocapitalize="characters" spellcheck="false" value="${escapeHtml(referralInput)}">
           <button type="button" class="btn btn-outline" data-action="referral-apply">${escapeHtml(t('referral_apply'))}</button>
         </div>
       </div>`;
  return `
    <section class="account-section">
      <div class="account-section-header"><div>
        <h2>${escapeHtml(t('referral_title'))}</h2>
        <p>${escapeHtml(t('referral_sub'))}</p>
      </div></div>
      <div class="account-card">
        <p>${escapeHtml(t('referral_code_label'))}</p>
        <p><strong id="referralCodeValue">${escapeHtml(code || '—')}</strong></p>
        <div class="account-actions">
          <button type="button" class="btn btn-outline" data-action="referral-copy" ${code ? '' : 'disabled'}>
            ${referralCopied ? '<span aria-hidden="true">✓</span> ' + escapeHtml(t('referral_copied')) : escapeHtml(t('referral_copy'))}
          </button>
        </div>
        <p>${escapeHtml(t('referral_stats', { rewarded: String(referralInfo?.rewarded ?? 0), pending: String(referralInfo?.pending ?? 0) }))}</p>
        ${applied}
        ${referralMessage ? `<p>${escapeHtml(referralMessage)}</p>` : ''}
      </div>
    </section>
    <section class="account-section">
      <div class="account-section-header"><div>
        <h2>${escapeHtml(t('voucher_title'))}</h2>
        <p>${escapeHtml(t('voucher_sub'))}</p>
      </div></div>
      <div class="account-card">
        <div class="account-code-form">
          <label class="account-code-label" for="voucherCodeInput">${escapeHtml(t('voucher_label'))}</label>
          <div class="account-code-row">
            <input class="account-code-input" id="voucherCodeInput" type="text" autocomplete="off" autocapitalize="characters" spellcheck="false" value="${escapeHtml(voucherInput)}">
            <button type="button" class="btn btn-primary" data-action="voucher-redeem">${escapeHtml(t('voucher_redeem'))}</button>
          </div>
        </div>
        ${voucherMessage ? `<p>${escapeHtml(voucherMessage)}</p>` : ''}
      </div>
    </section>
  `;
}

function renderSubscription() {
  const renewal = earlyRenewalState(billingStatus);
  const premium = renewal.isPremium;
  const cancelAtEnd = Boolean(billingStatus?.cancel_at_period_end);
  const showCheckout = renewal.showCheckout;
  return `
    ${renderFlash()}
    <section class="account-section">
      <div class="account-section-header">
        <div>
          <h1>${escapeHtml(t('sub_title'))}</h1>
          <p>${escapeHtml(t('sub_sub'))}</p>
        </div>
      </div>
      <div class="account-card">
        <div class="plan-card-title">${planName(billingStatus)}</div>
        <p class="plan-card-meta">
          ${escapeHtml(t('status_label'))} <strong>${escapeHtml(statusLabel(billingStatus?.status))}</strong>
        </p>
        ${premium ? renderPlanExpiry(billingStatus) : ''}
        ${!premium ? renderPaymentPending(billingStatus) : ''}
        ${renderPaymentReview(billingStatus)}
        ${renderRenewalExtensionBlock(billingStatus)}
        ${showCheckout ? renderPaymentChoice() : ''}
        <div class="account-actions">
          ${showCheckout ? `<div class="account-plan-actions"><button type="button" class="btn btn-outline" data-action="checkout" data-payment-method="btcpay" data-plan-id="premium_monthly">${escapeHtml(t('monthly_price'))}</button><button type="button" class="btn btn-primary" data-action="checkout" data-payment-method="btcpay" data-plan-id="premium_annual">${escapeHtml(t('annual_save_dot'))}</button></div>` : ""}
          ${
            premium && !cancelAtEnd
              ? `<button type="button" class="btn btn-outline" data-action="cancel">${escapeHtml(t('cancel_at_end'))}</button>`
              : ''
          }
        </div>
      </div>
    </section>
    <section class="account-section">
      <div class="account-section-header">
        <div>
          <h2>${escapeHtml(t('history_title'))}</h2>
          <p>${escapeHtml(t('history_sub'))}</p>
        </div>
      </div>
      <div class="account-card">
        ${renderPurchaseHistory(billingStatus)}
      </div>
    </section>
    ${renderWaitlist()}
    ${renderReferralAndVoucher()}
    ${renderGiftCodes()}
  `;
}

/** Install guides live at /install/... (English) and /es/install/... (Spanish). */
function installPath(path) {
  return getLang() === 'es' ? '/es' + path : path;
}

function renderDownloads() {
  return `
    ${renderFlash()}
    <section class="account-section">
      <div class="account-section-header">
        <div>
          <h1>${escapeHtml(t('downloads_title'))}</h1>
          <p>${escapeHtml(t('downloads_sub'))}</p>
        </div>
      </div>
      <div class="download-grid download-grid-three">
        <a class="download-tile" href="${installPath('/install/linux')}">
          <h3>Linux</h3>
          <p>${escapeHtml(t('downloads_linux_body'))}</p>
          <span class="btn btn-primary btn-sm">${escapeHtml(t('downloads_linux_btn'))}</span>
        </a>
        <a class="download-tile" href="${installPath('/install/windows')}">
          <h3>Windows</h3>
          <p>${escapeHtml(t('downloads_windows_body'))}</p>
          <span class="btn btn-primary btn-sm">${escapeHtml(t('downloads_windows_btn'))}</span>
        </a>
        <article class="download-tile">
          <h3>Android</h3>
          <p>${escapeHtml(t('downloads_android_body'))}</p>
          <a class="play-badge" href="https://play.google.com/store/apps/details?id=cloud.veritasvpn" target="_blank" rel="noopener"><img src="/assets/google-play-badge.png" alt="Get it on Google Play" width="646" height="250"></a>
          <a class="install-notes-link" href="${installPath('/install/android')}">${escapeHtml(t('downloads_android_steps'))}</a>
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
  return `<p>${t('delete_play_note', { url }, { html: true })}</p>`;
}

function renderAccount(user) {
  const isAnonymous = !user.email;

  return `
    ${renderFlash()}
    <section class="account-section">
      <div class="account-section-header">
        <div>
          <h1>${escapeHtml(t('account_title'))}</h1>
          <p>${escapeHtml(t('account_sub'))}</p>
        </div>
      </div>
      <div class="account-card">
        ${!isAnonymous ? `
        <p class="plan-card-meta">${escapeHtml(t('email_label'))}</p>
        <div class="plan-card-title account-email-value">${escapeHtml(user.email)}</div>
        ` : ''}
        <p class="plan-card-meta${isAnonymous ? '' : ' account-id-label-spaced'}">${escapeHtml(t('account_id_label'))}</p>
        <code class="account-id-value">${
          escapeHtml(user.account_id || '—')
        }</code>
        <div class="account-actions">
          ${!isAnonymous ? `<button type="button" class="btn btn-outline" data-action="reset-password">${escapeHtml(t('reset_password'))}</button>` : ''}
          <button type="button" class="btn account-signout-btn" data-action="logout-all">${escapeHtml(t('sign_out_all'))}</button>
          <button type="button" class="btn account-signout-btn" data-action="signout">${escapeHtml(t('sign_out_this'))}</button>
        </div>
      </div>
    </section>

    <section class="account-section account-danger-zone">
      <div class="account-section-header">
        <div>
          <h2>${escapeHtml(t('delete_title'))}</h2>
          <p>${escapeHtml(t('delete_sub'))}</p>
        </div>
      </div>
      <div class="account-card account-danger-card">
        <div>
          <strong>${escapeHtml(t('delete_warning'))}</strong>
          <p>${escapeHtml(t('delete_body'))}</p>
          <p>${escapeHtml(t('delete_backups'))}</p>
          ${playDeletionNote()}
        </div>
        <button type="button" class="btn account-delete-button" data-action="delete-account">${escapeHtml(t('delete_button'))}</button>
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
    const fallbackName = [platform, model].filter(Boolean).join(' · ') || t('unnamed_device', { id: short });
    const name = friendlyName || fallbackName;
    const handshake = Number(p.last_handshake_at || 0);
    const online = handshake > 0 && (Date.now() / 1000 - handshake) < 180;
    const connection = online ? t('connected_now') : (handshake ? t('last_connected', { date: formatDate(new Date(handshake * 1000).toISOString()) }) : t('not_connected'));
    const blocked = Number(p.dns_blocked_count || 0);
    const created = p.created_at ? formatDate(typeof p.created_at === 'string' ? p.created_at : new Date(p.created_at * 1000).toISOString()) : '';
    const technical = [osVersion, clientVersion ? t('app_version', { version: clientVersion }) : ''].filter(Boolean).join(' · ');
    const isRouter = p.persistent === true || platform.toLowerCase() === 'router';
    return `
      <div class="account-card device-card${isRouter ? ' device-card-router' : ''}">
        <div class="device-card-layout">
          <div>
            <strong>${escapeHtml(name)}</strong>${isRouter ? ` <span class="device-badge">${escapeHtml(t('device_router_badge'))}</span>` : ''}
            <p class="plan-card-meta device-meta device-meta-first">${online ? '● ' : ''}${escapeHtml(connection)}${created ? ' · ' + escapeHtml(t('added_on', { date: created })) : ''}</p>
            ${technical ? `<p class="plan-card-meta device-meta">${escapeHtml(technical)}</p>` : ''}
            <p class="plan-card-meta device-meta">${escapeHtml(t('tunnel_ip', { ip, id: short }))}</p>
            <p class="plan-card-meta device-meta">${escapeHtml(t('shield_blocked', { count: blocked }))}</p>
          </div>
          <div class="device-actions">
            <button type="button" class="btn btn-outline btn-sm" data-action="rename-peer" data-peer-id="${escapeHtml(id)}" data-peer-name="${escapeHtml(friendlyName)}" data-peer-fallback="${escapeHtml(fallbackName)}">${escapeHtml(t('rename'))}</button>
            <button type="button" class="btn btn-outline btn-sm" data-action="revoke-peer" data-peer-id="${escapeHtml(id)}" data-peer-name="${escapeHtml(name)}">${escapeHtml(t('revoke'))}</button>
          </div>
        </div>
      </div>`;
  }).join('');
  return `
    ${renderFlash()}
    <section class="account-section">
      <div class="account-section-header">
        <div>
          <h1>${escapeHtml(t('devices_title'))}</h1>
          <p>${escapeHtml(t('devices_sub'))}</p>
        </div>
        <button type="button" class="btn btn-outline btn-sm" data-action="refresh-peers">${escapeHtml(t('refresh'))}</button>
      </div>
      ${!peersLoaded ? `<p class="account-loading">${escapeHtml(t('devices_loading'))}</p>` : ''}
      ${peersLoaded && !peersCache.length && !routerConfig?.hasResult() ? `<div class="account-card"><p>${escapeHtml(t('devices_none'))}</p></div>` : ''}
      ${rows}
      ${routerConfig ? routerConfig.renderSection(peersCache, peersLoaded) : ''}
    </section>
  `;
}

function renderSecurity() {
  return `
          <li>${t('security_stealth', null, { html: true })}</li>
    <section class="account-section">
      <div class="account-section-header">
        <div>
          <h1>${t('security_title', null, { html: true })}</h1>
          <p>${escapeHtml(t('security_sub'))}</p>
        </div>
      </div>
      <div class="account-card">
        <ul class="upgrade-features">
          <li>${escapeHtml(t('security_wireguard'))}</li>
          <li>${t('security_shield', null, { html: true })}</li>
          <li>${t('security_stealth', null, { html: true })}</li>
          <li>${escapeHtml(t('security_killswitch'))}</li>
          <li>${escapeHtml(t('security_split'))}</li>
          <li>${escapeHtml(t('security_logs'))}</li>
          <li>${escapeHtml(t('security_payments'))}</li>
          <li><a href="/canary.txt">${escapeHtml(t('security_canary'))}</a> · <a href="/privacy">${escapeHtml(t('security_privacy'))}</a> · <a href="/terms">${escapeHtml(t('security_terms'))}</a></li>
        </ul>
        <div class="account-actions">
          <a class="btn btn-outline" href="/#transparency">${escapeHtml(t('security_transparency'))}</a>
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
  if (lastRenderedPath === '/devices' && path !== '/devices') routerConfig?.reset();
  if (path === '/devices') routerConfig?.captureForm();
  lastRenderedPath = path;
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
      if (!referralLoaded) {
        referralLoaded = true;
        fetchReferral().then((info) => {
          referralInfo = info;
          if (route() === '/subscription') render();
        }).catch(() => {});
      }
      if (!giftsLoaded) {
        giftsLoaded = true;
        fetchGiftOrders().then((orders) => {
          giftOrders = orders;
          if (route() === '/subscription') render();
        }).catch(() => {});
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
          showFlash(t('devices_load_failed'), 'error');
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
  if (path === '/devices') {
    routerConfig?.afterRender();
    ensureRouterConfig();
  }
  if (!methodsLoaded && (path === '/' || path === '' || path === '/subscription')) {
    methodsLoaded = true;
    refreshPaymentMethods().catch(() => {}).then(() => {
      const now = route();
      if (hasStablecoinChoice(currentPaymentChoices()) && (now === '/' || now === '' || now === '/subscription')) render();
    });
  }
  if (checkoutInProgress()) {
    const delay = statusPollDelayMs(billingStatus?.poll_after_seconds);
    billingPollTimer = window.setTimeout(async () => {
      if (!auth.currentUser || !checkoutInProgress()) return;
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

    if (action === 'referral-copy') {
      const code = referralInfo?.code || '';
      if (!code) return;
      try {
        await navigator.clipboard.writeText(code);
        referralCopied = true;
        render();
        window.setTimeout(() => { referralCopied = false; if (route() === '/subscription') render(); }, 2000);
      } catch {
        referralMessage = t('referral_unavailable');
        render();
      }
      return;
    }
    if (action === 'referral-apply') {
      const input = document.getElementById('referralCodeInput');
      referralInput = input ? input.value : '';
      btn.disabled = true;
      try {
        await applyReferral(referralInput);
        referralMessage = t('referral_saved');
        referralInfo = await fetchReferral().catch(() => referralInfo);
      } catch (err) {
        if (isBillingSessionExpired(err)) throw err;
        referralMessage = codeErrorText(err, 'referral_', 'referral_unavailable');
      }
      render();
      return;
    }
    if (action === 'gift-checkout') {
      btn.disabled = true;
      btn.textContent = t('gift_starting');
      giftMessage = '';
      const choice = resolvePaymentChoice(paymentChoice, currentPaymentChoices());
      try {
        await startGiftCheckout(choice, btn.dataset.planId || 'premium_monthly');
        giftMessage = t('gift_checkout_opened');
        giftOrders = await fetchGiftOrders().catch(() => giftOrders);
      } catch (err) {
        if (isBillingSessionExpired(err)) throw err;
        giftMessage = accountBillingErrorText(err, 'gift_checkout_failed');
      }
      render();
      return;
    }
    if (action === 'gift-claim') {
      const orderId = btn.dataset.giftId || '';
      if (!orderId) return;
      btn.disabled = true;
      btn.textContent = t('gift_revealing');
      giftMessage = '';
      try {
        const claimed = await claimGiftOrder(orderId);
        revealedGift = claimed;
        giftCopied = false;
        giftOrders = await fetchGiftOrders().catch(() => giftOrders);
      } catch (err) {
        if (isBillingSessionExpired(err)) throw err;
        giftMessage = codeErrorText(err, 'gift_', 'gift_claim_failed');
      }
      render();
      return;
    }
    if (action === 'gift-copy') {
      const code = revealedGift?.code || '';
      if (!code) return;
      try {
        await navigator.clipboard.writeText(code);
        giftCopied = true;
        render();
        window.setTimeout(() => { giftCopied = false; if (route() === '/subscription') render(); }, 2000);
      } catch {
        giftMessage = t('gift_copy_failed');
        render();
      }
      return;
    }
    if (action === 'gift-refresh') {
      btn.disabled = true;
      giftMessage = '';
      try {
        giftOrders = await fetchGiftOrders();
      } catch (err) {
        if (isBillingSessionExpired(err)) throw err;
        giftMessage = accountBillingErrorText(err, 'gift_list_failed');
      }
      render();
      return;
    }
    if (action === 'voucher-redeem') {
      const input = document.getElementById('voucherCodeInput');
      voucherInput = input ? input.value : '';
      btn.disabled = true;
      try {
        const result = await redeemVoucher(voucherInput);
        voucherMessage = result?.capped ? t('voucher_done_capped') : t('voucher_done', { days: String(result?.days ?? '') });
        voucherInput = '';
        await refreshBilling().catch(() => {});
      } catch (err) {
        if (isBillingSessionExpired(err)) throw err;
        voucherMessage = codeErrorText(err, 'voucher_', 'voucher_unavailable');
      }
      render();
      return;
    }
    if (action === 'checkout') {
      btn.disabled = true;
      btn.textContent = t('starting_checkout');
      const choice = resolvePaymentChoice(paymentChoice, currentPaymentChoices());
      await startPremiumCheckout(choice, btn.dataset.planId || 'premium_monthly');
      checkoutOpenedAt = Date.now();
      btn.disabled = false;
      await refreshBilling().catch(() => {});
      render();
      return;
    }
    if (action === 'pay-choice') {
      paymentChoice = resolvePaymentChoice(btn.dataset.payChoice, currentPaymentChoices());
      render();
      return;
    }
    if (action === 'cancel') {
      if (!confirm(t('confirm_cancel'))) return;
      btn.disabled = true;
      await cancelSubscription();
      showFlash(t('cancel_done'), 'ok');
      await refreshBilling();
      render();
      return;
    }
    if (action === 'waitlist-leave') {
      btn.disabled = true;
      try {
        await leaveWaitlist();
        waitlistState = { joined: false };
        showFlash(t('waitlist_left_flash'), 'ok');
        waitlistError = "";
      } catch (err) {
        if (isBillingSessionExpired(err)) throw err;
        showFlash(t('waitlist_leave_failed'), 'error');
      }
      render();
      return;
    }
    if (action === 'reset-password') {
      const user = auth.currentUser;
      if (!user?.email) return;
      await sendPasswordResetEmail(user.email);
      showFlash(t('reset_sent'), 'ok');
      render();
      return;
    }
    if (action === 'delete-account') {
      const playNote = activePlaySubscription(billingStatus)
        ? `\n\n${t('confirm_delete_play')}`
        : '';
      if (!confirm(`${t('confirm_delete')}${playNote}`)) return;
      const { password, turnstileToken } = await confirmSensitiveAction(t('confirm_delete_label'));
      btn.disabled = true;
      btn.textContent = t('deleting');
      await deleteCurrentAccount({ password, turnstileToken });
      window.location.replace('/?account_deleted=1');
      return;
    }
    if (action === 'logout-all') {
      if (!confirm(t('confirm_signout_all'))) return;
      const { password, turnstileToken } = await confirmSensitiveAction(t('confirm_signout_all_label'));
      btn.disabled = true;
      await logoutAllSessions({ password, turnstileToken });
      window.location.href = '/';
      return;
    }
    if (action.startsWith('router-')) {
      if (routerConfig) await routerConfig.handleAction(action, peersCache);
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
      const name = btn.dataset.peerName || t('this_device');
      if (!peerId || !confirm(t('confirm_revoke', { name }))) return;
      btn.disabled = true;
      await revokePeer(peerId);
      peersCache = peersCache.filter((p) => (p.id || p.peer_id) !== peerId);
      routerConfig?.onPeerRevoked(peerId);
      showFlash(t('revoked_flash', { name }), 'ok');
      render();
      return;
    }
    if (action === 'rename-peer') {
      const peerId = btn.dataset.peerId;
      if (!peerId) return;
      const current = btn.dataset.peerName || '';
      const suggestion = btn.dataset.peerFallback || t('my_device');
      const name = window.prompt(t('rename_prompt'), current || suggestion);
      if (name === null) return;
      const cleaned = name.trim().slice(0, 80);
      btn.disabled = true;
      const updated = await updatePeerMetadata(peerId, { device_name: cleaned });
      peersCache = peersCache.map((p) => (p.id || p.peer_id) === peerId ? { ...p, ...updated } : p);
      showFlash(cleaned ? t('renamed_flash') : t('rename_cleared_flash'), 'ok');
      render();
      return;
    }
    if (action === 'signout') {
      await signOutHandler();
      window.location.href = '/';
    }
  } catch (err) {
    const billingAction = action === 'checkout' || action === 'cancel';
    const stable = resolvePaymentChoice(paymentChoice, currentPaymentChoices()) !== 'bitcoin';
    showFlash(billingAction
      ? accountBillingErrorText(err, action === 'cancel' ? 'billing_cancel_failed' : stable ? 'stablecoin_checkout_failed' : 'billing_checkout_failed')
      : deviceActionErrorText(action, err), 'error');
    render();
  }
}

// Device actions show plain sentences only, never server text or status codes.
function deviceActionErrorText(action, err) {
  if (action.startsWith('router-')) return t('generic_error');
  if (action === 'revoke-peer' || action === 'rename-peer') {
    if (err && err.status === 401) return t('billing_session_expired');
    if (err && !err.status) return t('devices_network_error');
    return t(action === 'revoke-peer' ? 'revoke_failed' : 'rename_failed');
  }
  return t('generic_error');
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
  if (!confirm(t('confirm_signout_all'))) return;
  try {
    const { password, turnstileToken } = await confirmSensitiveAction(t('confirm_signout_all_label'));
    await logoutAllSessions({ password, turnstileToken });
    window.location.href = '/';
  } catch (err) {
    showFlash(err.message || t('signout_all_failed'), 'error');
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
    routerConfig?.reset();
    methodsLoaded = false;
    paymentMethods = null;
    paymentChoice = 'bitcoin';
    checkoutOpenedAt = 0;
    giftOrders = [];
    giftsLoaded = false;
    giftMessage = '';
    revealedGift = null;
    giftCopied = false;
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
    purchaseHistoryError = accountBillingErrorText(err, 'status_load_failed');
    showFlash(purchaseHistoryError, 'error');
    billingStatus = { is_premium: false, tier: 'inactive', status: 'unknown' };
  }
  render();
  shell.hidden = false;
  if (boot) boot.hidden = true;
});

onLangChange(() => {
  applyStaticCopy();
  if (auth.currentUser) render();
});
