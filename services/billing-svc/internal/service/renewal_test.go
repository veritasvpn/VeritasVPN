package service

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"sync"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/veritasvpn/lib/logging"
	"github.com/veritasvpn/services/billing-svc/internal/model"
	"github.com/veritasvpn/services/billing-svc/internal/repository"
)

type memVoucher struct {
	codeHash   string
	days       int
	batch      string
	kind       string
	redeemedBy string
	redeemedAt *time.Time
}

type memBillingStore struct {
	mu       sync.Mutex
	now      func() time.Time
	subs     map[string]*model.Subscription
	pays     []*model.PaymentRecord
	gifts    []*repository.GiftOrder
	vouchers map[string]*memVoucher
	nextID   int
	settled  int
}

func newMemBillingStore() *memBillingStore {
	return &memBillingStore{subs: map[string]*model.Subscription{}}
}

func cloneSub(s *model.Subscription) *model.Subscription {
	if s == nil {
		return nil
	}
	cp := *s
	if s.PauseResumesAt != nil {
		t := *s.PauseResumesAt
		cp.PauseResumesAt = &t
	}
	return &cp
}

func (m *memBillingStore) Ping(context.Context) error { return nil }

func (m *memBillingStore) GetSubscription(_ context.Context, accountID string) (*model.Subscription, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	sub, ok := m.subs[accountID]
	if !ok {
		return nil, pgx.ErrNoRows
	}
	return cloneSub(sub), nil
}

func (m *memBillingStore) CreateSubscription(_ context.Context, sub *model.Subscription) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	cp := cloneSub(sub)
	if existing, ok := m.subs[sub.AccountID]; ok {
		cp.ID = existing.ID
	} else if cp.ID == "" {
		m.nextID++
		cp.ID = fmt.Sprintf("sub-%d", m.nextID)
	}
	m.subs[sub.AccountID] = cp
	sub.ID = cp.ID
	return nil
}

func (m *memBillingStore) UpdateSubscription(_ context.Context, sub *model.Subscription) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.subs[sub.AccountID] = cloneSub(sub)
	return nil
}

func (m *memBillingStore) CancelSubscription(_ context.Context, accountID string) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	sub, ok := m.subs[accountID]
	if !ok {
		return pgx.ErrNoRows
	}
	sub.CancelAtPeriodEnd = true
	return nil
}

func (m *memBillingStore) CreatePaymentRecord(_ context.Context, pr *model.PaymentRecord) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	cp := *pr
	if cp.Provider == "" {
		cp.Provider = model.PaymentBTCPay
	}
	if cp.ID == "" {
		m.nextID++
		cp.ID = fmt.Sprintf("pay-%d", m.nextID)
	}
	if cp.CreatedAt.IsZero() {
		if m.now != nil {
			cp.CreatedAt = m.now().UTC()
		} else {
			cp.CreatedAt = time.Now().UTC()
		}
	}
	m.pays = append(m.pays, &cp)
	pr.ID = cp.ID
	return nil
}

func (m *memBillingStore) GetLatestPendingPayment(_ context.Context, accountID string) (*model.PaymentRecord, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	var latest *model.PaymentRecord
	for _, p := range m.pays {
		if p.AccountID == accountID && p.Status == model.PaymentPending {
			if latest == nil || !p.CreatedAt.Before(latest.CreatedAt) {
				latest = p
			}
		}
	}
	if latest == nil {
		return nil, pgx.ErrNoRows
	}
	cp := *latest
	return &cp, nil
}

func (m *memBillingStore) ListAccountPayments(_ context.Context, accountID string) ([]model.PaymentRecord, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	var out []model.PaymentRecord
	for i := len(m.pays) - 1; i >= 0; i-- {
		if m.pays[i].AccountID == accountID {
			out = append(out, *m.pays[i])
		}
	}
	return out, nil
}

func (m *memBillingStore) ListPendingPaymentsSince(_ context.Context, since time.Time, limit int) ([]model.PaymentRecord, error) {
	return m.listByStatusSince(model.PaymentPending, since, limit), nil
}

func (m *memBillingStore) ListFailedPaymentsSince(_ context.Context, since time.Time, limit int) ([]model.PaymentRecord, error) {
	return m.listByStatusSince(model.PaymentFailed, since, limit), nil
}

func (m *memBillingStore) listByStatusSince(status string, since time.Time, limit int) []model.PaymentRecord {
	m.mu.Lock()
	defer m.mu.Unlock()
	var out []model.PaymentRecord
	for _, p := range m.pays {
		if p.Provider == model.PaymentGooglePlay {
			continue
		}
		if p.Status == status && !p.CreatedAt.Before(since) {
			out = append(out, *p)
			if limit > 0 && len(out) >= limit {
				break
			}
		}
	}
	return out
}

