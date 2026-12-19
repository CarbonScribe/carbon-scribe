package methodology

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"strconv"
	"strings"
	"sync"
	"time"

	rpcclient "github.com/stellar/go/clients/rpcclient"
	"github.com/stellar/go/keypair"
	protocol "github.com/stellar/go/protocols/rpc"
	"github.com/stellar/go/strkey"
	"github.com/stellar/go/txnbuild"
	"github.com/stellar/go/xdr"
)

const (

	// DefaultMethodologyMockStartToken is the default starting token ID for mock methodology minting.
	DefaultMethodologyMockStartToken = 1000

	// DefaultPollAttempts is the default number of attempts to poll for transaction confirmation.
	DefaultPollAttempts = 15

	// DefaultPollInterval is the duration between transaction status polling attempts.
	DefaultPollInterval = 2 * time.Second

	// MintTransactionTimeoutSeconds is the timeout in seconds for methodology transactions.
	MintTransactionTimeoutSeconds = 300
)

// MethodologyContractClient abstracts calls into Methodology Library contract methods.
type MethodologyContractClient interface {
	MintMethodology(ctx context.Context, owner string, meta MethodologyMeta) (tokenID int, txHash string, err error)
	IsValidMethodology(ctx context.Context, tokenID int) (bool, error)
	ContractID() string
}

type MethodologyClient interface {
	MethodologyContractClient
	GetMethodologyMeta(ctx context.Context, tokenID int) (*MethodologyMeta, error)
	GetSupplyCapConfiguration(ctx context.Context, tokenID int) (*CapConfigEnvelope, error)
}

type MethodologyMetadata struct {
	IPFSCID          string
	IssuingAuthority string
	Registry         string
}

type realContractClient struct {
	contractID        string
	rpcURL            string
	networkPassphrase string
	authority         *keypair.Full
	sourceAddress     string
	rpc               *rpcclient.Client
	httpClient        *http.Client
	ipfsGateway       string
	pollInterval      time.Duration
	pollAttempts      int
}

type mockContractClient struct {
	contractID       string
	mu               sync.Mutex
	nextToken        int
	minted           map[int]MethodologyMeta
	defaultMaxSupply int64
}

func NewContractClientFromEnv(rpcURL, networkPassphrase string) (MethodologyClient, error) {
	rpcURL = strings.TrimSpace(rpcURL)
	networkPassphrase = strings.TrimSpace(networkPassphrase)
	if rpcURL == "" {
		return nil, fmt.Errorf("SOROBAN_RPC_URL must be set")
	}
	if networkPassphrase == "" {
		return nil, fmt.Errorf("STELLAR_NETWORK_PASSPHRASE must be set")
	}

	contractID := strings.TrimSpace(os.Getenv("METHODOLOGY_LIBRARY_CONTRACT_ID"))
	if contractID == "" {
		contractID = DefaultMethodologyContractID
	}

	if strings.EqualFold(strings.TrimSpace(os.Getenv("METHODOLOGY_USE_MOCK")), "true") {
		return newMockContractClient(contractID), nil
	}
	if client, err := newRealContractClientFromEnv(contractID, rpcURL, networkPassphrase); err == nil {
		return client, nil
	}
	return newMockContractClient(contractID), nil
}

func newMockContractClient(contractID string) *mockContractClient {
	startToken := DefaultMethodologyMockStartToken
	if raw := os.Getenv("METHODOLOGY_MOCK_START_TOKEN"); raw != "" {
		if parsed, err := strconv.Atoi(raw); err == nil && parsed > 0 {
			startToken = parsed
		}
	}

	maxSupply := int64(1_000_000)
	if raw := strings.TrimSpace(os.Getenv("METHODOLOGY_DEFAULT_MAX_SUPPLY")); raw != "" {
		if parsed, err := strconv.ParseInt(raw, 10, 64); err == nil && parsed > 0 {
			maxSupply = parsed
		}
	}
	return &mockContractClient{
		contractID:       contractID,
		nextToken:        startToken,
		minted:           make(map[int]MethodologyMeta),
		defaultMaxSupply: maxSupply,
	}
}

