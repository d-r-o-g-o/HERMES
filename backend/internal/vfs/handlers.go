package vfs

import (
	"archive/zip"
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"hermes/backend/internal/access"
	"hermes/backend/internal/audit"
	"hermes/backend/internal/db"
	"hermes/backend/internal/httputil"
	"hermes/backend/internal/middleware"
	"hermes/backend/internal/storage"
)

func (s *Service) VFSRoutes() chi.Router {
	r := chi.NewRouter()
	r.Get("/list", s.HandleListFolder)
	r.Get("/starred", s.HandleListStarred)
	r.Get("/search", s.HandleSearch)

	r.Post("/folders", s.HandleCreateFolder)
	r.Get("/folders/{id}/archive.zip", s.HandleDownloadFolderZip)

	r.Get("/nodes/{id}", s.HandleGetNodeDetails)
	r.Patch("/nodes/{id}", s.HandleUpdateNode)
	r.Post("/nodes/{id}/copy", s.HandleCopyFile)
	r.Post("/nodes/{id}/star", s.HandleStarNode)
	r.Delete("/nodes/{id}/star", s.HandleUnstarNode)

	r.Get("/trash", s.HandleListTrash)
	r.Post("/nodes/{id}/trash", s.HandleTrashNode)
	r.Post("/nodes/{id}/restore", s.HandleRestoreNode)
	r.Delete("/nodes/{id}", s.HandlePermanentDeleteNode)
	r.Delete("/trash", s.HandleEmptyTrash)

	return r
}

func (s *Service) FileRoutes() chi.Router {
	r := chi.NewRouter()
	r.Get("/{id}/download", s.HandleDownloadFile)
	r.Get("/{id}/preview", s.HandlePreviewFile)
	r.Post("/{id}/versions/{version}/restore", s.HandleRestoreFileVersion)
	r.Delete("/{id}/versions/{version}", s.HandleDeleteFileVersion)
	return r
}

type NodeListItem struct {
	ID                  uuid.UUID    `json:"id"`
	ParentID            *uuid.UUID   `json:"parent_id"`
	OwnerID             *uuid.UUID   `json:"owner_id"`
	OwnerDisplayName    string       `json:"owner_display_name,omitempty"`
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
	ShareCount          int          `json:"share_count"`
	LinkCount           int          `json:"link_count"`
	IsTrashed           bool         `json:"is_trashed"`
	RemovedByAdmin      bool         `json:"removed_by_admin,omitempty"`
	TrashedAt           *time.Time   `json:"trashed_at,omitempty"`
	CreatedAt           time.Time    `json:"created_at"`
	UpdatedAt           time.Time    `json:"updated_at"`
	EffectivePermission access.Level `json:"effective_permission"`
}

func (s *Service) HandleListFolder(w http.ResponseWriter, r *http.Request) {
	p, _ := middleware.CurrentPrincipal(r.Context())
	isAdmin := p.Role == "admin"

	rawParent := strings.TrimSpace(r.URL.Query().Get("parent_id"))
	rawTD := strings.TrimSpace(r.URL.Query().Get("team_drive_id"))

	var (
		currentFolder *access.NodeInfo
		breadcrumbs   = make([]access.Breadcrumb, 0)
		effPerm       = access.LevelOwner
		querySQL      string
		queryArgs     []any
	)

	if rawParent != "" {
		parentUUID, err := uuid.Parse(rawParent)
		if err != nil {
			httputil.WriteError(w, http.StatusBadRequest, "INVALID_PARENT_ID", "Invalid parent_id")
			return
		}
		folderNode, crumbs, err := s.resolver.ResolveNode(r.Context(), p.UserID, isAdmin, parentUUID)
		if err != nil {
			if errors.Is(err, access.ErrNotFound) {
				httputil.WriteError(w, http.StatusNotFound, "NOT_FOUND", "Folder not found")
				return
			}
			httputil.WriteError(w, http.StatusForbidden, "ACCESS_DENIED", "You do not have access to this folder")
			return
		}
		if folderNode.NodeType != "folder" || folderNode.IsTrashed {
			httputil.WriteError(w, http.StatusBadRequest, "NOT_A_FOLDER", "Target item is not an active folder")
			return
		}
		currentFolder = folderNode
		breadcrumbs = crumbs
		effPerm = folderNode.EffectivePermission

		querySQL = `
			SELECT
				n.id, n.parent_id, n.owner_id, COALESCE(u.display_name, ''),
				n.team_drive_id, COALESCE(td.name, ''),
				n.space_type, n.node_type, n.name, n.size_bytes, n.mime_type,
				n.sha256_hex, n.version_num,
				(sn.node_id IS NOT NULL) AS is_starred,
				(SELECT COUNT(*)::int FROM shares sh WHERE sh.node_id = n.id) AS share_count,
				(SELECT COUNT(*)::int FROM share_links sl WHERE sl.node_id = n.id AND sl.is_active = TRUE) AS link_count,
				n.is_trashed, n.trashed_at, n.created_at, n.updated_at
			FROM nodes n
			LEFT JOIN users u ON u.id = n.owner_id
			LEFT JOIN team_drives td ON td.id = n.team_drive_id
			LEFT JOIN starred_nodes sn ON sn.node_id = n.id AND sn.user_id = $2
			WHERE n.parent_id = $1 AND n.is_trashed = FALSE
			ORDER BY (n.node_type = 'folder') DESC, LOWER(n.name) ASC
		`
		queryArgs = []any{parentUUID, p.UserID}
	} else if rawTD != "" {
		tdUUID, err := uuid.Parse(rawTD)
		if err != nil {
			httputil.WriteError(w, http.StatusBadRequest, "INVALID_TEAM_DRIVE_ID", "Invalid team_drive_id")
			return
		}
		perm, err := s.resolver.ResolveTeamDrivePermission(r.Context(), p.UserID, isAdmin, tdUUID)
		if err != nil {
			if errors.Is(err, access.ErrNotFound) {
				httputil.WriteError(w, http.StatusNotFound, "NOT_FOUND", "Team Drive not found")
				return
			}
			httputil.WriteError(w, http.StatusForbidden, "ACCESS_DENIED", "You do not have access to this Team Drive")
			return
		}
		effPerm = perm

		querySQL = `
			SELECT
				n.id, n.parent_id, n.owner_id, '',
				n.team_drive_id, COALESCE(td.name, ''),
				n.space_type, n.node_type, n.name, n.size_bytes, n.mime_type,
				n.sha256_hex, n.version_num,
				(sn.node_id IS NOT NULL) AS is_starred,
				(SELECT COUNT(*)::int FROM shares sh WHERE sh.node_id = n.id) AS share_count,
				(SELECT COUNT(*)::int FROM share_links sl WHERE sl.node_id = n.id AND sl.is_active = TRUE) AS link_count,
				n.is_trashed, n.trashed_at, n.created_at, n.updated_at
			FROM nodes n
			LEFT JOIN team_drives td ON td.id = n.team_drive_id
			LEFT JOIN starred_nodes sn ON sn.node_id = n.id AND sn.user_id = $2
			WHERE n.team_drive_id = $1 AND n.parent_id IS NULL AND n.is_trashed = FALSE
			ORDER BY (n.node_type = 'folder') DESC, LOWER(n.name) ASC
		`
		queryArgs = []any{tdUUID, p.UserID}
	} else {
		// Personal root ("My Files")
		effPerm = access.LevelOwner
		querySQL = `
			SELECT
				n.id, n.parent_id, n.owner_id, $2::text,
				n.team_drive_id, '',
				n.space_type, n.node_type, n.name, n.size_bytes, n.mime_type,
				n.sha256_hex, n.version_num,
				(sn.node_id IS NOT NULL) AS is_starred,
				(SELECT COUNT(*)::int FROM shares sh WHERE sh.node_id = n.id) AS share_count,
				(SELECT COUNT(*)::int FROM share_links sl WHERE sl.node_id = n.id AND sl.is_active = TRUE) AS link_count,
				n.is_trashed, n.trashed_at, n.created_at, n.updated_at
			FROM nodes n
			LEFT JOIN starred_nodes sn ON sn.node_id = n.id AND sn.user_id = $1
			WHERE n.space_type = 'personal'
			  AND n.owner_id = $1
			  AND n.parent_id IS NULL
			  AND n.is_trashed = FALSE
			ORDER BY (n.node_type = 'folder') DESC, LOWER(n.name) ASC
		`
		queryArgs = []any{p.UserID, p.DisplayName}
	}

	rows, err := s.pool.Query(r.Context(), querySQL, queryArgs...)
	if err != nil {
		httputil.WriteError(w, http.StatusInternalServerError, "DB_ERROR", "Failed to list directory contents")
		return
	}
	defer rows.Close()

	items := make([]NodeListItem, 0)
	for rows.Next() {
		var it NodeListItem
		if err := rows.Scan(
			&it.ID, &it.ParentID, &it.OwnerID, &it.OwnerDisplayName,
			&it.TeamDriveID, &it.TeamDriveName,
			&it.SpaceType, &it.NodeType, &it.Name, &it.SizeBytes, &it.MimeType,
			&it.SHA256Hex, &it.VersionNum,
			&it.IsStarred, &it.ShareCount, &it.LinkCount,
			&it.IsTrashed, &it.TrashedAt, &it.CreatedAt, &it.UpdatedAt,
		); err == nil {
			it.EffectivePermission = effPerm
			items = append(items, it)
		}
	}

	httputil.WriteJSON(w, http.StatusOK, map[string]any{
		"current_folder":       currentFolder,
		"effective_permission": effPerm,
		"breadcrumbs":          breadcrumbs,
		"items":                items,
	})
}

