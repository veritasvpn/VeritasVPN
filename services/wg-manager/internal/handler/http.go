package handler

import (
	"context"
	"encoding/json"
	"net"
	"net/http"
	"strings"
	"time"
	"unicode"

	"errors"

	"github.com/jackc/pgx/v5/pgxpool"
	jwtlib "github.com/veritasvpn/lib/jwt"
	"github.com/veritasvpn/lib/logging"
	"github.com/veritasvpn/lib/tokenhash"
	"github.com/veritasvpn/services/wg-manager/internal/entitlement"
	"github.com/veritasvpn/services/wg-manager/internal/hub"
	"github.com/veritasvpn/services/wg-manager/internal/metrics"
	"github.com/veritasvpn/services/wg-manager/internal/model"
	"github.com/veritasvpn/services/wg-manager/internal/repository"
	"github.com/veritasvpn/services/wg-manager/internal/service"
	"github.com/veritasvpn/services/wg-manager/internal/shieldstats"
)

type HTTPHandler struct {
	svc            *service.Service
	hub            *hub.Hub
	pool           *pgxpool.Pool
	redis          *repository.Redis
	metrics        *metrics.Metrics
	jwtManager     *jwtlib.Manager
	log            *logging.Logger
	browserGateway BrowserGateway
}

type BrowserGateway struct {
	Scheme           string `json:"scheme"`
	Host             string `json:"host"`
	Port             int    `json:"port"`
	ExpectedEgressIP string `json:"expected_egress_ip"`
}

func NewHTTPHandler(svc *service.Service, h *hub.Hub, pool *pgxpool.Pool, redis *repository.Redis, m *metrics.Metrics, jwtManager *jwtlib.Manager, log *logging.Logger) *HTTPHandler {
	return &HTTPHandler{
		svc:        svc,
		hub:        h,
		pool:       pool,
		redis:      redis,
		metrics:    m,
		jwtManager: jwtManager,
		log:        log,
	}
}

func (h *HTTPHandler) SetBrowserGateway(gateway BrowserGateway) {
	h.browserGateway = gateway
}

func (h *HTTPHandler) Routes() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("/healthz", h.handleHealth)
	mux.Handle("/metrics", h.metrics.Handler())
	mux.HandleFunc("/api/v1/agents/register", h.handleAgentRegister)
	mux.HandleFunc("/api/v1/agents/heartbeat", h.handleAgentHeartbeat)
	mux.HandleFunc("/api/v1/agents/dns-notices", h.handleDNSNotices)
	mux.HandleFunc("/api/v1/agents/peers/stream", h.handlePeerStream)
	mux.HandleFunc("/api/v1/agents/peers/applied", h.handlePeerApplied)
	mux.HandleFunc("/api/v1/agents/peers/expired", h.handlePeerExpired)
	mux.HandleFunc("/api/v1/wg/peers", h.handlePeers)
	mux.HandleFunc("/api/v1/wg/peers/", h.handlePeerByID)
	mux.HandleFunc("/api/v1/wg/servers", h.handleListServers)
	mux.HandleFunc("/api/v1/wg/browser-gateway", h.handleBrowserGateway)
	mux.HandleFunc("/api/v1/wg/shield/rules", h.handleShieldRules)
	mux.HandleFunc("/api/v1/wg/shield/rules/", h.handleShieldRules)
	return mux
}

// RegisterRoutes mounts the same handlers on an existing mux (auth/billing style).
func (h *HTTPHandler) RegisterRoutes(mux *http.ServeMux) {
	mux.HandleFunc("/healthz", h.handleHealth)
	mux.Handle("/metrics", h.metrics.Handler())
	mux.HandleFunc("/api/v1/agents/register", h.handleAgentRegister)
	mux.HandleFunc("/api/v1/agents/heartbeat", h.handleAgentHeartbeat)
	mux.HandleFunc("/api/v1/agents/dns-notices", h.handleDNSNotices)
	mux.HandleFunc("/api/v1/agents/peers/stream", h.handlePeerStream)
	mux.HandleFunc("/api/v1/agents/peers/applied", h.handlePeerApplied)
	mux.HandleFunc("/api/v1/agents/peers/expired", h.handlePeerExpired)
	mux.HandleFunc("/api/v1/wg/peers", h.handlePeers)
	mux.HandleFunc("/api/v1/wg/peers/", h.handlePeerByID)
	mux.HandleFunc("/api/v1/wg/servers", h.handleListServers)
	mux.HandleFunc("/api/v1/wg/browser-gateway", h.handleBrowserGateway)
	mux.HandleFunc("/api/v1/wg/shield/rules", h.handleShieldRules)
	mux.HandleFunc("/api/v1/wg/shield/rules/", h.handleShieldRules)
}

