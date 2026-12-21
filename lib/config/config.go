package config

import (
	"fmt"
	"os"
	"strconv"
	"strings"
	"time"
)

type Config struct {
	ServerPort     string
	DatabaseURL    string
	RedisURL       string
	NatsURL        string
	JWTSecret      string
	JWTPrivateKey  string
	JWTPublicKeys  string
	JWTActiveKeyID string
	JWTIssuer      string
	JWTAudience    string
	LogLevel       string
	Environment    string

	BTCPayServerURL     string
	BTCPayAPIKey        string
	BTCPayStoreID       string
	BTCPayWebhookSecret string
	BTCPayPublicURL     string
	BitcoinReadinessURL string

	GooglePlayPackageName        string
	GooglePlayServiceAccountFile string
	GooglePlayRTDNAudience       string
	GooglePlayRTDNServiceAccount string
	PlayTrialDays                int

	PremiumPriceUSDCents int64
	PremiumPeriodDays    int
	RenewalMaxAheadDays  int
	CheckoutSuccessURL   string
	CheckoutCancelURL    string
	CORSOrigins          string
	BillingPublicURL     string

	AgentAuthToken          string
	BrowserProxyHost        string
	BrowserProxyPort        int
	BrowserProxyScheme      string
	BrowserExpectedEgressIP string

	ResendAPIKey         string
	TurnstileSecretKey   string
	ToolsRateLimitSecret string
	E2EAuthSecret        string
	E2EAuthAccountID     string
	PublicBaseURL        string

	AccessTokenTTL  time.Duration
	RefreshTokenTTL time.Duration

	// MoonPay Commerce stablecoin checkout (plan B7). Non-secret settings come
	// from the ConfigMap; the three keys come from the k8s Secret and are
	// optional, so billing-svc starts unchanged when they are not set.
	StablecoinCheckoutEnabled      bool
	StablecoinAllowedAccountHashes string
	MoonPayAPIBase                 string
	MoonPayCheckoutPrefix          string
	MoonPayPaylinkUSDCMonthly      string
	MoonPayPaylinkUSDCAnnual       string
	MoonPayPaylinkUSDTMonthly      string
	MoonPayPaylinkUSDTAnnual       string
	MoonPayChargeTTLMinutes        int
	MoonPayPublicAPIKey            string
	MoonPaySecretAPIKey            string
	MoonPayWebhookSharedToken      string
}

