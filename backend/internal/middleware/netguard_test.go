package middleware

import (
	"net/http"
	"net/http/httptest"
	"testing"

	"hermes/backend/internal/config"
)

func TestNetworkGuardEnforcementAndDynamicTightening(t *testing.T) {
	baseline, err := config.ParseCIDRList("127.0.0.0/8,172.16.0.0/23,10.44.44.0/24")
	if err != nil {
		t.Fatalf("ParseCIDRList: %v", err)
	}
	trusted, _ := config.ParseCIDRList("127.0.0.0/8,172.30.254.0/29")
	ng := NewNetworkGuard(baseline, true, trusted, nil)

	okHandler := ng.Handler(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("X-Verified-IP", ClientIP(r.Context()))
		w.WriteHeader(http.StatusOK)
	}))

	// 1. Allowed LAN IP forwarded by loopback Nginx
	req1 := httptest.NewRequest(http.MethodGet, "/api/v1/auth/me", nil)
	req1.RemoteAddr = "127.0.0.1:51234"
	req1.Header.Set("X-Real-IP", "172.16.1.45")
	rec1 := httptest.NewRecorder()
	okHandler.ServeHTTP(rec1, req1)
	if rec1.Code != http.StatusOK || rec1.Header().Get("X-Verified-IP") != "172.16.1.45" {
		t.Fatalf("expected 200 for allowed LAN IP, got %d (ip=%s)", rec1.Code, rec1.Header().Get("X-Verified-IP"))
	}

	// 2. External / untrusted subnet forwarded by loopback Nginx -> MUST 403
	req2 := httptest.NewRequest(http.MethodGet, "/api/v1/auth/me", nil)
	req2.RemoteAddr = "127.0.0.1:51235"
	req2.Header.Set("X-Real-IP", "203.0.113.99")
	rec2 := httptest.NewRecorder()
	okHandler.ServeHTTP(rec2, req2)
	if rec2.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for untrusted external IP, got %d", rec2.Code)
	}

	// 3. Spoofed X-Real-IP from a NON-loopback peer -> MUST ignore X-Real-IP and block!
	req3 := httptest.NewRequest(http.MethodGet, "/api/v1/auth/me", nil)
	req3.RemoteAddr = "198.51.100.77:40000"
	req3.Header.Set("X-Real-IP", "127.0.0.1")
	rec3 := httptest.NewRecorder()
	okHandler.ServeHTTP(rec3, req3)
	if rec3.Code != http.StatusForbidden {
		t.Fatalf("expected 403 when non-loopback peer spoofs X-Real-IP, got %d", rec3.Code)
	}

	// 4. Attempting to widen dynamic CIDRs beyond baseline ceiling -> MUST error
	if err := ng.UpdateDynamicCIDRs("0.0.0.0/0"); err == nil {
		t.Fatalf("expected error when widening dynamic CIDRs beyond baseline ceiling")
	}

	// 5. Tightening dynamic CIDRs to a narrower /24 inside 172.16.0.0/23 -> MUST succeed and block 172.16.0.x
	if err := ng.UpdateDynamicCIDRs("127.0.0.0/8,172.16.1.0/24"); err != nil {
		t.Fatalf("expected tightening within ceiling to succeed: %v", err)
	}
	req4 := httptest.NewRequest(http.MethodGet, "/api/v1/auth/me", nil)
	req4.RemoteAddr = "127.0.0.1:51236"
	req4.Header.Set("X-Real-IP", "172.16.0.15")
	rec4 := httptest.NewRecorder()
	okHandler.ServeHTTP(rec4, req4)
	if rec4.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for subnet excluded by tightened dynamic policy, got %d", rec4.Code)
	}
}
