package shares

import (
	"errors"
	"fmt"
	"net/http"
	"path/filepath"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"

	"hermes/backend/internal/access"
	"hermes/backend/internal/audit"
	"hermes/backend/internal/db"
	"hermes/backend/internal/httputil"
	"hermes/backend/internal/middleware"
	"hermes/backend/internal/security"
	"hermes/backend/internal/storage"
)

func (s *Service) ShareLinkManagementRoutes() chi.Router {
	r := chi.NewRouter()
	r.Get("/", s.HandleListMyShareLinks)
	r.Post("/", s.HandleCreateShareLink)
	r.Patch("/{id}", s.HandleUpdateShareLink)
	r.Delete("/{id}", s.HandleDeactivateShareLink)
	return r
}

func (s *Service) PublicInternalLinkRoutes() chi.Router {
	r := chi.NewRouter()
	r.Get("/{token}", s.HandleInspectPublicLink)
	r.Get("/{token}/download", s.HandleDownloadPublicLink)
	r.Put("/{token}/upload", s.HandleUploadToPublicLink)
	r.Post("/{token}/upload", s.HandleUploadToPublicLink)
	return r
}

func (s *Service) HandleListMyShareLinks(w http.ResponseWriter, r *http.Request) {
	p, _ := middleware.CurrentPrincipal(r.Context())
	showAll := p.Role == "admin" && r.URL.Query().Get("all") == "true"

	rows, err := s.pool.Query(r.Context(), `
		SELECT
			sl.id, sl.node_id, n.name, n.node_type, n.size_bytes,
			sl.token, sl.label, sl.permission, sl.require_auth,
			(sl.password_hash IS NOT NULL) AS has_password,
			sl.max_downloads, sl.download_count, sl.expires_at, sl.is_active,
			COALESCE(u.display_name, ''), sl.created_at
		FROM share_links sl
		JOIN nodes n ON n.id = sl.node_id
		LEFT JOIN users u ON u.id = sl.created_by
		WHERE sl.is_active = TRUE
		  AND n.is_trashed = FALSE
		  AND ($2 = TRUE OR sl.created_by = $1)
		ORDER BY sl.created_at DESC
	`, p.UserID, showAll)
	if err != nil {
		httputil.WriteError(w, http.StatusInternalServerError, "DB_ERROR", "Failed to list internal share links")
		return
	}
	defer rows.Close()

	type linkItem struct {
		ID            uuid.UUID  `json:"id"`
		NodeID        uuid.UUID  `json:"node_id"`
		NodeName      string     `json:"node_name"`
		NodeType      string     `json:"node_type"`
		SizeBytes     int64      `json:"size_bytes"`
		Token         string     `json:"token"`
		Label         string     `json:"label"`
		Permission    string     `json:"permission"`
		RequireAuth   bool       `json:"require_auth"`
		HasPassword   bool       `json:"has_password"`
		MaxDownloads  *int       `json:"max_downloads"`
		DownloadCount int        `json:"download_count"`
		ExpiresAt     *time.Time `json:"expires_at"`
		IsActive      bool       `json:"is_active"`
		CreatedByName string     `json:"created_by_name"`
		CreatedAt     time.Time  `json:"created_at"`
	}

	links := make([]linkItem, 0)
	for rows.Next() {
		var it linkItem
		if err := rows.Scan(
			&it.ID, &it.NodeID, &it.NodeName, &it.NodeType, &it.SizeBytes,
			&it.Token, &it.Label, &it.Permission, &it.RequireAuth,
			&it.HasPassword, &it.MaxDownloads, &it.DownloadCount,
			&it.ExpiresAt, &it.IsActive, &it.CreatedByName, &it.CreatedAt,
		); err == nil {
			links = append(links, it)
		}
	}

	httputil.WriteJSON(w, http.StatusOK, map[string]any{"links": links})
}

