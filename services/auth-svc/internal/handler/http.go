package handler

import (
	"encoding/json"
	"fmt"
	"net"
	"net/http"
	"strings"
	"time"

	"github.com/veritasvpn/lib/logging"
	"github.com/veritasvpn/services/auth-svc/internal/service"
	"go.uber.org/zap"
)

type HTTPHandler struct {
	log     *logging.Logger
	service *service.AuthService
	corsMap map[string]struct{}
}

func NewHTTPHandler(log *logging.Logger, svc *service.AuthService, corsOrigins []string) *HTTPHandler {
	m := make(map[string]struct{}, len(corsOrigins))
	for _, o := range corsOrigins {
		m[o] = struct{}{}
	}
	return &HTTPHandler{log: log, service: svc, corsMap: m}
}

func clientIP(r *http.Request) string {
	// Trust X-Real-IP only — nginx sets it from the Cloudflare tunnel hop.
	// Do not read CF-Connecting-IP / X-Forwarded-For here; clients can spoof them.
	if value := strings.TrimSpace(strings.Split(r.Header.Get("X-Real-IP"), ",")[0]); value != "" {
		return value
	}
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil {
		return r.RemoteAddr
	}
	return host
}

func (h *HTTPHandler) verifyTurnstileIfRequired(w http.ResponseWriter, r *http.Request, token string) bool {
	// When Turnstile is configured, every register path must present a valid token.
	// Origin / X-Veritas-Client are telemetry only — they must not gate enforcement.
	if !h.service.TurnstileEnabled() {
		return true
	}

	origin := strings.TrimSpace(r.Header.Get("Origin"))
	client := strings.ToLower(strings.TrimSpace(r.Header.Get("X-Veritas-Client")))
	if err := h.service.VerifyTurnstile(r.Context(), token, clientIP(r)); err != nil {
		h.log.Warn("turnstile verification failed",
			zap.String("origin", origin),
			zap.String("client", client),
			zap.Error(err),
		)
		writeHTTPError(w, http.StatusBadRequest, "security check failed; complete the check and try again")
		return false
	}
	return true
}

const (
	signInTurnstileThreshold = 3
	signInRateLimit          = 10
)

// classifySignInAttempts keeps a shared network protected from high-volume
// guessing without making unrelated people on that network complete a
// challenge. Turnstile is a step-up for repeated attempts on one identity;
// the IP counter remains a separate hard abuse limit.
func classifySignInAttempts(ipAttempts, identityAttempts int64) (rateLimited, turnstileRequired bool) {
	if ipAttempts > signInRateLimit || identityAttempts > signInRateLimit {
		return true, false
	}
	return false, identityAttempts > signInTurnstileThreshold
}

// requireTurnstileForSignIn applies a risk step-up rather than challenging
// every normal sign-in. Registration, anonymous account creation,
// and sensitive account actions continue to call verifyTurnstileIfRequired
// unconditionally. Repeated attempts are still capped by the shared IP and
// identity hard limits.
func (h *HTTPHandler) requireTurnstileForSignIn(w http.ResponseWriter, r *http.Request, token, ipKey, identityKey string) bool {
	ipAttempts := h.service.RateLimitCount(r.Context(), ipKey, time.Minute, signInRateLimit+1)
	identityAttempts := h.service.RateLimitCount(r.Context(), identityKey, time.Minute, signInRateLimit+1)
	rateLimited, turnstileRequired := classifySignInAttempts(ipAttempts, identityAttempts)
	if rateLimited {
		writeHTTPError(w, http.StatusTooManyRequests, "too many sign-in attempts; try again later")
		return false
	}
	// A deployment may intentionally have Turnstile disabled (for example in a
	// local environment), but its hard anti-brute-force rate limit must remain
	// active.
	if !h.service.TurnstileEnabled() {
		return true
	}
	if !turnstileRequired {
		return true
	}
	if strings.TrimSpace(token) == "" {
		writeHTTPError(w, http.StatusForbidden, "security check required; try signing in again")
		return false
	}
	return h.verifyTurnstileIfRequired(w, r, token)
}

