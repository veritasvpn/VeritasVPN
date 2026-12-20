import test from 'node:test';
import assert from 'node:assert/strict';
import { earlyRenewalState, formatExtendBlockMessage } from './early-renewal.js';
import ACCOUNT_COPY_EN from './account-copy.en.js';
import ACCOUNT_COPY_ES from './account-copy.es.js';

function makeT(copy) {
  return (key, vars) => {
    let text = copy[key] ?? '';
    if (vars) {
      for (const [k, v] of Object.entries(vars)) text = text.split(`{${k}}`).join(String(v));
    }
    return text;
  };
}

function fmtDate(locale) {
  return (iso) => {
    if (!iso) return '';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '';
    return d.toLocaleDateString(locale, { year: 'numeric', month: 'short', day: 'numeric', timeZone: 'UTC' });
  };
}

test('can_extend true shows checkout for active Premium', () => {
  const st = earlyRenewalState({
    is_premium: true,
    can_extend: true,
    extend_block_reason: '',
    extend_available_from: null,
    pending_extension: false,
    payment_state: 'settled',
  });
  assert.equal(st.canExtend, true);
  assert.equal(st.showCheckout, true);
  assert.equal(st.blockReason, '');
  assert.equal(st.pendingExtension, false);
});

test('pending_extension true with unpaid checkout still allows extending and marks pending', () => {
  const st = earlyRenewalState({
    is_premium: true,
    can_extend: true,
    extend_block_reason: '',
    extend_available_from: null,
    pending_extension: true,
    payment_state: 'awaiting_payment',
  });
  assert.equal(st.canExtend, true);
  assert.equal(st.showCheckout, true);
  assert.equal(st.pendingExtension, true);
});

test('blocked states hide checkout and return exact EN and ES sentences', () => {
  const cases = [
    {
      reason: 'play_auto_renewing',
      status: { is_premium: true, can_extend: false, extend_block_reason: 'play_auto_renewing', extend_available_from: null },
      enSub: 'Google Play',
      esSub: 'Google Play',
    },
    {
      reason: 'play_on_hold',
      status: { is_premium: false, can_extend: false, extend_block_reason: 'play_on_hold', extend_available_from: null },
      enSub: 'on hold',
      esSub: 'en espera',
    },
    {
      reason: 'payment_confirming',
      status: { is_premium: true, can_extend: false, extend_block_reason: 'payment_confirming', pending_extension: true, payment_state: 'awaiting_confirmation' },
      enSub: 'still being confirmed',
      esSub: 'se está confirmando',
    },
  ];
  for (const tc of cases) {
    const st = earlyRenewalState(tc.status);
    assert.equal(st.showCheckout, false, tc.reason);
    assert.equal(st.blockReason, tc.reason);
    const enMsg = formatExtendBlockMessage(tc.status, makeT(ACCOUNT_COPY_EN), fmtDate('en'));
    const esMsg = formatExtendBlockMessage(tc.status, makeT(ACCOUNT_COPY_ES), fmtDate('es-419'));
    assert.ok(enMsg.includes(tc.enSub), `EN ${tc.reason}: ${enMsg}`);
    assert.ok(esMsg.includes(tc.esSub), `ES ${tc.reason}: ${esMsg}`);
  }
});

test('cap reached formats current end date and extend_available_from in EN and ES', () => {
  const status = {
    is_premium: true,
    can_extend: false,
    extend_block_reason: 'renew_too_far',
    current_period_end: '2029-04-01T00:00:00Z',
    extend_available_from: '2027-04-02T00:00:00Z',
  };
  const st = earlyRenewalState(status);
  assert.equal(st.showCheckout, false);
  assert.equal(st.blockReason, 'renew_too_far');
  assert.equal(st.availableFrom, '2027-04-02T00:00:00Z');

  const enMsg = formatExtendBlockMessage(status, makeT(ACCOUNT_COPY_EN), fmtDate('en'));
  const esMsg = formatExtendBlockMessage(status, makeT(ACCOUNT_COPY_ES), fmtDate('es-419'));
  assert.ok(enMsg.startsWith('You already have Premium until '), enMsg);
  assert.ok(enMsg.includes('You can add more time from '), enMsg);
  assert.ok(enMsg.includes('2029') && enMsg.includes('2027'), enMsg);
  assert.ok(esMsg.startsWith('Ya tienes Premium hasta el '), esMsg);
  assert.ok(esMsg.includes('Podrás añadir más tiempo a partir del '), esMsg);
  assert.ok(esMsg.includes('2029') && esMsg.includes('2027'), esMsg);
});

test('pre-B3 server response without can_extend degrades gracefully', () => {
  const activeNotCanceled = earlyRenewalState({ is_premium: true, cancel_at_period_end: false, payment_state: 'settled' });
  assert.equal(activeNotCanceled.canExtend, false);
  assert.equal(activeNotCanceled.showCheckout, false);

  const activeCanceled = earlyRenewalState({ is_premium: true, cancel_at_period_end: true, payment_state: 'settled' });
  assert.equal(activeCanceled.canExtend, true);
  assert.equal(activeCanceled.showCheckout, true);
});
