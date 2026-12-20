-- Google Play Billing. Existing rows stay Bitcoin. The service stays usable
-- when Play credentials are unset; this only widens what a configured
-- deployment is allowed to store.

-- M2 (012) adds 'moonpay' to this constraint. Every migration re-runs on
-- each start, so once the constraint allows 'moonpay' it is left as it is
-- instead of being narrowed back (which would fail once a row uses 'moonpay').
DO $$
DECLARE
    def TEXT;
BEGIN
    SELECT pg_get_constraintdef(oid) INTO def
      FROM pg_constraint
     WHERE conrelid = 'subscriptions'::regclass
       AND conname = 'subscriptions_payment_method_check';
    IF NOT (def IS NOT NULL AND (position('moonpay' IN def) > 0)) THEN
        ALTER TABLE subscriptions DROP CONSTRAINT IF EXISTS subscriptions_payment_method_check;
        ALTER TABLE subscriptions ADD CONSTRAINT subscriptions_payment_method_check
            CHECK (payment_method IN ('stripe', 'btcpay', 'google_play', 'none'));
    END IF;
END $$;

ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS external_ref TEXT NOT NULL DEFAULT '';

ALTER TABLE payment_records ADD COLUMN IF NOT EXISTS provider TEXT NOT NULL DEFAULT 'btcpay';

-- M2 (012) adds 'moonpay' to this constraint. Every migration re-runs on
-- each start, so once the constraint allows 'moonpay' it is left as it is
-- instead of being narrowed back (which would fail once a row uses 'moonpay').
DO $$
DECLARE
    def TEXT;
BEGIN
    SELECT pg_get_constraintdef(oid) INTO def
      FROM pg_constraint
     WHERE conrelid = 'payment_records'::regclass
       AND conname = 'payment_records_provider_check';
    IF NOT (def IS NOT NULL AND (position('moonpay' IN def) > 0)) THEN
        ALTER TABLE payment_records DROP CONSTRAINT IF EXISTS payment_records_provider_check;
        ALTER TABLE payment_records ADD CONSTRAINT payment_records_provider_check
            CHECK (provider IN ('stripe', 'btcpay', 'google_play'));
    END IF;
END $$;
