package repository

import (
	"context"
	"fmt"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
)

// Deleting an account also removes its stablecoin waitlist row (plan B1).
func TestDeleteAccountRemovesWaitlistRow(t *testing.T) {
	dsn := os.Getenv("SECURITY_TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("requires disposable SECURITY_TEST_DATABASE_URL")
	}
	ctx := context.Background()
	admin, err := pgxpool.New(ctx, dsn)
	if err != nil {
		t.Fatal(err)
	}
	defer admin.Close()
	schema := fmt.Sprintf("waitlist_delete_test_%d", time.Now().UnixNano())
	if _, err = admin.Exec(ctx, "CREATE SCHEMA "+schema); err != nil {
		t.Fatal(err)
	}
	defer admin.Exec(ctx, "DROP SCHEMA "+schema+" CASCADE")
	cfg, err := pgxpool.ParseConfig(dsn)
	if err != nil {
		t.Fatal(err)
	}
	cfg.ConnConfig.RuntimeParams["search_path"] = schema
	pool, err := pgxpool.NewWithConfig(ctx, cfg)
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()
	for _, ddl := range []string{
		`CREATE TABLE accounts (id TEXT PRIMARY KEY)`,
		`CREATE TABLE payment_records (account_id TEXT)`,
		`CREATE TABLE subscriptions (account_id TEXT)`,
		`CREATE TABLE peers (account_id TEXT)`,
		`CREATE TABLE refresh_tokens (account_id TEXT)`,
		`CREATE TABLE crypto_waitlist (account_id TEXT PRIMARY KEY, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`,
		`INSERT INTO accounts (id) VALUES ('acct-1'), ('acct-2')`,
		`INSERT INTO crypto_waitlist (account_id) VALUES ('acct-1'), ('acct-2')`,
	} {
		if _, err := pool.Exec(ctx, ddl); err != nil {
			t.Fatalf("%s: %v", strings.Split(ddl, " (")[0], err)
		}
	}
	if err := NewPostgres(pool).DeleteAccount(ctx, "acct-1"); err != nil {
		t.Fatal(err)
	}
	var left int
	if err := pool.QueryRow(ctx, `SELECT COUNT(*) FROM crypto_waitlist WHERE account_id = 'acct-1'`).Scan(&left); err != nil {
		t.Fatal(err)
	}
	if left != 0 {
		t.Errorf("deleted account still on the waitlist")
	}
	if err := pool.QueryRow(ctx, `SELECT COUNT(*) FROM crypto_waitlist WHERE account_id = 'acct-2'`).Scan(&left); err != nil {
		t.Fatal(err)
	}
	if left != 1 {
		t.Errorf("other account's waitlist row was removed")
	}
}
