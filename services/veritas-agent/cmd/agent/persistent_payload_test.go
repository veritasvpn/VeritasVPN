package main

import (
	"encoding/json"
	"testing"
)

func TestPeerUpdateDecodesPersistentFlag(t *testing.T) {
	var router PeerUpdate
	if err := json.Unmarshal([]byte(`{"action":"ADD","peer_id":"p1","public_key":"k","allowed_ips":["10.0.0.2/32"],"persistent":true}`), &router); err != nil {
		t.Fatal(err)
	}
	if !router.Persistent {
		t.Fatal("persistent=true in the sync payload must be decoded")
	}
	// Payloads from an older wg-manager have no persistent field.
	var legacy PeerUpdate
	if err := json.Unmarshal([]byte(`{"action":"ADD","peer_id":"p2","public_key":"k2","allowed_ips":["10.0.0.3/32"]}`), &legacy); err != nil {
		t.Fatal(err)
	}
	if legacy.Persistent {
		t.Fatal("a missing persistent field must mean not persistent")
	}
}
