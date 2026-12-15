package storage

import (
	"context"
	"log/slog"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"hermes/backend/internal/config"
	"hermes/backend/internal/db"
)

type GCStats struct {
	ExpiredUploadsCleaned int   `json:"expired_uploads_cleaned"`
	ExpiredTrashPurged    int   `json:"expired_trash_purged"`
	FilesPruned           int   `json:"files_pruned"`
	OrphanBlobsDeleted    int   `json:"orphan_blobs_deleted"`
	BytesReclaimed        int64 `json:"bytes_reclaimed"`
}

type GarbageCollector struct {
	pool   *pgxpool.Pool
	engine *Engine
	cfg    *config.Config
}

func NewGarbageCollector(pool *pgxpool.Pool, engine *Engine, cfg *config.Config) *GarbageCollector {
	return &GarbageCollector{
		pool:   pool,
		engine: engine,
		cfg:    cfg,
	}
}

func (gc *GarbageCollector) StartBackgroundLoop(ctx context.Context, interval time.Duration) {
	if interval <= 0 {
		interval = 15 * time.Minute
	}
	ticker := time.NewTicker(interval)
	go func() {
		defer ticker.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
				stats, err := gc.RunOnce(ctx)
				if err != nil {
					slog.Warn("background storage GC encountered error", "err", err)
				} else if stats.ExpiredUploadsCleaned > 0 || stats.ExpiredTrashPurged > 0 || stats.FilesPruned > 0 || stats.OrphanBlobsDeleted > 0 {
					slog.Info("background storage GC completed",
						"expired_uploads", stats.ExpiredUploadsCleaned,
						"purged_trash", stats.ExpiredTrashPurged,
						"files_pruned", stats.FilesPruned,
						"deleted_blobs", stats.OrphanBlobsDeleted,
						"bytes_reclaimed", stats.BytesReclaimed,
					)
				}
			}
		}
	}()
}

func (gc *GarbageCollector) RunOnce(ctx context.Context) (GCStats, error) {
	var stats GCStats

	// 1. Clean expired upload sessions & their staging files
	rows, err := gc.pool.Query(ctx, `
		UPDATE upload_sessions
		SET status = 'expired', updated_at = NOW()
		WHERE status = 'uploading' AND expires_at < NOW()
		RETURNING staging_key
	`)
	if err == nil {
		var keys []string
		for rows.Next() {
			var k string
			if err := rows.Scan(&k); err == nil {
				keys = append(keys, k)
			}
		}
		rows.Close()
		for _, k := range keys {
			gc.engine.DeleteStaging(k)
			stats.ExpiredUploadsCleaned++
		}
	}

	// 2. Auto-purge trashed roots older than configured retention days
	rt, settingsErr := db.LoadRuntimeSettings(ctx, gc.pool, gc.cfg)
	retentionDays := rt.TrashRetentionDays
	if retentionDays <= 0 {
		retentionDays = 30
	}

	trashRows, err := gc.pool.Query(ctx, `
		SELECT id
		FROM nodes
		WHERE is_trashed = TRUE
		  AND is_trash_root = TRUE
		  AND trashed_at < NOW() - ($1::int * INTERVAL '1 day')
		LIMIT 100
	`, retentionDays)
	if err == nil {
		var trashIDs []uuid.UUID
		for trashRows.Next() {
			var id uuid.UUID
			if err := trashRows.Scan(&id); err == nil {
				trashIDs = append(trashIDs, id)
			}
		}
		trashRows.Close()

		for _, tid := range trashIDs {
			if err := PurgeNodeSubtree(ctx, gc.pool, tid); err == nil {
				stats.ExpiredTrashPurged++
			}
		}
	}

	// 3. Drop old versions over the limit, which may have been lowered since they were made.
	// Never on fallback settings: they could be stricter than what the administrator chose.
	if settingsErr == nil {
		stats.FilesPruned = gc.pruneVersions(ctx, rt.MaxFileVersions)
	}

	// 4. Delete unreferenced physical blobs (ref_count <= 0)
	deletedCount, reclaimedBytes, err := gc.ReapUnreferencedBlobs(ctx)
	stats.OrphanBlobsDeleted = deletedCount
	stats.BytesReclaimed = reclaimedBytes

	return stats, err
}

func (gc *GarbageCollector) pruneVersions(ctx context.Context, keep int) int {
	rows, err := gc.pool.Query(ctx, `
		SELECT node_id FROM node_versions GROUP BY node_id HAVING COUNT(*) > $1 LIMIT 500
	`, keep)
	if err != nil {
		return 0
	}
	nodeIDs, err := pgx.CollectRows(rows, pgx.RowTo[uuid.UUID])
	if err != nil {
		return 0
	}

	pruned := 0
	for _, id := range nodeIDs {
		err := pgx.BeginFunc(ctx, gc.pool, func(tx pgx.Tx) error {
			if err := LockReferences(ctx, tx); err != nil {
				return err
			}
			var space Space
			err := tx.QueryRow(ctx, `
				SELECT space_type, owner_id, team_drive_id FROM nodes WHERE id = $1 FOR UPDATE
			`, id).Scan(&space.Type, &space.OwnerID, &space.TeamDriveID)
			if err != nil {
				return err
			}
			freed, err := PruneVersionsTx(ctx, tx, id, keep)
			if err != nil {
				return err
			}
			return AddUsageTx(ctx, tx, space, -freed)
		})
		if err != nil {
			slog.Warn("could not prune old versions", "node", id, "err", err)
			continue
		}
		pruned++
	}
	return pruned
}