func Load() *Config {
	return &Config{
		ServerPort: envOrDefault("SERVER_PORT", "8080"),
		// No default: a fallback here silently connects every service to a
		// well-known account/password pair instead of failing loudly.
		DatabaseURL: envRequired("DATABASE_URL"),
		RedisURL:    envOrDefault("REDIS_URL", "redis://localhost:6379/0"),
		NatsURL:     envOrDefault("NATS_URL", "nats://localhost:4222"),
		// Legacy HS256; optional during EdDSA cutover (may be unset in production).
		JWTSecret: strings.TrimSpace(os.Getenv("JWT_SECRET")),
		// Private key + active kid are required only by auth mint (auth-svc checks).
		// Verifiers (wg-manager, billing) mount public keys only.
		JWTPrivateKey:  strings.TrimSpace(os.Getenv("JWT_ED25519_PRIVATE_KEY")),
		JWTPublicKeys:  envRequired("JWT_ED25519_PUBLIC_KEYS"),
		JWTActiveKeyID: strings.TrimSpace(os.Getenv("JWT_ACTIVE_KEY_ID")),
		JWTIssuer:      envOrDefault("JWT_ISSUER", "https://api.veritasvpn.cloud"),
		JWTAudience:    envOrDefault("JWT_AUDIENCE", "veritasvpn-api"),
		LogLevel:       envOrDefault("LOG_LEVEL", "info"),
		Environment:    envOrDefault("ENVIRONMENT", "development"),

		BTCPayServerURL:     os.Getenv("BTCPAY_SERVER_URL"),
		BTCPayAPIKey:        os.Getenv("BTCPAY_API_KEY"),
		BTCPayStoreID:       envOrDefault("BTCPAY_STORE_ID", "default"),
		BTCPayWebhookSecret: os.Getenv("BTCPAY_WEBHOOK_SECRET"),
		BTCPayPublicURL:     os.Getenv("BTCPAY_PUBLIC_URL"),
		BitcoinReadinessURL: os.Getenv("BITCOIN_READINESS_URL"),

		GooglePlayPackageName:        envOrDefault("GOOGLE_PLAY_PACKAGE_NAME", "cloud.veritasvpn"),
		GooglePlayServiceAccountFile: strings.TrimSpace(os.Getenv("GOOGLE_PLAY_SERVICE_ACCOUNT_JSON")),
		GooglePlayRTDNAudience:       strings.TrimSpace(os.Getenv("GOOGLE_PLAY_RTDN_AUDIENCE")),
		GooglePlayRTDNServiceAccount: strings.TrimSpace(os.Getenv("GOOGLE_PLAY_RTDN_PUSH_SERVICE_ACCOUNT")),
		PlayTrialDays:                intEnvOrDefault("PLAY_TRIAL_DAYS", 7),

		PremiumPriceUSDCents: int64EnvOrDefault("PREMIUM_PRICE_USD_CENTS", 300),
		PremiumPeriodDays:    intEnvOrDefault("PREMIUM_PERIOD_DAYS", 30),
		RenewalMaxAheadDays:  intEnvOrDefault("RENEWAL_MAX_AHEAD_DAYS", 730),
		CheckoutSuccessURL:   envOrDefault("CHECKOUT_SUCCESS_URL", "http://localhost:8000/billing/success.html"),
		CheckoutCancelURL:    envOrDefault("CHECKOUT_CANCEL_URL", "http://localhost:8000/billing/cancel.html"),
		CORSOrigins:          envOrDefault("CORS_ORIGINS", "http://localhost:8000,http://127.0.0.1:8000"),
		BillingPublicURL:     envOrDefault("BILLING_PUBLIC_URL", "http://localhost:8083"),

		// Validated non-empty by wg-manager (and any service that registers agents).
		AgentAuthToken:          strings.TrimSpace(os.Getenv("AGENT_AUTH_TOKEN")),
		BrowserProxyHost:        strings.TrimSpace(os.Getenv("BROWSER_PROXY_HOST")),
		BrowserProxyPort:        intEnvOrDefault("BROWSER_PROXY_PORT", 41080),
		BrowserProxyScheme:      envOrDefault("BROWSER_PROXY_SCHEME", "http"),
		BrowserExpectedEgressIP: strings.TrimSpace(os.Getenv("BROWSER_EXPECTED_EGRESS_IP")),

		ResendAPIKey:         os.Getenv("RESEND_API_KEY"),
		TurnstileSecretKey:   os.Getenv("TURNSTILE_SECRET_KEY"),
		ToolsRateLimitSecret: strings.TrimSpace(os.Getenv("TOOLS_RATE_LIMIT_SECRET")),
		E2EAuthSecret:        strings.TrimSpace(os.Getenv("E2E_AUTH_SECRET")),
		E2EAuthAccountID:     strings.TrimSpace(os.Getenv("VERITAS_E2E_ACCOUNT_ID")),
		PublicBaseURL:        envOrDefault("PUBLIC_BASE_URL", "https://veritasvpn.cloud"),

		StablecoinCheckoutEnabled:      boolEnvTrue("STABLECOIN_CHECKOUT_ENABLED"),
		StablecoinAllowedAccountHashes: strings.TrimSpace(os.Getenv("STABLECOIN_ALLOWED_ACCOUNT_HASHES")),
		MoonPayAPIBase:                 envOrDefault("MOONPAY_API_BASE", "https://api.hel.io"),
		MoonPayCheckoutPrefix:          envOrDefault("MOONPAY_CHECKOUT_PREFIX", "https://moonpay.hel.io/charge/"),
		MoonPayPaylinkUSDCMonthly:      strings.TrimSpace(os.Getenv("MOONPAY_PAYLINK_USDC_MONTHLY")),
		MoonPayPaylinkUSDCAnnual:       strings.TrimSpace(os.Getenv("MOONPAY_PAYLINK_USDC_ANNUAL")),
		MoonPayPaylinkUSDTMonthly:      strings.TrimSpace(os.Getenv("MOONPAY_PAYLINK_USDT_MONTHLY")),
		MoonPayPaylinkUSDTAnnual:       strings.TrimSpace(os.Getenv("MOONPAY_PAYLINK_USDT_ANNUAL")),
		MoonPayChargeTTLMinutes:        intEnvOrDefault("MOONPAY_CHARGE_TTL_MINUTES", 60),
		MoonPayPublicAPIKey:            strings.TrimSpace(os.Getenv("MOONPAY_PUBLIC_API_KEY")),
		MoonPaySecretAPIKey:            strings.TrimSpace(os.Getenv("MOONPAY_SECRET_API_KEY")),
		MoonPayWebhookSharedToken:      strings.TrimSpace(os.Getenv("MOONPAY_WEBHOOK_SHARED_TOKEN")),

		AccessTokenTTL:  durationEnvOrDefault("ACCESS_TOKEN_TTL", 1*time.Hour),
		RefreshTokenTTL: durationEnvOrDefault("REFRESH_TOKEN_TTL", 7*24*time.Hour),
	}
}

// boolEnvTrue is true only when the variable is exactly "true" (any case).
func boolEnvTrue(key string) bool {
	return strings.EqualFold(strings.TrimSpace(os.Getenv(key)), "true")
}