func (s *Service) HandleListStarred(w http.ResponseWriter, r *http.Request) {
	p, _ := middleware.CurrentPrincipal(r.Context())
	isAdmin := p.Role == "admin"

	rows, err := s.pool.Query(r.Context(), `
		SELECT n.id, COALESCE(u.display_name, ''), COALESCE(td.name, '')
		FROM starred_nodes sn
		JOIN nodes n ON n.id = sn.node_id
		LEFT JOIN users u ON u.id = n.owner_id
		LEFT JOIN team_drives td ON td.id = n.team_drive_id
		WHERE sn.user_id = $1 AND n.is_trashed = FALSE
		ORDER BY (n.node_type = 'folder') DESC, LOWER(n.name) ASC
	`, p.UserID)
	if err != nil {
		httputil.WriteError(w, http.StatusInternalServerError, "DB_ERROR", "Failed to list starred items")
		return
	}
	type starRef struct {
		id     uuid.UUID
		owner  string
		tdName string
	}
	refs := make([]starRef, 0)
	for rows.Next() {
		var sr starRef
		if err := rows.Scan(&sr.id, &sr.owner, &sr.tdName); err == nil {
			refs = append(refs, sr)
		}
	}
	rows.Close()

	items := make([]NodeListItem, 0, len(refs))
	for _, sr := range refs {
		node, _, err := s.resolver.ResolveNode(r.Context(), p.UserID, isAdmin, sr.id)
		if err == nil && !node.IsTrashed {
			items = append(items, NodeListItem{
				ID:                  node.ID,
				ParentID:            node.ParentID,
				OwnerID:             node.OwnerID,
				OwnerDisplayName:    sr.owner,
				TeamDriveID:         node.TeamDriveID,
				TeamDriveName:       sr.tdName,
				SpaceType:           node.SpaceType,
				NodeType:            node.NodeType,
				Name:                node.Name,
				SizeBytes:           node.SizeBytes,
				MimeType:            node.MimeType,
				SHA256Hex:           node.SHA256Hex,
				VersionNum:          node.VersionNum,
				IsStarred:           true,
				CreatedAt:           node.CreatedAt,
				UpdatedAt:           node.UpdatedAt,
				EffectivePermission: node.EffectivePermission,
			})
		}
	}

	httputil.WriteJSON(w, http.StatusOK, map[string]any{"items": items})
}

func (s *Service) HandleSearch(w http.ResponseWriter, r *http.Request) {
	p, _ := middleware.CurrentPrincipal(r.Context())
	isAdmin := p.Role == "admin"
	q := strings.ToLower(strings.TrimSpace(r.URL.Query().Get("q")))
	if q == "" {
		httputil.WriteJSON(w, http.StatusOK, map[string]any{"items": []NodeListItem{}})
		return
	}

	// Candidate search matching name or SHA-256 prefix, then verified strictly through Resolver!
	rows, err := s.pool.Query(r.Context(), `
		SELECT
			n.id, COALESCE(u.display_name, ''), COALESCE(td.name, ''),
			(sn.node_id IS NOT NULL) AS is_starred
		FROM nodes n
		LEFT JOIN users u ON u.id = n.owner_id
		LEFT JOIN team_drives td ON td.id = n.team_drive_id
		LEFT JOIN starred_nodes sn ON sn.node_id = n.id AND sn.user_id = $1
		WHERE n.is_trashed = FALSE
		  AND (LOWER(n.name) LIKE '%' || $2 || '%' OR LOWER(n.sha256_hex) LIKE $2 || '%')
		ORDER BY (n.node_type = 'folder') DESC, n.updated_at DESC
		LIMIT 120
	`, p.UserID, q)
	if err != nil {
		httputil.WriteError(w, http.StatusInternalServerError, "DB_ERROR", "Search query failed")
		return
	}
	type cand struct {
		id      uuid.UUID
		owner   string
		tdName  string
		starred bool
	}
	cands := make([]cand, 0)
	for rows.Next() {
		var c cand
		if err := rows.Scan(&c.id, &c.owner, &c.tdName, &c.starred); err == nil {
			cands = append(cands, c)
		}
	}
	rows.Close()

	items := make([]NodeListItem, 0)
	for _, c := range cands {
		node, _, err := s.resolver.ResolveNode(r.Context(), p.UserID, isAdmin, c.id)
		if err == nil && !node.IsTrashed {
			items = append(items, NodeListItem{
				ID:                  node.ID,
				ParentID:            node.ParentID,
				OwnerID:             node.OwnerID,
				OwnerDisplayName:    c.owner,
				TeamDriveID:         node.TeamDriveID,
				TeamDriveName:       c.tdName,
				SpaceType:           node.SpaceType,
				NodeType:            node.NodeType,
				Name:                node.Name,
				SizeBytes:           node.SizeBytes,
				MimeType:            node.MimeType,
				SHA256Hex:           node.SHA256Hex,
				VersionNum:          node.VersionNum,
				IsStarred:           c.starred,
				CreatedAt:           node.CreatedAt,
				UpdatedAt:           node.UpdatedAt,
				EffectivePermission: node.EffectivePermission,
			})
			if len(items) >= 50 {
				break
			}
		}
	}

	httputil.WriteJSON(w, http.StatusOK, map[string]any{"items": items})
}

type createFolderRequest struct {
	Name         string     `json:"name"`
	RelativePath string     `json:"relative_path"`
	ParentID     *uuid.UUID `json:"parent_id"`
	TeamDriveID  *uuid.UUID `json:"team_drive_id"`
}

func (s *Service) HandleCreateFolder(w http.ResponseWriter, r *http.Request) {
	p, _ := middleware.CurrentPrincipal(r.Context())

	var req createFolderRequest
	if err := httputil.DecodeJSON(w, r, &req, 16*1024); err != nil {
		httputil.WriteError(w, http.StatusBadRequest, "INVALID_JSON", "Invalid folder payload")
		return
	}

	// Support creating either a single strict folder ("name") or an idempotent nested path ("relative_path")
	if strings.TrimSpace(req.RelativePath) != "" {
		_, _, _, leafID, code, msg, status := s.resolveUploadDestination(
			r.Context(), p, req.ParentID, req.TeamDriveID, req.RelativePath, 0,
		)
		if code != "" {
			httputil.WriteError(w, status, code, msg)
			return
		}
		if leafID == nil {
			httputil.WriteError(w, http.StatusBadRequest, "INVALID_PATH", "No folder path provided")
			return
		}
		node, _, err := s.resolver.ResolveNode(r.Context(), p.UserID, p.Role == "admin", *leafID)
		if err != nil {
			httputil.WriteError(w, http.StatusInternalServerError, "DB_ERROR", "Failed to load created folder")
			return
		}
		httputil.WriteJSON(w, http.StatusCreated, map[string]any{"folder": node})
		return
	}

	cleanName, err := sanitizeItemName(req.Name)
	if err != nil {
		httputil.WriteError(w, http.StatusBadRequest, "INVALID_NAME", err.Error())
		return
	}

	spaceType, ownerID, resolvedTD, resolvedParent, code, msg, status := s.resolveUploadDestination(
		r.Context(), p, req.ParentID, req.TeamDriveID, "", 0,
	)
	if code != "" {
		httputil.WriteError(w, status, code, msg)
		return
	}

	// Creating folders explicitly requires Editor+ (unless Uploader is dropping nested files via relative_path)
	if resolvedParent != nil {
		parentNode, _, err := s.resolver.ResolveNode(r.Context(), p.UserID, p.Role == "admin", *resolvedParent)
		if err != nil || !access.AtLeast(parentNode.EffectivePermission, access.LevelEditor) {
			httputil.WriteError(w, http.StatusForbidden, "ACCESS_DENIED", "Editor permission is required to create folders here")
			return
		}
	} else if resolvedTD != nil {
		perm, err := s.resolver.ResolveTeamDrivePermission(r.Context(), p.UserID, p.Role == "admin", *resolvedTD)
		if err != nil || !access.AtLeast(perm, access.LevelEditor) {
			httputil.WriteError(w, http.StatusForbidden, "ACCESS_DENIED", "Editor permission is required to create folders in this Team Drive")
			return
		}
	}

	var folder access.NodeInfo
	err = s.pool.QueryRow(r.Context(), `
		INSERT INTO nodes (
			parent_id, owner_id, team_drive_id, space_type,
			node_type, name, mime_type, created_by
		) VALUES ($1, $2, $3, $4, 'folder', $5, 'inode/directory', $6)
		RETURNING id, parent_id, owner_id, team_drive_id, space_type, node_type,
		          name, size_bytes, mime_type, version_num, is_trashed, is_trash_root,
		          created_by, created_at, updated_at
	`, resolvedParent, ownerID, resolvedTD, spaceType, cleanName, p.UserID).Scan(
		&folder.ID, &folder.ParentID, &folder.OwnerID, &folder.TeamDriveID,
		&folder.SpaceType, &folder.NodeType, &folder.Name, &folder.SizeBytes,
		&folder.MimeType, &folder.VersionNum, &folder.IsTrashed, &folder.IsTrashRoot,
		&folder.CreatedBy, &folder.CreatedAt, &folder.UpdatedAt,
	)
	if err != nil {
		httputil.WriteError(w, http.StatusConflict, "NAME_CONFLICT", "An item with that name already exists in this folder")
		return
	}
	folder.EffectivePermission = access.LevelEditor

	s.auditor.Record(r.Context(), audit.Event{
		ActorUserID:   &p.UserID,
		ActorUsername: p.Username,
		IPAddress:     middleware.ClientIP(r.Context()),
		UserAgent:     r.UserAgent(),
		Action:        "folder.created",
		TargetType:    "folder",
		TargetID:      folder.ID.String(),
		TargetName:    folder.Name,
	})

	httputil.WriteJSON(w, http.StatusCreated, map[string]any{"folder": folder})
}

