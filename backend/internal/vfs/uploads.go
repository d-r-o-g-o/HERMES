package vfs

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"hermes/backend/internal/access"
	"hermes/backend/internal/audit"
	"hermes/backend/internal/config"
	"hermes/backend/internal/db"
	"hermes/backend/internal/httputil"
	"hermes/backend/internal/middleware"
	"hermes/backend/internal/storage"
)

type Service struct {
	pool     *pgxpool.Pool
	cfg      *config.Config
	engine   *storage.Engine
	gc       *storage.GarbageCollector
	resolver *access.Resolver
	auditor  *audit.Logger
}

func NewService(
	pool *pgxpool.Pool,
	cfg *config.Config,
	engine *storage.Engine,
	gc *storage.GarbageCollector,
	resolver *access.Resolver,
	auditor *audit.Logger,
) *Service {
	return &Service{
		pool:     pool,
		cfg:      cfg,
		engine:   engine,
		gc:       gc,
		resolver: resolver,
		auditor:  auditor,
	}
}

func (s *Service) UploadRoutes() chi.Router {
	r := chi.NewRouter()
	r.Post("/init", s.HandleInitUpload)
	r.Head("/{id}", s.HandleHeadUpload)
	r.Get("/{id}", s.HandleGetUpload)
	r.Patch("/{id}", s.HandlePatchUploadChunk)
	r.Post("/{id}/complete", s.HandleCompleteUpload)
	r.Delete("/{id}", s.HandleAbortUpload)

	// Single-command CLI streaming upload (e.g. curl -T artifact.iso -H "Authorization: Bearer hrm_pat_...")
	r.Put("/direct", s.HandleDirectUpload)
	return r
}

type initUploadRequest struct {
	Filename       string     `json:"filename"`
	SizeBytes      int64      `json:"size_bytes"`
	ParentID       *uuid.UUID `json:"parent_id"`
	TeamDriveID    *uuid.UUID `json:"team_drive_id"`
	RelativePath   string     `json:"relative_path"`
	ConflictPolicy string     `json:"conflict_policy"`
	ExpectedSHA256 string     `json:"expected_sha256"`
}

func sanitizeItemName(raw string) (string, error) {
	name := strings.TrimSpace(raw)
	if name == "" || name == "." || name == ".." {
		return "", errors.New("item name cannot be empty")
	}
	if len(name) > 255 {
		return "", errors.New("item name cannot exceed 255 characters")
	}
	if strings.ContainsAny(name, "/\\\x00") {
		return "", errors.New("item name cannot contain path separators")
	}
	return name, nil
}

// resolveUploadDestination validates write permission (uploader+) and space quota,
// optionally creating intermediate directories when relative_path is supplied.
func (s *Service) resolveUploadDestination(
	ctx context.Context,
	p *middleware.Principal,
	parentID *uuid.UUID,
	teamDriveID *uuid.UUID,
	relativePath string,
	requiredBytes int64,
) (spaceType string, ownerID *uuid.UUID, resolvedTeamDriveID *uuid.UUID, resolvedParentID *uuid.UUID, errCode, errMsg string, status int) {
	isAdmin := p.Role == "admin"

	if parentID != nil {
		parentNode, _, err := s.resolver.ResolveNode(ctx, p.UserID, isAdmin, *parentID)
		if err != nil {
			if errors.Is(err, access.ErrNotFound) {
				return "", nil, nil, nil, "PARENT_NOT_FOUND", "Target folder does not exist", http.StatusNotFound
			}
			return "", nil, nil, nil, "ACCESS_DENIED", "You do not have permission to upload into this folder", http.StatusForbidden
		}
		if parentNode.NodeType != "folder" || parentNode.IsTrashed {
			return "", nil, nil, nil, "INVALID_PARENT", "Target destination must be an active folder", http.StatusBadRequest
		}
		if !access.AtLeast(parentNode.EffectivePermission, access.LevelUploader) {
			return "", nil, nil, nil, "ACCESS_DENIED", "Uploader or Editor permission is required to upload here", http.StatusForbidden
		}
		spaceType = parentNode.SpaceType
		ownerID = parentNode.OwnerID
		resolvedTeamDriveID = parentNode.TeamDriveID
		resolvedParentID = &parentNode.ID
	} else if teamDriveID != nil {
		perm, err := s.resolver.ResolveTeamDrivePermission(ctx, p.UserID, isAdmin, *teamDriveID)
		if err != nil || !access.AtLeast(perm, access.LevelUploader) {
			return "", nil, nil, nil, "ACCESS_DENIED", "You do not have upload permission on this Team Drive", http.StatusForbidden
		}
		spaceType = "team_drive"
		resolvedTeamDriveID = teamDriveID
	} else {
		spaceType = "personal"
		uid := p.UserID
		ownerID = &uid
	}

	// Check available quota in the target personal account or Team Drive
	if spaceType == "personal" && ownerID != nil {
		var quota, used int64
		if err := s.pool.QueryRow(ctx, `SELECT quota_bytes, used_bytes FROM users WHERE id = $1`, *ownerID).Scan(&quota, &used); err != nil {
			return "", nil, nil, nil, "DB_ERROR", "Unable to verify storage quota", http.StatusInternalServerError
		}
		if quota > 0 && used+requiredBytes > quota {
			return "", nil, nil, nil, "QUOTA_EXCEEDED", "Insufficient storage quota remaining in personal drive", http.StatusInsufficientStorage
		}
	} else if spaceType == "team_drive" && resolvedTeamDriveID != nil {
		var quota, used int64
		if err := s.pool.QueryRow(ctx, `SELECT quota_bytes, used_bytes FROM team_drives WHERE id = $1`, *resolvedTeamDriveID).Scan(&quota, &used); err != nil {
			return "", nil, nil, nil, "DB_ERROR", "Unable to verify Team Drive quota", http.StatusInternalServerError
		}
		if quota > 0 && used+requiredBytes > quota {
			return "", nil, nil, nil, "QUOTA_EXCEEDED", "Insufficient storage quota remaining in Team Drive", http.StatusInsufficientStorage
		}
	}

	// If relative_path contains parent directory segments (from folder drag-and-drop), ensure subfolders exist
	relDir := strings.Trim(filepath.ToSlash(strings.TrimSpace(relativePath)), "/")
	if relDir != "" && relDir != "." {
		ensuredParent, err := s.ensureRelativeFolderChain(ctx, p.UserID, spaceType, ownerID, resolvedTeamDriveID, resolvedParentID, relDir)
		if err != nil {
			return "", nil, nil, nil, "FOLDER_CREATE_ERROR", err.Error(), http.StatusBadRequest
		}
		resolvedParentID = ensuredParent
	}

	return spaceType, ownerID, resolvedTeamDriveID, resolvedParentID, "", "", http.StatusOK
}

