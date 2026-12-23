package service

import (
	"context"
	"errors"
	"fmt"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/veritasvpn/lib/logging"
	"github.com/veritasvpn/services/wg-manager/internal/communicator"
	"github.com/veritasvpn/services/wg-manager/internal/entitlement"
	"github.com/veritasvpn/services/wg-manager/internal/hub"
	"github.com/veritasvpn/services/wg-manager/internal/migrate"
	"github.com/veritasvpn/services/wg-manager/internal/repository"
	"github.com/veritasvpn/services/wg-manager/internal/scheduler"
)

// persistentFixture wires a Service to a disposable Postgres and Redis. It
// stands in for veritas-agent: every ADD published on the SSE hub is
// acknowledged with MarkPeerActive, and every update is recorded.
type persistentFixture struct {
	t        *testing.T
	svc      *Service
	pool     *pgxpool.Pool
	pg       *repository.Postgres
	hub      *hub.Hub
	serverID string
	updates  chan hub.PeerUpdate
}

const persistentTestAccount = "acct-persistent-test"

func newPersistentFixture(t *testing.T) *persistentFixture {
	t.Helper()
	dsn := os.Getenv("WG_TEST_DATABASE_URL")
	if dsn == "" {
		dsn = os.Getenv("DATABASE_URL")
	}
	redisURL := os.Getenv("REDIS_URL")
	if dsn == "" || redisURL == "" {
		t.Skip("requires disposable DATABASE_URL and REDIS_URL")
	}
	ctx := context.Background()
	pool, err := pgxpool.New(ctx, dsn)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(pool.Close)
	if _, err := pool.Exec(ctx, "CREATE TABLE IF NOT EXISTS accounts (id TEXT PRIMARY KEY, subscription_tier TEXT NOT NULL DEFAULT 'free', account_status TEXT NOT NULL DEFAULT 'active')"); err != nil {
		t.Fatal(err)
	}
	if err := migrate.Up(ctx, pool); err != nil {
		t.Fatal(err)
	}
	log, err := logging.New("error")
	if err != nil {
		t.Fatal(err)
	}
	pg := repository.NewPostgres(pool)
	redisRepo, err := repository.NewRedis(redisURL)
	if err != nil {
		t.Fatal(err)
	}
	h := hub.New(log)
	comm := communicator.New(communicator.NewSSEAgentClient(h, log), log)
	svc := New(pg, redisRepo, scheduler.New(pg, log), comm, nil, "test", nil, log)

	var serverID string
	if err := pool.QueryRow(ctx, "INSERT INTO servers (hostname, region, city, country, public_ip, public_key, wg_subnet, status) VALUES ('persistent.test', 'test', 'test', 'XX', '192.0.2.20', 'persistent-server-key', '10.78.0.0/24', 'online') ON CONFLICT (hostname) DO UPDATE SET status = 'online' RETURNING id").Scan(&serverID); err != nil {
		t.Fatal(err)
	}
	if _, err := pool.Exec(ctx, "UPDATE servers SET status = 'offline' WHERE id <> $1", serverID); err != nil {
		t.Fatal(err)
	}
	if _, err := pool.Exec(ctx, "INSERT INTO accounts (id, subscription_tier) VALUES ($1, 'premium') ON CONFLICT (id) DO UPDATE SET subscription_tier = 'premium', account_status = 'active'", persistentTestAccount); err != nil {
		t.Fatal(err)
	}
	if _, err := pool.Exec(ctx, "DELETE FROM peers WHERE account_id = $1", persistentTestAccount); err != nil {
		t.Fatal(err)
	}

	f := &persistentFixture{t: t, svc: svc, pool: pool, pg: pg, hub: h, serverID: serverID, updates: make(chan hub.PeerUpdate, 64)}
	ch, unsub := h.Subscribe(serverID)
	done := make(chan struct{})
	go func() {
		defer close(done)
		for u := range ch {
			if u.Action == "ADD" {
				_ = pg.UpdatePeerStatusForServer(context.Background(), u.PeerID, serverID, "active")
			}
			f.updates <- u
		}
	}()
	t.Cleanup(func() {
		unsub()
		<-done
		_, _ = pool.Exec(context.Background(), "DELETE FROM peers WHERE account_id = $1", persistentTestAccount)
	})
	return f
}

