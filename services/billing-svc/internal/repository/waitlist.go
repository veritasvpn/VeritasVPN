package repository

import (
	"context"
	"errors"
	"time"

	"github.com/jackc/pgx/v5"
)

// Stablecoin checkout waitlist (plan B1). The table crypto_waitlist (M1)
// holds only the Account ID and the time joined. Nothing else is stored.

// WaitlistStatus returns when the account joined, or nil if it is not on the list.
func (p *Postgres) WaitlistStatus(ctx context.Context, accountID string) (*time.Time, error) {
	var joined time.Time
	err := p.pool.QueryRow(ctx, `SELECT created_at FROM crypto_waitlist WHERE account_id = $1`, accountID).Scan(&joined)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &joined, nil
}

// WaitlistJoin adds the account. Joining twice keeps the first join time.
func (p *Postgres) WaitlistJoin(ctx context.Context, accountID string) error {
	_, err := p.pool.Exec(ctx, `INSERT INTO crypto_waitlist (account_id) VALUES ($1) ON CONFLICT (account_id) DO NOTHING`, accountID)
	return err
}

// WaitlistLeave removes the account. Leaving when not on the list does nothing.
func (p *Postgres) WaitlistLeave(ctx context.Context, accountID string) error {
	_, err := p.pool.Exec(ctx, `DELETE FROM crypto_waitlist WHERE account_id = $1`, accountID)
	return err
}

// PurgeWaitlist deletes every waitlist row (30 days after stablecoin checkout opens).
func (p *Postgres) PurgeWaitlist(ctx context.Context) (int64, error) {
	tag, err := p.pool.Exec(ctx, `DELETE FROM crypto_waitlist`)
	if err != nil {
		return 0, err
	}
	return tag.RowsAffected(), nil
}