func (s *Service) ensureRelativeFolderChain(
	ctx context.Context,
	actorID uuid.UUID,
	spaceType string,
	ownerID *uuid.UUID,
	teamDriveID *uuid.UUID,
	baseParentID *uuid.UUID,
	relPath string,
) (*uuid.UUID, error) {
	segments := strings.Split(relPath, "/")
	if len(segments) > 32 {
		return nil, errors.New("directory nesting too deep (max 32 levels)")
	}
	currParent := baseParentID

	for _, seg := range segments {
		seg = strings.TrimSpace(seg)
		if seg == "" {
			continue
		}
		cleanSeg, err := sanitizeItemName(seg)
		if err != nil {
			return nil, err
		}

		var existingID uuid.UUID
		var nodeType string
		err = s.pool.QueryRow(ctx, `
			SELECT id, node_type
			FROM nodes
			WHERE is_trashed = FALSE
			  AND COALESCE(parent_id, '00000000-0000-0000-0000-000000000000'::uuid) = COALESCE($1, '00000000-0000-0000-0000-000000000000'::uuid)
			  AND COALESCE(owner_id, '00000000-0000-0000-0000-000000000000'::uuid) = COALESCE($2, '00000000-0000-0000-0000-000000000000'::uuid)
			  AND COALESCE(team_drive_id, '00000000-0000-0000-0000-000000000000'::uuid) = COALESCE($3, '00000000-0000-0000-0000-000000000000'::uuid)
			  AND LOWER(name) = LOWER($4)
		`, currParent, ownerID, teamDriveID, cleanSeg).Scan(&existingID, &nodeType)
		if err == nil {
			if nodeType != "folder" {
				return nil, fmt.Errorf("a file named %q already exists along path", cleanSeg)
			}
			idCopy := existingID
			currParent = &idCopy
			continue
		}

		var createdID uuid.UUID
		err = s.pool.QueryRow(ctx, `
			INSERT INTO nodes (
				parent_id, owner_id, team_drive_id, space_type,
				node_type, name, mime_type, created_by
			) VALUES ($1, $2, $3, $4, 'folder', $5, 'inode/directory', $6)
			ON CONFLICT (
				COALESCE(parent_id, '00000000-0000-0000-0000-000000000000'::uuid),
				COALESCE(owner_id, '00000000-0000-0000-0000-000000000000'::uuid),
				COALESCE(team_drive_id, '00000000-0000-0000-0000-000000000000'::uuid),
				LOWER(name)
			) WHERE is_trashed = FALSE
			DO UPDATE SET updated_at = NOW()
			RETURNING id
		`, currParent, ownerID, teamDriveID, spaceType, cleanSeg, actorID).Scan(&createdID)
		if err != nil {
			return nil, err
		}
		currParent = &createdID

		if p, ok := middleware.CurrentPrincipal(ctx); ok {
			s.auditor.Record(ctx, audit.Event{
				ActorUserID:   &p.UserID,
				ActorUsername: p.Username,
				IPAddress:     middleware.ClientIP(ctx),
				Action:        "folder.created",
				TargetType:    "folder",
				TargetID:      createdID.String(),
				TargetName:    cleanSeg,
				Metadata:      map[string]any{"source": "folder_upload"},
			})
		}
	}

	return currParent, nil
}

