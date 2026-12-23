package service

import (
	"context"
	"crypto/rand"
	"crypto/subtle"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/nats-io/nats.go"
	"github.com/veritasvpn/lib/logging"
	"github.com/veritasvpn/lib/tokenhash"
	"github.com/veritasvpn/services/wg-manager/internal/communicator"
	"github.com/veritasvpn/services/wg-manager/internal/entitlement"
	"github.com/veritasvpn/services/wg-manager/internal/model"
	"github.com/veritasvpn/services/wg-manager/internal/repository"
	"github.com/veritasvpn/services/wg-manager/internal/scheduler"
	"github.com/veritasvpn/services/wg-manager/internal/shieldstats"
)

type PeerConfig struct {
	PeerID                 string
	ServerID               string
	ServerHostname         string
	ServerPublicKey        string
	ServerEndpoint         string
	ServerEndpointLAN      string
	ServerEndpointWAN      string
	StealthEndpoint        string
	StealthAvailable       bool
	StealthPathPrefix      string
	AssignedIP             string
	DNSServer              string
	PresharedKey           string
	AllowedIPs             []string // server-side peer AllowedIPs (client /32)
	ClientAllowedIPs       []string // client tunnel AllowedIPs (full tunnel)
	PersistentKeepaliveSec int
	DeviceID               string
	DeviceName             string
	DevicePlatform         string
	DeviceModel            string
	DeviceOSVersion        string
	ClientVersion          string
	ShieldPreset           string
	ShieldPolicySet        bool
	ShieldBlockMalicious   bool
	ShieldBlockAds         bool
	ShieldBlockAdult       bool
	ShieldBlockTrackers    bool
	IsPersistent           bool
}

type Service struct {
	postgres          *repository.Postgres
	redis             *repository.Redis
	scheduler         *scheduler.Scheduler
	communicator      *communicator.Communicator
	natsConn          *nats.Conn
	authToken         string
	freeRegions       []string
	lanIP             string
	lanPort           int32
	stealthHost       string
	stealthPort       int32
	stealthPathPrefix string
	stealthAvailable  bool
	tierCache         *entitlement.TierCache
	log               *logging.Logger
	// Serializes CreatePeer for one account device so two re-provisions
	// cannot delete each other's row. A pointer so copying a Service value
	// does not copy the gate lock.
	createGate *deviceCreateGate
}

func New(
	postgres *repository.Postgres,
	redis *repository.Redis,
	scheduler *scheduler.Scheduler,
	communicator *communicator.Communicator,
	natsConn *nats.Conn,
	authToken string,
	tierCache *entitlement.TierCache,
	log *logging.Logger,
) *Service {
	return &Service{
		postgres:     postgres,
		redis:        redis,
		scheduler:    scheduler,
		communicator: communicator,
		natsConn:     natsConn,
		authToken:    authToken,
		tierCache:    tierCache,
		log:          log,
		createGate:   &deviceCreateGate{},
	}
}

// SetFreeAllowedRegions configures optional Free-plan region allow-list
// (from FREE_ALLOWED_REGIONS). Empty means any online region.
func (s *Service) SetFreeAllowedRegions(regions []string) {
	s.freeRegions = regions
}

// SetLANEndpoint configures an alternate WireGuard endpoint advertised to
// clients that are already on the VPN node's LAN (or whose public IP matches
// the node). This avoids slow router hairpin NAT when the public endpoint is
// used from the same network.
func (s *Service) SetLANEndpoint(ip string, port int32) {
	s.lanIP = strings.TrimSpace(ip)
	s.lanPort = port
}

// SetStealthEndpoint configures the optional TLS/WebSocket wrapper endpoint
// (wstunnel). Clients that enable stealth mode dial this instead of raw UDP.
func (s *Service) SetStealthEndpoint(host string, port int32, pathPrefix string) {
	s.stealthHost = strings.TrimSpace(host)
	s.stealthPort = port
	s.stealthPathPrefix = strings.TrimSpace(pathPrefix)
	s.stealthAvailable = s.stealthHost != "" && s.stealthPort > 0 && s.stealthPathPrefix != ""
}

// ClientEndpoint returns the WireGuard endpoint a client should dial now.
func (s *Service) ClientEndpoint(srv *model.Server, clientIP string) string {
	if srv == nil {
		return ""
	}
	if s.useLANEndpoint(clientIP, srv.PublicIP) {
		if ep := s.ClientEndpointLAN(srv); ep != "" {
			return ep
		}
	}
	return s.ClientEndpointWAN(srv)
}

// ClientEndpointLAN is the on-LAN WireGuard endpoint, or "" if unset.
func (s *Service) ClientEndpointLAN(_ *model.Server) string {
	if s.lanIP == "" || s.lanPort <= 0 {
		return ""
	}
	return fmt.Sprintf("%s:%d", s.lanIP, s.lanPort)
}

// ClientEndpointWAN is the public WireGuard endpoint.
func (s *Service) ClientEndpointWAN(srv *model.Server) string {
	if srv == nil || strings.TrimSpace(srv.PublicIP) == "" {
		return ""
	}
	port := srv.WGPort
	if port <= 0 {
		port = 51820
	}
	return fmt.Sprintf("%s:%d", srv.PublicIP, port)
}

// ClientStealthEndpoint returns host:port for the TLS stealth transport, or "".
func (s *Service) ClientStealthEndpoint(srv *model.Server, clientIP string) string {
	if !s.stealthAvailable || srv == nil {
		return ""
	}
	host := s.stealthHost
	if s.useLANEndpoint(clientIP, srv.PublicIP) && s.lanIP != "" {
		host = s.lanIP
	}
	return fmt.Sprintf("%s:%d", host, s.stealthPort)
}