func (m *memBillingStore) FailStalePendingPayments(_ context.Context, cutoff time.Time) (int64, error) {
	return m.FailStalePendingPaymentsForAccount(context.Background(), "", cutoff)
}

func (m *memBillingStore) FailStalePendingPaymentsForAccount(_ context.Context, accountID string, cutoff time.Time) (int64, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	var n int64
	for _, p := range m.pays {
		if accountID != "" && p.AccountID != accountID {
			continue
		}
		if p.Provider == model.PaymentGooglePlay {
			continue
		}
		if p.Status == model.PaymentPending && p.CreatedAt.Before(cutoff) {
			p.Status = model.PaymentFailed
			n++
		}
	}
	return n, nil
}

func (m *memBillingStore) SettlePaymentTx(_ context.Context, invoiceID string, apply func(pr *model.PaymentRecord, sub *model.Subscription) error) (bool, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	var pr *model.PaymentRecord
	for _, p := range m.pays {
		if p.ProviderTransactionID == invoiceID {
			pr = p
			break
		}
	}
	if pr == nil {
		return false, pgx.ErrNoRows
	}
	if pr.Status == model.PaymentCompleted {
		return true, nil
	}
	if pr.Status != model.PaymentPending && pr.Status != model.PaymentFailed {
		return false, fmt.Errorf("payment status %q cannot be settled", pr.Status)
	}
	sub, ok := m.subs[pr.AccountID]
	if !ok {
		return false, pgx.ErrNoRows
	}
	subCopy := cloneSub(sub)
	prCopy := *pr
	if err := apply(&prCopy, subCopy); err != nil {
		return false, err
	}
	m.subs[pr.AccountID] = subCopy
	pr.Status = model.PaymentCompleted
	m.settled++
	return false, nil
}

func (m *memBillingStore) ListExpiredPremium(_ context.Context, now time.Time) ([]*model.Subscription, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	var out []*model.Subscription
	for _, sub := range m.subs {
		if sub.Tier == model.TierPremium && sub.Status == model.StatusActive && sub.CurrentPeriodEnd.Before(now) {
			out = append(out, cloneSub(sub))
		}
	}
	return out, nil
}

func (m *memBillingStore) WaitlistStatus(context.Context, string) (*time.Time, error) { return nil, nil }
func (m *memBillingStore) WaitlistJoin(context.Context, string) error                { return nil }
func (m *memBillingStore) WaitlistLeave(context.Context, string) error               { return nil }
func (m *memBillingStore) PurgeWaitlist(context.Context) (int64, error)              { return 0, nil }

type fakeInvoiceCreator struct {
	mu      sync.Mutex
	counter int
	lastID  string
}

func (f *fakeInvoiceCreator) CreateInvoice(accountID, tier, paymentMethod, planID string, amountUSD float64, redirectURL string) (string, string, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.counter++
	id := fmt.Sprintf("inv-%d", f.counter)
	f.lastID = id
	return id, "https://checkout.example/" + id, nil
}

type fakeStatusChecker struct {
	mu       sync.Mutex
	statuses map[string]string
}

func (f *fakeStatusChecker) GetInvoiceStatus(_ context.Context, invoiceID string) (string, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if st, ok := f.statuses[invoiceID]; ok {
		return st, nil
	}
	return "new", nil
}

func newTestBillingService(t *testing.T, now time.Time, maxAheadDays int) (*BillingService, *memBillingStore, *fakeInvoiceCreator, *fakeStatusChecker) {
	t.Helper()
	log, err := logging.New("error")
	if err != nil {
		t.Fatal(err)
	}
	store := newMemBillingStore()
	store.now = func() time.Time { return now.UTC() }
	invoices := &fakeInvoiceCreator{}
	checker := &fakeStatusChecker{statuses: map[string]string{}}
	svc := &BillingService{
		log:           log,
		db:            store,
		invoices:      invoices,
		statusChecker: checker,
		cfg: BillingConfig{
			PremiumPriceUSDCents: 300,
			PremiumPeriodDays:    30,
			RenewalMaxAheadDays:  maxAheadDays,
		},
		now: func() time.Time { return now.UTC() },
	}
	return svc, store, invoices, checker
}

