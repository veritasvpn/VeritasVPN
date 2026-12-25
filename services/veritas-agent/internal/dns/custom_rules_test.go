package dns

import (
	"testing"
	"time"
)

func customTestForwarder() *Forwarder {
	bl := NewShieldBlocklist(AllFeedCategories, nil, "", 0, nil, nil)
	bl.replace(map[string]string{
		"ads.example":   CategoryAds,
		"track.example": CategoryTrackers,
		"dns.google":    CategoryMalware,
	}, nil, time.Unix(0, 0))
	return &Forwarder{
		blocklist:     bl,
		policyByIP:    map[string]peerPolicy{},
		customByIP:    map[string]customRules{},
		defaultPreset: DefaultPreset,
		allowlist:     map[string]struct{}{},
	}
}

func ptr(v []string) *[]string { return &v }

func TestCustomBlockExactAndSubdomain(t *testing.T) {
	f := customTestForwarder()
	f.SetPeerCustomRules([]string{"10.0.0.8/32"}, nil, ptr([]string{"blocked.example"}))

	if cat, ok := f.shouldBlock("10.0.0.8", "blocked.example"); !ok || cat != "custom" {
		t.Fatalf("exact custom block: cat=%q ok=%v", cat, ok)
	}
	if _, ok := f.shouldBlock("10.0.0.8", "cdn.blocked.example"); !ok {
		t.Fatal("subdomain of a custom block must be blocked")
	}
	if _, ok := f.shouldBlock("10.0.0.8", "notblocked.example"); ok {
		t.Fatal("unrelated domain must resolve")
	}
	if _, ok := f.shouldBlock("10.0.0.8", "blocked.example.evil.test"); ok {
		t.Fatal("suffix must match on label boundaries")
	}
	if _, ok := f.shouldBlock("10.0.0.9", "blocked.example"); ok {
		t.Fatal("another peer must not inherit custom rules")
	}
}

func TestCustomAllowBeatsCategoryAndCustomBlock(t *testing.T) {
	f := customTestForwarder()
	f.ApplyPeerShield([]string{"10.0.0.8/32"}, PresetStandard, &ShieldPolicy{
		Explicit: true, BlockMalicious: true, BlockAds: true, BlockTrackers: true,
	})
	if _, ok := f.shouldBlock("10.0.0.8", "ads.example"); !ok {
		t.Fatal("ads category should block before the allow rule")
	}
	f.SetPeerCustomRules([]string{"10.0.0.8/32"}, ptr([]string{"ads.example", "both.example"}), ptr([]string{"both.example", "ads.example"}))
	if _, ok := f.shouldBlock("10.0.0.8", "ads.example"); ok {
		t.Fatal("user allow must win over a category block")
	}
	if _, ok := f.shouldBlock("10.0.0.8", "img.ads.example"); ok {
		t.Fatal("user allow must cover subdomains")
	}
	if _, ok := f.shouldBlock("10.0.0.8", "both.example"); ok {
		t.Fatal("user allow must win over the user's own block of the same domain")
	}
	if _, ok := f.shouldBlock("10.0.0.8", "track.example"); !ok {
		t.Fatal("unrelated category blocks stay in place")
	}
}

func TestCustomAllowDoesNotOverrideDoHBypass(t *testing.T) {
	f := customTestForwarder()
	f.SetPeerCustomRules([]string{"10.0.0.8/32"}, ptr([]string{"dns.google", "cloudflare-dns.com"}), nil)
	if cat, ok := f.shouldBlock("10.0.0.8", "dns.google"); !ok || cat != CategoryMalware {
		t.Fatalf("DoH bypass must stay blocked despite a user allow, cat=%q ok=%v", cat, ok)
	}
	if _, ok := f.shouldBlock("10.0.0.8", "DNS.GOOGLE."); !ok {
		t.Fatal("DoH bypass check must ignore case and a trailing dot")
	}
	if _, ok := f.shouldBlock("10.0.0.8", "chrome.cloudflare-dns.com"); !ok {
		t.Fatal("subdomain of a DoH bypass name must stay blocked")
	}

	f.ApplyPeerShield([]string{"10.0.0.8/32"}, PresetStandard, &ShieldPolicy{Explicit: true})
	if _, ok := f.shouldBlock("10.0.0.8", "dns.google"); ok {
		t.Fatal("DoH bypass follows the malware toggle, as before")
	}
}

func TestOperatorAllowlistStillWins(t *testing.T) {
	f := customTestForwarder()
	f.allowlist = map[string]struct{}{"dns.google": {}, "operator.example": {}}
	f.SetPeerCustomRules([]string{"10.0.0.8/32"}, nil, ptr([]string{"operator.example", "dns.google"}))
	if _, ok := f.shouldBlock("10.0.0.8", "operator.example"); ok {
		t.Fatal("operator allowlist must win over a user block")
	}
	if _, ok := f.shouldBlock("10.0.0.8", "dns.google"); ok {
		t.Fatal("operator allowlist stays ahead of the DoH bypass list")
	}
}

func TestCustomRulesCaseAndTrailingDot(t *testing.T) {
	f := customTestForwarder()
	f.SetPeerCustomRules([]string{"10.0.0.8/32"}, ptr([]string{"Allow.Example."}), ptr([]string{"*.Block.Example."}))
	if _, ok := f.shouldBlock("10.0.0.8", "ALLOW.EXAMPLE"); ok {
		// allow of a name that is not blocked is still allowed; just ensure no panic
	}
	if _, ok := f.shouldBlock("10.0.0.8", "WWW.BLOCK.EXAMPLE."); !ok {
		t.Fatal("custom block must match case-insensitively with a trailing dot")
	}
	f.ApplyPeerShield([]string{"10.0.0.8/32"}, PresetStandard, &ShieldPolicy{
		Explicit: true, BlockMalicious: true, BlockAds: true,
	})
	if _, ok := f.shouldBlock("10.0.0.8", "sub.allow.example."); ok {
		t.Fatal("stored allow rule must be normalized")
	}
}

func TestCustomRulesSurviveCategoryUpdateAndClear(t *testing.T) {
	f := customTestForwarder()
	f.SetPeerCustomRules([]string{"10.0.0.8/32"}, nil, ptr([]string{"custom.example"}))
	f.ApplyPeerShield([]string{"10.0.0.8/32"}, PresetStandard, &ShieldPolicy{Explicit: true, BlockMalicious: true})
	if _, ok := f.shouldBlock("10.0.0.8", "custom.example"); !ok {
		t.Fatal("category update must not drop custom rules")
	}
	f.SetPeerCustomRules([]string{"10.0.0.8/32"}, ptr([]string{"x.example"}), nil)
	if _, ok := f.shouldBlock("10.0.0.8", "custom.example"); !ok {
		t.Fatal("nil block pointer must leave the block list unchanged")
	}
	f.SetPeerCustomRules([]string{"10.0.0.8/32"}, nil, ptr([]string{}))
	if _, ok := f.shouldBlock("10.0.0.8", "custom.example"); ok {
		t.Fatal("empty block list must clear custom blocks")
	}
	f.SetPeerCustomRules([]string{"10.0.0.8/32"}, nil, ptr([]string{"custom.example"}))
	f.ClearPeerPresets([]string{"10.0.0.8/32"})
	if _, ok := f.shouldBlock("10.0.0.8", "custom.example"); ok {
		t.Fatal("removing a peer must drop its custom rules")
	}
}