// StealthAvailable reports whether stealth transport is configured.
func (s *Service) StealthAvailable() bool {
	return s.stealthAvailable
}

// StealthPathPrefix returns the shared HTTP upgrade path prefix for wstunnel.
func (s *Service) StealthPathPrefix() string {
	return s.stealthPathPrefix
}

func (s *Service) useLANEndpoint(clientIP, publicIP string) bool {
	if s.lanIP == "" || s.lanPort <= 0 || clientIP == "" {
		return false
	}
	clientIP = strings.TrimSpace(clientIP)
	if clientIP == publicIP {
		return true
	}
	cip := net.ParseIP(clientIP)
	lip := net.ParseIP(s.lanIP)
	if cip == nil || lip == nil {
		return false
	}
	c4, l4 := cip.To4(), lip.To4()
	if c4 == nil || l4 == nil {
		return false
	}
	// Same /24 as the VPN node's LAN address.
	return c4[0] == l4[0] && c4[1] == l4[1] && c4[2] == l4[2]
}

// ResolveTier returns the authoritative tier for an account, for callers
// outside this package that must not gate on the JWT's advisory tier claim.
func (s *Service) ResolveTier(ctx context.Context, accountID, jwtTier string) string {
	return s.resolveTier(ctx, accountID, jwtTier)
}

func (s *Service) resolveTier(ctx context.Context, accountID, jwtTier string) string {
	_ = jwtTier // JWT tier is advisory only; never trusted on cache miss.
	if s.tierCache != nil {
		if cachedTier, ok := s.tierCache.Lookup(accountID); ok {
			return cachedTier
		}
	}
	dbTier, err := s.postgres.GetAccountSubscriptionTier(ctx, accountID)
	if err != nil {
		s.log.Warn("tier lookup failed; failing closed to free",
			"account_hash", logging.HashIdentifier(accountID),
			"error", err,
		)
		return "free"
	}
	return entitlement.NormalizeTier(dbTier)
}

// mintAgentToken returns plaintext token and its storage hash.
func mintAgentToken() (plaintext, hash string, err error) {
	buf := make([]byte, 32)
	if _, err := rand.Read(buf); err != nil {
		return "", "", fmt.Errorf("mint agent token: %w", err)
	}
	plaintext = hex.EncodeToString(buf)
	return plaintext, tokenhash.Hash(plaintext), nil
}

// ErrAgentUnauthorized is returned when agent credentials do not authorize the
// requested operation. Handlers map it to a bare 401 so probing the endpoint
// cannot reveal which credential was wrong, or whether a hostname is enrolled.
var ErrAgentUnauthorized = errors.New("unauthorized")

// agentTokenMatches compares a presented plaintext agent token against a stored
// hash in constant time. An empty token or an empty stored hash never matches.
func agentTokenMatches(presented, storedHash string) bool {
	if presented == "" || storedHash == "" {
		return false
	}
	return subtle.ConstantTimeCompare([]byte(tokenhash.Hash(presented)), []byte(storedHash)) == 1
}

// applyServerIdentity copies the identity fields an agent reports at
// registration onto srv. Empty location fields leave the stored value alone.
func applyServerIdentity(srv *model.Server, publicKey, publicIP string, wgPort int32, region, city, country string) {
	srv.PublicIP = publicIP
	srv.WGPort = wgPort
	srv.PublicKey = publicKey
	srv.Status = "online"
	if region != "" {
		srv.Region = region
	}
	if city != "" {
		srv.City = city
	}
	if country != "" {
		srv.Country = country
	}
}

// VerifyAgentToken checks Bearer against the per-server stored hash (constant-time).
func (s *Service) VerifyAgentToken(ctx context.Context, serverID, token string) error {
	if serverID == "" || token == "" {
		return ErrAgentUnauthorized
	}
	stored, err := s.postgres.GetServerAgentTokenHash(ctx, serverID)
	if err != nil {
		return ErrAgentUnauthorized
	}
	if !agentTokenMatches(token, stored) {
		return ErrAgentUnauthorized
	}
	return nil
}

