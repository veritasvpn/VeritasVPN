package service

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/veritasvpn/lib/logging"
	"github.com/veritasvpn/services/billing-svc/internal/model"
	"github.com/veritasvpn/services/billing-svc/internal/provider"
	"github.com/veritasvpn/services/billing-svc/internal/repository"
	"go.uber.org/zap"
)

var (
	ErrGiftOrderNotFound  = repository.ErrGiftOrderNotFound
	ErrGiftAlreadyClaimed = repository.ErrGiftAlreadyClaimed
	ErrGiftNotPaid        = repository.ErrGiftNotPaid
	ErrGiftNotClaimable   = repository.ErrGiftNotClaimable
)

type giftOrderStore interface {
	CreateGiftOrder(ctx context.Context, o *repository.GiftOrder) error
	AttachMoonPayGiftCharge(ctx context.Context, orderRef, chargeToken string) error
	ExpireGiftOrder(ctx context.Context, id string) error
	ExpireOverdueMoonPayGiftOrders(ctx context.Context, now time.Time, grace time.Duration) (int64, error)
	GetGiftOrderByProviderRef(ctx context.Context, providerName, providerRef string) (*repository.GiftOrder, error)
	GetGiftOrderByOrderRef(ctx context.Context, orderRef string) (*repository.GiftOrder, error)
	ListGiftOrders(ctx context.Context, buyerAccountID string) ([]repository.GiftOrder, error)
	MarkBTCPayGiftOrderPaid(ctx context.Context, invoiceID string, paidAt time.Time) (found bool, alreadyPaid bool, err error)
	MarkMoonPayGiftOrderPaid(ctx context.Context, orderID string, st repository.GiftMoonPaySettlement, paidAt time.Time) (alreadyPaid bool, err error)
	RecordMoonPayGiftUnderpaid(ctx context.Context, orderID string, receivedMinor int64) error
	FlagMoonPayGiftReview(ctx context.Context, orderID, state string, receivedMinor int64, providerPaymentID string) error
	ClaimGiftOrder(ctx context.Context, orderID, buyerAccountID, codeHash string, now time.Time) (*repository.GiftOrder, error)
}

func (s *BillingService) giftStore() (giftOrderStore, bool) {
	gs, ok := s.db.(giftOrderStore)
	return gs, ok
}

// CreateGiftCheckoutResult is returned when a gift checkout is started.
type CreateGiftCheckoutResult struct {
	OrderID     string `json:"id"`
	CheckoutURL string `json:"checkout_url"`
}

// CreateGiftCheckout starts a Bitcoin (BTCPay) or USDC/USDT (MoonPay) checkout
// for a 30-day or 365-day gift code. Unlike subscription checkouts, buying a
// gift does not touch or require eligibility on the buyer's own subscription.
func (s *BillingService) CreateGiftCheckout(ctx context.Context, buyerAccountID, paymentMethod, asset, planID, redirectURL string) (*CreateGiftCheckoutResult, error) {
	if buyerAccountID == "" {
		return nil, fmt.Errorf("account_id is required")
	}
	gs, ok := s.giftStore()
	if !ok {
		return nil, fmt.Errorf("gift store unavailable")
	}
	plan, ok := model.PlanByID(planID)
	if !ok {
		return nil, fmt.Errorf("unknown billing plan")
	}
	switch paymentMethod {
	case "", model.PaymentBTCPay:
		return s.createBTCPayGiftCheckout(ctx, gs, buyerAccountID, plan, redirectURL)
	case model.PaymentMoonPay:
		return s.createMoonPayGiftCheckout(ctx, gs, buyerAccountID, asset, plan, redirectURL)
	default:
		return nil, fmt.Errorf("unsupported payment method")
	}
}

