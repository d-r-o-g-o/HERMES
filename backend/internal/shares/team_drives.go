package shares

import (
	"errors"
	"net/http"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"

	"hermes/backend/internal/access"
	"hermes/backend/internal/audit"
	"hermes/backend/internal/config"
	"hermes/backend/internal/httputil"
	"hermes/backend/internal/middleware"
	"hermes/backend/internal/security"
	"hermes/backend/internal/storage"
	"hermes/backend/internal/vfs"
)

type Service struct {
	pool     *pgxpool.Pool
	cfg      *config.Config
	engine   *storage.Engine
	gc       *storage.GarbageCollector
	resolver *access.Resolver
	vfsSvc   *vfs.Service
	auditor  *audit.Logger

	linkPasswords *security.AttemptLimiter
}

func NewService(
	pool *pgxpool.Pool,
	cfg *config.Config,
	engine *storage.Engine,
	gc *storage.GarbageCollector,
	resolver *access.Resolver,
	vfsSvc *vfs.Service,
	auditor *audit.Logger,
) *Service {
	return &Service{
		pool:     pool,
		cfg:      cfg,
		engine:   engine,
		gc:       gc,
		resolver: resolver,
		vfsSvc:   vfsSvc,
		auditor:  auditor,

		linkPasswords: security.NewAttemptLimiter(5*time.Minute, 12, 30),
	}
}

func (s *Service) TeamDriveRoutes() chi.Router {
	r := chi.NewRouter()
	r.Get("/", s.HandleListTeamDrives)
	r.Post("/", s.HandleCreateTeamDrive)
	r.Patch("/{id}", s.HandleUpdateTeamDrive)
	r.Delete("/{id}", s.HandleDeleteTeamDrive)

	r.Get("/{id}/members", s.HandleListTeamDriveMembers)
	r.Post("/{id}/members", s.HandleUpsertTeamDriveMember)
	r.Delete("/{id}/members/{memberID}", s.HandleRemoveTeamDriveMember)
	return r
}

func isValidPermission(perm string) bool {
	switch perm {
	case "viewer", "uploader", "editor", "manager":
		return true
	default:
		return false
	}
}

func (s *Service) HandleListTeamDrives(w http.ResponseWriter, r *http.Request) {
	p, _ := middleware.CurrentPrincipal(r.Context())
	isAdmin := p.Role == "admin"

	rows, err := s.pool.Query(r.Context(), `
		SELECT
			td.id, td.name, td.description, td.quota_bytes, td.used_bytes,
			td.created_at, td.updated_at,
			(SELECT COUNT(*)::int FROM team_drive_members m WHERE m.team_drive_id = td.id) AS member_count,
			COALESCE((
				SELECT MAX(
					CASE m.permission
						WHEN 'manager'  THEN 4
						WHEN 'editor'   THEN 3
						WHEN 'uploader' THEN 2
						WHEN 'viewer'   THEN 1
						ELSE 0
					END
				)
				FROM team_drive_members m
				WHERE m.team_drive_id = td.id
				  AND (
				      m.target_user_id = $1
				      OR m.target_group_id IN (SELECT group_id FROM group_members WHERE user_id = $1)
				  )
			), 0) AS perm_rank
		FROM team_drives td
		WHERE $2 = TRUE
		   OR EXISTS (
		       SELECT 1 FROM team_drive_members m
		       WHERE m.team_drive_id = td.id
		         AND (
		             m.target_user_id = $1
		             OR m.target_group_id IN (SELECT group_id FROM group_members WHERE user_id = $1)
		         )
		   )
		ORDER BY LOWER(td.name) ASC
	`, p.UserID, isAdmin)
	if err != nil {
		httputil.WriteError(w, http.StatusInternalServerError, "DB_ERROR", "Failed to list Team Drives")
		return
	}
	defer rows.Close()

	type tdItem struct {
		ID                  uuid.UUID    `json:"id"`
		Name                string       `json:"name"`
		Description         string       `json:"description"`
		QuotaBytes          int64        `json:"quota_bytes"`
		UsedBytes           int64        `json:"used_bytes"`
		MemberCount         int          `json:"member_count"`
		EffectivePermission access.Level `json:"effective_permission"`
		CreatedAt           time.Time    `json:"created_at"`
		UpdatedAt           time.Time    `json:"updated_at"`
	}

	list := make([]tdItem, 0)
	for rows.Next() {
		var it tdItem
		var rank int
		if err := rows.Scan(
			&it.ID, &it.Name, &it.Description, &it.QuotaBytes, &it.UsedBytes,
			&it.CreatedAt, &it.UpdatedAt, &it.MemberCount, &rank,
		); err == nil {
			if isAdmin && rank < 4 {
				rank = 4
			}
			it.EffectivePermission = access.FromRank(rank)
			list = append(list, it)
		}
	}

	httputil.WriteJSON(w, http.StatusOK, map[string]any{"team_drives": list})
}

