ALTER TABLE communication_messages ALTER COLUMN expires_at DROP NOT NULL;
ALTER TABLE communication_messages ADD COLUMN IF NOT EXISTS provider_expires_at TIMESTAMPTZ;

UPDATE communication_messages m SET expires_at=NULL
FROM communication_sources s
WHERE m.owner=s.owner AND m.source_id=s.id AND s.source_type='email'
  AND NOT (s.config ? 'emailCachePeriod') AND NOT m.deleted AND m.expires_at>now()
  AND m.provider_expires_at IS NULL;

UPDATE communication_attachments a SET expires_at=NULL
FROM communication_messages m, communication_sources s
WHERE a.owner=m.owner AND a.message_id=m.id AND m.owner=s.owner AND m.source_id=s.id
  AND s.source_type='email' AND NOT (s.config ? 'emailCachePeriod')
  AND NOT m.deleted AND m.expires_at IS NULL;

UPDATE communication_conversations c SET expires_at=NULL
FROM communication_sources s
WHERE c.owner=s.owner AND c.source_id=s.id AND s.source_type='email'
  AND NOT (s.config ? 'emailCachePeriod') AND NOT c.deleted
  AND EXISTS (SELECT 1 FROM communication_messages m WHERE m.owner=c.owner
    AND m.conversation_id=c.id AND NOT m.deleted AND m.expires_at IS NULL);

UPDATE communication_sources SET config=config || '{"emailCachePeriod":"forever","since":null,"until":null,"retentionDays":null}'::jsonb,
  coverage='PARTIAL',complete=false,updated_at=now()
WHERE source_type='email' AND NOT (config ? 'emailCachePeriod');
