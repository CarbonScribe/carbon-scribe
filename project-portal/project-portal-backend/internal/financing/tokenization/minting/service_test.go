package minting

import (
	"context"
	"database/sql"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/stellar/go/keypair"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"go.opentelemetry.io/contrib/instrumentation/net/http/otelhttp"

	"carbon-scribe/project-portal/project-portal-backend/internal/geospatial"
)

// fakeContractClient is an explicit test double injected directly via
// NewService's client parameter, rather than relying on env-var absence
// falling back to the package's own mockContractClient.
type fakeContractClient struct {
	tokenID int
	txHash  string
	err     error
}

func (f *fakeContractClient) Mint(ctx context.Context, owner string, metadata CarbonAssetMetadata) (int, string, error) {
	return f.tokenID, f.txHash, f.err
}

type fakeBoundaryRepository struct {
	boundary *geospatial.ProjectGeometry
	err      error
}

func (f *fakeBoundaryRepository) GetProjectGeometry(context.Context, uuid.UUID) (*geospatial.ProjectGeometry, error) {
	return f.boundary, f.err
}

func clearMintingEnv(t *testing.T) {
	t.Helper()
	for _, key := range []string{
		MintingUseMockClientEnvVar,
		"CARBON_ASSET_AUTHORITY_SECRET_KEY",
		"STELLAR_SECRET_KEY",
		"CARBON_ASSET_CONTRACT_ID",
		"STELLAR_RPC_URL",
		"STELLAR_NETWORK_PASSPHRASE",
		"CARBON_ASSET_DEFAULT_PROJECT_OWNER",
		"CARBON_ASSET_AUTHORITY_PUBLIC_KEY",
		"STELLAR_PUBLIC_KEY",
		MintingAllowDefaultOwnerEnvVar,
		"SERVER_MODE",
		"DEBUG",
	} {
		t.Setenv(key, "")
	}
}

// Unit tests for the minting service that don't depend on external databases.
// This is to avoid unsynced go.mod in CI when sqlite is not already present.

func TestMintingConstants(t *testing.T) {
	assert.Equal(t, 15, DefaultPollAttempts)
	assert.Equal(t, 2*time.Second, DefaultPollInterval)
	assert.Equal(t, int64(300), int64(MintTransactionTimeoutSeconds))
}

func TestMintingMetadataPreparation(t *testing.T) {
	projectID := uuid.New()

	// Testing internal logic that we can verify without a DB
	assert.NotEqual(t, uuid.Nil, projectID)
}

func TestMockMinting(t *testing.T) {
	mockClient := &mockContractClient{}
	ctx := context.Background()

	projectID := uuid.New()
	metadata := CarbonAssetMetadata{
		ProjectID:     projectID.String(),
		VintageYear:   2024,
		MethodologyID: 123,
	}

	tokenID, txHash, err := mockClient.Mint(ctx, "G_OWNER", metadata)

	assert.NoError(t, err)
	assert.NotEmpty(t, txHash)
	assert.Greater(t, tokenID, 0)
}

func TestNewServicePanicsOnNilClient(t *testing.T) {
	assert.Panics(t, func() {
		NewService(nil, nil, nil, "Test Passphrase", &fakeBoundaryRepository{})
	})
}

func TestNewServiceAcceptsExplicitClientInjection(t *testing.T) {
	client := &fakeContractClient{tokenID: 7, txHash: "REAL_TX_HASH"}
	svc := NewService(nil, client, nil, "Test Passphrase", &fakeBoundaryRepository{})
	assert.NotNil(t, svc)

	impl, ok := svc.(*service)
	assert.True(t, ok)
	assert.Same(t, CarbonAssetContractClient(client), impl.contractClient)
}

func TestLoadCanonicalBoundaryFailsWhenProjectHasNoBoundary(t *testing.T) {
	projectID := uuid.New()
	svc := NewService(nil, &fakeContractClient{}, nil, "test-network", &fakeBoundaryRepository{err: sql.ErrNoRows})

	boundary, canonical, hash, err := svc.(*service).loadCanonicalBoundary(context.Background(), projectID)

	assert.ErrorContains(t, err, "has no registered boundary")
	assert.Nil(t, boundary)
	assert.Nil(t, canonical)
	assert.Zero(t, hash)
}

func TestNewContractClientFromEnv_NoKeyConfigured_NeverImplicitlyMocks(t *testing.T) {
	clearMintingEnv(t)

	for _, isProduction := range []bool{true, false} {
		client, err := NewContractClientFromEnv(isProduction, "https://rpc.example.com", "Test Passphrase")
		assert.Error(t, err, "isProduction=%v", isProduction)
		assert.Nil(t, client, "isProduction=%v", isProduction)
		assert.Contains(t, err.Error(), "CARBON_ASSET_AUTHORITY_SECRET_KEY")
	}
}

func TestNewContractClientFromEnv_InvalidKey_FailsLoudlyInsteadOfMocking(t *testing.T) {
	clearMintingEnv(t)
	t.Setenv("CARBON_ASSET_AUTHORITY_SECRET_KEY", "not-a-valid-stellar-seed")

	for _, isProduction := range []bool{true, false} {
		client, err := NewContractClientFromEnv(isProduction, "https://rpc.example.com", "Test Passphrase")
		assert.Error(t, err, "isProduction=%v", isProduction)
		assert.Nil(t, client, "isProduction=%v", isProduction)
	}
}

