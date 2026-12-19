package inventory

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"log"
	"math"
	"net/http"
	"os"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/stellar/go/strkey"
	"github.com/stellar/go/txnbuild"
	"github.com/stellar/go/xdr"
	"go.opentelemetry.io/contrib/instrumentation/net/http/otelhttp"
)

const (
	// InventoryUseMockEnvVar explicitly opts into the in-memory mock Soroban
	// inventory client. Only honored outside production.
	InventoryUseMockEnvVar = "INVENTORY_USE_MOCK"

	// defaultSimulationSourceAccount is the canonical Stellar zero account used
	// as the unsigned source account for read-only simulateTransaction calls.
	defaultSimulationSourceAccount = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF"
)

var contractErrorCodePattern = regexp.MustCompile(`Error\(Contract,\s*#(\d+)\)`)

// carbonAssetContractErrors maps carbon_asset::errors::ContractError codes
// from stellar-core/carbon-asset-factory/contracts/carbon_asset/src/errors.rs.
var carbonAssetContractErrors = map[uint32]string{
	1:  "AlreadyInitialized",
	2:  "NotInitialized",
	3:  "NotAuthorized",
	4:  "TokenNotFound",
	5:  "NotOwner",
	6:  "TransferNotAllowed",
	7:  "StatusFrozen",
	8:  "InvalidStatusTransition",
	9:  "ComplianceFailed",
	10: "RegulatoryNotSet",
	11: "HostJurisdictionNotSet",
	12: "TokenAlreadyBurned",
	13: "SupplyLimitExceeded",
	14: "MintingIsFrozen",
	15: "MaxSupplyAlreadySet",
	16: "MaxSupplyBelowMinted",
	17: "NoPendingAdmin",
	18: "NotPendingAdmin",
	19: "ComplianceCallFailed",
	20: "TokenIdOverflow",
	21: "InvalidMetadata",
	22: "InvalidAmount",
	23: "InvalidExpirationLedger",
}

// RPCError represents a transport, HTTP, JSON-RPC, or XDR-envelope failure when
// communicating with the Soroban RPC server.
type RPCError struct {
	Method     string
	StatusCode int
	Code       int
	Message    string
	Err        error
}

func (e *RPCError) Error() string {
	var details []string
	if e.Method != "" {
		details = append(details, fmt.Sprintf("method=%s", e.Method))
	}
	if e.StatusCode > 0 {
		details = append(details, fmt.Sprintf("http_status=%d", e.StatusCode))
	}
	if e.Code != 0 {
		details = append(details, fmt.Sprintf("rpc_code=%d", e.Code))
	}
	prefix := "soroban RPC error"
	if len(details) > 0 {
		prefix = fmt.Sprintf("soroban RPC error (%s)", strings.Join(details, ", "))
	}
	switch {
	case e.Message != "" && e.Err != nil:
		return fmt.Sprintf("%s: %s: %v", prefix, e.Message, e.Err)
	case e.Message != "":
		return fmt.Sprintf("%s: %s", prefix, e.Message)
	case e.Err != nil:
		return fmt.Sprintf("%s: %v", prefix, e.Err)
	default:
		return prefix
	}
}

func (e *RPCError) Unwrap() error {
	return e.Err
}

// ContractError represents an error returned by the carbon asset contract
// (or Soroban host execution) during simulateTransaction.
type ContractError struct {
	Method  string
	Code    *uint32
	Name    string
	Message string
	Err     error
}

func (e *ContractError) Error() string {
	label := "soroban contract error"
	if e.Method != "" {
		label = fmt.Sprintf("soroban contract error on %s", e.Method)
	}
	if e.Code != nil {
		if e.Name != "" {
			label = fmt.Sprintf("%s (#%d %s)", label, *e.Code, e.Name)
		} else {
			label = fmt.Sprintf("%s (#%d)", label, *e.Code)
		}
	} else if e.Name != "" {
		label = fmt.Sprintf("%s (%s)", label, e.Name)
	}
	switch {
	case e.Message != "" && e.Err != nil:
		return fmt.Sprintf("%s: %s: %v", label, e.Message, e.Err)
	case e.Message != "":
		return fmt.Sprintf("%s: %s", label, e.Message)
	case e.Err != nil:
		return fmt.Sprintf("%s: %v", label, e.Err)
	default:
		return label
	}
}

