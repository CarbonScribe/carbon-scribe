package tokenization

import (
	"context"
	"crypto/sha256"
	"fmt"
	"math"
	"net/http"
	"os"
	"strconv"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/stellar/go/clients/horizonclient"
	rpcclient "github.com/stellar/go/clients/rpcclient"
	"github.com/stellar/go/keypair"
	protocol "github.com/stellar/go/protocols/rpc"
	"github.com/stellar/go/strkey"
	"github.com/stellar/go/txnbuild"
	"github.com/stellar/go/xdr"
)

const (
	// DefaultCarbonAssetContractID is the fallback Soroban contract ID for carbon assets.
	DefaultCarbonAssetContractID = "CAW7LUESK5RWH75W7IL64HYREFM5CPSFASBVVPVO2XOBC6AKHW4WJ6TM"
	// DefaultPollAttempts is the default number of attempts to poll for transaction confirmation.
	DefaultPollAttempts = 15

	// DefaultPollInterval is the duration between transaction status polling attempts.
	DefaultPollInterval = 2 * time.Second

	// MintTransactionTimeoutSeconds is the timeout in seconds for mint transactions.
	MintTransactionTimeoutSeconds = 300
)

type MintRequest struct {
	AssetCode     string
	AssetIssuer   string
	Amount        float64
	BatchSize     int
	MethodologyID int // Token ID from Methodology Library
	ProjectID     uuid.UUID
	VintageYear   int
}

type MintResponse struct {
	TransactionHash string
	TokenIDs        []string
	AssetCode       string
	AssetIssuer     string
}

type Client interface {
	Mint(ctx context.Context, req MintRequest) (*MintResponse, error)

	// BuildTrustlineTransaction returns an unsigned ChangeTrust transaction
	// for the buyer's wallet to sign, establishing a trustline for the
	// given asset. It also verifies the buyer's account exists and is
	// funded before returning the transaction for signing.
	BuildTrustlineTransaction(ctx context.Context, req TrustlineRequest) (*TrustlineResponse, error)

	// HasTrustline reports whether accountAddress currently holds a
	// trustline for the asset identified by assetCode/assetIssuer.
	HasTrustline(ctx context.Context, accountAddress, assetCode, assetIssuer string) (bool, error)

	// AuthorizeTrustlineIfRequired issues the issuer-side authorization
	// (SetTrustLineFlags) for assetCode when it is configured as requiring
	// issuer authorization; it is a no-op otherwise.
	AuthorizeTrustlineIfRequired(ctx context.Context, buyerAddress, assetCode string) error
}

type RealStellarClient struct {
	contractID        string
	rpcURL            string
	rpc               *rpcclient.Client
	horizon           horizonclient.ClientInterface
	networkPassphrase string
	authority         *keypair.Full
	pollInterval      time.Duration
	pollAttempts      int
}

type MockStellarClient struct{}

// NewClientFromEnv constructs the Stellar client using values resolved by
// internal/config at startup.
func NewClientFromEnv(rpcURL, networkPassphrase, horizonURL string) (Client, error) {
	rpcURL = strings.TrimSpace(rpcURL)
	networkPassphrase = strings.TrimSpace(networkPassphrase)
	horizonURL = strings.TrimSpace(horizonURL)
	if rpcURL == "" {
		return nil, fmt.Errorf("SOROBAN_RPC_URL must be set")
	}
	if networkPassphrase == "" {
		return nil, fmt.Errorf("STELLAR_NETWORK_PASSPHRASE must be set")
	}
	if horizonURL == "" {
		return nil, fmt.Errorf("STELLAR_HORIZON_URL must be set")
	}
	if strings.EqualFold(strings.TrimSpace(os.Getenv("CARBON_ASSET_USE_MOCK")), "true") {
		return &MockStellarClient{}, nil
	}
	client, err := newRealClientFromEnv(rpcURL, networkPassphrase, horizonURL)
	if err != nil {
		return &MockStellarClient{}, nil
	}
	return client, nil
}

