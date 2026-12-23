package financing

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"
	"time"

	"carbon-scribe/project-portal/project-portal-backend/internal/financing/calculation"
	"carbon-scribe/project-portal/project-portal-backend/internal/financing/payments"
	"carbon-scribe/project-portal/project-portal-backend/internal/financing/sales"
	"carbon-scribe/project-portal/project-portal-backend/internal/financing/tokenization"
	"carbon-scribe/project-portal/project-portal-backend/internal/project/methodology"

	"github.com/google/uuid"
	"gorm.io/datatypes"
)

type Service interface {
	CalculateCredits(ctx context.Context, projectID uuid.UUID, req CalculateCreditsRequest) (*CarbonCredit, error)
	ListProjectCredits(ctx context.Context, projectID uuid.UUID) ([]CarbonCredit, error)
	MintCredits(ctx context.Context, req MintCreditsRequest) (*CarbonCredit, error)
	GetCreditStatus(ctx context.Context, creditID uuid.UUID) (*CreditStatusResponse, error)
	CreateForwardSale(ctx context.Context, req CreateForwardSaleRequest) (*ForwardSaleAgreement, error)
	SignForwardSale(ctx context.Context, agreementID, actorUserID uuid.UUID) (*ForwardSaleAgreement, error)
	GetPriceQuote(ctx context.Context, methodologyCode, regionCode string, vintageYear int, dataQuality float64) (*PricingQuoteResponse, error)
	InitiatePayment(ctx context.Context, req InitiatePaymentRequest) (*PaymentTransaction, error)
	DistributeRevenue(ctx context.Context, req DistributeRevenueRequest) (*RevenueDistribution, error)
	GetPayoutStatus(ctx context.Context, payoutID uuid.UUID) (*RevenueDistribution, error)
	RetryDistributionPayout(ctx context.Context, payoutID uuid.UUID) (*RevenueDistribution, error)
	GetCreditTraceability(ctx context.Context, tokenID string) (*TraceabilityResponse, error)
	ListCreditsByMethodology(ctx context.Context, projectID uuid.UUID, methodologyID int) ([]CarbonCredit, error)
	HandleStellarWebhook(ctx context.Context, req StellarWebhookRequest) error
	HandlePaymentWebhook(ctx context.Context, req PaymentWebhookRequest) error
	BuildTrustlineTransaction(ctx context.Context, req TrustlineSetupRequest) (*TrustlineSetupResponse, error)
}

type service struct {
	repo             Repository
	validator        *calculation.Validator
	calcEngine       *calculation.Engine
	pricingEngine    *sales.PricingEngine
	workflow         *tokenization.Workflow
	processor        payments.Processor
	distributor      *payments.Distributor
	payoutExecutor   payments.PayoutExecutor
	methService      methodology.Service
	capService       methodology.CapEnforcementService
	sellerAuthorizer SellerAuthorizer
}

// sorobanRPCURL/sorobanNetworkPassphrase (#794) come from internal/config —
// the single source for both, resolved once at startup — rather than
// tokenization.NewClientFromEnv reading its own environment variables and
// applying its own testnet fallback.
func NewService(
	repo Repository,
	methService methodology.Service,
	capService methodology.CapEnforcementService,
	walletResolver payments.WalletResolver,
	sorobanRPCURL string,
	sorobanNetworkPassphrase string,
	horizonURL string,
	sellerAuthorizer SellerAuthorizer,
) (Service, error) {
	stellarClient, err := tokenization.NewClientFromEnv(sorobanRPCURL, sorobanNetworkPassphrase, horizonURL)
	if err != nil {
		return nil, err
	}
	payoutExecutor, err := payments.NewPayoutExecutorFromEnv(walletResolver, sorobanNetworkPassphrase, horizonURL)
	if err != nil {
		return nil, err
	}
	monitor := tokenization.NewMonitor()
	return &service{
		repo:             repo,
		validator:        calculation.NewValidator(),
		calcEngine:       calculation.NewEngine(),
		pricingEngine:    sales.NewPricingEngine(),
		workflow:         tokenization.NewWorkflow(stellarClient, monitor, methService),
		processor:        payments.NewMockProcessor(),
		distributor:      payments.NewDistributor(),
		payoutExecutor:   payoutExecutor,
		methService:      methService,
		capService:       capService,
		sellerAuthorizer: sellerAuthorizer,
	}, nil
}