// RegisterServer enrolls a new VPN node, or refreshes the identity of one that
// is already enrolled.
//
// Enrollment is authorized by the shared bootstrap token and mints that node's
// own agent token, returned exactly once. Re-registration of a hostname that is
// already enrolled additionally requires the node to present that agent token,
// and does not rotate it. Without that second factor, anyone holding the
// bootstrap secret — which every agent pod shares — could re-register an
// existing hostname, be issued a fresh token, and take over the node's peer
// stream along with its subscriber preshared keys.
//
// A node that has genuinely lost its token file cannot re-enrol itself by
// design. Recovery requires an operator to clear agent_token_hash for that row;
// see docs/RUNBOOK_AGENT_ENROLLMENT.md.
func (s *Service) RegisterServer(ctx context.Context, hostname, publicKey, publicIP string, wgPort int32, region, city, country, authToken, presentedAgentToken string) (*model.Server, string, error) {
	if s.authToken == "" || subtle.ConstantTimeCompare([]byte(authToken), []byte(s.authToken)) != 1 {
		return nil, "", ErrAgentUnauthorized
	}

	existing, err := s.postgres.GetServerByHostname(ctx, hostname)
	if err != nil && !strings.Contains(err.Error(), "no rows") {
		return nil, "", fmt.Errorf("lookup server: %w", err)
	}

	// Already enrolled: the caller must prove it is the node that holds the
	// current agent token, and the token stays as it is.
	if existing != nil && existing.AgentTokenHash != "" {
		if !agentTokenMatches(presentedAgentToken, existing.AgentTokenHash) {
			s.log.Warn("rejected re-registration without a valid agent token",
				"hostname", hostname,
				"server_id", existing.ID,
				"public_ip", publicIP,
			)
			return nil, "", ErrAgentUnauthorized
		}
		applyServerIdentity(existing, publicKey, publicIP, wgPort, region, city, country)
		if err := s.postgres.UpdateServerIdentity(ctx, existing); err != nil {
			return nil, "", fmt.Errorf("update server: %w", err)
		}
		if err := s.postgres.MarkDuplicateServersOffline(ctx, existing.ID, publicIP, publicKey); err != nil {
			s.log.Warn("failed to mark duplicate servers offline", "error", err)
		}
		s.log.Info("server re-registered",
			"server_id", existing.ID,
			"hostname", hostname,
			"subnet", existing.WGSubnet,
		)
		return existing, "", nil
	}

	plaintext, tokenHash, err := mintAgentToken()
	if err != nil {
		return nil, "", err
	}
	issuedAt := time.Now().UTC()

	// Known hostname that has never been issued a token (pre-enrollment row, or
	// an operator-cleared one). The bootstrap token adopts it.
	if existing != nil {
		applyServerIdentity(existing, publicKey, publicIP, wgPort, region, city, country)
		existing.AgentTokenHash = tokenHash
		existing.AgentTokenIssuedAt = &issuedAt
		if err := s.postgres.UpdateServerIdentity(ctx, existing); err != nil {
			return nil, "", fmt.Errorf("update server: %w", err)
		}
		if err := s.postgres.MarkDuplicateServersOffline(ctx, existing.ID, publicIP, publicKey); err != nil {
			s.log.Warn("failed to mark duplicate servers offline", "error", err)
		}
		s.log.Info("server enrolled on existing record",
			"server_id", existing.ID,
			"hostname", hostname,
			"subnet", existing.WGSubnet,
		)
		return existing, plaintext, nil
	}

	subnet, err := s.allocateSubnet(ctx)
	if err != nil {
		return nil, "", err
	}

	dnsServer := strings.Replace(subnet, ".0/24", ".1", 1)

	srv := &model.Server{
		Hostname:           hostname,
		Region:             region,
		City:               city,
		Country:            country,
		PublicIP:           publicIP,
		WGPort:             wgPort,
		PublicKey:          publicKey,
		Status:             "online",
		Capacity:           100,
		WGSubnet:           subnet,
		DNSServer:          dnsServer,
		AgentTokenHash:     tokenHash,
		AgentTokenIssuedAt: &issuedAt,
	}

	if err := s.postgres.RegisterServer(ctx, srv); err != nil {
		return nil, "", fmt.Errorf("register server: %w", err)
	}
	if err := s.postgres.MarkDuplicateServersOffline(ctx, srv.ID, publicIP, publicKey); err != nil {
		s.log.Warn("failed to mark duplicate servers offline", "error", err)
	}

	s.log.Info("server registered",
		"server_id", srv.ID,
		"hostname", hostname,
		"subnet", subnet,
	)

	s.publishEvent("server.registered", map[string]interface{}{
		"server_id": srv.ID,
		"hostname":  srv.Hostname,
		"region":    srv.Region,
		"city":      srv.City,
		"country":   srv.Country,
		"subnet":    subnet,
	})

	return srv, plaintext, nil
}

func (s *Service) HandleHeartbeat(ctx context.Context, serverID string, peerCount int32, loadFactor float64, rxBytes, txBytes int64, dnsBlockedByIP map[string]uint64, dnsBlockedByIPCategory map[string]map[string]uint64, peerHandshakes map[string]time.Time) error {
	if err := s.postgres.UpdateServerLoad(ctx, serverID, peerCount, loadFactor); err != nil {
		return fmt.Errorf("update server load: %w", err)
	}

	if err := s.postgres.UpdateServerStatus(ctx, serverID, "online"); err != nil {
		s.log.Warn("failed to set server status to online", "server_id", serverID, "error", err)
	}

	if len(dnsBlockedByIP) > 0 {
		if err := s.redis.SetDNSBlockedCounts(ctx, dnsBlockedByIP); err != nil {
			s.log.Warn("failed to store dns blocked counts", "server_id", serverID, "error", err)
		}
	}
	if len(dnsBlockedByIPCategory) > 0 {
		s.applyCategoryCounts(ctx, serverID, dnsBlockedByIPCategory)
	}
	if err := s.postgres.UpdatePeerHandshakes(ctx, serverID, peerHandshakes); err != nil {
		s.log.Warn("failed to store peer handshake times", "server_id", serverID, "error", err)
	}

	s.log.Debug("heartbeat processed",
		"server_id", serverID,
		"load_factor", loadFactor,
		"peer_count", peerCount,
	)

	s.publishEvent("server.heartbeat", map[string]interface{}{
		"server_id":   serverID,
		"peer_count":  peerCount,
		"load_factor": loadFactor,
		"rx_bytes":    rxBytes,
		"tx_bytes":    txBytes,
	})

	return nil
}

// DNSBlockedCount returns the absolute blocked-query count for a peer's assigned
// tunnel IP (0 if missing). AssignedIP may include a CIDR suffix.
func (s *Service) DNSBlockedCount(ctx context.Context, assignedIP string) uint64 {
	n, err := s.redis.GetDNSBlockedCount(ctx, assignedIP)
	if err != nil {
		return 0
	}
	return n
}

