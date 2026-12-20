// Early renewal UI state shared by the homepage pricing card and account page (plan B4a).

const PENDING_STATES = new Set(['awaiting_payment', 'awaiting_confirmation', 'checking']);

export function hasPendingPayment(status) {
  return PENDING_STATES.has(status?.payment_state);
}

/**
 * Derive early-renewal UI flags from GET /api/v1/billing/status.
 * Degrades gracefully if talking to a pre-B3 server where can_extend is absent.
 */
export function earlyRenewalState(status) {
  const isPremium = Boolean(status?.is_premium);
  const blockReason = typeof status?.extend_block_reason === 'string' ? status.extend_block_reason : '';
  const availableFrom = typeof status?.extend_available_from === 'string' && status.extend_available_from
    ? status.extend_available_from
    : null;
  const pending = hasPendingPayment(status);
  const pendingExtension = isPremium && (status?.pending_extension === true || pending);

  if (!isPremium) {
    return {
      isPremium: false,
      canExtend: false,
      showCheckout: !pending && !blockReason,
      blockReason,
      availableFrom,
      pendingExtension: false,
    };
  }

  const hasB3Field = typeof status?.can_extend === 'boolean';
  const canExtend = hasB3Field ? status.can_extend === true : Boolean(status?.cancel_at_period_end);

  return {
    isPremium: true,
    canExtend,
    showCheckout: canExtend && !blockReason,
    blockReason,
    availableFrom,
    pendingExtension,
  };
}

/**
 * Format the plain sentence for extend_block_reason in the chosen copy map.
 * Cap reached uses {date} and {available_from} when both dates format cleanly.
 */
export function formatExtendBlockMessage(status, translate, formatDate) {
  const reason = typeof status?.extend_block_reason === 'string' ? status.extend_block_reason : '';
  if (!reason) return '';

  if (reason === 'renew_too_far') {
    const endDate = typeof formatDate === 'function' ? formatDate(status?.current_period_end) : '';
    const availDate = typeof formatDate === 'function' ? formatDate(status?.extend_available_from) : '';
    if (endDate && availDate) {
      return translate('extend_cap_reached', { date: endDate, available_from: availDate });
    }
    return translate('billing_renew_too_far');
  }

  switch (reason) {
    case 'play_auto_renewing':
      return translate('billing_play_auto_renewing');
    case 'play_on_hold':
      return translate('billing_play_on_hold');
    case 'payment_confirming':
      return translate('billing_payment_confirming');
    default:
      return translate('billing_generic');
  }
}