func (s *service) CalculateCredits(ctx context.Context, projectID uuid.UUID, req CalculateCreditsRequest) (*CarbonCredit, error) {
	periodStart, err := time.Parse("2006-01-02", req.PeriodStart)
	if err != nil {
		return nil, fmt.Errorf("invalid period_start, expected YYYY-MM-DD")
	}
	periodEnd, err := time.Parse("2006-01-02", req.PeriodEnd)
	if err != nil {
		return nil, fmt.Errorf("invalid period_end, expected YYYY-MM-DD")
	}
	normalizedMethodology := calculation.NormalizeMethodology(req.MethodologyCode)
	if err := s.validator.Validate(calculation.ValidationInput{
		MethodologyCode: normalizedMethodology,
		PeriodStart:     periodStart,
		PeriodEnd:       periodEnd,
		AreaHectares:    req.AreaHectares,
		DataQuality:     req.DataQuality,
	}); err != nil {
		return nil, err
	}
	result := s.calcEngine.Calculate(calculation.Input{
		MethodologyCode: normalizedMethodology,
		AreaHectares:    req.AreaHectares,
		DataQuality:     req.DataQuality,
		MonitoringData:  req.MonitoringData,
	})

	credit := &CarbonCredit{
		ProjectID:              projectID,
		VintageYear:            req.VintageYear,
		CalculationPeriodStart: periodStart,
		CalculationPeriodEnd:   periodEnd,
		MethodologyCode:        normalizedMethodology,
		CalculatedTons:         result.CalculatedTons,
		BufferedTons:           result.BufferedTons,
		DataQualityScore:       req.DataQuality,
		Status:                 CreditStatusCalculated,
		CalculationInputs: datatypes.JSONMap{
			"monitoring_data": req.MonitoringData,
			"area_hectares":   req.AreaHectares,
			"data_quality":    req.DataQuality,
		},
		CalculationAuditTrail: datatypes.JSONMap(result.AuditTrail),
	}
	if err := s.repo.CreateCredit(ctx, credit); err != nil {
		return nil, err
	}
	return credit, nil
}

func (s *service) ListProjectCredits(ctx context.Context, projectID uuid.UUID) ([]CarbonCredit, error) {
	return s.repo.ListProjectCredits(ctx, projectID)
}

func (s *service) MintCredits(ctx context.Context, req MintCreditsRequest) (*CarbonCredit, error) {
	credit, err := s.repo.GetCredit(ctx, req.CreditID)
	if err != nil {
		return nil, err
	}
	if !isMintableStatus(credit.Status) {
		return nil, fmt.Errorf("credit status %s cannot be minted", credit.Status)
	}
	if req.BatchSize <= 0 {
		req.BatchSize = 1
	}
	credit.Status = CreditStatusMinting
	if err := s.repo.UpdateCredit(ctx, credit); err != nil {
		return nil, err
	}

	assetCode := fmt.Sprintf("CRB%04d", credit.VintageYear%10000)
	methodologyTokenID, err := s.methService.ValidateProjectMethodology(ctx, credit.ProjectID)
	if err != nil {
		credit.Status = CreditStatusVerified
		_ = s.repo.UpdateCredit(ctx, credit)
		return nil, err
	}

	mintRequest := tokenization.MintInput{
		ProjectID:   credit.ProjectID,
		AssetCode:   assetCode,
		AssetIssuer: req.IssuerAccount,
		Amount:      credit.BufferedTons,
		BatchSize:   req.BatchSize,
	}

	var outcome *tokenization.MintOutcome
	mintFn := func(mintCtx context.Context) error {
		result, mintErr := s.workflow.Mint(mintCtx, mintRequest)
		if mintErr != nil {
			return mintErr
		}
		outcome = result
		return nil
	}

	if s.capService != nil {
		_, err = s.capService.ValidateAndExecuteMint(ctx, methodology.MintValidationInput{
			MethodologyTokenID: methodologyTokenID,
			ProjectID:          credit.ProjectID,
			VintageYear:        &credit.VintageYear,
			RequestedAmount:    methodology.CreditsToCapUnits(credit.BufferedTons),
		}, mintFn)
	} else {
		err = mintFn(ctx)
	}
	if err != nil {
		credit.Status = CreditStatusVerified
		_ = s.repo.UpdateCredit(ctx, credit)
		return nil, err
	}

	tokenJSON, _ := json.Marshal(outcome.TokenIDs)
	now := time.Now().UTC()
	credit.MintTransactionHash = outcome.TransactionHash
	credit.StellarAssetCode = outcome.AssetCode
	credit.StellarAssetIssuer = outcome.AssetIssuer
	credit.MethodologyTokenID = outcome.MethodologyTokenID
	credit.TokenIDs = datatypes.JSON(tokenJSON)
	credit.IssuedTons = credit.BufferedTons
	credit.MintedAt = &now
	credit.Status = CreditStatusMinted
	if err := s.repo.UpdateCredit(ctx, credit); err != nil {
		return nil, err
	}
	return credit, nil
}

