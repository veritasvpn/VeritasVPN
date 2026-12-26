package communicator

import (
	"context"
	"fmt"
	"math"
	"strings"
	"time"

	"github.com/veritasvpn/lib/logging"
	"github.com/veritasvpn/services/wg-manager/internal/hub"
	"github.com/veritasvpn/services/wg-manager/internal/model"
)

type AgentClient interface {
	PushPeerUpdate(ctx context.Context, serverID string, action string, peerID string, publicKey string, presharedKey string, allowedIPs []string, shieldPreset string, policy *hub.ShieldPolicy, persistent bool) error
	Publish(serverID string, update hub.PeerUpdate) bool
}

func shieldPolicyForPeer(peer *model.Peer) *hub.ShieldPolicy {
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

type Communicator struct {
	client      AgentClient
	log         *logging.Logger
	customRules CustomRulesLookup
}

func New(client AgentClient, log *logging.Logger) *Communicator {
	return &Communicator{
		client: client,
		log:    log,
	}
}

func (c *Communicator) PushPeerAdded(ctx context.Context, serverID string, peer *model.Peer) error {
	psk := ""
	if peer.PresharedKey != nil {
		psk = *peer.PresharedKey
	}
	return c.pushWithBackoff(ctx, serverID, "ADD", peer.ID, peer.Pubkey, psk, peer.AllowedIPs, peer.ShieldPreset, shieldPolicyForPeer(peer), peer.IsPersistent, c.customRulesFor(ctx, peer))
}

func (c *Communicator) PushPeerRemoved(ctx context.Context, serverID string, peer *model.Peer) error {
	ips := peer.AllowedIPs
	if len(ips) == 0 && peer.AssignedIP != "" {
		ips = []string{peer.AssignedIP}
	}
	return c.pushWithBackoff(ctx, serverID, "REMOVE", peer.ID, peer.Pubkey, "", ips, "", nil, false, nil)
}

// PushShieldPreset notifies the agent of a per-peer Veritas Shield policy change
// without re-applying the WireGuard peer.
func (c *Communicator) PushShieldPreset(serverID string, peer *model.Peer) bool {
	rules := c.customRulesFor(context.Background(), peer)
	if rules == nil {
		rules = &customRuleLists{}
	}
	ips := peer.AllowedIPs
	if len(ips) == 0 && peer.AssignedIP != "" {
		ips = []string{peer.AssignedIP}
	}
	return c.PublishUpdate(serverID, hub.PeerUpdate{
		Action:       "SHIELD_PRESET",
		PeerID:       peer.ID,
		AllowedIPs:   ips,
		AssignedIP:   peer.AssignedIP,
		ShieldPreset: peer.ShieldPreset,
		ShieldPolicy: shieldPolicyForPeer(peer),
		CustomAllow:  rules.allow,
		CustomBlock:  rules.block,
	})
}

// customRuleLists is the account's custom Shield rules split by kind.
type customRuleLists struct {
	allow *[]string
	block *[]string
}

// CustomRulesLookup returns the custom allow and block domains for an account.
type CustomRulesLookup func(ctx context.Context, accountID string) (allow []string, block []string, err error)

// SetCustomRulesLookup installs the lookup used to attach custom Shield rules
// to peer updates. Without it, updates carry no rules.
func (c *Communicator) SetCustomRulesLookup(fn CustomRulesLookup) {
	c.customRules = fn
}

func (c *Communicator) customRulesFor(ctx context.Context, peer *model.Peer) *customRuleLists {
	if c.customRules == nil || peer == nil {
		return nil
	}
	allow, block, err := c.customRules(ctx, peer.AccountID)
	if err != nil {
		c.log.Warn("custom shield rules not loaded", "error", err)
		return nil
	}
	if allow == nil {
		allow = []string{}
	}
	if block == nil {
		block = []string{}
	}
	return &customRuleLists{allow: &allow, block: &block}
}

// PublishUpdate fans an SSE payload once (no retries). Returns whether any
// agent subscriber received it.
func (c *Communicator) PublishUpdate(serverID string, update hub.PeerUpdate) bool {
	ok := c.client.Publish(serverID, update)
	if ok {
		c.log.Info("update published to agent",
			"server_id", serverID,
			"action", update.Action,
			"peer_id", update.PeerID,
		)
	} else {
		c.log.Warn("no agent connected for update",
			"server_id", serverID,
			"action", update.Action,
			"peer_id", update.PeerID,
		)
	}
	return ok
}

func (c *Communicator) pushWithBackoff(ctx context.Context, serverID, action, peerID, pubkey, psk string, allowedIPs []string, shieldPreset string, policy *hub.ShieldPolicy, persistent bool, rules *customRuleLists) error {
	maxRetries := 3
	baseDelay := 200 * time.Millisecond

	var lastErr error
	for i := 0; i < maxRetries; i++ {
		callCtx, cancel := context.WithTimeout(ctx, 10*time.Second)
		var err error
		if rules != nil {
			ok := c.client.Publish(serverID, hub.PeerUpdate{
				Action:       strings.ToUpper(action),
				PeerID:       peerID,
				PublicKey:    pubkey,
				PresharedKey: psk,
				AllowedIPs:   allowedIPs,
				ShieldPreset: shieldPreset,
				ShieldPolicy: policy,
				Persistent:   persistent,
				CustomAllow:  rules.allow,
				CustomBlock:  rules.block,
			})
			if !ok {
				err = fmt.Errorf("no agent connected for server %s", serverID)
			}
		} else {
			err = c.client.PushPeerUpdate(callCtx, serverID, action, peerID, pubkey, psk, allowedIPs, shieldPreset, policy, persistent)
		}
		cancel()

		if err == nil {
			c.log.Info("peer update pushed to agent",
				"server_id", serverID,
				"action", action,
				"attempt", i+1,
			)
			return nil
		}

		lastErr = err
		c.log.Warn("agent push failed, retrying",
			"attempt", i+1,
			"server_id", serverID,
			"action", action,
			"error", err.Error(),
		)

		if i < maxRetries-1 {
			delay := time.Duration(float64(baseDelay) * math.Pow(2, float64(i)))
			select {
			case <-time.After(delay):
			case <-ctx.Done():
				return ctx.Err()
			}
		}
	}

	c.log.Error("agent push failed after all retries",
		"server_id", serverID,
		"action", action,
		"error", lastErr,
	)
	return lastErr
}

// SSEAgentClient publishes peer updates to connected agents via the SSE hub.
type SSEAgentClient struct {
	hub *hub.Hub
	log *logging.Logger
}

func NewSSEAgentClient(h *hub.Hub, log *logging.Logger) AgentClient {
	return &SSEAgentClient{hub: h, log: log}
}

func (s *SSEAgentClient) Publish(serverID string, update hub.PeerUpdate) bool {
	return s.hub.Publish(serverID, update)
}

func (s *SSEAgentClient) PushPeerUpdate(ctx context.Context, serverID string, action string, peerID string, publicKey string, presharedKey string, allowedIPs []string, shieldPreset string, policy *hub.ShieldPolicy, persistent bool) error {
	_ = ctx
	ok := s.Publish(serverID, hub.PeerUpdate{
		Action:       strings.ToUpper(action),
		PeerID:       peerID,
		PublicKey:    publicKey,
		PresharedKey: presharedKey,
		AllowedIPs:   allowedIPs,
		ShieldPreset: shieldPreset,
		ShieldPolicy: policy,
		Persistent:   persistent,
	})
	if !ok {
		return fmt.Errorf("no agent connected for server %s", serverID)
	}
	return nil
}