func (e *ContractError) Unwrap() error {
	return e.Err
}

// InvalidAddressError indicates an invalid Stellar account or contract address
// was passed as a query argument.
type InvalidAddressError struct {
	Address string
	Err     error
}

func (e *InvalidAddressError) Error() string {
	if e.Err != nil {
		return fmt.Sprintf("invalid stellar address %q: %v", e.Address, e.Err)
	}
	return fmt.Sprintf("invalid stellar address %q", e.Address)
}

func (e *InvalidAddressError) Unwrap() error {
	return e.Err
}

// SorobanClient defines the interface for querying the Carbon Asset contract
type SorobanClient interface {
	BalanceOf(ctx context.Context, owner string) (int64, error)
	TokensOfOwner(ctx context.Context, owner string) ([]uint32, error)
	GetMetadata(ctx context.Context, tokenID uint32) (*CreditMetadata, error)
	GetStatus(ctx context.Context, tokenID uint32) (AssetStatus, error)
	GetQualityScore(ctx context.Context, tokenID uint32) (int64, error)
	IsBurned(ctx context.Context, tokenID uint32) (bool, error)
}

type mockClientMarker interface {
	isMockClient() bool
}

// IsMockSorobanClient reports whether client is the in-memory mock implementation.
func IsMockSorobanClient(client SorobanClient) bool {
	marker, ok := client.(mockClientMarker)
	return ok && marker.isMockClient()
}

// SorobanConfig holds configuration for Soroban RPC connection
type SorobanConfig struct {
	RPCURL            string
	NetworkPassphrase string
	ContractID        string
	RequestTimeout    time.Duration
	UseMock           bool
}

// sorobanClient implements SorobanClient using Soroban RPC
type sorobanClient struct {
	config     SorobanConfig
	httpClient *http.Client
}

// NewSorobanClient creates a new Soroban RPC client
func NewSorobanClient(config SorobanConfig) SorobanClient {
	if config.RequestTimeout == 0 {
		config.RequestTimeout = 30 * time.Second
	}
	return &sorobanClient{
		config: config,
		httpClient: &http.Client{
			Timeout:   config.RequestTimeout,
			Transport: otelhttp.NewTransport(http.DefaultTransport),
		},
	}
}

// NewSorobanClientFromConfig resolves the inventory Soroban client using
// application config. Production refuses to start when mock mode is requested
// via config.UseMock or INVENTORY_USE_MOCK=true.
func NewSorobanClientFromConfig(isProduction bool, config SorobanConfig) (SorobanClient, error) {
	useMock := config.UseMock || strings.EqualFold(strings.TrimSpace(os.Getenv(InventoryUseMockEnvVar)), "true")
	if useMock {
		if isProduction {
			return nil, fmt.Errorf(
				"%s=true is not permitted in production; configure SOROBAN_RPC_URL, STELLAR_NETWORK_PASSPHRASE, and CARBON_ASSET_CONTRACT_ID instead",
				InventoryUseMockEnvVar,
			)
		}
		log.Printf("⚠️  %s=true: inventory will use the mock Soroban client (non-production only)", InventoryUseMockEnvVar)
		return NewMockSorobanClient(), nil
	}

	if strings.TrimSpace(config.RPCURL) == "" {
		return nil, fmt.Errorf("soroban RPC URL must be configured")
	}
	if strings.TrimSpace(config.NetworkPassphrase) == "" {
		return nil, fmt.Errorf("stellar network passphrase must be configured")
	}
	if strings.TrimSpace(config.ContractID) == "" {
		return nil, fmt.Errorf("carbon asset contract ID must be configured")
	}
	if _, err := contractScAddress(config.ContractID); err != nil {
		return nil, fmt.Errorf("invalid carbon asset contract ID %q: %w", config.ContractID, err)
	}

	return NewSorobanClient(config), nil
}

