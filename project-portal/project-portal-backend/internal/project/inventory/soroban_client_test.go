package inventory

import (
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/stellar/go/keypair"
	"github.com/stellar/go/strkey"
	"github.com/stellar/go/xdr"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

const (
	testContractID        = "CAW7LUESK5RWH75W7IL64HYREFM5CPSFASBVVPVO2XOBC6AKHW4WJ6TM"
	testNetworkPassphrase = "Test SDF Network ; September 2015"
)

func mustEncodeScValBase64(t *testing.T, val xdr.ScVal) string {
	t.Helper()
	b64, err := xdr.MarshalBase64(val)
	require.NoError(t, err)
	return b64
}

func makeI128ScVal(t *testing.T, hi int64, lo uint64) xdr.ScVal {
	t.Helper()
	val, err := xdr.NewScVal(xdr.ScValTypeScvI128, xdr.Int128Parts{
		Hi: xdr.Int64(hi),
		Lo: xdr.Uint64(lo),
	})
	require.NoError(t, err)
	return val
}

func makeU32ScVal(t *testing.T, v uint32) xdr.ScVal {
	t.Helper()
	val, err := xdr.NewScVal(xdr.ScValTypeScvU32, xdr.Uint32(v))
	require.NoError(t, err)
	return val
}

func makeU64ScVal(t *testing.T, v uint64) xdr.ScVal {
	t.Helper()
	val, err := xdr.NewScVal(xdr.ScValTypeScvU64, xdr.Uint64(v))
	require.NoError(t, err)
	return val
}

func makeBoolScVal(t *testing.T, b bool) xdr.ScVal {
	t.Helper()
	val, err := xdr.NewScVal(xdr.ScValTypeScvBool, b)
	require.NoError(t, err)
	return val
}

func makeSymScVal(t *testing.T, s string) xdr.ScVal {
	t.Helper()
	val, err := xdr.NewScVal(xdr.ScValTypeScvSymbol, xdr.ScSymbol(s))
	require.NoError(t, err)
	return val
}

func makeStrScVal(t *testing.T, s string) xdr.ScVal {
	t.Helper()
	val, err := xdr.NewScVal(xdr.ScValTypeScvString, xdr.ScString(s))
	require.NoError(t, err)
	return val
}

func makeBytesScVal(t *testing.T, b []byte) xdr.ScVal {
	t.Helper()
	val, err := xdr.NewScVal(xdr.ScValTypeScvBytes, xdr.ScBytes(b))
	require.NoError(t, err)
	return val
}

func makeContractErrorScVal(t *testing.T, code uint32) xdr.ScVal {
	t.Helper()
	scErr, err := xdr.NewScError(xdr.ScErrorTypeSceContract, xdr.Uint32(code))
	require.NoError(t, err)
	val, err := xdr.NewScVal(xdr.ScValTypeScvError, scErr)
	require.NoError(t, err)
	return val
}

func decodeSimulatedInvocation(t *testing.T, rawTx string) *xdr.InvokeContractArgs {
	t.Helper()
	var env xdr.TransactionEnvelope
	require.NoError(t, xdr.SafeUnmarshalBase64(rawTx, &env))
	require.Equal(t, xdr.EnvelopeTypeEnvelopeTypeTx, env.Type)
	tx := env.V1.Tx
	require.Len(t, tx.Operations, 1)
	op := tx.Operations[0]
	require.Equal(t, xdr.OperationTypeInvokeHostFunction, op.Body.Type)
	hostFn := op.Body.InvokeHostFunctionOp.HostFunction
	require.Equal(t, xdr.HostFunctionTypeHostFunctionTypeInvokeContract, hostFn.Type)
	require.NotNil(t, hostFn.InvokeContract)
	return hostFn.InvokeContract
}

func assertContractAddressMatches(t *testing.T, scAddr xdr.ScAddress, expectedContractID string) {
	t.Helper()
	require.Equal(t, xdr.ScAddressTypeScAddressTypeContract, scAddr.Type)
	require.NotNil(t, scAddr.ContractId)
	encoded, err := strkey.Encode(strkey.VersionByteContract, (*scAddr.ContractId)[:])
	require.NoError(t, err)
	assert.Equal(t, expectedContractID, encoded)
}

func newStubRPCServer(t *testing.T, handler func(w http.ResponseWriter, rpcReq rpcRequest, invoke *xdr.InvokeContractArgs)) *httptest.Server {
	t.Helper()
	return httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		require.Equal(t, http.MethodPost, r.Method)
		require.Equal(t, "application/json", r.Header.Get("Content-Type"))

		var req rpcRequest
		require.NoError(t, json.NewDecoder(r.Body).Decode(&req))
		require.Equal(t, "2.0", req.JSONRPC)
		require.Equal(t, "simulateTransaction", req.Method)

		paramsBytes, err := json.Marshal(req.Params)
		require.NoError(t, err)
		var simParams simulateTransactionParams
		require.NoError(t, json.Unmarshal(paramsBytes, &simParams))
		require.NotEmpty(t, simParams.Transaction)

		invoke := decodeSimulatedInvocation(t, simParams.Transaction)
		handler(w, req, invoke)
	}))
}