func (s *service) GetCreditTraceability(ctx context.Context, tokenID string) (*TraceabilityResponse, error) {
	credit, err := s.repo.GetCreditByTokenID(ctx, tokenID)
	if err != nil {
		return nil, fmt.Errorf("credit not found for token %s: %w", tokenID, err)
	}

	mintedAt := time.Time{}
	if credit.MintedAt != nil {
		mintedAt = *credit.MintedAt
	}

	return &TraceabilityResponse{
		TokenID:            tokenID,
		ProjectID:          credit.ProjectID,
		MethodologyCode:    credit.MethodologyCode,
		MethodologyTokenID: credit.MethodologyTokenID,
		VintageYear:        credit.VintageYear,
		MintTransaction:    credit.MintTransactionHash,
		MintedAt:           mintedAt,
	}, nil
}

func (s *service) ListCreditsByMethodology(ctx context.Context, projectID uuid.UUID, methodologyID int) ([]CarbonCredit, error) {
	return s.repo.ListCreditsByMethodology(ctx, projectID, methodologyID)
}

func (s *service) GetCreditStatus(ctx context.Context, creditID uuid.UUID) (*CreditStatusResponse, error) {
	credit, err := s.repo.GetCredit(ctx, creditID)
	if err != nil {
		return nil, err
	}
	return &CreditStatusResponse{
		CreditID:            credit.ID,
		Status:              credit.Status,
		MintTransactionHash: credit.MintTransactionHash,
		IssuedTons:          credit.IssuedTons,
		MintedAt:            credit.MintedAt,
		LastUpdatedAt:       credit.UpdatedAt,
	}, nil
}

func (s *service) CreateForwardSale(ctx context.Context, req CreateForwardSaleRequest) (*ForwardSaleAgreement, error) {
	deliveryDate, err := time.Parse("2006-01-02", req.DeliveryDate)
	if err != nil {
		return nil, fmt.Errorf("invalid delivery_date, expected YYYY-MM-DD")
	}
	contractHash := strings.TrimSpace(req.ContractHash)
	if err := validateContractHash(contractHash); err != nil {
		return nil, err
	}
	totalAmount := req.TonsCommitted * req.PricePerTon
	// Agreements are always created pending, unsigned and with no deposit
	// recorded — signatures and the deposit can only be set afterward via
	// SignForwardSale and a verified payment (#897).
	agreement := &ForwardSaleAgreement{
		ProjectID:       req.ProjectID,
		BuyerID:         req.BuyerID,
		VintageYear:     req.VintageYear,
		TonsCommitted:   req.TonsCommitted,
		PricePerTon:     req.PricePerTon,
		Currency:        normalizeCurrency(req.Currency),
		TotalAmount:     totalAmount,
		DeliveryDate:    deliveryDate,
		DepositPercent:  req.DepositPercent,
		PaymentSchedule: req.PaymentSchedule,
		ContractHash:    contractHash,
		Status:          ForwardSaleStatusPending,
	}
	if err := s.repo.CreateForwardSale(ctx, agreement); err != nil {
		return nil, err
	}
	return agreement, nil
}

// SignForwardSale records a signature for the authenticated caller, as the
// buyer if they are the agreement's buyer, or as the seller if they hold an
// owner/manager role on the agreement's project. Anyone else is rejected
// with ErrNotPartyToAgreement (#897).
func (s *service) SignForwardSale(ctx context.Context, agreementID, actorUserID uuid.UUID) (*ForwardSaleAgreement, error) {
	agreement, err := s.repo.GetForwardSale(ctx, agreementID)
	if err != nil {
		return nil, err
	}
	now := time.Now().UTC()
	switch agreement.BuyerID {
	case actorUserID:
		if agreement.SignedByBuyerAt == nil {
			agreement.SignedByBuyerAt = &now
		}
	default:
		authorized, err := s.sellerAuthorizer.IsAuthorizedSeller(ctx, agreement.ProjectID.String(), actorUserID.String())
		if err != nil {
			return nil, err
		}
		if !authorized {
			return nil, ErrNotPartyToAgreement
		}
		if agreement.SignedBySellerAt == nil {
			agreement.SignedBySellerAt = &now
		}
	}
	s.transitionForwardSaleStatus(agreement)
	if err := s.repo.UpdateForwardSale(ctx, agreement); err != nil {
		return nil, err
	}
	return agreement, nil
}

