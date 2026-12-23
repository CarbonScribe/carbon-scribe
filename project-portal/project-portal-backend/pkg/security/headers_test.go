package security

import (
	"crypto/tls"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func newHeadersTestRouter(cfg SecurityHeadersConfig) *gin.Engine {
	gin.SetMode(gin.TestMode)
	r := gin.New()
	r.Use(SecurityHeaders(cfg))

	r.GET("/api/v1/ping", func(c *gin.Context) {
		c.JSON(http.StatusOK, gin.H{"message": "pong"})
	})
	r.GET("/api/v1/error", func(c *gin.Context) {
		c.JSON(http.StatusBadRequest, gin.H{"error": "bad request"})
	})
	r.GET("/api/v1/fingerprinted", func(c *gin.Context) {
		c.Header("Server", "nginx/1.25.0")
		c.Header("X-Powered-By", "Express")
		c.JSON(http.StatusOK, gin.H{"ok": true})
	})

	tiles := r.Group("/api/v1/monitoring/ndvi/tile")
	tiles.Use(SecurityHeadersOverride(SecurityHeadersOverrideConfig{
		CrossOriginResourcePolicy: "cross-origin",
		ContentSecurityPolicy:     "default-src 'none'; img-src 'self'; frame-ancestors 'none'",
	}))
	{
		tiles.GET("/:z/:x/:y", func(c *gin.Context) {
			c.Data(http.StatusOK, "image/png", []byte{0x89, 0x50, 0x4e, 0x47})
		})
	}

	downloads := r.Group("/api/v1/documents")
	downloads.Use(SecurityHeadersOverride(SecurityHeadersOverrideConfig{
		ContentSecurityPolicy:     "default-src 'none'; sandbox; frame-ancestors 'none'",
		CrossOriginResourcePolicy: "same-site",
		ContentDisposition:        "attachment",
	}))
	{
		downloads.GET("/:id", func(c *gin.Context) {
			c.Redirect(http.StatusTemporaryRedirect, "https://s3.example.com/presigned")
		})
	}

	return r
}

func TestSecurityHeaders_DefaultHeadersOnResponses(t *testing.T) {
	r := newHeadersTestRouter(SecurityHeadersConfig{IsProduction: false})

	tests := []struct {
		name       string
		path       string
		wantStatus int
	}{
		{name: "JSON success endpoint", path: "/api/v1/ping", wantStatus: http.StatusOK},
		{name: "JSON error endpoint", path: "/api/v1/error", wantStatus: http.StatusBadRequest},
		{name: "server headers stripped", path: "/api/v1/fingerprinted", wantStatus: http.StatusOK},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			req := httptest.NewRequest(http.MethodGet, tc.path, nil)
			w := httptest.NewRecorder()
			r.ServeHTTP(w, req)

			require.Equal(t, tc.wantStatus, w.Code)
			assert.Equal(t, DefaultContentTypeOptions, w.Header().Get("X-Content-Type-Options"))
			assert.Equal(t, DefaultFrameOptions, w.Header().Get("X-Frame-Options"))
			assert.Equal(t, DefaultReferrerPolicy, w.Header().Get("Referrer-Policy"))
			assert.Equal(t, DefaultContentSecurityPolicy, w.Header().Get("Content-Security-Policy"))
			assert.Equal(t, DefaultCrossOriginResourcePolicy, w.Header().Get("Cross-Origin-Resource-Policy"))
			assert.Equal(t, DefaultPermissionsPolicy, w.Header().Get("Permissions-Policy"))
			assert.Empty(t, w.Header().Get("Server"))
			assert.Empty(t, w.Header().Get("X-Powered-By"))
		})
	}
}

