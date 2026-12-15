package vfs

import (
	"errors"
	"net/http"
	"strconv"
	"strings"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"hermes/backend/internal/access"
	"hermes/backend/internal/audit"
	"hermes/backend/internal/httputil"
	"hermes/backend/internal/middleware"
	"hermes/backend/internal/storage"
)

// ReviewRoutes lets administrators inspect and remove anyone's files. It must be mounted under a
// router that enforces RequireAdmin: nothing below checks ownership. Opening, downloading,
// removing and restoring are each written to the audit log.
func (s *Service) ReviewRoutes() chi.Router {
	r := chi.NewRouter()
	r.Use(middleware.RequireAdmin)
	r.Get("/", s.HandleReviewList)
	r.Get("/{id}", s.HandleReviewDetails)
	r.Get("/{id}/preview", s.HandleReviewPreview)
	r.Get("/{id}/download", s.HandleReviewDownload)
	r.Post("/{id}/remove", s.HandleReviewRemove)
	r.Post("/{id}/restore", s.HandleReviewRestore)
	return r
}

type reviewItem struct {
	NodeListItem
	OwnerUsername     string `json:"owner_username"`
	CreatedByUsername string `json:"created_by_username"`
	Path              string `json:"path"`
	OpenReports       int    `json:"open_reports"`
}