type upsertTeamDriveRequest struct {
	Name        string `json:"name"`
	Description string `json:"description"`
	QuotaBytes  *int64 `json:"quota_bytes"`
}

func (s *Service) HandleCreateTeamDrive(w http.ResponseWriter, r *http.Request) {
	p, _ := middleware.CurrentPrincipal(r.Context())
	if p.Role != "admin" {
		httputil.WriteError(w, http.StatusForbidden, "ADMIN_REQUIRED", "Only administrators can create new Team Drives")
		return
	}

	var req upsertTeamDriveRequest
	if err := httputil.DecodeJSON(w, r, &req, 16*1024); err != nil {
		httputil.WriteError(w, http.StatusBadRequest, "INVALID_JSON", "Invalid Team Drive payload")
		return
	}
	name := strings.TrimSpace(req.Name)
	if len(name) < 2 || len(name) > 80 {
		httputil.WriteError(w, http.StatusBadRequest, "INVALID_NAME", "Team Drive name must be 2–80 characters")
		return
	}

	quota := int64(100 * 1024 * 1024 * 1024) // 100 GiB default
	if req.QuotaBytes != nil && *req.QuotaBytes >= 0 {
		quota = *req.QuotaBytes
	}

	tx, err := s.pool.Begin(r.Context())
	if err != nil {
		httputil.WriteError(w, http.StatusInternalServerError, "DB_ERROR", "Transaction error")
		return
	}
	defer tx.Rollback(r.Context())

	var tdID uuid.UUID
	var createdAt time.Time
	err = tx.QueryRow(r.Context(), `
		INSERT INTO team_drives (name, description, quota_bytes, created_by)
		VALUES ($1, $2, $3, $4)
		RETURNING id, created_at
	`, name, strings.TrimSpace(req.Description), quota, p.UserID).Scan(&tdID, &createdAt)
	if err != nil {
		httputil.WriteError(w, http.StatusConflict, "TEAM_DRIVE_EXISTS", "A Team Drive with that name already exists")
		return
	}

	_, err = tx.Exec(r.Context(), `
		INSERT INTO team_drive_members (team_drive_id, target_type, target_user_id, permission, created_by)
		VALUES ($1, 'user', $2, 'manager', $2)
	`, tdID, p.UserID)
	if err != nil {
		httputil.WriteError(w, http.StatusInternalServerError, "DB_ERROR", "Failed to assign creator membership")
		return
	}

	if err := tx.Commit(r.Context()); err != nil {
		httputil.WriteError(w, http.StatusInternalServerError, "DB_ERROR", "Failed to commit Team Drive")
		return
	}

	s.auditor.Record(r.Context(), audit.Event{
		ActorUserID:   &p.UserID,
		ActorUsername: p.Username,
		IPAddress:     middleware.ClientIP(r.Context()),
		UserAgent:     r.UserAgent(),
		Action:        "team_drive.created",
		TargetType:    "team_drive",
		TargetID:      tdID.String(),
		TargetName:    name,
		Metadata:      map[string]any{"quota_bytes": quota},
	})

	httputil.WriteJSON(w, http.StatusCreated, map[string]any{
		"id":                   tdID,
		"name":                 name,
		"description":          strings.TrimSpace(req.Description),
		"quota_bytes":          quota,
		"used_bytes":           0,
		"member_count":         1,
		"effective_permission": access.LevelManager,
		"created_at":           createdAt,
	})
}

func (s *Service) HandleUpdateTeamDrive(w http.ResponseWriter, r *http.Request) {
	p, _ := middleware.CurrentPrincipal(r.Context())
	isAdmin := p.Role == "admin"
	tdID, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		httputil.WriteError(w, http.StatusBadRequest, "INVALID_ID", "Invalid Team Drive ID")
		return
	}

	perm, err := s.resolver.ResolveTeamDrivePermission(r.Context(), p.UserID, isAdmin, tdID)
	if err != nil || !access.AtLeast(perm, access.LevelManager) {
		httputil.WriteError(w, http.StatusForbidden, "ACCESS_DENIED", "Manager permission required")
		return
	}

	var req upsertTeamDriveRequest
	if err := httputil.DecodeJSON(w, r, &req, 16*1024); err != nil {
		httputil.WriteError(w, http.StatusBadRequest, "INVALID_JSON", "Invalid Team Drive update payload")
		return
	}
	name := strings.TrimSpace(req.Name)
	if len(name) < 2 || len(name) > 80 {
		httputil.WriteError(w, http.StatusBadRequest, "INVALID_NAME", "Team Drive name must be 2–80 characters")
		return
	}
	if req.QuotaBytes != nil && !isAdmin {
		httputil.WriteError(w, http.StatusForbidden, "ADMIN_REQUIRED", "Only administrators can modify Team Drive storage quotas")
		return
	}

	_, err = s.pool.Exec(r.Context(), `
		UPDATE team_drives
		SET name = $2, description = $3, quota_bytes = COALESCE($4, quota_bytes), updated_at = NOW()
		WHERE id = $1
	`, tdID, name, strings.TrimSpace(req.Description), req.QuotaBytes)
	if err != nil {
		httputil.WriteError(w, http.StatusConflict, "UPDATE_FAILED", "Team Drive not found or name conflict")
		return
	}

	httputil.WriteJSON(w, http.StatusOK, map[string]any{"status": "updated"})
}

