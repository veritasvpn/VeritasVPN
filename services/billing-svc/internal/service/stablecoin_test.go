package service

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/prometheus/client_golang/prometheus/testutil"
	"github.com/veritasvpn/lib/logging"
	"github.com/veritasvpn/services/billing-svc/internal/metrics"
	"github.com/veritasvpn/services/billing-svc/internal/model"
	"github.com/veritasvpn/services/billing-svc/internal/provider"
)

const (
	plUSDCMonthly  = "pl-usdc-monthly"
	plUSDCAnnual   = "pl-usdc-annual"
	plUSDTMonthly  = "pl-usdt-monthly"
	plUSDTAnnual   = "pl-usdt-annual"
	merchantWallet = "MerchantWallet111"
	testRedirect   = "https://veritasvpn.cloud/billing/success.html?return_target=web"
)

type moonPayFixture struct {
	svc   *BillingService
	store *memBillingStore
	mp    *provider.MockMoonPayProvider
	token string
	now   time.Time
	clock *time.Time
}

func randKey(t *testing.T) string {
	b := make([]byte, 24)
	_, _ = rand.Read(b)
	return hex.EncodeToString(b)
}

func newMoonPayFixture(t *testing.T, enabled bool) *moonPayFixture {
	t.Helper()
	now := time.Date(2027, 2, 10, 12, 0, 0, 0, time.UTC)
	svc, store, _, _ := newTestBillingService(t, now, 730)
	clock := now
	svc.now = func() time.Time { return clock }
	store.now = func() time.Time { return clock }
	svc.SetMetrics(metrics.New())
	token := randKey(t)
	mp := provider.NewMockMoonPayProvider(token)
	svc.ConfigureMoonPay(mp, StablecoinConfig{
		CheckoutEnabled:    enabled,
		CheckoutPrefix:     "https://moonpay.hel.io/charge/",
		PaylinkUSDCMonthly: plUSDCMonthly,
		PaylinkUSDCAnnual:  plUSDCAnnual,
		PaylinkUSDTMonthly: plUSDTMonthly,
		PaylinkUSDTAnnual:  plUSDTAnnual,
		ChargeTTL:          time.Hour,
	})
	f := &moonPayFixture{svc: svc, store: store, mp: mp, token: token, now: now, clock: &clock}
	return f
}

func (f *moonPayFixture) setNow(t time.Time) {
	*f.clock = t
}

type createdOrder struct {
	ref   string
	token string
	url   string
}

func (f *moonPayFixture) checkout(t *testing.T, account, asset, plan string) createdOrder {
	t.Helper()
	url, err := f.svc.CreateStablecoinCheckout(context.Background(), account, asset, plan, testRedirect)
	if err != nil {
		t.Fatalf("checkout: %v", err)
	}
	req, _ := f.mp.LastCreated()
	var meta struct {
		Ref string `json:"ref"`
	}
	_ = json.Unmarshal([]byte(req.AdditionalJSON), &meta)
	return createdOrder{ref: meta.Ref, token: provider.ChargeTokenFromPageURL(url), url: url}
}

type payOpts struct {
	amount     string
	currencyID string
	chain      string
	status     string
	paylink    string
	ref        string
	recipient  string
	chargeTok  string
	event      string
}

func (f *moonPayFixture) createdBody(o createdOrder, asset, plan string, opt payOpts) []byte {
	amount := opt.amount
	if amount == "" {
		amount = "3000000"
		if plan == model.PlanAnnual {
			amount = "30000000"
		}
	}
	cur := opt.currencyID
	if cur == "" {
		cur = provider.MoonPayCurrencyUSDCSolana
		if asset == model.AssetUSDT {
			cur = provider.MoonPayCurrencyUSDTSolana
		}
	}
	chain := opt.chain
	if chain == "" {
		chain = "SOL"
	}
	status := opt.status
	if status == "" {
		status = "SUCCESS"
	}
	paylink := opt.paylink
	if paylink == "" {
		paylink = f.svc.paylinkFor(asset, plan)
	}
	ref := opt.ref
	if ref == "" {
		ref = o.ref
	}
	recipient := opt.recipient
	if recipient == "" {
		recipient = merchantWallet
	}
	tok := opt.chargeTok
	if tok == "" {
		tok = o.token
	}
	event := opt.event
	if event == "" {
		event = "CREATED"
	}
	additional, _ := json.Marshal(map[string]string{"ref": ref})
	body := map[string]interface{}{
		"event":       event,
		"chargeToken": tok,
		"transactionObject": map[string]interface{}{
			"id":        "tx-" + o.ref,
			"paylinkId": paylink,
			"meta": map[string]interface{}{
				"amount":            amount,
				"totalAmount":       amount,
				"transactionStatus": status,
				"recipientPK":       recipient,
				"senderPK":          "PayerWalletShouldNeverBeStored",
				"customerDetails":   map[string]interface{}{"additionalJSON": string(additional)},
				"currency": map[string]interface{}{
					"id":         cur,
					"blockchain": map[string]interface{}{"symbol": chain},
				},
			},
		},
	}
	b, _ := json.Marshal(body)
	return b
}