// applyCategoryCounts turns absolute per-IP snapshots into account/day totals.
// The first snapshot for an IP is a baseline. A backwards count (agent restart)
// replaces the baseline and adds nothing. Names are not stored.
func (s *Service) applyCategoryCounts(ctx context.Context, serverID string, counts map[string]map[string]uint64) {
	day := time.Now().UTC().Format("2006-01-02")
	for ip, current := range counts {
		peer, err := s.postgres.ActivePeerByAssignedIP(ctx, serverID, ip)
		if err != nil {
			continue
		}
		prev, had, err := s.redis.GetDNSCategoryAbs(ctx, ip)
		if err != nil {
			s.log.Warn("dns category snapshot unreadable", "server_id", serverID, "error", err)
			continue
		}
		delta, reset := shieldstats.Delta(prev, current, had)
		if !reset && len(delta) > 0 {
			if err := s.redis.AddAccountCategoryCounts(ctx, peer.AccountID, day, delta); err != nil {
				s.log.Warn("dns category counters not stored", "server_id", serverID, "error", err)
				continue
			}
		}
		if err := s.redis.SetDNSCategoryAbs(ctx, ip, shieldstats.Normalize(current)); err != nil {
			s.log.Warn("dns category snapshot not stored", "server_id", serverID, "error", err)
		}
	}
}

// StoreDNSNotices keeps a short blocked-name buffer for tunnel IPs that belong
// to a live peer. The buffer is not logged.
func (s *Service) StoreDNSNotices(ctx context.Context, serverID string, notices map[string][]shieldstats.Notice) {
	now := time.Now().UTC()
	for ip, batch := range notices {
		peer, err := s.postgres.ActivePeerByAssignedIP(ctx, serverID, ip)
		if err != nil {
			continue
		}
		clean := shieldstats.SanitizeNotices(batch, now, peer.CreatedAt)
		if err := s.redis.SetDNSNotices(ctx, ip, clean); err != nil {
			s.log.Warn("dns notice buffer not stored", "server_id", serverID, "error", err)
		}
	}
}

// AccountShieldBlocks returns today and the last 7 UTC days of category counts.
func (s *Service) AccountShieldBlocks(ctx context.Context, accountID string, now time.Time) (today, week map[string]uint64) {
	today = shieldstats.EmptyWindow()
	week = shieldstats.EmptyWindow()
	days := shieldstats.UTCDays(now, 7)
	if len(days) == 0 {
		return today, week
	}
	todayKey := now.UTC().Format("2006-01-02")
	for _, day := range days {
		counts, err := s.redis.AccountCategoryCounts(ctx, accountID, day)
		if err != nil {
			continue
		}
		week = shieldstats.AddWindows(week, counts)
		if day == todayKey {
			today = shieldstats.AddWindows(today, counts)
		}
	}
	return today, week
}

// DNSNoticesForPeer returns the short-lived buffer, dropping names from before
// this peer row existed.
func (s *Service) DNSNoticesForPeer(ctx context.Context, peer *model.Peer, now time.Time) []shieldstats.Notice {
	if peer == nil {
		return nil
	}
	raw, err := s.redis.GetDNSNotices(ctx, peer.AssignedIP)
	if err != nil || len(raw) == 0 {
		return nil
	}
	return shieldstats.SanitizeNotices(raw, now, peer.CreatedAt)
}

// ErrPersistentPeer is returned when a create would replace a persistent
// (router) peer's key. The caller gets a conflict instead of a silent overwrite.
var ErrPersistentPeer = errors.New("persistent peer cannot be replaced; delete it first")

// ErrPersistentPeerExpiry is returned when stale-peer cleanup asks to expire a
// persistent (router) peer. The peer is left untouched.
var ErrPersistentPeerExpiry = errors.New("persistent peer is exempt from stale expiry")

