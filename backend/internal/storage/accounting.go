package storage

import (
	"context"
	"errors"
	"log/slog"
	"os"
	"path/filepath"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

var ErrQuotaExceeded = errors.New("storage quota exceeded")

// Space is the personal drive or Team Drive whose quota pays for a file.
type Space struct {
	Type        string
	OwnerID     *uuid.UUID
	TeamDriveID *uuid.UUID
}

// AddUsageTx changes how much of its quota a space uses: files, Trash and old versions
// all count. Growing past the quota fails with ErrQuotaExceeded; shrinking never does.
func AddUsageTx(ctx context.Context, tx pgx.Tx, space Space, delta int64) error {
	table, id := "users", space.OwnerID
	if space.Type == "team_drive" {
		table, id = "team_drives", space.TeamDriveID
	}
	if id == nil || delta == 0 {
		return nil
	}
	var quota, used int64
	if err := tx.QueryRow(ctx, `SELECT quota_bytes, used_bytes FROM `+table+` WHERE id = $1 FOR UPDATE`, *id).Scan(&quota, &used); err != nil {
		return err
	}
	if delta > 0 && quota > 0 && used+delta > quota {
		return ErrQuotaExceeded
	}
	_, err := tx.Exec(ctx, `UPDATE `+table+` SET used_bytes = $2, updated_at = NOW() WHERE id = $1`, *id, max(0, used+delta))
	return err
}

// RegisterBlobTx records one more use of an uploaded file's content and returns the blob to
// point at. Content that is already stored is shared: `shared` then tells the caller that the
// uploaded copy is redundant and can be deleted.
//
// If the stored copy is damaged, the upload (whose checksum was just computed) repairs it.
func (e *Engine) RegisterBlobTx(ctx context.Context, tx pgx.Tx, fb *FinalizedBlob) (blobID uuid.UUID, shared bool, err error) {
	var storageKey, damage string
	err = tx.QueryRow(ctx, `
		SELECT id, storage_key, damage FROM blobs
		WHERE sha256_hex = $1 AND size_bytes = $2 AND ref_count > 0
		ORDER BY (damage <> ''), created_at
		LIMIT 1
		FOR UPDATE
	`, fb.SHA256Hex, fb.SizeBytes).Scan(&blobID, &storageKey, &damage)
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		return uuid.Nil, false, err
	}

	if err == nil && (damage != "" || !e.hasBlob(storageKey, fb.SizeBytes)) {
		if err = e.replaceBlob(storageKey, fb.StorageKey); err == nil {
			slog.Info("repaired a damaged stored file from a new upload", "blob", blobID)
			_, err = tx.Exec(ctx, `
				UPDATE blobs
				SET damage = '', damaged_at = NULL, checked_at = NOW(), check_due_at = NOW() + INTERVAL '7 days'
				WHERE id = $1
			`, blobID)
			if err != nil {
				return uuid.Nil, false, err
			}
		}
	}
	if err == nil {
		_, err = tx.Exec(ctx, `UPDATE blobs SET ref_count = ref_count + 1 WHERE id = $1`, blobID)
		return blobID, true, err
	}

	// Nothing to share, or the damaged copy could not be replaced: store this one on its own.
	_, err = tx.Exec(ctx, `
		INSERT INTO blobs (id, storage_key, sha256_hex, size_bytes, detected_mime, ref_count)
		VALUES ($1, $2, $3, $4, $5, 1)
	`, fb.BlobUUID, fb.StorageKey, fb.SHA256Hex, fb.SizeBytes, fb.DetectedMime)
	return fb.BlobUUID, false, err
}

func (e *Engine) hasBlob(storageKey string, size int64) bool {
	st, err := os.Stat(e.BlobFilePath(storageKey))
	return err == nil && st.Mode().IsRegular() && st.Size() == size
}

func (e *Engine) replaceBlob(storageKey, withKey string) error {
	target := e.BlobFilePath(storageKey)
	if err := os.MkdirAll(filepath.Dir(target), 0o755); err != nil {
		return err
	}
	return os.Rename(e.BlobFilePath(withKey), target)
}

// PruneVersionsTx deletes all but the newest `keep` old versions of a file and returns the
// bytes freed. The caller must hold the file's row lock and give the bytes back with AddUsageTx.
func PruneVersionsTx(ctx context.Context, tx pgx.Tx, nodeID uuid.UUID, keep int) (int64, error) {
	return dropVersionsTx(ctx, tx, `
		SELECT id FROM node_versions WHERE node_id = $1 ORDER BY version_num DESC OFFSET $2
	`, nodeID, keep)
}

// DeleteVersionTx deletes one old version, under the same rules as PruneVersionsTx.
func DeleteVersionTx(ctx context.Context, tx pgx.Tx, nodeID uuid.UUID, versionNum int) (int64, error) {
	return dropVersionsTx(ctx, tx, `
		SELECT id FROM node_versions WHERE node_id = $1 AND version_num = $2
	`, nodeID, versionNum)
}

func dropVersionsTx(ctx context.Context, tx pgx.Tx, selectIDs string, args ...any) (int64, error) {
	var freed int64
	err := tx.QueryRow(ctx, `
		WITH gone AS (
			DELETE FROM node_versions WHERE id IN (`+selectIDs+`)
			RETURNING blob_id, size_bytes
		), released AS (
			UPDATE blobs b
			SET ref_count = GREATEST(0, b.ref_count - g.uses)
			FROM (SELECT blob_id, COUNT(*)::int AS uses FROM gone GROUP BY blob_id) g
			WHERE b.id = g.blob_id
		)
		SELECT COALESCE(SUM(size_bytes), 0)::bigint FROM gone
	`, args...).Scan(&freed)
	return freed, err
}

// LockReferences makes transactions that change which files use which blobs run one at a time.
// They lock several blobs, files and quotas in an order that depends on the data, and would
// otherwise deadlock when people work with the same content. Call it before any other statement;
// each such transaction only takes milliseconds.
func LockReferences(ctx context.Context, tx pgx.Tx) error {
	_, err := tx.Exec(ctx, `SELECT pg_advisory_xact_lock(hashtext('hermes.blob_references'))`)
	return err
}
