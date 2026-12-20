import { getIdToken, requireAuthOrOpenModal, auth, forceSignOutOnExpiry } from './auth.js?v=cookieBootstrap1';
import { BILLING_API } from './config.js';
import { BillingError, billingErrorSentence, isBillingSessionExpired } from './billing-copy.js';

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

export async function startPremiumCheckout(paymentMethod = 'btcpay', planId = 'premium_monthly') {
  const data = await api('/api/v1/billing/subscribe', {
    method: 'POST',
    body: JSON.stringify({ tier: 'premium', payment_method: paymentMethod, plan_id: planId, return_target: 'web' }),
  }, 'We could not start the Bitcoin checkout. Please try again in a few minutes.');
  const checkoutUrl = typeof data.checkout_url === 'string' ? data.checkout_url : '';
  const allowed =
    checkoutUrl.startsWith('https://btcpay-mainnet.veritasvpn.cloud/') ||
    checkoutUrl.startsWith('https://btcpay.veritasvpn.cloud/');
  if (!allowed) {
    throw new BillingError('checkout_failed');
  }
  window.open(checkoutUrl, '_blank', 'noopener,noreferrer');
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

function setUpgradeButtonsVisible(visible) {
  document.querySelectorAll('[data-billing-checkout]').forEach((btn) => {
    btn.hidden = !visible;
  });
}

async function refreshStatus() {
  if (!auth.currentUser) {
    setPlanBadge(null);
    setUpgradeButtonsVisible(true);
    return;
  }
  try {
    const status = await fetchBillingStatus();
    setPlanBadge(status);
    setUpgradeButtonsVisible(!status.is_premium && !hasPendingBitcoinConfirmation(status));
  } catch (err) {
    if (isBillingSessionExpired(err)) return;
    console.warn('billing status:', err);
    setPlanBadge({ is_premium: false });
    setUpgradeButtonsVisible(true);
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
function showCheckoutNotice(btn, message) {
  const actions = btn.closest('.pricing-payment-actions') || btn.parentElement;
  if (!actions || !actions.parentElement) return;
  let notice = actions.parentElement.querySelector('[data-billing-notice]');
  if (!message) {
    if (notice) notice.hidden = true;
    return;
  }
  if (!notice) {
    notice = document.createElement('p');
    notice.className = 'auth-error pricing-fineprint';
    notice.setAttribute('data-billing-notice', '');
    notice.setAttribute('role', 'alert');
    actions.insertAdjacentElement('afterend', notice);
  }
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
