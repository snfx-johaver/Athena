'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { randomUUID } = require('node:crypto');
const { PGlite } = require('@electric-sql/pglite');
const { createCommunicationCorpusRepository } = require('../lib/communicationCorpusRepository');
const { createCommunicationCorpus, OWNER } = require('../lib/communicationCorpus');
const { createMailProviders, PERSONAL_TENANT } = require('../lib/communicationMailProviders');
const connectorModule = require('../lib/communicationMessagingConnector.cjs');
const { normalizeSignalSnapshotRecord } = require('../lib/communicationSignalSnapshot.cjs');

const signalManifest = count => ({ schema: connectorModule.SNAPSHOT_SCHEMA, type: 'manifest', channel: 'signal',
  accountId: 'signal-fixture', snapshotSha256: 'a'.repeat(64), backupAsOf: null, backupAsOfEvidence: 'unknown',
  exportObservedAt: '2026-01-02T00:00:00.000Z', coverage: { recordCount: count, accountComplete: false,
    messageTimestampStart: '2023-02-01T12:00:00.000Z', messageTimestampEnd: '2023-02-01T12:00:00.000Z' } });
const decodedSignal = (rowId, rest = {}) => ({ schema: 'athena.signal.decoded.v2', rowId,
  chat: { id: 'chat-1', type: 'direct' }, author: { recipientId: 'recipient-1',
    aci: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee', phone: '+1 (555) 555-0123' },
  direction: 'incoming', sentAtMs: Date.parse('2023-02-01T12:00:00Z'), kind: 'standard', text: 'Synthetic Signal body',
  editedAtMs: null, retention: { known: true, disappearing: false, expiresAtMs: null, viewOnce: false },
  attachments: [], ...rest });

test('Signal decoded v2 normalization is deterministic, exact-alias-only and fails closed on lifecycle uncertainty', () => {
  const manifest = signalManifest(1);
  const input = decodedSignal('row-1', { editedAtMs: Date.parse('2023-02-02T12:00:00Z'),
    attachments: [{ availability: 'authenticated-local' }, { availability: 'missing' }, { availability: 'key-unavailable' }] });
  const result = normalizeSignalSnapshotRecord(input, manifest);
  assert.deepEqual(normalizeSignalSnapshotRecord(structuredClone(input), manifest), result);
  const otherSnapshot = normalizeSignalSnapshotRecord(input, { ...manifest, snapshotSha256: 'b'.repeat(64) }).record;
  assert.notEqual(otherSnapshot.externalId, result.record.externalId);
  assert.notEqual(otherSnapshot.conversation.externalId, result.record.conversation.externalId,
    'backup-local chat IDs must not conflate conversations from different snapshots');
  assert.equal(result.record.provenance.providerMessageId, undefined);
  assert.equal(result.record.revision, String(input.editedAtMs));
  assert.equal(result.record.provenance.editHistoryObserved, null);
  const editedUnknownTime = normalizeSignalSnapshotRecord(decodedSignal('edited', { editHistoryObserved: true }), manifest).record;
  assert.equal(editedUnknownTime.provenance.editHistoryObserved, true);
  assert.equal(editedUnknownTime.provenance.editedAtMs, null);
  assert.equal(editedUnknownTime.revision, undefined, 'observed revisions do not invent a comparable edit timestamp');
  assert.equal(result.record.timestamp, new Date(input.sentAtMs).toISOString());
  assert.deepEqual(result.record.provenance.authorAliases, ['aci:aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee', '+15555550123']);
  assert.deepEqual(result.record.attachments, []);
  for (const type of ['direct', 'group', 'self']) for (const direction of ['incoming', 'outgoing', 'unknown']) {
    const row = normalizeSignalSnapshotRecord(decodedSignal('row', { chat: { id: 'chat', type }, direction,
      author: { recipientId: 'unknown', aci: null, phone: null } }), manifest).record;
    assert.equal(row.conversation.type, type);
    assert.equal(row.provenance.identityStatus, 'UNKNOWN');
    assert.deepEqual(row.participants, []);
  }
  for (const [rest, reason] of [
    [{ kind: 'remoteDeleted' }, 'remote-deleted'],
    [{ retention: { ...input.retention, viewOnce: true } }, 'view-once'],
    [{ retention: { known: false, disappearing: null, expiresAtMs: null, viewOnce: null } }, 'retention-unknown'],
    [{ retention: { ...input.retention, disappearing: true } }, 'retention-unknown'],
    [{ retention: { ...input.retention, disappearing: true, expiresAtMs: input.sentAtMs + 1000 } }, 'expired'],
  ]) assert.deepEqual(normalizeSignalSnapshotRecord(decodedSignal('unsafe', rest), manifest), { withheld: reason });
  for (const rest of [
    { author: { ...input.author, phone: '5555550123' } },
    { author: { ...input.author, name: 'Same display name' } }, { rowId: '' },
    { retention: {} }, { retention: { ...input.retention, disappearing: undefined } },
    { sentAtMs: '1675252800000' }, { attachments: [{ availability: 'missing', path: 'private' }] },
    { editedAtMs: input.sentAtMs - 1 },
    { editHistoryObserved: 'yes' },
  ]) assert.throws(() => normalizeSignalSnapshotRecord(decodedSignal('bad', rest), manifest),
    error => error.code?.startsWith('connector-invalid-signal-'));
  for (const change of [
    row => { row.text = 1; }, row => { row.provenance.providerMessageId = 'invented'; },
    row => { row.retentionKnown = false; }, row => { row.provenance.providerRetention.viewOnce = true; },
    row => { row.provenance.authorAliases = [null]; }, row => { row.externalId = 'live-provider-id'; },
    row => { row.metadata.media[0].path = 'private'; }, row => { row.deleted = true; },
    row => { row.provenance.providerRetention.expiresAt = '2020-01-01T00:00:00.000Z'; },
  ]) {
    const row = structuredClone(result.record); change(row);
    assert.throws(() => connectorModule.validateSnapshotRecord(row, manifest),
      { code: 'connector-invalid-signal-snapshot-record' });
  }
});

test('Signal streaming bounds bytes, rejects malformed input and resumes a confirmed prefix without plaintext state', async () => {
  const fs = require('node:fs'), path = require('node:path');
  const { Readable } = require('node:stream');
  const { importSignalStream, decodedLines } = require('../scripts/import-messaging-corpus.cjs');
  const root = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'athena-signal-stream-'));
  try {
    const config = { mode: 'signal-backup-archive', channel: 'signal', accountId: 'signal-fixture',
      sourceId: randomUUID(), endpoint: 'https://fixture.invalid/api/communication/native/corpus',
      stateFile: path.join(root, 'state.json') };
    const manifest = signalManifest(6);
    const rows = Array.from({ length: 6 }, (_, i) => decodedSignal(String(i), { text: 'x'.repeat(200000) }));
    let interrupt = true;
    const batches = [];
    const connector = { authorized: async () => {}, sendArchive: async (_manifest, records, checkpoint, complete) => {
      if (interrupt && complete) { interrupt = false; throw new Error('connector-interrupted'); }
      assert(Buffer.byteLength(JSON.stringify(records)) <= connectorModule.MAX_BYTES);
      records.forEach(record => connectorModule.validateSnapshotRecord(record, manifest));
      batches.push({ records: records.map(record => record.externalId), checkpoint, complete });
    } };
    async function* objects(values = rows) { yield manifest; yield* values; }
    await assert.rejects(importSignalStream(config, objects(), { connector }), /connector-interrupted/);
    assert.equal(batches.length, 1); assert.equal(batches[0].records.length, 5);
    const state = JSON.parse(fs.readFileSync(config.stateFile, 'utf8'));
    assert.equal(state.offset, 5); assert.equal(state.complete, false);
    const result = await importSignalStream(config, objects(), { connector });
    assert.equal(result.accepted, 6);
    assert.equal(batches.length, 2); assert.equal(batches[1].records.length, 1);
    assert.equal(batches[1].complete, true);
    assert.equal(fs.readdirSync(root).length, 1, 'only a content-free checkpoint is written');
    await assert.rejects(decodedLines(Readable.from([Buffer.alloc(connectorModule.MAX_BYTES + 1, 120)])).next(),
      /connector-line-too-large/);
    await assert.rejects(decodedLines(Readable.from([Buffer.from([0xc3]), Buffer.from([0x28, 10])])).next(),
      { code: 'ERR_ENCODING_INVALID_ENCODED_DATA' });
    const broken = structuredClone(rows); broken[0].retention = {};
    await assert.rejects(importSignalStream(config, objects(broken), { connector }),
      { code: 'connector-invalid-signal-decoded-record' });
    assert.equal(fs.existsSync(config.stateFile + '.lock'), false);
    async function* failedDecoder() { yield manifest; yield* rows; throw new Error('connector-decoder-unconfirmed'); }
    const failedConfig = { ...config, stateFile: path.join(root, 'failed-state.json') };
    await assert.rejects(importSignalStream(failedConfig, failedDecoder(), { connector }), /connector-decoder-unconfirmed/);
    assert.equal(JSON.parse(fs.readFileSync(failedConfig.stateFile, 'utf8')).complete, false,
      'emitting the declared count does not make a failed decoder successful');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

async function fixture(work) {
  const db = new PGlite();
  await db.waitReady;
  const query = async (sql, params) => {
    if (sql.startsWith('CREATE TABLE') || sql.startsWith('ALTER TABLE')) { await db.exec(sql); return { rows: [] }; }
    return db.query(sql, params);
  };
  const pool = { query, connect: async () => ({ query, release() {} }) };
  const repository = createCommunicationCorpusRepository(pool);
  try { await repository.ensureSchema(); await work(repository, db); }
  finally { await db.close(); }
}
async function source(r, owner = OWNER, type = 'email') {
  const s = await r.register(owner, { accountId: 'fixture-account', sourceType: type, provider: 'google',
    label: 'Synthetic account', implementation: 'fixture', capabilities: { liveRead: true, ingest: true } });
  return r.configure(owner, s.id, { enabled: true, since: '2022-01-01T00:00:00Z' });
}
const message = (id, rest = {}) => ({ externalId: id, timestamp: '2023-02-01T12:00:00Z',
  subject: 'Scout launch', text: 'Niels discussed the archive.',
  sender: 'niels@example.test', direction: 'received',
  conversation: { externalId: 'thread-1' },
  participants: [{ identity: 'Niels@Example.Test', role: 'sender' }, { identity: 'me@example.test', role: 'recipient' }],
  attachments: [{ id: 'attachment-1', name: 'notes.pdf', size: 12, contentType: 'application/pdf' }], ...rest });

test('Signal streaming archive enforces source authority, resumes lost receipts, excludes unsafe content and preserves tombstones', async () => {
  await fixture(async r => {
    const fs = require('node:fs'), path = require('node:path');
    const { importSignalStream, decodedLines } = require('../scripts/import-messaging-corpus.cjs');
    const { Readable } = require('node:stream');
    const root = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'athena-signal-archive-'));
    try {
      const corpus = createCommunicationCorpus({ repository: r, accounts: { list: async () => [] } });
      await assert.rejects(corpus.execute(OWNER, { operation: 'create-signal-archive', collectionId: 'signal-fixture' },
        { native: true }), { code: 'corpus-administrator-required' });
      const archive = await corpus.execute(OWNER, { operation: 'create-signal-archive', collectionId: 'signal-fixture' },
        { writable: true });
      assert.equal(archive.enabled, false);
      assert.equal(archive.type, 'signal');
      assert.equal(archive.archive.kind, 'signal-backup');
      assert.equal(archive.archive.retention, 'CONSERVATIVE');
      assert.equal(archive.archive.accountIdentity, 'UNKNOWN');
      assert.equal(archive.available, 'UNKNOWN');
      assert.equal(archive.capabilities.liveRead, false);
      const config = { mode: 'signal-backup-archive', channel: 'signal', accountId: 'signal-fixture',
        sourceId: archive.id, tokenFile: path.join(root, 'token'), spool: path.join(root, 'spool'),
        endpoint: 'https://fixture.invalid/api/communication/native/corpus', file: '-',
        stateFile: path.join(root, 'state.json') };
      fs.writeFileSync(config.tokenFile, 'x'.repeat(43));
      const rows = Array.from({ length: 251 }, (_, i) => decodedSignal(String(i), {
        chat: { id: 'chat-' + i % 3, type: ['direct', 'group', 'self'][i % 3] },
        direction: ['incoming', 'outgoing', 'unknown'][i % 3],
        ...(i === 1 ? { kind: 'system', text: '' } : i === 2 ? { kind: 'poll', text: '' } : {}),
        ...(i === 3 ? { author: { recipientId: 'unknown', aci: null, phone: null } } : {}),
        ...(i === 4 ? { retention: { known: true, disappearing: true, viewOnce: false,
          expiresAtMs: Date.parse('2099-01-01T00:00:00Z') } } : {}),
      }));
      rows.push(structuredClone(rows[0]), decodedSignal('deleted', { kind: 'remoteDeleted' }),
        decodedSignal('view-once', { retention: { known: true, disappearing: false, expiresAtMs: null, viewOnce: true } }),
        decodedSignal('unknown', { retention: { known: false, disappearing: null, expiresAtMs: null, viewOnce: null } }),
        decodedSignal('expired', { retention: { known: true, disappearing: true,
          expiresAtMs: Date.parse('2023-02-02T00:00:00Z'), viewOnce: false } }));
      const manifest = signalManifest(rows.length);
      const stream = (values = rows) => decodedLines(Readable.from(
        [manifest, ...values].map(row => Buffer.from(JSON.stringify(row) + '\n'))));
      const requests = [];
      let loseReceipt = true;
      const connector = connectorModule.createConnector(config, { fetchImpl: async (_url, init) => {
        const request = JSON.parse(init.body);
        const result = await corpus.execute(OWNER, request, { native: true });
        requests.push(request);
        if (request.input?.records.length && loseReceipt) {
          loseReceipt = false; throw new Error('connector-lost-receipt');
        }
        return new Response(JSON.stringify(result));
      } });
      await assert.rejects(importSignalStream(config, stream(), { connector }), { code: 'connector-source-not-authorized' });
      await corpus.configure(OWNER, archive.id, { enabled: true });
      await assert.rejects(corpus.configure(OWNER, archive.id, { retentionDays: null }), { code: 'corpus-invalid-retention' });
      await assert.rejects(importSignalStream(config, stream(), { connector }), /connector-lost-receipt/);
      assert.equal(fs.existsSync(config.stateFile), false);
      const imported = await importSignalStream(config, stream(), { connector });
      assert.equal(imported.accepted, 252);
      assert.deepEqual(imported.withheld, { 'remote-deleted': 1, 'view-once': 1, 'retention-unknown': 1, expired: 1 });
      assert.equal(imported.accountHistoryComplete, false);
      const batches = requests.filter(request => request.input?.records.length);
      assert.equal(batches[0].input.records.length, 250);
      assert.deepEqual(batches[0], batches[1], 'unacknowledged atomic batch must replay identically');
      const stored = await r.query(`SELECT id,external_id,body,provenance,expires_at,provider_expires_at
        FROM communication_messages WHERE source_id=$1`, [archive.id]);
      assert.equal(stored.rows.length, 251, '252 admitted input rows deduplicate to 251 snapshot identities');
      assert(stored.rows.every(row => row.provenance.provider === 'signal' && row.provenance.accountId === undefined
        && row.provenance.accountBinding === 'OPERATOR_ASSIGNED' && row.expires_at !== null));
      assert.equal(fs.existsSync(config.spool), false, 'streaming import must not write a plaintext spool');
      const state = fs.readFileSync(config.stateFile, 'utf8');
      assert(!state.includes('Synthetic Signal body') && !state.includes('15555550123'));
      const completedRequestCount = requests.length;
      assert.deepEqual(await importSignalStream(config, stream(), { connector }), imported);
      assert.equal(requests.length, completedRequestCount + 1, 'completed replay only rechecks authority and hashes the input');
      const changed = structuredClone(rows); changed[0].text = 'Changed prefix';
      await assert.rejects(importSignalStream(config, stream(changed), { connector }), /connector-input-changed/);
      await assert.rejects(importSignalStream(config, stream(rows.slice(0, -1)), { connector }), /connector-snapshot-count-mismatch/);

      const contacts = await source(r, OWNER, 'contacts');
      const contact = await r.upsert(OWNER, contacts.id, message('signal-contact', {
        subject: 'Exact phone contact', participants: [{ identity: '+15555550123', role: 'identity' }],
      }));
      const first = stored.rows.find(row => row.provenance.sourceRowId === '0');
      const read = await r.read(OWNER, first.id);
      assert.equal(read.record.participants.find(p => p.identity === '+15555550123').contactMatch.contacts[0].recordId, contact.id);
      assert.equal(read.record.participants.find(p => p.identity.startsWith('aci:')).contactMatch.status, 'UNMATCHED');
      const expiryRow = stored.rows.find(row => row.provenance.sourceRowId === '4');
      assert.equal(new Date(expiryRow.provider_expires_at).toISOString(), '2099-01-01T00:00:00.000Z');
      assert(new Date(expiryRow.expires_at) < new Date(expiryRow.provider_expires_at));
      const lastBatch = batches.at(-1).input;
      const lastId = lastBatch.records[0].externalId;
      await r.redact(OWNER, archive.id, [lastId]);
      await connector.sendArchive(manifest, lastBatch.records, lastBatch.checkpoint, true);
      const last = await r.query('SELECT deleted,body FROM communication_messages WHERE source_id=$1 AND external_id=$2', [archive.id, lastId]);
      assert.equal(last.rows[0].deleted, true); assert.equal(last.rows[0].body, '');
      const unsafe = structuredClone(lastBatch);
      unsafe.records[0].provenance.providerRetention.viewOnce = true;
      await assert.rejects(corpus.execute(OWNER, { operation: 'archive-import', sourceId: archive.id, input: unsafe },
        { native: true }), { code: 'corpus-invalid-signal-snapshot-record' });
      await assert.rejects(corpus.execute(OWNER, { operation: 'ingest', sourceId: archive.id,
        input: { stream: 'live', records: [{ ...lastBatch.records[0], provenance: { acquisition: 'provider-live' } }] } },
      { native: true }), { code: 'corpus-messaging-history-unqualified' });
      const live = (await corpus.discover(OWNER)).find(row => row.type === 'signal' && !row.archive);
      await corpus.connector(OWNER, live.id, { implementation: 'fixture-live',
        capabilities: { ingest: true, stableIds: true, retention: 'KNOWN' } });
      await corpus.configure(OWNER, live.id, { enabled: true });
      await assert.rejects(corpus.execute(OWNER, { operation: 'archive-import', sourceId: live.id, input: lastBatch },
        { native: true }), { code: 'corpus-archive-source-not-authorized' });
      await assert.rejects(corpus.execute('other-owner', { operation: 'archive-import', sourceId: archive.id, input: lastBatch },
        { native: true }), { code: 'corpus-archive-source-not-authorized' });
      await assert.rejects(corpus.execute(OWNER, { operation: 'archive-import', sourceId: archive.id, input: lastBatch },
        { native: true, assertCurrent: async () => false }), { code: 'corpus-authorization-expired' });
      await corpus.configure(OWNER, archive.id, { enabled: false });
      await assert.rejects(importSignalStream(config, stream(), { connector }), { code: 'connector-source-not-authorized' });
      assert.equal(fs.readFileSync(config.stateFile, 'utf8'), state, 'revocation must not advance private import state');
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
  });
});

test('messaging matches only exact international contact phones, exposes ambiguity and withdraws disconnected matches', async () => {
  await fixture(async r => {
    const contactSource = await source(r, OWNER, 'contacts'), messagingSource = await source(r, OWNER, 'whatsapp');
    const contact = await r.upsert(OWNER, contactSource.id, message('contact-one', {
      subject: 'Contact fixture', participants: [{ identity: '+1 (555) 555-0123', role: 'identity' }],
    }));
    const item = await r.upsert(OWNER, messagingSource.id, message('phone-message', { participants: [
      { identity: '15555550123@s.whatsapp.net', role: 'sender', name: 'Untrusted source label' },
      { identity: '15555550123@lid', role: 'recipient' }, { identity: '5555550123', role: 'recipient' },
    ] }));
    const read = await r.read(OWNER, item.id);
    const matched = read.record.participants.find(p => p.identity.endsWith('@s.whatsapp.net')).contactMatch;
    assert.equal(matched.status, 'MATCHED'); assert.equal(matched.contacts[0].recordId, contact.id);
    assert.equal(matched.contacts[0].name, 'Contact fixture');
    assert.equal(read.record.participants.find(p => p.identity.endsWith('@lid')).contactMatch.status, 'UNMATCHED');
    assert.equal(read.record.participants.find(p => p.identity === '5555550123').contactMatch.status, 'UNMATCHED');
    await r.upsert(OWNER, contactSource.id, message('contact-two', {
      participants: [{ identity: '0015555550123', role: 'identity' }],
    }));
    const search = await r.search(OWNER, { sourceIds: [messagingSource.id] });
    assert.equal(search.results[0].participants.find(p => p.role === 'sender').contactMatch.status, 'AMBIGUOUS');
    await r.disconnect(OWNER, contactSource.id);
    assert.equal((await r.read(OWNER, item.id)).record.participants.find(p => p.role === 'sender').contactMatch.status, 'UNMATCHED');
  });
});

test('new WhatsApp sources default to Forever without changing Signal retention behavior', async () => {
  await fixture(async r => {
    const whatsapp = await source(r, OWNER, 'whatsapp'), signal = await source(r, OWNER, 'signal');
    assert.equal(whatsapp.config.retentionDays, null);
    assert.equal(signal.config.retentionDays, 365);
    await assert.rejects(r.configure(OWNER, signal.id, { retentionDays: null }), { code: 'corpus-invalid-retention' });
    const expiredAt = '2020-01-01T00:00:00.000Z';
    const record = await r.upsert(OWNER, whatsapp.id, message('past-provider-expiry', {
      expiresAt: expiredAt, disappearing: true, retentionKnown: true,
    }));
    await r.expire(OWNER);
    const read = await r.read(OWNER, record.id);
    assert.equal(read.record.deleted, false);
    assert.equal(read.record.expires_at, null);
    assert.equal(new Date(read.record.provider_expires_at).toISOString(), expiredAt);
    assert.equal(read.record.disappearing, true);

    const unknownRetention = await r.upsert(OWNER, whatsapp.id, message('unknown-provider-retention', {
      expiresAt: expiredAt, retentionKnown: false, disappearing: null,
      provenance: { providerRetention: { known: false, expiresAt: expiredAt } },
    }));
    await r.expire(OWNER);
    const unknownRead = await r.read(OWNER, unknownRetention.id);
    assert.equal(unknownRead.record.deleted, false);
    assert.equal(unknownRead.record.expires_at, null);
    assert.equal(new Date(unknownRead.record.provider_expires_at).toISOString(), expiredAt);
    assert.equal(unknownRead.record.disappearing, null);
    assert.equal(unknownRead.record.provenance.providerRetention.known, false);

    const signalRecord = await r.upsert(OWNER, signal.id, message('signal-default-retention', {
      disappearing: false, retentionKnown: true,
    }));
    const signalRead = await r.read(OWNER, signalRecord.id);
    assert.equal(signalRead.record.provider_expires_at, null);
    assert(Date.parse(signalRead.record.expires_at) - Date.now() > 364 * 86400000);

    const signalExpiry = new Date(Date.now() + 3600000).toISOString();
    const disappearingSignal = await r.upsert(OWNER, signal.id, message('signal-provider-expiry', {
      disappearing: true, expiresAt: signalExpiry, retentionKnown: true,
    }));
    const disappearingSignalRead = await r.read(OWNER, disappearingSignal.id);
    assert.equal(new Date(disappearingSignalRead.record.expires_at).toISOString(), signalExpiry);
    assert.equal(new Date(disappearingSignalRead.record.provider_expires_at).toISOString(), signalExpiry);
  });
});

test('messaging replay preserves live edits and local tombstones while rejecting provider deletion sync', async () => {
  await fixture(async r => {
    const corpus = createCommunicationCorpus({ repository: r, accounts: { list: async () => [] } });
    const s = (await corpus.discover(OWNER)).find(v => v.type === 'whatsapp');
    await corpus.connector(OWNER, s.id, { implementation: 'fixture-qualified',
      capabilities: { ingest: true, stableIds: true, retention: 'KNOWN', historical: true } });
    await corpus.configure(OWNER, s.id, { enabled: true });
    const push = (record, stream) => corpus.ingest(OWNER, s.id, { records: [record], stream, checkpoint: { offset: 1 } });
    const live = message('canonical', { revision: '1796240000000', text: 'Current provider edit',
      provenance: { acquisition: 'provider-live' }, expiresAt: new Date(Date.now() + 60000).toISOString() });
    const first = await push(live, 'live');
    await assert.rejects(push({ ...live, text: 'Stale backup', provenance: { acquisition: 'backup-import' } }, 'import:fixture'),
      { code: 'corpus-messaging-history-unqualified' });
    assert.equal((await r.read(OWNER, first.results[0].id)).record.body, 'Current provider edit');
    assert.equal(await r.state(OWNER, s.id, 'connector:import:fixture'), null);
    await push({ ...live, revision: '1796230000000', text: 'Older edit' }, 'live');
    assert.equal((await r.read(OWNER, first.results[0].id)).record.body, 'Current provider edit');
    await assert.rejects(push({ ...live, text: 'Conflicting same revision' }, 'live'), { code: 'corpus-messaging-revision-conflict' });
    await push({ ...live, revision: '1796250000000', text: 'Newer provider edit' }, 'live');
    assert.equal((await r.read(OWNER, first.results[0].id)).record.body, 'Newer provider edit');
    assert.equal(await r.state(OWNER, s.id, 'connector:import:fixture'), null);
    assert.equal((await r.state(OWNER, s.id, 'connector:live')).checkpoint.offset, 1);
    await push(message('second', { provenance: { acquisition: 'provider-live' } }), 'live');
    await r.query("UPDATE communication_conversations SET expires_at=now()-interval '1 second' WHERE source_id=$1", [s.id]);
    await push(message('third', { provenance: { acquisition: 'provider-live' } }), 'live');
    const conversation = (await r.query('SELECT expires_at FROM communication_conversations WHERE source_id=$1', [s.id])).rows[0];
    assert.equal(conversation.expires_at, null, 'Forever messaging conversations have no local expiry');
    await assert.rejects(push({ ...live, deleted: true }, 'live'),
      { code: 'corpus-whatsapp-deletion-sync-unsupported' });
    await push({ ...live, text: 'Must not revive' }, 'live');
    assert.equal((await r.read(OWNER, first.results[0].id)).record.body, 'Newer provider edit',
      'a rejected provider tombstone cannot redact or replace the live record');
    assert.equal(await r.redact(OWNER, s.id, [live.externalId]), 1,
      'explicit local corpus deletion remains available');
    await assert.rejects(r.read(OWNER, first.results[0].id), { code: 'corpus-record-not-found' });
  });
});

test('historical WhatsApp and Signal records are rejected atomically while provider-live pushes remain accepted', async () => {
  await fixture(async r => {
    const corpus = createCommunicationCorpus({ repository: r, accounts: { list: async () => [] } });
    const sources = await corpus.discover(OWNER);
    for (const type of ['whatsapp', 'signal']) {
      const source = sources.find(row => row.type === type);
      await corpus.connector(OWNER, source.id, { implementation: 'fixture-qualified',
        capabilities: { ingest: true, stableIds: true, retention: 'KNOWN', historical: true } });
      await corpus.configure(OWNER, source.id, { enabled: true });
      const chat = type === 'whatsapp' ? '15555550123@s.whatsapp.net' : 'signal-chat-fixture';
      const makeRecord = (id, acquisition, text) => message(type === 'whatsapp'
        ? connectorModule.whatsappExternalId(chat, id, 'received') : 'signal-' + id, {
        text, conversation: { externalId: chat, type: 'direct' }, retentionKnown: true, disappearing: true,
        expiresAt: new Date(Date.now() + 60000).toISOString(),
        provenance: { acquisition, providerMessageId: id },
      });
      const backup = makeRecord('backup', 'backup-import', 'Synthetic backup body');
      await assert.rejects(corpus.ingest(OWNER, source.id, {
        records: [backup], stream: 'import:fixture', checkpoint: { offset: 1 },
      }), { code: 'corpus-messaging-history-unqualified' });
      await assert.rejects(corpus.ingest(OWNER, source.id, {
        records: [makeRecord('history', 'provider-history', 'Synthetic provider history')],
        stream: 'live', checkpoint: { offset: 2 },
      }), { code: 'corpus-messaging-history-unqualified' });
      await assert.rejects(corpus.ingest(OWNER, source.id, {
        records: [makeRecord('live-first', 'provider-live', 'Synthetic live body'),
          makeRecord('history-second', 'backup-import', 'Synthetic backup body')],
        stream: 'live', checkpoint: { offset: 3 },
      }), { code: 'corpus-messaging-history-unqualified' });
      assert.equal((await r.query('SELECT id FROM communication_messages WHERE source_id=$1', [source.id])).rows.length, 0,
        'rejected historical or mixed batches must not persist any records');
      assert.equal(await r.state(OWNER, source.id, 'connector:import:fixture'), null);
      assert.equal(await r.state(OWNER, source.id, 'connector:live'), null);

      const live = await corpus.ingest(OWNER, source.id, {
        records: [makeRecord('live', 'provider-live', 'Synthetic verified live body')],
        stream: 'live', checkpoint: { offset: 4 },
      });
      assert.equal(live.results.length, 1);
      assert.equal((await r.query('SELECT id FROM communication_messages WHERE source_id=$1', [source.id])).rows.length, 1);
      if (type === 'whatsapp') {
        const externalId = live.results[0].externalId;
        const badBatch = {
          records: [makeRecord('mixed-live', 'provider-live', 'Must roll back'),
            { ...makeRecord('provider-delete', 'provider-live', ''), deleted: true }],
          deletedIds: [externalId], stream: 'live', checkpoint: { offset: 5 },
        };
        await assert.rejects(corpus.ingest(OWNER, source.id, badBatch),
          { code: 'corpus-whatsapp-deletion-sync-unsupported' });
        await assert.rejects(corpus.ingest(OWNER, source.id, {
          records: [], deletedIds: [externalId], stream: 'live', checkpoint: { offset: 6 },
        }), { code: 'corpus-whatsapp-deletion-sync-unsupported' });
        assert.equal((await r.query('SELECT id FROM communication_messages WHERE source_id=$1', [source.id])).rows.length, 1,
          'provider delete and mixed batches are rejected before any row or checkpoint is written');
        assert.equal((await r.read(OWNER, live.results[0].id)).record.body, 'Synthetic verified live body');
        assert.equal((await r.state(OWNER, source.id, 'connector:live')).checkpoint.offset, 4);
      }
    }
  });
});

test('WhatsApp capture preserves available view-once text and media metadata with unknown expiry', () => {
  const { whatsappEvent, signalEvent, whatsappExternalId } = connectorModule;
  const config = { channel: 'whatsapp', accountId: 'external:whatsapp', allowedChats: ['123456789@g.us'] };
  const event = { info: { chat: config.allowedChats[0], id: 'provider-id', sender: '15555550123@s.whatsapp.net',
    timestamp: Math.floor(Date.now() / 1000), isFromMe: false }, message: { conversation: 'Full provider body' } };
  const unknown = whatsappEvent(event, config);
  assert.equal(unknown.record.text, 'Full provider body');
  assert.equal(unknown.record.retentionKnown, false);
  assert.equal(unknown.record.disappearing, null);
  assert.deepEqual(unknown.record.provenance.providerRetention, { known: false });
  event.athenaRetention = { schema: 1, known: true, disappearing: false, viewOnce: false };
  const item = whatsappEvent(event, config);
  assert.equal(item.record.externalId, whatsappExternalId(event.info.chat, 'provider-id', 'received', event.info.sender));
  assert.equal(item.record.text, 'Full provider body');
  const unknownFlags = whatsappEvent({ ...event, athenaRetention: { ...event.athenaRetention, known: false } }, config);
  assert.equal(unknownFlags.record.retentionKnown, false);
  const partialExpiry = whatsappEvent({ ...event, athenaRetention: {
    ...event.athenaRetention, disappearing: true,
  } }, config);
  assert.equal(partialExpiry.record.retentionKnown, false);
  assert.equal(partialExpiry.record.disappearing, true, 'observed provider status is retained while expiry remains unknown');
  const elapsed = '2020-01-01T00:00:00.000Z';
  const expiredAvailable = whatsappEvent({ ...event, athenaRetention: {
    schema: 1, known: true, disappearing: true, viewOnce: false, expiresAt: elapsed,
  } }, config);
  assert.equal(connectorModule.validateEnvelope(expiredAvailable, config).record.expiresAt, elapsed);
  const oneTime = whatsappEvent({ ...event, message: { viewOnceMessage: {
    message: { conversation: 'Available one-time text' },
  } } }, config);
  assert.equal(oneTime.record.text, 'Available one-time text');
  assert.deepEqual(oneTime.record.metadata.lifecycle, { status: 'view-once', actor: 'unknown' });
  assert.equal(connectorModule.validateEnvelope(oneTime, config).record.text, 'Available one-time text');
  const oneTimeCaption = whatsappEvent({ ...event, message: { viewOnceMessageV2: { message: {
    imageMessage: { caption: 'Available one-time caption', mimetype: 'image/jpeg', fileLength: 1234,
      url: 'https://media.invalid/payload', mediaKey: 'not-retained' },
  } } } }, config);
  assert.equal(oneTimeCaption.record.text, 'Available one-time caption');
  assert.deepEqual(oneTimeCaption.record.metadata, {
    messageType: 'imageMessage', media: [{ type: 'image', mimeType: 'image/jpeg', sizeBytes: 1234 }],
    lifecycle: { status: 'view-once', actor: 'unknown' },
  });
  const mediaOnly = whatsappEvent({ ...event, info: { ...event.info, id: 'media-only' },
    message: { imageMessage: { mimetype: 'image/jpeg', fileLength: 0,
      url: 'https://media.invalid/payload', directPath: '/private/media' } } }, config);
  assert.equal(mediaOnly.record.text, '', 'do not invent body text for media-only events');
  assert.deepEqual(mediaOnly.record.metadata, {
    messageType: 'imageMessage', media: [{ type: 'image', mimeType: 'image/jpeg', sizeBytes: 0 }],
  }, 'only native media type, MIME and size are projected; URLs and paths are excluded');
  const revoked = whatsappEvent({ ...event, message: { protocolMessage: { type: 'REVOKE',
    key: { id: 'provider-id', fromMe: false, participant: event.info.sender } } } }, config);
  assert.equal(revoked.withheld, 'unsupported-control-event');
  assert.equal(connectorModule.validateEnvelope({ ...item,
    record: { ...item.record, deleted: true, text: '' } }, config).withheld, 'unsupported-control-event',
  'legacy REVOKE tombstones must not delete retained content during spool revalidation');
  assert.throws(() => whatsappEvent({ ...event, info: { ...event.info, id: undefined } }, config), /identity-required/);
  const sender = randomUUID(), at = Date.now(), signalConfig = {
    channel: 'signal', accountId: 'external:signal', signalAccount: '+15555550124', allowedChats: [sender],
  };
  const signal = { account: signalConfig.signalAccount, envelope: { sourceUuid: sender, sourceNumber: '+15555550123',
    dataMessage: { timestamp: at, message: 'Whole Signal body', expiresInSeconds: 0, viewOnce: false } } };
  const received = signalEvent(signal, signalConfig);
  assert.equal(received.record.retentionKnown, true);
  assert.equal(received.record.participants[1].identity, '+15555550123');
  const signalUnknownInvalidExpiry = { ...received, record: { ...received.record, retentionKnown: false,
    expiresAt: 'not-an-iso-date', provenance: { ...received.record.provenance,
      providerRetention: { known: false, expiresAt: 'also-not-an-iso-date' } } } };
  assert.equal(connectorModule.validateEnvelope(signalUnknownInvalidExpiry, signalConfig).withheld, 'retention-unknown',
    'Signal keeps its original retention-first failure ordering');
  const signalLifecycleMetadata = { ...received, record: { ...received.record,
    metadata: { lifecycle: { status: 'view-once', actor: 'unknown' } } } };
  assert.equal(connectorModule.validateEnvelope(signalLifecycleMetadata, signalConfig).record.text, 'Whole Signal body',
    'WhatsApp lifecycle normalization must not change Signal admission');
  assert.throws(() => signalEvent({ ...signal, account: '+15555550999' }, signalConfig), /source-mismatch/);
  const groupEvent = { ...signal, envelope: { ...signal.envelope, dataMessage: {
    ...signal.envelope.dataMessage, groupInfo: { groupId: 'approved-only-by-account-opt-in' },
  } } };
  assert.equal(signalEvent(groupEvent, signalConfig).withheld, 'outside-authorized-scope',
    'legacy exact-chat scope continues to exclude unselected groups');
  const accountScope = { ...signalConfig, signalScope: 'account', allowedChats: [] };
  assert.equal(signalEvent(groupEvent, accountScope).record.conversation.externalId,
    'approved-only-by-account-opt-in', 'explicit account scope includes direct and group events from that account');
  const path = require('node:path');
  const signalConfigShape = { ...signalConfig, sourceId: randomUUID(),
    endpoint: 'https://fixture.invalid/api/communication/native/corpus',
    tokenFile: path.resolve('private-signal-token'), spool: path.resolve('private-signal-spool') };
  assert.equal(connectorModule.connectorConfig({ ...signalConfigShape, allowedChats: [sender] }).signalScope,
    'selected-chats', 'omitted scope preserves the default exact-chat policy');
  assert.equal(connectorModule.connectorConfig({ ...signalConfigShape,
    signalScope: 'account', allowedChats: undefined }).signalScope, 'account');
  assert.throws(() => connectorModule.connectorConfig({ ...signalConfigShape, allowedChats: [] }), /invalid-configuration/,
    'account-wide reception is off unless explicitly selected');
  assert.throws(() => connectorModule.connectorConfig({ ...signalConfigShape, signalScope: 'account',
    allowedChats: [sender] }), /invalid-configuration/, 'account mode cannot silently override an exact allowlist');
  assert.throws(() => connectorModule.connectorConfig({ ...signalConfigShape, signalScope: 'account',
    signalAccount: 'not-an-e164-account' }), /invalid-configuration/);
  signal.envelope.dataMessage.expiresInSeconds = 600;
  assert.equal(signalEvent(signal, signalConfig).withheld, 'retention-unknown');
  delete signal.envelope.dataMessage.expiresInSeconds;
  assert.equal(signalEvent(signal, signalConfig).withheld, 'retention-unknown');
  signal.envelope.dataMessage = { timestamp: at + 1, remoteDelete: { targetTimestamp: at } };
  assert.equal(signalEvent(signal, signalConfig).record.externalId, received.record.externalId);
  assert.equal(signalEvent(signal, signalConfig).record.deleted, true);
});

test('Signal sent-sync records preserve destination identity, Note-to-Self direction and outbound safeguards', () => {
  const { signalEvent } = connectorModule, local = randomUUID(), recipient = randomUUID(), at = Date.now();
  const config = { channel: 'signal', accountId: 'external:signal', signalAccount: '+15555550124',
    signalScope: 'account', allowedChats: [] };
  const event = { account: config.signalAccount, envelope: { sourceUuid: local, sourceNumber: config.signalAccount,
    syncMessage: { sentMessage: { destination: '+15555550123', destinationNumber: '+15555550123',
      destinationUuid: recipient, timestamp: at, message: 'Sent fixture', expiresInSeconds: 0, viewOnce: false } } } };
  const sent = signalEvent(event, config).record;
  assert.equal(sent.direction, 'sent');
  assert.equal(sent.sender, local);
  assert.equal(sent.conversation.externalId, recipient);
  assert.equal(sent.conversation.type, 'direct');
  assert.equal(sent.externalId, JSON.stringify([recipient, local, at]));
  assert.equal(sent.provenance.providerMessageId, String(at));
  assert.equal(sent.provenance.providerChatId, recipient);
  assert(sent.participants.some(p => p.identity === recipient && p.role === 'recipient'));
  assert(sent.participants.some(p => p.identity === '+15555550123' && p.role === 'recipient'
    && p.providerIdentity === recipient), 'The provider phone alias is available for exact contact matching');
  assert.equal(signalEvent(event, config).record.externalId, sent.externalId, 'Replay preserves the canonical message ID');

  const noteToSelf = structuredClone(event);
  noteToSelf.envelope.syncMessage.sentMessage.destination = config.signalAccount;
  noteToSelf.envelope.syncMessage.sentMessage.destinationNumber = config.signalAccount;
  noteToSelf.envelope.syncMessage.sentMessage.destinationUuid = local;
  noteToSelf.envelope.syncMessage.sentMessage.timestamp = at + 1;
  const self = signalEvent(noteToSelf, config).record;
  assert.equal(self.direction, 'sent');
  assert.equal(self.conversation.externalId, local);
  assert.equal(self.sender, local);
  assert(self.participants.some(p => p.identity === config.signalAccount && p.role === 'recipient'
    && p.providerIdentity === local));

  const groupId = 'provider-group-base64==';
  const group = structuredClone(event);
  group.envelope.syncMessage.sentMessage.groupInfo = { groupId, type: 'DELIVER' };
  group.envelope.syncMessage.sentMessage.timestamp = at + 2;
  const selected = { ...config, signalScope: 'selected-chats', allowedChats: [groupId] };
  assert.equal(signalEvent(group, selected).record.conversation.externalId, groupId);
  assert.equal(signalEvent(event, selected).withheld, 'outside-authorized-scope',
    'Sent messages obey the existing exact-chat allowlist');
  assert.throws(() => signalEvent({ ...event, account: '+15555550999' }, config), /source-mismatch/);
  assert.throws(() => signalEvent({ ...event, envelope: { ...event.envelope,
    sourceNumber: '+15555550000' } }, config), /source-mismatch/);

  const missingDestination = structuredClone(event);
  delete missingDestination.envelope.syncMessage.sentMessage.destinationUuid;
  delete missingDestination.envelope.syncMessage.sentMessage.destinationNumber;
  assert.throws(() => signalEvent(missingDestination, config), /identity-required/,
    'The deprecated destination label is not used to invent a canonical conversation');
  const expiring = structuredClone(event);
  expiring.envelope.syncMessage.sentMessage.expiresInSeconds = 600;
  assert.equal(signalEvent(expiring, config).withheld, 'retention-unknown');
  const unknownExpiry = structuredClone(event);
  delete unknownExpiry.envelope.syncMessage.sentMessage.expiresInSeconds;
  assert.equal(signalEvent(unknownExpiry, config).withheld, 'retention-unknown');
  const viewOnce = structuredClone(event);
  viewOnce.envelope.syncMessage.sentMessage.viewOnce = true;
  assert.equal(signalEvent(viewOnce, config).withheld, 'view-once');
  const edit = structuredClone(event);
  edit.envelope.editMessage = { targetSentTimestamp: at + 500,
    dataMessage: { timestamp: at + 500, message: 'Unrelated envelope edit', expiresInSeconds: 0, viewOnce: false } };
  edit.envelope.syncMessage.sentMessage.editMessage = { targetSentTimestamp: at,
    dataMessage: { timestamp: at + 3, message: 'Edited fixture', expiresInSeconds: 0, viewOnce: false } };
  const edited = signalEvent(edit, config).record;
  assert.equal(edited.externalId, sent.externalId, 'Sent edits retain the original canonical key');
  assert.equal(edited.revision, String(at + 3));
  assert.equal(edited.text, 'Edited fixture');
  assert.equal(edited.direction, 'sent');
  const unsafeEdit = structuredClone(edit);
  unsafeEdit.envelope.syncMessage.sentMessage.editMessage.dataMessage.expiresInSeconds = 600;
  const redactedEdit = signalEvent(unsafeEdit, config).record;
  assert.equal(redactedEdit.externalId, sent.externalId);
  assert.equal(redactedEdit.deleted, true, 'Unsafe edited retention tombstones the previously retained body');
  assert.equal(redactedEdit.text, undefined);
  const unknownExpiryEdit = structuredClone(edit);
  delete unknownExpiryEdit.envelope.syncMessage.sentMessage.editMessage.dataMessage.expiresInSeconds;
  assert.equal(signalEvent(unknownExpiryEdit, config).record.deleted, true);
  const viewOnceEdit = structuredClone(edit);
  viewOnceEdit.envelope.syncMessage.sentMessage.editMessage.dataMessage.viewOnce = true;
  assert.equal(signalEvent(viewOnceEdit, config).record.deleted, true);
  const malformedEdit = structuredClone(edit);
  malformedEdit.envelope.syncMessage.sentMessage.editMessage.targetSentTimestamp = 0;
  assert.throws(() => signalEvent(malformedEdit, config), /identity-required/,
    'Malformed edit targets are rejected instead of tombstoning another message');
  const deletion = structuredClone(event);
  deletion.envelope.syncMessage.sentMessage.timestamp = at + 5;
  deletion.envelope.syncMessage.sentMessage.remoteDelete = { targetTimestamp: at, timestamp: at + 5 };
  delete deletion.envelope.syncMessage.sentMessage.message;
  delete deletion.envelope.syncMessage.sentMessage.expiresInSeconds;
  delete deletion.envelope.syncMessage.sentMessage.viewOnce;
  const deleted = signalEvent(deletion, config).record;
  assert.equal(deleted.externalId, sent.externalId, 'Sent remote deletes target the original canonical key');
  assert.equal(deleted.deleted, true);
  const malformedDelete = structuredClone(deletion);
  malformedDelete.envelope.syncMessage.sentMessage.remoteDelete.targetTimestamp = 0;
  assert.throws(() => signalEvent(malformedDelete, config), /identity-required/,
    'Malformed delete targets are rejected rather than inferred');
  assert.equal(signalEvent({ account: config.signalAccount, envelope: { sourceUuid: local,
    syncMessage: { blockedNumbers: [] } } }, config).withheld, 'unsupported-message');
});

test('Signal sent edits and remote deletes reconcile the original record and redact unsafe edits', async () => {
  await fixture(async r => {
    const signalSource = await source(r, OWNER, 'signal');
    const local = randomUUID(), recipient = randomUUID(), at = Date.now();
    const config = { channel: 'signal', accountId: 'external:signal', signalAccount: '+15555550124',
      signalScope: 'account', allowedChats: [] };
    const event = (timestamp, text) => ({ account: config.signalAccount, envelope: {
      sourceUuid: local, sourceNumber: config.signalAccount, syncMessage: { sentMessage: {
        destinationNumber: '+15555550123', destinationUuid: recipient, timestamp,
        message: text, expiresInSeconds: 0, viewOnce: false,
      } },
    } });
    const persist = async raw => {
      const envelope = connectorModule.signalEvent(raw, config);
      assert.equal(envelope.withheld, undefined);
      return r.transaction(OWNER, signalSource.id, repo => repo.upsert(OWNER, signalSource.id, envelope.record));
    };

    const initialEvent = event(at, 'Original outgoing body');
    const original = await persist(initialEvent);
    assert.equal((await r.read(OWNER, original.id)).record.body, 'Original outgoing body');

    const safeEdit = event(at + 1, 'Ignored stale parent body');
    safeEdit.envelope.editMessage = { targetSentTimestamp: at + 500,
      dataMessage: { timestamp: at + 500, message: 'Unrelated envelope edit', expiresInSeconds: 0, viewOnce: false } };
    safeEdit.envelope.syncMessage.sentMessage.editMessage = { targetSentTimestamp: at,
      dataMessage: { timestamp: at + 1, message: 'Updated outgoing body', expiresInSeconds: 0, viewOnce: false } };
    const updated = await persist(safeEdit);
    assert.equal(updated.id, original.id);
    assert.equal((await r.read(OWNER, original.id)).record.body, 'Updated outgoing body');

    const malformedEdit = structuredClone(safeEdit);
    malformedEdit.envelope.syncMessage.sentMessage.editMessage.targetSentTimestamp = 0;
    assert.throws(() => connectorModule.signalEvent(malformedEdit, config), /identity-required/);
    assert.equal((await r.read(OWNER, original.id)).record.body, 'Updated outgoing body',
      'An invalid target cannot redact a different retained message');

    const unsafeEdit = event(at + 2, 'Ignored stale parent body');
    unsafeEdit.envelope.syncMessage.sentMessage.editMessage = { targetSentTimestamp: at,
      dataMessage: { timestamp: at + 2, message: 'Unsafe replacement', expiresInSeconds: 60, viewOnce: false } };
    const unsafeTombstone = await persist(unsafeEdit);
    assert.equal(unsafeTombstone.id, original.id);
    assert.equal(unsafeTombstone.deleted, true);
    const redacted = (await r.query('SELECT body,deleted FROM communication_messages WHERE id=$1', [original.id])).rows[0];
    assert.equal(redacted.body, '');
    assert.equal(redacted.deleted, true);
    await assert.rejects(r.read(OWNER, original.id), { code: 'corpus-record-not-found' });
    const replay = await persist(initialEvent);
    assert.equal(replay.deleted, true, 'A stale sent copy cannot revive a policy-redacted body');
    await assert.rejects(r.read(OWNER, original.id), { code: 'corpus-record-not-found' });

    const secondEvent = event(at + 10, 'Body removed remotely');
    const second = await persist(secondEvent);
    const remoteDelete = event(at + 12, '');
    remoteDelete.envelope.syncMessage.sentMessage.remoteDelete = { targetTimestamp: at + 10, timestamp: at + 12 };
    delete remoteDelete.envelope.syncMessage.sentMessage.message;
    delete remoteDelete.envelope.syncMessage.sentMessage.expiresInSeconds;
    delete remoteDelete.envelope.syncMessage.sentMessage.viewOnce;
    const malformedDelete = structuredClone(remoteDelete);
    malformedDelete.envelope.syncMessage.sentMessage.remoteDelete.targetTimestamp = 0;
    assert.throws(() => connectorModule.signalEvent(malformedDelete, config), /identity-required/);
    assert.equal((await r.read(OWNER, second.id)).record.body, 'Body removed remotely',
      'A malformed deletion target cannot redact the retained message');
    const deleted = await persist(remoteDelete);
    assert.equal(deleted.id, second.id);
    assert.equal(deleted.deleted, true);
    await assert.rejects(r.read(OWNER, second.id), { code: 'corpus-record-not-found' });
    const row = (await r.query('SELECT body,deleted FROM communication_messages WHERE id=$1', [second.id])).rows[0];
    assert.equal(row.body, '');
    assert.equal(row.deleted, true);
  });
});

test('durable connector filters before spooling, rejects disabled scope, bounds batches and checks actual receipts', async () => {
  const fs = require('node:fs'), path = require('node:path');
  const root = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'athena-messaging-'));
  try {
    const config = { channel: 'whatsapp', accountId: 'external:whatsapp', sourceId: randomUUID(),
      tokenFile: path.join(root, 'token'), spool: path.join(root, 'outbox'),
      allowedChats: ['15555550123@s.whatsapp.net'], endpoint: 'https://fixture.invalid/api/communication/native/corpus' };
    fs.writeFileSync(config.tokenFile, 'x'.repeat(43));
    let enabled = true, corrupt = false;
    const requests = [];
    const connector = connectorModule.createConnector(config, { fetchImpl: async (_url, init) => {
      const input = JSON.parse(init.body); requests.push(input);
      return new Response(JSON.stringify(input.operation === 'sources' ? { sources: [{ id: config.sourceId,
        accountId: config.accountId, type: 'whatsapp', enabled, ingestionEnabled: true, corpusEnabled: true,
        capabilities: { ingest: true, stableIds: true } }] }
        : { origin: 'LOCAL_CORPUS', complete: false, results: input.input.records.map(record => ({
          externalId: record.externalId, id: randomUUID() })), checkpoint: corrupt ? {} : input.input.checkpoint }));
    } });
    const raw = { info: { chat: config.allowedChats[0], id: 'one', sender: config.allowedChats[0],
      isFromMe: false, timestamp: Math.floor(Date.now() / 1000) }, message: { conversation: 'Private fixture' } };
    assert.equal((await connector.capture(raw)).staged, true,
      'Live WhatsApp content remains capturable when provider retention evidence is unavailable');
    assert.equal((await connector.drain()).delivered, 1);
    const unknownDelivery = requests.find(request => request.operation === 'ingest').input.records[0];
    assert.equal(unknownDelivery.text, 'Private fixture');
    assert.equal(unknownDelivery.retentionKnown, false);
    assert.equal(unknownDelivery.disappearing, null);
    assert.deepEqual(unknownDelivery.provenance.providerRetention, { known: false });
    assert.equal(fs.readdirSync(config.spool).length, 0);
    raw.athenaRetention = { schema: 1, known: true, disappearing: false, viewOnce: false };
    enabled = false;
    await assert.rejects(connector.capture(raw), /source-not-authorized/);
    assert.equal(fs.readdirSync(config.spool).length, 0);
    enabled = true;
    assert.equal((await connector.capture(raw, true)).withheld, 'historical-unqualified');
    assert.equal(fs.readdirSync(config.spool).length, 0, 'provider history events must not enter the local outbox');
    await connector.capture(raw);
    corrupt = true;
    await assert.rejects(connector.drain(), /invalid-receipt/);
    assert.equal(fs.readdirSync(config.spool).length, 1, 'Unconfirmed delivery must retain the event for idempotent retry');
    corrupt = false;
    assert.equal((await connector.drain()).delivered, 1);
    assert.equal(fs.readdirSync(config.spool).length, 0);
    assert.equal(requests.some(r => ['send', 'mark-read'].includes(r.operation)), false);
    const { patched } = require('../scripts/install-whatsapp-corpus-hook.cjs');
    const boundary = "import { createRequire } from 'node:module';\nconst info = evt.info;\n"
      + "    async sendMessage(jid, text) {\nreturn this._withRetry(async () => {\n"
      + "const result = await this.client.sendMessage(jid, { conversation: text });\n"
      + "}, 'sendMessage');\n}\n    async getChats() {";
    assert.match(patched(boundary, connectorModule.hash(boundary), path.join(root, 'hook.cjs')), /capture\(evt, isHistorySync\)/);
    assert.throws(() => patched(boundary + ' drift', connectorModule.hash(boundary), path.join(root, 'hook.cjs')), /digest-mismatch/);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('qualified API-send overlay captures completion outside retries without changing the send receipt', async () => {
  const fs = require('node:fs'), path = require('node:path');
  const { pathToFileURL } = require('node:url');
  const { patched } = require('../scripts/install-whatsapp-corpus-hook.cjs');
  const root = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'athena-api-send-'));
  try {
    const hookPath = path.join(root, 'hook.cjs');
    fs.writeFileSync(hookPath, `module.exports = {
      events: [], capture() {},
      captureSent(event) { this.events.push(event); if (this.fail) throw new Error('archive-unavailable'); }
    };`);
    const original = `import { createRequire } from 'node:module';
export class Client {
    _persistMessage(evt, isHistorySync) { const info = evt.info; return info; }
    async sendMessage(jid, text) {
        return this._withRetry(async () => {
            const result = await this.client.sendMessage(jid, { conversation: text });
            const id = result?.id || result?.key?.id;
            const timestamp = result?.timestamp || Math.floor(Date.now() / 1000);
            this._trackSentId(id);
            if (id) this.messageStore.addMessage({ id, timestamp, body: text });
            return { id, timestamp };
        }, 'sendMessage');
    }
    async getChats() {}
}`;
    const overlay = patched(original, connectorModule.hash(original), hookPath);
    assert.throws(() => patched(overlay, connectorModule.hash(overlay), hookPath), /boundary-mismatch/);
    const drift = original.replace("}, 'sendMessage');", "}, 'renamedSend');");
    assert.throws(() => patched(drift, connectorModule.hash(drift), hookPath), /send-boundary-mismatch/);
    fs.writeFileSync(path.join(root, 'client.mjs'), overlay);
    const { Client } = await import(pathToFileURL(path.join(root, 'client.mjs')).href);
    const hook = require(hookPath), client = new Client();
    const chat = '15555550123@s.whatsapp.net', sender = '15555550456@s.whatsapp.net';
    let sends = 0, rejectSend = false;
    let result = { id: 'api-stable-id', timestamp: 1796331600 };
    client.jid = sender;
    client.client = { sendMessage: async () => {
      sends++;
      if (rejectSend) throw new Error('provider-rejected');
      return result;
    } };
    client._withRetry = async work => {
      try { return await work(); } catch { return work(); }
    };
    client._trackSentId = () => {};
    client.messageStore = { addMessage() {} };
    assert.deepEqual(await client.sendMessage(chat, 'Synthetic self test'), { id: 'api-stable-id', timestamp: result.timestamp });
    assert.deepEqual(hook.events[0], { info: { chat, sender, isFromMe: true,
      id: 'api-stable-id', timestamp: result.timestamp }, message: { conversation: 'Synthetic self test' } });
    const log = console.error, errors = [];
    console.error = (...args) => errors.push(args.join(' '));
    try {
      hook.fail = true;
      result = { key: { id: 'api-stable-id' }, timestamp: result.timestamp };
      assert.deepEqual(await client.sendMessage(chat, 'Synthetic self test'), { id: 'api-stable-id', timestamp: result.timestamp });
    } finally { console.error = log; }
    assert.equal(sends, 2, 'An archive exception must not re-enter provider _withRetry');
    assert.match(errors.join('\n'), /api-send:connector-hook-unavailable-gap/);
    hook.fail = false;
    result = { id: 'missing-provider-time' };
    await client.sendMessage(chat, 'Synthetic self test');
    assert.equal(hook.events.at(-1).info.timestamp, undefined, 'Do not label the receipt clock fallback as provider time');
    rejectSend = true;
    const before = hook.events.length;
    await assert.rejects(client.sendMessage(chat, 'Synthetic self test'), /provider-rejected/);
    assert.equal(hook.events.length, before, 'A failed send is not provider completion evidence');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('API-send capture retries only corpus delivery and deduplicates replay and echo in the authorized corpus', async () => {
  const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
  const root = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'athena-send-corpus-'));
  try {
    await fixture(async r => {
      const corpus = createCommunicationCorpus({ repository: r, accounts: { list: async () => [] } });
      const s = (await corpus.discover(OWNER)).find(v => v.type === 'whatsapp');
      await corpus.connector(OWNER, s.id, { implementation: 'fixture-qualified',
        capabilities: { ingest: true, stableIds: true, retention: 'UNKNOWN' } });
      await corpus.configure(OWNER, s.id, { enabled: true });
      const config = { channel: 'whatsapp', accountId: s.accountId, sourceId: s.id,
        tokenFile: path.join(root, 'token'), spool: path.join(root, 'spool'),
        allowedChats: ['15555550123@s.whatsapp.net'], endpoint: 'https://fixture.invalid/api/communication/native/corpus' };
      fs.writeFileSync(config.tokenFile, 'x'.repeat(43));
      const configPath = path.join(root, 'config.json');
      fs.writeFileSync(configPath, JSON.stringify(config));
      let rejectIngest = true, rejectAuthorization = false, tick;
      const requests = [], logs = [], ids = [];
      const connector = connectorModule.createConnector(config, { fetchImpl: async (_url, init) => {
        const request = JSON.parse(init.body); requests.push(request.operation);
        if (request.operation === 'sources') {
          if (rejectAuthorization) return new Response('{}', { status: 503 });
          return new Response(JSON.stringify({ sources: await corpus.discover(OWNER) }));
        }
        assert.equal(request.operation, 'ingest', 'No provider send operation exists on the retry path');
        if (rejectIngest) return new Response('{}', { status: 503 });
        const receipt = await corpus.ingest(OWNER, request.sourceId, request.input);
        ids.push(...receipt.results.map(row => row.id));
        return new Response(JSON.stringify(receipt));
      } });
      const hook = { exports: {} };
      vm.runInNewContext(fs.readFileSync(require.resolve('../lib/whatsappCorpusHook.cjs'), 'utf8'), {
        require: name => name === './communicationMessagingConnector.cjs' ? { createConnector: () => connector } : require(name),
        module: hook, process: { env: { ATHENA_WHATSAPP_CORPUS_CONFIG: configPath } },
        console: { error: (...args) => logs.push(args.join(' ')) },
        setInterval: callback => { tick = callback; return { unref() {} }; },
      });
      const event = { info: { chat: config.allowedChats[0], sender: '15555550456@s.whatsapp.net',
        id: 'api-stable-id', isFromMe: true, timestamp: 1796331600 }, message: { conversation: 'Synthetic self test' } };
      await hook.exports.captureSent(event);
      assert(logs.includes('[Athena corpus] api-send:staged'));
      await assert.rejects(connector.drain(), /request-rejected-503/);
      assert.equal(fs.readdirSync(config.spool).length, 1, 'Failed corpus delivery remains durable');
      rejectIngest = false;
      assert.equal((await connector.drain()).delivered, 1);
      await hook.exports.captureSent(event);
      await hook.exports.capture(event, false);
      assert.equal((await connector.drain()).delivered, 2);
      assert.equal(new Set(ids).size, 1, 'Completion replay and later echo resolve to one canonical row');
      assert.equal((await r.query('SELECT count(*)::int AS count FROM communication_messages WHERE source_id=$1',
        [s.id])).rows[0].count, 1);
      const record = (await r.read(OWNER, ids[0])).record;
      assert.equal(record.direction, 'sent');
      assert.equal(record.sender, event.info.sender);
      assert.equal(new Date(record.occurred_at).toISOString(), new Date(event.info.timestamp * 1000).toISOString());
      assert.equal(record.expires_at, null);
      assert.equal(record.provenance.providerMessageId, event.info.id);
      assert.equal(record.provenance.providerChatId, event.info.chat);
      assert.equal(record.provenance.acquisition, 'provider-live');
      assert.equal(record.provenance.providerRetention.known, false);
      await hook.exports.captureSent({ ...event, info: { ...event.info, chat: '15555550999@s.whatsapp.net' } });
      await hook.exports.captureSent({ ...event, info: { ...event.info, timestamp: undefined } });
      rejectAuthorization = true;
      await hook.exports.captureSent(event);
      assert.equal(fs.readdirSync(config.spool).length, 0, 'Unapproved/invalid/unauthorized events are not staged');
      assert(logs.some(line => line.includes('api-send:withheld:outside-authorized-scope')));
      assert(logs.some(line => line.includes('api-send:connector-provider-identity-required')));
      assert(logs.some(line => line.includes('api-send:connector-request-rejected-503')));
      assert.equal(requests.filter(operation => operation !== 'sources' && operation !== 'ingest').length, 0);
      assert.equal(typeof tick, 'function', 'Existing periodic drain remains installed');
    });
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('unsupported historical retry copies are discarded while later live records drain', async () => {
  const fs = require('node:fs'), path = require('node:path');
  const root = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'athena-history-spool-'));
  try {
    const config = { channel: 'whatsapp', accountId: 'external:whatsapp', sourceId: randomUUID(),
      tokenFile: path.join(root, 'token'), spool: path.join(root, 'outbox'),
      allowedChats: ['15555550123@s.whatsapp.net'], endpoint: 'https://fixture.invalid/api/communication/native/corpus' };
    fs.writeFileSync(config.tokenFile, 'x'.repeat(43));
    let enabled = true, clock = Date.now();
    const ingested = [], operations = [];
    const backupPath = path.join(root, 'provider-export.ndjson');
    fs.writeFileSync(backupPath, 'operator-owned export fixture');
    const connector = connectorModule.createConnector(config, { now: () => clock, fetchImpl: async (_url, init) => {
      const input = JSON.parse(init.body);
      operations.push(input.operation);
      if (input.operation === 'sources') return new Response(JSON.stringify({ sources: [{
        id: config.sourceId, accountId: config.accountId, type: 'whatsapp', enabled,
        ingestionEnabled: true, corpusEnabled: true, config: { retentionDays: 30 },
        capabilities: { ingest: true, stableIds: true }
      }] }));
      assert.equal(input.input.stream, 'live');
      assert.ok(input.input.records.every(record => record.provenance.acquisition === 'provider-live'));
      ingested.push(...input.input.records);
      return new Response(JSON.stringify({ origin: 'LOCAL_CORPUS', complete: false,
        results: input.input.records.map(record => ({ externalId: record.externalId, id: randomUUID() })),
        checkpoint: input.input.checkpoint }));
    } });
    const base = { info: { chat: config.allowedChats[0], sender: config.allowedChats[0],
      isFromMe: false, timestamp: Math.floor(Date.now() / 1000) },
    athenaRetention: { schema: 1, known: true, disappearing: false, viewOnce: false } };
    const sampleHistory = connectorModule.whatsappEvent({ ...base,
      info: { ...base.info, id: 'legacy-sample' }, message: { conversation: 'Legacy history fixture' } },
    { ...connector.config, history: true });
    assert.equal(sampleHistory.record.provenance.acquisition, 'provider-history');
    assert.equal(connector.stage(sampleHistory).withheld, 'historical-unqualified');
    fs.mkdirSync(config.spool, { recursive: true, mode: 0o700 });
    const quarantine = path.join(config.spool, 'history-quarantine');
    fs.mkdirSync(quarantine, { recursive: true, mode: 0o700 });
    const spoolFilename = order => `${String(clock - 1000 + order).padStart(13, '0')}-${randomUUID()}.json`;
    for (let index = 0; index < 3; index++) {
      const envelope = structuredClone(sampleHistory);
      envelope.record.text = `Previously quarantined history ${index}`;
      fs.writeFileSync(path.join(quarantine, spoolFilename(index)), JSON.stringify(envelope), { mode: 0o600 });
    }
    const withheldEnvelopes = [
      ['expired', structuredClone(sampleHistory)],
      ['view-once', structuredClone(sampleHistory)],
      ['retention-unknown', structuredClone(sampleHistory)],
      ['outside-authorized-scope', structuredClone(sampleHistory)],
      ['historical-deletion', structuredClone(sampleHistory)],
    ];
    withheldEnvelopes[0][1].record.disappearing = true;
    withheldEnvelopes[0][1].record.expiresAt = new Date(Date.now() - 1000).toISOString();
    withheldEnvelopes[1][1].record.metadata = { viewOnce: true };
    delete withheldEnvelopes[2][1].record.retentionKnown;
    withheldEnvelopes[3][1].record.conversation.externalId = '15555550999@s.whatsapp.net';
    withheldEnvelopes[4][1].record.deleted = true;
    withheldEnvelopes[4][1].record.text = 'Sensitive active history body';
    for (let index = 0; index < withheldEnvelopes.length; index++) {
      const [reason, envelope] = withheldEnvelopes[index];
      envelope.record.text = `Withheld ${reason} fixture`;
      fs.writeFileSync(path.join(config.spool, spoolFilename(index + 1)), JSON.stringify(envelope), { mode: 0o600 });
    }
    for (let index = 0; index < 26; index++) {
      const envelope = connectorModule.whatsappEvent({ ...base,
        info: { ...base.info, id: `legacy-${index}` },
        message: { conversation: `Legacy history fixture ${index}` } },
      { ...connector.config, history: true });
      fs.writeFileSync(path.join(config.spool, spoolFilename(index + 10)), JSON.stringify(envelope), { mode: 0o600 });
    }
    const live = { ...base, info: { ...base.info, id: 'live-after-history' },
      message: { conversation: 'Live event after legacy history' } };
    assert.equal((await connector.capture(live)).staged, true);

    const first = await connector.drain();
    assert.equal(first.delivered, 0);
    assert.equal(first.discardedHistory, 28);
    assert.deepEqual(first.withheld, {
      'outside-authorized-scope': 1, 'unsupported-control-event': 1,
      'historical-unqualified': 26
    });
    assert.equal(first.pending, 7);
    assert.equal(fs.readdirSync(quarantine).length, 0, 'Legacy quarantine copies must not be retained');
    clock += 1000;
    const second = await connector.drain();
    assert.equal(second.delivered, 1);
    assert.equal(second.discardedHistory, 6);
    assert.deepEqual(second.withheld, { 'historical-unqualified': 6 });
    assert.equal(second.pending, 0);
    assert.equal(ingested.length, 1);
    assert.equal(ingested[0].text, 'Live event after legacy history');
    assert.equal(ingested[0].provenance.acquisition, 'provider-live');
    assert.equal(fs.readdirSync(quarantine).length, 0);
    assert.equal(fs.readFileSync(backupPath, 'utf8'), 'operator-owned export fixture',
      'Discarding connector retries must not touch the original provider export');
    assert.deepEqual(operations.filter(operation => !['sources', 'ingest'].includes(operation)), [],
      'The connector must not read or mutate provider state');

    assert.equal((await connector.capture({ ...live, info: { ...live.info, id: 'live-before-revoke' } })).staged, true);
    fs.writeFileSync(path.join(quarantine, spoolFilename(100)), JSON.stringify(sampleHistory), { mode: 0o600 });
    enabled = false;
    await assert.rejects(connector.authorized(), error => {
      assert.deepEqual(error.purged, { active: 1, quarantined: 1 });
      return true;
    });
    assert.equal(fs.readdirSync(config.spool).filter(name => /^\d{13}-[a-f0-9-]{36}\.json$/.test(name)).length, 0);
    assert.equal(fs.readdirSync(quarantine).filter(name => /^\d{13}-[a-f0-9-]{36}\.json$/.test(name)).length, 0,
      'Disabling the source must remove connector-owned quarantine copies too');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('historical NDJSON backup import is rejected before persistence by the corpus boundary', async () => {
  await fixture(async r => {
    const fs = require('node:fs'), path = require('node:path');
    const root = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'athena-import-'));
    try {
      const corpus = createCommunicationCorpus({ repository: r, accounts: { list: async () => [] } });
      const s = (await corpus.discover(OWNER)).find(row => row.type === 'whatsapp');
      await corpus.connector(OWNER, s.id, { implementation: 'qualified-fixture',
        capabilities: { ingest: true, stableIds: true, retention: 'KNOWN', historical: true } });
      await corpus.configure(OWNER, s.id, { enabled: true });
      const config = { channel: 'whatsapp', accountId: 'external:whatsapp', sourceId: s.id,
        tokenFile: path.join(root, 'token'), spool: path.join(root, 'outbox'),
        allowedChats: ['15555550123@s.whatsapp.net'], endpoint: 'https://fixture.invalid/api/communication/native/corpus',
        file: path.join(root, 'input.ndjson'), stateFile: path.join(root, 'state.json') };
      fs.writeFileSync(config.tokenFile, 'x'.repeat(43));
      const expiry = new Date(Date.now() + 600000).toISOString();
      const records = [{ schema: connectorModule.SCHEMA, channel: 'whatsapp',
        accountId: config.accountId, record: { externalId: connectorModule.whatsappExternalId(config.allowedChats[0], 'backup-1', 'received'),
          conversation: { externalId: config.allowedChats[0] }, direction: 'received', timestamp: new Date().toISOString(),
          text: 'Synthetic imported body', expiresAt: expiry, disappearing: true, retentionKnown: true,
          provenance: { acquisition: 'backup-import', providerMessageId: 'backup-1' } } }];
      fs.writeFileSync(config.file, records.map(row => JSON.stringify(row)).join('\n') + '\n');
      const connector = connectorModule.createConnector(config, { fetchImpl: async (_url, init) => {
        return new Response(JSON.stringify(await corpus.execute(OWNER, JSON.parse(init.body), { native: true })));
      } });
      const { importFile } = require('../scripts/import-messaging-corpus.cjs');
      await assert.rejects(importFile(config, { connector }), { code: 'corpus-messaging-history-unqualified' });
      assert.equal((await r.query('SELECT id FROM communication_messages WHERE source_id=$1', [s.id])).rows.length, 0);
      assert.equal((await r.query('SELECT scope FROM communication_sync_state WHERE source_id=$1', [s.id])).rows.length, 0);
      assert.equal(fs.existsSync(config.stateFile), false, 'a rejected batch must not advance its local checkpoint');
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
  });

});

async function snapshotFixture(count, work) {
  const fs = require('node:fs'), path = require('node:path');
  const root = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'athena-archive-bulk-'));
  try {
    const config = { mode: 'whatsapp-backup-archive', channel: 'whatsapp', accountId: 'backup:fixture',
      sourceId: randomUUID(), tokenFile: path.join(root, 'token'), spool: path.join(root, 'spool'),
      endpoint: 'https://fixture.invalid/api/communication/native/corpus',
      file: path.join(root, 'input.ndjson'), stateFile: path.join(root, 'state.json') };
    const manifest = { schema: connectorModule.SNAPSHOT_SCHEMA, type: 'manifest', channel: 'whatsapp',
      accountId: config.accountId, snapshotSha256: 'f'.repeat(64), backupAsOf: null, backupAsOfEvidence: 'unknown',
      exportObservedAt: '2024-01-03T00:00:00.000Z', coverage: { messageTimestampStart: null,
        messageTimestampEnd: null, recordCount: count, accountComplete: false } };
    const records = Array.from({ length: count }, (_, i) => ({
      externalId: connectorModule.whatsappExternalId('15555550123@s.whatsapp.net', String(i), 'sent'),
      timestamp: '2023-02-01T12:00:00.000Z', direction: 'sent', text: 'Synthetic fixture',
      conversation: { externalId: '15555550123@s.whatsapp.net', type: 'direct' },
      provenance: { acquisition: 'backup-import', snapshotSha256: manifest.snapshotSha256,
        providerMessageId: String(i), providerChatId: '15555550123@s.whatsapp.net', providerRetention: { known: false } },
    }));
    fs.writeFileSync(config.tokenFile, 'x'.repeat(43));
    const write = () => fs.writeFileSync(config.file, [manifest, ...records.map(record => ({
      schema: connectorModule.SCHEMA, channel: 'whatsapp', accountId: config.accountId, record,
    }))].map(row => JSON.stringify(row)).join('\n') + '\n');
    write();
    const receipt = input => new Response(JSON.stringify({ origin: 'LOCAL_CORPUS', complete: false,
      snapshotExhausted: input.complete, accountHistoryComplete: false, checkpoint: input.checkpoint,
      results: input.records.map(record => ({ externalId: record.externalId, id: randomUUID() })) }));
    const authorized = () => new Response(JSON.stringify({ sources: [{ id: config.sourceId, type: 'whatsapp',
      enabled: true, ingestionEnabled: true, corpusEnabled: true, capabilities: { ingest: true, stableIds: true },
      archive: { kind: 'whatsapp-backup', collectionId: config.accountId, retention: 'FOREVER' } }] }));
    await work({ config, manifest, records, fs, write, receipt, authorized });
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
}

test('archive bulk batches replay lost receipts and upgrade legacy checkpoints only after confirmation', async () => {
  const { importFile } = require('../scripts/import-messaging-corpus.cjs');
  for (const legacy of [false, true]) await snapshotFixture(501, async ({ config, manifest, records, fs, receipt, authorized }) => {
    if (legacy) {
      const fingerprint = connectorModule.hash(fs.readFileSync(config.file));
      fs.writeFileSync(config.stateFile, JSON.stringify({
        binding: connectorModule.hash(JSON.stringify([config.mode, config.sourceId, config.accountId,
          config.channel, config.endpoint, [], manifest.snapshotSha256, fingerprint])),
        fingerprint, offset: Buffer.byteLength(JSON.stringify(manifest) + '\n'), accepted: 0, withheld: {}, complete: false,
      }));
    }
    const batches = [], committed = new Map();
    let loseReceipt = true;
    const connector = connectorModule.createConnector(config, { fetchImpl: async (_url, init) => {
      const body = JSON.parse(init.body);
      if (body.operation === 'sources') return authorized();
      batches.push(body.input);
      for (const record of body.input.records) committed.set(record.externalId, record);
      if (loseReceipt) { loseReceipt = false; throw new Error('synthetic-lost-receipt'); }
      return receipt(body.input);
    } });
    await assert.rejects(importFile(config, { connector }), /synthetic-lost-receipt/);
    assert.equal(fs.existsSync(config.stateFile + '.lock'), false);
    assert.equal(fs.existsSync(config.stateFile) && JSON.parse(fs.readFileSync(config.stateFile)).accepted, legacy ? 0 : false);
    const result = await importFile(config, { connector });
    assert.equal(result.accepted, 501);
    assert.equal(result.inputExhausted, true);
    assert.equal(result.accountHistoryComplete, false);
    assert.deepEqual(batches[1], batches[0], 'resume must reproduce the exact unconfirmed batch');
    assert.deepEqual(batches.filter(b => b.records.length).map(b => b.records.length),
      legacy ? [25, 25, 250, 226] : [250, 250, 250, 1]);
    assert.deepEqual([...committed.values()], records);
    assert.equal(JSON.parse(fs.readFileSync(config.stateFile)).batchSize, 250);
    const requests = batches.length;
    await importFile(config, { connector });
    assert.equal(batches.length, requests, 'completed snapshot does not replay records');
  });
});

test('archive count and byte ceilings apply at connector, importer and authoritative API; live stays at 25', async () => {
  const { importFile } = require('../scripts/import-messaging-corpus.cjs');
  await snapshotFixture(250, async ({ config, manifest, records, receipt }) => {
    let calls = 0;
    const connector = connectorModule.createConnector(config, { fetchImpl: async (_url, init) => {
      calls++; return receipt(JSON.parse(init.body).input);
    } });
    const checkpoint = { fingerprint: 'a'.repeat(64), offset: 1, accepted: 250, withheld: {} };
    await connector.sendArchive(manifest, records, checkpoint, false);
    await connector.send(records.slice(0, 25), checkpoint);
    await assert.rejects(connector.sendArchive(manifest, [...records, records[0]], checkpoint, false),
      { code: 'connector-invalid-batch' });
    await assert.rejects(connector.send(records.slice(0, 26), checkpoint), { code: 'connector-invalid-batch' });
    assert.equal(calls, 2);
    const exactBytes = records.slice(0, 4).map(record => ({ ...record, text: 'x'.repeat(262144) }));
    exactBytes[0].text = exactBytes[0].text.slice(Buffer.byteLength(JSON.stringify(exactBytes)) - connectorModule.MAX_BYTES);
    assert.equal(Buffer.byteLength(JSON.stringify(exactBytes)), connectorModule.MAX_BYTES);
    await connector.sendArchive(manifest, exactBytes, checkpoint, false);
    exactBytes[0].text += 'x';
    await assert.rejects(connector.sendArchive(manifest, exactBytes, checkpoint, false), { code: 'connector-invalid-batch' });
    await fixture(async r => {
      const corpus = createCommunicationCorpus({ repository: r, accounts: { list: async () => [] } });
      const archive = await corpus.execute(OWNER, { operation: 'create-whatsapp-archive',
        collectionId: config.accountId }, { writable: true });
      await corpus.configure(OWNER, archive.id, { enabled: true });
      const input = { manifest, records, checkpoint, complete: false };
      const result = await corpus.execute(OWNER, { operation: 'archive-import', sourceId: archive.id, input }, { native: true });
      assert.equal(result.results.length, 250);
      assert.equal((await r.query('SELECT count(*)::int AS count FROM communication_messages WHERE source_id=$1', [archive.id])).rows[0].count, 250);
      await assert.rejects(corpus.execute(OWNER, { operation: 'archive-import', sourceId: archive.id,
        input: { ...input, records: [...records, records[0]] } }, { native: true }), { code: 'corpus-invalid-archive-batch' });
      for (const type of ['whatsapp', 'signal']) {
        const live = (await corpus.discover(OWNER)).find(row => row.type === type && !row.archive);
        await assert.rejects(corpus.ingest(OWNER, live.id, { records: records.slice(0, 26), stream: 'live' }),
          { code: 'corpus-invalid-batch' });
      }
      const oversized = records.slice(0, 5).map(record => ({ ...record, text: 'x'.repeat(262144) }));
      await assert.rejects(connector.sendArchive(manifest, oversized, checkpoint, false), { code: 'connector-invalid-batch' });
      await assert.rejects(corpus.execute(OWNER, { operation: 'archive-import', sourceId: archive.id,
        input: { ...input, records: oversized } }, { native: true }), { code: 'corpus-invalid-archive-batch' });
      await assert.rejects(corpus.execute(OWNER, { operation: 'archive-import', sourceId: archive.id,
        input: { ...input, records: [], padding: 'x'.repeat(2 * 1024 * 1024) } }, { native: true }),
      { code: 'corpus-invalid-request' });
    });
  });
  await snapshotFixture(5, async ({ config, records, write, receipt, authorized }) => {
    records.forEach(record => { record.text = 'x'.repeat(262144); });
    write();
    const sizes = [];
    const connector = connectorModule.createConnector(config, { fetchImpl: async (_url, init) => {
      const body = JSON.parse(init.body);
      if (body.operation === 'sources') return authorized();
      const bytes = Buffer.byteLength(JSON.stringify(body.input.records));
      assert(bytes <= 1024 * 1024);
      assert(Buffer.byteLength(init.body) <= 2 * 1024 * 1024);
      if (body.input.records.length) sizes.push(body.input.records.length);
      return receipt(body.input);
    } });
    assert.equal((await importFile(config, { connector })).accepted, 5);
    assert.deepEqual(sizes, [3, 2]);
  });
});

test('archive 429 retries honor bounded server delays, exact bodies, exhaustion and cancellation', async () => {
  await snapshotFixture(0, async ({ config, manifest, receipt, authorized }) => {
    const checkpoint = { offset: 0 }, start = Date.parse('2026-01-01T00:00:00Z');
    for (const header of ['900', new Date(start + 45000).toUTCString()]) {
      let clock = start, calls = 0;
      const bodies = [], waits = [];
      const connector = connectorModule.createConnector(config, { now: () => clock,
        wait: async delay => { waits.push(delay); clock += delay; },
        fetchImpl: async (_url, init) => {
          bodies.push(init.body);
          if (++calls === 1) return new Response(null, { status: 429, headers: { 'Retry-After': header } });
          return receipt(JSON.parse(init.body).input);
        } });
      await connector.sendArchive(manifest, [], checkpoint, true);
      assert.deepEqual(waits, [header === '900' ? 900000 : 45000]);
      assert.equal(bodies[0], bodies[1]);
    }
    for (const header of [null, '', 'invalid', '0', '-1', '1.5', '900001', '901',
      '999999999999999999999999999', new Date(start).toUTCString(), 'January 1, 2027']) {
      let calls = 0;
      const connector = connectorModule.createConnector(config, { now: () => start,
        wait: async () => assert.fail('invalid Retry-After must not sleep or retry'),
        fetchImpl: async () => { calls++; return new Response(null, { status: 429,
          headers: header === null ? {} : { 'Retry-After': header } }); } });
      await assert.rejects(connector.authorized(), { code: 'connector-request-rejected-429' });
      assert.equal(calls, 1);
    }
    let calls = 0, waits = 0;
    const exhausted = connectorModule.createConnector(config, {
      wait: async delay => { assert.equal(delay, 1000); waits++; },
      fetchImpl: async () => { calls++; return new Response(null, { status: 429, headers: { 'Retry-After': '1' } }); },
    });
    await assert.rejects(exhausted.authorized(), { code: 'connector-request-rejected-429' });
    assert.equal(calls, 4); assert.equal(waits, 3);
    for (const status of [401, 403, 409, 500]) {
      calls = 0;
      const connector = connectorModule.createConnector(config, {
        fetchImpl: async () => { calls++; return new Response(null, { status, headers: { 'Retry-After': '1' } }); },
      });
      await assert.rejects(connector.authorized(), { code: 'connector-request-rejected-' + status });
      assert.equal(calls, 1);
    }
    const controller = new AbortController();
    calls = 0;
    const aborted = connectorModule.createConnector(config, { signal: controller.signal,
      wait: async (_delay, _value, options) => {
        assert.equal(options.signal, controller.signal);
        controller.abort(new Error('synthetic-cancelled'));
      },
      fetchImpl: async () => { calls++; return new Response(null, { status: 429, headers: { 'Retry-After': '1' } }); },
    });
    await assert.rejects(aborted.authorized(), /synthetic-cancelled/);
    assert.equal(calls, 1);
    calls = 0;
    const liveConfig = { ...config, mode: undefined, allowedChats: ['15555550123@s.whatsapp.net'] };
    const live = connectorModule.createConnector(liveConfig, {
      wait: async () => assert.fail('live retries unchanged'),
      fetchImpl: async () => { calls++; return new Response(null, { status: 429, headers: { 'Retry-After': '1' } }); },
    });
    await assert.rejects(live.authorized(), { code: 'connector-request-rejected-429' });
    assert.equal(calls, 1);
    let sourceCalls = 0;
    const sourceRetry = connectorModule.createConnector(config, { wait: async () => {}, fetchImpl: async () => {
      if (++sourceCalls === 1) return new Response(null, { status: 429, headers: { 'Retry-After': '1' } });
      return authorized();
    } });
    await sourceRetry.authorized();
    assert.equal(sourceCalls, 2);
  });
});

test('WhatsApp snapshot import is isolated, resumable, expiry-honest and tombstone-safe', async () => {
  await fixture(async r => {
    const fs = require('node:fs'), path = require('node:path');
    const root = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'athena-wa-archive-'));
    try {
      const corpus = createCommunicationCorpus({ repository: r, accounts: { list: async () => [
        { id: 'fixture-account', capabilities: ['contacts'], provider: 'google', label: 'Synthetic account' },
      ] } });
      const liveSource = (await corpus.discover(OWNER)).find(row => row.type === 'whatsapp');
      await corpus.connector(OWNER, liveSource.id, { implementation: 'qualified-live-fixture',
        capabilities: { ingest: true, stableIds: true, retention: 'KNOWN', liveEvents: true } });
      await corpus.configure(OWNER, liveSource.id, { enabled: true });
      const contactSource = await source(r, OWNER, 'contacts');
      const contact = await r.upsert(OWNER, contactSource.id, message('archive-contact', {
        subject: 'Matched contact', participants: [{ identity: '+1 (555) 555-0123', role: 'identity' }],
      }));

      const collectionId = 'backup:whatsapp', snapshotSha256 = 'f'.repeat(64);
      const archive = await corpus.execute(OWNER, { operation: 'create-whatsapp-archive', collectionId }, { writable: true });
      assert.equal(archive.enabled, false, 'archive sources require explicit opt-in');
      assert.equal(archive.archive.accountIdentity, 'UNKNOWN');
      await corpus.configure(OWNER, archive.id, { enabled: true });

      const chat = '15555550123@s.whatsapp.net', sender = '15555550123@s.whatsapp.net';
      const providerMessageId = 'provider-overlap';
      const externalId = connectorModule.whatsappExternalId(chat, providerMessageId, 'received', sender);
      const live = await corpus.ingest(OWNER, liveSource.id, { stream: 'live', checkpoint: { offset: 1 },
        records: [message(externalId, { conversation: { externalId: chat, type: 'direct' }, sender,
          text: 'Live message body', provenance: { acquisition: 'provider-live', providerMessageId,
            providerChatId: chat } })] });

      const records = [{
        externalId, timestamp: '2023-02-01T12:00:00.000Z', direction: 'received', sender,
        conversation: { externalId: chat, type: 'direct' }, text: 'Snapshot copy',
        participants: [{ identity: sender, role: 'sender' }],
        provenance: { acquisition: 'backup-import', providerMessageId, providerChatId: chat,
          snapshotSha256, providerRetention: { known: true, disappearing: true,
            expiresAt: '2020-01-01T00:00:00.000Z' }, sourceRowId: '11' },
      }, {
        externalId: JSON.stringify(['whatsapp-backup', collectionId, snapshotSha256, '22']),
        timestamp: '2022-04-03T00:00:00.000Z', direction: 'unknown', text: '',
        conversation: { externalId: '15555550123@newsletter', type: 'newsletter' },
        provenance: { acquisition: 'backup-import', snapshotSha256, sourceRowId: '22',
          providerRetention: { known: false }, archiveIdentity: { kind: 'snapshot-row',
            collectionId, snapshotSha256, sourceRowId: '22' } },
        metadata: { messageType: 'android:1', media: [{ type: 'android:1', mimeType: 'image/jpeg', sizeBytes: 1234 }] },
      }, {
        externalId: JSON.stringify(['whatsapp-backup', collectionId, snapshotSha256, '33']),
        timestamp: '2024-01-02T03:04:05.000Z', direction: 'unknown', text: '',
        conversation: { externalId: 'status@broadcast', type: 'broadcast' },
        provenance: { acquisition: 'backup-import', snapshotSha256, sourceRowId: '33',
          providerRetention: { known: false }, archiveIdentity: { kind: 'snapshot-row',
            collectionId, snapshotSha256, sourceRowId: '33' } },
        metadata: { lifecycle: { status: 'view-once', actor: 'unknown' }, actionType: 7 },
      }];
      const manifest = { schema: connectorModule.SNAPSHOT_SCHEMA, type: 'manifest', channel: 'whatsapp',
        accountId: collectionId, snapshotSha256, backupAsOf: null, backupAsOfEvidence: 'unknown',
        exportObservedAt: '2024-01-03T00:00:00.000Z',
        coverage: { messageTimestampStart: '2022-04-03T00:00:00.000Z',
          messageTimestampEnd: '2024-01-02T03:04:05.000Z', recordCount: records.length, accountComplete: false } };
      for (const actionType of [0, 7, Number.MAX_SAFE_INTEGER]) {
        const record = { ...records[2], metadata: { ...records[2].metadata, actionType } };
        assert.deepEqual(connectorModule.validateSnapshotRecord(record, manifest).metadata, record.metadata);
      }
      for (const actionType of [-1, 1.5, Number.MAX_SAFE_INTEGER + 1, '7', null, true, {}, NaN, Infinity]) {
        const record = { ...records[2], metadata: { ...records[2].metadata, actionType } };
        assert.throws(() => connectorModule.validateSnapshotRecord(record, manifest),
          { code: 'connector-invalid-snapshot-metadata' });
      }
      assert.throws(() => connectorModule.validateSnapshotRecord({
        ...records[2], metadata: { ...records[2].metadata, unexpected: 7 },
      }, manifest), { code: 'connector-invalid-snapshot-metadata' });
      const config = { mode: 'whatsapp-backup-archive', channel: 'whatsapp', accountId: collectionId,
        sourceId: archive.id, tokenFile: path.join(root, 'token'), spool: path.join(root, 'spool'),
        endpoint: 'https://fixture.invalid/api/communication/native/corpus',
        file: path.join(root, 'snapshot.ndjson'), stateFile: path.join(root, 'state.json') };
      fs.writeFileSync(config.tokenFile, 'x'.repeat(43));
      const envelopes = records.map(record => ({ schema: connectorModule.SCHEMA, channel: 'whatsapp',
        accountId: collectionId, record }));
      fs.writeFileSync(config.file, [manifest, ...envelopes].map(row => JSON.stringify(row)).join('\n') + '\n');
      const requests = [], waits = [];
      let throttleCommittedBatch = true;
      const connector = connectorModule.createConnector(config, { wait: async delay => { waits.push(delay); },
        fetchImpl: async (_url, init) => {
        const request = JSON.parse(init.body);
        requests.push(request);
        const result = await corpus.execute(OWNER, request, { native: true });
        if (request.input?.records.length && throttleCommittedBatch) {
          throttleCommittedBatch = false;
          return new Response(null, { status: 429, headers: { 'Retry-After': '60' } });
        }
        return new Response(JSON.stringify(result));
      } });
      const { importFile } = require('../scripts/import-messaging-corpus.cjs');
      const imported = await importFile(config, { connector });
      assert.equal(imported.accepted, records.length);
      assert.equal(imported.accountHistoryComplete, false);
      assert.equal(imported.backupAsOfEvidence, 'unknown');
      assert.deepEqual(waits, [60000]);
      const retried = requests.filter(request => request.input?.records.length);
      assert.deepEqual(retried[1], retried[0], 'delayed retries replay an identical atomic batch');

      const archiveBatch = requests.find(request => request.operation === 'archive-import' && request.input.records.length);
      assert(archiveBatch);
      const replay = await connector.sendArchive(manifest, archiveBatch.input.records, archiveBatch.input.checkpoint, false);
      assert.equal(replay.snapshotExhausted, true, 'a retried acknowledged batch must not regress final checkpoint state');

      const liveRead = await r.read(OWNER, live.results[0].id);
      assert.equal(liveRead.record.body, 'Live message body');
      const liveAndArchive = await r.query(`SELECT id,source_id FROM communication_messages
        WHERE owner=$1 AND external_id=$2`, [OWNER, externalId]);
      assert.equal(liveAndArchive.rows.length, 2, 'archive snapshot remains separate from live-account records');
      assert.notEqual(liveAndArchive.rows[0].source_id, liveAndArchive.rows[1].source_id);

      const archiveRead = await r.read(OWNER, liveAndArchive.rows.find(row => row.source_id === archive.id).id);
      assert.equal(archiveRead.record.body, 'Snapshot copy');
      assert.equal(archiveRead.record.expires_at, null, 'past provider expiry must not expire Forever archive content');
      assert.equal(new Date(archiveRead.record.provider_expires_at).toISOString(), '2020-01-01T00:00:00.000Z');
      assert.equal(archiveRead.record.provenance.accountBinding, 'OPERATOR_ASSIGNED');
      assert.equal(archiveRead.record.provenance.accountId, undefined);
      const matchedSender = archiveRead.record.participants.find(participant => participant.identity === sender);
      assert.equal(matchedSender?.contactMatch?.contacts?.[0]?.recordId, contact.id,
        JSON.stringify({ participant: matchedSender, contactId: contact.id }));
      const metadataOnly = await r.search(OWNER, { sourceIds: [archive.id], query: '' });
      assert.equal(metadataOnly.results.length, 3);
      const mediaRow = metadataOnly.results.find(row => row.external_id === records[1].externalId);
      assert.equal(mediaRow.excerpt, '');
      assert.equal(mediaRow.metadata.media[0].mimeType, 'image/jpeg');
      const mediaRead = await r.read(OWNER, mediaRow.id);
      assert.equal(mediaRead.record.disappearing, null, 'unknown provider retention is not represented as false');
      const lifecycleRow = metadataOnly.results.find(row => row.external_id === records[2].externalId);
      assert.deepEqual(lifecycleRow.metadata.lifecycle, { status: 'view-once', actor: 'unknown' });
      assert.equal(lifecycleRow.metadata.actionType, 7);
      const lifecycleRead = await r.read(OWNER, lifecycleRow.id);
      assert.equal(lifecycleRead.record.metadata.actionType, 7);
      assert.deepEqual(lifecycleRead.record.metadata.lifecycle, { status: 'view-once', actor: 'unknown' });
      assert.equal(lifecycleRead.record.deleted, false,
        'snapshot lifecycle metadata is not a deletion tombstone');

      await r.upsert(OWNER, archive.id, { ...records[0], deleted: true });
      await connector.sendArchive(manifest, archiveBatch.input.records, archiveBatch.input.checkpoint, false);
      await assert.rejects(r.read(OWNER, archiveRead.record.id), { code: 'corpus-record-not-found' });
      assert.equal((await r.read(OWNER, live.results[0].id)).record.body, 'Live message body');
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
  });
});

test('Signal live connector passively stages a sent-sync Note-to-Self without sending protocol actions', async () => {
  const { EventEmitter } = require('node:events'), fs = require('node:fs'), path = require('node:path');
  const root = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'athena-signal-'));
  try {
    const sender = randomUUID(), sourceId = randomUUID(), controller = new AbortController();
    const config = { channel: 'signal', accountId: 'external:signal', sourceId, signalAccount: '+15555550124',
      signalScope: 'account',
      receiveMode: 'json-rpc', receiveUrl: 'ws://fixture.invalid/v1/receive/%2B15555550124',
      endpoint: 'https://fixture.invalid/api/communication/native/corpus',
      spool: path.join(root, 'spool'), tokenFile: path.join(root, 'token') };
    fs.writeFileSync(config.tokenFile, 'x'.repeat(43));
    const envelope = { account: config.signalAccount, envelope: { sourceUuid: sender, sourceNumber: config.signalAccount,
      syncMessage: { sentMessage: { destination: config.signalAccount, destinationNumber: config.signalAccount,
        destinationUuid: sender, timestamp: Date.now(), expiresInSeconds: 0, viewOnce: false,
        message: 'Synthetic Note-to-Self' } } } };
    let socketOpened = false;
    class Socket extends EventEmitter {
      constructor(url) {
        socketOpened = true;
        super(); assert.equal(url.href, config.receiveUrl);
        queueMicrotask(() => { this.emit('open'); this.emit('message', Buffer.from(JSON.stringify(envelope))); });
      }
      close() { this.emit('close'); }
      terminate() {}
      send() { throw new Error('No Signal sends or read receipts are permitted'); }
    }
    const reports = [];
    let sourceAccountId = config.accountId;
    let sourceCapabilities = { liveRead: true, ingest: true, stableIds: true, retention: 'KNOWN', liveEvents: true };
    const fetchImpl = async (_url, init) => {
      assert.equal(JSON.parse(init.body).operation, 'sources');
      return new Response(JSON.stringify({ sources: [{ id: sourceId, accountId: sourceAccountId,
        type: 'signal', enabled: true, ingestionEnabled: true, corpusEnabled: true,
        capabilities: sourceCapabilities }] }));
    };
    const workerOptions = {
      signal: controller.signal, WebSocket: Socket,
      fetchImpl,
      report: value => { reports.push(value.state); if (value.state === 'observed') controller.abort(); },
    };
    const run = require('../scripts/messaging-corpus-connector.cjs').run;
    sourceAccountId = 'external:wrong-signal-account';
    await assert.rejects(run(config, { ...workerOptions, signal: new AbortController().signal }), /source-not-authorized/);
    assert.equal(socketOpened, false, 'a source/account mismatch is rejected before connecting to Signal');
    sourceAccountId = config.accountId;
    sourceCapabilities = { ...sourceCapabilities, liveRead: false };
    await assert.rejects(run(config, { ...workerOptions, signal: new AbortController().signal }), /source-not-authorized/);
    assert.equal(socketOpened, false, 'whole-account opt-in cannot bypass native source read qualification');
    sourceCapabilities = { ...sourceCapabilities, liveRead: true };
    await run(config, workerOptions);
    assert.deepEqual(reports, ['subscribed', 'observed']);
    const files = fs.readdirSync(config.spool);
    assert.equal(files.length, 1);
    const staged = JSON.parse(fs.readFileSync(path.join(config.spool, files[0]), 'utf8')).record;
    assert.equal(staged.text, 'Synthetic Note-to-Self');
    assert.equal(staged.direction, 'sent');
    assert.equal(staged.conversation.externalId, sender);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('real PostgreSQL corpus: idempotency, scoped FTS, continuation, exact/context and explicit identities', async () => {
  await fixture(async (r, db) => {
    await assert.rejects(db.exec('CREATE TABLE invalid_control (id unavailable_type);'));
    const migration = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'migrate', '009_communication_corpus.sql'), 'utf8');
    await db.exec(migration);
    const s = await source(r), other = await source(r, 'another-owner');
    const first = await r.transaction(OWNER, s.id, repo => repo.upsert(OWNER, s.id, message('one')));
    assert.equal((await r.transaction(OWNER, s.id, repo => repo.upsert(OWNER, s.id, message('one')))).id, first.id);
    await r.transaction(OWNER, s.id, repo => repo.upsert(OWNER, s.id, message('two', { timestamp: '2023-02-02T12:00:00Z' })));
    await r.transaction('another-owner', other.id, repo => repo.upsert('another-owner', other.id, message('private')));
    const page = await r.search(OWNER, { query: 'Scout', participant: 'NIELS@example.test', limit: 1 });
    assert.equal(page.results.length, 1); assert.equal(page.results[0].external_id, 'two');
    assert.equal(page.coverage.partial, true); assert(page.nextCursor);
    const next = await r.search(OWNER, { query: 'Scout', participant: 'NIELS@example.test', limit: 1, cursor: page.nextCursor });
    assert.deepEqual(next.results.map(m => m.id), [first.id]); assert.equal(next.nextCursor, null);
    await assert.rejects(r.search('another-owner', { query: 'Scout', participant: 'NIELS@example.test', limit: 1, cursor: page.nextCursor }), { code: 'corpus-invalid-cursor' });
    await assert.rejects(r.search(OWNER, {}), { code: 'corpus-search-filter-required' });
    await assert.rejects(r.search(OWNER, { query: 'Scout', limit: 100 }), { code: 'corpus-invalid-limit' });
    const read = await r.read(OWNER, first.id, 2);
    assert.equal(read.record.body, 'Niels discussed the archive.');
    assert.equal(read.record.attachments[0].filename, 'notes.pdf'); assert.equal(read.context.length, 1);
    await assert.rejects(r.read('another-owner', first.id), { code: 'corpus-record-not-found' });
    const entityId = randomUUID();
    await r.transaction(OWNER, 'identity-link', repo => repo.link(OWNER, ['niels@example.test', '+31000000000'], entityId, 'Explicit fixture confirmation'));
    assert.equal((await r.search(OWNER, { entityId })).results.length, 2);
    await assert.rejects(r.transaction(OWNER, 'identity-link', repo => repo.link(OWNER,
      ['new@example.test', 'niels@example.test'], randomUUID(), 'Conflicting fixture')), { code: 'corpus-identity-conflict' });
    assert.equal((await r.query('SELECT * FROM communication_identity_links WHERE identity=$1', ['new@example.test'])).rows.length, 0);
    await r.transaction(OWNER, s.id, repo => repo.disconnect(OWNER, s.id));
    assert.equal((await r.search(OWNER, { query: 'Scout' })).results.length, 0);
    assert.equal((await r.query('SELECT body FROM communication_messages WHERE id=$1', [first.id])).rows[0].body, '');
  });
});

test('Signal expiry excludes immediately, redacts indexes/attachments, rejects unknown retention and never revives expired content', async () => {
  await fixture(async r => {
    const s = await source(r, OWNER, 'signal');
    await assert.rejects(r.transaction(OWNER, s.id, repo => repo.upsert(OWNER, s.id, message('unknown'))),
      { code: 'corpus-signal-retention-unknown' });
    await assert.rejects(r.transaction(OWNER, s.id, repo => repo.upsert(OWNER, s.id,
      message('no-expiry', { retentionKnown: true, disappearing: true }))), { code: 'corpus-signal-retention-unknown' });
    const row = await r.transaction(OWNER, s.id, repo => repo.upsert(OWNER, s.id, message('expiring', {
      retentionKnown: true, disappearing: true, expiresAt: new Date(Date.now() + 60000).toISOString(),
    })));
    await r.query("UPDATE communication_messages SET expires_at=now()-interval '1 second' WHERE id=$1", [row.id]);
    await assert.rejects(r.read(OWNER, row.id), { code: 'corpus-record-not-found' });
    assert.equal((await r.search(OWNER, { query: 'Scout' })).results.length, 0);
    await r.expire(OWNER);
    const expired = (await r.query('SELECT body,search_vector::text AS vector,provenance FROM communication_messages WHERE id=$1', [row.id])).rows[0];
    assert.equal(expired.body, ''); assert.equal(expired.vector, '');
    assert.equal((await r.query('SELECT * FROM communication_attachments WHERE message_id=$1', [row.id])).rows.length, 0);
    await r.transaction(OWNER, s.id, repo => repo.upsert(OWNER, s.id, message('expiring', {
      retentionKnown: true, expiresAt: new Date(Date.now() + 60000).toISOString(),
    })));
    assert.equal((await r.query('SELECT body FROM communication_messages WHERE id=$1', [row.id])).rows[0].body, '');
    const corpus = createCommunicationCorpus({ repository: r, accounts: { list: async () => [] }, enabled: () => false });
    const due = await r.transaction(OWNER, s.id, repo => repo.upsert(OWNER, s.id, message('maintenance', {
      retentionKnown: true, disappearing: true, expiresAt: new Date(Date.now() + 60000).toISOString(),
    })));
    await r.query("UPDATE communication_messages SET expires_at=now()-interval '1 second' WHERE id=$1", [due.id]);
    await corpus.tick();
    assert.equal((await r.query('SELECT body FROM communication_messages WHERE id=$1', [due.id])).rows[0].body, '',
      'Retention maintenance must continue while acquisition/module access is disabled');
  });
});

test('email cache migration defaults existing sources once without reviving expired content', async () => {
  await fixture(async (r, db) => {
    const s = await source(r);
    const live = await r.transaction(OWNER, s.id, repo => repo.upsert(OWNER, s.id, message('live')));
    const expired = await r.transaction(OWNER, s.id, repo => repo.upsert(OWNER, s.id, message('expired')));
    await r.query("UPDATE communication_messages SET expires_at=now()+interval '1 day' WHERE id=$1", [live.id]);
    await r.query("UPDATE communication_attachments SET expires_at=now()+interval '1 day' WHERE message_id=$1", [live.id]);
    await r.query("UPDATE communication_messages SET expires_at=now()-interval '1 second' WHERE id=$1", [expired.id]);
    await r.query("UPDATE communication_sources SET enabled=false,config=(config-'emailCachePeriod') || '{\"folderId\":\"saved\"}'::jsonb WHERE id=$1", [s.id]);
    const migration = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'migrate', '010_email_cache_period.sql'), 'utf8');
    await db.exec(migration);
    const updated = await r.source(OWNER, s.id);
    assert.equal(updated.enabled, false); assert.equal(updated.config.folderId, 'saved');
    assert.equal(updated.config.emailCachePeriod, 'forever'); assert.equal(updated.config.since, null);
    assert.equal(updated.config.retentionDays, null);
    assert.equal((await r.read(OWNER, live.id)).record.expires_at, null);
    assert.equal((await r.query('SELECT expires_at FROM communication_attachments WHERE message_id=$1', [live.id])).rows[0].expires_at, null);
    await assert.rejects(r.read(OWNER, expired.id), { code: 'corpus-record-not-found' });
    await r.configure(OWNER, s.id, { emailCachePeriod: '1year' });
    await db.exec(migration);
    assert.equal((await r.source(OWNER, s.id)).config.emailCachePeriod, '1year');
  });
});

