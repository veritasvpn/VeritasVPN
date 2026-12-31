package service

import (
	"context"
	"crypto/rand"
	"encoding/base32"
	"encoding/json"
	"errors"
	"fmt"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/veritasvpn/lib/logging"
	"github.com/veritasvpn/services/billing-svc/internal/model"
	"github.com/veritasvpn/services/billing-svc/internal/provider"
	"github.com/veritasvpn/services/billing-svc/internal/repository"
	"go.uber.org/zap"
)

// MoonPay Commerce stablecoin checkout (plan B7). Inert until the MoonPay
// secrets are configured; new checkouts also need STABLECOIN_CHECKOUT_ENABLED.

// MoonPayClient is the subset of the MoonPay Commerce API used by billing-svc.
type MoonPayClient interface {
	APIConfigured() bool
	WebhookConfigured() bool
	CreateCharge(ctx context.Context, req provider.CreateChargeRequest) (*provider.MoonPayCharge, error)
	GetCharge(ctx context.Context, token string) (*provider.MoonPayChargeStatus, error)
	ExpireCharge(ctx context.Context, token string) error
	ListPaylinkTransactions(ctx context.Context, paylinkID string) ([]provider.MoonPayTransaction, error)
	VerifyWebhookSignature(rawBody []byte, signature string) error
}

// StablecoinConfig holds the non-secret MoonPay settings (plan B7).
type StablecoinConfig struct {
	CheckoutEnabled      bool
	AllowedAccountHashes []string
	CheckoutPrefix       string
	PaylinkUSDCMonthly   string
	PaylinkUSDCAnnual    string
	PaylinkUSDTMonthly   string
	PaylinkUSDTAnnual    string
	ChargeTTL            time.Duration
}

const (
	moonPayExpiryGrace       = 15 * time.Minute
	moonPayPaylinkScanWindow = 48 * time.Hour
	moonPayDefaultChargeTTL  = 60 * time.Minute
	stablecoinMinorMonthly   = 3000000
	stablecoinMinorAnnual    = 30000000
)

var (
	// ErrStablecoinOff is returned when stablecoin checkout is disabled or the
	// account is not on the staged launch list.
	ErrStablecoinOff = errors.New("stablecoin checkout is not open")
	// ErrMoonPayWebhookUnauthorized is returned for a missing or bad signature.
	ErrMoonPayWebhookUnauthorized = errors.New("moonpay webhook signature rejected")
	// ErrMoonPayTemporary is returned when our own temporary failure should make
	// MoonPay retry the webhook.
	ErrMoonPayTemporary = errors.New("moonpay webhook could not be processed right now")
	// ErrStablecoinInvalidAsset is returned for an asset other than usdc/usdt.
	ErrStablecoinInvalidAsset = errors.New("unsupported stablecoin asset")
)

// moonPayStore is the optional MoonPay storage implemented by the Postgres
// repository and the in-memory test store.
type moonPayStore interface {
	CreateMoonPayPayment(ctx context.Context, pr *model.PaymentRecord) error
	AttachMoonPayCharge(ctx context.Context, orderRef, chargeToken string) error
	FailMoonPayOrder(ctx context.Context, orderRef string) error
	GetMoonPayPaymentByChargeToken(ctx context.Context, token string) (*model.PaymentRecord, error)
	GetMoonPayPaymentByOrderRef(ctx context.Context, ref string) (*model.PaymentRecord, error)
	GetMoonPayPaymentByProviderPaymentID(ctx context.Context, id string) (*model.PaymentRecord, error)
	ListOpenMoonPayPayments(ctx context.Context, accountID string) ([]model.PaymentRecord, error)
	RecordMoonPayUnderpaid(ctx context.Context, id string, receivedMinor int64) error
	FlagMoonPayReview(ctx context.Context, id, state string, receivedMinor int64, providerPaymentID string) error
	FailExpiredMoonPayPayments(ctx context.Context, now time.Time, grace time.Duration) (int64, error)
	CountNeedsReview(ctx context.Context) (int64, error)
	LatestMoonPayReview(ctx context.Context, accountID string) (string, error)
	SettleMoonPayOrderTx(ctx context.Context, orderRef string, st repository.MoonPaySettlement, apply func(pr *model.PaymentRecord, sub *model.Subscription) error) (bool, bool, error)
}

// ConfigureMoonPay wires the MoonPay provider. Passing nil leaves MoonPay off.
func (s *BillingService) ConfigureMoonPay(client MoonPayClient, cfg StablecoinConfig) {
	if cfg.ChargeTTL <= 0 {
		cfg.ChargeTTL = moonPayDefaultChargeTTL
	}
	if cfg.CheckoutPrefix == "" {
		cfg.CheckoutPrefix = "https://moonpay.hel.io/charge/"
	}
	s.moonpay = client
	s.stablecoin = cfg
}

func (s *BillingService) mpStore() (moonPayStore, bool) {
	st, ok := s.db.(moonPayStore)
	return st, ok
}

// StablecoinCheckoutOpen reports whether new stablecoin checkouts are possible
// at all (switch on and MoonPay configured), regardless of account.
func (s *BillingService) StablecoinCheckoutOpen() bool {
	return s.stablecoin.CheckoutEnabled && s.moonPayProviderReady()
}

