package shares

import (
	"net/http"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"

	"hermes/backend/internal/access"
	"hermes/backend/internal/audit"
	"hermes/backend/internal/httputil"
	"hermes/backend/internal/middleware"
)

func (s *Service) ShareRoutes() chi.Router {
	r := chi.NewRouter()
	r.Get("/shared-with-me", s.HandleSharedWithMe)
	r.Get("/nodes/{nodeID}", s.HandleListNodeShares)
	r.Post("/nodes/{nodeID}", s.HandleUpsertNodeShare)
	r.Delete("/{shareID}", s.HandleDeleteShare)
	return r
}

func (s *Service) HandleSharedWithMe(w http.ResponseWriter, r *http.Request) {
	p, _ := middleware.CurrentPrincipal(r.Context())

	rows, err := s.pool.Query(r.Context(), `
		SELECT
			n.id, n.parent_id, n.owner_id, COALESCE(owner_u.display_name, ''),
			n.team_drive_id, COALESCE(td.name, ''),
			n.space_type, n.node_type, n.name, n.size_bytes, n.mime_type,
			n.sha256_hex, n.version_num,
			(sn.node_id IS NOT NULL) AS is_starred,
			MAX(
				CASE sh.permission
					WHEN 'manager'  THEN 4
					WHEN 'editor'   THEN 3
					WHEN 'uploader' THEN 2
					WHEN 'viewer'   THEN 1
					ELSE 0
				END
			) AS max_perm_rank,
			MAX(COALESCE(granter_u.display_name, '')) AS shared_by_name,
			MAX(sh.created_at) AS shared_at,
			n.updated_at
		FROM shares sh
		JOIN nodes n ON n.id = sh.node_id
		LEFT JOIN users owner_u ON owner_u.id = n.owner_id
		LEFT JOIN users granter_u ON granter_u.id = sh.created_by
		LEFT JOIN team_drives td ON td.id = n.team_drive_id
		LEFT JOIN starred_nodes sn ON sn.node_id = n.id AND sn.user_id = $1
		WHERE n.is_trashed = FALSE
		  AND (n.owner_id IS NULL OR n.owner_id <> $1)
		  AND (sh.expires_at IS NULL OR sh.expires_at > NOW())
		  AND (
		      sh.target_type = 'everyone'
		      OR sh.target_user_id = $1
		      OR sh.target_group_id IN (SELECT group_id FROM group_members WHERE user_id = $1)
		  )
		GROUP BY n.id, owner_u.display_name, td.name, sn.node_id
		ORDER BY (n.node_type = 'folder') DESC, MAX(sh.created_at) DESC
	`, p.UserID)
	if err != nil {
		httputil.WriteError(w, http.StatusInternalServerError, "DB_ERROR", "Failed to list shared items")
		return
	}
	defer rows.Close()

	type sharedItem struct {
		ID                  uuid.UUID    `json:"id"`
		ParentID            *uuid.UUID   `json:"parent_id"`
		OwnerID             *uuid.UUID   `json:"owner_id"`
		OwnerDisplayName    string       `json:"owner_display_name"`
		TeamDriveID         *uuid.UUID   `json:"team_drive_id"`
		TeamDriveName       string       `json:"team_drive_name,omitempty"`
		SpaceType           string       `json:"space_type"`
		NodeType            string       `json:"node_type"`
		Name                string       `json:"name"`
		SizeBytes           int64        `json:"size_bytes"`
		MimeType            string       `json:"mime_type"`
		SHA256Hex           string       `json:"sha256_hex,omitempty"`
		VersionNum          int          `json:"version_num"`
		IsStarred           bool         `json:"is_starred"`
		SharedByName        string       `json:"shared_by_name"`
		SharedAt            time.Time    `json:"shared_at"`
		UpdatedAt           time.Time    `json:"updated_at"`
		EffectivePermission access.Level `json:"effective_permission"`
	}

	items := make([]sharedItem, 0)
	for rows.Next() {
		var it sharedItem
		var rank int
		if err := rows.Scan(
			&it.ID, &it.ParentID, &it.OwnerID, &it.OwnerDisplayName,
			&it.TeamDriveID, &it.TeamDriveName,
			&it.SpaceType, &it.NodeType, &it.Name, &it.SizeBytes, &it.MimeType,
			&it.SHA256Hex, &it.VersionNum, &it.IsStarred,
			&rank, &it.SharedByName, &it.SharedAt, &it.UpdatedAt,
		); err == nil {
			it.EffectivePermission = access.FromRank(rank)
			items = append(items, it)
		}
	}

	httputil.WriteJSON(w, http.StatusOK, map[string]any{"items": items})
}

