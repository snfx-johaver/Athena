CREATE TABLE IF NOT EXISTS communication_sources (
  id UUID PRIMARY KEY,
  owner TEXT NOT NULL,
  account_id TEXT NOT NULL,
  source_type TEXT NOT NULL CHECK (source_type IN ('email','calendar','contacts','whatsapp','signal')),
  provider TEXT NOT NULL,
  label TEXT NOT NULL,
  implementation TEXT NOT NULL,
  implementation_version TEXT,
  enabled BOOLEAN NOT NULL DEFAULT false,
  connected BOOLEAN NOT NULL DEFAULT true,
  authoritative BOOLEAN NOT NULL DEFAULT false,
  capabilities JSONB NOT NULL DEFAULT '{}',
  config JSONB NOT NULL DEFAULT '{}',
  coverage TEXT NOT NULL DEFAULT 'UNKNOWN' CHECK (coverage IN ('UNKNOWN','PARTIAL','BOUNDED')),
  complete BOOLEAN NOT NULL DEFAULT false,
  earliest_at TIMESTAMPTZ,
  latest_at TIMESTAMPTZ,
  last_success_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (owner, id),
  UNIQUE (owner, account_id, source_type)
);
CREATE INDEX IF NOT EXISTS communication_sources_account ON communication_sources(owner, account_id);

CREATE TABLE IF NOT EXISTS communication_conversations (
  id UUID PRIMARY KEY,
  owner TEXT NOT NULL,
  source_id UUID NOT NULL,
  external_id TEXT NOT NULL,
  conversation_type TEXT NOT NULL DEFAULT 'thread',
  title TEXT NOT NULL DEFAULT '',
  first_at TIMESTAMPTZ,
  latest_at TIMESTAMPTZ,
  revision TEXT,
  deleted BOOLEAN NOT NULL DEFAULT false,
  expires_at TIMESTAMPTZ,
  metadata JSONB NOT NULL DEFAULT '{}',
  UNIQUE (owner, source_id, id),
  UNIQUE (owner, source_id, external_id),
  FOREIGN KEY (owner, source_id) REFERENCES communication_sources(owner,id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS communication_messages (
  id UUID PRIMARY KEY,
  owner TEXT NOT NULL,
  source_id UUID NOT NULL,
  conversation_id UUID,
  external_id TEXT NOT NULL,
  scope TEXT NOT NULL DEFAULT '',
  direction TEXT NOT NULL CHECK (direction IN ('received','sent','unknown','context')),
  sender TEXT NOT NULL DEFAULT '',
  subject TEXT NOT NULL DEFAULT '',
  body TEXT NOT NULL DEFAULT '' CHECK (octet_length(body) <= 262144),
  occurred_at TIMESTAMPTZ NOT NULL,
  revision TEXT,
  reply_reference TEXT,
  provider_url TEXT,
  content_hash TEXT NOT NULL,
  deleted BOOLEAN NOT NULL DEFAULT false,
  deleted_at TIMESTAMPTZ,
  expires_at TIMESTAMPTZ NOT NULL,
  disappearing BOOLEAN NOT NULL DEFAULT false,
  ingested_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  synced_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  provenance JSONB NOT NULL,
  metadata JSONB NOT NULL DEFAULT '{}',
  search_vector TSVECTOR GENERATED ALWAYS AS
    (setweight(to_tsvector('simple', coalesce(subject,'')), 'A') ||
     setweight(to_tsvector('simple', coalesce(body,'')), 'B')) STORED,
  UNIQUE (owner, id),
  UNIQUE (owner, source_id, external_id),
  FOREIGN KEY (owner, source_id) REFERENCES communication_sources(owner,id) ON DELETE CASCADE,
  FOREIGN KEY (owner, source_id, conversation_id) REFERENCES communication_conversations(owner,source_id,id)
);
CREATE INDEX IF NOT EXISTS communication_messages_time ON communication_messages(owner,occurred_at DESC,id DESC);
CREATE INDEX IF NOT EXISTS communication_messages_source ON communication_messages(owner,source_id,scope,occurred_at DESC);
CREATE INDEX IF NOT EXISTS communication_messages_conversation ON communication_messages(owner,conversation_id,occurred_at);
CREATE INDEX IF NOT EXISTS communication_messages_expiry ON communication_messages(expires_at) WHERE NOT deleted;
CREATE INDEX IF NOT EXISTS communication_messages_live ON communication_messages(owner,source_id) WHERE NOT deleted;
CREATE INDEX IF NOT EXISTS communication_messages_search ON communication_messages USING GIN(search_vector);

CREATE TABLE IF NOT EXISTS communication_participants (
  owner TEXT NOT NULL,
  message_id UUID NOT NULL,
  role TEXT NOT NULL,
  identity TEXT NOT NULL,
  display_name TEXT NOT NULL DEFAULT '',
  provider_identity TEXT,
  entity_id UUID,
  PRIMARY KEY (owner,message_id,role,identity),
  FOREIGN KEY (owner,message_id) REFERENCES communication_messages(owner,id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS communication_participants_identity ON communication_participants(owner,identity,message_id);
CREATE INDEX IF NOT EXISTS communication_participants_entity ON communication_participants(owner,entity_id) WHERE entity_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS communication_attachments (
  owner TEXT NOT NULL,
  message_id UUID NOT NULL,
  external_id TEXT NOT NULL,
  filename TEXT NOT NULL DEFAULT '',
  content_type TEXT NOT NULL DEFAULT 'application/octet-stream',
  size BIGINT CHECK (size >= 0),
  inline BOOLEAN NOT NULL DEFAULT false,
  retrieval_reference JSONB NOT NULL DEFAULT '{}',
  content_hash TEXT,
  deleted BOOLEAN NOT NULL DEFAULT false,
  expires_at TIMESTAMPTZ,
  PRIMARY KEY (owner,message_id,external_id),
  FOREIGN KEY (owner,message_id) REFERENCES communication_messages(owner,id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS communication_sync_state (
  owner TEXT NOT NULL,
  source_id UUID NOT NULL,
  scope TEXT NOT NULL DEFAULT '',
  checkpoint JSONB NOT NULL DEFAULT '{}',
  schema_version INTEGER NOT NULL DEFAULT 1,
  status TEXT NOT NULL DEFAULT 'idle',
  error_code TEXT,
  last_attempt_at TIMESTAMPTZ,
  last_success_at TIMESTAMPTZ,
  coverage_start TIMESTAMPTZ,
  coverage_end TIMESTAMPTZ,
  complete BOOLEAN NOT NULL DEFAULT false,
  PRIMARY KEY (owner,source_id,scope),
  FOREIGN KEY (owner,source_id) REFERENCES communication_sources(owner,id) ON DELETE CASCADE
);

-- Explicit identity equivalence only; this is not a second person/address-book store.
-- Keeper is opt-in and its runtime owner namespaces are not Communications account scopes.
CREATE TABLE IF NOT EXISTS communication_identity_links (
  owner TEXT NOT NULL,
  identity TEXT NOT NULL,
  entity_id UUID NOT NULL,
  evidence TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (owner,identity)
);
CREATE INDEX IF NOT EXISTS communication_identity_links_entity ON communication_identity_links(owner,entity_id);
