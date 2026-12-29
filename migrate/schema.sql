-- SNFX Data Migration Schema
-- Target: PostgreSQL 14+ (pgvector optional)
-- This schema is applied IDEMPOTENTLY — works alongside existing social module tables
-- Existing tables: social_users, social_accounts, social_posts, publish_logs, blog_posts

-- Required extensions
CREATE EXTENSION IF NOT EXISTS "uuid-ossp";

-- Shared sections are also applied by social/db.js on boot, in its original
-- dependency order. Explicit markers isolate only social DDL, not platform
-- provisioning. Keep the upgrades for databases created by older releases.
-- >>> SOCIAL USERS BEGIN
CREATE TABLE IF NOT EXISTS social_users (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  session_username VARCHAR(255) UNIQUE NOT NULL,
  display_name VARCHAR(255),
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);
-- <<< SOCIAL USERS END

-- >>> SOCIAL READER BEGIN
CREATE TABLE IF NOT EXISTS reader_operation_receipts (
  user_id UUID NOT NULL REFERENCES social_users(id) ON DELETE CASCADE,
  operation_id UUID NOT NULL,
  fingerprint TEXT NOT NULL,
  status INTEGER,
  response JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (user_id, operation_id)
);
CREATE TABLE IF NOT EXISTS reader_feeds (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  user_id UUID NOT NULL REFERENCES social_users(id) ON DELETE CASCADE,
  url TEXT NOT NULL,
  title TEXT NOT NULL,
  folder TEXT NOT NULL DEFAULT '',
  auto_refresh BOOLEAN NOT NULL DEFAULT false,
  last_attempt_at TIMESTAMPTZ,
  last_error TEXT NOT NULL DEFAULT '',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (user_id, url)
);
CREATE TABLE IF NOT EXISTS reader_entries (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  feed_id UUID NOT NULL REFERENCES reader_feeds(id) ON DELETE CASCADE,
  entry_key TEXT NOT NULL,
  title TEXT NOT NULL,
  url TEXT NOT NULL DEFAULT '',
  content TEXT NOT NULL DEFAULT '',
  full_content TEXT NOT NULL DEFAULT '',
  image_url TEXT NOT NULL DEFAULT '',
  audio_url TEXT NOT NULL DEFAULT '',
  audio_position REAL NOT NULL DEFAULT 0 CHECK (audio_position >= 0),
  audio_revision INTEGER NOT NULL DEFAULT 0,
  published_at TIMESTAMPTZ,
  is_read BOOLEAN NOT NULL DEFAULT false,
  is_saved BOOLEAN NOT NULL DEFAULT false,
  progress REAL NOT NULL DEFAULT 0 CHECK (progress >= 0 AND progress <= 1),
  revision INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (feed_id, entry_key)
);
CREATE INDEX IF NOT EXISTS idx_reader_entries_feed ON reader_entries (feed_id, published_at DESC);
ALTER TABLE reader_feeds ADD COLUMN IF NOT EXISTS folder TEXT NOT NULL DEFAULT '';
ALTER TABLE reader_feeds ADD COLUMN IF NOT EXISTS source_type TEXT NOT NULL DEFAULT 'feed'
  CHECK (source_type IN ('feed', 'saved'));
ALTER TABLE reader_feeds ADD COLUMN IF NOT EXISTS auto_refresh BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE reader_feeds ADD COLUMN IF NOT EXISTS fulltext_policy TEXT NOT NULL DEFAULT 'on_demand'
  CHECK (fulltext_policy IN ('rss_only', 'on_demand', 'always'));
ALTER TABLE reader_feeds ADD COLUMN IF NOT EXISTS last_attempt_at TIMESTAMPTZ;
ALTER TABLE reader_feeds ADD COLUMN IF NOT EXISTS last_error TEXT NOT NULL DEFAULT '';
ALTER TABLE reader_feeds ADD COLUMN IF NOT EXISTS kind TEXT NOT NULL DEFAULT 'article'
  CHECK (kind IN ('article', 'podcast', 'youtube'));
ALTER TABLE reader_feeds ADD COLUMN IF NOT EXISTS kind_source TEXT NOT NULL DEFAULT 'legacy'
  CHECK (kind_source IN ('auto', 'manual', 'legacy'));
ALTER TABLE reader_feeds ADD COLUMN IF NOT EXISTS publisher_title TEXT NOT NULL DEFAULT '';
UPDATE reader_feeds SET publisher_title = title WHERE publisher_title = '';
ALTER TABLE reader_feeds ADD COLUMN IF NOT EXISTS title_override TEXT;
ALTER TABLE reader_feeds ADD COLUMN IF NOT EXISTS source_color TEXT NOT NULL DEFAULT '';
ALTER TABLE reader_feeds ADD COLUMN IF NOT EXISTS source_rules JSONB NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE reader_feeds ADD COLUMN IF NOT EXISTS source_revision INTEGER NOT NULL DEFAULT 0;
ALTER TABLE reader_feeds ADD COLUMN IF NOT EXISTS rules_blocked INTEGER NOT NULL DEFAULT 0;
ALTER TABLE reader_feeds ADD COLUMN IF NOT EXISTS rules_muted INTEGER NOT NULL DEFAULT 0;
ALTER TABLE reader_entries ADD COLUMN IF NOT EXISTS is_saved BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE reader_entries ADD COLUMN IF NOT EXISTS source_visibility TEXT NOT NULL DEFAULT 'normal'
  CHECK (source_visibility IN ('normal', 'muted', 'blocked'));
ALTER TABLE reader_entries ADD COLUMN IF NOT EXISTS progress REAL NOT NULL DEFAULT 0
  CHECK (progress >= 0 AND progress <= 1);
ALTER TABLE reader_entries ADD COLUMN IF NOT EXISTS revision INTEGER NOT NULL DEFAULT 0;
ALTER TABLE reader_entries ADD COLUMN IF NOT EXISTS full_content TEXT NOT NULL DEFAULT '';
ALTER TABLE reader_entries ADD COLUMN IF NOT EXISTS content_rich JSONB;
ALTER TABLE reader_entries ADD COLUMN IF NOT EXISTS full_content_rich JSONB;
ALTER TABLE reader_entries ADD COLUMN IF NOT EXISTS fulltext_error TEXT NOT NULL DEFAULT '';
ALTER TABLE reader_entries ADD COLUMN IF NOT EXISTS fulltext_attempt_at TIMESTAMPTZ;
ALTER TABLE reader_entries ADD COLUMN IF NOT EXISTS fulltext_source_url TEXT NOT NULL DEFAULT '';
ALTER TABLE reader_entries ADD COLUMN IF NOT EXISTS author_name TEXT NOT NULL DEFAULT '';
ALTER TABLE reader_entries ADD COLUMN IF NOT EXISTS author_url TEXT NOT NULL DEFAULT '';
ALTER TABLE reader_entries ADD COLUMN IF NOT EXISTS discussion_url TEXT NOT NULL DEFAULT '';
CREATE INDEX IF NOT EXISTS idx_reader_entries_search ON reader_entries
  USING GIN (to_tsvector('simple'::regconfig, title || ' ' || content || ' ' || full_content));
CREATE INDEX IF NOT EXISTS idx_reader_feeds_search ON reader_feeds
  USING GIN (to_tsvector('simple'::regconfig, title));
ALTER TABLE reader_entries ADD COLUMN IF NOT EXISTS image_url TEXT NOT NULL DEFAULT '';
ALTER TABLE reader_entries ADD COLUMN IF NOT EXISTS audio_url TEXT NOT NULL DEFAULT '';
ALTER TABLE reader_entries ADD COLUMN IF NOT EXISTS media_kind TEXT NOT NULL DEFAULT 'article'
  CHECK (media_kind IN ('article', 'audio', 'video'));
ALTER TABLE reader_entries ADD COLUMN IF NOT EXISTS audio_position REAL NOT NULL DEFAULT 0 CHECK (audio_position >= 0);
ALTER TABLE reader_entries ADD COLUMN IF NOT EXISTS audio_revision INTEGER NOT NULL DEFAULT 0;
ALTER TABLE reader_entries ADD COLUMN IF NOT EXISTS reading_position JSONB;
ALTER TABLE reader_entries ADD COLUMN IF NOT EXISTS position_updated_at TIMESTAMPTZ;
ALTER TABLE reader_entries ADD COLUMN IF NOT EXISTS position_device TEXT NOT NULL DEFAULT '';
ALTER TABLE reader_entries ADD COLUMN IF NOT EXISTS read_at TIMESTAMPTZ;
ALTER TABLE reader_entries ADD COLUMN IF NOT EXISTS arrival_seq BIGSERIAL;
ALTER TABLE reader_entries ADD COLUMN IF NOT EXISTS podcast_state TEXT NOT NULL DEFAULT 'library'
  CHECK (podcast_state IN ('new', 'library', 'played', 'skipped'));
