package handler

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/veritasvpn/lib/config"
	"github.com/veritasvpn/services/auth-svc/internal/service"
)

func TestToolCountHandlerRejects(t *testing.T) {
	secret := strings.Repeat("s", 64)
	svc := service.New(nil, nil, nil, nil, nil, &config.Config{ToolsRateLimitSecret: secret})
	h := NewHTTPHandler(nil, svc, nil)
	mux := http.NewServeMux()
	h.RegisterRoutes(mux)
	ts := strconv.FormatInt(time.Now().Unix(), 10)
	sign := func(name string) string {
		m := hmac.New(sha256.New, []byte(secret))
		m.Write([]byte(ts + "\ntool-count\n" + name))
		return hex.EncodeToString(m.Sum(nil))
	}
	do := func(method, body, sig string) int {
		req := httptest.NewRequest(method, "/api/v1/auth/tool-count", strings.NewReader(body))
		req.Header.Set("X-Tool-Timestamp", ts)
		req.Header.Set("X-Tool-Signature", sig)
		rec := httptest.NewRecorder()
		mux.ServeHTTP(rec, req)
		if rec.Header().Get("Cache-Control") != "no-store" {
			t.Errorf("missing no-store")
		}
		return rec.Code
	}
	if got := do("GET", "", ""); got != 405 {
		t.Errorf("GET: %d", got)
	}
	if got := do("POST", "not json", ""); got != 400 {
		t.Errorf("bad json: %d", got)
	}
	if got := do("POST", `{"name":"run:ip"}`, ""); got != 401 {
		t.Errorf("unsigned: %d", got)
	}
	if got := do("POST", `{"name":"run:apps"}`, sign("run:apps")); got != 401 {
		t.Errorf("not allowlisted: %d", got)
	}
	if got := do("POST", `{"name":"run:dns"}`, sign("run:ip")); got != 401 {
		t.Errorf("wrong name signature: %d", got)
	}
}