// createShareLinkRequest is strict unless told otherwise: a link needs sign-in unless
// require_auth is false, and lasts 7 days unless expires_in_hours is set (0 = no expiry).
type createShareLinkRequest struct {
	NodeID         uuid.UUID `json:"node_id"`
	Label          string    `json:"label"`
	Permission     string    `json:"permission"` // "viewer" | "uploader"
	RequireAuth    *bool     `json:"require_auth"`
	Password       string    `json:"password"`
	MaxDownloads   *int      `json:"max_downloads"`
	ExpiresInHours *int      `json:"expires_in_hours"`
}

func (s *Service) HandleCreateShareLink(w http.ResponseWriter, r *http.Request) {
	p, _ := middleware.CurrentPrincipal(r.Context())

	var req createShareLinkRequest
	if err := httputil.DecodeJSON(w, r, &req, 16*1024); err != nil {
		httputil.WriteError(w, http.StatusBadRequest, "INVALID_JSON", "Invalid share link payload")
		return
	}

	node, _, err := s.resolver.ResolveNode(r.Context(), p.UserID, p.Role == "admin", req.NodeID)
	if err != nil || node.IsTrashed {
		httputil.WriteError(w, http.StatusNotFound, "NOT_FOUND", "Active item not found")
		return
	}
	if !access.AtLeast(node.EffectivePermission, access.LevelEditor) {
		httputil.WriteError(w, http.StatusForbidden, "ACCESS_DENIED", "Editor or Owner permission is required to create internal links")
		return
	}

	perm := req.Permission
	if perm == "" {
		perm = "viewer"
	}
	if perm != "viewer" && perm != "uploader" {
		httputil.WriteError(w, http.StatusBadRequest, "INVALID_PERMISSION", "Share link permission must be 'viewer' or 'uploader'")
		return
	}
	if perm == "uploader" && node.NodeType != "folder" {
		httputil.WriteError(w, http.StatusBadRequest, "INVALID_PERMISSION", "Uploader drop-link mode is only valid for folders")
		return
	}

	var pwHash *string
	if strings.TrimSpace(req.Password) != "" {
		if len(req.Password) < minLinkPasswordLen {
			httputil.WriteError(w, http.StatusBadRequest, "WEAK_LINK_PASSWORD", "Link password must be at least 8 characters")
			return
		}
		// Pad short link passcodes before Argon2id hashing
		padded := "hermes_link_pw:" + req.Password
		hashed, err := security.HashPassword(padded)
		if err != nil {
			httputil.WriteError(w, http.StatusInternalServerError, "INTERNAL_ERROR", "Failed to hash link password")
			return
		}
		pwHash = &hashed
	}

	if req.MaxDownloads != nil && *req.MaxDownloads <= 0 {
		httputil.WriteError(w, http.StatusBadRequest, "INVALID_MAX_DOWNLOADS", "max_downloads must be greater than 0")
		return
	}

	requireAuth := req.RequireAuth == nil || *req.RequireAuth

	hours := defaultLinkHours
	if req.ExpiresInHours != nil {
		hours = *req.ExpiresInHours
	}
	if hours < 0 {
		httputil.WriteError(w, http.StatusBadRequest, "INVALID_EXPIRY", "expires_in_hours cannot be negative")
		return
	}
	var expiresAt *time.Time
	if hours > 0 {
		t := time.Now().Add(time.Duration(hours) * time.Hour)
		expiresAt = &t
	}

	token, err := security.GenerateRandomToken(12) // 16 URL-safe chars (96 bits entropy)
	if err != nil {
		httputil.WriteError(w, http.StatusInternalServerError, "INTERNAL_ERROR", "Failed to generate link token")
		return
	}

	var linkID uuid.UUID
	var createdAt time.Time
	err = s.pool.QueryRow(r.Context(), `
		INSERT INTO share_links (
			node_id, token, label, permission, require_auth,
			password_hash, max_downloads, expires_at, is_active, created_by
		) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, TRUE, $9)
		RETURNING id, created_at
	`,
		node.ID, token, strings.TrimSpace(req.Label), perm, requireAuth,
		pwHash, req.MaxDownloads, expiresAt, p.UserID,
	).Scan(&linkID, &createdAt)
	if err != nil {
		httputil.WriteError(w, http.StatusInternalServerError, "DB_ERROR", "Failed to persist internal share link")
		return
	}

	s.auditor.Record(r.Context(), audit.Event{
		ActorUserID:   &p.UserID,
		ActorUsername: p.Username,
		IPAddress:     middleware.ClientIP(r.Context()),
		UserAgent:     r.UserAgent(),
		Action:        "share_link.created",
		TargetType:    node.NodeType,
		TargetID:      node.ID.String(),
		TargetName:    node.Name,
		Metadata: map[string]any{
			"link_id":       linkID,
			"token":         token,
			"permission":    perm,
			"require_auth":  requireAuth,
			"has_password":  pwHash != nil,
			"max_downloads": req.MaxDownloads,
			"expires_at":    expiresAt,
		},
	})

	httputil.WriteJSON(w, http.StatusCreated, map[string]any{
		"id":             linkID,
		"node_id":        node.ID,
		"node_name":      node.Name,
		"node_type":      node.NodeType,
		"token":          token,
		"label":          strings.TrimSpace(req.Label),
		"permission":     perm,
		"require_auth":   requireAuth,
		"has_password":   pwHash != nil,
		"max_downloads":  req.MaxDownloads,
		"download_count": 0,
		"expires_at":     expiresAt,
		"created_at":     createdAt,
	})
}