func (s *BillingService) createBTCPayGiftCheckout(ctx context.Context, gs giftOrderStore, buyerAccountID string, plan model.Plan, redirectURL string) (*CreateGiftCheckoutResult, error) {
	if err := s.bitcoinReady(ctx); err != nil {
		return nil, err
	}
	amountUSD := float64(plan.PriceCents) / 100.0
	invoiceID, checkoutURL, err := s.invoices.CreateInvoice(buyerAccountID, model.TierPremium, model.PaymentBTCPay, plan.ID, amountUSD, redirectURL)
	if err != nil {
		if errors.Is(err, provider.ErrStoreWalletNotConfigured) {
			return nil, ErrBitcoinWalletNotConfigured
		}
		return nil, fmt.Errorf("create gift invoice: %w", err)
	}
	order := &repository.GiftOrder{
		BuyerAccountID: buyerAccountID,
		PlanID:         plan.ID,
		PeriodDays:     plan.PeriodDays,
		AmountCents:    plan.PriceCents,
		Provider:       model.PaymentBTCPay,
		ProviderRef:    invoiceID,
		Status:         repository.GiftStatusPending,
	}
	if err := gs.CreateGiftOrder(ctx, order); err != nil {
		return nil, fmt.Errorf("store gift order: %w", err)
	}
	s.log.Info("gift checkout created",
		zap.String("account_hash", logging.HashIdentifier(buyerAccountID)),
		zap.String("provider", model.PaymentBTCPay),
		zap.String("plan_id", plan.ID),
	)
	return &CreateGiftCheckoutResult{OrderID: order.ID, CheckoutURL: checkoutURL}, nil
}

func (s *BillingService) createMoonPayGiftCheckout(ctx context.Context, gs giftOrderStore, buyerAccountID, asset string, plan model.Plan, redirectURL string) (*CreateGiftCheckoutResult, error) {
	asset, ok := normalizeAsset(asset)
	if !ok {
		return nil, ErrStablecoinInvalidAsset
	}
	if !s.StablecoinAvailableFor(buyerAccountID, asset) {
		return nil, ErrStablecoinOff
	}
	paylinkID := s.paylinkFor(asset, plan.ID)
	if paylinkID == "" {
		return nil, ErrStablecoinOff
	}
	ref, err := newOrderRef()
	if err != nil {
		return nil, err
	}
	now := s.nowUTC()
	expires := now.Add(s.stablecoin.ChargeTTL)
	order := &repository.GiftOrder{
		BuyerAccountID:    buyerAccountID,
		PlanID:            plan.ID,
		PeriodDays:        plan.PeriodDays,
		AmountCents:       plan.PriceCents,
		Provider:          model.PaymentMoonPay,
		ProviderRef:       repository.MoonPayGiftPlaceholderRef(ref),
		OrderRef:          ref,
		Asset:             asset,
		Chain:             model.ChainSolana,
		ExpectedMinor:     stablecoinMinor(plan),
		ProviderState:     "created",
		Status:            repository.GiftStatusPending,
		CheckoutExpiresAt: &expires,
	}
	if err := gs.CreateGiftOrder(ctx, order); err != nil {
		return nil, fmt.Errorf("store moonpay gift order: %w", err)
	}

	meta, _ := json.Marshal(map[string]string{"ref": ref})
	charge, err := s.moonpay.CreateCharge(ctx, provider.CreateChargeRequest{
		PaylinkID:          paylinkID,
		ExpiresAt:          expires,
		SuccessRedirectURL: redirectURL,
		AdditionalJSON:     string(meta),
	})
	if err != nil {
		_ = gs.ExpireGiftOrder(ctx, order.ID)
		s.log.Error("moonpay gift charge creation failed",
			zap.String("account_hash", logging.HashIdentifier(buyerAccountID)), zap.Error(err))
		return nil, fmt.Errorf("moonpay gift charge creation failed")
	}
	if !strings.HasPrefix(charge.PageURL, s.stablecoin.CheckoutPrefix) {
		if charge.Token != "" {
			_ = s.moonpay.ExpireCharge(ctx, charge.Token)
		}
		_ = gs.ExpireGiftOrder(ctx, order.ID)
		s.metrics.RecordCheckoutError(model.PaymentMoonPay, "unexpected_checkout_url")
		s.log.Error("moonpay returned a gift checkout url outside the allowed prefix; charge expired",
			zap.String("account_hash", logging.HashIdentifier(buyerAccountID)))
		return nil, fmt.Errorf("moonpay checkout url rejected")
	}
	if err := gs.AttachMoonPayGiftCharge(ctx, ref, charge.Token); err != nil {
		s.log.Warn("could not store moonpay gift charge token",
			zap.String("account_hash", logging.HashIdentifier(buyerAccountID)), zap.Error(err))
	}

	s.log.Info("gift checkout created",
		zap.String("account_hash", logging.HashIdentifier(buyerAccountID)),
		zap.String("provider", model.PaymentMoonPay),
		zap.String("asset", asset),
		zap.String("plan_id", plan.ID),
	)
	return &CreateGiftCheckoutResult{OrderID: order.ID, CheckoutURL: charge.PageURL}, nil
}