// rpcRequest represents a JSON-RPC request to Soroban RPC
type rpcRequest struct {
	JSONRPC string      `json:"jsonrpc"`
	ID      int         `json:"id"`
	Method  string      `json:"method"`
	Params  interface{} `json:"params,omitempty"`
}

// rpcResponse represents a JSON-RPC response from Soroban RPC
type rpcResponse struct {
	JSONRPC string          `json:"jsonrpc"`
	ID      int             `json:"id"`
	Result  json.RawMessage `json:"result,omitempty"`
	Error   *rpcError       `json:"error,omitempty"`
}

type rpcError struct {
	Code    int    `json:"code"`
	Message string `json:"message"`
}

// simulateTransactionParams holds params for simulateTransaction RPC call
type simulateTransactionParams struct {
	Transaction string `json:"transaction"`
}

// simulateTransactionResult holds the result from simulateTransaction
type simulateTransactionResult struct {
	Results []struct {
		XDR string `json:"xdr"`
	} `json:"results"`
	Error string `json:"error,omitempty"`
}

func (c *sorobanClient) callRPC(ctx context.Context, method string, params interface{}) (json.RawMessage, error) {
	if strings.TrimSpace(c.config.RPCURL) == "" {
		return nil, &RPCError{Method: method, Message: "soroban RPC URL is not configured"}
	}

	req := rpcRequest{
		JSONRPC: "2.0",
		ID:      1,
		Method:  method,
		Params:  params,
	}

	body, err := json.Marshal(req)
	if err != nil {
		return nil, &RPCError{Method: method, Message: "failed to marshal request", Err: err}
	}

	httpReq, err := http.NewRequestWithContext(ctx, http.MethodPost, c.config.RPCURL, bytes.NewReader(body))
	if err != nil {
		return nil, &RPCError{Method: method, Message: "failed to create request", Err: err}
	}
	httpReq.Header.Set("Content-Type", "application/json")

	resp, err := c.httpClient.Do(httpReq)
	if err != nil {
		return nil, &RPCError{Method: method, Message: "failed to execute request", Err: err}
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		return nil, &RPCError{Method: method, StatusCode: resp.StatusCode, Message: fmt.Sprintf("unexpected status code: %d", resp.StatusCode)}
	}

	var rpcResp rpcResponse
	if err := json.NewDecoder(resp.Body).Decode(&rpcResp); err != nil {
		return nil, &RPCError{Method: method, Message: "failed to decode response", Err: err}
	}

	if rpcResp.Error != nil {
		return nil, &RPCError{Method: method, Code: rpcResp.Error.Code, Message: rpcResp.Error.Message}
	}

	if len(rpcResp.Result) == 0 || string(bytes.TrimSpace(rpcResp.Result)) == "null" {
		return nil, &RPCError{Method: method, Message: "empty RPC result"}
	}

	return rpcResp.Result, nil
}

