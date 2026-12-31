package service

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/veritasvpn/services/billing-svc/internal/model"
	"github.com/veritasvpn/services/billing-svc/internal/provider"
	"github.com/veritasvpn/services/billing-svc/internal/repository"
)

// In-memory giftOrderStore implementation on memBillingStore for unit tests.
func (m *memBillingStore) CreateGiftOrder(_ context.Context, o *repository.GiftOrder) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	cp := *o
	m.nextID++
	cp.ID = fmt.Sprintf("00000000-0000-4000-8000-%012d", m.nextID)
	if cp.Status == "" {
		cp.Status = repository.GiftStatusPending
	}
	if m.now != nil {
		cp.CreatedAt = m.now().UTC()
	}
	m.gifts = append(m.gifts, &cp)
	o.ID = cp.ID
	o.CreatedAt = cp.CreatedAt
	return nil
}

func (m *memBillingStore) AttachMoonPayGiftCharge(_ context.Context, orderRef, chargeToken string) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	for _, g := range m.gifts {
		if g.Provider == model.PaymentMoonPay && g.OrderRef == orderRef {
			g.ProviderRef = chargeToken
			return nil
		}
	}
	return pgx.ErrNoRows
}

func (m *memBillingStore) ExpireGiftOrder(_ context.Context, id string) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	for _, g := range m.gifts {
		if g.ID == id && g.Status == repository.GiftStatusPending {
			g.Status = repository.GiftStatusExpired
		}
	}
	return nil
}

func (m *memBillingStore) ExpireOverdueMoonPayGiftOrders(_ context.Context, now time.Time, grace time.Duration) (int64, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	cutoff := now.Add(-grace)
	var n int64
	for _, g := range m.gifts {
		if g.Provider == model.PaymentMoonPay && g.Status == repository.GiftStatusPending && g.CheckoutExpiresAt != nil && g.CheckoutExpiresAt.Before(cutoff) && g.ProviderState != "underpaid" {
			g.Status = repository.GiftStatusExpired
			n++
		}
	}
	return n, nil
}

func (m *memBillingStore) GetGiftOrderByProviderRef(_ context.Context, providerName, providerRef string) (*repository.GiftOrder, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	for _, g := range m.gifts {
		if g.Provider == providerName && g.ProviderRef == providerRef {
			cp := *g
			return &cp, nil
		}
	}
	return nil, pgx.ErrNoRows
}

func (m *memBillingStore) GetGiftOrderByOrderRef(_ context.Context, orderRef string) (*repository.GiftOrder, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	for _, g := range m.gifts {
		if g.Provider == model.PaymentMoonPay && g.OrderRef == orderRef {
			cp := *g
			return &cp, nil
		}
	}
	return nil, pgx.ErrNoRows
}

func (m *memBillingStore) ListGiftOrders(_ context.Context, buyerAccountID string) ([]repository.GiftOrder, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	out := make([]repository.GiftOrder, 0)
	for i := len(m.gifts) - 1; i >= 0; i-- {
		g := m.gifts[i]
		if g.BuyerAccountID != buyerAccountID {
			continue
		}
		cp := *g
		if m.vouchers != nil && cp.VoucherHash != "" {
			if v, ok := m.vouchers[cp.VoucherHash]; ok && v.redeemedAt != nil {
				cp.Redeemed = true
				cp.RedeemedAt = v.redeemedAt
			}
		}
		out = append(out, cp)
	}
	return out, nil
}

func (m *memBillingStore) MarkBTCPayGiftOrderPaid(_ context.Context, invoiceID string, paidAt time.Time) (bool, bool, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	for _, g := range m.gifts {
		if g.Provider == model.PaymentBTCPay && g.ProviderRef == invoiceID {
			if g.Status == repository.GiftStatusPaid || g.Status == repository.GiftStatusIssued {
				return true, true, nil
			}
			if g.Status != repository.GiftStatusPending {
				return true, true, nil
			}
			g.Status = repository.GiftStatusPaid
			t := paidAt.UTC()
			g.PaidAt = &t
			g.ProviderState = "paid"
			return true, false, nil
		}
	}
	return false, false, nil
}

