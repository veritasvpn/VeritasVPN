-- 013: Give 7 days / get 7 days referrals (#7) and prepaid voucher & gift codes (#8).
-- Additive and idempotent. Safe to re-run on every billing-svc start.
--
-- Provider checks gain 'voucher' and 'referral' so redeemed codes and referral
-- bonus days are traceable in payment_records. Earlier files (002, 003, 004,
-- 008, 012) only rewrite a constraint when it does not already allow 'moonpay',
-- and the lists below keep 'moonpay', so re-running them leaves these wider
-- constraints alone.

CREATE TABLE IF NOT EXISTS referral_codes (
    account_id TEXT PRIMARY KEY,
    code       TEXT NOT NULL UNIQUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS referrals (
    id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    referrer_account_id TEXT NOT NULL,
    referred_account_id TEXT NOT NULL UNIQUE,
    status              TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'rewarded', 'rejected')),
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    rewarded_at         TIMESTAMPTZ,
    clawed_back_at      TIMESTAMPTZ,
    qualifying_txn      TEXT NOT NULL DEFAULT ''
);

CREATE INDEX IF NOT EXISTS idx_referrals_referrer ON referrals(referrer_account_id);

-- Only SHA-256 hashes of voucher codes are stored, never the codes.
CREATE TABLE IF NOT EXISTS vouchers (
    code_hash   TEXT PRIMARY KEY CHECK (code_hash ~ '^[0-9a-f]{64}$'),
    days        INTEGER NOT NULL CHECK (days IN (30, 90, 365)),
    batch       TEXT NOT NULL DEFAULT '',
    kind        TEXT NOT NULL CHECK (kind IN ('sold', 'gift', 'promo')),
    created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    expires_at  TIMESTAMPTZ,
    redeemed_by TEXT,
    redeemed_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_vouchers_redeemed_by ON vouchers(redeemed_by) WHERE redeemed_by IS NOT NULL;

-- Failed redeem / claim attempts per account, for rate limiting and lockout.
CREATE TABLE IF NOT EXISTS billing_code_attempts (
    account_id   TEXT NOT NULL,
    kind         TEXT NOT NULL CHECK (kind IN ('voucher', 'referral')),
    attempted_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_billing_code_attempts_account
    ON billing_code_attempts(account_id, kind, attempted_at);

DO $$
DECLARE
    def TEXT;
BEGIN
    SELECT pg_get_constraintdef(oid) INTO def
      FROM pg_constraint
     WHERE conrelid = 'payment_records'::regclass
       AND conname = 'payment_records_provider_check';
    IF def IS NULL OR position('voucher' IN def) = 0 OR position('referral' IN def) = 0 THEN
        ALTER TABLE payment_records DROP CONSTRAINT IF EXISTS payment_records_provider_check;
        ALTER TABLE payment_records ADD CONSTRAINT payment_records_provider_check
            CHECK (provider IN ('stripe', 'btcpay', 'google_play', 'moonpay', 'voucher', 'referral'));
    END IF;

    SELECT pg_get_constraintdef(oid) INTO def
      FROM pg_constraint
     WHERE conrelid = 'subscriptions'::regclass
       AND conname = 'subscriptions_payment_method_check';
    IF def IS NULL OR position('voucher' IN def) = 0 THEN
        ALTER TABLE subscriptions DROP CONSTRAINT IF EXISTS subscriptions_payment_method_check;
        ALTER TABLE subscriptions ADD CONSTRAINT subscriptions_payment_method_check
            CHECK (payment_method IN ('stripe', 'btcpay', 'google_play', 'moonpay', 'voucher', 'none'));
    END IF;
END $$;
