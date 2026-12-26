package service

import (
	"context"
	"errors"
	"time"

	"github.com/veritasvpn/lib/logging"
	"github.com/veritasvpn/services/billing-svc/internal/repository"
	"go.uber.org/zap"
)

var (
	ErrReferralCodeInvalid = repository.ErrReferralCodeInvalid
	ErrReferralSelf        = repository.ErrReferralSelf
	ErrReferralAlreadySet  = repository.ErrReferralAlreadySet
	ErrReferralAlreadyPaid = repository.ErrReferralAlreadyPaid
	ErrReferralAccountOld  = repository.ErrReferralAccountOld
	ErrReferralRateLimited = repository.ErrReferralRateLimited
	ErrVoucherInvalid      = repository.ErrVoucherInvalid
	ErrVoucherRateLimited  = repository.ErrVoucherRateLimited
	ErrVoucherCapReached   = repository.ErrVoucherCapReached
	ErrCodesUnavailable    = errors.New("referral and voucher storage unavailable")
)

func (s *BillingService) pg() (*repository.Postgres, error) {
	pg, ok := s.db.(*repository.Postgres)
	if !ok || pg == nil {
		return nil, ErrCodesUnavailable
	}
	return pg, nil
}

func (s *BillingService) ReferralSummary(ctx context.Context, accountID string) (*repository.ReferralInfo, error) {
	pg, err := s.pg()
	if err != nil {
		return nil, err
	}
	s.settleReferralRewards(ctx)
	return pg.ReferralSummary(ctx, accountID)
}

func (s *BillingService) ClaimReferral(ctx context.Context, accountID, code string) error {
	pg, err := s.pg()
	if err != nil {
		return err
	}
	return pg.ClaimReferral(ctx, accountID, code)
}

func (s *BillingService) RedeemVoucher(ctx context.Context, accountID, code string) (*repository.VoucherRedeemResult, error) {
	pg, err := s.pg()
	if err != nil {
		return nil, err
	}
	res, err := pg.RedeemVoucher(ctx, accountID, code, s.nowUTC())
	if err != nil {
		return nil, err
	}
	s.publishEvent("subscription.renewed", renewedEventPayload(accountID, "premium", "voucher", "voucher", res.Days, res.PeriodEnd))
	return res, nil
}

// NotePaidCheckout rewards a pending referral after a real paid checkout.
// Duplicate webhooks are safe: a rewarded referral is left unchanged.
func (s *BillingService) NotePaidCheckout(ctx context.Context, accountID string) {
	if accountID == "" {
		return
	}
	pg, err := s.pg()
	if err != nil {
		return
	}
	changed, err := pg.RewardReferralIfQualified(ctx, accountID, s.nowUTC())
	if err != nil {
		s.log.Warn("referral reward failed", zap.String("account_hash", logging.HashIdentifier(accountID)), zap.Error(err))
		return
	}
	for _, acct := range changed {
		s.publishEvent("subscription.renewed", renewedEventPayload(acct, "premium", "referral", "referral", repository.ReferralBonusDays, time.Time{}))
	}
}

func (s *BillingService) settleReferralRewards(ctx context.Context) {
	pg, err := s.pg()
	if err != nil {
		return
	}
	pending, err := pg.PendingReferredAccounts(ctx)
	if err != nil {
		return
	}
	for _, acct := range pending {
		s.NotePaidCheckout(ctx, acct)
	}
	changed, err := pg.ClawBackRefundedReferrals(ctx, s.nowUTC())
	if err != nil {
		s.log.Warn("referral clawback failed", zap.Error(err))
		return
	}
	_ = changed
}
