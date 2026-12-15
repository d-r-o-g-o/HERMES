// Package reports lets users flag sensitive or harmful items for administrators to review.
package reports

import (
	"errors"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"

	"hermes/backend/internal/access"
	"hermes/backend/internal/audit"
	"hermes/backend/internal/httputil"
	"hermes/backend/internal/middleware"
)

const maxText = 2000

type Service struct {
	pool     *pgxpool.Pool
	resolver *access.Resolver
	auditor  *audit.Logger
}

func NewService(pool *pgxpool.Pool, resolver *access.Resolver, auditor *audit.Logger) *Service {
	return &Service{pool: pool, resolver: resolver, auditor: auditor}
}

// AdminRoutes must stay behind RequireAdmin: reports name the person who filed them.
func (s *Service) AdminRoutes() chi.Router {
	r := chi.NewRouter()
	r.Use(middleware.RequireAdmin)
	r.Get("/", s.HandleList)
	r.Patch("/{id}", s.HandleClose)
	return r
}

func (s *Service) record(r *http.Request, p *middleware.Principal, action, targetID, targetName string, meta map[string]any) {
	s.auditor.Record(r.Context(), audit.Event{
		ActorUserID:   &p.UserID,
		ActorUsername: p.Username,
		IPAddress:     middleware.ClientIP(r.Context()),
		UserAgent:     r.UserAgent(),
		Action:        action,
		TargetType:    "report",
		TargetID:      targetID,
		TargetName:    targetName,
		Metadata:      meta,
	})
}

type createRequest struct {
	NodeID  uuid.UUID `json:"node_id"`
	Reason  string    `json:"reason"`
	Details string    `json:"details"`
}

// HandleCreate files a report about an item the caller can see.
func (s *Service) HandleCreate(w http.ResponseWriter, r *http.Request) {
	p, _ := middleware.CurrentPrincipal(r.Context())
	var req createRequest
	if err := httputil.DecodeJSON(w, r, &req, 32*1024); err != nil {
		httputil.WriteError(w, http.StatusBadRequest, "INVALID_JSON", "Invalid report")
		return
	}
	req.Details = strings.TrimSpace(req.Details)
	switch req.Reason {
	case "sensitive", "malicious", "inappropriate":
	case "other":
		if req.Details == "" {
			httputil.WriteError(w, http.StatusBadRequest, "DETAILS_REQUIRED", "Describe the problem when choosing Other")
			return
		}
	default:
		httputil.WriteError(w, http.StatusBadRequest, "INVALID_REASON", "Choose a reason for the report")
		return
	}
	if len([]rune(req.Details)) > maxText {
		httputil.WriteError(w, http.StatusBadRequest, "DETAILS_TOO_LONG", "Details are limited to 2000 characters")
		return
	}

	// One answer for "missing" and "not yours", so reporting cannot be used to probe for items.
	node, _, err := s.resolver.ResolveNode(r.Context(), p.UserID, p.Role == "admin", req.NodeID)
	if err != nil || node.IsTrashed {
		httputil.WriteError(w, http.StatusNotFound, "NOT_FOUND", "Item not found")
		return
	}
	if node.OwnerID != nil && *node.OwnerID == p.UserID {
		httputil.WriteError(w, http.StatusBadRequest, "OWN_ITEM", "This is your own item. Delete it instead of reporting it.")
		return
	}

	var id uuid.UUID
	err = s.pool.QueryRow(r.Context(), `
		INSERT INTO reports (
			node_id, node_name, node_type, size_bytes, sha256_hex,
			owner_user_id, owner_name, team_drive_name,
			reporter_user_id, reporter_username, reason, details
		)
		SELECT n.id, n.name, n.node_type, n.size_bytes, n.sha256_hex,
		       COALESCE(n.owner_id, n.created_by), COALESCE(u.username, ''), COALESCE(td.name, ''),
		       $2, $3, $4, $5
		FROM nodes n
		LEFT JOIN users u ON u.id = COALESCE(n.owner_id, n.created_by)
		LEFT JOIN team_drives td ON td.id = n.team_drive_id
		WHERE n.id = $1
		RETURNING id
	`, node.ID, p.UserID, p.Username, req.Reason, req.Details).Scan(&id)
	var pgErr *pgconn.PgError
	if errors.As(err, &pgErr) && pgErr.Code == "23505" {
		httputil.WriteError(w, http.StatusConflict, "ALREADY_REPORTED", "You already reported this item. An administrator has yet to review it.")
		return
	}
	if err != nil {
		httputil.WriteError(w, http.StatusInternalServerError, "DB_ERROR", "Failed to save the report")
		return
	}

	s.record(r, p, "report.created", id.String(), node.Name, map[string]any{"reason": req.Reason, "node_id": node.ID.String()})
	httputil.WriteJSON(w, http.StatusCreated, map[string]any{"id": id, "status": "open"})
}

type reportItem struct {
	ID             uuid.UUID  `json:"id"`
	NodeID         *uuid.UUID `json:"node_id"`
	NodeName       string     `json:"node_name"`
	NodeType       string     `json:"node_type"`
	MimeType       string     `json:"mime_type"`
	SizeBytes      int64      `json:"size_bytes"`
	SHA256Hex      string     `json:"sha256_hex"`
	OwnerUserID    *uuid.UUID `json:"owner_user_id"`
	OwnerName      string     `json:"owner_name"`
	TeamDriveName  string     `json:"team_drive_name"`
	Reporter       string     `json:"reporter_username"`
	Reason         string     `json:"reason"`
	Details        string     `json:"details"`
	Status         string     `json:"status"`
	ResolvedByName string     `json:"resolved_by_name"`
	ResolutionNote string     `json:"resolution_note"`
	ResolvedAt     *time.Time `json:"resolved_at"`
	CreatedAt      time.Time  `json:"created_at"`
	// ItemState is where the item is now: active, trashed or deleted.
	ItemState string `json:"item_state"`
}