func (s *Service) HandleDeactivateShareLink(w http.ResponseWriter, r *http.Request) {
	p, _ := middleware.CurrentPrincipal(r.Context())
	linkID, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		httputil.WriteError(w, http.StatusBadRequest, "INVALID_ID", "Invalid link ID")
		return
	}

	var nodeID uuid.UUID
	var createdBy *uuid.UUID
	var token string
	err = s.pool.QueryRow(r.Context(), `
		SELECT node_id, created_by, token FROM share_links WHERE id = $1 AND is_active = TRUE
	`, linkID).Scan(&nodeID, &createdBy, &token)
	if err != nil {
		httputil.WriteError(w, http.StatusNotFound, "NOT_FOUND", "Active share link not found")
		return
	}

	canRevoke := p.Role == "admin" || (createdBy != nil && *createdBy == p.UserID)
	if !canRevoke {
		if node, _, err := s.resolver.ResolveNode(r.Context(), p.UserID, false, nodeID); err == nil {
			canRevoke = access.AtLeast(node.EffectivePermission, access.LevelManager)
		}
	}
	if !canRevoke {
		httputil.WriteError(w, http.StatusForbidden, "ACCESS_DENIED", "You do not have permission to deactivate this link")
		return
	}

	_, _ = s.pool.Exec(r.Context(), `UPDATE share_links SET is_active = FALSE WHERE id = $1`, linkID)

	s.auditor.Record(r.Context(), audit.Event{
		ActorUserID:   &p.UserID,
		ActorUsername: p.Username,
		IPAddress:     middleware.ClientIP(r.Context()),
		UserAgent:     r.UserAgent(),
		Action:        "share_link.revoked",
		TargetType:    "share_link",
		TargetID:      linkID.String(),
		TargetName:    token,
	})

	httputil.WriteJSON(w, http.StatusOK, map[string]any{"status": "deactivated"})
}

// --- Public-on-Internal-LAN Share Link Resolution ----------------------------

type resolvedShareLink struct {
	LinkID        uuid.UUID
	Token         string
	Label         string
	Permission    string
	RequireAuth   bool
	PasswordHash  *string
	MaxDownloads  *int
	DownloadCount int
	ExpiresAt     *time.Time

	RootNodeID      uuid.UUID
	RootSpaceType   string
	RootOwnerID     *uuid.UUID
	RootTeamDriveID *uuid.UUID
	RootNodeType    string
	RootName        string
	RootSizeBytes   int64
	RootMimeType    string
	RootSHA256Hex   string
	RootStorageKey  string
}

