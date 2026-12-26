package repository

import (
	"context"
	"os"
	"sync"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/veritasvpn/services/billing-svc/internal/migrate"
)

func testPool(t *testing.T) *pgxpool.Pool {
	t.Helper()
	dsn := os.Getenv("SECURITY_TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("requires disposable SECURITY_TEST_DATABASE_URL")
	}
	ctx := context.Background()
	pool, err := pgxpool.New(ctx, dsn)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(pool.Close)
	if err := migrate.Up(ctx, pool); err != nil {
		t.Fatal(err)
	}
	if err := migrate.Up(ctx, pool); err != nil {
		t.Fatalf("migrations must be idempotent: %v", err)
	}
	_, err = pool.Exec(ctx, `CREATE TABLE IF NOT EXISTS accounts (id TEXT PRIMARY KEY)`)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = pool.Exec(ctx, `ALTER TABLE accounts ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()`); err != nil {
		t.Fatal(err)
	}
	return pool
}

func seedAccount(t *testing.T, pool *pgxpool.Pool, id string, created time.Time) {
	t.Helper()
	_, err := pool.Exec(context.Background(), `INSERT INTO accounts (id, created_at) VALUES ($1, $2) ON CONFLICT (id) DO UPDATE SET created_at = EXCLUDED.created_at`, id, created)
	if err != nil {
		t.Fatal(err)
	}
}

func seedPaid(t *testing.T, pool *pgxpool.Pool, account, provider, status string, trial bool, amount int64) string {
	t.Helper()
	ctx := context.Background()
	var subID string
	err := pool.QueryRow(ctx, `
		INSERT INTO subscriptions (account_id, tier, status, payment_method, current_period_end)
		VALUES ($1, 'premium', 'active', $2, NOW() + INTERVAL '30 days')
		ON CONFLICT (account_id) DO UPDATE SET tier = 'premium', status = 'active'
		RETURNING id`, account, provider).Scan(&subID)
	if err != nil {
		t.Fatal(err)
	}
	txn := account + ":" + provider + ":" + status + ":" + time.Now().Format("150405.000000000")
	_, err = pool.Exec(ctx, `
		INSERT INTO payment_records (subscription_id, account_id, amount, status, provider_transaction_id, provider, is_trial)
		VALUES ($1, $2, $3, $4, $5, $6, $7)`, subID, account, amount, status, txn, provider, trial)
	if err != nil {
		t.Fatal(err)
	}
	return txn
}

func periodEnd(t *testing.T, pool *pgxpool.Pool, account string) time.Time {
	t.Helper()
	var end time.Time
	if err := pool.QueryRow(context.Background(), `SELECT current_period_end FROM subscriptions WHERE account_id = $1`, account).Scan(&end); err != nil {
		t.Fatal(err)
	}
	return end
}

