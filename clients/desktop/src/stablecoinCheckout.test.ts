import { describe, it, expect } from 'vitest';
import app from './App.tsx?raw';
import tauriConf from '../src-tauri/tauri.conf.json?raw';
import caps from '../src-tauri/capabilities/default.json?raw';
import {
  ALLOWED_STABLECOIN_CHECKOUT_PREFIXES,
  isAllowedStablecoinCheckoutUrl,
  paymentChoicesFromMethods,
  hasStablecoinChoice,
  resolvePaymentChoice,
  subscribeFieldsForChoice,
  paymentReviewCopyKey,
  statusPollDelayMs,
} from './stablecoinCheckout';
import { BILLING_COPY } from './billingCopy';


describe('Linux app stablecoin allowlist (B9)', () => {
  it('allows only the exact https://moonpay.hel.io/charge/ prefix', () => {
    expect([...ALLOWED_STABLECOIN_CHECKOUT_PREFIXES]).toEqual(['https://moonpay.hel.io/charge/']);
    expect(isAllowedStablecoinCheckoutUrl('https://moonpay.hel.io/charge/abc123')).toBe(true);
    for (const bad of [
      'https://moonpay.hel.io/charge/',
      'http://moonpay.hel.io/charge/abc',
      'https://moonpay.hel.io.evil.example/charge/abc',
      'https://evil.example/?u=https://moonpay.hel.io/charge/abc',
      'https://app.hel.io/charge/abc',
      'https://moonpay.hel.io/charges/abc',
      'https://MOONPAY.HEL.IO/charge/abc',
      ' https://moonpay.hel.io/charge/abc',
      'javascript:alert(1)',
      'https://btcpay-mainnet.veritasvpn.cloud/i/abc',
      '',
      undefined,
      null,
    ]) {
      expect(isAllowedStablecoinCheckoutUrl(bad), String(bad)).toBe(false);
    }
  });

  it('opens MoonPay through the opener plugin only after the allowlist, and keeps the frame BTCPay-only', () => {
    expect(app).toMatch(/if \(!isAllowedStablecoinCheckoutUrl\(data\.checkout_url\)\)/);
    expect(app).toMatch(/invoke\("plugin:opener\|open_url", \{ url: data\.checkout_url \}\)/);
    expect(app).toMatch(/if \(!isAllowedBtcpayCheckoutUrl\(data\.checkout_url\)\)/);
    const conf = JSON.parse(tauriConf);
    const csp: string = conf.app.security.csp;
    const frameSrc = csp.split(';').map((s) => s.trim()).find((s) => s.startsWith('frame-src')) || '';
    expect(frameSrc).not.toMatch(/hel\.io|moonpay/);
    expect(csp).not.toMatch(/hel\.io|moonpay/);
    const capsText: string = caps;
    expect(capsText).toMatch(/"opener:default"/);
  });
});

describe('Linux app payment choices from /methods (B9)', () => {
  it('offers stablecoins only when ready', () => {
    expect(paymentChoicesFromMethods({ bitcoin: 'ready', usdc: 'off', usdt: 'off' })).toEqual(['bitcoin']);
    expect(paymentChoicesFromMethods({ bitcoin: 'ready', usdc: 'ready', usdt: 'ready' })).toEqual(['bitcoin', 'usdc', 'usdt']);
    expect(paymentChoicesFromMethods({ bitcoin: 'ready', usdc: 'off', usdt: 'ready' })).toEqual(['bitcoin', 'usdt']);
    expect(paymentChoicesFromMethods({ bitcoin: 'syncing', usdc: 'ready', usdt: 'off' })).toEqual(['bitcoin', 'usdc']);
    expect(paymentChoicesFromMethods({ bitcoin: 'off', usdc: 'ready', usdt: 'ready' })).toEqual(['usdc', 'usdt']);
    expect(paymentChoicesFromMethods(null)).toEqual(['bitcoin']);
    expect(paymentChoicesFromMethods({ usdc: 'READY' })).toEqual(['bitcoin']);
    expect(hasStablecoinChoice(['bitcoin'])).toBe(false);
    expect(hasStablecoinChoice(['bitcoin', 'usdc'])).toBe(true);
    expect(resolvePaymentChoice('usdc', ['bitcoin'])).toBe('bitcoin');
    expect(resolvePaymentChoice('usdt', ['bitcoin', 'usdt'])).toBe('usdt');
    expect(subscribeFieldsForChoice('bitcoin')).toEqual({ payment_method: 'btcpay' });
    expect(subscribeFieldsForChoice('usdc')).toEqual({ payment_method: 'moonpay', asset: 'usdc' });
    expect(subscribeFieldsForChoice('usdt')).toEqual({ payment_method: 'moonpay', asset: 'usdt' });
  });

  it('renders the choice only when a stablecoin is offered', () => {
    expect(app).toMatch(/\{hasStablecoinChoice\(paymentChoices\) && \(/);
  });
});

describe('Linux app overpayment and review sentences (B9)', () => {
  it('matches plan B7 in EN and ES', () => {
    expect(BILLING_COPY.en.review_overpaid).toBe('We received more than the price. Your Premium time was added once. Overpayments are not refunded automatically. If you have a question, contact us at contact@veritasvpn.cloud.');
    expect(BILLING_COPY.es.review_overpaid).toBe('Recibimos más del precio. Tu tiempo Premium se añadió una sola vez. Los pagos en exceso no se reembolsan automáticamente. Si tienes alguna pregunta, escríbenos a contact@veritasvpn.cloud.');
    expect(BILLING_COPY.en.review_unmatched).toBe('We received a payment we could not match to your order. Please contact us at contact@veritasvpn.cloud.');
    expect(BILLING_COPY.es.review_unmatched).toBe('Recibimos un pago que no pudimos asociar a tu pedido. Escríbenos a contact@veritasvpn.cloud.');
    expect(BILLING_COPY.en.pay_choice_stablecoin_note).toBe('Pay from a Solana wallet. No email needed.');
    expect(BILLING_COPY.es.pay_choice_stablecoin_note).toBe('Paga desde una billetera de Solana. No necesitas correo electrónico.');
    expect(paymentReviewCopyKey('overpaid')).toBe('review_overpaid');
    expect(paymentReviewCopyKey('unmatched')).toBe('review_unmatched');
    for (const none of ['none', '', undefined, null, 'OVERPAID', '__proto__']) {
      expect(paymentReviewCopyKey(none)).toBeNull();
    }
  });

  it('polls with poll_after_seconds between 3 and 30 seconds', () => {
    expect(statusPollDelayMs(15)).toBe(15000);
    expect(statusPollDelayMs(1)).toBe(3000);
    expect(statusPollDelayMs(90)).toBe(30000);
    expect(statusPollDelayMs(undefined)).toBe(3000);
  });
});
