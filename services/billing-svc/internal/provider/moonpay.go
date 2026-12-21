package provider

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"
)

// MoonPay Commerce (formerly Helio) client for plan B7.
//
// Only one-time charges made from fixed-price pay links are used. The client
// never logs API keys, the webhook shared token, wallet addresses or payer
// details, and it never returns raw provider error text to callers beyond a
// short status description.

// MoonPay currency ids from MoonPay's public currency list (plan §3). Only
// USDC and USDT on Solana are accepted.
const (
	MoonPayCurrencyUSDCSolana = "6340313846e4f91b8abc519b"
	MoonPayCurrencyUSDTSolana = "6340313846e4f91b8abc51af"
	MoonPayUSDCMint           = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v"
	MoonPayUSDTMint           = "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB"
	MoonPayChainSolana        = "SOL"

	MoonPayEventCreated   = "CREATED"
	MoonPayEventUnderpaid = "PAYLINK_DEPOSIT_UNDERPAID"

	moonPayMaxResponseBytes = 4 << 20
)

// ErrMoonPayBadSignature is returned when a webhook signature is missing or wrong.
var ErrMoonPayBadSignature = errors.New("moonpay webhook signature is missing or invalid")

// MoonPayConfig configures the MoonPay Commerce client. Keys come from the
// environment (k8s Secret) and are never written to logs.
type MoonPayConfig struct {
	APIBase      string
	PublicAPIKey string
	SecretAPIKey string
	SharedToken  string
	HTTPClient   *http.Client
}

// MoonPayProvider talks to the MoonPay Commerce API.
type MoonPayProvider struct {
	base        string
	publicKey   string
	secretKey   string
	sharedToken string
	http        *http.Client
}

// NewMoonPayProvider builds a client. apiBase defaults to https://api.hel.io.
func NewMoonPayProvider(cfg MoonPayConfig) *MoonPayProvider {
	base := strings.TrimRight(strings.TrimSpace(cfg.APIBase), "/")
	if base == "" {
		base = "https://api.hel.io"
	}
	hc := cfg.HTTPClient
	if hc == nil {
		hc = &http.Client{Timeout: 10 * time.Second}
	}
	return &MoonPayProvider{
		base:        base,
		publicKey:   strings.TrimSpace(cfg.PublicAPIKey),
		secretKey:   strings.TrimSpace(cfg.SecretAPIKey),
		sharedToken: cfg.SharedToken,
		http:        hc,
	}
}

// APIConfigured reports whether API calls (create, poll, expire, list) can be made.
func (p *MoonPayProvider) APIConfigured() bool {
	return p != nil && p.publicKey != "" && p.secretKey != ""
}

// WebhookConfigured reports whether webhook signatures can be verified.
func (p *MoonPayProvider) WebhookConfigured() bool {
	return p != nil && strings.TrimSpace(p.sharedToken) != ""
}

// MoonPayCharge is the result of creating a charge.
type MoonPayCharge struct {
	ID      string
	PageURL string
	Token   string
}

// CreateChargeRequest describes one charge from a fixed-price pay link.
type CreateChargeRequest struct {
	PaylinkID          string
	ExpiresAt          time.Time
	SuccessRedirectURL string
	AdditionalJSON     string
}