func writeSimSuccess(t *testing.T, w http.ResponseWriter, val xdr.ScVal) {
	t.Helper()
	b64 := mustEncodeScValBase64(t, val)
	w.Header().Set("Content-Type", "application/json")
	require.NoError(t, json.NewEncoder(w).Encode(map[string]any{
		"jsonrpc": "2.0",
		"id":      1,
		"result": map[string]any{
			"results": []map[string]any{
				{"xdr": b64},
			},
		},
	}))
}

func TestSorobanClient_AllMethodsSuccess(t *testing.T) {
	kp, err := keypair.Random()
	require.NoError(t, err)
	owner := kp.Address()
	geoHashBytes := sha256.Sum256([]byte("project-geo-hash"))
	expectedGeoHash := base64.StdEncoding.EncodeToString(geoHashBytes[:])

	srv := newStubRPCServer(t, func(w http.ResponseWriter, _ rpcRequest, invoke *xdr.InvokeContractArgs) {
		assertContractAddressMatches(t, invoke.ContractAddress, testContractID)

		switch string(invoke.FunctionName) {
		case "balance":
			require.Len(t, invoke.Args, 1)
			require.Equal(t, xdr.ScValTypeScvAddress, invoke.Args[0].Type)
			writeSimSuccess(t, w, makeI128ScVal(t, 0, 42))

		case "tokens_of_owner":
			require.Len(t, invoke.Args, 1)
			require.Equal(t, xdr.ScValTypeScvAddress, invoke.Args[0].Type)
			vec := xdr.ScVec{
				makeU32ScVal(t, 1),
				makeU32ScVal(t, 7),
				makeU32ScVal(t, 19),
			}
			val, err := xdr.NewScVal(xdr.ScValTypeScvVec, &vec)
			require.NoError(t, err)
			writeSimSuccess(t, w, val)

		case "get_metadata":
			require.Len(t, invoke.Args, 1)
			require.Equal(t, xdr.ScValTypeScvU32, invoke.Args[0].Type)
			require.Equal(t, xdr.Uint32(7), invoke.Args[0].MustU32())
			metaMap := xdr.ScMap{
				{Key: makeSymScVal(t, "geo_hash"), Val: makeBytesScVal(t, geoHashBytes[:])},
				{Key: makeSymScVal(t, "max_supply"), Val: makeU32ScVal(t, 1000)},
				{Key: makeSymScVal(t, "methodology_id"), Val: makeU32ScVal(t, 3)},
				{Key: makeSymScVal(t, "project_id"), Val: makeStrScVal(t, "PROJ-123")},
				{Key: makeSymScVal(t, "vintage_year"), Val: makeU64ScVal(t, 2025)},
			}
			val, err := xdr.NewScVal(xdr.ScValTypeScvMap, &metaMap)
			require.NoError(t, err)
			writeSimSuccess(t, w, val)

		case "get_status":
			require.Len(t, invoke.Args, 1)
			require.Equal(t, xdr.Uint32(7), invoke.Args[0].MustU32())
			vec := xdr.ScVec{makeSymScVal(t, "Listed")}
			val, err := xdr.NewScVal(xdr.ScValTypeScvVec, &vec)
			require.NoError(t, err)
			writeSimSuccess(t, w, val)

		case "get_quality_score":
			require.Len(t, invoke.Args, 1)
			require.Equal(t, xdr.Uint32(7), invoke.Args[0].MustU32())
			writeSimSuccess(t, w, makeI128ScVal(t, 0, 945))

		case "is_burned":
			require.Len(t, invoke.Args, 1)
			require.Equal(t, xdr.Uint32(7), invoke.Args[0].MustU32())
			writeSimSuccess(t, w, makeBoolScVal(t, true))

		default:
			t.Fatalf("unexpected contract function: %s", invoke.FunctionName)
		}
	})
	defer srv.Close()

	client := NewSorobanClient(SorobanConfig{
		RPCURL:            srv.URL,
		NetworkPassphrase: testNetworkPassphrase,
		ContractID:        testContractID,
		RequestTimeout:    5 * time.Second,
	})
	ctx := context.Background()

	balance, err := client.BalanceOf(ctx, owner)
	require.NoError(t, err)
	assert.Equal(t, int64(42), balance)

	tokens, err := client.TokensOfOwner(ctx, owner)
	require.NoError(t, err)
	assert.Equal(t, []uint32{1, 7, 19}, tokens)

	meta, err := client.GetMetadata(ctx, 7)
	require.NoError(t, err)
	assert.Equal(t, &CreditMetadata{
		ProjectID:     "PROJ-123",
		VintageYear:   2025,
		MethodologyID: 3,
		GeoHash:       expectedGeoHash,
	}, meta)

	status, err := client.GetStatus(ctx, 7)
	require.NoError(t, err)
	assert.Equal(t, StatusListed, status)

	score, err := client.GetQualityScore(ctx, 7)
	require.NoError(t, err)
	assert.Equal(t, int64(945), score)

	burned, err := client.IsBurned(ctx, 7)
	require.NoError(t, err)
	assert.True(t, burned)
}