// armCharge makes the charge poll return the merchant wallet so the webhook
// recipient check passes.
func (f *moonPayFixture) armCharge(o createdOrder, paylink string, tx *provider.MoonPayTransaction, ref string) {
	doc := map[string]interface{}{
		"token":   o.token,
		"paylink": map[string]interface{}{"id": paylink, "recipients": []interface{}{map[string]interface{}{"wallet": map[string]interface{}{"publicKey": merchantWallet}}}},
	}
	if tx != nil {
		doc["paylinkTx"] = tx
	}
	if ref != "" {
		raw, _ := json.Marshal(map[string]string{"ref": ref})
		doc["prepareRequestBody"] = map[string]interface{}{"customerDetails": map[string]interface{}{"additionalJSON": string(raw)}}
	}
	b, _ := json.Marshal(doc)
	var st provider.MoonPayChargeStatus
	_ = json.Unmarshal(b, &st)
	f.mp.SetCharge(o.token, &st)
}

func (f *moonPayFixture) webhook(t *testing.T, body []byte) (MoonPayWebhookResult, error) {
	t.Helper()
	return f.svc.ProcessMoonPayWebhook(context.Background(), body, provider.SignWebhookBody(f.token, body))
}

func (f *moonPayFixture) pay(t *testing.T, o createdOrder, asset, plan string, opt payOpts) (MoonPayWebhookResult, error) {
	t.Helper()
	f.armCharge(o, f.svc.paylinkFor(asset, plan), nil, o.ref)
	return f.webhook(t, f.createdBody(o, asset, plan, opt))
}

func (f *moonPayFixture) row(t *testing.T, ref string) *model.PaymentRecord {
	t.Helper()
	pr, err := f.store.GetMoonPayPaymentByOrderRef(context.Background(), ref)
	if err != nil {
		t.Fatalf("row %s: %v", ref, err)
	}
	return pr
}

func (f *moonPayFixture) subEnd(t *testing.T, account string) time.Time {
	t.Helper()
	sub, err := f.store.GetSubscription(context.Background(), account)
	if err != nil {
		t.Fatalf("sub: %v", err)
	}
	return sub.CurrentPeriodEnd
}