func (c *sorobanClient) simulateContractCall(ctx context.Context, functionName string, args []xdr.ScVal) (xdr.ScVal, error) {
	contractAddr, err := contractScAddress(c.config.ContractID)
	if err != nil {
		return xdr.ScVal{}, &RPCError{
			Method:  functionName,
			Message: fmt.Sprintf("invalid contract ID %q", c.config.ContractID),
			Err:     err,
		}
	}

	op := txnbuild.InvokeHostFunction{
		HostFunction: xdr.HostFunction{
			Type: xdr.HostFunctionTypeHostFunctionTypeInvokeContract,
			InvokeContract: &xdr.InvokeContractArgs{
				ContractAddress: contractAddr,
				FunctionName:    xdr.ScSymbol(functionName),
				Args:            args,
			},
		},
		SourceAccount: defaultSimulationSourceAccount,
	}

	tx, err := txnbuild.NewTransaction(txnbuild.TransactionParams{
		SourceAccount:        &txnbuild.SimpleAccount{AccountID: defaultSimulationSourceAccount, Sequence: 0},
		IncrementSequenceNum: true,
		Operations:           []txnbuild.Operation{&op},
		BaseFee:              txnbuild.MinBaseFee,
		Preconditions:        txnbuild.Preconditions{TimeBounds: txnbuild.NewTimeout(300)},
	})
	if err != nil {
		return xdr.ScVal{}, &RPCError{Method: functionName, Message: "failed to build simulation transaction", Err: err}
	}

	encodedTx, err := tx.Base64()
	if err != nil {
		return xdr.ScVal{}, &RPCError{Method: functionName, Message: "failed to encode simulation transaction", Err: err}
	}

	rawResult, err := c.callRPC(ctx, "simulateTransaction", simulateTransactionParams{Transaction: encodedTx})
	if err != nil {
		return xdr.ScVal{}, err
	}

	var simResult simulateTransactionResult
	if err := json.Unmarshal(rawResult, &simResult); err != nil {
		return xdr.ScVal{}, &RPCError{Method: "simulateTransaction", Message: "failed to decode simulateTransaction result", Err: err}
	}

	if simResult.Error != "" {
		return xdr.ScVal{}, parseSimulationContractError(functionName, simResult.Error)
	}

	if len(simResult.Results) == 0 || strings.TrimSpace(simResult.Results[0].XDR) == "" {
		return xdr.ScVal{}, &RPCError{
			Method:  "simulateTransaction",
			Message: fmt.Sprintf("simulation for %s returned no result XDR", functionName),
		}
	}

	var scVal xdr.ScVal
	if err := xdr.SafeUnmarshalBase64(simResult.Results[0].XDR, &scVal); err != nil {
		return xdr.ScVal{}, &RPCError{
			Method:  "simulateTransaction",
			Message: fmt.Sprintf("failed to decode result XDR for %s", functionName),
			Err:     err,
		}
	}

	if scVal.Type == xdr.ScValTypeScvError {
		return xdr.ScVal{}, contractErrorFromScVal(functionName, scVal)
	}

	return scVal, nil
}

func (c *sorobanClient) BalanceOf(ctx context.Context, owner string) (int64, error) {
	ownerVal, err := scAddressVal(owner)
	if err != nil {
		return 0, &InvalidAddressError{Address: owner, Err: err}
	}

	val, err := c.simulateContractCall(ctx, "balance", []xdr.ScVal{ownerVal})
	if err != nil {
		return 0, err
	}

	return decodeScI128ToInt64("balance", val)
}

func (c *sorobanClient) TokensOfOwner(ctx context.Context, owner string) ([]uint32, error) {
	ownerVal, err := scAddressVal(owner)
	if err != nil {
		return nil, &InvalidAddressError{Address: owner, Err: err}
	}

	val, err := c.simulateContractCall(ctx, "tokens_of_owner", []xdr.ScVal{ownerVal})
	if err != nil {
		return nil, err
	}

	return decodeScU32Slice("tokens_of_owner", val)
}

func (c *sorobanClient) GetMetadata(ctx context.Context, tokenID uint32) (*CreditMetadata, error) {
	val, err := c.simulateContractCall(ctx, "get_metadata", []xdr.ScVal{u32Val(tokenID)})
	if err != nil {
		return nil, err
	}

	return decodeCreditMetadata("get_metadata", val)
}

func (c *sorobanClient) GetStatus(ctx context.Context, tokenID uint32) (AssetStatus, error) {
	val, err := c.simulateContractCall(ctx, "get_status", []xdr.ScVal{u32Val(tokenID)})
	if err != nil {
		return "", err
	}

	return decodeAssetStatus("get_status", val)
}

