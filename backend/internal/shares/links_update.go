package shares

import (
	"net/http"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"

	"hermes/backend/internal/access"
	"hermes/backend/internal/audit"
	"hermes/backend/internal/httputil"
	"hermes/backend/internal/middleware"
	"hermes/backend/internal/security"
)

// updateShareLinkRequest changes only the fields that are present.
// max_downloads and expires_in_hours accept 0 to remove the limit;
// an empty password removes the passcode.
type updateShareLinkRequest struct {
	Label          *string `json:"label"`
	RequireAuth    *bool   `json:"require_auth"`
	Password       *string `json:"password"`
	MaxDownloads   *int    `json:"max_downloads"`
	ExpiresInHours *int    `json:"expires_in_hours"`
}

func (s *Service) HandleUpdateShareLink(w http.ResponseWriter, r *http.Request) {
	p, _ := middleware.CurrentPrincipal(r.Context())
	linkID, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		httputil.WriteError(w, http.StatusBadRequest, "INVALID_ID", "Invalid link ID")
		return
	}

	var req updateShareLinkRequest
	if err := httputil.DecodeJSON(w, r, &req, 16*1024); err != nil {
		httputil.WriteError(w, http.StatusBadRequest, "INVALID_JSON", "Invalid share link payload")
		return
	}

	var (
		nodeID       uuid.UUID
		createdBy    *uuid.UUID
		token, label string
		requireAuth  bool
		pwHash       *string
		maxDownloads *int
		expiresAt    *time.Time
	)
	err = s.pool.QueryRow(r.Context(), `
		SELECT node_id, created_by, token, label, require_auth, password_hash, max_downloads, expires_at
		FROM share_links WHERE id = $1 AND is_active = TRUE
	`, linkID).Scan(&nodeID, &createdBy, &token, &label, &requireAuth, &pwHash, &maxDownloads, &expiresAt)
	if err != nil {
		httputil.WriteError(w, http.StatusNotFound, "NOT_FOUND", "Active share link not found")
		return
	}

	// Editing can loosen a link, so (unlike revoking) the creator must still hold Editor access.
	node, _, err := s.resolver.ResolveNode(r.Context(), p.UserID, p.Role == "admin", nodeID)
	isCreator := createdBy != nil && *createdBy == p.UserID
	if err != nil || node.IsTrashed ||
		!(access.AtLeast(node.EffectivePermission, access.LevelManager) ||
			(isCreator && access.AtLeast(node.EffectivePermission, access.LevelEditor))) {
		httputil.WriteError(w, http.StatusForbidden, "ACCESS_DENIED", "You do not have permission to edit this link")
		return
	}

	if req.Label != nil {
		label = strings.TrimSpace(*req.Label)
	}
	if req.RequireAuth != nil {
		requireAuth = *req.RequireAuth
	}
	if req.Password != nil {
		if strings.TrimSpace(*req.Password) == "" {
			pwHash = nil
		} else if len(*req.Password) < minLinkPasswordLen {
			httputil.WriteError(w, http.StatusBadRequest, "WEAK_LINK_PASSWORD", "Link password must be at least 8 characters")
			return
		} else {
			hashed, err := security.HashPassword("hermes_link_pw:" + *req.Password)
			if err != nil {
				httputil.WriteError(w, http.StatusInternalServerError, "INTERNAL_ERROR", "Failed to hash link password")
				return
			}
			pwHash = &hashed
		}
	}
	if req.MaxDownloads != nil {
		switch {
		case *req.MaxDownloads < 0:
			httputil.WriteError(w, http.StatusBadRequest, "INVALID_MAX_DOWNLOADS", "max_downloads cannot be negative")
			return
		case *req.MaxDownloads == 0:
			maxDownloads = nil
		default:
			maxDownloads = req.MaxDownloads
		}
	}
	if req.ExpiresInHours != nil {
		switch {
		case *req.ExpiresInHours < 0:
			httputil.WriteError(w, http.StatusBadRequest, "INVALID_EXPIRY", "expires_in_hours cannot be negative")
			return
		case *req.ExpiresInHours == 0:
			expiresAt = nil
		default:
			t := time.Now().Add(time.Duration(*req.ExpiresInHours) * time.Hour)
			expiresAt = &t
		}
	}

	tag, err := s.pool.Exec(r.Context(), `
		UPDATE share_links
		SET label = $2, require_auth = $3, password_hash = $4, max_downloads = $5, expires_at = $6
		WHERE id = $1 AND is_active = TRUE
	`, linkID, label, requireAuth, pwHash, maxDownloads, expiresAt)
	if err != nil || tag.RowsAffected() == 0 {
		httputil.WriteError(w, http.StatusInternalServerError, "DB_ERROR", "Failed to update share link")
		return
	}

	s.auditor.Record(r.Context(), audit.Event{
		ActorUserID:   &p.UserID,
		ActorUsername: p.Username,
		IPAddress:     middleware.ClientIP(r.Context()),
		UserAgent:     r.UserAgent(),
		Action:        "share_link.updated",
		TargetType:    node.NodeType,
		TargetID:      node.ID.String(),
		TargetName:    node.Name,
		Metadata: map[string]any{
			"link_id":       linkID,
			"require_auth":  requireAuth,
			"has_password":  pwHash != nil,
			"max_downloads": maxDownloads,
			"expires_at":    expiresAt,
		},
	})

	httputil.WriteJSON(w, http.StatusOK, map[string]any{
		"id":            linkID,
		"token":         token,
		"label":         label,
		"require_auth":  requireAuth,
		"has_password":  pwHash != nil,
		"max_downloads": maxDownloads,
		"expires_at":    expiresAt,
	})
}
