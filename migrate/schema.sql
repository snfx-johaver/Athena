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

ALTER TABLE frost_board_actions DROP CONSTRAINT IF EXISTS frost_board_actions_action_type_check;
ALTER TABLE frost_board_actions ADD CONSTRAINT frost_board_actions_action_type_check
  CHECK (action_type IN ('done', 'dismiss', 'snooze', 'reopen', 'send', 'do_now'));
ALTER TABLE frost_board_actions DROP CONSTRAINT IF EXISTS frost_board_actions_status_check;
ALTER TABLE frost_board_actions ADD CONSTRAINT frost_board_actions_status_check
  CHECK (status IN ('queued', 'running', 'completed', 'failed', 'blocked', 'needs_approval', 'cancelled'));

-- One canonical identity may be available in Scout, OpenClaw, or both. Runtime
-- and tool availability are metadata; neither is encoded in the agent name.
-- This roster describes publication domains, not execution permission.
INSERT INTO frost_agents
  (key, role_key, name, tagline, accent_color, image_url, sort_order, runtimes, tools)
VALUES
  ('nexus',    'nexus',    'NEXUS',    'Private and professional email, calendar and schedule management', '#6c63ff', '/images/frost/nexus-tab.png', 1,
    '["scout","openclaw"]', '["Work Microsoft 365","Personal Graph mail/calendar (verification required)","Private briefings"]'),
  ('hub',      'hub',      'HUB',      'Team leadership and MSX business context', '#00d4aa', '/images/frost/hub-tab.png', 2,
    '["scout"]', '["Microsoft 365","Teams"]'),
  ('atlas',    'atlas',    'ATLAS',    'Strategic thinking, insights and long-range direction', '#4a9eff', '/images/frost/atlas-tab.png', 3,
    '["scout"]', '["Strategy","Planning"]'),
  ('sentinel', 'sentinel', 'SENTINEL', 'Systems, secrets and boundaries', '#ff4757', '/images/frost/sentinel-tab.png', 4,
    '["scout","openclaw"]', '["Work security","Home security"]'),
  ('forge',    'forge',    'FORGE',    'Design, creation and innovation', '#ff9f43', '/images/frost/forge-tab.png', 5,
    '["scout","openclaw"]', '["GitHub","Home lab"]'),
  ('keeper',   'keeper',   'KEEPER',   'Memory and knowledge', '#a55eea', '/images/frost/keeper-tab.png', 6,
    '["scout","openclaw"]', '["Work knowledge","Private memory"]'),
  ('curator',  'curator',  'CURATOR',  'Home media and entertainment', '#ff6b9d', '/images/frost/curator-tab.png', 7,
    '["openclaw"]', '["Plex","Radarr","Sonarr","Seerr","SABnzbd"]'),
  ('grid',     'grid',     'GRID',     'Infrastructure and home lab', '#26de81', '/images/frost/grid-tab.png', 8,
    '["openclaw"]', '["Infrastructure","Service monitoring"]'),
  ('hearth',   'hearth',   'HEARTH',   'Family, household and private messaging', '#fd79a8', '/images/frost/hearth-tab.png', 9,
    '["openclaw"]', '["Home Assistant","Family and household state"]'),
  ('aureus',   'aureus',   'AUREUS',   'Protect the base, then compound asymmetric upside', '#d7a93b', '/images/frost/aureus-tab.png', 10,
    '["scout","openclaw"]', '["Private financial sources (verification required)","Work AI-spend status only (protected data unavailable)"]'),
  ('pulse',    'pulse',    'PULSE',    'Sustainable health, performance and longevity', '#e14f9a', '/images/frost/pulse-tab.png', 11,
    '["openclaw"]', '["Home Assistant health/environment sensors","Wearable data (TBD)","Google Health"]'),
  ('envoy',    'envoy',    'ENVOY',    'LinkedIn drafting, public communication and genuine relationships', '#6d8de8', '/images/frost/envoy-tab.png', 12,
    '["scout","openclaw"]', '["Work M365 relationship observation only","Private LinkedIn/public research (verification required)"]')
