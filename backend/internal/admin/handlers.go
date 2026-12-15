package admin

import (
	"encoding/json"
	"net/http"
	"strconv"
	"strings"
	"syscall"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"

	"hermes/backend/internal/audit"
	"hermes/backend/internal/config"
	"hermes/backend/internal/db"
	"hermes/backend/internal/httputil"
	"hermes/backend/internal/middleware"
	"hermes/backend/internal/security"
	"hermes/backend/internal/storage"
)

type Service struct {
	pool     *pgxpool.Pool
	cfg      *config.Config
	netGuard *middleware.NetworkGuard
	gc       *storage.GarbageCollector
	auditor  *audit.Logger

	integrity *storage.IntegrityChecker
}

func NewService(pool *pgxpool.Pool, cfg *config.Config, netGuard *middleware.NetworkGuard, gc *storage.GarbageCollector, integrity *storage.IntegrityChecker, auditor *audit.Logger) *Service {
	return &Service{
		pool:     pool,
		cfg:      cfg,
		netGuard: netGuard,
		gc:       gc,
		auditor:  auditor,

		integrity: integrity,
	}
}

func (s *Service) Routes() chi.Router {
	r := chi.NewRouter()
	r.Use(middleware.RequireAdmin)

	r.Get("/overview", s.HandleOverview)

	r.Get("/users", s.HandleListUsers)
	r.Post("/users", s.HandleCreateUser)
	r.Patch("/users/{id}", s.HandleUpdateUser)
	r.Post("/users/{id}/reset-password", s.HandleResetUserPassword)
	r.Get("/users/{id}/analytics", s.HandleUserAnalytics)

	r.Get("/groups", s.HandleListGroups)
	r.Post("/groups", s.HandleCreateGroup)
	r.Patch("/groups/{id}", s.HandleUpdateGroup)
	r.Delete("/groups/{id}", s.HandleDeleteGroup)
	r.Put("/groups/{id}/members", s.HandleSetGroupMembers)

	r.Get("/settings", s.HandleGetSettings)
	r.Put("/settings", s.HandleUpdateSettings)
	r.Put("/default-password", s.HandleSetDefaultPassword)

	r.Get("/audit-logs", s.HandleListAuditLogs)
	r.Post("/maintenance/gc", s.HandleRunGC)
	r.Get("/integrity", s.HandleIntegrity)
	r.Post("/integrity/check", s.HandleCheckIntegrity)

	return r
}

func (s *Service) HandleRunGC(w http.ResponseWriter, r *http.Request) {
	actor, _ := middleware.CurrentPrincipal(r.Context())
	if s.gc == nil {
		httputil.WriteError(w, http.StatusServiceUnavailable, "GC_UNAVAILABLE", "Garbage collector not initialized")
		return
	}
	stats, err := s.gc.RunOnce(r.Context())
	if err != nil {
		httputil.WriteError(w, http.StatusInternalServerError, "GC_FAILED", err.Error())
		return
	}
	s.auditor.Record(r.Context(), audit.Event{
		ActorUserID:   &actor.UserID,
		ActorUsername: actor.Username,
		IPAddress:     middleware.ClientIP(r.Context()),
		UserAgent:     r.UserAgent(),
		Action:        "admin.gc_triggered",
		TargetType:    "storage",
		TargetName:    "garbage_collector",
		Metadata: map[string]any{
			"expired_uploads": stats.ExpiredUploadsCleaned,
			"purged_trash":    stats.ExpiredTrashPurged,
			"pruned_versions": stats.FilesPruned,
			"deleted_blobs":   stats.OrphanBlobsDeleted,
			"bytes_reclaimed": stats.BytesReclaimed,
		},
	})
	httputil.WriteJSON(w, http.StatusOK, map[string]any{"stats": stats})
}