// HandleReviewList has two modes. With parent_id, or with user_id/team_drive_id and no other
// filter, it lists one folder level. Otherwise it searches every matching item, newest first.
func (s *Service) HandleReviewList(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	ids := make(map[string]*uuid.UUID, 3)
	for _, key := range []string{"parent_id", "user_id", "team_drive_id"} {
		raw := strings.TrimSpace(q.Get(key))
		if raw == "" {
			continue
		}
		id, err := uuid.Parse(raw)
		if err != nil {
			httputil.WriteError(w, http.StatusBadRequest, "INVALID_ID", "Invalid "+key)
			return
		}
		ids[key] = &id
	}
	nodeType := q.Get("type")
	if nodeType != "" && nodeType != "file" && nodeType != "folder" {
		httputil.WriteError(w, http.StatusBadRequest, "INVALID_TYPE", "type must be file or folder")
		return
	}
	trashed := q.Get("state") == "trashed"
	search := strings.ToLower(strings.TrimSpace(q.Get("q")))
	limit, _ := strconv.Atoi(q.Get("limit"))
	if limit <= 0 || limit > 200 {
		limit = 50
	}
	offset, _ := strconv.Atoi(q.Get("offset"))
	if offset < 0 {
		offset = 0
	}

	crumbs := make([]access.Breadcrumb, 0)
	var folder *access.NodeInfo
	if parent := ids["parent_id"]; parent != nil {
		var err error
		folder, crumbs, err = s.resolver.NodeForReview(r.Context(), *parent)
		if err != nil || folder.NodeType != "folder" {
			writeReviewLoadError(w, err)
			return
		}
	}
	filtered := search != "" || nodeType != "" || trashed
	browse := folder != nil || (!filtered && (ids["user_id"] != nil || ids["team_drive_id"] != nil))
	// Inside a removed folder its children are in Trash too, so show them.
	trashedOnly := trashed
	if folder != nil {
		trashedOnly = folder.IsTrashed
	}

	order := "n.updated_at DESC, n.id"
	if browse {
		order = "(n.node_type = 'folder') DESC, LOWER(n.name), n.id"
	} else if trashed {
		order = "n.trashed_at DESC, n.id"
	}

	rows, err := s.pool.Query(r.Context(), `
		SELECT
			n.id, n.parent_id, n.owner_id, COALESCE(u.display_name, ''), COALESCE(u.username, ''),
			n.team_drive_id, COALESCE(td.name, ''), COALESCE(cu.username, ''),
			n.space_type, n.node_type, n.name, n.size_bytes, n.mime_type,
			n.sha256_hex, n.version_num,
			(SELECT COUNT(*)::int FROM shares sh WHERE sh.node_id = n.id),
			(SELECT COUNT(*)::int FROM share_links sl WHERE sl.node_id = n.id AND sl.is_active = TRUE),
			(SELECT COUNT(*)::int FROM reports rp WHERE rp.node_id = n.id AND rp.status = 'open'),
			n.is_trashed, n.removed_by_admin, n.trashed_at, n.created_at, n.updated_at,
			COALESCE((
				WITH RECURSIVE up AS (
					SELECT p.id, p.parent_id, p.name, 1 AS depth FROM nodes p WHERE p.id = n.parent_id
					UNION ALL
					SELECT p.id, p.parent_id, p.name, up.depth + 1
					FROM nodes p JOIN up ON up.parent_id = p.id
					WHERE up.depth < 64
				)
				SELECT string_agg(up.name, ' / ' ORDER BY up.depth DESC) FROM up
			), '')
		FROM nodes n
		LEFT JOIN users u ON u.id = n.owner_id
		LEFT JOIN users cu ON cu.id = n.created_by
		LEFT JOIN team_drives td ON td.id = n.team_drive_id
		WHERE n.is_trashed = $1
		  AND ($2::uuid IS NULL OR n.parent_id = $2)
		  AND ($3::uuid IS NULL OR n.owner_id = $3 OR ($4 = FALSE AND n.created_by = $3))
		  AND ($5::uuid IS NULL OR n.team_drive_id = $5)
		  AND ($4 = FALSE OR $2::uuid IS NOT NULL OR n.parent_id IS NULL)
		  AND ($1 = FALSE OR $2::uuid IS NOT NULL OR n.is_trash_root = TRUE)
		  AND ($6 = '' OR POSITION($6 IN LOWER(n.name)) > 0 OR n.sha256_hex = $6)
		  AND ($7 = '' OR n.node_type = $7)
		ORDER BY `+order+`
		LIMIT $8 OFFSET $9
	`, trashedOnly, ids["parent_id"], ids["user_id"], browse, ids["team_drive_id"], search, nodeType, limit+1, offset)
	if err != nil {
		httputil.WriteError(w, http.StatusInternalServerError, "DB_ERROR", "Failed to list files")
		return
	}
	defer rows.Close()

	items := make([]reviewItem, 0, limit)
	for rows.Next() {
		var it reviewItem
		it.EffectivePermission = access.LevelManager
		if err := rows.Scan(
			&it.ID, &it.ParentID, &it.OwnerID, &it.OwnerDisplayName, &it.OwnerUsername,
			&it.TeamDriveID, &it.TeamDriveName, &it.CreatedByUsername,
			&it.SpaceType, &it.NodeType, &it.Name, &it.SizeBytes, &it.MimeType,
			&it.SHA256Hex, &it.VersionNum, &it.ShareCount, &it.LinkCount, &it.OpenReports,
			&it.IsTrashed, &it.RemovedByAdmin, &it.TrashedAt, &it.CreatedAt, &it.UpdatedAt, &it.Path,
		); err != nil {
			httputil.WriteError(w, http.StatusInternalServerError, "DB_ERROR", "Failed to read files")
			return
		}
		items = append(items, it)
	}
	if rows.Err() != nil {
		httputil.WriteError(w, http.StatusInternalServerError, "DB_ERROR", "Failed to read files")
		return
	}
	hasMore := len(items) > limit
	if hasMore {
		items = items[:limit]
	}
	httputil.WriteJSON(w, http.StatusOK, map[string]any{
		"items":       items,
		"breadcrumbs": crumbs,
		"browsing":    browse,
		"has_more":    hasMore,
	})
}

func writeReviewLoadError(w http.ResponseWriter, err error) {
	if err == nil || errors.Is(err, access.ErrNotFound) {
		httputil.WriteError(w, http.StatusNotFound, "NOT_FOUND", "Item not found")
		return
	}
	httputil.WriteError(w, http.StatusInternalServerError, "DB_ERROR", "Failed to load item")
}

