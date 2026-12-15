package middleware

import (
	"context"
	"net/http"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"

	"hermes/backend/internal/httputil"
	"hermes/backend/internal/security"
)

const (
	SessionCookieName = "hermes_session"

	ctxKeyPrincipal ctxKey = "principal"
)

type Principal struct {
	UserID             uuid.UUID `json:"id"`
	Username           string    `json:"username"`
	Email              string    `json:"email"`
	DisplayName        string    `json:"display_name"`
	Role               string    `json:"role"`
	QuotaBytes         int64     `json:"quota_bytes"`
	UsedBytes          int64     `json:"used_bytes"`
	MustChangePassword bool      `json:"must_change_password"`

	AuthMethod string     `json:"auth_method"` // "session" | "pat"
	SessionID  *uuid.UUID `json:"-"`
	CSRFToken  string     `json:"csrf_token,omitempty"`
	Scopes     []string   `json:"scopes,omitempty"`
}

func CurrentPrincipal(ctx context.Context) (*Principal, bool) {
	p, ok := ctx.Value(ctxKeyPrincipal).(*Principal)
	return p, ok && p != nil
}

type Authenticator struct {
	pool *pgxpool.Pool
}

func NewAuthenticator(pool *pgxpool.Pool) *Authenticator {
	return &Authenticator{pool: pool}
}

// OptionalAuth attaches Principal to context if a valid cookie or Bearer PAT is present,
// without rejecting unauthenticated requests (used by public internal share links).
func (a *Authenticator) OptionalAuth(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		p, _, _ := a.resolvePrincipal(r, false)
		if p != nil {
			ctx := context.WithValue(r.Context(), ctxKeyPrincipal, p)
			next.ServeHTTP(w, r.WithContext(ctx))
			return
		}
		next.ServeHTTP(w, r)
	})
}

// RequireAuth enforces valid authentication, CSRF protection on cookie mutations,
// PAT scope enforcement, and forced first-login password change.
func (a *Authenticator) RequireAuth(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		p, code, msg := a.resolvePrincipal(r, true)
		if p == nil {
			status := http.StatusUnauthorized
			if code == "CSRF_INVALID" || code == "INSUFFICIENT_SCOPE" || code == "ACCOUNT_DISABLED" {
				status = http.StatusForbidden
			}
			httputil.WriteError(w, status, code, msg)
			return
		}

		// Block non-password-change endpoints if user must rotate temporary password
		if p.MustChangePassword && !isAllowedDuringPasswordReset(r.URL.Path) {
			httputil.WriteError(w, http.StatusPreconditionRequired, "PASSWORD_CHANGE_REQUIRED", "You must change your temporary password before accessing files")
			return
		}

		ctx := context.WithValue(r.Context(), ctxKeyPrincipal, p)
		next.ServeHTTP(w, r.WithContext(ctx))
	})
}

func RequireAdmin(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		p, ok := CurrentPrincipal(r.Context())
		if !ok || p.Role != "admin" {
			httputil.WriteError(w, http.StatusForbidden, "ADMIN_REQUIRED", "Administrator privileges required")
			return
		}
		next.ServeHTTP(w, r)
	})
}

func isAllowedDuringPasswordReset(path string) bool {
	switch path {
	case "/api/v1/auth/me", "/api/v1/auth/change-password", "/api/v1/auth/logout":
		return true
	default:
		return false
	}
}

func isMutatingMethod(method string) bool {
	switch method {
	case http.MethodGet, http.MethodHead, http.MethodOptions:
		return false
	default:
		return true
	}
}

func (a *Authenticator) resolvePrincipal(r *http.Request, enforceCSRFAndScope bool) (*Principal, string, string) {
	// 1. Check Authorization: Bearer hrm_pat_...
	authHeader := strings.TrimSpace(r.Header.Get("Authorization"))
	if strings.HasPrefix(authHeader, "Bearer ") {
		rawToken := strings.TrimSpace(strings.TrimPrefix(authHeader, "Bearer "))
		if rawToken == "" {
			return nil, "AUTH_REQUIRED", "Missing bearer token"
		}
		return a.resolvePAT(r, rawToken, enforceCSRFAndScope)
	}

	// 2. Check HttpOnly session cookie
	cookie, err := r.Cookie(SessionCookieName)
	if err != nil || strings.TrimSpace(cookie.Value) == "" {
		return nil, "AUTH_REQUIRED", "Authentication required"
	}
	return a.resolveSessionCookie(r, strings.TrimSpace(cookie.Value), enforceCSRFAndScope)
}

