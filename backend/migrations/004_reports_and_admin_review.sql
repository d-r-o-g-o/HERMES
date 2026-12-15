-- Migration 004: Content reports and administrator review
-- Lets any signed-in user report an item they can see, and lets administrators
-- remove an item in a way its owner cannot undo.

-- Set on every node of a subtree an administrator moved to Trash. Only an
-- administrator can restore or purge such items (retention cleanup still applies).
ALTER TABLE nodes ADD COLUMN IF NOT EXISTS removed_by_admin BOOLEAN NOT NULL DEFAULT FALSE;

CREATE INDEX IF NOT EXISTS idx_nodes_created_by ON nodes (created_by, created_at);

CREATE TABLE IF NOT EXISTS reports (
    id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    node_id           UUID REFERENCES nodes(id) ON DELETE SET NULL,

    -- Snapshot taken when the report is filed, so it stays readable after the item is gone.
    node_name         TEXT        NOT NULL,
    node_type         TEXT        NOT NULL CHECK (node_type IN ('folder', 'file')),
    size_bytes        BIGINT      NOT NULL DEFAULT 0,
    sha256_hex        TEXT        NOT NULL DEFAULT '',
    owner_user_id     UUID REFERENCES users(id) ON DELETE SET NULL,
    owner_name        TEXT        NOT NULL DEFAULT '',
    team_drive_name   TEXT        NOT NULL DEFAULT '',

    reporter_user_id  UUID REFERENCES users(id) ON DELETE SET NULL,
    reporter_username TEXT        NOT NULL,
    reason            TEXT        NOT NULL CHECK (reason IN ('sensitive', 'malicious', 'inappropriate', 'other')),
    details           TEXT        NOT NULL DEFAULT '' CHECK (char_length(details) <= 2000),

    status            TEXT        NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'dismissed', 'resolved', 'removed')),
    resolved_by       UUID REFERENCES users(id) ON DELETE SET NULL,
    resolved_by_name  TEXT        NOT NULL DEFAULT '',
    resolution_note   TEXT        NOT NULL DEFAULT '' CHECK (char_length(resolution_note) <= 2000),
    resolved_at       TIMESTAMPTZ,
    created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- One open report per person and item.
CREATE UNIQUE INDEX IF NOT EXISTS idx_reports_open_unique
    ON reports (node_id, reporter_user_id) WHERE status = 'open';
CREATE INDEX IF NOT EXISTS idx_reports_status   ON reports (status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_reports_node     ON reports (node_id);
CREATE INDEX IF NOT EXISTS idx_reports_owner    ON reports (owner_user_id);
CREATE INDEX IF NOT EXISTS idx_reports_reporter ON reports (reporter_user_id);