func (s *Service) HandleGetNodeDetails(w http.ResponseWriter, r *http.Request) {
	p, _ := middleware.CurrentPrincipal(r.Context())
	nodeID, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		httputil.WriteError(w, http.StatusBadRequest, "INVALID_ID", "Invalid item ID")
		return
	}

	node, crumbs, err := s.resolver.ResolveNode(r.Context(), p.UserID, p.Role == "admin", nodeID)
	if err != nil {
		if errors.Is(err, access.ErrNotFound) {
			httputil.WriteError(w, http.StatusNotFound, "NOT_FOUND", "Item not found")
			return
		}
		httputil.WriteError(w, http.StatusForbidden, "ACCESS_DENIED", "Access denied")
		return
	}

	var isStarred bool
	_ = s.pool.QueryRow(r.Context(), `
		SELECT EXISTS(SELECT 1 FROM starred_nodes WHERE user_id = $1 AND node_id = $2)
	`, p.UserID, nodeID).Scan(&isStarred)

	var ownerName, createdByName string
	if node.OwnerID != nil {
		_ = s.pool.QueryRow(r.Context(), `SELECT display_name FROM users WHERE id = $1`, *node.OwnerID).Scan(&ownerName)
	}
	if node.CreatedBy != nil {
		_ = s.pool.QueryRow(r.Context(), `SELECT display_name FROM users WHERE id = $1`, *node.CreatedBy).Scan(&createdByName)
	}

	type versionItem struct {
		ID            uuid.UUID `json:"id"`
		VersionNum    int       `json:"version_num"`
		SizeBytes     int64     `json:"size_bytes"`
		SHA256Hex     string    `json:"sha256_hex"`
		CreatedByName string    `json:"created_by_name"`
		CreatedAt     time.Time `json:"created_at"`
	}
	versions := make([]versionItem, 0)
	if node.NodeType == "file" {
		vRows, err := s.pool.Query(r.Context(), `
			SELECT nv.id, nv.version_num, nv.size_bytes, nv.sha256_hex, COALESCE(u.display_name, ''), nv.created_at
			FROM node_versions nv
			LEFT JOIN users u ON u.id = nv.created_by
			WHERE nv.node_id = $1
			ORDER BY nv.version_num DESC
		`, nodeID)
		if err == nil {
			defer vRows.Close()
			for vRows.Next() {
				var vi versionItem
				if err := vRows.Scan(&vi.ID, &vi.VersionNum, &vi.SizeBytes, &vi.SHA256Hex, &vi.CreatedByName, &vi.CreatedAt); err == nil {
					versions = append(versions, vi)
				}
			}
		}
	}

	httputil.WriteJSON(w, http.StatusOK, map[string]any{
		"node":            node,
		"is_starred":      isStarred,
		"owner_name":      ownerName,
		"created_by_name": createdByName,
		"breadcrumbs":     crumbs,
		"versions":        versions,
	})
}

type updateNodeRequest struct {
	Name       *string    `json:"name"`
	ParentID   *uuid.UUID `json:"parent_id"`
	MoveToRoot bool       `json:"move_to_root"`
}

func (s *Service) HandleUpdateNode(w http.ResponseWriter, r *http.Request) {
	p, _ := middleware.CurrentPrincipal(r.Context())
	isAdmin := p.Role == "admin"
	nodeID, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		httputil.WriteError(w, http.StatusBadRequest, "INVALID_ID", "Invalid item ID")
		return
	}

	node, _, err := s.resolver.ResolveNode(r.Context(), p.UserID, isAdmin, nodeID)
	if err != nil {
		httputil.WriteError(w, http.StatusForbidden, "ACCESS_DENIED", "Access denied")
		return
	}
	if node.IsTrashed {
		httputil.WriteError(w, http.StatusBadRequest, "ITEM_TRASHED", "Restore item from Trash before editing")
		return
	}
	if !access.AtLeast(node.EffectivePermission, access.LevelEditor) {
		httputil.WriteError(w, http.StatusForbidden, "ACCESS_DENIED", "Editor permission is required")
		return
	}

	var req updateNodeRequest
	if err := httputil.DecodeJSON(w, r, &req, 16*1024); err != nil {
		httputil.WriteError(w, http.StatusBadRequest, "INVALID_JSON", "Invalid update payload")
		return
	}

	newName := node.Name
	if req.Name != nil {
		clean, err := sanitizeItemName(*req.Name)
		if err != nil {
			httputil.WriteError(w, http.StatusBadRequest, "INVALID_NAME", err.Error())
			return
		}
		newName = clean
	}

	newParentID := node.ParentID
	if req.MoveToRoot {
		// Verify write permission at the space's root
		if node.SpaceType == "personal" && (node.OwnerID == nil || *node.OwnerID != p.UserID) {
			httputil.WriteError(w, http.StatusForbidden, "ACCESS_DENIED", "Only the drive owner can move items to their personal root")
			return
		}
		if node.SpaceType == "team_drive" && node.TeamDriveID != nil {
			perm, err := s.resolver.ResolveTeamDrivePermission(r.Context(), p.UserID, isAdmin, *node.TeamDriveID)
			if err != nil || !access.AtLeast(perm, access.LevelEditor) {
				httputil.WriteError(w, http.StatusForbidden, "ACCESS_DENIED", "Editor permission on Team Drive root is required")
				return
			}
		}
		newParentID = nil
	} else if req.ParentID != nil {
		destFolder, _, err := s.resolver.ResolveNode(r.Context(), p.UserID, isAdmin, *req.ParentID)
		if err != nil || destFolder.NodeType != "folder" || destFolder.IsTrashed {
			httputil.WriteError(w, http.StatusBadRequest, "INVALID_DESTINATION", "Destination must be an active accessible folder")
			return
		}
		if !access.AtLeast(destFolder.EffectivePermission, access.LevelEditor) {
			httputil.WriteError(w, http.StatusForbidden, "ACCESS_DENIED", "Editor permission on destination folder is required")
			return
		}
		// Require move within same personal owner or same Team Drive (cross-space copy uses /copy)
		if destFolder.SpaceType != node.SpaceType ||
			!equalUUIDPtr(destFolder.OwnerID, node.OwnerID) ||
			!equalUUIDPtr(destFolder.TeamDriveID, node.TeamDriveID) {
			httputil.WriteError(w, http.StatusBadRequest, "CROSS_SPACE_MOVE", "Moving across separate drives is not allowed; use Copy instead")
			return
		}
		if node.NodeType == "folder" {
			desc, err := s.resolver.IsDescendant(r.Context(), node.ID, destFolder.ID)
			if err != nil || desc {
				httputil.WriteError(w, http.StatusBadRequest, "CIRCULAR_MOVE", "Cannot move a folder into itself or one of its subfolders")
				return
			}
		}
		newParentID = &destFolder.ID
	}

	_, err = s.pool.Exec(r.Context(), `
		UPDATE nodes
		SET name = $2, parent_id = $3, updated_at = NOW()
		WHERE id = $1
	`, nodeID, newName, newParentID)
	if err != nil {
		httputil.WriteError(w, http.StatusConflict, "NAME_CONFLICT", "An item with that name already exists in the destination folder")
		return
	}

	s.auditor.Record(r.Context(), audit.Event{
		ActorUserID:   &p.UserID,
		ActorUsername: p.Username,
		IPAddress:     middleware.ClientIP(r.Context()),
		UserAgent:     r.UserAgent(),
		Action:        "node.updated",
		TargetType:    node.NodeType,
		TargetID:      nodeID.String(),
		TargetName:    newName,
	})

	updated, _, _ := s.resolver.ResolveNode(r.Context(), p.UserID, isAdmin, nodeID)
	httputil.WriteJSON(w, http.StatusOK, map[string]any{"node": updated})
}