func newRealClientFromEnv(rpcURL, networkPassphrase, horizonURL string) (*RealStellarClient, error) {
	rpcURL = strings.TrimSpace(rpcURL)
	networkPassphrase = strings.TrimSpace(networkPassphrase)
	horizonURL = strings.TrimSpace(horizonURL)
	if rpcURL == "" {
		return nil, fmt.Errorf("SOROBAN_RPC_URL must be set")
	}
	if networkPassphrase == "" {
		return nil, fmt.Errorf("STELLAR_NETWORK_PASSPHRASE must be set")
	}
	if horizonURL == "" {
		return nil, fmt.Errorf("STELLAR_HORIZON_URL must be set")
	}
	seed := strings.TrimSpace(os.Getenv("CARBON_ASSET_AUTHORITY_SECRET_KEY"))
	if seed == "" {
		seed = strings.TrimSpace(os.Getenv("STELLAR_SECRET_KEY"))
	}
	if seed == "" {
		return nil, fmt.Errorf("missing CARBON_ASSET_AUTHORITY_SECRET_KEY or STELLAR_SECRET_KEY")
	}
	authority, err := keypair.ParseFull(seed)
	if err != nil {
		return nil, fmt.Errorf("parse authority key: %w", err)
	}

	contractID := strings.TrimSpace(os.Getenv("CARBON_ASSET_CONTRACT_ID"))
	if contractID == "" {
		contractID = DefaultCarbonAssetContractID
	}

	pollAttempts := DefaultPollAttempts
	if raw := strings.TrimSpace(os.Getenv("CARBON_ASSET_POLL_ATTEMPTS")); raw != "" {
		if parsed, parseErr := strconv.Atoi(raw); parseErr == nil && parsed > 0 {
			pollAttempts = parsed
		}
	}

	loadTrustlineLimitsFromEnv()
	loadAuthRequiredAssetsFromEnv()

	return &RealStellarClient{
		contractID:        contractID,
		rpcURL:            rpcURL,
		rpc:               rpcclient.NewClient(rpcURL, http.DefaultClient),
		horizon:           &horizonclient.Client{HorizonURL: horizonURL, HTTP: http.DefaultClient},
		networkPassphrase: networkPassphrase,
		authority:         authority,
		pollInterval:      DefaultPollInterval,
		pollAttempts:      pollAttempts,
	}, nil
}

// loadTrustlineLimitsFromEnv populates DefaultTrustlineLimits from
// CARBON_ASSET_TRUSTLINE_LIMITS, a comma-separated list of CODE:LIMIT pairs,
// e.g. "USDC:1000000,CRB2025:1000000000".
func loadTrustlineLimitsFromEnv() {
	raw := strings.TrimSpace(os.Getenv("CARBON_ASSET_TRUSTLINE_LIMITS"))
	if raw == "" {
		return
	}
	for pair := range strings.SplitSeq(raw, ",") {
		parts := strings.SplitN(strings.TrimSpace(pair), ":", 2)
		if len(parts) != 2 {
			continue
		}
		code := strings.ToUpper(strings.TrimSpace(parts[0]))
		limit := strings.TrimSpace(parts[1])
		if code == "" || limit == "" {
			continue
		}
		DefaultTrustlineLimits[code] = limit
	}
}

// loadAuthRequiredAssetsFromEnv populates AssetsRequiringAuthorization from
// CARBON_ASSET_AUTH_REQUIRED_CODES, a comma-separated list of asset codes
// whose issuer has set AUTH_REQUIRED_FLAG.
func loadAuthRequiredAssetsFromEnv() {
	raw := strings.TrimSpace(os.Getenv("CARBON_ASSET_AUTH_REQUIRED_CODES"))
	if raw == "" {
		return
	}
	for code := range strings.SplitSeq(raw, ",") {
		trimmed := strings.ToUpper(strings.TrimSpace(code))
		if trimmed != "" {
			AssetsRequiringAuthorization[trimmed] = true
		}
	}
}

func NewMockStellarClient() Client {
	return &MockStellarClient{}
}

