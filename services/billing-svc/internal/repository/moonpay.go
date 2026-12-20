package repository

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/veritasvpn/services/billing-svc/internal/model"
)

// MoonPay payment storage (plan B7). Uses the columns added by migration M2.

const moonPayColumns = `id, subscription_id, COALESCE(account_id, ''), amount, currency, status,
	provider_transaction_id, COALESCE(plan_id, ''), period_days, created_at, COALESCE(provider, 'btcpay'),
	order_ref, asset, chain, expected_minor, received_minor, provider_payment_id, provider_state,
	checkout_expires_at, credited_period_start, credited_period_end, needs_review`

func scanMoonPay(row pgx.Row) (*model.PaymentRecord, error) {
	pr := &model.PaymentRecord{}
	err := row.Scan(
		&pr.ID, &pr.SubscriptionID, &pr.AccountID, &pr.Amount, &pr.Currency, &pr.Status,
		&pr.ProviderTransactionID, &pr.PlanID, &pr.PeriodDays, &pr.CreatedAt, &pr.Provider,
		&pr.OrderRef, &pr.Asset, &pr.Chain, &pr.ExpectedMinor, &pr.ReceivedMinor, &pr.ProviderPaymentID, &pr.ProviderState,
		&pr.CheckoutExpiresAt, &pr.CreditedPeriodStart, &pr.CreditedPeriodEnd, &pr.NeedsReview,
	)
	if err != nil {
		return nil, err
	}
	return pr, nil
}

// MoonPayPlaceholderTxn is the provider_transaction_id stored before MoonPay
// returns the charge token (provider_transaction_id is unique and NOT NULL).
func MoonPayPlaceholderTxn(orderRef string) string { return "moonpay-order:" + orderRef }

// CreateMoonPayPayment inserts the pending MoonPay row before the charge is
// created, so a webhook that arrives early can still find it by order_ref.
func (p *Postgres) CreateMoonPayPayment(ctx context.Context, pr *model.PaymentRecord) error {
	pr.CreatedAt = time.Now().UTC()
	pr.ProviderTransactionID = MoonPayPlaceholderTxn(pr.OrderRef)
	query := `INSERT INTO payment_records (subscription_id, account_id, amount, currency, status,
	           provider_transaction_id, plan_id, period_days, created_at, provider,
	           order_ref, asset, chain, expected_minor, checkout_expires_at, provider_state)
	           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, 'created')
	           RETURNING id`
	return p.pool.QueryRow(ctx, query,
		pr.SubscriptionID, pr.AccountID, pr.Amount, pr.Currency, model.PaymentPending,
		pr.ProviderTransactionID, pr.PlanID, pr.PeriodDays, pr.CreatedAt, model.PaymentMoonPay,
		pr.OrderRef, pr.Asset, pr.Chain, pr.ExpectedMinor, pr.CheckoutExpiresAt,
	).Scan(&pr.ID)
}

// AttachMoonPayCharge stores the charge token returned by MoonPay.
func (p *Postgres) AttachMoonPayCharge(ctx context.Context, orderRef, chargeToken string) error {
	ct, err := p.pool.Exec(ctx, `UPDATE payment_records SET provider_transaction_id = $2
	          WHERE order_ref = $1 AND provider = 'moonpay' AND provider_transaction_id = $3`,
		orderRef, chargeToken, MoonPayPlaceholderTxn(orderRef))
	if err != nil {
		return fmt.Errorf("attach moonpay charge: %w", err)
	}
	if ct.RowsAffected() == 0 {
		// Already attached (for example by an early webhook) is fine.
		var cur string
		if err := p.pool.QueryRow(ctx, `SELECT provider_transaction_id FROM payment_records WHERE order_ref = $1 AND provider = 'moonpay'`, orderRef).Scan(&cur); err != nil {
			return err
		}
		if cur != chargeToken {
			return fmt.Errorf("moonpay order already has a different charge")
		}
	}
	return nil
}

// FailMoonPayOrder marks a pending MoonPay row failed.
func (p *Postgres) FailMoonPayOrder(ctx context.Context, orderRef string) error {
	_, err := p.pool.Exec(ctx, `UPDATE payment_records SET status = $2
	          WHERE order_ref = $1 AND provider = 'moonpay' AND status = $3`,
		orderRef, model.PaymentFailed, model.PaymentPending)
	return err
}

func (p *Postgres) getMoonPayWhere(ctx context.Context, where, arg string) (*model.PaymentRecord, error) {
	pr, err := scanMoonPay(p.pool.QueryRow(ctx, `SELECT `+moonPayColumns+` FROM payment_records WHERE `+where+` AND provider = 'moonpay'`, arg))
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, pgx.ErrNoRows
	}
	if err != nil {
		return nil, fmt.Errorf("get moonpay payment: %w", err)
	}
	return pr, nil
}

