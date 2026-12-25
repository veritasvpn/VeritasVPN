package dns

import "strings"

// customRules is one peer's user-defined Shield allow and block domains.
// Entries are stored normalized (lowercase, no trailing dot) and match the
// domain itself and any subdomain.
type customRules struct {
	allow map[string]struct{}
	block map[string]struct{}
}

func normalizeRuleDomain(name string) string {
	name = strings.TrimSpace(name)
	name = strings.TrimPrefix(name, "*.")
	name = strings.TrimSuffix(strings.ToLower(name), ".")
	return name
}

func ruleSet(domains []string) map[string]struct{} {
	out := make(map[string]struct{}, len(domains))
	for _, d := range domains {
		n := normalizeRuleDomain(d)
		if n == "" {
			continue
		}
		out[n] = struct{}{}
	}
	return out
}

// suffixMatch reports whether name equals an entry or is a subdomain of one.
func suffixMatch(set map[string]struct{}, name string) bool {
	if len(set) == 0 {
		return false
	}
	name = normalizeRuleDomain(name)
	for {
		if _, ok := set[name]; ok {
			return true
		}
		i := strings.IndexByte(name, '.')
		if i < 0 {
			return false
		}
		name = name[i+1:]
	}
}

var dohBypassSet = func() map[string]struct{} {
	out := make(map[string]struct{}, len(builtInDoHBypassDomains))
	for _, d := range builtInDoHBypassDomains {
		out[strings.ToLower(d)] = struct{}{}
	}
	return out
}()

func isDoHBypass(name string) bool {
	return suffixMatch(dohBypassSet, name)
}

// SetPeerCustomRules replaces the custom allow and/or block list for the given
// tunnel addresses. A nil pointer leaves that list unchanged; a pointer to an
// empty slice clears it. Category updates do not touch these lists.
func (f *Forwarder) SetPeerCustomRules(cidrs []string, allow, block *[]string) {
	if f == nil || (allow == nil && block == nil) {
		return
	}
	f.policyMu.Lock()
	defer f.policyMu.Unlock()
	if f.customByIP == nil {
		f.customByIP = make(map[string]customRules)
	}
	for _, cidr := range cidrs {
		ip := stripHost(cidr)
		if ip == "" {
			continue
		}
		cur := f.customByIP[ip]
		if allow != nil {
			cur.allow = ruleSet(*allow)
		}
		if block != nil {
			cur.block = ruleSet(*block)
		}
		if len(cur.allow) == 0 && len(cur.block) == 0 {
			delete(f.customByIP, ip)
			continue
		}
		f.customByIP[ip] = cur
	}
}

func (f *Forwarder) customRulesFor(clientIP string) customRules {
	ip := stripHost(clientIP)
	f.policyMu.RLock()
	defer f.policyMu.RUnlock()
	return f.customByIP[ip]
}