func (m *memBillingStore) MarkMoonPayGiftOrderPaid(_ context.Context, orderID string, st repository.GiftMoonPaySettlement, paidAt time.Time) (bool, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	for _, g := range m.gifts {
		if g.ID == orderID {
			if g.Status == repository.GiftStatusPaid || g.Status == repository.GiftStatusIssued {
				return true, nil
			}
			if g.Status != repository.GiftStatusPending {
				return true, nil
			}
			g.Status = repository.GiftStatusPaid
			t := paidAt.UTC()
			g.PaidAt = &t
			if st.ChargeToken != "" {
				g.ProviderRef = st.ChargeToken
			}
			g.ProviderPaymentID = st.ProviderPaymentID
			g.ReceivedMinor = st.ReceivedMinor
			g.ProviderState = st.ProviderState
			g.NeedsReview = st.NeedsReview
			return false, nil
		}
	}
	return false, pgx.ErrNoRows
}

func (m *memBillingStore) RecordMoonPayGiftUnderpaid(_ context.Context, orderID string, receivedMinor int64) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	for _, g := range m.gifts {
		if g.ID == orderID && g.Status == repository.GiftStatusPending {
			g.ProviderState = "underpaid"
			if receivedMinor > g.ReceivedMinor {
				g.ReceivedMinor = receivedMinor
			}
			g.NeedsReview = true
		}
	}
	return nil
}

func (m *memBillingStore) FlagMoonPayGiftReview(_ context.Context, orderID, state string, receivedMinor int64, providerPaymentID string) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	for _, g := range m.gifts {
		if g.ID == orderID {
			g.NeedsReview = true
			if state != "" {
				g.ProviderState = state
			}
			if receivedMinor > g.ReceivedMinor {
				g.ReceivedMinor = receivedMinor
			}
			if providerPaymentID != "" && g.ProviderPaymentID == "" {
				g.ProviderPaymentID = providerPaymentID
			}
		}
	}
	return nil
}

func (m *memBillingStore) ClaimGiftOrder(_ context.Context, orderID, buyerAccountID, codeHash string, now time.Time) (*repository.GiftOrder, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	for _, g := range m.gifts {
		if g.ID != orderID {
			continue
		}
		if g.BuyerAccountID != buyerAccountID {
			return nil, repository.ErrGiftOrderNotFound
		}
		switch g.Status {
		case repository.GiftStatusIssued:
			return nil, repository.ErrGiftAlreadyClaimed
		case repository.GiftStatusPending:
			return nil, repository.ErrGiftNotPaid
		case repository.GiftStatusExpired, repository.GiftStatusRefunded:
			return nil, repository.ErrGiftNotClaimable
		case repository.GiftStatusPaid:
		default:
			return nil, repository.ErrGiftNotClaimable
		}
		if m.vouchers == nil {
			m.vouchers = map[string]*memVoucher{}
		}
		m.vouchers[codeHash] = &memVoucher{
			codeHash: codeHash,
			days:     g.PeriodDays,
			batch:    "gift-order:" + g.ID,
			kind:     "gift",
		}
		g.Status = repository.GiftStatusIssued
		g.VoucherHash = codeHash
		t := now.UTC()
		g.IssuedAt = &t
		cp := *g
		return &cp, nil
	}
	return nil, repository.ErrGiftOrderNotFound
}

func signBTCPayTestPayload(secret string, payload []byte) string {
	mac := hmac.New(sha256.New, []byte(secret))
	mac.Write(payload)
	return "sha256=" + hex.EncodeToString(mac.Sum(nil))
}

