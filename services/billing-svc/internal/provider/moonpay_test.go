package provider

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"time"
)

func randomToken(t *testing.T) string {
	t.Helper()
	b := make([]byte, 24)
	if _, err := rand.Read(b); err != nil {
		t.Fatal(err)
	}
	return hex.EncodeToString(b)
}

func TestMoonPaySignatureGoodBadMissing(t *testing.T) {
	token := randomToken(t)
	p := NewMoonPayProvider(MoonPayConfig{SharedToken: token})
	body := []byte(`{"event":"CREATED"}`)
	good := SignWebhookBody(token, body)
	if err := p.VerifyWebhookSignature(body, good); err != nil {
		t.Fatalf("good signature rejected: %v", err)
	}
	if err := p.VerifyWebhookSignature(body, strings.ToUpper(good)); err != nil {
		t.Fatalf("uppercase hex rejected: %v", err)
	}
	for name, sig := range map[string]string{
		"missing":   "",
		"bad hex":   "zz",
		"wrong":     SignWebhookBody(randomToken(t), body),
		"truncated": good[:10],
	} {
		if err := p.VerifyWebhookSignature(body, sig); !errors.Is(err, ErrMoonPayBadSignature) {
			t.Fatalf("%s: err = %v, want bad signature", name, err)
		}
	}
	if err := p.VerifyWebhookSignature([]byte(`{"event":"CREATED "}`), good); !errors.Is(err, ErrMoonPayBadSignature) {
		t.Fatal("tampered body accepted")
	}
	none := NewMoonPayProvider(MoonPayConfig{})
	if err := none.VerifyWebhookSignature(body, SignWebhookBody("", body)); !errors.Is(err, ErrMoonPayBadSignature) {
		t.Fatal("empty shared token must reject")
	}
}

func TestParseCreatedFixtureAndNestedAdditionalJSON(t *testing.T) {
	raw, err := os.ReadFile("testdata/moonpay/created_usdc.json")
	if err != nil {
		t.Fatal(err)
	}
	nested, _ := json.Marshal(`{"ref":"abc123"}`)
	s := string(raw)
	s = strings.ReplaceAll(s, "CHARGE_TOKEN", "tok-1")
	s = strings.ReplaceAll(s, "PAYLINK_ID", "pl-usdc-m")
	s = strings.ReplaceAll(s, "RECIPIENT_PK", "Wallet1")
	inner, _ := json.Marshal(string(nested)) // JSON string literal of the nested form
	s = strings.ReplaceAll(s, `"ADDITIONAL_JSON"`, string(inner))
	s = strings.ReplaceAll(s, "TX_STATUS", "SUCCESS")
	s = strings.ReplaceAll(s, "AMOUNT", "3000000")
	s = strings.ReplaceAll(s, "CURRENCY_ID", MoonPayCurrencyUSDCSolana)
	s = strings.ReplaceAll(s, "CHAIN_NAME", "SOL")
	s = strings.ReplaceAll(s, "CHAIN_SYMBOL", "SOL")
	ev, err := ParseMoonPayWebhook([]byte(s))
	if err != nil {
		t.Fatal(err)
	}
	if ev.Event != "CREATED" || ev.ChargeToken != "tok-1" || ev.PaylinkID != "pl-usdc-m" || ev.TxID == "" {
		t.Fatalf("unexpected event: %+v", ev)
	}
	if ev.Ref != "abc123" {
		t.Fatalf("ref = %q, want abc123", ev.Ref)
	}
	if ev.Meta.TotalAmount != "3000000" || ev.Meta.RecipientPK != "Wallet1" {
		t.Fatalf("meta = %+v", ev.Meta)
	}

	// transaction delivered as a JSON string instead of transactionObject.
	var obj map[string]interface{}
	_ = json.Unmarshal([]byte(s), &obj)
	txStr, _ := json.Marshal(obj["transactionObject"])
	alt, _ := json.Marshal(map[string]interface{}{"event": "CREATED", "chargeToken": "tok-1", "transaction": string(txStr)})
	ev2, err := ParseMoonPayWebhook(alt)
	if err != nil || ev2.Ref != "abc123" || ev2.PaylinkID != "pl-usdc-m" {
		t.Fatalf("string transaction parse: %+v %v", ev2, err)
	}
}

