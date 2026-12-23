package peer

import (
	"testing"
	"time"
)

func TestPeerIsStaleSkipsPersistentRouterPeers(t *testing.T) {
	now := time.Date(2026, 12, 23, 12, 0, 0, 0, time.UTC)
	grace := 3 * time.Minute
	staleAfter := 30 * time.Minute
	zero := time.Time{}

	cases := []struct {
		name          string
		lastHandshake time.Time
		addedAt       time.Time
		persistent    bool
		want          bool
	}{
		{"app never handshaked within grace", zero, now.Add(-2 * time.Minute), false, false},
		{"app never handshaked past 3m grace", zero, now.Add(-3 * time.Minute), false, true},
		{"app idle 29m", now.Add(-29 * time.Minute), now.Add(-2 * time.Hour), false, false},
		{"app idle 30m", now.Add(-30 * time.Minute), now.Add(-2 * time.Hour), false, true},
		{"router never handshaked for a day", zero, now.Add(-24 * time.Hour), true, false},
		{"router idle for a week", now.Add(-7 * 24 * time.Hour), now.Add(-30 * 24 * time.Hour), true, false},
	}
	for _, tc := range cases {
		if got := peerIsStale(now, tc.lastHandshake, tc.addedAt, tc.persistent, grace, staleAfter); got != tc.want {
			t.Errorf("%s: peerIsStale = %v, want %v", tc.name, got, tc.want)
		}
	}
}
