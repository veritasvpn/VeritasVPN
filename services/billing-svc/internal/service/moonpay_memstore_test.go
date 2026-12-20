package service

import (
	"context"
	"fmt"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/veritasvpn/services/billing-svc/internal/model"
	"github.com/veritasvpn/services/billing-svc/internal/repository"
)

func (m *memBillingStore) CreateMoonPayPayment(_ context.Context, pr *model.PaymentRecord) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	cp := *pr
	m.nextID++
	cp.ID = fmt.Sprintf("pay-%d", m.nextID)
	cp.Provider = model.PaymentMoonPay
	cp.ProviderTransactionID = repository.MoonPayPlaceholderTxn(cp.OrderRef)
	cp.ProviderState = "created"
	if m.now != nil {
		cp.CreatedAt = m.now().UTC()
	}
	m.pays = append(m.pays, &cp)
	pr.ID = cp.ID
	pr.ProviderTransactionID = cp.ProviderTransactionID
	return nil
}

func (m *memBillingStore) findMoonPay(match func(*model.PaymentRecord) bool) *model.PaymentRecord {
	for _, p := range m.pays {
		if p.Provider == model.PaymentMoonPay && match(p) {
			return p
		}
	}
	return nil
}

func (m *memBillingStore) AttachMoonPayCharge(_ context.Context, orderRef, token string) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	p := m.findMoonPay(func(p *model.PaymentRecord) bool { return p.OrderRef == orderRef })
	if p == nil {
		return pgx.ErrNoRows
	}
	if p.ProviderTransactionID == repository.MoonPayPlaceholderTxn(orderRef) {
		p.ProviderTransactionID = token
		return nil
	}
	if p.ProviderTransactionID != token {
		return fmt.Errorf("moonpay order already has a different charge")
	}
	return nil
}

func (m *memBillingStore) FailMoonPayOrder(_ context.Context, orderRef string) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	if p := m.findMoonPay(func(p *model.PaymentRecord) bool { return p.OrderRef == orderRef }); p != nil && p.Status == model.PaymentPending {
		p.Status = model.PaymentFailed
	}
	return nil
}

func (m *memBillingStore) getMoonPayCopy(match func(*model.PaymentRecord) bool) (*model.PaymentRecord, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if p := m.findMoonPay(match); p != nil {
		cp := *p
		return &cp, nil
	}
	return nil, pgx.ErrNoRows
}

func (m *memBillingStore) GetMoonPayPaymentByChargeToken(_ context.Context, token string) (*model.PaymentRecord, error) {
	if token == "" {
		return nil, pgx.ErrNoRows
	}
	return m.getMoonPayCopy(func(p *model.PaymentRecord) bool { return p.ProviderTransactionID == token })
}

func (m *memBillingStore) GetMoonPayPaymentByOrderRef(_ context.Context, ref string) (*model.PaymentRecord, error) {
	if ref == "" {
		return nil, pgx.ErrNoRows
	}
	return m.getMoonPayCopy(func(p *model.PaymentRecord) bool { return p.OrderRef == ref })
}

func (m *memBillingStore) GetMoonPayPaymentByProviderPaymentID(_ context.Context, id string) (*model.PaymentRecord, error) {
	if id == "" {
		return nil, pgx.ErrNoRows
	}
	return m.getMoonPayCopy(func(p *model.PaymentRecord) bool { return p.ProviderPaymentID == id })
}

func (m *memBillingStore) ListOpenMoonPayPayments(_ context.Context, accountID string) ([]model.PaymentRecord, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	var out []model.PaymentRecord
	for i := len(m.pays) - 1; i >= 0; i-- {
		p := m.pays[i]
		if p.Provider == model.PaymentMoonPay && p.AccountID == accountID && p.Status == model.PaymentPending {
			out = append(out, *p)
		}
	}
	return out, nil
}

func (m *memBillingStore) RecordMoonPayUnderpaid(_ context.Context, id string, received int64) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	if p := m.findMoonPay(func(p *model.PaymentRecord) bool { return p.ID == id }); p != nil && p.Status != model.PaymentCompleted {
		p.ProviderState = model.ProviderStateUnderpaid
		if received > p.ReceivedMinor {
			p.ReceivedMinor = received
		}
	}
	return nil
}