// CreatePeer provisions a WireGuard peer. persistent marks a router or other
// manually imported config that stale-peer cleanup must never expire. A
// persistent create always inserts a new row: any client device_id is ignored
// and a fresh server-generated device id is stored, so it can never replace an
// existing peer's key. Persistent peers still count toward the plan limit.
func (s *Service) CreatePeer(ctx context.Context, accountID, tier, publicKey, deviceID, deviceName, devicePlatform, deviceModel, deviceOSVersion, clientVersion, preferredRegion, clientIP, shieldPreset string, shield *entitlement.ShieldFlags, persistent bool) (*PeerConfig, error) {
	tier = s.resolveTier(ctx, accountID, tier)
	requestedDeviceID := strings.TrimSpace(deviceID)
	if persistent {
		// Never key a router peer on a client-supplied device_id: a shared or
		// reused id would otherwise overwrite an existing router or app peer.
		requestedDeviceID = ""
	}
	deviceID = requestedDeviceID
	if deviceID == "" {
		// Legacy clients without a stable install id always insert a new row so
		// they cannot collide on the old UNIQUE(account_id, server_id) path.
		anon, err := generateAnonDeviceID()
		if err != nil {
			return nil, err
		}
		deviceID = anon
	}

	if requestedDeviceID != "" {
		unlock := s.createGate.hold(accountID, requestedDeviceID)
		defer unlock()
	}

	existing, err := s.postgres.ListPeersByAccount(ctx, accountID)
	if err != nil {
		return nil, fmt.Errorf("list peers for entitlement: %w", err)
	}

	var replacedPeer *model.Peer
	for i := range existing {
		if existing[i].DeviceID == deviceID {
			old := existing[i]
			replacedPeer = &old
			break
		}
	}

	countForLimit := len(existing)
	if replacedPeer != nil {
		countForLimit = len(existing) - 1
	}
	if err := entitlement.CheckCreatePeer(tier, countForLimit, preferredRegion, s.freeRegions); err != nil {
		return nil, err
	}
	if shield != nil {
		if err := entitlement.CheckShieldUpdate(tier); err != nil {
			return nil, err
		}
	}

	// A reconnect may replace this device's active row. The Linux app also
	// deletes the peer before creating it again, which leaves only a removed
	// row. Blank create fields must not erase a dashboard name or platform
	// already stored for that device.
	metadataFrom := replacedPeer
	if metadataFrom == nil && requestedDeviceID != "" {
		prior, lookupErr := s.postgres.LatestPeerByAccountDevice(ctx, accountID, requestedDeviceID)
		if lookupErr != nil && !errors.Is(lookupErr, pgx.ErrNoRows) {
			return nil, fmt.Errorf("lookup prior device metadata: %w", lookupErr)
		}
		if lookupErr == nil {
			metadataFrom = prior
		}
	}
	if replacedPeer != nil && replacedPeer.IsPersistent {
		// An app reconnect that names a router peer's device id must not
		// replace the router's key, IP, or exemption.
		return nil, ErrPersistentPeer
	}
	deviceName, devicePlatform, deviceModel, deviceOSVersion, clientVersion = mergeStoredDeviceMetadata(
		deviceName, devicePlatform, deviceModel, deviceOSVersion, clientVersion, metadataFrom,
	)

	srv, err := s.scheduler.SelectServer(ctx, preferredRegion)
	if err != nil {
		return nil, err
	}
	if err := entitlement.CheckSelectedRegion(tier, srv.Region, s.freeRegions); err != nil {
		return nil, err
	}

	// Prefer reusing the prior tunnel IP when reconnecting to the same server so
	// Redis bitmaps and client configs stay stable across reconnects.
	var assignedIP string
	if replacedPeer != nil && replacedPeer.ServerID == srv.ID && replacedPeer.AssignedIP != "" {
		assignedIP = stripCIDR(replacedPeer.AssignedIP)
	}
	if assignedIP == "" {
		// Redis is an allocation accelerator, not the source of truth. Its bitmap
		// can be lost, so always reconcile each candidate with PostgreSQL. Used
		// candidates deliberately remain marked in Redis, rebuilding the bitmap as
		// allocations are attempted after a cache reset.
		for attempts := 0; attempts < 254; attempts++ {
			candidate, err := s.redis.AllocateIP(ctx, srv.ID, srv.WGSubnet)
			if err != nil {
				return nil, fmt.Errorf("allocate ip: %w", err)
			}
			used, err := s.postgres.IsActiveIPAssigned(ctx, srv.ID, candidate)
			if err != nil {
				_ = s.redis.ReleaseIP(ctx, srv.ID, candidate)
				return nil, err
			}
			// Replacing this device's own row frees its IP for reuse.
			if used && replacedPeer != nil && replacedPeer.ServerID == srv.ID && stripCIDR(replacedPeer.AssignedIP) == candidate {
				used = false
			}
			if !used {
				assignedIP = candidate
				break
			}
		}
		if assignedIP == "" {
			return nil, fmt.Errorf("no available IPs in subnet %s", srv.WGSubnet)
		}
	}

	psk, err := generatePSK()
	if err != nil {
		if replacedPeer == nil || stripCIDR(replacedPeer.AssignedIP) != assignedIP {
			_ = s.redis.ReleaseIP(ctx, srv.ID, assignedIP)
		}
		return nil, err
	}

	shieldPresetOut, policySet, blockMalicious, blockAds, blockAdult, blockTrackers := resolveShieldForCreate(shieldPreset, shield, replacedPeer)
	peer := &model.Peer{
		AccountID:            accountID,
		ServerID:             srv.ID,
		DeviceID:             deviceID,
		DeviceName:           deviceName,
		DevicePlatform:       devicePlatform,
		DeviceModel:          deviceModel,
		DeviceOSVersion:      deviceOSVersion,
		ClientVersion:        clientVersion,
		Pubkey:               publicKey,
		PresharedKey:         &psk,
		AllowedIPs:           []string{assignedIP},
		AssignedIP:           assignedIP,
		Status:               "pending",
		ShieldPreset:         shieldPresetOut,
		ShieldPolicySet:      policySet,
		ShieldBlockMalicious: blockMalicious,
		ShieldBlockAds:       blockAds,
		ShieldBlockAdult:     blockAdult,
		ShieldBlockTrackers:  blockTrackers,
		IsPersistent:         persistent,
		CreatedAt:            time.Now(),
	}

	if replacedPeer != nil {
		peer.ID = replacedPeer.ID
		if err := s.postgres.UpdatePeerIdentity(ctx, peer); err != nil {
			if stripCIDR(replacedPeer.AssignedIP) != assignedIP {
				_ = s.redis.ReleaseIP(ctx, srv.ID, assignedIP)
			}
			return nil, fmt.Errorf("update peer: %w", err)
		}
	} else {
		if err := s.postgres.CreatePeer(ctx, peer); err != nil {
			_ = s.redis.ReleaseIP(ctx, srv.ID, assignedIP)
			return nil, fmt.Errorf("create peer: %w", err)
		}
	}

	endpoint := s.ClientEndpoint(srv, clientIP)
	serverID := srv.ID

	// Apply the update before returning the client configuration. Returning
	// before the agent has the peer creates a handshake race: the client can
	// bring up WireGuard while the server still has no matching public key.
	// This synchronous acknowledgement also makes rapid reconnects deterministic.
	syncCtx, syncCancel := context.WithTimeout(context.Background(), 25*time.Second)
	defer syncCancel()
	if replacedPeer != nil {
		oldServerID := replacedPeer.ServerID
		if replacedPeer.Pubkey != peer.Pubkey || oldServerID != serverID {
			if err := s.communicator.PushPeerRemoved(syncCtx, oldServerID, replacedPeer); err != nil {
				_ = s.postgres.DeletePeer(context.Background(), peer.ID, accountID)
				if stripCIDR(replacedPeer.AssignedIP) != assignedIP || oldServerID != serverID {
					_ = s.redis.ReleaseIP(context.Background(), serverID, assignedIP)
				}
				return nil, fmt.Errorf("remove existing WireGuard peer: %w", err)
			}
		}
		if stripCIDR(replacedPeer.AssignedIP) != assignedIP || oldServerID != serverID {
			_ = s.redis.ReleaseIP(syncCtx, oldServerID, replacedPeer.AssignedIP)
			_ = s.redis.ClearDNSShieldEphemeral(syncCtx, replacedPeer.AssignedIP)
		}
	}
	if err := s.communicator.PushPeerAdded(syncCtx, serverID, peer); err != nil {
		_ = s.postgres.DeletePeer(context.Background(), peer.ID, accountID)
		_ = s.redis.ReleaseIP(context.Background(), serverID, assignedIP)
		return nil, fmt.Errorf("apply WireGuard peer: %w", err)
	}
	if err := s.waitForPeerActive(syncCtx, peer.ID, accountID); err != nil {
		_ = s.communicator.PushPeerRemoved(context.Background(), serverID, peer)
		_ = s.postgres.DeletePeer(context.Background(), peer.ID, accountID)
		_ = s.redis.ReleaseIP(context.Background(), serverID, assignedIP)
		return nil, fmt.Errorf("wait for WireGuard peer acknowledgement: %w", err)
	}

	// clientIP is used only to pick a LAN or WAN endpoint for this response.
	// It is not written to the database or to logs.
	s.log.Info("peer created",
		"peer_hash", logging.HashIdentifier(peer.ID),
		"account_hash", logging.HashIdentifier(accountID),
		"device_hash", logging.HashIdentifier(deviceID),
		"server_id", srv.ID,
		"assigned_ip_hash", logging.HashIdentifier(assignedIP),
		"server_endpoint_hash", logging.HashIdentifier(endpoint),
	)

	s.publishEvent("peer.created", map[string]interface{}{
		"peer_hash":            logging.HashIdentifier(peer.ID),
		"account_hash":         logging.HashIdentifier(accountID),
		"device_hash":          logging.HashIdentifier(deviceID),
		"server_id":            srv.ID,
		"assigned_ip_hash":     logging.HashIdentifier(assignedIP),
		"server_endpoint_hash": logging.HashIdentifier(endpoint),
	})

	return &PeerConfig{
		PeerID:            peer.ID,
		ServerID:          srv.ID,
		ServerHostname:    srv.Hostname,
		ServerPublicKey:   srv.PublicKey,
		ServerEndpoint:    endpoint,
		ServerEndpointLAN: s.ClientEndpointLAN(srv),
		ServerEndpointWAN: s.ClientEndpointWAN(srv),
		StealthEndpoint:   s.ClientStealthEndpoint(srv, clientIP),
		StealthAvailable:  s.StealthAvailable(),
		StealthPathPrefix: s.StealthPathPrefix(),
		AssignedIP:        assignedIP,
		DNSServer:         srv.DNSServer,
		PresharedKey:      psk,
		AllowedIPs:        []string{assignedIP},
		// The production tunnel currently provides IPv4 egress only. Advertising
		// the IPv6 default to managed clients makes IPv6 fail closed inside the
		// tunnel instead of bypassing it on dual-stack access networks.
		ClientAllowedIPs:       []string{"0.0.0.0/0", "::/0"},
		PersistentKeepaliveSec: 25,
		DeviceID:               deviceID,
		DeviceName:             peer.DeviceName,
		DevicePlatform:         peer.DevicePlatform,
		DeviceModel:            peer.DeviceModel,
		DeviceOSVersion:        peer.DeviceOSVersion,
		ClientVersion:          peer.ClientVersion,
		ShieldPreset:           peer.ShieldPreset,
		ShieldPolicySet:        peer.ShieldPolicySet,
		ShieldBlockMalicious:   peer.ShieldBlockMalicious,
		ShieldBlockAds:         peer.ShieldBlockAds,
		ShieldBlockAdult:       peer.ShieldBlockAdult,
		ShieldBlockTrackers:    peer.ShieldBlockTrackers,
		IsPersistent:           peer.IsPersistent,
	}, nil
}