func TestSorobanClient_EmptyTokensAndAllAssetStatuses(t *testing.T) {
	kp, err := keypair.Random()
	require.NoError(t, err)

	srv := newStubRPCServer(t, func(w http.ResponseWriter, _ rpcRequest, invoke *xdr.InvokeContractArgs) {
		switch string(invoke.FunctionName) {
		case "tokens_of_owner":
			vec := xdr.ScVec{}
			val, err := xdr.NewScVal(xdr.ScValTypeScvVec, &vec)
			require.NoError(t, err)
			writeSimSuccess(t, w, val)
		case "get_status":
			tokenID := uint32(invoke.Args[0].MustU32())
			statuses := map[uint32]string{
				1: "Issued",
				2: "Listed",
				3: "Locked",
				4: "Retired",
				5: "Invalidated",
			}
			vec := xdr.ScVec{makeSymScVal(t, statuses[tokenID])}
			val, err := xdr.NewScVal(xdr.ScValTypeScvVec, &vec)
			require.NoError(t, err)
			writeSimSuccess(t, w, val)
		}
	})
	defer srv.Close()

	client := NewSorobanClient(SorobanConfig{
		RPCURL:            srv.URL,
		NetworkPassphrase: testNetworkPassphrase,
		ContractID:        testContractID,
	})
	ctx := context.Background()

	tokens, err := client.TokensOfOwner(ctx, kp.Address())
	require.NoError(t, err)
	assert.Empty(t, tokens)
	assert.NotNil(t, tokens)

	for id, want := range map[uint32]AssetStatus{
		1: StatusIssued,
		2: StatusListed,
		3: StatusLocked,
		4: StatusRetired,
		5: StatusInvalidated,
	} {
		got, err := client.GetStatus(ctx, id)
		require.NoError(t, err)
		assert.Equal(t, want, got)
	}
}