func seedPremium(store *memBillingStore, accountID, method string, start, end time.Time, cancelAtEnd bool, externalRef string) {
	store.subs[accountID] = &model.Subscription{
		ID:                 "sub-" + accountID,
		AccountID:          accountID,
		Tier:               model.TierPremium,
		Status:             model.StatusActive,
		PaymentMethod:      method,
		PlanID:             model.PlanMonthly,
		BillingPeriod:      "monthly",
		PriceCents:         300,
		PeriodDays:         30,
		CurrentPeriodStart: start.UTC(),
		CurrentPeriodEnd:   end.UTC(),
		CancelAtPeriodEnd:  cancelAtEnd,
		ExternalRef:        externalRef,
	}
}

func TestRenewalWorkedExamples(t *testing.T) {
	ctx := context.Background()

	t.Run("Bitcoin active: Premium to Mar 1, pay 30 days on Feb 10 -> Mar 31", func(t *testing.T) {
		now := time.Date(2027, 2, 10, 12, 0, 0, 0, time.UTC)
		end := time.Date(2027, 3, 1, 12, 0, 0, 0, time.UTC)
		svc, store, inv, _ := newTestBillingService(t, now, 730)
		seedPremium(store, "acct-1", model.PaymentBTCPay, now.Add(-10*24*time.Hour), end, false, "")

		url, err := svc.CreatePremiumCheckout(ctx, "acct-1", model.PaymentBTCPay, model.PlanMonthly, "https://veritasvpn.cloud/billing/success.html")
		if err != nil {
			t.Fatalf("checkout failed: %v", err)
		}
		if url == "" {
			t.Fatal("expected checkout URL")
		}
		midSub, _ := store.GetSubscription(ctx, "acct-1")
		if midSub.Status != model.StatusActive || !midSub.CurrentPeriodEnd.Equal(end) {
			t.Fatalf("keepActive failed: status=%s end=%s", midSub.Status, midSub.CurrentPeriodEnd)
		}

		if err := svc.SettleInvoice(ctx, inv.lastID, "acct-1"); err != nil {
			t.Fatalf("settle failed: %v", err)
		}
		after, _ := store.GetSubscription(ctx, "acct-1")
		wantEnd := end.Add(30 * 24 * time.Hour)
		if !after.CurrentPeriodEnd.Equal(wantEnd) {
			t.Fatalf("end = %s, want %s", after.CurrentPeriodEnd, wantEnd)
		}
		if after.PaymentMethod != model.PaymentBTCPay {
			t.Fatalf("payment_method = %q, want %q", after.PaymentMethod, model.PaymentBTCPay)
		}
	})

	t.Run("USDC active annual: Premium to Jun 1 2027, pay 365 days on May 1 2027 -> Jun 1 2028", func(t *testing.T) {
		now := time.Date(2027, 5, 1, 0, 0, 0, 0, time.UTC)
		end := time.Date(2027, 6, 1, 0, 0, 0, 0, time.UTC)
		svc, store, inv, _ := newTestBillingService(t, now, 730)
		seedPremium(store, "acct-2", "moonpay", now.Add(-30*24*time.Hour), end, false, "")

		if _, err := svc.CreatePremiumCheckout(ctx, "acct-2", "moonpay", model.PlanAnnual, "https://veritasvpn.cloud/billing/success.html"); err != nil {
			t.Fatalf("checkout failed: %v", err)
		}
		if err := svc.SettleInvoice(ctx, inv.lastID, "acct-2"); err != nil {
			t.Fatalf("settle failed: %v", err)
		}
		after, _ := store.GetSubscription(ctx, "acct-2")
		wantEnd := end.Add(365 * 24 * time.Hour)
		if !after.CurrentPeriodEnd.Equal(wantEnd) {
			t.Fatalf("end = %s, want %s", after.CurrentPeriodEnd, wantEnd)
		}
		if after.PaymentMethod != "moonpay" {
			t.Fatalf("payment_method = %q, want moonpay", after.PaymentMethod)
		}
	})

	t.Run("Expired: Free since Jan 5, pay 30 days Jan 20 -> Jan 20 to Feb 19", func(t *testing.T) {
		now := time.Date(2027, 1, 20, 10, 0, 0, 0, time.UTC)
		svc, store, inv, _ := newTestBillingService(t, now, 730)
		store.subs["acct-3"] = &model.Subscription{
			ID:                 "sub-acct-3",
			AccountID:          "acct-3",
			Tier:               model.TierFree,
			Status:             model.StatusActive,
			PaymentMethod:      model.PaymentNone,
			CurrentPeriodStart: time.Date(2027, 1, 5, 0, 0, 0, 0, time.UTC),
			CurrentPeriodEnd:   now.Add(100 * 365 * 24 * time.Hour),
		}

		if _, err := svc.CreatePremiumCheckout(ctx, "acct-3", model.PaymentBTCPay, model.PlanMonthly, "https://veritasvpn.cloud/billing/success.html"); err != nil {
			t.Fatalf("checkout failed: %v", err)
		}
		if err := svc.SettleInvoice(ctx, inv.lastID, "acct-3"); err != nil {
			t.Fatalf("settle failed: %v", err)
		}
		after, _ := store.GetSubscription(ctx, "acct-3")
		wantEnd := now.Add(30 * 24 * time.Hour)
		if !after.CurrentPeriodStart.Equal(now) || !after.CurrentPeriodEnd.Equal(wantEnd) {
			t.Fatalf("period = %s..%s, want %s..%s", after.CurrentPeriodStart, after.CurrentPeriodEnd, now, wantEnd)
		}
	})

	t.Run("Old 400 example now allowed: Apr 1 2028 on Jan 1 2027 (~456 days ahead)", func(t *testing.T) {
		now := time.Date(2027, 1, 1, 0, 0, 0, 0, time.UTC)
		end := time.Date(2028, 4, 1, 0, 0, 0, 0, time.UTC)
		svc, store, _, _ := newTestBillingService(t, now, 730)
		seedPremium(store, "acct-4", model.PaymentBTCPay, now.Add(-10*24*time.Hour), end, false, "")

		if _, err := svc.CreatePremiumCheckout(ctx, "acct-4", model.PaymentBTCPay, model.PlanMonthly, "https://veritasvpn.cloud/billing/success.html"); err != nil {
			t.Fatalf("expected ~456 days ahead to be allowed under 730-day cap, got: %v", err)
		}
	})

	t.Run("Too far: Apr 1 2029 on Jan 1 2027 (~821 days ahead) refused with extend_available_from", func(t *testing.T) {
		now := time.Date(2027, 1, 1, 0, 0, 0, 0, time.UTC)
		end := time.Date(2029, 4, 1, 0, 0, 0, 0, time.UTC)
		svc, store, _, _ := newTestBillingService(t, now, 730)
		seedPremium(store, "acct-5", model.PaymentBTCPay, now.Add(-10*24*time.Hour), end, false, "")

		_, err := svc.CreatePremiumCheckout(ctx, "acct-5", model.PaymentBTCPay, model.PlanMonthly, "https://veritasvpn.cloud/billing/success.html")
		if !errors.Is(err, ErrRenewTooFarAhead) {
			t.Fatalf("err = %v, want ErrRenewTooFarAhead", err)
		}
		var tooFar *RenewTooFarAheadError
		if !errors.As(err, &tooFar) {
			t.Fatalf("expected *RenewTooFarAheadError, got %T", err)
		}
		wantAvail := end.Add(-730 * 24 * time.Hour)
		if !tooFar.AvailableFrom.Equal(wantAvail) {
			t.Fatalf("available_from = %s, want %s", tooFar.AvailableFrom, wantAvail)
		}
	})

	t.Run("MoonPay at the cap: now + 700 days + 30 days -> now + 730 days", func(t *testing.T) {
		now := time.Date(2027, 1, 1, 0, 0, 0, 0, time.UTC)
		end := now.Add(700 * 24 * time.Hour)
		svc, store, inv, _ := newTestBillingService(t, now, 730)
		seedPremium(store, "acct-6", "moonpay", now.Add(-10*24*time.Hour), end, false, "")

		if _, err := svc.CreatePremiumCheckout(ctx, "acct-6", "moonpay", model.PlanMonthly, "https://veritasvpn.cloud/billing/success.html"); err != nil {
			t.Fatalf("checkout failed: %v", err)
		}
		if err := svc.SettleInvoice(ctx, inv.lastID, "acct-6"); err != nil {
			t.Fatalf("settle failed: %v", err)
		}
		after, _ := store.GetSubscription(ctx, "acct-6")
		wantEnd := now.Add(730 * 24 * time.Hour)
		if !after.CurrentPeriodEnd.Equal(wantEnd) {
			t.Fatalf("end = %s, want %s", after.CurrentPeriodEnd, wantEnd)
		}
	})

	t.Run("Play auto-renewing refused", func(t *testing.T) {
		now := time.Date(2027, 2, 1, 0, 0, 0, 0, time.UTC)
		end := time.Date(2027, 2, 28, 0, 0, 0, 0, time.UTC)
		svc, store, _, _ := newTestBillingService(t, now, 730)
		seedPremium(store, "acct-play-auto", model.PaymentGooglePlay, now.Add(-10*24*time.Hour), end, false, "play-token-auto")

		_, err := svc.CreatePremiumCheckout(ctx, "acct-play-auto", model.PaymentBTCPay, model.PlanMonthly, "https://veritasvpn.cloud/billing/success.html")
		if !errors.Is(err, ErrPlayAutoRenewing) {
			t.Fatalf("err = %v, want ErrPlayAutoRenewing", err)
		}
		st, err := svc.GetStatus(ctx, "acct-play-auto")
		if err != nil {
			t.Fatalf("GetStatus: %v", err)
		}
		if st.CanExtend || st.ExtendBlockReason != ExtendBlockPlayAutoRenewing || st.ExtendAvailableFrom != nil {
			t.Fatalf("status = can_extend:%v reason:%q avail:%v", st.CanExtend, st.ExtendBlockReason, st.ExtendAvailableFrom)
		}
	})

	t.Run("Play canceled with time left allowed, stacks and preserves external_ref", func(t *testing.T) {
		now := time.Date(2027, 2, 1, 0, 0, 0, 0, time.UTC)
		end := time.Date(2027, 2, 28, 0, 0, 0, 0, time.UTC)
		svc, store, inv, _ := newTestBillingService(t, now, 730)
		seedPremium(store, "acct-play-cancel", model.PaymentGooglePlay, now.Add(-10*24*time.Hour), end, true, "play-token-canceled")

		if _, err := svc.CreatePremiumCheckout(ctx, "acct-play-cancel", "moonpay", model.PlanMonthly, "https://veritasvpn.cloud/billing/success.html"); err != nil {
			t.Fatalf("expected canceled Play subscription to allow checkout, got: %v", err)
		}
		if err := svc.SettleInvoice(ctx, inv.lastID, "acct-play-cancel"); err != nil {
			t.Fatalf("settle failed: %v", err)
		}
		after, _ := store.GetSubscription(ctx, "acct-play-cancel")
		wantEnd := end.Add(30 * 24 * time.Hour)
		if !after.CurrentPeriodEnd.Equal(wantEnd) {
			t.Fatalf("end = %s, want %s", after.CurrentPeriodEnd, wantEnd)
		}
		if after.PaymentMethod != "moonpay" {
			t.Fatalf("payment_method = %q, want moonpay", after.PaymentMethod)
		}
		if after.CancelAtPeriodEnd {
			t.Fatal("expected cancel_at_period_end to be cleared after paying again")
		}
		if after.ExternalRef != "play-token-canceled" {
			t.Fatalf("external_ref = %q, want play-token-canceled preserved", after.ExternalRef)
		}
	})

	t.Run("Play paused and Play on hold refused", func(t *testing.T) {
		now := time.Date(2027, 2, 1, 0, 0, 0, 0, time.UTC)
		resume := now.Add(14 * 24 * time.Hour)
		for _, tc := range []struct {
			name        string
			accessState string
			resumesAt   *time.Time
		}{
			{"paused", model.AccessPaused, &resume},
			{"on_hold", "", nil},
		} {
			t.Run(tc.name, func(t *testing.T) {
				svc, store, _, _ := newTestBillingService(t, now, 730)
				store.subs["acct-play-hold"] = &model.Subscription{
					ID:                 "sub-hold",
					AccountID:          "acct-play-hold",
					Tier:               model.TierPremium,
					Status:             model.StatusPastDue,
					PaymentMethod:      model.PaymentGooglePlay,
					CurrentPeriodStart: now.Add(-30 * 24 * time.Hour),
					CurrentPeriodEnd:   now.Add(-1 * time.Hour),
					ExternalRef:        "play-token-hold",
					AccessState:        tc.accessState,
					PauseResumesAt:     tc.resumesAt,
				}
				_, err := svc.CreatePremiumCheckout(ctx, "acct-play-hold", model.PaymentBTCPay, model.PlanMonthly, "https://veritasvpn.cloud/billing/success.html")
				if !errors.Is(err, ErrPlayOnHold) {
					t.Fatalf("err = %v, want ErrPlayOnHold", err)
				}
				st, err := svc.GetStatus(ctx, "acct-play-hold")
				if err != nil {
					t.Fatalf("GetStatus: %v", err)
				}
				if st.CanExtend || st.ExtendBlockReason != ExtendBlockPlayOnHold {
					t.Fatalf("status = can_extend:%v reason:%q", st.CanExtend, st.ExtendBlockReason)
				}
			})
		}
	})

	t.Run("Two settles same payment (webhook twice + poll) credits once", func(t *testing.T) {
		now := time.Date(2027, 2, 10, 12, 0, 0, 0, time.UTC)
		end := time.Date(2027, 3, 1, 12, 0, 0, 0, time.UTC)
		svc, store, inv, checker := newTestBillingService(t, now, 730)
		seedPremium(store, "acct-dup", model.PaymentBTCPay, now.Add(-10*24*time.Hour), end, false, "")

		if _, err := svc.CreatePremiumCheckout(ctx, "acct-dup", model.PaymentBTCPay, model.PlanMonthly, "https://veritasvpn.cloud/billing/success.html"); err != nil {
			t.Fatalf("checkout: %v", err)
		}
		checker.statuses[inv.lastID] = "settled"

		if err := svc.SettleInvoice(ctx, inv.lastID, "acct-dup"); err != nil {
			t.Fatalf("first settle: %v", err)
		}
		if err := svc.SettleInvoice(ctx, inv.lastID, "acct-dup"); err != nil {
			t.Fatalf("second settle: %v", err)
		}
		st, err := svc.GetStatus(ctx, "acct-dup")
		if err != nil {
			t.Fatalf("GetStatus: %v", err)
		}
		wantEnd := end.Add(30 * 24 * time.Hour)
		if !st.CurrentPeriodEnd.Equal(wantEnd) {
			t.Fatalf("end = %s, want %s (credited once)", st.CurrentPeriodEnd, wantEnd)
		}
		if store.settled != 1 {
			t.Fatalf("settled count = %d, want 1", store.settled)
		}
	})
}