func TestSecurityHeaders_HSTSBehaviour(t *testing.T) {
	tests := []struct {
		name        string
		cfg         SecurityHeadersConfig
		setupReq    func(req *http.Request)
		wantHSTS    bool
		wantHSTSVal string
	}{
		{
			name:        "production over plain HTTP still sends HSTS",
			cfg:         SecurityHeadersConfig{IsProduction: true, HSTSOnHTTPS: false},
			setupReq:    func(req *http.Request) {},
			wantHSTS:    true,
			wantHSTSVal: DefaultStrictTransportSecurity,
		},
		{
			name: "production over TLS sends HSTS",
			cfg:  SecurityHeadersConfig{IsProduction: true, HSTSOnHTTPS: true},
			setupReq: func(req *http.Request) {
				req.TLS = &tls.ConnectionState{}
			},
			wantHSTS:    true,
			wantHSTSVal: DefaultStrictTransportSecurity,
		},
		{
			name:     "non-production plain HTTP never sends HSTS even when HSTSOnHTTPS is true",
			cfg:      SecurityHeadersConfig{IsProduction: false, HSTSOnHTTPS: true},
			setupReq: func(req *http.Request) {},
			wantHSTS: false,
		},
		{
			name: "non-production TLS does not send HSTS when HSTSOnHTTPS is false",
			cfg:  SecurityHeadersConfig{IsProduction: false, HSTSOnHTTPS: false},
			setupReq: func(req *http.Request) {
				req.TLS = &tls.ConnectionState{}
			},
			wantHSTS: false,
		},
		{
			name: "non-production X-Forwarded-Proto https does not send HSTS when HSTSOnHTTPS is false",
			cfg:  SecurityHeadersConfig{IsProduction: false, HSTSOnHTTPS: false},
			setupReq: func(req *http.Request) {
				req.Header.Set("X-Forwarded-Proto", "https")
			},
			wantHSTS: false,
		},
		{
			name: "non-production TLS sends HSTS when HSTSOnHTTPS is true",
			cfg:  SecurityHeadersConfig{IsProduction: false, HSTSOnHTTPS: true},
			setupReq: func(req *http.Request) {
				req.TLS = &tls.ConnectionState{}
			},
			wantHSTS:    true,
			wantHSTSVal: DefaultStrictTransportSecurity,
		},
		{
			name: "non-production X-Forwarded-Proto https sends HSTS when HSTSOnHTTPS is true",
			cfg:  SecurityHeadersConfig{IsProduction: false, HSTSOnHTTPS: true},
			setupReq: func(req *http.Request) {
				req.Header.Set("X-Forwarded-Proto", "https, http")
			},
			wantHSTS:    true,
			wantHSTSVal: DefaultStrictTransportSecurity,
		},
		{
			name: "non-production X-Forwarded-Ssl on sends HSTS when HSTSOnHTTPS is true",
			cfg:  SecurityHeadersConfig{IsProduction: false, HSTSOnHTTPS: true},
			setupReq: func(req *http.Request) {
				req.Header.Set("X-Forwarded-Ssl", "on")
			},
			wantHSTS:    true,
			wantHSTSVal: DefaultStrictTransportSecurity,
		},
		{
			name:        "custom HSTS value is respected in production",
			cfg:         SecurityHeadersConfig{IsProduction: true, StrictTransportSecurity: "max-age=63072000; includeSubDomains; preload"},
			setupReq:    func(req *http.Request) {},
			wantHSTS:    true,
			wantHSTSVal: "max-age=63072000; includeSubDomains; preload",
		},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			r := newHeadersTestRouter(tc.cfg)
			req := httptest.NewRequest(http.MethodGet, "/api/v1/ping", nil)
			tc.setupReq(req)
			w := httptest.NewRecorder()
			r.ServeHTTP(w, req)

			require.Equal(t, http.StatusOK, w.Code)
			if tc.wantHSTS {
				assert.Equal(t, tc.wantHSTSVal, w.Header().Get("Strict-Transport-Security"))
			} else {
				assert.Empty(t, w.Header().Get("Strict-Transport-Security"))
			}
		})
	}
}

