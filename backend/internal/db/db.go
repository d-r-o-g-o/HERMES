package db

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"log/slog"
	"sort"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"hermes/backend/internal/config"
	"hermes/backend/internal/security"
	"hermes/backend/migrations"
)

const defaultMaxFileVersions = 5

type RuntimeSettings struct {
	AllowedCIDRs          string `json:"allowed_cidrs"`
	MaxUploadSizeBytes    int64  `json:"max_upload_size_bytes"`
	DefaultUserQuotaBytes int64  `json:"default_user_quota_bytes"`
	TrashRetentionDays    int    `json:"trash_retention_days"`
	DefaultConflictPolicy string `json:"default_conflict_policy"`
	MaxFileVersions       int    `json:"max_file_versions"` // old versions kept per file
}

func ConnectAndMigrate(ctx context.Context, cfg *config.Config) (*pgxpool.Pool, error) {
	poolCfg, err := pgxpool.ParseConfig(cfg.DatabaseURL)
	if err != nil {
		return nil, fmt.Errorf("parse database url: %w", err)
	}
	poolCfg.MaxConns = 25
	poolCfg.MinConns = 2
	poolCfg.MaxConnLifetime = 30 * time.Minute

	pool, err := pgxpool.NewWithConfig(ctx, poolCfg)
	if err != nil {
		return nil, fmt.Errorf("create pgx pool: %w", err)
	}

	if err := pool.Ping(ctx); err != nil {
		pool.Close()
		return nil, fmt.Errorf("ping postgres: %w", err)
	}

	if err := runMigrations(ctx, pool); err != nil {
		pool.Close()
		return nil, err
	}

	if err := seedDefaults(ctx, pool, cfg); err != nil {
		pool.Close()
		return nil, err
	}

	return pool, nil
}

