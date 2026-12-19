package repository

import (
	"context"
	"fmt"
	"os"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
)

// TestIncrementSiteCounterUpsert runs only against a disposable database
// (SECURITY_TEST_DATABASE_URL), like the other repository tests.
func TestIncrementSiteCounterUpsert(t *testing.T) {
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
	schema := fmt.Sprintf("site_counter_test_%d", time.Now().UnixNano())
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
	if _, err = pool.Exec(ctx, `CREATE TABLE site_counters (name TEXT NOT NULL, day DATE NOT NULL, count BIGINT NOT NULL DEFAULT 0, PRIMARY KEY (name, day))`); err != nil {
		t.Fatal(err)
	}
	repo := NewPostgres(pool)
	for i := 0; i < 3; i++ {
		if err := repo.IncrementSiteCounter(ctx, "run:ip"); err != nil {
			t.Fatal(err)
		}
	}
	if err := repo.IncrementSiteCounter(ctx, "ref:cafe-wifi"); err != nil {
		t.Fatal(err)
	}
	var count int64
	var day time.Time
	if err := pool.QueryRow(ctx, `SELECT count, day FROM site_counters WHERE name = 'run:ip'`).Scan(&count, &day); err != nil {
		t.Fatal(err)
	}
	if count != 3 {
		t.Errorf("run:ip count = %d, want 3", count)
	}
	var utcToday time.Time
	if err := pool.QueryRow(ctx, `SELECT (NOW() AT TIME ZONE 'UTC')::date`).Scan(&utcToday); err != nil {
		t.Fatal(err)
	}
	if !day.Equal(utcToday) {
		t.Errorf("day = %s, want UTC today %s", day, utcToday)
	}
	var rows int
	if err := pool.QueryRow(ctx, `SELECT COUNT(*) FROM site_counters`).Scan(&rows); err != nil {
		t.Fatal(err)
	}
	if rows != 2 {
		t.Errorf("rows = %d, want 2", rows)
	}
}