func (c *sorobanClient) GetQualityScore(ctx context.Context, tokenID uint32) (int64, error) {
	val, err := c.simulateContractCall(ctx, "get_quality_score", []xdr.ScVal{u32Val(tokenID)})
	if err != nil {
		return 0, err
	}

	return decodeScI128ToInt64("get_quality_score", val)
}

func (c *sorobanClient) IsBurned(ctx context.Context, tokenID uint32) (bool, error) {
	val, err := c.simulateContractCall(ctx, "is_burned", []xdr.ScVal{u32Val(tokenID)})
	if err != nil {
		return false, err
	}

	if val.Type != xdr.ScValTypeScvBool {
		return false, &RPCError{
			Method:  "is_burned",
			Message: fmt.Sprintf("unexpected return type %s from is_burned (expected ScvBool)", val.Type),
		}
	}
	b, ok := val.GetB()
	if !ok {
		return false, &RPCError{Method: "is_burned", Message: "failed to read bool value from is_burned"}
	}
	return b, nil
}

func parseSimulationContractError(method, simError string) error {
	if matches := contractErrorCodePattern.FindStringSubmatch(simError); len(matches) == 2 {
		if parsed, err := strconv.ParseUint(matches[1], 10, 32); err == nil {
			code := uint32(parsed)
			return &ContractError{
				Method:  method,
				Code:    &code,
				Name:    carbonAssetContractErrors[code],
				Message: simError,
			}
		}
	}
	return &ContractError{
		Method:  method,
		Message: simError,
	}
}

func contractErrorFromScVal(method string, val xdr.ScVal) error {
	scErr, ok := val.GetError()
	if !ok {
		return &ContractError{Method: method, Message: "contract returned ScvError"}
	}
	if scErr.Type == xdr.ScErrorTypeSceContract {
		codeVal, ok := scErr.GetContractCode()
		if ok {
			code := uint32(codeVal)
			name := carbonAssetContractErrors[code]
			return &ContractError{
				Method:  method,
				Code:    &code,
				Name:    name,
				Message: fmt.Sprintf("contract returned error code %d", code),
			}
		}
	}
	return &ContractError{
		Method:  method,
		Name:    scErr.Type.String(),
		Message: fmt.Sprintf("soroban error type %s", scErr.Type.String()),
	}
}

func contractScAddress(contractID string) (xdr.ScAddress, error) {
	decoded, err := strkey.Decode(strkey.VersionByteContract, strings.TrimSpace(contractID))
	if err != nil {
		return xdr.ScAddress{}, fmt.Errorf("decode contract strkey: %w", err)
	}
	if len(decoded) != 32 {
		return xdr.ScAddress{}, fmt.Errorf("unexpected contract id length %d", len(decoded))
	}
	var id xdr.ContractId
	copy(id[:], decoded)
	return xdr.ScAddress{Type: xdr.ScAddressTypeScAddressTypeContract, ContractId: &id}, nil
}

func scAddressVal(address string) (xdr.ScVal, error) {
	trimmed := strings.TrimSpace(address)
	if trimmed == "" {
		return xdr.ScVal{}, fmt.Errorf("address is empty")
	}
	if accountID, err := xdr.AddressToAccountId(trimmed); err == nil {
		return xdr.NewScVal(xdr.ScValTypeScvAddress, xdr.ScAddress{
			Type:      xdr.ScAddressTypeScAddressTypeAccount,
			AccountId: &accountID,
		})
	}
	if contractAddr, err := contractScAddress(trimmed); err == nil {
		return xdr.NewScVal(xdr.ScValTypeScvAddress, contractAddr)
	}
	return xdr.ScVal{}, fmt.Errorf("not a valid Stellar account or contract address")
}

func u32Val(u uint32) xdr.ScVal {
	scVal, _ := xdr.NewScVal(xdr.ScValTypeScvU32, xdr.Uint32(u))
	return scVal
}