func TestSorobanClient_ContractErrorDecoding_AllMethods(t *testing.T) {
	kp, err := keypair.Random()
	require.NoError(t, err)
	owner := kp.Address()

	t.Run("simulateTransaction error string", func(t *testing.T) {
		srv := newStubRPCServer(t, func(w http.ResponseWriter, _ rpcRequest, _ *xdr.InvokeContractArgs) {
			w.Header().Set("Content-Type", "application/json")
			require.NoError(t, json.NewEncoder(w).Encode(map[string]any{
				"jsonrpc": "2.0",
				"id":      1,
				"result": map[string]any{
					"error": "HostError: Error(Contract, #4)",
				},
			}))
		})
		defer srv.Close()

		client := NewSorobanClient(SorobanConfig{
			RPCURL:            srv.URL,
			NetworkPassphrase: testNetworkPassphrase,
			ContractID:        testContractID,
		})
		ctx := context.Background()

		checkContractErr := func(err error, wantMethod string) {
			require.Error(t, err)
			var cErr *ContractError
			require.True(t, errors.As(err, &cErr), "expected *ContractError, got %T: %v", err, err)
			assert.Equal(t, wantMethod, cErr.Method)
			require.NotNil(t, cErr.Code)
			assert.Equal(t, uint32(4), *cErr.Code)
			assert.Equal(t, "TokenNotFound", cErr.Name)
		}

		_, err := client.BalanceOf(ctx, owner)
		checkContractErr(err, "balance")
		_, err = client.TokensOfOwner(ctx, owner)
		checkContractErr(err, "tokens_of_owner")
		_, err = client.GetMetadata(ctx, 99)
		checkContractErr(err, "get_metadata")
		_, err = client.GetStatus(ctx, 99)
		checkContractErr(err, "get_status")
		_, err = client.GetQualityScore(ctx, 99)
		checkContractErr(err, "get_quality_score")
		_, err = client.IsBurned(ctx, 99)
		checkContractErr(err, "is_burned")
	})

	t.Run("ScvError return value", func(t *testing.T) {
		srv := newStubRPCServer(t, func(w http.ResponseWriter, _ rpcRequest, _ *xdr.InvokeContractArgs) {
			writeSimSuccess(t, w, makeContractErrorScVal(t, 12))
		})
		defer srv.Close()

		client := NewSorobanClient(SorobanConfig{
			RPCURL:            srv.URL,
			NetworkPassphrase: testNetworkPassphrase,
			ContractID:        testContractID,
		})

		_, err := client.IsBurned(context.Background(), 5)
		require.Error(t, err)
		var cErr *ContractError
		require.True(t, errors.As(err, &cErr))
		require.NotNil(t, cErr.Code)
		assert.Equal(t, uint32(12), *cErr.Code)
		assert.Equal(t, "TokenAlreadyBurned", cErr.Name)
	})
}