func TestRenewalCapExactBoundaries(t *testing.T) {
	ctx := context.Background()
	now := time.Date(2027, 1, 1, 0, 0, 0, 0, time.UTC)

	t.Run("Exactly 730 days ahead is allowed; annual adds 365 days to 1095", func(t *testing.T) {
		end := now.Add(730 * 24 * time.Hour)
		svc, store, inv, _ := newTestBillingService(t, now, 0)
		seedPremium(store, "acct-cap-ok", model.PaymentBTCPay, now.Add(-10*24*time.Hour), end, false, "")

		st, err := svc.GetStatus(ctx, "acct-cap-ok")
		if err != nil {
			t.Fatalf("GetStatus: %v", err)
		}
		if !st.CanExtend || st.ExtendBlockReason != "" || st.ExtendAvailableFrom != nil {
			t.Fatalf("expected can_extend=true at exact 730d boundary, got can_extend=%v reason=%q avail=%v", st.CanExtend, st.ExtendBlockReason, st.ExtendAvailableFrom)
		}

		if _, err := svc.CreatePremiumCheckout(ctx, "acct-cap-ok", model.PaymentBTCPay, model.PlanAnnual, "https://veritasvpn.cloud/billing/success.html"); err != nil {
			t.Fatalf("expected checkout allowed at exactly 730d, got: %v", err)
		}
		if err := svc.SettleInvoice(ctx, inv.lastID, "acct-cap-ok"); err != nil {
			t.Fatalf("settle: %v", err)
		}
		after, _ := store.GetSubscription(ctx, "acct-cap-ok")
		wantEnd := now.Add(1095 * 24 * time.Hour)
		if !after.CurrentPeriodEnd.Equal(wantEnd) {
			t.Fatalf("end = %s, want %s", after.CurrentPeriodEnd, wantEnd)
		}
	})

	t.Run("730 days + 1 second ahead is refused with extend_available_from = end - 730d", func(t *testing.T) {
		end := now.Add(730*24*time.Hour + time.Second)
		svc, store, _, _ := newTestBillingService(t, now, 730)
		seedPremium(store, "acct-cap-over", model.PaymentBTCPay, now.Add(-10*24*time.Hour), end, false, "")

		_, err := svc.CreatePremiumCheckout(ctx, "acct-cap-over", model.PaymentBTCPay, model.PlanMonthly, "https://veritasvpn.cloud/billing/success.html")
		if !errors.Is(err, ErrRenewTooFarAhead) {
			t.Fatalf("err = %v, want ErrRenewTooFarAhead", err)
		}
		var tooFar *RenewTooFarAheadError
		if !errors.As(err, &tooFar) {
			t.Fatalf("expected *RenewTooFarAheadError, got %T", err)
		}
		wantAvail := now.Add(time.Second)
		if !tooFar.AvailableFrom.Equal(wantAvail) {
			t.Fatalf("available_from = %s, want %s", tooFar.AvailableFrom, wantAvail)
		}

		st, err := svc.GetStatus(ctx, "acct-cap-over")
		if err != nil {
			t.Fatalf("GetStatus: %v", err)
		}
		if st.CanExtend || st.ExtendBlockReason != ExtendBlockRenewTooFar || st.ExtendAvailableFrom == nil || !st.ExtendAvailableFrom.Equal(wantAvail) {
			t.Fatalf("status = can_extend:%v reason:%q avail:%v (want %s)", st.CanExtend, st.ExtendBlockReason, st.ExtendAvailableFrom, wantAvail)
		}
	})

	t.Run("Over the cap +1 hour gives now + 1 hour as extend_available_from", func(t *testing.T) {
		end := now.Add(730*24*time.Hour + time.Hour)
		svc, store, _, _ := newTestBillingService(t, now, 730)
		seedPremium(store, "acct-cap-1h", model.PaymentBTCPay, now.Add(-10*24*time.Hour), end, false, "")

		_, err := svc.CreatePremiumCheckout(ctx, "acct-cap-1h", model.PaymentBTCPay, model.PlanMonthly, "https://veritasvpn.cloud/billing/success.html")
		var tooFar *RenewTooFarAheadError
		if !errors.As(err, &tooFar) {
			t.Fatalf("expected *RenewTooFarAheadError, got %v", err)
		}
		wantAvail := now.Add(time.Hour)
		if !tooFar.AvailableFrom.Equal(wantAvail) {
			t.Fatalf("available_from = %s, want %s", tooFar.AvailableFrom, wantAvail)
		}
	})
}