// CreateCharge creates a one-time charge: POST /v1/charge/api-key?apiKey=...
func (p *MoonPayProvider) CreateCharge(ctx context.Context, req CreateChargeRequest) (*MoonPayCharge, error) {
	if !p.APIConfigured() {
		return nil, errors.New("moonpay api keys are not configured")
	}
	body := map[string]interface{}{
		"paymentRequestId": req.PaylinkID,
	}
	if !req.ExpiresAt.IsZero() {
		body["expiresAt"] = req.ExpiresAt.UTC().Format("2006-01-02T15:04:05.000Z")
	}
	if req.SuccessRedirectURL != "" {
		body["successRedirectUrl"] = req.SuccessRedirectURL
	}
	if req.AdditionalJSON != "" {
		body["prepareRequestBody"] = map[string]interface{}{
			"customerDetails": map[string]interface{}{
				"additionalJSON": req.AdditionalJSON,
			},
		}
	}
	var resp struct {
		ID      string `json:"id"`
		PageURL string `json:"pageUrl"`
	}
	if err := p.do(ctx, http.MethodPost, "/v1/charge/api-key", nil, body, &resp); err != nil {
		return nil, err
	}
	if resp.PageURL == "" {
		return nil, errors.New("moonpay charge response has no page url")
	}
	token := ChargeTokenFromPageURL(resp.PageURL)
	if token == "" {
		return nil, errors.New("moonpay charge response has no charge token")
	}
	return &MoonPayCharge{ID: resp.ID, PageURL: resp.PageURL, Token: token}, nil
}

// ChargeTokenFromPageURL returns the last path segment of a charge page URL
// (https://moonpay.hel.io/charge/{token}).
func ChargeTokenFromPageURL(pageURL string) string {
	u, err := url.Parse(strings.TrimSpace(pageURL))
	if err != nil {
		return ""
	}
	parts := strings.Split(strings.Trim(u.Path, "/"), "/")
	if len(parts) == 0 {
		return ""
	}
	tok := parts[len(parts)-1]
	if tok == "charge" {
		return ""
	}
	return tok
}

// MoonPayCurrency is the token a payment was made in.
type MoonPayCurrency struct {
	ID          string `json:"id"`
	Symbol      string `json:"symbol"`
	MintAddress string `json:"mintAddress"`
	Blockchain  *struct {
		Symbol string `json:"symbol"`
		Name   string `json:"name"`
	} `json:"blockchain"`
}

// MoonPayTxMeta is the payment detail block shared by webhooks, charge status
// and pay link transaction lists. Payer wallet (senderPK), transaction
// signature and customer details are deliberately not decoded into stored
// fields; they are only read transiently where needed (recipient check).
type MoonPayTxMeta struct {
	Amount            string           `json:"amount"`
	TotalAmount       string           `json:"totalAmount"`
	TransactionStatus string           `json:"transactionStatus"`
	RecipientPK       string           `json:"recipientPK"`
	Currency          *MoonPayCurrency `json:"currency"`
	CustomerDetails   *struct {
		AdditionalJSON json.RawMessage `json:"additionalJSON"`
	} `json:"customerDetails"`
	AdditionalJSON json.RawMessage `json:"additionalJSON"`
}

// MoonPayTransaction is one pay link transaction.
type MoonPayTransaction struct {
	ID          string         `json:"id"`
	PaylinkID   string         `json:"paylinkId"`
	ChargeToken string         `json:"chargeToken"`
	CreatedAt   string         `json:"createdAt"`
	Meta        *MoonPayTxMeta `json:"meta"`
}

type moonPayWallet struct {
	PublicKey string `json:"publicKey"`
}

// MoonPayChargeStatus is the charge status poll response.
type MoonPayChargeStatus struct {
	ID        string `json:"id"`
	Token     string `json:"token"`
	ExpiresAt string `json:"expiresAt"`
	Paylink   *struct {
		ID         string         `json:"id"`
		Wallet     *moonPayWallet `json:"wallet"`
		Recipients []struct {
			Wallet *moonPayWallet `json:"wallet"`
		} `json:"recipients"`
	} `json:"paylink"`
	PaylinkTx          *MoonPayTransaction `json:"paylinkTx"`
	PrepareRequestBody *struct {
		CustomerDetails *struct {
			AdditionalJSON json.RawMessage `json:"additionalJSON"`
		} `json:"customerDetails"`
	} `json:"prepareRequestBody"`
}