func TestBTCPayGiftOrderWebhookDoesNotExtendBuyerAndIsIdempotent(t *testing.T) {
	now := time.Date(2027, 2, 10, 12, 0, 0, 0, time.UTC)
	svc, store, _, _ := newTestBillingService(t, now, 730)
	secret := "test-btcpay-secret"
	svc.btcpay = provider.NewBTCPayProvider(svc.log, "http://127.0.0.1", "key", "store", secret, testRedirect)

	// Buyer already has an active subscription ending in 10 days.
	origEnd := now.Add(10 * 24 * time.Hour)
	store.subs["buyer-1"] = &model.Subscription{
		ID: "sub-1", AccountID: "buyer-1", Tier: model.TierPremium, Status: model.StatusActive,
		CurrentPeriodStart: now.Add(-20 * 24 * time.Hour), CurrentPeriodEnd: origEnd,
	}

	ctx := context.Background()
	res, err := svc.CreateGiftCheckout(ctx, "buyer-1", model.PaymentBTCPay, "", model.PlanMonthly, testRedirect)
	if err != nil {
		t.Fatalf("CreateGiftCheckout: %v", err)
	}
	if res.OrderID == "" || res.CheckoutURL == "" {
		t.Fatalf("expected order id and checkout url, got %+v", res)
	}
	invID := store.gifts[0].ProviderRef

	// Simulate BTCPay InvoiceSettled webhook twice.
	payload, _ := json.Marshal(map[string]any{
		"type": "InvoiceSettled",
		"invoiceId": invID,
		"metadata": map[string]string{"account_id": "buyer-1", "tier": "premium", "plan_id": "premium_monthly"},
	})
	sig := signBTCPayTestPayload(secret, payload)
	if err := svc.ProcessBTCPayWebhook(ctx, payload, sig); err != nil {
		t.Fatalf("first webhook: %v", err)
	}
	if err := svc.ProcessBTCPayWebhook(ctx, payload, sig); err != nil {
		t.Fatalf("duplicate webhook: %v", err)
	}

	// Buyer subscription end date must be completely unchanged.
	if !store.subs["buyer-1"].CurrentPeriodEnd.Equal(origEnd) {
		t.Fatalf("buyer subscription was extended: got %v want %v", store.subs["buyer-1"].CurrentPeriodEnd, origEnd)
	}

	// Claim returns formatted code once.
	claim, err := svc.ClaimGiftOrder(ctx, "buyer-1", res.OrderID)
	if err != nil {
		t.Fatalf("ClaimGiftOrder: %v", err)
	}
	if len(strings.ReplaceAll(claim.Code, "-", "")) != 20 || claim.Days != 30 {
		t.Fatalf("unexpected claim result: %+v", claim)
	}
	// Second claim is rejected.
	if _, err := svc.ClaimGiftOrder(ctx, "buyer-1", res.OrderID); !errors.Is(err, ErrGiftAlreadyClaimed) {
		t.Fatalf("second claim: got %v want ErrGiftAlreadyClaimed", err)
	}
	// Claim by another account is refused.
	if _, err := svc.ClaimGiftOrder(ctx, "other-user", res.OrderID); !errors.Is(err, ErrGiftOrderNotFound) {
		t.Fatalf("other account claim: got %v want ErrGiftOrderNotFound", err)
	}
	// Only 1 voucher was created.
	if len(store.vouchers) != 1 {
		t.Fatalf("expected 1 voucher, got %d", len(store.vouchers))
	}
}