func (h *HTTPHandler) handleBrowserGateway(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	accountID, tier, err := h.accountFromRequest(r)
	if err != nil {
		writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "invalid token"})
		return
	}
	// The tier claim in the JWT is advisory and outlives a cancelled
	// subscription until the token expires, so resolve it against the
	// authoritative source the same way peer creation does.
	if h.svc.ResolveTier(r.Context(), accountID, tier) != "premium" {
		writeJSON(w, http.StatusForbidden, map[string]string{"error": "premium subscription required"})
		return
	}
	if h.browserGateway.Host == "" || h.browserGateway.ExpectedEgressIP == "" || h.browserGateway.Port <= 0 {
		writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "browser gateway unavailable"})
		return
	}
	writeJSON(w, http.StatusOK, h.browserGateway)
}

func (h *HTTPHandler) handleHealth(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	if h.pool != nil {
		pingCtx, cancel := context.WithTimeout(r.Context(), 2*time.Second)
		err := h.pool.Ping(pingCtx)
		cancel()
		if err != nil {
			if h.metrics != nil {
				h.metrics.PostgresUp.Set(0)
			}
			writeJSON(w, http.StatusServiceUnavailable, map[string]string{"status": "postgres unavailable"})
			return
		}
	}
	if h.metrics != nil {
		h.metrics.PostgresUp.Set(1)
	}
	writeJSON(w, http.StatusOK, map[string]string{"status": "ok"})
}

type registerRequest struct {
	Hostname  string `json:"hostname"`
	PublicKey string `json:"public_key"`
	PublicIP  string `json:"public_ip"`
	WGPort    int32  `json:"wg_port"`
	Region    string `json:"region"`
	City      string `json:"city"`
	Country   string `json:"country"`
	AuthToken string `json:"auth_token"`
	// AgentToken is the node's own token from a previous enrollment. Required to
	// re-register a hostname that is already enrolled; empty on first enrollment.
	AgentToken string `json:"agent_token"`
}

func (h *HTTPHandler) handleAgentRegister(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}

	var req registerRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid json"})
		return
	}
	if req.Hostname == "" || req.PublicKey == "" || req.PublicIP == "" {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "hostname, public_key, and public_ip are required"})
		return
	}
	if req.WGPort == 0 {
		req.WGPort = 51820
	}
	if req.Region == "" {
		req.Region = "local"
	}
	if req.City == "" {
		req.City = "local"
	}
	if req.Country == "" {
		req.Country = "XX"
	}

	srv, agentToken, err := h.svc.RegisterServer(r.Context(), req.Hostname, req.PublicKey, req.PublicIP, req.WGPort, req.Region, req.City, req.Country, req.AuthToken, req.AgentToken)
	if err != nil {
		h.log.Error("agent register failed", "hostname", req.Hostname, "error", err)
		if errors.Is(err, service.ErrAgentUnauthorized) {
			writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "unauthorized"})
			return
		}
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "registration failed"})
		return
	}

	writeJSON(w, http.StatusOK, map[string]interface{}{
		"server_id":   srv.ID,
		"wg_subnet":   srv.WGSubnet,
		"dns_server":  srv.DNSServer,
		"capacity":    srv.Capacity,
		"agent_token": agentToken,
	})
}

type heartbeatRequest struct {
	ServerID               string                       `json:"server_id"`
	PeerCount              int32                        `json:"peer_count"`
	LoadFactor             float64                      `json:"load_factor"`
	RXBytes                int64                        `json:"rx_bytes"`
	TXBytes                int64                        `json:"tx_bytes"`
	DNSBlockedByIP         map[string]uint64            `json:"dns_blocked_by_ip"`
	DNSBlockedByIPCategory map[string]map[string]uint64 `json:"dns_blocked_by_ip_category"`
	PeerHandshakes         map[string]int64             `json:"peer_handshakes"`
}

type dnsNoticesRequest struct {
	ServerID string                          `json:"server_id"`
	Notices  map[string][]shieldstats.Notice `json:"notices"`
}