func newRealContractClientFromEnv(contractID, rpcURL, networkPassphrase string) (*realContractClient, error) {
	if strings.EqualFold(strings.TrimSpace(os.Getenv("METHODOLOGY_USE_MOCK")), "true") {
		return nil, fmt.Errorf("mock methodology client explicitly enabled")
	}

	seed := strings.TrimSpace(os.Getenv("METHODOLOGY_AUTHORITY_SECRET_KEY"))
	if seed == "" {
		seed = strings.TrimSpace(os.Getenv("STELLAR_SECRET_KEY"))
	}
	if seed == "" {
		return nil, fmt.Errorf("missing methodology authority secret key")
	}

	authority, err := keypair.ParseFull(seed)
	if err != nil {
		return nil, fmt.Errorf("parse methodology authority secret key: %w", err)
	}

	sourceAddress := strings.TrimSpace(os.Getenv("METHODOLOGY_QUERY_ADDRESS"))
	if sourceAddress == "" {
		sourceAddress = authority.Address()
	}

	ipfsGateway := strings.TrimSpace(os.Getenv("IPFS_GATEWAY_URL"))
	if ipfsGateway == "" {
		ipfsGateway = "https://ipfs.io/ipfs/"
	}
	if !strings.HasSuffix(ipfsGateway, "/") {
		ipfsGateway += "/"
	}

	return &realContractClient{
		contractID:        contractID,
		rpcURL:            rpcURL,
		networkPassphrase: networkPassphrase,
		authority:         authority,
		sourceAddress:     sourceAddress,
		rpc:               rpcclient.NewClient(rpcURL, http.DefaultClient),
		httpClient:        &http.Client{Timeout: 8 * time.Second},
		ipfsGateway:       ipfsGateway,
		pollInterval:      DefaultPollInterval,
		pollAttempts:      DefaultPollAttempts,
	}, nil
}

func (c *realContractClient) ContractID() string {
	return c.contractID
}

func (c *realContractClient) MintMethodology(ctx context.Context, owner string, meta MethodologyMeta) (int, string, error) {
	if owner == "" {
		return 0, "", fmt.Errorf("owner address is required")
	}
	if meta.Name == "" || meta.Registry == "" || meta.IssuingAuthority == "" {
		return 0, "", fmt.Errorf("name, registry, and issuing_authority are required")
	}
	if meta.IssuingAuthority != c.authority.Address() {
		return 0, "", fmt.Errorf("issuing_authority must match configured methodology authority address")
	}

	authVal, err := scAddressVal(c.authority.Address())
	if err != nil {
		return 0, "", err
	}
	ownerVal, err := scAddressVal(owner)
	if err != nil {
		return 0, "", err
	}
	metaVal, err := buildMethodologyMetaVal(meta)
	if err != nil {
		return 0, "", err
	}

	txResp, err := c.submitContractTransaction(ctx, "mint_methodology", []xdr.ScVal{authVal, ownerVal, metaVal}, true)
	if err != nil {
		return 0, "", err
	}

	tokenID, err := extractMintTokenIDFromMeta(txResp.ResultMetaXDR)
	if err != nil {
		return 0, txResp.TransactionHash, err
	}
	return tokenID, txResp.TransactionHash, nil
}

func (c *realContractClient) IsValidMethodology(ctx context.Context, tokenID int) (bool, error) {
	if tokenID <= 0 {
		return false, nil
	}

	result, _, err := c.simulateContractCall(ctx, "is_valid_methodology", []xdr.ScVal{u32Val(uint32(tokenID))}, false)
	if err != nil {
		return false, err
	}
	if result.ReturnValueXDR == nil {
		return false, fmt.Errorf("is_valid_methodology simulation did not return a value")
	}

	var returnVal xdr.ScVal
	if err := xdr.SafeUnmarshalBase64(*result.ReturnValueXDR, &returnVal); err != nil {
		return false, fmt.Errorf("decode validation return value: %w", err)
	}
	if returnVal.Type != xdr.ScValTypeScvBool {
		return false, fmt.Errorf("unexpected validation return type: %s", returnVal.Type)
	}
	return returnVal.MustB(), nil
}

