package service

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"sync"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/nats-io/nats.go"
	"github.com/veritasvpn/lib/logging"
	"github.com/veritasvpn/services/billing-svc/internal/metrics"
	"github.com/veritasvpn/services/billing-svc/internal/model"
	"github.com/veritasvpn/services/billing-svc/internal/provider"
	"github.com/veritasvpn/services/billing-svc/internal/repository"
	"go.uber.org/zap"
)

const DefaultRenewalMaxAheadDays = 730

// ExtendBlockReason keys returned in GET /billing/status (plan B3).
const (
	ExtendBlockPlayAutoRenewing  = "play_auto_renewing"
	ExtendBlockPlayOnHold        = "play_on_hold"
	ExtendBlockRenewTooFar       = "renew_too_far"
	ExtendBlockPaymentConfirming = "payment_confirming"
)

type BillingConfig struct {
	PremiumPriceUSDCents int64
	PremiumPeriodDays    int
	RenewalMaxAheadDays  int
	BitcoinReadinessURL  string
}

type billingStore interface {
	Ping(ctx context.Context) error
	GetSubscription(ctx context.Context, accountID string) (*model.Subscription, error)
	CreateSubscription(ctx context.Context, sub *model.Subscription) error
	UpdateSubscription(ctx context.Context, sub *model.Subscription) error
	CancelSubscription(ctx context.Context, accountID string) error
	CreatePaymentRecord(ctx context.Context, pr *model.PaymentRecord) error
	GetLatestPendingPayment(ctx context.Context, accountID string) (*model.PaymentRecord, error)
	ListAccountPayments(ctx context.Context, accountID string) ([]model.PaymentRecord, error)
	ListPendingPaymentsSince(ctx context.Context, since time.Time, limit int) ([]model.PaymentRecord, error)
	ListFailedPaymentsSince(ctx context.Context, since time.Time, limit int) ([]model.PaymentRecord, error)
	FailStalePendingPayments(ctx context.Context, cutoff time.Time) (int64, error)
	FailStalePendingPaymentsForAccount(ctx context.Context, accountID string, cutoff time.Time) (int64, error)
	SettlePaymentTx(ctx context.Context, invoiceID string, apply func(pr *model.PaymentRecord, sub *model.Subscription) error) (bool, error)
	ListExpiredPremium(ctx context.Context, now time.Time) ([]*model.Subscription, error)
	WaitlistStatus(ctx context.Context, accountID string) (*time.Time, error)
	WaitlistJoin(ctx context.Context, accountID string) error
	WaitlistLeave(ctx context.Context, accountID string) error
	PurgeWaitlist(ctx context.Context) (int64, error)
}

type invoiceStatusChecker interface {
	GetInvoiceStatus(ctx context.Context, invoiceID string) (string, error)
}

type BillingService struct {
	log           *logging.Logger
	db            billingStore
	natsConn      *nats.Conn
	invoices      provider.InvoiceCreator
	btcpay        *provider.BTCPayProvider // nil when mock-only
	statusChecker invoiceStatusChecker
	mock          *provider.MockBTCPayProvider
	cfg           BillingConfig
	http          *http.Client
	play          *PlayBilling
	now           func() time.Time
	metrics       *metrics.Metrics

	reconcileMu         sync.Mutex
	lastFailedReconcile time.Time

	stablecoinLaunchedAt *time.Time // STABLECOIN_LAUNCHED_AT, nil when unset (plan B1)

	moonpay    MoonPayClient // nil when MoonPay is not configured (plan B7)
	stablecoin StablecoinConfig
}

func New(
	log *logging.Logger,
	db *repository.Postgres,
	natsConn *nats.Conn,
	invoices provider.InvoiceCreator,
	btcpay *provider.BTCPayProvider,
	mock *provider.MockBTCPayProvider,
	cfg BillingConfig,
) *BillingService {
	var store billingStore
	if db != nil {
		store = db
	}
	var checker invoiceStatusChecker
	if btcpay != nil {
		checker = btcpay
	}
	return &BillingService{
		log:           log,
		db:            store,
		natsConn:      natsConn,
		invoices:      invoices,
		btcpay:        btcpay,
		statusChecker: checker,
		mock:          mock,
		cfg:           cfg,
		http:          &http.Client{Timeout: 3 * time.Second},
		now:           func() time.Time { return time.Now().UTC() },
	}
}

// SetMetrics attaches Prometheus collectors to the billing service.
func (s *BillingService) SetMetrics(m *metrics.Metrics) {
	s.metrics = m
}

var (
	ErrBitcoinNotReady             = errors.New("Bitcoin payments are temporarily unavailable while the node synchronizes")
	ErrBitcoinWalletNotConfigured  = errors.New("Bitcoin payments are temporarily unavailable while the payment wallet is being configured")
	ErrPlayAutoRenewing            = errors.New("google play subscription renews automatically")
	ErrPlayOnHold                  = errors.New("google play subscription is paused or on hold")
	ErrRenewTooFarAhead            = errors.New("premium period is already too far ahead to extend")
	ErrPaymentAwaitingConfirmation = errors.New("previous payment is still awaiting confirmation")
)

