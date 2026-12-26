package repository

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
)

const (
	ReferralBonusDays       = 7
	ReferralYearlyRewardCap = 10
	ReferralQualifyDelay    = 14 * 24 * time.Hour
	StackCapDays            = 730

	codeAlphabet = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ"
)

var (
	ErrReferralCodeInvalid = errors.New("referral code invalid")
	ErrReferralSelf        = errors.New("referral self")
	ErrReferralAlreadySet  = errors.New("referral already set")
	ErrReferralAlreadyPaid = errors.New("referral already paid")
	ErrReferralAccountOld  = errors.New("referral account not newer than code")
	ErrReferralRateLimited = errors.New("referral rate limited")
	ErrVoucherInvalid      = errors.New("voucher invalid")
	ErrVoucherRateLimited  = errors.New("voucher rate limited")
	ErrVoucherCapReached   = errors.New("voucher cap reached")
)

// ReferralInfo is the caller's own code and reward counts.
type ReferralInfo struct {
	Code     string `json:"code"`
	Pending  int    `json:"pending"`
	Rewarded int    `json:"rewarded"`
	Applied  string `json:"applied_code,omitempty"`
	Status   string `json:"applied_status,omitempty"`
}

func randomCode(n int) (string, error) {
	out := make([]byte, n)
	buf := make([]byte, n)
	if _, err := rand.Read(buf); err != nil {
		return "", err
	}
	for i := 0; i < n; i++ {
		out[i] = codeAlphabet[int(buf[i])%len(codeAlphabet)]
	}
	return string(out), nil
}

// NormalizeReferralCode uppercases and strips spaces and dashes.
func NormalizeReferralCode(raw string) (string, error) {
	var b strings.Builder
	for _, r := range strings.TrimSpace(raw) {
		if r == ' ' || r == '-' {
			continue
		}
		if r >= 'a' && r <= 'z' {
			r -= 'a' - 'A'
		}
		if !strings.ContainsRune(codeAlphabet, r) {
			return "", ErrReferralCodeInvalid
		}
		b.WriteRune(r)
	}
	code := b.String()
	if len(code) < 8 || len(code) > 16 {
		return "", ErrReferralCodeInvalid
	}
	return code, nil
}

// NormalizeVoucherCode uppercases, strips separators, and checks the alphabet.
func NormalizeVoucherCode(raw string) (string, error) {
	var b strings.Builder
	for _, r := range strings.TrimSpace(raw) {
		if r == ' ' || r == '-' {
			continue
		}
		if r < 0x20 || r == 0x7f {
			return "", ErrVoucherInvalid
		}
		if r >= 'a' && r <= 'z' {
			r -= 'a' - 'A'
		}
		if !strings.ContainsRune(codeAlphabet, r) {
			return "", ErrVoucherInvalid
		}
		b.WriteRune(r)
	}
	code := b.String()
	if len(code) != 20 {
		return "", ErrVoucherInvalid
	}
	return code, nil
}

// HashVoucherCode returns the hex SHA-256 of a normalized voucher code.
func HashVoucherCode(normalized string) string {
	sum := sha256.Sum256([]byte(normalized))
	return hex.EncodeToString(sum[:])
}

// GetOrCreateReferralCode returns the account's code, creating it once.
func (p *Postgres) GetOrCreateReferralCode(ctx context.Context, accountID string) (string, error) {
	var code string
	err := p.pool.QueryRow(ctx, `SELECT code FROM referral_codes WHERE account_id = $1`, accountID).Scan(&code)
	if err == nil {
		return code, nil
	}
	if !errors.Is(err, pgx.ErrNoRows) {
		return "", err
	}
	for i := 0; i < 5; i++ {
		code, err = randomCode(10)
		if err != nil {
			return "", err
		}
		_, err = p.pool.Exec(ctx, `INSERT INTO referral_codes (account_id, code) VALUES ($1, $2) ON CONFLICT (account_id) DO NOTHING`, accountID, code)
		if err != nil {
			continue
		}
		err = p.pool.QueryRow(ctx, `SELECT code FROM referral_codes WHERE account_id = $1`, accountID).Scan(&code)
		if err == nil {
			return code, nil
		}
	}
	return "", fmt.Errorf("create referral code: %w", err)
}