func (s *Service) HandleDeleteTeamDrive(w http.ResponseWriter, r *http.Request) {
	p, _ := middleware.CurrentPrincipal(r.Context())
	if p.Role != "admin" {
		httputil.WriteError(w, http.StatusForbidden, "ADMIN_REQUIRED", "Only administrators can delete Team Drives")
		return
	}
	tdID, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		httputil.WriteError(w, http.StatusBadRequest, "INVALID_ID", "Invalid Team Drive ID")
		return
	}

	// Purge all top-level nodes inside this Team Drive so blob ref_counts are cleanly decremented!
	rows, err := s.pool.Query(r.Context(), `SELECT id FROM nodes WHERE team_drive_id = $1 AND parent_id IS NULL`, tdID)
	if err == nil {
		var rootNodeIDs []uuid.UUID
		for rows.Next() {
			var nid uuid.UUID
			if err := rows.Scan(&nid); err == nil {
				rootNodeIDs = append(rootNodeIDs, nid)
			}
		}
		rows.Close()
		for _, nid := range rootNodeIDs {
			_ = storage.PurgeNodeSubtree(r.Context(), s.pool, nid)
		}
	}

	var tdName string
	if err := s.pool.QueryRow(r.Context(), `DELETE FROM team_drives WHERE id = $1 RETURNING name`, tdID).Scan(&tdName); err != nil {
		httputil.WriteError(w, http.StatusNotFound, "NOT_FOUND", "Team Drive not found")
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
		Action:        "team_drive.deleted",
		TargetType:    "team_drive",
		TargetID:      tdID.String(),
		TargetName:    tdName,
	})

	httputil.WriteJSON(w, http.StatusOK, map[string]any{"status": "deleted"})
}

func (s *Service) HandleListTeamDriveMembers(w http.ResponseWriter, r *http.Request) {
	p, _ := middleware.CurrentPrincipal(r.Context())
	tdID, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		httputil.WriteError(w, http.StatusBadRequest, "INVALID_ID", "Invalid Team Drive ID")
		return
	}

	perm, err := s.resolver.ResolveTeamDrivePermission(r.Context(), p.UserID, p.Role == "admin", tdID)
	if err != nil {
		if errors.Is(err, access.ErrNotFound) {
			httputil.WriteError(w, http.StatusNotFound, "NOT_FOUND", "Team Drive not found")
			return
		}
		httputil.WriteError(w, http.StatusForbidden, "ACCESS_DENIED", "Access denied")
		return
	}
	_ = perm

	rows, err := s.pool.Query(r.Context(), `
		SELECT
			m.id, m.target_type, m.target_user_id, m.target_group_id, m.permission, m.created_at,
			COALESCE(u.username, ''), COALESCE(u.display_name, ''), COALESCE(g.name, '')
		FROM team_drive_members m
		LEFT JOIN users u ON u.id = m.target_user_id
		LEFT JOIN groups g ON g.id = m.target_group_id
		WHERE m.team_drive_id = $1
		ORDER BY m.target_type ASC, COALESCE(u.display_name, g.name) ASC
	`, tdID)
	if err != nil {
		httputil.WriteError(w, http.StatusInternalServerError, "DB_ERROR", "Failed to list Team Drive members")
		return
	}
	defer rows.Close()

	type memberItem struct {
		ID            uuid.UUID  `json:"id"`
		TargetType    string     `json:"target_type"`
		TargetUserID  *uuid.UUID `json:"target_user_id,omitempty"`
		TargetGroupID *uuid.UUID `json:"target_group_id,omitempty"`
		TargetName    string     `json:"target_name"`
		TargetSubtext string     `json:"target_subtext,omitempty"`
		Permission    string     `json:"permission"`
		CreatedAt     time.Time  `json:"created_at"`
	}

	members := make([]memberItem, 0)
	for rows.Next() {
		var m memberItem
		var uname, dname, gname string
		if err := rows.Scan(
			&m.ID, &m.TargetType, &m.TargetUserID, &m.TargetGroupID,
			&m.Permission, &m.CreatedAt, &uname, &dname, &gname,
		); err == nil {
			if m.TargetType == "user" {
				m.TargetName = dname
				m.TargetSubtext = "@" + uname
			} else {
				m.TargetName = gname
				m.TargetSubtext = "Group"
			}
			members = append(members, m)
		}
	}

	httputil.WriteJSON(w, http.StatusOK, map[string]any{"members": members})
}

