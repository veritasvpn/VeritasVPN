package main

import (
	"context"
	"fmt"
	"net/http"
	"os"
	"os/signal"
	"strings"
	"syscall"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/nats-io/nats.go"
	"github.com/veritasvpn/lib/config"
	"github.com/veritasvpn/lib/logging"
	"github.com/veritasvpn/services/billing-svc/internal/handler"
	"github.com/veritasvpn/services/billing-svc/internal/metrics"
	"github.com/veritasvpn/services/billing-svc/internal/migrate"
	"github.com/veritasvpn/services/billing-svc/internal/provider"
	"github.com/veritasvpn/services/billing-svc/internal/repository"
	"github.com/veritasvpn/services/billing-svc/internal/service"
	"github.com/veritasvpn/services/billing-svc/internal/tokenauth"
	"go.uber.org/zap"
)

func main() {
	cfg := config.Load()
	log, err := logging.New(cfg.LogLevel)
	if err != nil {
		fmt.Fprintf(os.Stderr, "failed to initialize logger: %v\n", err)
		os.Exit(1)
	}
	defer log.Sync()

	if err := cfg.RequireBTCPayProduction(); err != nil {
		log.Fatal("invalid production billing config", zap.Error(err))
	}

	if cfg.BTCPayAPIKey != "" && cfg.BTCPayServerURL != "" &&
		!strings.Contains(cfg.BTCPayServerURL, "btcpay:49392") &&
		strings.ToLower(os.Getenv("ALLOW_MOCK_BTCPAY")) == "true" {
		log.Warn("ALLOW_MOCK_BTCPAY=true is set but real BTCPay credentials are present — mock mode will NOT be used")
	}

	dbPool, err := connectDatabase(cfg.DatabaseURL, log)
	if err != nil {
		log.Fatal("database unavailable after retries", zap.Error(err))
	}
	defer dbPool.Close()
	log.Info("connected to PostgreSQL")

	ctx := context.Background()
	if err := migrate.Up(ctx, dbPool); err != nil {
		log.Fatal("failed to apply billing migrations", zap.Error(err))
	}
	log.Info("billing migrations applied")

	var natsConn *nats.Conn
	if cfg.NatsURL != "" {
		nc, err := nats.Connect(cfg.NatsURL,
			nats.RetryOnFailedConnect(true),
			nats.MaxReconnects(-1),
			nats.ReconnectWait(2*time.Second),
			nats.Timeout(5*time.Second),
			nats.DisconnectErrHandler(func(_ *nats.Conn, err error) {
				log.Warn("NATS connection interrupted; reconnecting", zap.Error(err))
			}),
			nats.ReconnectHandler(func(nc *nats.Conn) {
				log.Info("NATS connection restored", zap.String("url", logging.RedactURL(nc.ConnectedUrl())))
			}),
			nats.ClosedHandler(func(_ *nats.Conn) {
				log.Warn("NATS connection closed")
			}),
		)
		if err != nil {
			log.Warn("failed to connect to NATS, continuing without events", zap.Error(err))
		} else {
			natsConn = nc
			log.Info("connected to NATS")
			defer natsConn.Close()
		}
	}

	db := repository.NewPostgres(dbPool)

	var redisStore *repository.Redis
	if cfg.RedisURL != "" {
		rs, err := repository.NewRedis(cfg.RedisURL)
		if err != nil {
			log.Fatal("redis unavailable", zap.Error(err))
		}
		redisStore = rs
		log.Info("connected to Redis for token blacklist")
	} else if cfg.IsProduction() {
		// Without Redis this service cannot see the revocation list, so a token
		// revoked at sign-out or account deletion would still buy subscription
		// changes until it expired.
		log.Fatal("REDIS_URL is required in production so revoked access tokens are rejected")
	} else {
		log.Warn("REDIS_URL empty — revoked access tokens will not be rejected by billing-svc")
	}

	var (
		invoiceCreator provider.InvoiceCreator
		btcpay         *provider.BTCPayProvider
		mock           *provider.MockBTCPayProvider
	)

	useMock := cfg.UseMockBTCPay()
	if useMock {
		mock = provider.NewMockBTCPayProvider(cfg.BillingPublicURL)
		invoiceCreator = mock
		log.Warn("BTCPay mock mode enabled — no real Bitcoin invoices")
	} else {
		btcpay = provider.NewBTCPayProvider(
			log,
			cfg.BTCPayServerURL,
			cfg.BTCPayAPIKey,
			cfg.BTCPayStoreID,
			cfg.BTCPayWebhookSecret,
			cfg.CheckoutSuccessURL,
		)
		if cfg.BTCPayPublicURL != "" {
			btcpay.SetPublicURL(cfg.BTCPayPublicURL)
		}
		invoiceCreator = btcpay
		log.Info("BTCPay provider configured", zap.String("url", cfg.BTCPayServerURL), zap.String("store", cfg.BTCPayStoreID))
		if cfg.BTCPayWebhookSecret == "" {
			log.Warn("BTCPAY_WEBHOOK_SECRET is empty — webhooks will be rejected")
		}
	}

	svc := service.New(log, db, natsConn, invoiceCreator, btcpay, mock, service.BillingConfig{
		PremiumPriceUSDCents: cfg.PremiumPriceUSDCents,
		PremiumPeriodDays:    cfg.PremiumPeriodDays,
		RenewalMaxAheadDays:  cfg.RenewalMaxAheadDays,
		BitcoinReadinessURL:  cfg.BitcoinReadinessURL,
	})
	if launchedAt, err := service.StablecoinLaunchedAtFromEnv(); err != nil {
		log.Warn("ignoring invalid STABLECOIN_LAUNCHED_AT; waitlist purge stays off", zap.Error(err))
	} else {
		svc.SetStablecoinLaunchedAt(launchedAt)
	}
	if cfg.GooglePlayEnabled() {
		playClient, err := provider.NewGooglePlayClient(cfg.GooglePlayPackageName, cfg.GooglePlayServiceAccountFile, cfg.PlayTrialDays)
		if err != nil {
			log.Error("Google Play billing disabled because credentials could not be loaded", zap.Error(err))
		} else {
			var push provider.PushVerifier
			if cfg.GooglePlayRTDNAudience != "" {
				push = provider.NewGooglePubSubAuth(cfg.GooglePlayRTDNAudience, cfg.GooglePlayRTDNServiceAccount)
			} else {
				log.Warn("GOOGLE_PLAY_RTDN_AUDIENCE is empty — Play renewals will not be applied until the app verifies them")
			}
			svc.SetPlayBilling(service.NewPlayBilling(log, db, playClient, push, svc.PublishEvent))
			log.Info("Google Play billing configured", zap.String("package", cfg.GooglePlayPackageName))
			go syncPlayVoids(log, svc)
		}
	} else {
		log.Info("Google Play billing is not configured")
	}

	tokenVerifier, err := tokenauth.NewVerifierWithKeys(
		cfg.JWTSecret,
		cfg.JWTPublicKeys,
		cfg.JWTIssuer,
		cfg.JWTAudience,
		redisStore,
	)
	if err != nil {
		log.Fatal("invalid JWT verifier configuration", zap.Error(err))
	}
	// MoonPay Commerce (plan B7). Wired only when a MoonPay secret is set;
	// otherwise MoonPay stays completely off and nothing else changes.
	if cfg.MoonPayConfigured() {
		svc.ConfigureMoonPay(provider.NewMoonPayProvider(provider.MoonPayConfig{
			APIBase:      cfg.MoonPayAPIBase,
			PublicAPIKey: cfg.MoonPayPublicAPIKey,
			SecretAPIKey: cfg.MoonPaySecretAPIKey,
			SharedToken:  cfg.MoonPayWebhookSharedToken,
		}), service.StablecoinConfig{
			CheckoutEnabled:      cfg.StablecoinCheckoutEnabled,
			AllowedAccountHashes: cfg.MoonPayAllowedAccountHashes(),
			CheckoutPrefix:       cfg.MoonPayCheckoutPrefix,
			PaylinkUSDCMonthly:   cfg.MoonPayPaylinkUSDCMonthly,
			PaylinkUSDCAnnual:    cfg.MoonPayPaylinkUSDCAnnual,
			PaylinkUSDTMonthly:   cfg.MoonPayPaylinkUSDTMonthly,
			PaylinkUSDTAnnual:    cfg.MoonPayPaylinkUSDTAnnual,
			ChargeTTL:            time.Duration(cfg.MoonPayChargeTTLMinutes) * time.Minute,
		})
		log.Info("MoonPay stablecoin provider configured",
			zap.Bool("checkout_enabled", cfg.StablecoinCheckoutEnabled),
			zap.Bool("api_keys_set", cfg.MoonPayPublicAPIKey != "" && cfg.MoonPaySecretAPIKey != ""),
			zap.Bool("webhook_token_set", cfg.MoonPayWebhookSharedToken != ""))
	} else {
		log.Info("MoonPay stablecoin provider is not configured")
	}

	billingMetrics := metrics.New()
	svc.SetMetrics(billingMetrics)
	billingHandler := handler.NewBillingHandler(log, svc, tokenVerifier, cfg.AllowedCORSOrigins(), cfg.CheckoutSuccessURL, useMock)
	billingHandler.SetMetrics(billingMetrics)

	mux := http.NewServeMux()
	billingHandler.RegisterRoutes(mux)

	// Background expiry worker
	purgeWaitlist := func() {
		if purged, err := svc.PurgeWaitlistIfDue(context.Background(), time.Now().UTC()); err != nil {
			log.Error("waitlist purge failed", zap.Error(err))
		} else if purged > 0 {
			log.Info("waitlist purged after stablecoin launch", zap.Int64("count", purged))
		}
	}
	go func() {
		ticker := time.NewTicker(1 * time.Hour)
		defer ticker.Stop()
		for {
			purgeWaitlist()
			if summary, err := svc.RunHourlyReconcile(context.Background()); err != nil {
				log.Error("payment reconciliation failed", zap.Error(err))
			} else if summary.Settled > 0 || summary.PaidNotCredited > 0 || summary.ProviderErrors > 0 {
				log.Info("payment reconciliation completed",
					zap.Int("pending_checked", summary.PendingChecked),
					zap.Int("failed_checked", summary.FailedChecked),
					zap.Int("settled", summary.Settled),
					zap.Int("late_settled", summary.LateSettled),
					zap.Int("paid_not_credited", summary.PaidNotCredited),
					zap.Int("provider_errors", summary.ProviderErrors),
				)
			}
			n, err := svc.ExpireDueSubscriptions(context.Background())
			if err != nil {
				log.Error("expiry worker failed", zap.Error(err))
			} else if n > 0 {
				log.Info("expired premium subscriptions", zap.Int("count", n))
			}
			<-ticker.C
		}
	}()

	addr := cfg.ServerAddr()
	srv := &http.Server{
		Addr:              addr,
		Handler:           limitRequestBody(securityHeaders(mux)),
		ReadHeaderTimeout: 10 * time.Second,
		ReadTimeout:       15 * time.Second,
		WriteTimeout:      15 * time.Second,
		IdleTimeout:       60 * time.Second,
	}

	go func() {
		log.Info("billing-svc starting", zap.String("addr", addr))
		if err := srv.ListenAndServe(); err != nil && err != http.ErrServerClosed {
			log.Fatal("HTTP server failed", zap.Error(err))
		}
	}()

	quit := make(chan os.Signal, 1)
	signal.Notify(quit, syscall.SIGINT, syscall.SIGTERM)
	<-quit

	log.Info("shutting down billing-svc...")
	shutdownCtx, shutdownCancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer shutdownCancel()
	if err := srv.Shutdown(shutdownCtx); err != nil {
		log.Fatal("server forced to shutdown", zap.Error(err))
	}
	log.Info("billing-svc stopped")
}