func (s *Service) HandleInitUpload(w http.ResponseWriter, r *http.Request) {
	p, _ := middleware.CurrentPrincipal(r.Context())

	var req initUploadRequest
	if err := httputil.DecodeJSON(w, r, &req, 32*1024); err != nil {
		httputil.WriteError(w, http.StatusBadRequest, "INVALID_JSON", "Invalid upload init payload")
		return
	}

	cleanName, err := sanitizeItemName(req.Filename)
	if err != nil {
		httputil.WriteError(w, http.StatusBadRequest, "INVALID_FILENAME", err.Error())
		return
	}
	if req.SizeBytes < 0 {
		httputil.WriteError(w, http.StatusBadRequest, "INVALID_SIZE", "File size cannot be negative")
		return
	}

	rtSettings, _ := db.LoadRuntimeSettings(r.Context(), s.pool, s.cfg)
	if req.SizeBytes > rtSettings.MaxUploadSizeBytes {
		httputil.WriteError(w, http.StatusRequestEntityTooLarge, "FILE_TOO_LARGE",
			fmt.Sprintf("File exceeds maximum allowed single-file upload limit (%d bytes)", rtSettings.MaxUploadSizeBytes))
		return
	}

	policy := req.ConflictPolicy
	if policy == "" {
		policy = rtSettings.DefaultConflictPolicy
	}
	switch policy {
	case "auto_rename", "overwrite", "reject":
	default:
		httputil.WriteError(w, http.StatusBadRequest, "INVALID_CONFLICT_POLICY", "conflict_policy must be auto_rename, overwrite, or reject")
		return
	}

	spaceType, _, resolvedTeamDriveID, resolvedParentID, errCode, errMsg, status := s.resolveUploadDestination(
		r.Context(), p, req.ParentID, req.TeamDriveID, req.RelativePath, req.SizeBytes,
	)
	if errCode != "" {
		httputil.WriteError(w, status, errCode, errMsg)
		return
	}

	sessionID := uuid.New()
	stagingKey := sessionID.String()
	if err := s.engine.CreateStaging(stagingKey); err != nil {
		httputil.WriteError(w, http.StatusInternalServerError, "STORAGE_ERROR", "Failed to allocate staging file on storage volume")
		return
	}

	expiresAt := time.Now().Add(s.cfg.StagingExpiry)
	_, err = s.pool.Exec(r.Context(), `
		INSERT INTO upload_sessions (
			id, user_id, space_type, parent_id, team_drive_id,
			filename, conflict_policy, total_size_bytes, received_bytes,
			chunk_size_bytes, staging_key, expected_sha256, status, expires_at
		) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 0, $9, $10, $11, 'uploading', $12)
	`,
		sessionID, p.UserID, spaceType, resolvedParentID, resolvedTeamDriveID,
		cleanName, policy, req.SizeBytes, s.cfg.UploadChunkSizeBytes,
		stagingKey, strings.TrimSpace(req.ExpectedSHA256), expiresAt,
	)
	if err != nil {
		s.engine.DeleteStaging(stagingKey)
		httputil.WriteError(w, http.StatusInternalServerError, "DB_ERROR", "Failed to create upload session")
		return
	}

	httputil.WriteJSON(w, http.StatusCreated, map[string]any{
		"upload_id":        sessionID,
		"parent_id":        resolvedParentID,
		"chunk_size_bytes": s.cfg.UploadChunkSizeBytes,
		"received_bytes":   0,
		"total_size_bytes": req.SizeBytes,
		"expires_at":       expiresAt,
	})
}

func (s *Service) HandleHeadUpload(w http.ResponseWriter, r *http.Request) {
	p, _ := middleware.CurrentPrincipal(r.Context())
	sessionID, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		w.WriteHeader(http.StatusBadRequest)
		return
	}

	var stagingKey, status string
	var totalBytes, dbReceived int64
	err = s.pool.QueryRow(r.Context(), `
		SELECT staging_key, total_size_bytes, received_bytes, status
		FROM upload_sessions
		WHERE id = $1 AND user_id = $2
	`, sessionID, p.UserID).Scan(&stagingKey, &totalBytes, &dbReceived, &status)
	if err != nil {
		w.WriteHeader(http.StatusNotFound)
		return
	}

	actualOffset := dbReceived
	if status == "uploading" {
		if diskSize, err := s.engine.StagedSize(stagingKey); err == nil && diskSize != dbReceived {
			actualOffset = diskSize
			_, _ = s.pool.Exec(r.Context(), `UPDATE upload_sessions SET received_bytes = $2 WHERE id = $1`, sessionID, diskSize)
		}
	}

	w.Header().Set("Upload-Offset", strconv.FormatInt(actualOffset, 10))
	w.Header().Set("Upload-Length", strconv.FormatInt(totalBytes, 10))
	w.Header().Set("Upload-Status", status)
	w.WriteHeader(http.StatusNoContent)
}

