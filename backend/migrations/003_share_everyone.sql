-- Migration 003: "Everyone" shares
-- Adds an org-wide share target so an owner/manager (or admin) can grant a
-- single node to every internal user at once (and to any user created later),
-- without enumerating individuals. Stored as one row with target_type='everyone'
-- and both target_user_id / target_group_id NULL.

ALTER TABLE shares DROP CONSTRAINT IF EXISTS shares_target_type_check;
ALTER TABLE shares ADD  CONSTRAINT shares_target_type_check
    CHECK (target_type IN ('user', 'group', 'everyone'));

ALTER TABLE shares DROP CONSTRAINT IF EXISTS chk_share_target;
ALTER TABLE shares ADD  CONSTRAINT chk_share_target CHECK (
    (target_type = 'user'     AND target_user_id  IS NOT NULL AND target_group_id IS NULL) OR
    (target_type = 'group'    AND target_group_id IS NOT NULL AND target_user_id  IS NULL) OR
    (target_type = 'everyone' AND target_user_id  IS NULL     AND target_group_id IS NULL)
);

-- At most one "everyone" grant per node (enables upsert-on-conflict).
CREATE UNIQUE INDEX IF NOT EXISTS idx_shares_node_everyone
    ON shares (node_id) WHERE target_type = 'everyone';