test('email cache periods reset bounded checkpoints, retain provider expiry and preserve source state', async () => {
  await fixture(async r => {
    const calls = [];
    const accounts = { list: async () => [{ id: 'fixture-account', provider: 'google', label: 'Fixture', capabilities: ['mail'] }],
      withAccount: async (_id, _cap, work) => work({ provider: 'google' }) };
    const corpus = createCommunicationCorpus({ repository: r, accounts, providers: { google: { syncPage: async input => {
      calls.push(input);
      return { messages: [], checkpoint: { page: 1 }, caughtUp: false, method: 'fixture' };
    } } } });
    const s = (await corpus.discover(OWNER)).find(v => v.type === 'email');
    assert.equal(s.config.emailCachePeriod, 'forever'); assert.equal(s.config.since, null);
    await corpus.configure(OWNER, s.id, { emailCachePeriod: '6months' });
    assert.equal((await r.source(OWNER, s.id)).enabled, false);
    await corpus.configure(OWNER, s.id, { enabled: true, folderId: 'saved' });
    for (const [period, days] of [['6months',183], ['1year',365], ['2years',730], ['3years',1095]]) {
      const before = Date.now();
      const updated = await corpus.configure(OWNER, s.id, { emailCachePeriod: period });
      assert.equal(updated.config.retentionDays, days);
      assert(Math.abs(Date.parse(updated.config.since) - (before - days * 86400000)) < 10000);
      assert.equal(updated.config.folderId, 'saved');
    }
    const live = await r.transaction(OWNER, s.id, repo => repo.upsert(OWNER, s.id, message('live')));
    const providerEnd = new Date(Date.now() + 60000).toISOString();
    const providerLimited = await r.transaction(OWNER, s.id, repo => repo.upsert(OWNER, s.id, message('provider', { expiresAt: providerEnd })));
    const expired = await r.transaction(OWNER, s.id, repo => repo.upsert(OWNER, s.id, message('expired')));
    await r.query("UPDATE communication_messages SET expires_at=now()-interval '1 second' WHERE id=$1", [expired.id]);
    await corpus.sync(OWNER, s.id); await corpus.sync(OWNER, s.id);
    assert.deepEqual(calls[1].checkpoint, { page: 1 });
    await corpus.configure(OWNER, s.id, { emailCachePeriod: 'forever' });
    await corpus.sync(OWNER, s.id);
    assert.deepEqual(calls[2].checkpoint, {}); assert.equal(calls[2].since, null);
    assert.equal((await r.read(OWNER, live.id)).record.expires_at, null);
    assert.equal(new Date((await r.read(OWNER, providerLimited.id)).record.expires_at).toISOString(), providerEnd);
    await assert.rejects(r.read(OWNER, expired.id), { code: 'corpus-record-not-found' });
    await assert.rejects(corpus.configure(OWNER, s.id, { emailCachePeriod: 'invalid' }), { code: 'corpus-invalid-configuration' });
  });
});