func (s *Service) HandleGetUpload(w http.ResponseWriter, r *http.Request) {
	p, _ := middleware.CurrentPrincipal(r.Context())
	sessionID, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		httputil.WriteError(w, http.StatusBadRequest, "INVALID_ID", "Invalid upload session ID")
		return
	}

	var (
		filename        string
		stagingKey      string
		status          string
		totalBytes      int64
		receivedBytes   int64
		chunkBytes      int64
		completedNodeID *uuid.UUID
		expiresAt       time.Time
	)
	err = s.pool.QueryRow(r.Context(), `
		SELECT filename, staging_key, status, total_size_bytes, received_bytes, chunk_size_bytes, completed_node_id, expires_at
		FROM upload_sessions
		WHERE id = $1 AND user_id = $2
	`, sessionID, p.UserID).Scan(
		&filename, &stagingKey, &status, &totalBytes, &receivedBytes, &chunkBytes, &completedNodeID, &expiresAt,
	)
	if err != nil {
		httputil.WriteError(w, http.StatusNotFound, "UPLOAD_NOT_FOUND", "Upload session not found")
		return
	}

	if status == "uploading" {
		if diskSize, err := s.engine.StagedSize(stagingKey); err == nil && diskSize != receivedBytes {
			receivedBytes = diskSize
			_, _ = s.pool.Exec(r.Context(), `UPDATE upload_sessions SET received_bytes = $2 WHERE id = $1`, sessionID, diskSize)
		}
	}

	w.Header().Set("Upload-Offset", strconv.FormatInt(receivedBytes, 10))
	httputil.WriteJSON(w, http.StatusOK, map[string]any{
		"upload_id":         sessionID,
		"filename":          filename,
		"status":            status,
		"received_bytes":    receivedBytes,
		"total_size_bytes":  totalBytes,
		"chunk_size_bytes":  chunkBytes,
		"completed_node_id": completedNodeID,
		"expires_at":        expiresAt,
	})
}

func (s *Service) HandlePatchUploadChunk(w http.ResponseWriter, r *http.Request) {
	p, _ := middleware.CurrentPrincipal(r.Context())
	sessionID, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		httputil.WriteError(w, http.StatusBadRequest, "INVALID_ID", "Invalid upload session ID")
		return
	}

	offsetHeader := strings.TrimSpace(r.Header.Get("Upload-Offset"))
	if offsetHeader == "" {
		httputil.WriteError(w, http.StatusBadRequest, "MISSING_OFFSET", "Upload-Offset header is required")
		return
	}
	expectedOffset, err := strconv.ParseInt(offsetHeader, 10, 64)
	if err != nil || expectedOffset < 0 {
		httputil.WriteError(w, http.StatusBadRequest, "INVALID_OFFSET", "Invalid Upload-Offset header")
		return
	}

	var (
		stagingKey string
		status     string
		totalBytes int64
		chunkLimit int64
		expiresAt  time.Time
	)
	err = s.pool.QueryRow(r.Context(), `
		SELECT staging_key, status, total_size_bytes, chunk_size_bytes, expires_at
		FROM upload_sessions
		WHERE id = $1 AND user_id = $2
	`, sessionID, p.UserID).Scan(&stagingKey, &status, &totalBytes, &chunkLimit, &expiresAt)
	if err != nil {
		httputil.WriteError(w, http.StatusNotFound, "UPLOAD_NOT_FOUND", "Upload session not found")
		return
	}

	if status != "uploading" {
		httputil.WriteError(w, http.StatusConflict, "UPLOAD_NOT_ACTIVE", "Upload session is no longer active ("+status+")")
		return
	}
	if time.Now().After(expiresAt) {
		httputil.WriteError(w, http.StatusGone, "UPLOAD_EXPIRED", "Upload session has expired")
		return
	}

	// Allow up to 2x configured chunk size per PATCH request for flexibility
	maxPatchBytes := chunkLimit * 2
	if maxPatchBytes < 64*1024*1024 {
		maxPatchBytes = 64 * 1024 * 1024
	}

	newOffset, err := s.engine.WriteChunk(stagingKey, expectedOffset, totalBytes, r.Body, maxPatchBytes)
	if newOffset > expectedOffset {
		_, _ = s.pool.Exec(context.Background(), `
			UPDATE upload_sessions SET received_bytes = $2, updated_at = NOW() WHERE id = $1
		`, sessionID, newOffset)
	}
	if err != nil {
		w.Header().Set("Upload-Offset", strconv.FormatInt(newOffset, 10))
		if errors.Is(err, storage.ErrOffsetMismatch) {
			httputil.WriteError(w, http.StatusConflict, "OFFSET_MISMATCH", "Client offset does not match staged server offset")
			return
		}
		if errors.Is(err, storage.ErrSizeExceeded) {
			httputil.WriteError(w, http.StatusRequestEntityTooLarge, "SIZE_EXCEEDED", err.Error())
			return
		}
		httputil.WriteError(w, http.StatusBadRequest, "CHUNK_WRITE_FAILED", err.Error())
		return
	}

	w.Header().Set("Upload-Offset", strconv.FormatInt(newOffset, 10))
	w.WriteHeader(http.StatusNoContent)
}

