export interface PurchaseHistoryItem {
  created_at: string;
  amount_cents: number;
  currency: string;
  plan: string;
  status: string;
}

export interface BillingStatus {
  is_premium: boolean;
  tier?: string;
  status?: string;
  payment_method?: string;
  current_period_end?: string;
  cancel_at_period_end?: boolean;
  payment_state?: 'none' | 'awaiting_payment' | 'awaiting_confirmation' | 'checking' | 'settled' | 'failed';
  payment_message?: string;
  poll_after_seconds?: number;
  payments?: PurchaseHistoryItem[];
  can_extend?: boolean;
  extend_block_reason?: string;
  extend_available_from?: string | null;
  pending_extension?: boolean;
  last_payment_review?: "none" | "overpaid" | "unmatched" | string;
  error?: string;
}

export interface EarlyRenewalState {
  isPremium: boolean;
  canExtend: boolean;
  showCheckout: boolean;
  blockReason: string;
  availableFrom: string | null;
  pendingExtension: boolean;
}

export function hasPendingBitcoinConfirmation(status: BillingStatus | null): boolean {
  return status?.payment_state === 'awaiting_payment' ||
    status?.payment_state === 'awaiting_confirmation' || status?.payment_state === 'checking';
}

// Billing metadata and account identifiers stay in process memory. The server
// remains authoritative and a desktop restart simply fetches fresh status.
const billingCache = new Map<string, BillingStatus>();

export function readCachedBillingStatus(accountId: string): BillingStatus | null {
  if (!accountId) return null;
  const status = billingCache.get(accountId);
  return status ? { ...status } : null;
}

export function writeCachedBillingStatus(accountId: string, status: BillingStatus): void {
  if (!accountId) return;
  billingCache.set(accountId, { ...status });
}

export function clearCachedBillingStatus(accountId: string): void {
  if (!accountId) return;
  billingCache.delete(accountId);
}

/**
 * Derive early-renewal UI flags from GET /api/v1/billing/status (plan B4a).
 * Degrades gracefully when talking to a pre-B3 server where can_extend is absent.
 */
export function getEarlyRenewalState(status: BillingStatus | null): EarlyRenewalState {
  const isPremium = status?.is_premium === true;
  const blockReason = typeof status?.extend_block_reason === "string" ? status.extend_block_reason : "";
  const availableFrom = typeof status?.extend_available_from === "string" && status.extend_available_from
    ? status.extend_available_from
    : null;
  const pending = hasPendingBitcoinConfirmation(status);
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

  const hasB3Field = typeof status?.can_extend === "boolean";
  const canExtend = hasB3Field ? status.can_extend === true : status?.cancel_at_period_end === true;

  return {
    isPremium: true,
    canExtend,
    showCheckout: canExtend && !blockReason,
    blockReason,
    availableFrom,
    pendingExtension,
  };
}