func TestStablecoinHappyPathUSDCAndUSDT(t *testing.T) {
	for _, asset := range []string{"usdc", "usdt"} {
		for _, plan := range []string{model.PlanMonthly, model.PlanAnnual} {
			t.Run(asset+" "+plan, func(t *testing.T) {
				f := newMoonPayFixture(t, true)
				o := f.checkout(t, "acct-1", asset, plan)
				if !strings.HasPrefix(o.url, "https://moonpay.hel.io/charge/") {
					t.Fatalf("url = %s", o.url)
				}
				if len(o.ref) != 26 {
					t.Fatalf("order_ref %q is not 128-bit base32", o.ref)
				}
				req, _ := f.mp.LastCreated()
				if req.PaylinkID != f.svc.paylinkFor(asset, plan) || req.SuccessRedirectURL != testRedirect {
					t.Fatalf("charge request = %+v", req)
				}
				if !req.ExpiresAt.Equal(f.now.Add(time.Hour)) {
					t.Fatalf("expiresAt = %s", req.ExpiresAt)
				}
				if strings.Contains(req.AdditionalJSON, "acct-1") {
					t.Fatal("account id leaked to MoonPay")
				}
				row := f.row(t, o.ref)
				if row.Provider != "moonpay" || row.Asset != asset || row.Chain != "solana" || row.Status != "pending" {
					t.Fatalf("row = %+v", row)
				}
				res, err := f.pay(t, o, asset, plan, payOpts{})
				if err != nil || res != MoonPayResultAccepted {
					t.Fatalf("webhook: %v %v", res, err)
				}
				days := 30
				if plan == model.PlanAnnual {
					days = 365
				}
				if got, want := f.subEnd(t, "acct-1"), f.now.Add(time.Duration(days)*24*time.Hour); !got.Equal(want) {
					t.Fatalf("end = %s want %s", got, want)
				}
				sub, _ := f.store.GetSubscription(context.Background(), "acct-1")
				if sub.PaymentMethod != "moonpay" {
					t.Fatalf("method = %s", sub.PaymentMethod)
				}
				row = f.row(t, o.ref)
				if row.Status != "completed" || row.NeedsReview || row.ProviderPaymentID == "" || row.ReceivedMinor != row.ExpectedMinor {
					t.Fatalf("row after settle = %+v", row)
				}
				if row.CreditedPeriodStart == nil || row.CreditedPeriodEnd == nil {
					t.Fatal("credited period not stored")
				}
			})
		}
	}
}

func TestStablecoinWebhookSignatureRejected(t *testing.T) {
	f := newMoonPayFixture(t, true)
	o := f.checkout(t, "acct-1", "usdc", model.PlanMonthly)
	body := f.createdBody(o, "usdc", model.PlanMonthly, payOpts{})
	ctx := context.Background()
	for name, sig := range map[string]string{
		"missing": "",
		"bad":     "00ff",
		"other":   provider.SignWebhookBody(randKey(t), body),
	} {
		if _, err := f.svc.ProcessMoonPayWebhook(ctx, body, sig); !errors.Is(err, ErrMoonPayWebhookUnauthorized) {
			t.Fatalf("%s signature: err = %v", name, err)
		}
	}
	if f.row(t, o.ref).Status != "pending" {
		t.Fatal("rejected webhook changed the payment")
	}
	if got := testutil.ToFloat64(f.svc.metrics.WebhooksTotal.WithLabelValues("moonpay", "rejected")); got != 3 {
		t.Fatalf("rejected metric = %v", got)
	}
}

func TestStablecoinDuplicateAndReplayCreditsOnce(t *testing.T) {
	f := newMoonPayFixture(t, true)
	o := f.checkout(t, "acct-1", "usdc", model.PlanMonthly)
	if _, err := f.pay(t, o, "usdc", model.PlanMonthly, payOpts{}); err != nil {
		t.Fatal(err)
	}
	end := f.subEnd(t, "acct-1")
	for i := 0; i < 3; i++ {
		res, err := f.pay(t, o, "usdc", model.PlanMonthly, payOpts{})
		if err != nil || res != MoonPayResultDuplicate {
			t.Fatalf("replay %d: %v %v", i, res, err)
		}
	}
	if !f.subEnd(t, "acct-1").Equal(end) || f.store.settled != 1 {
		t.Fatalf("replay credited again: end %s settled %d", f.subEnd(t, "acct-1"), f.store.settled)
	}
}

func TestStablecoinOverpaymentCreditsOnceAndFlagsReview(t *testing.T) {
	f := newMoonPayFixture(t, true)
	o := f.checkout(t, "acct-1", "usdt", model.PlanMonthly)
	res, err := f.pay(t, o, "usdt", model.PlanMonthly, payOpts{amount: "5000000"})
	if err != nil || res != MoonPayResultReview {
		t.Fatalf("overpay: %v %v", res, err)
	}
	row := f.row(t, o.ref)
	if row.Status != "completed" || !row.NeedsReview || row.ProviderState != "overpaid" || row.ReceivedMinor != 5000000 {
		t.Fatalf("row = %+v", row)
	}
	if !f.subEnd(t, "acct-1").Equal(f.now.Add(30 * 24 * time.Hour)) {
		t.Fatal("overpayment must credit the pass exactly once")
	}
	st, err := f.svc.GetStatus(context.Background(), "acct-1")
	if err != nil || st.LastPaymentReview != "overpaid" {
		t.Fatalf("last_payment_review = %q err %v", st.LastPaymentReview, err)
	}
	if got := testutil.ToFloat64(f.svc.metrics.NeedsReview); got != 1 {
		t.Fatalf("needs_review gauge = %v", got)
	}
}