func (s *Service) HandleOverview(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()

	var (
		totalUsers       int
		activeUsers      int
		totalGroups      int
		totalTeamDrives  int
		totalFiles       int
		totalTrashed     int
		allocatedQuota   int64
		logicalUsedBytes int64
		physicalBytes    int64
		activeUploads    int
		damagedFiles     int
	)

	_ = s.pool.QueryRow(ctx, `
		SELECT
			COUNT(*),
			COUNT(*) FILTER (WHERE is_active = TRUE),
			COALESCE(SUM(quota_bytes), 0),
			COALESCE(SUM(used_bytes), 0)
		FROM users
	`).Scan(&totalUsers, &activeUsers, &allocatedQuota, &logicalUsedBytes)

	_ = s.pool.QueryRow(ctx, `SELECT COUNT(*) FROM groups`).Scan(&totalGroups)
	_ = s.pool.QueryRow(ctx, `SELECT COUNT(*) FROM team_drives`).Scan(&totalTeamDrives)
	_ = s.pool.QueryRow(ctx, `
		SELECT
			COUNT(*) FILTER (WHERE node_type = 'file' AND is_trashed = FALSE),
			COUNT(*) FILTER (WHERE is_trashed = TRUE AND is_trash_root = TRUE)
		FROM nodes
	`).Scan(&totalFiles, &totalTrashed)
	_ = s.pool.QueryRow(ctx, `SELECT COALESCE(SUM(size_bytes), 0) FROM blobs WHERE ref_count > 0`).Scan(&physicalBytes)
	_ = s.pool.QueryRow(ctx, `SELECT COUNT(*) FROM upload_sessions WHERE status = 'uploading'`).Scan(&activeUploads)

	_ = s.pool.QueryRow(ctx, `SELECT COUNT(*) FROM blobs WHERE damage <> '' AND ref_count > 0`).Scan(&damagedFiles)

	// Query underlying mounted disk/NAS capacity via statfs
	var diskTotal, diskFree, diskAvail uint64
	var st syscall.Statfs_t
	if err := syscall.Statfs(s.cfg.StorageRoot, &st); err == nil {
		diskTotal = st.Blocks * uint64(st.Bsize)
		diskFree = st.Bfree * uint64(st.Bsize)
		diskAvail = st.Bavail * uint64(st.Bsize)
	}

	rtSettings, _ := db.LoadRuntimeSettings(ctx, s.pool, s.cfg)

	httputil.WriteJSON(w, http.StatusOK, map[string]any{
		"users": map[string]any{
			"total":  totalUsers,
			"active": activeUsers,
		},
		"counts": map[string]any{
			"groups":         totalGroups,
			"team_drives":    totalTeamDrives,
			"active_files":   totalFiles,
			"trashed_items":  totalTrashed,
			"active_uploads": activeUploads,
			"damaged_files":  damagedFiles,
		},
		"storage": map[string]any{
			"disk_total_bytes":     diskTotal,
			"disk_free_bytes":      diskFree,
			"disk_available_bytes": diskAvail,
			"allocated_quota":      allocatedQuota,
			"logical_used_bytes":   logicalUsedBytes,
			"physical_blob_bytes":  physicalBytes,
		},
		"network": map[string]any{
			"baseline_cidrs": s.cfg.AllowedCIDRsRaw,
			"active_cidrs":   rtSettings.AllowedCIDRs,
		},
	})
}

// --- Users Management --------------------------------------------------------

func (s *Service) HandleListUsers(w http.ResponseWriter, r *http.Request) {
	rows, err := s.pool.Query(r.Context(), `
		SELECT
			id, username, email, display_name, role,
			quota_bytes, used_bytes, is_active, must_change_password,
			last_login_at, last_login_ip, created_at
		FROM users
		ORDER BY created_at ASC
	`)
	if err != nil {
		httputil.WriteError(w, http.StatusInternalServerError, "DB_ERROR", "Failed to list users")
		return
	}
	defer rows.Close()

	type userRow struct {
		ID                 uuid.UUID  `json:"id"`
		Username           string     `json:"username"`
		Email              string     `json:"email"`
		DisplayName        string     `json:"display_name"`
		Role               string     `json:"role"`
		QuotaBytes         int64      `json:"quota_bytes"`
		UsedBytes          int64      `json:"used_bytes"`
		IsActive           bool       `json:"is_active"`
		MustChangePassword bool       `json:"must_change_password"`
		LastLoginAt        *time.Time `json:"last_login_at"`
		LastLoginIP        *string    `json:"last_login_ip"`
		CreatedAt          time.Time  `json:"created_at"`
	}

	list := make([]userRow, 0)
	for rows.Next() {
		var u userRow
		if err := rows.Scan(
			&u.ID, &u.Username, &u.Email, &u.DisplayName, &u.Role,
			&u.QuotaBytes, &u.UsedBytes, &u.IsActive, &u.MustChangePassword,
			&u.LastLoginAt, &u.LastLoginIP, &u.CreatedAt,
		); err == nil {
			list = append(list, u)
		}
	}
	httputil.WriteJSON(w, http.StatusOK, map[string]any{"users": list})
}

type createUserRequest struct {
	Username           string `json:"username"`
	Email              string `json:"email"`
	DisplayName        string `json:"display_name"`
	TemporaryPassword  string `json:"temporary_password"`
	UseDefaultPassword bool   `json:"use_default_password"`
	Role               string `json:"role"`
	QuotaBytes         *int64 `json:"quota_bytes"`
	MustChangePassword *bool  `json:"must_change_password"`
}