func runMigrations(ctx context.Context, pool *pgxpool.Pool) error {
	_, err := pool.Exec(ctx, `
		CREATE TABLE IF NOT EXISTS schema_migrations (
			version TEXT PRIMARY KEY,
			applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
		)
	`)
	if err != nil {
		return fmt.Errorf("ensure schema_migrations table: %w", err)
	}

	entries, err := fs.ReadDir(migrations.FS, ".")
	if err != nil {
		return fmt.Errorf("read embedded migrations: %w", err)
	}

	var files []string
	for _, e := range entries {
		if !e.IsDir() && strings.HasSuffix(e.Name(), ".sql") {
			files = append(files, e.Name())
		}
	}
	sort.Strings(files)

	for _, fname := range files {
		var exists bool
		if err := pool.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM schema_migrations WHERE version = $1)`, fname).Scan(&exists); err != nil {
			return fmt.Errorf("check migration %s: %w", fname, err)
		}
		if exists {
			continue
		}

		sqlBytes, err := fs.ReadFile(migrations.FS, fname)
		if err != nil {
			return fmt.Errorf("read migration %s: %w", fname, err)
		}

		slog.Info("applying database migration", "file", fname)
		if _, err := pool.Exec(ctx, string(sqlBytes)); err != nil {
			return fmt.Errorf("apply migration %s: %w", fname, err)
		}
		if _, err := pool.Exec(ctx, `INSERT INTO schema_migrations (version) VALUES ($1) ON CONFLICT DO NOTHING`, fname); err != nil {
			return fmt.Errorf("record migration %s: %w", fname, err)
		}
	}

	return nil
}

func seedDefaults(ctx context.Context, pool *pgxpool.Pool, cfg *config.Config) error {
	// 1. Seed runtime settings if absent
	defaultSettings := RuntimeSettings{
		AllowedCIDRs:          cfg.AllowedCIDRsRaw,
		MaxUploadSizeBytes:    cfg.MaxUploadSizeBytes,
		DefaultUserQuotaBytes: cfg.DefaultUserQuotaBytes,
		TrashRetentionDays:    cfg.TrashRetentionDays,
		DefaultConflictPolicy: "auto_rename",
		MaxFileVersions:       defaultMaxFileVersions,
	}
	rawJSON, err := json.Marshal(defaultSettings)
	if err != nil {
		return err
	}
	_, err = pool.Exec(ctx, `
		INSERT INTO system_settings (key, value_json)
		VALUES ('runtime', $1::jsonb)
		ON CONFLICT (key) DO NOTHING
	`, string(rawJSON))
	if err != nil {
		return fmt.Errorf("seed system_settings: %w", err)
	}

	// 2. Seed bootstrap Admin user if no admin exists yet
	var adminCount int
	if err := pool.QueryRow(ctx, `SELECT COUNT(*) FROM users WHERE role = 'admin'`).Scan(&adminCount); err != nil {
		return fmt.Errorf("count admin users: %w", err)
	}
	if adminCount == 0 {
		hash, err := security.HashPassword(cfg.BootstrapAdminPassword)
		if err != nil {
			return fmt.Errorf("hash bootstrap admin password: %w", err)
		}
		var adminID uuid.UUID
		err = pool.QueryRow(ctx, `
			INSERT INTO users (
				username, email, display_name, password_hash,
				role, quota_bytes, is_active, must_change_password
			) VALUES ($1, $2, $3, $4, 'admin', $5, TRUE, $6)
			RETURNING id
		`,
			strings.TrimSpace(cfg.BootstrapAdminUsername),
			strings.TrimSpace(cfg.BootstrapAdminEmail),
			"System Administrator",
			hash,
			cfg.DefaultUserQuotaBytes*2,
			cfg.BootstrapForcePassChange,
		).Scan(&adminID)
		if err != nil {
			return fmt.Errorf("create bootstrap admin: %w", err)
		}
		slog.Info("created bootstrap admin account",
			"username", cfg.BootstrapAdminUsername,
			"email", cfg.BootstrapAdminEmail,
			"must_change_password", cfg.BootstrapForcePassChange,
			"id", adminID.String(),
		)
	}

	return nil
}

func LoadRuntimeSettings(ctx context.Context, pool *pgxpool.Pool, cfg *config.Config) (RuntimeSettings, error) {
	fallback := RuntimeSettings{
		AllowedCIDRs:          cfg.AllowedCIDRsRaw,
		MaxUploadSizeBytes:    cfg.MaxUploadSizeBytes,
		DefaultUserQuotaBytes: cfg.DefaultUserQuotaBytes,
		TrashRetentionDays:    cfg.TrashRetentionDays,
		DefaultConflictPolicy: "auto_rename",
		MaxFileVersions:       defaultMaxFileVersions,
	}

	var raw []byte
	err := pool.QueryRow(ctx, `SELECT value_json FROM system_settings WHERE key = 'runtime'`).Scan(&raw)
	if err != nil {
		return fallback, err
	}
	var out RuntimeSettings
	if err := json.Unmarshal(raw, &out); err != nil {
		return fallback, err
	}
	if out.AllowedCIDRs == "" {
		out.AllowedCIDRs = fallback.AllowedCIDRs
	}
	if out.MaxUploadSizeBytes <= 0 {
		out.MaxUploadSizeBytes = fallback.MaxUploadSizeBytes
	}
	if out.DefaultUserQuotaBytes <= 0 {
		out.DefaultUserQuotaBytes = fallback.DefaultUserQuotaBytes
	}
	if out.TrashRetentionDays <= 0 {
		out.TrashRetentionDays = fallback.TrashRetentionDays
	}
	if out.DefaultConflictPolicy == "" {
		out.DefaultConflictPolicy = "auto_rename"
	}
	if out.MaxFileVersions <= 0 {
		out.MaxFileVersions = fallback.MaxFileVersions
	}
	return out, nil
}

func SaveRuntimeSettings(ctx context.Context, pool *pgxpool.Pool, s RuntimeSettings, actorID uuid.UUID) error {
	raw, err := json.Marshal(s)
	if err != nil {
		return err
	}
	_, err = pool.Exec(ctx, `
		INSERT INTO system_settings (key, value_json, updated_by, updated_at)
		VALUES ('runtime', $1::jsonb, $2, NOW())
		ON CONFLICT (key) DO UPDATE SET
			value_json = EXCLUDED.value_json,
			updated_by = EXCLUDED.updated_by,
			updated_at = NOW()
	`, string(raw), actorID)
	return err
}

// LoadDefaultPasswordHash returns the Argon2id hash of the password new accounts
// can start with, or "" when no administrator has set one.
func LoadDefaultPasswordHash(ctx context.Context, pool *pgxpool.Pool) (string, error) {
	var hash string
	err := pool.QueryRow(ctx, `SELECT value_json->>'hash' FROM system_settings WHERE key = 'default_password'`).Scan(&hash)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", nil
	}
	return hash, err
}

// SaveDefaultPasswordHash stores only the hash: the password itself is never kept.
// It has its own row so it cannot leak through the runtime settings API.
func SaveDefaultPasswordHash(ctx context.Context, pool *pgxpool.Pool, hash string, actorID uuid.UUID) error {
	_, err := pool.Exec(ctx, `
		INSERT INTO system_settings (key, value_json, updated_by, updated_at)
		VALUES ('default_password', jsonb_build_object('hash', $1::text), $2, NOW())
		ON CONFLICT (key) DO UPDATE SET
			value_json = EXCLUDED.value_json,
			updated_by = EXCLUDED.updated_by,
			updated_at = NOW()
	`, hash, actorID)
	return err
}