type copyFileRequest struct {
	ParentID    *uuid.UUID `json:"parent_id"`
	TeamDriveID *uuid.UUID `json:"team_drive_id"`
	Name        string     `json:"name"`
}

func (s *Service) HandleCopyFile(w http.ResponseWriter, r *http.Request) {
	p, _ := middleware.CurrentPrincipal(r.Context())
	isAdmin := p.Role == "admin"
	nodeID, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		httputil.WriteError(w, http.StatusBadRequest, "INVALID_ID", "Invalid file ID")
		return
	}

	srcNode, _, err := s.resolver.ResolveNode(r.Context(), p.UserID, isAdmin, nodeID)
	if err != nil || srcNode.IsTrashed || srcNode.NodeType != "file" || srcNode.BlobID == nil {
		httputil.WriteError(w, http.StatusNotFound, "NOT_FOUND", "Active file not found")
		return
	}

	var req copyFileRequest
	_ = httputil.DecodeJSON(w, r, &req, 16*1024)

	desiredName := srcNode.Name
	if strings.TrimSpace(req.Name) != "" {
		clean, err := sanitizeItemName(req.Name)
		if err != nil {
			httputil.WriteError(w, http.StatusBadRequest, "INVALID_NAME", err.Error())
			return
		}
		desiredName = clean
	} else if equalUUIDPtr(req.ParentID, srcNode.ParentID) && equalUUIDPtr(req.TeamDriveID, srcNode.TeamDriveID) {
		desiredName = "Copy of " + srcNode.Name
	}

	spaceType, ownerID, resolvedTD, resolvedParent, code, msg, status := s.resolveUploadDestination(
		r.Context(), p, req.ParentID, req.TeamDriveID, "", srcNode.SizeBytes,
	)
	if code != "" {
		httputil.WriteError(w, status, code, msg)
		return
	}

	tx, err := s.pool.Begin(r.Context())
	if err != nil {
		httputil.WriteError(w, http.StatusInternalServerError, "DB_ERROR", "Transaction error")
		return
	}
	defer tx.Rollback(r.Context())

	if err := storage.LockReferences(r.Context(), tx); err != nil {
		httputil.WriteError(w, http.StatusInternalServerError, "DB_ERROR", "Failed to lock storage records")
		return
	}
	if _, err := tx.Exec(r.Context(), `UPDATE blobs SET ref_count = ref_count + 1 WHERE id = $1`, *srcNode.BlobID); err != nil {
		httputil.WriteError(w, http.StatusInternalServerError, "DB_ERROR", "Failed to reference blob")
		return
	}

	// Auto-rename if collision exists in target
	var exists bool
	_ = tx.QueryRow(r.Context(), `
		SELECT EXISTS(
			SELECT 1 FROM nodes
			WHERE is_trashed = FALSE
			  AND COALESCE(parent_id, '00000000-0000-0000-0000-000000000000'::uuid) = COALESCE($1, '00000000-0000-0000-0000-000000000000'::uuid)
			  AND COALESCE(owner_id, '00000000-0000-0000-0000-000000000000'::uuid) = COALESCE($2, '00000000-0000-0000-0000-000000000000'::uuid)
			  AND COALESCE(team_drive_id, '00000000-0000-0000-0000-000000000000'::uuid) = COALESCE($3, '00000000-0000-0000-0000-000000000000'::uuid)
			  AND LOWER(name) = LOWER($4)
		)
	`, resolvedParent, ownerID, resolvedTD, desiredName).Scan(&exists)
	if exists {
		if unique, err := findAvailableNameTx(r.Context(), tx, resolvedParent, ownerID, resolvedTD, desiredName); err == nil {
			desiredName = unique
		}
	}

	var copiedID uuid.UUID
	err = tx.QueryRow(r.Context(), `
		INSERT INTO nodes (
			parent_id, owner_id, team_drive_id, space_type, node_type,
			name, blob_id, size_bytes, mime_type, sha256_hex, version_num, created_by
		) VALUES ($1, $2, $3, $4, 'file', $5, $6, $7, $8, $9, 1, $10)
		RETURNING id
	`,
		resolvedParent, ownerID, resolvedTD, spaceType, desiredName,
		*srcNode.BlobID, srcNode.SizeBytes, srcNode.MimeType, srcNode.SHA256Hex, p.UserID,
	).Scan(&copiedID)
	if err != nil {
		httputil.WriteError(w, http.StatusInternalServerError, "DB_ERROR", "Failed to insert copied file")
		return
	}

	if spaceType == "personal" && ownerID != nil {
		_, err = tx.Exec(r.Context(), `UPDATE users SET used_bytes = used_bytes + $2, updated_at = NOW() WHERE id = $1`, *ownerID, srcNode.SizeBytes)
	} else if spaceType == "team_drive" && resolvedTD != nil {
		_, err = tx.Exec(r.Context(), `UPDATE team_drives SET used_bytes = used_bytes + $2, updated_at = NOW() WHERE id = $1`, *resolvedTD, srcNode.SizeBytes)
	}
	if err != nil {
		httputil.WriteError(w, http.StatusInternalServerError, "DB_ERROR", "Failed to update quota")
		return
	}

	if err := tx.Commit(r.Context()); err != nil {
		httputil.WriteError(w, http.StatusInternalServerError, "DB_ERROR", "Failed to commit copy")
		return
	}

	s.auditor.Record(r.Context(), audit.Event{
		ActorUserID:   &p.UserID,
		ActorUsername: p.Username,
		IPAddress:     middleware.ClientIP(r.Context()),
		UserAgent:     r.UserAgent(),
		Action:        "file.copied",
		TargetType:    "file",
		TargetID:      copiedID.String(),
		TargetName:    desiredName,
		Metadata:      map[string]any{"source_id": srcNode.ID.String(), "size_bytes": srcNode.SizeBytes},
	})

	copiedNode, _, _ := s.resolver.ResolveNode(r.Context(), p.UserID, isAdmin, copiedID)
	httputil.WriteJSON(w, http.StatusCreated, map[string]any{"file": copiedNode})
}

func (s *Service) HandleStarNode(w http.ResponseWriter, r *http.Request) {
	p, _ := middleware.CurrentPrincipal(r.Context())
	nodeID, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		httputil.WriteError(w, http.StatusBadRequest, "INVALID_ID", "Invalid item ID")
		return
	}
	if _, _, err := s.resolver.ResolveNode(r.Context(), p.UserID, p.Role == "admin", nodeID); err != nil {
		httputil.WriteError(w, http.StatusForbidden, "ACCESS_DENIED", "Access denied")
		return
	}
	_, _ = s.pool.Exec(r.Context(), `
		INSERT INTO starred_nodes (user_id, node_id) VALUES ($1, $2) ON CONFLICT DO NOTHING
	`, p.UserID, nodeID)
	httputil.WriteJSON(w, http.StatusOK, map[string]any{"starred": true})
}

func (s *Service) HandleUnstarNode(w http.ResponseWriter, r *http.Request) {
	p, _ := middleware.CurrentPrincipal(r.Context())
	nodeID, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		httputil.WriteError(w, http.StatusBadRequest, "INVALID_ID", "Invalid item ID")
		return
	}
	_, _ = s.pool.Exec(r.Context(), `DELETE FROM starred_nodes WHERE user_id = $1 AND node_id = $2`, p.UserID, nodeID)
	httputil.WriteJSON(w, http.StatusOK, map[string]any{"starred": false})
}

// --- Zero-Copy File Downloads, Sandboxed Previews & Folder ZIP Streaming -----

