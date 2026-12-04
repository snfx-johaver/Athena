'use strict';

const express = require('express');
const { createHash, randomUUID } = require('node:crypto');
const { createMailProviders } = require('./communicationMailProviders');
const { validateSnapshotManifest, validateSnapshotRecord, MAX_ARCHIVE_RECORDS, MAX_BYTES } = require('./communicationMessagingConnector.cjs');
const { UUID, EMAIL_CACHE_PERIODS, fail, text, object, timestamp } = require('./communicationCorpusRepository');
const DAY = 86400000;
const OWNER = 'communication:deployment';
const fingerprint = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const externalMailId = (source, id, folder) => source.provider === 'apple' ? JSON.stringify([folder, id]) : id;
const addressRows = (rows, role) => (rows || []).filter(r => r.address).map(r => ({
  role, identity: r.address, name: r.name || '',
}));
function mailRecord(source, m, folder) {
  return { externalId: externalMailId(source, m.id, folder), timestamp: m.date, scope: folder,
    subject: m.subject || '', text: m.text || '', sender: m.from?.[0]?.address || '',
    direction: m.labels?.includes('SENT') || /^(sent|sentitems)$/i.test(folder) ? 'sent' : 'unknown',
    revision: m.revision, replyReference: m.inReplyTo, providerUrl: m.providerUrl,
    conversation: m.threadId ? { externalId: m.threadId, title: m.subject } : undefined,
    participants: [...addressRows(m.from, 'sender'), ...addressRows(m.to, 'recipient'),
      ...addressRows(m.cc, 'cc'), ...addressRows(m.bcc, 'bcc')],
    attachments: m.attachments || [], provenance: { ...m.provenance, acquisition: 'provider-read',
      providerMessageId: m.id, folderId: folder },
    metadata: { labels: m.labels || [], unread: m.unread, internetMessageId: m.internetMessageId || null } };
}
function publicSource(s) {
  const archive = s.source_type === 'whatsapp' && s.config?.whatsappBackupArchive === true
    || s.source_type === 'signal' && s.config?.signalBackupArchive === true;
  const latestSync = [...(s.sync || [])].sort((a, b) =>
    Date.parse(b.lastAttempt || 0) - Date.parse(a.lastAttempt || 0))[0];
  const lastSuccess = s.last_success_at || null;
  const age = lastSuccess ? Date.now() - Date.parse(lastSuccess) : Infinity;
  const messaging = ['whatsapp','signal'].includes(s.source_type);
  const unknownConnector = messaging && s.capabilities.ingest !== true;
  const availability = archive ? 'UNKNOWN' : unknownConnector ? 'UNKNOWN'
    : latestSync?.status === 'error' ? 'UNAVAILABLE'
      : age <= 10 * 60 * 1000 ? 'RECENTLY_AVAILABLE' : 'UNKNOWN';
  const connectorLimitation = archive
    ? 'Separate operator-bound backup collection; account identity and current provider state are unknown. '
      + (s.source_type === 'signal' ? 'Conservative Signal expiry and configured local retention apply.' : 'Local retention is Forever.')
    : s.source_type === 'whatsapp'
    ? 'No repository-managed incoming feed or historical sync is wired; a separately qualified adapter must push authorized events.'
    : s.source_type === 'signal'
      ? 'Live capture follows the configured chat/account scope and requires verified expiry metadata; historical backfill is not provided.'
      : null;
  return { id: s.id, accountId: s.account_id, type: s.source_type, provider: s.provider, label: s.label,
    implementation: s.implementation, version: s.implementation_version,
    connected: archive ? 'NOT_APPLICABLE' : messaging ? 'UNKNOWN' : s.connected,
    connectionState: archive ? 'ARCHIVE_CONFIGURED' : messaging ? 'UNKNOWN' : s.connected ? 'CONFIGURED' : 'DISCONNECTED',
    available: availability, enabled: s.enabled, syncEnabled: Boolean(s.enabled && s.connected
      && ['email','calendar','contacts'].includes(s.source_type)),
    ingestionEnabled: Boolean(s.enabled && s.capabilities.ingest === true),
    corpusEnabled: Boolean(s.connected && s.capabilities.ingest === true), connectorLimitation,
    capabilities: s.capabilities, config: s.config,
    ...(archive ? { archive: { kind: s.source_type + '-backup', collectionId: s.config.collectionId,
      retention: s.source_type === 'signal' ? 'CONSERVATIVE' : 'FOREVER',
      accountIdentity: 'UNKNOWN', backupAsOf: null, currentProviderState: 'UNKNOWN' } } : {}),
    corpus: !s.connected || s.has_retained_records === false ? 'empty' : s.has_retained_records ? 'retained' : 'UNKNOWN',
    coverage: s.coverage, complete: false,
    earliest: s.earliest_at, latest: s.latest_at, lastSuccess, sync: s.sync || [] };
}
function createCommunicationCorpus({ repository, accounts, calendar, contacts, journal, providers = createMailProviders(),
  enabled = () => true, onError = () => {}, signalConnector }) {
  let timer, running = null, stopping = false;
  const controllers = new Set();
  async function discover(owner) {
    const connected = await accounts.list();
    for (const account of connected) for (const [capability, type] of [['mail','email'],['calendar','calendar'],['contacts','contacts']]) {
      if (!account.capabilities?.includes(capability)) continue;
      await repository.register(owner, { accountId: account.id, sourceType: type, provider: account.provider,
        label: account.label + ' - ' + type, implementation: 'athena-' + account.provider + '-' + capability,
        capabilities: { liveRead: true, ingest: true, stableIds: true,
          method: type === 'email' ? ({ google: 'gmail-history-poll', microsoft: 'graph-folder-delta',
            apple: 'imap-uid-poll-with-reconciliation' })[account.provider] : 'bounded-refresh',
          retention: 'configured-local-retention', historical: true } });
    }
    for (const type of ['whatsapp', 'signal']) await repository.register(owner, {
      accountId: 'external:' + type, sourceType: type, provider: type, label: type === 'signal' ? 'Signal' : 'WhatsApp',
      implementation: type === 'signal' ? 'openclaw-signal-connector-unqualified' : 'external-connector-unknown',
      capabilities: { liveRead: 'UNKNOWN', ingest: false, stableIds: 'UNKNOWN', method: 'connector-dependent',
        retention: 'UNKNOWN', historical: type === 'signal' ? false : 'UNKNOWN',
        list: 'UNKNOWN', search: 'UNKNOWN', paging: 'UNKNOWN', liveEvents: 'UNKNOWN',
        edits: 'UNKNOWN', deletes: 'UNKNOWN', replies: 'UNKNOWN', reactions: 'UNKNOWN', groups: 'UNKNOWN', media: 'UNKNOWN' },
    });
    const valid = new Set(connected.flatMap(a => (a.capabilities || []).map(capability =>
      a.id + ':' + (capability === 'mail' ? 'email' : capability))));
    for (const source of await repository.sources(owner)) {
      if (!['whatsapp','signal'].includes(source.source_type) && source.connected && !valid.has(source.account_id + ':' + source.source_type)) {
        await repository.transaction(owner, source.id, r => r.disconnect(owner, source.id));
      }
    }
    return (await repository.sources(owner)).map(publicSource);
  }
  async function syncEmail(r, owner, s, cp, signal) {
    const folder = s.config.folderId || (s.provider === 'google' ? 'ALL' : s.provider === 'apple' ? 'INBOX' : 'inbox');
    const days = EMAIL_CACHE_PERIODS[s.config.emailCachePeriod];
    const since = days ? new Date(Date.now() - days * DAY).toISOString() : s.config.since;
    const page = await accounts.withAccount(s.account_id, 'mail', account => providers[s.provider].syncPage({
      folderId: folder, since, until: s.config.until, checkpoint: cp,
    }, account, { signal, assertCurrent: () => { signal.throwIfAborted(); if (!enabled()) fail('corpus-module-disabled', 409); } }));
    for (const m of page.messages) await r.upsert(owner, s.id, mailRecord(s, m, folder));
    await r.redact(owner, s.id, (page.deleted || []).map(id => externalMailId(s, id, folder)));
    if (page.reconcile && page.reconcile.end >= page.reconcile.start) {
      const { prefix, start, end, present } = page.reconcile;
      const candidates = Array.from({ length: end - start + 1 }, (_, i) => prefix + (start + i))
        .filter(id => !present.includes(id)).map(id => externalMailId(s, id, folder));
      await r.redact(owner, s.id, candidates);
    }
    return { checkpoint: page.checkpoint, caughtUp: page.caughtUp, method: page.method, count: page.messages.length };
  }
  async function syncContacts(r, owner, s, cp, signal) {
    const started = cp.started || new Date((await r.query('SELECT now() AS started')).rows[0].started).toISOString();
    const result = await contacts.execute({ operation: 'list', accountId: s.account_id,
      ...(cp.continuation ? { continuation: cp.continuation } : {}) },
    { signal, assertCurrent: () => { signal.throwIfAborted(); if (!enabled()) fail('corpus-module-disabled', 409); } });
    const items = result.contacts || result.items;
    if (!Array.isArray(items) || items.length > 10000) fail('corpus-invalid-contacts-page', 502);
    // CardDAV supplies a collection at once; retain a bounded slice and resume locally by offset.
    const offset = cp.offset || 0, page = items.slice(offset, offset + 100);
    for (const c of page) {
      const d = c.data;
      if (!d) fail('corpus-invalid-contact', 502);
      const participants = [...(d.emails || []).map(e => ({ role: 'identity', identity: e.value, name: d.displayName })),
        ...(d.phones || []).map(p => ({ role: 'identity', identity: p.value, name: d.displayName }))];
      await r.upsert(owner, s.id, { externalId: c.id, timestamp: started, direction: 'context', scope: 'contacts',
        subject: d.displayName || [d.givenName, d.familyName].filter(Boolean).join(' '),
        text: [d.company, d.jobTitle, d.notes, ...(d.emails || []).map(e => e.value),
          ...(d.phones || []).map(p => p.value)].filter(Boolean).join('\n'), revision: c.revision,
        participants, provenance: { recordKind: 'contact', providerContactId: c.id },
        metadata: { recordKind: 'contact' } });
    }
    const more = offset + page.length < items.length;
    if (!more && !result.continuation) {
      const removed = (await r.query(`SELECT external_id FROM communication_messages
        WHERE owner=$1 AND source_id=$2 AND synced_at<$3 AND NOT deleted LIMIT 200`, [owner, s.id, started])).rows;
      await r.redact(owner, s.id, removed.map(row => row.external_id));
      // Continue deletion reconciliation before marking this refresh caught up.
      if (removed.length === 200) return { checkpoint: { ...cp, started, offset }, caughtUp: false, count: page.length };
    }
    return { checkpoint: more ? { ...cp, started, offset: offset + page.length }
      : result.continuation ? { started, continuation: result.continuation } : {},
    caughtUp: !more && !result.continuation, count: page.length, method: 'bounded-addressbook-refresh' };
  }
  async function syncCalendar(r, owner, s, cp, signal) {
    let calendarId = s.config.calendarId || cp.calendarId;
    if (!calendarId) {
      const result = await calendar.execute({ operation: 'calendars', accountId: s.account_id }, signal);
      calendarId = result.calendars.find(c => c.primary)?.id || result.calendars[0]?.id;
      if (!calendarId) fail('corpus-calendar-selection-required', 409);
    }
    const end = s.config.until || new Date(Date.now() + 30 * DAY).toISOString();
    const start = cp.next || s.config.since;
    const until = new Date(Math.min(Date.parse(start) + 7 * DAY, Date.parse(end))).toISOString();
    if (start >= until) fail('corpus-invalid-calendar-range');
    const result = await calendar.execute({ operation: 'events', accountId: s.account_id, calendarId, start, end: until }, signal);
    const items = result.events;
    if (!Array.isArray(items) || items.length > 200) fail('corpus-calendar-narrow-range', 413);
    const started = new Date().toISOString(), seen = [];
    for (const event of items) {
      const id = JSON.stringify([calendarId, event.id, event.recurrenceId || null]);
      seen.push(id);
      const at = event.start.dateTime || event.start.date + 'T00:00:00.000Z';
      await r.upsert(owner, s.id, { externalId: id, timestamp: at, scope: calendarId, direction: 'context',
        subject: event.summary, text: [event.location, event.description].filter(Boolean).join('\n'),
        revision: event.revision, deleted: event.status === 'cancelled', providerUrl: event.providerUrl,
        participants: event.participants || [], provenance: { recordKind: 'calendar', providerEventId: event.id, calendarId },
        metadata: { start: event.start, end: event.end, status: event.status, seriesMasterId: event.seriesMasterId,
          recurrenceId: event.recurrenceId } });
    }
    const removed = (await r.query(`SELECT external_id FROM communication_messages WHERE owner=$1 AND source_id=$2
      AND scope=$3 AND occurred_at>=$4 AND occurred_at<$5 AND NOT(external_id=ANY($6::text[])) AND NOT deleted LIMIT 200`,
    [owner, s.id, calendarId, start, until, seen])).rows;
    await r.redact(owner, s.id, removed.map(row => row.external_id));
    return { checkpoint: { calendarId, next: removed.length === 200 ? start : until >= end ? s.config.since : until, observedAt: started },
      caughtUp: until >= end && removed.length < 200, count: items.length, method: 'bounded-calendar-refresh' };
  }
  async function sync(owner, id, assertCurrent = () => {}) {
    if (!enabled()) fail('corpus-module-disabled', 409);
    const controller = new AbortController();
    controllers.add(controller);
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(120000)]);
    try {
      return await repository.transaction(owner, id, async r => {
        const source = await r.source(owner, id);
        if (!source?.enabled || !source.connected) fail('corpus-source-disabled', 409);
        if (!['email','calendar','contacts'].includes(source.source_type)) fail('corpus-connector-push-required', 409);
        const previous = await r.state(owner, id);
        const signature = fingerprint(source.config);
        const cp = previous?.checkpoint?.signature === signature ? previous.checkpoint.value : {};
        const result = source.source_type === 'email' ? await syncEmail(r, owner, source, cp, signal)
          : source.source_type === 'contacts' ? await syncContacts(r, owner, source, cp, signal)
            : await syncCalendar(r, owner, source, cp, signal);
        signal.throwIfAborted();
        await r.checkpoint(owner, id, '', { checkpoint: { signature, value: result.checkpoint },
          status: result.caughtUp ? 'polling' : 'partial', start: source.config.since,
          end: source.config.until || new Date().toISOString(), complete: false });
        await r.query(`UPDATE communication_sources SET last_success_at=now(),coverage='PARTIAL',complete=false,
          capabilities=capabilities || $3::jsonb WHERE owner=$1 AND id=$2`, [owner, id, { method: result.method }]);
        return { sourceId: id, ...result, checkpoint: undefined, complete: false };
      }, () => { signal.throwIfAborted(); if (!enabled()) fail('corpus-module-disabled', 409); return assertCurrent(); });
    } catch (error) {
      if (error.code !== 'corpus-source-busy' && UUID.test(id) && await repository.source(owner, id)) {
        const previous = await repository.state(owner, id);
        const cursorExpired = error.code === 'mail-corpus-cursor-expired';
        await repository.checkpoint(owner, id, '', { checkpoint: cursorExpired ? {} : previous?.checkpoint || {},
          status: 'error', errorCode: /^[a-z][a-z-]{2,80}$/.test(error.code || '') ? error.code : 'corpus-sync-unavailable' });
      }
      throw error;
    } finally { controllers.delete(controller); }
  }
  async function configure(owner, id, config, assertCurrent = () => {}) {
    return repository.transaction(owner, id, async r => {
      const source = await r.source(owner, id);
      if (!source) fail('corpus-source-not-found', 404);
      if (config.enabled === true) {
        const valid = ['whatsapp','signal'].includes(source.source_type) ? source.capabilities.ingest === true
          : (await accounts.list()).some(a => a.id === source.account_id
            && a.capabilities?.includes(source.source_type === 'email' ? 'mail' : source.source_type));
        if (!valid) fail('corpus-source-disconnected', 409);
        await r.query('UPDATE communication_sources SET connected=true WHERE owner=$1 AND id=$2', [owner, id]);
      }
      const updated = await r.configure(owner, id, config);
      if (source.source_type === 'email' && config.emailCachePeriod !== undefined) {
        await r.query(`UPDATE communication_messages SET expires_at=LEAST(provider_expires_at,
          CASE WHEN $3::integer IS NULL THEN NULL ELSE ingested_at + ($3::integer * interval '1 day') END)
          WHERE owner=$1 AND source_id=$2 AND NOT deleted AND (expires_at IS NULL OR expires_at>now())`,
        [owner, id, updated.config.retentionDays]);
        await r.query(`UPDATE communication_attachments a SET expires_at=m.expires_at
          FROM communication_messages m WHERE a.owner=m.owner AND a.message_id=m.id
          AND m.owner=$1 AND m.source_id=$2 AND NOT m.deleted`, [owner, id]);
        await r.query(`UPDATE communication_conversations c SET expires_at=q.expiry
          FROM (SELECT conversation_id,CASE WHEN bool_or(expires_at IS NULL) THEN NULL ELSE max(expires_at) END AS expiry
            FROM communication_messages WHERE owner=$1 AND source_id=$2 AND NOT deleted
            AND conversation_id IS NOT NULL GROUP BY conversation_id) q
          WHERE c.owner=$1 AND c.source_id=$2 AND c.id=q.conversation_id`, [owner, id]);
      } else if (updated.config.retentionDays != null) {
        await r.query(`UPDATE communication_messages SET expires_at=LEAST(expires_at,
          ingested_at + ($3::integer * interval '1 day')) WHERE owner=$1 AND source_id=$2`,
        [owner, id, updated.config.retentionDays]);
      }
      return publicSource(updated);
    }, assertCurrent);
  }
  async function connector(owner, id, input, assertCurrent = () => {}) {
    if (!input || Object.keys(input).some(k => !['implementation','version','capabilities'].includes(k))) fail('corpus-invalid-connector');
    const caps = object(input.capabilities);
    const allowed = ['liveRead','ingest','stableIds','retention','historical','list','search','paging','liveEvents',
      'edits','deletes','replies','reactions','groups','media'];
    if (Object.keys(caps).some(k => !allowed.includes(k))
        || Object.entries(caps).some(([k,v]) => k === 'retention' ? !['KNOWN','UNKNOWN'].includes(v) : typeof v !== 'boolean' && v !== 'UNKNOWN')) fail('corpus-invalid-capabilities');
    return repository.transaction(owner, id, async r => {
      const source = await r.source(owner, id);
      if (!source || !['whatsapp','signal'].includes(source.source_type)) fail('corpus-invalid-connector');
      if (caps.ingest && (caps.stableIds !== true || source.source_type === 'signal' && caps.retention !== 'KNOWN')) fail('corpus-retention-or-identifiers-unknown', 409);
      const result = await r.query(`UPDATE communication_sources SET implementation=$3,implementation_version=$4,
        capabilities=$5,updated_at=now() WHERE owner=$1 AND id=$2 RETURNING *`,
      [owner, id, text(input.implementation, 200), input.version ? text(input.version, 100) : null,
        { ...source.capabilities, ...caps, method: 'authorized-connector-push' }]);
      return publicSource(result.rows[0]);
    }, assertCurrent);
  }
  async function ingest(owner, id, input, assertCurrent = () => {}) {
    if (!input || Object.keys(input).some(k => !['records','deletedIds','checkpoint','stream'].includes(k))
        || !Array.isArray(input.records) || input.records.length > 25) fail('corpus-invalid-batch');
    const stream = input.stream === undefined ? '' : 'connector:' + text(input.stream, 200);
    return repository.transaction(owner, id, async r => {
      const source = await r.source(owner, id);
      if (!source?.enabled || !source.connected || !['whatsapp','signal'].includes(source.source_type)
          || source.capabilities.ingest !== true || source.capabilities.stableIds !== true) fail('corpus-connector-not-qualified', 409);
      if (source.config?.signalBackupArchive === true) fail('corpus-messaging-history-unqualified', 409);
      if (source.source_type === 'whatsapp' && (input.records.some(record => record?.deleted === true)
          || input.deletedIds !== undefined && input.deletedIds !== null
            && (!Array.isArray(input.deletedIds) || input.deletedIds.length > 0))) {
        fail('corpus-whatsapp-deletion-sync-unsupported', 409);
      }
      const messaging = ['whatsapp','signal'].includes(source.source_type);
      if (messaging && (input.records.length || Array.isArray(input.deletedIds) && input.deletedIds.length)
          && input.stream !== 'live') fail('corpus-messaging-history-unqualified', 409);
      for (const record of input.records) {
        if (!record || typeof record !== 'object' || Array.isArray(record)
            || Object.keys(record).some(k => !['externalId','timestamp','scope','subject','text','sender','direction',
          'revision','replyReference','providerUrl','conversation','participants','attachments','provenance','metadata',
          'deleted','expiresAt','disappearing','retentionKnown'].includes(k))) fail('corpus-invalid-record');
        if (source.source_type === 'signal' && source.capabilities.retention !== 'KNOWN') fail('corpus-signal-retention-unknown', 409);
        if (messaging && record.provenance?.acquisition !== 'provider-live') {
          fail('corpus-messaging-history-unqualified', 409);
        }
      }
      const results = [];
      for (const record of input.records) {
        results.push(await r.upsert(owner, id, { ...record, provenance: {
          ...object(record.provenance || {}),
          acquisition: record.provenance?.acquisition || 'authorized-connector-push', transport: 'authorized-connector-push',
          implementation: source.implementation, implementationVersion: source.implementation_version } }));
      }
      await r.redact(owner, id, input.deletedIds || []);
      await r.checkpoint(owner, id, stream, { checkpoint: input.checkpoint || {}, status: 'partial', complete: false });
      return { results, checkpoint: input.checkpoint || {}, origin: 'LOCAL_CORPUS', coverage: 'PARTIAL', complete: false };
    }, assertCurrent);
  }
  async function archiveImport(owner, id, input, assertCurrent = () => {}) {
    if (!input || Object.keys(input).some(k => !['manifest','records','checkpoint','complete'].includes(k))
        || !Array.isArray(input.records) || input.records.length > MAX_ARCHIVE_RECORDS
        || Buffer.byteLength(JSON.stringify(input.records)) > MAX_BYTES
        || !input.checkpoint || typeof input.checkpoint !== 'object' || Array.isArray(input.checkpoint)
        || typeof input.complete !== 'boolean') fail('corpus-invalid-archive-batch');
    let manifest;
    try {
      manifest = validateSnapshotManifest(input.manifest);
      for (const record of input.records) validateSnapshotRecord(record, manifest);
    } catch (error) {
      if (error.code?.startsWith('connector-')) {
        error.code = error.code.replace(/^connector-/, 'corpus-');
        error.status = 400;
      }
      throw error;
    }
    const manifestFingerprint = fingerprint(manifest);
    const checkpoint = object(input.checkpoint, 262144);
    if (!Number.isSafeInteger(checkpoint.offset) || checkpoint.offset < 0
        || !Number.isSafeInteger(checkpoint.accepted) || checkpoint.accepted < 0
        || checkpoint.accepted > manifest.coverage.recordCount
        || !/^[a-f0-9]{64}$/.test(checkpoint.fingerprint || '')
        || !checkpoint.withheld || typeof checkpoint.withheld !== 'object' || Array.isArray(checkpoint.withheld)
        || Object.values(checkpoint.withheld).some(value => !Number.isSafeInteger(value) || value < 0)) {
      fail('corpus-invalid-archive-checkpoint');
    }
    const processed = checkpoint.accepted + (manifest.channel === 'signal'
      ? Object.values(checkpoint.withheld).reduce((sum, count) => sum + count, 0) : 0);
    if (!Number.isSafeInteger(processed) || processed > manifest.coverage.recordCount
        || input.complete && processed !== manifest.coverage.recordCount) {
      fail('corpus-archive-count-mismatch', 409);
    }
    const scope = `archive:${manifest.snapshotSha256}`;
    return repository.transaction(owner, id, async r => {
      const source = await r.source(owner, id);
      if (!source?.enabled || !source.connected || source.source_type !== manifest.channel
          || source.implementation !== `athena-${manifest.channel}-backup-archive`
          || (manifest.channel === 'signal' ? source.config?.signalBackupArchive !== true
            : source.config?.whatsappBackupArchive !== true || source.config?.archiveRetention !== 'forever')
          || source.config?.collectionId !== manifest.accountId
          || source.capabilities?.ingest !== true || source.capabilities?.stableIds !== true) {
        fail('corpus-archive-source-not-authorized', 409);
      }
      const previous = await r.state(owner, id, scope);
      if (previous && (previous.checkpoint?.manifestFingerprint !== manifestFingerprint
          || previous.checkpoint?.collectionId !== manifest.accountId
          || previous.checkpoint?.fileFingerprint !== checkpoint.fingerprint)) {
        fail('corpus-archive-checkpoint-mismatch', 409);
      }
      if (previous?.checkpoint?.offset > checkpoint.offset || previous?.checkpoint?.accepted > checkpoint.accepted) {
        fail('corpus-archive-checkpoint-regressed', 409);
      }
      const previousAccepted = previous?.checkpoint?.accepted || 0;
      const retrying = previous && previous.checkpoint.offset === checkpoint.offset
        && previousAccepted === checkpoint.accepted;
      if (previous?.checkpoint?.snapshotExhausted && !input.complete && !retrying) {
        fail('corpus-archive-checkpoint-regressed', 409);
      }
      if (!retrying && checkpoint.accepted !== previousAccepted + input.records.length) {
        fail('corpus-archive-checkpoint-mismatch', 409);
      }
      const requestBatchSha256 = fingerprint(input.records);
      if (retrying && input.records.length && previous.checkpoint.batchSha256 !== requestBatchSha256) {
        fail('corpus-archive-checkpoint-mismatch', 409);
      }
      for (const [reason, count] of Object.entries(previous?.checkpoint?.withheld || {})) {
        if ((checkpoint.withheld[reason] || 0) < count) fail('corpus-archive-checkpoint-regressed', 409);
      }
      const results = [];
      for (const record of input.records) {
        const recordProvenance = { ...record.provenance };
        delete recordProvenance.accountId;
        results.push(await r.upsert(owner, id, { ...record, provenance: {
          ...recordProvenance, acquisition: 'backup-import', snapshotSha256: manifest.snapshotSha256,
          collectionId: manifest.accountId, backupAsOf: manifest.backupAsOf,
          backupAsOfEvidence: manifest.backupAsOfEvidence, exportObservedAt: manifest.exportObservedAt,
          currentProviderState: 'UNKNOWN', accountBinding: 'OPERATOR_ASSIGNED',
        } }));
      }
      const archiveCheckpoint = {
        snapshotSha256: manifest.snapshotSha256, manifestFingerprint, collectionId: manifest.accountId,
        fileFingerprint: checkpoint.fingerprint,
        backupAsOf: manifest.backupAsOf, backupAsOfEvidence: manifest.backupAsOfEvidence,
        exportObservedAt: manifest.exportObservedAt, coverage: manifest.coverage,
        offset: checkpoint.offset, accepted: checkpoint.accepted, withheld: checkpoint.withheld,
        batchSha256: input.records.length ? requestBatchSha256 : previous?.checkpoint?.batchSha256 || requestBatchSha256,
        snapshotExhausted: input.complete || previous?.checkpoint?.snapshotExhausted === true,
        accountHistoryComplete: false,
      };
      await r.checkpoint(owner, id, scope, { checkpoint: archiveCheckpoint, status: 'partial',
        start: manifest.coverage.messageTimestampStart, end: manifest.coverage.messageTimestampEnd,
        complete: false });
      return { results, checkpoint, origin: 'LOCAL_CORPUS', coverage: 'PARTIAL',
        snapshotExhausted: archiveCheckpoint.snapshotExhausted, accountHistoryComplete: false, complete: false };
    }, assertCurrent);
  }
  async function live(owner, input, signal) {
    if (!input || Object.keys(input).some(k => !['sourceId','query','after','before','scope'].includes(k))
        || !text(input.query, 500).trim()) fail('corpus-live-query-required');
    const source = await repository.source(owner, input.sourceId);
    if (!source?.connected || source.source_type !== 'email') fail('corpus-live-email-required', 409);
    const folder = input.scope || source.config.folderId || (source.provider === 'google' ? 'ALL' : source.provider === 'apple' ? 'INBOX' : 'inbox');
    const result = await accounts.withAccount(source.account_id, 'mail', account => providers[source.provider].execute({
      operation: 'list', accountId: source.account_id, folderId: folder, query: input.query,
    }, account, { signal, assertCurrent: () => signal?.throwIfAborted() }));
    const after = input.after ? timestamp(input.after) : null, before = input.before ? timestamp(input.before) : null;
    return { origin: 'LIVE_PROVIDER', results: result.messages.filter(m => (!after || m.date >= after) && (!before || m.date < before)).slice(0, 25).map(m => ({
      sourceId: source.id, accountId: source.account_id, label: source.label, providerId: m.id,
      timestamp: m.date, subject: m.subject, excerpt: m.text.slice(0, 500), origin: 'LIVE_PROVIDER',
      liveReference: { sourceId: source.id, messageId: m.id, scope: folder },
      provenance: { provider: source.provider, accountId: source.account_id, messageId: m.id, folderId: folder },
    })), coverage: { partial: true, fallbackUsed: true,
      message: 'One live provider page, not an exhaustive search. Date filters apply to this page.' } };
  }
  async function liveRead(owner, input, signal) {
    if (!input || Object.keys(input).some(k => !['sourceId','messageId','scope'].includes(k))) fail('corpus-invalid-live-read');
    const s = await repository.source(owner, input.sourceId);
    if (!s?.connected || s.source_type !== 'email') fail('corpus-live-email-required', 409);
    const result = await accounts.withAccount(s.account_id, 'mail', a => providers[s.provider].execute({
      operation: 'read', messageId: text(input.messageId), folderId: text(input.scope),
    }, a, { signal, assertCurrent: () => signal?.throwIfAborted() }));
    return { origin: 'LIVE_PROVIDER', record: mailRecord(s, result.message, input.scope), coverage: { partial: true } };
  }
  async function tick() {
    if (running || stopping) return;
    running = (async () => {
      await repository.expire(OWNER);
      if (journal?.cleanup) await journal.cleanup();
      if (!enabled()) return;
      await discover(OWNER);
      const sources = await repository.sources(OWNER);
      const due = sources.filter(s => s.enabled && s.connected && ['email','calendar','contacts'].includes(s.source_type))
        .filter(s => !s.sync[0]?.lastAttempt || Date.now() - Date.parse(s.sync[0].lastAttempt)
          > (s.sync[0]?.status === 'partial' ? 30000 : 300000))
        .sort((a,b) => Date.parse(a.sync[0]?.lastAttempt || '1970-01-01') - Date.parse(b.sync[0]?.lastAttempt || '1970-01-01')).slice(0, 2);
      for (const source of due) {
        if (stopping || !enabled()) break;
        try { await sync(OWNER, source.id); }
        catch (error) { onError({ code: error.code || 'corpus-sync-failed', sourceId: source.id }); }
      }
    })().catch(() => onError({ code: 'corpus-maintenance-unavailable' })).finally(() => { running = null; });
    await running;
  }
  function start() {
    stopping = false;
    if (!timer) {
      timer = setInterval(() => { void tick(); }, 30000);
      timer.unref();
    }
    if (enabled()) signalConnector?.start();
  }
  async function stop() {
    stopping = true; clearInterval(timer); timer = null;
    for (const c of controllers) c.abort();
    await Promise.all([running, signalConnector?.stop()]);
  }
  return { discover, sync, configure, connector, ingest, live, liveRead, tick, start, stop,
    async pause() {
      for (const c of controllers) c.abort();
      await Promise.all([running, signalConnector?.stop()]);
    },
    async disconnectAccount(accountId) {
      for (const source of await repository.sources(OWNER)) if (source.account_id === accountId) {
        await repository.transaction(OWNER, source.id, r => r.disconnect(OWNER, source.id));
      }
    },
    async execute(owner, input, { writable = false, native = false, signal, assertCurrent } = {}) {
      const check = async () => {
        signal?.throwIfAborted();
        if (!enabled() || assertCurrent && await assertCurrent() !== true) fail('corpus-authorization-expired', 403);
      };
      await check();
      if (!input || typeof input !== 'object' || Array.isArray(input)
          || Buffer.byteLength(JSON.stringify(input)) > 2 * 1024 * 1024) fail('corpus-invalid-request');
      const fields = { sources: [], search: ['filters'], read: ['recordId','contextLimit'], live: ['input'],
        'live-read': ['input'], configure: ['sourceId','config'], sync: ['sourceId'],
        connector: ['sourceId','input'], ingest: ['sourceId','input'], 'create-whatsapp-archive': ['collectionId'],
        'create-signal-archive': ['collectionId'],
        'archive-import': ['sourceId','input'], link: ['identities','entityId','evidence'],
        disconnect: ['sourceId','confirmation'] };
      const operation = input.operation;
      if (!Object.hasOwn(fields, operation) || Object.keys(input).some(k => k !== 'operation' && !fields[operation].includes(k))) fail('corpus-invalid-operation');
      if (operation === 'sources') return { sources: await discover(owner), scope: 'Authorized deployment Communication operators; not per-user mail accounts.' };
      if (['search','read','live','live-read'].includes(operation)) await discover(owner);
      if (operation === 'search') return repository.search(owner, object(input.filters));
      if (operation === 'read') return repository.read(owner, input.recordId, input.contextLimit ?? 0);
      if (operation === 'live') return live(owner, input.input, signal);
      if (operation === 'live-read') return liveRead(owner, input.input, signal);
      if (!writable && !(native && ['ingest', 'archive-import'].includes(operation))) fail('corpus-administrator-required', 403);
      if (['create-whatsapp-archive', 'create-signal-archive'].includes(operation)) {
        const source = await repository.transaction(owner, `${operation === 'create-whatsapp-archive' ? 'archive-source' : operation}:${input.collectionId}`,
          r => operation === 'create-signal-archive' ? r.registerSignalArchive(owner, input.collectionId)
            : r.registerWhatsAppArchive(owner, input.collectionId), check);
        return publicSource(source);
      }
      if (operation === 'configure') return configure(owner, input.sourceId, object(input.config), check);
      if (operation === 'sync') return sync(owner, input.sourceId, check);
      if (operation === 'connector') return connector(owner, input.sourceId, input.input, check);
      if (operation === 'ingest') return ingest(owner, input.sourceId, input.input, check);
      if (operation === 'archive-import') return archiveImport(owner, input.sourceId, input.input, check);
      if (operation === 'link') {
        const entityId = input.entityId || randomUUID();
        return repository.transaction(owner, 'identity-link', r => r.link(owner, input.identities, entityId, input.evidence), check);
      }
      if (input.confirmation !== 'DELETE LOCAL RETAINED CONTENT') fail('corpus-disconnect-confirmation-required');
      await repository.transaction(owner, input.sourceId, r => r.disconnect(owner, input.sourceId), check);
      return { disconnected: true, providerUnchanged: true };
    } };
}
function createCorpusRouter({ corpus, authorize, onError = () => {} }) {
  const router = express.Router();
  router.post('/', async (req, res) => {
    res.set({ 'Cache-Control': 'no-store, private', Vary: 'Cookie, Authorization' });
    const controller = new AbortController();
    const abort = () => controller.abort();
    req.once('aborted', abort);
    try {
      const access = authorize(req);
      if (!access || access.assertCurrent && await access.assertCurrent() !== true) fail('corpus-authorization-required', 403);
      const result = await corpus.execute(access.owner, req.body, { ...access, signal: controller.signal });
      if (access.assertCurrent && await access.assertCurrent() !== true) fail('corpus-authorization-expired', 403);
      res.json(result);
    } catch (error) {
      const code = /^(corpus|mail|contacts)-[a-z-]+$/.test(error.code || '') ? error.code : 'corpus-operation-unavailable';
      onError({ code });
      res.status(error.status || 503).json({ error: code });
    } finally { req.removeListener('aborted', abort); }
  });
  return router;
}
module.exports = { createCommunicationCorpus, createCorpusRouter, mailRecord, publicSource, OWNER };
