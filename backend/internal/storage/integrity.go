package storage

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"io"
	"log/slog"
	"os"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"hermes/backend/internal/audit"
)

const (
	checkEvery        = 7 * 24 * time.Hour
	recheckDamaged    = 24 * time.Hour
	checkBytesPerSec  = 50 << 20 // leaves the disk responsive for people using it
	checkPollInterval = 10 * time.Minute
)

// IntegrityChecker re-reads stored files in the background and compares them with the checksum
// taken at upload. It only reports damage; it never changes or deletes a file.
type IntegrityChecker struct {
	pool    *pgxpool.Pool
	engine  *Engine
	auditor *audit.Logger
	wake    chan struct{}
}

func NewIntegrityChecker(pool *pgxpool.Pool, engine *Engine, auditor *audit.Logger) *IntegrityChecker {
	return &IntegrityChecker{pool: pool, engine: engine, auditor: auditor, wake: make(chan struct{}, 1)}
}

func (c *IntegrityChecker) Start(ctx context.Context) {
	go func() {
		for ctx.Err() == nil {
			more, err := c.checkNext(ctx)
			if err != nil && ctx.Err() == nil {
				slog.Warn("stored file check failed to run", "err", err)
			}
			if more && err == nil {
				continue
			}
			select {
			case <-ctx.Done():
			case <-c.wake:
			case <-time.After(checkPollInterval):
			}
		}
	}()
}

// CheckAll makes every stored file due now.
func (c *IntegrityChecker) CheckAll(ctx context.Context) error {
	if _, err := c.pool.Exec(ctx, `UPDATE blobs SET check_due_at = NOW() WHERE ref_count > 0`); err != nil {
		return err
	}
	select {
	case c.wake <- struct{}{}:
	default:
	}
	return nil
}

// checkNext checks the most overdue file. It reports false when none is due.
func (c *IntegrityChecker) checkNext(ctx context.Context) (bool, error) {
	var (
		id          uuid.UUID
		key, sha    string
		size        int64
		due         time.Time
		knownDamage string
	)
	err := c.pool.QueryRow(ctx, `
		SELECT id, storage_key, sha256_hex, size_bytes, check_due_at, damage
		FROM blobs
		WHERE ref_count > 0 AND check_due_at <= NOW()
		ORDER BY check_due_at, id
		LIMIT 1
	`).Scan(&id, &key, &sha, &size, &due, &knownDamage)
	if errors.Is(err, pgx.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, err
	}

	damage, err := c.engine.VerifyBlob(ctx, key, sha, size, checkBytesPerSec)
	if err != nil {
		return false, err
	}
	next := checkEvery
	if damage != "" {
		next = recheckDamaged
	}
	// An unchanged due time means nobody repaired the file or asked for a new check meanwhile.
	tag, err := c.pool.Exec(ctx, `
		UPDATE blobs
		SET checked_at = NOW(),
		    check_due_at = NOW() + make_interval(secs => $3),
		    damage = $2,
		    damaged_at = CASE WHEN $2 = '' THEN NULL ELSE COALESCE(damaged_at, NOW()) END
		WHERE id = $1 AND check_due_at = $4 AND ref_count > 0
	`, id, damage, next.Seconds(), due)
	if err != nil {
		return false, err
	}

	if damage != "" && knownDamage == "" && tag.RowsAffected() == 1 {
		var name string
		_ = c.pool.QueryRow(ctx, `
			SELECT name FROM nodes WHERE blob_id = $1
			UNION ALL
			SELECT n.name FROM node_versions v JOIN nodes n ON n.id = v.node_id WHERE v.blob_id = $1
			LIMIT 1
		`, id).Scan(&name)
		slog.Error("stored file is damaged", "blob", id, "storage_key", key, "problem", damage)
		c.auditor.Record(ctx, audit.Event{
			ActorUsername: "system",
			Action:        "system.file_damaged",
			TargetType:    "blob",
			TargetID:      id.String(),
			TargetName:    name,
			Metadata:      map[string]any{"problem": damage, "storage_key": key},
		})
	}
	return true, nil
}

// VerifyBlob compares a stored file with its recorded size and checksum. It returns what is
// wrong, or "" for an intact file; err is set only when the check could not be completed.
func (e *Engine) VerifyBlob(ctx context.Context, storageKey, sha256Hex string, size, bytesPerSec int64) (damage string, err error) {
	f, err := os.Open(e.BlobFilePath(storageKey))
	if errors.Is(err, os.ErrNotExist) {
		return "missing", nil
	}
	if err != nil {
		return "unreadable", nil
	}
	defer f.Close()
	if st, err := f.Stat(); err != nil {
		return "unreadable", nil
	} else if st.Size() != size {
		return "wrong_size", nil
	}

	h := sha256.New()
	started := time.Now()
	var read int64
	for {
		if ctx.Err() != nil {
			return "", ctx.Err()
		}
		n, err := io.CopyN(h, f, 4<<20)
		read += n
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			return "unreadable", nil
		}
		ahead := time.Duration(float64(read)/float64(bytesPerSec)*float64(time.Second)) - time.Since(started)
		select {
		case <-ctx.Done():
			return "", ctx.Err()
		case <-time.After(max(0, ahead)):
		}
	}
	if hex.EncodeToString(h.Sum(nil)) != sha256Hex {
		return "changed", nil
	}
	return "", nil
}