test('email cache admin saves only the chosen period and reports errors', async () => {
  const { fixtureDom, settle } = require('./helpers/native-widget-dom.cjs');
  const fs = require('node:fs'), path = require('node:path');
  const mount = new Function(fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'communication', 'emailCacheAdmin.js'), 'utf8')
    .replace(/^export /gm, '') + '\nreturn mountEmailCacheAdmin;')();
  const { document } = fixtureDom(), host = document.createElement('div'), id = randomUUID(), calls = [];
  document.body.append(host);
  let reject = false;
  await mount(host, { headers: async () => ({ 'X-CSRF-Token': 'fixture' }), fetch: async (url, init) => {
    calls.push({ url, init, body: JSON.parse(init.body) });
    if (reject) return new Response(JSON.stringify({ error: 'corpus-administrator-required' }), { status: 403 });
    return new Response(JSON.stringify(calls.at(-1).body.operation === 'sources'
      ? { sources: [{ id, type: 'email', label: 'Fixture', enabled: false, config: { emailCachePeriod: 'forever' } }] } : {}));
  } });
  const select = host.querySelector('select');
  assert.deepEqual(select.options.map(o => o.textContent), ['6 months', '1 year', '2 years', '3 years', 'Forever']);
  assert.equal(select.value, 'forever'); assert.match(host.textContent, /Synchronization paused/);
  select.value = '2years'; host.querySelector('form').fire('submit'); await settle();
  assert.deepEqual(calls[1].body, { operation: 'configure', sourceId: id, config: { emailCachePeriod: '2years' } });
  assert.equal(calls[1].init.headers['X-CSRF-Token'], 'fixture');
  reject = true; host.querySelector('form').fire('submit'); await settle();
  assert.match(host.textContent, /corpus-administrator-required/);
});

