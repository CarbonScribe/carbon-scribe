package config

import (
	"strings"
	"testing"

	"github.com/stretchr/testify/require"
)

// validEncryptionKeyHex is a 32-byte AES key encoded as hex (64 characters).
const validEncryptionKeyHex = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff"

// validProductionConfig returns a Config that passes Validate in production
// mode. Individual tests mutate the fields they care about.
func validProductionConfig() *Config {
	return &Config{
		DatabaseURL: "postgres://app_rw:s3cr3t-password@db.internal:5432/carbonscribe?sslmode=require",
		Debug:       false,
		Auth: AuthConfig{
			JWTSecret: strings.Repeat("a", MinJWTSecretLength),
		},
		Settings: SettingsConfig{
			EncryptionKeyHex: validEncryptionKeyHex,
		},
		Notifications: NotificationsConfig{
			SMSProvider: "mock",
		},
		Soroban: SorobanConfig{
			RPCURL:            "https://soroban-rpc.mainnet.example.com",
			NetworkPassphrase: "Public Global Stellar Network ; September 2015",
			HorizonURL:        "https://horizon.mainnet.stellar.org",
		},
		CORS: CORSConfig{
			AllowedOrigins: []string{"https://app.carbonscribe.io"},
		},
	}
}

func TestConfig_Validate(t *testing.T) {
	tests := []struct {
		name        string
		mutate      func(*Config)
		wantErr     bool
		errContains []string
	}{
		{
			name:   "fully valid production config passes",
			mutate: func(*Config) {},
		},
		{
			name: "development mode allows the documented defaults",
			mutate: func(c *Config) {
				c.Debug = true
				c.Auth.JWTSecret = DefaultJWTSecret
				c.Settings.EncryptionKeyHex = ""
			},
		},
		{
			name: "missing JWT secret is rejected",
			mutate: func(c *Config) {
				c.Auth.JWTSecret = ""
			},
			wantErr:     true,
			errContains: []string{"JWT_SECRET", "must be set"},
		},
		{
			name: "default JWT secret is rejected in production",
			mutate: func(c *Config) {
				c.Auth.JWTSecret = DefaultJWTSecret
			},
			wantErr:     true,
			errContains: []string{"JWT_SECRET", "insecure default"},
		},
		{
			name: "short JWT secret is rejected",
			mutate: func(c *Config) {
				c.Auth.JWTSecret = "too-short"
			},
			wantErr:     true,
			errContains: []string{"JWT_SECRET", "at least"},
		},
		{
			name: "missing settings encryption key is rejected",
			mutate: func(c *Config) {
				c.Settings.EncryptionKeyHex = ""
			},
			wantErr:     true,
			errContains: []string{"SETTINGS_ENCRYPTION_KEY_HEX", "must be set"},
		},
		{
			name: "malformed settings encryption key is rejected",
			mutate: func(c *Config) {
				c.Settings.EncryptionKeyHex = "not-hex"
			},
			wantErr:     true,
			errContains: []string{"SETTINGS_ENCRYPTION_KEY_HEX", "valid hex"},
		},
		{
			name: "wrong-length settings encryption key is rejected",
			mutate: func(c *Config) {
				c.Settings.EncryptionKeyHex = "0011223344556677" // 8 bytes, not a valid AES key
			},
			wantErr:     true,
			errContains: []string{"SETTINGS_ENCRYPTION_KEY_HEX", "16, 24 or 32-byte"},
		},
		{
			name: "empty database URL is rejected",
			mutate: func(c *Config) {
				c.DatabaseURL = ""
			},
			wantErr:     true,
			errContains: []string{"DATABASE_URL"},
		},
		{
			name: "placeholder database URL is rejected",
			mutate: func(c *Config) {
				c.DatabaseURL = "postgres://user:password@localhost:5432/carbonscribe?sslmode=disable"
			},
			wantErr:     true,
			errContains: []string{"DATABASE_URL", "placeholder"},
		},
		{
			name: "twilio provider without credentials is rejected",
			mutate: func(c *Config) {
				c.Notifications.SMSProvider = "twilio"
			},
			wantErr:     true,
			errContains: []string{"TWILIO_ACCOUNT_SID", "TWILIO_AUTH_TOKEN", "TWILIO_FROM_NUMBER"},
		},
		{
			name: "twilio provider with credentials passes",
			mutate: func(c *Config) {
				c.Notifications.SMSProvider = "twilio"
				c.Notifications.TwilioAccountSID = "AC123"
				c.Notifications.TwilioAuthToken = "token"
				c.Notifications.TwilioFromNumber = "+15550000000"
			},
		},
		{
			name: "empty CORS allowlist is rejected",
			mutate: func(c *Config) {
				c.CORS.AllowedOrigins = nil
			},
			wantErr:     true,
			errContains: []string{"CORS_ALLOWED_ORIGINS", "must be set"},
		},
		{
			name: "wildcard CORS origin is rejected",
			mutate: func(c *Config) {
				c.CORS.AllowedOrigins = []string{"https://app.carbonscribe.io", "*"}
			},
			wantErr:     true,
			errContains: []string{"CORS_ALLOWED_ORIGINS", `"*"`},
		},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			cfg := validProductionConfig()
			tt.mutate(cfg)

			err := cfg.Validate()
			if !tt.wantErr {
				require.NoError(t, err)
				return
			}

			require.Error(t, err)
			for _, want := range tt.errContains {
				require.ErrorContains(t, err, want)
			}
		})
	}
}