func (s *Service) HandleCompleteUpload(w http.ResponseWriter, r *http.Request) {
	p, _ := middleware.CurrentPrincipal(r.Context())
	sessionID, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		httputil.WriteError(w, http.StatusBadRequest, "INVALID_ID", "Invalid upload session ID")
		return
	}

	var (
		spaceType      string
		parentID       *uuid.UUID
		teamDriveID    *uuid.UUID
		filename       string
		conflictPolicy string
		totalBytes     int64
		stagingKey     string
		expectedSHA    string
		status         string
		completedID    *uuid.UUID
	)

	err = s.pool.QueryRow(r.Context(), `
		SELECT
			space_type, parent_id, team_drive_id, filename, conflict_policy,
			total_size_bytes, staging_key, expected_sha256, status, completed_node_id
		FROM upload_sessions
		WHERE id = $1 AND user_id = $2
	`, sessionID, p.UserID).Scan(
		&spaceType, &parentID, &teamDriveID, &filename, &conflictPolicy,
		&totalBytes, &stagingKey, &expectedSHA, &status, &completedID,
	)
	if err != nil {
		httputil.WriteError(w, http.StatusNotFound, "UPLOAD_NOT_FOUND", "Upload session not found")
		return
	}

	if status == "completed" && completedID != nil {
		node, _, err := s.resolver.ResolveNode(r.Context(), p.UserID, p.Role == "admin", *completedID)
		if err == nil {
			httputil.WriteJSON(w, http.StatusOK, map[string]any{"file": node})
			return
		}
	}
	if status != "uploading" {
		httputil.WriteError(w, http.StatusConflict, "UPLOAD_NOT_ACTIVE", "Upload session is in state "+status)
		return
	}

	// Determine target owner_id for personal space (note: if uploading into someone else's shared folder,
	// quota and ownership belong to that folder's personal owner!)
	var ownerID *uuid.UUID
	if spaceType == "personal" {
		if parentID != nil {
			var folderOwner *uuid.UUID
			if err := s.pool.QueryRow(r.Context(), `SELECT owner_id FROM nodes WHERE id = $1`, *parentID).Scan(&folderOwner); err == nil && folderOwner != nil {
				ownerID = folderOwner
			}
		}
		if ownerID == nil {
			uid := p.UserID
			ownerID = &uid
		}
	}

	finalized, err := s.engine.Finalize(stagingKey, filename, totalBytes, expectedSHA)
	if err != nil {
		if errors.Is(err, storage.ErrIncompleteUpload) {
			httputil.WriteError(w, http.StatusBadRequest, "UPLOAD_INCOMPLETE", err.Error())
			return
		}
		if errors.Is(err, storage.ErrChecksumMismatch) {
			httputil.WriteError(w, http.StatusBadRequest, "CHECKSUM_MISMATCH", err.Error())
			return
		}
		httputil.WriteError(w, http.StatusInternalServerError, "FINALIZE_FAILED", err.Error())
		return
	}

	node, code, msg, httpStatus := s.commitFinalizedBlobToVFS(
		r.Context(), p, finalized, spaceType, ownerID, teamDriveID, parentID, filename, conflictPolicy, &sessionID,
	)
	if code != "" {
		_ = s.engine.DeleteBlob(finalized.StorageKey)
		httputil.WriteError(w, httpStatus, code, msg)
		return
	}

	s.auditor.Record(r.Context(), audit.Event{
		ActorUserID:   &p.UserID,
		ActorUsername: p.Username,
		IPAddress:     middleware.ClientIP(r.Context()),
		UserAgent:     r.UserAgent(),
		Action:        "file.uploaded",
		TargetType:    "file",
		TargetID:      node.ID.String(),
		TargetName:    node.Name,
		Metadata: map[string]any{
			"size_bytes": node.SizeBytes,
			"sha256":     node.SHA256Hex,
			"space_type": spaceType,
			"version":    node.VersionNum,
		},
	})

	httputil.WriteJSON(w, http.StatusOK, map[string]any{"file": node})
}

func (s *Service) HandleAbortUpload(w http.ResponseWriter, r *http.Request) {
	p, _ := middleware.CurrentPrincipal(r.Context())
	sessionID, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		httputil.WriteError(w, http.StatusBadRequest, "INVALID_ID", "Invalid upload session ID")
		return
	}

	var stagingKey string
	err = s.pool.QueryRow(r.Context(), `
		UPDATE upload_sessions
		SET status = 'aborted', updated_at = NOW()
		WHERE id = $1 AND user_id = $2 AND status = 'uploading'
		RETURNING staging_key
	`, sessionID, p.UserID).Scan(&stagingKey)
	if err != nil {
		httputil.WriteError(w, http.StatusNotFound, "UPLOAD_NOT_FOUND", "Active upload session not found")
		return
	}

	s.engine.DeleteStaging(stagingKey)
	httputil.WriteJSON(w, http.StatusOK, map[string]any{"status": "aborted"})
}

