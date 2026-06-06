-- SNFX Data Migration Schema
-- Target: PostgreSQL 14+ (pgvector optional)
-- This schema is applied IDEMPOTENTLY — works alongside existing social module tables
-- Existing tables: social_users, social_accounts, social_posts, publish_logs, blog_posts

-- Required extensions
CREATE EXTENSION IF NOT EXISTS "uuid-ossp";

-- ============================================================================
-- ALTER blog_posts: Add columns needed by SNFX that social module didn't create
-- ============================================================================
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='blog_posts' AND column_name='linkedin_url') THEN
    ALTER TABLE blog_posts ADD COLUMN linkedin_url VARCHAR(500) DEFAULT '';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='blog_posts' AND column_name='author_id') THEN
    ALTER TABLE blog_posts ADD COLUMN author_id UUID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='blog_posts' AND column_name='metadata') THEN
    ALTER TABLE blog_posts ADD COLUMN metadata JSONB DEFAULT '{}';
  END IF;
END $$;

-- ============================================================================
-- ALTER social_users: Add password_hash for local auth migration
-- ============================================================================
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='social_users' AND column_name='password_hash') THEN
    ALTER TABLE social_users ADD COLUMN password_hash TEXT;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='social_users' AND column_name='role') THEN
    ALTER TABLE social_users ADD COLUMN role VARCHAR(50) DEFAULT 'admin';
  END IF;
END $$;

-- ============================================================================
-- SCHEDULED JOBS TABLE (new)
-- ============================================================================
CREATE TABLE IF NOT EXISTS scheduled_jobs (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  job_type VARCHAR(100) NOT NULL,
  status VARCHAR(50) DEFAULT 'pending',
  payload JSONB NOT NULL DEFAULT '{}',
  scheduled_at TIMESTAMPTZ,
  started_at TIMESTAMPTZ,
  completed_at TIMESTAMPTZ,
  error_message TEXT,
  attempts INTEGER DEFAULT 0,
  max_attempts INTEGER DEFAULT 3,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_scheduled_jobs_status ON scheduled_jobs(status, scheduled_at);
CREATE INDEX IF NOT EXISTS idx_scheduled_jobs_type ON scheduled_jobs(job_type);

-- ============================================================================
-- CONTENT REVISIONS TABLE (audit trail)
-- ============================================================================
CREATE TABLE IF NOT EXISTS content_revisions (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  source_file VARCHAR(100) NOT NULL,
  revision_number INTEGER NOT NULL,
  content JSONB NOT NULL,
  changed_by VARCHAR(100),
  created_at TIMESTAMPTZ DEFAULT NOW(),
  UNIQUE(source_file, revision_number)
);

CREATE INDEX IF NOT EXISTS idx_content_revisions_file ON content_revisions(source_file, revision_number DESC);

-- ============================================================================
-- MIGRATION LOG TABLE
-- ============================================================================
CREATE TABLE IF NOT EXISTS migration_log (
  id SERIAL PRIMARY KEY,
  migration_name VARCHAR(255) UNIQUE NOT NULL,
  phase VARCHAR(50) NOT NULL,
  records_processed INTEGER DEFAULT 0,
  records_inserted INTEGER DEFAULT 0,
  records_updated INTEGER DEFAULT 0,
  records_skipped INTEGER DEFAULT 0,
  started_at TIMESTAMPTZ DEFAULT NOW(),
  completed_at TIMESTAMPTZ,
  status VARCHAR(50) DEFAULT 'running',
  error_message TEXT
);

-- ============================================================================
-- LOGS TABLE (application logging with auto-retention)
-- ============================================================================
CREATE TABLE IF NOT EXISTS logs (
  id BIGSERIAL PRIMARY KEY,
  level VARCHAR(10) NOT NULL DEFAULT 'info',
  category VARCHAR(30) NOT NULL DEFAULT 'app',
  message TEXT NOT NULL,
  metadata JSONB,
  ip VARCHAR(45),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_logs_created_at ON logs(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_logs_level_cat ON logs(level, category);

-- ============================================================================
-- EMBEDDINGS TABLE (pgvector — optional, skipped if extension unavailable)
-- ============================================================================
-- Applied separately in code only if pgvector extension exists