func TestMoonPayGiftOrderCheckoutWebhookAndIdempotency(t *testing.T) {
	f := newMoonPayFixture(t, true)
	ctx := context.Background()

	origEnd := f.now.Add(15 * 24 * time.Hour)
	f.store.subs["buyer-mp"] = &model.Subscription{
		ID: "sub-mp", AccountID: "buyer-mp", Tier: model.TierPremium, Status: model.StatusActive,
		CurrentPeriodStart: f.now.Add(-15 * 24 * time.Hour), CurrentPeriodEnd: origEnd,
	}

	res, err := f.svc.CreateGiftCheckout(ctx, "buyer-mp", model.PaymentMoonPay, model.AssetUSDC, model.PlanAnnual, testRedirect)
	if err != nil {
		t.Fatalf("CreateGiftCheckout moonpay: %v", err)
	}
	req, _ := f.mp.LastCreated()
	var meta struct { Ref string `json:"ref"` }
	_ = json.Unmarshal([]byte(req.AdditionalJSON), &meta)
	chargeTok := provider.ChargeTokenFromPageURL(res.CheckoutURL)
	ord := createdOrder{ref: meta.Ref, token: chargeTok, url: res.CheckoutURL}

	// Underpaid webhook must NOT mark gift paid.
	underBody := f.createdBody(ord, model.AssetUSDC, model.PlanAnnual, payOpts{amount: "29000000"})
	underSig := signMoonPayTest(f.token, underBody)
	if wres, err := f.svc.ProcessMoonPayWebhook(ctx, underBody, underSig); err != nil || wres != MoonPayResultIgnored {
		t.Fatalf("underpaid webhook: res=%q err=%v", wres, err)
	}
	if _, err := f.svc.ClaimGiftOrder(ctx, "buyer-mp", res.OrderID); !errors.Is(err, ErrGiftNotPaid) {
		t.Fatalf("claim after underpaid: got %v want ErrGiftNotPaid", err)
	}

	// Exact payment settles gift order.
	paidBody := f.createdBody(ord, model.AssetUSDC, model.PlanAnnual, payOpts{})
	paidSig := signMoonPayTest(f.token, paidBody)
	if wres, err := f.svc.ProcessMoonPayWebhook(ctx, paidBody, paidSig); err != nil || wres != MoonPayResultAccepted {
		t.Fatalf("paid webhook: res=%q err=%v", wres, err)
	}
	// Duplicate webhook returns duplicate and does not extend buyer.
	if wres, err := f.svc.ProcessMoonPayWebhook(ctx, paidBody, paidSig); err != nil || wres != MoonPayResultDuplicate {
		t.Fatalf("duplicate webhook: res=%q err=%v", wres, err)
	}
	if !f.store.subs["buyer-mp"].CurrentPeriodEnd.Equal(origEnd) {
		t.Fatal("moonpay gift webhook extended buyer subscription")
	}

	// Claim mints a 365-day voucher once.
	claim, err := f.svc.ClaimGiftOrder(ctx, "buyer-mp", res.OrderID)
	if err != nil || claim.Days != 365 {
		t.Fatalf("ClaimGiftOrder: res=%+v err=%v", claim, err)
	}
}

func TestMoonPayGiftOrderOverpaidAndWrongPaylink(t *testing.T) {
	f := newMoonPayFixture(t, true)
	ctx := context.Background()

	// Overpaid settles the gift order and flags review (no automatic refund).
	res, err := f.svc.CreateGiftCheckout(ctx, "buyer-over", model.PaymentMoonPay, model.AssetUSDT, model.PlanMonthly, testRedirect)
	if err != nil {
		t.Fatalf("CreateGiftCheckout: %v", err)
	}
	req, _ := f.mp.LastCreated()
	var meta struct { Ref string `json:"ref"` }
	_ = json.Unmarshal([]byte(req.AdditionalJSON), &meta)
	ord := createdOrder{ref: meta.Ref, token: provider.ChargeTokenFromPageURL(res.CheckoutURL), url: res.CheckoutURL}

	// Wrong paylink must be flagged for review and not mark paid.
	wrongBody := f.createdBody(ord, model.AssetUSDT, model.PlanMonthly, payOpts{paylink: "wrong-paylink"})
	if wres, err := f.svc.ProcessMoonPayWebhook(ctx, wrongBody, signMoonPayTest(f.token, wrongBody)); err != nil || wres != MoonPayResultReview {
		t.Fatalf("wrong paylink: res=%q err=%v", wres, err)
	}
	if _, err := f.svc.ClaimGiftOrder(ctx, "buyer-over", res.OrderID); !errors.Is(err, ErrGiftNotPaid) {
		t.Fatalf("claim after wrong paylink: got %v want ErrGiftNotPaid", err)
	}

	// Overpaid (4.00 USDT for $3 monthly) settles gift order and returns review.
	overBody := f.createdBody(ord, model.AssetUSDT, model.PlanMonthly, payOpts{amount: "4000000"})
	if wres, err := f.svc.ProcessMoonPayWebhook(ctx, overBody, signMoonPayTest(f.token, overBody)); err != nil || wres != MoonPayResultReview {
		t.Fatalf("overpaid: res=%q err=%v", wres, err)
	}
	claim, err := f.svc.ClaimGiftOrder(ctx, "buyer-over", res.OrderID)
	if err != nil || claim.Days != 30 {
		t.Fatalf("claim after overpaid: res=%+v err=%v", claim, err)
	}
}

func signMoonPayTest(secret string, body []byte) string {
	mac := hmac.New(sha256.New, []byte(secret))
	mac.Write(body)
	return hex.EncodeToString(mac.Sum(nil))
}