// ListGiftOrders returns the buyer's gift orders and statuses (never voucher codes).
func (s *BillingService) ListGiftOrders(ctx context.Context, buyerAccountID string) ([]repository.GiftOrder, error) {
	gs, ok := s.giftStore()
	if !ok {
		return nil, fmt.Errorf("gift store unavailable")
	}
	orders, err := gs.ListGiftOrders(ctx, buyerAccountID)
	if err != nil {
		return nil, err
	}
	// Best-effort status recovery for pending BTCPay gift orders if a webhook was missed.
	if s.statusChecker != nil {
		reconciled := false
		for _, o := range orders {
			if o.Provider != model.PaymentBTCPay || o.Status != repository.GiftStatusPending || o.ProviderRef == "" {
				continue
			}
			st, err := s.statusChecker.GetInvoiceStatus(ctx, o.ProviderRef)
			if err != nil {
				continue
			}
			switch strings.ToLower(strings.TrimSpace(st)) {
			case "settled":
				if found, _, err := gs.MarkBTCPayGiftOrderPaid(ctx, o.ProviderRef, s.nowUTC()); err == nil && found {
					reconciled = true
				}
			case "expired", "invalid":
				if err := gs.ExpireGiftOrder(ctx, o.ID); err == nil {
					reconciled = true
				}
			}
		}
		if reconciled {
			if fresh, err := gs.ListGiftOrders(ctx, buyerAccountID); err == nil {
				orders = fresh
			}
		}
	}
	return orders, nil
}

// ClaimGiftOrder mints the voucher for a paid gift order and returns the plaintext code once.
func (s *BillingService) ClaimGiftOrder(ctx context.Context, buyerAccountID, orderID string) (*repository.GiftClaimResult, error) {
	gs, ok := s.giftStore()
	if !ok {
		return nil, fmt.Errorf("gift store unavailable")
	}
	code, err := repository.GenerateVoucherCode()
	if err != nil {
		return nil, err
	}
	hash := repository.HashVoucherCode(code)
	order, err := gs.ClaimGiftOrder(ctx, orderID, buyerAccountID, hash, s.nowUTC())
	if err != nil {
		return nil, err
	}
	issuedAt := s.nowUTC()
	if order.IssuedAt != nil {
		issuedAt = *order.IssuedAt
	}
	s.log.Info("gift code claimed",
		zap.String("account_hash", logging.HashIdentifier(buyerAccountID)),
		zap.String("plan_id", order.PlanID),
		zap.Int("days", order.PeriodDays),
	)
	return &repository.GiftClaimResult{
		ID:       order.ID,
		Code:     repository.FormatVoucherCode(code),
		Days:     order.PeriodDays,
		PlanID:   order.PlanID,
		IssuedAt: issuedAt,
	}, nil
}

// settleBTCPayGiftOrder checks whether invoiceID belongs to a gift order and
// marks it paid without touching the buyer's own subscription or referrals.
func (s *BillingService) settleBTCPayGiftOrder(ctx context.Context, invoiceID string) (bool, error) {
	gs, ok := s.giftStore()
	if !ok {
		return false, nil
	}
	found, alreadyPaid, err := gs.MarkBTCPayGiftOrderPaid(ctx, invoiceID, s.nowUTC())
	if err != nil {
		return false, err
	}
	if !found {
		return false, nil
	}
	if !alreadyPaid {
		s.log.Info("btcpay gift order marked paid",
			zap.String("invoice_hash", logging.HashIdentifier(invoiceID)),
		)
	}
	return true, nil
}

func (s *BillingService) findMoonPayGiftOrder(ctx context.Context, gs giftOrderStore, chargeToken, ref string) (*repository.GiftOrder, error) {
	if chargeToken != "" {
		o, err := gs.GetGiftOrderByProviderRef(ctx, model.PaymentMoonPay, chargeToken)
		if err == nil {
			return o, nil
		}
		if !errors.Is(err, pgx.ErrNoRows) {
			return nil, err
		}
	}
	if ref != "" {
		o, err := gs.GetGiftOrderByOrderRef(ctx, ref)
		if err == nil {
			return o, nil
		}
		if !errors.Is(err, pgx.ErrNoRows) {
			return nil, err
		}
	}
	return nil, pgx.ErrNoRows
}

func giftMoonPayChargeToken(o *repository.GiftOrder) string {
	if o == nil || o.ProviderRef == "" || strings.HasPrefix(o.ProviderRef, "moonpay-gift:") {
		return ""
	}
	return o.ProviderRef
}

