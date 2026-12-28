'use strict';
const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const express = require('express');
const { capabilities, empty, validateData, validateRequest, transferIssues, transferData, contact } = require('../lib/communicationContactsModel.cjs');
const { createProvider, discoverAppleCollection, appleContact, appleChanges, googleContact, googleChanges, microsoftContact, microsoftChanges, safeAppleUrl } = require('../lib/communicationContactsProviders.cjs');
const { createContactsService, createContactsRouter, createContactsJournal, sameData } = require('../lib/communicationContacts');
const { fixtureDom, settle } = require('./helpers/native-widget-dom.cjs');
const current = () => {};
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const graph = { id: 'm1', '@odata.etag': 'W/"one"', displayName: 'Ada', givenName: 'Ada',
  surname: 'Lovelace', emailAddresses: [{ address: 'ada@example.test', name: 'Ada work' }], homePhones: [], businessPhones: [] };
const person = { resourceName: 'people/c1', etag: '"g1"', names: [{ givenName: 'Ada', familyName: 'Lovelace' }],
  metadata: { sources: [{ type: 'CONTACT', id: 'c1', etag: '"source1"' }] } };
const card = 'BEGIN:VCARD\r\nVERSION:3.0\r\nUID:u1\r\nFN:Ada Lovelace\r\nN:Lovelace;Ada;;;\r\nitem1.EMAIL;TYPE=home:ada@example.test\r\nitem1.X-ABLabel:Friends\r\nADR;TYPE=home:PO box;Floor 2;Main Street;London;;;UK\r\nNOTE:First\\nSecond\r\nPHOTO;ENCODING=b:YWJj\r\nEND:VCARD\r\n';
const appleUrl = 'https://p01-contacts.icloud.com/123/card/';
function memoryJournal() {
  const records = new Map();
  return {
    records,
    async read(key) { return records.has(key) ? structuredClone(records.get(key)) : null; },
    async create(key, value) { if (records.has(key)) throw Object.assign(new Error('exists'), { code: 'EEXIST' }); records.set(key, structuredClone(value)); },
    async append(key, value) { records.set(key, { ...records.get(key), ...structuredClone(value) }); },
  };
}
function harness(overrides = {}) {
  const journal = overrides.journal || memoryJournal(), calls = [], store = new Map();
  store.set('source', contact('s1', '"s1"', { givenName: 'Ada', emails: [{ value: 'ada@example.test', label: 'work' }] }, ['PHOTO']));
  const providers = {};
  for (const accountId of ['source', 'destination']) {
    const microsoft = accountId === 'destination';
    providers[accountId] = {
      capabilities: capabilities(microsoft ? 'microsoft' : 'apple'),
      async get(contactId) { calls.push(accountId + ':get'); const found = store.get(accountId); if (!found || found.id !== contactId) throw new Error('missing'); return { contact: structuredClone(found) }; },
      async list() { return { contacts: store.has(accountId) ? [store.get(accountId)] : [], continuation: '' }; },
      async create(data) { calls.push(accountId + ':create'); if (overrides.createError) throw new Error('connection lost'); store.set(accountId, contact('d1', '"d1"', data)); return 'd1'; },
      async update(contactId, revision, data) { calls.push(accountId + ':update'); store.set(accountId, contact(contactId, '"updated"', { ...store.get(accountId).data, ...data })); },
      async remove(contactId, revision) {
        calls.push(accountId + ':delete');
        if (overrides.deleteError) throw Object.assign(new Error('conflict'), { code: 'contacts-conflict' });
        if (store.get(accountId)?.revision !== revision) throw Object.assign(new Error('conflict'), { code: 'contacts-conflict' });
        store.delete(accountId);
      },
      async verifyDeleted() { calls.push(accountId + ':verify-deleted'); if (store.has(accountId)) throw new Error('not deleted'); },
    };
  }
  const accounts = {
    async list() { return [{ id: 'source', provider: 'apple', label: 'iCloud', capabilities: ['contacts'] },
      { id: 'destination', provider: 'microsoft', label: 'Personal Microsoft', capabilities: ['contacts'] },
      { id: 'mail-only', provider: 'google', label: 'Mail only', capabilities: ['mail'] }]; },
    async withAccount(accountId, capability, work) {
      assert.equal(capability, 'contacts');
      if (!providers[accountId]) throw new Error('not enabled');
      return work({ id: accountId, provider: accountId === 'source' ? 'apple' : 'microsoft', accessToken: 'server-only-token',
        apple: { username: 'operator@example.test', password: 'server-only-password', addressBookUrl: appleUrl } });
    },
  };
  const service = createContactsService({ accounts, journal, effects: overrides.effects,
    providerFactory: ({ account }) => providers[account.id] });
  return { service, journal, calls, store, providers, accounts, run: body => service.execute(body, { assertCurrent: current }) };
}
test('validation only exposes writable provider fields and rejects ambiguous loss', () => {
  assert(sameData({ emails: [{ label: 'work', value: 'a@b.test' }] }, { emails: [{ value: 'a@b.test', label: 'work' }] }));
  assert.equal(capabilities('google').delete, false);
  assert.equal(capabilities('google').moveSource, true);
  assert.equal(capabilities('google').nonAtomicSourceDeletion, true);
  assert(!capabilities('apple').fields.includes('office'));
  assert.throws(() => validateData({ givenName: 'Ada', office: 'Desk' }, capabilities('google')), /unsupported/);
  assert.throws(() => validateData({ givenName: 'Ada', birthday: '2025-02-31' }, capabilities('apple')), /birthday/);
  assert.throws(() => validateData({ phones: [{ value: '1', label: 'fax' }] }, capabilities('microsoft'), true), /invalid/);
  assert.throws(() => validateRequest({ operation: 'delete', accountId: 'a', contactId: 'b', requestId: 'c' }), /revision/);
  assert.throws(() => validateRequest({ operation: 'accounts', token: 'secret' }), /invalid/);
  const source = contact('s', '"1"', { givenName: 'Ada', emails: [{ value: 'a@b.test', label: 'work' }] }, ['PHOTO']);
  const issues = transferIssues(source, capabilities('microsoft'));
  assert.deepEqual(issues.map(issue => issue.field), ['emails', 'extra:PHOTO']);
  assert.throws(() => transferData(source, capabilities('microsoft'), {}), /mapping/);
  assert.throws(() => transferData(source, capabilities('microsoft'), { emails: 'notes', 'extra:PHOTO': 'notes' }), /mapping/);
  const mapped = transferData(source, capabilities('microsoft'), { emails: 'notes', 'extra:PHOTO': 'discard' });
  assert.match(mapped.notes, /a@b.test/);
});
test('Google provider sends source etags/update masks, preserves organization data, refuses unreviewed deletion', async () => {
  const calls = [], raw = { ...person, organizations: [{ name: 'Company', domain: 'example.test', title: 'Engineer' }], userDefined: [{ key: 'secretary', value: 'name' }] };
  const adapter = createProvider({ account: { provider: 'google', writable: true }, credential: { accessToken: 'token' }, assertCurrent: current,
    fetchImpl: async (url, init) => { calls.push({ url, init }); return json(raw); } });
  await adapter.update('people/c1', '"g1"', { jobTitle: 'Director' });
  const write = calls.find(call => call.init.method === 'PATCH');
  assert.match(write.url, /updatePersonFields=organizations/);
  const body = JSON.parse(write.init.body);
  assert.equal(body.etag, '"g1"'); assert.equal(body.metadata.sources[0].etag, '"source1"');
  assert.equal(body.organizations[0].domain, 'example.test');
  assert.equal(body.organizations[0].title, 'Director');
  assert.deepEqual(googleContact(raw).extra.sort(), ['organizations:additional-fields', 'userDefined']);
  const before = calls.length;
  await assert.rejects(adapter.remove('people/c1', '"g1"'), /non-atomic-review-required/);
  assert.equal(calls.length, before);
  assert.equal(calls[0].init.headers.Authorization, 'Bearer token');
  assert.throws(() => googleContact({ ...person, etag: '' }), /invalid/);
  assert.equal(googleChanges({ notes: 'Plain text' }).biographies[0].contentType, 'TEXT_PLAIN');
});
test('Microsoft editor reads omit unfiltered extension expansion and retain revision and nonportable-data guards', async () => {
  const calls = [], adapter = createProvider({ account: { provider: 'microsoft', writable: true },
    credential: { accessToken: 'token' }, assertCurrent: current,
    fetchImpl: async (url, init) => {
      calls.push({ url, init });
      if (new URL(url).searchParams.has('$expand')) return json({ error: { code: 'ErrorGraphExtensionExpandRequiresFilter' } }, 400);
      return json(graph);
    } });
  const result = await adapter.get('m1');
  assert.equal(result.contact.data.givenName, 'Ada');
  assert.equal(result.contact.revision, 'W/"one"');
  assert(result.contact.extra.includes('photo-and-nonportable-provider-metadata'));
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://graph.microsoft.com/v1.0/me/contacts/m1');
  assert.equal(calls[0].init.method, 'GET');
});
test('Microsoft native contact updates use If-Match, preserve email display names, and reject stale edits', async () => {
  const calls = [], adapter = createProvider({ account: { provider: 'microsoft', writable: true }, credential: { accessToken: 'token' }, assertCurrent: current,
    fetchImpl: async (url, init) => { calls.push({ url, init }); return init.method === 'PATCH' ? json({ ...graph, givenName: 'Grace' }) : json(graph); } });
  await adapter.update('m1', 'W/"one"', { givenName: 'Grace' });
  const patch = calls.find(call => call.init.method === 'PATCH');
  assert.equal(patch.init.headers['If-Match'], 'W/"one"');
  assert.deepEqual(JSON.parse(patch.init.body), { displayName: 'Ada', givenName: 'Grace' });
  assert.equal(microsoftChanges({ emails: [{ value: 'new@example.test', label: '' }] }, graph).emailAddresses[0].name, 'Ada work');
  const previous = calls.length;
  await assert.rejects(adapter.update('m1', 'W/"stale"', { givenName: 'Lost' }), /conflict/);
  assert.equal(calls.length, previous + 1);
  assert.equal(microsoftContact(graph).data.emails[0].label, '');
  await assert.rejects(adapter.get('../other'), /invalid/);
});
test('CardDAV round-trips escaped/folded data and preserves unknown fields, grouped labels and extended address', async () => {
  const parsed = appleContact(appleUrl + 'u1.vcf', '"a1"', card);
  assert.equal(parsed.data.notes, 'First\nSecond');
  assert(parsed.extra.includes('PHOTO'));
  assert(parsed.extra.includes('ADR:poBox/extendedAddress'));
  const updated = appleChanges({ givenName: 'Grace', notes: 'Hello; 😀\nworld',
    emails: [{ value: 'grace@example.test', label: 'home' }],
    addresses: [{ label: 'home', street: 'New Street', city: 'London', region: '', postalCode: '', country: 'UK' }] }, card);
  assert.match(updated, /PHOTO;ENCODING=b:YWJj/);
  assert.match(updated, /item1.EMAIL;TYPE=home:grace@example.test/);
  assert.match(updated, /ADR;TYPE=home:PO box;Floor 2;New Street/);
  const again = appleContact(appleUrl + 'u1.vcf', '"a2"', updated);
  assert.equal(again.data.givenName, 'Grace'); assert.equal(again.data.familyName, 'Lovelace');
  assert.equal(again.data.notes, 'Hello; 😀\nworld');
  const calls = [], adapter = createProvider({ account: { provider: 'apple', addressBookUrl: appleUrl, writable: true },
    credential: { username: 'user', appSpecificPassword: 'app-specific' }, assertCurrent: current,
    fetchImpl: async (url, init) => {
      calls.push({ url, init });
      return new Response(init.method === 'GET' ? card : null, { status: init.method === 'GET' ? 200 : 204, headers: { etag: '"a1"' } });
    } });
  await adapter.update(appleUrl + 'u1.vcf', '"a1"', { notes: 'New note' });
  assert.equal(calls[1].init.method, 'PUT');
  assert.equal(calls[1].init.headers['If-Match'], '"a1"');
  assert.equal(calls[1].init.redirect, 'error');
  assert.equal(calls[1].init.headers.Authorization, 'Basic ' + Buffer.from('user:app-specific').toString('base64'));
  const credentialedUrl = new URL('https://contacts.icloud.com/');
  credentialedUrl.username = 'synthetic-user';
  credentialedUrl.password = 'synthetic-password';
  for (const bad of ['https://evil.test/card/', 'http://contacts.icloud.com/card/', 'https://p01-contacts.icloud.com/else/u.vcf',
    appleUrl + '%2e%2e/u.vcf', credentialedUrl.href]) assert.throws(() => safeAppleUrl(bad, appleUrl), /invalid/);
});
test('CardDAV discovery validates DAV response shapes, permits only iCloud redirects and selects a real collection', async () => {
  let step = 0;
  const responses = [
    '<d:current-user-principal><d:href>/123/principal/</d:href></d:current-user-principal>',
    '<c:addressbook-home-set><d:href>https://p01-contacts.icloud.com/123/</d:href></c:addressbook-home-set>',
    '<d:resourcetype><d:collection/><c:addressbook/></d:resourcetype>',
  ];
  const url = await discoverAppleCollection({ credential: { username: 'u', appSpecificPassword: 'p' }, assertCurrent: current,
    fetchImpl: async () => {
      const currentStep = step++, prop = responses[currentStep];
      return new Response(`<d:multistatus xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:carddav"><d:response><d:href>${currentStep === 2 ? appleUrl : '/'}</d:href><d:propstat><d:prop>${prop}</d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response></d:multistatus>`, { status: 207 });
    } });
  assert.equal(url, appleUrl); assert.equal(step, 3);
  await assert.rejects(discoverAppleCollection({ credential: { username: 'u', appSpecificPassword: 'p' }, assertCurrent: current,
    fetchImpl: async () => new Response(null, { status: 302, headers: { location: 'https://evil.test/' } }) }), /invalid-carddav-url/);
});
test('CardDAV decodes XML numeric references once before parsing embedded vCards', async () => {
  for (const carriageReturn of ['&#13;', '&#xD;']) {
    const encoded = `BEGIN:VCARD${carriageReturn}\nVERSION:3.0${carriageReturn}\nFN:Zo&#235; &amp; Co${carriageReturn}\nNOTE:Literal &amp;#13;${carriageReturn}\nEND:VCARD${carriageReturn}\n`;
    const apple = createProvider({ account: { provider: 'apple', addressBookUrl: appleUrl, writable: true },
      credential: { username: 'u', appSpecificPassword: 'p' }, assertCurrent: current,
      fetchImpl: async () => new Response(`<d:multistatus xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:carddav"><d:response><d:href>u.vcf</d:href><d:propstat><d:prop><d:getetag>"a1"</d:getetag><c:address-data>${encoded}</c:address-data></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response></d:multistatus>`, { status: 207 }) });
    const result = await apple.list();
    assert.equal(result.contacts.length, 1);
    assert.equal(result.contacts[0].data.displayName, 'Zo\u00eb & Co');
    assert.equal(result.contacts[0].data.notes, 'Literal &#13;');
  }
});
test('provider pagination is explicit and refuses continuation exfiltration or partial CardDAV reports', async () => {
  let calls = 0;
  const microsoft = createProvider({ account: { provider: 'microsoft', writable: true }, credential: { accessToken: 'secret' }, assertCurrent: current,
    fetchImpl: async () => { calls++; return json({ value: [graph], '@odata.nextLink': 'https://graph.microsoft.com/v1.0/me/contacts?$skip=250' }); } });
  assert.match((await microsoft.list()).continuation, /skip=250/);
  await assert.rejects(microsoft.list('https://evil.test/'), /continuation/);
  assert.equal(calls, 1);
  const apple = createProvider({ account: { provider: 'apple', addressBookUrl: appleUrl, writable: true }, credential: { username: 'u', appSpecificPassword: 'p' }, assertCurrent: current,
    fetchImpl: async () => new Response('<d:multistatus xmlns:d="DAV:"><d:response><d:href>u.vcf</d:href><d:propstat><d:status>HTTP/1.1 403 Forbidden</d:status></d:propstat></d:response></d:multistatus>', { status: 207 }) });
  await assert.rejects(apple.list(), /partial-carddav/);
});
async function planMove(h) {
  return h.run({ operation: 'transfer-plan', accountId: 'source', contactId: 's1', expectedRevision: '"s1"', destinationId: 'destination' });
}
test('move requires explicit field decisions; destination creation and TWO readbacks precede revision-checked source deletion', async () => {
  const h = harness(), plan = await planMove(h);
  await assert.rejects(h.run({ operation: 'transfer-commit', planId: plan.planId, decisions: {} }), /mapping/);
  assert.equal(h.calls.filter(call => call.endsWith(':create')).length, 0);
  const input = { operation: 'transfer-commit', planId: plan.planId, decisions: { emails: 'notes', 'extra:PHOTO': 'discard' } };
  const result = await h.run(input);
  assert.equal(result.confirmed, true);
  assert.equal(h.store.has('source'), false);
  const created = h.calls.indexOf('destination:create'), deleted = h.calls.indexOf('source:delete');
  assert.equal(h.calls.slice(created + 1, deleted).filter(call => call === 'destination:get').length, 2);
  assert.equal(h.calls[deleted + 1], 'source:verify-deleted');
  assert.match(h.store.get('destination').data.notes, /ada@example.test/);
  await h.run(input);
  assert.equal(h.calls.filter(call => call.endsWith(':create')).length, 1);
});
test('uncertain create is never retried, including after a service restart; source remains', async () => {
  const h = harness({ createError: true }), plan = await planMove(h), input = { operation: 'transfer-commit', planId: plan.planId,
    decisions: { emails: 'discard', 'extra:PHOTO': 'discard' } };
  assert.equal((await h.run(input)).status, 'uncertain');
  assert(h.store.has('source'));
  assert(!h.calls.includes('source:delete'));
  const restarted = createContactsService({ accounts: h.accounts, journal: h.journal, providerFactory: ({ account }) => h.providers[account.id] });
  assert.equal((await restarted.execute(input, { assertCurrent: current })).confirmed, false);
  assert.equal(h.calls.filter(call => call === 'destination:create').length, 1);
});
test('readback mismatch and concurrent source change leave source intact and never claim move completion', async () => {
  for (const failure of ['readback', 'conflict']) {
    const h = harness({ deleteError: failure === 'conflict' }), plan = await planMove(h);
    if (failure === 'readback') {
      h.providers.destination.get = async () => ({ contact: contact('d1', '"different"', { givenName: 'WRONG' }) });
    }
    const result = await h.run({ operation: 'transfer-commit', planId: plan.planId, decisions: { emails: 'discard', 'extra:PHOTO': 'discard' } });
    assert.equal(result.confirmed, false);
    assert.equal(result.status, failure === 'readback' ? 'uncertain' : 'destination-verified-source-retained');
    assert(h.store.has('source'));
    if (failure === 'readback') assert(!h.calls.includes('source:delete'));
  }
});
test('CRUD verifies reads, persists request receipts, requires current authority, and never exposes access tokens', async () => {
  const h = harness();
  await assert.rejects(h.service.execute({ operation: 'accounts' }), /authority/);
  const accounts = await h.run({ operation: 'accounts' });
  assert.equal(accounts.accounts.length, 2); assert(!JSON.stringify(accounts).includes('token'));
  const input = { operation: 'create', accountId: 'destination', requestId: 'create-one', data: { givenName: 'Grace' } };
  const result = await h.run(input);
  assert.equal(result.confirmed, true); assert.equal(result.contact.data.givenName, 'Grace');
  await h.run(input);
  assert.equal(h.calls.filter(call => call.endsWith(':create')).length, 1);
  await assert.rejects(h.run({ ...input, data: { givenName: 'Different' } }), /reused/);
  assert.equal((await h.run({ operation: 'receipt', requestId: 'create-one' })).status, 'complete');
  let revoked = false;
  h.providers.destination.create = async () => { revoked = true; return 'new-id'; };
  const denied = await h.service.execute({ ...input, requestId: 'revocation' }, { assertCurrent: () => { if (revoked) throw new Error('revoked'); } });
  assert.equal(denied.status, 'uncertain');
  assert(!h.calls.includes('source:delete'));
});
test('contact writes claim the PostgreSQL ledger and keep unknown mutations locked', async () => {
  const { PGlite } = require('@electric-sql/pglite');
  const { randomUUID } = require('node:crypto');
  const { createFrostEffectsStore } = require('../lib/frostEffects');
  const db = new PGlite();
  try {
    await db.exec(fs.readFileSync(path.join(__dirname, '../migrate/015_frost_effects.sql'), 'utf8'));
    await db.exec(fs.readFileSync(path.join(__dirname, '../migrate/021_frost_effect_audit.sql'), 'utf8'));
    const effects = createFrostEffectsStore(() => ({ query: (...args) => db.query(...args) }));
    const h = harness({ effects });
    const input = { operation: 'create', accountId: 'destination', requestId: randomUUID(),
      data: { givenName: 'Grace' } };
    let activeActionId = input.requestId;
    const create = h.providers.destination.create;
    h.providers.destination.create = async data => {
      assert.equal((await db.query('SELECT state FROM frost_effects WHERE action_id = $1', [activeActionId])).rows[0].state,
        'attempting', 'The effect must be persisted before provider dispatch');
      return create(data);
    };
    const completed = await h.run(input);
    assert.equal(completed.confirmed, true);
    assert.equal((await db.query("SELECT state, tool FROM frost_effects")).rows[0].state, 'succeeded');
    assert.equal((await db.query("SELECT tool FROM frost_effects")).rows[0].tool, 'contacts.mutate');

    const plan = await planMove(h);
    activeActionId = plan.planId;
    const moved = await h.run({ operation: 'transfer-commit', planId: plan.planId,
      decisions: { emails: 'discard', 'extra:PHOTO': 'discard' } });
    assert.equal(moved.confirmed, true);
    assert.deepEqual((await db.query('SELECT state, tool FROM frost_effects WHERE action_id = $1', [plan.planId])).rows,
      [{ state: 'succeeded', tool: 'contacts.mutate' }]);

    h.providers.destination.create = async () => {
      activeActionId = uncertain.requestId;
      assert.equal((await db.query('SELECT state FROM frost_effects WHERE action_id = $1', [activeActionId])).rows[0].state,
        'attempting', 'The effect must be persisted before provider dispatch');
      h.calls.push('destination:create-uncertain');
      throw new Error('synthetic response lost');
    };
    const uncertain = { ...input, requestId: randomUUID(), data: { givenName: 'Ada' } };
    assert.equal((await h.run(uncertain)).confirmed, false);
    assert.equal((await db.query('SELECT state FROM frost_effects WHERE action_id = $1', [uncertain.requestId]))
      .rows[0].state, 'unknown');
    const writes = h.calls.filter(call => call.includes(':create')).length;
    await assert.rejects(h.run({ ...uncertain, requestId: randomUUID() }), { code: 'frost-effect-unresolved' });
    assert.equal(h.calls.filter(call => call.includes(':create')).length, writes);
  } finally { await db.close(); }
});
test('real adapters run through the shared account service with verified CRUD, including reordered structured fields', async () => {
  for (const provider of ['google', 'microsoft', 'apple']) {
    let raw = null, version = 0, deleted = false; const calls = [];
    const accounts = {
      async list() { return [{ id: 'real', provider, label: provider, capabilities: ['contacts'] }]; },
      async withAccount(accountId, capability, callback) {
        assert.equal(accountId, 'real'); assert.equal(capability, 'contacts');
        return callback({ id: accountId, provider, accessToken: 'server-token',
          apple: { username: 'operator@example.test', password: 'app-specific', addressBookUrl: appleUrl } });
      },
    };
    const service = createContactsService({ accounts, journal: memoryJournal(), fetchImpl: async (url, init) => {
      calls.push({ url, init }); assert(!url.includes('server-token'));
      if (init.method === 'POST' || init.method === 'PUT' || init.method === 'PATCH') {
        version++;
        if (provider === 'apple') {
          raw = init.body;
          return new Response(null, { status: 204 });
        }
        const body = JSON.parse(init.body);
        raw = { ...(raw || {}), ...body, ...(provider === 'google' ? { resourceName: 'people/c1', etag: '"g' + version + '"',
          metadata: { sources: [{ type: 'CONTACT', id: 'c1', etag: '"gs' + version + '"' }] } }
          : { id: 'm1', '@odata.etag': 'W/"m' + version + '"' }) };
        return json(raw);
      }
      if (init.method === 'DELETE') { deleted = true; return new Response(null, { status: 204 }); }
      if (deleted) return new Response(null, { status: 404 });
      return provider === 'apple' ? new Response(raw, { headers: { etag: '"a' + version + '"' } }) : json(raw);
    } });
    const data = { givenName: 'Ada', emails: [{ label: provider === 'microsoft' ? '' : 'work', value: 'ada@example.test' }] };
    const created = await service.execute({ operation: 'create', accountId: 'real', requestId: 'real-create-' + provider, data }, { assertCurrent: current });
    assert.equal(created.confirmed, true, provider + ' create readback');
    const updated = await service.execute({ operation: 'update', accountId: 'real', contactId: created.contactId,
      expectedRevision: created.contact.revision, requestId: 'real-update-' + provider, data: { notes: 'Verified update' } }, { assertCurrent: current });
    assert.equal(updated.confirmed, true, provider + ' update readback');
    assert.equal(updated.contact.data.notes, 'Verified update');
    const update = calls.find(call => call.init.method === 'PATCH' || call.init.method === 'PUT' && call.init.headers['If-Match']);
    assert(update, provider + ' actually sent native update');
    if (provider !== 'google') {
      const result = await service.execute({ operation: 'delete', accountId: 'real', contactId: updated.contactId,
        expectedRevision: updated.contact.revision, requestId: 'real-delete-' + provider }, { assertCurrent: current });
      assert.equal(result.confirmed, true); assert.equal(result.deleted, true);
      assert.equal(calls[calls.length - 1].init.method, 'GET');
    }
  }
});
test('move authority checks include the exact destination creation and source deletion effects', async () => {
  const h = harness(), plan = await planMove(h), effects = [];
  const result = await h.service.execute({ operation: 'transfer-commit', planId: plan.planId,
    decisions: { emails: 'discard', 'extra:PHOTO': 'discard' } }, { assertCurrent: effect => effects.push(effect) });
  assert.equal(result.confirmed, true);
  assert(effects.some(effect => effect.operation === 'create' && effect.accountId === 'destination' && effect.data.givenName === 'Ada'));
  assert(effects.some(effect => effect.operation === 'delete' && effect.accountId === 'source' && effect.contactId === 's1' && effect.expectedRevision === '"s1"'));
});
function googleMoveHarness({ changeBeforeDelete = false, deleteTimeout = false, missing404 = false } = {}) {
  const calls = [], journal = memoryJournal();
  let sourceReads = 0, deleted = false, destination = null;
  const source = structuredClone(person);
  const accounts = {
    async list() { return [{ id: 'gmail', provider: 'google', label: 'Gmail', capabilities: ['contacts'] },
      { id: 'personal', provider: 'microsoft', label: 'Personal Microsoft', capabilities: ['contacts'] }]; },
    async withAccount(accountId, capability, callback) {
      assert.equal(capability, 'contacts');
      return callback({ id: accountId, provider: accountId === 'gmail' ? 'google' : 'microsoft', accessToken: 'server-only' });
    },
  };
  const service = createContactsService({ accounts, journal, fetchImpl: async (target, init) => {
    const url = new URL(target); calls.push({ url, init });
    if (url.hostname === 'people.googleapis.com') {
      if (init.method === 'DELETE') {
        assert(url.pathname.endsWith(':deleteContact'));
        assert.equal(init.headers['If-Match'], undefined);
        assert.equal(init.body, undefined);
        deleted = true;
        if (deleteTimeout) throw new Error('network timeout after provider deletion');
        return new Response(null, { status: 204 });
      }
      if (deleted) {
        assert.equal(url.searchParams.get('personFields'), 'metadata');
        return missing404 ? json(source) : new Response(null, { status: 404 });
      }
      sourceReads++;
      if (sourceReads === 3 && changeBeforeDelete) source.names[0].givenName = 'Concurrent edit with unchanged test etag';
      return json(source);
    }
    assert.equal(url.hostname, 'graph.microsoft.com');
    if (init.method === 'POST') {
      const body = JSON.parse(init.body);
      destination = { ...body, id: 'm1', '@odata.etag': 'W/"dest1"', displayName: body.displayName || 'Ada Lovelace' };
      return json(destination, 201);
    }
    return json(destination);
  } });
  return { calls, journal, service, source, deleted: () => deleted,
    run: input => service.execute(input, { assertCurrent: current }),
    async plan() {
      return service.execute({ operation: 'transfer-plan', accountId: 'gmail', contactId: 'people/c1',
        expectedRevision: '"g1"', destinationId: 'personal' }, { assertCurrent: current });
    } };
}
test('Gmail-to-personal-Microsoft MOVE refuses default deletion, then requires reviewed non-atomic consent and exact source read before documented deleteContact', async () => {
  const h = googleMoveHarness(), plan = await h.plan();
  assert.equal(plan.nonAtomicSourceDeletion, true);
  assert.match(plan.sourceDeletionWarning, /Stop all concurrent edits/);
  const input = { operation: 'transfer-commit', planId: plan.planId, decisions: {} };
  await assert.rejects(h.run(input), /non-atomic-review-required/);
  await assert.rejects(h.run({ ...input, acknowledgeNonAtomicSourceDeletion: false }), /non-atomic-review-required/);
  assert(!h.calls.some(call => call.init.method === 'POST' || call.init.method === 'DELETE'));
  const result = await h.run({ ...input, acknowledgeNonAtomicSourceDeletion: true });
  assert.equal(result.confirmed, true);
  assert.equal(result.nonAtomicSourceDeletion, true);
  assert.match(result.sourceDeletionWarning, /edit between them can be lost/);
  const deleted = h.calls.findIndex(call => call.init.method === 'DELETE');
  assert(deleted > 0);
  assert.equal(h.calls[deleted - 1].url.hostname, 'people.googleapis.com');
  assert.equal(h.calls[deleted - 1].init.method, 'GET');
  assert.equal(h.calls[h.calls.length - 1].init.method, 'GET');
  assert.equal(h.calls[h.calls.length - 1].url.searchParams.get('personFields'), 'metadata');
  assert.equal(h.calls.slice(0, deleted).filter(call => call.url.hostname === 'graph.microsoft.com' && call.init.method === 'GET').length, 2);
  const again = await h.run({ ...input, acknowledgeNonAtomicSourceDeletion: true });
  assert.equal(again.confirmed, true);
  assert.equal(h.calls.filter(call => call.init.method === 'DELETE').length, 1);
});
test('reviewed Google move stops on any exact fresh-source difference, even a planted unchanged etag', async () => {
  const h = googleMoveHarness({ changeBeforeDelete: true }), plan = await h.plan();
  const result = await h.run({ operation: 'transfer-commit', planId: plan.planId, decisions: {}, acknowledgeNonAtomicSourceDeletion: true });
  assert.equal(result.confirmed, false);
  assert.equal(result.status, 'destination-verified-source-retained');
  assert(!h.deleted());
  assert(!h.calls.some(call => call.init.method === 'DELETE'));
  assert(h.calls.some(call => call.init.method === 'POST'));
});
test('reviewed Google delete timeout or missing source404 stays uncertain without retry or claiming completion', async () => {
  for (const options of [{ deleteTimeout: true }, { missing404: true }]) {
    const h = googleMoveHarness(options), plan = await h.plan();
    const input = { operation: 'transfer-commit', planId: plan.planId, decisions: {}, acknowledgeNonAtomicSourceDeletion: true };
    const result = await h.run(input);
    assert.equal(result.confirmed, false);
    assert.equal(result.status, 'uncertain');
    assert.match(result.sourceDeletionWarning, /separate requests/);
    await h.run(input);
    assert.equal(h.calls.filter(call => call.init.method === 'POST').length, 1);
    assert.equal(h.calls.filter(call => call.init.method === 'DELETE').length, 1);
  }
});
test('personal-Microsoft-to-Gmail MOVE uses the same service, maps native fields and preserves conditional source deletion', async () => {
  const calls = []; let destination = null, deleted = false;
  const accounts = {
    async list() { return []; },
    async withAccount(accountId, capability, callback) {
      assert.equal(capability, 'contacts');
      return callback({ id: accountId, provider: accountId === 'personal' ? 'microsoft' : 'google', accessToken: 'internal-token' });
    },
  };
  const service = createContactsService({ accounts, journal: memoryJournal(), fetchImpl: async (target, init) => {
    const url = new URL(target); calls.push({ url, init });
    if (url.hostname === 'graph.microsoft.com') {
      if (init.method === 'DELETE') {
        assert.equal(init.headers['If-Match'], 'W/"one"');
        deleted = true; return new Response(null, { status: 204 });
      }
      return deleted ? new Response(null, { status: 404 }) : json(graph);
    }
    assert.equal(url.hostname, 'people.googleapis.com');
    if (init.method === 'POST') {
      destination = { ...JSON.parse(init.body), resourceName: 'people/c2', etag: '"destination"' };
      return json(destination, 201);
    }
    return json(destination);
  } });
  const plan = await service.execute({ operation: 'transfer-plan', accountId: 'personal', contactId: 'm1',
    expectedRevision: 'W/"one"', destinationId: 'gmail' }, { assertCurrent: current });
  assert.equal(plan.nonAtomicSourceDeletion, false);
  const result = await service.execute({ operation: 'transfer-commit', planId: plan.planId,
    decisions: Object.fromEntries(plan.issues.map(issue => [issue.field, 'discard'])) }, { assertCurrent: current });
  assert.equal(result.confirmed, true);
  assert.equal(result.nonAtomicSourceDeletion, false);
  assert.equal(result.sourceDeletionWarning, undefined);
  assert.equal(result.destinationContact.data.givenName, 'Ada');
  assert.equal(result.destinationContact.data.emails[0].value, 'ada@example.test');
  assert(deleted);
  const deletedIndex = calls.findIndex(call => call.init.method === 'DELETE');
  assert(calls.findIndex(call => call.init.method === 'POST') < deletedIndex);
  assert.equal(calls[calls.length - 1].url.hostname, 'graph.microsoft.com');
  assert.equal(calls[calls.length - 1].init.method, 'GET');
});
test('journal is durable, exclusive and private; replay reads its final receipt', async () => {
  const root = path.join(__dirname, '.contacts-journal-' + process.pid);
  try {
    const first = createContactsJournal(root);
    await first.create('request-one', { status: 'pending', requestId: 'request-one' });
    await assert.rejects(first.create('request-one', { status: 'new' }), error => error.code === 'EEXIST');
    await first.append('request-one', { status: 'complete' });
    assert.equal((await createContactsJournal(root).read('request-one')).status, 'complete');
    assert.equal(await first.read('absent'), null);
    await assert.rejects(first.read('../bad'), /invalid/);
    if (process.platform !== 'win32') assert.equal(fs.statSync(path.join(root, 'request-one.jsonl')).mode & 0o777, 0o600);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
test('router retains Athena authentication and demands explicit existing write authorization', async () => {
  const h = harness(), app = express(); app.use(express.json());
  app.use((req, _res, next) => { if (req.headers['x-test-auth']) req.session = { authenticated: true, createdAt: Date.now() }; next(); });
  app.use('/contacts', createContactsRouter({ service: h.service, authorize: req => req.headers['x-test-write'] === 'yes' }));
  const server = app.listen(0, '127.0.0.1'); await new Promise(resolve => server.once('listening', resolve));
  const endpoint = `http://127.0.0.1:${server.address().port}/contacts`;
  try {
    const send = headers => fetch(endpoint, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify({ operation: 'accounts' }) });
    assert.equal((await send({})).status, 401);
    assert.equal((await send({ 'x-test-auth': 'yes' })).status, 403);
    const response = await send({ 'x-test-auth': 'yes', 'x-test-write': 'yes' });
    assert.equal(response.status, 200); assert.match(response.headers.get('cache-control'), /no-store/);
    assert.equal((await response.json()).accounts.length, 2);
  } finally { await new Promise(resolve => server.close(resolve)); }
});
test('router accepts verified native owner authority without a fabricated browser session and rechecks every effect', async () => {
  const h = harness(), app = express(); let revoked = false; const effects = [];
  app.use(express.json());
  app.use((req, _res, next) => {
    if (req.headers['x-test-native-verified'] === 'yes') req.communicationActor = 'openclaw';
    next();
  });
  app.use('/contacts', createContactsRouter({
    service: h.service,
    resolveAuthority: req => req.communicationActor !== 'openclaw' ? null : {
      ownerId: 'verified-native-owner',
      assertCurrent(effect) {
        assert.equal(req.session, undefined);
        effects.push(effect);
        return !revoked && req.communicationActor === 'openclaw' && req.headers['x-test-write'] === 'yes';
      },
    },
  }));
  app.use('/noop', createContactsRouter({ service: h.service,
    resolveAuthority: () => ({ ownerId: 'not-a-permission-grant', assertCurrent() {} }) }));
  const server = app.listen(0, '127.0.0.1'); await new Promise(resolve => server.once('listening', resolve));
  const endpoint = `http://127.0.0.1:${server.address().port}/contacts`;
  const send = headers => fetch(endpoint, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify({ operation: 'accounts' }) });
  try {
    assert.equal((await send({})).status, 403);
    assert.equal((await send({ 'x-test-native-verified': 'yes' })).status, 403);
    assert.equal((await fetch(endpoint.replace('/contacts', '/noop'), { method: 'POST',
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ operation: 'accounts' }) })).status, 403);
    const headers = { 'x-test-native-verified': 'yes', 'x-test-write': 'yes' };
    assert.equal((await send(headers)).status, 200);
    assert(effects.length >= 3);
    revoked = true;
    assert.equal((await send(headers)).status, 403);
  } finally { await new Promise(resolve => server.close(resolve)); }
});
function browser() {
  const dom = fixtureDom();
  const read = file => fs.readFileSync(path.join(__dirname, '..', 'public', 'js', file), 'utf8');
  const source = (read('frost/widgetIcons.js') + '\n' + read('frost/resizeIcon.js') + '\n' + read('frost/dialogWindow.js') + '\n' + read('communication/providerIcon.js') + '\n' + read('communication/contactsQuality.js') + '\n' + read('communication/contacts.js'))
    .replace(/^import .*;\r?\n/gm, '').replace(/^export /gm, '');
  const globals = { CommunicationContactsConfig: require('../public/js/communication/contactsConfig') };
  return { ...dom, ...new Function('document', 'window', 'globalThis', source + '\nreturn {createContactsView,filterContacts};')(dom.document, dom.globals.window, globals) };
}
test('advanced search supports provider/account filters, field predicates, exclusion, phrase and stable sorting', () => {
  const { filterContacts } = browser(), rows = [
    { account: { id: 'a', label: 'Personal', provider: 'google' }, contact: contact('1', 'r', { givenName: 'Ada', company: 'Analytical Engine', notes: 'Friend' }) },
    { account: { id: 'b', label: 'iCloud', provider: 'apple' }, contact: contact('2', 'r', { givenName: 'Grace', company: 'Analytical Engine', notes: 'Work' }) },
  ];
  assert.equal(filterContacts(rows, { query: '"Analytical Engine" -Friend' }).length, 1);
  assert.equal(filterContacts(rows, { query: 'givenName:Ada' })[0].contact.id, '1');
  assert.equal(filterContacts(rows, { provider: 'apple', query: 'Engine' }).length, 1);
  assert.equal(filterContacts(rows, { accountId: 'a', query: 'Work' }).length, 0);
  assert.equal(filterContacts(rows, { sort: 'name', direction: -1 })[0].contact.id, '2');
});
test('Contacts scroll through globally sorted provider results without refetching', async () => {
  const dom = browser(), calls = [];
  const account = { id: 'g', provider: 'google', label: 'Google', capabilities: capabilities('google') };
  let contacts = Array.from({ length: 215 }, (_, index) => contact(String(index + 1), '"r"', { givenName: `Contact ${index + 1}` })).reverse();
  const view = dom.createContactsView({ document: dom.document, request: async body => {
    calls.push(body);
    if (body.operation === 'accounts') return { accounts: [account] };
    return { contacts: body.continuation ? contacts.slice(120) : contacts.slice(0, 120),
      continuation: !body.continuation && contacts.length > 120 ? 'second-page' : '' };
  } });
  dom.document.body.append(view.element); await view.start();
  const find = label => view.element.querySelectorAll('button').find(button => button.textContent === label || button.getAttribute('aria-label') === label);
  const visible = () => view.element.querySelector('tbody').children;
  assert.equal(visible().length, 50);
  assert.equal(visible()[0].children[1].textContent, 'Contact 1', 'sorting applies across provider pages before rendering');
  const pageCalls = calls.length;
  const pane = view.element.querySelector('.communication-contacts__table-scroll');
  pane.clientHeight = 200; pane.scrollHeight = 600; pane.scrollTop = 500;
  pane.getBoundingClientRect = () => ({ top: 0 });
  for (const row of visible()) row.getBoundingClientRect = () => ({ bottom: 60 });
  pane.fire('scroll');
  assert.equal(visible().length, 100);
  assert.equal(visible()[50].children[1].textContent, 'Contact 51');
  assert.equal(calls.length, pageCalls, 'local scrolling never refetches provider data');
  find('Name').fire('click');
  assert.equal(visible()[0].children[1].textContent, 'Contact 215');
  find('Name').fire('click');
  const query = view.element.querySelectorAll('input').find(input => input.type === 'search');
  query.value = '"Contact 215"'; query.fire('input');
  assert.equal(visible().length, 1);
  query.value = 'no-matching-contact'; query.fire('input');
  assert.equal(visible().length, 0);
  assert.match(view.element.textContent, /0 matching contacts/);
  query.value = ''; query.fire('input');
  contacts = contacts.slice(-3);
  find('Refresh').fire('click'); await settle();
  assert.equal(visible().length, 3);
  view.clear(); assert.equal(view.element.textContent, '');
});
test('Contacts advanced sorting supports two fields, independent directions, missing values last and synchronized headers', async () => {
  const dom = browser();
  const account = { id: 'g', provider: 'google', label: 'Google', capabilities: capabilities('google') };
  const contacts = [
    contact('1', '"r"', { givenName: 'Ada', company: 'Company 2' }),
    contact('2', '"r"', { givenName: 'Grace', company: 'Company 2' }),
    contact('3', '"r"', { givenName: 'Zed', company: 'Company 10' }),
    contact('4', '"r"', { givenName: 'Bea' }),
  ];
  const view = dom.createContactsView({ document: dom.document, request: async body =>
    body.operation === 'accounts' ? { accounts: [account] } : { contacts, continuation: '' } });
  dom.document.body.append(view.element); await view.start();
  const field = label => view.element.querySelectorAll('label').find(node => node.querySelector('span')?.textContent === label).querySelector('select');
  const change = (label, value) => { const input = field(label); input.value = value; input.fire('change'); };
  const names = () => view.element.querySelector('tbody').children.map(row => row.children[1].textContent);
  assert(view.element.querySelectorAll('summary').some(node => node.textContent === 'Advanced sorting'));
  change('Sort by', 'company');
  change('Then by', 'givenName'); change('Then direction', '-1');
  assert.deepEqual(names(), ['Grace', 'Ada', 'Zed', 'Bea']);
  change('Sort direction', '-1');
  assert.deepEqual(names(), ['Zed', 'Grace', 'Ada', 'Bea']);
  view.element.querySelectorAll('button').find(button => button.textContent === 'Company').fire('click');
  assert.equal(field('Sort by').value, 'company');
  assert.equal(field('Sort direction').value, '1');
  assert.deepEqual(names(), ['Grace', 'Ada', 'Zed', 'Bea']);
  assert.equal(view.element.querySelectorAll('th').find(cell => cell.textContent === 'Company').getAttribute('aria-sort'), 'ascending');
  view.stop();
});
test('contact cells open a fresh read-only viewer including fields outside the editor capabilities', async () => {
  const dom = browser(), calls = [];
  const account = { id: 'm', provider: 'microsoft', label: 'Personal', capabilities: capabilities('microsoft') };
  const item = contact('one', '"r"', { givenName: 'Ada', notes: 'All details', company: 'Engine' });
  const view = dom.createContactsView({ document: dom.document, request: async body => {
    calls.push(body);
    if (body.operation === 'accounts') return { accounts: [account] };
    if (body.operation === 'get') return { contact: item };
    return { contacts: [item], continuation: '' };
  } });
  dom.document.body.append(view.element); await view.start();
  dom.button(view.element, 'Open Ada: Name Ada').fire('click'); await settle();
  assert.equal(calls.filter(item => item.operation === 'get').length, 1);
  assert.match(view.element.querySelector('[role="dialog"]').textContent, /All details/);
  assert.match(view.element.querySelector('[role="dialog"]').textContent, /Engine/);
  view.stop();
});
test('bulk delete stops at an uncertain result and never attempts later selected contacts', async () => {
  const dom = browser(), calls = [], pending = [], corpusCalls = [];
  let corpusUnavailable = false;
  const account = { id: 'a', provider: 'apple', label: 'Personal', capabilities: capabilities('apple') };
  const contacts = ['Ada', 'Bea', 'Cora'].map((name, index) => contact('c' + index, '"r"', { givenName: name }));
  const view = dom.createContactsView({ document: dom.document, randomUUID: () => 'request-one',
    fetch: async (url, init) => {
      corpusCalls.push({ url, body: JSON.parse(init.body) });
      return corpusUnavailable ? json({ error: 'Corpus status unavailable' }, 503) : json({ sources: [
        { type: 'contacts', accountId: 'a', corpus: 'retained', syncEnabled: true, lastSuccess: '2026-01-01T00:00:00Z',
          coverage: 'PARTIAL', sync: [{ status: 'polling' }] },
      ] });
    }, request: async body => {
    calls.push(body);
    if (body.operation === 'accounts') return { accounts: [account] };
    if (body.operation === 'list') return { contacts, continuation: '' };
    if (body.operation === 'delete') return new Promise(resolve => pending.push(resolve));
    if (body.operation === 'receipt') return { status: 'uncertain', requestId: body.requestId };
    throw new Error('Unexpected request');
  } });
  dom.document.body.append(view.element); await view.start();
  const find = label => view.element.querySelectorAll('button').find(button => button.textContent === label || button.getAttribute('aria-label') === label);
  assert.equal(corpusCalls.length, 0, 'Contacts does not trigger corpus synchronization or status requests on load');
  assert.match(view.element.textContent, /PostgreSQL: status not checked/);
  find('Refresh PostgreSQL status').fire('click'); await settle();
  assert.deepEqual(corpusCalls, [{ url: '/api/communication/corpus', body: { operation: 'sources' } }]);
  assert.match(view.element.textContent, /PostgreSQL: retained.*Last successful batch: 2026-01-01.*Coverage: PARTIAL/);
  const all = view.element.querySelector('[aria-label="Select all matching contacts"]'); all.checked = true; all.fire('change');
  dom.button(view.element, 'Delete selected contacts').fire('click');
  assert.equal(calls.filter(call => call.operation === 'delete').length, 0);
  const confirm = find('Delete selected permanently');
  confirm.fire('click'); await settle();
  assert.match(view.element.querySelector('[role="dialog"]').textContent, /0 of 3 deletions verified.*waiting for provider verification/);
  assert.match(view.element.textContent, /this is not a background job/);
  confirm.fire('click'); await settle();
  assert.equal(calls.filter(call => call.operation === 'delete').length, 1, 'a second confirmation cannot start another batch');
  pending.shift()({ confirmed: true, status: 'complete', requestId: 'request-one', checkedAt: '2026-01-02T00:00:00Z' });
  await settle();
  assert.match(view.element.querySelector('[role="dialog"]').textContent, /1 of 3 deletions verified.*waiting for provider verification/);
  assert.match(view.element.textContent, /1 deletions verified with this provider.*2026-01-02/);
  assert.equal(view.element.querySelector('[aria-label="Select Ada from Personal"]'), null, 'verified deletes disappear while the next request is pending');
  pending.shift()({ confirmed: false, status: 'uncertain', requestId: 'request-one' }); await settle();
  assert.deepEqual(calls.filter(call => call.operation === 'delete').map(call => call.contactId), ['c0', 'c1']);
  assert.match(view.element.textContent, /not confirmed.*Remaining contacts were not attempted/);
  find('Check existing request').fire('click'); await settle();
  assert.equal(calls.filter(call => call.operation === 'delete').length, 2, 'checking a receipt never retries the delete');
  assert.equal(corpusCalls.length, 1, 'deletion never automatically starts a PostgreSQL sync');
  dom.button(view.element, 'Close contact dialog').fire('click');
  corpusUnavailable = true;
  find('Refresh PostgreSQL status').fire('click'); await settle();
  assert.match(view.element.textContent, /PostgreSQL status unavailable: Corpus status unavailable/);
  assert.doesNotMatch(view.element.textContent, /PostgreSQL: retained/);
  view.stop();
});
test('bulk move reviews every mapping before committing and stops after an unconfirmed move', async () => {
  const dom = browser(), calls = [];
  const source = { id: 'a', provider: 'apple', label: 'Personal', capabilities: capabilities('apple') };
  const destination = { id: 'b', provider: 'microsoft', label: 'Other', capabilities: capabilities('microsoft') };
  const contacts = ['Ada', 'Bea', 'Cora'].map((name, index) => contact('c' + index, '"r"', { givenName: name }));
  const view = dom.createContactsView({ document: dom.document, request: async body => {
    calls.push(body);
    if (body.operation === 'accounts') return { accounts: [source, destination] };
    if (body.operation === 'list') return { contacts: body.accountId === 'a' ? contacts : [], continuation: '' };
    if (body.operation === 'transfer-plan') return { planId: body.contactId, issues: [{ field: 'notes', reason: 'Unsupported', value: 'Example' }],
      capabilities: destination.capabilities };
    if (body.operation === 'transfer-commit') return { confirmed: body.planId === 'c0', status: 'uncertain', requestId: body.planId };
    throw new Error('Unexpected request');
  } });
  dom.document.body.append(view.element); await view.start();
  const all = view.element.querySelector('[aria-label="Select all matching contacts"]'); all.checked = true; all.fire('change');
  dom.button(view.element, 'Move selected contacts').fire('click');
  view.element.querySelectorAll('button').find(button => button.textContent === 'Review fields').fire('click'); await settle();
  const panel = view.element.querySelector('[role="dialog"]');
  const commit = panel.querySelectorAll('button').find(button => button.textContent === 'Move contact');
  const consent = panel.querySelectorAll('input').find(input => input.type === 'checkbox'); consent.checked = true;
  commit.fire('click'); await settle();
  assert.equal(calls.filter(call => call.operation === 'transfer-commit').length, 0);
  for (const choice of panel.querySelectorAll('select')) { choice.value = 'discard'; choice.fire('change'); }
  commit.fire('click'); await settle();
  assert.deepEqual(calls.filter(call => call.operation === 'transfer-commit').map(call => call.planId), ['c0', 'c1']);
  assert.match(view.element.textContent, /remaining contacts were not attempted/i);
  view.stop();
});
test('shared browser view uses injected widget transport, provider-specific editor and does not retry uncertain submissions', async () => {
  const dom = browser(), calls = [];
  const account = { id: 'g', provider: 'google', label: 'Google', capabilities: capabilities('google') };
  const request = async body => {
    calls.push(body);
    if (body.operation === 'accounts') return { accounts: [account] };
    if (body.operation === 'list') return { contacts: [contact('people/c1', '"g1"', { givenName: 'Ada' })], continuation: '' };
    if (body.operation === 'get') return { contact: contact('people/c1', '"g1"', { givenName: 'Ada' }) };
    return { status: 'uncertain', confirmed: false, requestId: body.requestId };
  };
  const view = dom.createContactsView({ document: dom.document, request, randomUUID: () => 'ui-write-one' });
  dom.document.body.append(view.element); await view.start();
  assert.equal(view.element.querySelector('[aria-label="Move…"]'), null); assert.equal(view.element.querySelector('[aria-label="Delete"]'), null);
  const buttons = () => view.element.querySelectorAll('button'), find = label => buttons().find(button => button.textContent === label || button.getAttribute('aria-label') === label);
  find('Edit').fire('click'); await settle();
  assert(find('Contact info')); assert(find('Work')); assert(find('Address')); assert(find('Other')); assert(find('Notes'));
  find('Work').fire('click');
  assert(!view.element.textContent.includes('Office'));
  find('Notes').fire('click');
  const textarea = view.element.querySelector('textarea'); textarea.value = 'Changed'; textarea.fire('input');
  find('Save').fire('click'); await settle();
  assert.equal(calls.filter(call => call.operation === 'update').length, 1);
  assert.equal(find('Save').disabled, true);
  find('Save').fire('click'); await settle();
  assert.equal(calls.filter(call => call.operation === 'update').length, 1);
  assert.match(view.element.textContent, /Do not repeat/);
  view.clear(); assert.equal(view.element.textContent, '');
});
test('browser MOVE wizard requires explicit mapping/loss and source-delete confirmation before using the shared service', async () => {
  const dom = browser(), h = harness(), calls = [];
  const view = dom.createContactsView({ document: dom.document, request: async body => { calls.push(body); return h.run(body); } });
  dom.document.body.append(view.element); await view.start();
  const find = label => view.element.querySelectorAll('button').find(button => button.textContent === label || button.getAttribute('aria-label') === label);
  find('Move…').fire('click');
  find('Review fields').fire('click'); await settle();
  const panel = view.element.querySelector('[role="dialog"]');
  assert.match(panel.textContent, /extra:PHOTO/);
  find('Move contact').fire('click'); await settle();
  assert(!calls.some(call => call.operation === 'transfer-commit'));
  const choices = panel.querySelectorAll('select');
  assert.equal(choices.length, 2);
  choices[0].value = 'notes'; choices[0].fire('change');
  choices[1].value = 'discard'; choices[1].fire('change');
  const consent = panel.querySelectorAll('input').find(input => input.type === 'checkbox');
  consent.checked = true;
  find('Move contact').fire('click'); await settle();
  assert.equal(calls.filter(call => call.operation === 'transfer-commit').length, 1);
  assert.equal(h.store.has('source'), false);
  assert.match(h.store.get('destination').data.notes, /ada@example.test/);
  view.stop();
});
test('Google browser wizard displays residual race and cannot commit without separate non-atomic acknowledgment', async () => {
  const dom = browser(), calls = [];
  const sourceAccount = { id: 'gmail', provider: 'google', label: 'Gmail', capabilities: capabilities('google') };
  const destAccount = { id: 'personal', provider: 'microsoft', label: 'Personal', capabilities: capabilities('microsoft') };
  const source = googleContact(person);
  const warning = 'Stop all concurrent edits. Google cannot condition its deletion; an intervening edit can be lost.';
  const view = dom.createContactsView({ document: dom.document, request: async input => {
    calls.push(input);
    if (input.operation === 'accounts') return { accounts: [sourceAccount, destAccount] };
    if (input.operation === 'list') return { contacts: input.accountId === 'gmail' ? [source] : [], continuation: '' };
    if (input.operation === 'transfer-plan') return { planId: 'google-reviewed', issues: [], capabilities: destAccount.capabilities,
      nonAtomicSourceDeletion: true, sourceDeletionWarning: warning };
    return { confirmed: true, status: 'complete', requestId: 'google-reviewed', nonAtomicSourceDeletion: true, sourceDeletionWarning: warning };
  } });
  dom.document.body.append(view.element); await view.start();
  const find = label => view.element.querySelectorAll('button').find(button => button.textContent === label || button.getAttribute('aria-label') === label);
  find('Move…').fire('click');
  find('Review fields').fire('click'); await settle();
  const panel = view.element.querySelector('[role="dialog"]');
  assert.match(panel.textContent, /Google source deletion is non-atomic/);
  assert.match(panel.textContent, /Stop all concurrent edits/);
  const checkboxes = panel.querySelectorAll('input').filter(input => input.type === 'checkbox');
  assert.equal(checkboxes.length, 2);
  checkboxes[1].checked = true;
  find('Move contact').fire('click'); await settle();
  assert(!calls.some(call => call.operation === 'transfer-commit'));
  checkboxes[0].checked = true;
  find('Move contact').fire('click'); await settle();
  assert.equal(calls.find(call => call.operation === 'transfer-commit').acknowledgeNonAtomicSourceDeletion, true);
  assert.match(view.element.textContent, /intervening edit can be lost/);
  view.stop();
});
test('Microsoft editor opens as a modal, saves changed fields against the fresh revision and refreshes the table', async () => {
  const dom = browser(), calls = [];
  const account = { id: 'm', provider: 'microsoft', label: 'Personal', capabilities: capabilities('microsoft') };
  let value = contact('m1', 'W/"list"', { displayName: 'Ada', emails: [{ value: 'ada@example.test', label: '' }] });
  const view = dom.createContactsView({ document: dom.document, randomUUID: () => 'editor-update', request: async body => {
    calls.push(body);
    if (body.operation === 'accounts') return { accounts: [account] };
    if (body.operation === 'list') return { contacts: [value] };
    if (body.operation === 'get') return { contact: { ...value, revision: 'W/"fresh"' } };
    if (body.operation === 'update') { value = contact('m1', 'W/"saved"', { ...value.data, ...body.data }); return { confirmed: true }; }
    throw new Error('unexpected operation');
  } });
  dom.document.body.append(view.element); await view.start();
  dom.button(view.element, 'Edit').fire('click'); await settle();
  assert.equal(view.element.querySelector('dialog').open, true);
  const input = view.element.querySelector('[role="dialog"]').querySelector('input');
  assert.equal(input.value, 'Ada'); assert.equal(input.disabled, false);
  input.value = 'Ada updated'; input.fire('input');
  dom.button(view.element, 'Save').fire('click'); await settle();
  const write = calls.find(item => item.operation === 'update');
  assert.deepEqual(write.data, { displayName: 'Ada updated' });
  assert.equal(write.expectedRevision, 'W/"fresh"');
  assert.equal(view.element.querySelector('dialog'), null);
  assert.match(view.element.querySelector('tbody').textContent, /Ada updated/);
  assert.equal(calls.filter(item => item.operation === 'update').length, 1);
  view.clear();
});
test('Contacts columns resize, hide, reorder and save as an account default; failed saves retain the draft', async () => {
  const dom = browser(), configs = [];
  const account = { id: 'm', provider: 'microsoft', label: 'Personal', capabilities: capabilities('microsoft') };
  let allowSave = false;
  const view = dom.createContactsView({ document: dom.document, randomUUID: () => '00000000-0000-4000-8000-000000000001', onConfig: async config => {
    configs.push(structuredClone(config)); return allowSave;
  }, request: async body => body.operation === 'accounts' ? { accounts: [account] } : { contacts: [contact('m', 'r', { displayName: 'Ada' })] } });
  dom.document.body.append(view.element); await view.start();
  const resize = view.element.querySelector('[aria-label="Resize Name"]');
  resize.fire('keydown', { key: 'ArrowRight' });
  assert.equal(resize.getAttribute('aria-valuenow'), '176');
  dom.button(view.element, 'Columns and layouts').fire('click');
  const panel = view.element.querySelector('[role="dialog"]'), rows = panel.querySelectorAll('.communication-contacts__column-choice');
  const email = rows.find(row => row.textContent.includes('Email'));
  email.querySelector('input').checked = false; email.querySelector('input').fire('change');
  dom.button(panel, 'Move Phone earlier').fire('click');
  panel.querySelector('.communication-contacts__column-choice').querySelectorAll('input')[1].value = '240';
  panel.querySelector('.communication-contacts__column-choice').querySelectorAll('input')[1].fire('input');
  panel.querySelectorAll('button').find(item => item.textContent === 'Save as default').fire('click'); await settle();
  assert.equal(view.element.querySelector('[role="dialog"]'), panel);
  assert.match(panel.textContent, /not saved/);
  allowSave = true;
  panel.querySelectorAll('button').find(item => item.textContent === 'Save as default').fire('click'); await settle();
  assert.equal(view.element.querySelector('dialog'), null);
  assert.deepEqual(configs.at(-1).columns.slice(0, 2), [{ key: 'phones', width: 240 }, { key: 'name', width: 176 }]);
  assert(!configs.at(-1).columns.some(item => item.key === 'emails'));
  const next = dom.createContactsView({ document: dom.document, request: async body => body.operation === 'accounts' ? { accounts: [account] } : { contacts: [] } });
  next.configure(configs.at(-1)); await next.start();
  assert.equal(next.element.querySelectorAll('th')[1].textContent, 'Phone');
  dom.button(view.element, 'Columns and layouts').fire('click');
  let layoutPanel = view.element.querySelector('[role="dialog"]');
  layoutPanel.querySelectorAll('label').find(item => item.textContent === 'Layout name').querySelector('input').value = 'Compact';
  dom.button(layoutPanel, 'Save named layout').fire('click'); await settle();
  assert.equal(configs.at(-1).savedLayouts[0].name, 'Compact');
  dom.button(view.element, 'Columns and layouts').fire('click');
  layoutPanel = view.element.querySelector('[role="dialog"]');
  layoutPanel.querySelectorAll('select').find(item => item.parent.textContent.startsWith('Saved layouts')).value = configs.at(-1).savedLayouts[0].id;
  layoutPanel.querySelectorAll('button').find(item => item.textContent === 'Use selected layout by default').fire('click'); await settle();
  assert.equal(configs.at(-1).defaultLayoutId, configs.at(-1).savedLayouts[0].id);
  next.configure(configs.at(-1));
  assert.equal(next.element.querySelectorAll('th')[1].textContent, 'Phone');
  view.clear(); next.clear();
});