func (s *Service) validatePublicLinkRequest(w http.ResponseWriter, r *http.Request) (*resolvedShareLink, bool) {
	token := strings.TrimSpace(chi.URLParam(r, "token"))
	if token == "" {
		httputil.WriteError(w, http.StatusBadRequest, "INVALID_TOKEN", "Missing link token")
		return nil, false
	}

	var rl resolvedShareLink
	var isActive, isTrashed bool
	var storageKey *string

	err := s.pool.QueryRow(r.Context(), `
		SELECT
			sl.id, sl.token, sl.label, sl.permission, sl.require_auth,
			sl.password_hash, sl.max_downloads, sl.download_count, sl.expires_at, sl.is_active,
			n.id, n.space_type, n.owner_id, n.team_drive_id,
			n.node_type, n.name, n.size_bytes, n.mime_type, n.sha256_hex, n.is_trashed,
			b.storage_key
		FROM share_links sl
		JOIN nodes n ON n.id = sl.node_id
		LEFT JOIN blobs b ON b.id = n.blob_id
		WHERE sl.token = $1
	`, token).Scan(
		&rl.LinkID, &rl.Token, &rl.Label, &rl.Permission, &rl.RequireAuth,
		&rl.PasswordHash, &rl.MaxDownloads, &rl.DownloadCount, &rl.ExpiresAt, &isActive,
		&rl.RootNodeID, &rl.RootSpaceType, &rl.RootOwnerID, &rl.RootTeamDriveID,
		&rl.RootNodeType, &rl.RootName, &rl.RootSizeBytes, &rl.RootMimeType, &rl.RootSHA256Hex, &isTrashed,
		&storageKey,
	)
	if err != nil || !isActive || isTrashed {
		httputil.WriteError(w, http.StatusNotFound, "LINK_NOT_FOUND", "This internal share link does not exist or has been revoked")
		return nil, false
	}
	if storageKey != nil {
		rl.RootStorageKey = *storageKey
	}

	if rl.ExpiresAt != nil && time.Now().After(*rl.ExpiresAt) {
		httputil.WriteError(w, http.StatusGone, "LINK_EXPIRED", "This internal share link has expired")
		return nil, false
	}
	if rl.MaxDownloads != nil && rl.DownloadCount >= *rl.MaxDownloads {
		httputil.WriteError(w, http.StatusGone, "LINK_LIMIT_REACHED", "This share link has reached its maximum download limit")
		return nil, false
	}

	if rl.RequireAuth {
		// Someone still on a temporary password has to replace it first, as everywhere else.
		if p, authed := middleware.CurrentPrincipal(r.Context()); !authed || p.MustChangePassword {
			httputil.WriteJSON(w, http.StatusUnauthorized, httputil.ErrorResponse{
				Error:   "Please sign in to your internal account to access this link",
				Code:    "LINK_AUTH_REQUIRED",
				Details: map[string]any{"require_auth": true},
			})
			return nil, false
		}
	}

	if rl.PasswordHash != nil && !s.hasLinkAccess(r, &rl) {
		// Accepted in a header only: a password in the address would end up in server logs.
		suppliedPW := r.Header.Get("X-Link-Password")
		if suppliedPW == "" {
			httputil.WriteJSON(w, http.StatusUnauthorized, httputil.ErrorResponse{
				Error:   "This internal link is protected by a password",
				Code:    "LINK_PASSWORD_REQUIRED",
				Details: map[string]any{"require_password": true},
			})
			return nil, false
		}
		ip, target := middleware.ClientIP(r.Context()), rl.LinkID.String()
		if !s.linkPasswords.Reserve(ip, target, false) {
			httputil.WriteError(w, http.StatusTooManyRequests, "LINK_RATE_LIMITED", "Too many wrong passwords. Please wait 5 minutes.")
			return nil, false
		}
		ok, err := security.VerifyPassword("hermes_link_pw:"+suppliedPW, *rl.PasswordHash)
		if err != nil || !ok {
			ok, err = security.VerifyPassword("idb_link_pw:"+suppliedPW, *rl.PasswordHash)
		}
		if err != nil || !ok {
			httputil.WriteError(w, http.StatusUnauthorized, "LINK_PASSWORD_INVALID", "Incorrect link password")
			return nil, false
		}
		s.linkPasswords.Succeed(ip, target)
		s.grantLinkAccess(w, &rl)
	}

	return &rl, true
}