func decodeScI128ToInt64(method string, val xdr.ScVal) (int64, error) {
	if val.Type != xdr.ScValTypeScvI128 {
		return 0, &RPCError{
			Method:  method,
			Message: fmt.Sprintf("unexpected return type %s from %s (expected ScvI128)", val.Type, method),
		}
	}
	parts, ok := val.GetI128()
	if !ok {
		return 0, &RPCError{
			Method:  method,
			Message: fmt.Sprintf("failed to read ScvI128 value from %s", method),
		}
	}
	if parts.Hi == 0 && uint64(parts.Lo) <= math.MaxInt64 {
		return int64(parts.Lo), nil
	}
	if parts.Hi == -1 && uint64(parts.Lo) >= uint64(1)<<63 {
		return int64(parts.Lo), nil
	}
	return 0, &RPCError{
		Method:  method,
		Message: fmt.Sprintf("i128 value (%d, %d) from %s overflows int64", parts.Hi, parts.Lo, method),
	}
}

func decodeScU32Slice(method string, val xdr.ScVal) ([]uint32, error) {
	if val.Type != xdr.ScValTypeScvVec {
		return nil, &RPCError{
			Method:  method,
			Message: fmt.Sprintf("unexpected return type %s from %s (expected ScvVec)", val.Type, method),
		}
	}
	vecPtr, ok := val.GetVec()
	if !ok {
		return nil, &RPCError{
			Method:  method,
			Message: fmt.Sprintf("failed to read ScvVec value from %s", method),
		}
	}
	if vecPtr == nil || *vecPtr == nil {
		return []uint32{}, nil
	}

	items := *vecPtr
	result := make([]uint32, 0, len(items))
	for i, item := range items {
		if item.Type != xdr.ScValTypeScvU32 {
			return nil, &RPCError{
				Method:  method,
				Message: fmt.Sprintf("unexpected element type %s at index %d from %s (expected ScvU32)", item.Type, i, method),
			}
		}
		v, ok := item.GetU32()
		if !ok {
			return nil, &RPCError{
				Method:  method,
				Message: fmt.Sprintf("failed to read u32 element at index %d from %s", i, method),
			}
		}
		result = append(result, uint32(v))
	}
	return result, nil
}

func decodeCreditMetadata(method string, val xdr.ScVal) (*CreditMetadata, error) {
	if val.Type != xdr.ScValTypeScvMap {
		return nil, &RPCError{
			Method:  method,
			Message: fmt.Sprintf("unexpected return type %s from %s (expected ScvMap)", val.Type, method),
		}
	}
	mapPtr, ok := val.GetMap()
	if !ok || mapPtr == nil || *mapPtr == nil {
		return nil, &RPCError{
			Method:  method,
			Message: fmt.Sprintf("%s returned empty metadata map", method),
		}
	}

	meta := &CreditMetadata{}
	var hasProjectID, hasVintageYear, hasMethodologyID, hasGeoHash bool

	for _, entry := range *mapPtr {
		key, err := decodeScMapKey(entry.Key)
		if err != nil {
			return nil, &RPCError{Method: method, Message: "invalid metadata map key", Err: err}
		}
		switch key {
		case "project_id":
			str, err := decodeScStringOrSymbol(entry.Val)
			if err != nil {
				return nil, &RPCError{Method: method, Message: "invalid project_id field in metadata", Err: err}
			}
			meta.ProjectID = str
			hasProjectID = true
		case "vintage_year":
			if entry.Val.Type != xdr.ScValTypeScvU64 {
				return nil, &RPCError{Method: method, Message: fmt.Sprintf("unexpected vintage_year type %s (expected ScvU64)", entry.Val.Type)}
			}
			v, ok := entry.Val.GetU64()
			if !ok {
				return nil, &RPCError{Method: method, Message: "failed to read vintage_year u64"}
			}
			meta.VintageYear = uint64(v)
			hasVintageYear = true
		case "methodology_id":
			if entry.Val.Type != xdr.ScValTypeScvU32 {
				return nil, &RPCError{Method: method, Message: fmt.Sprintf("unexpected methodology_id type %s (expected ScvU32)", entry.Val.Type)}
			}
			v, ok := entry.Val.GetU32()
			if !ok {
				return nil, &RPCError{Method: method, Message: "failed to read methodology_id u32"}
			}
			meta.MethodologyID = uint32(v)
			hasMethodologyID = true
		case "geo_hash":
			switch entry.Val.Type {
			case xdr.ScValTypeScvBytes:
				b, ok := entry.Val.GetBytes()
				if !ok {
					return nil, &RPCError{Method: method, Message: "failed to read geo_hash bytes"}
				}
				meta.GeoHash = base64.StdEncoding.EncodeToString([]byte(b))
			case xdr.ScValTypeScvString:
				s, ok := entry.Val.GetStr()
				if !ok {
					return nil, &RPCError{Method: method, Message: "failed to read geo_hash string"}
				}
				meta.GeoHash = string(s)
			default:
				return nil, &RPCError{Method: method, Message: fmt.Sprintf("unexpected geo_hash type %s (expected ScvBytes)", entry.Val.Type)}
			}
			hasGeoHash = true
		}
	}

	if !hasProjectID || !hasVintageYear || !hasMethodologyID || !hasGeoHash {
		return nil, &RPCError{
			Method:  method,
			Message: "metadata map missing one or more required fields (project_id, vintage_year, methodology_id, geo_hash)",
		}
	}

	return meta, nil
}