ALTER TABLE reader_entries ADD COLUMN IF NOT EXISTS podcast_state_revision INTEGER NOT NULL DEFAULT 0;
ALTER TABLE reader_entries ADD COLUMN IF NOT EXISTS podcast_new_until TIMESTAMPTZ;
CREATE INDEX IF NOT EXISTS idx_reader_entries_podcast_new ON reader_entries (created_at, feed_id) WHERE podcast_state = 'new';
CREATE UNIQUE INDEX IF NOT EXISTS idx_reader_entries_arrival_seq ON reader_entries (arrival_seq);
CREATE TABLE IF NOT EXISTS reader_story_annotations (
  id UUID PRIMARY KEY,
  entry_id UUID NOT NULL REFERENCES reader_entries(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('bookmark', 'highlight', 'note')),
  body TEXT NOT NULL DEFAULT '' CHECK (length(body) <= 5000),
  quote TEXT NOT NULL DEFAULT '' CHECK (length(quote) <= 10000),
  color TEXT NOT NULL DEFAULT 'yellow',
  anchor JSONB NOT NULL,
  creation_hash TEXT NOT NULL,
  revision INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  deleted_at TIMESTAMPTZ
);
ALTER TABLE reader_story_annotations ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ;
CREATE INDEX IF NOT EXISTS idx_reader_story_annotations_entry ON reader_story_annotations (entry_id, created_at DESC, id);
UPDATE reader_entries SET media_kind = 'audio' WHERE media_kind = 'article' AND audio_url <> '';
UPDATE reader_entries SET media_kind = 'video' WHERE media_kind = 'article'
  AND url ~* '^https?://(www\.|m\.|music\.)?(youtube\.com|youtu\.be)/';
CREATE TABLE IF NOT EXISTS reader_podcast_queue (
  user_id UUID NOT NULL REFERENCES social_users(id) ON DELETE CASCADE,
  entry_id UUID NOT NULL REFERENCES reader_entries(id) ON DELETE CASCADE,
  added_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (user_id, entry_id)
);
ALTER TABLE reader_podcast_queue ADD COLUMN IF NOT EXISTS position BIGINT;
WITH ranked AS (
  SELECT user_id, entry_id, ROW_NUMBER() OVER (PARTITION BY user_id ORDER BY added_at, entry_id) AS position
  FROM reader_podcast_queue
)
UPDATE reader_podcast_queue q SET position = ranked.position FROM ranked
  WHERE q.user_id = ranked.user_id AND q.entry_id = ranked.entry_id AND q.position IS NULL;
ALTER TABLE reader_podcast_queue ALTER COLUMN position SET NOT NULL;
CREATE TABLE IF NOT EXISTS reader_podcast_queue_revisions (
  user_id UUID PRIMARY KEY REFERENCES social_users(id) ON DELETE CASCADE,
  revision INTEGER NOT NULL DEFAULT 0
);
UPDATE reader_entries e SET podcast_state = 'library', podcast_state_revision = podcast_state_revision + 1
  FROM reader_podcast_queue q WHERE q.entry_id = e.id AND e.podcast_state = 'new';