func (m *memBillingStore) FlagMoonPayReview(_ context.Context, id, state string, received int64, txID string) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	if p := m.findMoonPay(func(p *model.PaymentRecord) bool { return p.ID == id }); p != nil {
		p.NeedsReview = true
		p.ProviderState = state
		if received > p.ReceivedMinor {
			p.ReceivedMinor = received
		}
		if p.ProviderPaymentID == "" {
			p.ProviderPaymentID = txID
		}
	}
	return nil
}

func (m *memBillingStore) FailExpiredMoonPayPayments(_ context.Context, now time.Time, grace time.Duration) (int64, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	var n int64
	for _, p := range m.pays {
		if p.Provider == model.PaymentMoonPay && p.Status == model.PaymentPending && p.ProviderState != model.ProviderStateUnderpaid &&
			p.CheckoutExpiresAt != nil && p.CheckoutExpiresAt.Add(grace).Before(now) {
			p.Status = model.PaymentFailed
			n++
		}
	}
	return n, nil
}

func (m *memBillingStore) CountNeedsReview(_ context.Context) (int64, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	var n int64
	for _, p := range m.pays {
		if p.NeedsReview {
			n++
		}
	}
	return n, nil
}

func (m *memBillingStore) LatestMoonPayReview(_ context.Context, accountID string) (string, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	for i := len(m.pays) - 1; i >= 0; i-- {
		p := m.pays[i]
		if p.AccountID == accountID && p.Provider == model.PaymentMoonPay && p.NeedsReview {
			if p.ProviderState == model.ProviderStateOverpaid || (p.ProviderState != model.ProviderStateUnmatched && p.ExpectedMinor > 0 && p.ReceivedMinor > p.ExpectedMinor) {
				return model.ReviewOverpaid, nil
			}
			return model.ReviewUnmatched, nil
		}
	}
	return "", nil
}

func (m *memBillingStore) SettleMoonPayOrderTx(_ context.Context, orderRef string, st repository.MoonPaySettlement, apply func(pr *model.PaymentRecord, sub *model.Subscription) error) (bool, bool, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	pr := m.findMoonPay(func(p *model.PaymentRecord) bool { return p.OrderRef == orderRef })
	if pr == nil {
		return false, false, pgx.ErrNoRows
	}
	if pr.Status == model.PaymentCompleted {
		return true, false, nil
	}
	if pr.Status != model.PaymentPending && pr.Status != model.PaymentFailed {
		return false, false, fmt.Errorf("payment status %q cannot be settled", pr.Status)
	}
	late := pr.Status == model.PaymentFailed
	if st.ChargeToken != "" && pr.ProviderTransactionID == repository.MoonPayPlaceholderTxn(orderRef) {
		pr.ProviderTransactionID = st.ChargeToken
	}
	sub, ok := m.subs[pr.AccountID]
	if !ok {
		return false, false, pgx.ErrNoRows
	}
	subCopy := cloneSub(sub)
	prCopy := *pr
	if err := apply(&prCopy, subCopy); err != nil {
		return false, false, err
	}
	m.subs[pr.AccountID] = subCopy
	pr.Status = model.PaymentCompleted
	if st.ReceivedMinor > pr.ReceivedMinor {
		pr.ReceivedMinor = st.ReceivedMinor
	}
	if st.ProviderPaymentID != "" {
		pr.ProviderPaymentID = st.ProviderPaymentID
	}
	if st.ProviderState != "" {
		pr.ProviderState = st.ProviderState
	} else if late {
		pr.ProviderState = "late_settled"
	}
	pr.NeedsReview = st.NeedsReview || late || pr.NeedsReview
	start, end := subCopy.CurrentPeriodStart, subCopy.CurrentPeriodEnd
	pr.CreditedPeriodStart = &start
	pr.CreditedPeriodEnd = &end
	m.settled++
	return false, late, nil
}