// GetMoonPayPaymentByChargeToken finds a MoonPay row by charge token.
func (p *Postgres) GetMoonPayPaymentByChargeToken(ctx context.Context, token string) (*model.PaymentRecord, error) {
	if token == "" {
		return nil, pgx.ErrNoRows
	}
	return p.getMoonPayWhere(ctx, "provider_transaction_id = $1", token)
}

// GetMoonPayPaymentByOrderRef finds a MoonPay row by order reference.
func (p *Postgres) GetMoonPayPaymentByOrderRef(ctx context.Context, ref string) (*model.PaymentRecord, error) {
	if ref == "" {
		return nil, pgx.ErrNoRows
	}
	return p.getMoonPayWhere(ctx, "order_ref = $1", ref)
}

// GetMoonPayPaymentByProviderPaymentID finds a MoonPay row already credited
// with the given MoonPay transaction id.
func (p *Postgres) GetMoonPayPaymentByProviderPaymentID(ctx context.Context, id string) (*model.PaymentRecord, error) {
	if id == "" {
		return nil, pgx.ErrNoRows
	}
	return p.getMoonPayWhere(ctx, "provider_payment_id = $1", id)
}

// ListOpenMoonPayPayments returns an account's pending MoonPay rows, newest first.
func (p *Postgres) ListOpenMoonPayPayments(ctx context.Context, accountID string) ([]model.PaymentRecord, error) {
	rows, err := p.pool.Query(ctx, `SELECT `+moonPayColumns+` FROM payment_records
	          WHERE account_id = $1 AND provider = 'moonpay' AND status = 'pending'
	          ORDER BY created_at DESC`, accountID)
	if err != nil {
		return nil, fmt.Errorf("list open moonpay payments: %w", err)
	}
	defer rows.Close()
	var out []model.PaymentRecord
	for rows.Next() {
		pr, err := scanMoonPay(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, *pr)
	}
	return out, rows.Err()
}

// RecordMoonPayUnderpaid stores cumulative underpayment progress. It never
// sums across deliveries and never lowers a stored amount.
func (p *Postgres) RecordMoonPayUnderpaid(ctx context.Context, id string, receivedMinor int64) error {
	_, err := p.pool.Exec(ctx, `UPDATE payment_records
	          SET provider_state = 'underpaid', received_minor = GREATEST(received_minor, $2)
	          WHERE id = $1 AND provider = 'moonpay' AND status <> 'completed'`, id, receivedMinor)
	return err
}

// FlagMoonPayReview marks a row for operator review without crediting it.
func (p *Postgres) FlagMoonPayReview(ctx context.Context, id, state string, receivedMinor int64, providerPaymentID string) error {
	_, err := p.pool.Exec(ctx, `UPDATE payment_records
	          SET needs_review = TRUE,
	              provider_state = $2,
	              received_minor = GREATEST(received_minor, $3),
	              provider_payment_id = CASE WHEN provider_payment_id = '' THEN $4 ELSE provider_payment_id END
	          WHERE id = $1 AND provider = 'moonpay'`, id, state, receivedMinor, providerPaymentID)
	return err
}

// FailExpiredMoonPayPayments fails unpaid pending MoonPay rows whose checkout
// expired more than grace ago. Rows with a partial payment (underpaid) are
// kept pending so the customer's top-up can still be matched.
func (p *Postgres) FailExpiredMoonPayPayments(ctx context.Context, now time.Time, grace time.Duration) (int64, error) {
	ct, err := p.pool.Exec(ctx, `UPDATE payment_records SET status = 'failed'
	          WHERE provider = 'moonpay' AND status = 'pending'
	            AND provider_state <> 'underpaid'
	            AND checkout_expires_at IS NOT NULL
	            AND checkout_expires_at + ($2 * interval '1 second') < $1`, now.UTC(), int64(grace/time.Second))
	if err != nil {
		return 0, fmt.Errorf("fail expired moonpay payments: %w", err)
	}
	return ct.RowsAffected(), nil
}

// CountNeedsReview counts payment rows flagged for operator review.
func (p *Postgres) CountNeedsReview(ctx context.Context) (int64, error) {
	var n int64
	err := p.pool.QueryRow(ctx, `SELECT COUNT(*) FROM payment_records WHERE needs_review`).Scan(&n)
	return n, err
}