test('iCloud corpus uses UID checkpoints and selected text-part downloads, never full MIME or attachment downloads', async () => {
    const { createAppleMailProvider } = require('../lib/communicationMailApple');
    const downloads = [];
    class ImapFlow {
      constructor() { this.mailbox = { uidValidity: 42n, uidNext: 4 }; }
      async connect() {}
      async list() { return [{ path: 'INBOX' }]; }
      async getMailboxLock() { return { release() {} }; }
      async search(criteria) { searches.push(criteria); return [3]; }
      async *fetch(_range, fields) {
        assert.equal(fields.source, undefined);
        yield { uid: 3, envelope: { date: new Date('2023-01-01T00:00:00Z'), subject: 'Scout' },
          bodyStructure: { type: 'multipart/mixed', childNodes: [
            { type: 'text/plain', part: '1' }, { type: 'application/pdf', part: '2', disposition: 'attachment', size: 12 },
          ] } };
      }
      async download(uid, part, settings) {
        downloads.push({ uid, part, settings });
        return { content: require('node:stream').Readable.from([Buffer.from('Plain body')]) };
      }
      async logout() {}
      close() {}
    }
    const searches = [];
    const provider = createAppleMailProvider({ ImapFlow, nodemailer: {}, simpleParser: () => { throw new Error('No MIME parsing'); } });
    const account = { apple: { username: 'fixture@icloud.com', password: 'synthetic-only' } };
    const input = { operation: 'corpus-page', since: '2022-01-01T00:00:00Z', folderId: 'INBOX', checkpoint: {} };
    const page = await provider.execute(input, account, { assertCurrent() {} });
    assert.equal(page.messages[0].text, 'Plain body'); assert.equal(page.messages[0].attachments[0].id, '2');
    assert.deepEqual(downloads.map(d => d.part), ['1']); assert.equal(page.checkpoint.uid, 3);
    await provider.execute({ ...input, since: null }, account, { assertCurrent() {} });
    assert(searches[0].since instanceof Date); assert.equal(Object.hasOwn(searches[1], 'since'), false);
    await assert.rejects(provider.execute({ ...input, checkpoint: { validity: '41' } }, account, { assertCurrent() {} }),
      { code: 'mail-corpus-cursor-expired' });
  });

