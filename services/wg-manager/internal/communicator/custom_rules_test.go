package communicator

import (
	"context"
	"errors"
	"testing"

	"github.com/veritasvpn/lib/logging"
	"github.com/veritasvpn/services/wg-manager/internal/hub"
	"github.com/veritasvpn/services/wg-manager/internal/model"
)

type captureClient struct {
	updates []hub.PeerUpdate
}

func (c *captureClient) PushPeerUpdate(ctx context.Context, serverID string, action string, peerID string, publicKey string, presharedKey string, allowedIPs []string, shieldPreset string, policy *hub.ShieldPolicy, persistent bool) error {
	c.updates = append(c.updates, hub.PeerUpdate{Action: action, PeerID: peerID, AllowedIPs: allowedIPs})
	return nil
}

func (c *captureClient) Publish(serverID string, update hub.PeerUpdate) bool {
	c.updates = append(c.updates, update)
	return true
}

func TestCustomRulesPropagateOnAddAndShieldPush(t *testing.T) {
	client := &captureClient{}
	c := New(client, mustLog())
	c.SetCustomRulesLookup(func(ctx context.Context, accountID string) ([]string, []string, error) {
		if accountID != "acct-1" {
			t.Fatalf("lookup account %q", accountID)
		}
		return []string{"allow.example"}, []string{"block.example"}, nil
	})
	peer := &model.Peer{ID: "peer-1", AccountID: "acct-1", ServerID: "srv", Pubkey: "pk", AllowedIPs: []string{"10.8.0.2/32"}}
	if err := c.PushPeerAdded(context.Background(), "srv", peer); err != nil {
		t.Fatal(err)
	}
	if !c.PushShieldPreset("srv", peer) {
		t.Fatal("shield push failed")
	}
	if len(client.updates) != 2 {
		t.Fatalf("updates = %d", len(client.updates))
	}
	for _, u := range client.updates {
		if u.CustomAllow == nil || len(*u.CustomAllow) != 1 || (*u.CustomAllow)[0] != "allow.example" {
			t.Fatalf("%s allow = %v", u.Action, u.CustomAllow)
		}
		if u.CustomBlock == nil || len(*u.CustomBlock) != 1 || (*u.CustomBlock)[0] != "block.example" {
			t.Fatalf("%s block = %v", u.Action, u.CustomBlock)
		}
	}
}

func TestCustomRulesLookupFailureDoesNotClearAgentLists(t *testing.T) {
	client := &captureClient{}
	c := New(client, mustLog())
	c.SetCustomRulesLookup(func(ctx context.Context, accountID string) ([]string, []string, error) {
		return nil, nil, errors.New("db down")
	})
	peer := &model.Peer{ID: "peer-1", AccountID: "acct-1", AllowedIPs: []string{"10.8.0.2/32"}}
	if err := c.PushPeerAdded(context.Background(), "srv", peer); err != nil {
		t.Fatal(err)
	}
	c.PushShieldPreset("srv", peer)
	for _, u := range client.updates {
		if u.CustomAllow != nil || u.CustomBlock != nil {
			t.Fatalf("failed lookup must omit rules, got %v %v", u.CustomAllow, u.CustomBlock)
		}
	}
}

func TestEmptyCustomRulesAreSentAsEmptyLists(t *testing.T) {
	client := &captureClient{}
	c := New(client, mustLog())
	c.SetCustomRulesLookup(func(ctx context.Context, accountID string) ([]string, []string, error) {
		return nil, nil, nil
	})
	peer := &model.Peer{ID: "peer-1", AccountID: "acct-1", AllowedIPs: []string{"10.8.0.2/32"}}
	c.PushShieldPreset("srv", peer)
	u := client.updates[0]
	if u.CustomAllow == nil || len(*u.CustomAllow) != 0 || u.CustomBlock == nil || len(*u.CustomBlock) != 0 {
		t.Fatalf("empty rules must be explicit empty lists so the agent clears them: %v %v", u.CustomAllow, u.CustomBlock)
	}
}

func mustLog() *logging.Logger {
	l, _ := logging.New("error")
	return l
}