func TestSecurityHeaders_RouteGroupOverrides(t *testing.T) {
	r := newHeadersTestRouter(SecurityHeadersConfig{IsProduction: true})

	tests := []struct {
		name               string
		path               string
		wantStatus         int
		wantCSP            string
		wantCORP           string
		wantContentDisp    string
		wantHSTS           string
		wantFrameOptions   string
		wantNoSniff        string
	}{
		{
			name:             "NDVI tile route overrides CORP and CSP while keeping global headers",
			path:             "/api/v1/monitoring/ndvi/tile/10/512/384",
			wantStatus:       http.StatusOK,
			wantCSP:          "default-src 'none'; img-src 'self'; frame-ancestors 'none'",
			wantCORP:         "cross-origin",
			wantContentDisp:  "",
			wantHSTS:         DefaultStrictTransportSecurity,
			wantFrameOptions: DefaultFrameOptions,
			wantNoSniff:      DefaultContentTypeOptions,
		},
		{
			name:             "document download route adds sandbox CSP and Content-Disposition",
			path:             "/api/v1/documents/123",
			wantStatus:       http.StatusTemporaryRedirect,
			wantCSP:          "default-src 'none'; sandbox; frame-ancestors 'none'",
			wantCORP:         "same-site",
			wantContentDisp:  "attachment",
			wantHSTS:         DefaultStrictTransportSecurity,
			wantFrameOptions: DefaultFrameOptions,
			wantNoSniff:      DefaultContentTypeOptions,
		},
		{
			name:             "regular API route retains strict API CSP and same-site CORP",
			path:             "/api/v1/ping",
			wantStatus:       http.StatusOK,
			wantCSP:          DefaultContentSecurityPolicy,
			wantCORP:         DefaultCrossOriginResourcePolicy,
			wantContentDisp:  "",
			wantHSTS:         DefaultStrictTransportSecurity,
			wantFrameOptions: DefaultFrameOptions,
			wantNoSniff:      DefaultContentTypeOptions,
		},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			req := httptest.NewRequest(http.MethodGet, tc.path, nil)
			w := httptest.NewRecorder()
			r.ServeHTTP(w, req)

			require.Equal(t, tc.wantStatus, w.Code)
			assert.Equal(t, tc.wantCSP, w.Header().Get("Content-Security-Policy"))
			assert.Equal(t, tc.wantCORP, w.Header().Get("Cross-Origin-Resource-Policy"))
			assert.Equal(t, tc.wantContentDisp, w.Header().Get("Content-Disposition"))
			assert.Equal(t, tc.wantHSTS, w.Header().Get("Strict-Transport-Security"))
			assert.Equal(t, tc.wantFrameOptions, w.Header().Get("X-Frame-Options"))
			assert.Equal(t, tc.wantNoSniff, w.Header().Get("X-Content-Type-Options"))
			assert.Equal(t, DefaultReferrerPolicy, w.Header().Get("Referrer-Policy"))
			assert.Equal(t, DefaultPermissionsPolicy, w.Header().Get("Permissions-Policy"))
		})
	}
}

func TestSecurityHeaders_CustomConfigOverrides(t *testing.T) {
	r := newHeadersTestRouter(SecurityHeadersConfig{
		IsProduction:              false,
		ContentSecurityPolicy:     "default-src 'self'",
		CrossOriginResourcePolicy: "cross-origin",
		FrameOptions:              "SAMEORIGIN",
		ReferrerPolicy:            "strict-origin-when-cross-origin",
		PermissionsPolicy:         "geolocation=()",
		ContentDisposition:        "attachment",
	})

	req := httptest.NewRequest(http.MethodGet, "/api/v1/ping", nil)
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)

	require.Equal(t, http.StatusOK, w.Code)
	assert.Equal(t, "nosniff", w.Header().Get("X-Content-Type-Options"))
	assert.Equal(t, "SAMEORIGIN", w.Header().Get("X-Frame-Options"))
	assert.Equal(t, "strict-origin-when-cross-origin", w.Header().Get("Referrer-Policy"))
	assert.Equal(t, "default-src 'self'", w.Header().Get("Content-Security-Policy"))
	assert.Equal(t, "cross-origin", w.Header().Get("Cross-Origin-Resource-Policy"))
	assert.Equal(t, "geolocation=()", w.Header().Get("Permissions-Policy"))
	assert.Equal(t, "attachment", w.Header().Get("Content-Disposition"))
}