func FormatAttachmentDisposition(filename string) string {
	safeASCII := strings.Map(func(r rune) rune {
		if r < 0x20 || r > 0x7e || r == '"' || r == '\\' || r == ';' {
			return '_'
		}
		return r
	}, filename)
	if safeASCII == "" {
		safeASCII = "download"
	}
	encodedUTF8 := url.PathEscape(filename)
	return fmt.Sprintf(`attachment; filename="%s"; filename*=UTF-8''%s`, safeASCII, encodedUTF8)
}

func (s *Service) ServeStorageBlob(w http.ResponseWriter, r *http.Request, storageKey, downloadName, sha256Hex string) {
	w.Header().Set("Content-Disposition", FormatAttachmentDisposition(downloadName))
	w.Header().Set("Content-Type", "application/octet-stream")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	if sha256Hex != "" {
		w.Header().Set("X-Checksum-SHA256", sha256Hex)
	}

	// When behind host Nginx reverse proxy, offload multi-GB streaming & Range requests to Nginx sendfile!
	if r.Header.Get("X-Forwarded-Proto") != "" {
		w.Header().Set("X-Accel-Redirect", "/_internal_blobs/"+storageKey)
		w.WriteHeader(http.StatusOK)
		return
	}

	// Fallback direct file streaming (for direct loopback API tests without Nginx)
	f, err := os.Open(s.engine.BlobFilePath(storageKey))
	if err != nil {
		httputil.WriteError(w, http.StatusNotFound, "BLOB_MISSING", "Backing storage blob missing on disk")
		return
	}
	defer f.Close()
	st, err := f.Stat()
	if err != nil {
		httputil.WriteError(w, http.StatusInternalServerError, "STORAGE_ERROR", "Unable to stat storage blob")
		return
	}
	http.ServeContent(w, r, downloadName, st.ModTime(), f)
}

func (s *Service) HandleDownloadFile(w http.ResponseWriter, r *http.Request) {
	p, _ := middleware.CurrentPrincipal(r.Context())
	nodeID, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		httputil.WriteError(w, http.StatusBadRequest, "INVALID_ID", "Invalid file ID")
		return
	}

	node, _, err := s.resolver.ResolveNode(r.Context(), p.UserID, p.Role == "admin", nodeID)
	if err != nil {
		httputil.WriteError(w, http.StatusForbidden, "ACCESS_DENIED", "Access denied")
		return
	}
	if node.NodeType != "file" || node.IsTrashed {
		httputil.WriteError(w, http.StatusBadRequest, "NOT_A_FILE", "Target item is not an active downloadable file")
		return
	}

	s.serveDownload(w, r, node, p, "file.downloaded", nil)
}

// serveDownload sends the current or requested version of a file the caller is already allowed to
// read, and records it. `extra` is merged into the audit metadata.
func (s *Service) serveDownload(
	w http.ResponseWriter, r *http.Request,
	node *access.NodeInfo, p *middleware.Principal,
	action string, extra map[string]any,
) {
	storageKey := node.StorageKey
	shaHex := node.SHA256Hex
	dlName := node.Name

	if rawVer := strings.TrimSpace(r.URL.Query().Get("version")); rawVer != "" {
		vNum, err := strconv.Atoi(rawVer)
		if err != nil || vNum < 1 {
			httputil.WriteError(w, http.StatusBadRequest, "INVALID_VERSION", "Invalid version number")
			return
		}
		if vNum != node.VersionNum {
			err = s.pool.QueryRow(r.Context(), `
				SELECT b.storage_key, nv.sha256_hex
				FROM node_versions nv
				JOIN blobs b ON b.id = nv.blob_id
				WHERE nv.node_id = $1 AND nv.version_num = $2
			`, node.ID, vNum).Scan(&storageKey, &shaHex)
			if err != nil {
				httputil.WriteError(w, http.StatusNotFound, "VERSION_NOT_FOUND", "Historical file version not found")
				return
			}
			ext := filepath.Ext(node.Name)
			dlName = fmt.Sprintf("%s (v%d)%s", strings.TrimSuffix(node.Name, ext), vNum, ext)
		}
	}

	meta := map[string]any{"sha256": shaHex}
	for k, v := range extra {
		meta[k] = v
	}
	s.auditor.Record(r.Context(), audit.Event{
		ActorUserID:   &p.UserID,
		ActorUsername: p.Username,
		IPAddress:     middleware.ClientIP(r.Context()),
		UserAgent:     r.UserAgent(),
		Action:        action,
		TargetType:    "file",
		TargetID:      node.ID.String(),
		TargetName:    dlName,
		Metadata:      meta,
	})

	s.ServeStorageBlob(w, r, storageKey, dlName, shaHex)
}

func (s *Service) HandlePreviewFile(w http.ResponseWriter, r *http.Request) {
	p, _ := middleware.CurrentPrincipal(r.Context())
	nodeID, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		httputil.WriteError(w, http.StatusBadRequest, "INVALID_ID", "Invalid file ID")
		return
	}

	node, _, err := s.resolver.ResolveNode(r.Context(), p.UserID, p.Role == "admin", nodeID)
	if err != nil || node.NodeType != "file" || node.IsTrashed {
		httputil.WriteError(w, http.StatusNotFound, "NOT_FOUND", "File not found")
		return
	}

	s.servePreview(w, node)
}

// servePreview writes an inline preview of a file the caller is already allowed to read.
func (s *Service) servePreview(w http.ResponseWriter, node *access.NodeInfo) {
	// Strictly allow ONLY safe passive formats for binary preview (NEVER HTML, JS, or SVG!)
	switch node.MimeType {
	case "image/png", "image/jpeg", "image/gif", "image/webp", "application/pdf":
		if node.SizeBytes > 50*1024*1024 {
			httputil.WriteError(w, http.StatusRequestEntityTooLarge, "PREVIEW_TOO_LARGE", "File is larger than 50 MB; download to view")
			return
		}
		f, err := os.Open(s.engine.BlobFilePath(node.StorageKey))
		if err != nil {
			httputil.WriteError(w, http.StatusNotFound, "BLOB_MISSING", "Blob missing")
			return
		}
		defer f.Close()

		w.Header().Set("Content-Type", node.MimeType)
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("Content-Security-Policy", "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; sandbox")
		w.Header().Set("Cache-Control", "private, max-age=60")
		_, _ = io.Copy(w, f)
		return
	}

	// Text / Code safe JSON snippet preview (reads up to 256 KiB and returns JSON so browser NEVER renders raw HTML!)
	const maxSnippet = 256 * 1024
	f, err := os.Open(s.engine.BlobFilePath(node.StorageKey))
	if err != nil {
		httputil.WriteError(w, http.StatusNotFound, "BLOB_MISSING", "Blob missing")
		return
	}
	defer f.Close()

	buf := make([]byte, maxSnippet)
	n, _ := io.ReadFull(f, buf)
	sample := buf[:n]

	// Check if valid UTF-8 without NUL bytes
	if bytesContainNull(sample) || !utf8.Valid(sample) {
		httputil.WriteJSON(w, http.StatusOK, map[string]any{
			"preview_kind": "binary",
			"mime_type":    node.MimeType,
			"size_bytes":   node.SizeBytes,
			"sha256_hex":   node.SHA256Hex,
		})
		return
	}

	httputil.WriteJSON(w, http.StatusOK, map[string]any{
		"preview_kind": "text",
		"mime_type":    node.MimeType,
		"text":         string(sample),
		"truncated":    node.SizeBytes > int64(n),
		"size_bytes":   node.SizeBytes,
		"sha256_hex":   node.SHA256Hex,
	})
}

func bytesContainNull(b []byte) bool {
	for _, c := range b {
		if c == 0 {
			return true
		}
	}
	return false
}