func (s *Service) HandleCreateUser(w http.ResponseWriter, r *http.Request) {
	actor, _ := middleware.CurrentPrincipal(r.Context())

	var req createUserRequest
	if err := httputil.DecodeJSON(w, r, &req, 32*1024); err != nil {
		httputil.WriteError(w, http.StatusBadRequest, "INVALID_JSON", "Invalid user creation payload")
		return
	}

	username := strings.TrimSpace(req.Username)
	email := strings.TrimSpace(req.Email)
	displayName := strings.TrimSpace(req.DisplayName)
	if displayName == "" {
		displayName = username
	}

	if len(username) < 2 || len(username) > 48 || strings.ContainsAny(username, " /\\@") {
		httputil.WriteError(w, http.StatusBadRequest, "INVALID_USERNAME", "Username must be 2–48 characters without spaces or '@'")
		return
	}
	if !strings.Contains(email, "@") || len(email) > 128 {
		httputil.WriteError(w, http.StatusBadRequest, "INVALID_EMAIL", "Valid email address is required")
		return
	}
	if req.UseDefaultPassword && req.TemporaryPassword != "" {
		httputil.WriteError(w, http.StatusBadRequest, "PASSWORD_CONFLICT", "Choose either the default password or a custom one, not both")
		return
	}
	if !req.UseDefaultPassword && len(req.TemporaryPassword) < 8 {
		httputil.WriteError(w, http.StatusBadRequest, "WEAK_PASSWORD", "Temporary password must be at least 8 characters")
		return
	}

	role := "member"
	if req.Role == "admin" {
		role = "admin"
	}

	rtSettings, _ := db.LoadRuntimeSettings(r.Context(), s.pool, s.cfg)
	quota := rtSettings.DefaultUserQuotaBytes
	if req.QuotaBytes != nil && *req.QuotaBytes >= 0 {
		quota = *req.QuotaBytes
	}

	mustChange := true
	if req.MustChangePassword != nil {
		mustChange = *req.MustChangePassword
	}

	var pwHash string
	var err error
	if req.UseDefaultPassword {
		pwHash, err = db.LoadDefaultPasswordHash(r.Context(), s.pool)
		if err != nil {
			httputil.WriteError(w, http.StatusInternalServerError, "DB_ERROR", "Failed to read the default password")
			return
		}
		if pwHash == "" {
			httputil.WriteError(w, http.StatusConflict, "NO_DEFAULT_PASSWORD", "No default password is set. Set one first or enter a custom password")
			return
		}
		// Several people know this password, so it must never outlive the first sign-in.
		mustChange = true
	} else {
		pwHash, err = security.HashPassword(req.TemporaryPassword)
		if err != nil {
			httputil.WriteError(w, http.StatusBadRequest, "INVALID_PASSWORD", err.Error())
			return
		}
	}

	var newID uuid.UUID
	var createdAt time.Time
	err = s.pool.QueryRow(r.Context(), `
		INSERT INTO users (
			username, email, display_name, password_hash,
			role, quota_bytes, is_active, must_change_password
		) VALUES ($1, $2, $3, $4, $5, $6, TRUE, $7)
		RETURNING id, created_at
	`, username, email, displayName, pwHash, role, quota, mustChange).Scan(&newID, &createdAt)
	if err != nil {
		httputil.WriteError(w, http.StatusConflict, "USER_EXISTS", "A user with that username or email already exists")
		return
	}

	s.auditor.Record(r.Context(), audit.Event{
		ActorUserID:   &actor.UserID,
		ActorUsername: actor.Username,
		IPAddress:     middleware.ClientIP(r.Context()),
		UserAgent:     r.UserAgent(),
		Action:        "admin.user_created",
		TargetType:    "user",
		TargetID:      newID.String(),
		TargetName:    username,
		Metadata:      map[string]any{"role": role, "quota_bytes": quota, "default_password": req.UseDefaultPassword},
	})

	httputil.WriteJSON(w, http.StatusCreated, map[string]any{
		"id":                   newID,
		"username":             username,
		"email":                email,
		"display_name":         displayName,
		"role":                 role,
		"quota_bytes":          quota,
		"used_bytes":           0,
		"is_active":            true,
		"must_change_password": mustChange,
		"created_at":           createdAt,
	})
}

type updateUserRequest struct {
	DisplayName *string `json:"display_name"`
	Email       *string `json:"email"`
	Role        *string `json:"role"`
	QuotaBytes  *int64  `json:"quota_bytes"`
	IsActive    *bool   `json:"is_active"`
}