func (p *Postgres) ReferralSummary(ctx context.Context, accountID string) (*ReferralInfo, error) {
	code, err := p.GetOrCreateReferralCode(ctx, accountID)
	if err != nil {
		return nil, err
	}
	info := &ReferralInfo{Code: code}
	if err := p.pool.QueryRow(ctx, `SELECT COUNT(*) FILTER (WHERE status = 'pending'), COUNT(*) FILTER (WHERE status = 'rewarded') FROM referrals WHERE referrer_account_id = $1`, accountID).Scan(&info.Pending, &info.Rewarded); err != nil {
		return nil, err
	}
	_ = p.pool.QueryRow(ctx, `SELECT c.code, r.status FROM referrals r JOIN referral_codes c ON c.account_id = r.referrer_account_id WHERE r.referred_account_id = $1`, accountID).Scan(&info.Applied, &info.Status)
	return info, nil
}

func (p *Postgres) recordAttempt(ctx context.Context, accountID, kind string) error {
	_, err := p.pool.Exec(ctx, `INSERT INTO billing_code_attempts (account_id, kind) VALUES ($1, $2)`, accountID, kind)
	return err
}

func (p *Postgres) recentFailures(ctx context.Context, accountID, kind string, window time.Duration) (int, error) {
	var n int
	err := p.pool.QueryRow(ctx, `SELECT COUNT(*) FROM billing_code_attempts WHERE account_id = $1 AND kind = $2 AND attempted_at > NOW() - $3::interval`, accountID, kind, fmt.Sprintf("%d seconds", int(window.Seconds()))).Scan(&n)
	return n, err
}

// ClaimReferral links the signed-in account to a referrer code. It never grants days.
func (p *Postgres) ClaimReferral(ctx context.Context, accountID, rawCode string) error {
	fails, err := p.recentFailures(ctx, accountID, "referral", 15*time.Minute)
	if err != nil {
		return err
	}
	if fails >= 8 {
		return ErrReferralRateLimited
	}
	code, err := NormalizeReferralCode(rawCode)
	if err != nil {
		_ = p.recordAttempt(ctx, accountID, "referral")
		return err
	}
	var referrer string
	var codeCreated time.Time
	err = p.pool.QueryRow(ctx, `SELECT account_id, created_at FROM referral_codes WHERE code = $1`, code).Scan(&referrer, &codeCreated)
	if errors.Is(err, pgx.ErrNoRows) {
		_ = p.recordAttempt(ctx, accountID, "referral")
		return ErrReferralCodeInvalid
	}
	if err != nil {
		return err
	}
	if referrer == accountID {
		_ = p.recordAttempt(ctx, accountID, "referral")
		return ErrReferralSelf
	}
	var existing string
	err = p.pool.QueryRow(ctx, `SELECT referrer_account_id FROM referrals WHERE referred_account_id = $1`, accountID).Scan(&existing)
	if err == nil {
		return ErrReferralAlreadySet
	}
	if !errors.Is(err, pgx.ErrNoRows) {
		return err
	}
	paid, err := p.hasRealPaidCheckout(ctx, p.pool, accountID)
	if err != nil {
		return err
	}
	if paid {
		return ErrReferralAlreadyPaid
	}
	var accountCreated time.Time
	newer, checked, err := p.accountNewerThanCode(ctx, accountID, codeCreated)
	if err != nil {
		return err
	}
	if checked && !newer {
		return ErrReferralAccountOld
	}
	_ = accountCreated
	_, err = p.pool.Exec(ctx, `INSERT INTO referrals (referrer_account_id, referred_account_id, status) VALUES ($1, $2, 'pending')`, referrer, accountID)
	if err != nil {
		if strings.Contains(err.Error(), "referrals_referred_account_id_key") || strings.Contains(err.Error(), "duplicate") {
			return ErrReferralAlreadySet
		}
		return err
	}
	return nil
}

type querier interface {
	QueryRow(ctx context.Context, sql string, args ...any) pgx.Row
}

func (p *Postgres) hasRealPaidCheckout(ctx context.Context, q querier, accountID string) (bool, error) {
	var paid bool
	err := q.QueryRow(ctx, `SELECT EXISTS (
		SELECT 1 FROM payment_records
		 WHERE account_id = $1
		   AND status = 'completed'
		   AND COALESCE(is_trial, false) = false
		   AND COALESCE(provider, 'btcpay') IN ('stripe', 'btcpay', 'google_play', 'moonpay')
		   AND amount > 0
	)`, accountID).Scan(&paid)
	return paid, err
}

