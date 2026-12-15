package middleware

import (
	"context"
	"net"
	"net/http"
	"net/netip"
	"strings"
	"sync"
	"time"

	"hermes/backend/internal/audit"
	"hermes/backend/internal/config"
	"hermes/backend/internal/httputil"
)

type ctxKey string

const (
	ctxKeyClientIP ctxKey = "client_ip"
)

// ClientIP returns the verified client IP stored in request context.
func ClientIP(ctx context.Context) string {
	if v, ok := ctx.Value(ctxKeyClientIP).(string); ok && v != "" {
		return v
	}
	return "unknown"
}

// NetworkGuard enforces internal-network-only CIDR access at the application layer.
// Baseline CIDRs from environment variables act as a hard ceiling; dynamic CIDRs
// set by an Admin can further restrict access to a subset of internal subnets.
type NetworkGuard struct {
	baseline           []netip.Prefix
	trustProxyLoopback bool
	trustedProxies     []netip.Prefix
	auditor            *audit.Logger

	mu          sync.RWMutex
	dynamic     []netip.Prefix
	blockLogMap map[string]time.Time
}

func NewNetworkGuard(baseline []netip.Prefix, trustProxyLoopback bool, trustedProxies []netip.Prefix, auditor *audit.Logger) *NetworkGuard {
	return &NetworkGuard{
		baseline:           baseline,
		trustProxyLoopback: trustProxyLoopback,
		trustedProxies:     trustedProxies,
		auditor:            auditor,
		dynamic:            baseline,
		blockLogMap:        make(map[string]time.Time),
	}
}

// UpdateDynamicCIDRs updates the runtime CIDR allowlist. Every prefix must fall within
// at least one baseline CIDR so UI changes can never widen exposure outside the LAN ceiling.
func (ng *NetworkGuard) UpdateDynamicCIDRs(raw string) error {
	parsed, err := config.ParseCIDRList(raw)
	if err != nil {
		return err
	}
	for _, candidate := range parsed {
		if !ng.isWithinBaselinePrefix(candidate) {
			return &CIDROutOfBoundsError{Prefix: candidate.String()}
		}
	}
	ng.mu.Lock()
	ng.dynamic = parsed
	ng.mu.Unlock()
	return nil
}

type CIDROutOfBoundsError struct {
	Prefix string
}

func (e *CIDROutOfBoundsError) Error() string {
	return "subnet " + e.Prefix + " exceeds the server's baseline ALLOWED_CIDRS ceiling"
}

func (ng *NetworkGuard) isWithinBaselinePrefix(candidate netip.Prefix) bool {
	cAddr := candidate.Masked().Addr().Unmap()
	cBits := candidate.Bits()
	for _, base := range ng.baseline {
		bAddr := base.Masked().Addr().Unmap()
		if bAddr.BitLen() != cAddr.BitLen() {
			continue
		}
		if base.Contains(cAddr) && cBits >= base.Bits() {
			return true
		}
	}
	return false
}

func (ng *NetworkGuard) Handler(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		addr, ok := ng.extractVerifiedIP(r)
		if !ok {
			httputil.WriteError(w, http.StatusForbidden, "NETWORK_DENIED", "Unable to verify internal network client IP")
			return
		}

		// Always allow local container healthcheck on loopback
		if r.URL.Path == "/api/v1/healthz" && addr.IsLoopback() {
			ctx := context.WithValue(r.Context(), ctxKeyClientIP, addr.String())
			next.ServeHTTP(w, r.WithContext(ctx))
			return
		}

		if !ng.isAllowed(addr) {
			ng.recordBlockedAttempt(r.Context(), addr.String(), r.UserAgent(), r.URL.Path)
			httputil.WriteError(w, http.StatusForbidden, "NETWORK_DENIED", "Access restricted exclusively to authorized internal network subnets")
			return
		}

		ctx := context.WithValue(r.Context(), ctxKeyClientIP, addr.String())
		next.ServeHTTP(w, r.WithContext(ctx))
	})
}

func (ng *NetworkGuard) extractVerifiedIP(r *http.Request) (netip.Addr, bool) {
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil {
		host = r.RemoteAddr
	}
	peerAddr, err := netip.ParseAddr(strings.TrimSpace(host))
	if err != nil {
		return netip.Addr{}, false
	}
	peerAddr = peerAddr.Unmap()

	// Only trust X-Real-IP when the immediate TCP socket peer is a verified local edge proxy
	if ng.trustProxyLoopback && ng.isTrustedProxy(peerAddr) {
		if xrip := strings.TrimSpace(r.Header.Get("X-Real-IP")); xrip != "" {
			if forwarded, err := netip.ParseAddr(xrip); err == nil {
				return forwarded.Unmap(), true
			}
			return netip.Addr{}, false
		}
	}

	return peerAddr, true
}

func (ng *NetworkGuard) isTrustedProxy(addr netip.Addr) bool {
	if addr.IsLoopback() {
		return true
	}
	for _, p := range ng.trustedProxies {
		if p.Contains(addr) {
			return true
		}
	}
	return false
}

func (ng *NetworkGuard) isAllowed(addr netip.Addr) bool {
	inBaseline := false
	for _, p := range ng.baseline {
		if p.Contains(addr) {
			inBaseline = true
			break
		}
	}
	if !inBaseline {
		return false
	}

	ng.mu.RLock()
	dyn := ng.dynamic
	ng.mu.RUnlock()

	if len(dyn) == 0 {
		return true
	}
	for _, p := range dyn {
		if p.Contains(addr) {
			return true
		}
	}
	return false
}

func (ng *NetworkGuard) recordBlockedAttempt(ctx context.Context, ipStr, ua, path string) {
	if ng.auditor == nil {
		return
	}
	now := time.Now()
	ng.mu.Lock()
	if last, exists := ng.blockLogMap[ipStr]; exists && now.Sub(last) < time.Minute {
		ng.mu.Unlock()
		return
	}
	if len(ng.blockLogMap) > 2048 {
		ng.blockLogMap = make(map[string]time.Time)
	}
	ng.blockLogMap[ipStr] = now
	ng.mu.Unlock()

	ng.auditor.Record(ctx, audit.Event{
		IPAddress:  ipStr,
		UserAgent:  ua,
		Action:     "network.ip_blocked",
		TargetType: "endpoint",
		TargetName: path,
	})
}