func TestSorobanClient_RPCErrors_AllMethods(t *testing.T) {
	kp, err := keypair.Random()
	require.NoError(t, err)
	owner := kp.Address()

	tests := []struct {
		name      string
		handler   http.HandlerFunc
		assertErr func(t *testing.T, rpcErr *RPCError)
	}{
		{
			name: "HTTP 503",
			handler: func(w http.ResponseWriter, _ *http.Request) {
				w.WriteHeader(http.StatusServiceUnavailable)
			},
			assertErr: func(t *testing.T, rpcErr *RPCError) {
				assert.Equal(t, http.StatusServiceUnavailable, rpcErr.StatusCode)
			},
		},
		{
			name: "JSON-RPC error payload",
			handler: func(w http.ResponseWriter, _ *http.Request) {
				w.Header().Set("Content-Type", "application/json")
				_ = json.NewEncoder(w).Encode(map[string]any{
					"jsonrpc": "2.0",
					"id":      1,
					"error": map[string]any{
						"code":    -32602,
						"message": "invalid transaction xdr",
					},
				})
			},
			assertErr: func(t *testing.T, rpcErr *RPCError) {
				assert.Equal(t, -32602, rpcErr.Code)
				assert.Contains(t, rpcErr.Message, "invalid transaction xdr")
			},
		},
		{
			name: "empty simulation results",
			handler: func(w http.ResponseWriter, _ *http.Request) {
				w.Header().Set("Content-Type", "application/json")
				_ = json.NewEncoder(w).Encode(map[string]any{
					"jsonrpc": "2.0",
					"id":      1,
					"result": map[string]any{
						"results": []any{},
					},
				})
			},
			assertErr: func(t *testing.T, rpcErr *RPCError) {
				assert.Contains(t, rpcErr.Message, "no result XDR")
			},
		},
		{
			name: "malformed result XDR",
			handler: func(w http.ResponseWriter, _ *http.Request) {
				w.Header().Set("Content-Type", "application/json")
				_ = json.NewEncoder(w).Encode(map[string]any{
					"jsonrpc": "2.0",
					"id":      1,
					"result": map[string]any{
						"results": []map[string]any{{"xdr": "%%%not-valid-xdr%%%"}},
					},
				})
			},
			assertErr: func(t *testing.T, rpcErr *RPCError) {
				assert.Contains(t, rpcErr.Message, "decode result XDR")
			},
		},
		{
			name: "unexpected ScVal type",
			handler: func(w http.ResponseWriter, _ *http.Request) {
				val, err := xdr.NewScVal(xdr.ScValTypeScvVoid, nil)
				if err != nil {
					w.WriteHeader(http.StatusInternalServerError)
					return
				}
				b64, _ := xdr.MarshalBase64(val)
				w.Header().Set("Content-Type", "application/json")
				_ = json.NewEncoder(w).Encode(map[string]any{
					"jsonrpc": "2.0",
					"id":      1,
					"result": map[string]any{
						"results": []map[string]any{{"xdr": b64}},
					},
				})
			},
			assertErr: func(t *testing.T, rpcErr *RPCError) {
				assert.Contains(t, rpcErr.Message, "unexpected return type")
			},
		},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			srv := httptest.NewServer(tc.handler)
			defer srv.Close()

			client := NewSorobanClient(SorobanConfig{
				RPCURL:            srv.URL,
				NetworkPassphrase: testNetworkPassphrase,
				ContractID:        testContractID,
			})
			ctx := context.Background()

			check := func(err error) {
				require.Error(t, err)
				var rpcErr *RPCError
				require.True(t, errors.As(err, &rpcErr), "expected *RPCError, got %T: %v", err, err)
				tc.assertErr(t, rpcErr)
			}

			_, err := client.BalanceOf(ctx, owner)
			check(err)
			_, err = client.TokensOfOwner(ctx, owner)
			check(err)
			_, err = client.GetMetadata(ctx, 1)
			check(err)
			_, err = client.GetStatus(ctx, 1)
			check(err)
			_, err = client.GetQualityScore(ctx, 1)
			check(err)
			_, err = client.IsBurned(ctx, 1)
			check(err)
		})
	}
}