// RecipientWallets returns the merchant wallet public keys configured on the
// charge's pay link (used to check meta.recipientPK).
func (c *MoonPayChargeStatus) RecipientWallets() []string {
	var out []string
	if c == nil || c.Paylink == nil {
		return out
	}
	if c.Paylink.Wallet != nil && c.Paylink.Wallet.PublicKey != "" {
		out = append(out, c.Paylink.Wallet.PublicKey)
	}
	for _, r := range c.Paylink.Recipients {
		if r.Wallet != nil && r.Wallet.PublicKey != "" {
			out = append(out, r.Wallet.PublicKey)
		}
	}
	return out
}

// Ref returns the order reference stored in the charge metadata, if present.
func (c *MoonPayChargeStatus) Ref() string {
	if c == nil {
		return ""
	}
	if c.PrepareRequestBody != nil && c.PrepareRequestBody.CustomerDetails != nil {
		if ref := RefFromAdditionalJSON(c.PrepareRequestBody.CustomerDetails.AdditionalJSON); ref != "" {
			return ref
		}
	}
	if c.PaylinkTx != nil && c.PaylinkTx.Meta != nil {
		return c.PaylinkTx.Meta.Ref()
	}
	return ""
}

// GetCharge polls GET /v1/charge/api-key/{token}.
func (p *MoonPayProvider) GetCharge(ctx context.Context, token string) (*MoonPayChargeStatus, error) {
	if !p.APIConfigured() {
		return nil, errors.New("moonpay api keys are not configured")
	}
	if strings.TrimSpace(token) == "" {
		return nil, errors.New("charge token is required")
	}
	var out MoonPayChargeStatus
	if err := p.do(ctx, http.MethodGet, "/v1/charge/api-key/"+url.PathEscape(token), nil, nil, &out); err != nil {
		return nil, err
	}
	return &out, nil
}

// ExpireCharge expires an unpaid charge: POST /v1/charge/api-key/{token}/expire.
// A 400 (charge has a successful or pending transaction) and 404 are reported
// as errors; callers treat expiry as best effort.
func (p *MoonPayProvider) ExpireCharge(ctx context.Context, token string) error {
	if !p.APIConfigured() {
		return errors.New("moonpay api keys are not configured")
	}
	if strings.TrimSpace(token) == "" {
		return errors.New("charge token is required")
	}
	return p.do(ctx, http.MethodPost, "/v1/charge/api-key/"+url.PathEscape(token)+"/expire", nil, nil, nil)
}

// ListPaylinkTransactions lists a pay link's transactions:
// GET /v1/paylink/{id}/transactions.
func (p *MoonPayProvider) ListPaylinkTransactions(ctx context.Context, paylinkID string) ([]MoonPayTransaction, error) {
	if !p.APIConfigured() {
		return nil, errors.New("moonpay api keys are not configured")
	}
	if strings.TrimSpace(paylinkID) == "" {
		return nil, errors.New("paylink id is required")
	}
	raw, err := p.doRaw(ctx, http.MethodGet, "/v1/paylink/"+url.PathEscape(paylinkID)+"/transactions", nil, nil)
	if err != nil {
		return nil, err
	}
	trimmed := bytes.TrimSpace(raw)
	if len(trimmed) > 0 && trimmed[0] == '{' {
		var wrapped struct {
			Transactions []MoonPayTransaction `json:"transactions"`
			Data         []MoonPayTransaction `json:"data"`
		}
		if err := json.Unmarshal(trimmed, &wrapped); err != nil {
			return nil, errors.New("moonpay paylink transactions response is not valid json")
		}
		if wrapped.Transactions != nil {
			return wrapped.Transactions, nil
		}
		return wrapped.Data, nil
	}
	var out []MoonPayTransaction
	if err := json.Unmarshal(trimmed, &out); err != nil {
		return nil, errors.New("moonpay paylink transactions response is not valid json")
	}
	return out, nil
}

