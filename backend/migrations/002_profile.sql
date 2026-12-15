-- Migration 002: User profile fields (bio + avatar)
-- Adds a short self-description and an in-DB avatar image for each account.

ALTER TABLE users ADD COLUMN IF NOT EXISTS bio               TEXT        NOT NULL DEFAULT '';
ALTER TABLE users ADD COLUMN IF NOT EXISTS avatar_data       BYTEA;
ALTER TABLE users ADD COLUMN IF NOT EXISTS avatar_mime       TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS avatar_updated_at TIMESTAMPTZ;