func (s *Service) HandleUpdateUser(w http.ResponseWriter, r *http.Request) {
	actor, _ := middleware.CurrentPrincipal(r.Context())
	targetID, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		httputil.WriteError(w, http.StatusBadRequest, "INVALID_ID", "Invalid user ID")
		return
	}

	var req updateUserRequest
	if err := httputil.DecodeJSON(w, r, &req, 16*1024); err != nil {
		httputil.WriteError(w, http.StatusBadRequest, "INVALID_JSON", "Invalid update payload")
		return
	}

	if targetID == actor.UserID {
		if req.IsActive != nil && !*req.IsActive {
			httputil.WriteError(w, http.StatusBadRequest, "SELF_LOCKOUT", "You cannot disable your own administrator account")
			return
		}
		if req.Role != nil && *req.Role != "admin" {
			httputil.WriteError(w, http.StatusBadRequest, "SELF_DEMOTE", "You cannot remove administrator privileges from yourself")
			return
		}
	}

	if req.Role != nil && *req.Role != "admin" && *req.Role != "member" {
		httputil.WriteError(w, http.StatusBadRequest, "INVALID_ROLE", "Role must be 'admin' or 'member'")
		return
	}
	if req.QuotaBytes != nil && *req.QuotaBytes < 0 {
		httputil.WriteError(w, http.StatusBadRequest, "INVALID_QUOTA", "Quota cannot be negative")
		return
	}

	var username string
	err = s.pool.QueryRow(r.Context(), `
		UPDATE users
		SET
			display_name = COALESCE($2, display_name),
			email        = COALESCE($3, email),
			role         = COALESCE($4, role),
			quota_bytes  = COALESCE($5, quota_bytes),
			is_active    = COALESCE($6, is_active),
			updated_at   = NOW()
		WHERE id = $1
		RETURNING username
	`, targetID, req.DisplayName, req.Email, req.Role, req.QuotaBytes, req.IsActive).Scan(&username)
	if err != nil {
		httputil.WriteError(w, http.StatusNotFound, "USER_NOT_FOUND", "User not found or email already in use")
		return
	}

	if req.IsActive != nil && !*req.IsActive {
		_, _ = s.pool.Exec(r.Context(), `DELETE FROM user_sessions WHERE user_id = $1`, targetID)
	}

	s.auditor.Record(r.Context(), audit.Event{
		ActorUserID:   &actor.UserID,
		ActorUsername: actor.Username,
		IPAddress:     middleware.ClientIP(r.Context()),
		UserAgent:     r.UserAgent(),
		Action:        "admin.user_updated",
		TargetType:    "user",
		TargetID:      targetID.String(),
		TargetName:    username,
	})

	httputil.WriteJSON(w, http.StatusOK, map[string]any{"status": "updated"})
}

type resetPasswordRequest struct {
	TemporaryPassword  string `json:"temporary_password"`
	MustChangePassword *bool  `json:"must_change_password"`
}

func (s *Service) HandleResetUserPassword(w http.ResponseWriter, r *http.Request) {
	actor, _ := middleware.CurrentPrincipal(r.Context())
	targetID, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		httputil.WriteError(w, http.StatusBadRequest, "INVALID_ID", "Invalid user ID")
		return
	}

	var req resetPasswordRequest
	if err := httputil.DecodeJSON(w, r, &req, 16*1024); err != nil {
		httputil.WriteError(w, http.StatusBadRequest, "INVALID_JSON", "Invalid reset payload")
		return
	}
	if len(req.TemporaryPassword) < 8 {
		httputil.WriteError(w, http.StatusBadRequest, "WEAK_PASSWORD", "Temporary password must be at least 8 characters")
		return
	}

	mustChange := true
	if req.MustChangePassword != nil {
		mustChange = *req.MustChangePassword
	}

	hash, err := security.HashPassword(req.TemporaryPassword)
	if err != nil {
		httputil.WriteError(w, http.StatusBadRequest, "INVALID_PASSWORD", err.Error())
		return
	}

	var username string
	err = s.pool.QueryRow(r.Context(), `
		UPDATE users
		SET password_hash = $2, must_change_password = $3, updated_at = NOW()
		WHERE id = $1
		RETURNING username
	`, targetID, hash, mustChange).Scan(&username)
	if err != nil {
		httputil.WriteError(w, http.StatusNotFound, "USER_NOT_FOUND", "User not found")
		return
	}

	_, _ = s.pool.Exec(r.Context(), `DELETE FROM user_sessions WHERE user_id = $1`, targetID)

	s.auditor.Record(r.Context(), audit.Event{
		ActorUserID:   &actor.UserID,
		ActorUsername: actor.Username,
		IPAddress:     middleware.ClientIP(r.Context()),
		UserAgent:     r.UserAgent(),
		Action:        "admin.user_password_reset",
		TargetType:    "user",
		TargetID:      targetID.String(),
		TargetName:    username,
	})

	httputil.WriteJSON(w, http.StatusOK, map[string]any{"status": "password_reset"})
}

// --- Groups Management -------------------------------------------------------