// TestLoad_ProductionDefaultsFailValidation verifies the end-to-end path: with
// no JWT_SECRET in the environment, Load falls back to the documented default
// and Validate then refuses to start.
func TestLoad_ProductionDefaultsFailValidation(t *testing.T) {
	t.Setenv("DEBUG", "false")
	t.Setenv("SERVER_MODE", "production")
	t.Setenv("DATABASE_URL", "postgres://app_rw:s3cr3t-password@db.internal:5432/carbonscribe?sslmode=require")
	t.Setenv("JWT_SECRET", "")
	t.Setenv("SETTINGS_ENCRYPTION_KEY_HEX", validEncryptionKeyHex)

	cfg, err := Load()
	require.NoError(t, err)
	require.Equal(t, DefaultJWTSecret, cfg.Auth.JWTSecret)
	require.ErrorContains(t, cfg.Validate(), "JWT_SECRET")
}

// TestLoad_ValidProductionSecretsPassValidation is the happy path: every
// enforced secret is present and non-default.
func TestLoad_ValidProductionSecretsPassValidation(t *testing.T) {
	t.Setenv("DEBUG", "false")
	t.Setenv("SERVER_MODE", "production")
	t.Setenv("DATABASE_URL", "postgres://app_rw:s3cr3t-password@db.internal:5432/carbonscribe?sslmode=require")
	t.Setenv("JWT_SECRET", strings.Repeat("b", MinJWTSecretLength))
	t.Setenv("SETTINGS_ENCRYPTION_KEY_HEX", validEncryptionKeyHex)
	t.Setenv("SOROBAN_RPC_URL", "https://soroban-rpc.mainnet.example.com")
	t.Setenv("STELLAR_NETWORK_PASSPHRASE", "Public Global Stellar Network ; September 2015")
	t.Setenv("STELLAR_HORIZON_URL", "https://horizon.mainnet.stellar.org")
	t.Setenv("CORS_ALLOWED_ORIGINS", "https://app.carbonscribe.io")

	cfg, err := Load()
	require.NoError(t, err)
	require.NoError(t, cfg.Validate())
}

// TestLoad_ProductionWithoutCORSOriginsFailsValidation (#798): production
// mode never falls back to a wildcard allowlist.
func TestLoad_ProductionWithoutCORSOriginsFailsValidation(t *testing.T) {
	t.Setenv("DEBUG", "false")
	t.Setenv("SERVER_MODE", "production")
	t.Setenv("DATABASE_URL", "postgres://app_rw:s3cr3t-password@db.internal:5432/carbonscribe?sslmode=require")
	t.Setenv("JWT_SECRET", strings.Repeat("b", MinJWTSecretLength))
	t.Setenv("SETTINGS_ENCRYPTION_KEY_HEX", validEncryptionKeyHex)
	t.Setenv("SOROBAN_RPC_URL", "https://soroban-rpc.mainnet.example.com")
	t.Setenv("STELLAR_NETWORK_PASSPHRASE", "Public Global Stellar Network ; September 2015")
	t.Setenv("STELLAR_HORIZON_URL", "https://horizon.mainnet.stellar.org")
	t.Setenv("CORS_ALLOWED_ORIGINS", "")

	cfg, err := Load()
	require.NoError(t, err)
	require.Empty(t, cfg.CORS.AllowedOrigins, "production must not fall back to a wildcard default")

	err = cfg.Validate()
	require.Error(t, err)
	require.ErrorContains(t, err, "CORS_ALLOWED_ORIGINS")
}

