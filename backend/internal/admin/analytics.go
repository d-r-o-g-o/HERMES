package admin

import (
	"context"
	"errors"
	"net/http"
	"strconv"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"hermes/backend/internal/httputil"
)

type activityTotals struct {
	Uploads       int64 `json:"uploads"`
	UploadBytes   int64 `json:"upload_bytes"`
	Folders       int64 `json:"folders"`
	Downloads     int64 `json:"downloads"`
	Deletions     int64 `json:"deletions"`
	Shares        int64 `json:"shares"`
	SignIns       int64 `json:"sign_ins"`
	FailedSignIns int64 `json:"failed_sign_ins"`
}

type activityDay struct {
	Day         string `json:"day"`
	Uploads     int64  `json:"uploads"`
	UploadBytes int64  `json:"upload_bytes"`
	Folders     int64  `json:"folders"`
	Downloads   int64  `json:"downloads"`
	Deletions   int64  `json:"deletions"`
}

type fileTypeRow struct {
	Ext      string `json:"ext"`
	MimeType string `json:"mime_type"`
	Files    int64  `json:"files"`
	Bytes    int64  `json:"bytes"`
}

// userEvents yields one row (at, kind, bytes) per thing the user did. Uploads, downloads and
// deletions come from the audit log, so they still count after the item is gone. Folders come from
// the folders themselves plus audited ones since deleted, because folders made while uploading a
// directory were not always audited.
const userEvents = `
	SELECT created_at AS at,
	       CASE
	           WHEN action IN ('file.uploaded', 'file.uploaded_direct') THEN 'upload'
	           WHEN action IN ('file.downloaded', 'folder.downloaded_zip') THEN 'download'
	           WHEN action IN ('node.trashed', 'node.purged') THEN 'delete'
	           WHEN action IN ('share.granted', 'share_link.created') THEN 'share'
	           WHEN action = 'auth.login_success' THEN 'login'
	           WHEN action = 'auth.login_failed' THEN 'login_failed'
	       END AS kind,
	       CASE WHEN action IN ('file.uploaded', 'file.uploaded_direct')
	            THEN COALESCE((metadata_json->>'size_bytes')::numeric, 0)::bigint ELSE 0 END AS bytes
	FROM audit_logs
	WHERE actor_user_id = $1
	  AND action IN ('file.uploaded', 'file.uploaded_direct', 'file.downloaded', 'folder.downloaded_zip',
	                 'node.trashed', 'node.purged', 'share.granted', 'share_link.created',
	                 'auth.login_success', 'auth.login_failed')
	UNION ALL
	SELECT created_at, 'folder', 0 FROM nodes WHERE created_by = $1 AND node_type = 'folder'
	UNION ALL
	SELECT a.created_at, 'folder', 0
	FROM audit_logs a
	WHERE a.actor_user_id = $1 AND a.action = 'folder.created'
	  AND NOT EXISTS (SELECT 1 FROM nodes n WHERE n.id::text = a.target_id)
`

// HandleUserAnalytics reports what one account holds and has done. `days` sets the period and
// `tz_offset` (minutes east of UTC) decides where each calendar day starts.
func (s *Service) HandleUserAnalytics(w http.ResponseWriter, r *http.Request) {
	id, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		httputil.WriteError(w, http.StatusBadRequest, "INVALID_ID", "Invalid user ID")
		return
	}
	days := 30
	if raw := r.URL.Query().Get("days"); raw != "" {
		days, err = strconv.Atoi(raw)
		if err != nil || days < 1 || days > 366 {
			httputil.WriteError(w, http.StatusBadRequest, "INVALID_RANGE", "days must be between 1 and 366")
			return
		}
	}
	offset := 0
	if raw := r.URL.Query().Get("tz_offset"); raw != "" {
		offset, err = strconv.Atoi(raw)
		if err != nil || offset < -14*60 || offset > 14*60 {
			httputil.WriteError(w, http.StatusBadRequest, "INVALID_TIMEZONE", "tz_offset must be minutes east of UTC")
			return
		}
	}

	out, err := s.userAnalytics(r.Context(), id, days, time.FixedZone("local", offset*60), offset)
	if errors.Is(err, pgx.ErrNoRows) {
		httputil.WriteError(w, http.StatusNotFound, "NOT_FOUND", "User not found")
		return
	}
	if err != nil {
		httputil.WriteError(w, http.StatusInternalServerError, "DB_ERROR", "Failed to load user analytics")
		return
	}
	httputil.WriteJSON(w, http.StatusOK, out)
}