// reviewTarget loads the item named in the URL, plus what the audit log should say about it.
func (s *Service) reviewTarget(w http.ResponseWriter, r *http.Request) (*access.NodeInfo, []access.Breadcrumb, map[string]any, bool) {
	id, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		httputil.WriteError(w, http.StatusBadRequest, "INVALID_ID", "Invalid item ID")
		return nil, nil, nil, false
	}
	node, crumbs, err := s.resolver.NodeForReview(r.Context(), id)
	if err != nil {
		writeReviewLoadError(w, err)
		return nil, nil, nil, false
	}
	meta := map[string]any{}
	if node.OwnerID != nil {
		var username string
		if err := s.pool.QueryRow(r.Context(), `SELECT username FROM users WHERE id = $1`, *node.OwnerID).Scan(&username); err == nil {
			meta["owner"] = username
		}
	} else if node.TeamDriveID != nil {
		var name string
		if err := s.pool.QueryRow(r.Context(), `SELECT name FROM team_drives WHERE id = $1`, *node.TeamDriveID).Scan(&name); err == nil {
			meta["team_drive"] = name
		}
	}
	return node, crumbs, meta, true
}

func (s *Service) recordReview(r *http.Request, p *middleware.Principal, action string, node *access.NodeInfo, meta map[string]any) {
	s.auditor.Record(r.Context(), audit.Event{
		ActorUserID:   &p.UserID,
		ActorUsername: p.Username,
		IPAddress:     middleware.ClientIP(r.Context()),
		UserAgent:     r.UserAgent(),
		Action:        action,
		TargetType:    node.NodeType,
		TargetID:      node.ID.String(),
		TargetName:    node.Name,
		Metadata:      meta,
	})
}

func (s *Service) HandleReviewDetails(w http.ResponseWriter, r *http.Request) {
	node, crumbs, meta, ok := s.reviewTarget(w, r)
	if !ok {
		return
	}
	var createdBy string
	if node.CreatedBy != nil {
		_ = s.pool.QueryRow(r.Context(), `SELECT username FROM users WHERE id = $1`, *node.CreatedBy).Scan(&createdBy)
	}
	httputil.WriteJSON(w, http.StatusOK, map[string]any{
		"node":            node,
		"owner_name":      meta["owner"],
		"team_drive_name": meta["team_drive"],
		"created_by_name": createdBy,
		"breadcrumbs":     crumbs,
		"versions":        []any{},
		"is_starred":      false,
	})
}

func (s *Service) reviewFile(w http.ResponseWriter, r *http.Request) (*access.NodeInfo, map[string]any, bool) {
	node, _, meta, ok := s.reviewTarget(w, r)
	if !ok {
		return nil, nil, false
	}
	if node.NodeType != "file" || node.StorageKey == "" {
		httputil.WriteError(w, http.StatusBadRequest, "NOT_A_FILE", "Only files can be opened")
		return nil, nil, false
	}
	return node, meta, true
}

func (s *Service) HandleReviewPreview(w http.ResponseWriter, r *http.Request) {
	p, _ := middleware.CurrentPrincipal(r.Context())
	node, meta, ok := s.reviewFile(w, r)
	if !ok {
		return
	}
	s.recordReview(r, p, "admin.file_viewed", node, meta)
	s.servePreview(w, node)
}

func (s *Service) HandleReviewDownload(w http.ResponseWriter, r *http.Request) {
	p, _ := middleware.CurrentPrincipal(r.Context())
	node, meta, ok := s.reviewFile(w, r)
	if !ok {
		return
	}
	s.serveDownload(w, r, node, p, "admin.file_downloaded", meta)
}

type reviewRemoveRequest struct {
	Mode   string `json:"mode"`
	Reason string `json:"reason"`
}

