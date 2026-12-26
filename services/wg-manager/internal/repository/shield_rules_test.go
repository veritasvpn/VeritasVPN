package repository

import (
	"context"
	"errors"
	"os"
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/veritasvpn/services/wg-manager/internal/migrate"
	"github.com/veritasvpn/services/wg-manager/internal/shieldrules"
)

func TestShieldRulesCRUDCapAndAccountIsolation(t *testing.T) {
	dsn := os.Getenv("WG_TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("requires disposable WG_TEST_DATABASE_URL")
	}
	ctx := context.Background()
	pool, err := pgxpool.New(ctx, dsn)
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()
	if err := migrate.Up(ctx, pool); err != nil {
		t.Fatal(err)
	}
	if err := migrate.Up(ctx, pool); err != nil {
		t.Fatalf("migration 012 must be idempotent: %v", err)
	}
	repo := NewPostgres(pool)
	a, b := "acct-rules-a", "acct-rules-b"
	_, _ = pool.Exec(ctx, "DELETE FROM shield_custom_rules WHERE user_id IN ($1, $2)", a, b)

	rule, err := repo.UpsertShieldRule(ctx, a, "ads.example", shieldrules.KindBlock)
	if err != nil {
		t.Fatal(err)
	}
	again, err := repo.UpsertShieldRule(ctx, a, "ads.example", shieldrules.KindAllow)
	if err != nil {
		t.Fatal(err)
	}
	if again.ID != rule.ID || again.Kind != shieldrules.KindAllow {
		t.Fatalf("same domain should update kind in place: %+v vs %+v", rule, again)
	}
	if _, err := repo.UpsertShieldRule(ctx, b, "ads.example", shieldrules.KindBlock); err != nil {
		t.Fatal(err)
	}
	list, err := repo.ListShieldRules(ctx, a)
	if err != nil || len(list) != 1 || list[0].Kind != shieldrules.KindAllow {
		t.Fatalf("list a: %+v %v", list, err)
	}

	if err := repo.DeleteShieldRule(ctx, b, rule.ID); !errors.Is(err, ErrShieldRuleNotFound) {
		t.Fatalf("other account must not delete a rule: %v", err)
	}
	if err := repo.DeleteShieldRule(ctx, a, rule.ID); err != nil {
		t.Fatal(err)
	}
	if err := repo.DeleteShieldRule(ctx, a, rule.ID); !errors.Is(err, ErrShieldRuleNotFound) {
		t.Fatalf("second delete: %v", err)
	}

	for i := 0; i < shieldrules.MaxRulesPerUser; i++ {
		if _, err := repo.UpsertShieldRule(ctx, a, domainN(i), shieldrules.KindBlock); err != nil {
			t.Fatalf("rule %d: %v", i, err)
		}
	}
	if _, err := repo.UpsertShieldRule(ctx, a, "one-too-many.example", shieldrules.KindBlock); !errors.Is(err, ErrShieldRuleCap) {
		t.Fatalf("cap: %v", err)
	}
	if _, err := repo.UpsertShieldRule(ctx, a, domainN(0), shieldrules.KindAllow); err != nil {
		t.Fatalf("changing an existing rule at the cap must work: %v", err)
	}
	if err := repo.DeleteAccountShieldRules(ctx, a); err != nil {
		t.Fatal(err)
	}
	list, err = repo.ListShieldRules(ctx, a)
	if err != nil || len(list) != 0 {
		t.Fatalf("account delete: %+v %v", list, err)
	}
	list, err = repo.ListShieldRules(ctx, b)
	if err != nil || len(list) != 1 {
		t.Fatalf("other account rules must remain: %+v %v", list, err)
	}
}

func domainN(i int) string {
	return "d" + string(rune('a'+i/26)) + string(rune('a'+i%26)) + ".example"
}