// TestLoad_DevelopmentCORSDefaultApplies (#798): development mode keeps the
// documented localhost defaults when unset.
func TestLoad_DevelopmentCORSDefaultApplies(t *testing.T) {
	t.Setenv("DEBUG", "true")
	t.Setenv("SERVER_MODE", "development")
	t.Setenv("DATABASE_URL", "postgres://user:password@localhost:5432/carbonscribe?sslmode=disable")
	t.Setenv("CORS_ALLOWED_ORIGINS", "")

	cfg, err := Load()
	require.NoError(t, err)
	require.Equal(t, strings.Split(DefaultDevCORSOrigins, ","), cfg.CORS.AllowedOrigins)
}

// TestLoad_CORSConfiguredValueIsNeverOverridden confirms an explicitly
// configured allowlist is used as-is rather than always defaulting in
// development regardless of what's set.
func TestLoad_CORSConfiguredValueIsNeverOverridden(t *testing.T) {
	t.Setenv("DEBUG", "true")
	t.Setenv("SERVER_MODE", "development")
	t.Setenv("DATABASE_URL", "postgres://user:password@localhost:5432/carbonscribe?sslmode=disable")
	t.Setenv("CORS_ALLOWED_ORIGINS", "https://custom.example.com")

	cfg, err := Load()
	require.NoError(t, err)
	require.Equal(t, []string{"https://custom.example.com"}, cfg.CORS.AllowedOrigins)
}

// TestLoad_MalformedCORSOriginFailsToLoad (#798): a malformed origin (one
// that could never match a real browser Origin header) fails fast at Load,
// in every mode, rather than silently never matching anything.
func TestLoad_MalformedCORSOriginFailsToLoad(t *testing.T) {
	t.Setenv("DEBUG", "true")
	t.Setenv("SERVER_MODE", "development")
	t.Setenv("DATABASE_URL", "postgres://user:password@localhost:5432/carbonscribe?sslmode=disable")
	t.Setenv("CORS_ALLOWED_ORIGINS", "https://app.example.com/some/path")

	_, err := Load()
	require.Error(t, err)
	require.ErrorContains(t, err, "CORS_ALLOWED_ORIGINS")
}

// TestLoad_ProductionWithoutSorobanConfigFailsValidation (#794): production
// mode never falls back to the testnet RPC URL/passphrase.
func TestLoad_ProductionWithoutSorobanConfigFailsValidation(t *testing.T) {
	t.Setenv("DEBUG", "false")
	t.Setenv("SERVER_MODE", "production")
	t.Setenv("DATABASE_URL", "postgres://app_rw:s3cr3t-password@db.internal:5432/carbonscribe?sslmode=require")
	t.Setenv("JWT_SECRET", strings.Repeat("b", MinJWTSecretLength))
	t.Setenv("SETTINGS_ENCRYPTION_KEY_HEX", validEncryptionKeyHex)
	t.Setenv("SOROBAN_RPC_URL", "")
	t.Setenv("STELLAR_NETWORK_PASSPHRASE", "")

	cfg, err := Load()
	require.NoError(t, err)
	require.Empty(t, cfg.Soroban.RPCURL, "production must not fall back to a testnet default")
	require.Empty(t, cfg.Soroban.NetworkPassphrase, "production must not fall back to a testnet default")
	require.Empty(t, cfg.Soroban.HorizonURL, "production must not fall back to a testnet default")

	err = cfg.Validate()
	require.Error(t, err)
	require.ErrorContains(t, err, "SOROBAN_RPC_URL")
	require.ErrorContains(t, err, "STELLAR_NETWORK_PASSPHRASE")
	require.ErrorContains(t, err, "STELLAR_HORIZON_URL")
}

// TestLoad_DevelopmentSorobanDefaultsApply (#794): development mode keeps
// the documented testnet defaults when unset.
func TestLoad_DevelopmentSorobanDefaultsApply(t *testing.T) {
	t.Setenv("DEBUG", "true")
	t.Setenv("SERVER_MODE", "development")
	t.Setenv("DATABASE_URL", "postgres://user:password@localhost:5432/carbonscribe?sslmode=disable")
	t.Setenv("SOROBAN_RPC_URL", "")
	t.Setenv("STELLAR_NETWORK_PASSPHRASE", "")

	cfg, err := Load()
	require.NoError(t, err)
	require.Equal(t, DefaultSorobanTestnetRPCURL, cfg.Soroban.RPCURL)
	require.Equal(t, DefaultTestnetPassphrase, cfg.Soroban.NetworkPassphrase)
	require.Equal(t, DefaultHorizonTestnetURL, cfg.Soroban.HorizonURL)
}

