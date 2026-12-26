package shieldrules

import "testing"

func TestNormalizeDomain(t *testing.T) {
	ok := map[string]string{
		"Example.COM":        "example.com",
		" example.com. ":     "example.com",
		"*.ads.example.com":  "ads.example.com",
		"bücher.example":     "xn--bcher-kva.example",
		"sub_domain.example": "sub_domain.example",
		"a.b.example.co.uk":  "a.b.example.co.uk",
	}
	for in, want := range ok {
		got, err := NormalizeDomain(in)
		if err != nil || got != want {
			t.Errorf("NormalizeDomain(%q) = %q, %v; want %q", in, got, err, want)
		}
	}
	bad := []string{
		"", "com", "example", "exa mple.com", "https://example.com", "example.com/path",
		"user@example.com", "example.com:443", "1.2.3.4", "192.168.0.1", "::1",
		"-bad.example", "bad-.example", "example.123", "a..example.com", "ex*ample.com",
		"*.", "example.com\n", "exam\x00ple.com", "[example.com]",
	}
	for _, in := range bad {
		if got, err := NormalizeDomain(in); err == nil {
			t.Errorf("NormalizeDomain(%q) = %q, want error", in, got)
		}
	}
	for _, in := range []string{"veritasvpn.cloud", "api.veritasvpn.cloud", "VERITASVPN.CLOUD.", "printer.local", "svc.internal", "1.0.0.127.in-addr.arpa"} {
		_, err := NormalizeDomain(in)
		if err != ErrProtected {
			t.Errorf("NormalizeDomain(%q) err = %v, want protected", in, err)
		}
	}
	if _, err := NormalizeDomain("notveritasvpn.cloud"); err != nil {
		t.Errorf("label boundary: %v", err)
	}
}

func TestNormalizeKindAndLists(t *testing.T) {
	if k, err := NormalizeKind(" Allow "); err != nil || k != KindAllow {
		t.Fatalf("allow: %q %v", k, err)
	}
	if k, err := NormalizeKind("BLOCK"); err != nil || k != KindBlock {
		t.Fatalf("block: %q %v", k, err)
	}
	if _, err := NormalizeKind("drop"); err != ErrKind {
		t.Fatalf("bad kind: %v", err)
	}
	allow, block := Lists([]Rule{{Domain: "a.example", Kind: KindAllow}, {Domain: "b.example", Kind: KindBlock}})
	if len(allow) != 1 || allow[0] != "a.example" || len(block) != 1 || block[0] != "b.example" {
		t.Fatalf("lists: %v %v", allow, block)
	}
	allow, block = Lists(nil)
	if allow == nil || block == nil {
		t.Fatal("empty lists must be non-nil so the agent clears stale rules")
	}
}