// moonPayProviderReady reports whether MoonPay is configured well enough to
// create charges. It does not depend on the kill switch.
func (s *BillingService) moonPayProviderReady() bool {
	if s.moonpay == nil || !s.moonpay.APIConfigured() {
		return false
	}
	if _, ok := s.mpStore(); !ok {
		return false
	}
	c := s.stablecoin
	return c.PaylinkUSDCMonthly != "" && c.PaylinkUSDCAnnual != "" && c.PaylinkUSDTMonthly != "" && c.PaylinkUSDTAnnual != ""
}

// moonPayProcessingReady reports whether webhooks, polling and reconciliation
// can run. They keep running when the kill switch is off.
func (s *BillingService) moonPayProcessingReady() bool {
	if s.moonpay == nil {
		return false
	}
	_, ok := s.mpStore()
	return ok
}

func (s *BillingService) paylinkFor(asset, planID string) string {
	switch asset + "/" + planID {
	case "usdc/" + model.PlanMonthly:
		return s.stablecoin.PaylinkUSDCMonthly
	case "usdc/" + model.PlanAnnual:
		return s.stablecoin.PaylinkUSDCAnnual
	case "usdt/" + model.PlanMonthly:
		return s.stablecoin.PaylinkUSDTMonthly
	case "usdt/" + model.PlanAnnual:
		return s.stablecoin.PaylinkUSDTAnnual
	}
	return ""
}

func (s *BillingService) knownPaylink(id string) bool {
	if id == "" {
		return false
	}
	c := s.stablecoin
	return id == c.PaylinkUSDCMonthly || id == c.PaylinkUSDCAnnual || id == c.PaylinkUSDTMonthly || id == c.PaylinkUSDTAnnual
}

func normalizeAsset(asset string) (string, bool) {
	switch strings.ToLower(strings.TrimSpace(asset)) {
	case model.AssetUSDC:
		return model.AssetUSDC, true
	case model.AssetUSDT:
		return model.AssetUSDT, true
	}
	return "", false
}

func stablecoinMinor(plan model.Plan) int64 {
	if plan.ID == model.PlanAnnual {
		return stablecoinMinorAnnual
	}
	return stablecoinMinorMonthly
}

// StablecoinAvailableFor reports whether the signed-in account may start a
// stablecoin checkout for the asset right now.
func (s *BillingService) StablecoinAvailableFor(accountID, asset string) bool {
	if !s.stablecoin.CheckoutEnabled || !s.moonPayProviderReady() {
		return false
	}
	asset, ok := normalizeAsset(asset)
	if !ok {
		return false
	}
	plan := model.PlanMonthly
	if s.paylinkFor(asset, plan) == "" {
		return false
	}
	if len(s.stablecoin.AllowedAccountHashes) == 0 {
		return true
	}
	h := strings.ToLower(logging.HashIdentifier(accountID))
	for _, allowed := range s.stablecoin.AllowedAccountHashes {
		if strings.ToLower(strings.TrimSpace(allowed)) == h {
			return true
		}
	}
	return false
}

// PaymentMethods is returned by GET /api/v1/billing/methods.
type PaymentMethods struct {
	Bitcoin string `json:"bitcoin"`
	USDC    string `json:"usdc"`
	USDT    string `json:"usdt"`
}

// Methods reports which payment methods the account can use.
func (s *BillingService) Methods(ctx context.Context, accountID string) PaymentMethods {
	out := PaymentMethods{Bitcoin: "ready", USDC: "off", USDT: "off"}
	if err := s.bitcoinReady(ctx); err != nil {
		if errors.Is(err, ErrBitcoinWalletNotConfigured) {
			out.Bitcoin = "off"
		} else {
			out.Bitcoin = "syncing"
		}
	}
	if s.StablecoinAvailableFor(accountID, model.AssetUSDC) {
		out.USDC = "ready"
	}
	if s.StablecoinAvailableFor(accountID, model.AssetUSDT) {
		out.USDT = "ready"
	}
	return out
}

func newOrderRef() (string, error) {
	var b [16]byte
	if _, err := rand.Read(b[:]); err != nil {
		return "", err
	}
	return strings.ToLower(base32.StdEncoding.WithPadding(base32.NoPadding).EncodeToString(b[:])), nil
}

