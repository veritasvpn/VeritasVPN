// gen-vouchers creates prepaid voucher or gift codes.
// Plaintext codes are printed once to stdout. Only SHA-256 hashes are written
// to Postgres when DATABASE_URL is set. With -sql, INSERT statements for the
// hashes are printed to stderr instead, so stdout stays the list of codes.
package main

import (
	"context"
	"flag"
	"fmt"
	"os"
	"strings"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/veritasvpn/services/billing-svc/internal/repository"
)

func main() {
	count := flag.Int("count", 1, "number of codes")
	days := flag.Int("days", 30, "days per code: 30, 90, or 365")
	kind := flag.String("kind", "gift", "sold, gift, or promo")
	batch := flag.String("batch", "", "batch label")
	expires := flag.String("expires", "", "optional expiry date YYYY-MM-DD")
	sqlOut := flag.Bool("sql", false, "print INSERT statements for hashes to stderr instead of writing the database")
	flag.Parse()

	if *count < 1 || *count > 10000 {
		fatal("count must be between 1 and 10000")
	}
	if *days != 30 && *days != 90 && *days != 365 {
		fatal("days must be 30, 90, or 365")
	}
	switch *kind {
	case "sold", "gift", "promo":
	default:
		fatal("kind must be sold, gift, or promo")
	}
	var expiresAt *time.Time
	if *expires != "" {
		t, err := time.Parse("2006-01-02", *expires)
		if err != nil {
			fatal("expires must be YYYY-MM-DD")
		}
		expiresAt = &t
	}

	type item struct{ code, hash string }
	items := make([]item, 0, *count)
	for i := 0; i < *count; i++ {
		code, err := repository.GenerateVoucherCode()
		if err != nil {
			fatal(err.Error())
		}
		items = append(items, item{code: code, hash: repository.HashVoucherCode(code)})
	}

	dsn := os.Getenv("DATABASE_URL")
	if dsn != "" && !*sqlOut {
		ctx := context.Background()
		pool, err := pgxpool.New(ctx, dsn)
		if err != nil {
			fatal("database connection failed")
		}
		defer pool.Close()
		repo := repository.NewPostgres(pool)
		for _, it := range items {
			if err := repo.InsertVoucherHash(ctx, it.hash, *days, *batch, *kind, expiresAt); err != nil {
				fatal("could not store voucher hash")
			}
		}
	} else {
		for _, it := range items {
			exp := "NULL"
			if expiresAt != nil {
				exp = "'" + expiresAt.Format("2006-01-02") + "'"
			}
			fmt.Fprintf(os.Stderr, "INSERT INTO vouchers (code_hash, days, batch, kind, expires_at) VALUES ('%s', %d, '%s', '%s', %s);\n", it.hash, *days, sqlQuote(*batch), *kind, exp)
		}
	}

	fmt.Fprintln(os.Stderr, "Plaintext codes follow on stdout. They are not stored. Save them now.")
	for _, it := range items {
		fmt.Println(group(it.code))
	}
}

func group(code string) string {
	var parts []string
	for i := 0; i < len(code); i += 5 {
		end := i + 5
		if end > len(code) {
			end = len(code)
		}
		parts = append(parts, code[i:end])
	}
	return strings.Join(parts, "-")
}

func sqlQuote(s string) string {
	return strings.ReplaceAll(s, "'", "''")
}

func fatal(msg string) {
	fmt.Fprintln(os.Stderr, msg)
	os.Exit(1)
}
