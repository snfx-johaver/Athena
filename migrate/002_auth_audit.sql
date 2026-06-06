-- ============================================================================
-- SNFX Migration: v1.1.0 — PostgreSQL-only auth, audit logging, remove dual-write
-- Applied IDEMPOTENTLY — safe to run multiple times
-- ============================================================================

-- ============================================================================
-- 1. USERS TABLE (replaces users.json entirely)
-- ============================================================================
CREATE TABLE IF NOT EXISTS admin_users (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  username VARCHAR(50) UNIQUE NOT NULL,
  password_hash TEXT NOT NULL,
  role VARCHAR(50) NOT NULL DEFAULT 'admin',
  allowed_emails JSONB DEFAULT '[]',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ============================================================================
-- 2. AUDIT LOG TABLE (append-only, no UPDATE/DELETE by application)
-- ============================================================================
CREATE TABLE IF NOT EXISTS audit_log (
  id BIGSERIAL PRIMARY KEY,
  timestamp TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  username VARCHAR(100),
  action VARCHAR(100) NOT NULL,
  details JSONB,
  ip VARCHAR(45)
);

CREATE INDEX IF NOT EXISTS idx_audit_log_timestamp ON audit_log(timestamp DESC);
CREATE INDEX IF NOT EXISTS idx_audit_log_action ON audit_log(action);
CREATE INDEX IF NOT EXISTS idx_audit_log_username ON audit_log(username);

-- ============================================================================
-- 3. Migrate data from social_users if admin exists there
-- ============================================================================
INSERT INTO admin_users (id, username, password_hash, role, created_at, updated_at)
SELECT id, session_username, password_hash, COALESCE(role, 'admin'), created_at, updated_at
FROM social_users
WHERE session_username IS NOT NULL AND password_hash IS NOT NULL
ON CONFLICT (username) DO NOTHING;