func TestStablecoinUnderpaymentDoesNotCreditThenFullPaymentDoes(t *testing.T) {
	f := newMoonPayFixture(t, true)
	ctx := context.Background()
	o := f.checkout(t, "acct-1", "usdc", model.PlanMonthly)
	underpaid := func(received string) []byte {
		b, _ := json.Marshal(map[string]interface{}{
			"event": "PAYLINK_DEPOSIT_UNDERPAID", "chargeToken": o.token, "paylinkId": plUSDCMonthly,
			"expectedAmountMinimalUnit": "3000000", "receivedAmountMinimalUnit": received,
			"currencySymbol": "USDC", "currencyDecimals": 6, "blockchainSymbol": "SOL",
		})
		return b
	}
	for _, amt := range []string{"1000000", "2000000", "2000000"} {
		if _, err := f.webhook(t, underpaid(amt)); err != nil {
			t.Fatal(err)
		}
	}
	row := f.row(t, o.ref)
	if row.Status != "pending" || row.ProviderState != "underpaid" || row.ReceivedMinor != 2000000 {
		t.Fatalf("row = %+v", row)
	}
	// Partial payment blocks a new checkout.
	if _, err := f.svc.CreateStablecoinCheckout(ctx, "acct-1", "usdc", model.PlanMonthly, testRedirect); !errors.Is(err, ErrPaymentAwaitingConfirmation) {
		t.Fatalf("expected payment confirming, got %v", err)
	}
	st, _ := f.svc.GetStatus(ctx, "acct-1")
	if st.IsPremium {
		t.Fatal("underpayment must not start Premium")
	}

	// A CREATED event that reports less than the price is not credited.
	if res, err := f.pay(t, o, "usdc", model.PlanMonthly, payOpts{amount: "2500000"}); err != nil || res != MoonPayResultIgnored {
		t.Fatalf("short CREATED: %v %v", res, err)
	}
	if f.row(t, o.ref).Status == "completed" {
		t.Fatal("short payment credited")
	}

	if res, err := f.pay(t, o, "usdc", model.PlanMonthly, payOpts{}); err != nil || res != MoonPayResultAccepted {
		t.Fatalf("full payment: %v %v", res, err)
	}
	if f.row(t, o.ref).Status != "completed" {
		t.Fatal("full payment after underpayment not credited")
	}
}

func TestStablecoinMismatchesGoToReviewWithoutCredit(t *testing.T) {
	cases := []struct {
		name string
		opt  payOpts
	}{
		{"wrong token (USDT paid on USDC order)", payOpts{currencyID: provider.MoonPayCurrencyUSDTSolana}},
		{"wrong chain", payOpts{chain: "ETH"}},
		{"wrong pay link", payOpts{paylink: plUSDCAnnual}},
		{"ref mismatch", payOpts{ref: "someone-elses-ref"}},
		{"wrong recipient wallet", payOpts{recipient: "AttackerWallet999"}},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			f := newMoonPayFixture(t, true)
			o := f.checkout(t, "acct-1", "usdc", model.PlanMonthly)
			res, err := f.pay(t, o, "usdc", model.PlanMonthly, c.opt)
			if err != nil || res != MoonPayResultReview {
				t.Fatalf("res=%v err=%v", res, err)
			}
			row := f.row(t, o.ref)
			if row.Status == "completed" || !row.NeedsReview || row.ProviderState != "unmatched" {
				t.Fatalf("row = %+v", row)
			}
			if row.Status == "completed" {
				t.Fatal("mismatch credited Premium")
			}
			st, _ := f.svc.GetStatus(context.Background(), "acct-1")
			if st.LastPaymentReview != "unmatched" {
				t.Fatalf("last_payment_review = %q", st.LastPaymentReview)
			}
		})
	}
}