test('contacts and calendar projections refresh idempotently, reconcile deletions and preserve rescheduled event identity', async () => {
    await fixture(async r => {
      let contacts = [{ id: 'one', data: { displayName: 'Niels', emails: [{ value: 'niels@example.test' }] } },
        { id: 'two', data: { displayName: 'Second person' } }];
      let events = [{ id: 'event-one', summary: 'Scout meeting', start: { dateTime: '2023-01-02T12:00:00Z' },
        end: { dateTime: '2023-01-02T13:00:00Z' } }];
      const corpus = createCommunicationCorpus({ repository: r,
        accounts: { list: async () => [{ id: 'fixture-account', label: 'Fixture', provider: 'google', capabilities: ['contacts','calendar'] }] },
        contacts: { execute: async () => ({ contacts }) },
        calendar: { execute: async input => input.operation === 'calendars' ? { calendars: [{ id: 'primary', primary: true }] } : { events } },
      });
      const sources = await corpus.discover(OWNER);
      const contactSource = sources.find(s => s.type === 'contacts'), calendarSource = sources.find(s => s.type === 'calendar');
      for (const s of [contactSource, calendarSource]) await corpus.configure(OWNER, s.id,
        { enabled: true, since: '2023-01-01T00:00:00Z', until: '2023-01-07T00:00:00Z' });
      await corpus.sync(OWNER, contactSource.id);
      assert.equal((await r.search(OWNER, { sourceIds: [contactSource.id] })).results.length, 2);
      contacts = contacts.slice(0, 1);
      await corpus.sync(OWNER, contactSource.id);
      assert.equal((await r.search(OWNER, { sourceIds: [contactSource.id] })).results.length, 1);
      await corpus.sync(OWNER, calendarSource.id);
      const first = (await r.search(OWNER, { query: 'Scout' })).results[0];
      events[0].start.dateTime = '2023-01-03T12:00:00Z';
      await corpus.sync(OWNER, calendarSource.id);
      const changed = (await r.search(OWNER, { query: 'Scout' })).results;
      assert.equal(changed.length, 1); assert.equal(changed[0].id, first.id);
      events = []; await corpus.sync(OWNER, calendarSource.id);
      assert.equal((await r.search(OWNER, { query: 'Scout' })).results.length, 0);
    });
  });