// HandleDirectUpload enables single-command CLI uploads over LAN/VPN:
// curl -k -T build.tar.gz -H "Authorization: Bearer hrm_pat_..." "https://hermes.internal.lan:8443/api/v1/uploads/direct?filename=build.tar.gz"
func (s *Service) HandleDirectUpload(w http.ResponseWriter, r *http.Request) {
	p, _ := middleware.CurrentPrincipal(r.Context())

	rawName := strings.TrimSpace(r.URL.Query().Get("filename"))
	if rawName == "" {
		rawName = strings.TrimSpace(r.Header.Get("X-Filename"))
	}
	cleanName, err := sanitizeItemName(rawName)
	if err != nil {
		httputil.WriteError(w, http.StatusBadRequest, "INVALID_FILENAME", "Provide ?filename=<name> query parameter")
		return
	}

	var parentID *uuid.UUID
	if rawParent := strings.TrimSpace(r.URL.Query().Get("parent_id")); rawParent != "" {
		parsed, err := uuid.Parse(rawParent)
		if err != nil {
			httputil.WriteError(w, http.StatusBadRequest, "INVALID_PARENT_ID", "Invalid parent_id UUID")
			return
		}
		parentID = &parsed
	}

	var teamDriveID *uuid.UUID
	if rawTD := strings.TrimSpace(r.URL.Query().Get("team_drive_id")); rawTD != "" {
		parsed, err := uuid.Parse(rawTD)
		if err != nil {
			httputil.WriteError(w, http.StatusBadRequest, "INVALID_TEAM_DRIVE_ID", "Invalid team_drive_id UUID")
			return
		}
		teamDriveID = &parsed
	}

	rtSettings, _ := db.LoadRuntimeSettings(r.Context(), s.pool, s.cfg)
	policy := strings.TrimSpace(r.URL.Query().Get("conflict_policy"))
	if policy == "" {
		policy = rtSettings.DefaultConflictPolicy
	}

	declaredLen := r.ContentLength
	if declaredLen < 0 {
		declaredLen = 0
	}

	spaceType, ownerID, resolvedTD, resolvedParent, errCode, errMsg, status := s.resolveUploadDestination(
		r.Context(), p, parentID, teamDriveID, r.URL.Query().Get("relative_path"), declaredLen,
	)
	if errCode != "" {
		httputil.WriteError(w, status, errCode, errMsg)
		return
	}

	expectedSHA := strings.TrimSpace(r.Header.Get("X-Checksum-SHA256"))
	finalized, err := s.engine.StreamDirectToBlob(r.Body, cleanName, rtSettings.MaxUploadSizeBytes, expectedSHA)
	if err != nil {
		if errors.Is(err, storage.ErrSizeExceeded) {
			httputil.WriteError(w, http.StatusRequestEntityTooLarge, "FILE_TOO_LARGE", "Stream exceeded maximum allowed upload size")
			return
		}
		if errors.Is(err, storage.ErrChecksumMismatch) {
			httputil.WriteError(w, http.StatusBadRequest, "CHECKSUM_MISMATCH", err.Error())
			return
		}
		httputil.WriteError(w, http.StatusBadRequest, "UPLOAD_FAILED", err.Error())
		return
	}

	node, code, msg, httpStatus := s.commitFinalizedBlobToVFS(
		r.Context(), p, finalized, spaceType, ownerID, resolvedTD, resolvedParent, cleanName, policy, nil,
	)
	if code != "" {
		_ = s.engine.DeleteBlob(finalized.StorageKey)
		httputil.WriteError(w, httpStatus, code, msg)
		return
	}

	s.auditor.Record(r.Context(), audit.Event{
		ActorUserID:   &p.UserID,
		ActorUsername: p.Username,
		IPAddress:     middleware.ClientIP(r.Context()),
		UserAgent:     r.UserAgent(),
		Action:        "file.uploaded_direct",
		TargetType:    "file",
		TargetID:      node.ID.String(),
		TargetName:    node.Name,
		Metadata: map[string]any{
			"size_bytes": node.SizeBytes,
			"sha256":     node.SHA256Hex,
		},
	})

	httputil.WriteJSON(w, http.StatusCreated, map[string]any{"file": node})
}

