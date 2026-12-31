package repository

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
)

const (
	GiftStatusPending  = "pending"
	GiftStatusPaid     = "paid"
	GiftStatusIssued   = "issued"
	GiftStatusExpired  = "expired"
	GiftStatusRefunded = "refunded"
)

var (
	ErrGiftOrderNotFound  = errors.New("gift order not found")
	ErrGiftAlreadyClaimed = errors.New("gift code already shown")
	ErrGiftNotPaid        = errors.New("gift order not paid")
	ErrGiftNotClaimable   = errors.New("gift order cannot be claimed")
)

// GiftOrder is one row in gift_orders, optionally joined with vouchers.redeemed_at.
type GiftOrder struct {
	ID                string     `json:"id"`
	BuyerAccountID    string     `json:"-"`
	PlanID            string     `json:"plan_id"`
	PeriodDays        int        `json:"period_days"`
	AmountCents       int64      `json:"amount_cents"`
	Provider          string     `json:"provider"`
	ProviderRef       string     `json:"-"`
	OrderRef          string     `json:"-"`
	Asset             string     `json:"asset,omitempty"`
	Chain             string     `json:"-"`
	ExpectedMinor     int64      `json:"-"`
	ReceivedMinor     int64      `json:"-"`
	ProviderPaymentID string     `json:"-"`
	ProviderState     string     `json:"-"`
	NeedsReview       bool       `json:"-"`
	Status            string     `json:"status"`
	VoucherHash       string     `json:"-"`
	Redeemed          bool       `json:"redeemed"`
	CheckoutExpiresAt *time.Time `json:"-"`
	CreatedAt         time.Time  `json:"created_at"`
	PaidAt            *time.Time `json:"paid_at,omitempty"`
	IssuedAt          *time.Time `json:"issued_at,omitempty"`
	RedeemedAt        *time.Time `json:"redeemed_at,omitempty"`
}

// GiftClaimResult is returned once when a paid gift order is claimed.
type GiftClaimResult struct {
	ID       string    `json:"id"`
	Code     string    `json:"code"`
	Days     int       `json:"days"`
	PlanID   string    `json:"plan_id"`
	IssuedAt time.Time `json:"issued_at"`
}

// GiftMoonPaySettlement carries the verified MoonPay settlement fields for a gift order.
type GiftMoonPaySettlement struct {
	ChargeToken       string
	ProviderPaymentID string
	ReceivedMinor     int64
	ProviderState     string
	NeedsReview       bool
}

// MoonPayGiftPlaceholderRef returns the temporary provider_ref before MoonPay
// returns a charge token.
func MoonPayGiftPlaceholderRef(orderRef string) string {
	return "moonpay-gift:" + orderRef
}

// FormatVoucherCode groups a 20-char normalized voucher code as XXXXX-XXXXX-XXXXX-XXXXX.
func FormatVoucherCode(code string) string {
	var parts []string
	for i := 0; i < len(code); i += 5 {
		end := i + 5
		if end > len(code) {
			end = len(code)
		}
		parts = append(parts, code[i:end])
	}
	return strings.Join(parts, "-")
}

// CreateGiftOrder inserts a pending gift order and populates o.ID and o.CreatedAt.
func (p *Postgres) CreateGiftOrder(ctx context.Context, o *GiftOrder) error {
	if o.ProviderRef == "" && o.OrderRef != "" {
		o.ProviderRef = MoonPayGiftPlaceholderRef(o.OrderRef)
	}
	if o.Status == "" {
		o.Status = GiftStatusPending
	}
	return p.pool.QueryRow(ctx, `
		INSERT INTO gift_orders (
			buyer_account_id, plan_id, period_days, amount_cents,
			provider, provider_ref, order_ref, asset, chain,
			expected_minor, provider_state, status, checkout_expires_at
		) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
		RETURNING id::text, created_at`,
		o.BuyerAccountID, o.PlanID, o.PeriodDays, o.AmountCents,
		o.Provider, o.ProviderRef, o.OrderRef, o.Asset, o.Chain,
		o.ExpectedMinor, o.ProviderState, o.Status, o.CheckoutExpiresAt,
	).Scan(&o.ID, &o.CreatedAt)
}