func (p *MoonPayProvider) do(ctx context.Context, method, path string, query url.Values, body interface{}, out interface{}) error {
	raw, err := p.doRaw(ctx, method, path, query, body)
	if err != nil {
		return err
	}
	if out == nil || len(bytes.TrimSpace(raw)) == 0 {
		return nil
	}
	if err := json.Unmarshal(raw, out); err != nil {
		return errors.New("moonpay response is not valid json")
	}
	return nil
}

// MoonPayAPIError is a non-2xx MoonPay API response. It carries only the
// status code, never the response body.
type MoonPayAPIError struct {
	Status int
}

func (e *MoonPayAPIError) Error() string {
	return fmt.Sprintf("moonpay api returned status %d", e.Status)
}

func (p *MoonPayProvider) doRaw(ctx context.Context, method, path string, query url.Values, body interface{}) ([]byte, error) {
	q := url.Values{}
	for k, v := range query {
		q[k] = v
	}
	q.Set("apiKey", p.publicKey)
	var reader io.Reader
	if body != nil {
		b, err := json.Marshal(body)
		if err != nil {
			return nil, err
		}
		reader = bytes.NewReader(b)
	}
	req, err := http.NewRequestWithContext(ctx, method, p.base+path+"?"+q.Encode(), reader)
	if err != nil {
		return nil, errors.New("moonpay request could not be built")
	}
	req.Header.Set("Authorization", "Bearer "+p.secretKey)
	req.Header.Set("Accept", "application/json")
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	resp, err := p.http.Do(req)
	if err != nil {
		// The URL contains the public API key; never echo it.
		return nil, errors.New("moonpay api could not be reached")
	}
	defer resp.Body.Close()
	raw, err := io.ReadAll(io.LimitReader(resp.Body, moonPayMaxResponseBytes))
	if err != nil {
		return nil, errors.New("moonpay response could not be read")
	}
	if resp.StatusCode < 200 || resp.StatusCode > 299 {
		return nil, &MoonPayAPIError{Status: resp.StatusCode}
	}
	return raw, nil
}

// VerifyWebhookSignature checks X-Signature: hex HMAC-SHA256 of the raw body
// keyed with the webhook shared token, compared in constant time. The
// deprecated Authorization header is never used.
func (p *MoonPayProvider) VerifyWebhookSignature(rawBody []byte, signature string) error {
	if !p.WebhookConfigured() {
		return ErrMoonPayBadSignature
	}
	return VerifyMoonPaySignature(p.sharedToken, rawBody, signature)
}

// VerifyMoonPaySignature checks a hex X-Signature against the raw body.
func VerifyMoonPaySignature(sharedToken string, rawBody []byte, signature string) error {
	if strings.TrimSpace(sharedToken) == "" {
		return ErrMoonPayBadSignature
	}
	signature = strings.TrimSpace(signature)
	if signature == "" {
		return ErrMoonPayBadSignature
	}
	got, err := hex.DecodeString(signature)
	if err != nil {
		return ErrMoonPayBadSignature
	}
	mac := hmac.New(sha256.New, []byte(sharedToken))
	mac.Write(rawBody)
	if !hmac.Equal(got, mac.Sum(nil)) {
		return ErrMoonPayBadSignature
	}
	return nil
}

// SignWebhookBody returns the hex HMAC-SHA256 used by MoonPay for X-Signature.
// Used by tests and fixtures only.
func SignWebhookBody(sharedToken string, rawBody []byte) string {
	mac := hmac.New(sha256.New, []byte(sharedToken))
	mac.Write(rawBody)
	return hex.EncodeToString(mac.Sum(nil))
}

// MoonPayWebhookEvent is a parsed, verified webhook.
type MoonPayWebhookEvent struct {
	Event       string
	ChargeToken string
	PaylinkID   string
	TxID        string
	Meta        *MoonPayTxMeta
	Ref         string

	// Underpaid event fields (cumulative minimal units of the deposited token).
	ExpectedAmountMinimalUnit string
	ReceivedAmountMinimalUnit string
	CurrencySymbol            string
	CurrencyDecimals          int
	BlockchainSymbol          string
}