// CreateStablecoinCheckout starts a MoonPay charge for USDC or USDT on Solana.
func (s *BillingService) CreateStablecoinCheckout(ctx context.Context, accountID, asset, planID, redirectURL string) (string, error) {
	asset, ok := normalizeAsset(asset)
	if !ok {
		return "", ErrStablecoinInvalidAsset
	}
	if !s.StablecoinAvailableFor(accountID, asset) {
		return "", ErrStablecoinOff
	}
	if accountID == "" {
		return "", fmt.Errorf("account_id is required")
	}
	plan, ok := model.PlanByID(planID)
	if !ok {
		return "", fmt.Errorf("unknown billing plan")
	}
	store, _ := s.mpStore()

	existing, err := s.db.GetSubscription(ctx, accountID)
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		return "", err
	}
	if errors.Is(err, pgx.ErrNoRows) {
		existing = nil
	}

	now := s.nowUTC()
	// A MoonPay checkout with a partial payment (underpaid) or a Bitcoin
	// invoice in processing blocks a new checkout.
	awaiting := s.paymentAwaitingConfirmation(ctx, accountID) || s.moonPayAwaitingConfirmation(ctx, accountID)
	if _, _, _, err := s.checkRenewalEligibility(existing, now, awaiting); err != nil {
		return "", err
	}

	// An older unpaid MoonPay checkout does not block; expire it first.
	if open, err := store.ListOpenMoonPayPayments(ctx, accountID); err == nil {
		for _, p := range open {
			if p.ProviderState == model.ProviderStateUnderpaid {
				continue
			}
			if tok := moonPayChargeToken(&p); tok != "" {
				if err := s.moonpay.ExpireCharge(ctx, tok); err != nil {
					s.log.Warn("could not expire previous moonpay charge",
						zap.String("account_hash", logging.HashIdentifier(accountID)), zap.Error(err))
				}
			}
			_ = store.FailMoonPayOrder(ctx, p.OrderRef)
		}
	}

	sub, err := s.prepareCheckoutSubscription(ctx, existing, accountID, model.PaymentMoonPay, plan, now)
	if err != nil {
		return "", err
	}

	ref, err := newOrderRef()
	if err != nil {
		return "", err
	}
	expires := now.Add(s.stablecoin.ChargeTTL)
	rec := &model.PaymentRecord{
		SubscriptionID:    sub.ID,
		AccountID:         accountID,
		Amount:            plan.PriceCents,
		Currency:          "usd",
		Status:            model.PaymentPending,
		PlanID:            plan.ID,
		PeriodDays:        plan.PeriodDays,
		Provider:          model.PaymentMoonPay,
		OrderRef:          ref,
		Asset:             asset,
		Chain:             model.ChainSolana,
		ExpectedMinor:     stablecoinMinor(plan),
		CheckoutExpiresAt: &expires,
	}
	if err := store.CreateMoonPayPayment(ctx, rec); err != nil {
		return "", fmt.Errorf("create moonpay payment record: %w", err)
	}

	meta, _ := json.Marshal(map[string]string{"ref": ref})
	charge, err := s.moonpay.CreateCharge(ctx, provider.CreateChargeRequest{
		PaylinkID:          s.paylinkFor(asset, plan.ID),
		ExpiresAt:          expires,
		SuccessRedirectURL: redirectURL,
		AdditionalJSON:     string(meta),
	})
	if err != nil {
		_ = store.FailMoonPayOrder(ctx, ref)
		s.log.Error("moonpay charge creation failed",
			zap.String("account_hash", logging.HashIdentifier(accountID)), zap.Error(err))
		return "", fmt.Errorf("moonpay charge creation failed")
	}
	if !strings.HasPrefix(charge.PageURL, s.stablecoin.CheckoutPrefix) {
		if charge.Token != "" {
			_ = s.moonpay.ExpireCharge(ctx, charge.Token)
		}
		_ = store.FailMoonPayOrder(ctx, ref)
		s.metrics.RecordCheckoutError(model.PaymentMoonPay, "unexpected_checkout_url")
		s.log.Error("moonpay returned a checkout url outside the allowed prefix; charge expired",
			zap.String("account_hash", logging.HashIdentifier(accountID)))
		return "", fmt.Errorf("moonpay checkout url rejected")
	}
	if err := store.AttachMoonPayCharge(ctx, ref, charge.Token); err != nil {
		s.log.Warn("could not store moonpay charge token",
			zap.String("account_hash", logging.HashIdentifier(accountID)), zap.Error(err))
	}

	s.log.Info("stablecoin checkout created",
		zap.String("account_hash", logging.HashIdentifier(accountID)),
		zap.String("asset", asset),
		zap.String("plan_id", plan.ID),
	)
	return charge.PageURL, nil
}

func moonPayChargeToken(p *model.PaymentRecord) string {
	if p == nil || p.ProviderTransactionID == "" || strings.HasPrefix(p.ProviderTransactionID, "moonpay-order:") {
		return ""
	}
	return p.ProviderTransactionID
}

// prepareCheckoutSubscription mirrors the Bitcoin checkout subscription step:
// active Premium stays active while paying for more time.
func (s *BillingService) prepareCheckoutSubscription(ctx context.Context, existing *model.Subscription, accountID, method string, plan model.Plan, now time.Time) (*model.Subscription, error) {
	keepActive := existing != nil && existing.Tier == model.TierPremium &&
		existing.Status == model.StatusActive &&
		now.Before(existing.CurrentPeriodEnd)
	if keepActive {
		return existing, nil
	}
	sub := &model.Subscription{
		AccountID:          accountID,
		Tier:               model.TierPremium,
		Status:             model.StatusPending,
		PaymentMethod:      method,
		PlanID:             plan.ID,
		BillingPeriod:      plan.BillingPeriod,
		PriceCents:         plan.PriceCents,
		PeriodDays:         plan.PeriodDays,
		CurrentPeriodStart: now,
		CurrentPeriodEnd:   now,
	}
	if existing != nil && existing.Tier == model.TierFree {
		sub.Tier = model.TierFree
		sub.Status = model.StatusActive
		sub.PaymentMethod = method
		sub.CurrentPeriodStart = existing.CurrentPeriodStart
		sub.CurrentPeriodEnd = existing.CurrentPeriodEnd
	}
	if err := s.db.CreateSubscription(ctx, sub); err != nil {
		return nil, fmt.Errorf("upsert subscription: %w", err)
	}
	return s.db.GetSubscription(ctx, accountID)
}