func (s *Service) HandleListGroups(w http.ResponseWriter, r *http.Request) {
	rows, err := s.pool.Query(r.Context(), `
		SELECT g.id, g.name, g.description, g.created_at
		FROM groups g
		ORDER BY g.name ASC
	`)
	if err != nil {
		httputil.WriteError(w, http.StatusInternalServerError, "DB_ERROR", "Failed to list groups")
		return
	}
	defer rows.Close()

	type memberInfo struct {
		UserID      uuid.UUID `json:"user_id"`
		Username    string    `json:"username"`
		DisplayName string    `json:"display_name"`
		Role        string    `json:"role"`
	}
	type groupRow struct {
		ID          uuid.UUID    `json:"id"`
		Name        string       `json:"name"`
		Description string       `json:"description"`
		CreatedAt   time.Time    `json:"created_at"`
		Members     []memberInfo `json:"members"`
	}

	groups := make([]groupRow, 0)
	indexByID := make(map[uuid.UUID]int)
	for rows.Next() {
		var g groupRow
		g.Members = make([]memberInfo, 0)
		if err := rows.Scan(&g.ID, &g.Name, &g.Description, &g.CreatedAt); err == nil {
			indexByID[g.ID] = len(groups)
			groups = append(groups, g)
		}
	}
	rows.Close()

	mRows, err := s.pool.Query(r.Context(), `
		SELECT gm.group_id, u.id, u.username, u.display_name, gm.role
		FROM group_members gm
		JOIN users u ON u.id = gm.user_id
		ORDER BY u.display_name ASC
	`)
	if err == nil {
		defer mRows.Close()
		for mRows.Next() {
			var gid uuid.UUID
			var m memberInfo
			if err := mRows.Scan(&gid, &m.UserID, &m.Username, &m.DisplayName, &m.Role); err == nil {
				if idx, ok := indexByID[gid]; ok {
					groups[idx].Members = append(groups[idx].Members, m)
				}
			}
		}
	}

	httputil.WriteJSON(w, http.StatusOK, map[string]any{"groups": groups})
}

type groupUpsertRequest struct {
	Name        string `json:"name"`
	Description string `json:"description"`
}

func (s *Service) HandleCreateGroup(w http.ResponseWriter, r *http.Request) {
	actor, _ := middleware.CurrentPrincipal(r.Context())

	var req groupUpsertRequest
	if err := httputil.DecodeJSON(w, r, &req, 16*1024); err != nil {
		httputil.WriteError(w, http.StatusBadRequest, "INVALID_JSON", "Invalid group payload")
		return
	}
	name := strings.TrimSpace(req.Name)
	if len(name) < 2 || len(name) > 64 {
		httputil.WriteError(w, http.StatusBadRequest, "INVALID_NAME", "Group name must be 2–64 characters")
		return
	}

	var id uuid.UUID
	var createdAt time.Time
	err := s.pool.QueryRow(r.Context(), `
		INSERT INTO groups (name, description, created_by)
		VALUES ($1, $2, $3)
		RETURNING id, created_at
	`, name, strings.TrimSpace(req.Description), actor.UserID).Scan(&id, &createdAt)
	if err != nil {
		httputil.WriteError(w, http.StatusConflict, "GROUP_EXISTS", "A group with that name already exists")
		return
	}

	s.auditor.Record(r.Context(), audit.Event{
		ActorUserID:   &actor.UserID,
		ActorUsername: actor.Username,
		IPAddress:     middleware.ClientIP(r.Context()),
		UserAgent:     r.UserAgent(),
		Action:        "admin.group_created",
		TargetType:    "group",
		TargetID:      id.String(),
		TargetName:    name,
	})

	httputil.WriteJSON(w, http.StatusCreated, map[string]any{
		"id":          id,
		"name":        name,
		"description": strings.TrimSpace(req.Description),
		"created_at":  createdAt,
		"members":     []any{},
	})
}

func (s *Service) HandleUpdateGroup(w http.ResponseWriter, r *http.Request) {
	actor, _ := middleware.CurrentPrincipal(r.Context())
	groupID, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		httputil.WriteError(w, http.StatusBadRequest, "INVALID_ID", "Invalid group ID")
		return
	}

	var req groupUpsertRequest
	if err := httputil.DecodeJSON(w, r, &req, 16*1024); err != nil {
		httputil.WriteError(w, http.StatusBadRequest, "INVALID_JSON", "Invalid group payload")
		return
	}
	name := strings.TrimSpace(req.Name)
	if len(name) < 2 || len(name) > 64 {
		httputil.WriteError(w, http.StatusBadRequest, "INVALID_NAME", "Group name must be 2–64 characters")
		return
	}

	ct, err := s.pool.Exec(r.Context(), `
		UPDATE groups SET name = $2, description = $3 WHERE id = $1
	`, groupID, name, strings.TrimSpace(req.Description))
	if err != nil || ct.RowsAffected() == 0 {
		httputil.WriteError(w, http.StatusNotFound, "GROUP_NOT_FOUND", "Group not found or name conflict")
		return
	}

	s.auditor.Record(r.Context(), audit.Event{
		ActorUserID:   &actor.UserID,
		ActorUsername: actor.Username,
		IPAddress:     middleware.ClientIP(r.Context()),
		UserAgent:     r.UserAgent(),
		Action:        "admin.group_updated",
		TargetType:    "group",
		TargetID:      groupID.String(),
		TargetName:    name,
	})

	httputil.WriteJSON(w, http.StatusOK, map[string]any{"status": "updated"})
}