func (c *MockStellarClient) Mint(ctx context.Context, req MintRequest) (*MintResponse, error) {
	if req.Amount <= 0 {
		return nil, fmt.Errorf("amount must be greater than zero")
	}
	if req.MethodologyID <= 0 {
		return nil, fmt.Errorf("invalid methodology token ID")
	}
	if req.BatchSize <= 0 {
		req.BatchSize = 1
	}
	assetCode := strings.TrimSpace(req.AssetCode)
	if assetCode == "" {
		assetCode = "CARBON"
	}
	issuer := strings.TrimSpace(req.AssetIssuer)
	if issuer == "" {
		issuer = "GMOCKCARBONSCRIBEISSUERACCOUNT000000000000000000000000"
	}
	tokenCount := int(req.Amount)
	if tokenCount < 1 {
		tokenCount = 1
	}
	tokenIDs := make([]string, 0, tokenCount)
	for i := 0; i < tokenCount; i++ {
		tokenIDs = append(tokenIDs, fmt.Sprintf("tok-%s", uuid.NewString()))
	}
	return &MintResponse{
		TransactionHash: strings.ReplaceAll(uuid.NewString(), "-", ""),
		TokenIDs:        tokenIDs,
		AssetCode:       assetCode,
		AssetIssuer:     issuer,
	}, nil
}

func (c *RealStellarClient) Mint(ctx context.Context, req MintRequest) (*MintResponse, error) {
	if req.Amount <= 0 {
		return nil, fmt.Errorf("amount must be greater than zero")
	}
	if req.MethodologyID <= 0 {
		return nil, fmt.Errorf("invalid methodology token ID")
	}

	account, err := c.rpc.LoadAccount(ctx, c.authority.Address())
	if err != nil {
		return nil, fmt.Errorf("load authority account: %w", err)
	}

	callerVal, err := scAddressVal(c.authority.Address())
	if err != nil {
		return nil, err
	}
	owner := strings.TrimSpace(req.AssetIssuer)
	if owner == "" {
		owner = c.authority.Address()
	}
	ownerVal, err := scAddressVal(owner)
	if err != nil {
		return nil, err
	}

	// Re-verify the recipient's trustline immediately before minting, not
	// just at onboarding time: a trustline can be removed by the account
	// holder at any point, and minting to an account without one would
	// otherwise fail on-chain with no actionable error.
	if err := c.ensureRecipientTrustline(ctx, owner, strings.TrimSpace(req.AssetCode)); err != nil {
		return nil, err
	}

	metaVal, err := buildMetadataVal(req)
	if err != nil {
		return nil, err
	}

	op := txnbuild.InvokeHostFunction{
		HostFunction: xdr.HostFunction{
			Type: xdr.HostFunctionTypeHostFunctionTypeInvokeContract,
			InvokeContract: &xdr.InvokeContractArgs{
				ContractAddress: c.contractScAddress(),
				FunctionName:    xdr.ScSymbol("mint"),
				Args:            []xdr.ScVal{callerVal, ownerVal, metaVal},
			},
		},
		SourceAccount: c.authority.Address(),
	}

	tx, err := txnbuild.NewTransaction(txnbuild.TransactionParams{
		SourceAccount:        account,
		IncrementSequenceNum: true,
		Operations:           []txnbuild.Operation{&op},
		BaseFee:              txnbuild.MinBaseFee,
		Preconditions:        txnbuild.Preconditions{TimeBounds: txnbuild.NewTimeout(MintTransactionTimeoutSeconds)},
	})
	if err != nil {
		return nil, fmt.Errorf("build simulation transaction: %w", err)
	}

	encodedTx, err := tx.Base64()
	if err != nil {
		return nil, fmt.Errorf("encode simulation transaction: %w", err)
	}

	simResp, err := c.rpc.SimulateTransaction(ctx, protocol.SimulateTransactionRequest{Transaction: encodedTx, Format: protocol.FormatBase64, AuthMode: protocol.AuthModeRecord})
	if err != nil {
		return nil, fmt.Errorf("simulate mint transaction: %w", err)
	}
	if simResp.Error != "" {
		return nil, fmt.Errorf("mint simulation failed: %s", simResp.Error)
	}
	if simResp.RestorePreamble != nil {
		return nil, fmt.Errorf("mint simulation indicates restore preamble is required")
	}
	if len(simResp.Results) == 0 {
		return nil, fmt.Errorf("mint simulation returned no results")
	}

	if simResp.Results[0].AuthXDR != nil {
		authEntries, decodeErr := decodeAuthEntries(*simResp.Results[0].AuthXDR)
		if decodeErr != nil {
			return nil, decodeErr
		}
		op.Auth = authEntries
	}

	var txData xdr.SorobanTransactionData
	if err := xdr.SafeUnmarshalBase64(simResp.TransactionDataXDR, &txData); err != nil {
		return nil, fmt.Errorf("decode soroban transaction data: %w", err)
	}
	op.Ext = xdr.TransactionExt{V: 1, SorobanData: &txData}

	txToSend, err := txnbuild.NewTransaction(txnbuild.TransactionParams{
		SourceAccount:        account,
		IncrementSequenceNum: true,
		Operations:           []txnbuild.Operation{&op},
		BaseFee:              txnbuild.MinBaseFee + simResp.MinResourceFee,
		Preconditions:        txnbuild.Preconditions{TimeBounds: txnbuild.NewTimeout(MintTransactionTimeoutSeconds)},
	})
	if err != nil {
		return nil, fmt.Errorf("build submit transaction: %w", err)
	}

	signedTx, err := txToSend.Sign(c.networkPassphrase, c.authority)
	if err != nil {
		return nil, fmt.Errorf("sign transaction: %w", err)
	}
	envelope, err := signedTx.Base64()
	if err != nil {
		return nil, fmt.Errorf("encode signed transaction: %w", err)
	}

	sendResp, err := c.rpc.SendTransaction(ctx, protocol.SendTransactionRequest{Transaction: envelope, Format: protocol.FormatBase64})
	if err != nil {
		return nil, fmt.Errorf("submit mint transaction: %w", err)
	}
	if sendResp.ErrorResultXDR != "" {
		return nil, fmt.Errorf("mint submission failed with status %s", sendResp.Status)
	}

	txResp, err := c.waitForTransaction(ctx, sendResp.Hash)
	if err != nil {
		return nil, err
	}

	tokenID, err := extractMintTokenIDFromMeta(txResp.ResultMetaXDR)
	if err != nil {
		return nil, err
	}
	tokenIDs := []string{fmt.Sprintf("tok-%d", tokenID)}
	return &MintResponse{
		TransactionHash: txResp.TransactionHash,
		TokenIDs:        tokenIDs,
		AssetCode:       strings.TrimSpace(req.AssetCode),
		AssetIssuer:     owner,
	}, nil
}