// resolveShieldForCreate keeps a replaced peer's preset until the client sends
// toggles or an explicit legacy preset. Explicit toggles require the caller to
// have already checked Premium.
func resolveShieldForCreate(shieldPreset string, shield *entitlement.ShieldFlags, replaced *model.Peer) (preset string, policySet, malicious, ads, adult, trackers bool) {
	preset = entitlement.ShieldPresetStandard
	if replaced != nil {
		preset = entitlement.NormalizeShieldPreset(replaced.ShieldPreset)
		policySet = replaced.ShieldPolicySet
		malicious = replaced.ShieldBlockMalicious
		ads = replaced.ShieldBlockAds
		adult = replaced.ShieldBlockAdult
		trackers = replaced.ShieldBlockTrackers
	}
	if shield != nil {
		return entitlement.AliasPreset(*shield), true, shield.BlockMalicious, shield.BlockAds, shield.BlockAdult, shield.BlockTrackers
	}
	if strings.TrimSpace(shieldPreset) != "" {
		return entitlement.NormalizeShieldPreset(shieldPreset), false, false, false, false, false
	}
	return preset, policySet, malicious, ads, adult, trackers
}

// mergeStoredDeviceMetadata keeps a display field already stored for this
// device when the create request leaves it blank. Android never sends
// device_name, and the Linux desktop used to send only public_key and
// device_id, so a reconnect would otherwise write "" over a name the user
// set on the account page. A non-empty value still updates that field.
func mergeStoredDeviceMetadata(name, platform, deviceModel, osVersion, clientVersion string, previous *model.Peer) (string, string, string, string, string) {
	if previous == nil {
		return name, platform, deviceModel, osVersion, clientVersion
	}
	return keepStoredDeviceField(name, previous.DeviceName),
		keepStoredDeviceField(platform, previous.DevicePlatform),
		keepStoredDeviceField(deviceModel, previous.DeviceModel),
		keepStoredDeviceField(osVersion, previous.DeviceOSVersion),
		keepStoredDeviceField(clientVersion, previous.ClientVersion)
}

