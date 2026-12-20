package handler

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestCheckoutSuccessURLUsesOnlyTrustedReturnTargets(t *testing.T) {
	h := &BillingHandler{successURL: "https://veritasvpn.cloud/billing/success.html?campaign=bitcoin"}

	got, err := h.checkoutSuccessURL("android")
	if err != nil {
		t.Fatalf("android target: %v", err)
	}
	want := "https://veritasvpn.cloud/billing/app-return"
	if got != want {
		t.Fatalf("redirect = %q, want %q", got, want)
	}

	if _, err := h.checkoutSuccessURL("https://attacker.example"); err == nil {
		t.Fatal("expected arbitrary return target to be rejected")
	}
}

func TestWriteRenewTooFarErrorIncludesExtendAvailableFrom(t *testing.T) {
	avail := time.Date(2027, 4, 2, 15, 30, 0, 0, time.UTC)
	rec := httptest.NewRecorder()
	writeRenewTooFarError(rec, avail)

	if rec.Code != http.StatusConflict {
		t.Fatalf("status = %d, want %d", rec.Code, http.StatusConflict)
	}
	var body struct {
		Error               string `json:"error"`
		Reason              string `json:"reason"`
		ExtendAvailableFrom string `json:"extend_available_from"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
		t.Fatalf("unmarshal: %v", err)
	}
	if body.Reason != reasonRenewTooFar {
		t.Fatalf("reason = %q, want %q", body.Reason, reasonRenewTooFar)
	}
	if body.ExtendAvailableFrom != "2027-04-02T15:30:00Z" {
		t.Fatalf("extend_available_from = %q, want 2027-04-02T15:30:00Z", body.ExtendAvailableFrom)
	}
	if body.Error == "" || !strings.HasSuffix(body.Error, ".") {
		t.Fatalf("error is not a plain sentence: %q", body.Error)
	}
}