func (h *HTTPHandler) handleAgentHeartbeat(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}

	var req heartbeatRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid json"})
		return
	}
	if req.ServerID == "" {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "server_id is required"})
		return
	}
	if err := h.requireServerAgentToken(r, req.ServerID); err != nil {
		writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "unauthorized"})
		return
	}

	handshakes := make(map[string]time.Time, len(req.PeerHandshakes))
	now := time.Now().UTC()
	for peerID, unix := range req.PeerHandshakes {
		at := time.Unix(unix, 0).UTC()
		if peerID == "" || unix <= 0 || at.After(now.Add(time.Minute)) || at.Before(time.Date(2020, 1, 1, 0, 0, 0, 0, time.UTC)) {
			continue
		}
		handshakes[peerID] = at
	}
	if err := h.svc.HandleHeartbeat(r.Context(), req.ServerID, req.PeerCount, req.LoadFactor, req.RXBytes, req.TXBytes, req.DNSBlockedByIP, req.DNSBlockedByIPCategory, handshakes); err != nil {
		h.writeError(w, http.StatusInternalServerError, "heartbeat failed", err, "server_id", req.ServerID)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (h *HTTPHandler) handleDNSNotices(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, 32*1024)
	var req dnsNoticesRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid json"})
		return
	}
	if req.ServerID == "" {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "server_id is required"})
		return
	}
	if err := h.requireServerAgentToken(r, req.ServerID); err != nil {
		writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "unauthorized"})
		return
	}
	if len(req.Notices) > 64 {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "too many peers"})
		return
	}
	h.svc.StoreDNSNotices(r.Context(), req.ServerID, req.Notices)
	w.WriteHeader(http.StatusNoContent)
}

func (h *HTTPHandler) handlePeerStream(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}

	serverID := r.URL.Query().Get("server_id")
	if serverID == "" {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "server_id is required"})
		return
	}
	if err := h.requireServerAgentToken(r, serverID); err != nil {
		writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "unauthorized"})
		return
	}

	flusher, ok := w.(http.Flusher)
	if !ok {
		http.Error(w, "streaming unsupported", http.StatusInternalServerError)
		return
	}

	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-cache")
	w.Header().Set("Connection", "keep-alive")
	w.WriteHeader(http.StatusOK)
	flusher.Flush()

	// Catch-up: push existing peers so a reconnecting agent is consistent.
	// Peers stay pending until the agent applies them and calls /peers/applied.
	peers, err := h.svc.ListPeersForServer(r.Context(), serverID)
	if err != nil {
		h.log.Warn("failed listing peers for stream catch-up", "server_id", serverID, "error", err)
	} else {
		for _, p := range peers {
			psk := ""
			if p.PresharedKey != nil {
				psk = *p.PresharedKey
			}
			update := hub.PeerUpdate{
				Action:       "ADD",
				PeerID:       p.ID,
				PublicKey:    p.Pubkey,
				PresharedKey: psk,
				AllowedIPs:   p.AllowedIPs,
				ShieldPreset: entitlement.NormalizeShieldPreset(p.ShieldPreset),
				ShieldPolicy: shieldPolicyWire(&p),
				Persistent:   p.IsPersistent,
			}
			if allow, block, rulesErr := h.svc.CustomShieldLists(r.Context(), p.AccountID); rulesErr == nil {
				update.CustomAllow = &allow
				update.CustomBlock = &block
			}
			line, encErr := hub.EncodeSSE(update)
			if encErr != nil {
				continue
			}
			_, _ = w.Write(line)
			flusher.Flush()
		}
	}

	updates, unsubscribe := h.hub.Subscribe(serverID)
	defer unsubscribe()

	ticker := time.NewTicker(15 * time.Second)
	defer ticker.Stop()

	ctx := r.Context()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			_, _ = w.Write([]byte(": keepalive\n\n"))
			flusher.Flush()
		case update, ok := <-updates:
			if !ok {
				return
			}
			line, encErr := hub.EncodeSSE(update)
			if encErr != nil {
				continue
			}
			if _, err := w.Write(line); err != nil {
				return
			}
			flusher.Flush()
		}
	}
}

type peerAppliedRequest struct {
	PeerID   string `json:"peer_id"`
	ServerID string `json:"server_id"`
}