// RenewTooFarAheadError is returned when a checkout is refused because the
// current Premium end date is more than RENEWAL_MAX_AHEAD_DAYS in the future.
type RenewTooFarAheadError struct {
	AvailableFrom time.Time
	PeriodEnd     time.Time
}

func (e *RenewTooFarAheadError) Error() string {
	return ErrRenewTooFarAhead.Error()
}

func (e *RenewTooFarAheadError) Unwrap() error {
	return ErrRenewTooFarAhead
}

func (s *BillingService) nowUTC() time.Time {
	if s.now != nil {
		return s.now().UTC()
	}
	return time.Now().UTC()
}

func (s *BillingService) renewalMaxAhead() time.Duration {
	days := s.cfg.RenewalMaxAheadDays
	if days <= 0 {
		days = DefaultRenewalMaxAheadDays
	}
	return time.Duration(days) * 24 * time.Hour
}

// checkRenewalEligibility applies the plan §4.2 rules in order:
// 1. Play auto-renewing -> refuse
// 2. Play paused/on hold -> refuse
// 3. End > RENEWAL_MAX_AHEAD_DAYS ahead -> refuse (with extend_available_from)
// 4. Payment awaiting confirmation -> refuse
// Otherwise checkout is allowed; canExtend is true when Premium is active.
func (s *BillingService) checkRenewalEligibility(
	sub *model.Subscription,
	now time.Time,
	awaitingConfirmation bool,
) (canExtend bool, blockReason string, availableFrom *time.Time, err error) {
	activePremium := sub != nil &&
		sub.Tier == model.TierPremium &&
		sub.Status == model.StatusActive &&
		now.Before(sub.CurrentPeriodEnd)

	if activePremium && sub.PaymentMethod == model.PaymentGooglePlay && !sub.CancelAtPeriodEnd {
		return false, ExtendBlockPlayAutoRenewing, nil, ErrPlayAutoRenewing
	}
	if sub != nil && sub.PaymentMethod == model.PaymentGooglePlay && sub.Tier == model.TierPremium &&
		(sub.Status == model.StatusPastDue || sub.AccessState == model.AccessPaused) {
		return false, ExtendBlockPlayOnHold, nil, ErrPlayOnHold
	}
	if activePremium {
		maxAhead := s.renewalMaxAhead()
		if sub.CurrentPeriodEnd.After(now.Add(maxAhead)) {
			avail := sub.CurrentPeriodEnd.Add(-maxAhead).UTC()
			return false, ExtendBlockRenewTooFar, &avail, &RenewTooFarAheadError{
				AvailableFrom: avail,
				PeriodEnd:     sub.CurrentPeriodEnd.UTC(),
			}
		}
	}
	if awaitingConfirmation {
		return false, ExtendBlockPaymentConfirming, nil, ErrPaymentAwaitingConfirmation
	}
	return activePremium, "", nil, nil
}

func (s *BillingService) bitcoinReady(ctx context.Context) error {
	if s.cfg.BitcoinReadinessURL == "" {
		return nil
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, s.cfg.BitcoinReadinessURL, nil)
	if err != nil {
		return ErrBitcoinNotReady
	}
	resp, err := s.http.Do(req)
	if err != nil {
		return ErrBitcoinNotReady
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return ErrBitcoinNotReady
	}
	return nil
}

func (s *BillingService) Ready(ctx context.Context) error {
	if err := s.db.Ping(ctx); err != nil {
		return err
	}
	return s.bitcoinReady(ctx)
}

func (s *BillingService) PremiumAmountCents() int64 {
	if s.cfg.PremiumPriceUSDCents <= 0 {
		return 300
	}
	return s.cfg.PremiumPriceUSDCents
}

func (s *BillingService) periodDuration() time.Duration {
	days := s.cfg.PremiumPeriodDays
	if days <= 0 {
		days = 30
	}
	return time.Duration(days) * 24 * time.Hour
}

// EnsureFree creates an active free subscription if none exists.
func (s *BillingService) EnsureFree(ctx context.Context, accountID string) (*model.Subscription, error) {
	sub, err := s.db.GetSubscription(ctx, accountID)
	if err == nil {
		return sub, nil
	}
	if !errors.Is(err, pgx.ErrNoRows) {
		return nil, err
	}

	now := s.nowUTC()
	sub = &model.Subscription{
		AccountID:          accountID,
		Tier:               model.TierFree,
		Status:             model.StatusActive,
		PaymentMethod:      model.PaymentNone,
		PlanID:             "free",
		BillingPeriod:      "lifetime",
		PriceCents:         0,
		PeriodDays:         0,
		CurrentPeriodStart: now,
		CurrentPeriodEnd:   now.Add(100 * 365 * 24 * time.Hour),
		CancelAtPeriodEnd:  false,
	}
	if err := s.db.CreateSubscription(ctx, sub); err != nil {
		return nil, fmt.Errorf("create free subscription: %w", err)
	}
	return sub, nil
}

