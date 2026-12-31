import { getIdToken, requireAuthOrOpenModal, auth, forceSignOutOnExpiry } from './auth.js?v=cookieBootstrap1';
import { BILLING_API } from './config.js';
import { BillingError, billingErrorSentence, billingReasonSentence, isBillingSessionExpired } from './billing-copy.js';
import { earlyRenewalState, formatExtendBlockMessage } from './early-renewal.js';
import {
  isAllowedBitcoinCheckoutUrl,
  isAllowedStablecoinCheckoutUrl,
  subscribeFieldsForChoice,
} from './stablecoin-checkout.js';

export { billingErrorSentence, isBillingSessionExpired };

async function api(path, options = {}, fallback) {
  let token;
  try {
    token = await getIdToken();
  } catch {
    token = null;
  }
  if (!token) {
    forceSignOutOnExpiry();
    throw new BillingError('session_expired');
  }
  const method = options.method || 'GET';
  const headers = {
    Authorization: `Bearer ${token}`,
    ...(options.headers || {}),
  };
  if (method !== 'GET' && method !== 'HEAD') {
    headers['Content-Type'] = 'application/json';
  }
  let res;
  try {
    res = await fetch(`${BILLING_API}${path}`, {
      ...options,
      method,
      headers,
    });
  } catch {
    // Network failure: no server text, just the plain fallback sentence.
    throw new BillingError('', fallback);
  }
  if (res.status === 401) {
    forceSignOutOnExpiry();
    throw new BillingError('session_expired');
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new BillingError(data && data.reason, fallback);
  }
  return data;
}

export async function fetchBillingStatus() {
  return api('/api/v1/billing/status', {}, 'We could not load your subscription. Please try again in a few minutes.');
}

export function hasPendingBitcoinConfirmation(status) {
  return ['awaiting_payment', 'awaiting_confirmation', 'checking'].includes(status?.payment_state);
}

// Opens a checkout page in a new tab by top-level navigation. No frame and no
// third-party script are used. The new tab gets no handle back to this page.
function openCheckoutTab(url) {
  const link = document.createElement('a');
  link.href = url;
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  link.hidden = true;
  document.body.appendChild(link);
  link.click();
  link.remove();
}

/**
 * Starts a Premium checkout and opens it in a new tab.
 * choice: 'bitcoin' (default), 'usdc' or 'usdt'. Stablecoin choices ask
 * billing-svc for a MoonPay checkout. Only allowlisted URLs are opened;
 * anything else throws and nothing is opened.
 */
export async function startPremiumCheckout(choice = 'bitcoin', planId = 'premium_monthly') {
  const stablecoin = choice === 'usdc' || choice === 'usdt';
  const fields = subscribeFieldsForChoice(choice);
  const data = await api('/api/v1/billing/subscribe', {
    method: 'POST',
    body: JSON.stringify({ tier: 'premium', ...fields, plan_id: planId, return_target: 'web' }),
  }, stablecoin
    ? 'We could not start the USDC or USDT checkout. Please try again in a few minutes.'
    : 'We could not start the Bitcoin checkout. Please try again in a few minutes.');
  const checkoutUrl = typeof data.checkout_url === 'string' ? data.checkout_url : '';
  const allowed = stablecoin
    ? isAllowedStablecoinCheckoutUrl(checkoutUrl)
    : isAllowedBitcoinCheckoutUrl(checkoutUrl);
  if (!allowed) {
    // Plain sentence chosen here; nothing is opened.
    throw new BillingError('checkout_not_opened');
  }
  openCheckoutTab(checkoutUrl);
  return { stablecoin };
}

// Payment options for the signed-in account (plan B7/B9). A failure means
// "Bitcoin only", which is how the page behaved before.
export async function fetchBillingMethods() {
  return api('/api/v1/billing/methods', {}, 'We could not load your subscription. Please try again in a few minutes.');
}

export async function cancelSubscription() {
  return api('/api/v1/billing/cancel', { method: 'POST', body: '{}' }, 'We could not cancel your subscription. Please try again in a few minutes.');
}