func (h *HTTPHandler) handlePeerExpired(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	var req peerAppliedRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid json"})
		return
	}
	if req.PeerID == "" || req.ServerID == "" {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "peer_id and server_id are required"})
		return
	}
	if err := h.requireServerAgentToken(r, req.ServerID); err != nil {
		writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "unauthorized"})
		return
	}
	if err := h.svc.ExpirePeer(r.Context(), req.ServerID, req.PeerID); err != nil {
		if errors.Is(err, service.ErrPersistentPeerExpiry) {
			// 409 keeps the agent from removing the peer locally: it only
			// removes a stale peer after wg-manager answers 200 or 204.
			h.log.Info("stale expiry refused for persistent peer", "peer_hash", logging.HashIdentifier(req.PeerID), "server_id", req.ServerID)
			writeJSON(w, http.StatusConflict, map[string]string{"error": "persistent peer is exempt from stale expiry", "code": "persistent_peer"})
			return
		}
		h.writeError(w, http.StatusConflict, "stale peer expiry failed", err, "peer_hash", logging.HashIdentifier(req.PeerID), "server_id", req.ServerID)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (h *HTTPHandler) handlePeerApplied(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}

	var req peerAppliedRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid json"})
		return
	}
	if req.PeerID == "" || req.ServerID == "" {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "peer_id and server_id are required"})
		return
	}
	if err := h.requireServerAgentToken(r, req.ServerID); err != nil {
		writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "unauthorized"})
		return
	}

	if err := h.svc.MarkPeerActive(r.Context(), req.PeerID, req.ServerID); err != nil {
		h.writeError(w, http.StatusBadRequest, "mark peer active failed", err, "peer_hash", logging.HashIdentifier(req.PeerID))
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

type createPeerRequest struct {
	PublicKey       string          `json:"public_key"`
	DeviceID        string          `json:"device_id"`
	DeviceName      string          `json:"device_name"`
	DevicePlatform  string          `json:"device_platform"`
	DeviceModel     string          `json:"device_model"`
	DeviceOSVersion string          `json:"device_os_version"`
	ClientVersion   string          `json:"client_version"`
	Region          string          `json:"region"`
	ShieldPreset    string          `json:"shield_preset"`
	Shield          json.RawMessage `json:"shield"`
	// Persistent marks a router or other manually imported WireGuard config
	// that stale-peer cleanup must never expire. Only this explicit flag sets
	// the server-side column; device_platform is display-only and ignored.
	Persistent bool `json:"persistent"`
}

// deviceMetadata is intentionally limited to a few display fields. It is
// client-provided, not an identity proof, and excludes hardware IDs, serials,
// network identifiers and location data.
type deviceMetadata struct {
	DeviceName      *string `json:"device_name"`
	DevicePlatform  *string `json:"device_platform"`
	DeviceModel     *string `json:"device_model"`
	DeviceOSVersion *string `json:"device_os_version"`
	ClientVersion   *string `json:"client_version"`
}

func cleanDeviceText(raw string, limit int) string {
	value := strings.Map(func(r rune) rune {
		if unicode.IsControl(r) {
			return -1
		}
		return r
	}, strings.TrimSpace(raw))
	runes := []rune(value)
	if len(runes) > limit {
		return string(runes[:limit])
	}
	return value
}

func cleanedCreateDeviceMetadata(req createPeerRequest) (name, platform, model, osVersion, clientVersion string) {
	return cleanDeviceText(req.DeviceName, 80), cleanDeviceText(req.DevicePlatform, 32),
		cleanDeviceText(req.DeviceModel, 100), cleanDeviceText(req.DeviceOSVersion, 48), cleanDeviceText(req.ClientVersion, 48)
}

func peerResponse(peer *model.Peer) map[string]interface{} {
	var lastHandshake interface{}
	if peer.LastHandshakeAt != nil {
		lastHandshake = peer.LastHandshakeAt.Unix()
	}
	return map[string]interface{}{
		"id": peer.ID, "assigned_ip": peer.AssignedIP, "shield_preset": peer.ShieldPreset,
		"shield":      shieldJSON(peer),
		"device_name": peer.DeviceName, "device_platform": peer.DevicePlatform,
		"device_model": peer.DeviceModel, "device_os_version": peer.DeviceOSVersion,
		"client_version": peer.ClientVersion, "last_handshake_at": lastHandshake,
		"persistent": peer.IsPersistent,
	}
}

func noticesOrEmpty(in []shieldstats.Notice) []shieldstats.Notice {
	if in == nil {
		return []shieldstats.Notice{}
	}
	return in
}

// putShieldListFields attaches the account counters and this peer's name buffer
// to one GET /api/v1/wg/peers element. A nil buffer is an empty JSON array.
func putShieldListFields(dst map[string]interface{}, blocks map[string]interface{}, notices []shieldstats.Notice) {
	dst["shield_blocks"] = blocks
	dst["shield_notices"] = noticesOrEmpty(notices)
}

func shieldJSON(peer *model.Peer) map[string]bool {
	flags := entitlement.EffectiveFlags(peer.ShieldPolicySet, peer.ShieldBlockMalicious, peer.ShieldBlockAds, peer.ShieldBlockAdult, peer.ShieldBlockTrackers, peer.ShieldPreset)
	return map[string]bool{
		"block_malicious": flags.BlockMalicious,
		"block_ads":       flags.BlockAds,
		"block_adult":     flags.BlockAdult,
		"block_trackers":  flags.BlockTrackers,
	}
}

func shieldJSONFromConfig(cfg *service.PeerConfig) map[string]bool {
	flags := entitlement.EffectiveFlags(cfg.ShieldPolicySet, cfg.ShieldBlockMalicious, cfg.ShieldBlockAds, cfg.ShieldBlockAdult, cfg.ShieldBlockTrackers, cfg.ShieldPreset)
	return map[string]bool{
		"block_malicious": flags.BlockMalicious,
		"block_ads":       flags.BlockAds,
		"block_adult":     flags.BlockAdult,
		"block_trackers":  flags.BlockTrackers,
	}
}

func shieldPolicyWire(peer *model.Peer) *hub.ShieldPolicy {
	if peer == nil || !peer.ShieldPolicySet {
		return nil
	}
	return &hub.ShieldPolicy{
		Explicit:       true,
		BlockMalicious: peer.ShieldBlockMalicious,
		BlockAds:       peer.ShieldBlockAds,
		BlockAdult:     peer.ShieldBlockAdult,
		BlockTrackers:  peer.ShieldBlockTrackers,
	}
}

func parseOptionalShield(raw json.RawMessage) (*entitlement.ShieldFlags, error) {
	if len(bytesTrimSpace(raw)) == 0 || string(bytesTrimSpace(raw)) == "null" {
		return nil, nil
	}
	flags, err := entitlement.ParseShieldFlags(raw)
	if err != nil {
		return nil, err
	}
	return &flags, nil
}

func bytesTrimSpace(raw []byte) []byte {
	return []byte(strings.TrimSpace(string(raw)))
}

func (h *HTTPHandler) handlePeers(w http.ResponseWriter, r *http.Request) {
	accountID, tier, err := h.accountFromRequest(r)
	if err != nil {
		h.writeError(w, http.StatusUnauthorized, "unauthorized", err)
		return
	}

	switch r.Method {
	case http.MethodPost:
		var req createPeerRequest
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid json"})
			return
		}
		if req.PublicKey == "" {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "public_key is required"})
			return
		}
		name, platform, deviceModel, osVersion, clientVersion := cleanedCreateDeviceMetadata(req)
		shield, err := parseOptionalShield(req.Shield)
		if err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
			return
		}
		cfg, err := h.svc.CreatePeer(r.Context(), accountID, tier, req.PublicKey, req.DeviceID, name, platform, deviceModel, osVersion, clientVersion, req.Region, clientIPFromRequest(r), req.ShieldPreset, shield, req.Persistent)
		if err != nil {
			if errors.Is(err, service.ErrPersistentPeer) {
				h.log.Warn("create peer refused: would replace a persistent peer", "account_hash", logging.HashIdentifier(accountID))
				writeJSON(w, http.StatusConflict, map[string]string{"error": "this device id belongs to a router or manual config; delete it from the account page or use a different device id", "code": "persistent_peer_conflict"})
				return
			}
			var planErr *entitlement.PlanError
			if errors.As(err, &planErr) {
				h.log.Warn("create peer denied by plan", "account_hash", logging.HashIdentifier(accountID), "tier", tier, "code", planErr.Code)
				writeJSON(w, http.StatusForbidden, map[string]string{"error": planErr.Message, "code": planErr.Code})
				return
			}
			h.writeError(w, http.StatusBadRequest, "create peer failed", err, "account_hash", logging.HashIdentifier(accountID))
			return
		}
		writeJSON(w, http.StatusOK, map[string]interface{}{
			"peer_id":              cfg.PeerID,
			"server_id":            cfg.ServerID,
			"server_hostname":      cfg.ServerHostname,
			"server_public_key":    cfg.ServerPublicKey,
			"server_endpoint":      cfg.ServerEndpoint,
			"server_endpoint_lan":  cfg.ServerEndpointLAN,
			"server_endpoint_wan":  cfg.ServerEndpointWAN,
			"stealth_endpoint":     cfg.StealthEndpoint,
			"stealth_available":    cfg.StealthAvailable,
			"stealth_path_prefix":  cfg.StealthPathPrefix,
			"assigned_ip":          cfg.AssignedIP,
			"address":              cfg.AssignedIP,
			"dns_server":           cfg.DNSServer,
			"preshared_key":        cfg.PresharedKey,
			"allowed_ips":          cfg.ClientAllowedIPs,
			"client_allowed_ips":   cfg.ClientAllowedIPs,
			"persistent_keepalive": cfg.PersistentKeepaliveSec,
			"device_id":            cfg.DeviceID,
			"device_name":          cfg.DeviceName,
			"device_platform":      cfg.DevicePlatform,
			"device_model":         cfg.DeviceModel,
			"device_os_version":    cfg.DeviceOSVersion,
			"client_version":       cfg.ClientVersion,
			"shield_preset":        cfg.ShieldPreset,
			"shield":               shieldJSONFromConfig(cfg),
			"persistent":           cfg.IsPersistent,
		})
	case http.MethodGet:
		peers, err := h.svc.ListPeers(r.Context(), accountID)
		if err != nil {
			h.writeError(w, http.StatusInternalServerError, "list peers failed", err, "account_hash", logging.HashIdentifier(accountID))
			return
		}
		now := time.Now().UTC()
		today, week := h.svc.AccountShieldBlocks(r.Context(), accountID, now)
		blocks := map[string]interface{}{"today": today, "week": week}
		out := make([]map[string]interface{}, 0, len(peers))
		for _, p := range peers {
			var expiresAt interface{}
			if p.ExpiresAt != nil {
				expiresAt = p.ExpiresAt.Unix()
			}
			peerJSON := map[string]interface{}{
				"id":                p.ID,
				"account_id":        p.AccountID,
				"server_id":         p.ServerID,
				"device_id":         p.DeviceID,
				"pubkey":            p.Pubkey,
				"allowed_ips":       p.AllowedIPs,
				"assigned_ip":       p.AssignedIP,
				"status":            p.Status,
				"shield_preset":     entitlement.NormalizeShieldPreset(p.ShieldPreset),
				"shield":            shieldJSON(&p),
				"device_name":       p.DeviceName,
				"device_platform":   p.DevicePlatform,
				"device_model":      p.DeviceModel,
				"device_os_version": p.DeviceOSVersion,
				"client_version":    p.ClientVersion,
				"created_at":        p.CreatedAt.Unix(),
				"last_handshake_at": func() interface{} {
					if p.LastHandshakeAt == nil {
						return nil
					}
					return p.LastHandshakeAt.Unix()
				}(),
				"expires_at":        expiresAt,
				"persistent":        p.IsPersistent,
				"dns_blocked_count": h.svc.DNSBlockedCount(r.Context(), p.AssignedIP),
			}
			putShieldListFields(peerJSON, blocks, h.svc.DNSNoticesForPeer(r.Context(), &p, now))
			out = append(out, peerJSON)
		}
		writeJSON(w, http.StatusOK, map[string]interface{}{"peers": out})
	default:
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
	}
}