func (h *HTTPHandler) RegisterRoutes(mux *http.ServeMux) {
	mux.HandleFunc("/healthz", h.handleHealth)
	mux.HandleFunc("/api/v1/auth/tool-limit", h.handleToolLimit)
	mux.HandleFunc("/api/v1/auth/tool-count", h.handleToolCount)
	mux.HandleFunc("/api/v1/auth/register", h.withCORS(h.handleRegister))
	mux.HandleFunc("/api/v1/auth/signin", h.withCORS(h.handleSignIn))
	mux.HandleFunc("/api/v1/auth/verify-email", h.withCORS(h.handleVerifyEmail))
	mux.HandleFunc("/api/v1/auth/resend-verification", h.withCORS(h.handleResendVerification))
	mux.HandleFunc("/api/v1/auth/refresh", h.withCORS(h.handleRefresh))
	mux.HandleFunc("/api/v1/auth/validate", h.withCORS(h.handleValidate))
	mux.HandleFunc("/api/v1/auth/me", h.withCORS(h.handleMe))
	mux.HandleFunc("/api/v1/auth/account", h.withCORS(h.handleDeleteAccount))
	mux.HandleFunc("/api/v1/auth/reset-password", h.withCORS(h.handleResetPassword))
	mux.HandleFunc("/api/v1/auth/complete-reset", h.withCORS(h.handleCompleteReset))
	mux.HandleFunc("/api/v1/auth/register-anonymous", h.withCORS(h.handleRegisterAnonymous))
	mux.HandleFunc("/api/v1/auth/signin-account", h.withCORS(h.handleSignInAccount))
	mux.HandleFunc("/api/v1/auth/download-account", h.withCORS(h.handleDownloadAccount))
	mux.HandleFunc("/api/v1/auth/logout-all", h.withCORS(h.handleLogoutAll))
	mux.HandleFunc("/api/v1/auth/logout", h.withCORS(h.handleLogout))
}

func (h *HTTPHandler) handleHealth(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(map[string]string{"status": "ok"})
}

func (h *HTTPHandler) withCORS(next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		origin := strings.TrimSpace(r.Header.Get("Origin"))
		if origin != "" && h.originAllowedForCookies(origin) {
			w.Header().Set("Access-Control-Allow-Origin", origin)
			w.Header().Set("Vary", "Origin")
			w.Header().Set("Access-Control-Allow-Credentials", "true")
			w.Header().Set("Access-Control-Allow-Headers", "Authorization, Content-Type, X-Veritas-Client")
			w.Header().Set("Access-Control-Allow-Methods", "GET, POST, DELETE, OPTIONS")
		}
		if r.Method == http.MethodOptions {
			w.WriteHeader(http.StatusNoContent)
			return
		}
		next(w, r)
	}
}