func (c *realContractClient) GetMethodologyMeta(ctx context.Context, tokenID int) (*MethodologyMeta, error) {
	meta, raw, err := c.getMethodologyMetadata(ctx, tokenID)
	if err != nil {
		return nil, err
	}
	return &MethodologyMeta{
		Name:             readString(raw, "name"),
		Version:          readString(raw, "version"),
		Registry:         meta.Registry,
		RegistryLink:     readString(raw, "registry_link"),
		IssuingAuthority: meta.IssuingAuthority,
		IPFSCID:          meta.IPFSCID,
	}, nil
}

func (c *realContractClient) GetSupplyCapConfiguration(ctx context.Context, tokenID int) (*CapConfigEnvelope, error) {
	if tokenID <= 0 {
		return nil, fmt.Errorf("invalid methodology token id")
	}
	meta, raw, err := c.getMethodologyMetadata(ctx, tokenID)
	if err != nil {
		return nil, err
	}

	cfg := &CapConfigEnvelope{
		MethodologyTokenID: tokenID,
		RawConfiguration:   raw,
		SourceType:         CapSourceContract,
		SourceReference:    c.contractID,
	}
	if maxSupply, capPerProject, capPerVintage, ok := extractCaps(raw); ok {
		cfg.MaxSupply = maxSupply
		cfg.CapPerProject = capPerProject
		cfg.CapPerVintage = capPerVintage
		return cfg, nil
	}
	if strings.TrimSpace(meta.IPFSCID) == "" {
		return nil, fmt.Errorf("methodology token %d has no cap data on contract metadata or ipfs_cid", tokenID)
	}

	ipfsCfg, err := c.loadCapFromIPFS(ctx, meta.IPFSCID)
	if err != nil {
		return nil, err
	}
	cfg.MaxSupply = ipfsCfg.MaxSupply
	cfg.CapPerProject = ipfsCfg.CapPerProject
	cfg.CapPerVintage = ipfsCfg.CapPerVintage
	cfg.RawConfiguration = ipfsCfg.RawConfiguration
	cfg.SourceReference = c.ipfsGateway + meta.IPFSCID
	return cfg, nil
}

func (c *realContractClient) getMethodologyMetadata(ctx context.Context, tokenID int) (MethodologyMetadata, map[string]any, error) {
	result, _, err := c.simulateContractCall(ctx, "get_methodology", []xdr.ScVal{u32Val(uint32(tokenID))}, false)
	if err != nil {
		return MethodologyMetadata{}, nil, err
	}
	if result.ReturnValueXDR == nil {
		return MethodologyMetadata{}, nil, fmt.Errorf("get_methodology returned no value")
	}
	var returnVal xdr.ScVal
	if err := xdr.SafeUnmarshalBase64(*result.ReturnValueXDR, &returnVal); err != nil {
		return MethodologyMetadata{}, nil, fmt.Errorf("decode get_methodology result: %w", err)
	}
	raw, ok := scValToAny(returnVal).(map[string]any)
	if !ok {
		return MethodologyMetadata{}, nil, fmt.Errorf("unexpected get_methodology return type")
	}
	return MethodologyMetadata{
		IPFSCID:          readString(raw, "ipfs_cid"),
		IssuingAuthority: readString(raw, "issuing_authority"),
		Registry:         readString(raw, "registry"),
	}, raw, nil
}