func (h *HTTPHandler) handlePeerByID(w http.ResponseWriter, r *http.Request) {
	accountID, tier, err := h.accountFromRequest(r)
	if err != nil {
		h.writeError(w, http.StatusUnauthorized, "unauthorized", err)
		return
	}

	peerID := strings.TrimPrefix(r.URL.Path, "/api/v1/wg/peers/")
	peerID = strings.Trim(peerID, "/")
	if peerID == "" {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "peer_id is required"})
		return
	}

	switch r.Method {
	case http.MethodDelete:
		if err := h.svc.DeletePeer(r.Context(), peerID, accountID); err != nil {
			h.writeError(w, http.StatusBadRequest, "delete peer failed", err, "peer_hash", logging.HashIdentifier(peerID), "account_hash", logging.HashIdentifier(accountID))
			return
		}
		w.WriteHeader(http.StatusNoContent)
	case http.MethodPatch:
		var req struct {
			ShieldPreset *string         `json:"shield_preset"`
			Shield       json.RawMessage `json:"shield"`
			deviceMetadata
		}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid json"})
			return
		}
		shield, err := parseOptionalShield(req.Shield)
		if err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
			return
		}
		if shield != nil {
			peer, err := h.svc.UpdateShieldPolicy(r.Context(), peerID, accountID, tier, *shield)
			if err != nil {
				var planErr *entitlement.PlanError
				if errors.As(err, &planErr) {
					h.log.Warn("shield update denied by plan", "account_hash", logging.HashIdentifier(accountID), "tier", tier, "code", planErr.Code)
					writeJSON(w, http.StatusForbidden, map[string]string{"error": planErr.Message, "code": planErr.Code})
					return
				}
				h.writeError(w, http.StatusBadRequest, "update shield policy failed", err, "peer_hash", logging.HashIdentifier(peerID), "account_hash", logging.HashIdentifier(accountID))
				return
			}
			writeJSON(w, http.StatusOK, peerResponse(peer))
			return
		}
		if req.ShieldPreset != nil {
			if strings.TrimSpace(*req.ShieldPreset) == "" {
				writeJSON(w, http.StatusBadRequest, map[string]string{"error": "shield_preset is required"})
				return
			}
			peer, err := h.svc.UpdateShieldPreset(r.Context(), peerID, accountID, tier, *req.ShieldPreset)
			if err != nil {
				var planErr *entitlement.PlanError
				if errors.As(err, &planErr) {
					h.log.Warn("shield preset denied by plan", "account_hash", logging.HashIdentifier(accountID), "tier", tier, "code", planErr.Code)
					writeJSON(w, http.StatusForbidden, map[string]string{"error": planErr.Message, "code": planErr.Code})
					return
				}
				h.writeError(w, http.StatusBadRequest, "update shield preset failed", err, "peer_hash", logging.HashIdentifier(peerID), "account_hash", logging.HashIdentifier(accountID))
				return
			}
			writeJSON(w, http.StatusOK, peerResponse(peer))
			return
		}
		if req.DeviceName == nil && req.DevicePlatform == nil && req.DeviceModel == nil && req.DeviceOSVersion == nil && req.ClientVersion == nil {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "device metadata or shield is required"})
			return
		}
		if req.DeviceName != nil {
			value := cleanDeviceText(*req.DeviceName, 80)
			req.DeviceName = &value
		}
		if req.DevicePlatform != nil {
			value := cleanDeviceText(*req.DevicePlatform, 32)
			req.DevicePlatform = &value
		}
		if req.DeviceModel != nil {
			value := cleanDeviceText(*req.DeviceModel, 100)
			req.DeviceModel = &value
		}
		if req.DeviceOSVersion != nil {
			value := cleanDeviceText(*req.DeviceOSVersion, 48)
			req.DeviceOSVersion = &value
		}
		if req.ClientVersion != nil {
			value := cleanDeviceText(*req.ClientVersion, 48)
			req.ClientVersion = &value
		}
		peer, err := h.svc.UpdatePeerMetadata(r.Context(), peerID, accountID, req.DeviceName, req.DevicePlatform, req.DeviceModel, req.DeviceOSVersion, req.ClientVersion)
		if err != nil {
			h.writeError(w, http.StatusBadRequest, "update device metadata failed", err, "peer_hash", logging.HashIdentifier(peerID), "account_hash", logging.HashIdentifier(accountID))
			return
		}
		writeJSON(w, http.StatusOK, peerResponse(peer))
	case http.MethodGet:
		peer, srv, code, err := h.svc.ReadPeerForCheck(r.Context(), peerID, accountID)
		switch code {
		case service.PeerCheckNotFound:
			writeJSON(w, http.StatusNotFound, map[string]string{"error": "peer not found"})
			return
		case service.PeerCheckGone:
			writeJSON(w, http.StatusGone, map[string]string{"error": "peer gone"})
			return
		case service.PeerCheckOK:
			if peer == nil {
				writeJSON(w, http.StatusNotFound, map[string]string{"error": "peer not found"})
				return
			}
		default:
			h.writeError(w, http.StatusInternalServerError, "peer check failed", err, "peer_hash", logging.HashIdentifier(peerID), "account_hash", logging.HashIdentifier(accountID))
			return
		}
		clientIP := clientIPFromRequest(r)
		var expiresAt interface{}
		if peer.ExpiresAt != nil {
			expiresAt = peer.ExpiresAt.Unix()
		}
		peerOut := map[string]interface{}{
			"id":                peer.ID,
			"account_id":        peer.AccountID,
			"server_id":         peer.ServerID,
			"device_id":         peer.DeviceID,
			"pubkey":            peer.Pubkey,
			"allowed_ips":       peer.AllowedIPs,
			"assigned_ip":       peer.AssignedIP,
			"status":            peer.Status,
			"shield_preset":     entitlement.NormalizeShieldPreset(peer.ShieldPreset),
			"shield":            shieldJSON(peer),
			"device_name":       peer.DeviceName,
			"device_platform":   peer.DevicePlatform,
			"device_model":      peer.DeviceModel,
			"device_os_version": peer.DeviceOSVersion,
			"client_version":    peer.ClientVersion,
			"created_at":        peer.CreatedAt.Unix(),
			"last_handshake_at": func() interface{} {
				if peer.LastHandshakeAt == nil {
					return nil
				}
				return peer.LastHandshakeAt.Unix()
			}(),
			"expires_at": expiresAt,
			"persistent": peer.IsPersistent,
		}
		if peer.PresharedKey != nil {
			peerOut["preshared_key"] = *peer.PresharedKey
		}
		resp := map[string]interface{}{"peer": peerOut}
		if srv != nil {
			resp["server"] = map[string]interface{}{
				"id":         srv.ID,
				"hostname":   srv.Hostname,
				"public_ip":  srv.PublicIP,
				"wg_port":    srv.WGPort,
				"public_key": srv.PublicKey,
				"status":     srv.Status,
				"region":     srv.Region,
				"city":       srv.City,
				"country":    srv.Country,
				"dns_server": srv.DNSServer,
			}
			resp["server_endpoint"] = h.svc.ClientEndpoint(srv, clientIP)
			resp["server_endpoint_lan"] = h.svc.ClientEndpointLAN(srv)
			resp["server_endpoint_wan"] = h.svc.ClientEndpointWAN(srv)
			resp["stealth_endpoint"] = h.svc.ClientStealthEndpoint(srv, clientIP)
			resp["stealth_available"] = h.svc.StealthAvailable()
			// stealth_path_prefix is provisioned only on create peer (not GET).
		}
		writeJSON(w, http.StatusOK, resp)
	default:
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
	}
}