// HandleReviewRemove moves an item to its owner's Trash, locked so only an administrator can
// restore it ("trash"), or deletes it for good ("purge"). Open reports about it are closed.
func (s *Service) HandleReviewRemove(w http.ResponseWriter, r *http.Request) {
	p, _ := middleware.CurrentPrincipal(r.Context())
	var req reviewRemoveRequest
	if err := httputil.DecodeJSON(w, r, &req, 16*1024); err != nil {
		httputil.WriteError(w, http.StatusBadRequest, "INVALID_JSON", "Invalid request")
		return
	}
	req.Reason = strings.TrimSpace(req.Reason)
	if req.Mode != "trash" && req.Mode != "purge" {
		httputil.WriteError(w, http.StatusBadRequest, "INVALID_MODE", "mode must be trash or purge")
		return
	}
	if len([]rune(req.Reason)) > 500 {
		httputil.WriteError(w, http.StatusBadRequest, "REASON_TOO_LONG", "Reason is limited to 500 characters")
		return
	}
	node, _, meta, ok := s.reviewTarget(w, r)
	if !ok {
		return
	}

	// Purging cuts the link between report and item, so collect the affected reports first.
	var files int
	var bytes int64
	var reportIDs []uuid.UUID
	err := s.pool.QueryRow(r.Context(), `
		WITH RECURSIVE sub AS (
			SELECT id, node_type, size_bytes FROM nodes WHERE id = $1
			UNION ALL
			SELECT c.id, c.node_type, c.size_bytes FROM nodes c JOIN sub s ON c.parent_id = s.id
		)
		SELECT
			COUNT(*) FILTER (WHERE node_type = 'file')::int,
			COALESCE(SUM(size_bytes) FILTER (WHERE node_type = 'file'), 0)::bigint,
			ARRAY(SELECT rp.id FROM reports rp WHERE rp.status = 'open' AND rp.node_id IN (SELECT id FROM sub))
		FROM sub
	`, node.ID).Scan(&files, &bytes, &reportIDs)
	if err != nil {
		httputil.WriteError(w, http.StatusInternalServerError, "DB_ERROR", "Failed to inspect item")
		return
	}

	action := "admin.file_trashed"
	if req.Mode == "purge" {
		action = "admin.file_deleted"
		err = storage.PurgeNodeSubtree(r.Context(), s.pool, node.ID)
		if errors.Is(err, pgx.ErrNoRows) {
			writeReviewLoadError(w, access.ErrNotFound)
			return
		}
	} else {
		err = s.trashSubtree(r.Context(), node.ID, p.UserID, true)
	}
	if err != nil {
		httputil.WriteError(w, http.StatusInternalServerError, "REMOVE_FAILED", "Failed to remove item")
		return
	}
	if req.Mode == "purge" && s.gc != nil {
		_, _, _ = s.gc.ReapUnreferencedBlobs(r.Context())
	}

	if len(reportIDs) > 0 {
		_, err = s.pool.Exec(r.Context(), `
			UPDATE reports
			SET status = 'removed', resolved_by = $2, resolved_by_name = $3, resolution_note = $4, resolved_at = NOW()
			WHERE id = ANY($1) AND status = 'open'
		`, reportIDs, p.UserID, p.Username, req.Reason)
		if err != nil {
			httputil.WriteError(w, http.StatusInternalServerError, "DB_ERROR", "The item was removed, but its reports could not be closed")
			return
		}
	}

	meta["files"] = files
	meta["size_bytes"] = bytes
	if node.SHA256Hex != "" {
		meta["sha256"] = node.SHA256Hex
	}
	if req.Reason != "" {
		meta["reason"] = req.Reason
	}
	if len(reportIDs) > 0 {
		meta["reports_closed"] = len(reportIDs)
	}
	s.recordReview(r, p, action, node, meta)
	httputil.WriteJSON(w, http.StatusOK, map[string]any{"status": req.Mode, "reports_closed": len(reportIDs)})
}

func (s *Service) HandleReviewRestore(w http.ResponseWriter, r *http.Request) {
	p, _ := middleware.CurrentPrincipal(r.Context())
	node, _, meta, ok := s.reviewTarget(w, r)
	if !ok {
		return
	}
	if !node.IsTrashed {
		httputil.WriteError(w, http.StatusConflict, "NOT_TRASHED", "This item is not in Trash")
		return
	}
	name, err := s.restoreSubtree(r.Context(), node)
	if err != nil {
		httputil.WriteError(w, http.StatusInternalServerError, "DB_ERROR", "Failed to restore item")
		return
	}
	node.Name = name
	s.recordReview(r, p, "admin.file_restored", node, meta)
	httputil.WriteJSON(w, http.StatusOK, map[string]any{"status": "restored", "name": name})
}