ON CONFLICT (key) DO UPDATE SET
  role_key = COALESCE(NULLIF(frost_agents.role_key, ''), EXCLUDED.role_key),
  name = EXCLUDED.name,
  tagline = EXCLUDED.tagline,
  accent_color = EXCLUDED.accent_color,
  image_url = EXCLUDED.image_url,
  sort_order = EXCLUDED.sort_order,
  visible = TRUE,
  runtimes = EXCLUDED.runtimes,
  tools = EXCLUDED.tools;

-- Migrate the former OpenClaw aliases without orphaning their boards or queued
-- actions. Source metadata preserves the private segment after the key merge.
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

INSERT INTO frost_boards
  (slug, agent_key, title, summary, body_md, body_html, visibility,
   source_path, category, pinned, sort_order, synopsis, metadata)
VALUES
  ('nexus-private-mandate', 'nexus', 'NEXUS private email and schedule mandate',
   'Personal email/calendar owner; four-tool admission measured, account operations remain untested.',
   E'# NEXUS - Private email and schedule\n\nNEXUS owns personal email, calendar and scheduling through the existing private OpenClaw Graph integration. Work email/calendar remains NEXUS on Scout with separate accounts, credentials and stores.\n\nSupported ownership transfer and exact four-tool admission were verified on 2026-10-11 at 23:46 Europe/Amsterdam: outlook_mail_read, outlook_mail_write, outlook_calendar_read and outlook_calendar_write. This is a dated admission measurement, not proof of current account/token or business-operation success. No mail/calendar business operation was tested. Recheck runtime admission and account access before claiming readiness. Existing send/calendar-write approvals and default-deny scopes remain. HEARTH retains household/family messaging, Home Assistant and unrelated ToDo/OneDrive permissions. No work data or credentials are copied.',
   '<h1>NEXUS - Private email and schedule</h1><p>NEXUS owns personal email, calendar and scheduling in OpenClaw. Work accounts stay in Scout.</p><p>Supported transfer and exact four-tool admission measured 2026-10-11 23:46 Europe/Amsterdam; account/token and business operations remain untested. Existing approvals remain unchanged; household and unrelated Graph tools stay with HEARTH.</p>',
   'private', 'system:council-roster', 'Mandate', TRUE, 1,
   '{"status":"blue","headline":"One email/schedule owner; separate private and work accounts.","items":["Four-tool admission measured; account operation untested","No merged stores or broader permissions"]}',
   '{"producer":"openclaw","action_runtime":"openclaw","trust_domain":"private","profile_board":true}'),
  ('envoy-linkedin-prompt-drafts', 'envoy', 'ENVOY LinkedIn prompt drafts',
   'Authorized reversible LinkedIn draft requests routed from direct SENTINEL prompts.',
   E'# ENVOY LinkedIn prompt drafts\n\nNew owner-authorized local draft requests use ENVOY in an isolated OpenClaw runtime with public sources and canonical voice guidance only. Completion requires transactional private scheduler persistence and row readback. Work context and historical Scout requests are not transferred or replayed. Publishing, sending and scheduling remain prohibited.',
   '<h1>ENVOY LinkedIn prompt drafts</h1><p>New owner-authorized local drafts use isolated ENVOY/OpenClaw public research. Completion requires verified private unscheduled scheduler persistence. Historical Scout work is preserved without transfer or replay. No publishing, sending or scheduling authority.</p>',
   'private', 'system:sentinel-linkedin-route', 'LinkedIn drafts', FALSE, 19,
   '{"status":"blue","headline":"Private unscheduled scheduler drafts.","items":["ENVOY isolated OpenClaw lifecycle","Saved row readback required; no publish or schedule"]}',
   '{"producer":"snfx","action_runtime":"openclaw","trust_domain":"private","prompt_route":"sentinel-linkedin-draft"}'),
  ('atlas-linkedin-prompt-drafts', 'atlas', 'ATLAS LinkedIn prompt drafts',
   'Historical Scout draft-request context; new LinkedIn preparation belongs to private ENVOY.',
   E'# ATLAS LinkedIn prompt drafts\n\nThis board preserves historical Scout draft-request context. New owner-authorized LinkedIn draft requests belong to private ENVOY with public sources only. Historical work requests and their action history are not transferred, replayed or automatically completed. Publishing, sending and scheduling remain prohibited.',
   '<h1>ATLAS LinkedIn prompt drafts</h1><p>Historical Scout draft-request context is retained. New LinkedIn preparation belongs to private ENVOY using public sources only. Existing work requests and action history are not transferred, replayed or automatically completed. No publishing, sending or scheduling authority.</p>',
   'private', 'system:sentinel-linkedin-route', 'LinkedIn drafts', FALSE, 20,
   '{"status":"grey","headline":"Historical work requests retained; no automatic replay.","items":["New requests use private ENVOY","No publish or schedule authority"]}',
   '{"producer":"snfx","action_runtime":"scout","trust_domain":"work","prompt_route":"sentinel-linkedin-draft"}'),
  ('aureus-mandate', 'aureus', 'Aureus mandate',
   'Wealth and capital strategy focused on protecting the base before compounding upside.',
   E'# Aureus\n\nAureus maintains the financial picture across assets, liabilities, cash flow and investments. It challenges unnecessary spending, surfaces concentration and downside risk, and models financial decisions against long-term wealth.\n\nDeclared connectors: ABN-AMRO, credit cards and Fidelity. Connector availability must be verified at runtime.',
   '<h1>Aureus</h1><p>Aureus maintains the financial picture across assets, liabilities, cash flow and investments. It challenges unnecessary spending, surfaces concentration and downside risk, and models financial decisions against long-term wealth.</p><p>Declared connectors: ABN-AMRO, credit cards and Fidelity. Connector availability must be verified at runtime.</p>',
   'private', 'system:council-roster', 'Mandate', TRUE, 0,
   '{"status":"grey","headline":"Under construction: verified wealth and risk sources.","items":["Role mandate, not account or portfolio evidence","Work AI Spend stays in its separate status-only lane"]}',
   '{"producer":"openclaw","action_runtime":"openclaw","trust_domain":"private","profile_board":true}'),
  ('pulse-mandate', 'pulse', 'Pulse mandate',
   'Health, performance and longevity guidance grounded in sustainable habits and professional medical boundaries.',
   E'# Pulse\n\nPulse connects health, sleep, recovery, nutrition, fitness and lifestyle signals into a coherent view of personal wellbeing. It looks for patterns and turns them into practical, sustainable actions.\n\nHome Assistant health and environment sensors and Google Health are declared sources. Wearable data remains TBD.',
   '<h1>Pulse</h1><p>Pulse connects health, sleep, recovery, nutrition, fitness and lifestyle signals into a coherent view of personal wellbeing. It looks for patterns and turns them into practical, sustainable actions.</p><p>Home Assistant health and environment sensors and Google Health are declared sources. Wearable data remains TBD.</p>',
   'private', 'system:council-roster', 'Mandate', TRUE, 0,
   '{"status":"grey","headline":"Under construction: measured wellbeing trends.","items":["Role mandate, not measured wellbeing data","Wearable and other source availability unverified"]}',
   '{"producer":"openclaw","action_runtime":"openclaw","trust_domain":"private","profile_board":true}'),
  ('envoy-work-mandate', 'envoy', 'Envoy work mandate',
   'Work relationship observation only; private ENVOY owns LinkedIn activity.',
   E'# Envoy — Work\n\nThe Scout lane observes permitted work relationships and interactions only. All LinkedIn activity, public-source drafting and private relationship preparation belong to private OpenClaw ENVOY. Work sources and credentials are not exported to that lane. Email/calendar actions remain NEXUS-owned within their existing trust domain.\n\nDeclared observation sources: approved Microsoft 365 People, Outlook and Teams context, where access is verified. This role mandate contains no measured connection, engagement or event data. No publishing, sending, scheduling or new permission is granted.',
   '<h1>Envoy — Work</h1><p>Scout observes permitted work relationships and interactions only. Private OpenClaw ENVOY owns all LinkedIn activity and private relationship preparation. Work context and credentials are not exported; email/calendar remains NEXUS-owned in the same trust domain.</p><p>Approved M365 observation requires verified access. Measured connections, engagement and events are unavailable in this role mandate. No publishing, sending, scheduling or new permission.</p>',
   'private', 'system:council-roster', 'Mandate', TRUE, 0,
   '{"status":"grey","headline":"Under construction: verified work relationship observations.","items":["Scout observation only","All LinkedIn activity remains private ENVOY"]}',
   '{"producer":"scout","action_runtime":"scout","trust_domain":"work","profile_board":true}'),
  ('envoy-private-mandate', 'envoy', 'Envoy private mandate',
   'Public-source-only draft previews and private relationship preparation.',
   E'# Envoy — Private\n\nEnvoy prepares public-source-only LinkedIn previews and private relationship follow-up. Supported envoy-linkedin skill installation and model visibility were verified on 2026-10-11 at 23:48 Europe/Amsterdam; no draft or delivery was tested. The intended Wednesday08:30 replacement remains held until live Scout producer disablement and replacement delivery are confirmed. Recheck current skill eligibility before use. The OpenClaw vault mount remains read-only; no work queue or credentials are copied. Email/calendar actions remain NEXUS-owned in the same trust domain.\n\nPrivate and work sources remain separate. A private preview is not a saved scheduler draft or a public post.',
   '<h1>Envoy — Private</h1><p>Envoy prepares public-source-only LinkedIn previews and private relationship follow-up. Skill installation/model visibility measured 2026-10-11 23:48 Europe/Amsterdam; no draft/delivery test. The intended Wednesday08:30 replacement remains held until live Scout producer disablement and replacement delivery are confirmed. The OpenClaw vault mount remains read-only; no work queue or credentials are copied. Email/calendar actions remain NEXUS-owned in the same trust domain.</p><p>Private and work sources remain separate. A private preview is not a saved scheduler draft or a public post.</p>',
   'private', 'system:council-roster', 'Mandate', TRUE, 1,
   '{"status":"grey","headline":"Under construction: measured private relationship and event sources.","items":["Role mandate, not connection or event evidence","Draft readiness requires an actual transport receipt"]}',
   '{"producer":"openclaw","action_runtime":"openclaw","trust_domain":"private","profile_board":true}')