func (h *HTTPHandler) handleRegister(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeHTTPError(w, http.StatusMethodNotAllowed, "method not allowed")
		return
	}

	var req struct {
		Email          string `json:"email"`
		Password       string `json:"password"`
		TurnstileToken string `json:"turnstile_token"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeHTTPError(w, http.StatusBadRequest, "invalid request body")
		return
	}

	if !h.verifyTurnstileIfRequired(w, r, req.TurnstileToken) {
		return
	}

	normalizedEmail := strings.ToLower(strings.TrimSpace(req.Email))
	if h.service.RateLimited(r.Context(), "email-register-ip:"+clientIP(r), 20, time.Hour) ||
		h.service.RateLimited(r.Context(), "email-register-address:"+normalizedEmail, 10, time.Hour) {
		writeHTTPError(w, http.StatusTooManyRequests, "too many registration attempts; wait a few minutes and try again")
		return
	}

	emailAddr, err := h.service.RegisterPendingEmail(r.Context(), req.Email, req.Password)
	if err != nil {
		h.log.Warn("register failed", zap.Error(err))
		writeHTTPError(w, http.StatusBadRequest, service.ClientMessage(err, "registration failed"))
		return
	}
	writeHTTPJSON(w, http.StatusCreated, map[string]interface{}{
		"verification_required": true, "email": emailAddr,
		"message": "Check your inbox to verify your email before signing in.",
	})
}

func (h *HTTPHandler) handleVerifyEmail(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeHTTPError(w, http.StatusMethodNotAllowed, "method not allowed")
		return
	}
	var req struct {
		Token string `json:"token"`
	}
	if json.NewDecoder(r.Body).Decode(&req) != nil {
		writeHTTPError(w, http.StatusBadRequest, "invalid request body")
		return
	}
	if err := h.service.VerifyEmail(r.Context(), req.Token); err != nil {
		writeHTTPError(w, http.StatusBadRequest, "invalid or expired verification link")
		return
	}
	writeHTTPJSON(w, http.StatusOK, map[string]interface{}{"verified": true})
}

func (h *HTTPHandler) handleResendVerification(w http.ResponseWriter, r *http.Request) {
	if h.service.RateLimited(r.Context(), "verification-resend:"+clientIP(r), 5, time.Hour) {
		writeHTTPError(w, http.StatusTooManyRequests, "too many resend attempts; try again later")
		return
	}
	if r.Method != http.MethodPost {
		writeHTTPError(w, http.StatusMethodNotAllowed, "method not allowed")
		return
	}
	var req struct {
		Email string `json:"email"`
	}
	if json.NewDecoder(r.Body).Decode(&req) != nil {
		writeHTTPError(w, http.StatusBadRequest, "invalid request body")
		return
	}
	_ = h.service.ResendVerification(r.Context(), req.Email)
	writeHTTPJSON(w, http.StatusOK, map[string]interface{}{"message": "If this address is awaiting verification, a new link has been sent."})
}

func (h *HTTPHandler) handleSignIn(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeHTTPError(w, http.StatusMethodNotAllowed, "method not allowed")
		return
	}

	var req struct {
		Email          string `json:"email"`
		Password       string `json:"password"`
		TurnstileToken string `json:"turnstile_token"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeHTTPError(w, http.StatusBadRequest, "invalid request body")
		return
	}

	normalizedEmail := strings.ToLower(strings.TrimSpace(req.Email))
	if !h.requireTurnstileForSignIn(w, r, req.TurnstileToken,
		"email-signin-ip:"+clientIP(r), "email-signin-address:"+normalizedEmail) {
		return
	}

	accessToken, refreshToken, accountID, expiresAt, err := h.service.SignInWithEmail(r.Context(), req.Email, req.Password)
	if err != nil {
		h.log.Warn("sign in failed", zap.String("email_hash", logging.HashIdentifier(req.Email)), zap.Error(err))
		if strings.Contains(err.Error(), "email_not_verified") {
			writeHTTPError(w, http.StatusForbidden, "verify your email before signing in")
			return
		}
		writeHTTPError(w, http.StatusUnauthorized, "incorrect email or password")
		return
	}
	// A verified credential resets its address-specific risk counter. The IP
	// counter remains to prevent high-volume spraying across many accounts.
	h.service.ClearRateLimit(r.Context(), "email-signin-address:"+normalizedEmail)

	h.writeAuthTokens(w, r, http.StatusOK, accessToken, refreshToken, accountID, expiresAt, map[string]interface{}{
		"email": req.Email,
	})
}

func (h *HTTPHandler) handleRefresh(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeHTTPError(w, http.StatusMethodNotAllowed, "method not allowed")
		return
	}

	var req struct {
		RefreshToken string `json:"refresh_token"`
	}
	_ = json.NewDecoder(r.Body).Decode(&req)

	bodyToken := strings.TrimSpace(req.RefreshToken)
	rt := refreshTokenFromRequest(r, bodyToken)
	if rt == "" {
		writeHTTPError(w, http.StatusUnauthorized, "invalid refresh token")
		return
	}
	// Cookie-only refresh must come from the website client (CSRF mitigation).
	if bodyToken == "" && !h.isWebClient(r) {
		writeHTTPError(w, http.StatusUnauthorized, "invalid refresh token")
		return
	}

	accessToken, refreshToken, expiresAt, err := h.service.RefreshToken(r.Context(), rt)
	if err != nil {
		h.log.Warn("refresh failed", zap.Error(err))
		h.clearRefreshCookie(w, r)
		writeHTTPError(w, http.StatusUnauthorized, "invalid refresh token")
		return
	}

	h.writeAuthTokens(w, r, http.StatusOK, accessToken, refreshToken, "", expiresAt, nil)
}

func (h *HTTPHandler) handleValidate(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeHTTPError(w, http.StatusMethodNotAllowed, "method not allowed")
		return
	}

	token := extractBearer(r)
	if token == "" {
		writeHTTPJSON(w, http.StatusOK, map[string]interface{}{"valid": false})
		return
	}

	claims, err := h.service.ValidateToken(r.Context(), token)
	if err != nil {
		writeHTTPJSON(w, http.StatusOK, map[string]interface{}{"valid": false})
		return
	}
	// The token's tier claim is stale until refresh. Paid features must see
	// the accounts row, and a lookup failure fails closed rather than
	// falling back to that claim.
	acc, err := h.service.GetAccount(r.Context(), claims.AccountID)
	if err != nil {
		writeHTTPJSON(w, http.StatusOK, map[string]interface{}{"valid": false})
		return
	}

	writeHTTPJSON(w, http.StatusOK, map[string]interface{}{
		"valid":      true,
		"account_id": claims.AccountID,
		"tier":       service.EffectiveSubscriptionTier(acc, time.Now()),
	})
}

