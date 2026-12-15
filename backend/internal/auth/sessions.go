package auth

import (
	"net/http"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"

	"hermes/backend/internal/audit"
	"hermes/backend/internal/httputil"
	"hermes/backend/internal/middleware"
)

// requireBrowserSession rejects personal access tokens, so a leaked CLI token can neither
// enumerate a user's browser sessions nor sign them out.
func requireBrowserSession(w http.ResponseWriter, r *http.Request) (*middleware.Principal, bool) {
	p, ok := middleware.CurrentPrincipal(r.Context())
	if !ok || p.SessionID == nil {
		httputil.WriteError(w, http.StatusForbidden, "SESSION_REQUIRED", "Sign in through the browser to manage sessions")
		return nil, false
	}
	return p, true
}

// HandleListSessions returns the caller's own unexpired browser sessions.
func (s *Service) HandleListSessions(w http.ResponseWriter, r *http.Request) {
	p, ok := requireBrowserSession(w, r)
	if !ok {
		return
	}

	rows, err := s.pool.Query(r.Context(), `
		SELECT id, ip_address, user_agent, last_seen_at, created_at, expires_at
		FROM user_sessions
		WHERE user_id = $1 AND expires_at > NOW()
		ORDER BY (id = $2) DESC, last_seen_at DESC
	`, p.UserID, *p.SessionID)
	if err != nil {
		httputil.WriteError(w, http.StatusInternalServerError, "DB_ERROR", "Failed to query sessions")
		return
	}
	defer rows.Close()

	type sessionItem struct {
		ID         uuid.UUID `json:"id"`
		IPAddress  string    `json:"ip_address"`
		UserAgent  string    `json:"user_agent"`
		LastSeenAt time.Time `json:"last_seen_at"`
		CreatedAt  time.Time `json:"created_at"`
		ExpiresAt  time.Time `json:"expires_at"`
		IsCurrent  bool      `json:"is_current"`
	}

	items := make([]sessionItem, 0)
	for rows.Next() {
		var it sessionItem
		if err := rows.Scan(&it.ID, &it.IPAddress, &it.UserAgent, &it.LastSeenAt, &it.CreatedAt, &it.ExpiresAt); err != nil {
			httputil.WriteError(w, http.StatusInternalServerError, "DB_ERROR", "Failed to read sessions")
			return
		}
		it.IsCurrent = it.ID == *p.SessionID
		items = append(items, it)
	}
	if rows.Err() != nil {
		httputil.WriteError(w, http.StatusInternalServerError, "DB_ERROR", "Failed to read sessions")
		return
	}
	httputil.WriteJSON(w, http.StatusOK, map[string]any{"sessions": items})
}

// HandleRevokeSession signs out one of the caller's other browser sessions.
func (s *Service) HandleRevokeSession(w http.ResponseWriter, r *http.Request) {
	p, ok := requireBrowserSession(w, r)
	if !ok {
		return
	}
	sessionID, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		httputil.WriteError(w, http.StatusBadRequest, "INVALID_ID", "Invalid session ID")
		return
	}
	if sessionID == *p.SessionID {
		httputil.WriteError(w, http.StatusBadRequest, "CURRENT_SESSION", "Use sign out to end the current session")
		return
	}

	tag, err := s.pool.Exec(r.Context(), `DELETE FROM user_sessions WHERE id = $1 AND user_id = $2`, sessionID, p.UserID)
	if err != nil {
		httputil.WriteError(w, http.StatusInternalServerError, "DB_ERROR", "Failed to revoke session")
		return
	}
	if tag.RowsAffected() == 0 {
		httputil.WriteError(w, http.StatusNotFound, "NOT_FOUND", "Session not found")
		return
	}

	s.auditor.Record(r.Context(), audit.Event{
		ActorUserID:   &p.UserID,
		ActorUsername: p.Username,
		IPAddress:     middleware.ClientIP(r.Context()),
		UserAgent:     r.UserAgent(),
		Action:        "auth.session_revoked",
		TargetType:    "session",
		TargetID:      sessionID.String(),
		TargetName:    p.Username,
	})
	httputil.WriteJSON(w, http.StatusOK, map[string]any{"status": "revoked"})
}