func keepStoredDeviceField(incoming, stored string) string {
	if strings.TrimSpace(incoming) == "" {
		return stored
	}
	return incoming
}

func stripCIDR(ip string) string {
	for i := 0; i < len(ip); i++ {
		if ip[i] == '/' {
			return ip[:i]
		}
	}
	return ip
}

func (s *Service) waitForPeerActive(ctx context.Context, peerID, accountID string) error {
	ticker := time.NewTicker(250 * time.Millisecond)
	defer ticker.Stop()
	var lastErr error
	for {
		peer, err := s.postgres.GetPeer(ctx, peerID, accountID)
		if err == nil {
			if peer.Status == "active" {
				return nil
			}
			if peer.Status == "removed" {
				return fmt.Errorf("peer was removed before acknowledgement")
			}
		} else {
			lastErr = err
		}
		select {
		case <-ctx.Done():
			if lastErr != nil {
				return lastErr
			}
			return ctx.Err()
		case <-ticker.C:
		}
	}
}

// StartRemovedPeerPurge deletes peers that have been marked removed for
// longer than repository.RemovedPeerRetention. It runs once at start and
// then every six hours until ctx is cancelled.
func (s *Service) StartRemovedPeerPurge(ctx context.Context) {
	go func() {
		s.purgeRemovedPeers(ctx)
		ticker := time.NewTicker(6 * time.Hour)
		defer ticker.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
				s.purgeRemovedPeers(ctx)
			}
		}
	}()
}

func (s *Service) purgeRemovedPeers(ctx context.Context) {
	n, err := s.postgres.PurgeRemovedPeers(ctx, time.Now().Add(-repository.RemovedPeerRetention))
	if err != nil {
		s.log.Warn("removed peer purge failed", "error", err)
		return
	}
	if n > 0 {
		s.log.Info("purged removed peers", "count", n)
	}
}

func (s *Service) DeletePeer(ctx context.Context, peerID, accountID string) error {
	peer, err := s.postgres.GetPeer(ctx, peerID, accountID)
	if err != nil {
		return fmt.Errorf("get peer for deletion: %w", err)
	}

	// Notify the agent before soft-deleting (same ordering as ExpirePeer) so a
	// successful DELETE does not leave a kernel peer until PEER_STALE_AFTER.
	// On push failure leave the peer active so stale GC can still expire it.
	pushCtx, cancel := context.WithTimeout(ctx, 15*time.Second)
	err = s.communicator.PushPeerRemoved(pushCtx, peer.ServerID, peer)
	cancel()
	if err != nil {
		return fmt.Errorf("remove peer from agent: %w", err)
	}

	if err := s.postgres.DeletePeer(ctx, peerID, accountID); err != nil {
		return fmt.Errorf("delete peer: %w", err)
	}

	_ = s.redis.ReleaseIP(ctx, peer.ServerID, peer.AssignedIP)
	_ = s.redis.ClearDNSShieldEphemeral(ctx, peer.AssignedIP)

	s.log.Info("peer deleted", "peer_hash", logging.HashIdentifier(peerID), "account_hash", logging.HashIdentifier(accountID))

	s.publishEvent("peer.deleted", map[string]interface{}{
		"peer_hash":    logging.HashIdentifier(peerID),
		"account_hash": logging.HashIdentifier(accountID),
		"server_id":    peer.ServerID,
	})

	return nil
}

// ExpirePeer reconciles an abandoned WireGuard session. The agent notification
// is delivered before the database state is changed so kernel and database
// cannot silently diverge.
func (s *Service) ExpirePeer(ctx context.Context, serverID, peerID string) error {
	peer, err := s.postgres.GetPeerForServer(ctx, peerID, serverID)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return nil
		}
		return fmt.Errorf("get stale peer: %w", err)
	}
	if peer.IsPersistent {
		// Defense in depth: an older agent that does not know the persistent
		// flag may still report a router peer as stale. Refuse, and return an
		// error so the agent does not remove the peer from the kernel either.
		if s.log != nil {
			s.log.Info("refused stale expiry of persistent peer", "peer_hash", logging.HashIdentifier(peerID), "server_id", serverID)
		}
		return ErrPersistentPeerExpiry
	}
	pushCtx, cancel := context.WithTimeout(ctx, 15*time.Second)
	err = s.communicator.PushPeerRemoved(pushCtx, serverID, peer)
	cancel()
	if err != nil {
		return fmt.Errorf("remove stale peer from agent: %w", err)
	}
	changed, err := s.postgres.MarkPeerRemovedForServer(ctx, peerID, serverID)
	if err != nil {
		return err
	}
	if changed {
		_ = s.redis.ReleaseIP(ctx, serverID, peer.AssignedIP)
		_ = s.redis.ClearDNSShieldEphemeral(ctx, peer.AssignedIP)
		s.publishEvent("peer.expired", map[string]interface{}{
			"peer_hash":    logging.HashIdentifier(peerID),
			"account_hash": logging.HashIdentifier(peer.AccountID),
			"server_id":    serverID,
		})
	}
	return nil
}