// GetStatus returns subscription status, ensuring a free row exists.
func (s *BillingService) GetStatus(ctx context.Context, accountID string) (*model.StatusResponse, error) {
	sub, err := s.EnsureFree(ctx, accountID)
	if err != nil {
		return nil, err
	}

	// Webhooks are the primary payment signal. If an account has an outstanding
	// checkout (including an early renewal while Premium is active), ask the
	// provider for its authoritative state.
	paymentState, reconcileErr := s.reconcilePendingPayment(ctx, accountID)
	if reconcileErr != nil {
		s.log.Warn("pending payment reconciliation failed",
			zap.String("account_hash", logging.HashIdentifier(accountID)),
			zap.Error(reconcileErr),
		)
	} else if refreshed, err := s.db.GetSubscription(ctx, accountID); err == nil {
		sub = refreshed
	}

	now := s.nowUTC()
	// Treat expired premium as free for API consumers.
	if sub.Tier == model.TierPremium && sub.Status == model.StatusActive && now.After(sub.CurrentPeriodEnd) {
		if err := s.expireOne(ctx, sub); err != nil {
			s.log.Error("failed to expire premium during status", zap.Error(err))
		} else {
			sub, err = s.db.GetSubscription(ctx, accountID)
			if err != nil {
				return nil, err
			}
		}
	}

	start := sub.CurrentPeriodStart
	end := sub.CurrentPeriodEnd
	isPremium := sub.Tier == model.TierPremium && sub.Status == model.StatusActive && now.Before(sub.CurrentPeriodEnd)
	if isPremium && paymentState == model.PaymentStateNone {
		paymentState = model.PaymentStateSettled
	}

	// A checkout that is still pending after 4 days is failed in purchase
	// history. Reconciliation above may already have marked a confirmed invoice
	// completed; this update never matches those rows and does not change Premium.
	if err := s.failStalePendingPayments(ctx, accountID); err != nil {
		return nil, err
	}
	if paymentState != model.PaymentStateSettled && paymentState != model.PaymentStateNone {
		_, pendingErr := s.db.GetLatestPendingPayment(ctx, accountID)
		if errors.Is(pendingErr, pgx.ErrNoRows) {
			paymentState = model.PaymentStateFailed
		} else if pendingErr != nil {
			return nil, pendingErr
		}
	}

	pendingExtension := isPremium && (paymentState == model.PaymentStateAwaitingPayment ||
		paymentState == model.PaymentStateAwaitingConfirmation ||
		paymentState == model.PaymentStateChecking)
	canExtend, extendBlockReason, extendAvailableFrom, _ := s.checkRenewalEligibility(
		sub,
		now,
		paymentState == model.PaymentStateAwaitingConfirmation,
	)

	recorded, err := s.db.ListAccountPayments(ctx, accountID)
	if err != nil {
		return nil, err
	}

	// Determine trial eligibility: user is eligible if they've never had a trial
	// and have no payment history (or only failed payments)
	trialEligible := isTrialEligible(recorded)

	accessState := ""
	var resumesAt *time.Time
	if !isPremium && sub.PaymentMethod == model.PaymentGooglePlay && sub.AccessState == model.AccessPaused {
		accessState = model.AccessPaused
		resumesAt = sub.PauseResumesAt
	}

	return &model.StatusResponse{
		AccountID:           sub.AccountID,
		Tier:                sub.Tier,
		Status:              sub.Status,
		PaymentMethod:       sub.PaymentMethod,
		CurrentPeriodStart:  &start,
		CurrentPeriodEnd:    &end,
		CancelAtPeriodEnd:   sub.CancelAtPeriodEnd,
		IsPremium:           isPremium,
		PlanID:              sub.PlanID,
		BillingPeriod:       sub.BillingPeriod,
		PriceCents:          sub.PriceCents,
		PeriodDays:          sub.PeriodDays,
		PaymentState:        paymentState,
		PaymentMessage:      paymentStateMessage(paymentState),
		PollAfterSeconds:    paymentStatePollAfter(paymentState),
		Payments:            model.PurchaseHistoryFrom(recorded),
		TrialEligible:       trialEligible,
		AccessState:         accessState,
		ResumesAt:           resumesAt,
		CanExtend:           canExtend,
		ExtendBlockReason:   extendBlockReason,
		ExtendAvailableFrom: extendAvailableFrom,
		PendingExtension:    pendingExtension,
		LastPaymentReview:   s.lastPaymentReview(ctx, accountID),
	}, nil
}

