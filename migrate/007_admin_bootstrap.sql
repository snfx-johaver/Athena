-- Existing installations keep their credentials and do not enter bootstrap mode.
ALTER TABLE admin_users ADD COLUMN IF NOT EXISTS must_change_credentials BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE admin_users ADD COLUMN IF NOT EXISTS credential_version INTEGER NOT NULL DEFAULT 0;