function setPlanBadge(status) {
  const badge = document.getElementById('navPlanBadge');
  if (!badge) return;
  if (!status) {
    badge.hidden = true;
    return;
  }
  badge.hidden = false;
  badge.textContent = status.is_premium ? 'Premium' : hasPendingBitcoinConfirmation(status) ? 'Payment pending' : 'No subscription';
  badge.classList.toggle('is-premium', Boolean(status.is_premium));
}

function formatHomeDate(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleDateString('en', { year: 'numeric', month: 'short', day: 'numeric' });
}

function translateHomeRenewal(key, vars) {
  const copy = {
    extend_cap_reached: 'You already have Premium until {date}. You can add more time from {available_from}.',
    billing_renew_too_far: billingReasonSentence('renew_too_far'),
    billing_play_auto_renewing: billingReasonSentence('play_auto_renewing'),
    billing_play_on_hold: billingReasonSentence('play_on_hold'),
    billing_payment_confirming: billingReasonSentence('payment_confirming'),
    billing_generic: billingReasonSentence(''),
  };
  let text = copy[key] || copy.billing_generic;
  if (vars) {
    for (const [k, v] of Object.entries(vars)) text = text.split('{' + k + '}').join(String(v));
  }
  return text;
}

function setPricingRenewalUI(status) {
  const buttons = document.querySelectorAll('[data-billing-checkout]');
  if (!status) {
    buttons.forEach((btn) => {
      if (btn.dataset.defaultLabel) btn.textContent = btn.dataset.defaultLabel;
      btn.hidden = false;
      showCheckoutNotice(btn, '');
    });
    return;
  }
  const state = earlyRenewalState(status);
  let note = '';
  if (state.blockReason) {
    note = formatExtendBlockMessage(status, translateHomeRenewal, formatHomeDate);
  } else if (state.isPremium && state.canExtend) {
    const endDate = formatHomeDate(status.current_period_end);
    const parts = [];
    if (state.pendingExtension) parts.push('Extra time payment pending.');
    if (endDate) parts.push('New time starts on ' + endDate + '.');
    note = parts.join(' ');
  }
  buttons.forEach((btn) => {
    if (!btn.dataset.defaultLabel) btn.dataset.defaultLabel = btn.textContent;
    btn.hidden = !state.showCheckout;
    if (state.isPremium && state.canExtend) {
      btn.textContent = 'Add more time';
    } else if (btn.dataset.defaultLabel) {
      btn.textContent = btn.dataset.defaultLabel;
    }
    showCheckoutNotice(btn, note, !state.blockReason);
  });
}

async function refreshStatus() {
  if (!auth.currentUser) {
    setPlanBadge(null);
    setPricingRenewalUI(null);
    return;
  }
  try {
    const status = await fetchBillingStatus();
    setPlanBadge(status);
    setPricingRenewalUI(status);
  } catch (err) {
    if (isBillingSessionExpired(err)) return;
    console.warn('billing status:', err);
    setPlanBadge({ is_premium: false });
    setPricingRenewalUI(null);
  }
}

function initPricingPlanSelector() {
  const options = document.querySelectorAll('.pricing-plan-option');
  const checkout = document.querySelector('[data-billing-checkout]');
  const price = document.querySelector('.pricing-price .price-value');
  const period = document.querySelector('.pricing-price .period');
  options.forEach((option) => option.addEventListener('click', () => {
    options.forEach((item) => item.classList.toggle('is-selected', item === option));
    const annual = option.dataset.planId === 'premium_annual';
    if (checkout) checkout.dataset.planId = option.dataset.planId;
    if (price) price.textContent = annual ? '30' : '3';
    if (period) period.textContent = annual ? 'USD / year' : 'USD / month';
  }));
}