// transitionForwardSaleStatus is the single place an agreement moves from
// pending to active — both signatures plus a verified deposit, and only
// from pending, so an already active/completed/cancelled agreement never
// regresses (#897).
func (s *service) transitionForwardSaleStatus(agreement *ForwardSaleAgreement) {
	if agreement.Status != ForwardSaleStatusPending {
		return
	}
	if agreement.SignedByBuyerAt != nil && agreement.SignedBySellerAt != nil && agreement.DepositPaid {
		agreement.Status = ForwardSaleStatusActive
	}
}

// verifyAndMarkForwardSaleDeposit marks a forward sale's deposit paid only
// once the linked payment is completed and its amount/currency match the
// agreement's expected deposit (#897).
func (s *service) verifyAndMarkForwardSaleDeposit(ctx context.Context, payment *PaymentTransaction) error {
	if payment.ForwardSaleID == nil {
		return nil
	}
	agreement, err := s.repo.GetForwardSale(ctx, *payment.ForwardSaleID)
	if err != nil {
		return err
	}
	if agreement.DepositPaid || !isCompletedPaymentStatus(payment.Status) {
		return nil
	}
	expectedAmount := agreement.TotalAmount * agreement.DepositPercent / 100
	if !amountsMatch(payment.Amount, expectedAmount) || !strings.EqualFold(payment.Currency, agreement.Currency) {
		return fmt.Errorf("payment %s does not match the expected deposit amount/currency for forward sale %s", payment.ExternalID, agreement.ID)
	}
	agreement.DepositPaid = true
	agreement.DepositTransactionID = payment.ExternalID
	s.transitionForwardSaleStatus(agreement)
	return s.repo.UpdateForwardSale(ctx, agreement)
}

func (s *service) GetPriceQuote(ctx context.Context, methodologyCode, regionCode string, vintageYear int, dataQuality float64) (*PricingQuoteResponse, error) {
	normalizedMethodology := calculation.NormalizeMethodology(methodologyCode)
	model, err := s.repo.GetActivePricingModel(ctx, normalizedMethodology, strings.ToUpper(strings.TrimSpace(regionCode)), vintageYear)
	if err != nil {
		return nil, err
	}
	pricingModel := sales.PricingModel{
		BasePrice:         12.5,
		MarketMultiplier:  1.0,
		QualityMultiplier: map[string]float64{},
	}
	if model != nil {
		pricingModel.BasePrice = model.BasePrice
		pricingModel.MarketMultiplier = model.MarketMultiplier
		for k, v := range model.QualityMultiplier {
			floatVal, ok := v.(float64)
			if ok {
				pricingModel.QualityMultiplier[k] = floatVal
			}
		}
	}
	quote := s.pricingEngine.Quote(pricingModel, sales.QuoteInput{
		MethodologyCode: normalizedMethodology,
		RegionCode:      strings.ToUpper(strings.TrimSpace(regionCode)),
		VintageYear:     vintageYear,
		DataQuality:     dataQuality,
	})
	return &PricingQuoteResponse{
		MethodologyCode:  normalizedMethodology,
		RegionCode:       strings.ToUpper(strings.TrimSpace(regionCode)),
		VintageYear:      vintageYear,
		PricePerTon:      quote.PricePerTon,
		Currency:         "USD",
		MarketMultiplier: quote.MarketMultiplier,
		QualityFactor:    quote.QualityFactor,
	}, nil
}