// MoonPayConfigured reports whether any MoonPay secret is present. When no
// MoonPay secret is set, MoonPay stays completely off.
func (c *Config) MoonPayConfigured() bool {
	return c.MoonPayPublicAPIKey != "" || c.MoonPaySecretAPIKey != "" || c.MoonPayWebhookSharedToken != ""
}

// MoonPayAllowedAccountHashes splits STABLECOIN_ALLOWED_ACCOUNT_HASHES.
func (c *Config) MoonPayAllowedAccountHashes() []string {
	var out []string
	for _, p := range strings.Split(c.StablecoinAllowedAccountHashes, ",") {
		if p = strings.TrimSpace(p); p != "" {
			out = append(out, p)
		}
	}
	return out
}

func envOrDefault(key, defaultVal string) string {
	if val := os.Getenv(key); val != "" {
		return val
	}
	return defaultVal
}

// envRequired returns a non-empty trimmed env value or exits the process.
func envRequired(key string) string {
	val := strings.TrimSpace(os.Getenv(key))
	if val == "" {
		fmt.Fprintf(os.Stderr, "missing required env: %s\n", key)
		os.Exit(1)
	}
	return val
}

func intEnvOrDefault(key string, defaultVal int) int {
	val := os.Getenv(key)
	if val == "" {
		return defaultVal
	}
	n, err := strconv.Atoi(val)
	if err != nil {
		return defaultVal
	}
	return n
}

func int64EnvOrDefault(key string, defaultVal int64) int64 {
	val := os.Getenv(key)
	if val == "" {
		return defaultVal
	}
	n, err := strconv.ParseInt(val, 10, 64)
	if err != nil {
		return defaultVal
	}
	return n
}

func durationEnvOrDefault(key string, defaultVal time.Duration) time.Duration {
	val := os.Getenv(key)
	if val == "" {
		return defaultVal
	}
	d, err := time.ParseDuration(val)
	if err != nil {
		return defaultVal
	}
	return d
}

func (c *Config) IsProduction() bool {
	return strings.ToLower(c.Environment) == "production"
}

func (c *Config) IsDevelopment() bool {
	return strings.ToLower(c.Environment) == "development"
}

func (c *Config) ServerAddr() string {
	if strings.HasPrefix(c.ServerPort, ":") {
		return c.ServerPort
	}
	return ":" + c.ServerPort
}

func (c *Config) HTTPServerAddr() string {
	if strings.HasPrefix(c.ServerPort, ":") {
		return c.ServerPort
	}
	return ":" + c.ServerPort
}

func (c *Config) GRPCServerAddr() string {
	port, err := strconv.Atoi(strings.TrimPrefix(c.ServerPort, ":"))
	if err != nil {
		port = 8080
	}
	return ":" + strconv.Itoa(port+1000)
}

func (c *Config) AllowedCORSOrigins() []string {
	parts := strings.Split(c.CORSOrigins, ",")
	out := make([]string, 0, len(parts))
	for _, p := range parts {
		p = strings.TrimSpace(p)
		if p != "" {
			out = append(out, p)
		}
	}
	return out
}

// UseMockBTCPay returns true only when explicitly allowed for local/dev
// (ALLOW_MOCK_BTCPAY=true) and real BTCPay credentials are missing.
// Production never uses mock. Public deployments must leave ALLOW_MOCK_BTCPAY unset.
func (c *Config) UseMockBTCPay() bool {
	if c.IsProduction() {
		return false
	}
	if strings.ToLower(os.Getenv("ALLOW_MOCK_BTCPAY")) != "true" {
		return false
	}
	return c.BTCPayAPIKey == "" || c.BTCPayServerURL == "" || strings.Contains(c.BTCPayServerURL, "btcpay:49392")
}

// GooglePlayEnabled reports whether a service-account file is configured.
// An empty path leaves Play endpoints disabled; Bitcoin billing is unchanged.
func (c *Config) GooglePlayEnabled() bool {
	return strings.TrimSpace(c.GooglePlayServiceAccountFile) != ""
}

// RequireBTCPayProduction validates that production billing has real BTCPay credentials
// and a webhook secret. Call from billing-svc main before serving.
func (c *Config) RequireBTCPayProduction() error {
	if !c.IsProduction() {
		return nil
	}
	missing := make([]string, 0, 4)
	if c.BTCPayServerURL == "" || strings.Contains(c.BTCPayServerURL, "btcpay:49392") {
		missing = append(missing, "BTCPAY_SERVER_URL")
	}
	if c.BTCPayAPIKey == "" {
		missing = append(missing, "BTCPAY_API_KEY")
	}
	if c.BTCPayStoreID == "" {
		missing = append(missing, "BTCPAY_STORE_ID")
	}
	if c.BTCPayWebhookSecret == "" {
		missing = append(missing, "BTCPAY_WEBHOOK_SECRET")
	}
	if len(missing) > 0 {
		return fmt.Errorf("production billing requires: %s", strings.Join(missing, ", "))
	}
	return nil
}
