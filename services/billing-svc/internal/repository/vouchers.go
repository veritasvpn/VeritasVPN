package repository

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/jackc/pgx/v5"
)

// VoucherRedeemResult is returned after a successful redemption.
type VoucherRedeemResult struct {
	Days      int       `json:"days"`
	PeriodEnd time.Time `json:"current_period_end"`
	Capped    bool      `json:"capped"`
}

// RedeemVoucher marks one unused code redeemed and stacks its days, atomically.
func (p *Postgres) RedeemVoucher(ctx context.Context, accountID, rawCode string, now time.Time) (*VoucherRedeemResult, error) {
	fails, err := p.recentFailures(ctx, accountID, "voucher", 15*time.Minute)
	if err != nil {
		return nil, err
	}
	if fails >= 5 {
		return nil, ErrVoucherRateLimited
	}
	code, err := NormalizeVoucherCode(rawCode)
	if err != nil {
		_ = p.recordAttempt(ctx, accountID, "voucher")
		return nil, err
	}
	hash := HashVoucherCode(code)

	tx, err := p.pool.Begin(ctx)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback(ctx)

	var days int
	err = tx.QueryRow(ctx, `
		UPDATE vouchers
		   SET redeemed_by = $2, redeemed_at = $3
		 WHERE code_hash = $1
		   AND redeemed_at IS NULL
		   AND (expires_at IS NULL OR expires_at > $3)
		RETURNING days`, hash, accountID, now).Scan(&days)
	if errors.Is(err, pgx.ErrNoRows) {
		_ = tx.Rollback(ctx)
		_ = p.recordAttempt(ctx, accountID, "voucher")
		return nil, ErrVoucherInvalid
	}
	if err != nil {
		return nil, err
	}

	if _, err := tx.Exec(ctx, `
		INSERT INTO subscriptions (account_id, tier, status, payment_method, current_period_start, current_period_end, plan_id, billing_period, price_cents, period_days)
		VALUES ($1, 'free', 'active', 'none', $2, $2, 'free', 'lifetime', 0, 0)
		ON CONFLICT (account_id) DO NOTHING`, accountID, now); err != nil {
		return nil, err
	}
	sub, err := getSubscriptionForUpdate(ctx, tx, accountID)
	if err != nil {
		return nil, err
	}
	activePremium := sub.Tier == "premium" && sub.Status == "active" && sub.CurrentPeriodEnd.After(now)
	base := now
	start := now
	if activePremium {
		base = sub.CurrentPeriodEnd
		start = sub.CurrentPeriodStart
	}
	cap := now.Add(StackCapDays * 24 * time.Hour)
	if activePremium && !base.Before(cap.Add(-time.Second)) {
		return nil, ErrVoucherCapReached
	}
	end := base.Add(time.Duration(days) * 24 * time.Hour)
	capped := false
	if end.After(cap) {
		end = cap
		capped = true
	}
	method := sub.PaymentMethod
	if !activePremium {
		method = "voucher"
	}
	if _, err := tx.Exec(ctx, `
		UPDATE subscriptions
		   SET tier = 'premium', status = 'active', payment_method = $2,
		       current_period_start = $3, current_period_end = $4,
		       cancel_at_period_end = false, updated_at = NOW()
		 WHERE account_id = $1`, accountID, method, start, end); err != nil {
		return nil, err
	}
	if _, err := tx.Exec(ctx, `
		INSERT INTO payment_records (subscription_id, account_id, amount, currency, status, provider_transaction_id, provider, plan_id, period_days)
		VALUES ($1, $2, 0, 'usd', 'completed', $3, 'voucher', 'voucher', $4)`, sub.ID, accountID, "voucher:"+hash, days); err != nil {
		return nil, fmt.Errorf("record voucher: %w", err)
	}
	if err := tx.Commit(ctx); err != nil {
		return nil, err
	}
	return &VoucherRedeemResult{Days: days, PeriodEnd: end.UTC(), Capped: capped}, nil
}

// InsertVoucherHash stores one voucher hash. The plaintext code is never stored.
func (p *Postgres) InsertVoucherHash(ctx context.Context, hash string, days int, batch, kind string, expiresAt *time.Time) error {
	_, err := p.pool.Exec(ctx, `
		INSERT INTO vouchers (code_hash, days, batch, kind, expires_at)
		VALUES ($1, $2, $3, $4, $5)`, hash, days, batch, kind, expiresAt)
	return err
}

// GenerateVoucherCode returns a 20-character code from the unambiguous alphabet.
func GenerateVoucherCode() (string, error) {
	return randomCode(20)
}
