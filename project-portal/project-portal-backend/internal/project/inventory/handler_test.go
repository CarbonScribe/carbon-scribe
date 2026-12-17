package inventory

import (
	"crypto/sha256"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/stellar/go/keypair"
	"github.com/stellar/go/xdr"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func setupInventoryRouter(t *testing.T, client SorobanClient) (*gin.Engine, uuid.UUID) {
	t.Helper()
	gin.SetMode(gin.TestMode)
	db := newExpiryTestDB(t)
	repo := NewRepository(db)
	svc := NewService(repo, client, 5*time.Minute)
	h := NewHandler(svc)

	router := gin.New()
	v1 := router.Group("/api/v1")
	h.RegisterRoutes(v1)

	return router, uuid.New()
}

func TestHandler_MockResponsesIncludeIsMockFlag(t *testing.T) {
	router, projectID := setupInventoryRouter(t, NewMockSorobanClient())

	endpoints := []struct {
		method string
		path   string
	}{
		{http.MethodPost, "/api/v1/projects/" + projectID.String() + "/inventory/sync"},
		{http.MethodGet, "/api/v1/projects/" + projectID.String() + "/inventory/summary"},
		{http.MethodGet, "/api/v1/projects/" + projectID.String() + "/inventory/credits"},
		{http.MethodGet, "/api/v1/projects/" + projectID.String() + "/inventory/credits/active"},
		{http.MethodGet, "/api/v1/projects/" + projectID.String() + "/inventory/credits/retired"},
		{http.MethodGet, "/api/v1/projects/" + projectID.String() + "/inventory/credits/1"},
		{http.MethodGet, "/api/v1/projects/" + projectID.String() + "/inventory/credits/1/metadata"},
	}

	for _, ep := range endpoints {
		req := httptest.NewRequest(ep.method, ep.path, nil)
		rec := httptest.NewRecorder()
		router.ServeHTTP(rec, req)

		require.Equal(t, http.StatusOK, rec.Code, "endpoint %s %s failed: %s", ep.method, ep.path, rec.Body.String())

		var body map[string]any
		require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &body))
		assert.Equal(t, true, body["is_mock"], "expected is_mock=true on %s %s", ep.method, ep.path)
	}
}