// AttachMoonPayGiftCharge replaces the placeholder provider_ref with MoonPay's charge token.
func (p *Postgres) AttachMoonPayGiftCharge(ctx context.Context, orderRef, chargeToken string) error {
	if orderRef == "" || chargeToken == "" {
		return fmt.Errorf("order_ref and charge_token required")
	}
	tag, err := p.pool.Exec(ctx, `
		UPDATE gift_orders
		   SET provider_ref = $2
		 WHERE provider = 'moonpay'
		   AND order_ref = $1
		   AND (provider_ref = $3 OR provider_ref = $2)`,
		orderRef, chargeToken, MoonPayGiftPlaceholderRef(orderRef))
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return pgx.ErrNoRows
	}
	return nil
}

// ExpireGiftOrder marks a pending gift order as expired.
func (p *Postgres) ExpireGiftOrder(ctx context.Context, id string) error {
	_, err := p.pool.Exec(ctx, `
		UPDATE gift_orders
		   SET status = 'expired'
		 WHERE id = $1::uuid AND status = 'pending'`, id)
	return err
}

// ExpireOverdueMoonPayGiftOrders expires pending MoonPay gift orders past checkout_expires_at + grace.
func (p *Postgres) ExpireOverdueMoonPayGiftOrders(ctx context.Context, now time.Time, grace time.Duration) (int64, error) {
	cutoff := now.Add(-grace)
	tag, err := p.pool.Exec(ctx, `
		UPDATE gift_orders
		   SET status = 'expired'
		 WHERE provider = 'moonpay'
		   AND status = 'pending'
		   AND checkout_expires_at IS NOT NULL
		   AND checkout_expires_at < $1
		   AND provider_state <> 'underpaid'`, cutoff)
	if err != nil {
		return 0, err
	}
	return tag.RowsAffected(), nil
}

const giftOrderSelectCols = `
	g.id::text, g.buyer_account_id, g.plan_id, g.period_days, g.amount_cents,
	g.provider, g.provider_ref, g.order_ref, g.asset, g.chain,
	g.expected_minor, g.received_minor, g.provider_payment_id, g.provider_state,
	g.needs_review, g.status, COALESCE(g.voucher_hash, ''),
	g.checkout_expires_at, g.created_at, g.paid_at, g.issued_at,
	v.redeemed_at`

func scanGiftOrder(row pgx.Row) (*GiftOrder, error) {
	var o GiftOrder
	err := row.Scan(
		&o.ID, &o.BuyerAccountID, &o.PlanID, &o.PeriodDays, &o.AmountCents,
		&o.Provider, &o.ProviderRef, &o.OrderRef, &o.Asset, &o.Chain,
		&o.ExpectedMinor, &o.ReceivedMinor, &o.ProviderPaymentID, &o.ProviderState,
		&o.NeedsReview, &o.Status, &o.VoucherHash,
		&o.CheckoutExpiresAt, &o.CreatedAt, &o.PaidAt, &o.IssuedAt,
		&o.RedeemedAt,
	)
	if err != nil {
		return nil, err
	}
	o.Redeemed = o.RedeemedAt != nil
	return &o, nil
}

// GetGiftOrderByProviderRef fetches a gift order by provider and provider_ref.
func (p *Postgres) GetGiftOrderByProviderRef(ctx context.Context, providerName, providerRef string) (*GiftOrder, error) {
	if providerName == "" || providerRef == "" {
		return nil, pgx.ErrNoRows
	}
	return scanGiftOrder(p.pool.QueryRow(ctx, `
		SELECT `+giftOrderSelectCols+`
		  FROM gift_orders g
		  LEFT JOIN vouchers v ON v.code_hash = g.voucher_hash
		 WHERE g.provider = $1 AND g.provider_ref = $2`, providerName, providerRef))
}

