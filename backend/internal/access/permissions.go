package access

import (
	"context"
	"errors"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

type Level string

const (
	LevelNone     Level = "none"
	LevelViewer   Level = "viewer"
	LevelUploader Level = "uploader"
	LevelEditor   Level = "editor"
	LevelManager  Level = "manager"
	LevelOwner    Level = "owner"
)

func Rank(l Level) int {
	switch l {
	case LevelViewer:
		return 1
	case LevelUploader:
		return 2
	case LevelEditor:
		return 3
	case LevelManager:
		return 4
	case LevelOwner:
		return 5
	default:
		return 0
	}
}

func FromRank(r int) Level {
	switch {
	case r >= 5:
		return LevelOwner
	case r == 4:
		return LevelManager
	case r == 3:
		return LevelEditor
	case r == 2:
		return LevelUploader
	case r == 1:
		return LevelViewer
	default:
		return LevelNone
	}
}

func AtLeast(actual, required Level) bool {
	return Rank(actual) >= Rank(required)
}

var (
	ErrNotFound = errors.New("item not found")
	ErrDenied   = errors.New("access denied")
)

type NodeInfo struct {
	ID          uuid.UUID  `json:"id"`
	ParentID    *uuid.UUID `json:"parent_id"`
	OwnerID     *uuid.UUID `json:"owner_id"`
	TeamDriveID *uuid.UUID `json:"team_drive_id"`
	SpaceType   string     `json:"space_type"`
	NodeType    string     `json:"node_type"`
	Name        string     `json:"name"`
	BlobID      *uuid.UUID `json:"blob_id,omitempty"`
	StorageKey  string     `json:"-"`
	SizeBytes   int64      `json:"size_bytes"`
	MimeType    string     `json:"mime_type"`
	SHA256Hex   string     `json:"sha256_hex,omitempty"`
	VersionNum  int        `json:"version_num"`
	IsTrashed   bool       `json:"is_trashed"`
	IsTrashRoot bool       `json:"is_trash_root"`
	TrashedAt   *time.Time `json:"trashed_at,omitempty"`
	CreatedBy   *uuid.UUID `json:"created_by,omitempty"`
	CreatedAt   time.Time  `json:"created_at"`
	UpdatedAt   time.Time  `json:"updated_at"`

	RemovedByAdmin      bool  `json:"removed_by_admin"`
	EffectivePermission Level `json:"effective_permission"`
}

type Breadcrumb struct {
	ID   uuid.UUID `json:"id"`
	Name string    `json:"name"`
}

type Resolver struct {
	pool *pgxpool.Pool
}

func NewResolver(pool *pgxpool.Pool) *Resolver {
	return &Resolver{pool: pool}
}

// ResolveTeamDrivePermission computes a user's permission level on a Team Drive.
func (r *Resolver) ResolveTeamDrivePermission(ctx context.Context, userID uuid.UUID, isAdmin bool, teamDriveID uuid.UUID) (Level, error) {
	var exists bool
	if err := r.pool.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM team_drives WHERE id = $1)`, teamDriveID).Scan(&exists); err != nil {
		return LevelNone, err
	}
	if !exists {
		return LevelNone, ErrNotFound
	}
	if isAdmin {
		return LevelManager, nil
	}

	rows, err := r.pool.Query(ctx, `
		SELECT tdm.permission
		FROM team_drive_members tdm
		WHERE tdm.team_drive_id = $1
		  AND (
		      tdm.target_user_id = $2
		      OR tdm.target_group_id IN (SELECT group_id FROM group_members WHERE user_id = $2)
		  )
	`, teamDriveID, userID)
	if err != nil {
		return LevelNone, err
	}
	defer rows.Close()

	bestRank := 0
	for rows.Next() {
		var perm string
		if err := rows.Scan(&perm); err == nil {
			if rk := Rank(Level(perm)); rk > bestRank {
				bestRank = rk
			}
		}
	}
	if bestRank == 0 {
		return LevelNone, ErrDenied
	}
	return FromRank(bestRank), nil
}

// loadNode reads a node without checking who is asking.
func (r *Resolver) loadNode(ctx context.Context, nodeID uuid.UUID) (*NodeInfo, error) {
	var n NodeInfo
	var storageKey *string
	err := r.pool.QueryRow(ctx, `
		SELECT
			n.id, n.parent_id, n.owner_id, n.team_drive_id,
			n.space_type, n.node_type, n.name, n.blob_id, b.storage_key,
			n.size_bytes, n.mime_type, n.sha256_hex, n.version_num,
			n.is_trashed, n.is_trash_root, n.trashed_at, n.created_by,
			n.created_at, n.updated_at, n.removed_by_admin
		FROM nodes n
		LEFT JOIN blobs b ON b.id = n.blob_id
		WHERE n.id = $1
	`, nodeID).Scan(
		&n.ID, &n.ParentID, &n.OwnerID, &n.TeamDriveID,
		&n.SpaceType, &n.NodeType, &n.Name, &n.BlobID, &storageKey,
		&n.SizeBytes, &n.MimeType, &n.SHA256Hex, &n.VersionNum,
		&n.IsTrashed, &n.IsTrashRoot, &n.TrashedAt, &n.CreatedBy,
		&n.CreatedAt, &n.UpdatedAt, &n.RemovedByAdmin,
	)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, ErrNotFound
		}
		return nil, err
	}
	if storageKey != nil {
		n.StorageKey = *storageKey
	}
	return &n, nil
}

// NodeForReview loads any node with its full path and NO permission check. Only routes behind
// RequireAdmin may call it; ResolveNode deliberately keeps personal files closed to administrators
// so that browsing, search and sharing never expose them by accident.
func (r *Resolver) NodeForReview(ctx context.Context, nodeID uuid.UUID) (*NodeInfo, []Breadcrumb, error) {
	n, err := r.loadNode(ctx, nodeID)
	if err != nil {
		return nil, nil, err
	}
	rows, err := r.pool.Query(ctx, `
		WITH RECURSIVE chain AS (
			SELECT id, parent_id, name, 0 AS depth FROM nodes WHERE id = $1
			UNION ALL
			SELECT p.id, p.parent_id, p.name, c.depth + 1
			FROM nodes p
			JOIN chain c ON c.parent_id = p.id
			WHERE c.depth < 64
		)
		SELECT id, name FROM chain ORDER BY depth DESC
	`, nodeID)
	if err != nil {
		return nil, nil, err
	}
	defer rows.Close()
	crumbs := make([]Breadcrumb, 0, 8)
	for rows.Next() {
		var c Breadcrumb
		if err := rows.Scan(&c.ID, &c.Name); err != nil {
			return nil, nil, err
		}
		crumbs = append(crumbs, c)
	}
	n.EffectivePermission = LevelManager
	return n, crumbs, rows.Err()
}

// ResolveNode fetches a node, computes inherited & direct permissions across its ancestor chain,
// and returns privacy-preserving breadcrumbs (only showing ancestors the user actually has access to).
func (r *Resolver) ResolveNode(ctx context.Context, userID uuid.UUID, isAdmin bool, nodeID uuid.UUID) (*NodeInfo, []Breadcrumb, error) {
	n, err := r.loadNode(ctx, nodeID)
	if err != nil {
		return nil, nil, err
	}

	// Query ancestor chain from root -> target node along with direct/group shares on each ancestor
	rows, err := r.pool.Query(ctx, `
		WITH RECURSIVE chain AS (
			SELECT id, parent_id, owner_id, team_drive_id, name, 0 AS depth
			FROM nodes
			WHERE id = $1
			UNION ALL
			SELECT p.id, p.parent_id, p.owner_id, p.team_drive_id, p.name, c.depth + 1
			FROM nodes p
			JOIN chain c ON c.parent_id = p.id
			WHERE c.depth < 64
		)
		SELECT
			c.id,
			c.name,
			c.depth,
			COALESCE((
				SELECT MAX(
					CASE s.permission
						WHEN 'manager'  THEN 4
						WHEN 'editor'   THEN 3
						WHEN 'uploader' THEN 2
						WHEN 'viewer'   THEN 1
						ELSE 0
					END
				)
				FROM shares s
				WHERE s.node_id = c.id
				  AND (s.expires_at IS NULL OR s.expires_at > NOW())
				  AND (
				      s.target_type = 'everyone'
				      OR s.target_user_id = $2
				      OR s.target_group_id IN (SELECT group_id FROM group_members WHERE user_id = $2)
				  )
			), 0) AS share_rank
		FROM chain c
		ORDER BY c.depth DESC
	`, nodeID, userID)
	if err != nil {
		return nil, nil, err
	}
	defer rows.Close()

	type chainEntry struct {
		id        uuid.UUID
		name      string
		shareRank int
	}
	ancestors := make([]chainEntry, 0, 8)
	for rows.Next() {
		var ce chainEntry
		var depth int
		if err := rows.Scan(&ce.id, &ce.name, &depth, &ce.shareRank); err == nil {
			ancestors = append(ancestors, ce)
		}
	}

	bestRank := 0
	baseAccessOnRoot := false

	if n.SpaceType == "personal" && n.OwnerID != nil && *n.OwnerID == userID {
		bestRank = Rank(LevelOwner)
		baseAccessOnRoot = true
	} else if n.SpaceType == "team_drive" && n.TeamDriveID != nil {
		if tdPerm, err := r.ResolveTeamDrivePermission(ctx, userID, isAdmin, *n.TeamDriveID); err == nil {
			bestRank = Rank(tdPerm)
			baseAccessOnRoot = bestRank > 0
		}
	}

	firstVisibleIdx := -1
	if baseAccessOnRoot {
		firstVisibleIdx = 0
	}

	for i, ce := range ancestors {
		if ce.shareRank > bestRank {
			bestRank = ce.shareRank
		}
		if firstVisibleIdx == -1 && ce.shareRank > 0 {
			firstVisibleIdx = i
		}
	}

	if bestRank == 0 {
		return nil, nil, ErrDenied
	}

	n.EffectivePermission = FromRank(bestRank)

	crumbs := make([]Breadcrumb, 0)
	if firstVisibleIdx >= 0 {
		for _, ce := range ancestors[firstVisibleIdx:] {
			crumbs = append(crumbs, Breadcrumb{ID: ce.id, Name: ce.name})
		}
	}

	return n, crumbs, nil
}

// IsDescendant checks whether candidateParentID is equal to nodeID or inside nodeID's subtree
// (used to prevent moving a folder inside itself).
func (r *Resolver) IsDescendant(ctx context.Context, nodeID, candidateParentID uuid.UUID) (bool, error) {
	if nodeID == candidateParentID {
		return true, nil
	}
	var found bool
	err := r.pool.QueryRow(ctx, `
		WITH RECURSIVE up AS (
			SELECT id, parent_id, 0 AS depth
			FROM nodes
			WHERE id = $2
			UNION ALL
			SELECT p.id, p.parent_id, u.depth + 1
			FROM nodes p
			JOIN up u ON u.parent_id = p.id
			WHERE u.depth < 64
		)
		SELECT EXISTS(SELECT 1 FROM up WHERE id = $1)
	`, nodeID, candidateParentID).Scan(&found)
	return found, err
}
