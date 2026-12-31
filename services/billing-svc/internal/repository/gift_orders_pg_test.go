package repository

import (
	"context"
	"errors"
	"sync"
	"testing"
	"time"
)

func TestGiftOrdersBTCPayLifecycleAndRedeem(t *testing.T) {
	pool := testPool(t)
	repo := NewPostgres(pool)
	ctx := context.Background()
	now := time.Now().UTC().Truncate(time.Second)

	buyer := "gift-buyer-btc-" + now.Format("150405.000000000")
	recipient := "gift-recip-btc-" + now.Format("150405.000000000")
	seedAccount(t, pool, buyer, now.Add(-24*time.Hour))
	seedAccount(t, pool, recipient, now.Add(-24*time.Hour))

	invID := "btc-gift-inv-" + now.Format("150405.000000000")
	order := &GiftOrder{
		BuyerAccountID: buyer,
		PlanID:         "premium_monthly",
		PeriodDays:     30,
		AmountCents:    300,
		Provider:       "btcpay",
		ProviderRef:    invID,
	}
	if err := repo.CreateGiftOrder(ctx, order); err != nil {
		t.Fatalf("CreateGiftOrder: %v", err)
	}
	if order.ID == "" {
		t.Fatal("expected generated UUID")
	}

	// Claiming while pending must fail.
	code1, _ := GenerateVoucherCode()
	if _, err := repo.ClaimGiftOrder(ctx, order.ID, buyer, HashVoucherCode(code1), now); !errors.Is(err, ErrGiftNotPaid) {
		t.Fatalf("claim pending: got %v, want ErrGiftNotPaid", err)
	}

	// Webhook settles gift order.
	found, already, err := repo.MarkBTCPayGiftOrderPaid(ctx, invID, now)
	if err != nil || !found || already {
		t.Fatalf("first MarkBTCPayGiftOrderPaid: found=%v already=%v err=%v", found, already, err)
	}
	// Duplicate webhook is idempotent.
	found, already, err = repo.MarkBTCPayGiftOrderPaid(ctx, invID, now.Add(time.Minute))
	if err != nil || !found || !already {
		t.Fatalf("duplicate MarkBTCPayGiftOrderPaid: found=%v already=%v err=%v", found, already, err)
	}

	// Buyer's own subscription must not exist / must not be extended.
	var subCount int
	if err := pool.QueryRow(ctx, `SELECT COUNT(*) FROM subscriptions WHERE account_id = $1`, buyer).Scan(&subCount); err != nil {
		t.Fatal(err)
	}
	if subCount != 0 {
		t.Fatalf("buyer subscription was touched: count=%d", subCount)
	}

	// Another account cannot claim it.
	if _, err := repo.ClaimGiftOrder(ctx, order.ID, recipient, HashVoucherCode(code1), now); !errors.Is(err, ErrGiftOrderNotFound) {
		t.Fatalf("claim by wrong account: got %v, want ErrGiftOrderNotFound", err)
	}

	// Concurrent claims: exactly 1 succeeds, the rest get ErrGiftAlreadyClaimed.
	const workers = 8
	var wg sync.WaitGroup
	results := make([]error, workers)
	codes := make([]string, workers)
	for i := 0; i < workers; i++ {
		c, _ := GenerateVoucherCode()
		codes[i] = c
		wg.Add(1)
		go func(idx int) {
			defer wg.Done()
			_, results[idx] = repo.ClaimGiftOrder(ctx, order.ID, buyer, HashVoucherCode(codes[idx]), now)
		}(i)
	}
	wg.Wait()

	successIdx := -1
	for i, rerr := range results {
		if rerr == nil {
			if successIdx != -1 {
				t.Fatal("more than one concurrent claim succeeded")
			}
			successIdx = i
		} else if !errors.Is(rerr, ErrGiftAlreadyClaimed) {
			t.Fatalf("unexpected concurrent claim error: %v", rerr)
		}
	}
	if successIdx == -1 {
		t.Fatal("no concurrent claim succeeded")
	}

	// Exactly one voucher row was inserted for this gift order, with kind=gift and expires_at IS NULL.
	var vCount int
	var vKind string
	var vExp *time.Time
	if err := pool.QueryRow(ctx, `SELECT COUNT(*), MIN(kind), MAX(expires_at) FROM vouchers WHERE batch = $1`, "gift-order:"+order.ID).Scan(&vCount, &vKind, &vExp); err != nil {
		t.Fatal(err)
	}
	if vCount != 1 || vKind != "gift" || vExp != nil {
		t.Fatalf("voucher row: count=%d kind=%q exp=%v", vCount, vKind, vExp)
	}

	// Recipient redeems the formatted gift code through the existing voucher redeem path.
	formatted := FormatVoucherCode(codes[successIdx])
	red, err := repo.RedeemVoucher(ctx, recipient, formatted, now)
	if err != nil {
		t.Fatalf("RedeemVoucher: %v", err)
	}
	if red.Days != 30 {
		t.Fatalf("redeemed days=%d want 30", red.Days)
	}

	// Buyer's list reflects issued + redeemed=true.
	list, err := repo.ListGiftOrders(ctx, buyer)
	if err != nil || len(list) != 1 {
		t.Fatalf("ListGiftOrders: len=%d err=%v", len(list), err)
	}
	if list[0].Status != GiftStatusIssued || !list[0].Redeemed || list[0].RedeemedAt == nil {
		t.Fatalf("unexpected gift list row: %+v", list[0])
	}
}

func TestGiftOrdersExpiredAndRefundedCannotClaim(t *testing.T) {
	pool := testPool(t)
	repo := NewPostgres(pool)
	ctx := context.Background()
	now := time.Now().UTC().Truncate(time.Second)
	buyer := "gift-buyer-exp-" + now.Format("150405.000000000")

	for _, st := range []string{GiftStatusExpired, GiftStatusRefunded} {
		order := &GiftOrder{
			BuyerAccountID: buyer,
			PlanID:         "premium_annual",
			PeriodDays:     365,
			AmountCents:    3000,
			Provider:       "moonpay",
			ProviderRef:    "mp-ref-" + st + "-" + now.Format("150405.000000000"),
			OrderRef:       "mp-ord-" + st + "-" + now.Format("150405.000000000"),
			Asset:          "usdc",
			Chain:          "solana",
			ExpectedMinor:  30000000,
			Status:         st,
		}
		if err := repo.CreateGiftOrder(ctx, order); err != nil {
			t.Fatal(err)
		}
		c, _ := GenerateVoucherCode()
		if _, err := repo.ClaimGiftOrder(ctx, order.ID, buyer, HashVoucherCode(c), now); !errors.Is(err, ErrGiftNotClaimable) {
			t.Fatalf("status=%s: got %v, want ErrGiftNotClaimable", st, err)
		}
	}
}