func (s *BillingService) moonPayAwaitingConfirmation(ctx context.Context, accountID string) bool {
	store, ok := s.mpStore()
	if !ok || !s.moonPayProcessingReady() {
		return false
	}
	open, err := store.ListOpenMoonPayPayments(ctx, accountID)
	if err != nil {
		return false
	}
	for _, p := range open {
		if p.ProviderState == model.ProviderStateUnderpaid {
			return true
		}
	}
	return false
}

// MoonPayWebhookResult describes how a webhook was handled.
type MoonPayWebhookResult string

const (
	MoonPayResultAccepted  MoonPayWebhookResult = "accepted"
	MoonPayResultIgnored   MoonPayWebhookResult = "ignored"
	MoonPayResultReview    MoonPayWebhookResult = "review"
	MoonPayResultDuplicate MoonPayWebhookResult = "duplicate"
)

// ProcessMoonPayWebhook verifies and applies a MoonPay webhook. The returned
// error is ErrMoonPayWebhookUnauthorized (401) or ErrMoonPayTemporary (5xx);
// every other outcome is recorded and acknowledged with 200.
func (s *BillingService) ProcessMoonPayWebhook(ctx context.Context, raw []byte, signature string) (MoonPayWebhookResult, error) {
	if s.moonpay == nil || !s.moonpay.WebhookConfigured() {
		s.metrics.RecordWebhook(model.PaymentMoonPay, "rejected")
		return "", ErrMoonPayWebhookUnauthorized
	}
	if err := s.moonpay.VerifyWebhookSignature(raw, signature); err != nil {
		s.metrics.RecordWebhook(model.PaymentMoonPay, "rejected")
		return "", ErrMoonPayWebhookUnauthorized
	}
	ev, err := provider.ParseMoonPayWebhook(raw)
	if err != nil {
		s.metrics.RecordWebhook(model.PaymentMoonPay, "rejected")
		return MoonPayResultIgnored, nil
	}
	var res MoonPayWebhookResult
	switch ev.Event {
	case provider.MoonPayEventCreated:
		if !s.moonPayProcessingReady() {
			s.metrics.RecordWebhook(model.PaymentMoonPay, "error")
			return "", ErrMoonPayTemporary
		}
		res, err = s.applyMoonPayPayment(ctx, moonPayObservation{
			ChargeToken: ev.ChargeToken,
			PaylinkID:   ev.PaylinkID,
			Ref:         ev.Ref,
			TxID:        ev.TxID,
			Meta:        ev.Meta,
			Source:      "webhook",
		})
	case provider.MoonPayEventUnderpaid:
		if !s.moonPayProcessingReady() {
			s.metrics.RecordWebhook(model.PaymentMoonPay, "error")
			return "", ErrMoonPayTemporary
		}
		res, err = s.applyMoonPayUnderpaid(ctx, ev)
	default:
		s.metrics.RecordWebhook(model.PaymentMoonPay, "ignored")
		return MoonPayResultIgnored, nil
	}
	if err != nil {
		s.metrics.RecordWebhook(model.PaymentMoonPay, "error")
		return "", err
	}
	switch res {
	case MoonPayResultReview:
		s.metrics.RecordWebhook(model.PaymentMoonPay, "review")
	case MoonPayResultIgnored:
		s.metrics.RecordWebhook(model.PaymentMoonPay, "ignored")
	default:
		s.metrics.RecordWebhook(model.PaymentMoonPay, "accepted")
	}
	return res, nil
}

type moonPayObservation struct {
	ChargeToken string
	PaylinkID   string
	Ref         string
	TxID        string
	Meta        *provider.MoonPayTxMeta
	Source      string
	// RecipientWallets, when known (charge poll), must contain meta.recipientPK.
	RecipientWallets []string
	RecipientChecked bool
}

func parseMinor(v string) (int64, bool) {
	v = strings.TrimSpace(v)
	if v == "" {
		return 0, false
	}
	n, err := strconv.ParseInt(v, 10, 64)
	if err != nil || n < 0 {
		return 0, false
	}
	return n, true
}

// paidMinor returns the amount paid in minimal units. totalAmount is the
// amount the payer sent for the order; amount is used when totalAmount is
// absent.
func paidMinor(m *provider.MoonPayTxMeta) (int64, bool) {
	if m == nil {
		return 0, false
	}
	if n, ok := parseMinor(m.TotalAmount); ok {
		return n, true
	}
	return parseMinor(m.Amount)
}

// assetMatches checks the paid token is the row's asset on Solana, by MoonPay
// currency id (preferred) or by symbol + mint + chain.
func assetMatches(m *provider.MoonPayTxMeta, asset string) (ok bool, reason string) {
	if m == nil || m.Currency == nil {
		return false, "missing_currency"
	}
	c := m.Currency
	wantID, wantSymbol, wantMint := provider.MoonPayCurrencyUSDCSolana, "USDC", provider.MoonPayUSDCMint
	if asset == model.AssetUSDT {
		wantID, wantSymbol, wantMint = provider.MoonPayCurrencyUSDTSolana, "USDT", provider.MoonPayUSDTMint
	}
	if c.Blockchain != nil {
		chain := strings.ToUpper(strings.TrimSpace(c.Blockchain.Symbol))
		if chain != "" && chain != provider.MoonPayChainSolana {
			return false, "wrong_chain"
		}
	}
	if c.ID != "" {
		if c.ID != wantID {
			return false, "wrong_token"
		}
		return true, ""
	}
	if !strings.EqualFold(c.Symbol, wantSymbol) {
		return false, "wrong_token"
	}
	if c.MintAddress != "" && c.MintAddress != wantMint {
		return false, "wrong_token"
	}
	if c.Blockchain == nil || !strings.EqualFold(c.Blockchain.Symbol, provider.MoonPayChainSolana) {
		return false, "wrong_chain"
	}
	return true, ""
}