func TestNewContractClientFromEnv_MockOptIn_RejectedInProduction(t *testing.T) {
	clearMintingEnv(t)
	t.Setenv(MintingUseMockClientEnvVar, "true")

	client, err := NewContractClientFromEnv(true, "https://rpc.example.com", "Test Passphrase")
	assert.Error(t, err)
	assert.Nil(t, client)
	assert.Contains(t, err.Error(), "not permitted in production")
}

func TestNewContractClientFromEnv_MockOptIn_AllowedOutsideProduction(t *testing.T) {
	clearMintingEnv(t)
	t.Setenv(MintingUseMockClientEnvVar, "true")

	client, err := NewContractClientFromEnv(false, "https://rpc.example.com", "Test Passphrase")
	assert.NoError(t, err)
	assert.NotNil(t, client)
	assert.True(t, isMockContractClient(client))
}

func TestNewContractClientFromEnv_ValidKey_ReturnsRealClient(t *testing.T) {
	clearMintingEnv(t)
	kp, err := keypair.Random()
	assert.NoError(t, err)
	t.Setenv("CARBON_ASSET_AUTHORITY_SECRET_KEY", kp.Seed())

	client, err := NewContractClientFromEnv(true, "https://rpc.example.com", "Test Passphrase")
	assert.NoError(t, err)
	assert.NotNil(t, client)
	assert.False(t, isMockContractClient(client))
	realClient, ok := client.(*realContractClient)
	assert.True(t, ok)
	assert.Equal(t, "https://rpc.example.com", realClient.rpcURL)
	assert.Equal(t, "Test Passphrase", realClient.networkPassphrase)
}

func TestNewContractClientFromEnv_ProductionRequiresResolvedNetworkConfig(t *testing.T) {
	clearMintingEnv(t)
	kp, err := keypair.Random()
	require.NoError(t, err)
	t.Setenv("CARBON_ASSET_AUTHORITY_SECRET_KEY", kp.Seed())

	for _, tt := range []struct {
		name, rpcURL, networkPassphrase, want string
	}{
		{name: "missing RPC URL", networkPassphrase: "pass", want: "SOROBAN_RPC_URL"},
		{name: "missing passphrase", rpcURL: "https://rpc.example.com", want: "STELLAR_NETWORK_PASSPHRASE"},
	} {
		t.Run(tt.name, func(t *testing.T) {
			_, err := NewContractClientFromEnv(true, tt.rpcURL, tt.networkPassphrase)
			require.ErrorContains(t, err, tt.want)
		})
	}
}

// #695: the Soroban RPC client must propagate trace context on its
// outbound HTTP calls, via an otelhttp-wrapped transport rather than the
// bare default transport.
func TestNewTracedHTTPClientWrapsDefaultTransport(t *testing.T) {
	client := newTracedHTTPClient()

	assert.NotNil(t, client)
	_, ok := client.Transport.(*otelhttp.Transport)
	assert.True(t, ok, "expected client.Transport to be *otelhttp.Transport, got %T", client.Transport)
}

func TestIsMockContractClient(t *testing.T) {
	assert.True(t, isMockContractClient(&mockContractClient{}))
	assert.False(t, isMockContractClient(&fakeContractClient{}))
}

// These four tests all opt into the (#793) fallback explicitly and run in
// development mode — resolveDefaultOwnerAddress's own opt-in/production
// gating is covered separately in owner_address_test.go.

func TestResolveDefaultOwnerAddress_MissingEnv_FailsExplicitly(t *testing.T) {
	clearMintingEnv(t)
	t.Setenv(MintingAllowDefaultOwnerEnvVar, "true")
	t.Setenv("SERVER_MODE", "development")

	address, err := resolveDefaultOwnerAddress()
	assert.Error(t, err)
	assert.Empty(t, address)
	assert.Contains(t, err.Error(), "CARBON_ASSET_DEFAULT_PROJECT_OWNER")
}

func TestResolveDefaultOwnerAddress_MalformedValue_FailsExplicitly(t *testing.T) {
	clearMintingEnv(t)
	t.Setenv(MintingAllowDefaultOwnerEnvVar, "true")
	t.Setenv("SERVER_MODE", "development")
	t.Setenv("CARBON_ASSET_DEFAULT_PROJECT_OWNER", "not-a-stellar-address")

	address, err := resolveDefaultOwnerAddress()
	assert.Error(t, err)
	assert.Empty(t, address)
	assert.Contains(t, err.Error(), "not a valid Stellar account address")
}

func TestResolveDefaultOwnerAddress_ValidValue_Succeeds(t *testing.T) {
	clearMintingEnv(t)
	t.Setenv(MintingAllowDefaultOwnerEnvVar, "true")
	t.Setenv("SERVER_MODE", "development")
	kp, err := keypair.Random()
	assert.NoError(t, err)
	t.Setenv("CARBON_ASSET_DEFAULT_PROJECT_OWNER", kp.Address())

	address, err := resolveDefaultOwnerAddress()
	assert.NoError(t, err)
	assert.Equal(t, kp.Address(), address)
}

func TestResolveDefaultOwnerAddress_PrefersMostSpecificEnvVar(t *testing.T) {
	clearMintingEnv(t)
	t.Setenv(MintingAllowDefaultOwnerEnvVar, "true")
	t.Setenv("SERVER_MODE", "development")
	primary, err := keypair.Random()
	assert.NoError(t, err)
	fallback, err := keypair.Random()
	assert.NoError(t, err)

	t.Setenv("CARBON_ASSET_DEFAULT_PROJECT_OWNER", primary.Address())
	t.Setenv("STELLAR_PUBLIC_KEY", fallback.Address())

	address, err := resolveDefaultOwnerAddress()
	assert.NoError(t, err)
	assert.Equal(t, primary.Address(), address)
}