func decodeAssetStatus(method string, val xdr.ScVal) (AssetStatus, error) {
	var raw string
	switch val.Type {
	case xdr.ScValTypeScvVec:
		// Soroban unit-variant enums serialize as a 1-element ScvVec containing an ScvSymbol.
		vecPtr, ok := val.GetVec()
		if !ok || vecPtr == nil || *vecPtr == nil || len(*vecPtr) != 1 {
			return "", &RPCError{Method: method, Message: "unexpected enum ScvVec shape from get_status"}
		}
		str, err := decodeScStringOrSymbol((*vecPtr)[0])
		if err != nil {
			return "", &RPCError{Method: method, Message: "invalid enum variant in get_status", Err: err}
		}
		raw = str
	case xdr.ScValTypeScvSymbol, xdr.ScValTypeScvString:
		str, err := decodeScStringOrSymbol(val)
		if err != nil {
			return "", &RPCError{Method: method, Message: "invalid status symbol in get_status", Err: err}
		}
		raw = str
	default:
		return "", &RPCError{
			Method:  method,
			Message: fmt.Sprintf("unexpected return type %s from get_status (expected ScvVec or ScvSymbol)", val.Type),
		}
	}

	status := AssetStatus(raw)
	switch status {
	case StatusIssued, StatusListed, StatusLocked, StatusRetired, StatusInvalidated:
		return status, nil
	default:
		return "", &RPCError{
			Method:  method,
			Message: fmt.Sprintf("unknown asset status %q returned by contract", raw),
		}
	}
}

func decodeScMapKey(val xdr.ScVal) (string, error) {
	return decodeScStringOrSymbol(val)
}

func decodeScStringOrSymbol(val xdr.ScVal) (string, error) {
	switch val.Type {
	case xdr.ScValTypeScvSymbol:
		sym, ok := val.GetSym()
		if !ok {
			return "", fmt.Errorf("failed to read ScvSymbol")
		}
		return string(sym), nil
	case xdr.ScValTypeScvString:
		str, ok := val.GetStr()
		if !ok {
			return "", fmt.Errorf("failed to read ScvString")
		}
		return string(str), nil
	default:
		return "", fmt.Errorf("expected ScvSymbol or ScvString, got %s", val.Type)
	}
}

// MockSorobanClient provides a mock implementation for testing and development
type MockSorobanClient struct {
	tokens map[uint32]*mockToken
	owners map[string][]uint32
}

type mockToken struct {
	owner        string
	status       AssetStatus
	metadata     CreditMetadata
	qualityScore int64
	burned       bool
}