// findMoonPayRow locates our row by charge token, then by order reference.
func (s *BillingService) findMoonPayRow(ctx context.Context, store moonPayStore, chargeToken, ref string) (*model.PaymentRecord, error) {
	if chargeToken != "" {
		pr, err := store.GetMoonPayPaymentByChargeToken(ctx, chargeToken)
		if err == nil {
			return pr, nil
		}
		if !errors.Is(err, pgx.ErrNoRows) {
			return nil, err
		}
	}
	if ref != "" {
		pr, err := store.GetMoonPayPaymentByOrderRef(ctx, ref)
		if err == nil {
			return pr, nil
		}
		if !errors.Is(err, pgx.ErrNoRows) {
			return nil, err
		}
	}
	return nil, pgx.ErrNoRows
}

func (s *BillingService) flagReview(ctx context.Context, store moonPayStore, pr *model.PaymentRecord, reason string, received int64, txID string) {
	if pr != nil {
		if err := store.FlagMoonPayReview(ctx, pr.ID, model.ProviderStateUnmatched, received, txID); err != nil {
			s.log.Error("could not flag moonpay payment for review", zap.Error(err))
		}
	}
	s.log.Warn("moonpay payment needs review; not credited",
		zap.String("reason", reason),
		zap.String("order_hash", logging.HashIdentifier(func() string {
			if pr != nil {
				return pr.OrderRef
			}
			return ""
		}())),
	)
	s.refreshNeedsReview(ctx)
}

func (s *BillingService) refreshNeedsReview(ctx context.Context) {
	store, ok := s.mpStore()
	if !ok || s.metrics == nil {
		return
	}
	if n, err := store.CountNeedsReview(ctx); err == nil {
		s.metrics.NeedsReview.Set(float64(n))
	}
}

// applyMoonPayPayment runs every match rule and settles when all pass.
func (s *BillingService) applyMoonPayPayment(ctx context.Context, obs moonPayObservation) (MoonPayWebhookResult, error) {
	store, _ := s.mpStore()
	received, _ := paidMinor(obs.Meta)

	pr, err := s.findMoonPayRow(ctx, store, obs.ChargeToken, obs.Ref)
	if errors.Is(err, pgx.ErrNoRows) {
		if gs, ok := s.giftStore(); ok {
			giftOrder, gerr := s.findMoonPayGiftOrder(ctx, gs, obs.ChargeToken, obs.Ref)
			if gerr == nil {
				return s.applyMoonPayGiftPayment(ctx, gs, giftOrder, obs)
			}
			if !errors.Is(gerr, pgx.ErrNoRows) {
				return "", fmt.Errorf("%w: %v", ErrMoonPayTemporary, gerr)
			}
		}
		s.log.Warn("moonpay payment for an unknown charge; needs review",
			zap.String("charge_hash", logging.HashIdentifier(obs.ChargeToken)), zap.String("source", obs.Source))
		return MoonPayResultReview, nil
	}
	if err != nil {
		return "", fmt.Errorf("%w: %v", ErrMoonPayTemporary, err)
	}

	if pr.Status == model.PaymentCompleted {
		return MoonPayResultDuplicate, nil
	}

	review := func(reason string) (MoonPayWebhookResult, error) {
		s.flagReview(ctx, store, pr, reason, received, obs.TxID)
		return MoonPayResultReview, nil
	}

	if obs.Meta == nil {
		return review("missing_transaction")
	}
	status := strings.ToUpper(strings.TrimSpace(obs.Meta.TransactionStatus))
	if status != "SUCCESS" {
		// Not a confirmed payment (INITIATED, PENDING, FAILED...). Nothing to credit.
		return MoonPayResultIgnored, nil
	}
	// The charge token must be this row's charge when the row already has one.
	if tok := moonPayChargeToken(pr); tok != "" && obs.ChargeToken != "" && tok != obs.ChargeToken {
		return review("charge_mismatch")
	}
	want := s.paylinkFor(pr.Asset, pr.PlanID)
	if want == "" || obs.PaylinkID != want {
		return review("wrong_paylink")
	}
	if obs.Ref == "" && obs.Source != "webhook" && obs.ChargeToken != "" && obs.ChargeToken == moonPayChargeToken(pr) {
		// Charge polls may not echo the metadata; the charge token itself binds
		// the payment to this order. A present but different ref is a mismatch.
	} else if obs.Ref == "" || obs.Ref != pr.OrderRef {
		return review("ref_mismatch")
	}
	if ok, reason := assetMatches(obs.Meta, pr.Asset); !ok {
		return review(reason)
	}
	if !strings.EqualFold(pr.Chain, model.ChainSolana) {
		return review("wrong_chain")
	}
	// Recipient wallet: the payment must have gone to the merchant wallet on
	// the pay link. Checked from the charge poll; for webhooks the charge is
	// fetched when the API keys are configured.
	wallets := obs.RecipientWallets
	checked := obs.RecipientChecked
	if !checked && s.moonpay.APIConfigured() {
		tok := obs.ChargeToken
		if tok == "" {
			tok = moonPayChargeToken(pr)
		}
		if tok != "" {
			charge, err := s.moonpay.GetCharge(ctx, tok)
			if err != nil {
				return "", fmt.Errorf("%w: moonpay charge lookup failed", ErrMoonPayTemporary)
			}
			wallets = charge.RecipientWallets()
			checked = true
		}
	}
	if checked && len(wallets) > 0 {
		if obs.Meta.RecipientPK == "" || !containsString(wallets, obs.Meta.RecipientPK) {
			return review("wrong_recipient")
		}
	}
	if _, ok := paidMinor(obs.Meta); !ok {
		return review("missing_amount")
	}
	if received < pr.ExpectedMinor {
		// Partial amount reported as a completed transaction: no credit.
		if err := store.RecordMoonPayUnderpaid(ctx, pr.ID, received); err != nil {
			return "", fmt.Errorf("%w: %v", ErrMoonPayTemporary, err)
		}
		return MoonPayResultIgnored, nil
	}

	overpaid := received > pr.ExpectedMinor
	settlement := repository.MoonPaySettlement{
		ChargeToken:       obs.ChargeToken,
		ProviderPaymentID: obs.TxID,
		ReceivedMinor:     received,
		NeedsReview:       overpaid,
	}
	if overpaid {
		settlement.ProviderState = model.ProviderStateOverpaid
	} else {
		settlement.ProviderState = "paid"
	}
	already, late, err := s.settleMoonPay(ctx, store, pr, settlement)
	if err != nil {
		return "", fmt.Errorf("%w: %v", ErrMoonPayTemporary, err)
	}
	if already {
		return MoonPayResultDuplicate, nil
	}
	if overpaid || late {
		s.refreshNeedsReview(ctx)
	}
	if overpaid {
		return MoonPayResultReview, nil
	}
	return MoonPayResultAccepted, nil
}