// applyMoonPayGiftPayment verifies and settles a MoonPay payment for a gift order.
// It mirrors applyMoonPayPayment security checks and never extends the buyer's subscription.
func (s *BillingService) applyMoonPayGiftPayment(ctx context.Context, gs giftOrderStore, order *repository.GiftOrder, obs moonPayObservation) (MoonPayWebhookResult, error) {
	received, _ := paidMinor(obs.Meta)

	if order.Status == repository.GiftStatusPaid || order.Status == repository.GiftStatusIssued {
		return MoonPayResultDuplicate, nil
	}

	review := func(reason string) (MoonPayWebhookResult, error) {
		if err := gs.FlagMoonPayGiftReview(ctx, order.ID, model.ProviderStateUnmatched, received, obs.TxID); err != nil {
			s.log.Error("could not flag moonpay gift order for review", zap.Error(err))
		}
		s.log.Warn("moonpay gift payment flagged for review",
			zap.String("reason", reason),
			zap.String("source", obs.Source),
		)
		return MoonPayResultReview, nil
	}

	if order.Status != repository.GiftStatusPending {
		return review("late_payment")
	}
	if obs.Meta == nil {
		return review("missing_transaction")
	}
	status := strings.ToUpper(strings.TrimSpace(obs.Meta.TransactionStatus))
	if status != "SUCCESS" {
		return MoonPayResultIgnored, nil
	}
	if tok := giftMoonPayChargeToken(order); tok != "" && obs.ChargeToken != "" && tok != obs.ChargeToken {
		return review("charge_mismatch")
	}
	want := s.paylinkFor(order.Asset, order.PlanID)
	if want == "" || obs.PaylinkID != want {
		return review("wrong_paylink")
	}
	if obs.Ref == "" && obs.Source != "webhook" && obs.ChargeToken != "" && obs.ChargeToken == giftMoonPayChargeToken(order) {
		// Charge polls may omit metadata; charge token binds the payment.
	} else if obs.Ref == "" || obs.Ref != order.OrderRef {
		return review("ref_mismatch")
	}
	if ok, reason := assetMatches(obs.Meta, order.Asset); !ok {
		return review(reason)
	}
	if !strings.EqualFold(order.Chain, model.ChainSolana) {
		return review("wrong_chain")
	}
	wallets := obs.RecipientWallets
	checked := obs.RecipientChecked
	if !checked && s.moonpay.APIConfigured() {
		tok := obs.ChargeToken
		if tok == "" {
			tok = giftMoonPayChargeToken(order)
		}
		if tok != "" {
			charge, err := s.moonpay.GetCharge(ctx, tok)
			if err != nil {
				return "", fmt.Errorf("%w: moonpay charge lookup failed", ErrMoonPayTemporary)
			}
			wallets = charge.RecipientWallets()
			checked = true
		}
	}
	if checked && len(wallets) > 0 {
		if obs.Meta.RecipientPK == "" || !containsString(wallets, obs.Meta.RecipientPK) {
			return review("wrong_recipient")
		}
	}
	if _, ok := paidMinor(obs.Meta); !ok {
		return review("missing_amount")
	}
	if received < order.ExpectedMinor {
		if err := gs.RecordMoonPayGiftUnderpaid(ctx, order.ID, received); err != nil {
			return "", fmt.Errorf("%w: %v", ErrMoonPayTemporary, err)
		}
		return MoonPayResultIgnored, nil
	}

	overpaid := received > order.ExpectedMinor
	st := repository.GiftMoonPaySettlement{
		ChargeToken:       obs.ChargeToken,
		ProviderPaymentID: obs.TxID,
		ReceivedMinor:     received,
		ProviderState:     "paid",
		NeedsReview:       overpaid,
	}
	if overpaid {
		st.ProviderState = model.ProviderStateOverpaid
	}
	already, err := gs.MarkMoonPayGiftOrderPaid(ctx, order.ID, st, s.nowUTC())
	if err != nil {
		return "", fmt.Errorf("%w: %v", ErrMoonPayTemporary, err)
	}
	if already {
		return MoonPayResultDuplicate, nil
	}
	s.log.Info("moonpay gift order marked paid",
		zap.String("account_hash", logging.HashIdentifier(order.BuyerAccountID)),
		zap.String("plan_id", order.PlanID),
		zap.Bool("overpaid", overpaid),
	)
	if overpaid {
		return MoonPayResultReview, nil
	}
	return MoonPayResultAccepted, nil
}