func (s *Service) HandleList(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	status := q.Get("status")
	if status != "" && status != "open" && status != "closed" {
		httputil.WriteError(w, http.StatusBadRequest, "INVALID_STATUS", "status must be open or closed")
		return
	}
	limit, _ := strconv.Atoi(q.Get("limit"))
	if limit <= 0 || limit > 200 {
		limit = 50
	}
	offset, _ := strconv.Atoi(q.Get("offset"))
	if offset < 0 {
		offset = 0
	}

	var open int
	if err := s.pool.QueryRow(r.Context(), `SELECT COUNT(*)::int FROM reports WHERE status = 'open'`).Scan(&open); err != nil {
		httputil.WriteError(w, http.StatusInternalServerError, "DB_ERROR", "Failed to count reports")
		return
	}
	rows, err := s.pool.Query(r.Context(), `
		SELECT
			rp.id, rp.node_id, rp.node_name, rp.node_type, COALESCE(n.mime_type, ''), rp.size_bytes, rp.sha256_hex,
			rp.owner_user_id, rp.owner_name, rp.team_drive_name, rp.reporter_username,
			rp.reason, rp.details, rp.status, rp.resolved_by_name, rp.resolution_note,
			rp.resolved_at, rp.created_at,
			CASE WHEN n.id IS NULL THEN 'deleted' WHEN n.is_trashed THEN 'trashed' ELSE 'active' END
		FROM reports rp
		LEFT JOIN nodes n ON n.id = rp.node_id
		WHERE $1 = '' OR (rp.status = 'open') = ($1 = 'open')
		ORDER BY (rp.status = 'open') DESC, rp.created_at DESC, rp.id
		LIMIT $2 OFFSET $3
	`, status, limit+1, offset)
	if err != nil {
		httputil.WriteError(w, http.StatusInternalServerError, "DB_ERROR", "Failed to list reports")
		return
	}
	defer rows.Close()

	items := make([]reportItem, 0, limit)
	for rows.Next() {
		var it reportItem
		if err := rows.Scan(
			&it.ID, &it.NodeID, &it.NodeName, &it.NodeType, &it.MimeType, &it.SizeBytes, &it.SHA256Hex,
			&it.OwnerUserID, &it.OwnerName, &it.TeamDriveName, &it.Reporter,
			&it.Reason, &it.Details, &it.Status, &it.ResolvedByName, &it.ResolutionNote,
			&it.ResolvedAt, &it.CreatedAt, &it.ItemState,
		); err != nil {
			httputil.WriteError(w, http.StatusInternalServerError, "DB_ERROR", "Failed to read reports")
			return
		}
		items = append(items, it)
	}
	if rows.Err() != nil {
		httputil.WriteError(w, http.StatusInternalServerError, "DB_ERROR", "Failed to read reports")
		return
	}
	hasMore := len(items) > limit
	if hasMore {
		items = items[:limit]
	}
	httputil.WriteJSON(w, http.StatusOK, map[string]any{"reports": items, "open_count": open, "has_more": hasMore})
}

type closeRequest struct {
	Status string `json:"status"`
	Note   string `json:"note"`
}

// HandleClose ends a report without touching the item. Removing the item closes its reports too.
func (s *Service) HandleClose(w http.ResponseWriter, r *http.Request) {
	p, _ := middleware.CurrentPrincipal(r.Context())
	id, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		httputil.WriteError(w, http.StatusBadRequest, "INVALID_ID", "Invalid report ID")
		return
	}
	var req closeRequest
	if err := httputil.DecodeJSON(w, r, &req, 32*1024); err != nil {
		httputil.WriteError(w, http.StatusBadRequest, "INVALID_JSON", "Invalid request")
		return
	}
	req.Note = strings.TrimSpace(req.Note)
	if req.Status != "dismissed" && req.Status != "resolved" {
		httputil.WriteError(w, http.StatusBadRequest, "INVALID_STATUS", "status must be dismissed or resolved")
		return
	}
	if len([]rune(req.Note)) > maxText {
		httputil.WriteError(w, http.StatusBadRequest, "NOTE_TOO_LONG", "Notes are limited to 2000 characters")
		return
	}

	var name string
	err = s.pool.QueryRow(r.Context(), `
		UPDATE reports
		SET status = $2, resolved_by = $3, resolved_by_name = $4, resolution_note = $5, resolved_at = NOW()
		WHERE id = $1 AND status = 'open'
		RETURNING node_name
	`, id, req.Status, p.UserID, p.Username, req.Note).Scan(&name)
	if errors.Is(err, pgx.ErrNoRows) {
		httputil.WriteError(w, http.StatusConflict, "NOT_OPEN", "This report is already closed or no longer exists")
		return
	}
	if err != nil {
		httputil.WriteError(w, http.StatusInternalServerError, "DB_ERROR", "Failed to update the report")
		return
	}
	s.record(r, p, "admin.report_"+req.Status, id.String(), name, map[string]any{"note": req.Note})
	httputil.WriteJSON(w, http.StatusOK, map[string]any{"status": req.Status})
}