func containsString(list []string, v string) bool {
	for _, x := range list {
		if x == v {
			return true
		}
	}
	return false
}

// settleMoonPay credits a verified MoonPay payment with the same stacking
// rules as Bitcoin (plan §4.1). Idempotent through the row lock and status.
func (s *BillingService) settleMoonPay(ctx context.Context, store moonPayStore, pr *model.PaymentRecord, st repository.MoonPaySettlement) (bool, bool, error) {
	var (
		accountID  string
		planID     string
		periodDays int
		periodEnd  time.Time
	)
	already, late, err := store.SettleMoonPayOrderTx(ctx, pr.OrderRef, st, func(locked *model.PaymentRecord, sub *model.Subscription) error {
		accountID = locked.AccountID
		now := s.nowUTC()
		periodStart := now
		if sub.Tier == model.TierPremium && sub.Status == model.StatusActive && sub.CurrentPeriodEnd.After(now) {
			periodStart = sub.CurrentPeriodEnd
		}
		periodDays = locked.PeriodDays
		planID = locked.PlanID
		plan, ok := model.PlanByID(planID)
		if !ok {
			plan, _ = model.PlanByID(model.PlanMonthly)
			planID = plan.ID
		}
		if periodDays <= 0 {
			periodDays = plan.PeriodDays
		}
		periodEnd = periodStart.Add(time.Duration(periodDays) * 24 * time.Hour)

		sub.Tier = model.TierPremium
		sub.Status = model.StatusActive
		sub.PaymentMethod = model.PaymentMoonPay
		sub.PlanID = planID
		sub.BillingPeriod = plan.BillingPeriod
		sub.PriceCents = locked.Amount
		sub.PeriodDays = periodDays
		sub.CurrentPeriodStart = periodStart
		sub.CurrentPeriodEnd = periodEnd
		sub.CancelAtPeriodEnd = false
		sub.AccessState = ""
		sub.PauseResumesAt = nil
		return nil
	})
	if err != nil {
		return false, false, err
	}
	if already {
		return true, false, nil
	}
	s.publishEvent("subscription.renewed", renewedEventPayload(accountID, model.TierPremium, model.PaymentMoonPay, planID, periodDays, periodEnd))
	s.NotePaidCheckout(ctx, accountID)
	if late {
		s.metrics.RecordLateSettlement(model.PaymentMoonPay)
		s.log.Warn("late moonpay settlement completed from failed payment; needs review",
			zap.String("account_hash", logging.HashIdentifier(accountID)),
			zap.Time("period_end", periodEnd))
	}
	s.log.Info("premium activated from stablecoin payment",
		zap.String("account_hash", logging.HashIdentifier(accountID)),
		zap.Time("period_end", periodEnd))
	return false, late, nil
}