func TestStablecoinUnknownChargeAndNonSuccessAreNotCredited(t *testing.T) {
	f := newMoonPayFixture(t, true)
	o := f.checkout(t, "acct-1", "usdc", model.PlanMonthly)
	res, err := f.pay(t, o, "usdc", model.PlanMonthly, payOpts{status: "PENDING"})
	if err != nil || res != MoonPayResultIgnored || f.row(t, o.ref).Status != "pending" {
		t.Fatalf("pending status: %v %v", res, err)
	}
	body := f.createdBody(createdOrder{ref: "nope", token: "unknown-token"}, "usdc", model.PlanMonthly, payOpts{})
	if res, err := f.webhook(t, body); err != nil || res != MoonPayResultReview {
		t.Fatalf("unknown charge: %v %v", res, err)
	}
	other, _ := json.Marshal(map[string]string{"event": "SOMETHING_ELSE"})
	if res, err := f.webhook(t, other); err != nil || res != MoonPayResultIgnored {
		t.Fatalf("unknown event: %v %v", res, err)
	}
}

func TestStablecoinWebhookBeforeCheckoutResponse(t *testing.T) {
	f := newMoonPayFixture(t, true)
	ctx := context.Background()
	// Simulate the row inserted before MoonPay answers: placeholder token only.
	f.store.subs["acct-1"] = &model.Subscription{ID: "sub-1", AccountID: "acct-1", Tier: model.TierFree, Status: model.StatusActive, PaymentMethod: "none"}
	exp := f.now.Add(time.Hour)
	pr := &model.PaymentRecord{SubscriptionID: "sub-1", AccountID: "acct-1", Amount: 300, Currency: "usd", Status: "pending", PlanID: model.PlanMonthly, PeriodDays: 30, OrderRef: "earlyref", Asset: "usdc", Chain: "solana", ExpectedMinor: 3000000, CheckoutExpiresAt: &exp}
	if err := f.store.CreateMoonPayPayment(ctx, pr); err != nil {
		t.Fatal(err)
	}
	o := createdOrder{ref: "earlyref", token: "early-charge-token"}
	res, err := f.pay(t, o, "usdc", model.PlanMonthly, payOpts{})
	if err != nil || res != MoonPayResultAccepted {
		t.Fatalf("early webhook: %v %v", res, err)
	}
	if got := f.row(t, "earlyref"); got.Status != "completed" || got.ProviderTransactionID != "early-charge-token" {
		t.Fatalf("row = %+v", got)
	}
}

func TestStablecoinExpiryThenLatePaymentIsCredited(t *testing.T) {
	f := newMoonPayFixture(t, true)
	ctx := context.Background()
	o := f.checkout(t, "acct-1", "usdc", model.PlanMonthly)
	f.setNow(f.now.Add(60*time.Minute + 10*time.Minute))
	if n, _ := f.svc.ExpireMoonPayCheckouts(ctx); n != 0 {
		t.Fatal("expired before the 15 minute grace")
	}
	f.setNow(f.now.Add(60*time.Minute + 16*time.Minute))
	if n, err := f.svc.ExpireMoonPayCheckouts(ctx); err != nil || n != 1 {
		t.Fatalf("expire: n=%d err=%v", n, err)
	}
	if f.row(t, o.ref).Status != "failed" {
		t.Fatal("row not failed after expiry")
	}
	payTime := *f.clock
	if res, err := f.pay(t, o, "usdc", model.PlanMonthly, payOpts{}); err != nil || res != MoonPayResultAccepted {
		t.Fatalf("late payment: %v %v", res, err)
	}
	row := f.row(t, o.ref)
	if row.Status != "completed" || !row.NeedsReview {
		t.Fatalf("late row = %+v", row)
	}
	if !f.subEnd(t, "acct-1").Equal(payTime.Add(30 * 24 * time.Hour)) {
		t.Fatal("late payment credited wrong period")
	}
	if got := testutil.ToFloat64(f.svc.metrics.LateSettlementsTotal.WithLabelValues("moonpay")); got != 1 {
		t.Fatalf("late metric = %v", got)
	}
}