func (h *HTTPHandler) handleMe(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		writeHTTPError(w, http.StatusMethodNotAllowed, "method not allowed")
		return
	}

	token := extractBearer(r)
	if token == "" {
		writeHTTPError(w, http.StatusUnauthorized, "missing authorization token")
		return
	}

	claims, err := h.service.ValidateToken(r.Context(), token)
	if err != nil {
		writeHTTPError(w, http.StatusUnauthorized, "invalid token")
		return
	}

	acc, err := h.service.GetAccount(r.Context(), claims.AccountID)
	if err != nil {
		writeHTTPError(w, http.StatusNotFound, "account not found")
		return
	}

	writeHTTPJSON(w, http.StatusOK, map[string]interface{}{
		"account_id":     acc.ID,
		"email":          acc.Email,
		"email_verified": acc.Email == nil || acc.EmailVerifiedAt != nil,
		"tier":           acc.SubscriptionTier,
		"status":         acc.AccountStatus,
		"created_at":     acc.CreatedAt.Unix(),
	})
}

func (h *HTTPHandler) handleDeleteAccount(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodDelete {
		writeHTTPError(w, http.StatusMethodNotAllowed, "method not allowed")
		return
	}

	token := extractBearer(r)
	if token == "" {
		writeHTTPError(w, http.StatusUnauthorized, "missing authorization token")
		return
	}

	claims, err := h.service.ValidateToken(r.Context(), token)
	if err != nil {
		writeHTTPError(w, http.StatusUnauthorized, "invalid token")
		return
	}

	var req struct {
		Password       string `json:"password"`
		TurnstileToken string `json:"turnstile_token"`
	}
	_ = json.NewDecoder(r.Body).Decode(&req)

	acc, err := h.service.GetAccount(r.Context(), claims.AccountID)
	if err != nil {
		writeHTTPError(w, http.StatusNotFound, "account not found")
		return
	}
	if acc.Email != nil && strings.TrimSpace(*acc.Email) != "" {
		if strings.TrimSpace(req.Password) == "" {
			writeHTTPError(w, http.StatusBadRequest, "password required to delete account")
			return
		}
		if err := h.service.ConfirmPassword(r.Context(), claims.AccountID, req.Password); err != nil {
			writeHTTPError(w, http.StatusUnauthorized, "incorrect password")
			return
		}
	} else if !h.verifyTurnstileIfRequired(w, r, req.TurnstileToken) {
		return
	}

	if err := h.service.DeleteAccount(r.Context(), claims.AccountID, token); err != nil {
		h.log.Error("delete account failed", zap.String("account_hash", logging.HashIdentifier(claims.AccountID)), zap.Error(err))
		msg := err.Error()
		if strings.Contains(msg, "vpn teardown") || strings.Contains(msg, "teardown") {
			writeHTTPError(w, http.StatusServiceUnavailable, "failed to revoke VPN sessions; try again shortly")
			return
		}
		writeHTTPError(w, http.StatusInternalServerError, "failed to delete account")
		return
	}

	h.clearRefreshCookie(w, r)
	w.WriteHeader(http.StatusNoContent)
}

