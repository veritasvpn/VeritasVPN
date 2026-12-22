import { describe, it, expect, beforeEach, vi } from 'vitest';
import {
  BILLING_COPY,
  LANG_STORAGE_KEY,
  bt,
  getBillingLang,
  pickBillingLang,
  setBillingLang,
} from './billingCopy';
import { BillingResponseError, billingErrorMessage } from './billingErrors';

const placeholders = (s: string) => (s.match(/\{[a-z_]+\}/g) || []).sort().join(',');
const BRAND_OR_TOKEN = new Set(['premium', 'plan_title', 'pay_choice_bitcoin', 'pay_choice_usdc', 'pay_choice_usdt']);

describe('billing copy parity (B2c)', () => {
  it('EN and ES have exactly the same keys', () => {
    expect(Object.keys(BILLING_COPY.es).sort()).toEqual(Object.keys(BILLING_COPY.en).sort());
  });

  it('no value is empty and placeholders match', () => {
    for (const key of Object.keys(BILLING_COPY.en) as (keyof typeof BILLING_COPY.en)[]) {
      expect(BILLING_COPY.en[key].trim(), key).not.toBe('');
      expect(BILLING_COPY.es[key].trim(), key).not.toBe('');
      expect(placeholders(BILLING_COPY.es[key]), key).toBe(placeholders(BILLING_COPY.en[key]));
    }
  });

  it('Spanish differs from English except brand names', () => {
    for (const key of Object.keys(BILLING_COPY.en) as (keyof typeof BILLING_COPY.en)[]) {
      if (BRAND_OR_TOKEN.has(key)) continue;
      expect(BILLING_COPY.es[key], key).not.toBe(BILLING_COPY.en[key]);
    }
  });
});

describe('billing language choice (B2c)', () => {
  const store = new Map<string, string>();
  beforeEach(() => {
    store.clear();
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
    });
    setBillingLang('en');
    store.clear();
  });

  it('uses the saved choice before the system language', () => {
    expect(pickBillingLang('en', ['es-PY'])).toBe('en');
    expect(pickBillingLang('es', ['en-US'])).toBe('es');
  });

  it('defaults to Spanish when the system language starts with es', () => {
    expect(pickBillingLang(null, ['es-419'])).toBe('es');
    expect(pickBillingLang(null, 'ES')).toBe('es');
    expect(pickBillingLang('fr', ['en-GB'])).toBe('en');
    expect(pickBillingLang(null, [])).toBe('en');
  });

  it('saves the choice on this device and changes billing sentences', () => {
    setBillingLang('es');
    expect(store.get(LANG_STORAGE_KEY)).toBe('es');
    expect(getBillingLang()).toBe('es');
    expect(bt('pay_with_bitcoin')).toBe('Pagar con Bitcoin');
    expect(bt('expires_on', { date: '1 ene 2027' })).toBe('Vence el 1 ene 2027');
    const err = new BillingResponseError(503, 'bitcoin_syncing', 'checkout');
    expect(billingErrorMessage(err, 'checkout')).toBe(BILLING_COPY.es.bitcoin_syncing);
    setBillingLang('en');
    expect(store.get(LANG_STORAGE_KEY)).toBe('en');
    expect(billingErrorMessage(err, 'checkout')).toBe(BILLING_COPY.en.bitcoin_syncing);
  });
});

describe('stablecoin checkout disabled copy', () => {
  it('says checkout is temporarily unavailable, not that it is not open yet', () => {
    expect(BILLING_COPY.en.stablecoin_off).toBe(
      'USDC and USDT checkout is temporarily unavailable. Please try again later or contact contact@veritasvpn.cloud.',
    );
    expect(BILLING_COPY.es.stablecoin_off).toBe(
      'El pago con USDC y USDT no está disponible temporalmente. Inténtalo de nuevo más tarde o escríbenos a contact@veritasvpn.cloud.',
    );
    setBillingLang('es');
    expect(billingErrorMessage(new BillingResponseError(400, 'stablecoin_off', 'checkout'), 'checkout')).toBe(BILLING_COPY.es.stablecoin_off);
    setBillingLang('en');
    expect(billingErrorMessage(new BillingResponseError(400, 'stablecoin_off', 'checkout'), 'checkout')).toBe(BILLING_COPY.en.stablecoin_off);
  });
});