func TestStablecoinRenewalStackingAndCap(t *testing.T) {
	ctx := context.Background()
	t.Run("USDC active, annual stacks from current end", func(t *testing.T) {
		f := newMoonPayFixture(t, true)
		now := time.Date(2027, 5, 1, 0, 0, 0, 0, time.UTC)
		f.setNow(now)
		end := time.Date(2027, 6, 1, 0, 0, 0, 0, time.UTC)
		seedPremium(f.store, "acct-1", "moonpay", now.Add(-24*time.Hour), end, false, "")
		o := f.checkout(t, "acct-1", "usdc", model.PlanAnnual)
		if _, err := f.pay(t, o, "usdc", model.PlanAnnual, payOpts{}); err != nil {
			t.Fatal(err)
		}
		// 365 x 24 h added after Jun 1 2027 (2028 is a leap year).
		if !f.subEnd(t, "acct-1").Equal(end.Add(365 * 24 * time.Hour)) {
			t.Fatalf("end = %s", f.subEnd(t, "acct-1"))
		}
	})
	t.Run("730 days + 1 second ahead refused; exactly 730 allowed", func(t *testing.T) {
		f := newMoonPayFixture(t, true)
		seedPremium(f.store, "acct-far", "moonpay", f.now, f.now.Add(730*24*time.Hour+time.Second), false, "")
		_, err := f.svc.CreateStablecoinCheckout(ctx, "acct-far", "usdt", model.PlanMonthly, testRedirect)
		var tooFar *RenewTooFarAheadError
		if !errors.As(err, &tooFar) {
			t.Fatalf("want renew too far, got %v", err)
		}
		seedPremium(f.store, "acct-edge", "moonpay", f.now, f.now.Add(730*24*time.Hour), false, "")
		if _, err := f.svc.CreateStablecoinCheckout(ctx, "acct-edge", "usdt", model.PlanMonthly, testRedirect); err != nil {
			t.Fatalf("exactly 730 days should be allowed: %v", err)
		}
	})
	t.Run("Play auto-renewing refused, Play canceled stacks", func(t *testing.T) {
		f := newMoonPayFixture(t, true)
		end := time.Date(2027, 2, 28, 12, 0, 0, 0, time.UTC)
		seedPremium(f.store, "acct-play", model.PaymentGooglePlay, f.now.Add(-24*time.Hour), end, false, "play-token")
		if _, err := f.svc.CreateStablecoinCheckout(ctx, "acct-play", "usdc", model.PlanMonthly, testRedirect); !errors.Is(err, ErrPlayAutoRenewing) {
			t.Fatalf("want play auto renewing, got %v", err)
		}
		seedPremium(f.store, "acct-playc", model.PaymentGooglePlay, f.now.Add(-24*time.Hour), end, true, "play-token")
		o := f.checkout(t, "acct-playc", "usdt", model.PlanMonthly)
		if _, err := f.pay(t, o, "usdt", model.PlanMonthly, payOpts{}); err != nil {
			t.Fatal(err)
		}
		sub, _ := f.store.GetSubscription(ctx, "acct-playc")
		if !sub.CurrentPeriodEnd.Equal(time.Date(2027, 3, 30, 12, 0, 0, 0, time.UTC)) || sub.PaymentMethod != "moonpay" || sub.ExternalRef != "play-token" {
			t.Fatalf("sub = %+v", sub)
		}
	})
}

func TestStablecoinOldUnpaidCheckoutIsExpiredBeforeNewOne(t *testing.T) {
	f := newMoonPayFixture(t, true)
	first := f.checkout(t, "acct-1", "usdc", model.PlanMonthly)
	second := f.checkout(t, "acct-1", "usdt", model.PlanMonthly)
	if first.ref == second.ref {
		t.Fatal("order refs must differ")
	}
	if exp := f.mp.ExpiredTokens(); len(exp) != 1 || exp[0] != first.token {
		t.Fatalf("expired = %v", exp)
	}
	if f.row(t, first.ref).Status != "failed" {
		t.Fatal("old unpaid checkout not failed")
	}
}