func isTrialEligible(payments []model.PaymentRecord) bool {
	for _, p := range payments {
		// If user has any successful trial or payment, they're not eligible
		if p.Status == "completed" || p.IsTrial {
			return false
		}
	}
	return true
}

func normalizePaymentProvider(p string) string {
	p = strings.ToLower(strings.TrimSpace(p))
	if p == "" {
		return model.PaymentBTCPay
	}
	return p
}

func (s *BillingService) reconcilePendingPayment(ctx context.Context, accountID string) (string, error) {
	payment, err := s.db.GetLatestPendingPayment(ctx, accountID)
	if errors.Is(err, pgx.ErrNoRows) {
		return model.PaymentStateNone, nil
	}
	if err != nil {
		return model.PaymentStateChecking, err
	}
	switch normalizePaymentProvider(payment.Provider) {
	case model.PaymentBTCPay:
		return s.reconcileBTCPayPayment(ctx, payment, accountID)
	case model.PaymentMoonPay:
		return s.reconcileMoonPayPayment(ctx, payment)
	default:
		return model.PaymentStateNone, nil
	}
}

func (s *BillingService) reconcileBTCPayPayment(ctx context.Context, payment *model.PaymentRecord, accountID string) (string, error) {
	if s.statusChecker == nil {
		return model.PaymentStateNone, nil
	}
	status, err := s.statusChecker.GetInvoiceStatus(ctx, payment.ProviderTransactionID)
	if err != nil {
		return model.PaymentStateChecking, err
	}
	switch strings.ToLower(strings.TrimSpace(status)) {
	case "settled":
		if err := s.SettleInvoice(ctx, payment.ProviderTransactionID, accountID); err != nil {
			return model.PaymentStateChecking, err
		}
		return model.PaymentStateSettled, nil
	case "processing":
		// A full on-chain payment has been received but still needs the
		// confirmations configured in BTCPay. Never grant Premium at 0-conf.
		return model.PaymentStateAwaitingConfirmation, nil
	case "expired", "invalid":
		return model.PaymentStateFailed, nil
	case "new":
		return model.PaymentStateAwaitingPayment, nil
	default:
		return model.PaymentStateChecking, nil
	}
}

func paymentStateMessage(state string) string {
	switch state {
	case model.PaymentStateAwaitingPayment:
		return "Waiting for your Bitcoin payment."
	case model.PaymentStateAwaitingConfirmation:
		return "Payment received. Premium activates after the required Bitcoin confirmation."
	case model.PaymentStateChecking:
		return "Checking your Bitcoin payment status."
	case model.PaymentStateSettled:
		return "Payment confirmed. Premium is active."
	case model.PaymentStateFailed:
		return "This checkout was not confirmed. Start a new checkout to try again."
	default:
		return ""
	}
}

func paymentStatePollAfter(state string) int {
	switch state {
	case model.PaymentStateAwaitingConfirmation, model.PaymentStateChecking:
		// The mobile app begins this account-scoped poll immediately after
		// BTCPay returns. Keep the next checks close together so a confirmed
		// invoice becomes Premium promptly, while the provider remains the
		// only authority that can grant the entitlement.
		return 3
	case model.PaymentStateAwaitingPayment:
		return 15
	default:
		return 0
	}
}

