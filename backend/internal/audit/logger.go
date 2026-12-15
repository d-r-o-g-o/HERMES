package audit

import (
	"context"
	"encoding/json"
	"log/slog"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"
)

type Event struct {
	ActorUserID   *uuid.UUID
	ActorUsername string
	IPAddress     string
	UserAgent     string
	Action        string
	TargetType    string
	TargetID      string
	TargetName    string
	Metadata      map[string]any
}

type Logger struct {
	pool *pgxpool.Pool
}

func NewLogger(pool *pgxpool.Pool) *Logger {
	return &Logger{pool: pool}
}

func (l *Logger) Record(ctx context.Context, ev Event) {
	metaBytes := []byte("{}")
	if len(ev.Metadata) > 0 {
		if encoded, err := json.Marshal(ev.Metadata); err == nil {
			metaBytes = encoded
		}
	}

	ipAddr := ev.IPAddress
	if ipAddr == "" {
		ipAddr = "unknown"
	}

	_, err := l.pool.Exec(ctx, `
		INSERT INTO audit_logs (
			actor_user_id, actor_username, ip_address, user_agent,
			action, target_type, target_id, target_name, metadata_json
		) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb)
	`,
		ev.ActorUserID,
		ev.ActorUsername,
		ipAddr,
		truncate(ev.UserAgent, 512),
		ev.Action,
		ev.TargetType,
		ev.TargetID,
		truncate(ev.TargetName, 512),
		string(metaBytes),
	)
	if err != nil {
		slog.Error("failed to write audit log", "action", ev.Action, "err", err)
	}
}

func truncate(s string, max int) string {
	if len(s) <= max {
		return s
	}
	return s[:max]
}