func TestStablecoinPollingPathCredits(t *testing.T) {
	f := newMoonPayFixture(t, true)
	ctx := context.Background()
	o := f.checkout(t, "acct-1", "usdc", model.PlanMonthly)
	body := f.createdBody(o, "usdc", model.PlanMonthly, payOpts{})
	ev, _ := provider.ParseMoonPayWebhook(body)
	tx := &provider.MoonPayTransaction{ID: "tx-poll", PaylinkID: plUSDCMonthly, Meta: ev.Meta}
	f.armCharge(o, plUSDCMonthly, tx, o.ref)
	st, err := f.svc.GetStatus(ctx, "acct-1")
	if err != nil {
		t.Fatal(err)
	}
	if !st.IsPremium || f.row(t, o.ref).Status != "completed" {
		t.Fatalf("poll did not credit: %+v", st)
	}
}

func TestStablecoinHourlyReconcileAndPaylinkScan(t *testing.T) {
	f := newMoonPayFixture(t, true)
	ctx := context.Background()
	o := f.checkout(t, "acct-1", "usdt", model.PlanMonthly)
	body := f.createdBody(o, "usdt", model.PlanMonthly, payOpts{})
	ev, _ := provider.ParseMoonPayWebhook(body)
	// Webhook missed: the charge poll in the hourly sweep finds the payment.
	f.armCharge(o, plUSDTMonthly, &provider.MoonPayTransaction{ID: "tx-h", PaylinkID: plUSDTMonthly, Meta: ev.Meta}, o.ref)
	summary, err := f.svc.ReconcilePayments(ctx, true)
	if err != nil {
		t.Fatal(err)
	}
	if summary.Settled != 1 || f.row(t, o.ref).Status != "completed" {
		t.Fatalf("summary = %+v", summary)
	}

	// Pay link scan: a paid transaction that matches no order raises paid-not-credited.
	f.mp.Paylinks[plUSDCMonthly] = []provider.MoonPayTransaction{{
		ID: "tx-orphan", PaylinkID: plUSDCMonthly, CreatedAt: f.now.Format(time.RFC3339),
		Meta: &provider.MoonPayTxMeta{TransactionStatus: "SUCCESS", TotalAmount: "3000000"},
	}}
	summary, err = f.svc.ReconcilePayments(ctx, false)
	if err != nil {
		t.Fatal(err)
	}
	if summary.PaidNotCredited != 1 {
		t.Fatalf("paid_not_credited = %d", summary.PaidNotCredited)
	}
	if got := testutil.ToFloat64(f.svc.metrics.PaidNotCredited); got != 1 {
		t.Fatalf("gauge = %v", got)
	}
}

func TestStablecoinPaylinkScanCreditsMatchedOrder(t *testing.T) {
	f := newMoonPayFixture(t, true)
	ctx := context.Background()
	o := f.checkout(t, "acct-1", "usdc", model.PlanMonthly)
	ev, _ := provider.ParseMoonPayWebhook(f.createdBody(o, "usdc", model.PlanMonthly, payOpts{}))
	f.mp.Paylinks[plUSDCMonthly] = []provider.MoonPayTransaction{{
		ID: "tx-scan", PaylinkID: plUSDCMonthly, ChargeToken: o.token, CreatedAt: f.now.Format(time.RFC3339), Meta: ev.Meta,
	}}
	f.armCharge(o, plUSDCMonthly, nil, o.ref)
	summary, err := f.svc.ReconcilePayments(ctx, false)
	if err != nil {
		t.Fatal(err)
	}
	if f.row(t, o.ref).Status != "completed" || summary.Settled == 0 {
		t.Fatalf("scan did not credit: %+v row=%+v", summary, f.row(t, o.ref))
	}
}

func TestStablecoinSwitchOffRefusesCheckoutButStillSettles(t *testing.T) {
	f := newMoonPayFixture(t, true)
	ctx := context.Background()
	o := f.checkout(t, "acct-1", "usdc", model.PlanMonthly)
	f.svc.stablecoin.CheckoutEnabled = false
	if _, err := f.svc.CreateStablecoinCheckout(ctx, "acct-2", "usdc", model.PlanMonthly, testRedirect); !errors.Is(err, ErrStablecoinOff) {
		t.Fatalf("want stablecoin off, got %v", err)
	}
	m := f.svc.Methods(ctx, "acct-1")
	if m.USDC != "off" || m.USDT != "off" || m.Bitcoin != "ready" {
		t.Fatalf("methods = %+v", m)
	}
	if res, err := f.pay(t, o, "usdc", model.PlanMonthly, payOpts{}); err != nil || res != MoonPayResultAccepted {
		t.Fatalf("webhook with switch off: %v %v", res, err)
	}
	if f.row(t, o.ref).Status != "completed" {
		t.Fatal("switch off stopped crediting")
	}
}