// CreatePremiumCheckout starts a Bitcoin checkout for premium. Does NOT activate until paid.
func (s *BillingService) CreatePremiumCheckout(ctx context.Context, accountID, paymentMethod, planID, redirectURL string) (checkoutURL string, err error) {
	if err := s.bitcoinReady(ctx); err != nil {
		return "", err
	}
	if accountID == "" {
		return "", fmt.Errorf("account_id is required")
	}
	plan, ok := model.PlanByID(planID)
	if !ok {
		return "", fmt.Errorf("unknown billing plan")
	}

	existing, err := s.db.GetSubscription(ctx, accountID)
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		return "", err
	}
	if errors.Is(err, pgx.ErrNoRows) {
		existing = nil
	}

	now := s.nowUTC()
	awaitingConf := s.paymentAwaitingConfirmation(ctx, accountID)
	if _, _, _, err := s.checkRenewalEligibility(existing, now, awaitingConf); err != nil {
		return "", err
	}

	var sub *model.Subscription
	keepActive := existing != nil && existing.Tier == model.TierPremium &&
		existing.Status == model.StatusActive &&
		now.Before(existing.CurrentPeriodEnd)
	if keepActive {
		// Any active Premium subscription stays active while the user pays
		// for additional time; do not interrupt current VPN access.
		sub = existing
	} else {
		sub = &model.Subscription{
			AccountID:          accountID,
			Tier:               model.TierPremium,
			Status:             model.StatusPending,
			PaymentMethod:      paymentMethod,
			PlanID:             plan.ID,
			BillingPeriod:      plan.BillingPeriod,
			PriceCents:         plan.PriceCents,
			PeriodDays:         plan.PeriodDays,
			CurrentPeriodStart: now,
			CurrentPeriodEnd:   now, // activated on settle
			CancelAtPeriodEnd:  false,
		}
		// Keep an existing free subscription visible until payment settles.
		if existing != nil && existing.Tier == model.TierFree {
			sub.Tier = model.TierFree
			sub.Status = model.StatusActive
			sub.PaymentMethod = paymentMethod
			sub.CurrentPeriodStart = existing.CurrentPeriodStart
			sub.CurrentPeriodEnd = existing.CurrentPeriodEnd
		}
		if err := s.db.CreateSubscription(ctx, sub); err != nil {
			return "", fmt.Errorf("upsert subscription: %w", err)
		}
		sub, err = s.db.GetSubscription(ctx, accountID)
		if err != nil {
			return "", err
		}
	}

	amountCents := plan.PriceCents
	amountUSD := float64(amountCents) / 100.0

	invoiceID, url, err := s.invoices.CreateInvoice(accountID, model.TierPremium, paymentMethod, plan.ID, amountUSD, redirectURL)
	if err != nil {
		if errors.Is(err, provider.ErrStoreWalletNotConfigured) {
			return "", ErrBitcoinWalletNotConfigured
		}
		return "", fmt.Errorf("create invoice: %w", err)
	}

	if err := s.db.CreatePaymentRecord(ctx, &model.PaymentRecord{
		SubscriptionID:        sub.ID,
		AccountID:             accountID,
		Amount:                amountCents,
		Currency:              "usd",
		Status:                model.PaymentPending,
		ProviderTransactionID: invoiceID,
		PlanID:                plan.ID,
		PeriodDays:            plan.PeriodDays,
		Provider:              paymentMethod,
	}); err != nil {
		return "", fmt.Errorf("create payment record: %w", err)
	}

	s.log.Info("premium checkout created",
		zap.String("account_hash", logging.HashIdentifier(accountID)),
		zap.String("invoice_hash", logging.HashIdentifier(invoiceID)),
		zap.Int64("amount_cents", amountCents),
		zap.String("plan_id", plan.ID),
	)

	return url, nil
}

func (s *BillingService) CancelSubscription(ctx context.Context, accountID string) error {
	if err := s.db.CancelSubscription(ctx, accountID); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return fmt.Errorf("subscription not found")
		}
		return err
	}
	sub, _ := s.db.GetSubscription(ctx, accountID)
	tier := ""
	if sub != nil {
		tier = sub.Tier
	}
	s.publishEvent("subscription.canceled", map[string]interface{}{
		"account_id": accountID,
		"tier":       tier,
	})
	return nil
}

func (s *BillingService) ProcessBTCPayWebhook(ctx context.Context, payload []byte, signature string) error {
	if s.btcpay == nil {
		s.metrics.RecordWebhook(model.PaymentBTCPay, "error")
		return fmt.Errorf("btcpay provider not configured")
	}
	event, err := s.btcpay.ParseWebhook(payload, signature)
	if err != nil {
		s.metrics.RecordWebhook(model.PaymentBTCPay, "rejected")
		return err
	}

	s.log.Info("btcpay webhook",
		zap.String("type", event.Type),
		zap.String("invoice_hash", logging.HashIdentifier(event.InvoiceID)),
	)

	switch event.Type {
	case "InvoiceSettled":
		// Activate only after final settlement. Do not use InvoiceReceivedPayment
		// (unconfirmed / partial) — that can grant Premium before funds are final.
		if handled, err := s.settleBTCPayGiftOrder(ctx, event.InvoiceID); err != nil {
			s.metrics.RecordWebhook(model.PaymentBTCPay, "error")
			return err
		} else if handled {
			s.metrics.RecordWebhook(model.PaymentBTCPay, "accepted")
			return nil
		}
		if err := s.SettleInvoice(ctx, event.InvoiceID, event.AccountID); err != nil {
			s.metrics.RecordWebhook(model.PaymentBTCPay, "error")
			return err
		}
		s.metrics.RecordWebhook(model.PaymentBTCPay, "accepted")
		return nil
	default:
		s.metrics.RecordWebhook(model.PaymentBTCPay, "ignored")
		return nil
	}
}

