package service

import (
	"testing"
	"time"
)

func TestParseStablecoinLaunchedAt(t *testing.T) {
	if got, err := ParseStablecoinLaunchedAt(""); err != nil || got != nil {
		t.Fatalf("empty: %v %v", got, err)
	}
	got, err := ParseStablecoinLaunchedAt("2027-01-10T12:00:00-03:00")
	if err != nil || got == nil || got.Format(time.RFC3339) != "2027-01-10T15:00:00Z" {
		t.Fatalf("parsed %v %v", got, err)
	}
	if _, err := ParseStablecoinLaunchedAt("next tuesday"); err == nil {
		t.Fatal("invalid value accepted")
	}
}

func TestWaitlistPurgeDue(t *testing.T) {
	launch := time.Date(2027, 1, 10, 0, 0, 0, 0, time.UTC)
	day := 24 * time.Hour
	cases := []struct {
		name     string
		launched *time.Time
		now      time.Time
		due      bool
		banner   bool
	}{
		{"unset", nil, launch.Add(400 * day), false, false},
		{"before launch", &launch, launch.Add(-time.Hour), false, false},
		{"at launch", &launch, launch, false, true},
		{"day 29", &launch, launch.Add(29 * day), false, true},
		{"just before day 30", &launch, launch.Add(30*day - time.Second), false, true},
		{"day 30", &launch, launch.Add(30 * day), true, false},
		{"after day 30", &launch, launch.Add(90 * day), true, false},
	}
	for _, c := range cases {
		if got := WaitlistPurgeDue(c.launched, c.now); got != c.due {
			t.Errorf("%s: purge due = %v, want %v", c.name, got, c.due)
		}
		if got := launchBannerActive(c.launched, c.now); got != c.banner {
			t.Errorf("%s: banner = %v, want %v", c.name, got, c.banner)
		}
	}
}
