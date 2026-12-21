package provider

import (
	"context"
	"fmt"
	"sync"
)

// MockMoonPayProvider is an in-memory MoonPay Commerce stand-in for tests.
// It never makes network calls and never handles real payments.
type MockMoonPayProvider struct {
	mu sync.Mutex

	SharedToken string

	CreateErr error
	GetErr    error
	ExpireErr error
	ListErr   error

	// PageURLPrefix builds the returned page URL (default https://moonpay.hel.io/charge/).
	PageURLPrefix string

	Created  []CreateChargeRequest
	Expired  []string
	Charges  map[string]*MoonPayChargeStatus
	Paylinks map[string][]MoonPayTransaction

	counter int
}

// NewMockMoonPayProvider returns an empty mock with the given webhook token.
func NewMockMoonPayProvider(sharedToken string) *MockMoonPayProvider {
	return &MockMoonPayProvider{
		SharedToken:   sharedToken,
		PageURLPrefix: "https://moonpay.hel.io/charge/",
		Charges:       map[string]*MoonPayChargeStatus{},
		Paylinks:      map[string][]MoonPayTransaction{},
	}
}

func (m *MockMoonPayProvider) APIConfigured() bool     { return true }
func (m *MockMoonPayProvider) WebhookConfigured() bool { return m.SharedToken != "" }

func (m *MockMoonPayProvider) CreateCharge(_ context.Context, req CreateChargeRequest) (*MoonPayCharge, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.CreateErr != nil {
		return nil, m.CreateErr
	}
	m.counter++
	token := fmt.Sprintf("charge-token-%d", m.counter)
	m.Created = append(m.Created, req)
	m.Charges[token] = &MoonPayChargeStatus{ID: fmt.Sprintf("charge-id-%d", m.counter), Token: token}
	return &MoonPayCharge{ID: fmt.Sprintf("charge-id-%d", m.counter), PageURL: m.PageURLPrefix + token, Token: token}, nil
}

func (m *MockMoonPayProvider) GetCharge(_ context.Context, token string) (*MoonPayChargeStatus, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.GetErr != nil {
		return nil, m.GetErr
	}
	c, ok := m.Charges[token]
	if !ok {
		return nil, &MoonPayAPIError{Status: 404}
	}
	return c, nil
}

func (m *MockMoonPayProvider) ExpireCharge(_ context.Context, token string) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.Expired = append(m.Expired, token)
	return m.ExpireErr
}

func (m *MockMoonPayProvider) ListPaylinkTransactions(_ context.Context, paylinkID string) ([]MoonPayTransaction, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.ListErr != nil {
		return nil, m.ListErr
	}
	return append([]MoonPayTransaction(nil), m.Paylinks[paylinkID]...), nil
}

func (m *MockMoonPayProvider) VerifyWebhookSignature(raw []byte, sig string) error {
	if m.SharedToken == "" {
		return ErrMoonPayBadSignature
	}
	return VerifyMoonPaySignature(m.SharedToken, raw, sig)
}

// SetCharge stores a charge status for polling.
func (m *MockMoonPayProvider) SetCharge(token string, st *MoonPayChargeStatus) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.Charges[token] = st
}

// LastCreated returns the most recent charge request.
func (m *MockMoonPayProvider) LastCreated() (CreateChargeRequest, bool) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if len(m.Created) == 0 {
		return CreateChargeRequest{}, false
	}
	return m.Created[len(m.Created)-1], true
}

// ExpiredTokens returns a copy of expired charge tokens.
func (m *MockMoonPayProvider) ExpiredTokens() []string {
	m.mu.Lock()
	defer m.mu.Unlock()
	return append([]string(nil), m.Expired...)
}