func (s *Service) HandleInspectPublicLink(w http.ResponseWriter, r *http.Request) {
	rl, ok := s.validatePublicLinkRequest(w, r)
	if !ok {
		return
	}

	if rl.RootNodeType == "file" {
		httputil.WriteJSON(w, http.StatusOK, map[string]any{
			"link": map[string]any{
				"token":          rl.Token,
				"label":          rl.Label,
				"permission":     rl.Permission,
				"max_downloads":  rl.MaxDownloads,
				"download_count": rl.DownloadCount,
				"expires_at":     rl.ExpiresAt,
			},
			"item": map[string]any{
				"id":         rl.RootNodeID,
				"node_type":  rl.RootNodeType,
				"name":       rl.RootName,
				"size_bytes": rl.RootSizeBytes,
				"mime_type":  rl.RootMimeType,
				"sha256_hex": rl.RootSHA256Hex,
			},
		})
		return
	}

	// Folder share link: allow browsing inside the linked folder subtree only!
	browseFolderID := rl.RootNodeID
	browseFolderName := rl.RootName
	if sub := strings.TrimSpace(r.URL.Query().Get("folder_id")); sub != "" {
		subUUID, err := uuid.Parse(sub)
		if err != nil {
			httputil.WriteError(w, http.StatusBadRequest, "INVALID_FOLDER_ID", "Invalid subfolder ID")
			return
		}
		isDesc, err := s.resolver.IsDescendant(r.Context(), rl.RootNodeID, subUUID)
		if err != nil || !isDesc {
			httputil.WriteError(w, http.StatusForbidden, "OUT_OF_SCOPE", "Subfolder is outside this share link")
			return
		}
		var nType string
		var trashed bool
		err = s.pool.QueryRow(r.Context(), `
			SELECT name, node_type, is_trashed FROM nodes WHERE id = $1
		`, subUUID).Scan(&browseFolderName, &nType, &trashed)
		if err != nil || nType != "folder" || trashed {
			httputil.WriteError(w, http.StatusNotFound, "NOT_FOUND", "Subfolder not found")
			return
		}
		browseFolderID = subUUID
	}

	rows, err := s.pool.Query(r.Context(), `
		SELECT id, node_type, name, size_bytes, mime_type, sha256_hex, updated_at
		FROM nodes
		WHERE parent_id = $1 AND is_trashed = FALSE
		ORDER BY (node_type = 'folder') DESC, LOWER(name) ASC
	`, browseFolderID)
	if err != nil {
		httputil.WriteError(w, http.StatusInternalServerError, "DB_ERROR", "Failed to list shared folder")
		return
	}
	defer rows.Close()

	type childEntry struct {
		ID        uuid.UUID `json:"id"`
		NodeType  string    `json:"node_type"`
		Name      string    `json:"name"`
		SizeBytes int64     `json:"size_bytes"`
		MimeType  string    `json:"mime_type"`
		SHA256Hex string    `json:"sha256_hex,omitempty"`
		UpdatedAt time.Time `json:"updated_at"`
	}
	children := make([]childEntry, 0)
	for rows.Next() {
		var ce childEntry
		if err := rows.Scan(&ce.ID, &ce.NodeType, &ce.Name, &ce.SizeBytes, &ce.MimeType, &ce.SHA256Hex, &ce.UpdatedAt); err == nil {
			children = append(children, ce)
		}
	}

	httputil.WriteJSON(w, http.StatusOK, map[string]any{
		"link": map[string]any{
			"token":          rl.Token,
			"label":          rl.Label,
			"permission":     rl.Permission,
			"max_downloads":  rl.MaxDownloads,
			"download_count": rl.DownloadCount,
			"expires_at":     rl.ExpiresAt,
		},
		"item": map[string]any{
			"id":          rl.RootNodeID,
			"browse_id":   browseFolderID,
			"browse_name": browseFolderName,
			"node_type":   "folder",
			"name":        rl.RootName,
		},
		"children": children,
	})
}