func (s *Service) HandleDeleteGroup(w http.ResponseWriter, r *http.Request) {
	actor, _ := middleware.CurrentPrincipal(r.Context())
	groupID, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		httputil.WriteError(w, http.StatusBadRequest, "INVALID_ID", "Invalid group ID")
		return
	}

	var name string
	err = s.pool.QueryRow(r.Context(), `DELETE FROM groups WHERE id = $1 RETURNING name`, groupID).Scan(&name)
	if err != nil {
		httputil.WriteError(w, http.StatusNotFound, "GROUP_NOT_FOUND", "Group not found")
		return
	}

	s.auditor.Record(r.Context(), audit.Event{
		ActorUserID:   &actor.UserID,
		ActorUsername: actor.Username,
		IPAddress:     middleware.ClientIP(r.Context()),
		UserAgent:     r.UserAgent(),
		Action:        "admin.group_deleted",
		TargetType:    "group",
		TargetID:      groupID.String(),
		TargetName:    name,
	})

	httputil.WriteJSON(w, http.StatusOK, map[string]any{"status": "deleted"})
}

type setGroupMembersRequest struct {
	UserIDs []uuid.UUID `json:"user_ids"`
}

func (s *Service) HandleSetGroupMembers(w http.ResponseWriter, r *http.Request) {
	actor, _ := middleware.CurrentPrincipal(r.Context())
	groupID, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		httputil.WriteError(w, http.StatusBadRequest, "INVALID_ID", "Invalid group ID")
		return
	}

	var req setGroupMembersRequest
	if err := httputil.DecodeJSON(w, r, &req, 64*1024); err != nil {
		httputil.WriteError(w, http.StatusBadRequest, "INVALID_JSON", "Invalid members payload")
		return
	}

	tx, err := s.pool.Begin(r.Context())
	if err != nil {
		httputil.WriteError(w, http.StatusInternalServerError, "DB_ERROR", "Failed to start transaction")
		return
	}
	defer tx.Rollback(r.Context())

	var groupName string
	if err := tx.QueryRow(r.Context(), `SELECT name FROM groups WHERE id = $1`, groupID).Scan(&groupName); err != nil {
		httputil.WriteError(w, http.StatusNotFound, "GROUP_NOT_FOUND", "Group not found")
		return
	}

	if _, err := tx.Exec(r.Context(), `DELETE FROM group_members WHERE group_id = $1`, groupID); err != nil {
		httputil.WriteError(w, http.StatusInternalServerError, "DB_ERROR", "Failed to update group members")
		return
	}

	for _, uid := range req.UserIDs {
		_, err := tx.Exec(r.Context(), `
			INSERT INTO group_members (group_id, user_id, role)
			VALUES ($1, $2, 'member')
			ON CONFLICT DO NOTHING
		`, groupID, uid)
		if err != nil {
			httputil.WriteError(w, http.StatusBadRequest, "INVALID_USER", "One or more user IDs do not exist")
			return
		}
	}

	if err := tx.Commit(r.Context()); err != nil {
		httputil.WriteError(w, http.StatusInternalServerError, "DB_ERROR", "Failed to commit group members")
		return
	}

	s.auditor.Record(r.Context(), audit.Event{
		ActorUserID:   &actor.UserID,
		ActorUsername: actor.Username,
		IPAddress:     middleware.ClientIP(r.Context()),
		UserAgent:     r.UserAgent(),
		Action:        "admin.group_members_updated",
		TargetType:    "group",
		TargetID:      groupID.String(),
		TargetName:    groupName,
		Metadata:      map[string]any{"member_count": len(req.UserIDs)},
	})

	httputil.WriteJSON(w, http.StatusOK, map[string]any{"status": "members_updated", "member_count": len(req.UserIDs)})
}

// --- Runtime Security & Storage Settings -------------------------------------

func (s *Service) HandleGetSettings(w http.ResponseWriter, r *http.Request) {
	rt, _ := db.LoadRuntimeSettings(r.Context(), s.pool, s.cfg)
	defaultHash, err := db.LoadDefaultPasswordHash(r.Context(), s.pool)
	if err != nil {
		httputil.WriteError(w, http.StatusInternalServerError, "DB_ERROR", "Failed to load settings")
		return
	}
	httputil.WriteJSON(w, http.StatusOK, map[string]any{
		"baseline_allowed_cidrs": s.cfg.AllowedCIDRsRaw,
		"chunk_size_bytes":       s.cfg.UploadChunkSizeBytes,
		"settings":               rt,
		"default_password_set":   defaultHash != "",
	})
}