func TestSorobanClient_ValidationAndOverflowErrors(t *testing.T) {
	srv := newStubRPCServer(t, func(w http.ResponseWriter, _ rpcRequest, invoke *xdr.InvokeContractArgs) {
		switch string(invoke.FunctionName) {
		case "balance":
			// 2^63 overflows signed int64
			writeSimSuccess(t, w, makeI128ScVal(t, 0, uint64(1)<<63))
		case "get_status":
			vec := xdr.ScVec{makeSymScVal(t, "UnknownStatus")}
			val, err := xdr.NewScVal(xdr.ScValTypeScvVec, &vec)
			require.NoError(t, err)
			writeSimSuccess(t, w, val)
		case "get_metadata":
			metaMap := xdr.ScMap{
				{Key: makeSymScVal(t, "project_id"), Val: makeStrScVal(t, "PROJ-1")},
			}
			val, err := xdr.NewScVal(xdr.ScValTypeScvMap, &metaMap)
			require.NoError(t, err)
			writeSimSuccess(t, w, val)
		}
	})
	defer srv.Close()

	client := NewSorobanClient(SorobanConfig{
		RPCURL:            srv.URL,
		NetworkPassphrase: testNetworkPassphrase,
		ContractID:        testContractID,
	})
	ctx := context.Background()

	_, err := client.BalanceOf(ctx, "not-a-stellar-address")
	var addrErr *InvalidAddressError
	require.True(t, errors.As(err, &addrErr))

	_, err = client.TokensOfOwner(ctx, "bad-address")
	require.True(t, errors.As(err, &addrErr))

	kp, err := keypair.Random()
	require.NoError(t, err)

	_, err = client.BalanceOf(ctx, kp.Address())
	var rpcErr *RPCError
	require.True(t, errors.As(err, &rpcErr))
	assert.Contains(t, rpcErr.Message, "overflows int64")

	_, err = client.GetStatus(ctx, 1)
	require.True(t, errors.As(err, &rpcErr))
	assert.Contains(t, rpcErr.Message, "unknown asset status")

	_, err = client.GetMetadata(ctx, 1)
	require.True(t, errors.As(err, &rpcErr))
	assert.Contains(t, rpcErr.Message, "missing one or more required fields")
}

func TestNewSorobanClientFromConfig(t *testing.T) {
	baseCfg := SorobanConfig{
		RPCURL:            "https://soroban-testnet.stellar.org:443",
		NetworkPassphrase: testNetworkPassphrase,
		ContractID:        testContractID,
	}

	t.Run("defaults to real client in production and development", func(t *testing.T) {
		t.Setenv(InventoryUseMockEnvVar, "")

		for _, isProd := range []bool{true, false} {
			client, err := NewSorobanClientFromConfig(isProd, baseCfg)
			require.NoError(t, err)
			require.NotNil(t, client)
			assert.False(t, IsMockSorobanClient(client))
		}
	})

	t.Run("refuses mock in production via config or env", func(t *testing.T) {
		t.Setenv(InventoryUseMockEnvVar, "true")
		client, err := NewSorobanClientFromConfig(true, baseCfg)
		require.Error(t, err)
		assert.Nil(t, client)
		assert.Contains(t, err.Error(), "not permitted in production")

		t.Setenv(InventoryUseMockEnvVar, "")
		cfgWithMock := baseCfg
		cfgWithMock.UseMock = true
		client, err = NewSorobanClientFromConfig(true, cfgWithMock)
		require.Error(t, err)
		assert.Nil(t, client)
		assert.Contains(t, err.Error(), "not permitted in production")
	})

	t.Run("allows mock outside production when explicitly enabled", func(t *testing.T) {
		t.Setenv(InventoryUseMockEnvVar, "true")
		client, err := NewSorobanClientFromConfig(false, baseCfg)
		require.NoError(t, err)
		require.NotNil(t, client)
		assert.True(t, IsMockSorobanClient(client))
	})

	t.Run("rejects incomplete or invalid real client config", func(t *testing.T) {
		t.Setenv(InventoryUseMockEnvVar, "")

		_, err := NewSorobanClientFromConfig(true, SorobanConfig{NetworkPassphrase: testNetworkPassphrase, ContractID: testContractID})
		require.Error(t, err)
		assert.Contains(t, err.Error(), "RPC URL")

		_, err = NewSorobanClientFromConfig(true, SorobanConfig{RPCURL: baseCfg.RPCURL, ContractID: testContractID})
		require.Error(t, err)
		assert.Contains(t, err.Error(), "network passphrase")

		_, err = NewSorobanClientFromConfig(true, SorobanConfig{RPCURL: baseCfg.RPCURL, NetworkPassphrase: testNetworkPassphrase, ContractID: "INVALID"})
		require.Error(t, err)
		assert.Contains(t, err.Error(), "invalid carbon asset contract ID")
	})
}