func (c *realContractClient) loadCapFromIPFS(ctx context.Context, cid string) (*CapConfigEnvelope, error) {
	endpoint := c.ipfsGateway + strings.TrimSpace(cid)
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint, nil)
	if err != nil {
		return nil, err
	}
	resp, err := c.httpClient.Do(req)
	if err != nil {
		return nil, fmt.Errorf("fetch cap config from ipfs: %w", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode >= http.StatusBadRequest {
		return nil, fmt.Errorf("ipfs gateway returned %d for %s", resp.StatusCode, endpoint)
	}
	var payload map[string]any
	if err := json.NewDecoder(resp.Body).Decode(&payload); err != nil {
		return nil, fmt.Errorf("decode cap config from ipfs: %w", err)
	}
	maxSupply, capPerProject, capPerVintage, ok := extractCaps(payload)
	if !ok {
		return nil, fmt.Errorf("no supply cap keys found in ipfs payload")
	}
	return &CapConfigEnvelope{
		MaxSupply:        maxSupply,
		CapPerProject:    capPerProject,
		CapPerVintage:    capPerVintage,
		RawConfiguration: payload,
	}, nil
}

func (c *realContractClient) submitContractTransaction(ctx context.Context, functionName string, args []xdr.ScVal, requireAuth bool) (protocol.GetTransactionResponse, error) {
	account, err := c.rpc.LoadAccount(ctx, c.authority.Address())
	if err != nil {
		return protocol.GetTransactionResponse{}, fmt.Errorf("load methodology authority account: %w", err)
	}

	result, simulation, err := c.simulateContractCall(ctx, functionName, args, requireAuth)
	if err != nil {
		return protocol.GetTransactionResponse{}, err
	}
	if simulation.RestorePreamble != nil {
		return protocol.GetTransactionResponse{}, fmt.Errorf("contract call requires restore footprint before submission")
	}

	op, err := c.buildInvokeOperation(functionName, args)
	if err != nil {
		return protocol.GetTransactionResponse{}, err
	}
	if result.AuthXDR != nil {
		authEntries, err := decodeAuthEntries(*result.AuthXDR)
		if err != nil {
			return protocol.GetTransactionResponse{}, err
		}
		op.Auth = authEntries
	}

	var txData xdr.SorobanTransactionData
	if err := xdr.SafeUnmarshalBase64(simulation.TransactionDataXDR, &txData); err != nil {
		return protocol.GetTransactionResponse{}, fmt.Errorf("decode soroban transaction data: %w", err)
	}
	op.Ext = xdr.TransactionExt{V: 1, SorobanData: &txData}

	tx, err := txnbuild.NewTransaction(txnbuild.TransactionParams{
		SourceAccount:        account,
		IncrementSequenceNum: true,
		Operations:           []txnbuild.Operation{&op},
		BaseFee:              txnbuild.MinBaseFee + simulation.MinResourceFee,
		Preconditions:        txnbuild.Preconditions{TimeBounds: txnbuild.NewTimeout(MintTransactionTimeoutSeconds)},
	})
	if err != nil {
		return protocol.GetTransactionResponse{}, fmt.Errorf("build methodology transaction: %w", err)
	}

	signedTx, err := tx.Sign(c.networkPassphrase, c.authority)
	if err != nil {
		return protocol.GetTransactionResponse{}, fmt.Errorf("sign methodology transaction: %w", err)
	}
	envelope, err := signedTx.Base64()
	if err != nil {
		return protocol.GetTransactionResponse{}, fmt.Errorf("encode methodology transaction: %w", err)
	}

	sendResp, err := c.rpc.SendTransaction(ctx, protocol.SendTransactionRequest{Transaction: envelope, Format: protocol.FormatBase64})
	if err != nil {
		return protocol.GetTransactionResponse{}, fmt.Errorf("submit methodology transaction: %w", err)
	}
	if sendResp.ErrorResultXDR != "" {
		return protocol.GetTransactionResponse{}, fmt.Errorf("transaction submission failed with status %s", sendResp.Status)
	}

	return c.waitForTransaction(ctx, sendResp.Hash)
}

func (c *realContractClient) simulateContractCall(ctx context.Context, functionName string, args []xdr.ScVal, requireAuth bool) (protocol.SimulateHostFunctionResult, protocol.SimulateTransactionResponse, error) {
	sourceAddress := c.authority.Address()
	if !requireAuth && c.sourceAddress != "" {
		sourceAddress = c.sourceAddress
	}
	account, err := c.rpc.LoadAccount(ctx, sourceAddress)
	if err != nil {
		return protocol.SimulateHostFunctionResult{}, protocol.SimulateTransactionResponse{}, fmt.Errorf("load methodology authority account: %w", err)
	}

	op, err := c.buildInvokeOperation(functionName, args)
	if err != nil {
		return protocol.SimulateHostFunctionResult{}, protocol.SimulateTransactionResponse{}, err
	}
	op.SourceAccount = sourceAddress

	tx, err := txnbuild.NewTransaction(txnbuild.TransactionParams{
		SourceAccount:        account,
		IncrementSequenceNum: true,
		Operations:           []txnbuild.Operation{&op},
		BaseFee:              txnbuild.MinBaseFee,
		Preconditions:        txnbuild.Preconditions{TimeBounds: txnbuild.NewTimeout(MintTransactionTimeoutSeconds)},
	})
	if err != nil {
		return protocol.SimulateHostFunctionResult{}, protocol.SimulateTransactionResponse{}, fmt.Errorf("build simulation transaction: %w", err)
	}
	encodedTx, err := tx.Base64()
	if err != nil {
		return protocol.SimulateHostFunctionResult{}, protocol.SimulateTransactionResponse{}, fmt.Errorf("encode simulation transaction: %w", err)
	}

	request := protocol.SimulateTransactionRequest{Transaction: encodedTx, Format: protocol.FormatBase64}
	if requireAuth {
		request.AuthMode = protocol.AuthModeRecord
	}

	simulation, err := c.rpc.SimulateTransaction(ctx, request)
	if err != nil {
		return protocol.SimulateHostFunctionResult{}, protocol.SimulateTransactionResponse{}, fmt.Errorf("simulate contract call %s: %w", functionName, err)
	}
	if simulation.Error != "" {
		return protocol.SimulateHostFunctionResult{}, protocol.SimulateTransactionResponse{}, fmt.Errorf("simulate contract call %s: %s", functionName, simulation.Error)
	}
	if len(simulation.Results) == 0 {
		return protocol.SimulateHostFunctionResult{}, protocol.SimulateTransactionResponse{}, fmt.Errorf("simulate contract call %s returned no results", functionName)
	}
	return simulation.Results[0], simulation, nil
}

func (c *realContractClient) buildInvokeOperation(functionName string, args []xdr.ScVal) (txnbuild.InvokeHostFunction, error) {
	contractAddress, err := contractScAddress(c.contractID)
	if err != nil {
		return txnbuild.InvokeHostFunction{}, err
	}
	return txnbuild.InvokeHostFunction{
		HostFunction: xdr.HostFunction{
			Type: xdr.HostFunctionTypeHostFunctionTypeInvokeContract,
			InvokeContract: &xdr.InvokeContractArgs{
				ContractAddress: contractAddress,
				FunctionName:    xdr.ScSymbol(functionName),
				Args:            args,
			},
		},
		SourceAccount: c.authority.Address(),
	}, nil
}

func (c *realContractClient) waitForTransaction(ctx context.Context, hash string) (protocol.GetTransactionResponse, error) {
	for attempt := 0; attempt < c.pollAttempts; attempt++ {
		response, err := c.rpc.GetTransaction(ctx, protocol.GetTransactionRequest{Hash: hash, Format: protocol.FormatBase64})
		if err != nil {
			return protocol.GetTransactionResponse{}, fmt.Errorf("poll methodology transaction %s: %w", hash, err)
		}
		switch response.Status {
		case protocol.TransactionStatusSuccess:
			return response, nil
		case protocol.TransactionStatusFailed:
			return protocol.GetTransactionResponse{}, fmt.Errorf("methodology transaction %s failed on-chain", hash)
		case protocol.TransactionStatusNotFound:
			// Wait for inclusion.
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
	return protocol.GetTransactionResponse{}, fmt.Errorf("methodology transaction %s was not confirmed before timeout", hash)
}

func contractScAddress(contractID string) (xdr.ScAddress, error) {
	decoded, err := strkey.Decode(strkey.VersionByteContract, contractID)
	if err != nil {
		return xdr.ScAddress{}, fmt.Errorf("decode contract id: %w", err)
	}
	var id xdr.ContractId
	copy(id[:], decoded)
	return xdr.ScAddress{Type: xdr.ScAddressTypeScAddressTypeContract, ContractId: &id}, nil
}

func scAddressVal(address string) (xdr.ScVal, error) {
	accountID, err := xdr.AddressToAccountId(address)
	if err == nil {
		return xdr.NewScVal(
			xdr.ScValTypeScvAddress,
			xdr.ScAddress{Type: xdr.ScAddressTypeScAddressTypeAccount, AccountId: &accountID},
		)
	}
	contractAddress, contractErr := contractScAddress(address)
	if contractErr == nil {
		return xdr.NewScVal(xdr.ScValTypeScvAddress, contractAddress)
	}
	return xdr.ScVal{}, fmt.Errorf("invalid stellar address %q", address)
}

func u32Val(value uint32) xdr.ScVal {
	scVal, _ := xdr.NewScVal(xdr.ScValTypeScvU32, xdr.Uint32(value))
	return scVal
}

func stringVal(value string) xdr.ScVal {
	scVal, _ := xdr.NewScVal(xdr.ScValTypeScvString, xdr.ScString(value))
	return scVal
}

func symbolVal(value string) xdr.ScVal {
	scVal, _ := xdr.NewScVal(xdr.ScValTypeScvSymbol, xdr.ScSymbol(value))
	return scVal
}

func voidVal() xdr.ScVal {
	scVal, _ := xdr.NewScVal(xdr.ScValTypeScvVoid, nil)
	return scVal
}

func buildMethodologyMetaVal(meta MethodologyMeta) (xdr.ScVal, error) {
	issuingAuthority, err := scAddressVal(meta.IssuingAuthority)
	if err != nil {
		return xdr.ScVal{}, err
	}

	ipfsValue := voidVal()
	if strings.TrimSpace(meta.IPFSCID) != "" {
		ipfsValue = stringVal(meta.IPFSCID)
	}

	entries := xdr.ScMap{
		{Key: symbolVal("ipfs_cid"), Val: ipfsValue},
		{Key: symbolVal("issuing_authority"), Val: issuingAuthority},
		{Key: symbolVal("name"), Val: stringVal(meta.Name)},
		{Key: symbolVal("registry"), Val: stringVal(meta.Registry)},
		{Key: symbolVal("registry_link"), Val: stringVal(meta.RegistryLink)},
		{Key: symbolVal("version"), Val: stringVal(meta.Version)},
	}
	return xdr.NewScVal(xdr.ScValTypeScvMap, &entries)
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

func extractMintTokenIDFromMeta(resultMetaXDR string) (int, error) {
	var meta xdr.TransactionMeta
	if err := xdr.SafeUnmarshalBase64(resultMetaXDR, &meta); err != nil {
		return 0, fmt.Errorf("decode transaction meta: %w", err)
	}
	events, err := meta.GetContractEventsForOperation(0)
	if err != nil {
		return 0, fmt.Errorf("read contract events: %w", err)
	}
	return extractMintTokenIDFromEvents(events)
}

func extractMintTokenIDFromEvents(events []xdr.ContractEvent) (int, error) {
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

func readString(values map[string]any, key string) string {
	value, ok := values[key]
	if !ok {
		return ""
	}
	str, _ := value.(string)
	return strings.TrimSpace(str)
}

func extractCaps(payload map[string]any) (int64, *int64, *int64, bool) {
	maxSupply, ok := findInt64(payload, "max_supply", "maxSupply", "supply_cap", "supplyCap", "maximum_supply")
	if !ok || maxSupply <= 0 {
		return 0, nil, nil, false
	}
	capPerProject, hasProjectCap := findInt64(payload, "cap_per_project", "capPerProject", "project_cap", "projectCap")
	capPerVintage, hasVintageCap := findInt64(payload, "cap_per_vintage", "capPerVintage", "vintage_cap", "vintageCap")

	var projectPtr *int64
	if hasProjectCap && capPerProject > 0 {
		projectPtr = &capPerProject
	}
	var vintagePtr *int64
	if hasVintageCap && capPerVintage > 0 {
		vintagePtr = &capPerVintage
	}
	return maxSupply, projectPtr, vintagePtr, true
}

func findInt64(payload map[string]any, keys ...string) (int64, bool) {
	for _, key := range keys {
		if value, ok := payload[key]; ok {
			if parsed, ok := parseInt64(value); ok {
				return parsed, true
			}
		}
	}
	for _, value := range payload {
		nested, ok := value.(map[string]any)
		if !ok {
			continue
		}
		if parsed, ok := findInt64(nested, keys...); ok {
			return parsed, true
		}
	}
	return 0, false
}

func parseInt64(value any) (int64, bool) {
	switch v := value.(type) {
	case int:
		return int64(v), true
	case int32:
		return int64(v), true
	case int64:
		return v, true
	case float64:
		return int64(v), true
	case json.Number:
		parsed, err := v.Int64()
		return parsed, err == nil
	case string:
		parsed, err := strconv.ParseInt(strings.TrimSpace(v), 10, 64)
		return parsed, err == nil
	default:
		return 0, false
	}
}

func scValToAny(value xdr.ScVal) any {
	switch value.Type {
	case xdr.ScValTypeScvVoid:
		return nil
	case xdr.ScValTypeScvBool:
		return value.MustB()
	case xdr.ScValTypeScvU32:
		return int64(value.MustU32())
	case xdr.ScValTypeScvI32:
		return int64(value.MustI32())
	case xdr.ScValTypeScvU64:
		return int64(value.MustU64())
	case xdr.ScValTypeScvI64:
		return value.MustI64()
	case xdr.ScValTypeScvString:
		return string(value.MustStr())
	case xdr.ScValTypeScvSymbol:
		return string(value.MustSym())
	case xdr.ScValTypeScvMap:
		entries := value.MustMap()
		out := make(map[string]any, len(*entries))
		for _, entry := range *entries {
			out[fmt.Sprint(scValToAny(entry.Key))] = scValToAny(entry.Val)
		}
		return out
	case xdr.ScValTypeScvVec:
		items := value.MustVec()
		out := make([]any, 0, len(*items))
		for _, item := range *items {
			out = append(out, scValToAny(item))
		}
		return out
	default:
		return nil
	}
}

func (c *mockContractClient) ContractID() string {
	return c.contractID
}

func (c *mockContractClient) MintMethodology(ctx context.Context, owner string, meta MethodologyMeta) (int, string, error) {
	if owner == "" {
		return 0, "", fmt.Errorf("owner address is required")
	}
	if meta.Name == "" || meta.Registry == "" || meta.IssuingAuthority == "" {
		return 0, "", fmt.Errorf("name, registry, and issuing_authority are required")
	}

	c.mu.Lock()
	defer c.mu.Unlock()

	tokenID := c.nextToken
	c.nextToken++
	c.minted[tokenID] = meta

	hashInput := fmt.Sprintf("%s:%s:%d:%s", c.contractID, owner, tokenID, meta.Name)
	txHashSum := sha256.Sum256([]byte(hashInput))
	return tokenID, hex.EncodeToString(txHashSum[:]), nil
}

func (c *mockContractClient) IsValidMethodology(ctx context.Context, tokenID int) (bool, error) {
	if tokenID <= 0 {
		return false, nil
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	_, ok := c.minted[tokenID]
	return ok, nil
}

func (c *mockContractClient) GetMethodologyMeta(ctx context.Context, tokenID int) (*MethodologyMeta, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	meta, ok := c.minted[tokenID]
	if !ok {
		return nil, fmt.Errorf("methodology token %d not found", tokenID)
	}
	return &meta, nil
}

func (c *mockContractClient) GetSupplyCapConfiguration(ctx context.Context, tokenID int) (*CapConfigEnvelope, error) {
	if tokenID <= 0 {
		return nil, fmt.Errorf("invalid methodology token id")
	}
	return &CapConfigEnvelope{
		MethodologyTokenID: tokenID,
		MaxSupply:          c.defaultMaxSupply,
		RawConfiguration:   map[string]any{"max_supply": c.defaultMaxSupply},
		SourceType:         CapSourceContract,
		SourceReference:    "mock",
	}, nil
}
