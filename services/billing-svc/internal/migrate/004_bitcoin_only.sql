-- Retire Monero checkout while preserving historical subscriptions as BTCPay records.
UPDATE subscriptions
SET payment_method = 'btcpay'
WHERE payment_method = 'btcpay_xmr';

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
            CHECK (payment_method IN ('stripe', 'btcpay', 'none'));
    END IF;
END $$;