// TestLoad_SorobanConfiguredValueIsNeverOverridden confirms an explicitly
// configured value is used as-is, in both modes, rather than always
// defaulting in development regardless of what's set.
func TestLoad_SorobanConfiguredValueIsNeverOverridden(t *testing.T) {
	t.Setenv("DEBUG", "true")
	t.Setenv("SERVER_MODE", "development")
	t.Setenv("DATABASE_URL", "postgres://user:password@localhost:5432/carbonscribe?sslmode=disable")
	t.Setenv("SOROBAN_RPC_URL", "https://custom-rpc.example.com")
	t.Setenv("STELLAR_NETWORK_PASSPHRASE", "Custom Passphrase")
	t.Setenv("STELLAR_HORIZON_URL", "https://horizon.custom.example.com")

	cfg, err := Load()
	require.NoError(t, err)
	require.Equal(t, "https://custom-rpc.example.com", cfg.Soroban.RPCURL)
	require.Equal(t, "Custom Passphrase", cfg.Soroban.NetworkPassphrase)
	require.Equal(t, "https://horizon.custom.example.com", cfg.Soroban.HorizonURL)
}

// TestLoad_DevelopmentDefaultsPassValidation confirms local development can
// still boot with the documented defaults.
func TestLoad_DevelopmentDefaultsPassValidation(t *testing.T) {
	t.Setenv("DEBUG", "true")
	t.Setenv("SERVER_MODE", "development")
	t.Setenv("DATABASE_URL", "postgres://user:password@localhost:5432/carbonscribe?sslmode=disable")
	t.Setenv("JWT_SECRET", "")
	t.Setenv("SETTINGS_ENCRYPTION_KEY_HEX", "")

	cfg, err := Load()
	require.NoError(t, err)
	require.Equal(t, DefaultJWTSecret, cfg.Auth.JWTSecret)
	require.NoError(t, cfg.Validate())
}

func TestLoad_SecurityHSTSOnHTTPSConfig(t *testing.T) {
	t.Setenv("DEBUG", "true")
	t.Setenv("SERVER_MODE", "development")
	t.Setenv("DATABASE_URL", "postgres://user:password@localhost:5432/carbonscribe?sslmode=disable")

	t.Setenv("SECURITY_HSTS_ON_HTTPS", "")
	cfg, err := Load()
	require.NoError(t, err)
	require.True(t, cfg.Security.HSTSOnHTTPS)

	t.Setenv("SECURITY_HSTS_ON_HTTPS", "false")
	cfg, err = Load()
	require.NoError(t, err)
	require.False(t, cfg.Security.HSTSOnHTTPS)
}

func TestLoad_InventoryUseMockValidation(t *testing.T) {
	t.Setenv("DEBUG", "false")
	t.Setenv("SERVER_MODE", "production")
	t.Setenv("DATABASE_URL", "postgres://app_rw:s3cr3t-password@db.internal:5432/carbonscribe?sslmode=require")
	t.Setenv("JWT_SECRET", strings.Repeat("b", MinJWTSecretLength))
	t.Setenv("SETTINGS_ENCRYPTION_KEY_HEX", validEncryptionKeyHex)
	t.Setenv("SOROBAN_RPC_URL", "https://soroban-rpc.mainnet.example.com")
	t.Setenv("STELLAR_NETWORK_PASSPHRASE", "Public Global Stellar Network ; September 2015")
	t.Setenv("CORS_ALLOWED_ORIGINS", "https://app.carbonscribe.io")
	t.Setenv("CARBON_ASSET_CONTRACT_ID", "CAW7LUESK5RWH75W7IL64HYREFM5CPSFASBVVPVO2XOBC6AKHW4WJ6TM")
	t.Setenv("INVENTORY_USE_MOCK", "true")

	cfg, err := Load()
	require.NoError(t, err)
	require.True(t, cfg.Soroban.InventoryUseMock)
	require.Equal(t, "CAW7LUESK5RWH75W7IL64HYREFM5CPSFASBVVPVO2XOBC6AKHW4WJ6TM", cfg.Soroban.CarbonAssetContract)
	require.ErrorContains(t, cfg.Validate(), "INVENTORY_USE_MOCK")

	t.Setenv("DEBUG", "true")
	t.Setenv("SERVER_MODE", "development")
	cfg, err = Load()
	require.NoError(t, err)
	require.True(t, cfg.Soroban.InventoryUseMock)
	require.NoError(t, cfg.Validate())
}