func TestStablecoinStagedAllowlistAndMethods(t *testing.T) {
	f := newMoonPayFixture(t, true)
	ctx := context.Background()
	f.svc.stablecoin.AllowedAccountHashes = []string{logging.HashIdentifier("acct-allowed")}
	if _, err := f.svc.CreateStablecoinCheckout(ctx, "acct-other", "usdc", model.PlanMonthly, testRedirect); !errors.Is(err, ErrStablecoinOff) {
		t.Fatalf("want off for account not on list, got %v", err)
	}
	if m := f.svc.Methods(ctx, "acct-other"); m.USDC != "off" {
		t.Fatalf("methods = %+v", m)
	}
	if m := f.svc.Methods(ctx, "acct-allowed"); m.USDC != "ready" || m.USDT != "ready" {
		t.Fatalf("methods = %+v", m)
	}
	f.checkout(t, "acct-allowed", "usdc", model.PlanMonthly)
}

func TestStablecoinInertWhenMoonPayNotConfigured(t *testing.T) {
	now := time.Date(2027, 2, 10, 12, 0, 0, 0, time.UTC)
	svc, store, inv, _ := newTestBillingService(t, now, 730)
	ctx := context.Background()
	if _, err := svc.CreateStablecoinCheckout(ctx, "acct-1", "usdc", model.PlanMonthly, testRedirect); !errors.Is(err, ErrStablecoinOff) {
		t.Fatalf("want off, got %v", err)
	}
	if _, err := svc.ProcessMoonPayWebhook(ctx, []byte(`{}`), "00"); !errors.Is(err, ErrMoonPayWebhookUnauthorized) {
		t.Fatalf("want unauthorized, got %v", err)
	}
	if m := svc.Methods(ctx, "acct-1"); m.USDC != "off" || m.USDT != "off" {
		t.Fatalf("methods = %+v", m)
	}
	// Bitcoin checkout is unaffected.
	if _, err := svc.CreatePremiumCheckout(ctx, "acct-btc", "btcpay", model.PlanMonthly, testRedirect); err != nil {
		t.Fatalf("bitcoin checkout: %v", err)
	}
	if err := svc.SettleInvoice(ctx, inv.lastID, "acct-btc"); err != nil {
		t.Fatalf("bitcoin settle: %v", err)
	}
	if _, err := svc.RunHourlyReconcile(ctx); err != nil {
		t.Fatalf("reconcile: %v", err)
	}
	if _, err := svc.ExpireDueSubscriptions(ctx); err != nil {
		t.Fatalf("expiry: %v", err)
	}
	_ = store
}

func TestStablecoinCheckoutFailures(t *testing.T) {
	ctx := context.Background()
	t.Run("api failure fails the row", func(t *testing.T) {
		f := newMoonPayFixture(t, true)
		f.mp.CreateErr = errors.New("boom")
		if _, err := f.svc.CreateStablecoinCheckout(ctx, "acct-1", "usdc", model.PlanMonthly, testRedirect); err == nil {
			t.Fatal("expected error")
		}
		for _, p := range f.store.pays {
			if p.Status != "failed" {
				t.Fatalf("row = %+v", p)
			}
		}
	})
	t.Run("unexpected checkout url is expired and rejected", func(t *testing.T) {
		f := newMoonPayFixture(t, true)
		f.mp.PageURLPrefix = "https://evil.example/charge/"
		if _, err := f.svc.CreateStablecoinCheckout(ctx, "acct-1", "usdc", model.PlanMonthly, testRedirect); err == nil {
			t.Fatal("expected error")
		}
		if len(f.mp.ExpiredTokens()) != 1 {
			t.Fatal("charge not expired")
		}
	})
	t.Run("bad asset", func(t *testing.T) {
		f := newMoonPayFixture(t, true)
		if _, err := f.svc.CreateStablecoinCheckout(ctx, "acct-1", "btc", model.PlanMonthly, testRedirect); !errors.Is(err, ErrStablecoinInvalidAsset) {
			t.Fatalf("got %v", err)
		}
	})
}