// RewardReferralIfQualified grants +7 days to both accounts once, when the
// referred account has a completed non-trial paid checkout from Stripe,
// BTCPay, MoonPay, or Google Play. Voucher rows never qualify.
// It returns the accounts whose period changed so the caller can publish.
func (p *Postgres) RewardReferralIfQualified(ctx context.Context, referredAccountID string, now time.Time) ([]string, error) {
	tx, err := p.pool.Begin(ctx)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback(ctx)

	var id, referrer, status string
	err = tx.QueryRow(ctx, `SELECT id::text, referrer_account_id, status FROM referrals WHERE referred_account_id = $1 FOR UPDATE`, referredAccountID).Scan(&id, &referrer, &status)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	if status != "pending" {
		return nil, nil
	}

	var txn string
	var paidAt time.Time
	err = tx.QueryRow(ctx, `
		SELECT provider_transaction_id, created_at
		  FROM payment_records
		 WHERE account_id = $1
		   AND status = 'completed'
		   AND COALESCE(is_trial, false) = false
		   AND COALESCE(provider, 'btcpay') IN ('stripe', 'btcpay', 'google_play', 'moonpay')
		   AND amount > 0
		 ORDER BY created_at
		 LIMIT 1`, referredAccountID).Scan(&txn, &paidAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}

	var rewardedYear int
	if err := tx.QueryRow(ctx, `SELECT COUNT(*) FROM referrals WHERE referrer_account_id = $1 AND status = 'rewarded' AND rewarded_at > $2`, referrer, now.Add(-365*24*time.Hour)).Scan(&rewardedYear); err != nil {
		return nil, err
	}
	if rewardedYear >= ReferralYearlyRewardCap {
		return nil, nil
	}

	changed := []string{}
	for _, acct := range []string{referrer, referredAccountID} {
		added, err := extendBonusTx(ctx, tx, acct, ReferralBonusDays, now, "referral", "referral:"+id+":"+acct)
		if err != nil {
			return nil, err
		}
		if added {
			changed = append(changed, acct)
		}
	}
	if _, err := tx.Exec(ctx, `UPDATE referrals SET status = 'rewarded', rewarded_at = $2, qualifying_txn = $3 WHERE id::text = $1 AND status = 'pending'`, id, now, txn); err != nil {
		return nil, err
	}
	if err := tx.Commit(ctx); err != nil {
		return nil, err
	}
	return changed, nil
}

// ClawBackRefundedReferrals reverses rewards whose qualifying payment was refunded.
func (p *Postgres) ClawBackRefundedReferrals(ctx context.Context, now time.Time) ([]string, error) {
	rows, err := p.pool.Query(ctx, `
		SELECT r.id::text, r.referrer_account_id, r.referred_account_id
		  FROM referrals r
		  JOIN payment_records pr ON pr.provider_transaction_id = r.qualifying_txn
		 WHERE r.status = 'rewarded'
		   AND r.clawed_back_at IS NULL
		   AND pr.status = 'refunded'`)
	if err != nil {
		return nil, err
	}
	type row struct{ id, referrer, referred string }
	var list []row
	for rows.Next() {
		var r row
		if err := rows.Scan(&r.id, &r.referrer, &r.referred); err != nil {
			rows.Close()
			return nil, err
		}
		list = append(list, r)
	}
	rows.Close()
	changed := []string{}
	for _, item := range list {
		tx, err := p.pool.Begin(ctx)
		if err != nil {
			return changed, err
		}
		tag, err := tx.Exec(ctx, `UPDATE referrals SET clawed_back_at = $2, status = 'rejected' WHERE id::text = $1 AND clawed_back_at IS NULL AND status = 'rewarded'`, item.id, now)
		if err != nil {
			tx.Rollback(ctx)
			return changed, err
		}
		if tag.RowsAffected() == 0 {
			tx.Rollback(ctx)
			continue
		}
		for _, acct := range []string{item.referrer, item.referred} {
			if err := shrinkBonusTx(ctx, tx, acct, ReferralBonusDays, now); err != nil {
				tx.Rollback(ctx)
				return changed, err
			}
			changed = append(changed, acct)
		}
		if err := tx.Commit(ctx); err != nil {
			return changed, err
		}
	}
	return changed, nil
}