func (s *BillingService) applyMoonPayUnderpaid(ctx context.Context, ev *provider.MoonPayWebhookEvent) (MoonPayWebhookResult, error) {
	store, _ := s.mpStore()
	pr, err := s.findMoonPayRow(ctx, store, ev.ChargeToken, "")
	if errors.Is(err, pgx.ErrNoRows) {
		if gs, ok := s.giftStore(); ok {
			giftOrder, gerr := s.findMoonPayGiftOrder(ctx, gs, ev.ChargeToken, "")
			if gerr == nil {
				if giftOrder.Status == repository.GiftStatusPaid || giftOrder.Status == repository.GiftStatusIssued {
					return MoonPayResultDuplicate, nil
				}
				received, ok := parseMinor(ev.ReceivedAmountMinimalUnit)
				if !ok {
					return MoonPayResultIgnored, nil
				}
				if err := gs.RecordMoonPayGiftUnderpaid(ctx, giftOrder.ID, received); err != nil {
					return "", fmt.Errorf("%w: %v", ErrMoonPayTemporary, err)
				}
				return MoonPayResultAccepted, nil
			}
			if !errors.Is(gerr, pgx.ErrNoRows) {
				return "", fmt.Errorf("%w: %v", ErrMoonPayTemporary, gerr)
			}
		}
		s.log.Warn("moonpay underpaid event for an unknown charge",
			zap.String("charge_hash", logging.HashIdentifier(ev.ChargeToken)))
		return MoonPayResultReview, nil
	}
	if err != nil {
		return "", fmt.Errorf("%w: %v", ErrMoonPayTemporary, err)
	}
	if pr.Status == model.PaymentCompleted {
		return MoonPayResultDuplicate, nil
	}
	if want := s.paylinkFor(pr.Asset, pr.PlanID); ev.PaylinkID != "" && ev.PaylinkID != want {
		s.flagReview(ctx, store, pr, "wrong_paylink", pr.ReceivedMinor, "")
		return MoonPayResultReview, nil
	}
	if ev.BlockchainSymbol != "" && !strings.EqualFold(ev.BlockchainSymbol, provider.MoonPayChainSolana) {
		s.flagReview(ctx, store, pr, "wrong_chain", pr.ReceivedMinor, "")
		return MoonPayResultReview, nil
	}
	if ev.CurrencySymbol != "" && !strings.EqualFold(ev.CurrencySymbol, pr.Asset) {
		s.flagReview(ctx, store, pr, "wrong_token", pr.ReceivedMinor, "")
		return MoonPayResultReview, nil
	}
	if ev.CurrencyDecimals != 0 && ev.CurrencyDecimals != 6 {
		s.flagReview(ctx, store, pr, "wrong_token_decimals", pr.ReceivedMinor, "")
		return MoonPayResultReview, nil
	}
	received, ok := parseMinor(ev.ReceivedAmountMinimalUnit)
	if !ok {
		return MoonPayResultIgnored, nil
	}
	if err := store.RecordMoonPayUnderpaid(ctx, pr.ID, received); err != nil {
		return "", fmt.Errorf("%w: %v", ErrMoonPayTemporary, err)
	}
	return MoonPayResultAccepted, nil
}

// reconcileMoonPayPayment polls the charge status (status fallback and
// reconciliation). Returns the account-scoped payment state.
func (s *BillingService) reconcileMoonPayPayment(ctx context.Context, pr *model.PaymentRecord) (string, error) {
	if !s.moonPayProcessingReady() || !s.moonpay.APIConfigured() {
		return model.PaymentStateChecking, nil
	}
	store, _ := s.mpStore()
	full, err := store.GetMoonPayPaymentByOrderRef(ctx, pr.OrderRef)
	if err == nil {
		pr = full
	} else if pr.OrderRef == "" {
		// Rows listed by the generic queries do not carry order_ref; look up by token.
		full, err = store.GetMoonPayPaymentByChargeToken(ctx, pr.ProviderTransactionID)
		if err != nil {
			return model.PaymentStateChecking, err
		}
		pr = full
	}
	tok := moonPayChargeToken(pr)
	if tok == "" {
		return model.PaymentStateAwaitingPayment, nil
	}
	charge, err := s.moonpay.GetCharge(ctx, tok)
	if err != nil {
		return model.PaymentStateChecking, err
	}
	if charge.PaylinkTx == nil || charge.PaylinkTx.Meta == nil {
		if pr.ProviderState == model.ProviderStateUnderpaid {
			return model.PaymentStateAwaitingConfirmation, nil
		}
		if pr.CheckoutExpiresAt != nil && s.nowUTC().After(pr.CheckoutExpiresAt.Add(moonPayExpiryGrace)) && pr.Status == model.PaymentPending && pr.ProviderState != model.ProviderStateUnderpaid {
			_ = store.FailMoonPayOrder(ctx, pr.OrderRef)
			return model.PaymentStateFailed, nil
		}
		if pr.Status == model.PaymentFailed {
			return model.PaymentStateFailed, nil
		}
		return model.PaymentStateAwaitingPayment, nil
	}
	tx := charge.PaylinkTx
	paylinkID := tx.PaylinkID
	if paylinkID == "" && charge.Paylink != nil {
		paylinkID = charge.Paylink.ID
	}
	ref := charge.Ref()
	if ref == "" {
		ref = tx.Meta.Ref()
	}
	res, err := s.applyMoonPayPayment(ctx, moonPayObservation{
		ChargeToken:      tok,
		PaylinkID:        paylinkID,
		Ref:              ref,
		TxID:             tx.ID,
		Meta:             tx.Meta,
		Source:           "poll",
		RecipientWallets: charge.RecipientWallets(),
		RecipientChecked: true,
	})
	if err != nil {
		return model.PaymentStateChecking, err
	}
	switch res {
	case MoonPayResultAccepted, MoonPayResultDuplicate:
		return model.PaymentStateSettled, nil
	case MoonPayResultReview:
		if pr2, err := store.GetMoonPayPaymentByOrderRef(ctx, pr.OrderRef); err == nil && pr2.Status == model.PaymentCompleted {
			return model.PaymentStateSettled, nil
		}
		return model.PaymentStateChecking, nil
	}
	if pr.ProviderState == model.ProviderStateUnderpaid {
		return model.PaymentStateAwaitingConfirmation, nil
	}
	return model.PaymentStateAwaitingPayment, nil
}