func (a *Authenticator) resolveSessionCookie(r *http.Request, rawCookie string, enforceCSRF bool) (*Principal, string, string) {
	tokenHash := security.HashTokenSHA256(rawCookie)

	var (
		p          Principal
		sessionID  uuid.UUID
		isActive   bool
		expiresAt  time.Time
		lastSeenAt time.Time
	)

	err := a.pool.QueryRow(r.Context(), `
		SELECT
			s.id, s.csrf_token, s.expires_at, s.last_seen_at,
			u.id, u.username, u.email, u.display_name, u.role,
			u.quota_bytes, u.used_bytes, u.is_active, u.must_change_password
		FROM user_sessions s
		JOIN users u ON u.id = s.user_id
		WHERE s.token_hash = $1
	`, tokenHash).Scan(
		&sessionID, &p.CSRFToken, &expiresAt, &lastSeenAt,
		&p.UserID, &p.Username, &p.Email, &p.DisplayName, &p.Role,
		&p.QuotaBytes, &p.UsedBytes, &isActive, &p.MustChangePassword,
	)
	if err != nil {
		return nil, "SESSION_INVALID", "Invalid or expired session"
	}

	if time.Now().After(expiresAt) {
		_, _ = a.pool.Exec(r.Context(), `DELETE FROM user_sessions WHERE id = $1`, sessionID)
		return nil, "SESSION_EXPIRED", "Session has expired, please sign in again"
	}
	if !isActive {
		return nil, "ACCOUNT_DISABLED", "Your account has been disabled by an administrator"
	}

	if enforceCSRF && isMutatingMethod(r.Method) {
		supplied := strings.TrimSpace(r.Header.Get("X-CSRF-Token"))
		if supplied == "" || !security.ConstantTimeEqual(supplied, p.CSRFToken) {
			return nil, "CSRF_INVALID", "Invalid or missing CSRF token"
		}
	}

	p.AuthMethod = "session"
	p.SessionID = &sessionID

	// Throttle last_seen_at updates to once per 2 minutes
	if time.Since(lastSeenAt) > 2*time.Minute {
		_, _ = a.pool.Exec(r.Context(), `UPDATE user_sessions SET last_seen_at = NOW() WHERE id = $1`, sessionID)
	}

	return &p, "", ""
}

func (a *Authenticator) resolvePAT(r *http.Request, rawToken string, enforceScope bool) (*Principal, string, string) {
	tokenHash := security.HashTokenSHA256(rawToken)

	var (
		p         Principal
		patID     uuid.UUID
		isActive  bool
		expiresAt *time.Time
		revokedAt *time.Time
	)

	err := a.pool.QueryRow(r.Context(), `
		SELECT
			t.id, t.scopes, t.expires_at, t.revoked_at,
			u.id, u.username, u.email, u.display_name, u.role,
			u.quota_bytes, u.used_bytes, u.is_active, u.must_change_password
		FROM personal_access_tokens t
		JOIN users u ON u.id = t.user_id
		WHERE t.token_hash = $1
	`, tokenHash).Scan(
		&patID, &p.Scopes, &expiresAt, &revokedAt,
		&p.UserID, &p.Username, &p.Email, &p.DisplayName, &p.Role,
		&p.QuotaBytes, &p.UsedBytes, &isActive, &p.MustChangePassword,
	)
	if err != nil {
		return nil, "TOKEN_INVALID", "Invalid personal access token"
	}
	if revokedAt != nil {
		return nil, "TOKEN_REVOKED", "Personal access token has been revoked"
	}
	if expiresAt != nil && time.Now().After(*expiresAt) {
		return nil, "TOKEN_EXPIRED", "Personal access token has expired"
	}
	if !isActive {
		return nil, "ACCOUNT_DISABLED", "Your account has been disabled by an administrator"
	}

	if enforceScope {
		needed := "read"
		if isMutatingMethod(r.Method) {
			needed = "write"
		}
		hasScope := false
		for _, sc := range p.Scopes {
			if sc == needed || sc == "admin" {
				hasScope = true
				break
			}
		}
		if !hasScope {
			return nil, "INSUFFICIENT_SCOPE", "Personal access token lacks '" + needed + "' scope"
		}
	}

	p.AuthMethod = "pat"
	ip := ClientIP(r.Context())
	_, _ = a.pool.Exec(r.Context(), `
		UPDATE personal_access_tokens
		SET last_used_at = NOW(), last_used_ip = $2
		WHERE id = $1
	`, patID, ip)

	return &p, "", ""
}