func (c *RealStellarClient) waitForTransaction(ctx context.Context, hash string) (protocol.GetTransactionResponse, error) {
	for attempt := 0; attempt < c.pollAttempts; attempt++ {
		response, err := c.rpc.GetTransaction(ctx, protocol.GetTransactionRequest{Hash: hash, Format: protocol.FormatBase64})
		if err != nil {
			return protocol.GetTransactionResponse{}, fmt.Errorf("poll mint transaction %s: %w", hash, err)
		}
		switch response.Status {
		case protocol.TransactionStatusSuccess:
			return response, nil
		case protocol.TransactionStatusFailed:
			return protocol.GetTransactionResponse{}, fmt.Errorf("mint transaction %s failed on-chain", hash)
		case protocol.TransactionStatusNotFound:
		default:
			if strings.EqualFold(response.Status, "SUCCESS") {
				return response, nil
			}
		}

		select {
		case <-ctx.Done():
			return protocol.GetTransactionResponse{}, ctx.Err()
		case <-time.After(c.pollInterval):
		}
	}
	return protocol.GetTransactionResponse{}, fmt.Errorf("mint transaction %s was not confirmed before timeout", hash)
}

func (c *RealStellarClient) contractScAddress() xdr.ScAddress {
	decoded, _ := strkey.Decode(strkey.VersionByteContract, c.contractID)
	var id xdr.ContractId
	copy(id[:], decoded)
	return xdr.ScAddress{Type: xdr.ScAddressTypeScAddressTypeContract, ContractId: &id}
}

