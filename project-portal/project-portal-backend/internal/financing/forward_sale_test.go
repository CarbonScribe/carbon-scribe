package financing

import (
	"context"
	"errors"
	"testing"

	"github.com/google/uuid"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// fakeForwardSaleRepo implements Repository, backing only the forward-sale
// and payment-transaction methods exercised by these tests; everything
// else is unused by #897 and errors if called.
type fakeForwardSaleRepo struct {
	agreements map[uuid.UUID]*ForwardSaleAgreement
	payments   map[string]*PaymentTransaction
}

func newFakeForwardSaleRepo() *fakeForwardSaleRepo {
	return &fakeForwardSaleRepo{
		agreements: map[uuid.UUID]*ForwardSaleAgreement{},
		payments:   map[string]*PaymentTransaction{},
	}
}

func (f *fakeForwardSaleRepo) CreateCredit(ctx context.Context, credit *CarbonCredit) error {
	return errors.New("not implemented")
}
func (f *fakeForwardSaleRepo) UpdateCredit(ctx context.Context, credit *CarbonCredit) error {
	return errors.New("not implemented")
}
func (f *fakeForwardSaleRepo) GetCredit(ctx context.Context, creditID uuid.UUID) (*CarbonCredit, error) {
	return nil, errors.New("not implemented")
}
func (f *fakeForwardSaleRepo) ListProjectCredits(ctx context.Context, projectID uuid.UUID) ([]CarbonCredit, error) {
	return nil, errors.New("not implemented")
}

func (f *fakeForwardSaleRepo) CreateForwardSale(ctx context.Context, agreement *ForwardSaleAgreement) error {
	if agreement.ID == uuid.Nil {
		agreement.ID = uuid.New()
	}
	clone := *agreement
	f.agreements[agreement.ID] = &clone
	return nil
}

func (f *fakeForwardSaleRepo) GetForwardSale(ctx context.Context, id uuid.UUID) (*ForwardSaleAgreement, error) {
	agreement, ok := f.agreements[id]
	if !ok {
		return nil, errors.New("forward sale not found")
	}
	clone := *agreement
	return &clone, nil
}

func (f *fakeForwardSaleRepo) UpdateForwardSale(ctx context.Context, agreement *ForwardSaleAgreement) error {
	if _, ok := f.agreements[agreement.ID]; !ok {
		return errors.New("forward sale not found")
	}
	clone := *agreement
	f.agreements[agreement.ID] = &clone
	return nil
}

func (f *fakeForwardSaleRepo) CreatePaymentTransaction(ctx context.Context, payment *PaymentTransaction) error {
	if payment.ID == uuid.Nil {
		payment.ID = uuid.New()
	}
	clone := *payment
	f.payments[payment.ExternalID] = &clone
	return nil
}

func (f *fakeForwardSaleRepo) UpdatePaymentTransaction(ctx context.Context, payment *PaymentTransaction) error {
	clone := *payment
	f.payments[payment.ExternalID] = &clone
	return nil
}

func (f *fakeForwardSaleRepo) FindPaymentByExternalID(ctx context.Context, externalID string) (*PaymentTransaction, error) {
	payment, ok := f.payments[externalID]
	if !ok {
		return nil, errors.New("payment not found")
	}
	clone := *payment
	return &clone, nil
}

func (f *fakeForwardSaleRepo) CreateRevenueDistribution(ctx context.Context, payout *RevenueDistribution) error {
	return errors.New("not implemented")
}
func (f *fakeForwardSaleRepo) GetRevenueDistribution(ctx context.Context, payoutID uuid.UUID) (*RevenueDistribution, error) {
	return nil, errors.New("not implemented")
}
func (f *fakeForwardSaleRepo) UpdateRevenueDistribution(ctx context.Context, payout *RevenueDistribution) error {
	return errors.New("not implemented")
}
func (f *fakeForwardSaleRepo) GetActivePricingModel(ctx context.Context, methodologyCode, regionCode string, vintageYear int) (*CreditPricingModel, error) {
	return nil, errors.New("not implemented")
}
func (f *fakeForwardSaleRepo) GetCreditByTokenID(ctx context.Context, tokenID string) (*CarbonCredit, error) {
	return nil, errors.New("not implemented")
}
func (f *fakeForwardSaleRepo) ListCreditsByMethodology(ctx context.Context, projectID uuid.UUID, methodologyID int) ([]CarbonCredit, error) {
	return nil, errors.New("not implemented")
}

// fakeSellerAuthorizer treats a fixed set of userIDs as authorized sellers
// for any project.
type fakeSellerAuthorizer struct {
	authorizedUserIDs map[string]bool
}

func (f fakeSellerAuthorizer) IsAuthorizedSeller(ctx context.Context, projectID, userID string) (bool, error) {
	return f.authorizedUserIDs[userID], nil
}

func newTestService(t *testing.T, repo Repository, authorizer SellerAuthorizer) *service {
	t.Helper()
	svc, err := NewService(repo, nil, nil, nil, "https://rpc.example.com", "Test Passphrase", "https://horizon.example.com", authorizer)
	require.NoError(t, err)
	return svc.(*service)
}

func TestCreateForwardSale_AlwaysPendingUnsignedNoDeposit(t *testing.T) {
	repo := newFakeForwardSaleRepo()
	svc := newTestService(t, repo, fakeSellerAuthorizer{})

	agreement, err := svc.CreateForwardSale(context.Background(), CreateForwardSaleRequest{
		ProjectID:      uuid.New(),
		BuyerID:        uuid.New(),
		VintageYear:    2026,
		TonsCommitted:  100,
		PricePerTon:    10,
		Currency:       "USD",
		DeliveryDate:   "2027-01-01",
		DepositPercent: 20,
	})

	require.NoError(t, err)
	assert.Equal(t, ForwardSaleStatusPending, agreement.Status)
	assert.False(t, agreement.DepositPaid)
	assert.Empty(t, agreement.DepositTransactionID)
	assert.Nil(t, agreement.SignedByBuyerAt)
	assert.Nil(t, agreement.SignedBySellerAt)
}

func TestCreateForwardSale_InvalidContractHashRejected(t *testing.T) {
	repo := newFakeForwardSaleRepo()
	svc := newTestService(t, repo, fakeSellerAuthorizer{})

	_, err := svc.CreateForwardSale(context.Background(), CreateForwardSaleRequest{
		ProjectID:      uuid.New(),
		BuyerID:        uuid.New(),
		VintageYear:    2026,
		TonsCommitted:  100,
		PricePerTon:    10,
		DeliveryDate:   "2027-01-01",
		DepositPercent: 20,
		ContractHash:   "not-a-hash",
	})

	assert.ErrorIs(t, err, ErrInvalidContractHash)
}

func TestCreateForwardSale_ValidContractHashAccepted(t *testing.T) {
	repo := newFakeForwardSaleRepo()
	svc := newTestService(t, repo, fakeSellerAuthorizer{})

	validHash := "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08"
	agreement, err := svc.CreateForwardSale(context.Background(), CreateForwardSaleRequest{
		ProjectID:      uuid.New(),
		BuyerID:        uuid.New(),
		VintageYear:    2026,
		TonsCommitted:  100,
		PricePerTon:    10,
		DeliveryDate:   "2027-01-01",
		DepositPercent: 20,
		ContractHash:   validHash,
	})

	require.NoError(t, err)
	assert.Equal(t, validHash, agreement.ContractHash)
}

func TestSignForwardSale_BuyerCanSign(t *testing.T) {
	repo := newFakeForwardSaleRepo()
	buyerID := uuid.New()
	agreement := &ForwardSaleAgreement{ID: uuid.New(), ProjectID: uuid.New(), BuyerID: buyerID, Status: ForwardSaleStatusPending}
	require.NoError(t, repo.CreateForwardSale(context.Background(), agreement))
	svc := newTestService(t, repo, fakeSellerAuthorizer{})

	updated, err := svc.SignForwardSale(context.Background(), agreement.ID, buyerID)

	require.NoError(t, err)
	assert.NotNil(t, updated.SignedByBuyerAt)
	assert.Nil(t, updated.SignedBySellerAt)
	assert.Equal(t, ForwardSaleStatusPending, updated.Status)
}

func TestSignForwardSale_AuthorizedSellerCanSign(t *testing.T) {
	repo := newFakeForwardSaleRepo()
	projectID := uuid.New()
	agreement := &ForwardSaleAgreement{ID: uuid.New(), ProjectID: projectID, BuyerID: uuid.New(), Status: ForwardSaleStatusPending}
	require.NoError(t, repo.CreateForwardSale(context.Background(), agreement))
	sellerID := uuid.New()
	svc := newTestService(t, repo, fakeSellerAuthorizer{authorizedUserIDs: map[string]bool{sellerID.String(): true}})

	updated, err := svc.SignForwardSale(context.Background(), agreement.ID, sellerID)

	require.NoError(t, err)
	assert.NotNil(t, updated.SignedBySellerAt)
	assert.Nil(t, updated.SignedByBuyerAt)
}

func TestSignForwardSale_NonPartyRejected(t *testing.T) {
	repo := newFakeForwardSaleRepo()
	agreement := &ForwardSaleAgreement{ID: uuid.New(), ProjectID: uuid.New(), BuyerID: uuid.New(), Status: ForwardSaleStatusPending}
	require.NoError(t, repo.CreateForwardSale(context.Background(), agreement))
	svc := newTestService(t, repo, fakeSellerAuthorizer{})

	_, err := svc.SignForwardSale(context.Background(), agreement.ID, uuid.New())

	assert.ErrorIs(t, err, ErrNotPartyToAgreement)
}

func TestForwardSale_ActivatesOnlyWithBothSignaturesAndVerifiedDeposit(t *testing.T) {
	repo := newFakeForwardSaleRepo()
	buyerID := uuid.New()
	projectID := uuid.New()
	sellerID := uuid.New()
	agreement := &ForwardSaleAgreement{
		ID:             uuid.New(),
		ProjectID:      projectID,
		BuyerID:        buyerID,
		TotalAmount:    1000,
		DepositPercent: 20,
		Currency:       "USD",
		Status:         ForwardSaleStatusPending,
	}
	require.NoError(t, repo.CreateForwardSale(context.Background(), agreement))
	svc := newTestService(t, repo, fakeSellerAuthorizer{authorizedUserIDs: map[string]bool{sellerID.String(): true}})
	ctx := context.Background()

	_, err := svc.SignForwardSale(ctx, agreement.ID, buyerID)
	require.NoError(t, err)
	updated, err := svc.SignForwardSale(ctx, agreement.ID, sellerID)
	require.NoError(t, err)
	assert.Equal(t, ForwardSaleStatusPending, updated.Status, "both signed but no deposit yet — must stay pending")

	payment := &PaymentTransaction{
		ExternalID:    "ext-deposit-1",
		ForwardSaleID: &agreement.ID,
		Amount:        200, // 20% of 1000
		Currency:      "USD",
		Status:        "pending",
	}
	require.NoError(t, repo.CreatePaymentTransaction(ctx, payment))

	err = svc.HandlePaymentWebhook(ctx, PaymentWebhookRequest{ExternalID: "ext-deposit-1", Status: "completed", Provider: "stripe"})
	require.NoError(t, err)

	final, err := repo.GetForwardSale(ctx, agreement.ID)
	require.NoError(t, err)
	assert.True(t, final.DepositPaid)
	assert.Equal(t, "ext-deposit-1", final.DepositTransactionID)
	assert.Equal(t, ForwardSaleStatusActive, final.Status)
}

func TestForwardSale_DepositAmountMismatchNotMarkedPaid(t *testing.T) {
	repo := newFakeForwardSaleRepo()
	agreement := &ForwardSaleAgreement{
		ID:             uuid.New(),
		ProjectID:      uuid.New(),
		BuyerID:        uuid.New(),
		TotalAmount:    1000,
		DepositPercent: 20,
		Currency:       "USD",
		Status:         ForwardSaleStatusPending,
	}
	require.NoError(t, repo.CreateForwardSale(context.Background(), agreement))
	svc := newTestService(t, repo, fakeSellerAuthorizer{})
	ctx := context.Background()

	payment := &PaymentTransaction{
		ExternalID:    "ext-deposit-2",
		ForwardSaleID: &agreement.ID,
		Amount:        50, // does not match expected 200 deposit
		Currency:      "USD",
		Status:        "pending",
	}
	require.NoError(t, repo.CreatePaymentTransaction(ctx, payment))

	err := svc.HandlePaymentWebhook(ctx, PaymentWebhookRequest{ExternalID: "ext-deposit-2", Status: "completed", Provider: "stripe"})
	assert.Error(t, err)

	final, err := repo.GetForwardSale(ctx, agreement.ID)
	require.NoError(t, err)
	assert.False(t, final.DepositPaid)
}

func TestForwardSale_PaymentNotYetCompletedDoesNotMarkDepositPaid(t *testing.T) {
	repo := newFakeForwardSaleRepo()
	agreement := &ForwardSaleAgreement{
		ID:             uuid.New(),
		ProjectID:      uuid.New(),
		BuyerID:        uuid.New(),
		TotalAmount:    1000,
		DepositPercent: 20,
		Currency:       "USD",
		Status:         ForwardSaleStatusPending,
	}
	require.NoError(t, repo.CreateForwardSale(context.Background(), agreement))
	svc := newTestService(t, repo, fakeSellerAuthorizer{})
	ctx := context.Background()

	payment := &PaymentTransaction{
		ExternalID:    "ext-deposit-3",
		ForwardSaleID: &agreement.ID,
		Amount:        200,
		Currency:      "USD",
		Status:        "pending",
	}
	require.NoError(t, repo.CreatePaymentTransaction(ctx, payment))

	err := svc.HandlePaymentWebhook(ctx, PaymentWebhookRequest{ExternalID: "ext-deposit-3", Status: "processing", Provider: "stripe"})
	require.NoError(t, err)

	final, err := repo.GetForwardSale(ctx, agreement.ID)
	require.NoError(t, err)
	assert.False(t, final.DepositPaid)
}