test('History UI uses bounded local search, separates exact reads and refuses late content after sign-out', async () => {
    const fs = require('node:fs'), path = require('node:path');
    const { fixtureDom, settle } = require('./helpers/native-widget-dom.cjs');
    const { document } = fixtureDom();
    const create = new Function(fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'communication', 'history.js'), 'utf8')
      .replace(/^export /gm, '') + '\nreturn createHistoryView;')();
    const requests = [], id = randomUUID();
    let release;
    const view = create({ document, request: async body => {
      requests.push(body);
      if (body.operation === 'sources') return { sources: [] };
      if (body.operation === 'search') return { results: [{ id, subject: '<img onerror=bad>', excerpt: '<script>untrusted</script>',
        sender: '15555550123@s.whatsapp.net', participants: [{ role: 'sender', identity: '15555550123@s.whatsapp.net',
          contactMatch: { status: 'MATCHED', contacts: [{ recordId: 'contact-one', name: 'Verified contact fixture' }] } }],
        origin: 'LOCAL_CORPUS' }, { id: randomUUID(), subject: 'Ambiguous fixture', sender: '+15555550124',
        participants: [{ role: 'sender', identity: '+15555550124', contactMatch: { status: 'AMBIGUOUS', contacts: [] } }],
        origin: 'LOCAL_CORPUS' }], nextCursor: null, coverage: { message: 'Partial coverage', sourcesSearched: [], sourcesUnavailable: [] } };
      if (body.operation === 'read') return new Promise(resolve => { release = resolve; });
      throw new Error('Unexpected request');
    } });
    document.body.append(view.element); view.start(); await settle();
    assert.deepEqual(requests.map(r => r.operation), ['sources']);
    view.element.querySelectorAll('input')[0].value = 'Scout';
    view.element.querySelector('form').fire('submit'); await settle();
    assert.equal(requests[1].filters.limit, 10); assert.equal(requests[1].operation, 'search');
    assert.match(view.element.textContent, /Verified contact fixture \(15555550123@s.whatsapp.net\)/);
    assert.match(view.element.textContent, /\+15555550124 \(ambiguous contact matches\)/);
    assert.equal(view.element.querySelector('img'), null); assert.equal(view.element.querySelector('script'), null);
    view.element.querySelectorAll('button').find(b => b.textContent === '<img onerror=bad>').fire('click');
    await settle(); assert.equal(requests[2].recordId, id);
    view.clear(); release({ origin: 'LOCAL_CORPUS', record: { subject: 'Must not appear', body: 'Private late body' } });
    await settle(); assert.equal(view.element.textContent.includes('Private late body'), false);
  });