CREATE TABLE IF NOT EXISTS reader_podcast_sweeps (
  user_id UUID PRIMARY KEY REFERENCES social_users(id) ON DELETE CASCADE,
  id UUID NOT NULL UNIQUE DEFAULT uuid_generate_v4(),
  changes JSONB NOT NULL,
  swept_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ NOT NULL,
  consumed_at TIMESTAMPTZ
);
CREATE TABLE IF NOT EXISTS reader_show_media_settings (
  feed_id UUID PRIMARY KEY REFERENCES reader_feeds(id) ON DELETE CASCADE,
  arrival TEXT NOT NULL DEFAULT 'new' CHECK (arrival IN ('up_next', 'new', 'library')),
  play_order TEXT NOT NULL DEFAULT 'newest' CHECK (play_order IN ('newest', 'oldest')),
  speed REAL NOT NULL DEFAULT 1 CHECK (speed >= 0.5 AND speed <= 3),
  skip_intro INTEGER NOT NULL DEFAULT 0 CHECK (skip_intro BETWEEN 0 AND 600),
  skip_outro INTEGER NOT NULL DEFAULT 0 CHECK (skip_outro BETWEEN 0 AND 600),
  keep_downloads TEXT NOT NULL DEFAULT 'latest2' CHECK (keep_downloads IN ('none', 'latest2', 'queue')),
  skip_sponsors BOOLEAN NOT NULL DEFAULT true,
  allow_shorts BOOLEAN NOT NULL DEFAULT false,
  position INTEGER NOT NULL DEFAULT 0 CHECK (position >= 0),
  trim_silence TEXT NOT NULL DEFAULT '' CHECK (trim_silence IN ('', 'on', 'off')),
  voice_boost TEXT NOT NULL DEFAULT '' CHECK (voice_boost IN ('', 'on', 'off')),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS reader_watch_state (
  entry_id UUID PRIMARY KEY REFERENCES reader_entries(id) ON DELETE CASCADE,
  saved BOOLEAN NOT NULL DEFAULT false,
  position_seconds DOUBLE PRECISION NOT NULL DEFAULT 0 CHECK (position_seconds BETWEEN 0 AND 604800),
  duration_seconds DOUBLE PRECISION NOT NULL DEFAULT 0 CHECK (duration_seconds BETWEEN 0 AND 604800),
  watched_at TIMESTAMPTZ,
  revision INTEGER NOT NULL DEFAULT 0 CHECK (revision >= 0)
);
CREATE TABLE IF NOT EXISTS reader_editions (
  user_id UUID NOT NULL REFERENCES social_users(id) ON DELETE CASCADE,
  edition_date DATE NOT NULL,
  entry_ids UUID[] NOT NULL,
  PRIMARY KEY (user_id, edition_date)
);
CREATE TABLE IF NOT EXISTS reader_issues (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  issue_order BIGSERIAL NOT NULL,
  user_id UUID NOT NULL REFERENCES social_users(id) ON DELETE CASCADE,
  edition_date DATE NOT NULL,
  bound_at TIMESTAMPTZ,
  timezone TEXT,
  kind TEXT NOT NULL,
  seed INTEGER NOT NULL,
  cover_entry_id UUID,
  entry_ids UUID[] NOT NULL,
  sections JSONB NOT NULL,
  cards JSONB NOT NULL DEFAULT '{}'::jsonb,
  revision INTEGER NOT NULL DEFAULT 0,
  arrival_watermark BIGINT,
  scheduled_key TEXT,
  legacy_date DATE,
  UNIQUE (user_id, scheduled_key),
  UNIQUE (user_id, legacy_date)
);
ALTER TABLE reader_issues ADD COLUMN IF NOT EXISTS issue_order BIGSERIAL;
ALTER TABLE reader_issues ADD COLUMN IF NOT EXISTS cards JSONB NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE reader_issues ADD COLUMN IF NOT EXISTS ai_note JSONB;
ALTER TABLE reader_issues ADD COLUMN IF NOT EXISTS ai_note_attempt_at TIMESTAMPTZ;
CREATE UNIQUE INDEX IF NOT EXISTS idx_reader_issues_order ON reader_issues (issue_order);
CREATE TABLE IF NOT EXISTS reader_edition_periods (
  user_id UUID NOT NULL REFERENCES social_users(id) ON DELETE CASCADE,
  period_date DATE NOT NULL,
  period TEXT NOT NULL CHECK (period IN ('morning', 'evening')),
  bound_at TIMESTAMPTZ NOT NULL,
  entry_ids UUID[] NOT NULL,
  arrival_watermark BIGINT NOT NULL,
  PRIMARY KEY (user_id, period_date, period)
);
ALTER TABLE reader_editions ADD COLUMN IF NOT EXISTS migrated_issue_id UUID;
INSERT INTO reader_issues
  (id, user_id, edition_date, bound_at, timezone, kind, seed, cover_entry_id, entry_ids, sections, legacy_date)
SELECT uuid_generate_v4(), user_id, edition_date, NULL, NULL, 'legacy', 0,
  entry_ids[1], entry_ids,
  CASE WHEN cardinality(entry_ids) = 0 THEN '[]'::jsonb
    ELSE jsonb_build_array(jsonb_build_object('id', 'legacy', 'title', 'Stories',
      'kind', 'legacy', 'entry_ids', to_jsonb(entry_ids))) END,
  edition_date
FROM reader_editions WHERE migrated_issue_id IS NULL
ON CONFLICT (user_id, legacy_date) DO NOTHING;
UPDATE reader_editions d SET migrated_issue_id = i.id FROM reader_issues i
  WHERE d.migrated_issue_id IS NULL AND i.user_id = d.user_id AND i.legacy_date = d.edition_date;
DELETE FROM reader_issues WHERE id IN (
  SELECT id FROM (
    SELECT id, ROW_NUMBER() OVER (PARTITION BY user_id
      ORDER BY bound_at DESC NULLS LAST, edition_date DESC, issue_order DESC) AS position
    FROM reader_issues
  ) ranked WHERE position > 15
);
CREATE TABLE IF NOT EXISTS reader_held_entries (
  user_id UUID NOT NULL REFERENCES social_users(id) ON DELETE CASCADE,
  entry_id UUID NOT NULL REFERENCES reader_entries(id) ON DELETE CASCADE,
  issue_id UUID NOT NULL,
  section_id TEXT NOT NULL,
  section_title TEXT NOT NULL,
  section_kind TEXT NOT NULL,
  section_index INTEGER NOT NULL,
  position INTEGER NOT NULL,
  release_date DATE NOT NULL,
  PRIMARY KEY (user_id, entry_id)
);
UPDATE reader_feeds f SET kind = 'youtube', kind_source = 'auto'
  WHERE kind_source = 'legacy' AND url ~* '^https?://(www\.)?youtube\.com/feeds/videos\.xml';
UPDATE reader_feeds f SET kind = 'podcast', kind_source = 'auto'
  WHERE kind_source = 'legacy' AND
    (SELECT COUNT(*) FROM reader_entries e WHERE e.feed_id = f.id AND e.audio_url <> '') >= 3 AND
    (SELECT COUNT(*) FROM reader_entries e WHERE e.feed_id = f.id AND e.audio_url <> '') * 5 >=
    (SELECT COUNT(*) FROM reader_entries e WHERE e.feed_id = f.id) * 3;
CREATE TABLE IF NOT EXISTS reader_read_receipts (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  user_id UUID NOT NULL REFERENCES social_users(id) ON DELETE CASCADE,
  changes JSONB NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  consumed_at TIMESTAMPTZ
);
ALTER TABLE reader_read_receipts ADD COLUMN IF NOT EXISTS receipt_kind TEXT NOT NULL DEFAULT 'read';
CREATE INDEX IF NOT EXISTS idx_reader_read_receipts_expiry ON reader_read_receipts (expires_at);
CREATE TABLE IF NOT EXISTS reader_preferences (
  user_id UUID PRIMARY KEY REFERENCES social_users(id) ON DELETE CASCADE,
  preferences JSONB NOT NULL DEFAULT '{}'::jsonb,
  revision INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS reader_ai_clusters (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  user_id UUID NOT NULL REFERENCES social_users(id) ON DELETE CASCADE,
  model TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_reader_ai_clusters_owner ON reader_ai_clusters (user_id);
CREATE TABLE IF NOT EXISTS reader_ai_cluster_members (
  cluster_id UUID NOT NULL REFERENCES reader_ai_clusters(id) ON DELETE CASCADE,
  entry_id UUID NOT NULL REFERENCES reader_entries(id) ON DELETE CASCADE,
  fingerprint TEXT NOT NULL,
  PRIMARY KEY (cluster_id, entry_id)
);
CREATE INDEX IF NOT EXISTS idx_reader_ai_cluster_entry ON reader_ai_cluster_members (entry_id);
CREATE TABLE IF NOT EXISTS reader_ai_group_jobs (
  user_id UUID PRIMARY KEY REFERENCES social_users(id) ON DELETE CASCADE,
  last_attempt_at TIMESTAMPTZ,
  completed_at TIMESTAMPTZ,
  arrival_watermark BIGINT NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS reader_ai_visits (
  user_id UUID PRIMARY KEY REFERENCES social_users(id) ON DELETE CASCADE,
  visited_at TIMESTAMPTZ NOT NULL,
  pending_since TIMESTAMPTZ
);
ALTER TABLE reader_ai_visits ADD COLUMN IF NOT EXISTS pending_since TIMESTAMPTZ;
CREATE TABLE IF NOT EXISTS reader_ai_digests (
  user_id UUID NOT NULL REFERENCES social_users(id) ON DELETE CASCADE,
  since_ms BIGINT NOT NULL,
  digest JSONB NOT NULL,
  fingerprints JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (user_id, since_ms)
);
ALTER TABLE reader_ai_digests ADD COLUMN IF NOT EXISTS fingerprints JSONB NOT NULL DEFAULT '{}'::jsonb;
CREATE TABLE IF NOT EXISTS reader_saved_views (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  user_id UUID NOT NULL REFERENCES social_users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  query TEXT NOT NULL,
  filters JSONB NOT NULL DEFAULT '{}'::jsonb,
  revision INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
ALTER TABLE reader_saved_views ADD COLUMN IF NOT EXISTS filters JSONB NOT NULL DEFAULT '{}'::jsonb;
CREATE INDEX IF NOT EXISTS idx_reader_saved_views_owner ON reader_saved_views (user_id, created_at, id);
CREATE TABLE IF NOT EXISTS reader_books (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  user_id UUID NOT NULL REFERENCES social_users(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  chapters JSONB NOT NULL,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  chapter INTEGER NOT NULL DEFAULT 0,
  progress REAL NOT NULL DEFAULT 0 CHECK (progress >= 0 AND progress <= 1),
  revision INTEGER NOT NULL DEFAULT 0,
  completed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
ALTER TABLE reader_books ADD COLUMN IF NOT EXISTS reading_position JSONB;
ALTER TABLE reader_books ADD COLUMN IF NOT EXISTS position_device TEXT NOT NULL DEFAULT '';
ALTER TABLE reader_books ADD COLUMN IF NOT EXISTS metadata JSONB NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE reader_books ADD COLUMN IF NOT EXISTS completed_at TIMESTAMPTZ;
CREATE UNIQUE INDEX IF NOT EXISTS idx_reader_books_owner_id ON reader_books (user_id, id);
CREATE TABLE IF NOT EXISTS reader_book_notes (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  book_id UUID NOT NULL REFERENCES reader_books(id) ON DELETE CASCADE,
  chapter INTEGER NOT NULL,
  progress REAL NOT NULL CHECK (progress >= 0 AND progress <= 1),
  quote TEXT NOT NULL DEFAULT '',
  annotation_kind TEXT NOT NULL DEFAULT 'highlight',
  body TEXT NOT NULL DEFAULT '',
  anchor JSONB,
  revision INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
ALTER TABLE reader_book_notes ADD COLUMN IF NOT EXISTS annotation_kind TEXT;
UPDATE reader_book_notes SET annotation_kind = CASE WHEN quote = '' THEN 'bookmark' ELSE 'highlight' END
  WHERE annotation_kind IS NULL;
ALTER TABLE reader_book_notes ALTER COLUMN annotation_kind SET DEFAULT 'highlight';
ALTER TABLE reader_book_notes ALTER COLUMN annotation_kind SET NOT NULL;
ALTER TABLE reader_book_notes ADD COLUMN IF NOT EXISTS body TEXT NOT NULL DEFAULT '';
ALTER TABLE reader_book_notes ADD COLUMN IF NOT EXISTS anchor JSONB;
ALTER TABLE reader_book_notes ADD COLUMN IF NOT EXISTS revision INTEGER NOT NULL DEFAULT 0;
CREATE TABLE IF NOT EXISTS reader_book_assets (
  user_id UUID NOT NULL REFERENCES social_users(id) ON DELETE CASCADE,
  book_id UUID NOT NULL,
  asset_id TEXT NOT NULL CHECK (asset_id ~ '^[0-9a-f]{64}$'),
  media_type TEXT NOT NULL CHECK (media_type IN ('image/png', 'image/jpeg', 'image/gif', 'image/webp')),
  data BYTEA NOT NULL CHECK (octet_length(data) <= 2097152),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (book_id, asset_id),
  FOREIGN KEY (user_id, book_id) REFERENCES reader_books(user_id, id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS reader_book_collections (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  user_id UUID NOT NULL REFERENCES social_users(id) ON DELETE CASCADE,
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
  revision INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (user_id, id)
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_reader_book_collections_name
  ON reader_book_collections (user_id, lower(name));
CREATE TABLE IF NOT EXISTS reader_book_collection_items (
  user_id UUID NOT NULL,
  collection_id UUID NOT NULL,
  book_id UUID NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (collection_id, book_id),
  FOREIGN KEY (user_id, collection_id) REFERENCES reader_book_collections(user_id, id) ON DELETE CASCADE,
  FOREIGN KEY (user_id, book_id) REFERENCES reader_books(user_id, id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_reader_book_collection_items_book
  ON reader_book_collection_items (user_id, book_id);
-- <<< SOCIAL READER END

-- >>> SOCIAL BLOG BEGIN
CREATE TABLE IF NOT EXISTS blog_posts (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  user_id UUID REFERENCES social_users(id) ON DELETE SET NULL,
  title VARCHAR(500) NOT NULL,
  slug VARCHAR(500) UNIQUE,
  excerpt TEXT,
  content TEXT,
  published BOOLEAN DEFAULT false,
  published_at TIMESTAMPTZ,
  linkedin_url VARCHAR(500) DEFAULT '',
  author_id UUID,
  metadata JSONB DEFAULT '{}',
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);
-- <<< SOCIAL BLOG END

-- express-session state must survive application container replacement. The
-- table shape matches connect-pg-simple; existing deployments can add it
-- without changing or invalidating any current application data.
CREATE TABLE IF NOT EXISTS user_sessions (
  sid VARCHAR NOT NULL COLLATE "default" PRIMARY KEY,
  sess JSON NOT NULL,
  expire TIMESTAMP(6) NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_user_sessions_expire
  ON user_sessions (expire);

-- pgvector remains optional so a deployment can run the site without RAG.
-- The unbounded vector type is deliberate: compatibility is enforced by the
-- embedding_model + embedding_dimensions predicates, rather than silently
-- treating every configured model as though it emitted 1536 values.
DO $$ BEGIN
  CREATE EXTENSION IF NOT EXISTS "vector";
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'pgvector unavailable; embeddings schema skipped';
END $$;

DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'vector') THEN
-- >>> SOCIAL EMBEDDINGS BEGIN
    CREATE TABLE IF NOT EXISTS embeddings (
      id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
      source_type VARCHAR(50) NOT NULL,
      source_id UUID NOT NULL,
      chunk_index INTEGER DEFAULT 0,
      content TEXT NOT NULL DEFAULT '',
      content_preview TEXT,
      embedding vector NOT NULL,
      embedding_model VARCHAR(200),
      embedding_dimensions INTEGER,
      visibility VARCHAR(20) NOT NULL DEFAULT 'legacy',
      owner_username VARCHAR(255),
      title VARCHAR(500) NOT NULL DEFAULT '',
      slug VARCHAR(500) NOT NULL DEFAULT '',
      source_updated_at TIMESTAMPTZ,
      metadata JSONB DEFAULT '{}',
      created_at TIMESTAMPTZ DEFAULT NOW()
    );
    ALTER TABLE embeddings ALTER COLUMN embedding TYPE vector USING embedding::vector;
    ALTER TABLE embeddings ADD COLUMN IF NOT EXISTS content TEXT NOT NULL DEFAULT '';
    ALTER TABLE embeddings ADD COLUMN IF NOT EXISTS embedding_model VARCHAR(200);
    ALTER TABLE embeddings ADD COLUMN IF NOT EXISTS embedding_dimensions INTEGER;
    ALTER TABLE embeddings ADD COLUMN IF NOT EXISTS visibility VARCHAR(20) NOT NULL DEFAULT 'legacy';
    ALTER TABLE embeddings ADD COLUMN IF NOT EXISTS owner_username VARCHAR(255);
    ALTER TABLE embeddings ADD COLUMN IF NOT EXISTS title VARCHAR(500) NOT NULL DEFAULT '';
    ALTER TABLE embeddings ADD COLUMN IF NOT EXISTS slug VARCHAR(500) NOT NULL DEFAULT '';
    ALTER TABLE embeddings ADD COLUMN IF NOT EXISTS source_updated_at TIMESTAMPTZ;
-- <<< SOCIAL EMBEDDINGS END
-- >>> SOCIAL EMBEDDINGS INDEXES BEGIN
    CREATE INDEX IF NOT EXISTS idx_embeddings_source ON embeddings(source_type, source_id);
    CREATE INDEX IF NOT EXISTS idx_embeddings_compatibility
      ON embeddings(source_type, embedding_model, embedding_dimensions, visibility);
-- <<< SOCIAL EMBEDDINGS INDEXES END
  END IF;
END $$;

-- ============================================================================
-- ALTER blog_posts: Add columns needed by SNFX that social module didn't create
-- ============================================================================
-- >>> SOCIAL BLOG UPGRADE BEGIN
ALTER TABLE blog_posts ADD COLUMN IF NOT EXISTS linkedin_url VARCHAR(500) DEFAULT '';
ALTER TABLE blog_posts ADD COLUMN IF NOT EXISTS author_id UUID;
ALTER TABLE blog_posts ADD COLUMN IF NOT EXISTS metadata JSONB DEFAULT '{}';
-- <<< SOCIAL BLOG UPGRADE END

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

-- ============================================================================
-- >>> FROST COMMAND CENTER BEGIN
-- Private cockpit surfaced in the "Command" section of the site.
--
-- Roles, presentation and reports are instance-owned PostgreSQL data.
-- Never seed personal roles or reports here: this block runs on EVERY boot.
--
-- This block is delimited by the BEGIN/END markers because server.js extracts
-- and applies it on boot — schema.sql as a whole is applied by migrate/platform.js,
-- so without this the tables would not exist after a plain deploy.
-- ============================================================================
CREATE TABLE IF NOT EXISTS frost_agents (
  key          VARCHAR(40) PRIMARY KEY,
  role_key     VARCHAR(40),
  name         VARCHAR(80) NOT NULL,
  tagline      TEXT DEFAULT '',
  accent_color VARCHAR(20) DEFAULT '#6c63ff',
  image_url    VARCHAR(255) DEFAULT '',
  sort_order   INTEGER DEFAULT 0,
  visible      BOOLEAN DEFAULT TRUE,
  runtimes     JSONB DEFAULT '[]'::jsonb,
  tools        JSONB DEFAULT '[]'::jsonb
);

ALTER TABLE frost_agents ADD COLUMN IF NOT EXISTS role_key VARCHAR(40);
ALTER TABLE frost_agents ADD COLUMN IF NOT EXISTS runtimes JSONB DEFAULT '[]'::jsonb;
ALTER TABLE frost_agents ADD COLUMN IF NOT EXISTS tools JSONB DEFAULT '[]'::jsonb;

-- Existing canonical rows predate role_key. Backfill deterministically while
-- leaving any explicit grouping assignment intact.
UPDATE frost_agents
SET role_key = key
WHERE role_key IS NULL OR BTRIM(role_key) = '';

CREATE TABLE IF NOT EXISTS frost_boards (
  id           UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  slug         VARCHAR(120) UNIQUE NOT NULL,
  agent_key    VARCHAR(40),
  title        VARCHAR(300) NOT NULL DEFAULT '',
  summary      TEXT DEFAULT '',
  body_md      TEXT DEFAULT '',
  body_html    TEXT DEFAULT '',
  visibility   VARCHAR(20) NOT NULL DEFAULT 'private',
  source_path  VARCHAR(500) DEFAULT '',
  checksum     VARCHAR(64) DEFAULT '',
  published_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at   TIMESTAMPTZ DEFAULT NOW(),
  metadata     JSONB DEFAULT '{}'
);

CREATE TABLE IF NOT EXISTS knowledge_documents (
  id                UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  source_system     VARCHAR(40) NOT NULL,
  source_key        VARCHAR(240) NOT NULL,
  document_type     VARCHAR(80) NOT NULL DEFAULT 'document',
  agent_key         VARCHAR(40),
  title             VARCHAR(500) NOT NULL DEFAULT '',
  content           TEXT NOT NULL DEFAULT '',
  visibility        VARCHAR(20) NOT NULL DEFAULT 'private',
  trust_domain      VARCHAR(20) NOT NULL,
  source_path       VARCHAR(500) NOT NULL DEFAULT '',
  source_hash       VARCHAR(64) NOT NULL DEFAULT '',
  source_updated_at TIMESTAMPTZ,
  metadata          JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (source_system, source_key),
  CHECK (source_system IN ('scout', 'openclaw')),
  CHECK (trust_domain IN ('work', 'private', 'shared')),
  CHECK (visibility IN ('private', 'public'))
);

CREATE INDEX IF NOT EXISTS idx_knowledge_documents_domain
  ON knowledge_documents (trust_domain, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_knowledge_documents_agent
  ON knowledge_documents (agent_key, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_knowledge_documents_type
  ON knowledge_documents (document_type, updated_at DESC);

-- Board organisation. Added after the initial ship, so these are ALTERs rather
-- than columns in the CREATE above — an existing deployment must pick them up.
ALTER TABLE frost_boards ADD COLUMN IF NOT EXISTS category   VARCHAR(80) DEFAULT '';
ALTER TABLE frost_boards ADD COLUMN IF NOT EXISTS pinned     BOOLEAN DEFAULT FALSE;
ALTER TABLE frost_boards ADD COLUMN IF NOT EXISTS sort_order INTEGER DEFAULT 0;

-- At-a-glance synopsis shown on the index card, so a tab answers "what do I need
-- to know" without opening anything. Validated server-side into a fixed shape
-- ({status, headline, items}) rather than stored as free-form producer JSON —
-- metadata already exists for that and is never rendered.
ALTER TABLE frost_boards ADD COLUMN IF NOT EXISTS synopsis   JSONB DEFAULT '{}'::jsonb;

-- agent_key doubles as the tab key so static tabs (overview, mcp, governance,
-- council-map) can own boards too. Deliberately no FK for that reason.
CREATE INDEX IF NOT EXISTS idx_frost_boards_agent ON frost_boards(agent_key, published_at DESC);
CREATE INDEX IF NOT EXISTS idx_frost_boards_visibility ON frost_boards(visibility);
-- The cockpit lists a single agent's boards in pinned/sort/date order.
CREATE INDEX IF NOT EXISTS idx_frost_boards_order
  ON frost_boards(agent_key, pinned DESC, sort_order ASC, published_at DESC);

CREATE TABLE IF NOT EXISTS frost_grid_findings (
  id              UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  requested_by    VARCHAR(320) NOT NULL,
  idempotency_key UUID NOT NULL,
  source          VARCHAR(40) NOT NULL CHECK (source = 'echo-browser-monitor'),
  kind            VARCHAR(40) NOT NULL CHECK (kind IN ('voice-latency', 'playback-failure', 'voice-service-failure')),
  evidence        JSONB NOT NULL,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (requested_by, idempotency_key)
);
CREATE INDEX IF NOT EXISTS idx_frost_grid_findings_owner
  ON frost_grid_findings(requested_by, created_at DESC);

CREATE TABLE IF NOT EXISTS frost_board_actions (
  id                 UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  board_slug         VARCHAR(120) NOT NULL REFERENCES frost_boards(slug) ON DELETE CASCADE,
  board_checksum     VARCHAR(64) NOT NULL DEFAULT '',
  item_id            VARCHAR(120) NOT NULL,
  item_label         VARCHAR(300) NOT NULL,
  runtime            VARCHAR(20) NOT NULL CHECK (runtime IN ('scout', 'openclaw')),
  agent_key          VARCHAR(40) NOT NULL DEFAULT '',
  action_type        VARCHAR(20) NOT NULL
                     CHECK (action_type IN ('done', 'dismiss', 'snooze', 'reopen', 'send', 'do_now')),
  capability         VARCHAR(80) NOT NULL,
  action_payload     JSONB NOT NULL DEFAULT '{}'::jsonb,
  authorization_mode VARCHAR(20) NOT NULL
                     CHECK (authorization_mode IN ('feedback', 'observe', 'prepare', 'execute')),
  requested_by       VARCHAR(320) NOT NULL,
  idempotency_key    VARCHAR(120) NOT NULL,
  status             VARCHAR(30) NOT NULL DEFAULT 'queued'
                     CHECK (status IN ('queued', 'running', 'completed', 'failed',
                                       'blocked', 'needs_approval')),
  requested_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  not_before         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at         TIMESTAMPTZ NOT NULL,
  claimed_by         VARCHAR(160),
  claimed_at         TIMESTAMPTZ,
  lease_expires_at   TIMESTAMPTZ,
  claim_count        INTEGER NOT NULL DEFAULT 0,
  completed_at       TIMESTAMPTZ,
  receipt            JSONB NOT NULL DEFAULT '{}'::jsonb,
  error              TEXT NOT NULL DEFAULT '',
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (requested_by, idempotency_key)
);

CREATE INDEX IF NOT EXISTS idx_frost_board_actions_owner
  ON frost_board_actions(requested_by, requested_at DESC);
CREATE INDEX IF NOT EXISTS idx_frost_board_actions_claim
  ON frost_board_actions(runtime, status, not_before, requested_at);

CREATE TABLE IF NOT EXISTS frost_effects (
  action_id UUID PRIMARY KEY,
  idempotency_key TEXT NOT NULL UNIQUE,
  task_id TEXT,
  tool_call_id TEXT,
  tool TEXT NOT NULL,
  args_hash TEXT NOT NULL,
  guard_hash TEXT,
  state TEXT NOT NULL
    CHECK (state IN ('intended', 'attempting', 'succeeded', 'failed', 'unknown')),
  external_ref TEXT,
  attempt_count INTEGER NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  last_error TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);

ALTER TABLE frost_effects ADD COLUMN IF NOT EXISTS guard_hash TEXT;
ALTER TABLE frost_effects ADD COLUMN IF NOT EXISTS tool_call_id TEXT;

CREATE INDEX IF NOT EXISTS idx_frost_effects_recovery
  ON frost_effects(state, updated_at);

CREATE UNIQUE INDEX IF NOT EXISTS idx_frost_effects_unresolved_guard
  ON frost_effects(COALESCE(task_id, ''), tool, guard_hash)
  WHERE guard_hash IS NOT NULL AND state IN ('intended', 'attempting', 'unknown');

CREATE UNIQUE INDEX IF NOT EXISTS idx_frost_effects_invocation
  ON frost_effects(task_id, tool_call_id) WHERE tool_call_id IS NOT NULL;

CREATE OR REPLACE FUNCTION frost_effects_require_guard() RETURNS trigger AS $$
BEGIN
  IF NEW.guard_hash IS NULL AND NEW.tool IN
    ('calendar.create', 'calendar.update', 'calendar.delete', 'mail.send', 'mail.rsvp') THEN
    RAISE EXCEPTION 'Effect guard required for this tool' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS frost_effects_require_guard ON frost_effects;
CREATE TRIGGER frost_effects_require_guard BEFORE INSERT ON frost_effects
  FOR EACH ROW EXECUTE FUNCTION frost_effects_require_guard();

CREATE TABLE IF NOT EXISTS frost_effect_resolutions (
  action_id UUID PRIMARY KEY REFERENCES frost_effects(action_id),
  previous_state TEXT NOT NULL,
  decision TEXT NOT NULL CHECK (decision IN ('succeeded', 'failed')),
  owner_id UUID NOT NULL,
  owner_username TEXT NOT NULL,
  note TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);

CREATE TABLE IF NOT EXISTS frost_approval_intents (
  id UUID PRIMARY KEY,
  owner_id UUID NOT NULL,
  owner_username TEXT NOT NULL,
  credential_version INTEGER NOT NULL,
  tool TEXT NOT NULL CHECK (tool IN ('twilio.call', 'messaging.send')),
  action JSONB NOT NULL,
  origin JSONB NOT NULL,
  brief_hash TEXT NOT NULL CHECK (brief_hash ~ '^[a-f0-9]{64}$'),
  state TEXT NOT NULL CHECK (state IN ('pending', 'approved', 'denied', 'consumed')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  expires_at TIMESTAMPTZ NOT NULL
);

-- Rows without a session hash never match a session and stay unusable.
ALTER TABLE frost_approval_intents
  ADD COLUMN IF NOT EXISTS session_hash TEXT CHECK (session_hash ~ '^[a-f0-9]{64}$');

CREATE TABLE IF NOT EXISTS frost_approval_receipts (
  intent_id UUID PRIMARY KEY REFERENCES frost_approval_intents(id),
  owner_id UUID NOT NULL,
  brief_hash TEXT NOT NULL CHECK (brief_hash ~ '^[a-f0-9]{64}$'),
  resolver_id UUID NOT NULL CHECK (resolver_id = owner_id),
  resolver_username TEXT NOT NULL,
  resolver_credential_version INTEGER NOT NULL,
  approved_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  consumed_at TIMESTAMPTZ,
  effect_id UUID UNIQUE REFERENCES frost_effects(action_id),
  CHECK ((consumed_at IS NULL) = (effect_id IS NULL))
);

CREATE INDEX IF NOT EXISTS idx_frost_approval_pending
  ON frost_approval_intents(owner_id, expires_at) WHERE state = 'pending';

ALTER TABLE frost_board_actions DROP CONSTRAINT IF EXISTS frost_board_actions_authorization_mode_check;
ALTER TABLE frost_board_actions ADD CONSTRAINT frost_board_actions_authorization_mode_check
  CHECK (authorization_mode IN ('feedback', 'observe', 'prepare', 'execute'));
ALTER TABLE frost_board_actions DROP CONSTRAINT IF EXISTS frost_board_actions_action_type_check;
ALTER TABLE frost_board_actions ADD CONSTRAINT frost_board_actions_action_type_check
  CHECK (action_type IN ('done', 'dismiss', 'snooze', 'reopen', 'send', 'do_now'));
ALTER TABLE frost_board_actions DROP CONSTRAINT IF EXISTS frost_board_actions_status_check;
ALTER TABLE frost_board_actions ADD CONSTRAINT frost_board_actions_status_check
  CHECK (status IN ('queued', 'running', 'completed', 'failed', 'blocked', 'needs_approval', 'cancelled'));

-- One-time legacy instance migration. Existing Council rows ARE the instance
-- configuration: do not reinsert absent rows or overwrite presentation on boot.
CREATE TABLE IF NOT EXISTS athena_board_migrations (
  key TEXT PRIMARY KEY,
  applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
DO $$
BEGIN
IF NOT EXISTS (SELECT 1 FROM athena_board_migrations WHERE key = 'legacy-roles-v1') THEN
UPDATE frost_boards SET
  agent_key = regexp_replace(agent_key, '-life$', ''),
  metadata = COALESCE(metadata, '{}'::jsonb)
    || '{"producer":"openclaw","action_runtime":"openclaw","trust_domain":"private"}'::jsonb
WHERE agent_key IN ('nexus-life', 'sentinel-life', 'forge-life', 'keeper-life');

UPDATE frost_board_actions
SET agent_key = regexp_replace(agent_key, '-life$', '')
WHERE agent_key IN ('nexus-life', 'sentinel-life', 'forge-life', 'keeper-life');

DELETE FROM frost_agents
WHERE key IN ('nexus-life', 'sentinel-life', 'forge-life', 'keeper-life');
INSERT INTO athena_board_migrations(key) VALUES ('legacy-roles-v1');
END IF;
END $$;

ALTER TABLE frost_agents ADD COLUMN IF NOT EXISTS presentation JSONB NOT NULL DEFAULT '{}';
ALTER TABLE frost_boards ADD COLUMN IF NOT EXISTS presentation JSONB NOT NULL DEFAULT '{}';
ALTER TABLE frost_boards ADD COLUMN IF NOT EXISTS history_limit INTEGER NOT NULL DEFAULT 20
  CHECK (history_limit BETWEEN 1 AND 100);
ALTER TABLE frost_boards ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

CREATE TABLE IF NOT EXISTS athena_board_settings (
  key TEXT PRIMARY KEY,
  value JSONB NOT NULL
);
INSERT INTO athena_board_settings(key, value)
SELECT 'presentation', jsonb_build_object('role_label',
  CASE WHEN EXISTS (SELECT 1 FROM frost_agents) THEN 'Council' ELSE 'Roles' END)
ON CONFLICT (key) DO NOTHING;

CREATE TABLE IF NOT EXISTS athena_board_publications (
  id BIGSERIAL PRIMARY KEY,
  board_slug VARCHAR(120) NOT NULL REFERENCES frost_boards(slug) ON DELETE CASCADE,
  received_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  snapshot JSONB NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_athena_board_publications
  ON athena_board_publications(board_slug, id DESC);

-- Snapshot the actual row inside the publishing transaction, including the
-- pre-upgrade publication on its first update. No bootstrap snapshot rewrites
-- existing report content, IDs, checksums or timestamps.
CREATE OR REPLACE FUNCTION athena_capture_board_publication() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND NOT EXISTS (
    SELECT 1 FROM athena_board_publications WHERE board_slug = OLD.slug
  ) THEN
    INSERT INTO athena_board_publications(board_slug, received_at, snapshot)
    VALUES (OLD.slug, COALESCE(OLD.updated_at, NOW()), to_jsonb(OLD) - 'presentation');
  END IF;
  INSERT INTO athena_board_publications(board_slug, snapshot)
    VALUES (NEW.slug, to_jsonb(NEW) - 'presentation');
  DELETE FROM athena_board_publications WHERE board_slug = NEW.slug AND id NOT IN (
    SELECT id FROM athena_board_publications WHERE board_slug = NEW.slug
    ORDER BY id DESC LIMIT NEW.history_limit
  );
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS athena_board_publication ON frost_boards;
CREATE TRIGGER athena_board_publication AFTER INSERT OR UPDATE OF
  body_md, metadata, published_at, checksum ON frost_boards
  FOR EACH ROW EXECUTE FUNCTION athena_capture_board_publication();

-- Retire the four Work products, including embedded history and cascading
-- publication/action rows. Private products and external section reports stay.
DO $$
DECLARE retired_board_ids UUID[];
BEGIN
IF NOT EXISTS (SELECT 1 FROM athena_board_migrations WHERE key = 'private-only-council-v1') THEN
SELECT array_agg(id) INTO retired_board_ids FROM frost_boards
WHERE regexp_replace(agent_key, '-life$', '') IN ('sentinel', 'forge', 'keeper', 'aureus')
  AND (metadata->>'trust_domain' = 'work' OR metadata->>'producer' = 'scout'
    OR metadata->>'action_runtime' = 'scout' OR metadata->>'runtime' = 'scout'
    OR metadata->>'publisher' = 'frost-snfx-board-publisher'
    OR metadata->>'generator' = 'publish-frost-boards'
    OR slug ~ '^scout-(sentinel|forge|keeper|aureus)-'
    OR slug IN ('sentinel-status', 'sentinel-boundary-watch', 'keeper-reflection-digest', 'aureus-ai-spend-work'));
IF to_regclass('embeddings') IS NOT NULL THEN
  DELETE FROM embeddings WHERE source_type = 'frost_board' AND source_id = ANY(retired_board_ids);
END IF;
DELETE FROM frost_boards WHERE id = ANY(retired_board_ids);
DELETE FROM athena_board_publications
WHERE regexp_replace(snapshot->>'agent_key', '-life$', '') IN ('sentinel', 'forge', 'keeper', 'aureus')
  AND (snapshot->'metadata'->>'trust_domain' = 'work'
    OR snapshot->'metadata'->>'producer' = 'scout'
    OR snapshot->'metadata'->>'action_runtime' = 'scout'
    OR snapshot->'metadata'->>'runtime' = 'scout'
    OR snapshot->'metadata'->>'publisher' = 'frost-snfx-board-publisher'
    OR snapshot->'metadata'->>'generator' = 'publish-frost-boards'
    OR snapshot->>'slug' ~ '^scout-(sentinel|forge|keeper|aureus)-'
    OR snapshot->>'slug' IN ('sentinel-status', 'sentinel-boundary-watch', 'keeper-reflection-digest', 'aureus-ai-spend-work'));
INSERT INTO athena_board_migrations(key) VALUES ('private-only-council-v1');
END IF;
END $$;
CREATE TABLE IF NOT EXISTS frost_widget_layouts (
  owner_id    VARCHAR(255) PRIMARY KEY,
  revision    INTEGER NOT NULL CHECK (revision > 0),
  layout      JSONB NOT NULL CHECK (jsonb_typeof(layout) = 'object'),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
-- Credentials share one workspace. Retain the former rows as recovery copies.
-- Advance past every old revision so pre-migration tabs cannot overwrite it.
INSERT INTO frost_widget_layouts (owner_id, revision, layout, created_at, updated_at)
SELECT 'instance', (SELECT MAX(revision) + 1 FROM frost_widget_layouts), layout, created_at, updated_at
FROM frost_widget_layouts
WHERE owner_id <> 'instance'
  AND NOT EXISTS (SELECT 1 FROM frost_widget_layouts WHERE owner_id = 'instance')
ORDER BY updated_at DESC, created_at DESC, owner_id
LIMIT 1
ON CONFLICT (owner_id) DO NOTHING;
-- <<< FROST COMMAND CENTER END

-- ============================================================================
-- >>> AGENT FABRIC BEGIN
-- Durable task truth for Frost agent orchestration. PostgreSQL is authoritative;
-- Redis contains dispatch jobs only and is never presented as task state.
-- Every statement is idempotent because server.js applies this block on boot.
-- ============================================================================
CREATE TABLE IF NOT EXISTS frost_agent_tasks (
  id                    UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  owner                 VARCHAR(255) NOT NULL,
  title                 VARCHAR(200) NOT NULL,
  objective              TEXT NOT NULL,
  status                 VARCHAR(40) NOT NULL DEFAULT 'queued',
  runtime_id             VARCHAR(40) NOT NULL,
  agent_id               VARCHAR(80) NOT NULL,
  parent_task_id         UUID REFERENCES frost_agent_tasks(id) ON DELETE SET NULL,
  correlation_id         VARCHAR(100) NOT NULL,
  capability_profiles    JSONB NOT NULL DEFAULT '["conversation-basic"]'::jsonb,
  repository_context     JSONB NOT NULL DEFAULT '{}'::jsonb,
  sensitivity            VARCHAR(40) NOT NULL DEFAULT 'private',
  current_activity       VARCHAR(500) NOT NULL DEFAULT 'Created',
  progress               INTEGER NOT NULL DEFAULT 0 CHECK (progress >= 0 AND progress <= 100),
  result_summary         TEXT,
  error_code             VARCHAR(80),
  cancellation_state     VARCHAR(40),
  created_at             TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  started_at             TIMESTAMPTZ,
  completed_at           TIMESTAMPTZ,
  updated_at             TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT frost_agent_tasks_status_check CHECK (
    status IN (
      'queued', 'running', 'delegated', 'waiting_for_approval',
      'cancellation_requested', 'cancelled', 'completed', 'failed'
    )
  )
);

ALTER TABLE frost_agent_tasks ADD COLUMN IF NOT EXISTS activity_hidden_at TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS idx_frost_agent_tasks_owner
  ON frost_agent_tasks(owner, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_frost_agent_tasks_status
  ON frost_agent_tasks(status, created_at ASC);
CREATE INDEX IF NOT EXISTS idx_frost_agent_tasks_parent
  ON frost_agent_tasks(parent_task_id);

CREATE UNIQUE INDEX IF NOT EXISTS idx_frost_native_turn_identity
  ON frost_agent_tasks(owner, correlation_id)
  WHERE repository_context->'nativeAgent'->>'origin' = 'openclaw-native-v1';
CREATE UNIQUE INDEX IF NOT EXISTS idx_frost_native_session_active
  ON frost_agent_tasks(owner, (COALESCE(repository_context->'nativeAgent'->>'sessionKey',
    'conversation:' || (repository_context->'nativeAgent'->>'conversationId'))))
  WHERE repository_context->'nativeAgent'->>'origin' = 'openclaw-native-v1'
    AND status IN ('queued', 'running', 'delegated', 'waiting_for_approval', 'cancellation_requested');
DROP INDEX IF EXISTS idx_frost_native_conversation_active;

UPDATE frost_agent_tasks
SET agent_id = regexp_replace(agent_id, '-life$', '')
WHERE agent_id IN ('nexus-life', 'sentinel-life', 'forge-life', 'keeper-life');

CREATE TABLE IF NOT EXISTS frost_agent_runs (
  id              UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  task_id         UUID NOT NULL REFERENCES frost_agent_tasks(id) ON DELETE CASCADE,
  runtime_id      VARCHAR(40) NOT NULL,
  status          VARCHAR(40) NOT NULL DEFAULT 'running',
  result_summary  TEXT,
  error_code      VARCHAR(80),
  started_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  completed_at    TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_frost_agent_runs_task
  ON frost_agent_runs(task_id, started_at DESC);

CREATE TABLE IF NOT EXISTS frost_agent_events (
  id            BIGSERIAL PRIMARY KEY,
  task_id       UUID NOT NULL REFERENCES frost_agent_tasks(id) ON DELETE CASCADE,
  event_type    VARCHAR(80) NOT NULL,
  safe_summary  VARCHAR(500) NOT NULL,
  metadata      JSONB NOT NULL DEFAULT '{}'::jsonb,
  sensitivity   VARCHAR(40) NOT NULL DEFAULT 'private',
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_frost_agent_events_task
  ON frost_agent_events(task_id, id ASC);

CREATE TABLE IF NOT EXISTS frost_agent_task_inputs (
  task_id       UUID NOT NULL REFERENCES frost_agent_tasks(id) ON DELETE CASCADE,
  message_id    UUID NOT NULL,
  fingerprint   VARCHAR(64) NOT NULL,
  result        JSONB,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (task_id, message_id)
);

CREATE TABLE IF NOT EXISTS frost_agent_artifacts (
  id            UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  task_id       UUID NOT NULL REFERENCES frost_agent_tasks(id) ON DELETE CASCADE,
  artifact_type VARCHAR(60) NOT NULL,
  title         VARCHAR(200) NOT NULL,
  uri           VARCHAR(1000),
  metadata      JSONB NOT NULL DEFAULT '{}'::jsonb,
  sensitivity   VARCHAR(40) NOT NULL DEFAULT 'private',
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_frost_agent_artifacts_task
  ON frost_agent_artifacts(task_id, created_at ASC);

CREATE TABLE IF NOT EXISTS frost_agent_handoffs (
  id              UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  task_id         UUID NOT NULL REFERENCES frost_agent_tasks(id) ON DELETE CASCADE,
  from_runtime_id VARCHAR(40) NOT NULL,
  to_runtime_id   VARCHAR(40) NOT NULL,
  safe_summary    VARCHAR(500) NOT NULL,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_frost_agent_handoffs_task
  ON frost_agent_handoffs(task_id, created_at ASC);

CREATE TABLE IF NOT EXISTS frost_agent_approvals (
  id            UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  task_id       UUID NOT NULL REFERENCES frost_agent_tasks(id) ON DELETE CASCADE,
  source_kind   VARCHAR(40),
  source_id     TEXT,
  action_type   VARCHAR(80) NOT NULL,
  safe_summary  VARCHAR(500) NOT NULL,
  status        VARCHAR(20) NOT NULL DEFAULT 'pending',
  action_fingerprint CHAR(64),
  metadata      JSONB NOT NULL DEFAULT '{}'::jsonb,
  revision      INTEGER NOT NULL DEFAULT 1,
  expires_at    TIMESTAMPTZ,
  requested_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  decided_at    TIMESTAMPTZ,
  decided_by    VARCHAR(255),
  decision      VARCHAR(20),
  CONSTRAINT frost_agent_approvals_status_check
    CHECK (status IN ('pending', 'resolving', 'approved', 'rejected', 'cancelled', 'expired'))
);

ALTER TABLE frost_agent_approvals
  ADD COLUMN IF NOT EXISTS source_kind VARCHAR(40);
ALTER TABLE frost_agent_approvals
  ADD COLUMN IF NOT EXISTS source_id TEXT;
ALTER TABLE frost_agent_approvals
  ALTER COLUMN source_id TYPE TEXT;
ALTER TABLE frost_agent_approvals
  ADD COLUMN IF NOT EXISTS action_fingerprint CHAR(64);
ALTER TABLE frost_agent_approvals
  ADD COLUMN IF NOT EXISTS metadata JSONB NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE frost_agent_approvals
  ADD COLUMN IF NOT EXISTS revision INTEGER NOT NULL DEFAULT 1;
ALTER TABLE frost_agent_approvals
  ADD COLUMN IF NOT EXISTS expires_at TIMESTAMPTZ;
ALTER TABLE frost_agent_approvals
  ADD COLUMN IF NOT EXISTS decision VARCHAR(20);
ALTER TABLE frost_agent_approvals
  DROP CONSTRAINT IF EXISTS frost_agent_approvals_status_check;
ALTER TABLE frost_agent_approvals
  ADD CONSTRAINT frost_agent_approvals_status_check
    CHECK (status IN ('pending', 'resolving', 'approved', 'rejected', 'cancelled', 'expired'));

UPDATE frost_agent_approvals
SET status = 'expired',
    decision = 'expired',
    decided_at = COALESCE(decided_at, NOW())
WHERE status = 'pending'
  AND (
    action_fingerprint IS NULL
    OR metadata = '{}'::jsonb
  );

CREATE INDEX IF NOT EXISTS idx_frost_agent_approvals_task
  ON frost_agent_approvals(task_id, requested_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS idx_frost_agent_approvals_source
  ON frost_agent_approvals(task_id, source_kind, source_id)
  WHERE source_kind IS NOT NULL AND source_id IS NOT NULL;
-- <<< AGENT FABRIC END

-- >>> FROST TURN EXPERIENCE BEGIN
ALTER TABLE frost_agent_tasks ADD COLUMN IF NOT EXISTS lifecycle_state VARCHAR(40) NOT NULL DEFAULT 'received';
ALTER TABLE frost_agent_tasks ADD COLUMN IF NOT EXISTS verified_result JSONB;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'frost_task_lifecycle_check') THEN
    ALTER TABLE frost_agent_tasks ADD CONSTRAINT frost_task_lifecycle_check CHECK (
      lifecycle_state IN ('received','acknowledged','running','awaiting_result',
        'completed','failed','cancelled','needs_reconciliation')
      AND (lifecycle_state <> 'completed' OR verified_result IS NOT NULL));
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS frost_voice_turns (
  owner VARCHAR(255) NOT NULL,
  turn_id UUID NOT NULL,
  end_of_speech_at TIMESTAMPTZ NOT NULL,
  reconciliation_required BOOLEAN NOT NULL DEFAULT FALSE,
  PRIMARY KEY(owner, turn_id)
);
CREATE TABLE IF NOT EXISTS frost_voice_events (
  id BIGSERIAL PRIMARY KEY,
  owner VARCHAR(255) NOT NULL,
  turn_id UUID NOT NULL,
  audio_item_id VARCHAR(100) NOT NULL,
  item VARCHAR(10) NOT NULL CHECK (item IN ('ack','answer')),
  event VARCHAR(30) NOT NULL CHECK (event IN
    ('end-of-speech','playback-started','playback-ended','playback-error')),
  client_at TIMESTAMPTZ NOT NULL,
  received_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  elapsed_ms DOUBLE PRECISION NOT NULL CHECK (elapsed_ms >= 0),
  UNIQUE(owner, turn_id, audio_item_id, event)
);
CREATE INDEX IF NOT EXISTS frost_voice_events_turn ON frost_voice_events(owner, turn_id, id);

CREATE OR REPLACE FUNCTION frost_verified_task_result(task UUID) RETURNS JSONB LANGUAGE sql STABLE AS $$
  SELECT e.metadata->'nativeOutcome' FROM frost_agent_events e
    JOIN frost_agent_tasks t ON t.id = e.task_id
    WHERE e.task_id = task AND e.event_type = 'task.native_projection'
      AND e.metadata->'nativeOutcome'->>'status' = 'reply_observed'
      AND e.metadata->'nativeOutcome'->>'runId' = t.repository_context->'nativeAgent'->>'runId'
      AND e.metadata->'nativeSubmission'->>'state' = 'terminal'
      AND e.metadata->'nativeOutcome'->>'evidenceSource' IN ('native-chat-final','native-terminal-receipt',
        'stock-requester-completion')
      AND (NOT EXISTS (SELECT 1 FROM frost_agent_events spawn WHERE spawn.task_id = task
          AND spawn.event_type = 'task.progress' AND spawn.metadata->>'tool' = 'sessions_spawn'
          AND spawn.metadata->>'code' = 'tool_result_received')
        OR (e.metadata->'nativeOutcome'->>'evidenceSource' = 'stock-requester-completion'
          AND e.metadata->'nativeOutcome'->'delegation'->>'status' = 'settled'
          AND jsonb_array_length(e.metadata->'nativeOutcome'->'delegation'->'children') > 0
          AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(
            e.metadata->'nativeOutcome'->'delegation'->'children') child
            WHERE child->>'outcome' IS DISTINCT FROM 'completed')))
    ORDER BY e.id DESC LIMIT 1
$$;

CREATE OR REPLACE FUNCTION frost_task_lifecycle() RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status = 'completed' THEN
    NEW.verified_result := COALESCE(NEW.verified_result, frost_verified_task_result(NEW.id));
    NEW.lifecycle_state := CASE WHEN NEW.verified_result IS NOT NULL
      THEN 'completed' ELSE 'needs_reconciliation' END;
  ELSIF NEW.status = 'failed' THEN NEW.lifecycle_state := 'failed';
  ELSIF NEW.status = 'cancelled' THEN NEW.lifecycle_state := 'cancelled';
  ELSIF NEW.error_code IN ('native_submission_unknown','native_continuation_unavailable',
      'native_delegation_unreconciled','native_root_failed_unreconciled','cancellation_unconfirmed')
      OR NEW.current_activity = 'Native outcome unknown; reconciliation required' THEN
    NEW.lifecycle_state := 'needs_reconciliation';
  ELSIF NEW.status IN ('delegated','waiting_for_approval','cancellation_requested') THEN
    NEW.lifecycle_state := 'awaiting_result';
  ELSIF NEW.status = 'running' AND NEW.lifecycle_state NOT IN ('awaiting_result','needs_reconciliation') THEN
    NEW.lifecycle_state := 'running';
  ELSIF NEW.status = 'queued' AND EXISTS (SELECT 1 FROM frost_voice_events
      WHERE owner = NEW.owner AND turn_id::text = NEW.correlation_id
        AND item = 'ack' AND event = 'playback-ended') THEN
    NEW.lifecycle_state := 'acknowledged';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS frost_task_lifecycle_trigger ON frost_agent_tasks;
CREATE TRIGGER frost_task_lifecycle_trigger BEFORE INSERT OR UPDATE OF status, error_code, current_activity, verified_result
  ON frost_agent_tasks FOR EACH ROW EXECUTE FUNCTION frost_task_lifecycle();

CREATE OR REPLACE FUNCTION frost_task_result_event() RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.event_type = 'task.progress' AND NEW.metadata->>'stage' = 'tool'
      AND NEW.metadata->>'code' = 'tool_started' THEN
    UPDATE frost_agent_tasks SET lifecycle_state = 'awaiting_result' WHERE id = NEW.task_id
      AND lifecycle_state IN ('received','acknowledged','running');
  ELSIF NEW.event_type = 'task.reconciliation_required' THEN
    UPDATE frost_agent_tasks SET lifecycle_state = 'needs_reconciliation' WHERE id = NEW.task_id;
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS frost_task_result_event_trigger ON frost_agent_events;
CREATE TRIGGER frost_task_result_event_trigger AFTER INSERT ON frost_agent_events
  FOR EACH ROW EXECUTE FUNCTION frost_task_result_event();
-- <<< FROST TURN EXPERIENCE END

-- ============================================================================
-- >>> FROST CHAT HISTORY BEGIN
-- Per-user durable conversations with a conversation-local model override.
-- historical Agent tasks remain authoritative in frost_agent_tasks and are not
-- rewritten into fictional chat turns.
-- ============================================================================
CREATE TABLE IF NOT EXISTS frost_chat_conversations (
  id          UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  owner       VARCHAR(255) NOT NULL,
  title       VARCHAR(120) NOT NULL,
  mode        VARCHAR(20) NOT NULL DEFAULT 'direct',
  provider    VARCHAR(80) NOT NULL DEFAULT '',
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  archived_at TIMESTAMPTZ,
  CONSTRAINT frost_chat_conversations_owner_key UNIQUE (id, owner),
  CONSTRAINT frost_chat_conversations_mode_check CHECK (mode IN ('direct', 'agent'))
);

CREATE INDEX IF NOT EXISTS idx_frost_chat_conversations_owner
  ON frost_chat_conversations(owner, updated_at DESC);

ALTER TABLE frost_chat_conversations ADD COLUMN IF NOT EXISTS archived_at TIMESTAMPTZ;
ALTER TABLE frost_chat_conversations ADD COLUMN IF NOT EXISTS model VARCHAR(200) NOT NULL DEFAULT '';
ALTER TABLE frost_chat_conversations ADD COLUMN IF NOT EXISTS native_agent_id VARCHAR(80);
ALTER TABLE frost_chat_conversations ADD COLUMN IF NOT EXISTS native_session_key TEXT;
ALTER TABLE frost_chat_conversations ADD COLUMN IF NOT EXISTS native_session_id TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS idx_frost_chat_native_binding
  ON frost_chat_conversations(owner, native_agent_id, native_session_key, native_session_id)
  WHERE native_session_key IS NOT NULL;

CREATE TABLE IF NOT EXISTS frost_chat_messages (
  id               UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  conversation_id  UUID NOT NULL,
  owner             VARCHAR(255) NOT NULL,
  role              VARCHAR(20) NOT NULL,
  content           TEXT NOT NULL,
  metadata          JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT frost_chat_messages_owner_fk
    FOREIGN KEY (conversation_id, owner)
    REFERENCES frost_chat_conversations(id, owner) ON DELETE CASCADE,
  CONSTRAINT frost_chat_messages_role_check CHECK (role IN ('user', 'assistant')),
  CONSTRAINT frost_chat_messages_content_check CHECK (char_length(content) BETWEEN 1 AND 20000)
);

CREATE INDEX IF NOT EXISTS idx_frost_chat_messages_conversation
  ON frost_chat_messages(conversation_id, created_at ASC);
CREATE INDEX IF NOT EXISTS idx_frost_chat_messages_owner
  ON frost_chat_messages(owner, created_at DESC);
-- <<< FROST CHAT HISTORY END

-- ============================================================================
-- >>> SHORT LINKS BEGIN
-- Admin-managed URL shortener. snfx.nl/<slug> redirects to target_url.
--
-- This block is delimited by the BEGIN/END markers for the same reason the
-- Frost block above is: schema.sql as a whole is applied by migrate/platform.js, so
-- server.js extracts and applies this on boot. Without that, a plain
-- `docker compose up -d --build` would ship a shortener whose table does not
-- exist, and every redirect and every admin call would fail against a missing
-- relation. Every statement here must stay idempotent.
--
-- There is deliberately NO per-hit row: no IP, no user-agent, no referrer. A
-- count and a last-used timestamp are what the feature needs, and anything more
-- is visitor data this site has no reason to retain.
-- ============================================================================
CREATE TABLE IF NOT EXISTS short_links (
  id           SERIAL PRIMARY KEY,
  -- UNIQUE is the race guard, and it is the authority rather than the
  -- application check. Two concurrent creates of the same slug must fail loudly
  -- on the second, not produce two rows that redirect to different places.
  slug         TEXT NOT NULL UNIQUE,
  target_url   TEXT NOT NULL,
  note         TEXT,
  enabled      BOOLEAN NOT NULL DEFAULT TRUE,
  hit_count    BIGINT NOT NULL DEFAULT 0,
  -- NULL means "never followed". It must stay nullable: rendering a creation
  -- date or a zero here would make an unused link indistinguishable from one
  -- whose counter failed to load.
  last_used_at TIMESTAMPTZ,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_by   TEXT
);

-- The redirect path looks a link up by slug on every request that reaches it.
-- UNIQUE already creates an index, so this exists only to make the enabled
-- filter part of the same scan.
CREATE INDEX IF NOT EXISTS idx_short_links_enabled ON short_links(slug) WHERE enabled = TRUE;
-- <<< SHORT LINKS END