// NewMockSorobanClient creates a mock client with sample data
func NewMockSorobanClient() SorobanClient {
	client := &MockSorobanClient{
		tokens: make(map[uint32]*mockToken),
		owners: make(map[string][]uint32),
	}
	client.seedSampleData()
	return client
}

func (m *MockSorobanClient) isMockClient() bool {
	return true
}

func (m *MockSorobanClient) seedSampleData() {
	sampleOwner := "GDEMO00000000000000000000000000000000000000000000000000"

	sampleTokens := []struct {
		id           uint32
		status       AssetStatus
		vintageYear  uint64
		methodology  uint32
		qualityScore int64
		burned       bool
	}{
		{1, StatusIssued, 2024, 1, 850, false},
		{2, StatusIssued, 2024, 1, 920, false},
		{3, StatusListed, 2024, 2, 780, false},
		{4, StatusRetired, 2023, 1, 890, false},
		{5, StatusRetired, 2023, 1, 850, true},
		{6, StatusLocked, 2024, 3, 910, false},
		{7, StatusIssued, 2025, 1, 950, false},
		{8, StatusInvalidated, 2022, 2, 0, false},
	}

	ownerTokens := make([]uint32, 0, len(sampleTokens))
	for _, t := range sampleTokens {
		m.tokens[t.id] = &mockToken{
			owner:  sampleOwner,
			status: t.status,
			metadata: CreditMetadata{
				ProjectID:     "PROJ-DEMO-001",
				VintageYear:   t.vintageYear,
				MethodologyID: t.methodology,
				GeoHash:       base64.StdEncoding.EncodeToString([]byte("sample-geohash")),
			},
			qualityScore: t.qualityScore,
			burned:       t.burned,
		}
		if !t.burned {
			ownerTokens = append(ownerTokens, t.id)
		}
	}
	m.owners[sampleOwner] = ownerTokens
}

func (m *MockSorobanClient) BalanceOf(ctx context.Context, owner string) (int64, error) {
	tokens, ok := m.owners[owner]
	if !ok {
		return 0, nil
	}
	return int64(len(tokens)), nil
}

func (m *MockSorobanClient) TokensOfOwner(ctx context.Context, owner string) ([]uint32, error) {
	tokens, ok := m.owners[owner]
	if !ok {
		return []uint32{}, nil
	}
	result := make([]uint32, len(tokens))
	copy(result, tokens)
	return result, nil
}

func (m *MockSorobanClient) GetMetadata(ctx context.Context, tokenID uint32) (*CreditMetadata, error) {
	token, ok := m.tokens[tokenID]
	if !ok {
		return nil, fmt.Errorf("token not found: %d", tokenID)
	}
	meta := token.metadata
	return &meta, nil
}

func (m *MockSorobanClient) GetStatus(ctx context.Context, tokenID uint32) (AssetStatus, error) {
	token, ok := m.tokens[tokenID]
	if !ok {
		return "", fmt.Errorf("token not found: %d", tokenID)
	}
	return token.status, nil
}

func (m *MockSorobanClient) GetQualityScore(ctx context.Context, tokenID uint32) (int64, error) {
	token, ok := m.tokens[tokenID]
	if !ok {
		return 0, fmt.Errorf("token not found: %d", tokenID)
	}
	return token.qualityScore, nil
}

func (m *MockSorobanClient) IsBurned(ctx context.Context, tokenID uint32) (bool, error) {
	token, ok := m.tokens[tokenID]
	if !ok {
		return false, fmt.Errorf("token not found: %d", tokenID)
	}
	return token.burned, nil
}

// AddMockToken adds a token to the mock client for testing
func (m *MockSorobanClient) AddMockToken(tokenID uint32, owner string, status AssetStatus, metadata CreditMetadata, qualityScore int64, burned bool) {
	m.tokens[tokenID] = &mockToken{
		owner:        owner,
		status:       status,
		metadata:     metadata,
		qualityScore: qualityScore,
		burned:       burned,
	}
	if !burned {
		m.owners[owner] = append(m.owners[owner], tokenID)
	}
}
