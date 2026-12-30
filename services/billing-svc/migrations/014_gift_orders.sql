-- 014: Gift code orders (Idea 5).
-- Additive and idempotent. Safe to re-run on every billing-svc start.
--
-- Rollback / down note (manual operator action only, never run automatically):
--   DROP TABLE IF EXISTS gift_orders;
--   Already-issued vouchers in vouchers have batch LIKE 'gift-order:%'.

CREATE TABLE IF NOT EXISTS gift_orders (
    id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    buyer_account_id    TEXT NOT NULL,
    plan_id             TEXT NOT NULL CHECK (plan_id IN ('premium_monthly', 'premium_annual')),
    period_days         INTEGER NOT NULL CHECK (period_days IN (30, 365)),
    amount_cents        BIGINT NOT NULL CHECK (amount_cents > 0),
    provider            TEXT NOT NULL CHECK (provider IN ('btcpay', 'moonpay')),
    provider_ref        TEXT NOT NULL UNIQUE,
    order_ref           TEXT NOT NULL DEFAULT '',
    asset               TEXT NOT NULL DEFAULT '',
    chain               TEXT NOT NULL DEFAULT '',
    expected_minor      BIGINT NOT NULL DEFAULT 0,
    received_minor      BIGINT NOT NULL DEFAULT 0,
    provider_payment_id TEXT NOT NULL DEFAULT '',
    provider_state      TEXT NOT NULL DEFAULT '',
    needs_review        BOOLEAN NOT NULL DEFAULT FALSE,
    status              TEXT NOT NULL DEFAULT 'pending'
                            CHECK (status IN ('pending', 'paid', 'issued', 'expired', 'refunded')),
    voucher_hash        TEXT,
    checkout_expires_at TIMESTAMPTZ,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    paid_at             TIMESTAMPTZ,
    issued_at           TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_gift_orders_buyer
    ON gift_orders(buyer_account_id, created_at DESC);

CREATE UNIQUE INDEX IF NOT EXISTS idx_gift_orders_order_ref
    ON gift_orders(order_ref) WHERE order_ref <> '';

CREATE INDEX IF NOT EXISTS idx_gift_orders_needs_review
    ON gift_orders(needs_review) WHERE needs_review;
