package tokenization

import (
	"context"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/stellar/go/clients/horizonclient"
	"github.com/stellar/go/keypair"
	"github.com/stellar/go/xdr"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func TestStellarClientConstants(t *testing.T) {
	assert.Equal(t, 15, DefaultPollAttempts)
	assert.Equal(t, 2*time.Second, DefaultPollInterval)
	assert.Equal(t, int64(300), int64(MintTransactionTimeoutSeconds))
}

func TestMockMintReturnsTokens(t *testing.T) {
	client := NewMockStellarClient()
	resp, err := client.Mint(context.Background(), MintRequest{
		AssetCode:     "CRB2024",
		AssetIssuer:   "GTESTISSUER",
		Amount:        2,
		BatchSize:     1,
		MethodologyID: 101,
		ProjectID:     uuid.New(),
		VintageYear:   2024,
	})

	require.NoError(t, err)
	require.NotNil(t, resp)
	assert.NotEmpty(t, resp.TransactionHash)
	assert.GreaterOrEqual(t, len(resp.TokenIDs), 1)
}

func TestBuildMetadataValIncludesMethodology(t *testing.T) {
	projectID := uuid.New()
	val, err := buildMetadataVal(MintRequest{
		MethodologyID: 88,
		ProjectID:     projectID,
		VintageYear:   2025,
		Amount:        10,
	})
	require.NoError(t, err)
	require.Equal(t, xdr.ScValTypeScvMap, val.Type)

	entries := val.MustMap()
	foundMethodology := false
	for _, e := range *entries {
		if e.Key.Type == xdr.ScValTypeScvSymbol && string(e.Key.MustSym()) == "methodology_id" {
			foundMethodology = true
			assert.Equal(t, xdr.ScValTypeScvU32, e.Val.Type)
			assert.Equal(t, uint32(88), uint32(e.Val.MustU32()))
		}
	}
	assert.True(t, foundMethodology)
}

func TestScAddressValRejectsInvalidAddress(t *testing.T) {
	_, err := scAddressVal("NOT_A_STELLAR_ADDRESS")
	require.Error(t, err)
}

func TestNewClientFromEnv_UsesResolvedNetworkConfig(t *testing.T) {
	kp, err := keypair.Random()
	require.NoError(t, err)
	t.Setenv("CARBON_ASSET_AUTHORITY_SECRET_KEY", kp.Seed())
	t.Setenv("STELLAR_SECRET_KEY", "")
	t.Setenv("CARBON_ASSET_USE_MOCK", "false")

	client, err := NewClientFromEnv("https://rpc.example.com", "Configured Passphrase", "https://horizon.example.com")
	require.NoError(t, err)
	realClient, ok := client.(*RealStellarClient)
	require.True(t, ok)
	assert.Equal(t, "https://rpc.example.com", realClient.rpcURL)
	assert.Equal(t, "Configured Passphrase", realClient.networkPassphrase)
	horizon, ok := realClient.horizon.(*horizonclient.Client)
	require.True(t, ok)
	assert.Equal(t, "https://horizon.example.com", horizon.HorizonURL)
}

func TestNewClientFromEnv_ProductionRequiresResolvedNetworkConfig(t *testing.T) {
	t.Setenv("CARBON_ASSET_USE_MOCK", "false")
	for _, tt := range []struct {
		name, rpcURL, networkPassphrase, horizonURL, want string
	}{
		{name: "missing RPC URL", networkPassphrase: "pass", horizonURL: "https://horizon.example.com", want: "SOROBAN_RPC_URL"},
		{name: "missing passphrase", rpcURL: "https://rpc.example.com", horizonURL: "https://horizon.example.com", want: "STELLAR_NETWORK_PASSPHRASE"},
		{name: "missing Horizon URL", rpcURL: "https://rpc.example.com", networkPassphrase: "pass", want: "STELLAR_HORIZON_URL"},
	} {
		t.Run(tt.name, func(t *testing.T) {
			_, err := NewClientFromEnv(tt.rpcURL, tt.networkPassphrase, tt.horizonURL)
			require.ErrorContains(t, err, tt.want)
		})
	}
}