func (f *persistentFixture) create(publicKey, deviceID string, persistent bool) (*PeerConfig, error) {
	f.t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	return f.svc.CreatePeer(ctx, persistentTestAccount, "premium", publicKey, deviceID, "", "", "", "", "", "", "", "", nil, persistent)
}

func (f *persistentFixture) mustCreate(publicKey, deviceID string, persistent bool) *PeerConfig {
	f.t.Helper()
	cfg, err := f.create(publicKey, deviceID, persistent)
	if err != nil {
		f.t.Fatalf("create peer %s persistent=%v: %v", publicKey, persistent, err)
	}
	return cfg
}

// nextAdd waits for the next ADD published to the agent.
func (f *persistentFixture) nextAdd() hub.PeerUpdate {
	f.t.Helper()
	deadline := time.After(3 * time.Second)
	for {
		select {
		case u := <-f.updates:
			if u.Action == "ADD" {
				return u
			}
		case <-deadline:
			f.t.Fatal("no ADD reached the agent")
		}
	}
}

func (f *persistentFixture) status(peerID string) string {
	f.t.Helper()
	var status string
	if err := f.pool.QueryRow(context.Background(), "SELECT status FROM peers WHERE id = $1", peerID).Scan(&status); err != nil {
		f.t.Fatal(err)
	}
	return status
}

func (f *persistentFixture) stored(peerID string) (pubkey, deviceID string, persistent bool) {
	f.t.Helper()
	if err := f.pool.QueryRow(context.Background(), "SELECT pubkey, device_id, is_persistent FROM peers WHERE id = $1", peerID).Scan(&pubkey, &deviceID, &persistent); err != nil {
		f.t.Fatal(err)
	}
	return
}

func (f *persistentFixture) liveCount() int {
	f.t.Helper()
	var n int
	if err := f.pool.QueryRow(context.Background(), "SELECT count(*) FROM peers WHERE account_id = $1 AND status <> 'removed'", persistentTestAccount).Scan(&n); err != nil {
		f.t.Fatal(err)
	}
	return n
}

func TestPersistentRouterPeerIsStoredAndSyncedToAgent(t *testing.T) {
	f := newPersistentFixture(t)
	cfg := f.mustCreate("router-key-1", "", true)
	if !cfg.IsPersistent {
		t.Fatal("create response config must report persistent")
	}
	_, deviceID, persistent := f.stored(cfg.PeerID)
	if !persistent {
		t.Fatal("router peer must be stored with is_persistent = true")
	}
	if !strings.HasPrefix(deviceID, "anon-") {
		t.Fatalf("router peer must get a server-generated device id, got %q", deviceID)
	}
	if add := f.nextAdd(); !add.Persistent || add.PeerID != cfg.PeerID {
		t.Fatalf("ADD to agent must carry persistent=true, got %+v", add)
	}

	app := f.mustCreate("app-key-1", "phone-1", false)
	if app.IsPersistent {
		t.Fatal("normal app peer must not be persistent")
	}
	if _, _, persistent := f.stored(app.PeerID); persistent {
		t.Fatal("normal app peer must be stored with is_persistent = false")
	}
	if add := f.nextAdd(); add.Persistent {
		t.Fatalf("ADD for an app peer must carry persistent=false, got %+v", add)
	}

	// Stream catch-up after an agent restart lists the stored flag.
	peers, err := f.svc.ListPeersForServer(context.Background(), f.serverID)
	if err != nil {
		t.Fatal(err)
	}
	seen := map[string]bool{}
	for _, p := range peers {
		seen[p.ID] = p.IsPersistent
	}
	if !seen[cfg.PeerID] || seen[app.PeerID] {
		t.Fatalf("server peer list must expose persistence, got %v", seen)
	}
}

func TestPersistentCreateNeverOverwritesExistingPeers(t *testing.T) {
	f := newPersistentFixture(t)
	first := f.mustCreate("router-key-a", "", true)
	// A second router created without device_id must be a new peer.
	second := f.mustCreate("router-key-b", "", true)
	if first.PeerID == second.PeerID {
		t.Fatal("second router create overwrote the first router peer")
	}
	// Even if the generator sends a device_id, including one that belongs to
	// an existing router or app, the persistent create must not replace it.
	app := f.mustCreate("app-key-a", "laptop-1", false)
	_, firstDevice, _ := f.stored(first.PeerID)
	third := f.mustCreate("router-key-c", firstDevice, true)
	fourth := f.mustCreate("router-key-d", "laptop-1", true)
	for _, id := range []string{third.PeerID, fourth.PeerID} {
		if id == first.PeerID || id == second.PeerID || id == app.PeerID {
			t.Fatal("persistent create replaced an existing peer")
		}
	}
	if key, _, _ := f.stored(first.PeerID); key != "router-key-a" {
		t.Fatalf("first router key changed to %q", key)
	}
	if key, _, _ := f.stored(app.PeerID); key != "app-key-a" {
		t.Fatalf("app peer key changed to %q", key)
	}
	if n := f.liveCount(); n != 5 {
		t.Fatalf("expected 5 live peers, got %d", n)
	}
}