-- Schema replay must not overwrite producer content/actions or refresh unchanged reports.
ON CONFLICT (slug) DO UPDATE SET
  agent_key = EXCLUDED.agent_key,
  title = EXCLUDED.title,
  summary = EXCLUDED.summary,
  body_md = EXCLUDED.body_md,
  body_html = EXCLUDED.body_html,
  visibility = EXCLUDED.visibility,
  source_path = EXCLUDED.source_path,
  category = EXCLUDED.category,
  pinned = EXCLUDED.pinned,
  sort_order = EXCLUDED.sort_order,
  synopsis = EXCLUDED.synopsis,
  metadata = EXCLUDED.metadata,
  updated_at = NOW()
WHERE frost_boards.source_path = EXCLUDED.source_path
  AND NOT (COALESCE(frost_boards.metadata, '{}'::jsonb) ? 'action_items')
  AND ROW(frost_boards.agent_key, frost_boards.title, frost_boards.summary,
    frost_boards.body_md, frost_boards.body_html, frost_boards.visibility,
    frost_boards.category, frost_boards.pinned, frost_boards.sort_order,
    frost_boards.synopsis, frost_boards.metadata)
  IS DISTINCT FROM ROW(EXCLUDED.agent_key, EXCLUDED.title, EXCLUDED.summary,
    EXCLUDED.body_md, EXCLUDED.body_html, EXCLUDED.visibility,
    EXCLUDED.category, EXCLUDED.pinned, EXCLUDED.sort_order,
    EXCLUDED.synopsis, EXCLUDED.metadata);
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

CREATE UNIQUE INDEX IF NOT EXISTS idx_frost_native_turn_identity
  ON frost_agent_tasks(owner, correlation_id)
  WHERE repository_context->'nativeAgent'->>'origin' = 'openclaw-native-v1';
CREATE UNIQUE INDEX IF NOT EXISTS idx_frost_native_conversation_active
  ON frost_agent_tasks(owner, (repository_context->'nativeAgent'->>'conversationId'))
  WHERE repository_context->'nativeAgent'->>'origin' = 'openclaw-native-v1'
    AND status IN ('queued', 'running', 'delegated', 'waiting_for_approval', 'cancellation_requested');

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
  CONSTRAINT frost_chat_conversations_owner_key UNIQUE (id, owner),
  CONSTRAINT frost_chat_conversations_mode_check CHECK (mode IN ('direct', 'agent'))
);

CREATE INDEX IF NOT EXISTS idx_frost_chat_conversations_owner
  ON frost_chat_conversations(owner, updated_at DESC);

ALTER TABLE frost_chat_conversations ADD COLUMN IF NOT EXISTS model VARCHAR(200) NOT NULL DEFAULT '';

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