test('History retention controls save editable Signal and legacy WhatsApp settings but not Forever sources', async () => {
    const fs = require('node:fs'), path = require('node:path');
    const { fixtureDom, settle } = require('./helpers/native-widget-dom.cjs');
    const { document } = fixtureDom();
    const create = new Function(fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'communication', 'history.js'), 'utf8')
      .replace(/^export /gm, '') + '\nreturn createHistoryView;')();
    const makeSource = (id, type, retentionDays, archive = false) => ({
      id, type, label: id, config: { retentionDays }, sync: [], capabilities: {}, implementation: 'fixture',
      enabled: false, connected: false, corpusEnabled: true, corpus: 'LOCAL_CORPUS', coverage: 'PARTIAL',
      ...(archive ? { archive: { kind: type + '-backup', collectionId: id } } : {}),
    });
    const sources = [
      makeSource('signal-source', 'signal', 365),
      makeSource('legacy-whatsapp', 'whatsapp', 30),
      makeSource('forever-whatsapp', 'whatsapp', null),
      makeSource('backup-archive', 'whatsapp', null, true),
      makeSource('signal-archive', 'signal', 365, true),
    ];
    const requests = [];
    const view = create({ document, request: async body => {
      requests.push(body);
      if (body.operation === 'sources') return { sources };
      if (body.operation === 'configure') return {};
      throw new Error('Unexpected request');
    } });
    document.body.append(view.element); view.start(); await settle();
    const rowFor = label => view.element.querySelectorAll('article').find(row => row.textContent.includes(label));
    const retentionFor = label => rowFor(label).querySelectorAll('input').find(input => input.type === 'number');
    assert.equal(retentionFor('signal-source').closest('label').hidden, false);
    assert.equal(retentionFor('legacy-whatsapp').closest('label').hidden, false);
    assert.equal(retentionFor('forever-whatsapp').closest('label').hidden, true);
    assert.equal(retentionFor('backup-archive').closest('label').hidden, true);
    assert.equal(retentionFor('signal-archive').closest('label').hidden, false);
    assert(rowFor('signal-archive').textContent.includes('conservative Signal expiry applies'));
    assert.equal(rowFor('signal-archive').textContent.includes('Forever'), false);

    for (const [label, buttonLabel, expected] of [
      ['signal-source', 'Save and resume', { enabled: true, retentionDays: 180 }],
      ['legacy-whatsapp', 'Save and resume', { enabled: true, retentionDays: 180 }],
      ['forever-whatsapp', 'Save and resume', { enabled: true }],
      ['backup-archive', 'Enable Forever archive', { enabled: true }],
      ['signal-archive', 'Enable Signal archive', { enabled: true, retentionDays: 180 }],
    ]) {
      const row = rowFor(label), retention = retentionFor(label);
      retention.value = '180';
      row.querySelectorAll('button').find(button => button.textContent === buttonLabel).fire('click');
      await settle();
      const request = requests.filter(item => item.operation === 'configure' && item.sourceId === sources.find(source => source.label === label).id).at(-1);
      assert.deepEqual(request.config, expected);
    }
  });

test('OpenClaw corpus tools use current native invocation and expose search/read only', async () => {
    const source = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'integrations', 'openclaw',
      'snfx-communication', 'index.mjs'), 'utf8');
    const replaced = source.replace("import { definePluginEntry } from 'openclaw/plugin-sdk/plugin-entry';", 'const definePluginEntry = value => value;');
    assert.notEqual(source, replaced);
    const plugin = await import('data:text/javascript;base64,' + Buffer.from(replaced).toString('base64'));
    const tools = new Map(), originalFetch = global.fetch, requests = [];
    let current = true;
    try {
      global.fetch = async (url, init) => {
        requests.push({ url, body: JSON.parse(init.body) });
        return new Response(JSON.stringify({ origin: 'LOCAL_CORPUS', results: [], coverage: { partial: true } }));
      };
      plugin.default.register({ pluginConfig: { origin: 'https://communication.invalid', token: 'a'.repeat(43) },
        registerTool: (registration, options) => tools.set(options.names[0], registration), registerGatewayMethod() {}, logger: { warn() {} } });
      const manifest = require('../integrations/openclaw/snfx-communication/openclaw.plugin.json');
      assert.deepEqual([...tools.keys()].sort(), [...manifest.contracts.tools].sort());
      const context = { agentId: 'main', sessionId: randomUUID(), sessionKey: 'agent:main:fixture',
        assertInvocationCurrent() { if (!current) throw new Error('Revoked'); } };
      const search = tools.get('communications_search').create(context), read = tools.get('communications_read').create(context);
      assert.equal(search.parameters.properties.filters.properties.limit.maximum, 25);
      assert.equal(read.parameters.properties.contextLimit.maximum, 6);
      await search.execute('search', { filters: { query: 'Scout', limit: 3 }, operation: 'ingest' });
      assert.equal(requests[0].body.operation, 'search');
      await read.execute('read', { recordId: randomUUID(), operation: 'send' });
      assert.equal(requests[1].body.operation, 'read');
      current = false;
      await assert.rejects(search.execute('revoked', { filters: { query: 'Scout' } }), /Revoked/);
      assert.equal(requests.length, 2);
      assert.equal(requests[0].url.pathname, '/api/communication/native/corpus/');
    } finally { global.fetch = originalFetch; }
});

test('bounded email sync rolls back interrupted batches, resumes from persisted checkpoints and enforces commit authority', async () => {
  await fixture(async r => {
    let fail = true, called = 0, current = true;
    const accounts = { list: async () => [{ id: 'fixture-account', provider: 'google', label: 'Fixture', capabilities: ['mail'] }],
      withAccount: async (_id, _cap, work) => work({ provider: 'google' }) };
    const corpus = createCommunicationCorpus({ repository: r, accounts, providers: { google: { syncPage: async input => {
      called++;
      if (fail) return { messages: [{ id: 'one', date: '2023-01-01T00:00:00Z', text: 'Scout' }, { id: 'bad', date: 'not-a-date' }] };
      assert.deepEqual(input.checkpoint, called === 2 ? {} : { page: 1 });
      return { messages: [{ id: 'one', date: '2023-01-01T00:00:00Z', text: 'Scout' }],
        checkpoint: { page: 1 }, caughtUp: false, method: 'fixture-bounded' };
    } } } });
    const s = (await corpus.discover(OWNER)).find(v => v.type === 'email');
    await corpus.configure(OWNER, s.id, { enabled: true, since: '2022-01-01T00:00:00Z' });
    await assert.rejects(corpus.sync(OWNER, s.id), { code: 'corpus-invalid-date' });
    assert.equal((await r.search(OWNER, { query: 'Scout' })).results.length, 0);
    fail = false; await corpus.sync(OWNER, s.id); await corpus.sync(OWNER, s.id);
    assert.equal((await r.search(OWNER, { query: 'Scout' })).results.length, 1);
    await assert.rejects(corpus.execute(OWNER, { operation: 'configure', sourceId: s.id, config: { enabled: false } }),
      { code: 'corpus-administrator-required' });
    let checks = 0;
    await assert.rejects(corpus.execute(OWNER, { operation: 'configure', sourceId: s.id, config: { enabled: false } },
      { writable: true, assertCurrent: () => { checks++; if (checks > 1) current = false; return current; } }),
    { code: 'corpus-authorization-expired' });
    assert.equal((await r.source(OWNER, s.id)).enabled, true);
    await corpus.disconnectAccount('fixture-account');
    assert.equal((await r.search(OWNER, { query: 'Scout' })).results.length, 0);
  });
});

