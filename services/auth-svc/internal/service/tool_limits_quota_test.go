package service

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/veritasvpn/lib/config"
)

// fakeLimiter counts like repository.Redis.CheckRateLimit (INCR, limited when
// the count passes the limit) and records each key's window.
type fakeLimiter struct {
	counts  map[string]int
	windows map[string]time.Duration
	err     error
}

func newFakeLimiter() *fakeLimiter {
	return &fakeLimiter{counts: map[string]int{}, windows: map[string]time.Duration{}}
}

func (f *fakeLimiter) CheckRateLimit(_ context.Context, key string, limit int, window time.Duration) (bool, error) {
	if f.err != nil {
		return false, f.err
	}
	f.counts[key]++
	f.windows[key] = window
	return f.counts[key] > limit, nil
}

// resetMinute simulates the one-minute keys expiring.
func (f *fakeLimiter) resetMinute() {
	for k := range f.counts {
		if strings.HasPrefix(k, "tool:") {
			delete(f.counts, k)
		}
	}
}

func TestToolQuotas(t *testing.T) {
	want := map[string]toolPolicy{
		"check-ip":          {PerMinute: 60},
		"check-dns-session": {PerMinute: 20},
		"check-breach":      {PerMinute: 10},
		"check-site":        {PerMinute: 6, PerDay: 60},
		"check-apps":        {PerMinute: 20},
	}
	for bucket, p := range want {
		if got := toolPolicyFor(bucket); got != p {
			t.Errorf("%s: got %+v want %+v", bucket, got, p)
		}
		if toolQuota(bucket) != p.PerMinute {
			t.Errorf("%s: toolQuota mismatch", bucket)
		}
	}
	for _, unknown := range []string{"", "arbitrary", "check-site ", "CHECK-SITE", "check-app", "tool-day"} {
		if toolQuota(unknown) != 0 || toolPolicyFor(unknown) != (toolPolicy{}) {
			t.Errorf("unknown bucket %q must have quota 0", unknown)
		}
	}
}

func TestToolPerMinuteLimit(t *testing.T) {
	ctx := context.Background()
	for _, c := range []struct {
		bucket string
		quota  int
	}{{"check-site", 6}, {"check-apps", 20}, {"check-ip", 60}} {
		f := newFakeLimiter()
		for i := 1; i <= c.quota; i++ {
			if limited, err := limitTool(ctx, f, c.bucket, "192.0.2.1"); limited || err != nil {
				t.Fatalf("%s request %d limited=%v err=%v", c.bucket, i, limited, err)
			}
		}
		if limited, _ := limitTool(ctx, f, c.bucket, "192.0.2.1"); !limited {
			t.Fatalf("%s request %d should be limited", c.bucket, c.quota+1)
		}
		// Another IP is unaffected.
		if limited, _ := limitTool(ctx, f, c.bucket, "192.0.2.2"); limited {
			t.Fatalf("%s: other IP limited", c.bucket)
		}
	}
}

func TestToolDailyCap(t *testing.T) {
	ctx := context.Background()
	f := newFakeLimiter()
	allowed := 0
	for minute := 0; minute < 20; minute++ {
		for i := 0; i < 6; i++ {
			limited, err := limitTool(ctx, f, "check-site", "2001:db8::1")
			if err != nil {
				t.Fatal(err)
			}
			if !limited {
				allowed++
			}
		}
		f.resetMinute()
	}
	if allowed != 60 {
		t.Fatalf("check-site allowed %d requests in a day, want 60", allowed)
	}
	var dayKey string
	for k, w := range f.windows {
		if strings.HasPrefix(k, "tool-day:check-site:") {
			dayKey = k
			if w != 24*time.Hour {
				t.Fatalf("daily window %v, want 24h", w)
			}
		} else if w != time.Minute {
			t.Fatalf("minute key %s window %v", k, w)
		}
	}
	if dayKey == "" || strings.Contains(dayKey, "2001:db8") {
		t.Fatalf("daily key missing or not hashed: %q", dayKey)
	}
	if dayKey != "tool-day:check-site:"+hashInput("2001:db8::1") {
		t.Fatalf("unexpected daily key %q", dayKey)
	}
	// Buckets without a daily cap never write a daily key.
	g := newFakeLimiter()
	for i := 0; i < 5; i++ {
		_, _ = limitTool(ctx, g, "check-apps", "192.0.2.1")
	}
	for k := range g.counts {
		if strings.HasPrefix(k, "tool-day:") {
			t.Fatalf("check-apps wrote a daily key %s", k)
		}
	}
}

func TestToolLimitNormalizesAndFailsClosed(t *testing.T) {
	ctx := context.Background()
	f := newFakeLimiter()
	// IPv4-mapped IPv6 shares the IPv4 quota.
	for i := 0; i < 6; i++ {
		ip := "192.0.2.9"
		if i%2 == 1 {
			ip = "::ffff:192.0.2.9"
		}
		if limited, _ := limitTool(ctx, f, "check-site", ip); limited {
			t.Fatalf("request %d limited early", i+1)
		}
	}
	if limited, _ := limitTool(ctx, f, "check-site", "::ffff:192.0.2.9"); !limited {
		t.Fatal("mapped IPv6 escaped the IPv4 quota")
	}
	if limited, _ := limitTool(ctx, f, "arbitrary", "192.0.2.1"); !limited {
		t.Fatal("unknown bucket not limited")
	}
	if limited, err := limitTool(ctx, f, "check-site", "not-an-ip"); !limited || err == nil {
		t.Fatal("invalid IP not refused")
	}
	f.err = errors.New("redis down")
	if _, err := limitTool(ctx, f, "check-site", "192.0.2.1"); err == nil {
		t.Fatal("limiter error not returned (handler maps it to 503)")
	}
}

func TestToolSignatureNewBuckets(t *testing.T) {
	secret := strings.Repeat("s", 64)
	svc := &AuthService{cfg: &config.Config{ToolsRateLimitSecret: secret}}
	sign := func(bucket, ip, ts string) string {
		m := hmac.New(sha256.New, []byte(secret))
		m.Write([]byte(ts + "\n" + bucket + "\n" + ip))
		return hex.EncodeToString(m.Sum(nil))
	}
	ts := strconv.FormatInt(time.Now().Unix(), 10)
	for _, b := range []string{"check-site", "check-apps"} {
		if !svc.VerifyToolRequest(b, "192.0.2.1", ts, sign(b, "192.0.2.1", ts)) {
			t.Fatalf("%s: valid signature rejected", b)
		}
	}
	// A signature for one bucket is not valid for another (format unchanged).
	if svc.VerifyToolRequest("check-site", "192.0.2.1", ts, sign("check-apps", "192.0.2.1", ts)) {
		t.Fatal("cross-bucket signature accepted")
	}
	if svc.VerifyToolRequest("check-unknown", "192.0.2.1", ts, sign("check-unknown", "192.0.2.1", ts)) {
		t.Fatal("unknown bucket accepted")
	}
}