func decodeAuthEntries(encoded []string) ([]xdr.SorobanAuthorizationEntry, error) {
	entries := make([]xdr.SorobanAuthorizationEntry, 0, len(encoded))
	for _, item := range encoded {
		var entry xdr.SorobanAuthorizationEntry
		if err := xdr.SafeUnmarshalBase64(item, &entry); err != nil {
			return nil, fmt.Errorf("decode soroban auth entry: %w", err)
		}
		entries = append(entries, entry)
	}
	return entries, nil
}

func scAddressVal(address string) (xdr.ScVal, error) {
	accountID, err := xdr.AddressToAccountId(address)
	if err == nil {
		return xdr.NewScVal(xdr.ScValTypeScvAddress, xdr.ScAddress{Type: xdr.ScAddressTypeScAddressTypeAccount, AccountId: &accountID})
	}
	return xdr.ScVal{}, fmt.Errorf("invalid stellar address %q", address)
}

func buildMetadataVal(req MintRequest) (xdr.ScVal, error) {
	vintage := req.VintageYear
	if vintage <= 0 {
		vintage = time.Now().UTC().Year()
	}
	geoHash := sha256.Sum256([]byte(req.ProjectID.String()))
	entries := xdr.ScMap{
		{Key: symbolVal("project_id"), Val: stringVal(req.ProjectID.String())},
		{Key: symbolVal("vintage_year"), Val: u64Val(uint64(vintage))},
		{Key: symbolVal("methodology_id"), Val: u32Val(uint32(req.MethodologyID))},
		{Key: symbolVal("geo_hash"), Val: bytes32Val(geoHash)},
		{Key: symbolVal("amount"), Val: u64Val(uint64(math.Ceil(req.Amount)))},
	}
	return xdr.NewScVal(xdr.ScValTypeScvMap, &entries)
}

func extractMintTokenIDFromMeta(resultMetaXDR string) (int, error) {
	var meta xdr.TransactionMeta
	if err := xdr.SafeUnmarshalBase64(resultMetaXDR, &meta); err != nil {
		return 0, fmt.Errorf("decode transaction meta: %w", err)
	}
	events, err := meta.GetContractEventsForOperation(0)
	if err != nil {
		return 0, fmt.Errorf("read contract events: %w", err)
	}
	for _, event := range events {
		if event.Type != xdr.ContractEventTypeContract {
			continue
		}
		body, ok := event.Body.GetV0()
		if !ok || len(body.Topics) < 2 {
			continue
		}
		if body.Topics[0].Type != xdr.ScValTypeScvSymbol || string(body.Topics[0].MustSym()) != "mint" {
			continue
		}
		if body.Topics[1].Type != xdr.ScValTypeScvU32 {
			continue
		}
		return int(body.Topics[1].MustU32()), nil
	}

	return 0, fmt.Errorf("mint event token id not found in transaction events")
}

func symbolVal(s string) xdr.ScVal {
	scVal, _ := xdr.NewScVal(xdr.ScValTypeScvSymbol, xdr.ScSymbol(s))
	return scVal
}

func stringVal(s string) xdr.ScVal {
	scVal, _ := xdr.NewScVal(xdr.ScValTypeScvString, xdr.ScString(s))
	return scVal
}

func u64Val(u uint64) xdr.ScVal {
	scVal, _ := xdr.NewScVal(xdr.ScValTypeScvU64, xdr.Uint64(u))
	return scVal
}

func u32Val(u uint32) xdr.ScVal {
	scVal, _ := xdr.NewScVal(xdr.ScValTypeScvU32, xdr.Uint32(u))
	return scVal
}

func bytes32Val(b [32]byte) xdr.ScVal {
	scVal, _ := xdr.NewScVal(xdr.ScValTypeScvBytes, xdr.ScBytes(b[:]))
	return scVal
}