// ExpireMoonPayCheckouts fails unpaid MoonPay rows past checkout expiry + 15 min.
func (s *BillingService) ExpireMoonPayCheckouts(ctx context.Context) (int64, error) {
	store, ok := s.mpStore()
	if !ok || s.moonpay == nil {
		return 0, nil
	}
	n, err := store.FailExpiredMoonPayPayments(ctx, s.nowUTC(), moonPayExpiryGrace)
	if err != nil {
		return n, err
	}
	if gs, ok := s.giftStore(); ok {
		gn, gerr := gs.ExpireOverdueMoonPayGiftOrders(ctx, s.nowUTC(), moonPayExpiryGrace)
		if gerr != nil {
			return n, gerr
		}
		n += gn
	}
	return n, nil
}

// reconcileMoonPayPaylinks lists each configured pay link's transactions for
// the last 48 hours and credits any paid transaction that matches an order but
// was not credited. Paid transactions that match no order raise the
// paid-not-credited count.
func (s *BillingService) reconcileMoonPayPaylinks(ctx context.Context, summary *ReconcileSummary) {
	if !s.moonPayProcessingReady() || !s.moonpay.APIConfigured() {
		return
	}
	store, _ := s.mpStore()
	seen := map[string]bool{}
	cutoff := s.nowUTC().Add(-moonPayPaylinkScanWindow)
	for _, paylinkID := range []string{
		s.stablecoin.PaylinkUSDCMonthly, s.stablecoin.PaylinkUSDCAnnual,
		s.stablecoin.PaylinkUSDTMonthly, s.stablecoin.PaylinkUSDTAnnual,
	} {
		if paylinkID == "" || seen[paylinkID] {
			continue
		}
		seen[paylinkID] = true
		txs, err := s.moonpay.ListPaylinkTransactions(ctx, paylinkID)
		if err != nil {
			summary.ProviderErrors++
			s.log.Warn("moonpay paylink transaction listing failed", zap.Error(err))
			continue
		}
		for i := range txs {
			tx := txs[i]
			if tx.Meta == nil || !strings.EqualFold(tx.Meta.TransactionStatus, "SUCCESS") {
				continue
			}
			if tx.CreatedAt != "" {
				if t, err := time.Parse(time.RFC3339Nano, tx.CreatedAt); err == nil && t.Before(cutoff) {
					continue
				}
			}
			if tx.ID != "" {
				if done, err := store.GetMoonPayPaymentByProviderPaymentID(ctx, tx.ID); err == nil && done.Status == model.PaymentCompleted {
					continue
				}
			}
			ref := tx.Meta.Ref()
			pr, err := s.findMoonPayRow(ctx, store, tx.ChargeToken, ref)
			if err != nil || pr == nil {
				summary.PaidNotCredited++
				s.log.Warn("moonpay paid transaction matches no order; needs review",
					zap.String("tx_hash", logging.HashIdentifier(tx.ID)))
				continue
			}
			if pr.Status == model.PaymentCompleted {
				continue
			}
			if tx.ChargeToken == "" {
				// Without a charge token, confirm through the charge poll so the
				// charge, pay link and recipient checks all run.
				if tok := moonPayChargeToken(pr); tok != "" {
					before := pr.Status
					if _, err := s.reconcileMoonPayPayment(ctx, pr); err != nil {
						summary.ProviderErrors++
						continue
					}
					after, _ := store.GetMoonPayPaymentByOrderRef(ctx, pr.OrderRef)
					if after != nil && after.Status == model.PaymentCompleted && before != model.PaymentCompleted {
						summary.Settled++
						if before == model.PaymentFailed {
							summary.LateSettled++
						}
					} else {
						summary.PaidNotCredited++
					}
					continue
				}
			}
			before := pr.Status
			res, err := s.applyMoonPayPayment(ctx, moonPayObservation{
				ChargeToken: tx.ChargeToken,
				PaylinkID:   firstNonEmpty(tx.PaylinkID, paylinkID),
				Ref:         ref,
				TxID:        tx.ID,
				Meta:        tx.Meta,
				Source:      "paylink_scan",
			})
			if err != nil {
				summary.ProviderErrors++
				continue
			}
			if res == MoonPayResultAccepted || res == MoonPayResultReview {
				if after, err := store.GetMoonPayPaymentByOrderRef(ctx, pr.OrderRef); err == nil && after.Status == model.PaymentCompleted {
					summary.Settled++
					if before == model.PaymentFailed {
						summary.LateSettled++
					}
					continue
				}
			}
			summary.PaidNotCredited++
		}
	}
}

func firstNonEmpty(a, b string) string {
	if a != "" {
		return a
	}
	return b
}

// lastPaymentReview returns "none", "overpaid" or "unmatched" for /status.
func (s *BillingService) lastPaymentReview(ctx context.Context, accountID string) string {
	store, ok := s.mpStore()
	if !ok {
		return model.ReviewNone
	}
	r, err := store.LatestMoonPayReview(ctx, accountID)
	if err != nil || r == "" {
		return model.ReviewNone
	}
	return r
}