func (s *service) InitiatePayment(ctx context.Context, req InitiatePaymentRequest) (*PaymentTransaction, error) {
	resp, err := s.processor.Initiate(ctx, payments.InitiationRequest{
		Amount:          req.Amount,
		Currency:        req.Currency,
		PaymentMethod:   req.PaymentMethod,
		PaymentProvider: req.PaymentProvider,
	})
	if err != nil {
		return nil, err
	}
	payment := &PaymentTransaction{
		ExternalID:      resp.ExternalID,
		UserID:          req.UserID,
		ProjectID:       req.ProjectID,
		ForwardSaleID:   req.ForwardSaleID,
		Amount:          req.Amount,
		Currency:        req.Currency,
		PaymentMethod:   req.PaymentMethod,
		PaymentProvider: req.PaymentProvider,
		Status:          resp.Status,
		ProviderStatus:  datatypes.JSONMap(resp.Raw),
		Metadata:        req.Metadata,
	}
	if payments.IsStellarProvider(req.PaymentProvider) {
		payment.StellarAssetCode = payments.NormalizeAssetCode(req.Currency)
	}
	if err := s.repo.CreatePaymentTransaction(ctx, payment); err != nil {
		return nil, err
	}
	return payment, nil
}

func (s *service) DistributeRevenue(ctx context.Context, req DistributeRevenueRequest) (*RevenueDistribution, error) {
	beneficiaries := make([]payments.Beneficiary, 0, len(req.Beneficiaries))
	for _, b := range req.Beneficiaries {
		beneficiaries = append(beneficiaries, payments.Beneficiary{
			UserID:      b.UserID,
			Percent:     b.Percent,
			TaxWithheld: b.TaxWithheld,
		})
	}
	computed, err := s.distributor.Compute(payments.DistributionInput{
		TotalReceived:      req.TotalReceived,
		PlatformFeePercent: req.PlatformFeePercent,
		Beneficiaries:      beneficiaries,
	})
	if err != nil {
		return nil, err
	}

	// Execute real Stellar payouts when this distribution is routed over
	// Stellar; otherwise leave it Pending for manual/external processing
	// rather than falsely claiming completion (#569 — previously this
	// hardcoded "completed" with no payment ever submitted).
	if assetCode, ok := payments.ResolveTrustlineAssetCode(req.PaymentProvider, req.Currency); ok {
		if err := s.payoutExecutor.Execute(ctx, req.CreditSaleID.String(), assetCode, computed); err != nil {
			return nil, fmt.Errorf("execute stellar payout: %w", err)
		}
	}

	payout, err := buildRevenueDistribution(req, computed)
	if err != nil {
		return nil, err
	}
	if err := s.repo.CreateRevenueDistribution(ctx, payout); err != nil {
		return nil, err
	}
	return payout, nil
}

// RetryDistributionPayout re-attempts Stellar payout execution for an
// existing distribution. Beneficiaries already marked
// payments.BeneficiaryPayoutSucceeded in the persisted record are skipped,
// so retrying can never double-pay (#569) — only beneficiaries left pending
// or previously failed (e.g. a missing trustline that has since been
// established) are attempted again.
func (s *service) RetryDistributionPayout(ctx context.Context, payoutID uuid.UUID) (*RevenueDistribution, error) {
	payout, err := s.repo.GetRevenueDistribution(ctx, payoutID)
	if err != nil {
		return nil, err
	}

	assetCode, ok := payments.ResolveTrustlineAssetCode(payout.PaymentProvider, payout.Currency)
	if !ok {
		return nil, fmt.Errorf("distribution %s is not routed over Stellar", payoutID)
	}

	var beneficiaries []payments.BeneficiaryAmount
	if err := json.Unmarshal(payout.Beneficiaries, &beneficiaries); err != nil {
		return nil, fmt.Errorf("decode stored beneficiaries: %w", err)
	}

	output := &payments.DistributionOutput{
		PlatformFeeAmount: payout.PlatformFeeAmount,
		NetAmount:         payout.NetAmount,
		Beneficiaries:     beneficiaries,
	}

	if err := s.payoutExecutor.Execute(ctx, payoutID.String(), assetCode, output); err != nil {
		return nil, fmt.Errorf("execute stellar payout: %w", err)
	}

	serialized, err := json.Marshal(output.Beneficiaries)
	if err != nil {
		return nil, err
	}
	payout.Beneficiaries = datatypes.JSON(serialized)
	payout.PaymentStatus = string(output.Status)
	if output.Status == payments.DistributionStatusCompleted || output.Status == payments.DistributionStatusPartial {
		now := time.Now().UTC()
		payout.PaymentProcessedAt = &now
	}

	if err := s.repo.UpdateRevenueDistribution(ctx, payout); err != nil {
		return nil, err
	}
	return payout, nil
}

