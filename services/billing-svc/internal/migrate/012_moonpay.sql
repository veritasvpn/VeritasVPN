-- M2 (plan B6): MoonPay / stablecoin checkout provider and payment columns.
-- Additive and idempotent: no rows updated, no column dropped, no constraint
-- narrowed.
--
-- 1. Widen the two provider CHECK constraints so they also accept 'moonpay':
--      subscriptions.payment_method: stripe, btcpay, google_play, moonpay, none
--      payment_records.provider:     stripe, btcpay, google_play, moonpay
--    A constraint is replaced only when it does not already allow 'moonpay',
--    so re-running this file leaves it untouched.
--
--    billing-svc re-runs every migration on each start, in name order, and
--    002, 003, 004 and 008 (which run before this file) still carry their
--    older, narrower payment_method / provider lists. Once a row uses
--    'moonpay', re-creating one of those narrower constraints would fail and
--    stop billing-svc from starting. Those files therefore leave a
--    constraint alone when it already allows 'moonpay'.
-- 2. Add the MoonPay payment columns to payment_records. Existing rows get
--    the defaults; nothing is rewritten.
-- 3. Add the unique order-reference index and the needs-review index.
--
-- Before running: JPG takes or confirms a fresh database backup.
-- Rollback: none needed. Old code ignores the new columns and the wider
-- CHECKs. Never drop.

DO $$
DECLARE
    def TEXT;
BEGIN
    SELECT pg_get_constraintdef(oid) INTO def
      FROM pg_constraint
     WHERE conrelid = 'subscriptions'::regclass
       AND conname = 'subscriptions_payment_method_check';
    IF def IS NULL OR position('moonpay' IN def) = 0 THEN
        ALTER TABLE subscriptions DROP CONSTRAINT IF EXISTS subscriptions_payment_method_check;
        ALTER TABLE subscriptions ADD CONSTRAINT subscriptions_payment_method_check
            CHECK (payment_method IN ('stripe', 'btcpay', 'google_play', 'moonpay', 'none'));
    END IF;

    SELECT pg_get_constraintdef(oid) INTO def
      FROM pg_constraint
     WHERE conrelid = 'payment_records'::regclass
       AND conname = 'payment_records_provider_check';
    IF def IS NULL OR position('moonpay' IN def) = 0 THEN
        ALTER TABLE payment_records DROP CONSTRAINT IF EXISTS payment_records_provider_check;
        ALTER TABLE payment_records ADD CONSTRAINT payment_records_provider_check
            CHECK (provider IN ('stripe', 'btcpay', 'google_play', 'moonpay'));
    END IF;
END $$;

ALTER TABLE payment_records ADD COLUMN IF NOT EXISTS order_ref TEXT NOT NULL DEFAULT '';
ALTER TABLE payment_records ADD COLUMN IF NOT EXISTS asset TEXT NOT NULL DEFAULT '';
ALTER TABLE payment_records ADD COLUMN IF NOT EXISTS chain TEXT NOT NULL DEFAULT '';
ALTER TABLE payment_records ADD COLUMN IF NOT EXISTS expected_minor BIGINT NOT NULL DEFAULT 0;
ALTER TABLE payment_records ADD COLUMN IF NOT EXISTS received_minor BIGINT NOT NULL DEFAULT 0;
ALTER TABLE payment_records ADD COLUMN IF NOT EXISTS provider_payment_id TEXT NOT NULL DEFAULT '';
ALTER TABLE payment_records ADD COLUMN IF NOT EXISTS provider_state TEXT NOT NULL DEFAULT '';
ALTER TABLE payment_records ADD COLUMN IF NOT EXISTS checkout_expires_at TIMESTAMPTZ;
ALTER TABLE payment_records ADD COLUMN IF NOT EXISTS credited_period_start TIMESTAMPTZ;
ALTER TABLE payment_records ADD COLUMN IF NOT EXISTS credited_period_end TIMESTAMPTZ;
ALTER TABLE payment_records ADD COLUMN IF NOT EXISTS needs_review BOOLEAN NOT NULL DEFAULT FALSE;

CREATE UNIQUE INDEX IF NOT EXISTS idx_payment_records_order_ref
    ON payment_records(order_ref)
    WHERE order_ref <> '';

CREATE INDEX IF NOT EXISTS idx_payment_records_needs_review
    ON payment_records(needs_review)
    WHERE needs_review;