func (gc *GarbageCollector) ReapUnreferencedBlobs(ctx context.Context) (int, int64, error) {
	rows, err := gc.pool.Query(ctx, `
		DELETE FROM blobs
		WHERE id IN (
			SELECT b.id
			FROM blobs b
			WHERE b.ref_count <= 0
			  AND NOT EXISTS (SELECT 1 FROM nodes n WHERE n.blob_id = b.id)
			  AND NOT EXISTS (SELECT 1 FROM node_versions nv WHERE nv.blob_id = b.id)
			LIMIT 200
		)
		RETURNING storage_key, size_bytes
	`)
	if err != nil {
		return 0, 0, err
	}
	defer rows.Close()

	type deadBlob struct {
		key  string
		size int64
	}
	var dead []deadBlob
	for rows.Next() {
		var d deadBlob
		if err := rows.Scan(&d.key, &d.size); err == nil {
			dead = append(dead, d)
		}
	}
	rows.Close()

	var totalBytes int64
	for _, d := range dead {
		_ = gc.engine.DeleteBlob(d.key)
		totalBytes += d.size
	}
	return len(dead), totalBytes, nil
}

// PurgeNodeSubtree permanently deletes a node and all of its descendants inside a single
// database transaction, reclaiming quota and decrementing blob reference counts accurately.
func PurgeNodeSubtree(ctx context.Context, pool *pgxpool.Pool, rootNodeID uuid.UUID) error {
	tx, err := pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)

	if err := PurgeNodeSubtreeTx(ctx, tx, rootNodeID); err != nil {
		return err
	}
	return tx.Commit(ctx)
}

func PurgeNodeSubtreeTx(ctx context.Context, tx pgx.Tx, rootNodeID uuid.UUID) error {
	if err := LockReferences(ctx, tx); err != nil {
		return err
	}
	var (
		spaceType   string
		ownerID     *uuid.UUID
		teamDriveID *uuid.UUID
	)
	err := tx.QueryRow(ctx, `
		SELECT space_type, owner_id, team_drive_id
		FROM nodes
		WHERE id = $1
		FOR UPDATE
	`, rootNodeID).Scan(&spaceType, &ownerID, &teamDriveID)
	if err != nil {
		return err
	}

	// Lock every item first, so no upload or version clean-up can change the subtree between
	// counting what it uses and deleting it.
	if _, err := tx.Exec(ctx, `
		SELECT id FROM nodes
		WHERE id IN (
			WITH RECURSIVE sub AS (
				SELECT id FROM nodes WHERE id = $1
				UNION ALL
				SELECT c.id FROM nodes c JOIN sub s ON c.parent_id = s.id
			)
			SELECT id FROM sub
		)
		ORDER BY id
		FOR UPDATE
	`, rootNodeID); err != nil {
		return err
	}

	// Add up the bytes counted towards quota and collect all blob reference counts,
	// across BOTH current files and historical node_versions.
	var usedBytes int64
	err = tx.QueryRow(ctx, `
		WITH RECURSIVE sub AS (
			SELECT id, node_type, size_bytes
			FROM nodes
			WHERE id = $1
			UNION ALL
			SELECT c.id, c.node_type, c.size_bytes
			FROM nodes c
			JOIN sub s ON c.parent_id = s.id
		)
		SELECT (
			COALESCE((SELECT SUM(size_bytes) FROM sub WHERE node_type = 'file'), 0)
			+ COALESCE((SELECT SUM(v.size_bytes) FROM node_versions v JOIN sub s ON s.id = v.node_id), 0)
		)::bigint
	`, rootNodeID).Scan(&usedBytes)
	if err != nil {
		return err
	}

	refRows, err := tx.Query(ctx, `
		WITH RECURSIVE sub AS (
			SELECT id, blob_id
			FROM nodes
			WHERE id = $1
			UNION ALL
			SELECT c.id, c.blob_id
			FROM nodes c
			JOIN sub s ON c.parent_id = s.id
		),
		all_refs AS (
			SELECT blob_id FROM sub WHERE blob_id IS NOT NULL
			UNION ALL
			SELECT nv.blob_id
			FROM node_versions nv
			JOIN sub s ON nv.node_id = s.id
		)
		SELECT blob_id, COUNT(*)::int
		FROM all_refs
		GROUP BY blob_id
	`, rootNodeID)
	if err != nil {
		return err
	}
	blobDecrements := make(map[uuid.UUID]int)
	for refRows.Next() {
		var bid uuid.UUID
		var cnt int
		if err := refRows.Scan(&bid, &cnt); err == nil {
			blobDecrements[bid] = cnt
		}
	}
	refRows.Close()

	// Delete the subtree root (ON DELETE CASCADE removes child nodes, node_versions, shares, share_links, starred_nodes)
	if _, err := tx.Exec(ctx, `DELETE FROM nodes WHERE id = $1`, rootNodeID); err != nil {
		return err
	}

	// Decrement blob reference counts
	for bid, dec := range blobDecrements {
		_, err := tx.Exec(ctx, `
			UPDATE blobs
			SET ref_count = GREATEST(0, ref_count - $2)
			WHERE id = $1
		`, bid, dec)
		if err != nil {
			return err
		}
	}

	return AddUsageTx(ctx, tx, Space{Type: spaceType, OwnerID: ownerID, TeamDriveID: teamDriveID}, -usedBytes)
}
