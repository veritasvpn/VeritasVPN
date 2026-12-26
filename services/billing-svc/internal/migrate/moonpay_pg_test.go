package migrate

import (
	"context"
	"fmt"
	"io/fs"
	"os"
	"sort"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
)

// Postgres dry run of the full migration chain 001 -> 012. It runs only
// against a disposable Postgres (SECURITY_TEST_DATABASE_URL, set by CI's
// postgres service container, or a local throwaway server). Each chain runs
// in its own schema, which is dropped afterwards.

type chainDB struct {
	t     *testing.T
	ctx   context.Context
	admin *pgxpool.Pool
}

func newChainDB(t *testing.T) *chainDB {
	t.Helper()
	dsn := os.Getenv("SECURITY_TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("requires disposable SECURITY_TEST_DATABASE_URL")
	}
	ctx := context.Background()
	admin, err := pgxpool.New(ctx, dsn)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(admin.Close)
	return &chainDB{t: t, ctx: ctx, admin: admin}
}

// schema creates an empty schema and returns a pool whose search_path is
// that schema, so the migrations' unqualified names land there.
func (c *chainDB) schema(name string) *pgxpool.Pool {
	c.t.Helper()
	schema := fmt.Sprintf("migrate_%s_%d", name, time.Now().UnixNano())
	if _, err := c.admin.Exec(c.ctx, "CREATE SCHEMA "+schema); err != nil {
		c.t.Fatal(err)
	}
	c.t.Cleanup(func() { _, _ = c.admin.Exec(c.ctx, "DROP SCHEMA "+schema+" CASCADE") })
	cfg, err := pgxpool.ParseConfig(os.Getenv("SECURITY_TEST_DATABASE_URL"))
	if err != nil {
		c.t.Fatal(err)
	}
	cfg.ConnConfig.RuntimeParams["search_path"] = schema
	pool, err := pgxpool.NewWithConfig(c.ctx, cfg)
	if err != nil {
		c.t.Fatal(err)
	}
	c.t.Cleanup(pool.Close)
	return pool
}

func migrationNames(t *testing.T, through string) []string {
	t.Helper()
	names, err := fs.Glob(files, "*.sql")
	if err != nil {
		t.Fatal(err)
	}
	sort.Strings(names)
	var out []string
	for _, n := range names {
		if n <= through {
			out = append(out, n)
		}
	}
	return out
}

// apply runs the named embedded migrations in order, like migrate.Up.
func apply(t *testing.T, pool *pgxpool.Pool, names []string) {
	t.Helper()
	for _, n := range names {
		body, err := files.ReadFile(n)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := pool.Exec(context.Background(), string(body)); err != nil {
			t.Fatalf("apply %s: %v", n, err)
		}
	}
}

func (c *chainDB) constraintDef(pool *pgxpool.Pool, table, name string) string {
	c.t.Helper()
	var def string
	err := pool.QueryRow(c.ctx, `SELECT pg_get_constraintdef(oid) FROM pg_constraint
		WHERE conrelid = $1::regclass AND conname = $2`, table, name).Scan(&def)
	if err != nil {
		c.t.Fatalf("constraint %s: %v", name, err)
	}
	return def
}

func quotedList(def string) []string {
	var out []string
	for _, part := range strings.Split(def, "'") {
		out = append(out, part)
	}
	// odd indexes are the quoted literals
	var vals []string
	for i := 1; i < len(out); i += 2 {
		vals = append(vals, out[i])
	}
	sort.Strings(vals)
	return vals
}

func equalStrings(a, b []string) bool {
	if len(a) != len(b) {
		return false
	}
	for i := range a {
		if a[i] != b[i] {
			return false
		}
	}
	return true
}