func (s *Service) commitFinalizedBlobToVFS(
	ctx context.Context,
	actor *middleware.Principal,
	fb *storage.FinalizedBlob,
	spaceType string,
	ownerID *uuid.UUID,
	teamDriveID *uuid.UUID,
	parentID *uuid.UUID,
	desiredName string,
	conflictPolicy string,
	sessionID *uuid.UUID,
) (*access.NodeInfo, string, string, int) {
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return nil, "DB_ERROR", "Failed to start database transaction", http.StatusInternalServerError
	}
	defer tx.Rollback(ctx)

	// Content-addressed physical blob deduplication: if an active blob with the exact same
	// SHA-256 and byte length exists, increment its ref_count and discard the duplicate file!
	var blobID uuid.UUID
	var deduplicated bool
	err = tx.QueryRow(ctx, `
		UPDATE blobs
		SET ref_count = ref_count + 1
		WHERE id = (
			SELECT id FROM blobs
			WHERE sha256_hex = $1 AND size_bytes = $2 AND ref_count > 0
			LIMIT 1
			FOR UPDATE
		)
		RETURNING id
	`, fb.SHA256Hex, fb.SizeBytes).Scan(&blobID)
	if err != nil {
		// Insert fresh blob row
		blobID = fb.BlobUUID
		_, err = tx.Exec(ctx, `
			INSERT INTO blobs (id, storage_key, sha256_hex, size_bytes, detected_mime, ref_count)
			VALUES ($1, $2, $3, $4, $5, 1)
		`, blobID, fb.StorageKey, fb.SHA256Hex, fb.SizeBytes, fb.DetectedMime)
		if err != nil {
			return nil, "DB_ERROR", "Failed to register storage blob", http.StatusInternalServerError
		}
	} else {
		deduplicated = true
	}

	// Check for existing active node with same case-insensitive name in target folder
	var (
		existingID      uuid.UUID
		existingType    string
		existingBlobID  *uuid.UUID
		existingSize    int64
		existingSHA     string
		existingVersion int
	)
	conflictErr := tx.QueryRow(ctx, `
		SELECT id, node_type, blob_id, size_bytes, sha256_hex, version_num
		FROM nodes
		WHERE is_trashed = FALSE
		  AND COALESCE(parent_id, '00000000-0000-0000-0000-000000000000'::uuid) = COALESCE($1, '00000000-0000-0000-0000-000000000000'::uuid)
		  AND COALESCE(owner_id, '00000000-0000-0000-0000-000000000000'::uuid) = COALESCE($2, '00000000-0000-0000-0000-000000000000'::uuid)
		  AND COALESCE(team_drive_id, '00000000-0000-0000-0000-000000000000'::uuid) = COALESCE($3, '00000000-0000-0000-0000-000000000000'::uuid)
		  AND LOWER(name) = LOWER($4)
		FOR UPDATE
	`, parentID, ownerID, teamDriveID, desiredName).Scan(
		&existingID, &existingType, &existingBlobID, &existingSize, &existingSHA, &existingVersion,
	)

	var (
		resultNode access.NodeInfo
		quotaDelta = fb.SizeBytes
	)

	if conflictErr == nil {
		if conflictPolicy == "reject" {
			return nil, "NAME_CONFLICT", fmt.Sprintf("An item named %q already exists in this folder", desiredName), http.StatusConflict
		}
		if conflictPolicy == "overwrite" && existingType == "file" && existingBlobID != nil {
			// Archive current file blob into node_versions (blob ref_count stays intact!)
			_, err = tx.Exec(ctx, `
				INSERT INTO node_versions (node_id, version_num, blob_id, size_bytes, sha256_hex, created_by)
				VALUES ($1, $2, $3, $4, $5, $6)
				ON CONFLICT (node_id, version_num) DO NOTHING
			`, existingID, existingVersion, *existingBlobID, existingSize, existingSHA, actor.UserID)
			if err != nil {
				return nil, "DB_ERROR", "Failed to archive previous file version", http.StatusInternalServerError
			}

			quotaDelta = fb.SizeBytes - existingSize
			newVer := existingVersion + 1
			err = tx.QueryRow(ctx, `
				UPDATE nodes
				SET blob_id = $2, size_bytes = $3, mime_type = $4, sha256_hex = $5,
				    version_num = $6, updated_at = NOW()
				WHERE id = $1
				RETURNING id, parent_id, owner_id, team_drive_id, space_type, node_type,
				          name, blob_id, size_bytes, mime_type, sha256_hex, version_num,
				          is_trashed, is_trash_root, created_by, created_at, updated_at
			`, existingID, blobID, fb.SizeBytes, fb.DetectedMime, fb.SHA256Hex, newVer).Scan(
				&resultNode.ID, &resultNode.ParentID, &resultNode.OwnerID, &resultNode.TeamDriveID,
				&resultNode.SpaceType, &resultNode.NodeType, &resultNode.Name, &resultNode.BlobID,
				&resultNode.SizeBytes, &resultNode.MimeType, &resultNode.SHA256Hex, &resultNode.VersionNum,
				&resultNode.IsTrashed, &resultNode.IsTrashRoot, &resultNode.CreatedBy,
				&resultNode.CreatedAt, &resultNode.UpdatedAt,
			)
			if err != nil {
				return nil, "DB_ERROR", "Failed to update file version", http.StatusInternalServerError
			}
		} else {
			// auto_rename (or folder collision fallback): generate "filename (1).ext"
			uniqueName, err := findAvailableNameTx(ctx, tx, parentID, ownerID, teamDriveID, desiredName)
			if err != nil {
				return nil, "DB_ERROR", "Failed to resolve unique filename", http.StatusInternalServerError
			}
			desiredName = uniqueName
			conflictErr = pgx.ErrNoRows
		}
	}

	if errors.Is(conflictErr, pgx.ErrNoRows) {
		err = tx.QueryRow(ctx, `
			INSERT INTO nodes (
				parent_id, owner_id, team_drive_id, space_type, node_type,
				name, blob_id, size_bytes, mime_type, sha256_hex, version_num, created_by
			) VALUES ($1, $2, $3, $4, 'file', $5, $6, $7, $8, $9, 1, $10)
			RETURNING id, parent_id, owner_id, team_drive_id, space_type, node_type,
			          name, blob_id, size_bytes, mime_type, sha256_hex, version_num,
			          is_trashed, is_trash_root, created_by, created_at, updated_at
		`,
			parentID, ownerID, teamDriveID, spaceType, desiredName,
			blobID, fb.SizeBytes, fb.DetectedMime, fb.SHA256Hex, actor.UserID,
		).Scan(
			&resultNode.ID, &resultNode.ParentID, &resultNode.OwnerID, &resultNode.TeamDriveID,
			&resultNode.SpaceType, &resultNode.NodeType, &resultNode.Name, &resultNode.BlobID,
			&resultNode.SizeBytes, &resultNode.MimeType, &resultNode.SHA256Hex, &resultNode.VersionNum,
			&resultNode.IsTrashed, &resultNode.IsTrashRoot, &resultNode.CreatedBy,
			&resultNode.CreatedAt, &resultNode.UpdatedAt,
		)
		if err != nil {
			return nil, "DB_ERROR", "Failed to create file record", http.StatusInternalServerError
		}
	}

	// Enforce & update quota transactionally
	if spaceType == "personal" && ownerID != nil {
		var quota, used int64
		if err := tx.QueryRow(ctx, `SELECT quota_bytes, used_bytes FROM users WHERE id = $1 FOR UPDATE`, *ownerID).Scan(&quota, &used); err != nil {
			return nil, "DB_ERROR", "Failed to lock user quota", http.StatusInternalServerError
		}
		if quotaDelta > 0 && quota > 0 && used+quotaDelta > quota {
			return nil, "QUOTA_EXCEEDED", "Storage quota exceeded", http.StatusInsufficientStorage
		}
		newUsed := used + quotaDelta
		if newUsed < 0 {
			newUsed = 0
		}
		if _, err := tx.Exec(ctx, `UPDATE users SET used_bytes = $2, updated_at = NOW() WHERE id = $1`, *ownerID, newUsed); err != nil {
			return nil, "DB_ERROR", "Failed to update user quota", http.StatusInternalServerError
		}
	} else if spaceType == "team_drive" && teamDriveID != nil {
		var quota, used int64
		if err := tx.QueryRow(ctx, `SELECT quota_bytes, used_bytes FROM team_drives WHERE id = $1 FOR UPDATE`, *teamDriveID).Scan(&quota, &used); err != nil {
			return nil, "DB_ERROR", "Failed to lock Team Drive quota", http.StatusInternalServerError
		}
		if quotaDelta > 0 && quota > 0 && used+quotaDelta > quota {
			return nil, "QUOTA_EXCEEDED", "Team Drive storage quota exceeded", http.StatusInsufficientStorage
		}
		newUsed := used + quotaDelta
		if newUsed < 0 {
			newUsed = 0
		}
		if _, err := tx.Exec(ctx, `UPDATE team_drives SET used_bytes = $2, updated_at = NOW() WHERE id = $1`, *teamDriveID, newUsed); err != nil {
			return nil, "DB_ERROR", "Failed to update Team Drive quota", http.StatusInternalServerError
		}
	}

	if sessionID != nil {
		_, err = tx.Exec(ctx, `
			UPDATE upload_sessions
			SET status = 'completed', received_bytes = total_size_bytes, completed_node_id = $2, updated_at = NOW()
			WHERE id = $1
		`, *sessionID, resultNode.ID)
		if err != nil {
			return nil, "DB_ERROR", "Failed to mark upload session completed", http.StatusInternalServerError
		}
	}

	if err := tx.Commit(ctx); err != nil {
		return nil, "DB_ERROR", "Failed to commit uploaded file", http.StatusInternalServerError
	}

	// If physical content was deduplicated against an existing blob, remove the newly staged file copy!
	if deduplicated {
		_ = s.engine.DeleteBlob(fb.StorageKey)
	}

	resultNode.EffectivePermission = access.LevelEditor
	return &resultNode, "", "", http.StatusOK
}