func TestReferralAntiAbuseAndPaidReward(t *testing.T) {
	pool := testPool(t)
	repo := NewPostgres(pool)
	ctx := context.Background()
	now := time.Now().UTC()
	suffix := now.Format("150405000000000")
	referrer := "ref-owner-" + suffix
	referred := "ref-new-" + suffix
	old := "ref-old-" + suffix

	seedAccount(t, pool, referrer, now.Add(-48*time.Hour))
	code, err := repo.GetOrCreateReferralCode(ctx, referrer)
	if err != nil {
		t.Fatal(err)
	}
	again, err := repo.GetOrCreateReferralCode(ctx, referrer)
	if err != nil || again != code {
		t.Fatalf("code should be stable: %q %q %v", code, again, err)
	}

	if err := repo.ClaimReferral(ctx, referrer, code); err != ErrReferralSelf {
		t.Fatalf("self referral: %v", err)
	}

	seedAccount(t, pool, old, now.Add(-72*time.Hour))
	if err := repo.ClaimReferral(ctx, old, code); err != ErrReferralAccountOld {
		t.Fatalf("older account: %v", err)
	}

	seedAccount(t, pool, referred, now.Add(time.Minute))
	if err := repo.ClaimReferral(ctx, referred, "NOPECODE"); err != ErrReferralCodeInvalid {
		t.Fatalf("bad code: %v", err)
	}
	if err := repo.ClaimReferral(ctx, referred, code); err != nil {
		t.Fatal(err)
	}
	if err := repo.ClaimReferral(ctx, referred, code); err != ErrReferralAlreadySet {
		t.Fatalf("second claim: %v", err)
	}

	changed, err := repo.RewardReferralIfQualified(ctx, referred, now)
	if err != nil || len(changed) != 0 {
		t.Fatalf("signup must not reward: %v %v", changed, err)
	}

	seedPaid(t, pool, referred, "voucher", "completed", false, 0)
	changed, err = repo.RewardReferralIfQualified(ctx, referred, now)
	if err != nil || len(changed) != 0 {
		t.Fatalf("voucher must not reward: %v %v", changed, err)
	}

	seedPaid(t, pool, referred, "google_play", "completed", true, 300)
	changed, err = repo.RewardReferralIfQualified(ctx, referred, now)
	if err != nil || len(changed) != 0 {
		t.Fatalf("trial must not reward: %v %v", changed, err)
	}

	seedPaid(t, pool, referred, "btcpay", "completed", false, 300)
	changed, err = repo.RewardReferralIfQualified(ctx, referred, now)
	if err != nil || len(changed) != 2 {
		t.Fatalf("paid checkout should reward both: %v %v", changed, err)
	}
	changed, err = repo.RewardReferralIfQualified(ctx, referred, now)
	if err != nil || len(changed) != 0 {
		t.Fatalf("duplicate webhook must not reward again: %v %v", changed, err)
	}

	var status string
	if err := pool.QueryRow(ctx, `SELECT status FROM referrals WHERE referred_account_id = $1`, referred).Scan(&status); err != nil || status != "rewarded" {
		t.Fatalf("status %q %v", status, err)
	}
}

func TestReferralDoesNotApplyAfterPaidPurchase(t *testing.T) {
	pool := testPool(t)
	repo := NewPostgres(pool)
	ctx := context.Background()
	now := time.Now().UTC()
	suffix := now.Format("150405000000000")
	referrer := "paid-owner-" + suffix
	referred := "paid-user-" + suffix
	seedAccount(t, pool, referrer, now.Add(-time.Hour))
	code, err := repo.GetOrCreateReferralCode(ctx, referrer)
	if err != nil {
		t.Fatal(err)
	}
	seedAccount(t, pool, referred, now.Add(time.Minute))
	seedPaid(t, pool, referred, "moonpay", "completed", false, 300)
	if err := repo.ClaimReferral(ctx, referred, code); err != ErrReferralAlreadyPaid {
		t.Fatalf("claim after payment: %v", err)
	}
}

