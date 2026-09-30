-- SNFX Data Migration Schema
-- Target: PostgreSQL 14+ (pgvector optional)
-- This schema is applied IDEMPOTENTLY — works alongside existing social module tables
-- Existing tables: social_users, social_accounts, social_posts, publish_logs, blog_posts

-- Required extensions
CREATE EXTENSION IF NOT EXISTS "uuid-ossp";

-- ============================================================================
-- BASE TABLES the ALTERs below depend on.
--
-- This file used to open straight into the ALTER blocks, on the assumption
-- (line 4) that the social module had already created these tables. That holds
-- for an established database and fails silently on a new one: the ALTER blocks
-- raise `relation "blog_posts" does not exist`, psql without ON_ERROR_STOP exits
-- 0, and the migration reports success having applied nothing. The server then
-- boots and social/db.js creates blog_posts from ITS definition, which at the
-- time had no linkedin_url, author_id or metadata column -- so a fresh
-- deployment ended up with a blog_posts permanently missing the columns added
-- below. metadata is where the post position, the cover image and the reader's
-- inline image gallery live, so all three features were dead on a new install
-- while working fine on an existing one.
-- (social/db.js now carries those three columns too; see the next paragraph.)
--
-- These definitions are copied from social/db.js so the two cannot disagree.
-- Whichever runs first wins and the other no-ops, which is what IF NOT EXISTS
-- is for; on an established database both are no-ops and nothing changes.
--
-- The three columns the ALTER block below adds are now ALSO in social/db.js's
-- CREATE, with the same ALTERs after it, so both paths reach the same end
-- state whichever one gets there first. The base CREATE here is deliberately
-- left minimal: the ALTER block is what a database created by the OLD db.js
-- definition needs, and it must keep working on exactly that database.
-- ============================================================================
CREATE TABLE IF NOT EXISTS social_users (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  session_username VARCHAR(255) UNIQUE NOT NULL,
  display_name VARCHAR(255),
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS blog_posts (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  user_id UUID REFERENCES social_users(id) ON DELETE SET NULL,
  title VARCHAR(500) NOT NULL,
  slug VARCHAR(500) UNIQUE,
  excerpt TEXT,
  content TEXT,
  published BOOLEAN DEFAULT false,
  published_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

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
    CREATE INDEX IF NOT EXISTS idx_embeddings_source ON embeddings(source_type, source_id);
    CREATE INDEX IF NOT EXISTS idx_embeddings_compatibility
      ON embeddings(source_type, embedding_model, embedding_dimensions, visibility);
  END IF;
END $$;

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

-- ============================================================================
-- >>> FROST COMMAND CENTER BEGIN
-- Private cockpit surfaced in the "Command" section of the site.
--
-- Split of responsibility:
--   STRUCTURE (agents, tab order, colours, imagery) is owned by snfx.nl and
--   seeded below. External producers never define it.
--   CONTENT (boards) is pushed in by Microsoft Scout via POST /api/frost/boards.
--
-- This block is delimited by the BEGIN/END markers because server.js extracts
-- and applies it on boot — schema.sql as a whole is only run by migrate/run.js,
-- so without this the tables would not exist after a plain deploy.
-- ============================================================================
CREATE TABLE IF NOT EXISTS frost_agents (
  key          VARCHAR(40) PRIMARY KEY,
  name         VARCHAR(80) NOT NULL,
  tagline      TEXT DEFAULT '',
  accent_color VARCHAR(20) DEFAULT '#6c63ff',
  image_url    VARCHAR(255) DEFAULT '',
  sort_order   INTEGER DEFAULT 0,
  visible      BOOLEAN DEFAULT TRUE
);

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

CREATE TABLE IF NOT EXISTS frost_board_actions (
  id                 UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  board_slug         VARCHAR(120) NOT NULL REFERENCES frost_boards(slug) ON DELETE CASCADE,
  board_checksum     VARCHAR(64) NOT NULL DEFAULT '',
  item_id            VARCHAR(120) NOT NULL,
  item_label         VARCHAR(300) NOT NULL,
  runtime            VARCHAR(20) NOT NULL CHECK (runtime IN ('scout', 'openclaw')),
  agent_key          VARCHAR(40) NOT NULL DEFAULT '',
  action_type        VARCHAR(20) NOT NULL
                     CHECK (action_type IN ('done', 'dismiss', 'snooze', 'send', 'do_now')),
  capability         VARCHAR(80) NOT NULL,
  action_payload     JSONB NOT NULL DEFAULT '{}'::jsonb,
  authorization_mode VARCHAR(20) NOT NULL
                     CHECK (authorization_mode IN ('feedback', 'prepare', 'execute')),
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

-- ROLE GROUPING. A split role is TWO agent rows that must present as ONE role
-- in the cockpit overview. role_key names that role explicitly.
--
-- It is a stored column rather than something the client derives by stripping
-- '-life', because that suffix is not decoration: it is part of an OpenClaw
-- agent id, and string surgery on an identifier that carries meaning elsewhere
-- mis-groups the first role whose keys do not happen to follow that spelling —
-- silently, and in the direction of showing two identical tiles again.
--
-- Added after the initial ship, so it is an ALTER plus a backfill rather than a
-- column in the CREATE above. An existing deployment must pick it up, and this
-- block is re-applied by server.js on EVERY boot, so both backfills are guarded
-- on `role_key IS NULL`. They fill a gap exactly once and can never stomp a
-- hand-tuned value on a later restart — the same discipline as the
-- DO NOTHING seed below, for the same reason.
ALTER TABLE frost_agents ADD COLUMN IF NOT EXISTS role_key VARCHAR(40);

-- The pair mapping runs FIRST. Order is load-bearing: the generic default below
-- would otherwise claim these four rows as their own roles and the guard would
-- then stop this statement from ever correcting them.
--
-- Enumerated rather than computed, so adding a fifth split role is a visible
-- edit here instead of an emergent property of how someone spelled a key.
UPDATE frost_agents SET role_key = pair.role
FROM (VALUES
  ('nexus-life',    'nexus'),
  ('sentinel-life', 'sentinel'),
  ('forge-life',    'forge'),
  ('keeper-life',   'keeper')
) AS pair(member, role)
WHERE frost_agents.key = pair.member AND frost_agents.role_key IS NULL;

-- Everything else is its own role. An unsplit agent is not a special case; it
-- is a role group of one, which is what keeps the client from needing a
-- "does this agent have a twin" branch in the grouping itself.
UPDATE frost_agents SET role_key = key WHERE role_key IS NULL;

-- Presentation-name migration only. Stable keys and all board relationships
-- remain untouched, and customized text is not overwritten.
UPDATE frost_agents SET
  tagline = REPLACE(tagline, '(Scout)', '(Copilot)')
WHERE (key = 'nexus' AND tagline = 'Daily executive operations - work side (Scout)')
   OR (key = 'sentinel' AND tagline = 'Systems, secrets and boundaries - work side (Scout)')
   OR (key = 'forge' AND tagline = 'Design, creation and innovation - work side (Scout)')
   OR (key = 'keeper' AND tagline = 'Memory and knowledge - work side (Scout)');

-- Council seed. Order mirrors the local cockpit tab strip.
--
-- ON CONFLICT (key) DO NOTHING means this list only ever INSERTS keys the
-- database does not have yet. Editing an existing row here — its name, tagline,
-- colour or sort_order — has NO effect on any database that already has that
-- key. It changes what a FRESH deploy is born with, nothing else. Post-ship
-- changes to a live row are therefore applied by hand, and this seed is then
-- updated to match so a rebuild reproduces the same state.
-- It is deliberately not DO UPDATE: a redeploy must never silently stomp
-- hand-tuned tab ordering.
--
-- SPLIT ROLES AND THE KEY RULE
-- Four Council roles run as two agents in two trust domains: a work-side agent
-- on Scout and a home-side agent on OpenClaw. KEEPER split first; NEXUS,
-- SENTINEL and FORGE followed on 2026-09-17. The rule is the same for all four
-- and is not KEEPER-specific:
--
--   the work side KEEPS its original bare key ('nexus', 'sentinel', 'forge',
--   'keeper') and is renamed for DISPLAY only; the home side gets a new
--   '-life' key.
--
-- That is not cosmetic. frost_boards.agent_key is a plain text column with no
-- foreign key, so changing a work-side key would silently orphan every board
-- already published under it and nothing in the schema would object. The
-- '-life' keys match the OpenClaw agent ids exactly, so Scout's publisher and
-- the OpenClaw runtime agree on one spelling.
--
-- Each pair shares the accent colour and tab image of its role, and sits side
-- by side in sort_order, so a split role still reads as one role in two
-- contexts.
--
-- role_key is spelled out per row so a FRESH deploy is born grouped rather than
-- relying on the backfill above, which only ever sees NULLs.
INSERT INTO frost_agents (key, name, tagline, accent_color, image_url, sort_order, role_key) VALUES
  ('nexus',         'NEXUS WORK',    'Daily executive operations - work side (Copilot)',                                                    '#6c63ff', '/images/frost/nexus-tab.png',     1, 'nexus'),
  ('nexus-life',    'NEXUS LIFE',    'Personal mail and calendar - home side (OpenClaw). No tools yet: no private M365 connector exists.',  '#6c63ff', '/images/frost/nexus-tab.png',     2, 'nexus'),
  ('hub',           'HUB',           'Team leadership and MSX business context',                                                            '#00d4aa', '/images/frost/hub-tab.png',       3, 'hub'),
  ('atlas',         'ATLAS',         'Strategic thinking',                                                                                  '#4a9eff', '/images/frost/atlas-tab.png',     4, 'atlas'),
  ('sentinel',      'SENTINEL WORK', 'Systems, secrets and boundaries - work side (Copilot)',                                               '#ff4757', '/images/frost/sentinel-tab.png',  5, 'sentinel'),
  ('sentinel-life', 'SENTINEL LIFE', 'Systems, secrets and boundaries - home side (OpenClaw)',                                              '#ff4757', '/images/frost/sentinel-tab.png',  6, 'sentinel'),
  ('forge',         'FORGE WORK',    'Design, creation and innovation - work side (Copilot)',                                               '#ff9f43', '/images/frost/forge-tab.png',     7, 'forge'),
  ('forge-life',    'FORGE LIFE',    'Personal projects and home-lab engineering - home side (OpenClaw)',                                   '#ff9f43', '/images/frost/forge-tab.png',     8, 'forge'),
  ('keeper',        'KEEPER WORK',   'Memory and knowledge - work side (Copilot)',                                                          '#a55eea', '/images/frost/keeper-tab.png',    9, 'keeper'),
  ('keeper-life',   'KEEPER LIFE',   'Memory and knowledge - home side (OpenClaw)',                                                         '#a55eea', '/images/frost/keeper-tab.png',   10, 'keeper'),
  ('curator',       'CURATOR',       'Home, media and entertainment',                                                                       '#ff6b9d', '/images/frost/curator-tab.png',  11, 'curator'),
  ('grid',          'GRID',          'Infrastructure and home lab',                                                                         '#26de81', '/images/frost/grid-tab.png',     12, 'grid'),
  ('hearth',        'HEARTH',        'Family and personal life',                                                                            '#fd79a8', '/images/frost/hearth-tab.png',   13, 'hearth')
ON CONFLICT (key) DO NOTHING;
CREATE TABLE IF NOT EXISTS frost_widget_layouts (
  owner_id    VARCHAR(255) PRIMARY KEY,
  revision    INTEGER NOT NULL CHECK (revision > 0),
  layout      JSONB NOT NULL CHECK (jsonb_typeof(layout) = 'object'),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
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

CREATE INDEX IF NOT EXISTS idx_frost_agent_tasks_owner
  ON frost_agent_tasks(owner, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_frost_agent_tasks_status
  ON frost_agent_tasks(status, created_at ASC);
CREATE INDEX IF NOT EXISTS idx_frost_agent_tasks_parent
  ON frost_agent_tasks(parent_task_id);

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
  requested_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  decided_at    TIMESTAMPTZ,
  decided_by    VARCHAR(255),
  CONSTRAINT frost_agent_approvals_status_check
    CHECK (status IN ('pending', 'approved', 'rejected', 'expired'))
);

ALTER TABLE frost_agent_approvals
  ADD COLUMN IF NOT EXISTS source_kind VARCHAR(40);
ALTER TABLE frost_agent_approvals
  ADD COLUMN IF NOT EXISTS source_id TEXT;
ALTER TABLE frost_agent_approvals
  ALTER COLUMN source_id TYPE TEXT;

CREATE INDEX IF NOT EXISTS idx_frost_agent_approvals_task
  ON frost_agent_approvals(task_id, requested_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS idx_frost_agent_approvals_source
  ON frost_agent_approvals(task_id, source_kind, source_id)
  WHERE source_kind IS NOT NULL AND source_id IS NOT NULL;
-- <<< AGENT FABRIC END

-- ============================================================================
-- >>> FROST CHAT HISTORY BEGIN
-- Per-user durable conversations. No existing table is altered or backfilled:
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
  CONSTRAINT frost_chat_conversations_owner_key UNIQUE (id, owner),
  CONSTRAINT frost_chat_conversations_mode_check CHECK (mode IN ('direct', 'agent'))
);

CREATE INDEX IF NOT EXISTS idx_frost_chat_conversations_owner
  ON frost_chat_conversations(owner, updated_at DESC);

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
-- Frost block above is: schema.sql as a whole is only run by migrate/run.js, so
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