// SettleInvoice activates or renews premium after payment confirmation.
func (s *BillingService) SettleInvoice(ctx context.Context, invoiceID, accountIDHint string) error {
	if invoiceID == "" {
		return fmt.Errorf("invoice_id required")
	}

	var (
		accountID         string
		paymentMethod     string
		planID            string
		periodDays        int
		periodEnd         time.Time
		wasLateSettlement bool
	)

	alreadyCompleted, err := s.db.SettlePaymentTx(ctx, invoiceID, func(pr *model.PaymentRecord, sub *model.Subscription) error {
		wasLateSettlement = pr.Status == model.PaymentFailed
		accountID = pr.AccountID
		if accountID == "" {
			accountID = accountIDHint
		}
		if accountID == "" {
			return fmt.Errorf("missing account_id for invoice")
		}

		now := s.nowUTC()
		periodStart := now
		if sub.Tier == model.TierPremium && sub.Status == model.StatusActive && sub.CurrentPeriodEnd.After(now) {
			periodStart = sub.CurrentPeriodEnd
		}
		periodDays = pr.PeriodDays
		planID = pr.PlanID
		plan, ok := model.PlanByID(planID)
		if !ok {
			plan, _ = model.PlanByID(model.PlanMonthly)
			planID = plan.ID
		}
		if periodDays <= 0 {
			periodDays = plan.PeriodDays
		}
		periodEnd = periodStart.Add(time.Duration(periodDays) * 24 * time.Hour)

		paymentMethod = strings.TrimSpace(pr.Provider)
		if paymentMethod == "" {
			paymentMethod = model.PaymentBTCPay
		}

		sub.Tier = model.TierPremium
		sub.Status = model.StatusActive
		sub.PaymentMethod = paymentMethod
		sub.PlanID = planID
		sub.BillingPeriod = plan.BillingPeriod
		sub.PriceCents = pr.Amount
		sub.PeriodDays = periodDays
		sub.CurrentPeriodStart = periodStart
		sub.CurrentPeriodEnd = periodEnd
		sub.CancelAtPeriodEnd = false
		sub.AccessState = ""
		sub.PauseResumesAt = nil
		return nil
	})
	if errors.Is(err, pgx.ErrNoRows) {
		return fmt.Errorf("unknown invoice")
	}
	if err != nil {
		return err
	}
	if alreadyCompleted {
		return nil
	}

	s.publishEvent("subscription.renewed", renewedEventPayload(
		accountID,
		model.TierPremium,
		paymentMethod,
		planID,
		periodDays,
		periodEnd,
	))
	s.NotePaidCheckout(ctx, accountID)

	if wasLateSettlement {
		// Before migration M2 adds payment_records.needs_review, log a warning
		// and increment the late-settlement counter so operators can audit it.
		s.metrics.RecordLateSettlement(paymentMethod)
		s.log.Warn("late settlement completed from failed payment; needs review",
			zap.String("provider", paymentMethod),
			zap.String("account_hash", logging.HashIdentifier(accountID)),
			zap.String("invoice_hash", logging.HashIdentifier(invoiceID)),
			zap.Time("period_end", periodEnd),
		)
	}

	s.log.Info("premium activated",
		zap.String("account_hash", logging.HashIdentifier(accountID)),
		zap.String("invoice_hash", logging.HashIdentifier(invoiceID)),
		zap.Time("period_end", periodEnd),
	)
	return nil
}

// SettleMockInvoice is used by the local mock checkout page.
func (s *BillingService) SettleMockInvoice(ctx context.Context, invoiceID string) error {
	if s.mock == nil {
		return fmt.Errorf("mock payments disabled")
	}
	inv, err := s.mock.MarkSettled(invoiceID)
	if err != nil {
		return err
	}
	if handled, err := s.settleBTCPayGiftOrder(ctx, invoiceID); err != nil {
		return err
	} else if handled {
		return nil
	}
	return s.SettleInvoice(ctx, invoiceID, inv.AccountID)
}

func (s *BillingService) GetMockInvoice(invoiceID string) (provider.MockInvoice, bool) {
	if s.mock == nil {
		return provider.MockInvoice{}, false
	}
	return s.mock.Get(invoiceID)
}

const (
	reconcilePendingWindow  = 7 * 24 * time.Hour
	reconcileFailedWindow   = 30 * 24 * time.Hour
	reconcileFailedInterval = 24 * time.Hour
	reconcileBatchLimit     = 200
)

// ReconcileSummary reports what one reconciliation sweep checked and credited.
type ReconcileSummary struct {
	PendingChecked  int
	FailedChecked   int
	Settled         int
	LateSettled     int
	PaidNotCredited int
	ProviderErrors  int
}

// RunHourlyReconcile runs the hourly payment reconciliation sweep:
//  1. Every pending payment younger than 7 days is checked with its provider.
//  2. Once every 24 hours, every failed payment from the last 30 days is
//     checked to catch late settlements.
func (s *BillingService) RunHourlyReconcile(ctx context.Context) (ReconcileSummary, error) {
	s.settleReferralRewards(ctx)
	now := s.nowUTC()
	s.reconcileMu.Lock()
	includeFailed := s.lastFailedReconcile.IsZero() || now.Sub(s.lastFailedReconcile) >= reconcileFailedInterval
	s.reconcileMu.Unlock()

	summary, err := s.ReconcilePayments(ctx, includeFailed)
	if err == nil && includeFailed {
		s.reconcileMu.Lock()
		s.lastFailedReconcile = now
		s.reconcileMu.Unlock()
	}
	return summary, err
}

