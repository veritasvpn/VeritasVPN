package repository

import (
	"context"
	"fmt"
	"os"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
)

// Runs only against CI's disposable Postgres (SECURITY_TEST_DATABASE_URL).
func TestWaitlistJoinLeavePurge(t *testing.T) {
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
	schema := fmt.Sprintf("waitlist_test_%d", time.Now().UnixNano())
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
	if _, err = pool.Exec(ctx, `CREATE TABLE crypto_waitlist (account_id TEXT PRIMARY KEY, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`); err != nil {
		t.Fatal(err)
	}
	repo := NewPostgres(pool)

	if joined, err := repo.WaitlistStatus(ctx, "acct-1"); err != nil || joined != nil {
		t.Fatalf("before join: %v %v", joined, err)
	}
	if err := repo.WaitlistJoin(ctx, "acct-1"); err != nil {
		t.Fatal(err)
	}
	first, err := repo.WaitlistStatus(ctx, "acct-1")
	if err != nil || first == nil {
		t.Fatalf("after join: %v %v", first, err)
	}
	if err := repo.WaitlistJoin(ctx, "acct-1"); err != nil {
		t.Fatal(err)
	}
	again, _ := repo.WaitlistStatus(ctx, "acct-1")
	if again == nil || !again.Equal(*first) {
		t.Errorf("second join changed the join time")
	}
	var rows int
	pool.QueryRow(ctx, `SELECT COUNT(*) FROM crypto_waitlist`).Scan(&rows)
	if rows != 1 {
		t.Errorf("rows after joining twice = %d, want 1", rows)
	}
	if err := repo.WaitlistLeave(ctx, "acct-1"); err != nil {
		t.Fatal(err)
	}
	if err := repo.WaitlistLeave(ctx, "acct-1"); err != nil {
		t.Fatalf("leaving twice: %v", err)
	}
	if joined, _ := repo.WaitlistStatus(ctx, "acct-1"); joined != nil {
		t.Error("still joined after leave")
	}
	for _, id := range []string{"a", "b", "c"} {
		if err := repo.WaitlistJoin(ctx, id); err != nil {
			t.Fatal(err)
		}
	}
	n, err := repo.PurgeWaitlist(ctx)
	if err != nil || n != 3 {
		t.Fatalf("purge = %d, %v; want 3", n, err)
	}
}
