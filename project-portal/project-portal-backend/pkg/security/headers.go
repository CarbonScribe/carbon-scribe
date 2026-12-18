package security

import (
	"bufio"
	"net"
	"net/http"
	"strings"

	"github.com/gin-gonic/gin"
)

const (
	// DefaultContentTypeOptions prevents browsers from MIME-sniffing responses
	// away from the declared Content-Type.
	DefaultContentTypeOptions = "nosniff"

	// DefaultFrameOptions denies framing in legacy user agents that predate
	// CSP frame-ancestors.
	DefaultFrameOptions = "DENY"

	// DefaultReferrerPolicy prevents leaking API URLs or tokens via Referer.
	DefaultReferrerPolicy = "no-referrer"

	// DefaultContentSecurityPolicy is a strict API-appropriate CSP that blocks
	// active content and framing.
	DefaultContentSecurityPolicy = "default-src 'none'; frame-ancestors 'none'"

	// DefaultCrossOriginResourcePolicy restricts cross-origin embedding of
	// API responses by default.
	DefaultCrossOriginResourcePolicy = "same-site"

	// DefaultPermissionsPolicy disables browser-side powerful features across
	// every API response.
	DefaultPermissionsPolicy = "accelerometer=(), autoplay=(), camera=(), display-capture=(), encrypted-media=(), fullscreen=(), geolocation=(), gyroscope=(), magnetometer=(), microphone=(), midi=(), payment=(), picture-in-picture=(), publickey-credentials-get=(), screen-wake-lock=(), usb=(), xr-spatial-tracking=()"

	// DefaultStrictTransportSecurity enforces HTTPS for one year including
	// subdomains when HSTS is active.
	DefaultStrictTransportSecurity = "max-age=31536000; includeSubDomains"
)

// SecurityHeadersConfig configures the global SecurityHeaders Gin middleware.
// Unset string fields fall back to strict API-appropriate defaults.
type SecurityHeadersConfig struct {
	// IsProduction enables Strict-Transport-Security on all responses, even
	// when TLS is terminated upstream at a load balancer or reverse proxy.
	IsProduction bool

	// HSTSOnHTTPS, when true, also sends Strict-Transport-Security when the
	// request itself arrived over TLS (r.TLS != nil) or via an HTTPS proxy
	// (X-Forwarded-Proto: https), even when IsProduction is false.
	HSTSOnHTTPS bool

	// StrictTransportSecurity overrides DefaultStrictTransportSecurity when non-empty.
	StrictTransportSecurity string

	// ContentSecurityPolicy overrides DefaultContentSecurityPolicy when non-empty.
	ContentSecurityPolicy string

	// CrossOriginResourcePolicy overrides DefaultCrossOriginResourcePolicy when non-empty.
	CrossOriginResourcePolicy string

	// FrameOptions overrides DefaultFrameOptions when non-empty.
	FrameOptions string

	// ReferrerPolicy overrides DefaultReferrerPolicy when non-empty.
	ReferrerPolicy string

	// PermissionsPolicy overrides DefaultPermissionsPolicy when non-empty.
	PermissionsPolicy string

	// ContentDisposition sets a default Content-Disposition header (e.g.
	// "attachment") when non-empty and not already populated by the handler.
	ContentDisposition string
}

// SecurityHeadersOverrideConfig overrides specific response security headers
// on a child route group or endpoint (such as file downloads or map/NDVI
// tiles) while keeping global headers like HSTS and X-Content-Type-Options.
type SecurityHeadersOverrideConfig struct {
	ContentSecurityPolicy     string
	CrossOriginResourcePolicy string
	FrameOptions              string
	ReferrerPolicy            string
	PermissionsPolicy         string
	ContentDisposition        string
}