func extendBonusTx(ctx context.Context, tx pgx.Tx, accountID string, days int, now time.Time, provider, txn string) (bool, error) {
	if _, err := tx.Exec(ctx, `
		INSERT INTO subscriptions (account_id, tier, status, payment_method, current_period_start, current_period_end, plan_id, billing_period, price_cents, period_days)
		VALUES ($1, 'free', 'active', 'none', $2, $2, 'free', 'lifetime', 0, 0)
		ON CONFLICT (account_id) DO NOTHING`, accountID, now); err != nil {
		return false, err
	}
	sub, err := getSubscriptionForUpdate(ctx, tx, accountID)
	if err != nil {
		return false, err
	}
	start := now
	base := now
	activePremium := sub.Tier == "premium" && sub.Status == "active" && sub.CurrentPeriodEnd.After(now)
	if activePremium {
		base = sub.CurrentPeriodEnd
		start = sub.CurrentPeriodStart
	}
	end := base.Add(time.Duration(days) * 24 * time.Hour)
	cap := now.Add(StackCapDays * 24 * time.Hour)
	if end.After(cap) {
		end = cap
	}
	if !end.After(base) && activePremium {
		return false, nil
	}
	method := sub.PaymentMethod
	if !activePremium && (method == "" || method == "none") {
		method = "none"
	}
	if _, err := tx.Exec(ctx, `
		UPDATE subscriptions
		   SET tier = 'premium', status = 'active', payment_method = $2,
		       current_period_start = $3, current_period_end = $4, updated_at = NOW()
		 WHERE account_id = $1`, accountID, method, start, end); err != nil {
		return false, err
	}
	_, err = tx.Exec(ctx, `
		INSERT INTO payment_records (subscription_id, account_id, amount, currency, status, provider_transaction_id, provider, plan_id, period_days)
		VALUES ($1, $2, 0, 'usd', 'completed', $3, $4, $5, $6)
		ON CONFLICT (provider_transaction_id) DO NOTHING`, sub.ID, accountID, txn, provider, "bonus_"+provider, days)
	if err != nil {
		return false, err
	}
	return true, nil
}

func shrinkBonusTx(ctx context.Context, tx pgx.Tx, accountID string, days int, now time.Time) error {
	sub, err := getSubscriptionForUpdate(ctx, tx, accountID)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil
	}
	if err != nil {
		return err
	}
	end := sub.CurrentPeriodEnd.Add(-time.Duration(days) * 24 * time.Hour)
	tier, status := sub.Tier, sub.Status
	if !end.After(now) {
		end = now
		tier = "free"
		status = "active"
	}
	_, err = tx.Exec(ctx, `UPDATE subscriptions SET tier = $2, status = $3, current_period_end = $4, updated_at = NOW() WHERE account_id = $1`, accountID, tier, status, end)
	return err
}

// PendingReferralAccounts returns referred accounts still waiting for a reward.
func (p *Postgres) PendingReferredAccounts(ctx context.Context) ([]string, error) {
	rows, err := p.pool.Query(ctx, `SELECT referred_account_id FROM referrals WHERE status = 'pending'`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []string
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			return nil, err
		}
		out = append(out, id)
	}
	return out, rows.Err()
}

// accountNewerThanCode reports whether the account was created after the code.
// checked is false when the accounts table or its created_at column is absent,
// in which case the age rule is skipped rather than failing the claim.
func (p *Postgres) accountNewerThanCode(ctx context.Context, accountID string, codeCreated time.Time) (newer bool, checked bool, err error) {
	var hasColumn bool
	if err := p.pool.QueryRow(ctx, `
		SELECT EXISTS (
			SELECT 1 FROM information_schema.columns
			 WHERE table_schema = current_schema() AND table_name = 'accounts' AND column_name = 'created_at'
		)`).Scan(&hasColumn); err != nil {
		return false, false, err
	}
	if !hasColumn {
		return false, false, nil
	}
	var accountCreated time.Time
	err = p.pool.QueryRow(ctx, `SELECT created_at FROM accounts WHERE id = $1`, accountID).Scan(&accountCreated)
	if errors.Is(err, pgx.ErrNoRows) {
		return false, false, nil
	}
	if err != nil {
		return false, false, err
	}
	return accountCreated.After(codeCreated), true, nil
}
