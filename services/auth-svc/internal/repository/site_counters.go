package repository

import "context"

// IncrementSiteCounter adds one to the counter for name on today's UTC date.
// The row holds only the name, the day, and the count: no IP, user agent,
// account, or URL.
func (p *Postgres) IncrementSiteCounter(ctx context.Context, name string) error {
	_, err := p.pool.Exec(ctx, `
		INSERT INTO site_counters (name, day, count)
		VALUES ($1, (NOW() AT TIME ZONE 'UTC')::date, 1)
		ON CONFLICT (name, day) DO UPDATE SET count = site_counters.count + 1`, name)
	return err
}