func TestPostgresMigrationChain001To012(t *testing.T) {
	c := newChainDB(t)
	all := migrationNames(t, "012_moonpay.sql")
	if len(all) != 12 || all[0] != "001_initial.sql" || all[len(all)-1] != "012_moonpay.sql" {
		t.Fatalf("unexpected migration chain: %v", all)
	}

	// Fresh database: the whole chain, as on a new install.
	fresh := c.schema("fresh")
	if err := Up(c.ctx, fresh); err != nil {
		t.Fatalf("fresh 001 -> 012: %v", err)
	}

	// Upgrade path: a database at 011 with existing Bitcoin and Google Play
	// rows, then 012, as on the Dell.
	up := c.schema("upgrade")
	apply(t, up, migrationNames(t, "011_site_counters_waitlist.sql"))
	if got, want := quotedList(c.constraintDef(up, "subscriptions", "subscriptions_payment_method_check")),
		[]string{"btcpay", "google_play", "none", "stripe"}; !equalStrings(got, want) {
		t.Fatalf("before 012 payment_method allows %v, want %v", got, want)
	}

	type seed struct{ account, method, provider string }
	seeds := []seed{{"btc-acct", "btcpay", "btcpay"}, {"play-acct", "google_play", "google_play"}, {"free-acct", "none", "stripe"}}
	for i, s := range seeds {
		var id string
		if err := up.QueryRow(c.ctx, `INSERT INTO subscriptions (account_id, tier, status, payment_method, current_period_end)
			VALUES ($1, 'premium', 'active', $2, NOW() + INTERVAL '30 days') RETURNING id`, s.account, s.method).Scan(&id); err != nil {
			t.Fatal(err)
		}
		if _, err := up.Exec(c.ctx, `INSERT INTO payment_records (subscription_id, account_id, amount, status, provider_transaction_id, provider)
			VALUES ($1, $2, 300, 'completed', $3, $4)`, id, s.account, fmt.Sprintf("seed-txn-%d", i), s.provider); err != nil {
			t.Fatal(err)
		}
	}
	before := snapshotRows(t, c, up)

	body, err := files.ReadFile("012_moonpay.sql")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := up.Exec(c.ctx, string(body)); err != nil {
		t.Fatalf("apply 012 on an 011 database: %v", err)
	}
	if after := snapshotRows(t, c, up); after != before {
		t.Errorf("012 changed existing rows:\nbefore %s\nafter  %s", before, after)
	}

	checkM2Schema(t, c, "upgrade", up)
	// A fresh database runs the whole chain, including 013, which widens the
	// provider checks with 'voucher' and 'referral'.
	checkM2SchemaWith(t, c, "fresh", fresh,
		[]string{"btcpay", "google_play", "moonpay", "none", "stripe", "voucher"},
		[]string{"btcpay", "google_play", "moonpay", "referral", "stripe", "voucher"})

	// Existing rows got the column defaults.
	var defaultsOK bool
	if err := up.QueryRow(c.ctx, `SELECT bool_and(order_ref = '' AND asset = '' AND chain = '' AND expected_minor = 0
		AND received_minor = 0 AND provider_payment_id = '' AND provider_state = '' AND checkout_expires_at IS NULL
		AND credited_period_start IS NULL AND credited_period_end IS NULL AND needs_review = FALSE) FROM payment_records`).Scan(&defaultsOK); err != nil {
		t.Fatal(err)
	}
	if !defaultsOK {
		t.Error("existing payment rows did not get the M2 column defaults")
	}

	// MoonPay rows are accepted after 012.
	var moonID string
	if err := up.QueryRow(c.ctx, `INSERT INTO subscriptions (account_id, tier, status, payment_method, current_period_end)
		VALUES ('moon-acct', 'premium', 'active', 'moonpay', NOW() + INTERVAL '30 days') RETURNING id`).Scan(&moonID); err != nil {
		t.Fatalf("moonpay subscription rejected: %v", err)
	}
	if _, err := up.Exec(c.ctx, `INSERT INTO payment_records (subscription_id, account_id, amount, status, provider_transaction_id, provider, order_ref, asset, chain, expected_minor, needs_review)
		VALUES ($1, 'moon-acct', 300, 'pending', 'moon-txn-1', 'moonpay', 'ord-1', 'USDC', 'solana', 300, TRUE)`, moonID); err != nil {
		t.Fatalf("moonpay payment rejected: %v", err)
	}
	// Unknown values are still rejected.
	if _, err := up.Exec(c.ctx, `INSERT INTO subscriptions (account_id, payment_method, current_period_end) VALUES ('bad-acct', 'paypal', NOW())`); err == nil {
		t.Error("payment_method 'paypal' was accepted")
	}
	if _, err := up.Exec(c.ctx, `INSERT INTO payment_records (subscription_id, amount, provider_transaction_id, provider) VALUES ($1, 1, 'bad-txn', 'paypal')`, moonID); err == nil {
		t.Error("provider 'paypal' was accepted")
	}
	// order_ref is unique when set, and many rows may keep the '' default.
	if _, err := up.Exec(c.ctx, `INSERT INTO payment_records (subscription_id, amount, provider_transaction_id, provider, order_ref) VALUES ($1, 1, 'moon-txn-2', 'moonpay', 'ord-1')`, moonID); err == nil {
		t.Error("duplicate order_ref 'ord-1' was accepted")
	}
	if _, err := up.Exec(c.ctx, `INSERT INTO payment_records (subscription_id, amount, provider_transaction_id, provider) VALUES ($1, 1, 'moon-txn-3', 'moonpay'), ($1, 1, 'moon-txn-4', 'moonpay')`, moonID); err != nil {
		t.Errorf("two rows with empty order_ref rejected: %v", err)
	}

	withMoon := snapshotRows(t, c, up)

	// Restarts: billing-svc re-runs every migration on each start. With
	// MoonPay rows present, the older migrations must not narrow the
	// constraints back, and nothing may change.
	for restart := 1; restart <= 2; restart++ {
		if err := Up(c.ctx, up); err != nil {
			t.Fatalf("restart %d with moonpay rows: %v", restart, err)
		}
		if err := Up(c.ctx, fresh); err != nil {
			t.Fatalf("restart %d on fresh schema: %v", restart, err)
		}
		checkM2SchemaWith(t, c, "upgrade after restart", up,
			[]string{"btcpay", "google_play", "moonpay", "none", "stripe", "voucher"},
			[]string{"btcpay", "google_play", "moonpay", "referral", "stripe", "voucher"})
		checkM2SchemaWith(t, c, "fresh after restart", fresh,
			[]string{"btcpay", "google_play", "moonpay", "none", "stripe", "voucher"},
			[]string{"btcpay", "google_play", "moonpay", "referral", "stripe", "voucher"})
	}
	if after := snapshotRows(t, c, up); after != withMoon {
		t.Errorf("restarts changed rows:\nbefore %s\nafter  %s", withMoon, after)
	}
}

