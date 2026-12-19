package service

import (
	"context"
	"fmt"
	"os"
	"strings"
	"time"
)

// WaitlistRetention is how long waitlist rows stay after stablecoin checkout opens.
const WaitlistRetention = 30 * 24 * time.Hour

// WaitlistView is what GET /api/v1/billing/waitlist returns.
type WaitlistView struct {
	Joined       bool       `json:"joined"`
	JoinedAt     *time.Time `json:"joined_at,omitempty"`
	LaunchBanner bool       `json:"launch_banner"`
}

// ParseStablecoinLaunchedAt reads STABLECOIN_LAUNCHED_AT (RFC 3339). Empty means
// stablecoin checkout has not opened to everyone yet.
func ParseStablecoinLaunchedAt(value string) (*time.Time, error) {
	value = strings.TrimSpace(value)
	if value == "" {
		return nil, nil
	}
	t, err := time.Parse(time.RFC3339, value)
	if err != nil {
		return nil, fmt.Errorf("STABLECOIN_LAUNCHED_AT must be an RFC 3339 time: %w", err)
	}
	t = t.UTC()
	return &t, nil
}

// StablecoinLaunchedAtFromEnv reads the optional config value. An invalid value
// is treated as unset, so a typo never deletes the waitlist.
func StablecoinLaunchedAtFromEnv() (*time.Time, error) {
	return ParseStablecoinLaunchedAt(os.Getenv("STABLECOIN_LAUNCHED_AT"))
}

func (s *BillingService) SetStablecoinLaunchedAt(t *time.Time) { s.stablecoinLaunchedAt = t }

func (s *BillingService) WaitlistStatus(ctx context.Context, accountID string, now time.Time) (WaitlistView, error) {
	joined, err := s.db.WaitlistStatus(ctx, accountID)
	if err != nil {
		return WaitlistView{}, err
	}
	view := WaitlistView{Joined: joined != nil, JoinedAt: joined}
	view.LaunchBanner = view.Joined && launchBannerActive(s.stablecoinLaunchedAt, now)
	return view, nil
}

func (s *BillingService) WaitlistJoin(ctx context.Context, accountID string, now time.Time) (WaitlistView, error) {
	if err := s.db.WaitlistJoin(ctx, accountID); err != nil {
		return WaitlistView{}, err
	}
	return s.WaitlistStatus(ctx, accountID, now)
}

func (s *BillingService) WaitlistLeave(ctx context.Context, accountID string) error {
	return s.db.WaitlistLeave(ctx, accountID)
}

// launchBannerActive: members see "USDC and USDT checkout is now open." from
// the launch time until 30 days later.
func launchBannerActive(launchedAt *time.Time, now time.Time) bool {
	if launchedAt == nil || now.Before(*launchedAt) {
		return false
	}
	return now.Before(launchedAt.Add(WaitlistRetention))
}

// WaitlistPurgeDue: every row is deleted once 30 days have passed since launch.
func WaitlistPurgeDue(launchedAt *time.Time, now time.Time) bool {
	return launchedAt != nil && !now.Before(launchedAt.Add(WaitlistRetention))
}

// PurgeWaitlistIfDue runs from hourly maintenance. It does nothing until
// STABLECOIN_LAUNCHED_AT is set and 30 days have passed.
func (s *BillingService) PurgeWaitlistIfDue(ctx context.Context, now time.Time) (int64, error) {
	if !WaitlistPurgeDue(s.stablecoinLaunchedAt, now) {
		return 0, nil
	}
	return s.db.PurgeWaitlist(ctx)
}
