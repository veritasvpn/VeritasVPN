package handler

import (
	"testing"
)

func TestGiftEndpointsRequireAuthAndValidateInput(t *testing.T) {
	mux, tok, _ := moonpayMux(t, false, false)

	// Unauthenticated requests get 401 session_expired.
	rec := doReq(mux, "GET", "/api/v1/billing/gifts", "", "", nil)
	if rec.Code != 401 {
		t.Fatalf("GET unauth: got %d want 401", rec.Code)
	}
	rec = doReq(mux, "POST", "/api/v1/billing/gifts", `{"plan_id":"premium_monthly"}`, "", nil)
	if rec.Code != 401 {
		t.Fatalf("POST unauth: got %d want 401", rec.Code)
	}
	rec = doReq(mux, "POST", "/api/v1/billing/gifts/00000000-0000-4000-8000-000000000001/claim", "", "", nil)
	if rec.Code != 401 {
		t.Fatalf("CLAIM unauth: got %d want 401", rec.Code)
	}

	// Invalid plan_id returns 400 plain sentence.
	rec = doReq(mux, "POST", "/api/v1/billing/gifts", `{"plan_id":"bogus","payment_method":"btcpay"}`, "Bearer "+tok, nil)
	sentence, reason := decodeError(t, rec)
	if rec.Code != 400 || reason != reasonInvalidRequest || sentence == "" {
		t.Fatalf("bad plan: code=%d reason=%q sentence=%q", rec.Code, reason, sentence)
	}

	// Invalid payment_method returns 400.
	rec = doReq(mux, "POST", "/api/v1/billing/gifts", `{"plan_id":"premium_monthly","payment_method":"stripe"}`, "Bearer "+tok, nil)
	if rec.Code != 400 {
		t.Fatalf("bad method: code=%d want 400", rec.Code)
	}

	// Invalid UUID on claim returns 400 gift_not_found.
	rec = doReq(mux, "POST", "/api/v1/billing/gifts/not-a-uuid/claim", "", "Bearer "+tok, nil)
	sentence, reason = decodeError(t, rec)
	if rec.Code != 400 || reason != "gift_not_found" || sentence == "" {
		t.Fatalf("bad uuid: code=%d reason=%q sentence=%q", rec.Code, reason, sentence)
	}

	// Unknown subroute returns 404.
	rec = doReq(mux, "POST", "/api/v1/billing/gifts/00000000-0000-4000-8000-000000000001/other", "", "Bearer "+tok, nil)
	if rec.Code != 404 {
		t.Fatalf("unknown subroute: code=%d want 404", rec.Code)
	}
}
