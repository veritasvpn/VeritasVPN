package service

import (
	"context"
	"errors"

	"github.com/veritasvpn/lib/logging"
	"github.com/veritasvpn/services/wg-manager/internal/repository"
	"github.com/veritasvpn/services/wg-manager/internal/shieldrules"
)

var (
	ErrShieldRulesPremium = errors.New("premium subscription required for custom Shield rules")
	ErrShieldRuleCap      = repository.ErrShieldRuleCap
	ErrShieldRuleNotFound = repository.ErrShieldRuleNotFound
)

func (s *Service) requirePremium(ctx context.Context, accountID, jwtTier string) error {
	if s.ResolveTier(ctx, accountID, jwtTier) != "premium" {
		return ErrShieldRulesPremium
	}
	return nil
}

// ListShieldRules returns the account's custom rules. Premium only.
func (s *Service) ListShieldRules(ctx context.Context, accountID, jwtTier string) ([]shieldrules.Rule, error) {
	if err := s.requirePremium(ctx, accountID, jwtTier); err != nil {
		return nil, err
	}
	return s.postgres.ListShieldRules(ctx, accountID)
}

// SaveShieldRule validates and stores a rule, then pushes the account's rules
// to every server that hosts one of its peers.
func (s *Service) SaveShieldRule(ctx context.Context, accountID, jwtTier, domain, kind string) (*shieldrules.Rule, error) {
	if err := s.requirePremium(ctx, accountID, jwtTier); err != nil {
		return nil, err
	}
	normalized, err := shieldrules.NormalizeDomain(domain)
	if err != nil {
		return nil, err
	}
	k, err := shieldrules.NormalizeKind(kind)
	if err != nil {
		return nil, err
	}
	rule, err := s.postgres.UpsertShieldRule(ctx, accountID, normalized, k)
	if err != nil {
		return nil, err
	}
	s.pushShieldRules(ctx, accountID)
	return rule, nil
}

// DeleteShieldRule removes a rule owned by the account and pushes the change.
func (s *Service) DeleteShieldRule(ctx context.Context, accountID, jwtTier, id string) error {
	if err := s.requirePremium(ctx, accountID, jwtTier); err != nil {
		return err
	}
	if err := s.postgres.DeleteShieldRule(ctx, accountID, id); err != nil {
		return err
	}
	s.pushShieldRules(ctx, accountID)
	return nil
}

// CustomShieldLists is used by the communicator and stream catch-up.
func (s *Service) CustomShieldLists(ctx context.Context, accountID string) ([]string, []string, error) {
	rules, err := s.postgres.ListShieldRules(ctx, accountID)
	if err != nil {
		return nil, nil, err
	}
	allow, block := shieldrules.Lists(rules)
	return allow, block, nil
}

func (s *Service) pushShieldRules(ctx context.Context, accountID string) {
	peers, err := s.postgres.ListPeersByAccount(ctx, accountID)
	if err != nil {
		s.log.Warn("custom shield rules: list peers failed", "account_hash", logging.HashIdentifier(accountID), "error", err)
		return
	}
	for i := range peers {
		peer := peers[i]
		s.communicator.PushShieldPreset(peer.ServerID, &peer)
	}
}
