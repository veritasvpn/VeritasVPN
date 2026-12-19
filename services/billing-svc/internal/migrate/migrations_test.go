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
