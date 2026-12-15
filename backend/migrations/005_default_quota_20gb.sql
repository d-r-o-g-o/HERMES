-- Migration 005: New accounts get 20 GiB of storage instead of 50 GiB
-- Existing accounts keep the quota they already have. A default that an
-- administrator changed to something other than the old 50 GiB is left alone.

ALTER TABLE users ALTER COLUMN quota_bytes SET DEFAULT 21474836480;

UPDATE system_settings
SET value_json = jsonb_set(value_json, '{default_user_quota_bytes}', '21474836480'::jsonb),
    updated_at = NOW()
WHERE key = 'runtime'
  AND value_json->>'default_user_quota_bytes' = '53687091200';