func snapshotRows(t *testing.T, c *chainDB, pool *pgxpool.Pool) string {
	t.Helper()
	var subs, pays string
	if err := pool.QueryRow(c.ctx, `SELECT COALESCE(string_agg(account_id || ':' || payment_method || ':' || status || ':' || tier, ',' ORDER BY account_id), '') FROM subscriptions`).Scan(&subs); err != nil {
		t.Fatal(err)
	}
	if err := pool.QueryRow(c.ctx, `SELECT COALESCE(string_agg(provider_transaction_id || ':' || provider || ':' || status || ':' || amount, ',' ORDER BY provider_transaction_id), '') FROM payment_records`).Scan(&pays); err != nil {
		t.Fatal(err)
	}
	return subs + " | " + pays
}

func checkM2Schema(t *testing.T, c *chainDB, label string, pool *pgxpool.Pool) {
	checkM2SchemaWith(t, c, label, pool,
		[]string{"btcpay", "google_play", "moonpay", "none", "stripe"},
		[]string{"btcpay", "google_play", "moonpay", "stripe"})
}

func checkM2SchemaWith(t *testing.T, c *chainDB, label string, pool *pgxpool.Pool, wantMethods, wantProviders []string) {
	t.Helper()
	if got, want := quotedList(c.constraintDef(pool, "subscriptions", "subscriptions_payment_method_check")),
		wantMethods; !equalStrings(got, want) {
		t.Errorf("%s: subscriptions_payment_method_check allows %v, want %v", label, got, want)
	}
	if got, want := quotedList(c.constraintDef(pool, "payment_records", "payment_records_provider_check")),
		wantProviders; !equalStrings(got, want) {
		t.Errorf("%s: payment_records_provider_check allows %v, want %v", label, got, want)
	}

	cols := map[string][3]string{
		"order_ref":             {"text", "NO", "''::text"},
		"asset":                 {"text", "NO", "''::text"},
		"chain":                 {"text", "NO", "''::text"},
		"expected_minor":        {"bigint", "NO", "0"},
		"received_minor":        {"bigint", "NO", "0"},
		"provider_payment_id":   {"text", "NO", "''::text"},
		"provider_state":        {"text", "NO", "''::text"},
		"checkout_expires_at":   {"timestamp with time zone", "YES", ""},
		"credited_period_start": {"timestamp with time zone", "YES", ""},
		"credited_period_end":   {"timestamp with time zone", "YES", ""},
		"needs_review":          {"boolean", "NO", "false"},
	}
	for col, want := range cols {
		var typ, nullable, def string
		err := pool.QueryRow(c.ctx, `SELECT data_type, is_nullable, COALESCE(column_default, '') FROM information_schema.columns
			WHERE table_schema = current_schema() AND table_name = 'payment_records' AND column_name = $1`, col).Scan(&typ, &nullable, &def)
		if err != nil {
			t.Errorf("%s: column payment_records.%s: %v", label, col, err)
			continue
		}
		if typ != want[0] || nullable != want[1] || def != want[2] {
			t.Errorf("%s: payment_records.%s = (%s, nullable %s, default %q), want (%s, nullable %s, default %q)",
				label, col, typ, nullable, def, want[0], want[1], want[2])
		}
	}

	idx := map[string][]string{
		"idx_payment_records_order_ref":    {"CREATE UNIQUE INDEX", "(order_ref)", "WHERE (order_ref <> ''::text)"},
		"idx_payment_records_needs_review": {"CREATE INDEX", "(needs_review)", "WHERE needs_review"},
	}
	for name, parts := range idx {
		var def string
		err := pool.QueryRow(c.ctx, `SELECT indexdef FROM pg_indexes WHERE schemaname = current_schema() AND tablename = 'payment_records' AND indexname = $1`, name).Scan(&def)
		if err != nil {
			t.Errorf("%s: index %s: %v", label, name, err)
			continue
		}
		for _, p := range parts {
			if !strings.Contains(def, p) {
				t.Errorf("%s: index %s = %q, missing %q", label, name, def, p)
			}
		}
	}
}
