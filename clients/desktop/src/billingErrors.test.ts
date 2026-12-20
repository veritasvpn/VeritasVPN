import { describe, it, expect } from 'vitest';
import app from './App.tsx?raw';
import {
  BILLING_REASONS,
  BillingResponseError,
  billingErrorMessage,
  billingReasonSentence,
  paymentStateSentence,
  readBillingJson,
} from './billingErrors';
import { SERVER_UNREACHABLE_MESSAGE } from './errorMapper';

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

async function failure(response: Response, action: 'status' | 'checkout' | 'cancel'): Promise<unknown> {
  try {
    await readBillingJson(response, action);
  } catch (err) {
    return err;
  }
  throw new Error('expected failure');
}

describe('billing errors (B2)', () => {
  it('maps every server reason to a plain sentence', () => {
    expect(BILLING_REASONS).toHaveLength(12);
    for (const reason of BILLING_REASONS) {
      const sentence = billingReasonSentence(reason);
      expect(sentence).toBeTruthy();
      expect(sentence).toMatch(/\.$/);
      expect(sentence).not.toMatch(/\b\d{3}\b|btcpay|failed to/i);
    }
  });

  it('uses the reason sentence and never the server text', async () => {
    const err = await failure(jsonResponse(503, { error: 'only bitcoin (btcpay) payments are supported', reason: 'bitcoin_syncing' }), 'checkout');
    expect(err).toBeInstanceOf(BillingResponseError);
    const shown = billingErrorMessage(err, 'checkout');
    expect(shown).toBe(billingReasonSentence('bitcoin_syncing'));
    expect(shown).not.toContain('btcpay');
  });

  it('falls back to a plain sentence for unknown or missing reasons and old servers', async () => {
    const unknown = await failure(jsonResponse(400, { error: 'pq: relation missing', reason: 'weird_key' }), 'cancel');
    expect(billingErrorMessage(unknown, 'cancel')).toBe('Could not cancel your subscription. Please try again in a few minutes.');
    const old = await failure(jsonResponse(400, { error: 'failed to create checkout' }), 'checkout');
    const shown = billingErrorMessage(old, 'checkout');
    expect(shown).toBe('We could not start the Bitcoin checkout. Please try again in a few minutes.');
    expect(shown).not.toContain('failed to');
  });

  it('treats 401 as an ended session', async () => {
    const err = await failure(jsonResponse(401, { error: 'invalid token' }), 'status');
    expect(billingErrorMessage(err, 'status')).toBe('Your session expired. Please sign in again.');
  });

  it('shows the outage sentence for edge pages and 5xx without a reason', async () => {
    const edge = await failure(new Response('<html><title>502 Bad Gateway</title></html>', { status: 502 }), 'status');
    expect(billingErrorMessage(edge, 'status')).toBe(SERVER_UNREACHABLE_MESSAGE);
    const down = await failure(jsonResponse(500, {}), 'status');
    expect(billingErrorMessage(down, 'status')).toBe(SERVER_UNREACHABLE_MESSAGE);
  });

  it('returns the body for successful responses', async () => {
    const data = await readBillingJson<{ checkout_url: string }>(jsonResponse(201, { checkout_url: 'https://btcpay.veritasvpn.cloud/x' }), 'checkout');
    expect(data.checkout_url).toBe('https://btcpay.veritasvpn.cloud/x');
  });

  it('shows its own sentence for each payment state instead of payment_message', () => {
    expect(paymentStateSentence('awaiting_payment')).toBe('Waiting for your Bitcoin payment.');
    expect(paymentStateSentence('awaiting_confirmation')).toContain('Payment received.');
    expect(paymentStateSentence('checking')).not.toBe('');
  });

  it('billing screens do not render server text or payment_message', () => {
    expect(app).not.toContain('payment_message');
    expect(app).not.toMatch(/data\.error/);
    expect(app).not.toMatch(/status\.error/);
    expect(app).not.toMatch(/setBillingError\(toUserMessage/);
  });
});
