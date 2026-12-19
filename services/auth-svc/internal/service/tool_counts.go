package service

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"strconv"
	"time"
)

// Anonymous daily counters (plan A4). A counter name is either a short-link
// visit (ref:<slug>) or a tool run (run:<tool>). Only names in this list are
// counted, so the table can never hold free text, a URL, or personal data.
//
// The slugs match website/functions/_lib/refs.js (A4b): one per planned video.
var toolCountNames = map[string]struct{}{
	"ref:cafe-wifi": {},
	"ref:dns-leak":  {},
	"ref:usdc":      {},
	"run:ip":        {},
	"run:dns":       {},
	"run:breach":    {},
	"run:site":      {},
}

// ToolCountAllowed reports whether name is a known counter.
func ToolCountAllowed(name string) bool {
	_, ok := toolCountNames[name]
	return ok
}

// VerifyToolCountRequest checks the signed Pages hop for POST /tool-count.
// It uses the same secret, headers, and +/-30 s window as tool-limit. The
// signed message is "<timestamp>\ntool-count\n<name>": the "tool-count" label
// separates it from tool-limit signatures, and no IP is part of it.
func (s *AuthService) VerifyToolCountRequest(name, timestamp, signature string) bool {
	if len(s.cfg.ToolsRateLimitSecret) < 32 || !ToolCountAllowed(name) {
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
	mac.Write([]byte(timestamp + "\ntool-count\n" + name))
	return hmac.Equal(mac.Sum(nil), sig)
}

// CountTool increments today's (UTC) row for an allowlisted counter.
func (s *AuthService) CountTool(ctx context.Context, name string) error {
	return s.db.IncrementSiteCounter(ctx, name)
}