func (s *Service) HandleListNodeShares(w http.ResponseWriter, r *http.Request) {
	p, _ := middleware.CurrentPrincipal(r.Context())
	nodeID, err := uuid.Parse(chi.URLParam(r, "nodeID"))
	if err != nil {
		httputil.WriteError(w, http.StatusBadRequest, "INVALID_ID", "Invalid item ID")
		return
	}

	node, _, err := s.resolver.ResolveNode(r.Context(), p.UserID, p.Role == "admin", nodeID)
	if err != nil {
		httputil.WriteError(w, http.StatusForbidden, "ACCESS_DENIED", "Access denied")
		return
	}

	rows, err := s.pool.Query(r.Context(), `
		SELECT
			sh.id, sh.target_type, sh.target_user_id, sh.target_group_id,
			sh.permission, sh.expires_at, sh.created_at,
			COALESCE(u.username, ''), COALESCE(u.display_name, ''), COALESCE(g.name, '')
		FROM shares sh
		LEFT JOIN users u ON u.id = sh.target_user_id
		LEFT JOIN groups g ON g.id = sh.target_group_id
		WHERE sh.node_id = $1
		ORDER BY sh.target_type ASC, COALESCE(u.display_name, g.name) ASC
	`, nodeID)
	if err != nil {
		httputil.WriteError(w, http.StatusInternalServerError, "DB_ERROR", "Failed to query item shares")
		return
	}
	defer rows.Close()

	type shareRow struct {
		ID            uuid.UUID  `json:"id"`
		TargetType    string     `json:"target_type"`
		TargetUserID  *uuid.UUID `json:"target_user_id,omitempty"`
		TargetGroupID *uuid.UUID `json:"target_group_id,omitempty"`
		TargetName    string     `json:"target_name"`
		TargetSubtext string     `json:"target_subtext"`
		Permission    string     `json:"permission"`
		ExpiresAt     *time.Time `json:"expires_at"`
		CreatedAt     time.Time  `json:"created_at"`
	}

	aclList := make([]shareRow, 0)
	for rows.Next() {
		var sr shareRow
		var uname, dname, gname string
		if err := rows.Scan(
			&sr.ID, &sr.TargetType, &sr.TargetUserID, &sr.TargetGroupID,
			&sr.Permission, &sr.ExpiresAt, &sr.CreatedAt, &uname, &dname, &gname,
		); err == nil {
			if sr.TargetType == "user" {
				sr.TargetName = dname
				sr.TargetSubtext = "@" + uname
			} else if sr.TargetType == "everyone" {
				sr.TargetName = "Everyone"
				sr.TargetSubtext = "All internal users"
			} else {
				sr.TargetName = gname
				sr.TargetSubtext = "Group"
			}
			aclList = append(aclList, sr)
		}
	}
	rows.Close()

	// Also fetch active internal share links for this node if user has Editor+
	linkRows, err := s.pool.Query(r.Context(), `
		SELECT
			id, token, label, permission, require_auth,
			(password_hash IS NOT NULL) AS has_password,
			max_downloads, download_count, expires_at, is_active, created_at
		FROM share_links
		WHERE node_id = $1 AND is_active = TRUE
		ORDER BY created_at DESC
	`, nodeID)
	type linkRow struct {
		ID            uuid.UUID  `json:"id"`
		Token         string     `json:"token"`
		Label         string     `json:"label"`
		Permission    string     `json:"permission"`
		RequireAuth   bool       `json:"require_auth"`
		HasPassword   bool       `json:"has_password"`
		MaxDownloads  *int       `json:"max_downloads"`
		DownloadCount int        `json:"download_count"`
		ExpiresAt     *time.Time `json:"expires_at"`
		IsActive      bool       `json:"is_active"`
		CreatedAt     time.Time  `json:"created_at"`
	}
	links := make([]linkRow, 0)
	if err == nil {
		defer linkRows.Close()
		for linkRows.Next() {
			var lr linkRow
			if err := linkRows.Scan(
				&lr.ID, &lr.Token, &lr.Label, &lr.Permission, &lr.RequireAuth,
				&lr.HasPassword, &lr.MaxDownloads, &lr.DownloadCount, &lr.ExpiresAt,
				&lr.IsActive, &lr.CreatedAt,
			); err == nil {
				links = append(links, lr)
			}
		}
	}

	httputil.WriteJSON(w, http.StatusOK, map[string]any{
		"can_manage": access.AtLeast(node.EffectivePermission, access.LevelManager),
		"shares":     aclList,
		"links":      links,
	})
}

