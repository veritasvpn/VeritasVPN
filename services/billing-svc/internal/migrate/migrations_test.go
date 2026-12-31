package migrate

import (
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
)

// The canonical copies under migrations/ must match the embedded copies the
// migrator runs, byte for byte.
func TestCanonicalMigrationsMatchEmbedded(t *testing.T) {
	embedded, err := fs.Glob(files, "*.sql")
	if err != nil {
		t.Fatal(err)
	}
	canonical, err := filepath.Glob(filepath.Join("..", "..", "migrations", "*.sql"))
	if err != nil {
		t.Fatal(err)
	}
	if len(embedded) != len(canonical) {
		t.Fatalf("embedded %d files, canonical %d files", len(embedded), len(canonical))
	}
	for _, name := range embedded {
		got, err := files.ReadFile(name)
		if err != nil {
			t.Fatal(err)
		}
		want, err := os.ReadFile(filepath.Join("..", "..", "migrations", name))
		if err != nil {
			t.Fatalf("canonical copy of %s: %v", name, err)
		}
		if string(got) != string(want) {
			t.Errorf("%s differs between internal/migrate and migrations", name)
		}
	}
}

var (
	createStmt  = regexp.MustCompile(`(?i)\b(CREATE\s+(UNIQUE\s+)?(TABLE|INDEX)|ADD\s+COLUMN)\b`)
	idempotent  = regexp.MustCompile(`(?i)\b(CREATE\s+(UNIQUE\s+)?(TABLE|INDEX)\s+IF\s+NOT\s+EXISTS|ADD\s+COLUMN\s+IF\s+NOT\s+EXISTS)\b`)
	destructive = regexp.MustCompile(`(?i)\b(DROP\s+(TABLE|COLUMN|INDEX|SCHEMA|DATABASE)|TRUNCATE|DELETE\s+FROM)\b`)
)

// The migrator re-runs every file on every start, so each create/add must be
// IF NOT EXISTS, and no migration may drop or delete data.
func TestMigrationsAreIdempotentAndAdditive(t *testing.T) {
	names, err := fs.Glob(files, "*.sql")
	if err != nil {
		t.Fatal(err)
	}
	for _, name := range names {
		body, err := files.ReadFile(name)
		if err != nil {
			t.Fatal(err)
		}
		var sql strings.Builder
		for _, line := range strings.Split(string(body), "\n") {
			if i := strings.Index(line, "--"); i >= 0 {
				line = line[:i]
			}
			sql.WriteString(line)
			sql.WriteByte('\n')
		}
		text := sql.String()
		if got, want := len(idempotent.FindAllString(text, -1)), len(createStmt.FindAllString(text, -1)); got != want {
			t.Errorf("%s: %d CREATE/ADD statements but %d use IF NOT EXISTS", name, want, got)
		}
		if m := destructive.FindString(text); m != "" {
			t.Errorf("%s: destructive statement %q", name, m)
		}
	}
}

// M1: exactly the two tables from the plan, with no personal-data columns.
func TestSiteCountersWaitlistMigration(t *testing.T) {
	body, err := files.ReadFile("011_site_counters_waitlist.sql")
	if err != nil {
		t.Fatal(err)
	}
	norm := strings.Join(strings.Fields(stripComments(string(body))), " ")
	for _, want := range []string{
		"CREATE TABLE IF NOT EXISTS site_counters ( name TEXT NOT NULL, day DATE NOT NULL, count BIGINT NOT NULL DEFAULT 0, PRIMARY KEY (name, day) );",
		"CREATE TABLE IF NOT EXISTS crypto_waitlist ( account_id TEXT PRIMARY KEY, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW() );",
	} {
		if !strings.Contains(norm, want) {
			t.Errorf("011 missing: %s", want)
		}
	}
	if n := strings.Count(strings.ToUpper(norm), "CREATE TABLE"); n != 2 {
		t.Errorf("011 creates %d tables, want 2", n)
	}
	for _, bad := range []string{"email", "ip_", " ip ", "url", "user_agent", "address"} {
		if strings.Contains(strings.ToLower(norm), bad) {
			t.Errorf("011 contains personal-data column hint %q", bad)
		}
	}
}

func stripComments(s string) string {
	var b strings.Builder
	for _, line := range strings.Split(s, "\n") {
		if i := strings.Index(line, "--"); i >= 0 {
			line = line[:i]
		}
		b.WriteString(line)
		b.WriteByte('\n')
	}
	return b.String()
}

