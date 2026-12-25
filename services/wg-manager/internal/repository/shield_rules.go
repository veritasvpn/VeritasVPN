package repository

import (
	"context"
	"errors"
	"fmt"
	"regexp"

	"github.com/veritasvpn/services/wg-manager/internal/shieldrules"
)

var shieldRuleID = regexp.MustCompile(`^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$`)

var (
	ErrShieldRuleCap      = errors.New("custom rule limit reached")
	ErrShieldRuleNotFound = errors.New("custom rule not found")
)

// ListShieldRules returns the account's custom rules, oldest first.
func (p *Postgres) ListShieldRules(ctx context.Context, accountID string) ([]shieldrules.Rule, error) {
	rows, err := p.pool.Query(ctx, `
		SELECT id::text, domain, kind, EXTRACT(EPOCH FROM created_at)::bigint
		  FROM shield_custom_rules
		 WHERE user_id = $1
		 ORDER BY created_at, domain`, accountID)
	if err != nil {
		return nil, fmt.Errorf("list shield rules: %w", err)
	}
	defer rows.Close()
	out := []shieldrules.Rule{}
	for rows.Next() {
		var r shieldrules.Rule
		if err := rows.Scan(&r.ID, &r.Domain, &r.Kind, &r.CreatedAt); err != nil {
			return nil, fmt.Errorf("scan shield rule: %w", err)
		}
		out = append(out, r)
	}
	return out, rows.Err()
}

// UpsertShieldRule stores a rule. Adding the same domain again changes its kind.
// New domains are refused once the account has shieldrules.MaxRulesPerUser rules.
func (p *Postgres) UpsertShieldRule(ctx context.Context, accountID, domain, kind string) (*shieldrules.Rule, error) {
	tx, err := p.pool.Begin(ctx)
	if err != nil {
		return nil, fmt.Errorf("begin shield rule: %w", err)
	}
	defer tx.Rollback(ctx)
	// Serialize writes per account so the cap holds under concurrent adds.
	if _, err := tx.Exec(ctx, `SELECT pg_advisory_xact_lock(hashtext('shield_rules:' || $1)::bigint)`, accountID); err != nil {
		return nil, fmt.Errorf("lock shield rules: %w", err)
	}
	var exists bool
	if err := tx.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM shield_custom_rules WHERE user_id = $1 AND domain = $2)`, accountID, domain).Scan(&exists); err != nil {
		return nil, fmt.Errorf("check shield rule: %w", err)
	}
	if !exists {
		var count int
		if err := tx.QueryRow(ctx, `SELECT COUNT(*) FROM shield_custom_rules WHERE user_id = $1`, accountID).Scan(&count); err != nil {
			return nil, fmt.Errorf("count shield rules: %w", err)
		}
		if count >= shieldrules.MaxRulesPerUser {
			return nil, ErrShieldRuleCap
		}
	}
	var r shieldrules.Rule
	err = tx.QueryRow(ctx, `
		INSERT INTO shield_custom_rules (user_id, domain, kind)
		VALUES ($1, $2, $3)
		ON CONFLICT (user_id, domain) DO UPDATE SET kind = EXCLUDED.kind
		RETURNING id::text, domain, kind, EXTRACT(EPOCH FROM created_at)::bigint`, accountID, domain, kind).Scan(&r.ID, &r.Domain, &r.Kind, &r.CreatedAt)
	if err != nil {
		return nil, fmt.Errorf("save shield rule: %w", err)
	}
	if err := tx.Commit(ctx); err != nil {
		return nil, fmt.Errorf("commit shield rule: %w", err)
	}
	return &r, nil
}

// DeleteShieldRule removes one rule owned by the account.
func (p *Postgres) DeleteShieldRule(ctx context.Context, accountID, id string) error {
	if !shieldRuleID.MatchString(id) {
		return ErrShieldRuleNotFound
	}
	tag, err := p.pool.Exec(ctx, `DELETE FROM shield_custom_rules WHERE user_id = $1 AND id::text = $2`, accountID, id)
	if err != nil {
		return fmt.Errorf("delete shield rule: %w", err)
	}
	if tag.RowsAffected() == 0 {
		return ErrShieldRuleNotFound
	}
	return nil
}

// DeleteAccountShieldRules removes every custom rule for an account.
func (p *Postgres) DeleteAccountShieldRules(ctx context.Context, accountID string) error {
	if _, err := p.pool.Exec(ctx, `DELETE FROM shield_custom_rules WHERE user_id = $1`, accountID); err != nil {
		return fmt.Errorf("delete account shield rules: %w", err)
	}
	return nil
}