func syncPlayVoids(log *logging.Logger, svc *service.BillingService) {
	log.Info("google play voided purchase sync enabled", "interval", service.PlayVoidedSyncInterval.String())
	run := func() {
		n, err := svc.SyncPlayVoidedPurchases(context.Background())
		if err != nil {
			log.Error("google play voided purchase sync failed", "error", err.Error(), "recorded", n)
			return
		}
		if n > 0 {
			log.Info("google play voided purchases recorded", "count", n)
		}
	}
	run()
	ticker := time.NewTicker(service.PlayVoidedSyncInterval)
	defer ticker.Stop()
	for range ticker.C {
		run()
	}
}

func connectDatabase(databaseURL string, log *logging.Logger) (*pgxpool.Pool, error) {
	var lastErr error
	deadline := time.Now().Add(5 * time.Minute)
	for attempt := 1; ; attempt++ {
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		pool, err := pgxpool.New(ctx, databaseURL)
		if err == nil {
			err = pool.Ping(ctx)
		}
		cancel()
		if err == nil {
			return pool, nil
		}
		if pool != nil {
			pool.Close()
		}
		lastErr = err
		if time.Now().After(deadline) {
			return nil, lastErr
		}
		if attempt == 1 || attempt%10 == 0 {
			log.Warn("PostgreSQL unavailable; retrying", "attempt", attempt, "error", err)
		}
		time.Sleep(2 * time.Second)
	}
}

// maxRequestBody bounds any single request body, including the public BTCPay
// webhook, which reads the whole payload before it can verify the signature.
const maxRequestBody = 1 << 20 // 1 MiB

func limitRequestBody(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Body != nil {
			r.Body = http.MaxBytesReader(w, r.Body, maxRequestBody)
		}
		next.ServeHTTP(w, r)
	})
}

func securityHeaders(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("X-Frame-Options", "DENY")
		w.Header().Set("Referrer-Policy", "no-referrer")
		w.Header().Set("Permissions-Policy", "camera=(), microphone=(), geolocation=()")
		w.Header().Set("Strict-Transport-Security", "max-age=31536000; includeSubDomains")
		w.Header().Set("Content-Security-Policy", "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'")
		w.Header().Set("Cache-Control", "no-store")
		next.ServeHTTP(w, r)
	})
}