func (s *Service) HandleDownloadPublicLink(w http.ResponseWriter, r *http.Request) {
	rl, ok := s.validatePublicLinkRequest(w, r)
	if !ok {
		return
	}

	storageKey := rl.RootStorageKey
	downloadName := rl.RootName
	shaHex := rl.RootSHA256Hex
	targetFileID := rl.RootNodeID

	if rl.RootNodeType == "folder" {
		rawFileID := strings.TrimSpace(r.URL.Query().Get("file_id"))
		fileUUID, err := uuid.Parse(rawFileID)
		if err != nil {
			httputil.WriteError(w, http.StatusBadRequest, "MISSING_FILE_ID", "Specify ?file_id=<uuid> when downloading from a shared folder link")
			return
		}
		isDesc, err := s.resolver.IsDescendant(r.Context(), rl.RootNodeID, fileUUID)
		if err != nil || !isDesc || fileUUID == rl.RootNodeID {
			httputil.WriteError(w, http.StatusForbidden, "OUT_OF_SCOPE", "Requested file is not inside this shared folder")
			return
		}
		var nType string
		var trashed bool
		err = s.pool.QueryRow(r.Context(), `
			SELECT n.name, n.node_type, n.sha256_hex, n.is_trashed, COALESCE(b.storage_key, '')
			FROM nodes n
			LEFT JOIN blobs b ON b.id = n.blob_id
			WHERE n.id = $1
		`, fileUUID).Scan(&downloadName, &nType, &shaHex, &trashed, &storageKey)
		if err != nil || nType != "file" || trashed || storageKey == "" {
			httputil.WriteError(w, http.StatusNotFound, "FILE_NOT_FOUND", "File not found in shared folder")
			return
		}
		targetFileID = fileUUID
	}

	// Atomically enforce max_downloads and increment counter
	ct, err := s.pool.Exec(r.Context(), `
		UPDATE share_links
		SET download_count = download_count + 1
		WHERE id = $1
		  AND is_active = TRUE
		  AND (max_downloads IS NULL OR download_count < max_downloads)
	`, rl.LinkID)
	if err != nil || ct.RowsAffected() == 0 {
		httputil.WriteError(w, http.StatusGone, "LINK_LIMIT_REACHED", "This share link has reached its maximum download limit")
		return
	}

	var actorID *uuid.UUID
	actorName := "lan_guest"
	if p, authed := middleware.CurrentPrincipal(r.Context()); authed {
		actorID = &p.UserID
		actorName = p.Username
	}

	s.auditor.Record(r.Context(), audit.Event{
		ActorUserID:   actorID,
		ActorUsername: actorName,
		IPAddress:     middleware.ClientIP(r.Context()),
		UserAgent:     r.UserAgent(),
		Action:        "share_link.downloaded",
		TargetType:    "file",
		TargetID:      targetFileID.String(),
		TargetName:    downloadName,
		Metadata:      map[string]any{"token": rl.Token, "sha256": shaHex},
	})

	s.vfsSvc.ServeStorageBlob(w, r, storageKey, downloadName, shaHex)
}