// M2: the MoonPay migration widens exactly the two provider constraints to
// the lists in plan B6, adds exactly the eleven columns, and creates the two
// indexes, all idempotently. Nothing is updated, deleted or dropped except
// the two constraints it replaces with wider ones.
func TestMoonPayMigration(t *testing.T) {
	body, err := files.ReadFile("012_moonpay.sql")
	if err != nil {
		t.Fatal(err)
	}
	norm := strings.Join(strings.Fields(stripComments(string(body))), " ")
	for _, want := range []string{
		"conname = 'subscriptions_payment_method_check'",
		"ALTER TABLE subscriptions ADD CONSTRAINT subscriptions_payment_method_check CHECK (payment_method IN ('stripe', 'btcpay', 'google_play', 'moonpay', 'none'));",
		"conname = 'payment_records_provider_check'",
		"ALTER TABLE payment_records ADD CONSTRAINT payment_records_provider_check CHECK (provider IN ('stripe', 'btcpay', 'google_play', 'moonpay'));",
		"ALTER TABLE payment_records ADD COLUMN IF NOT EXISTS order_ref TEXT NOT NULL DEFAULT '';",
		"ALTER TABLE payment_records ADD COLUMN IF NOT EXISTS asset TEXT NOT NULL DEFAULT '';",
		"ALTER TABLE payment_records ADD COLUMN IF NOT EXISTS chain TEXT NOT NULL DEFAULT '';",
		"ALTER TABLE payment_records ADD COLUMN IF NOT EXISTS expected_minor BIGINT NOT NULL DEFAULT 0;",
		"ALTER TABLE payment_records ADD COLUMN IF NOT EXISTS received_minor BIGINT NOT NULL DEFAULT 0;",
		"ALTER TABLE payment_records ADD COLUMN IF NOT EXISTS provider_payment_id TEXT NOT NULL DEFAULT '';",
		"ALTER TABLE payment_records ADD COLUMN IF NOT EXISTS provider_state TEXT NOT NULL DEFAULT '';",
		"ALTER TABLE payment_records ADD COLUMN IF NOT EXISTS checkout_expires_at TIMESTAMPTZ;",
		"ALTER TABLE payment_records ADD COLUMN IF NOT EXISTS credited_period_start TIMESTAMPTZ;",
		"ALTER TABLE payment_records ADD COLUMN IF NOT EXISTS credited_period_end TIMESTAMPTZ;",
		"ALTER TABLE payment_records ADD COLUMN IF NOT EXISTS needs_review BOOLEAN NOT NULL DEFAULT FALSE;",
		"CREATE UNIQUE INDEX IF NOT EXISTS idx_payment_records_order_ref ON payment_records(order_ref) WHERE order_ref <> '';",
		"CREATE INDEX IF NOT EXISTS idx_payment_records_needs_review ON payment_records(needs_review) WHERE needs_review;",
	} {
		if !strings.Contains(norm, want) {
			t.Errorf("012 missing: %s", want)
		}
	}
	if n := strings.Count(strings.ToUpper(norm), "ADD COLUMN"); n != 11 {
		t.Errorf("012 adds %d columns, want 11", n)
	}
	if n := strings.Count(strings.ToUpper(norm), "DROP CONSTRAINT"); n != 2 {
		t.Errorf("012 drops %d constraints, want 2 (the two it widens)", n)
	}
	upper := strings.ToUpper(norm)
	for _, bad := range []string{"UPDATE ", "DELETE ", "TRUNCATE", "DROP TABLE", "DROP COLUMN", "DROP INDEX", "ALTER COLUMN", "BTCPAY_XMR"} {
		if strings.Contains(upper, bad) {
			t.Errorf("012 contains %q", bad)
		}
	}
}

// Every migration re-runs on each billing-svc start, in name order. The
// older files that set subscriptions_payment_method_check or
// payment_records_provider_check must leave the constraint alone once 012
// has widened it to include 'moonpay'; otherwise a restart would narrow it
// back and fail as soon as a row uses 'moonpay'.
func TestOlderMigrationsKeepMoonPayConstraints(t *testing.T) {
	for _, tc := range []struct{ file, constraint string }{
		{"002_bitcoin_billing.sql", "subscriptions_payment_method_check"},
		{"003_monero_payments.sql", "subscriptions_payment_method_check"},
		{"004_bitcoin_only.sql", "subscriptions_payment_method_check"},
		{"008_google_play.sql", "subscriptions_payment_method_check"},
		{"008_google_play.sql", "payment_records_provider_check"},
	} {
		body, err := files.ReadFile(tc.file)
		if err != nil {
			t.Fatal(err)
		}
		norm := strings.Join(strings.Fields(stripComments(string(body))), " ")
		guard := "IF NOT (def IS NOT NULL AND (position('moonpay' IN def) > 0)) THEN ALTER TABLE"
		if !strings.Contains(norm, "AND conname = '"+tc.constraint+"'") || !strings.Contains(norm, guard) {
			t.Errorf("%s does not keep %s once it allows 'moonpay'", tc.file, tc.constraint)
		}
	}
}

// Gift orders migration 014 is additive, idempotent, and stores no personal data.
func TestGiftOrdersMigration(t *testing.T) {
	body, err := files.ReadFile("014_gift_orders.sql")
	if err != nil {
		t.Fatal(err)
	}
	norm := strings.Join(strings.Fields(stripComments(string(body))), " ")
	for _, want := range []string{
		"CREATE TABLE IF NOT EXISTS gift_orders (",
		"CREATE INDEX IF NOT EXISTS idx_gift_orders_buyer ON gift_orders(buyer_account_id, created_at DESC);",
		"CREATE UNIQUE INDEX IF NOT EXISTS idx_gift_orders_order_ref ON gift_orders(order_ref) WHERE order_ref <> '';",
		"CREATE INDEX IF NOT EXISTS idx_gift_orders_needs_review ON gift_orders(needs_review) WHERE needs_review;",
	} {
		if !strings.Contains(norm, want) {
			t.Errorf("014 missing: %s", want)
		}
	}
	if n := strings.Count(strings.ToUpper(norm), "CREATE TABLE"); n != 1 {
		t.Errorf("014 creates %d tables, want 1", n)
	}
	for _, bad := range []string{"email", "ip_", " ip ", "recipient", "user_agent", "address"} {
		if strings.Contains(strings.ToLower(norm), bad) {
			t.Errorf("014 contains personal-data column hint %q", bad)
		}
	}
}