type upsertShareRequest struct {
	TargetType     string     `json:"target_type"`
	TargetUserID   *uuid.UUID `json:"target_user_id"`
	TargetGroupID  *uuid.UUID `json:"target_group_id"`
	Permission     string     `json:"permission"`
	ExpiresInHours *int       `json:"expires_in_hours"`
}

func (s *Service) HandleUpsertNodeShare(w http.ResponseWriter, r *http.Request) {
	p, _ := middleware.CurrentPrincipal(r.Context())
	nodeID, err := uuid.Parse(chi.URLParam(r, "nodeID"))
	if err != nil {
		httputil.WriteError(w, http.StatusBadRequest, "INVALID_ID", "Invalid item ID")
		return
	}

	node, _, err := s.resolver.ResolveNode(r.Context(), p.UserID, p.Role == "admin", nodeID)
	if err != nil || node.IsTrashed {
		httputil.WriteError(w, http.StatusNotFound, "NOT_FOUND", "Active item not found")
		return
	}
	if !access.AtLeast(node.EffectivePermission, access.LevelManager) {
		httputil.WriteError(w, http.StatusForbidden, "ACCESS_DENIED", "Owner or Manager permission is required to manage sharing")
		return
	}

	var req upsertShareRequest
	if err := httputil.DecodeJSON(w, r, &req, 16*1024); err != nil {
		httputil.WriteError(w, http.StatusBadRequest, "INVALID_JSON", "Invalid share payload")
		return
	}
	if !isValidPermission(req.Permission) {
		httputil.WriteError(w, http.StatusBadRequest, "INVALID_PERMISSION", "Permission must be viewer, uploader, editor, or manager")
		return
	}

	var expiresAt *time.Time
	if req.ExpiresInHours != nil && *req.ExpiresInHours > 0 {
		t := time.Now().Add(time.Duration(*req.ExpiresInHours) * time.Hour)
		expiresAt = &t
	}

	var shareID uuid.UUID
	switch req.TargetType {
	case "user":
		if req.TargetUserID == nil {
			httputil.WriteError(w, http.StatusBadRequest, "MISSING_TARGET", "target_user_id is required")
			return
		}
		if node.OwnerID != nil && *req.TargetUserID == *node.OwnerID {
			httputil.WriteError(w, http.StatusBadRequest, "CANNOT_SHARE_WITH_OWNER", "User is already the owner of this item")
			return
		}
		err = s.pool.QueryRow(r.Context(), `
			INSERT INTO shares (node_id, target_type, target_user_id, permission, created_by, expires_at)
			VALUES ($1, 'user', $2, $3, $4, $5)
			ON CONFLICT (node_id, target_user_id) WHERE target_user_id IS NOT NULL
			DO UPDATE SET permission = EXCLUDED.permission, expires_at = EXCLUDED.expires_at
			RETURNING id
		`, nodeID, *req.TargetUserID, req.Permission, p.UserID, expiresAt).Scan(&shareID)
	case "group":
		if req.TargetGroupID == nil {
			httputil.WriteError(w, http.StatusBadRequest, "MISSING_TARGET", "target_group_id is required")
			return
		}
		err = s.pool.QueryRow(r.Context(), `
			INSERT INTO shares (node_id, target_type, target_group_id, permission, created_by, expires_at)
			VALUES ($1, 'group', $2, $3, $4, $5)
			ON CONFLICT (node_id, target_group_id) WHERE target_group_id IS NOT NULL
			DO UPDATE SET permission = EXCLUDED.permission, expires_at = EXCLUDED.expires_at
			RETURNING id
		`, nodeID, *req.TargetGroupID, req.Permission, p.UserID, expiresAt).Scan(&shareID)
	case "everyone":
		err = s.pool.QueryRow(r.Context(), `
			INSERT INTO shares (node_id, target_type, permission, created_by, expires_at)
			VALUES ($1, 'everyone', $2, $3, $4)
			ON CONFLICT (node_id) WHERE target_type = 'everyone'
			DO UPDATE SET permission = EXCLUDED.permission, expires_at = EXCLUDED.expires_at
			RETURNING id
		`, nodeID, req.Permission, p.UserID, expiresAt).Scan(&shareID)
	default:
		httputil.WriteError(w, http.StatusBadRequest, "INVALID_TARGET_TYPE", "target_type must be 'user', 'group', or 'everyone'")
		return
	}
	if err != nil {
		httputil.WriteError(w, http.StatusBadRequest, "SHARE_FAILED", "Target user or group does not exist")
		return
	}

	s.auditor.Record(r.Context(), audit.Event{
		ActorUserID:   &p.UserID,
		ActorUsername: p.Username,
		IPAddress:     middleware.ClientIP(r.Context()),
		UserAgent:     r.UserAgent(),
		Action:        "share.granted",
		TargetType:    node.NodeType,
		TargetID:      node.ID.String(),
		TargetName:    node.Name,
		Metadata: map[string]any{
			"share_id":    shareID,
			"target_type": req.TargetType,
			"permission":  req.Permission,
		},
	})

	httputil.WriteJSON(w, http.StatusOK, map[string]any{"id": shareID, "permission": req.Permission})
}