// GetGiftOrderByOrderRef fetches a MoonPay gift order by its order_ref.
func (p *Postgres) GetGiftOrderByOrderRef(ctx context.Context, orderRef string) (*GiftOrder, error) {
	if orderRef == "" {
		return nil, pgx.ErrNoRows
	}
	return scanGiftOrder(p.pool.QueryRow(ctx, `
		SELECT `+giftOrderSelectCols+`
		  FROM gift_orders g
		  LEFT JOIN vouchers v ON v.code_hash = g.voucher_hash
		 WHERE g.provider = 'moonpay' AND g.order_ref = $1`, orderRef))
}

// ListGiftOrders returns all gift orders for a buyer, newest first (no voucher codes or hashes exposed).
func (p *Postgres) ListGiftOrders(ctx context.Context, buyerAccountID string) ([]GiftOrder, error) {
	rows, err := p.pool.Query(ctx, `
		SELECT `+giftOrderSelectCols+`
		  FROM gift_orders g
		  LEFT JOIN vouchers v ON v.code_hash = g.voucher_hash
		 WHERE g.buyer_account_id = $1
		 ORDER BY g.created_at DESC
		 LIMIT 100`, buyerAccountID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := make([]GiftOrder, 0)
	for rows.Next() {
		o, err := scanGiftOrder(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, *o)
	}
	return out, rows.Err()
}

// MarkBTCPayGiftOrderPaid atomically marks a BTCPay gift order as paid.
// Returns (found, alreadyPaid, error). Idempotent on duplicate webhooks.
func (p *Postgres) MarkBTCPayGiftOrderPaid(ctx context.Context, invoiceID string, paidAt time.Time) (bool, bool, error) {
	tx, err := p.pool.Begin(ctx)
	if err != nil {
		return false, false, err
	}
	defer tx.Rollback(ctx)

	var status string
	err = tx.QueryRow(ctx, `
		SELECT status FROM gift_orders
		 WHERE provider = 'btcpay' AND provider_ref = $1
		 FOR UPDATE`, invoiceID).Scan(&status)
	if errors.Is(err, pgx.ErrNoRows) {
		return false, false, nil
	}
	if err != nil {
		return false, false, err
	}
	if status == GiftStatusPaid || status == GiftStatusIssued {
		return true, true, nil
	}
	if status != GiftStatusPending {
		return true, true, nil
	}
	if _, err := tx.Exec(ctx, `
		UPDATE gift_orders
		   SET status = 'paid', paid_at = $2, provider_state = 'paid'
		 WHERE provider = 'btcpay' AND provider_ref = $1 AND status = 'pending'`,
		invoiceID, paidAt.UTC()); err != nil {
		return false, false, err
	}
	if err := tx.Commit(ctx); err != nil {
		return false, false, err
	}
	return true, false, nil
}

// MarkMoonPayGiftOrderPaid atomically marks a MoonPay gift order as paid.
// Returns (alreadyPaid, error). Idempotent on duplicate webhooks.
func (p *Postgres) MarkMoonPayGiftOrderPaid(ctx context.Context, orderID string, st GiftMoonPaySettlement, paidAt time.Time) (bool, error) {
	tx, err := p.pool.Begin(ctx)
	if err != nil {
		return false, err
	}
	defer tx.Rollback(ctx)

	var status string
	err = tx.QueryRow(ctx, `
		SELECT status FROM gift_orders WHERE id = $1::uuid FOR UPDATE`, orderID).Scan(&status)
	if err != nil {
		return false, err
	}
	if status == GiftStatusPaid || status == GiftStatusIssued {
		return true, nil
	}
	if status != GiftStatusPending {
		return true, nil
	}
	_, err = tx.Exec(ctx, `
		UPDATE gift_orders
		   SET status = 'paid',
		       paid_at = $2,
		       provider_ref = CASE WHEN $3 <> '' THEN $3 ELSE provider_ref END,
		       provider_payment_id = $4,
		       received_minor = $5,
		       provider_state = $6,
		       needs_review = $7
		 WHERE id = $1::uuid AND status = 'pending'`,
		orderID, paidAt.UTC(), st.ChargeToken, st.ProviderPaymentID,
		st.ReceivedMinor, st.ProviderState, st.NeedsReview)
	if err != nil {
		return false, err
	}
	if err := tx.Commit(ctx); err != nil {
		return false, err
	}
	return false, nil
}

// RecordMoonPayGiftUnderpaid marks a MoonPay gift order as underpaid without crediting it.
func (p *Postgres) RecordMoonPayGiftUnderpaid(ctx context.Context, orderID string, receivedMinor int64) error {
	_, err := p.pool.Exec(ctx, `
		UPDATE gift_orders
		   SET provider_state = 'underpaid',
		       received_minor = GREATEST(received_minor, $2),
		       needs_review = TRUE
		 WHERE id = $1::uuid AND status = 'pending'`, orderID, receivedMinor)
	return err
}

// FlagMoonPayGiftReview records an anomaly on a MoonPay gift order for operator review.
func (p *Postgres) FlagMoonPayGiftReview(ctx context.Context, orderID, state string, receivedMinor int64, providerPaymentID string) error {
	_, err := p.pool.Exec(ctx, `
		UPDATE gift_orders
		   SET needs_review = TRUE,
		       provider_state = CASE WHEN $2 <> '' THEN $2 ELSE provider_state END,
		       received_minor = GREATEST(received_minor, $3),
		       provider_payment_id = CASE WHEN $4 <> '' AND provider_payment_id = '' THEN $4 ELSE provider_payment_id END
		 WHERE id = $1::uuid`, orderID, state, receivedMinor, providerPaymentID)
	return err
}

// ClaimGiftOrder atomically creates a single voucher for a paid gift order and
// transitions it to issued. Only the hash is stored in vouchers and gift_orders.
func (p *Postgres) ClaimGiftOrder(ctx context.Context, orderID, buyerAccountID, codeHash string, now time.Time) (*GiftOrder, error) {
	tx, err := p.pool.Begin(ctx)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback(ctx)

	var o GiftOrder
	err = tx.QueryRow(ctx, `
		SELECT id::text, buyer_account_id, plan_id, period_days, amount_cents, provider, status
		  FROM gift_orders
		 WHERE id = $1::uuid
		 FOR UPDATE`, orderID).Scan(
		&o.ID, &o.BuyerAccountID, &o.PlanID, &o.PeriodDays, &o.AmountCents, &o.Provider, &o.Status,
	)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, ErrGiftOrderNotFound
	}
	if err != nil {
		return nil, err
	}
	if o.BuyerAccountID != buyerAccountID {
		return nil, ErrGiftOrderNotFound
	}
	switch o.Status {
	case GiftStatusIssued:
		return nil, ErrGiftAlreadyClaimed
	case GiftStatusPending:
		return nil, ErrGiftNotPaid
	case GiftStatusExpired, GiftStatusRefunded:
		return nil, ErrGiftNotClaimable
	case GiftStatusPaid:
	default:
		return nil, ErrGiftNotClaimable
	}

	batch := "gift-order:" + o.ID
	if _, err := tx.Exec(ctx, `
		INSERT INTO vouchers (code_hash, days, batch, kind, expires_at)
		VALUES ($1, $2, $3, 'gift', NULL)`,
		codeHash, o.PeriodDays, batch); err != nil {
		return nil, fmt.Errorf("insert gift voucher: %w", err)
	}
	issuedAt := now.UTC()
	if _, err := tx.Exec(ctx, `
		UPDATE gift_orders
		   SET status = 'issued', voucher_hash = $2, issued_at = $3
		 WHERE id = $1::uuid AND status = 'paid'`,
		o.ID, codeHash, issuedAt); err != nil {
		return nil, fmt.Errorf("mark gift issued: %w", err)
	}
	if err := tx.Commit(ctx); err != nil {
		return nil, err
	}
	o.Status = GiftStatusIssued
	o.VoucherHash = codeHash
	o.IssuedAt = &issuedAt
	return &o, nil
}
