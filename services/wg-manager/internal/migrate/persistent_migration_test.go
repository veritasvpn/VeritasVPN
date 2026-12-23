package migrate

import (
	"context"
	"os"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"
)

func TestPersistentPeerMigrationIsIdempotentAndDefaultsFalse(t *testing.T) {
	body, err := files.ReadFile("011_peer_persistent.sql")
	if err != nil {
		t.Fatal(err)
	}
	sql := string(body)
	if !strings.Contains(sql, "ADD COLUMN IF NOT EXISTS is_persistent BOOLEAN NOT NULL DEFAULT false") {
		t.Fatal("migration must add is_persistent idempotently, NOT NULL, defaulting to false")
	}
	if strings.Contains(sql, "device_platform =") || strings.Contains(strings.ToUpper(sql), "UPDATE PEERS") {
		t.Fatal("migration must not infer persistence from client metadata or rewrite existing peers")
	}
	dockerCopy, err := os.ReadFile("../../migrations/011_peer_persistent.sql")
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(dockerCopy), "ADD COLUMN IF NOT EXISTS is_persistent BOOLEAN NOT NULL DEFAULT false") {
		t.Fatal("docker-init migration copy must match the runtime migration")
	}
}

// TestPersistentPeerMigrationOnPostgres applies every embedded migration to a
// disposable database, twice, and checks the new column. Set
// WG_TEST_DATABASE_URL to run it (CI provides a disposable Postgres).
func TestPersistentPeerMigrationOnPostgres(t *testing.T) {
	dsn := os.Getenv("WG_TEST_DATABASE_URL")
	if dsn == "" {
		dsn = os.Getenv("DATABASE_URL")
	}
	if dsn == "" {
		t.Skip("requires disposable WG_TEST_DATABASE_URL or DATABASE_URL")
	}
	ctx := context.Background()
	pool, err := pgxpool.New(ctx, dsn)
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()

	// Start from the pre-011 shape: drop the column if a previous run added it.
	if err := Up(ctx, pool); err != nil {
		t.Fatalf("baseline migrate: %v", err)
	}
	if _, err := pool.Exec(ctx, "ALTER TABLE peers DROP COLUMN IF EXISTS is_persistent"); err != nil {
		t.Fatal(err)
	}
	if _, err := pool.Exec(ctx, "DELETE FROM peers WHERE account_id = 'acct-migrate-persistent'"); err != nil {
		t.Fatal(err)
	}
	var serverID string
	if err := pool.QueryRow(ctx, "INSERT INTO servers (hostname, region, city, country, public_ip, public_key, wg_subnet) VALUES ('migrate-persistent.test', 'test', 'test', 'XX', '192.0.2.10', 'migrate-persistent-key', '10.77.0.0/24') ON CONFLICT (hostname) DO UPDATE SET region = 'test' RETURNING id").Scan(&serverID); err != nil {
		t.Fatal(err)
	}
	// A peer that existed before the migration must come out not persistent.
	if _, err := pool.Exec(ctx, "INSERT INTO peers (account_id, server_id, device_id, pubkey, assigned_ip, status, device_platform) VALUES ('acct-migrate-persistent', $1, 'pre-011', 'pk-pre-011', '10.77.0.2', 'active', 'Router')", serverID); err != nil {
		t.Fatal(err)
	}

	for i := 0; i < 2; i++ {
		if err := Up(ctx, pool); err != nil {
			t.Fatalf("migrate pass %d: %v", i+1, err)
		}
	}

	var dataType, nullable, def string
	if err := pool.QueryRow(ctx, "SELECT data_type, is_nullable, column_default FROM information_schema.columns WHERE table_name = 'peers' AND column_name = 'is_persistent'").Scan(&dataType, &nullable, &def); err != nil {
		t.Fatalf("is_persistent column missing: %v", err)
	}
	if dataType != "boolean" || nullable != "NO" || def != "false" {
		t.Fatalf("unexpected column: type=%s nullable=%s default=%s", dataType, nullable, def)
	}
	var persistent bool
	if err := pool.QueryRow(ctx, "SELECT is_persistent FROM peers WHERE account_id = 'acct-migrate-persistent' AND device_id = 'pre-011'").Scan(&persistent); err != nil {
		t.Fatal(err)
	}
	if persistent {
		t.Fatal("existing peers, even those labelled Router, must default to not persistent")
	}
	if _, err := pool.Exec(ctx, "UPDATE peers SET is_persistent = true WHERE account_id = 'acct-migrate-persistent'"); err != nil {
		t.Fatal(err)
	}
	if err := Up(ctx, pool); err != nil {
		t.Fatalf("migrate after data: %v", err)
	}
	if err := pool.QueryRow(ctx, "SELECT is_persistent FROM peers WHERE account_id = 'acct-migrate-persistent'").Scan(&persistent); err != nil {
		t.Fatal(err)
	}
	if !persistent {
		t.Fatal("re-running migrations must not reset a stored persistent flag")
	}
	_, _ = pool.Exec(ctx, "DELETE FROM peers WHERE account_id = 'acct-migrate-persistent'")
}