// buildRevenueDistribution serializes a freshly computed distribution into
// the persistence model, after payout execution (if any) has updated
// computed.Status and each beneficiary's execution fields in place.
func buildRevenueDistribution(req DistributeRevenueRequest, computed *payments.DistributionOutput) (*RevenueDistribution, error) {
	serializedBeneficiaries, err := json.Marshal(computed.Beneficiaries)
	if err != nil {
		return nil, err
	}

	status := computed.Status
	if status == "" {
		status = payments.DistributionStatusPending
	}

	payout := &RevenueDistribution{
		CreditSaleID:       req.CreditSaleID,
		DistributionType:   req.DistributionType,
		TotalReceived:      req.TotalReceived,
		Currency:           req.Currency,
		PaymentProvider:    req.PaymentProvider,
		PlatformFeePercent: req.PlatformFeePercent,
		PlatformFeeAmount:  computed.PlatformFeeAmount,
		NetAmount:          computed.NetAmount,
		Beneficiaries:      datatypes.JSON(serializedBeneficiaries),
		PaymentBatchID:     req.PaymentBatchID,
		PaymentStatus:      string(status),
	}
	if status == payments.DistributionStatusCompleted || status == payments.DistributionStatusPartial {
		now := time.Now().UTC()
		payout.PaymentProcessedAt = &now
	}
	return payout, nil
}

func (s *service) GetPayoutStatus(ctx context.Context, payoutID uuid.UUID) (*RevenueDistribution, error) {
	return s.repo.GetRevenueDistribution(ctx, payoutID)
}

func (s *service) HandleStellarWebhook(ctx context.Context, req StellarWebhookRequest) error {
	status := strings.ToLower(strings.TrimSpace(req.Status))
	if req.CreditID == "" {
		return nil
	}
	creditID, err := uuid.Parse(req.CreditID)
	if err != nil {
		return fmt.Errorf("invalid credit_id in webhook")
	}
	credit, err := s.repo.GetCredit(ctx, creditID)
	if err != nil {
		return err
	}
	credit.MintTransactionHash = req.TransactionHash
	switch status {
	case "confirmed", "success", "minted":
		now := time.Now().UTC()
		credit.Status = CreditStatusMinted
		if credit.IssuedTons == 0 {
			credit.IssuedTons = credit.BufferedTons
		}
		credit.MintedAt = &now
	case "failed", "error":
		credit.Status = CreditStatusVerified
	}
	return s.repo.UpdateCredit(ctx, credit)
}

func (s *service) BuildTrustlineTransaction(ctx context.Context, req TrustlineSetupRequest) (*TrustlineSetupResponse, error) {
	assetCode := strings.TrimSpace(req.AssetCode)
	resolvedCode, ok := payments.ResolveTrustlineAssetCode(req.PaymentProvider, req.Currency)
	if !ok {
		return nil, fmt.Errorf("trustline setup is only available for the stellar payment provider")
	}
	if assetCode == "" {
		assetCode = resolvedCode
	}

	resp, err := s.workflow.BuildTrustlineTransaction(ctx, tokenization.TrustlineRequest{
		BuyerAddress: req.BuyerPublicKey,
		AssetCode:    assetCode,
		AssetIssuer:  req.AssetIssuer,
		Limit:        req.Limit,
	})
	if err != nil {
		return nil, err
	}

	return &TrustlineSetupResponse{
		TransactionXDR: resp.TransactionXDR,
		AssetCode:      resp.AssetCode,
		AssetIssuer:    resp.AssetIssuer,
		Limit:          resp.Limit,
	}, nil
}

func (s *service) HandlePaymentWebhook(ctx context.Context, req PaymentWebhookRequest) error {
	payment, err := s.repo.FindPaymentByExternalID(ctx, req.ExternalID)
	if err != nil {
		return err
	}
	payment.Status = strings.ToLower(strings.TrimSpace(req.Status))
	if payment.ProviderStatus == nil {
		payment.ProviderStatus = datatypes.JSONMap{}
	}
	payment.ProviderStatus["provider"] = req.Provider
	payment.ProviderStatus["webhook_status"] = req.Status
	payment.ProviderStatus["updated_at"] = time.Now().UTC().Format(time.RFC3339)
	if strings.TrimSpace(req.Reason) != "" {
		payment.FailureReason = req.Reason
	}
	if err := s.repo.UpdatePaymentTransaction(ctx, payment); err != nil {
		return err
	}
	return s.verifyAndMarkForwardSaleDeposit(ctx, payment)
}
