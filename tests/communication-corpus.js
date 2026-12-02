'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { randomUUID } = require('node:crypto');
const { PGlite } = require('@electric-sql/pglite');
const { createCommunicationCorpusRepository } = require('../lib/communicationCorpusRepository');
const { createCommunicationCorpus, OWNER } = require('../lib/communicationCorpus');
const { createMailProviders, PERSONAL_TENANT } = require('../lib/communicationMailProviders');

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
        origin: 'LOCAL_CORPUS' }], nextCursor: null, coverage: { message: 'Partial coverage', sourcesSearched: [], sourcesUnavailable: [] } };
      if (body.operation === 'read') return new Promise(resolve => { release = resolve; });
      throw new Error('Unexpected request');
    } });
    document.body.append(view.element); view.start(); await settle();
    assert.deepEqual(requests.map(r => r.operation), ['sources']);
    view.element.querySelectorAll('input')[0].value = 'Scout';
    view.element.querySelector('form').fire('submit'); await settle();
    assert.equal(requests[1].filters.limit, 10); assert.equal(requests[1].operation, 'search');
    assert.equal(view.element.querySelector('img'), null); assert.equal(view.element.querySelector('script'), null);
    view.element.querySelectorAll('button').find(b => b.textContent === '<img onerror=bad>').fire('click');
    await settle(); assert.equal(requests[2].recordId, id);
    view.clear(); release({ origin: 'LOCAL_CORPUS', record: { subject: 'Must not appear', body: 'Private late body' } });
    await settle(); assert.equal(view.element.textContent.includes('Private late body'), false);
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
    assert.match(signal.connectorLimitation, /expiry metadata/);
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
      })], checkpoint: { batch: 1 } } }, { native: true });
      const read = await r.search(OWNER, { sourceIds: [s.id], query: 'Scout' });
      assert.equal(read.results.length, 1);
      assert.equal(read.results[0].provenance.implementation, 'qualified-fixture');
      await corpus.ingest(OWNER, s.id, { records: [], deletedIds: ['provider-id'] });
      assert.equal((await r.search(OWNER, { sourceIds: [s.id], query: 'Scout' })).results.length, 0);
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

test('shared administrator evaluation observes local demotion and Microsoft grant revocation', async () => {
  const { isAdministrator } = require('../lib/platformUpdates');
  let allowed = true;
  const options = { users: { getByUsername: async () => ({ role: allowed ? 'admin' : 'reader' }),
    isAdminAllowedEmail: async () => allowed }, microsoftConfig: () => ({ clientId: 'fixture', allowedEmail: 'other@example.test' }) };
  const local = { session: { username: 'fixture' } }, ms = { session: { username: 'fixture@example.test', microsoftIdentity: true } };
  assert.equal(await isAdministrator(local, options), true); assert.equal(await isAdministrator(ms, options), true);
  allowed = false;
  assert.equal(await isAdministrator(local, options), false); assert.equal(await isAdministrator(ms, options), false);
});