func (s *Service) HandleUploadToPublicLink(w http.ResponseWriter, r *http.Request) {
	rl, ok := s.validatePublicLinkRequest(w, r)
	if !ok {
		return
	}
	if rl.RootNodeType != "folder" || rl.Permission != "uploader" {
		httputil.WriteError(w, http.StatusForbidden, "UPLOAD_NOT_ALLOWED", "This share link does not allow file uploads")
		return
	}

	rawFilename := strings.TrimSpace(r.URL.Query().Get("filename"))
	if rawFilename == "" {
		rawFilename = strings.TrimSpace(r.Header.Get("X-Filename"))
	}
	rawFilename = filepath.Base(strings.TrimSpace(rawFilename))
	if rawFilename == "" || rawFilename == "." || rawFilename == ".." || len(rawFilename) > 255 {
		httputil.WriteError(w, http.StatusBadRequest, "INVALID_FILENAME", "Provide a valid ?filename=<name> parameter")
		return
	}

	targetFolderID := rl.RootNodeID
	if sub := strings.TrimSpace(r.URL.Query().Get("folder_id")); sub != "" {
		subUUID, err := uuid.Parse(sub)
		if err != nil {
			httputil.WriteError(w, http.StatusBadRequest, "INVALID_FOLDER_ID", "Invalid folder_id")
			return
		}
		isDesc, err := s.resolver.IsDescendant(r.Context(), rl.RootNodeID, subUUID)
		if err != nil || !isDesc {
			httputil.WriteError(w, http.StatusForbidden, "OUT_OF_SCOPE", "Target subfolder is outside this share link")
			return
		}
		targetFolderID = subUUID
	}

	rtSettings, _ := db.LoadRuntimeSettings(r.Context(), s.pool, s.cfg)
	finalized, err := s.engine.StreamDirectToBlob(r.Body, rawFilename, rtSettings.MaxUploadSizeBytes, "")
	if err != nil {
		if errors.Is(err, storage.ErrSizeExceeded) {
			httputil.WriteError(w, http.StatusRequestEntityTooLarge, "FILE_TOO_LARGE", "File exceeds maximum upload limit")
			return
		}
		httputil.WriteError(w, http.StatusBadRequest, "UPLOAD_FAILED", err.Error())
		return
	}

	tx, err := s.pool.Begin(r.Context())
	if err != nil {
		_ = s.engine.DeleteBlob(finalized.StorageKey)
		httputil.WriteError(w, http.StatusInternalServerError, "DB_ERROR", "Transaction error")
		return
	}
	defer tx.Rollback(r.Context())

	// Enforce space owner's / Team Drive's quota
	if rl.RootSpaceType == "personal" && rl.RootOwnerID != nil {
		var quota, used int64
		if err := tx.QueryRow(r.Context(), `SELECT quota_bytes, used_bytes FROM users WHERE id = $1 FOR UPDATE`, *rl.RootOwnerID).Scan(&quota, &used); err != nil {
			_ = s.engine.DeleteBlob(finalized.StorageKey)
			httputil.WriteError(w, http.StatusInternalServerError, "DB_ERROR", "Quota check failed")
			return
		}
		if quota > 0 && used+finalized.SizeBytes > quota {
			_ = s.engine.DeleteBlob(finalized.StorageKey)
			httputil.WriteError(w, http.StatusInsufficientStorage, "QUOTA_EXCEEDED", "Folder owner's storage quota is full")
			return
		}
		_, _ = tx.Exec(r.Context(), `UPDATE users SET used_bytes = used_bytes + $2 WHERE id = $1`, *rl.RootOwnerID, finalized.SizeBytes)
	} else if rl.RootSpaceType == "team_drive" && rl.RootTeamDriveID != nil {
		var quota, used int64
		if err := tx.QueryRow(r.Context(), `SELECT quota_bytes, used_bytes FROM team_drives WHERE id = $1 FOR UPDATE`, *rl.RootTeamDriveID).Scan(&quota, &used); err != nil {
			_ = s.engine.DeleteBlob(finalized.StorageKey)
			httputil.WriteError(w, http.StatusInternalServerError, "DB_ERROR", "Team Drive quota check failed")
			return
		}
		if quota > 0 && used+finalized.SizeBytes > quota {
			_ = s.engine.DeleteBlob(finalized.StorageKey)
			httputil.WriteError(w, http.StatusInsufficientStorage, "QUOTA_EXCEEDED", "Team Drive storage quota is full")
			return
		}
		_, _ = tx.Exec(r.Context(), `UPDATE team_drives SET used_bytes = used_bytes + $2 WHERE id = $1`, *rl.RootTeamDriveID, finalized.SizeBytes)
	}

	_, err = tx.Exec(r.Context(), `
		INSERT INTO blobs (id, storage_key, sha256_hex, size_bytes, detected_mime, ref_count)
		VALUES ($1, $2, $3, $4, $5, 1)
	`, finalized.BlobUUID, finalized.StorageKey, finalized.SHA256Hex, finalized.SizeBytes, finalized.DetectedMime)
	if err != nil {
		_ = s.engine.DeleteBlob(finalized.StorageKey)
		httputil.WriteError(w, http.StatusInternalServerError, "DB_ERROR", "Failed to register blob")
		return
	}

	// Auto-rename if collision exists so drop-link guests never overwrite existing files!
	finalName := rawFilename
	for i := 1; i <= 200; i++ {
		var exists bool
		_ = tx.QueryRow(r.Context(), `
			SELECT EXISTS(
				SELECT 1 FROM nodes
				WHERE is_trashed = FALSE AND parent_id = $1 AND LOWER(name) = LOWER($2)
			)
		`, targetFolderID, finalName).Scan(&exists)
		if !exists {
			break
		}
		ext := filepath.Ext(rawFilename)
		finalName = fmt.Sprintf("%s (%d)%s", strings.TrimSuffix(rawFilename, ext), i, ext)
	}

	var actorID *uuid.UUID
	actorName := "lan_guest"
	if p, authed := middleware.CurrentPrincipal(r.Context()); authed {
		actorID = &p.UserID
		actorName = p.Username
	}

	var newNodeID uuid.UUID
	err = tx.QueryRow(r.Context(), `
		INSERT INTO nodes (
			parent_id, owner_id, team_drive_id, space_type, node_type,
			name, blob_id, size_bytes, mime_type, sha256_hex, version_num, created_by
		) VALUES ($1, $2, $3, $4, 'file', $5, $6, $7, $8, $9, 1, $10)
		RETURNING id
	`,
		targetFolderID, rl.RootOwnerID, rl.RootTeamDriveID, rl.RootSpaceType, finalName,
		finalized.BlobUUID, finalized.SizeBytes, finalized.DetectedMime, finalized.SHA256Hex, actorID,
	).Scan(&newNodeID)
	if err != nil {
		_ = s.engine.DeleteBlob(finalized.StorageKey)
		httputil.WriteError(w, http.StatusInternalServerError, "DB_ERROR", "Failed to create uploaded file")
		return
	}

	if err := tx.Commit(r.Context()); err != nil {
		_ = s.engine.DeleteBlob(finalized.StorageKey)
		httputil.WriteError(w, http.StatusInternalServerError, "DB_ERROR", "Failed to commit upload")
		return
	}

	s.auditor.Record(r.Context(), audit.Event{
		ActorUserID:   actorID,
		ActorUsername: actorName,
		IPAddress:     middleware.ClientIP(r.Context()),
		UserAgent:     r.UserAgent(),
		Action:        "share_link.uploaded",
		TargetType:    "file",
		TargetID:      newNodeID.String(),
		TargetName:    finalName,
		Metadata: map[string]any{
			"token":      rl.Token,
			"size_bytes": finalized.SizeBytes,
			"sha256":     finalized.SHA256Hex,
		},
	})

	httputil.WriteJSON(w, http.StatusCreated, map[string]any{
		"id":         newNodeID,
		"name":       finalName,
		"size_bytes": finalized.SizeBytes,
		"sha256_hex": finalized.SHA256Hex,
	})
}