// Checkout errors are shown in a notice under the payment buttons (the same
// style as the sign-in form's error line) instead of a browser pop-up.
function showCheckoutNotice(btn, message, info = false) {
  const actions = btn.closest('.pricing-payment-actions') || btn.parentElement;
  if (!actions || !actions.parentElement) return;
  let notice = actions.parentElement.querySelector('[data-billing-notice]');
  if (!message) {
    if (notice) notice.hidden = true;
    return;
  }
  if (!notice) {
    notice = document.createElement('p');
    notice.setAttribute('data-billing-notice', '');
    actions.insertAdjacentElement('afterend', notice);
  }
  notice.className = info ? 'pricing-fineprint' : 'auth-error pricing-fineprint';
  notice.setAttribute('role', info ? 'status' : 'alert');
  notice.textContent = message;
  notice.hidden = false;
}

export function initBillingUI() {
  document.querySelectorAll('[data-billing-checkout]').forEach((btn) => {
    btn.addEventListener('click', async (e) => {
      e.preventDefault();
      if (!requireAuthOrOpenModal('signin')) return;
      const original = btn.textContent;
      btn.disabled = true;
      btn.textContent = 'Starting checkout…';
      showCheckoutNotice(btn, '');
      try {
        await startPremiumCheckout(btn.dataset.paymentMethod || 'btcpay', btn.dataset.planId || 'premium_monthly');
      } catch (err) {
        showCheckoutNotice(btn, billingErrorSentence(err, 'We could not start the Bitcoin checkout. Please try again in a few minutes.'));
        btn.disabled = false;
        btn.textContent = original;
      }
    });
  });

  window.addEventListener('veritas-auth-changed', () => {
    refreshStatus();
  });

  initPricingPlanSelector();
  refreshStatus();
}

// Stablecoin checkout waitlist (plan B1). Account ID only; nothing is sent in the body.
export async function fetchWaitlist() {
  return api('/api/v1/billing/waitlist', {}, 'The waitlist could not be loaded right now. Please try again later.');
}

export async function joinWaitlist() {
  return api('/api/v1/billing/waitlist', { method: 'POST', body: '{}' }, 'We could not add you to the waitlist right now. Please try again later.');
}

export async function leaveWaitlist() {
  return api('/api/v1/billing/waitlist', { method: 'DELETE' }, 'We could not remove you from the waitlist right now. Please try again later.');
}

export async function fetchReferral() {
  return api('/api/v1/billing/referral', {}, 'We could not load your referral code. Please try again in a few minutes.');
}

export async function applyReferral(code) {
  return api('/api/v1/billing/referral/apply', { method: 'POST', body: JSON.stringify({ code }) }, 'We could not save that referral code. Please try again in a few minutes.');
}

export async function redeemVoucher(code) {
  return api('/api/v1/billing/vouchers/redeem', { method: 'POST', body: JSON.stringify({ code }) }, 'We could not redeem that code. Please try again in a few minutes.');
}

export async function startGiftCheckout(choice = 'bitcoin', planId = 'premium_monthly') {
  const stablecoin = choice === 'usdc' || choice === 'usdt';
  const fields = subscribeFieldsForChoice(choice);
  const data = await api('/api/v1/billing/gifts', {
    method: 'POST',
    body: JSON.stringify({ ...fields, plan_id: planId, return_target: 'web' }),
  }, 'We could not start the gift purchase. Please try again in a few minutes.');
  const checkoutUrl = typeof data.checkout_url === 'string' ? data.checkout_url : '';
  const allowed = stablecoin
    ? isAllowedStablecoinCheckoutUrl(checkoutUrl)
    : isAllowedBitcoinCheckoutUrl(checkoutUrl);
  if (!allowed) {
    throw new BillingError('checkout_not_opened');
  }
  openCheckoutTab(checkoutUrl);
  return { id: data.id || '', stablecoin };
}

export async function fetchGiftOrders() {
  const data = await api('/api/v1/billing/gifts', {}, 'We could not load your gift codes. Please try again in a few minutes.');
  return Array.isArray(data?.gifts) ? data.gifts : [];
}

export async function claimGiftOrder(orderId) {
  const id = encodeURIComponent(String(orderId || ''));
  return api(`/api/v1/billing/gifts/${id}/claim`, { method: 'POST', body: '{}' }, 'We could not reveal that gift code right now. Please try again in a few minutes.');
}