func TestAppReconnectCannotReplacePersistentPeer(t *testing.T) {
	f := newPersistentFixture(t)
	router := f.mustCreate("router-key-r", "", true)
	_, routerDevice, _ := f.stored(router.PeerID)
	_, err := f.create("attacker-or-app-key", routerDevice, false)
	if !errors.Is(err, ErrPersistentPeer) {
		t.Fatalf("expected ErrPersistentPeer, got %v", err)
	}
	key, _, persistent := f.stored(router.PeerID)
	if key != "router-key-r" || !persistent || f.status(router.PeerID) == "removed" {
		t.Fatalf("router peer changed: key=%s persistent=%v status=%s", key, persistent, f.status(router.PeerID))
	}
}

func TestPersistentPeersCountTowardDeviceLimit(t *testing.T) {
	f := newPersistentFixture(t)
	for i := 0; i < 3; i++ {
		f.mustCreate(fmt.Sprintf("router-limit-%d", i), "", true)
	}
	f.mustCreate("app-limit-1", "phone-limit-1", false)
	f.mustCreate("app-limit-2", "phone-limit-2", false)
	if n := f.liveCount(); n != entitlement.PremiumMaxDevices {
		t.Fatalf("expected %d live peers, got %d", entitlement.PremiumMaxDevices, n)
	}
	for _, tc := range []struct {
		name       string
		persistent bool
		deviceID   string
	}{{"router", true, ""}, {"app", false, "phone-limit-3"}} {
		_, err := f.create("sixth-"+tc.name, tc.deviceID, tc.persistent)
		var planErr *entitlement.PlanError
		if !errors.As(err, &planErr) || planErr.Code != "plan_device_limit" {
			t.Fatalf("%s create past the limit: expected plan_device_limit, got %v", tc.name, err)
		}
	}
	// Reconnecting an existing app device still replaces its own row.
	if _, err := f.create("app-limit-2-new-key", "phone-limit-2", false); err != nil {
		t.Fatalf("same-device reconnect at the limit must still work: %v", err)
	}
}

func TestExpirePeerRefusesPersistentPeerAndExpiresNormalPeer(t *testing.T) {
	f := newPersistentFixture(t)
	ctx := context.Background()
	router := f.mustCreate("router-key-exp", "", true)
	app := f.mustCreate("app-key-exp", "phone-exp", false)

	err := f.svc.ExpirePeer(ctx, f.serverID, router.PeerID)
	if !errors.Is(err, ErrPersistentPeerExpiry) {
		t.Fatalf("expiring a router peer must fail with ErrPersistentPeerExpiry, got %v", err)
	}
	if got := f.status(router.PeerID); got != "active" {
		t.Fatalf("router peer must stay active, got %s", got)
	}

	// Repository guard on its own: even a direct stale removal skips it.
	changed, err := f.pg.MarkPeerRemovedForServer(ctx, router.PeerID, f.serverID)
	if err != nil {
		t.Fatal(err)
	}
	if changed || f.status(router.PeerID) != "active" {
		t.Fatal("repository stale removal must not remove a persistent peer")
	}

	if err := f.svc.ExpirePeer(ctx, f.serverID, app.PeerID); err != nil {
		t.Fatalf("normal peer expiry failed: %v", err)
	}
	if got := f.status(app.PeerID); got != "removed" {
		t.Fatalf("normal stale peer must be removed, got %s", got)
	}

	// The owner can still revoke a router peer from the account page.
	if err := f.svc.DeletePeer(ctx, router.PeerID, persistentTestAccount); err != nil {
		t.Fatalf("owner delete of router peer failed: %v", err)
	}
	if got := f.status(router.PeerID); got != "removed" {
		t.Fatalf("owner delete must remove a router peer, got %s", got)
	}
}