func (h *HTTPHandler) handleListServers(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	if _, _, err := h.accountFromRequest(r); err != nil {
		h.writeError(w, http.StatusUnauthorized, "unauthorized", err)
		return
	}
	servers, err := h.svc.ListServers(r.Context())
	if err != nil {
		h.writeError(w, http.StatusInternalServerError, "list servers failed", err)
		return
	}
	clientIP := clientIPFromRequest(r)
	out := make([]map[string]interface{}, 0, len(servers))
	for i := range servers {
		srv := &servers[i]
		out = append(out, listServersPublicView(
			srv,
			h.svc.ClientEndpoint(srv, clientIP),
			h.svc.ClientStealthEndpoint(srv, clientIP),
			h.svc.StealthAvailable(),
			h.svc.ClientEndpointLAN(srv),
			h.svc.ClientEndpointWAN(srv),
		))
	}
	writeJSON(w, http.StatusOK, map[string]interface{}{"servers": out})
}

func (h *HTTPHandler) accountFromRequest(r *http.Request) (accountID, tier string, err error) {
	tokenStr := extractBearer(r)
	if tokenStr == "" {
		return "", "", errUnauthorized("missing bearer token")
	}
	c, err := h.jwtManager.ValidateAccessToken(tokenStr)
	if err != nil {
		return "", "", errUnauthorized("invalid token")
	}
	if h.redis != nil {
		blacklisted, blErr := h.redis.IsTokenBlacklisted(r.Context(), tokenhash.Hash(tokenStr))
		if blErr != nil {
			return "", "", errUnauthorized("token check failed")
		}
		if blacklisted {
			return "", "", errUnauthorized("token revoked")
		}
		version, versionErr := h.redis.GetAccountSessionVersion(r.Context(), c.AccountID)
		if versionErr != nil || version != c.SessionVersion {
			return "", "", errUnauthorized("account sessions revoked")
		}
	}
	return c.AccountID, entitlement.NormalizeTier(c.Tier), nil
}