test('existing provider clients acquire Gmail history and Graph delta without attachment binaries or provider writes', async () => {
  const seen = [], json = body => new Response(JSON.stringify(body));
  const providers = createMailProviders({ fetchImpl: async (url, init) => {
    seen.push({ url, init }); assert.equal(init.method, 'GET');
    if (url.endsWith('/profile')) return json({ historyId: '10' });
    if (url.includes('/history?')) return json({ historyId: '11', history: [{ messagesDeleted: [{ message: { id: 'mail-one' } }] }] });
    if (url.includes('/messages?')) return json({ messages: [{ id: 'mail-one' }] });
    if (url.includes('/messages/mail-one')) return json({ id: 'mail-one', threadId: 'thread', internalDate: '1672531200000',
      historyId: '10', labelIds: ['INBOX'], payload: { mimeType: 'text/plain', headers: [{ name: 'Subject', value: 'Scout' }],
        body: { data: Buffer.from('Archive body').toString('base64url') } } });
    if (url.includes('/messages/delta?')) return json({ value: [{ id: 'graph-one', subject: 'Scout', body: { contentType: 'text', content: 'Body' },
      receivedDateTime: '2023-01-01T00:00:00Z', changeKey: 'rev', hasAttachments: true }],
    '@odata.deltaLink': url.split('?')[0] + '?$deltatoken=fixture' });
    if (url.includes('/attachments?')) return json({ value: [{ id: 'file', name: 'notes.pdf', size: 12 }] });
    throw new Error('Unexpected provider request: ' + url);
  } });
  const ctx = { assertCurrent() {}, signal: new AbortController().signal }, input = { since: '2022-01-01T00:00:00Z', checkpoint: {}, folderId: 'ALL' };
  const google = { provider: 'google', accessToken: 'synthetic-only' };
  const page = await providers.google.syncPage(input, google, ctx);
  assert.equal(page.messages[0].text, 'Archive body'); assert.equal(page.checkpoint.phase, 'history');
  const delta = await providers.google.syncPage({ ...input, checkpoint: page.checkpoint }, google, ctx);
  assert.deepEqual(delta.deleted, ['mail-one']); assert.equal(delta.checkpoint.historyId, '11');
  const graph = await providers.microsoft.syncPage({ ...input, folderId: 'inbox' }, {
    provider: 'microsoft', accountType: 'personal', tenantId: PERSONAL_TENANT, accessToken: 'synthetic-only',
  }, ctx);
  assert.equal(graph.messages[0].attachments[0].name, 'notes.pdf'); assert.equal(graph.caughtUp, true);
  await providers.google.syncPage({ ...input, since: null }, google, ctx);
  await providers.microsoft.syncPage({ ...input, since: null, folderId: 'inbox' }, {
    provider: 'microsoft', accountType: 'personal', tenantId: PERSONAL_TENANT, accessToken: 'synthetic-only',
  }, ctx);
  const gmailLists = seen.filter(r => r.url.includes('/messages?')).map(r => new URL(r.url));
  assert(gmailLists[0].searchParams.has('q')); assert.equal(gmailLists[1].searchParams.has('q'), false);
  const graphLists = seen.filter(r => r.url.includes('/messages/delta?')).map(r => new URL(r.url));
  assert(graphLists[0].searchParams.has('$filter')); assert.equal(graphLists[1].searchParams.has('$filter'), false);
  assert(seen.filter(r => r.url.includes('graph.microsoft')).every(r => r.init.headers.Prefer.includes('ImmutableId')));
  const before = seen.length;
  await assert.rejects(providers.microsoft.syncPage({ ...input, checkpoint: { next: 'https://other.invalid/?token=x' } }, {
    provider: 'microsoft', accountType: 'personal', tenantId: PERSONAL_TENANT,
  }, ctx), { code: 'mail-corpus-invalid-checkpoint' });
  assert.equal(seen.length, before);
});

test('Graph corpus resumes equivalent folder-key checkpoints without resetting opaque provider tokens', async () => {
  for (const folderId of ['inbox', "folder'quoted=+"]) {
    const calls = [], root = 'https://graph.microsoft.com/v1.0/me';
    const key = root + "/mailFolders('" + encodeURIComponent(folderId.replace(/'/g, "''")) + "')/messages/delta";
    const next = key + '?$skiptoken=opaque%2B%3D';
    const delta = root + '/mailFolders/' + encodeURIComponent(folderId) + '/messages/delta?$deltatoken=opaque%2B%3D';
    const providers = createMailProviders({ fetchImpl: async (url, init) => {
      calls.push(url);
      assert.equal(init.method, 'GET');
      return new Response(JSON.stringify({ value: [],
        [calls.length === 1 ? '@odata.nextLink' : '@odata.deltaLink']: calls.length === 1 ? next : delta }));
    } });
    const account = { provider: 'microsoft', accountType: 'personal', tenantId: PERSONAL_TENANT, accessToken: 'synthetic-only' };
    const context = { assertCurrent() {}, signal: new AbortController().signal };
    const input = { folderId, checkpoint: {} };
    const first = await providers.microsoft.syncPage(input, account, context);
    assert.equal(first.caughtUp, false); assert.deepEqual(first.checkpoint, { next });
    const second = await providers.microsoft.syncPage({ ...input, checkpoint: first.checkpoint }, account, context);
    assert.equal(second.caughtUp, true); assert.deepEqual(second.checkpoint, { next: delta });
    await providers.microsoft.syncPage({ ...input, checkpoint: second.checkpoint }, account, context);
    assert.deepEqual(calls.slice(1), [next, delta]);
  }
});

test('Graph corpus rejects checkpoints outside the exact personal folder delta collection before using or saving them', async () => {
  const root = 'https://graph.microsoft.com/v1.0/me/';
  const account = { provider: 'microsoft', accountType: 'personal', tenantId: PERSONAL_TENANT, accessToken: 'synthetic-only' };
  const context = { assertCurrent() {}, signal: new AbortController().signal };
  for (const next of [
    root + "mailFolders('other')/messages/delta?$skiptoken=opaque",
    root + "mailFolders('inbox')/messages?$skiptoken=opaque",
    root + "mailFolders('inbox')/messages/delta?$skiptoken=opaque#fragment",
    'https://outside.invalid/v1.0/me/mailFolders/inbox/messages/delta?$skiptoken=opaque',
    'https://graph.microsoft.com/v1.0/users/other/mailFolders/inbox/messages/delta?$skiptoken=opaque',
    { url: root + "mailFolders('inbox')/messages/delta" },
  ]) {
    let calls = 0;
    const providers = createMailProviders({ fetchImpl: async () => {
      calls++;
      return new Response(JSON.stringify({ value: [], '@odata.deltaLink': next }));
    } });
    await assert.rejects(providers.microsoft.syncPage({ folderId: 'inbox', checkpoint: { next } }, account, context),
      { code: 'mail-corpus-invalid-checkpoint' });
    assert.equal(calls, 0);
    await assert.rejects(providers.microsoft.syncPage({ folderId: 'inbox', checkpoint: {} }, account, context),
      { code: 'mail-corpus-invalid-checkpoint' });
    assert.equal(calls, 1);
  }
});

test('Gmail history redacts trashed messages in all mail and reacquires them on restore', async () => {
  let labels = ['TRASH'], historyId = 11;
  const json = body => new Response(JSON.stringify(body));
  const providers = createMailProviders({ fetchImpl: async url => {
    if (url.includes('/history?')) return json({ historyId: String(historyId),
      history: [{ labelsAdded: [{ message: { id: 'mail-one' } }] }] });
    if (url.includes('/messages/mail-one')) return json({ id: 'mail-one', internalDate: '1672531200000',
      historyId: String(historyId), labelIds: labels, payload: { mimeType: 'text/plain',
        body: { data: Buffer.from('Archive body').toString('base64url') } } });
    throw new Error('Unexpected provider request: ' + url);
  } });
  const account = { provider: 'google', accessToken: 'synthetic-only' };
  const ctx = { assertCurrent() {}, signal: new AbortController().signal };
  const input = { folderId: 'ALL', checkpoint: { phase: 'history', historyId: '10' } };
  const trashed = await providers.google.syncPage(input, account, ctx);
  assert.deepEqual(trashed.deleted, ['mail-one']);
  assert.deepEqual(trashed.messages, []);
  const trashFolder = await providers.google.syncPage({ ...input, folderId: 'TRASH' }, account, ctx);
  assert.equal(trashFolder.messages[0].id, 'mail-one');
  assert.deepEqual(trashFolder.deleted, []);
  labels = ['INBOX']; historyId++;
  const restored = await providers.google.syncPage({ ...input, checkpoint: trashed.checkpoint }, account, ctx);
  assert.deepEqual(restored.deleted, []);
  assert.equal(restored.messages[0].id, 'mail-one');
});

test('messaging ingestion requires qualified stable IDs and known Signal retention; source grants are revalidated', async () => {
  await fixture(async r => {
    let capabilities = ['mail'];
    const accounts = { list: async () => [{ id: 'fixture-account', label: 'Fixture', provider: 'google', capabilities }] };
    const corpus = createCommunicationCorpus({ repository: r, accounts });
    const sources = await corpus.discover(OWNER);
    const signal = sources.find(s => s.type === 'signal'), whatsapp = sources.find(s => s.type === 'whatsapp');
    assert.equal(signal.connected, 'UNKNOWN'); assert.equal(whatsapp.capabilities.paging, 'UNKNOWN');
    assert.equal(signal.available, 'UNKNOWN'); assert.equal(signal.syncEnabled, false);
    assert.equal(signal.connectionState, 'UNKNOWN'); assert.equal(signal.corpusEnabled, false);
    assert.match(signal.connectorLimitation, /configured chat\/account scope/);
    assert.match(signal.connectorLimitation, /verified expiry metadata/);
    assert.match(signal.connectorLimitation, /historical backfill is not provided/);
    const email = sources.find(s => s.type === 'email');
    assert.equal(email.connectionState, 'CONFIGURED'); assert.equal(email.available, 'UNKNOWN');
    assert.equal(email.syncEnabled, false); assert.equal(email.corpusEnabled, true);
    await assert.rejects(corpus.connector(OWNER, signal.id, {
      implementation: 'fixture', capabilities: { ingest: true, stableIds: true, retention: 'UNKNOWN' },
    }), { code: 'corpus-retention-or-identifiers-unknown' });
    for (const s of [signal, whatsapp]) {
      await corpus.connector(OWNER, s.id, { implementation: 'qualified-fixture', version: '1',
        capabilities: { ingest: true, stableIds: true, retention: 'KNOWN', liveEvents: true, historical: false } });
      await corpus.configure(OWNER, s.id, { enabled: true });
      const qualified = (await corpus.discover(OWNER)).find(v => v.id === s.id);
      assert.equal(qualified.connectionState, 'UNKNOWN'); assert.equal(qualified.syncEnabled, false);
      assert.equal(qualified.ingestionEnabled, true);
      await corpus.execute(OWNER, { operation: 'ingest', sourceId: s.id, input: { records: [message('provider-id', {
        retentionKnown: true, disappearing: true, expiresAt: new Date(Date.now() + 60000).toISOString(),
        provenance: { acquisition: 'provider-live' },
      })], stream: 'live', checkpoint: { batch: 1 } } }, { native: true });
      const read = await r.search(OWNER, { sourceIds: [s.id], query: 'Scout' });
      assert.equal(read.results.length, 1);
      assert.equal(read.results[0].provenance.implementation, 'qualified-fixture');
      if (s.type === 'whatsapp') {
        await assert.rejects(corpus.ingest(OWNER, s.id, {
          records: [], deletedIds: ['provider-id'], stream: 'live',
        }), { code: 'corpus-whatsapp-deletion-sync-unsupported' });
        assert.equal((await r.search(OWNER, { sourceIds: [s.id], query: 'Scout' })).results.length, 1,
          'provider deletion sync must not remove WhatsApp corpus records');
      } else {
        await corpus.ingest(OWNER, s.id, { records: [], deletedIds: ['provider-id'], stream: 'live' });
        assert.equal((await r.search(OWNER, { sourceIds: [s.id], query: 'Scout' })).results.length, 0,
          'Signal deletion behavior remains unchanged');
      }
    }
    await corpus.configure(OWNER, email.id, { enabled: true });
    const m = await r.transaction(OWNER, email.id, repo => repo.upsert(OWNER, email.id, message('revoked')));
    capabilities = ['contacts'];
    await corpus.execute(OWNER, { operation: 'sources' });
    await assert.rejects(r.read(OWNER, m.id), { code: 'corpus-record-not-found' });
    await assert.rejects(corpus.configure(OWNER, email.id, { enabled: true }), { code: 'corpus-source-disconnected' });
  });
});

test('journal retention compacts terminal snapshots but keeps uncertain-operation recovery evidence', async () => {
  const fs = require('node:fs/promises'), path = require('node:path');
  const root = await fs.mkdtemp(path.join(require('node:os').tmpdir(), 'athena-corpus-journal-'));
  try {
    const journal = require('../lib/communicationContacts').createContactsJournal(root);
    const completed = 'write-' + randomUUID(), uncertain = 'write-' + randomUUID(), plan = 'plan-' + randomUUID();
    await journal.create(completed, { status: 'complete', requestId: completed.slice(6), intent: 'fixture',
      contact: { data: { notes: 'Plaintext snapshot to compact' } } });
    await journal.create(uncertain, { status: 'uncertain', contact: { data: { notes: 'Necessary recovery evidence' } } });
    await journal.create(plan, { expiresAt: 1, source: { data: { notes: 'Expired uncommitted plan' } } });
    const old = new Date(Date.now() - 31 * 86400000);
    for (const key of [completed, uncertain, plan]) await fs.utimes(path.join(root, key + '.jsonl'), old, old);
    assert.equal(await journal.cleanup(), 2);
    assert.equal((await journal.read(completed)).contact, undefined);
    assert.equal((await journal.read(completed)).intent, 'fixture');
    assert.equal((await journal.read(uncertain)).contact.data.notes, 'Necessary recovery evidence');
    assert.equal(await journal.read(plan), null);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test('Admin corpus writes accept an active non-admin and reject a revoked session', async () => {
  const express = require('express');
  const fs = require('node:fs');
  const path = require('node:path');
  const vm = require('node:vm');
  const { createRequire } = require('node:module');
  const { createAuthenticatedAccountGuard } = require('../lib/platformUpdates');
  const sessionGuard = require('../lib/sessionGuard');
  await fixture(async repository => {
    const authDb = new PGlite();
    let server;
    try {
      await authDb.exec(`CREATE TABLE admin_users (id uuid PRIMARY KEY, username text, role text,
        credential_version integer, must_change_credentials boolean, allowed_emails jsonb DEFAULT '[]');
        CREATE TABLE user_sessions (sid text PRIMARY KEY, sess json NOT NULL, expire timestamp NOT NULL);
        INSERT INTO admin_users VALUES ('00000000-0000-4000-8000-000000000101','reader','viewer',3,false,'[]');`);
      const session = { authenticated: true, username: 'reader',
        userId: 'admin:00000000-0000-4000-8000-000000000101', credentialVersion: 3, createdAt: Date.now() };
      await authDb.query("INSERT INTO user_sessions VALUES ('reader-session',$1,clock_timestamp() + interval '1 hour')", [session]);
      const pool = { connect: async () => ({ query: (...args) => authDb.query(...args), release() {} }) };
      const corpus = createCommunicationCorpus({ repository });
      const row = await source(repository);
      const app = express(); app.use(express.json());
      app.use((req, _res, next) => { req.session = session; req.sessionID = 'reader-session'; next(); });
      const file = path.join(__dirname, '..', 'server.js');
      const sourceText = fs.readFileSync(file, 'utf8');
      const start = sourceText.indexOf('const corpusAuthorization = ');
      const end = sourceText.indexOf("\napp.use('/api/admin/communication/corpus'", start);
      assert(start >= 0 && end > start);
      const authorize = vm.runInNewContext(sourceText.slice(start, end) + '\ncorpusAuthorization', {
        require: createRequire(file), sessionGuard, dal: { getPool: () => pool },
        productModules: { isEnabled: () => true },
      });
      app.use('/corpus', sessionGuard.requireAuth, createAuthenticatedAccountGuard({ getPool: () => pool }),
        (req, res, next) => req.headers['x-csrf-token'] === 'fixture' ? next() : res.sendStatus(403),
        require('../lib/communicationCorpus').createCorpusRouter({ corpus, authorize: req => authorize(req, true) }));
      server = await new Promise(resolve => { const listener = app.listen(0, '127.0.0.1', () => resolve(listener)); });
      const url = `http://127.0.0.1:${server.address().port}/corpus`;
      const write = csrf => fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json',
        ...(csrf ? { 'x-csrf-token': 'fixture' } : {}) },
      body: JSON.stringify({ operation: 'configure', sourceId: row.id, config: { enabled: false } }) });
      assert.equal((await write(false)).status, 403);
      assert.equal((await write(true)).status, 200);
      await authDb.query("DELETE FROM user_sessions WHERE sid='reader-session'");
      assert.equal((await write(true)).status, 403);
    } finally {
      if (server) await new Promise(resolve => server.close(resolve));
      await authDb.close();
    }
  });
});