func (s *Service) HandleUpdateSettings(w http.ResponseWriter, r *http.Request) {
	actor, _ := middleware.CurrentPrincipal(r.Context())

	var req db.RuntimeSettings
	if err := httputil.DecodeJSON(w, r, &req, 16*1024); err != nil {
		httputil.WriteError(w, http.StatusBadRequest, "INVALID_JSON", "Invalid settings payload")
		return
	}

	if req.MaxUploadSizeBytes < 1024*1024 {
		httputil.WriteError(w, http.StatusBadRequest, "INVALID_MAX_UPLOAD", "Max upload size must be at least 1 MiB")
		return
	}
	if req.DefaultUserQuotaBytes < 1024*1024 {
		httputil.WriteError(w, http.StatusBadRequest, "INVALID_QUOTA", "Default user quota must be at least 1 MiB")
		return
	}
	if req.TrashRetentionDays < 1 || req.TrashRetentionDays > 3650 {
		httputil.WriteError(w, http.StatusBadRequest, "INVALID_RETENTION", "Trash retention must be between 1 and 3650 days")
		return
	}
	switch req.DefaultConflictPolicy {
	case "auto_rename", "overwrite", "reject":
	default:
		httputil.WriteError(w, http.StatusBadRequest, "INVALID_CONFLICT_POLICY", "Conflict policy must be auto_rename, overwrite, or reject")
		return
	}

	if req.MaxFileVersions == 0 {
		// Left out, for example by a script written before this setting existed. Keep the current
		// limit: falling back to a lower one would delete versions.
		current, err := db.LoadRuntimeSettings(r.Context(), s.pool, s.cfg)
		if err != nil {
			httputil.WriteError(w, http.StatusInternalServerError, "DB_ERROR", "Failed to load current settings")
			return
		}
		req.MaxFileVersions = current.MaxFileVersions
	}
	if req.MaxFileVersions < 1 || req.MaxFileVersions > 100 {
		httputil.WriteError(w, http.StatusBadRequest, "INVALID_VERSION_LIMIT", "Old versions kept per file must be between 1 and 100")
		return
	}

	// Ensure caller isn't locking out their own active IP!
	callerIP := middleware.ClientIP(r.Context())
	prefixes, err := config.ParseCIDRList(req.AllowedCIDRs)
	if err != nil || len(prefixes) == 0 {
		httputil.WriteError(w, http.StatusBadRequest, "INVALID_CIDRS", "Please provide one or more valid IPv4/IPv6 CIDR subnets")
		return
	}
	callerAllowed := false
	for _, p := range prefixes {
		if addr, err := p.Addr().Unmap(), error(nil); err == nil {
			_ = addr
		}
		if strings.TrimSpace(callerIP) != "" {
			if parsedCaller, err := config.ParseCIDRList(callerIP); err == nil && len(parsedCaller) == 1 {
				if p.Contains(parsedCaller[0].Addr()) {
					callerAllowed = true
				}
			}
		}
	}
	if !callerAllowed {
		httputil.WriteError(w, http.StatusBadRequest, "SELF_IP_LOCKOUT", "Updated CIDR list would block your own current IP ("+callerIP+")")
		return
	}

	if err := s.netGuard.UpdateDynamicCIDRs(req.AllowedCIDRs); err != nil {
		httputil.WriteError(w, http.StatusBadRequest, "CIDR_EXCEEDS_CEILING", err.Error())
		return
	}

	if err := db.SaveRuntimeSettings(r.Context(), s.pool, req, actor.UserID); err != nil {
		httputil.WriteError(w, http.StatusInternalServerError, "DB_ERROR", "Failed to save runtime settings")
		return
	}

	s.auditor.Record(r.Context(), audit.Event{
		ActorUserID:   &actor.UserID,
		ActorUsername: actor.Username,
		IPAddress:     callerIP,
		UserAgent:     r.UserAgent(),
		Action:        "admin.settings_updated",
		TargetType:    "settings",
		TargetName:    "runtime",
		Metadata: map[string]any{
			"allowed_cidrs":         req.AllowedCIDRs,
			"max_upload_size_bytes": req.MaxUploadSizeBytes,
			"trash_retention_days":  req.TrashRetentionDays,
			"max_file_versions":     req.MaxFileVersions,
		},
	})

	httputil.WriteJSON(w, http.StatusOK, map[string]any{"settings": req})
}

type setDefaultPasswordRequest struct {
	Password string `json:"password"`
}

// HandleSetDefaultPassword replaces the password new accounts can start with.
// Accounts that already exist are not affected.
func (s *Service) HandleSetDefaultPassword(w http.ResponseWriter, r *http.Request) {
	actor, _ := middleware.CurrentPrincipal(r.Context())

	var req setDefaultPasswordRequest
	if err := httputil.DecodeJSON(w, r, &req, 16*1024); err != nil {
		httputil.WriteError(w, http.StatusBadRequest, "INVALID_JSON", "Invalid default password payload")
		return
	}
	if len(req.Password) < 8 {
		httputil.WriteError(w, http.StatusBadRequest, "WEAK_PASSWORD", "Default password must be at least 8 characters")
		return
	}
	hash, err := security.HashPassword(req.Password)
	if err != nil {
		httputil.WriteError(w, http.StatusBadRequest, "INVALID_PASSWORD", err.Error())
		return
	}
	if err := db.SaveDefaultPasswordHash(r.Context(), s.pool, hash, actor.UserID); err != nil {
		httputil.WriteError(w, http.StatusInternalServerError, "DB_ERROR", "Failed to save the default password")
		return
	}

	s.auditor.Record(r.Context(), audit.Event{
		ActorUserID:   &actor.UserID,
		ActorUsername: actor.Username,
		IPAddress:     middleware.ClientIP(r.Context()),
		UserAgent:     r.UserAgent(),
		Action:        "admin.default_password_set",
		TargetType:    "settings",
		TargetName:    "default_password",
	})

	httputil.WriteJSON(w, http.StatusOK, map[string]any{"status": "default_password_set"})
}

