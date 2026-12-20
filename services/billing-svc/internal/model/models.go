package model

import "time"

const (
	TierFree    = "free"
	TierPremium = "premium"

	StatusActive   = "active"
	StatusCanceled = "canceled"
	StatusPastDue  = "past_due"
	StatusPending  = "pending"

	// AccessPaused is a Google Play subscription the user paused. Premium is off
	// until Google resumes it. It is not an error and not a failed payment.
	AccessPaused = "paused"

	PaymentNone       = "none"
	PaymentBTCPay     = "btcpay"
	PaymentGooglePlay = "google_play"
	// PaymentStripe labels legacy payment_records rows only. There is no Stripe integration.
	PaymentStripe = "stripe"
	// PaymentMoonPay is the MoonPay Commerce stablecoin provider (plan B7).
	PaymentMoonPay = "moonpay"

	PaymentPending   = "pending"
	PaymentCompleted = "completed"
	PaymentFailed    = "failed"
	PaymentRefunded  = "refunded"

	// PaymentState values are safe, account-scoped checkout progress states
	// returned by GET /billing/status. They deliberately contain no invoice,
	// address, or transaction identifiers.
	PaymentStateNone                 = "none"
	PaymentStateAwaitingPayment      = "awaiting_payment"
	PaymentStateAwaitingConfirmation = "awaiting_confirmation"
	PaymentStateChecking             = "checking"
	PaymentStateSettled              = "settled"
	PaymentStateFailed               = "failed"
)

type Subscription struct {
	ID                 string    `json:"id"`
	AccountID          string    `json:"account_id"`
	Tier               string    `json:"tier"`
	Status             string    `json:"status"`
	PaymentMethod      string    `json:"payment_method"`
	CurrentPeriodStart time.Time `json:"current_period_start"`
	CurrentPeriodEnd   time.Time `json:"current_period_end"`
	CancelAtPeriodEnd  bool      `json:"cancel_at_period_end"`
	PlanID             string    `json:"plan_id"`
	BillingPeriod      string    `json:"billing_period"`
	PriceCents         int64     `json:"price_cents"`
	PeriodDays         int       `json:"period_days"`
	// ExternalRef is the active Google Play purchase token when PaymentMethod
	// is google_play. It is never returned to clients.
	ExternalRef string `json:"-"`
	// AccessState is "paused" while a Play subscription is paused. Empty otherwise.
	AccessState string `json:"-"`
	// PauseResumesAt is when Google will resume a paused Play subscription.
	PauseResumesAt *time.Time `json:"-"`
	CreatedAt      time.Time  `json:"created_at"`
	UpdatedAt      time.Time  `json:"updated_at"`
}

type PaymentRecord struct {
	ID                    string    `json:"id"`
	SubscriptionID        string    `json:"subscription_id"`
	AccountID             string    `json:"account_id,omitempty"`
	Amount                int64     `json:"amount"`
	Currency              string    `json:"currency"`
	Status                string    `json:"status"`
	ProviderTransactionID string    `json:"provider_transaction_id"`
	CreatedAt             time.Time `json:"created_at"`
	PlanID                string    `json:"plan_id"`
	PeriodDays            int       `json:"period_days"`
	Provider              string    `json:"provider,omitempty"`
	IsTrial               bool      `json:"is_trial,omitempty"`
	// PurchaseToken links every order for one Play subscription. It is the
	// lookup key for RTDN. It is never returned to clients.
	PurchaseToken string `json:"-"`

	// MoonPay / stablecoin columns added by migration M2 (plan B6). Never
	// returned to clients.
	OrderRef            string     `json:"-"`
	Asset               string     `json:"-"`
	Chain               string     `json:"-"`
	ExpectedMinor       int64      `json:"-"`
	ReceivedMinor       int64      `json:"-"`
	ProviderPaymentID   string     `json:"-"`
	ProviderState       string     `json:"-"`
	CheckoutExpiresAt   *time.Time `json:"-"`
	CreditedPeriodStart *time.Time `json:"-"`
	CreditedPeriodEnd   *time.Time `json:"-"`
	NeedsReview         bool       `json:"-"`
}

// PlayOrderRef is a completed Google Play order that may have been refunded
// without a voided-purchase notice. PurchaseToken is a credential.
type PlayOrderRef struct {
	OrderID       string
	PurchaseToken string
}

// StatusResponse is returned by GET /billing/status.
// Payments is the account's recorded Bitcoin charges. Each item carries a
// date, amount, plan, and confirmation status only — no invoice, address, or
// transaction identifiers.
type StatusResponse struct {
	AccountID          string                `json:"account_id"`
	Tier               string                `json:"tier"`
	Status             string                `json:"status"`
	PaymentMethod      string                `json:"payment_method"`
	CurrentPeriodStart *time.Time            `json:"current_period_start,omitempty"`
	CurrentPeriodEnd   *time.Time            `json:"current_period_end,omitempty"`
	CancelAtPeriodEnd  bool                  `json:"cancel_at_period_end"`
	IsPremium          bool                  `json:"is_premium"`
	PlanID             string                `json:"plan_id,omitempty"`
	BillingPeriod      string                `json:"billing_period,omitempty"`
	PriceCents         int64                 `json:"price_cents,omitempty"`
	PeriodDays         int                   `json:"period_days,omitempty"`
	PaymentState       string                `json:"payment_state"`
	PaymentMessage     string                `json:"payment_message,omitempty"`
	PollAfterSeconds   int                   `json:"poll_after_seconds,omitempty"`
	Payments           []PurchaseHistoryItem `json:"payments"`
	TrialEligible      bool                  `json:"trial_eligible"`
	// AccessState is "paused" when a Play subscription is paused and Premium is off.
	AccessState string `json:"access_state,omitempty"`
	// ResumesAt is when a paused Play subscription resumes, from Google.
	ResumesAt *time.Time `json:"resumes_at,omitempty"`
	// Early renewal state (plan B3).
	CanExtend           bool       `json:"can_extend"`
	ExtendBlockReason   string     `json:"extend_block_reason,omitempty"`
	ExtendAvailableFrom *time.Time `json:"extend_available_from"`
	PendingExtension    bool       `json:"pending_extension"`
	// LastPaymentReview is "none", "overpaid" or "unmatched" (plan B7). Clients
	// show their own sentence for it.
	LastPaymentReview string `json:"last_payment_review"`
}

// Stablecoin assets and review states (plan B7).
const (
	AssetUSDC   = "usdc"
	AssetUSDT   = "usdt"
	ChainSolana = "solana"

	ReviewNone      = "none"
	ReviewOverpaid  = "overpaid"
	ReviewUnmatched = "unmatched"

	// Provider states stored in payment_records.provider_state.
	ProviderStateUnderpaid = "underpaid"
	ProviderStateOverpaid  = "overpaid"
	ProviderStateUnmatched = "unmatched"
)

// PurchaseHistoryItem is one Bitcoin payment already stored for an account.
type PurchaseHistoryItem struct {
	CreatedAt   time.Time `json:"created_at"`
	AmountCents int64     `json:"amount_cents"`
	Currency    string    `json:"currency"`
	Plan        string    `json:"plan"`
	Status      string    `json:"status"`
	Provider    string    `json:"provider,omitempty"`
	IsTrial     bool      `json:"is_trial,omitempty"`
}
