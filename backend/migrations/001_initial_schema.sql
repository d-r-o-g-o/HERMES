-- =============================================================================
-- HERMES — Initial PostgreSQL 16 Schema (001_initial_schema.sql)
-- =============================================================================

BEGIN;

CREATE TABLE IF NOT EXISTS schema_migrations (
    version     TEXT PRIMARY KEY,
    applied_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 1. Dynamic System & Security Settings
CREATE TABLE IF NOT EXISTS system_settings (
    key         TEXT PRIMARY KEY,
    value_json  JSONB NOT NULL,
    updated_by  UUID,
    updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 2. Users (Built-in Admin-Managed Accounts)
CREATE TABLE IF NOT EXISTS users (
    id                    UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    username              TEXT NOT NULL,
    email                 TEXT NOT NULL,
    display_name          TEXT NOT NULL,
    password_hash         TEXT NOT NULL,
    role                  TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('admin', 'member')),
    quota_bytes           BIGINT NOT NULL DEFAULT 53687091200 CHECK (quota_bytes >= 0),
    used_bytes            BIGINT NOT NULL DEFAULT 0 CHECK (used_bytes >= 0),
    is_active             BOOLEAN NOT NULL DEFAULT TRUE,
    must_change_password  BOOLEAN NOT NULL DEFAULT FALSE,
    last_login_at         TIMESTAMPTZ,
    last_login_ip         TEXT,
    created_at            TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at            TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_users_username_lower ON users (LOWER(username));
CREATE UNIQUE INDEX IF NOT EXISTS idx_users_email_lower    ON users (LOWER(email));

-- 3. Web Browser Sessions
CREATE TABLE IF NOT EXISTS user_sessions (
    id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id       UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    token_hash    TEXT NOT NULL UNIQUE,
    csrf_token    TEXT NOT NULL,
    ip_address    TEXT NOT NULL,
    user_agent    TEXT NOT NULL DEFAULT '',
    expires_at    TIMESTAMPTZ NOT NULL,
    last_seen_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_user_sessions_user_id    ON user_sessions (user_id);
CREATE INDEX IF NOT EXISTS idx_user_sessions_expires_at ON user_sessions (expires_at);

-- 4. Personal Access Tokens (for LAN CLI / curl Automation)
CREATE TABLE IF NOT EXISTS personal_access_tokens (
    id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id       UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name          TEXT NOT NULL,
    token_prefix  TEXT NOT NULL,
    token_hash    TEXT NOT NULL UNIQUE,
    scopes        TEXT[] NOT NULL DEFAULT ARRAY['read', 'write'],
    expires_at    TIMESTAMPTZ,
    last_used_at  TIMESTAMPTZ,
    last_used_ip  TEXT,
    revoked_at    TIMESTAMPTZ,
    created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_pat_user_id ON personal_access_tokens (user_id);

-- 5. Groups & Group Memberships
CREATE TABLE IF NOT EXISTS groups (
    id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    name         TEXT NOT NULL,
    description  TEXT NOT NULL DEFAULT '',
    created_by   UUID REFERENCES users(id) ON DELETE SET NULL,
    created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_groups_name_lower ON groups (LOWER(name));

CREATE TABLE IF NOT EXISTS group_members (
    group_id  UUID NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
    user_id   UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    role      TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('member', 'lead')),
    added_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (group_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_group_members_user_id ON group_members (user_id);

-- 6. Organization Team Drives & Memberships
CREATE TABLE IF NOT EXISTS team_drives (
    id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    name         TEXT NOT NULL,
    description  TEXT NOT NULL DEFAULT '',
    quota_bytes  BIGINT NOT NULL DEFAULT 107374182400 CHECK (quota_bytes >= 0),
    used_bytes   BIGINT NOT NULL DEFAULT 0 CHECK (used_bytes >= 0),
    created_by   UUID REFERENCES users(id) ON DELETE SET NULL,
    created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_team_drives_name_lower ON team_drives (LOWER(name));

CREATE TABLE IF NOT EXISTS team_drive_members (
    id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    team_drive_id    UUID NOT NULL REFERENCES team_drives(id) ON DELETE CASCADE,
    target_type      TEXT NOT NULL CHECK (target_type IN ('user', 'group')),
    target_user_id   UUID REFERENCES users(id) ON DELETE CASCADE,
    target_group_id  UUID REFERENCES groups(id) ON DELETE CASCADE,
    permission       TEXT NOT NULL CHECK (permission IN ('viewer', 'uploader', 'editor', 'manager')),
    created_by       UUID REFERENCES users(id) ON DELETE SET NULL,
    created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT chk_tdm_target CHECK (
        (target_type = 'user'  AND target_user_id IS NOT NULL  AND target_group_id IS NULL) OR
        (target_type = 'group' AND target_group_id IS NOT NULL AND target_user_id IS NULL)
    )
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_tdm_unique_user  ON team_drive_members (team_drive_id, target_user_id)  WHERE target_user_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_tdm_unique_group ON team_drive_members (team_drive_id, target_group_id) WHERE target_group_id IS NOT NULL;

-- 7. Physical Content Blobs on Disk / NAS
CREATE TABLE IF NOT EXISTS blobs (
    id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    storage_key    TEXT NOT NULL UNIQUE,
    sha256_hex     CHAR(64) NOT NULL,
    size_bytes     BIGINT NOT NULL CHECK (size_bytes >= 0),
    detected_mime  TEXT NOT NULL DEFAULT 'application/octet-stream',
    ref_count      INT NOT NULL DEFAULT 1 CHECK (ref_count >= 0),
    created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_blobs_sha256    ON blobs (sha256_hex);
CREATE INDEX IF NOT EXISTS idx_blobs_ref_count ON blobs (ref_count) WHERE ref_count = 0;

-- 8. Virtual Filesystem Tree (Personal & Team Drive Folders/Files)
CREATE TABLE IF NOT EXISTS nodes (
    id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    parent_id      UUID REFERENCES nodes(id) ON DELETE CASCADE,
    owner_id       UUID REFERENCES users(id) ON DELETE CASCADE,
    team_drive_id  UUID REFERENCES team_drives(id) ON DELETE CASCADE,
    space_type     TEXT NOT NULL CHECK (space_type IN ('personal', 'team_drive')),
    node_type      TEXT NOT NULL CHECK (node_type IN ('folder', 'file')),
    name           TEXT NOT NULL,
    blob_id        UUID REFERENCES blobs(id) ON DELETE RESTRICT,
    size_bytes     BIGINT NOT NULL DEFAULT 0 CHECK (size_bytes >= 0),
    mime_type      TEXT NOT NULL DEFAULT 'application/octet-stream',
    sha256_hex     TEXT NOT NULL DEFAULT '',
    version_num    INT NOT NULL DEFAULT 1,
    is_trashed     BOOLEAN NOT NULL DEFAULT FALSE,
    is_trash_root  BOOLEAN NOT NULL DEFAULT FALSE,
    trashed_at     TIMESTAMPTZ,
    trashed_by     UUID REFERENCES users(id) ON DELETE SET NULL,
    created_by     UUID REFERENCES users(id) ON DELETE SET NULL,
    created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT chk_node_space CHECK (
        (space_type = 'personal'   AND owner_id IS NOT NULL      AND team_drive_id IS NULL) OR
        (space_type = 'team_drive' AND team_drive_id IS NOT NULL AND owner_id IS NULL)
    ),
    CONSTRAINT chk_node_blob CHECK (
        (node_type = 'folder' AND blob_id IS NULL) OR
        (node_type = 'file'   AND blob_id IS NOT NULL)
    )
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_nodes_active_unique_name ON nodes (
    COALESCE(parent_id, '00000000-0000-0000-0000-000000000000'::uuid),
    COALESCE(owner_id, '00000000-0000-0000-0000-000000000000'::uuid),
    COALESCE(team_drive_id, '00000000-0000-0000-0000-000000000000'::uuid),
    LOWER(name)
) WHERE is_trashed = FALSE;

CREATE INDEX IF NOT EXISTS idx_nodes_parent_id     ON nodes (parent_id);
CREATE INDEX IF NOT EXISTS idx_nodes_owner_root    ON nodes (owner_id, is_trashed) WHERE parent_id IS NULL;
CREATE INDEX IF NOT EXISTS idx_nodes_team_root     ON nodes (team_drive_id, is_trashed) WHERE parent_id IS NULL;
CREATE INDEX IF NOT EXISTS idx_nodes_trash_cleanup ON nodes (trashed_at) WHERE is_trashed = TRUE;

-- 9. File Version History
CREATE TABLE IF NOT EXISTS node_versions (
    id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    node_id      UUID NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
    version_num  INT NOT NULL,
    blob_id      UUID NOT NULL REFERENCES blobs(id) ON DELETE RESTRICT,
    size_bytes   BIGINT NOT NULL,
    sha256_hex   CHAR(64) NOT NULL,
    created_by   UUID REFERENCES users(id) ON DELETE SET NULL,
    created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (node_id, version_num)
);

-- 10. Per-User Starred Files & Folders
CREATE TABLE IF NOT EXISTS starred_nodes (
    user_id     UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    node_id     UUID NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (user_id, node_id)
);

-- 11. Resumable Multi-GB Upload Sessions
CREATE TABLE IF NOT EXISTS upload_sessions (
    id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id            UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    space_type         TEXT NOT NULL CHECK (space_type IN ('personal', 'team_drive')),
    parent_id          UUID REFERENCES nodes(id) ON DELETE SET NULL,
    team_drive_id      UUID REFERENCES team_drives(id) ON DELETE CASCADE,
    filename           TEXT NOT NULL,
    conflict_policy    TEXT NOT NULL DEFAULT 'auto_rename' CHECK (conflict_policy IN ('auto_rename', 'overwrite', 'reject')),
    total_size_bytes   BIGINT NOT NULL CHECK (total_size_bytes >= 0),
    received_bytes     BIGINT NOT NULL DEFAULT 0 CHECK (received_bytes >= 0),
    chunk_size_bytes   BIGINT NOT NULL CHECK (chunk_size_bytes > 0),
    staging_key        TEXT NOT NULL,
    expected_sha256    TEXT NOT NULL DEFAULT '',
    status             TEXT NOT NULL DEFAULT 'uploading' CHECK (status IN ('uploading', 'completed', 'aborted', 'expired')),
    completed_node_id  UUID REFERENCES nodes(id) ON DELETE SET NULL,
    expires_at         TIMESTAMPTZ NOT NULL,
    created_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at         TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_upload_sessions_user   ON upload_sessions (user_id, status);
CREATE INDEX IF NOT EXISTS idx_upload_sessions_expiry ON upload_sessions (expires_at) WHERE status = 'uploading';

-- 12. Granular File/Folder ACL Shares (Users & Groups)
CREATE TABLE IF NOT EXISTS shares (
    id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    node_id          UUID NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
    target_type      TEXT NOT NULL CHECK (target_type IN ('user', 'group')),
    target_user_id   UUID REFERENCES users(id) ON DELETE CASCADE,
    target_group_id  UUID REFERENCES groups(id) ON DELETE CASCADE,
    permission       TEXT NOT NULL CHECK (permission IN ('viewer', 'uploader', 'editor', 'manager')),
    created_by       UUID REFERENCES users(id) ON DELETE SET NULL,
    expires_at       TIMESTAMPTZ,
    created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT chk_share_target CHECK (
        (target_type = 'user'  AND target_user_id IS NOT NULL  AND target_group_id IS NULL) OR
        (target_type = 'group' AND target_group_id IS NOT NULL AND target_user_id IS NULL)
    )
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_shares_unique_user  ON shares (node_id, target_user_id)  WHERE target_user_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_shares_unique_group ON shares (node_id, target_group_id) WHERE target_group_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_shares_target_user         ON shares (target_user_id)  WHERE target_user_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_shares_target_group        ON shares (target_group_id) WHERE target_group_id IS NOT NULL;

-- 13. Internal Network Shareable Links
CREATE TABLE IF NOT EXISTS share_links (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    node_id         UUID NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
    token           TEXT NOT NULL UNIQUE,
    label           TEXT NOT NULL DEFAULT '',
    permission      TEXT NOT NULL DEFAULT 'viewer' CHECK (permission IN ('viewer', 'uploader')),
    require_auth    BOOLEAN NOT NULL DEFAULT FALSE,
    password_hash   TEXT,
    max_downloads   INT CHECK (max_downloads IS NULL OR max_downloads > 0),
    download_count  INT NOT NULL DEFAULT 0 CHECK (download_count >= 0),
    expires_at      TIMESTAMPTZ,
    is_active       BOOLEAN NOT NULL DEFAULT TRUE,
    created_by      UUID REFERENCES users(id) ON DELETE SET NULL,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_share_links_node_id ON share_links (node_id);

-- 14. Immutable Security & File Activity Audit Logs
CREATE TABLE IF NOT EXISTS audit_logs (
    id              BIGSERIAL PRIMARY KEY,
    actor_user_id   UUID REFERENCES users(id) ON DELETE SET NULL,
    actor_username  TEXT NOT NULL DEFAULT '',
    ip_address      TEXT NOT NULL,
    user_agent      TEXT NOT NULL DEFAULT '',
    action          TEXT NOT NULL,
    target_type     TEXT NOT NULL DEFAULT '',
    target_id       TEXT NOT NULL DEFAULT '',
    target_name     TEXT NOT NULL DEFAULT '',
    metadata_json   JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_audit_logs_created_at ON audit_logs (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_logs_actor      ON audit_logs (actor_user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_logs_action     ON audit_logs (action, created_at DESC);

COMMIT;