// SecurityHeaders returns Gin middleware that sets defensive HTTP security
// response headers on every response and strips identifying Server /
// X-Powered-By headers before headers are flushed.
func SecurityHeaders(cfg SecurityHeadersConfig) gin.HandlerFunc {
	csp := valueOrDefault(cfg.ContentSecurityPolicy, DefaultContentSecurityPolicy)
	corp := valueOrDefault(cfg.CrossOriginResourcePolicy, DefaultCrossOriginResourcePolicy)
	frameOpts := valueOrDefault(cfg.FrameOptions, DefaultFrameOptions)
	referrer := valueOrDefault(cfg.ReferrerPolicy, DefaultReferrerPolicy)
	permissions := valueOrDefault(cfg.PermissionsPolicy, DefaultPermissionsPolicy)
	hsts := valueOrDefault(cfg.StrictTransportSecurity, DefaultStrictTransportSecurity)

	return func(c *gin.Context) {
		h := c.Writer.Header()
		h.Set("X-Content-Type-Options", DefaultContentTypeOptions)
		h.Set("X-Frame-Options", frameOpts)
		h.Set("Referrer-Policy", referrer)
		h.Set("Content-Security-Policy", csp)
		h.Set("Cross-Origin-Resource-Policy", corp)
		h.Set("Permissions-Policy", permissions)

		if cfg.IsProduction || (cfg.HSTSOnHTTPS && isHTTPSRequest(c.Request)) {
			h.Set("Strict-Transport-Security", hsts)
		} else {
			h.Del("Strict-Transport-Security")
		}

		if cfg.ContentDisposition != "" && h.Get("Content-Disposition") == "" {
			h.Set("Content-Disposition", cfg.ContentDisposition)
		}

		stripServerHeaders(h)
		c.Writer = &headerSanitizingWriter{ResponseWriter: c.Writer}

		c.Next()
	}
}

// SecurityHeadersOverride returns Gin middleware that overrides selected
// security headers for a specific route group or endpoint (e.g. relaxing CORP
// or CSP for map/NDVI tiles, or enforcing Content-Disposition on downloads).
func SecurityHeadersOverride(cfg SecurityHeadersOverrideConfig) gin.HandlerFunc {
	return func(c *gin.Context) {
		h := c.Writer.Header()
		if cfg.ContentSecurityPolicy != "" {
			h.Set("Content-Security-Policy", cfg.ContentSecurityPolicy)
		}
		if cfg.CrossOriginResourcePolicy != "" {
			h.Set("Cross-Origin-Resource-Policy", cfg.CrossOriginResourcePolicy)
		}
		if cfg.FrameOptions != "" {
			h.Set("X-Frame-Options", cfg.FrameOptions)
		}
		if cfg.ReferrerPolicy != "" {
			h.Set("Referrer-Policy", cfg.ReferrerPolicy)
		}
		if cfg.PermissionsPolicy != "" {
			h.Set("Permissions-Policy", cfg.PermissionsPolicy)
		}
		if cfg.ContentDisposition != "" && h.Get("Content-Disposition") == "" {
			h.Set("Content-Disposition", cfg.ContentDisposition)
		}
		c.Next()
	}
}

func valueOrDefault(val, fallback string) string {
	if strings.TrimSpace(val) != "" {
		return val
	}
	return fallback
}

func isHTTPSRequest(r *http.Request) bool {
	if r == nil {
		return false
	}
	if r.TLS != nil {
		return true
	}
	if proto := r.Header.Get("X-Forwarded-Proto"); proto != "" {
		first, _, _ := strings.Cut(proto, ",")
		if strings.EqualFold(strings.TrimSpace(first), "https") {
			return true
		}
	}
	return strings.EqualFold(strings.TrimSpace(r.Header.Get("X-Forwarded-Ssl")), "on")
}

func stripServerHeaders(h http.Header) {
	h.Del("Server")
	h.Del("X-Powered-By")
}

// headerSanitizingWriter strips identifying server headers right before the
// response headers are written on the wire, preventing downstream handlers or
// adapters from re-introducing Server or X-Powered-By.
type headerSanitizingWriter struct {
	gin.ResponseWriter
}

func (w *headerSanitizingWriter) WriteHeader(code int) {
	stripServerHeaders(w.Header())
	w.ResponseWriter.WriteHeader(code)
}

func (w *headerSanitizingWriter) WriteHeaderNow() {
	stripServerHeaders(w.Header())
	w.ResponseWriter.WriteHeaderNow()
}

func (w *headerSanitizingWriter) Write(data []byte) (int, error) {
	stripServerHeaders(w.Header())
	return w.ResponseWriter.Write(data)
}

func (w *headerSanitizingWriter) WriteString(s string) (int, error) {
	stripServerHeaders(w.Header())
	return w.ResponseWriter.WriteString(s)
}

func (w *headerSanitizingWriter) Hijack() (net.Conn, *bufio.ReadWriter, error) {
	return w.ResponseWriter.Hijack()
}