func (s *Service) HandleDownloadFolderZip(w http.ResponseWriter, r *http.Request) {
	p, _ := middleware.CurrentPrincipal(r.Context())
	folderID, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		httputil.WriteError(w, http.StatusBadRequest, "INVALID_ID", "Invalid folder ID")
		return
	}

	folder, _, err := s.resolver.ResolveNode(r.Context(), p.UserID, p.Role == "admin", folderID)
	if err != nil || folder.NodeType != "folder" || folder.IsTrashed {
		httputil.WriteError(w, http.StatusNotFound, "NOT_FOUND", "Active folder not found")
		return
	}

	rows, err := s.pool.Query(r.Context(), `
		WITH RECURSIVE tree AS (
			SELECT n.id, n.parent_id, n.node_type, n.name, n.blob_id, n.size_bytes, n.updated_at,
			       n.name AS rel_path, 0 AS depth
			FROM nodes n
			WHERE n.parent_id = $1 AND n.is_trashed = FALSE
			UNION ALL
			SELECT c.id, c.parent_id, c.node_type, c.name, c.blob_id, c.size_bytes, c.updated_at,
			       t.rel_path || '/' || c.name AS rel_path, t.depth + 1
			FROM nodes c
			JOIN tree t ON c.parent_id = t.id
			WHERE c.is_trashed = FALSE AND t.depth < 32
		)
		SELECT t.node_type, t.rel_path, COALESCE(b.storage_key, ''), t.size_bytes, t.updated_at
		FROM tree t
		LEFT JOIN blobs b ON b.id = t.blob_id
		ORDER BY t.rel_path ASC
	`, folderID)
	if err != nil {
		httputil.WriteError(w, http.StatusInternalServerError, "DB_ERROR", "Failed to traverse folder tree")
		return
	}
	defer rows.Close()

	type zipEntry struct {
		nodeType   string
		relPath    string
		storageKey string
		sizeBytes  int64
		modTime    time.Time
	}
	entries := make([]zipEntry, 0)
	var totalBytes int64
	const maxZipSourceBytes = 20 * 1024 * 1024 * 1024 // 20 GiB guardrail

	for rows.Next() {
		var ze zipEntry
		if err := rows.Scan(&ze.nodeType, &ze.relPath, &ze.storageKey, &ze.sizeBytes, &ze.modTime); err == nil {
			totalBytes += ze.sizeBytes
			if totalBytes > maxZipSourceBytes {
				rows.Close()
				httputil.WriteError(w, http.StatusRequestEntityTooLarge, "ARCHIVE_TOO_LARGE", "Folder exceeds 20 GiB streaming ZIP limit; download large files individually")
				return
			}
			entries = append(entries, ze)
		}
	}
	rows.Close()

	zipName := folder.Name + ".zip"
	w.Header().Set("Content-Type", "application/zip")
	w.Header().Set("Content-Disposition", FormatAttachmentDisposition(zipName))
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.WriteHeader(http.StatusOK)

	zw := zip.NewWriter(w)
	defer zw.Close()

	rootPrefix := folder.Name + "/"
	for _, ze := range entries {
		if ze.nodeType == "folder" {
			hdr := &zip.FileHeader{
				Name:     rootPrefix + ze.relPath + "/",
				Modified: ze.modTime,
			}
			_, _ = zw.CreateHeader(hdr)
			continue
		}
		if ze.storageKey == "" {
			continue
		}
		f, err := os.Open(s.engine.BlobFilePath(ze.storageKey))
		if err != nil {
			continue
		}
		hdr := &zip.FileHeader{
			Name:     rootPrefix + ze.relPath,
			Method:   zip.Store, // Fast zero-CPU streaming at full gigabit LAN speeds!
			Modified: ze.modTime,
		}
		if ew, err := zw.CreateHeader(hdr); err == nil {
			_, _ = io.Copy(ew, f)
		}
		_ = f.Close()
	}

	s.auditor.Record(r.Context(), audit.Event{
		ActorUserID:   &p.UserID,
		ActorUsername: p.Username,
		IPAddress:     middleware.ClientIP(r.Context()),
		UserAgent:     r.UserAgent(),
		Action:        "folder.downloaded_zip",
		TargetType:    "folder",
		TargetID:      folder.ID.String(),
		TargetName:    folder.Name,
		Metadata:      map[string]any{"entry_count": len(entries), "total_bytes": totalBytes},
	})
}

func (s *Service) HandleRestoreFileVersion(w http.ResponseWriter, r *http.Request) {
	p, _ := middleware.CurrentPrincipal(r.Context())
	fileID, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		httputil.WriteError(w, http.StatusBadRequest, "INVALID_ID", "Invalid file ID")
		return
	}
	targetVersion, err := strconv.Atoi(chi.URLParam(r, "version"))
	if err != nil || targetVersion < 1 {
		httputil.WriteError(w, http.StatusBadRequest, "INVALID_VERSION", "Invalid version number")
		return
	}

	node, _, err := s.resolver.ResolveNode(r.Context(), p.UserID, p.Role == "admin", fileID)
	if err != nil || node.NodeType != "file" || node.IsTrashed || node.BlobID == nil {
		httputil.WriteError(w, http.StatusNotFound, "NOT_FOUND", "Active file not found")
		return
	}
	if !access.AtLeast(node.EffectivePermission, access.LevelEditor) {
		httputil.WriteError(w, http.StatusForbidden, "ACCESS_DENIED", "Editor permission is required to restore versions")
		return
	}

	tx, err := s.pool.Begin(r.Context())
	if err != nil {
		httputil.WriteError(w, http.StatusInternalServerError, "DB_ERROR", "Transaction error")
		return
	}
	defer tx.Rollback(r.Context())

	if err := storage.LockReferences(r.Context(), tx); err != nil {
		httputil.WriteError(w, http.StatusInternalServerError, "DB_ERROR", "Failed to lock storage records")
		return
	}

	// Read the file again under a lock: it may have changed since the permission check.
	err = tx.QueryRow(r.Context(), `
		SELECT version_num, blob_id, size_bytes, sha256_hex
		FROM nodes WHERE id = $1 AND is_trashed = FALSE FOR UPDATE
	`, fileID).Scan(&node.VersionNum, &node.BlobID, &node.SizeBytes, &node.SHA256Hex)
	if err != nil {
		httputil.WriteError(w, http.StatusNotFound, "NOT_FOUND", "Active file not found")
		return
	}

	var histBlobID uuid.UUID
	var histSize int64
	var histSHA string
	var histMime string
	err = tx.QueryRow(r.Context(), `
		SELECT nv.blob_id, nv.size_bytes, nv.sha256_hex, b.detected_mime
		FROM node_versions nv
		JOIN blobs b ON b.id = nv.blob_id
		WHERE nv.node_id = $1 AND nv.version_num = $2
	`, fileID, targetVersion).Scan(&histBlobID, &histSize, &histSHA, &histMime)
	if err != nil {
		httputil.WriteError(w, http.StatusNotFound, "VERSION_NOT_FOUND", "Historical version not found")
		return
	}

	// Archive current active version into node_versions
	_, err = tx.Exec(r.Context(), `
		INSERT INTO node_versions (node_id, version_num, blob_id, size_bytes, sha256_hex, created_by)
		VALUES ($1, $2, $3, $4, $5, $6)
	`, fileID, node.VersionNum, *node.BlobID, node.SizeBytes, node.SHA256Hex, p.UserID)
	if err != nil {
		httputil.WriteError(w, http.StatusInternalServerError, "DB_ERROR", "Failed to archive current version")
		return
	}

	// histBlobID is now referenced in BOTH node_versions AND active nodes.blob_id -> increment ref_count by 1!
	if _, err := tx.Exec(r.Context(), `UPDATE blobs SET ref_count = ref_count + 1 WHERE id = $1`, histBlobID); err != nil {
		httputil.WriteError(w, http.StatusInternalServerError, "DB_ERROR", "Failed to update blob ref count")
		return
	}

	newVer := node.VersionNum + 1
	if _, err := tx.Exec(r.Context(), `
		UPDATE nodes
		SET blob_id = $2, size_bytes = $3, sha256_hex = $4, mime_type = $5, version_num = $6, updated_at = NOW()
		WHERE id = $1
	`, fileID, histBlobID, histSize, histSHA, histMime, newVer); err != nil {
		httputil.WriteError(w, http.StatusInternalServerError, "DB_ERROR", "Failed to restore file version")
		return
	}

	added := histSize
	if settings, err := db.LoadRuntimeSettings(r.Context(), s.pool, s.cfg); err == nil {
		freed, err := storage.PruneVersionsTx(r.Context(), tx, fileID, settings.MaxFileVersions)
		if err != nil {
			httputil.WriteError(w, http.StatusInternalServerError, "DB_ERROR", "Failed to remove old file versions")
			return
		}
		added -= freed
	}
	if err := storage.AddUsageTx(r.Context(), tx, spaceOf(node), added); errors.Is(err, storage.ErrQuotaExceeded) {
		httputil.WriteError(w, http.StatusInsufficientStorage, "QUOTA_EXCEEDED", "Not enough storage quota left: the current version is kept as an old version")
		return
	} else if err != nil {
		httputil.WriteError(w, http.StatusInternalServerError, "DB_ERROR", "Failed to update storage quota")
		return
	}

	if err := tx.Commit(r.Context()); err != nil {
		httputil.WriteError(w, http.StatusInternalServerError, "DB_ERROR", "Failed to commit version restore")
		return
	}

	s.auditor.Record(r.Context(), audit.Event{
		ActorUserID:   &p.UserID,
		ActorUsername: p.Username,
		IPAddress:     middleware.ClientIP(r.Context()),
		UserAgent:     r.UserAgent(),
		Action:        "file.version_restored",
		TargetType:    "file",
		TargetID:      fileID.String(),
		TargetName:    node.Name,
		Metadata:      map[string]any{"restored_version": targetVersion, "version": newVer},
	})

	updated, _, _ := s.resolver.ResolveNode(r.Context(), p.UserID, p.Role == "admin", fileID)
	httputil.WriteJSON(w, http.StatusOK, map[string]any{"file": updated})
}