func (h *HTTPHandler) handleResetPassword(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeHTTPError(w, http.StatusMethodNotAllowed, "method not allowed")
		return
	}

	r.Body = http.MaxBytesReader(w, r.Body, 4096)
	var req struct {
		Email string `json:"email"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeHTTPError(w, http.StatusBadRequest, "invalid request body")
		return
	}

	req.Email = strings.ToLower(strings.TrimSpace(req.Email))
	if len(req.Email) > 254 || !strings.Contains(req.Email, "@") {
		writeHTTPError(w, http.StatusBadRequest, "enter a valid email address")
		return
	}
	if h.service.RateLimited(r.Context(), "password-reset-hour-ip:"+clientIP(r), 10, time.Hour) ||
		h.service.RateLimited(r.Context(), "password-reset-hour-email:"+logging.HashIdentifier(req.Email), 3, time.Hour) {
		w.Header().Set("Retry-After", "3600")
		writeHTTPError(w, http.StatusTooManyRequests, "recovery request limit reached; use the link already in your inbox or try later")
		return
	}
	if h.service.RateLimited(r.Context(), "password-reset-ip:"+clientIP(r), 1, 30*time.Second) ||
		h.service.RateLimited(r.Context(), "password-reset-email:"+logging.HashIdentifier(req.Email), 1, 30*time.Second) {
		writeHTTPError(w, http.StatusTooManyRequests, "please wait 30 seconds before requesting another reset email")
		return
	}

	if err := h.service.RequestPasswordReset(r.Context(), req.Email); err != nil {
		h.log.Warn("password reset request failed", zap.Error(err))
	}

	writeHTTPJSON(w, http.StatusOK, map[string]interface{}{
		"message": "If an account exists with this email, a reset link has been sent.",
	})
}

func (h *HTTPHandler) handleCompleteReset(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeHTTPError(w, http.StatusMethodNotAllowed, "method not allowed")
		return
	}

	r.Body = http.MaxBytesReader(w, r.Body, 4096)
	if h.service.RateLimited(r.Context(), "reset-complete:"+clientIP(r), 10, time.Minute) {
		writeHTTPError(w, http.StatusTooManyRequests, "too many recovery attempts; try later")
		return
	}
	var req struct {
		Token       string `json:"token"`
		NewPassword string `json:"new_password"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeHTTPError(w, http.StatusBadRequest, "invalid request body")
		return
	}

	if err := h.service.ResetPassword(r.Context(), req.Token, req.NewPassword); err != nil {
		h.log.Warn("reset password failed", zap.Error(err))
		writeHTTPError(w, http.StatusBadRequest, service.ClientMessage(err, "failed to reset password"))
		return
	}

	writeHTTPJSON(w, http.StatusOK, map[string]interface{}{"success": true})
}

func (h *HTTPHandler) handleRegisterAnonymous(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeHTTPError(w, http.StatusMethodNotAllowed, "method not allowed")
		return
	}

	var req struct {
		TurnstileToken string `json:"turnstile_token"`
	}
	_ = json.NewDecoder(r.Body).Decode(&req)

	if !h.verifyTurnstileIfRequired(w, r, req.TurnstileToken) {
		return
	}

	if h.service.RateLimited(r.Context(), "anonymous-register:"+clientIP(r), 20, time.Hour) {
		writeHTTPError(w, http.StatusTooManyRequests, "too many registration attempts; try again later")
		return
	}

	accessToken, refreshToken, accountID, expiresAt, err := h.service.RegisterAnonymous(r.Context())
	if err != nil {
		h.log.Error("anonymous register failed", zap.Error(err))
		writeHTTPError(w, http.StatusInternalServerError, "failed to create account")
		return
	}

	h.writeAuthTokens(w, r, http.StatusCreated, accessToken, refreshToken, accountID, expiresAt, nil)
}

func (h *HTTPHandler) handleDownloadAccount(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		writeHTTPError(w, http.StatusMethodNotAllowed, "method not allowed")
		return
	}

	token := extractBearer(r)
	if token == "" {
		writeHTTPError(w, http.StatusUnauthorized, "missing authorization token")
		return
	}

	claims, err := h.service.ValidateToken(r.Context(), token)
	if err != nil {
		writeHTTPError(w, http.StatusUnauthorized, "invalid token")
		return
	}

	content := fmt.Sprintf("VeritasVPN Account ID\n\n%s\n\nSave this file — it is the only way to recover your account.\n", claims.AccountID)

	w.Header().Set("Content-Type", "text/plain")
	w.Header().Set("Content-Disposition", fmt.Sprintf(`attachment; filename="veritasvpn-account.txt"`))
	w.Header().Set("Content-Length", fmt.Sprintf("%d", len(content)))
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write([]byte(content))
}

