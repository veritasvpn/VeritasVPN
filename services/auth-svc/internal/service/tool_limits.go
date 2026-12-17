package service

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"net/netip"
	"strconv"
	"time"
)

// toolPolicy is the per-IP quota for one website tool bucket.
// PerDay 0 means the bucket has no daily cap.
type toolPolicy struct {
	PerMinute int
	PerDay    int
}

// Known buckets. Anything else gets the zero policy and is refused
// (VerifyToolRequest returns false), so the Pages side fails closed.
//
// check-site and check-apps are for the plan v2 site scanner (A3b) and app
// tracker check (A5). They are added here first so auth-svc can be deployed
// before the website starts sending them.
func toolPolicyFor(bucket string) toolPolicy {
	switch bucket {
	case "check-ip":
		return toolPolicy{PerMinute: 60}
	case "check-dns-session":
		return toolPolicy{PerMinute: 20}
	case "check-breach":
		return toolPolicy{PerMinute: 10}
	case "check-site":
		return toolPolicy{PerMinute: 6, PerDay: 60}
	case "check-apps":
		return toolPolicy{PerMinute: 20}
	}
	return toolPolicy{}
}

func toolQuota(bucket string) int {
	return toolPolicyFor(bucket).PerMinute
}

func (s *AuthService) VerifyToolRequest(bucket, ip, timestamp, signature string) bool {
	if len(s.cfg.ToolsRateLimitSecret) < 32 || toolQuota(bucket) == 0 {
		return false
	}
	addr, err := netip.ParseAddr(ip)
	if err != nil || addr.Zone() != "" {
		return false
	}
	seconds, err := strconv.ParseInt(timestamp, 10, 64)
	now := time.Now().Unix()
	if err != nil || seconds < now-30 || seconds > now+30 {
		return false
	}
	sig, err := hex.DecodeString(signature)
	if err != nil {
		return false
	}
	mac := hmac.New(sha256.New, []byte(s.cfg.ToolsRateLimitSecret))
	mac.Write([]byte(timestamp + "\n" + bucket + "\n" + ip))
	return hmac.Equal(mac.Sum(nil), sig)
}

// rateLimiter is the part of the Redis repository the tool limits use.
type rateLimiter interface {
	CheckRateLimit(ctx context.Context, key string, limit int, window time.Duration) (bool, error)
}

func (s *AuthService) LimitToolRequest(ctx context.Context, bucket, ip string) (bool, error) {
	return limitTool(ctx, s.redis, bucket, ip)
}

// limitTool applies the per-minute quota and, when the bucket has one, the daily
// cap. Keys hold only a hash of the normalized IP. The daily window is its own
// key (tool-day:<bucket>:<hash>, 24 h TTL); losing Redis only resets the counts.
func limitTool(ctx context.Context, rl rateLimiter, bucket, ip string) (bool, error) {
	// Normalize before keying so IPv6 spelling/mapped forms share the same quota.
	addr, err := netip.ParseAddr(ip)
	policy := toolPolicyFor(bucket)
	if err != nil || policy.PerMinute == 0 {
		return true, err
	}
	hashed := hashInput(addr.Unmap().String())
	limited, err := rl.CheckRateLimit(ctx, "tool:"+bucket+":"+hashed, policy.PerMinute, time.Minute)
	if err != nil || limited {
		return limited, err
	}
	if policy.PerDay > 0 {
		return rl.CheckRateLimit(ctx, "tool-day:"+bucket+":"+hashed, policy.PerDay, 24*time.Hour)
	}
	return false, nil
}