// ParseMoonPayWebhook parses a webhook body. transaction may be a JSON string
// or an object; transactionObject is preferred when present.
func ParseMoonPayWebhook(raw []byte) (*MoonPayWebhookEvent, error) {
	var top struct {
		Event       string              `json:"event"`
		ChargeToken string              `json:"chargeToken"`
		PaylinkID   string              `json:"paylinkId"`
		Transaction json.RawMessage     `json:"transaction"`
		TxObject    *MoonPayTransaction `json:"transactionObject"`

		ExpectedAmountMinimalUnit string `json:"expectedAmountMinimalUnit"`
		ReceivedAmountMinimalUnit string `json:"receivedAmountMinimalUnit"`
		CurrencySymbol            string `json:"currencySymbol"`
		CurrencyDecimals          int    `json:"currencyDecimals"`
		BlockchainSymbol          string `json:"blockchainSymbol"`
	}
	if err := json.Unmarshal(raw, &top); err != nil {
		return nil, errors.New("moonpay webhook body is not valid json")
	}
	ev := &MoonPayWebhookEvent{
		Event:                     strings.TrimSpace(top.Event),
		ChargeToken:               strings.TrimSpace(top.ChargeToken),
		PaylinkID:                 strings.TrimSpace(top.PaylinkID),
		ExpectedAmountMinimalUnit: top.ExpectedAmountMinimalUnit,
		ReceivedAmountMinimalUnit: top.ReceivedAmountMinimalUnit,
		CurrencySymbol:            top.CurrencySymbol,
		CurrencyDecimals:          top.CurrencyDecimals,
		BlockchainSymbol:          top.BlockchainSymbol,
	}
	tx := top.TxObject
	if tx == nil && len(top.Transaction) > 0 {
		t := bytes.TrimSpace(top.Transaction)
		if len(t) > 0 && t[0] == '"' {
			var s string
			if err := json.Unmarshal(t, &s); err == nil && strings.TrimSpace(s) != "" {
				var parsed MoonPayTransaction
				if err := json.Unmarshal([]byte(s), &parsed); err == nil {
					tx = &parsed
				}
			}
		} else if len(t) > 0 && t[0] == '{' {
			var parsed MoonPayTransaction
			if err := json.Unmarshal(t, &parsed); err == nil {
				tx = &parsed
			}
		}
	}
	if tx != nil {
		ev.TxID = tx.ID
		if ev.PaylinkID == "" {
			ev.PaylinkID = tx.PaylinkID
		}
		if ev.ChargeToken == "" {
			ev.ChargeToken = tx.ChargeToken
		}
		ev.Meta = tx.Meta
		if tx.Meta != nil {
			ev.Ref = tx.Meta.Ref()
		}
	}
	return ev, nil
}

// Ref returns the order reference from metadata additionalJSON.
func (m *MoonPayTxMeta) Ref() string {
	if m == nil {
		return ""
	}
	if ref := RefFromAdditionalJSON(m.AdditionalJSON); ref != "" {
		return ref
	}
	if m.CustomerDetails != nil {
		return RefFromAdditionalJSON(m.CustomerDetails.AdditionalJSON)
	}
	return ""
}

// RefFromAdditionalJSON extracts "ref" from additionalJSON, which MoonPay may
// deliver as an object, a JSON string, or a JSON string nested in a string.
func RefFromAdditionalJSON(raw json.RawMessage) string {
	cur := bytes.TrimSpace(raw)
	for i := 0; i < 3 && len(cur) > 0; i++ {
		switch cur[0] {
		case '"':
			var s string
			if err := json.Unmarshal(cur, &s); err != nil {
				return ""
			}
			cur = bytes.TrimSpace([]byte(s))
		case '{':
			var obj struct {
				Ref string `json:"ref"`
			}
			if err := json.Unmarshal(cur, &obj); err != nil {
				return ""
			}
			return strings.TrimSpace(obj.Ref)
		default:
			return ""
		}
	}
	return ""
}