// LatestMoonPayReview returns the review state of the account's most recent
// MoonPay row flagged for review: "overpaid", "unmatched", or "" when none.
func (p *Postgres) LatestMoonPayReview(ctx context.Context, accountID string) (string, error) {
	var state string
	var received, expected int64
	err := p.pool.QueryRow(ctx, `SELECT provider_state, received_minor, expected_minor FROM payment_records
	          WHERE account_id = $1 AND provider = 'moonpay' AND needs_review
	          ORDER BY created_at DESC LIMIT 1`, accountID).Scan(&state, &received, &expected)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", nil
	}
	if err != nil {
		return "", err
	}
	if state == model.ProviderStateOverpaid || (state != model.ProviderStateUnmatched && expected > 0 && received > expected) {
		return model.ReviewOverpaid, nil
	}
	return model.ReviewUnmatched, nil
}

// MoonPaySettlement carries the MoonPay details written when a row is settled.
type MoonPaySettlement struct {
	ChargeToken       string
	ProviderPaymentID string
	ReceivedMinor     int64
	NeedsReview       bool
	ProviderState     string
}

// SettleMoonPayOrderTx settles a MoonPay row found by order_ref under a row
// lock. If the row still has its placeholder transaction id, the charge token
// is attached first (webhook before the checkout response). Returns
// alreadyCompleted when the row was credited before.
func (p *Postgres) SettleMoonPayOrderTx(
	ctx context.Context,
	orderRef string,
	st MoonPaySettlement,
	apply func(pr *model.PaymentRecord, sub *model.Subscription) error,
) (alreadyCompleted bool, wasLate bool, err error) {
	tx, err := p.pool.Begin(ctx)
	if err != nil {
		return false, false, err
	}
	defer tx.Rollback(ctx)

	pr, err := scanMoonPay(tx.QueryRow(ctx, `SELECT `+moonPayColumns+` FROM payment_records
	          WHERE order_ref = $1 AND provider = 'moonpay' FOR UPDATE`, orderRef))
	if err != nil {
		return false, false, err
	}
	if pr.Status == model.PaymentCompleted {
		return true, false, tx.Commit(ctx)
	}
	if pr.Status != model.PaymentPending && pr.Status != model.PaymentFailed {
		return false, false, fmt.Errorf("payment status %q cannot be settled", pr.Status)
	}
	wasLate = pr.Status == model.PaymentFailed

	if st.ChargeToken != "" && pr.ProviderTransactionID == MoonPayPlaceholderTxn(orderRef) {
		if _, err := tx.Exec(ctx, `UPDATE payment_records SET provider_transaction_id = $2 WHERE id = $1`, pr.ID, st.ChargeToken); err != nil {
			return false, false, fmt.Errorf("attach moonpay charge: %w", err)
		}
		pr.ProviderTransactionID = st.ChargeToken
	}

	sub, err := getSubscriptionForUpdate(ctx, tx, pr.AccountID)
	if err != nil {
		return false, false, err
	}
	if err := apply(pr, sub); err != nil {
		return false, false, err
	}

	if _, err := tx.Exec(ctx, `UPDATE subscriptions SET
	           tier = $2, status = $3, payment_method = $4,
	           current_period_start = $5, current_period_end = $6,
	           cancel_at_period_end = $7, plan_id = $8, billing_period = $9,
	           price_cents = $10, period_days = $11, external_ref = $12,
	           access_state = '', pause_resumes_at = NULL, updated_at = NOW()
	           WHERE id = $1`,
		sub.ID, sub.Tier, sub.Status, sub.PaymentMethod,
		sub.CurrentPeriodStart, sub.CurrentPeriodEnd, sub.CancelAtPeriodEnd,
		sub.PlanID, sub.BillingPeriod, sub.PriceCents, sub.PeriodDays, sub.ExternalRef,
	); err != nil {
		return false, false, fmt.Errorf("update subscription: %w", err)
	}

	needsReview := st.NeedsReview || wasLate || pr.NeedsReview
	state := st.ProviderState
	if state == "" && wasLate {
		state = "late_settled"
	}
	ct, err := tx.Exec(ctx, `UPDATE payment_records SET status = 'completed',
	           received_minor = GREATEST(received_minor, $2),
	           provider_payment_id = CASE WHEN $3 <> '' THEN $3 ELSE provider_payment_id END,
	           provider_state = CASE WHEN $4 <> '' THEN $4 ELSE provider_state END,
	           needs_review = $5,
	           credited_period_start = $6,
	           credited_period_end = $7
	           WHERE id = $1 AND status IN ('pending', 'failed')`,
		pr.ID, st.ReceivedMinor, st.ProviderPaymentID, state, needsReview,
		sub.CurrentPeriodStart, sub.CurrentPeriodEnd)
	if err != nil {
		return false, false, fmt.Errorf("complete moonpay payment: %w", err)
	}
	if ct.RowsAffected() == 0 {
		return false, false, errors.New("moonpay payment not pending or failed")
	}
	return false, wasLate, tx.Commit(ctx)
}