// ReconcilePayments queries each payment's provider for pending payments
// younger than 7 days and, when includeFailed is true, failed payments from the
// last 30 days. Paid-but-uncredited invoices are credited idempotently via
// SettleInvoice.
func (s *BillingService) ReconcilePayments(ctx context.Context, includeFailed bool) (ReconcileSummary, error) {
	var summary ReconcileSummary
	now := s.nowUTC()

	pending, err := s.db.ListPendingPaymentsSince(ctx, now.Add(-reconcilePendingWindow), reconcileBatchLimit)
	if err != nil {
		return summary, err
	}
	for i := range pending {
		summary.PendingChecked++
		s.reconcileOneRecord(ctx, &pending[i], false, &summary)
	}

	if includeFailed {
		failed, err := s.db.ListFailedPaymentsSince(ctx, now.Add(-reconcileFailedWindow), reconcileBatchLimit)
		if err != nil {
			return summary, err
		}
		for i := range failed {
			summary.FailedChecked++
			s.reconcileOneRecord(ctx, &failed[i], true, &summary)
		}
	}

	// Plan B7 (MoonPay): scan each configured pay link's transactions over the
	// last 48 hours and compare with completed payment_records rows.
	s.reconcileMoonPayPaylinks(ctx, &summary)

	if s.metrics != nil {
		s.metrics.PaidNotCredited.Set(float64(summary.PaidNotCredited))
		if summary.ProviderErrors == 0 {
			s.metrics.ReconcileLastSuccessTimestamp.Set(float64(now.Unix()))
		}
	}
	return summary, nil
}

func (s *BillingService) reconcileOneRecord(ctx context.Context, pr *model.PaymentRecord, fromFailed bool, summary *ReconcileSummary) {
	switch normalizePaymentProvider(pr.Provider) {
	case model.PaymentBTCPay:
		if s.statusChecker == nil {
			return
		}
		status, err := s.statusChecker.GetInvoiceStatus(ctx, pr.ProviderTransactionID)
		if err != nil {
			summary.ProviderErrors++
			s.log.Warn("reconcile provider status check failed",
				zap.String("provider", model.PaymentBTCPay),
				zap.String("invoice_hash", logging.HashIdentifier(pr.ProviderTransactionID)),
				zap.Error(err),
			)
			return
		}
		if strings.ToLower(strings.TrimSpace(status)) != "settled" {
			return
		}
		if err := s.SettleInvoice(ctx, pr.ProviderTransactionID, pr.AccountID); err != nil {
			summary.PaidNotCredited++
			s.log.Error("reconcile failed to credit settled payment",
				zap.String("provider", model.PaymentBTCPay),
				zap.String("invoice_hash", logging.HashIdentifier(pr.ProviderTransactionID)),
				zap.Error(err),
			)
			return
		}
		summary.Settled++
		if fromFailed {
			summary.LateSettled++
		}
	case model.PaymentMoonPay:
		if !s.moonPayProcessingReady() || !s.moonpay.APIConfigured() {
			return
		}
		full := pr
		if store, ok := s.mpStore(); ok {
			if f, err := store.GetMoonPayPaymentByChargeToken(ctx, pr.ProviderTransactionID); err == nil {
				full = f
			}
		}
		before := full.Status
		state, err := s.reconcileMoonPayPayment(ctx, full)
		if err != nil {
			summary.ProviderErrors++
			s.log.Warn("reconcile provider status check failed",
				zap.String("provider", model.PaymentMoonPay),
				zap.String("invoice_hash", logging.HashIdentifier(pr.ProviderTransactionID)),
				zap.Error(err),
			)
			return
		}
		if state == model.PaymentStateSettled && before != model.PaymentCompleted {
			summary.Settled++
			if fromFailed {
				summary.LateSettled++
			}
		} else if state != model.PaymentStateSettled {
			if store, ok := s.mpStore(); ok && full.OrderRef != "" {
				if after, err := store.GetMoonPayPaymentByOrderRef(ctx, full.OrderRef); err == nil && after.NeedsReview && after.Status != model.PaymentCompleted {
					summary.PaidNotCredited++
				}
			}
		}
	}
}