func spaceOf(node *access.NodeInfo) storage.Space {
	return storage.Space{Type: node.SpaceType, OwnerID: node.OwnerID, TeamDriveID: node.TeamDriveID}
}

// HandleDeleteFileVersion permanently deletes one old version, to free the quota it uses.
func (s *Service) HandleDeleteFileVersion(w http.ResponseWriter, r *http.Request) {
	p, _ := middleware.CurrentPrincipal(r.Context())
	fileID, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		httputil.WriteError(w, http.StatusBadRequest, "INVALID_ID", "Invalid file ID")
		return
	}
	version, err := strconv.Atoi(chi.URLParam(r, "version"))
	if err != nil || version < 1 {
		httputil.WriteError(w, http.StatusBadRequest, "INVALID_VERSION", "Invalid version number")
		return
	}
	node, _, err := s.resolver.ResolveNode(r.Context(), p.UserID, p.Role == "admin", fileID)
	if err != nil || node.NodeType != "file" || node.IsTrashed {
		httputil.WriteError(w, http.StatusNotFound, "NOT_FOUND", "Active file not found")
		return
	}
	if !access.AtLeast(node.EffectivePermission, access.LevelEditor) {
		httputil.WriteError(w, http.StatusForbidden, "ACCESS_DENIED", "Editor permission is required to delete versions")
		return
	}

	var freed int64
	err = pgx.BeginFunc(r.Context(), s.pool, func(tx pgx.Tx) error {
		if err := storage.LockReferences(r.Context(), tx); err != nil {
			return err
		}
		var exists bool
		if err := tx.QueryRow(r.Context(), `SELECT TRUE FROM nodes WHERE id = $1 FOR UPDATE`, fileID).Scan(&exists); err != nil {
			return err
		}
		if err := tx.QueryRow(r.Context(), `
			SELECT TRUE FROM node_versions WHERE node_id = $1 AND version_num = $2
		`, fileID, version).Scan(&exists); err != nil {
			return err
		}
		var err error
		if freed, err = storage.DeleteVersionTx(r.Context(), tx, fileID, version); err != nil {
			return err
		}
		return storage.AddUsageTx(r.Context(), tx, spaceOf(node), -freed)
	})
	if errors.Is(err, pgx.ErrNoRows) {
		httputil.WriteError(w, http.StatusNotFound, "VERSION_NOT_FOUND", "Historical version not found")
		return
	}
	if err != nil {
		httputil.WriteError(w, http.StatusInternalServerError, "DB_ERROR", "Failed to delete version")
		return
	}

	s.auditor.Record(r.Context(), audit.Event{
		ActorUserID:   &p.UserID,
		ActorUsername: p.Username,
		IPAddress:     middleware.ClientIP(r.Context()),
		UserAgent:     r.UserAgent(),
		Action:        "file.version_deleted",
		TargetType:    "file",
		TargetID:      fileID.String(),
		TargetName:    node.Name,
		Metadata:      map[string]any{"version": version, "size_bytes": freed},
	})
	httputil.WriteJSON(w, http.StatusOK, map[string]any{"status": "deleted"})
}

// --- Trash, Restore & Permanent Deletion -------------------------------------

// trashSubtree moves an item and everything in it to Trash. Parts an administrator removed earlier
// stay separate entries, so restoring this item never brings them back.
func (s *Service) trashSubtree(ctx context.Context, nodeID, actorID uuid.UUID, byAdmin bool) error {
	_, err := s.pool.Exec(ctx, `
		WITH RECURSIVE sub AS (
			SELECT id FROM nodes WHERE id = $1
			UNION ALL
			SELECT c.id FROM nodes c JOIN sub s ON c.parent_id = s.id
			WHERE c.removed_by_admin = FALSE
		)
		UPDATE nodes
		SET
			is_trashed = TRUE,
			is_trash_root = (id = $1),
			trashed_at = NOW(),
			trashed_by = $2,
			removed_by_admin = $3,
			updated_at = NOW()
		WHERE id IN (SELECT id FROM sub)
	`, nodeID, actorID, byAdmin)
	return err
}

// holdsAdminRemoval reports whether an administrator removed the item or anything inside it.
func (s *Service) holdsAdminRemoval(ctx context.Context, nodeID uuid.UUID) (bool, error) {
	var held bool
	err := s.pool.QueryRow(ctx, `
		WITH RECURSIVE sub AS (
			SELECT id, removed_by_admin FROM nodes WHERE id = $1
			UNION ALL
			SELECT c.id, c.removed_by_admin FROM nodes c JOIN sub s ON c.parent_id = s.id
		)
		SELECT EXISTS(SELECT 1 FROM sub WHERE removed_by_admin)
	`, nodeID).Scan(&held)
	return held, err
}

func (s *Service) HandleTrashNode(w http.ResponseWriter, r *http.Request) {
	p, _ := middleware.CurrentPrincipal(r.Context())
	nodeID, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		httputil.WriteError(w, http.StatusBadRequest, "INVALID_ID", "Invalid item ID")
		return
	}

	node, _, err := s.resolver.ResolveNode(r.Context(), p.UserID, p.Role == "admin", nodeID)
	if err != nil {
		httputil.WriteError(w, http.StatusForbidden, "ACCESS_DENIED", "Access denied")
		return
	}
	if !access.AtLeast(node.EffectivePermission, access.LevelEditor) {
		httputil.WriteError(w, http.StatusForbidden, "ACCESS_DENIED", "Editor permission is required to move items to Trash")
		return
	}
	if node.IsTrashed {
		httputil.WriteJSON(w, http.StatusOK, map[string]any{"status": "already_trashed"})
		return
	}

	if err := s.trashSubtree(r.Context(), nodeID, p.UserID, false); err != nil {
		httputil.WriteError(w, http.StatusInternalServerError, "DB_ERROR", "Failed to move item to Trash")
		return
	}

	s.auditor.Record(r.Context(), audit.Event{
		ActorUserID:   &p.UserID,
		ActorUsername: p.Username,
		IPAddress:     middleware.ClientIP(r.Context()),
		UserAgent:     r.UserAgent(),
		Action:        "node.trashed",
		TargetType:    node.NodeType,
		TargetID:      nodeID.String(),
		TargetName:    node.Name,
	})

	httputil.WriteJSON(w, http.StatusOK, map[string]any{"status": "trashed"})
}

func (s *Service) HandleListTrash(w http.ResponseWriter, r *http.Request) {
	p, _ := middleware.CurrentPrincipal(r.Context())

	rows, err := s.pool.Query(r.Context(), `
		SELECT
			n.id, n.parent_id, n.owner_id, COALESCE(u.display_name, ''),
			n.team_drive_id, COALESCE(td.name, ''),
			n.space_type, n.node_type, n.name, n.size_bytes, n.mime_type,
			n.sha256_hex, n.version_num, n.trashed_at, n.created_at, n.updated_at, n.removed_by_admin
		FROM nodes n
		LEFT JOIN users u ON u.id = n.owner_id
		LEFT JOIN team_drives td ON td.id = n.team_drive_id
		WHERE n.is_trashed = TRUE
		  AND n.is_trash_root = TRUE
		  AND (
		      (n.space_type = 'personal' AND n.owner_id = $1)
		      OR (
		          n.space_type = 'team_drive' AND (
		              $2 = TRUE
		              OR EXISTS (
		                  SELECT 1 FROM team_drive_members tdm
		                  WHERE tdm.team_drive_id = n.team_drive_id
		                    AND tdm.permission IN ('editor', 'manager')
		                    AND (
		                        tdm.target_user_id = $1
		                        OR tdm.target_group_id IN (SELECT group_id FROM group_members WHERE user_id = $1)
		                    )
		              )
		          )
		      )
		  )
		ORDER BY n.trashed_at DESC
	`, p.UserID, p.Role == "admin")
	if err != nil {
		httputil.WriteError(w, http.StatusInternalServerError, "DB_ERROR", "Failed to list Trash")
		return
	}
	defer rows.Close()

	items := make([]NodeListItem, 0)
	for rows.Next() {
		var it NodeListItem
		it.IsTrashed = true
		it.EffectivePermission = access.LevelEditor
		if err := rows.Scan(
			&it.ID, &it.ParentID, &it.OwnerID, &it.OwnerDisplayName,
			&it.TeamDriveID, &it.TeamDriveName,
			&it.SpaceType, &it.NodeType, &it.Name, &it.SizeBytes, &it.MimeType,
			&it.SHA256Hex, &it.VersionNum, &it.TrashedAt, &it.CreatedAt, &it.UpdatedAt, &it.RemovedByAdmin,
		); err == nil {
			items = append(items, it)
		}
	}

	httputil.WriteJSON(w, http.StatusOK, map[string]any{"items": items})
}