// requireServerAgentToken verifies the Bearer token matches the per-server agent
// token hash for serverID (constant-time). Rejects missing/cross-server tokens.
func (h *HTTPHandler) requireServerAgentToken(r *http.Request, serverID string) error {
	token := extractBearer(r)
	if token == "" || serverID == "" {
		return errUnauthorized("unauthorized")
	}
	return h.svc.VerifyAgentToken(r.Context(), serverID, token)
}

type unauthorizedError struct{ msg string }

func (e unauthorizedError) Error() string { return e.msg }

func errUnauthorized(msg string) error { return unauthorizedError{msg: msg} }

func extractBearer(r *http.Request) string {
	auth := r.Header.Get("Authorization")
	if !strings.HasPrefix(auth, "Bearer ") {
		return ""
	}
	return strings.TrimSpace(strings.TrimPrefix(auth, "Bearer "))
}

func clientIPFromRequest(r *http.Request) string {
	// Trust X-Real-IP only — nginx sets it from the Cloudflare tunnel hop.
	// Do not read CF-Connecting-IP / X-Forwarded-For; clients can spoof them.
	if value := strings.TrimSpace(strings.Split(r.Header.Get("X-Real-IP"), ",")[0]); value != "" {
		return stripHostPort(value)
	}
	return stripHostPort(r.RemoteAddr)
}

func stripHostPort(v string) string {
	host, _, err := net.SplitHostPort(v)
	if err != nil {
		return v
	}
	return host
}

func writeJSON(w http.ResponseWriter, status int, body interface{}) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(body)
}

// writeError sends a fixed message and keeps err in the logs. Service and
// repository errors wrap pgx, Redis and internal hostnames, which map out the
// backend for anyone probing the API. Client-visible validation happens in the
// handlers above and passes its own literal message to writeJSON.
func (h *HTTPHandler) writeError(w http.ResponseWriter, status int, message string, err error, ctx ...interface{}) {
	if err != nil {
		ctx = append(ctx, "status", status, "error", err)
		if status >= http.StatusInternalServerError {
			h.log.Error(message, ctx...)
		} else {
			h.log.Warn(message, ctx...)
		}
	}
	writeJSON(w, status, map[string]string{"error": message})
}