// --- Audit Logs Viewer -------------------------------------------------------

// HandleListAuditLogs filters by `action` (comma-separated; each an exact action or a prefix),
// `user_id` (who did it), free text `q`, and a from/to time range.
func (s *Service) HandleListAuditLogs(w http.ResponseWriter, r *http.Request) {
	actions := make([]string, 0)
	for _, a := range strings.Split(r.URL.Query().Get("action"), ",") {
		if a = strings.TrimSpace(a); a != "" {
			actions = append(actions, a)
		}
	}
	var userID *uuid.UUID
	if raw := strings.TrimSpace(r.URL.Query().Get("user_id")); raw != "" {
		id, err := uuid.Parse(raw)
		if err != nil {
			httputil.WriteError(w, http.StatusBadRequest, "INVALID_ID", "Invalid user_id")
			return
		}
		userID = &id
	}
	searchQuery := strings.ToLower(strings.TrimSpace(r.URL.Query().Get("q")))
	limit, _ := strconv.Atoi(r.URL.Query().Get("limit"))
	if limit <= 0 || limit > 200 {
		limit = 50
	}
	offset, _ := strconv.Atoi(r.URL.Query().Get("offset"))
	if offset < 0 {
		offset = 0
	}

	var bounds [2]*time.Time
	for i, key := range []string{"from", "to"} {
		raw := strings.TrimSpace(r.URL.Query().Get(key))
		if raw == "" {
			continue
		}
		t, err := time.Parse(time.RFC3339, raw)
		if err != nil {
			httputil.WriteError(w, http.StatusBadRequest, "INVALID_DATE", "from and to must be RFC 3339 timestamps")
			return
		}
		bounds[i] = &t
	}

	rows, err := s.pool.Query(r.Context(), `
		SELECT
			id, actor_user_id, actor_username, ip_address, user_agent,
			action, target_type, target_id, target_name, metadata_json, created_at
		FROM audit_logs
		WHERE (cardinality($1::text[]) = 0 OR EXISTS (
		      SELECT 1 FROM unnest($1::text[]) f WHERE action = f OR action LIKE f || '.%'
		  ))
		  AND ($2 = '' OR LOWER(actor_username) LIKE '%' || $2 || '%' OR LOWER(target_name) LIKE '%' || $2 || '%' OR ip_address LIKE '%' || $2 || '%')
		  AND ($5::timestamptz IS NULL OR created_at >= $5)
		  AND ($6::timestamptz IS NULL OR created_at < $6)
		  AND ($7::uuid IS NULL OR actor_user_id = $7)
		ORDER BY id DESC
		LIMIT $3 OFFSET $4
	`, actions, searchQuery, limit, offset, bounds[0], bounds[1], userID)
	if err != nil {
		httputil.WriteError(w, http.StatusInternalServerError, "DB_ERROR", "Failed to query audit logs")
		return
	}
	defer rows.Close()

	type auditItem struct {
		ID            int64           `json:"id"`
		ActorUserID   *uuid.UUID      `json:"actor_user_id"`
		ActorUsername string          `json:"actor_username"`
		IPAddress     string          `json:"ip_address"`
		UserAgent     string          `json:"user_agent"`
		Action        string          `json:"action"`
		TargetType    string          `json:"target_type"`
		TargetID      string          `json:"target_id"`
		TargetName    string          `json:"target_name"`
		Metadata      json.RawMessage `json:"metadata"`
		CreatedAt     time.Time       `json:"created_at"`
	}

	items := make([]auditItem, 0, limit)
	for rows.Next() {
		var it auditItem
		var rawMeta []byte
		if err := rows.Scan(
			&it.ID, &it.ActorUserID, &it.ActorUsername, &it.IPAddress, &it.UserAgent,
			&it.Action, &it.TargetType, &it.TargetID, &it.TargetName, &rawMeta, &it.CreatedAt,
		); err == nil {
			it.Metadata = json.RawMessage(rawMeta)
			items = append(items, it)
		}
	}

	httputil.WriteJSON(w, http.StatusOK, map[string]any{
		"logs":   items,
		"limit":  limit,
		"offset": offset,
	})
}