// restoreSubtree brings an item back from Trash and returns the name it ended up with.
func (s *Service) restoreSubtree(ctx context.Context, node *access.NodeInfo) (string, error) {
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return "", err
	}
	defer tx.Rollback(ctx)

	// If original parent is still trashed (or missing), restore directly to the space's root
	targetParent := node.ParentID
	if targetParent != nil {
		var parentActive bool
		_ = tx.QueryRow(ctx, `
			SELECT EXISTS(SELECT 1 FROM nodes WHERE id = $1 AND is_trashed = FALSE)
		`, *targetParent).Scan(&parentActive)
		if !parentActive {
			targetParent = nil
		}
	}

	restoredName := node.Name
	var collision bool
	_ = tx.QueryRow(ctx, `
		SELECT EXISTS(
			SELECT 1 FROM nodes
			WHERE is_trashed = FALSE
			  AND id <> $5
			  AND COALESCE(parent_id, '00000000-0000-0000-0000-000000000000'::uuid) = COALESCE($1, '00000000-0000-0000-0000-000000000000'::uuid)
			  AND COALESCE(owner_id, '00000000-0000-0000-0000-000000000000'::uuid) = COALESCE($2, '00000000-0000-0000-0000-000000000000'::uuid)
			  AND COALESCE(team_drive_id, '00000000-0000-0000-0000-000000000000'::uuid) = COALESCE($3, '00000000-0000-0000-0000-000000000000'::uuid)
			  AND LOWER(name) = LOWER($4)
		)
	`, targetParent, node.OwnerID, node.TeamDriveID, restoredName, node.ID).Scan(&collision)
	if collision {
		if unique, err := findAvailableNameTx(ctx, tx, targetParent, node.OwnerID, node.TeamDriveID, restoredName); err == nil {
			restoredName = unique
		}
	}

	if _, err := tx.Exec(ctx, `
		UPDATE nodes SET parent_id = $2, name = $3 WHERE id = $1
	`, node.ID, targetParent, restoredName); err != nil {
		return "", err
	}

	_, err = tx.Exec(ctx, `
		WITH RECURSIVE sub AS (
			SELECT id FROM nodes WHERE id = $1
			UNION ALL
			SELECT c.id FROM nodes c JOIN sub s ON c.parent_id = s.id
			WHERE c.is_trash_root = FALSE
		)
		UPDATE nodes
		SET is_trashed = FALSE, is_trash_root = FALSE, trashed_at = NULL, trashed_by = NULL, removed_by_admin = FALSE, updated_at = NOW()
		WHERE id IN (SELECT id FROM sub)
	`, node.ID)
	if err != nil {
		return "", err
	}

	if err := tx.Commit(ctx); err != nil {
		return "", err
	}
	return restoredName, nil
}

func (s *Service) HandleRestoreNode(w http.ResponseWriter, r *http.Request) {
	p, _ := middleware.CurrentPrincipal(r.Context())
	nodeID, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		httputil.WriteError(w, http.StatusBadRequest, "INVALID_ID", "Invalid item ID")
		return
	}

	node, _, err := s.resolver.ResolveNode(r.Context(), p.UserID, p.Role == "admin", nodeID)
	if err != nil || !access.AtLeast(node.EffectivePermission, access.LevelEditor) {
		httputil.WriteError(w, http.StatusForbidden, "ACCESS_DENIED", "Access denied")
		return
	}
	if !node.IsTrashed {
		httputil.WriteJSON(w, http.StatusOK, map[string]any{"status": "active"})
		return
	}
	if node.RemovedByAdmin && p.Role != "admin" {
		httputil.WriteError(w, http.StatusForbidden, "REMOVED_BY_ADMIN", "An administrator removed this item. Only an administrator can restore it.")
		return
	}

	restoredName, err := s.restoreSubtree(r.Context(), node)
	if err != nil {
		httputil.WriteError(w, http.StatusInternalServerError, "DB_ERROR", "Failed to restore item")
		return
	}

	s.auditor.Record(r.Context(), audit.Event{
		ActorUserID:   &p.UserID,
		ActorUsername: p.Username,
		IPAddress:     middleware.ClientIP(r.Context()),
		UserAgent:     r.UserAgent(),
		Action:        "node.restored",
		TargetType:    node.NodeType,
		TargetID:      nodeID.String(),
		TargetName:    restoredName,
	})

	httputil.WriteJSON(w, http.StatusOK, map[string]any{"status": "restored", "name": restoredName})
}

func (s *Service) HandlePermanentDeleteNode(w http.ResponseWriter, r *http.Request) {
	p, _ := middleware.CurrentPrincipal(r.Context())
	nodeID, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		httputil.WriteError(w, http.StatusBadRequest, "INVALID_ID", "Invalid item ID")
		return
	}

	node, _, err := s.resolver.ResolveNode(r.Context(), p.UserID, p.Role == "admin", nodeID)
	if err != nil {
		httputil.WriteError(w, http.StatusForbidden, "ACCESS_DENIED", "Access denied")
		return
	}
	// Permanent deletion requires Manager+ (or Personal Owner)
	if !access.AtLeast(node.EffectivePermission, access.LevelManager) {
		httputil.WriteError(w, http.StatusForbidden, "ACCESS_DENIED", "Owner or Manager permission is required for permanent deletion")
		return
	}

	if p.Role != "admin" {
		held, err := s.holdsAdminRemoval(r.Context(), nodeID)
		if err != nil {
			httputil.WriteError(w, http.StatusInternalServerError, "DB_ERROR", "Failed to check item")
			return
		}
		if held {
			httputil.WriteError(w, http.StatusForbidden, "REMOVED_BY_ADMIN", "An administrator removed this item or something inside it. Only an administrator can delete it.")
			return
		}
	}

	if err := storage.PurgeNodeSubtree(r.Context(), s.pool, nodeID); err != nil {
		httputil.WriteError(w, http.StatusInternalServerError, "PURGE_FAILED", "Failed to permanently delete item")
		return
	}
	if s.gc != nil {
		_, _, _ = s.gc.ReapUnreferencedBlobs(r.Context())
	}

	s.auditor.Record(r.Context(), audit.Event{
		ActorUserID:   &p.UserID,
		ActorUsername: p.Username,
		IPAddress:     middleware.ClientIP(r.Context()),
		UserAgent:     r.UserAgent(),
		Action:        "node.purged",
		TargetType:    node.NodeType,
		TargetID:      nodeID.String(),
		TargetName:    node.Name,
	})

	httputil.WriteJSON(w, http.StatusOK, map[string]any{"status": "deleted_permanently"})
}

func (s *Service) HandleEmptyTrash(w http.ResponseWriter, r *http.Request) {
	p, _ := middleware.CurrentPrincipal(r.Context())

	rows, err := s.pool.Query(r.Context(), `
		SELECT id
		FROM nodes
		WHERE is_trashed = TRUE
		  AND is_trash_root = TRUE
		  AND space_type = 'personal'
		  AND owner_id = $1
	`, p.UserID)
	if err != nil {
		httputil.WriteError(w, http.StatusInternalServerError, "DB_ERROR", "Failed to query Trash")
		return
	}
	var ids []uuid.UUID
	for rows.Next() {
		var id uuid.UUID
		if err := rows.Scan(&id); err == nil {
			ids = append(ids, id)
		}
	}
	rows.Close()

	purged := 0
	for _, id := range ids {
		// Items an administrator removed stay until an administrator or retention clears them.
		if held, err := s.holdsAdminRemoval(r.Context(), id); err != nil || (held && p.Role != "admin") {
			continue
		}
		if err := storage.PurgeNodeSubtree(r.Context(), s.pool, id); err == nil {
			purged++
		}
	}
	if s.gc != nil && purged > 0 {
		_, _, _ = s.gc.ReapUnreferencedBlobs(r.Context())
	}

	s.auditor.Record(r.Context(), audit.Event{
		ActorUserID:   &p.UserID,
		ActorUsername: p.Username,
		IPAddress:     middleware.ClientIP(r.Context()),
		UserAgent:     r.UserAgent(),
		Action:        "trash.emptied",
		TargetType:    "trash",
		TargetName:    p.Username,
		Metadata:      map[string]any{"purged_roots": purged},
	})

	httputil.WriteJSON(w, http.StatusOK, map[string]any{"status": "emptied", "purged_count": purged})
}

func equalUUIDPtr(a, b *uuid.UUID) bool {
	if a == nil && b == nil {
		return true
	}
	if a == nil || b == nil {
		return false
	}
	return *a == *b
}
