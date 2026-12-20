# migrate

## Useful information (humans)

Applies idempotent SQL patches when `billing-svc` starts. Every file here
(`001_initial.sql` through `012_moonpay.sql`) runs on every start, in name
order. Initial schema on a fresh database also comes from Docker init
(`migrations/001_initial.sql`).

| Version | Adds |
| --- | --- |
| 001–010 | Initial schema, Bitcoin billing, plan columns, payment history, Google Play Billing |
| 011 | M1: `site_counters` and `crypto_waitlist` (additive, two new tables) |
| 012 | M2: MoonPay / stablecoin provider and payment columns (additive) |

### 012_moonpay.sql (M2)

- Widens `subscriptions_payment_method_check` to `stripe`, `btcpay`,
  `google_play`, `moonpay`, `none`, and `payment_records_provider_check` to
  `stripe`, `btcpay`, `google_play`, `moonpay`. A constraint is replaced only
  when it does not already allow `moonpay`.
- Adds to `payment_records`: `order_ref`, `asset`, `chain`, `expected_minor`,
  `received_minor`, `provider_payment_id`, `provider_state`,
  `checkout_expires_at`, `credited_period_start`, `credited_period_end`,
  `needs_review`.
- Adds unique partial index `idx_payment_records_order_ref` (non-empty
  `order_ref`) and partial index `idx_payment_records_needs_review`.
- No rows updated, no column dropped, no constraint narrowed.
- Because every file re-runs on each start, 002, 003, 004 and 008 (which run
  before 012 and carry older, narrower lists) now leave
  `subscriptions_payment_method_check` and `payment_records_provider_check`
  unchanged once the constraint already allows `moonpay`. Without that, a
  restart would try to narrow the constraint back and fail as soon as a row
  uses `moonpay`. Before 012 has run, those files behave exactly as before.
- Before it runs in production: JPG takes or confirms a fresh database
  backup.
- Rollback: none needed. Old code ignores the new columns and the wider
  CHECKs. Never drop.

### Tests

`migrations_test.go` checks that the canonical and embedded copies match,
that migrations are idempotent and additive, and the content of 011, 012 and
the MoonPay guards. `moonpay_pg_test.go` dry-runs the full chain 001 → 012
against a disposable Postgres when `SECURITY_TEST_DATABASE_URL` is set (CI's
`postgres` service container): fresh install, upgrade from 011 with existing
Bitcoin and Google Play rows, restarts with MoonPay rows, constraints,
columns, indexes and unchanged existing rows.

## Useful information (AI)

- Embeds `*.sql` next to `migrate.go` via `//go:embed`.
- Only put idempotent migrations here (IF NOT EXISTS / DROP IF EXISTS).
- Keep canonical copies under `services/billing-svc/migrations/` and copy forward when adding versions.
- Never let an older migration narrow a CHECK constraint that a newer one widened.