func (s *Service) userAnalytics(ctx context.Context, id uuid.UUID, days int, zone *time.Location, offsetMin int) (map[string]any, error) {
	var account struct {
		CreatedAt       time.Time  `json:"created_at"`
		LastLoginAt     *time.Time `json:"last_login_at"`
		LastLoginIP     *string    `json:"last_login_ip"`
		FirstActivityAt *time.Time `json:"first_activity_at"`
		LastActivityAt  *time.Time `json:"last_activity_at"`
		ActiveSessions  int        `json:"active_sessions"`
		ActiveTokens    int        `json:"active_tokens"`
		Groups          []string   `json:"groups"`
	}
	err := s.pool.QueryRow(ctx, `
		SELECT
			u.created_at, u.last_login_at, u.last_login_ip,
			(SELECT MIN(created_at) FROM audit_logs WHERE actor_user_id = u.id),
			(SELECT MAX(created_at) FROM audit_logs WHERE actor_user_id = u.id),
			(SELECT COUNT(*)::int FROM user_sessions WHERE user_id = u.id AND expires_at > NOW()),
			(SELECT COUNT(*)::int FROM personal_access_tokens
			 WHERE user_id = u.id AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at > NOW())),
			ARRAY(SELECT g.name FROM group_members gm JOIN groups g ON g.id = gm.group_id
			      WHERE gm.user_id = u.id ORDER BY g.name)
		FROM users u
		WHERE u.id = $1
	`, id).Scan(
		&account.CreatedAt, &account.LastLoginAt, &account.LastLoginIP,
		&account.FirstActivityAt, &account.LastActivityAt,
		&account.ActiveSessions, &account.ActiveTokens, &account.Groups,
	)
	if err != nil {
		return nil, err
	}

	var content struct {
		Files          int64 `json:"files"`
		Folders        int64 `json:"folders"`
		FileBytes      int64 `json:"file_bytes"`
		TrashedFiles   int64 `json:"trashed_files"`
		TeamDriveFiles int64 `json:"team_drive_files"`
		SharedItems    int64 `json:"shared_items"`
		ActiveLinks    int64 `json:"active_links"`
		ReportsAgainst int64 `json:"reports_against"`
		ReportsFiled   int64 `json:"reports_filed"`
	}
	err = s.pool.QueryRow(ctx, `
		SELECT
			COUNT(*) FILTER (WHERE owner_id = $1 AND node_type = 'file' AND NOT is_trashed),
			COUNT(*) FILTER (WHERE owner_id = $1 AND node_type = 'folder' AND NOT is_trashed),
			COALESCE(SUM(size_bytes) FILTER (WHERE owner_id = $1 AND node_type = 'file' AND NOT is_trashed), 0)::bigint,
			COUNT(*) FILTER (WHERE owner_id = $1 AND node_type = 'file' AND is_trashed),
			COUNT(*) FILTER (WHERE team_drive_id IS NOT NULL AND node_type = 'file' AND NOT is_trashed),
			COUNT(*) FILTER (WHERE owner_id = $1 AND NOT is_trashed AND EXISTS (SELECT 1 FROM shares sh WHERE sh.node_id = nodes.id)),
			(SELECT COUNT(*) FROM share_links sl WHERE sl.created_by = $1 AND sl.is_active AND (sl.expires_at IS NULL OR sl.expires_at > NOW())),
			(SELECT COUNT(*) FROM reports WHERE owner_user_id = $1),
			(SELECT COUNT(*) FROM reports WHERE reporter_user_id = $1)
		FROM nodes
		WHERE owner_id = $1 OR created_by = $1
	`, id).Scan(
		&content.Files, &content.Folders, &content.FileBytes, &content.TrashedFiles, &content.TeamDriveFiles,
		&content.SharedItems, &content.ActiveLinks, &content.ReportsAgainst, &content.ReportsFiled,
	)
	if err != nil {
		return nil, err
	}

	types := make([]fileTypeRow, 0)
	rows, err := s.pool.Query(ctx, `
		SELECT COALESCE(LOWER(SUBSTRING(name FROM '\.([^.]+)$')), ''), mime_type, COUNT(*), COALESCE(SUM(size_bytes), 0)::bigint
		FROM nodes
		WHERE owner_id = $1 AND node_type = 'file' AND NOT is_trashed
		GROUP BY 1, 2
	`, id)
	if err != nil {
		return nil, err
	}
	types, err = pgx.AppendRows(types, rows, pgx.RowToStructByPos[fileTypeRow])
	if err != nil {
		return nil, err
	}

	now := time.Now().In(zone)
	start := time.Date(now.Year(), now.Month(), now.Day(), 0, 0, 0, 0, zone).AddDate(0, 0, -(days - 1))
	totals := func(since *time.Time) (activityTotals, error) {
		var t activityTotals
		err := s.pool.QueryRow(ctx, `
			SELECT
				COUNT(*) FILTER (WHERE kind = 'upload'),
				COALESCE(SUM(bytes), 0)::bigint,
				COUNT(*) FILTER (WHERE kind = 'folder'),
				COUNT(*) FILTER (WHERE kind = 'download'),
				COUNT(*) FILTER (WHERE kind = 'delete'),
				COUNT(*) FILTER (WHERE kind = 'share'),
				COUNT(*) FILTER (WHERE kind = 'login'),
				COUNT(*) FILTER (WHERE kind = 'login_failed')
			FROM (`+userEvents+`) ev
			WHERE $2::timestamptz IS NULL OR at >= $2
		`, id, since).Scan(
			&t.Uploads, &t.UploadBytes, &t.Folders, &t.Downloads, &t.Deletions, &t.Shares, &t.SignIns, &t.FailedSignIns,
		)
		return t, err
	}
	allTime, err := totals(nil)
	if err != nil {
		return nil, err
	}
	period, err := totals(&start)
	if err != nil {
		return nil, err
	}

	rows, err = s.pool.Query(ctx, `
		WITH ev AS (
			SELECT ((at + make_interval(mins => $3)) AT TIME ZONE 'UTC')::date AS day, kind, bytes
			FROM (`+userEvents+`) e
			WHERE at >= $2
		)
		SELECT to_char(d.day, 'YYYY-MM-DD'),
		       COUNT(*) FILTER (WHERE kind = 'upload'),
		       COALESCE(SUM(bytes), 0)::bigint,
		       COUNT(*) FILTER (WHERE kind = 'folder'),
		       COUNT(*) FILTER (WHERE kind = 'download'),
		       COUNT(*) FILTER (WHERE kind = 'delete')
		FROM (SELECT $4::date + g AS day FROM generate_series(0, $5::int - 1) g) d
		LEFT JOIN ev ON ev.day = d.day
		GROUP BY d.day
		ORDER BY d.day
	`, id, start, offsetMin, start.Format("2006-01-02"), days)
	if err != nil {
		return nil, err
	}
	timeline, err := pgx.AppendRows(make([]activityDay, 0, days), rows, pgx.RowToStructByPos[activityDay])
	if err != nil {
		return nil, err
	}

	return map[string]any{
		"days":       days,
		"account":    account,
		"content":    content,
		"file_types": types,
		"all_time":   allTime,
		"period":     period,
		"timeline":   timeline,
	}, nil
}
