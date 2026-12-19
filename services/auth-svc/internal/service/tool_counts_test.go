package service

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/veritasvpn/lib/config"
)

func countSign(secret, ts, label, name string) string {
	m := hmac.New(sha256.New, []byte(secret))
	m.Write([]byte(ts + "\n" + label + "\n" + name))
	return hex.EncodeToString(m.Sum(nil))
}

func TestToolCountAllowlist(t *testing.T) {
	for _, name := range []string{"ref:cafe-wifi", "ref:dns-leak", "ref:usdc", "run:ip", "run:dns", "run:breach", "run:site"} {
		if !ToolCountAllowed(name) {
			t.Errorf("known counter %q refused", name)
		}
	}
	for _, name := range []string{"", "ref:", "run:", "ref:unknown", "run:apps", "run:check-ip", "REF:cafe-wifi", "ref:cafe-wifi ", "ref:../../etc", "https://example.com", "192.0.2.1", "check-ip"} {
		if ToolCountAllowed(name) {
			t.Errorf("unknown counter %q accepted", name)
		}
	}
}

func TestToolCountSignatures(t *testing.T) {
	secret := strings.Repeat("s", 64)
	svc := &AuthService{cfg: &config.Config{ToolsRateLimitSecret: secret}}
	ts := strconv.FormatInt(time.Now().Unix(), 10)
	sig := countSign(secret, ts, "tool-count", "run:ip")
	if !svc.VerifyToolCountRequest("run:ip", ts, sig) {
		t.Fatal("valid signature rejected")
	}
	old := strconv.FormatInt(time.Now().Unix()-120, 10)
	future := strconv.FormatInt(time.Now().Unix()+120, 10)
	bad := []struct{ name, ts, sig string }{
		{"run:dns", ts, sig}, // signature for another name
		{"run:ip", old, countSign(secret, old, "tool-count", "run:ip")},       // expired
		{"run:ip", future, countSign(secret, future, "tool-count", "run:ip")}, // too far ahead
		{"run:ip", "abc", sig},         // bad timestamp
		{"run:ip", ts, "zz" + sig[2:]}, // bad hex
		{"run:ip", ts, countSign(strings.Repeat("x", 64), ts, "tool-count", "run:ip")}, // wrong secret
		{"run:ip", ts, countSign(secret, ts, "run:ip", "run:ip")},                      // missing domain label
		{"run:apps", ts, countSign(secret, ts, "tool-count", "run:apps")},              // signed but not allowlisted
		{"ref:unknown", ts, countSign(secret, ts, "tool-count", "ref:unknown")},
	}
	for i, b := range bad {
		if svc.VerifyToolCountRequest(b.name, b.ts, b.sig) {
			t.Errorf("case %d: forged request accepted (%q)", i, b.name)
		}
	}
	// A tool-limit signature must not work as a tool-count signature.
	if svc.VerifyToolCountRequest("run:ip", ts, countSign(secret, ts, "check-ip", "192.0.2.1")) {
		t.Error("tool-limit signature accepted for tool-count")
	}
	svc.cfg.ToolsRateLimitSecret = "short"
	if svc.VerifyToolCountRequest("run:ip", ts, countSign("short", ts, "tool-count", "run:ip")) {
		t.Error("weak secret accepted")
	}
}
