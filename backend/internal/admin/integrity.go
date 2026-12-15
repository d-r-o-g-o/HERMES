package admin

import (
	"encoding/json"
	"net/http"
	"time"

	"github.com/google/uuid"

	"hermes/backend/internal/audit"
	"hermes/backend/internal/httputil"
	"hermes/backend/internal/middleware"
)

// HandleIntegrity reports how the background check of stored files is going and what it found.
func (s *Service) HandleIntegrity(w http.ResponseWriter, r *http.Request) {
	var (
		total, pending int
		lastCheckedAt  *time.Time
	)
	err := s.pool.QueryRow(r.Context(), `
		SELECT COUNT(*), COUNT(*) FILTER (WHERE check_due_at <= NOW()), MAX(checked_at)
		FROM blobs WHERE ref_count > 0
	`).Scan(&total, &pending, &lastCheckedAt)
	if err != nil {
		httputil.WriteError(w, http.StatusInternalServerError, "DB_ERROR", "Failed to load file health")
		return
	}

	type damagedItem struct {
		ID        uuid.UUID       `json:"id"`
		Problem   string          `json:"problem"`
		DamagedAt time.Time       `json:"damaged_at"`
		SizeBytes int64           `json:"size_bytes"`
		UsedBy    json.RawMessage `json:"used_by"`
	}
	rows, err := s.pool.Query(r.Context(), `
		SELECT b.id, b.damage, b.damaged_at, b.size_bytes, COALESCE((
			SELECT jsonb_agg(jsonb_build_object(
				'node_id', f.id, 'name', f.name, 'version', f.version, 'is_current', f.is_current,
				'is_trashed', f.is_trashed, 'owner_name', COALESCE(u.display_name, t.name, '')
			) ORDER BY f.name, f.version)
			FROM (
				SELECT id, name, version_num AS version, TRUE AS is_current, is_trashed, owner_id, team_drive_id
				FROM nodes WHERE blob_id = b.id
				UNION ALL
				SELECT n.id, n.name, v.version_num, FALSE, n.is_trashed, n.owner_id, n.team_drive_id
				FROM node_versions v JOIN nodes n ON n.id = v.node_id WHERE v.blob_id = b.id
			) f
			LEFT JOIN users u ON u.id = f.owner_id
			LEFT JOIN team_drives t ON t.id = f.team_drive_id
		), '[]'::jsonb)
		FROM blobs b
		WHERE b.damage <> '' AND b.ref_count > 0
		ORDER BY b.damaged_at DESC
		LIMIT 200
	`)
	if err != nil {
		httputil.WriteError(w, http.StatusInternalServerError, "DB_ERROR", "Failed to load damaged files")
		return
	}
	defer rows.Close()
	damaged := make([]damagedItem, 0)
	for rows.Next() {
		var d damagedItem
		if err := rows.Scan(&d.ID, &d.Problem, &d.DamagedAt, &d.SizeBytes, &d.UsedBy); err != nil {
			httputil.WriteError(w, http.StatusInternalServerError, "DB_ERROR", "Failed to load damaged files")
			return
		}
		damaged = append(damaged, d)
	}

	httputil.WriteJSON(w, http.StatusOK, map[string]any{
		"total":           total,
		"pending":         pending,
		"last_checked_at": lastCheckedAt,
		"damaged":         damaged,
	})
}

func (s *Service) HandleCheckIntegrity(w http.ResponseWriter, r *http.Request) {
	actor, _ := middleware.CurrentPrincipal(r.Context())
	if err := s.integrity.CheckAll(r.Context()); err != nil {
		httputil.WriteError(w, http.StatusInternalServerError, "DB_ERROR", "Failed to start the file check")
		return
	}
	s.auditor.Record(r.Context(), audit.Event{
		ActorUserID:   &actor.UserID,
		ActorUsername: actor.Username,
		IPAddress:     middleware.ClientIP(r.Context()),
		UserAgent:     r.UserAgent(),
		Action:        "admin.file_check_started",
		TargetType:    "storage",
	})
	httputil.WriteJSON(w, http.StatusAccepted, map[string]any{"status": "started"})
}
