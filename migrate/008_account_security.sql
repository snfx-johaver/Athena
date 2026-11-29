CREATE TABLE IF NOT EXISTS admin_account_security (
  user_id UUID PRIMARY KEY REFERENCES admin_users(id) ON DELETE CASCADE,
  totp_secret TEXT,
  last_totp_step BIGINT NOT NULL DEFAULT -1,
  recovery_hash TEXT
);

CREATE TABLE IF NOT EXISTS admin_passkeys (
  credential_id TEXT PRIMARY KEY,
  user_id UUID NOT NULL REFERENCES admin_users(id) ON DELETE CASCADE,
  public_key BYTEA NOT NULL,
  counter BIGINT NOT NULL DEFAULT 0,
  transports JSONB NOT NULL DEFAULT '[]',
  label VARCHAR(100) NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS admin_passkeys_user ON admin_passkeys(user_id);

CREATE TABLE IF NOT EXISTS admin_auth_challenges (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  user_id UUID NOT NULL REFERENCES admin_users(id) ON DELETE CASCADE,
  purpose TEXT NOT NULL CHECK (purpose IN ('register', 'authenticate')),
  challenge TEXT NOT NULL,
  credential_version INTEGER NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL
);
CREATE INDEX IF NOT EXISTS admin_auth_challenges_expiry ON admin_auth_challenges(expires_at);

CREATE TABLE IF NOT EXISTS admin_access_tokens (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES admin_users(id) ON DELETE CASCADE,
  label VARCHAR(100) NOT NULL,
  token_hash TEXT UNIQUE NOT NULL,
  prefix VARCHAR(20) NOT NULL,
  scopes JSONB NOT NULL CHECK (jsonb_typeof(scopes) = 'array'),
  credential_version INTEGER NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ NOT NULL,
  last_used_at TIMESTAMPTZ,
  revoked_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS admin_access_tokens_user ON admin_access_tokens(user_id);

CREATE TABLE IF NOT EXISTS system_access_tokens (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  created_by TEXT NOT NULL,
  label VARCHAR(100) NOT NULL,
  token_hash TEXT UNIQUE NOT NULL,
  prefix VARCHAR(20) NOT NULL,
  scopes JSONB NOT NULL CHECK (jsonb_typeof(scopes) = 'array'),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ NOT NULL,
  last_used_at TIMESTAMPTZ,
  revoked_at TIMESTAMPTZ,
  revoked_by TEXT
);

ALTER TABLE knowledge_documents DROP CONSTRAINT IF EXISTS knowledge_documents_source_system_check;
ALTER TABLE knowledge_documents ADD CONSTRAINT knowledge_documents_source_system_check
  CHECK (source_system IN ('scout', 'openclaw', 'access-token'));