func (s *Service) HandleDeleteShare(w http.ResponseWriter, r *http.Request) {
	p, _ := middleware.CurrentPrincipal(r.Context())
	shareID, err := uuid.Parse(chi.URLParam(r, "shareID"))
	if err != nil {
		httputil.WriteError(w, http.StatusBadRequest, "INVALID_ID", "Invalid share ID")
		return
	}

	var nodeID uuid.UUID
	if err := s.pool.QueryRow(r.Context(), `SELECT node_id FROM shares WHERE id = $1`, shareID).Scan(&nodeID); err != nil {
		httputil.WriteError(w, http.StatusNotFound, "NOT_FOUND", "Share entry not found")
		return
	}

	node, _, err := s.resolver.ResolveNode(r.Context(), p.UserID, p.Role == "admin", nodeID)
	if err != nil || !access.AtLeast(node.EffectivePermission, access.LevelManager) {
		httputil.WriteError(w, http.StatusForbidden, "ACCESS_DENIED", "Owner or Manager permission is required")
		return
	}

	if _, err := s.pool.Exec(r.Context(), `DELETE FROM shares WHERE id = $1`, shareID); err != nil {
		httputil.WriteError(w, http.StatusInternalServerError, "DB_ERROR", "Failed to revoke share")
		return
	}

	s.auditor.Record(r.Context(), audit.Event{
		ActorUserID:   &p.UserID,
		ActorUsername: p.Username,
		IPAddress:     middleware.ClientIP(r.Context()),
		UserAgent:     r.UserAgent(),
		Action:        "share.revoked",
		TargetType:    node.NodeType,
		TargetID:      node.ID.String(),
		TargetName:    node.Name,
	})

	httputil.WriteJSON(w, http.StatusOK, map[string]any{"status": "revoked"})
}