// ReadPeerForCheck is the GET /api/v1/wg/peers/{id} lookup. A missing peer
// is 404. A removed, expired, or otherwise non-live peer is 410. Both are
// "peer gone" for the app. A database failure is 500 so the app does not
// re-provision on a blip.
func (s *Service) ReadPeerForCheck(ctx context.Context, peerID, accountID string) (*model.Peer, *model.Server, int, error) {
	peer, err := s.postgres.GetPeerAnyStatus(ctx, peerID, accountID)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, nil, PeerCheckNotFound, nil
		}
		return nil, nil, PeerCheckFailed, err
	}
	code := PeerCheckHTTPStatus(true, peer.Status, false)
	if code != PeerCheckOK {
		return peer, nil, code, nil
	}
	srv, err := s.postgres.GetServer(ctx, peer.ServerID)
	if err != nil {
		s.log.Warn("could not get server for peer", "server_id", peer.ServerID, "error", err)
		return peer, nil, PeerCheckOK, nil
	}
	return peer, srv, PeerCheckOK, nil
}

func (s *Service) GetPeer(ctx context.Context, peerID, accountID string) (*model.Peer, *model.Server, error) {
	peer, err := s.postgres.GetPeer(ctx, peerID, accountID)
	if err != nil {
		return nil, nil, fmt.Errorf("get peer: %w", err)
	}

	srv, err := s.postgres.GetServer(ctx, peer.ServerID)
	if err != nil {
		s.log.Warn("could not get server for peer", "server_id", peer.ServerID, "error", err)
		return peer, nil, nil
	}

	return peer, srv, nil
}

func (s *Service) ListPeers(ctx context.Context, accountID string) ([]model.Peer, error) {
	peers, err := s.postgres.ListPeersByAccount(ctx, accountID)
	if err != nil {
		return nil, fmt.Errorf("list peers: %w", err)
	}
	return peers, nil
}

func (s *Service) ListPeersForServer(ctx context.Context, serverID string) ([]model.Peer, error) {
	return s.postgres.ListPeersByServer(ctx, serverID)
}

// UpdateShieldPreset stores a legacy preset and notifies the agent.
// Aggressive (ads) requires Premium. Explicit toggles are cleared.
func (s *Service) UpdateShieldPreset(ctx context.Context, peerID, accountID, jwtTier, preset string) (*model.Peer, error) {
	preset = entitlement.NormalizeShieldPreset(preset)
	tier := s.resolveTier(ctx, accountID, jwtTier)
	if err := entitlement.CheckShieldPreset(tier, preset); err != nil {
		return nil, err
	}
	peer, err := s.postgres.UpdatePeerShieldPreset(ctx, peerID, accountID, preset)
	if err != nil {
		return nil, err
	}
	_ = s.communicator.PushShieldPreset(peer.ServerID, peer)
	return peer, nil
}

// UpdateShieldPolicy stores the four Premium toggles and pushes them to the
// agent for the peer's current tunnel IP. The WireGuard session is not rebuilt.
func (s *Service) UpdateShieldPolicy(ctx context.Context, peerID, accountID, jwtTier string, flags entitlement.ShieldFlags) (*model.Peer, error) {
	tier := s.resolveTier(ctx, accountID, jwtTier)
	if err := entitlement.CheckShieldUpdate(tier); err != nil {
		return nil, err
	}
	peer, err := s.postgres.UpdatePeerShieldPolicy(ctx, peerID, accountID, entitlement.AliasPreset(flags), flags.BlockMalicious, flags.BlockAds, flags.BlockAdult, flags.BlockTrackers)
	if err != nil {
		return nil, err
	}
	_ = s.communicator.PushShieldPreset(peer.ServerID, peer)
	return peer, nil
}

// UpdatePeerMetadata changes only human-readable dashboard details. Values are
// supplied by the client and must never be treated as a device attestation.
func (s *Service) UpdatePeerMetadata(ctx context.Context, peerID, accountID string, name, platform, deviceModel, osVersion, clientVersion *string) (*model.Peer, error) {
	peer, err := s.postgres.GetPeer(ctx, peerID, accountID)
	if err != nil {
		return nil, err
	}
	if name != nil {
		peer.DeviceName = *name
	}
	if platform != nil {
		peer.DevicePlatform = *platform
	}
	if deviceModel != nil {
		peer.DeviceModel = *deviceModel
	}
	if osVersion != nil {
		peer.DeviceOSVersion = *osVersion
	}
	if clientVersion != nil {
		peer.ClientVersion = *clientVersion
	}
	return s.postgres.UpdatePeerMetadata(ctx, peerID, accountID, peer.DeviceName, peer.DevicePlatform, peer.DeviceModel, peer.DeviceOSVersion, peer.ClientVersion)
}

func (s *Service) MarkPeerActive(ctx context.Context, peerID, serverID string) error {
	return s.postgres.UpdatePeerStatusForServer(ctx, peerID, serverID, "active")
}

func (s *Service) ListServers(ctx context.Context) ([]model.Server, error) {
	servers, err := s.postgres.ListOnlineServers(ctx)
	if err != nil {
		return nil, fmt.Errorf("list servers: %w", err)
	}
	return servers, nil
}

func (s *Service) allocateSubnet(ctx context.Context) (string, error) {
	counter, err := s.redis.Client().Incr(ctx, "wg:subnet_counter").Result()
	if err != nil {
		return "", fmt.Errorf("allocate subnet: %w", err)
	}
	// First server -> 10.0.0.0/24 to match typical single-node bootstrap.
	return fmt.Sprintf("10.%d.0.0/24", counter-1), nil
}

func (s *Service) publishEvent(subject string, data map[string]interface{}) {
	payload, err := json.Marshal(data)
	if err != nil {
		s.log.Warn("failed to marshal event", "subject", subject, "error", err)
		return
	}
	if s.natsConn == nil {
		return
	}
	if err := s.natsConn.Publish(subject, payload); err != nil {
		s.log.Warn("failed to publish event", "subject", subject, "error", err)
	}
}
