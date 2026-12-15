-- Migration 006: Old versions count towards quota, and stored files are re-checked

-- Re-checking of stored files against the checksum taken when they were uploaded.
ALTER TABLE blobs ADD COLUMN IF NOT EXISTS checked_at   TIMESTAMPTZ;
ALTER TABLE blobs ADD COLUMN IF NOT EXISTS check_due_at TIMESTAMPTZ NOT NULL DEFAULT NOW() + INTERVAL '7 days';
ALTER TABLE blobs ADD COLUMN IF NOT EXISTS damage       TEXT NOT NULL DEFAULT ''
    CHECK (damage IN ('', 'missing', 'wrong_size', 'changed', 'unreadable'));
ALTER TABLE blobs ADD COLUMN IF NOT EXISTS damaged_at   TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS idx_blobs_check_due ON blobs (check_due_at);
CREATE INDEX IF NOT EXISTS idx_blobs_damaged   ON blobs (damaged_at) WHERE damage <> '';

-- Files that are already stored get their first check right away.
UPDATE blobs SET check_due_at = NOW();

-- Usage is every file (Trash included) plus its old versions. Recomputed rather than
-- added to, so running this twice is harmless.
UPDATE users u SET used_bytes =
    COALESCE((SELECT SUM(n.size_bytes) FROM nodes n WHERE n.owner_id = u.id AND n.node_type = 'file'), 0)
  + COALESCE((SELECT SUM(v.size_bytes) FROM node_versions v JOIN nodes n ON n.id = v.node_id WHERE n.owner_id = u.id), 0);

UPDATE team_drives t SET used_bytes =
    COALESCE((SELECT SUM(n.size_bytes) FROM nodes n WHERE n.team_drive_id = t.id AND n.node_type = 'file'), 0)
  + COALESCE((SELECT SUM(v.size_bytes) FROM node_versions v JOIN nodes n ON n.id = v.node_id WHERE n.team_drive_id = t.id), 0);