func TestVoucherRedeemIsSingleUseAndHonorsCap(t *testing.T) {
	pool := testPool(t)
	repo := NewPostgres(pool)
	ctx := context.Background()
	now := time.Now().UTC()
	code, err := GenerateVoucherCode()
	if err != nil {
		t.Fatal(err)
	}
	if err := repo.InsertVoucherHash(ctx, HashVoucherCode(code), 30, "test", "gift", nil); err != nil {
		t.Fatal(err)
	}
	var stored string
	if err := pool.QueryRow(ctx, `SELECT code_hash FROM vouchers WHERE code_hash = $1`, HashVoucherCode(code)).Scan(&stored); err != nil {
		t.Fatal(err)
	}
	if stored == code {
		t.Fatal("plaintext code must not be stored")
	}

	account := "voucher-user-" + now.Format("150405000000000")
	res, err := repo.RedeemVoucher(ctx, account, code, now)
	if err != nil || res.Days != 30 {
		t.Fatalf("redeem: %+v %v", res, err)
	}
	if _, err := repo.RedeemVoucher(ctx, account+"-other", code, now); err != ErrVoucherInvalid {
		t.Fatalf("second redeem: %v", err)
	}

	code2, err := GenerateVoucherCode()
	if err != nil {
		t.Fatal(err)
	}
	if err := repo.InsertVoucherHash(ctx, HashVoucherCode(code2), 30, "race", "sold", nil); err != nil {
		t.Fatal(err)
	}
	var wg sync.WaitGroup
	var mu sync.Mutex
	oks := 0
	for i := 0; i < 8; i++ {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			_, err := repo.RedeemVoucher(ctx, account+"-race-"+string(rune('a'+i)), code2, now)
			if err == nil {
				mu.Lock()
				oks++
				mu.Unlock()
			}
		}(i)
	}
	wg.Wait()
	if oks != 1 {
		t.Fatalf("concurrent redeem succeeded %d times, want 1", oks)
	}

	capped := "voucher-cap-" + now.Format("150405000000000")
	_, err = pool.Exec(ctx, `
		INSERT INTO subscriptions (account_id, tier, status, payment_method, current_period_start, current_period_end)
		VALUES ($1, 'premium', 'active', 'btcpay', $2, $3)`, capped, now, now.Add(720*24*time.Hour))
	if err != nil {
		t.Fatal(err)
	}
	code3, err := GenerateVoucherCode()
	if err != nil {
		t.Fatal(err)
	}
	if err := repo.InsertVoucherHash(ctx, HashVoucherCode(code3), 30, "cap", "promo", nil); err != nil {
		t.Fatal(err)
	}
	res, err = repo.RedeemVoucher(ctx, capped, code3, now)
	if err != nil {
		t.Fatal(err)
	}
	if !res.Capped {
		t.Fatal("expected cap")
	}
	end := periodEnd(t, pool, capped)
	if end.After(now.Add(730*24*time.Hour + time.Minute)) {
		t.Fatalf("period end %s exceeds 730-day cap", end)
	}

	full := "voucher-full-" + now.Format("150405000000000")
	_, err = pool.Exec(ctx, `
		INSERT INTO subscriptions (account_id, tier, status, payment_method, current_period_start, current_period_end)
		VALUES ($1, 'premium', 'active', 'btcpay', $2, $3)`, full, now, now.Add(730*24*time.Hour))
	if err != nil {
		t.Fatal(err)
	}
	code4, err := GenerateVoucherCode()
	if err != nil {
		t.Fatal(err)
	}
	if err := repo.InsertVoucherHash(ctx, HashVoucherCode(code4), 30, "full", "promo", nil); err != nil {
		t.Fatal(err)
	}
	if _, err := repo.RedeemVoucher(ctx, full, code4, now); err != ErrVoucherCapReached {
		t.Fatalf("at cap: %v", err)
	}
	var redeemed *time.Time
	if err := pool.QueryRow(ctx, `SELECT redeemed_at FROM vouchers WHERE code_hash = $1`, HashVoucherCode(code4)).Scan(&redeemed); err != nil {
		t.Fatal(err)
	}
	if redeemed != nil {
		t.Fatal("a code refused at the cap must stay unused")
	}
}

func TestVoucherAndReferralNormalization(t *testing.T) {
	if _, err := NormalizeVoucherCode("short"); err != ErrVoucherInvalid {
		t.Fatalf("short: %v", err)
	}
	code, err := NormalizeVoucherCode("b3wec-ndend-hbdjl-fg4fb")
	if err != nil || code != "B3WECNDENDHBDJLFG4FB" {
		t.Fatalf("normalize %q %v", code, err)
	}
	if _, err := NormalizeReferralCode("abc"); err != ErrReferralCodeInvalid {
		t.Fatalf("referral short: %v", err)
	}
}