func TestRefFromAdditionalJSONForms(t *testing.T) {
	for _, in := range []string{`{"ref":"r1"}`, `"{\"ref\":\"r1\"}"`, string(mustJSON(`"{\"ref\":\"r1\"}"`))} {
		if got := RefFromAdditionalJSON(json.RawMessage(in)); got != "r1" {
			t.Fatalf("RefFromAdditionalJSON(%s) = %q", in, got)
		}
	}
	if got := RefFromAdditionalJSON(json.RawMessage(`"garbage"`)); got != "" {
		t.Fatalf("got %q", got)
	}
}

func mustJSON(s string) []byte { b, _ := json.Marshal(s); return b }

func TestMoonPayAPICalls(t *testing.T) {
	pub, sec := randomToken(t), randomToken(t)
	var expireCalled bool
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Query().Get("apiKey") != pub || r.Header.Get("Authorization") != "Bearer "+sec {
			w.WriteHeader(401)
			return
		}
		switch {
		case r.Method == "POST" && r.URL.Path == "/v1/charge/api-key":
			var body map[string]interface{}
			_ = json.NewDecoder(r.Body).Decode(&body)
			if body["paymentRequestId"] != "pl-1" || body["expiresAt"] == nil || body["successRedirectUrl"] != "https://veritasvpn.cloud/billing/success.html" {
				t.Errorf("bad create body: %v", body)
			}
			prep, _ := body["prepareRequestBody"].(map[string]interface{})
			cd, _ := prep["customerDetails"].(map[string]interface{})
			if cd["additionalJSON"] != `{"ref":"xyz"}` {
				t.Errorf("additionalJSON = %v", cd["additionalJSON"])
			}
			_, _ = w.Write([]byte(`{"id":"c1","pageUrl":"https://moonpay.hel.io/charge/2ac13665-9cfe-4466-b294-05069d57b0a2"}`))
		case r.Method == "GET" && r.URL.Path == "/v1/charge/api-key/tok":
			_, _ = w.Write([]byte(`{"id":"c1","token":"tok","paylink":{"id":"pl-1","recipients":[{"wallet":{"publicKey":"Wallet1"}}]},"paylinkTx":null}`))
		case r.Method == "POST" && r.URL.Path == "/v1/charge/api-key/tok/expire":
			expireCalled = true
			w.WriteHeader(204)
		case r.Method == "GET" && r.URL.Path == "/v1/paylink/pl-1/transactions":
			_, _ = w.Write([]byte(`[{"id":"t1","paylinkId":"pl-1","createdAt":"2025-04-03T12:20:38.408Z","meta":{"totalAmount":"3000000","transactionStatus":"SUCCESS"}}]`))
		default:
			w.WriteHeader(404)
		}
	}))
	defer srv.Close()
	p := NewMoonPayProvider(MoonPayConfig{APIBase: srv.URL, PublicAPIKey: pub, SecretAPIKey: sec})
	ch, err := p.CreateCharge(context.Background(), CreateChargeRequest{PaylinkID: "pl-1", ExpiresAt: time.Now().Add(time.Hour), SuccessRedirectURL: "https://veritasvpn.cloud/billing/success.html", AdditionalJSON: `{"ref":"xyz"}`})
	if err != nil {
		t.Fatal(err)
	}
	if ch.Token != "2ac13665-9cfe-4466-b294-05069d57b0a2" {
		t.Fatalf("token = %q", ch.Token)
	}
	st, err := p.GetCharge(context.Background(), "tok")
	if err != nil || st.PaylinkTx != nil || len(st.RecipientWallets()) != 1 {
		t.Fatalf("get charge: %+v %v", st, err)
	}
	if err := p.ExpireCharge(context.Background(), "tok"); err != nil || !expireCalled {
		t.Fatalf("expire: %v", err)
	}
	txs, err := p.ListPaylinkTransactions(context.Background(), "pl-1")
	if err != nil || len(txs) != 1 || txs[0].ID != "t1" {
		t.Fatalf("list: %+v %v", txs, err)
	}

	bad := NewMoonPayProvider(MoonPayConfig{APIBase: srv.URL, PublicAPIKey: "wrong", SecretAPIKey: sec})
	_, err = bad.GetCharge(context.Background(), "tok")
	var apiErr *MoonPayAPIError
	if !errors.As(err, &apiErr) || apiErr.Status != 401 {
		t.Fatalf("want 401 api error, got %v", err)
	}
	if strings.Contains(err.Error(), "wrong") {
		t.Fatal("api error leaked key")
	}
}