type upsertMemberRequest struct {
	TargetType    string     `json:"target_type"` // "user" | "group"
	TargetUserID  *uuid.UUID `json:"target_user_id"`
	TargetGroupID *uuid.UUID `json:"target_group_id"`
	Permission    string     `json:"permission"`
}

func (s *Service) HandleUpsertTeamDriveMember(w http.ResponseWriter, r *http.Request) {
	p, _ := middleware.CurrentPrincipal(r.Context())
	tdID, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		httputil.WriteError(w, http.StatusBadRequest, "INVALID_ID", "Invalid Team Drive ID")
		return
	}

	perm, err := s.resolver.ResolveTeamDrivePermission(r.Context(), p.UserID, p.Role == "admin", tdID)
	if err != nil || !access.AtLeast(perm, access.LevelManager) {
		httputil.WriteError(w, http.StatusForbidden, "ACCESS_DENIED", "Manager permission is required")
		return
	}

	var req upsertMemberRequest
	if err := httputil.DecodeJSON(w, r, &req, 16*1024); err != nil {
		httputil.WriteError(w, http.StatusBadRequest, "INVALID_JSON", "Invalid member payload")
		return
	}
	if !isValidPermission(req.Permission) {
		httputil.WriteError(w, http.StatusBadRequest, "INVALID_PERMISSION", "Permission must be viewer, uploader, editor, or manager")
		return
	}

	var memberID uuid.UUID
	switch req.TargetType {
	case "user":
		if req.TargetUserID == nil {
			httputil.WriteError(w, http.StatusBadRequest, "MISSING_TARGET", "target_user_id is required")
			return
		}
		err = s.pool.QueryRow(r.Context(), `
			INSERT INTO team_drive_members (team_drive_id, target_type, target_user_id, permission, created_by)
			VALUES ($1, 'user', $2, $3, $4)
			ON CONFLICT (team_drive_id, target_user_id) WHERE target_user_id IS NOT NULL
			DO UPDATE SET permission = EXCLUDED.permission
			RETURNING id
		`, tdID, *req.TargetUserID, req.Permission, p.UserID).Scan(&memberID)
	case "group":
		if req.TargetGroupID == nil {
			httputil.WriteError(w, http.StatusBadRequest, "MISSING_TARGET", "target_group_id is required")
			return
		}
		err = s.pool.QueryRow(r.Context(), `
			INSERT INTO team_drive_members (team_drive_id, target_type, target_group_id, permission, created_by)
			VALUES ($1, 'group', $2, $3, $4)
			ON CONFLICT (team_drive_id, target_group_id) WHERE target_group_id IS NOT NULL
			DO UPDATE SET permission = EXCLUDED.permission
			RETURNING id
		`, tdID, *req.TargetGroupID, req.Permission, p.UserID).Scan(&memberID)
	default:
		httputil.WriteError(w, http.StatusBadRequest, "INVALID_TARGET_TYPE", "target_type must be 'user' or 'group'")
		return
	}
	if err != nil {
		httputil.WriteError(w, http.StatusBadRequest, "DB_ERROR", "Target user or group does not exist")
		return
	}

	httputil.WriteJSON(w, http.StatusOK, map[string]any{"id": memberID, "permission": req.Permission})
}

func (s *Service) HandleRemoveTeamDriveMember(w http.ResponseWriter, r *http.Request) {
	p, _ := middleware.CurrentPrincipal(r.Context())
	tdID, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		httputil.WriteError(w, http.StatusBadRequest, "INVALID_ID", "Invalid Team Drive ID")
		return
	}
	memberID, err := uuid.Parse(chi.URLParam(r, "memberID"))
	if err != nil {
		httputil.WriteError(w, http.StatusBadRequest, "INVALID_ID", "Invalid membership ID")
		return
	}

	perm, err := s.resolver.ResolveTeamDrivePermission(r.Context(), p.UserID, p.Role == "admin", tdID)
	if err != nil || !access.AtLeast(perm, access.LevelManager) {
		httputil.WriteError(w, http.StatusForbidden, "ACCESS_DENIED", "Manager permission is required")
		return
	}

	ct, err := s.pool.Exec(r.Context(), `DELETE FROM team_drive_members WHERE id = $1 AND team_drive_id = $2`, memberID, tdID)
	if err != nil || ct.RowsAffected() == 0 {
		httputil.WriteError(w, http.StatusNotFound, "NOT_FOUND", "Membership not found")
		return
	}
	httputil.WriteJSON(w, http.StatusOK, map[string]any{"status": "removed"})
}
