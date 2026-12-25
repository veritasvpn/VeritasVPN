package handler

import (
	"encoding/json"
	"errors"
	"net/http"
	"strings"

	"github.com/veritasvpn/lib/logging"
	"github.com/veritasvpn/services/wg-manager/internal/service"
	"github.com/veritasvpn/services/wg-manager/internal/shieldrules"
)

// handleShieldRules serves GET and POST /api/v1/wg/shield/rules and
// DELETE /api/v1/wg/shield/rules/{id}. Premium only.
func (h *HTTPHandler) handleShieldRules(w http.ResponseWriter, r *http.Request) {
	accountID, tier, err := h.accountFromRequest(r)
	if err != nil {
		writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "invalid token"})
		return
	}
	rest := strings.Trim(strings.TrimPrefix(r.URL.Path, "/api/v1/wg/shield/rules"), "/")
	switch {
	case r.Method == http.MethodGet && rest == "":
		rules, err := h.svc.ListShieldRules(r.Context(), accountID, tier)
		if err != nil {
			h.writeShieldRuleError(w, accountID, err)
			return
		}
		writeJSON(w, http.StatusOK, map[string]interface{}{"rules": rules, "limit": shieldrules.MaxRulesPerUser})
	case r.Method == http.MethodPost && rest == "":
		var req struct {
			Domain string `json:"domain"`
			Kind   string `json:"kind"`
		}
		if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096)).Decode(&req); err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Enter a domain like example.com.", "code": "invalid_domain"})
			return
		}
		rule, err := h.svc.SaveShieldRule(r.Context(), accountID, tier, req.Domain, req.Kind)
		if err != nil {
			h.writeShieldRuleError(w, accountID, err)
			return
		}
		writeJSON(w, http.StatusOK, rule)
	case r.Method == http.MethodDelete && rest != "" && !strings.Contains(rest, "/"):
		if err := h.svc.DeleteShieldRule(r.Context(), accountID, tier, rest); err != nil {
			h.writeShieldRuleError(w, accountID, err)
			return
		}
		w.WriteHeader(http.StatusNoContent)
	default:
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
	}
}

func (h *HTTPHandler) writeShieldRuleError(w http.ResponseWriter, accountID string, err error) {
	if errors.Is(err, service.ErrShieldRulesPremium) {
		writeJSON(w, http.StatusForbidden, map[string]string{"error": "Custom rules are part of Premium.", "code": "premium_required"})
		return
	}
	if v, ok := shieldrules.IsValidation(err); ok {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": v.Message, "code": v.Code})
		return
	}
	if errors.Is(err, service.ErrShieldRuleCap) {
		writeJSON(w, http.StatusConflict, map[string]string{"error": "You can save up to 100 custom rules. Delete one to add another.", "code": "rule_limit"})
		return
	}
	if errors.Is(err, service.ErrShieldRuleNotFound) {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "That rule no longer exists.", "code": "rule_not_found"})
		return
	}
	h.log.Error("shield rules request failed", "account_hash", logging.HashIdentifier(accountID), "error", err)
	writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Could not update custom rules. Try again.", "code": "rules_unavailable"})
}