func TestPaymentInFlightAndGetStatusReconciliationForActivePremium(t *testing.T) {
	ctx := context.Background()
	now := time.Date(2027, 3, 1, 0, 0, 0, 0, time.UTC)
	end := now.Add(20 * 24 * time.Hour)

	t.Run("Payment awaiting confirmation blocks new checkout and marks pending_extension", func(t *testing.T) {
		svc, store, inv, checker := newTestBillingService(t, now, 730)
		seedPremium(store, "acct-proc", model.PaymentBTCPay, now.Add(-10*24*time.Hour), end, false, "")

		if _, err := svc.CreatePremiumCheckout(ctx, "acct-proc", model.PaymentBTCPay, model.PlanMonthly, "https://veritasvpn.cloud/billing/success.html"); err != nil {
			t.Fatalf("first checkout: %v", err)
		}
		checker.statuses[inv.lastID] = "processing"

		_, err := svc.CreatePremiumCheckout(ctx, "acct-proc", model.PaymentBTCPay, model.PlanMonthly, "https://veritasvpn.cloud/billing/success.html")
		if !errors.Is(err, ErrPaymentAwaitingConfirmation) {
			t.Fatalf("err = %v, want ErrPaymentAwaitingConfirmation", err)
		}

		st, err := svc.GetStatus(ctx, "acct-proc")
		if err != nil {
			t.Fatalf("GetStatus: %v", err)
		}
		if st.CanExtend || st.ExtendBlockReason != ExtendBlockPaymentConfirming || !st.PendingExtension {
			t.Fatalf("status = can_extend:%v reason:%q pending_extension:%v", st.CanExtend, st.ExtendBlockReason, st.PendingExtension)
		}
	})

	t.Run("Unpaid open checkout (new) does NOT block new checkout", func(t *testing.T) {
		svc, store, inv, checker := newTestBillingService(t, now, 730)
		seedPremium(store, "acct-open", model.PaymentBTCPay, now.Add(-10*24*time.Hour), end, false, "")

		if _, err := svc.CreatePremiumCheckout(ctx, "acct-open", model.PaymentBTCPay, model.PlanMonthly, "https://veritasvpn.cloud/billing/success.html"); err != nil {
			t.Fatalf("first checkout: %v", err)
		}
		checker.statuses[inv.lastID] = "new"

		if _, err := svc.CreatePremiumCheckout(ctx, "acct-open", model.PaymentBTCPay, model.PlanAnnual, "https://veritasvpn.cloud/billing/success.html"); err != nil {
			t.Fatalf("unpaid open checkout must not block new checkout, got: %v", err)
		}

		st, err := svc.GetStatus(ctx, "acct-open")
		if err != nil {
			t.Fatalf("GetStatus: %v", err)
		}
		if !st.CanExtend || st.ExtendBlockReason != "" || !st.PendingExtension {
			t.Fatalf("status = can_extend:%v reason:%q pending_extension:%v", st.CanExtend, st.ExtendBlockReason, st.PendingExtension)
		}
	})

	t.Run("GetStatus reconciles settled early-renewal payment while Premium is active", func(t *testing.T) {
		svc, store, inv, checker := newTestBillingService(t, now, 730)
		seedPremium(store, "acct-reconcile", model.PaymentBTCPay, now.Add(-10*24*time.Hour), end, false, "")

		if _, err := svc.CreatePremiumCheckout(ctx, "acct-reconcile", model.PaymentBTCPay, model.PlanMonthly, "https://veritasvpn.cloud/billing/success.html"); err != nil {
			t.Fatalf("checkout: %v", err)
		}
		checker.statuses[inv.lastID] = "settled"

		st, err := svc.GetStatus(ctx, "acct-reconcile")
		if err != nil {
			t.Fatalf("GetStatus: %v", err)
		}
		wantEnd := end.Add(30 * 24 * time.Hour)
		if !st.IsPremium || !st.CurrentPeriodEnd.Equal(wantEnd) {
			t.Fatalf("reconciled status = is_premium:%v end:%s, want %s", st.IsPremium, st.CurrentPeriodEnd, wantEnd)
		}
		if st.PendingExtension || !st.CanExtend {
			t.Fatalf("status = pending_extension:%v can_extend:%v", st.PendingExtension, st.CanExtend)
		}
	})

	t.Run("StatusResponse JSON encodes extend_available_from as null when unset", func(t *testing.T) {
		svc, store, _, _ := newTestBillingService(t, now, 730)
		seedPremium(store, "acct-json", model.PaymentBTCPay, now.Add(-10*24*time.Hour), end, false, "")

		st, err := svc.GetStatus(ctx, "acct-json")
		if err != nil {
			t.Fatalf("GetStatus: %v", err)
		}
		raw, err := json.Marshal(st)
		if err != nil {
			t.Fatalf("marshal: %v", err)
		}
		var m map[string]interface{}
		if err := json.Unmarshal(raw, &m); err != nil {
			t.Fatalf("unmarshal: %v", err)
		}
		val, exists := m["extend_available_from"]
		if !exists || val != nil {
			t.Fatalf("extend_available_from = %v (exists=%v), want null", val, exists)
		}
	})
}

