package shieldrules

import (
	"errors"
	"net"
	"strings"

	"golang.org/x/net/idna"
)

// MaxRulesPerUser caps custom rules per account.
const MaxRulesPerUser = 100

const (
	KindAllow = "allow"
	KindBlock = "block"
)

// Rule is one stored custom rule.
type Rule struct {
	ID        string `json:"id"`
	Domain    string `json:"domain"`
	Kind      string `json:"kind"`
	CreatedAt int64  `json:"created_at"`
}

// ValidationError is a plain-language rejection safe to show to users.
type ValidationError struct {
	Code    string
	Message string
}

func (e *ValidationError) Error() string { return e.Message }

var (
	ErrInvalid   = &ValidationError{Code: "invalid_domain", Message: "Enter a domain like example.com."}
	ErrProtected = &ValidationError{Code: "protected_domain", Message: "This domain is needed for VeritasVPN to work and can't be added."}
	ErrKind      = &ValidationError{Code: "invalid_kind", Message: "Choose Allow or Block."}
)

// protected suffixes can never be blocked or allowed by a user rule.
var protected = []string{
	"veritasvpn.cloud",
	"localhost",
	"local",
	"internal",
	"arpa",
}

var profile = idna.New(idna.MapForLookup(), idna.Transitional(false), idna.StrictDomainName(false))

// NormalizeKind accepts allow or block, case-insensitively.
func NormalizeKind(kind string) (string, error) {
	switch strings.ToLower(strings.TrimSpace(kind)) {
	case KindAllow:
		return KindAllow, nil
	case KindBlock:
		return KindBlock, nil
	}
	return "", ErrKind
}

// NormalizeDomain lowercases, converts international names to punycode,
// strips a leading "*." and trailing dots, and validates the hostname.
func NormalizeDomain(input string) (string, error) {
	for _, r := range input {
		if r < 0x20 || r == 0x7f {
			return "", ErrInvalid
		}
	}
	d := strings.ToLower(strings.TrimSpace(input))
	d = strings.TrimPrefix(d, "*.")
	d = strings.TrimSuffix(d, ".")
	if d == "" || len(d) > 253*4 {
		return "", ErrInvalid
	}
	if strings.ContainsAny(d, " /\\:@?#[]%*,;\"'") {
		return "", ErrInvalid
	}
	ascii, err := profile.ToASCII(d)
	if err != nil {
		return "", ErrInvalid
	}
	ascii = strings.ToLower(ascii)
	if len(ascii) > 253 || !strings.Contains(ascii, ".") {
		return "", ErrInvalid
	}
	if net.ParseIP(ascii) != nil {
		return "", ErrInvalid
	}
	labels := strings.Split(ascii, ".")
	for _, label := range labels {
		if !validLabel(label) {
			return "", ErrInvalid
		}
	}
	tld := labels[len(labels)-1]
	if isNumeric(tld) {
		return "", ErrInvalid
	}
	for _, p := range protected {
		if ascii == p || strings.HasSuffix(ascii, "."+p) {
			return "", ErrProtected
		}
	}
	return ascii, nil
}

func validLabel(label string) bool {
	if label == "" || len(label) > 63 || label[0] == '-' || label[len(label)-1] == '-' {
		return false
	}
	for i := 0; i < len(label); i++ {
		c := label[i]
		if (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') || c == '-' || c == '_' {
			continue
		}
		return false
	}
	return true
}

func isNumeric(s string) bool {
	if s == "" {
		return false
	}
	for i := 0; i < len(s); i++ {
		if s[i] < '0' || s[i] > '9' {
			return false
		}
	}
	return true
}

// IsValidation reports whether err is a user-facing validation error.
func IsValidation(err error) (*ValidationError, bool) {
	var v *ValidationError
	if errors.As(err, &v) {
		return v, true
	}
	return nil, false
}

// Lists splits rules into allow and block domain lists for the agent.
func Lists(rules []Rule) (allow []string, block []string) {
	allow, block = []string{}, []string{}
	for _, r := range rules {
		switch r.Kind {
		case KindAllow:
			allow = append(allow, r.Domain)
		case KindBlock:
			block = append(block, r.Domain)
		}
	}
	return allow, block
}