func findAvailableNameTx(
	ctx context.Context,
	tx pgx.Tx,
	parentID, ownerID, teamDriveID *uuid.UUID,
	baseName string,
) (string, error) {
	ext := filepath.Ext(baseName)
	stem := strings.TrimSuffix(baseName, ext)
	if stem == "" {
		stem = baseName
		ext = ""
	}

	for i := 1; i <= 500; i++ {
		candidate := fmt.Sprintf("%s (%d)%s", stem, i, ext)
		var exists bool
		err := tx.QueryRow(ctx, `
			SELECT EXISTS(
				SELECT 1 FROM nodes
				WHERE is_trashed = FALSE
				  AND COALESCE(parent_id, '00000000-0000-0000-0000-000000000000'::uuid) = COALESCE($1, '00000000-0000-0000-0000-000000000000'::uuid)
				  AND COALESCE(owner_id, '00000000-0000-0000-0000-000000000000'::uuid) = COALESCE($2, '00000000-0000-0000-0000-000000000000'::uuid)
				  AND COALESCE(team_drive_id, '00000000-0000-0000-0000-000000000000'::uuid) = COALESCE($3, '00000000-0000-0000-0000-000000000000'::uuid)
				  AND LOWER(name) = LOWER($4)
			)
		`, parentID, ownerID, teamDriveID, candidate).Scan(&exists)
		if err != nil {
			return "", err
		}
		if !exists {
			return candidate, nil
		}
	}
	return fmt.Sprintf("%s (%d)%s", stem, time.Now().Unix(), ext), nil
}