func TestRenewalCheckPriorityOrder(t *testing.T) {
	now := time.Date(2027, 1, 1, 0, 0, 0, 0, time.UTC)
	svc, _, _, _ := newTestBillingService(t, now, 730)

	subPlayAutoOver := &model.Subscription{
		Tier:              model.TierPremium,
		Status:            model.StatusActive,
		PaymentMethod:     model.PaymentGooglePlay,
		CurrentPeriodEnd:  now.Add(800 * 24 * time.Hour),
		CancelAtPeriodEnd: false,
	}
	if _, reason, _, err := svc.checkRenewalEligibility(subPlayAutoOver, now, true); !errors.Is(err, ErrPlayAutoRenewing) || reason != ExtendBlockPlayAutoRenewing {
		t.Fatalf("got err=%v reason=%q, want ErrPlayAutoRenewing", err, reason)
	}

	subPlayHold := &model.Subscription{
		Tier:          model.TierPremium,
		Status:        model.StatusPastDue,
		PaymentMethod: model.PaymentGooglePlay,
	}
	if _, reason, _, err := svc.checkRenewalEligibility(subPlayHold, now, true); !errors.Is(err, ErrPlayOnHold) || reason != ExtendBlockPlayOnHold {
		t.Fatalf("got err=%v reason=%q, want ErrPlayOnHold", err, reason)
	}

	subOver := &model.Subscription{
		Tier:             model.TierPremium,
		Status:           model.StatusActive,
		PaymentMethod:    model.PaymentBTCPay,
		CurrentPeriodEnd: now.Add(800 * 24 * time.Hour),
	}
	if _, reason, avail, err := svc.checkRenewalEligibility(subOver, now, true); !errors.Is(err, ErrRenewTooFarAhead) || reason != ExtendBlockRenewTooFar || avail == nil {
		t.Fatalf("got err=%v reason=%q avail=%v, want ErrRenewTooFarAhead", err, reason, avail)
	}

	subUnder := &model.Subscription{
		Tier:             model.TierPremium,
		Status:           model.StatusActive,
		PaymentMethod:    model.PaymentBTCPay,
		CurrentPeriodEnd: now.Add(30 * 24 * time.Hour),
	}
	if _, reason, _, err := svc.checkRenewalEligibility(subUnder, now, true); !errors.Is(err, ErrPaymentAwaitingConfirmation) || reason != ExtendBlockPaymentConfirming {
		t.Fatalf("got err=%v reason=%q, want ErrPaymentAwaitingConfirmation", err, reason)
	}
}
