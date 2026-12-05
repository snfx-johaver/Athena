'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID, createHash } = require('node:crypto');
const { phoneIdentity } = require('./communicationPhoneIdentity.cjs');
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[1-5][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
const TYPES = ['email', 'calendar', 'contacts', 'whatsapp', 'signal'];
const EMAIL_CACHE_PERIODS = Object.freeze({ '6months': 183, '1year': 365, '2years': 730, '3years': 1095, forever: null });
const unexpired = (value, now = Date.now()) => value == null || new Date(value).getTime() > now;
const fail = (code, status = 400) => { throw Object.assign(new Error(code), { code, status }); };
function text(value, max = 2048) {
  if (typeof value !== 'string' || value.length > max || value.includes('\0')) fail('corpus-invalid-text');
  return value;
}
function identity(value) {
  const result = text(value, 500).trim();
  if (!result) fail('corpus-identity-required');
  return result.includes('@') && !result.endsWith('@s.whatsapp.net') && !result.endsWith('@g.us')
    ? result.toLowerCase() : result;
}
function timestamp(value) {
  if (typeof value !== 'string' || !Number.isFinite(Date.parse(value))) fail('corpus-invalid-date');
  return new Date(value).toISOString();
}
function object(value, max = 32768) {
  if (!value || typeof value !== 'object' || Array.isArray(value)
      || Buffer.byteLength(JSON.stringify(value)) > max) fail('corpus-invalid-object');
  return value;
}
function safeUrl(value) {
  if (!value) return null;
  const url = new URL(text(value));
  if (url.protocol !== 'https:' || url.username || url.password) fail('corpus-invalid-url');
  return url.href;
}
function createCommunicationCorpusRepository(pool, { ready = false } = {}) {
  let schema;
  const ensureSchema = () => {
    if (ready) return Promise.resolve();
    schema ||= (async () => {
      for (const name of ['009_communication_corpus.sql', '010_email_cache_period.sql',
        '011_whatsapp_archive_metadata.sql']) {
        await pool.query(await fs.readFile(path.join(__dirname, '..', 'migrate', name), 'utf8'));
      }
    })().catch(error => { schema = null; throw error; });
    return schema;
  };
  async function query(sql, values = []) { await ensureSchema(); return pool.query(sql, values); }
  async function source(owner, id) {
    if (!UUID.test(id)) fail('corpus-invalid-source');
    return (await query('SELECT * FROM communication_sources WHERE owner=$1 AND id=$2', [owner, id])).rows[0] || null;
  }
  async function sources(owner) {
    return (await query(`SELECT s.*, EXISTS(SELECT 1 FROM communication_messages m WHERE m.owner=s.owner
      AND m.source_id=s.id AND NOT m.deleted AND (m.expires_at IS NULL OR m.expires_at>now())) AS has_retained_records,
      COALESCE((SELECT jsonb_agg(jsonb_build_object(
      'scope',y.scope,'status',y.status,'errorCode',y.error_code,'lastAttempt',y.last_attempt_at,
      'lastSuccess',y.last_success_at,'coverageStart',y.coverage_start,'coverageEnd',y.coverage_end,'complete',y.complete))
      FROM communication_sync_state y WHERE y.owner=s.owner AND y.source_id=s.id),'[]') AS sync
      FROM communication_sources s WHERE owner=$1 ORDER BY label,source_type,id`, [owner])).rows;
  }
  async function register(owner, input) {
    text(owner, 255);
    if (!TYPES.includes(input.sourceType)) fail('corpus-invalid-source-type');
    const config = input.sourceType === 'email'
      ? { emailCachePeriod: 'forever', since: null, until: null, retentionDays: null }
      : input.sourceType === 'whatsapp' ? { retentionDays: null } : {};
    const values = [randomUUID(), owner, text(input.accountId), input.sourceType, text(input.provider, 80),
      text(input.label, 500), text(input.implementation, 200), input.version ? text(input.version, 100) : null,
      object(input.capabilities || {}), config];
    return (await query(`INSERT INTO communication_sources
      (id,owner,account_id,source_type,provider,label,implementation,implementation_version,capabilities,config)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) ON CONFLICT(owner,account_id,source_type)
      DO UPDATE SET label=EXCLUDED.label,updated_at=now() RETURNING *`, values)).rows[0];
  }
  async function registerWhatsAppArchive(owner, collectionId) {
    text(owner, 255);
    if (typeof collectionId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(collectionId)) {
      fail('corpus-invalid-archive-collection');
    }
    const accountId = `whatsapp-backup:${collectionId}`;
    const existing = (await query(`SELECT * FROM communication_sources
      WHERE owner=$1 AND account_id=$2 AND source_type='whatsapp'`, [owner, accountId])).rows[0];
    if (existing) {
      if (existing.implementation !== 'athena-whatsapp-backup-archive'
          || existing.config?.whatsappBackupArchive !== true
          || existing.config?.collectionId !== collectionId) fail('corpus-archive-source-conflict', 409);
      return existing;
    }
    return (await query(`INSERT INTO communication_sources
      (id,owner,account_id,source_type,provider,label,implementation,enabled,connected,capabilities,config)
      VALUES ($1,$2,$3,'whatsapp','whatsapp',$4,'athena-whatsapp-backup-archive',false,false,$5,$6)
      RETURNING *`, [randomUUID(), owner, accountId, `WhatsApp backup archive - ${collectionId}`,
      { liveRead: false, ingest: true, stableIds: true, retention: 'ARCHIVE_FOREVER',
        historical: true, method: 'operator-authorized-snapshot-import' },
      { whatsappBackupArchive: true, archiveRetention: 'forever', collectionId, retentionDays: null }])).rows[0];
  }
  async function registerSignalArchive(owner, collectionId) {
    text(owner, 255);
    if (typeof collectionId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(collectionId)) {
      fail('corpus-invalid-archive-collection');
    }
    const accountId = `signal-backup:${collectionId}`;
    const existing = (await query(`SELECT * FROM communication_sources
      WHERE owner=$1 AND account_id=$2 AND source_type='signal'`, [owner, accountId])).rows[0];
    if (existing) {
      if (existing.implementation !== 'athena-signal-backup-archive'
          || existing.config?.signalBackupArchive !== true
          || existing.config?.collectionId !== collectionId) fail('corpus-archive-source-conflict', 409);
      return existing;
    }
    return (await query(`INSERT INTO communication_sources
      (id,owner,account_id,source_type,provider,label,implementation,enabled,connected,capabilities,config)
      VALUES ($1,$2,$3,'signal','signal',$4,'athena-signal-backup-archive',false,false,$5,$6)
      RETURNING *`, [randomUUID(), owner, accountId, `Signal backup archive - ${collectionId}`,
      { liveRead: false, ingest: true, stableIds: true, retention: 'KNOWN',
        historical: true, method: 'operator-authorized-snapshot-import' },
      { signalBackupArchive: true, collectionId, retentionDays: 365 }])).rows[0];
  }
  async function configure(owner, id, config) {
    const allowed = ['enabled', 'since', 'until', 'retentionDays', 'folderId', 'calendarId', 'emailCachePeriod'];
    if (Object.keys(config).some(key => !allowed.includes(key))) fail('corpus-invalid-configuration');
    const current = await source(owner, id);
    if (!current) fail('corpus-source-not-found', 404);
    if (current.config?.whatsappBackupArchive === true
        && (['since', 'until'].some(key => Object.hasOwn(config, key))
          || Object.hasOwn(config, 'retentionDays') && config.retentionDays !== null)) {
      fail('corpus-invalid-configuration');
    }
    const next = { ...current.config, ...config };
    if (config.enabled !== undefined && typeof config.enabled !== 'boolean') fail('corpus-invalid-configuration');
    if (config.emailCachePeriod !== undefined) {
      if (current.source_type !== 'email' || !Object.hasOwn(EMAIL_CACHE_PERIODS, config.emailCachePeriod)
          || ['since', 'until', 'retentionDays'].some(key => Object.hasOwn(config, key))) fail('corpus-invalid-configuration');
      const days = EMAIL_CACHE_PERIODS[config.emailCachePeriod];
      next.since = days === null ? null : new Date(Date.now() - days * 86400000).toISOString();
      next.until = null;
      next.retentionDays = days;
    } else if (current.source_type === 'email'
        && ['since', 'until', 'retentionDays'].some(key => Object.hasOwn(config, key))) {
      next.emailCachePeriod = 'custom';
    }
    const since = next.since ?? (current.source_type === 'email' ? null : new Date(Date.now() - 30 * 86400000).toISOString());
    next.since = since === null ? null : timestamp(since);
    next.until = next.until ? timestamp(next.until) : null;
    if (next.until && next.since && next.until <= next.since) fail('corpus-invalid-date-range');
    if (next.retentionDays === undefined) next.retentionDays =
      ['email', 'whatsapp'].includes(current.source_type) ? null : 365;
    if (!(['email', 'whatsapp'].includes(current.source_type) && next.retentionDays === null)
        && (!Number.isInteger(next.retentionDays) || next.retentionDays < 1 || next.retentionDays > 3650)) fail('corpus-invalid-retention');
    if (next.folderId !== undefined) text(next.folderId);
    if (next.calendarId !== undefined) text(next.calendarId);
    delete next.enabled;
    return (await query(`UPDATE communication_sources SET config=$3,enabled=$4,updated_at=now(),
      coverage='PARTIAL',complete=false WHERE owner=$1 AND id=$2 RETURNING *`,
    [owner, id, next, config.enabled ?? current.enabled])).rows[0];
  }
  async function state(owner, id, scope = '') {
    return (await query('SELECT * FROM communication_sync_state WHERE owner=$1 AND source_id=$2 AND scope=$3',
      [owner, id, scope])).rows[0] || null;
  }
  async function checkpoint(owner, id, scope, value) {
    return (await query(`INSERT INTO communication_sync_state(owner,source_id,scope,checkpoint,status,error_code,
      last_attempt_at,last_success_at,coverage_start,coverage_end,complete) VALUES
      ($1,$2,$3,$4,$5,$6,now(),CASE WHEN $5='error' THEN NULL ELSE now() END,$7,$8,$9)
      ON CONFLICT(owner,source_id,scope) DO UPDATE SET checkpoint=EXCLUDED.checkpoint,status=EXCLUDED.status,
      error_code=EXCLUDED.error_code,last_attempt_at=now(),
      last_success_at=COALESCE(EXCLUDED.last_success_at,communication_sync_state.last_success_at),
      coverage_start=COALESCE(EXCLUDED.coverage_start,communication_sync_state.coverage_start),
      coverage_end=COALESCE(EXCLUDED.coverage_end,communication_sync_state.coverage_end),complete=EXCLUDED.complete RETURNING *`,
    [owner, id, scope, object(value.checkpoint || {}, 262144), value.status || 'partial',
      value.errorCode || null, value.start || null, value.end || null, value.complete === true])).rows[0];
  }
  async function upsert(owner, sourceId, record) {
    const s = await source(owner, sourceId);
    if (!s?.connected || !s.enabled) fail('corpus-source-disabled', 409);
    const externalId = text(record.externalId);
    if (!externalId) fail('corpus-provider-id-required');
    const occurred = timestamp(record.timestamp);
    const now = new Date();
    const retention = ['email', 'whatsapp'].includes(s.source_type) && s.config.retentionDays === null
      ? null : new Date(now.getTime() + (s.config.retentionDays ?? 365) * 86400000).toISOString();
    const archive = s.source_type === 'whatsapp' && s.config?.whatsappBackupArchive === true;
    const providerRetention = archive ? record.provenance?.providerRetention : null;
    const providerExpiry = record.expiresAt ? timestamp(record.expiresAt)
      : providerRetention?.expiresAt ? timestamp(providerRetention.expiresAt) : null;
    const expires = s.source_type === 'whatsapp' && retention === null ? null
      : providerExpiry && retention ? (providerExpiry < retention ? providerExpiry : retention)
        : providerExpiry || retention;
    let disappearing;
    if (archive) {
      disappearing = providerRetention?.known === false ? null : providerRetention?.disappearing === true;
    } else if (s.source_type === 'whatsapp' && record.retentionKnown !== true) {
      disappearing = typeof record.disappearing === 'boolean' ? record.disappearing : null;
    } else disappearing = record.disappearing === true;
    if (s.source_type === 'signal' && (record.retentionKnown !== true
        || record.disappearing === true && !record.expiresAt)) fail('corpus-signal-retention-unknown', 409);
    const body = text(record.text || '', 262144).replace(/\r\n/g, '\n');
    if (Buffer.byteLength(body) > 262144) fail('corpus-body-too-large');
    const revision = record.revision || (Number.isSafeInteger(record.provenance?.editedTimestampMs)
      && record.provenance.editedTimestampMs > 0 ? String(record.provenance.editedTimestampMs) : null);
    const contentHash = createHash('sha256').update(text(record.subject || '', 1000) + '\n' + body).digest('hex');
    const previous = (await query(`SELECT id,deleted,expires_at,provenance,revision,content_hash FROM communication_messages
      WHERE owner=$1 AND source_id=$2 AND external_id=$3`, [owner, sourceId, externalId])).rows[0];
    const messaging = ['signal', 'whatsapp'].includes(s.source_type);
    if (messaging && previous && !record.deleted && unexpired(previous.expires_at, now.getTime())) {
      const historical = ['backup-import', 'provider-history'].includes(record.provenance?.acquisition);
      if (previous.deleted || historical && previous.provenance.acquisition === 'provider-live') {
        return { id: previous.id, externalId, deleted: previous.deleted, preserved: true };
      }
      if (previous.revision && !revision || revision && previous.revision && /^\d{13}$/.test(revision)
          && /^\d{13}$/.test(previous.revision) && revision < previous.revision) {
        return { id: previous.id, externalId, deleted: false, preserved: true };
      }
      if (previous.content_hash !== contentHash && !(revision && previous.revision
          && /^\d{13}$/.test(revision) && /^\d{13}$/.test(previous.revision) && revision > previous.revision)) {
        fail('corpus-messaging-revision-conflict', 409);
      }
    }
    const deleted = Boolean(record.deleted === true || expires && expires <= now.toISOString()
      || previous && !unexpired(previous.expires_at, now.getTime()));
    let conversationId = null;
    if (!deleted && record.conversation?.externalId) {
      const c = record.conversation;
      conversationId = (await query(`INSERT INTO communication_conversations
        (id,owner,source_id,external_id,conversation_type,title,first_at,latest_at,revision,expires_at)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$7,$8,$9) ON CONFLICT(owner,source_id,external_id)
        DO UPDATE SET first_at=LEAST(communication_conversations.first_at,EXCLUDED.first_at),
        latest_at=GREATEST(communication_conversations.latest_at,EXCLUDED.latest_at),title=EXCLUDED.title,
        revision=EXCLUDED.revision,deleted=false,
        expires_at=CASE WHEN communication_conversations.expires_at IS NULL OR EXCLUDED.expires_at IS NULL
          THEN NULL ELSE GREATEST(communication_conversations.expires_at,EXCLUDED.expires_at) END RETURNING id`,
      [randomUUID(), owner, sourceId, text(c.externalId), text(c.type || 'thread', 40),
        text(c.title || record.subject || '', 1000), occurred, c.revision || null, expires])).rows[0].id;
    }
    const subject = text(record.subject || '', 1000);
    const provenance = { ...object(record.provenance || {}), provider: s.provider, sourceId,
      ...(archive || s.config?.signalBackupArchive === true ? { collectionId: s.config.collectionId, accountBinding: 'OPERATOR_ASSIGNED' }
        : { accountId: s.account_id }),
      externalId, observedAt: now.toISOString(), resultOrigin: 'LOCAL_CORPUS' };
    const m = (await query(`INSERT INTO communication_messages
      (id,owner,source_id,conversation_id,external_id,scope,direction,sender,subject,body,occurred_at,
       revision,reply_reference,provider_url,content_hash,deleted,deleted_at,expires_at,disappearing,provenance,metadata,provider_expires_at)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,
        CASE WHEN $16 THEN now() END,$17,$18,$19,$20,$21)
      ON CONFLICT(owner,source_id,external_id) DO UPDATE SET
      conversation_id=EXCLUDED.conversation_id,scope=EXCLUDED.scope,direction=EXCLUDED.direction,
      sender=EXCLUDED.sender,subject=EXCLUDED.subject,body=EXCLUDED.body,occurred_at=EXCLUDED.occurred_at,
      revision=EXCLUDED.revision,reply_reference=EXCLUDED.reply_reference,provider_url=EXCLUDED.provider_url,
      content_hash=EXCLUDED.content_hash,deleted=EXCLUDED.deleted,deleted_at=EXCLUDED.deleted_at,
      expires_at=CASE WHEN communication_messages.expires_at IS NULL THEN EXCLUDED.expires_at
        WHEN EXCLUDED.expires_at IS NULL THEN communication_messages.expires_at
        ELSE LEAST(communication_messages.expires_at,EXCLUDED.expires_at) END,
      provider_expires_at=LEAST(communication_messages.provider_expires_at,EXCLUDED.provider_expires_at),
      disappearing=EXCLUDED.disappearing,provenance=EXCLUDED.provenance,metadata=EXCLUDED.metadata,synced_at=now()
      RETURNING *`, [randomUUID(), owner, sourceId, conversationId, externalId, text(record.scope || ''),
      ['sent','received','context'].includes(record.direction) ? record.direction : 'unknown',
      !deleted && record.sender ? identity(record.sender) : '', deleted ? '' : subject, deleted ? '' : body, occurred,
      revision ? text(revision) : null, !deleted && record.replyReference ? text(record.replyReference) : null,
      deleted ? null : safeUrl(record.providerUrl), deleted ? '' : contentHash,
      deleted, expires, disappearing,
      deleted ? { sourceId, externalId, resultOrigin: 'LOCAL_CORPUS' } : provenance,
      deleted ? {} : object(record.metadata || {}), providerExpiry])).rows[0];
    await query('DELETE FROM communication_participants WHERE owner=$1 AND message_id=$2', [owner, m.id]);
    await query('DELETE FROM communication_attachments WHERE owner=$1 AND message_id=$2', [owner, m.id]);
    if (!deleted && unexpired(m.expires_at, now.getTime())) {
      if (!Array.isArray(record.participants || []) || (record.participants || []).length > 200) fail('corpus-too-many-participants');
      for (const p of record.participants || []) {
        const key = identity(p.identity);
        const role = text(p.role || 'recipient', 40);
        if (!['sender','recipient','cc','bcc','attendee','organizer','group','identity'].includes(role)) fail('corpus-invalid-role');
        await query(`INSERT INTO communication_participants(owner,message_id,role,identity,display_name,provider_identity,entity_id)
          VALUES ($1,$2,$3,$4,$5,$6,(SELECT entity_id FROM communication_identity_links WHERE owner=$1 AND identity=$4))
          ON CONFLICT DO NOTHING`, [owner, m.id, role, key, text(p.name || '', 500), p.providerIdentity ? text(p.providerIdentity) : null]);
      }
      if (!Array.isArray(record.attachments || []) || (record.attachments || []).length > 100) fail('corpus-too-many-attachments');
      for (const a of record.attachments || []) {
        await query(`INSERT INTO communication_attachments(owner,message_id,external_id,filename,content_type,size,inline,
          retrieval_reference,content_hash,expires_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) ON CONFLICT DO NOTHING`,
        [owner, m.id, text(a.id), text(a.name || '', 500), text(a.contentType || 'application/octet-stream', 200),
          Number.isSafeInteger(a.size) && a.size >= 0 ? a.size : null, a.inline === true,
          { sourceId, externalId, scope: record.scope || '', attachmentId: a.id }, a.hash || null, m.expires_at]);
      }
    }
    await query(`UPDATE communication_sources SET earliest_at=LEAST(earliest_at,$3),latest_at=GREATEST(latest_at,$3),
      last_success_at=now(),coverage='PARTIAL',complete=false,updated_at=now() WHERE owner=$1 AND id=$2`,
    [owner, sourceId, occurred]);
    if (deleted) await redact(owner, sourceId, [externalId]);
    return { id: m.id, externalId, deleted };
  }
  async function redact(owner, sourceId, externalIds) {
    if (externalIds && (!Array.isArray(externalIds) || externalIds.length > 200
      || externalIds.some(id => typeof id !== 'string' || !id || id.length > 2048 || id.includes('\0')))) fail('corpus-invalid-deletions');
    const result = await query(`UPDATE communication_messages SET deleted=true,deleted_at=now(),subject='',body='',
      sender='',reply_reference=NULL,provider_url=NULL,metadata='{}',content_hash='',synced_at=now(),
      provenance=jsonb_build_object('sourceId',source_id,'externalId',external_id,'resultOrigin','LOCAL_CORPUS')
      WHERE owner=$1 AND source_id=$2 ${externalIds ? 'AND external_id=ANY($3::text[])' : ''} RETURNING id`,
    [owner, sourceId, ...(externalIds ? [externalIds] : [])]);
    const ids = result.rows.map(row => row.id);
    await query('DELETE FROM communication_participants WHERE owner=$1 AND message_id=ANY($2::uuid[])', [owner, ids]);
    await query('DELETE FROM communication_attachments WHERE owner=$1 AND message_id=ANY($2::uuid[])', [owner, ids]);
    await query(`UPDATE communication_conversations c SET title='',metadata='{}',deleted=true
      WHERE c.owner=$1 AND c.source_id=$2 AND NOT EXISTS(SELECT 1 FROM communication_messages m
      WHERE m.owner=c.owner AND m.conversation_id=c.id AND NOT m.deleted AND (m.expires_at IS NULL OR m.expires_at>now()))`, [owner, sourceId]);
    return result.rowCount;
  }
  async function expire(owner) {
    const due = await query(`SELECT source_id,array_agg(external_id) AS ids FROM
      (SELECT source_id,external_id FROM communication_messages WHERE owner=$1 AND NOT deleted AND expires_at<=now()
       ORDER BY expires_at LIMIT 200) m GROUP BY source_id`, [owner]);
    let count = 0;
    for (const row of due.rows) count += await redact(owner, row.source_id, row.ids);
    await query(`UPDATE communication_conversations SET title='',metadata='{}',deleted=true
      WHERE owner=$1 AND NOT deleted AND expires_at<=now()`, [owner]);
    return count;
  }
  async function disconnect(owner, id) {
    await query('UPDATE communication_sources SET connected=false,enabled=false,complete=false,coverage=$3 WHERE owner=$1 AND id=$2', [owner, id, 'UNKNOWN']);
    await redact(owner, id);
    await query("UPDATE communication_conversations SET title='',metadata='{}',deleted=true WHERE owner=$1 AND source_id=$2", [owner, id]);
    await query('DELETE FROM communication_sync_state WHERE owner=$1 AND source_id=$2', [owner, id]);
  }
  async function link(owner, identities, entityId, evidence) {
    if (!Array.isArray(identities) || !identities.length || identities.length > 20 || !UUID.test(entityId)) fail('corpus-invalid-identity-link');
    if (!text(evidence, 1000).trim()) fail('corpus-link-evidence-required');
    for (const value of identities) {
      const key = identity(value);
      const linked = await query(`INSERT INTO communication_identity_links(owner,identity,entity_id,evidence)
        VALUES ($1,$2,$3,$4) ON CONFLICT(owner,identity) DO UPDATE SET evidence=EXCLUDED.evidence
        WHERE communication_identity_links.entity_id=EXCLUDED.entity_id RETURNING entity_id`, [owner, key, entityId, evidence]);
      if (!linked.rows.length) fail('corpus-identity-conflict', 409);
      await query('UPDATE communication_participants SET entity_id=$3 WHERE owner=$1 AND identity=$2', [owner, key, entityId]);
    }
    return { entityId };
  }
  async function matchContacts(owner, rows, { privateOnly = false } = {}) {
    const requested = new Set(rows.flatMap(row => (row.participants || []).map(p => phoneIdentity(p.identity))).filter(Boolean));
    const contacts = requested.size ? (await query(`SELECT m.id,m.external_id,m.subject,s.account_id,p.identity,p.entity_id
      FROM communication_messages m JOIN communication_sources s ON s.owner=m.owner AND s.id=m.source_id
      JOIN communication_participants p ON p.owner=m.owner AND p.message_id=m.id
      WHERE m.owner=$1 AND s.source_type='contacts' AND s.connected AND NOT m.deleted
      AND (NOT $2::boolean OR (coalesce(s.config->>'trust_domain','private')='private'
        AND coalesce(m.metadata->>'trust_domain','private')='private'
        AND coalesce(m.metadata->>'synthetic','false')<>'true'
        AND coalesce(m.metadata->>'knowledge_discovery_excluded','false')<>'true'))
      AND (m.expires_at IS NULL OR m.expires_at>now()) AND p.role='identity'
      AND p.identity ~ '^(\\+|00)[0-9 ().-]+$' LIMIT 10001`, [owner, privateOnly])).rows : [];
    if (contacts.length > 10000) fail('corpus-contact-match-limit', 413);
    const index = new Map();
    for (const contact of contacts) {
      const key = phoneIdentity(contact.identity);
      if (!requested.has(key)) continue;
      if (!index.has(key)) index.set(key, new Map());
      index.get(key).set(contact.id, { recordId: contact.id, accountId: contact.account_id,
        contactId: contact.external_id, name: contact.subject, entityId: contact.entity_id });
    }
    for (const row of rows) for (const p of row.participants || []) {
      const key = phoneIdentity(p.identity);
      const candidates = [...(index.get(key)?.values() || [])].sort((a, b) => a.recordId.localeCompare(b.recordId));
      p.contactMatch = { status: candidates.length === 1 ? 'MATCHED' : candidates.length ? 'AMBIGUOUS' : 'UNMATCHED',
        normalizedPhone: key, contacts: candidates, basis: 'exact-international-phone',
        coverage: 'Current retained contacts from connected sources only; names never establish identity.' };
    }
    return rows;
  }
  async function search(owner, input) {
    const allowed = ['query','sourceTypes','sourceIds','accountIds','entityId','participant','sender','recipient',
      'after','before','conversationId','direction','limit','cursor','subject','scope'];
    if (Object.keys(input).some(key => !allowed.includes(key))) fail('corpus-invalid-search');
    const limit = input.limit ?? 10;
    if (!Number.isInteger(limit) || limit < 1 || limit > 25) fail('corpus-invalid-limit');
    if (![input.query,input.entityId,input.participant,input.sender,input.recipient,input.after,
      input.conversationId,input.sourceIds?.length,input.accountIds?.length,input.subject].some(Boolean)) fail('corpus-search-filter-required');
    const args = [owner], where = ['m.owner=$1','NOT m.deleted','(m.expires_at IS NULL OR m.expires_at>now())','s.connected'];
    const add = (sql, value) => { args.push(value); where.push(sql.replaceAll('?', '$' + args.length)); };
    for (const [field, column, type] of [['sourceIds','m.source_id','uuid'],['accountIds','s.account_id','text'],['sourceTypes','s.source_type','text']]) {
      if (input[field] !== undefined) {
        if (!Array.isArray(input[field]) || !input[field].length || input[field].length > 20
            || input[field].some(value => typeof value !== 'string' || value.length > 2048
              || type === 'uuid' && !UUID.test(value) || field === 'sourceTypes' && !TYPES.includes(value))) fail('corpus-invalid-filter');
        add(`${column}=ANY(?::${type}[])`, input[field]);
      }
    }
    if (input.query) add("m.search_vector @@ websearch_to_tsquery('simple',?)", text(input.query, 500));
    if (input.subject) add("to_tsvector('simple',m.subject) @@ websearch_to_tsquery('simple',?)", text(input.subject, 500));
    if (input.after) add('m.occurred_at>=?::timestamptz', timestamp(input.after));
    if (input.before) add('m.occurred_at<?::timestamptz', timestamp(input.before));
    if (input.after && input.before && Date.parse(input.after) >= Date.parse(input.before)) fail('corpus-invalid-date-range');
    if (input.conversationId) { if (!UUID.test(input.conversationId)) fail('corpus-invalid-conversation'); add('m.conversation_id=?::uuid', input.conversationId); }
    if (input.scope) add('m.scope=?', text(input.scope));
    if (input.direction) { if (!['sent','received','context','unknown'].includes(input.direction)) fail('corpus-invalid-direction'); add('m.direction=?', input.direction); }
    if (input.entityId) {
      if (!UUID.test(input.entityId)) fail('corpus-invalid-entity');
      add('EXISTS(SELECT 1 FROM communication_participants p WHERE p.owner=m.owner AND p.message_id=m.id AND p.entity_id=?::uuid)', input.entityId);
    }
    for (const role of ['participant','sender','recipient']) if (input[role]) {
      add(`EXISTS(SELECT 1 FROM communication_participants p WHERE p.owner=m.owner AND p.message_id=m.id
        AND p.identity=? ${role === 'sender' ? "AND p.role='sender'" : role === 'recipient' ? "AND p.role IN ('recipient','cc','bcc')" : ''})`, identity(input[role]));
    }
    const fingerprint = createHash('sha256').update(JSON.stringify([owner, where, args])).digest('hex');
    if (input.cursor) {
      let cursor;
      try { cursor = JSON.parse(Buffer.from(text(input.cursor, 1000), 'base64url').toString()); }
      catch { fail('corpus-invalid-cursor'); }
      if (cursor.f !== fingerprint || !UUID.test(cursor.id)) fail('corpus-invalid-cursor');
      args.push(timestamp(cursor.t), cursor.id);
      where.push(`(m.occurred_at,m.id)<($${args.length - 1}::timestamptz,$${args.length}::uuid)`);
    }
    args.push(limit + 1);
    const rows = (await query(`SELECT m.id,m.source_id,m.external_id,m.conversation_id,m.occurred_at,m.sender,
    m.subject,left(m.body,500) AS excerpt,m.provider_url,m.provenance,m.metadata,m.expires_at,s.label,s.source_type,s.account_id,s.coverage,
      (SELECT COALESCE(jsonb_agg(jsonb_build_object('role',p.role,'identity',p.identity,'name',p.display_name,'entityId',p.entity_id)),'[]')
       FROM communication_participants p WHERE p.owner=m.owner AND p.message_id=m.id) AS participants
      FROM communication_messages m JOIN communication_sources s ON s.owner=m.owner AND s.id=m.source_id
      WHERE ${where.join(' AND ')} ORDER BY m.occurred_at DESC,m.id DESC LIMIT $${args.length}`, args)).rows;
    const page = rows.slice(0, limit), last = page.at(-1);
    await matchContacts(owner, page);
    const allSources = await sources(owner);
    const selected = allSources.filter(s => (!input.sourceIds || input.sourceIds.includes(s.id))
      && (!input.sourceTypes || input.sourceTypes.includes(s.source_type)) && (!input.accountIds || input.accountIds.includes(s.account_id)));
    return { origin: 'LOCAL_CORPUS', results: page.filter(row => unexpired(row.expires_at))
      .map(row => ({ ...row, origin: 'LOCAL_CORPUS', exactRecordId: row.id })),
      nextCursor: rows.length > limit ? Buffer.from(JSON.stringify({ f: fingerprint, id: last.id,
        t: new Date(last.occurred_at).toISOString() })).toString('base64url') : null,
      coverage: { partial: true, completeness: 'PARTIAL', fallbackUsed: false,
        message: 'No matches do not prove absence. Only retained, authorized records are searched.',
        sourcesSearched: selected.filter(s => s.connected && s.capabilities.ingest === true).map(s => ({ id: s.id, label: s.label, type: s.source_type,
          earliest: s.earliest_at, latest: s.latest_at, coverage: s.coverage, sync: s.sync })),
        sourcesUnavailable: selected.filter(s => !s.connected || s.capabilities.ingest !== true).map(s => s.id),
        sourcesSkipped: allSources.filter(s => !selected.includes(s)).map(s => s.id) } };
  }
  async function read(owner, id, contextLimit = 0) {
    if (!UUID.test(id) || !Number.isInteger(contextLimit) || contextLimit < 0 || contextLimit > 6) fail('corpus-invalid-read');
    const row = (await query(`SELECT m.*,s.label,s.source_type,s.account_id FROM communication_messages m
      JOIN communication_sources s ON s.owner=m.owner AND s.id=m.source_id WHERE m.owner=$1 AND m.id=$2
      AND NOT m.deleted AND (m.expires_at IS NULL OR m.expires_at>now()) AND s.connected`, [owner, id])).rows[0];
    if (!row) fail('corpus-record-not-found', 404);
    delete row.search_vector;
    row.participants = (await query('SELECT role,identity,display_name,entity_id FROM communication_participants WHERE owner=$1 AND message_id=$2', [owner, id])).rows;
    await matchContacts(owner, [row]);
    row.attachments = (await query(`SELECT external_id,filename,content_type,size,inline,retrieval_reference FROM communication_attachments
      WHERE owner=$1 AND message_id=$2 AND NOT deleted AND (expires_at IS NULL OR expires_at>now())`, [owner, id])).rows;
    const context = contextLimit && row.conversation_id ? (await query(`SELECT id,occurred_at,subject,expires_at,left(body,500) AS excerpt
      FROM communication_messages WHERE owner=$1 AND conversation_id=$2 AND id<>$3 AND NOT deleted AND (expires_at IS NULL OR expires_at>now())
      ORDER BY abs(extract(epoch FROM occurred_at-$4::timestamptz)),id LIMIT $5`,
    [owner, row.conversation_id, id, row.occurred_at, contextLimit])).rows : [];
    const current = await query(`SELECT m.id FROM communication_messages m JOIN communication_sources s
      ON s.owner=m.owner AND s.id=m.source_id WHERE m.owner=$1 AND m.id=$2
      AND NOT m.deleted AND (m.expires_at IS NULL OR m.expires_at>now()) AND s.connected`, [owner, id]);
    if (!current.rows.length || !unexpired(row.expires_at)) fail('corpus-record-not-found', 404);
    return { origin: 'LOCAL_CORPUS', record: row,
      context: context.filter(c => unexpired(c.expires_at)), coverage: { partial: true } };
  }
  async function transaction(owner, id, action, assertCurrent = () => {}) {
    await ensureSchema();
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const locked = await client.query('SELECT pg_try_advisory_xact_lock(hashtext($1),hashtext($2)) AS locked', [owner, id]);
      if (!locked.rows[0].locked) fail('corpus-source-busy', 409);
      if (UUID.test(id)) await client.query('SELECT id FROM communication_sources WHERE owner=$1 AND id=$2 FOR UPDATE', [owner, id]);
      const result = await action(createCommunicationCorpusRepository(client, { ready: true }));
      await assertCurrent();
      await client.query('COMMIT');
      return result;
    } catch (error) { await client.query('ROLLBACK'); throw error; }
    finally { client.release(); }
  }
  return { ensureSchema, query, source, sources, register, registerWhatsAppArchive, registerSignalArchive, configure, state, checkpoint, upsert, redact, expire,
    disconnect, link, matchContacts, search, read, transaction };
}
module.exports = { createCommunicationCorpusRepository, UUID, TYPES, EMAIL_CACHE_PERIODS, fail, text, identity, timestamp, object };
