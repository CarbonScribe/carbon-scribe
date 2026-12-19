package methodology

import (
	"testing"
	"time"

	"github.com/stellar/go/keypair"
	"github.com/stellar/go/xdr"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func TestMethodologyContractClientConstants(t *testing.T) {
	assert.Equal(t, 1000, DefaultMethodologyMockStartToken)
	assert.Equal(t, 15, DefaultPollAttempts)
	assert.Equal(t, 2*time.Second, DefaultPollInterval)
	assert.Equal(t, int64(300), int64(MintTransactionTimeoutSeconds))
}

func TestBuildMethodologyMetaVal(t *testing.T) {
	val, err := buildMethodologyMetaVal(MethodologyMeta{
		Name:             "Improved Forest Management",
		Version:          "VM0042 v2.1",
		Registry:         "VERRA",
		RegistryLink:     "https://verra.org",
		IssuingAuthority: "GB7BDSZU2Y27LYNLALKKALB52WS2IZWYBDGY6EQBLEED3TJOCVMZRH7H",
	})

	require.NoError(t, err)
	require.Equal(t, xdr.ScValTypeScvMap, val.Type)
	entries := *val.MustMap()
	require.Len(t, entries, 6)
	assert.Equal(t, "ipfs_cid", string(entries[0].Key.MustSym()))
	assert.Equal(t, xdr.ScValTypeScvVoid, entries[0].Val.Type)
	assert.Equal(t, "issuing_authority", string(entries[1].Key.MustSym()))
	assert.Equal(t, xdr.ScValTypeScvAddress, entries[1].Val.Type)
	assert.Equal(t, "name", string(entries[2].Key.MustSym()))
	assert.Equal(t, "Improved Forest Management", string(entries[2].Val.MustStr()))
}

func TestExtractMintTokenIDFromEvents(t *testing.T) {
	mintTopic, err := xdr.NewScVal(xdr.ScValTypeScvSymbol, xdr.ScSymbol("mint"))
	require.NoError(t, err)
	voidTopic, err := xdr.NewScVal(xdr.ScValTypeScvVoid, nil)
	require.NoError(t, err)

	tokenID, err := extractMintTokenIDFromEvents([]xdr.ContractEvent{
		{
			Type: xdr.ContractEventTypeContract,
			Body: xdr.ContractEventBody{
				V: 0,
				V0: &xdr.ContractEventV0{
					Topics: []xdr.ScVal{mintTopic, u32Val(17)},
					Data:   voidTopic,
				},
			},
		},
	})

	require.NoError(t, err)
	assert.Equal(t, 17, tokenID)
}

func TestNewContractClientFromEnv_UsesResolvedNetworkConfig(t *testing.T) {
	kp, err := keypair.Random()
	require.NoError(t, err)
	t.Setenv("METHODOLOGY_AUTHORITY_SECRET_KEY", kp.Seed())
	t.Setenv("STELLAR_SECRET_KEY", "")
	t.Setenv("METHODOLOGY_USE_MOCK", "false")

	client, err := NewContractClientFromEnv("https://rpc.example.com", "Configured Passphrase")
	require.NoError(t, err)
	realClient, ok := client.(*realContractClient)
	require.True(t, ok)
	assert.Equal(t, "https://rpc.example.com", realClient.rpcURL)
	assert.Equal(t, "Configured Passphrase", realClient.networkPassphrase)
}

func TestNewContractClientFromEnv_ProductionRequiresResolvedNetworkConfig(t *testing.T) {
	t.Setenv("METHODOLOGY_USE_MOCK", "false")
	for _, tt := range []struct {
		name, rpcURL, networkPassphrase, want string
	}{
		{name: "missing RPC URL", networkPassphrase: "pass", want: "SOROBAN_RPC_URL"},
		{name: "missing passphrase", rpcURL: "https://rpc.example.com", want: "STELLAR_NETWORK_PASSPHRASE"},
	} {
		t.Run(tt.name, func(t *testing.T) {
			_, err := NewContractClientFromEnv(tt.rpcURL, tt.networkPassphrase)
			require.ErrorContains(t, err, tt.want)
		})
	}
}

func TestExtractCapsFromNestedPayload(t *testing.T) {
	maxSupply, perProject, perVintage, ok := extractCaps(map[string]any{
		"limits": map[string]any{"supplyCap": "5000", "projectCap": 250},
	})
	require.True(t, ok)
	assert.Equal(t, int64(5000), maxSupply)
	require.NotNil(t, perProject)
	assert.Equal(t, int64(250), *perProject)
	assert.Nil(t, perVintage)
}

func TestExtractCapsFromFlatPayload(t *testing.T) {
	maxSupply, perProject, perVintage, ok := extractCaps(map[string]any{
		"max_supply":      1000,
		"cap_per_project": 300,
		"cap_per_vintage": 120,
	})
	require.True(t, ok)
	assert.Equal(t, int64(1000), maxSupply)
	require.NotNil(t, perProject)
	require.NotNil(t, perVintage)
	assert.Equal(t, int64(300), *perProject)
	assert.Equal(t, int64(120), *perVintage)
}

func TestParseInt64Variants(t *testing.T) {
	value, ok := parseInt64("42")
	require.True(t, ok)
	assert.Equal(t, int64(42), value)
	value, ok = parseInt64(float64(19))
	require.True(t, ok)
	assert.Equal(t, int64(19), value)
	_, ok = parseInt64(struct{}{})
	assert.False(t, ok)
}

func TestScValToAnyMapRoundTrip(t *testing.T) {
	key, err := xdr.NewScVal(xdr.ScValTypeScvSymbol, xdr.ScSymbol("max_supply"))
	require.NoError(t, err)
	value, err := xdr.NewScVal(xdr.ScValTypeScvU32, xdr.Uint32(123))
	require.NoError(t, err)
	entries := xdr.ScMap{{Key: key, Val: value}}
	mapValue, err := xdr.NewScVal(xdr.ScValTypeScvMap, &entries)
	require.NoError(t, err)

	result, ok := scValToAny(mapValue).(map[string]any)
	require.True(t, ok)
	assert.Equal(t, int64(123), result["max_supply"])
}