func (h *HTTPHandler) handleLogoutAll(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeHTTPError(w, http.StatusMethodNotAllowed, "method not allowed")
		return
	}

	if h.service.RateLimited(r.Context(), "logout-all:"+clientIP(r), 5, time.Minute) {
		writeHTTPError(w, http.StatusTooManyRequests, "too many logout attempts; try again later")
		return
	}

	token := extractBearer(r)
	if token == "" {
		writeHTTPError(w, http.StatusUnauthorized, "missing authorization token")
		return
	}

	claims, err := h.service.ValidateToken(r.Context(), token)
	if err != nil {
		writeHTTPError(w, http.StatusUnauthorized, "invalid token")
		return
	}

	var req struct {
		Password       string `json:"password"`
		TurnstileToken string `json:"turnstile_token"`
	}
	_ = json.NewDecoder(r.Body).Decode(&req)

	acc, err := h.service.GetAccount(r.Context(), claims.AccountID)
	if err != nil {
		writeHTTPError(w, http.StatusNotFound, "account not found")
		return
	}
	e2eAuthorized := h.service.VerifyE2EAuth(
		claims.AccountID,
		r.Header.Get("X-Veritas-E2E-Timestamp"),
		r.Header.Get("X-Veritas-E2E-Signature"),
	)
	if !e2eAuthorized {
		if acc.Email != nil && strings.TrimSpace(*acc.Email) != "" {
			if strings.TrimSpace(req.Password) == "" {
				writeHTTPError(w, http.StatusBadRequest, "password required to sign out all sessions")
				return
			}
			if err := h.service.ConfirmPassword(r.Context(), claims.AccountID, req.Password); err != nil {
				writeHTTPError(w, http.StatusUnauthorized, "incorrect password")
				return
			}
		} else if !h.verifyTurnstileIfRequired(w, r, req.TurnstileToken) {
			return
		}
	}

	if err := h.service.LogoutAllSessions(r.Context(), claims.AccountID, token); err != nil {
		h.log.Error("logout-all failed", zap.String("account_hash", logging.HashIdentifier(claims.AccountID)), zap.Error(err))
		writeHTTPError(w, http.StatusInternalServerError, "failed to logout all sessions")
		return
	}

	h.clearRefreshCookie(w, r)
	writeHTTPJSON(w, http.StatusOK, map[string]interface{}{"ok": true})
}

func (h *HTTPHandler) handleLogout(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeHTTPError(w, http.StatusMethodNotAllowed, "method not allowed")
		return
	}
	var req struct {
		RefreshToken string `json:"refresh_token"`
	}
	_ = json.NewDecoder(r.Body).Decode(&req)
	rt := refreshTokenFromRequest(r, req.RefreshToken)
	if rt == "" {
		h.clearRefreshCookie(w, r)
		writeHTTPJSON(w, http.StatusOK, map[string]interface{}{"ok": true})
		return
	}
	// Cookie-only logout must come from the website client (CSRF mitigation).
	if strings.TrimSpace(req.RefreshToken) == "" && !h.isWebClient(r) {
		writeHTTPError(w, http.StatusUnauthorized, "unauthorized")
		return
	}
	if err := h.service.LogoutSession(r.Context(), rt); err != nil {
		h.log.Warn("logout failed", zap.Error(err))
	}
	h.clearRefreshCookie(w, r)
	writeHTTPJSON(w, http.StatusOK, map[string]interface{}{"ok": true})
}

func (h *HTTPHandler) handleSignInAccount(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeHTTPError(w, http.StatusMethodNotAllowed, "method not allowed")
		return
	}

	var req struct {
		AccountID      string `json:"account_id"`
		TurnstileToken string `json:"turnstile_token"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeHTTPError(w, http.StatusBadRequest, "invalid request body")
		return
	}

	if !h.requireTurnstileForSignIn(w, r, req.TurnstileToken,
		"signin-account-ip:"+clientIP(r), "signin-account-id:"+strings.ToLower(strings.TrimSpace(req.AccountID))) {
		return
	}

	accessToken, refreshToken, accountID, expiresAt, err := h.service.SignInWithAccountID(r.Context(), req.AccountID)
	if err != nil {
		h.log.Warn("account sign in failed", zap.Error(err))
		writeHTTPError(w, http.StatusUnauthorized, "invalid account ID")
		return
	}
	h.service.ClearRateLimit(r.Context(), "signin-account-id:"+strings.ToLower(strings.TrimSpace(req.AccountID)))

	h.writeAuthTokens(w, r, http.StatusOK, accessToken, refreshToken, accountID, expiresAt, nil)
}

func extractBearer(r *http.Request) string {
	auth := r.Header.Get("Authorization")
	if !strings.HasPrefix(auth, "Bearer ") {
		return ""
	}
	return strings.TrimSpace(strings.TrimPrefix(auth, "Bearer "))
}

func writeHTTPJSON(w http.ResponseWriter, status int, data interface{}) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(data)
}

func writeHTTPError(w http.ResponseWriter, status int, message string) {
	writeHTTPJSON(w, status, map[string]string{"error": message})
}