func TestHandler_RealClientOmitsIsMockAndSurfaces502OnErrors(t *testing.T) {
	kp, err := keypair.Random()
	require.NoError(t, err)
	owner := kp.Address()
	geoHash := sha256.Sum256([]byte("geo-real"))

	t.Run("real client success omits is_mock", func(t *testing.T) {
		srv := newStubRPCServer(t, func(w http.ResponseWriter, _ rpcRequest, invoke *xdr.InvokeContractArgs) {
			switch string(invoke.FunctionName) {
			case "tokens_of_owner":
				vec := xdr.ScVec{makeU32ScVal(t, 10)}
				val, err := xdr.NewScVal(xdr.ScValTypeScvVec, &vec)
				require.NoError(t, err)
				writeSimSuccess(t, w, val)
			case "get_metadata":
				metaMap := xdr.ScMap{
					{Key: makeSymScVal(t, "project_id"), Val: makeStrScVal(t, "PROJ-REAL")},
					{Key: makeSymScVal(t, "vintage_year"), Val: makeU64ScVal(t, 2026)},
					{Key: makeSymScVal(t, "methodology_id"), Val: makeU32ScVal(t, 2)},
					{Key: makeSymScVal(t, "geo_hash"), Val: makeBytesScVal(t, geoHash[:])},
				}
				val, err := xdr.NewScVal(xdr.ScValTypeScvMap, &metaMap)
				require.NoError(t, err)
				writeSimSuccess(t, w, val)
			case "get_status":
				vec := xdr.ScVec{makeSymScVal(t, "Issued")}
				val, err := xdr.NewScVal(xdr.ScValTypeScvVec, &vec)
				require.NoError(t, err)
				writeSimSuccess(t, w, val)
			case "get_quality_score":
				writeSimSuccess(t, w, makeI128ScVal(t, 0, 900))
			case "is_burned":
				writeSimSuccess(t, w, makeBoolScVal(t, false))
			}
		})
		defer srv.Close()

		client := NewSorobanClient(SorobanConfig{
			RPCURL:            srv.URL,
			NetworkPassphrase: testNetworkPassphrase,
			ContractID:        testContractID,
		})
		router, projectID := setupInventoryRouter(t, client)

		endpoints := []struct {
			method string
			path   string
		}{
			{http.MethodGet, "/api/v1/projects/" + projectID.String() + "/inventory/summary?owner=" + owner},
			{http.MethodGet, "/api/v1/projects/" + projectID.String() + "/inventory/credits?owner=" + owner},
			{http.MethodGet, "/api/v1/projects/" + projectID.String() + "/inventory/credits/10"},
			{http.MethodGet, "/api/v1/projects/" + projectID.String() + "/inventory/credits/10/metadata"},
			{http.MethodPost, "/api/v1/projects/" + projectID.String() + "/inventory/sync?owner=" + owner},
		}

		for _, ep := range endpoints {
			req := httptest.NewRequest(ep.method, ep.path, nil)
			rec := httptest.NewRecorder()
			router.ServeHTTP(rec, req)

			require.Equal(t, http.StatusOK, rec.Code, "endpoint %s %s failed: %s", ep.method, ep.path, rec.Body.String())

			var body map[string]any
			require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &body))
			_, hasIsMock := body["is_mock"]
			assert.False(t, hasIsMock, "real client should omit is_mock on %s %s", ep.method, ep.path)
		}
	})

	t.Run("missing owner in real mode returns 400", func(t *testing.T) {
		client := NewSorobanClient(SorobanConfig{
			RPCURL:            "http://127.0.0.1:1",
			NetworkPassphrase: testNetworkPassphrase,
			ContractID:        testContractID,
		})
		router, projectID := setupInventoryRouter(t, client)

		req := httptest.NewRequest(http.MethodGet, "/api/v1/projects/"+projectID.String()+"/inventory/summary", nil)
		rec := httptest.NewRecorder()
		router.ServeHTTP(rec, req)

		assert.Equal(t, http.StatusBadRequest, rec.Code)
	})

	t.Run("RPC failure returns 502 on all endpoints", func(t *testing.T) {
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
			w.WriteHeader(http.StatusBadGateway)
		}))
		defer srv.Close()

		client := NewSorobanClient(SorobanConfig{
			RPCURL:            srv.URL,
			NetworkPassphrase: testNetworkPassphrase,
			ContractID:        testContractID,
		})
		router, projectID := setupInventoryRouter(t, client)

		paths := []struct {
			method string
			path   string
		}{
			{http.MethodGet, "/api/v1/projects/" + projectID.String() + "/inventory/summary?owner=" + owner},
			{http.MethodGet, "/api/v1/projects/" + projectID.String() + "/inventory/credits?owner=" + owner},
			{http.MethodGet, "/api/v1/projects/" + projectID.String() + "/inventory/credits/active?owner=" + owner},
			{http.MethodGet, "/api/v1/projects/" + projectID.String() + "/inventory/credits/retired?owner=" + owner},
			{http.MethodGet, "/api/v1/projects/" + projectID.String() + "/inventory/credits/10"},
			{http.MethodGet, "/api/v1/projects/" + projectID.String() + "/inventory/credits/10/metadata"},
			{http.MethodPost, "/api/v1/projects/" + projectID.String() + "/inventory/sync?owner=" + owner},
		}

		for _, p := range paths {
			req := httptest.NewRequest(p.method, p.path, nil)
			rec := httptest.NewRecorder()
			router.ServeHTTP(rec, req)

			assert.Equal(t, http.StatusBadGateway, rec.Code, "expected 502 on %s %s, got %d: %s", p.method, p.path, rec.Code, rec.Body.String())
			assert.Contains(t, rec.Body.String(), "soroban RPC error")
		}
	})

	t.Run("contract error returns 502", func(t *testing.T) {
		srv := newStubRPCServer(t, func(w http.ResponseWriter, _ rpcRequest, _ *xdr.InvokeContractArgs) {
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(map[string]any{
				"jsonrpc": "2.0",
				"id":      1,
				"result": map[string]any{
					"error": "HostError: Error(Contract, #4)",
				},
			})
		})
		defer srv.Close()

		client := NewSorobanClient(SorobanConfig{
			RPCURL:            srv.URL,
			NetworkPassphrase: testNetworkPassphrase,
			ContractID:        testContractID,
		})
		router, projectID := setupInventoryRouter(t, client)

		for _, path := range []string{
			"/api/v1/projects/" + projectID.String() + "/inventory/credits/999",
			"/api/v1/projects/" + projectID.String() + "/inventory/credits/999/metadata",
		} {
			req := httptest.NewRequest(http.MethodGet, path, nil)
			rec := httptest.NewRecorder()
			router.ServeHTTP(rec, req)

			assert.Equal(t, http.StatusBadGateway, rec.Code, "expected 502 on %s, got %d: %s", path, rec.Code, rec.Body.String())
			assert.Contains(t, rec.Body.String(), "TokenNotFound")
		}
	})
}
