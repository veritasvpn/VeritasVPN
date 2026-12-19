-- M1 (plan A4 / B1): anonymous daily tool and short-link counters, and the
-- stablecoin checkout waitlist. Additive only: two new tables, no existing
-- table or data changed.
--
-- site_counters: one row per counter name and UTC day. Holds no IP, URL,
-- user agent, account or other personal data (A4).
-- crypto_waitlist: Account ID and the time joined. No email or other data
-- (B1). No foreign key: account_id is owned by auth-svc's accounts table;
-- account deletion removes the row explicitly (B1 DeleteAccount).
--
-- The migrator re-runs every file on each start, so every statement is
-- idempotent (IF NOT EXISTS). Rollback: none needed. The tables stay unused
-- and harmless if the code that reads them is reverted; dropping them would
-- destroy waitlist sign-ups, so there is no down migration.

CREATE TABLE IF NOT EXISTS site_counters (
    name  TEXT NOT NULL,
    day   DATE NOT NULL,
    count BIGINT NOT NULL DEFAULT 0,
    PRIMARY KEY (name, day)
);

CREATE TABLE IF NOT EXISTS crypto_waitlist (
    account_id TEXT PRIMARY KEY,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