func (s *BillingService) ExpireDueSubscriptions(ctx context.Context) (int, error) {
	if n, err := s.ExpireMoonPayCheckouts(ctx); err != nil {
		s.log.Error("moonpay checkout expiry failed", zap.Error(err))
	} else if n > 0 {
		s.log.Info("expired unpaid moonpay checkouts", zap.Int64("count", n))
	}
	staleErr := s.failStalePendingPayments(ctx, "")
	if staleErr != nil {
		s.log.Error("stale pending payment update failed", zap.Error(staleErr))
	}
	subs, err := s.db.ListExpiredPremium(ctx, s.nowUTC())
	if err != nil {
		return 0, err
	}
	n := 0
	for _, sub := range subs {
		if err := s.expireOne(ctx, sub); err != nil {
			s.log.Error("expire failed", zap.String("account_hash", logging.HashIdentifier(sub.AccountID)), zap.Error(err))
			continue
		}
		n++
	}
	if staleErr != nil {
		return n, staleErr
	}
	return n, nil
}

// stalePendingPaymentAge is how long a Bitcoin payment may stay pending before
// purchase history shows it as failed. Confirmed payments are not eligible.
const stalePendingPaymentAge = 4 * 24 * time.Hour

func stalePendingCutoff(now time.Time) time.Time {
	return now.UTC().Add(-stalePendingPaymentAge)
}

// paymentIsStalePending reports whether a stored payment should be marked
// failed. The status must still be pending, and created_at must be strictly
// more than 4 days before now. Completed payments are never stale.
func paymentIsStalePending(status string, createdAt, now time.Time) bool {
	if status != model.PaymentPending {
		return false
	}
	return createdAt.Before(stalePendingCutoff(now))
}

// failStalePendingPayments applies paymentIsStalePending in the database.
// An empty accountID updates every account, which is the hourly maintenance
// path. A non-empty accountID updates only that account's stored payments.
func (s *BillingService) failStalePendingPayments(ctx context.Context, accountID string) error {
	cutoff := stalePendingCutoff(s.nowUTC())
	var n int64
	var err error
	if accountID == "" {
		n, err = s.db.FailStalePendingPayments(ctx, cutoff)
	} else {
		n, err = s.db.FailStalePendingPaymentsForAccount(ctx, accountID, cutoff)
	}
	if err != nil {
		return err
	}
	if n > 0 {
		s.log.Info("marked stale pending payments failed",
			zap.Int64("count", n),
			zap.Bool("account_scoped", accountID != ""),
		)
	}
	return nil
}

func (s *BillingService) paymentAwaitingConfirmation(ctx context.Context, accountID string) bool {
	if s.statusChecker == nil {
		return false
	}
	payment, err := s.db.GetLatestPendingPayment(ctx, accountID)
	if err != nil {
		return false
	}
	if normalizePaymentProvider(payment.Provider) != model.PaymentBTCPay {
		return false
	}
	status, err := s.statusChecker.GetInvoiceStatus(ctx, payment.ProviderTransactionID)
	if err != nil {
		s.log.Warn("invoice status check during checkout failed",
			zap.String("account_hash", logging.HashIdentifier(accountID)),
			zap.Error(err),
		)
		return false
	}
	return strings.ToLower(strings.TrimSpace(status)) == "processing"
}

func (s *BillingService) expireOne(ctx context.Context, sub *model.Subscription) error {
	now := s.nowUTC()
	sub.Tier = model.TierFree
	sub.Status = model.StatusActive
	sub.PaymentMethod = model.PaymentNone
	sub.CurrentPeriodStart = now
	sub.CurrentPeriodEnd = now.Add(100 * 365 * 24 * time.Hour)
	sub.CancelAtPeriodEnd = false
	sub.ExternalRef = ""
	if err := s.db.UpdateSubscription(ctx, sub); err != nil {
		return err
	}
	s.publishEvent("subscription.expired", map[string]interface{}{
		"account_id": sub.AccountID,
		"tier":       model.TierFree,
	})
	return nil
}

// renewedEventPayload is consumed by auth-svc and wg-manager entitlement sync.
// account_id and period_end are required — without them listeners no-op.
func renewedEventPayload(
	accountID, tier, paymentMethod, planID string,
	periodDays int,
	periodEnd time.Time,
) map[string]interface{} {
	return map[string]interface{}{
		"account_id":     accountID,
		"tier":           tier,
		"payment_method": paymentMethod,
		"plan_id":        planID,
		"period_days":    periodDays,
		"period_end":     periodEnd.UTC(),
	}
}

// PublishEvent sends a subscription lifecycle event. Play Billing uses it so
// auth-svc hears the same subjects as Bitcoin settlement.
func (s *BillingService) PublishEvent(subject string, payload map[string]interface{}) {
	s.publishEvent(subject, payload)
}

func (s *BillingService) publishEvent(subject string, payload map[string]interface{}) {
	if s.natsConn == nil {
		return
	}
	data, err := json.Marshal(payload)
	if err != nil {
		s.log.Error("failed to marshal event payload", zap.Error(err))
		return
	}
	if err := s.natsConn.Publish(subject, data); err != nil {
		s.log.Error("failed to publish NATS event", zap.String("subject", subject), zap.Error(err))
	}
}
