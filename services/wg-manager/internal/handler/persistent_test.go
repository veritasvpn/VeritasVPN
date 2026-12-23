package handler

import (
	"encoding/json"
	"testing"

	"github.com/veritasvpn/services/wg-manager/internal/model"
)

func TestCreatePeerRequestPersistentFlag(t *testing.T) {
	var router createPeerRequest
	if err := json.Unmarshal([]byte(`{"public_key":"k","persistent":true,"device_platform":"Router"}`), &router); err != nil {
		t.Fatal(err)
	}
	if !router.Persistent {
		t.Fatal("persistent:true must be decoded")
	}
	// Existing apps do not send the field.
	var app createPeerRequest
	if err := json.Unmarshal([]byte(`{"public_key":"k","device_id":"phone-1"}`), &app); err != nil {
		t.Fatal(err)
	}
	if app.Persistent {
		t.Fatal("a missing persistent field must mean not persistent")
	}
	// device_platform is display metadata and must not imply persistence.
	var labelled createPeerRequest
	if err := json.Unmarshal([]byte(`{"public_key":"k","device_platform":"Router"}`), &labelled); err != nil {
		t.Fatal(err)
	}
	if labelled.Persistent {
		t.Fatal("device_platform Router must not make a peer persistent")
	}
}

func TestPeerResponseReportsPersistent(t *testing.T) {
	if got := peerResponse(&model.Peer{IsPersistent: true})["persistent"]; got != true {
		t.Fatalf("persistent = %v, want true", got)
	}
	if got := peerResponse(&model.Peer{})["persistent"]; got != false {
		t.Fatalf("persistent = %v, want false", got)
	}
}
