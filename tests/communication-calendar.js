'use strict';

const assert = require('node:assert/strict');
const express = require('express');
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { PGlite } = require('@electric-sql/pglite');
const { createFrostEffectsStore } = require('../lib/frostEffects');
const { createCommunicationBridge } = require('../lib/communicationBridge');
const { createCommunicationCalendarService, createCommunicationCalendarRouter, validateEvent } = require('../lib/communicationCalendar');
let passed = 0;
const check = async (name, run) => { await run(); console.log('  passed: ' + name); passed++; };
const change = { summary: 'Personal appointment', description: 'Reviewed notes', location: 'Home',
  start: { dateTime: '2026-07-01T10:00:00Z' }, end: { dateTime: '2026-07-01T11:00:00Z' } };
const googleEvent = (overrides = {}) => ({ id: 'event-1', status: 'confirmed', etag: '"revision-1"',
  organizer: { email: 'owner@example.invalid', self: true }, attendees: [], ...change, ...overrides });
const graphEvent = (overrides = {}) => ({ id: 'event-1', '@odata.etag': 'W/"revision-1"',
  changeKey: 'fixture-change', type: 'singleInstance', recurrence: null, seriesMasterId: null,
  isOrganizer: true, hideAttendees: false, isOnlineMeeting: false, hasAttachments: false,
  locations: [], organizer: { emailAddress: { address: 'owner@example.invalid' } }, attendees: [],
  subject: change.summary, body: { contentType: 'text', content: change.description },
  location: { displayName: change.location }, isAllDay: false, isCancelled: false,
  start: { dateTime: '2026-07-01T10:00:00', timeZone: 'UTC' },
  end: { dateTime: '2026-07-01T11:00:00', timeZone: 'UTC' }, ...overrides });
const reply = (value, status = 200) => new Response(status === 204 ? null : JSON.stringify(value), {
  status, headers: { 'Content-Type': 'application/json' },
});
function fixture(provider, respond) {
  const requests = [];
  const accounts = { list: async () => [{ id: 'personal', provider, capabilities: ['calendar'] }],
    withAccount: async (id, capability, callback) => {
      assert.equal(id, 'personal'); assert.equal(capability, 'calendar');
      return callback({ id, provider, accessToken: 'synthetic-access' });
    } };
  const service = createCommunicationCalendarService({ accounts, fetchImpl: async (url, init) => {
    requests.push({ url: new URL(url), ...init });
    return respond(new URL(url), init, requests.length);
  } });
  return { requests, execute: input => service.execute({ accountId: 'personal', calendarId: 'primary', ...input }),
    reviewEvent: input => service.reviewEvent({ accountId: 'personal', calendarId: 'primary', ...input }),
    microsoftWritePlan: input => service.microsoftWritePlan({ calendarId: 'primary', ...input }) };
}

async function main() {
  await check('Google owner review preserves all provider attendees and the recurrence master or fails closed', async () => {
    const organizer = { email: 'owner@example.invalid' };
    const attendees = Array.from({ length: 101 }, (_, index) => ({ email: `person${index}@example.invalid`, responseStatus: 'accepted' }));
    const occurrence = googleEvent({ organizer, attendees, recurringEventId: 'series-1',
      originalStartTime: { dateTime: '2026-07-01T10:00:00Z' } });
    const master = googleEvent({ id: 'series-1', organizer, attendees, recurrence: ['RRULE:FREQ=WEEKLY;COUNT=4'] });
    const f = fixture('google', url => reply(url.pathname.endsWith('/series-1') ? master : occurrence));
    const reviewed = await f.reviewEvent({ operation: 'event', eventId: 'event-1' });
    assert.equal(reviewed.reviewSource.mutationScope, 'occurrence');
    assert.deepEqual(reviewed.reviewSource.event.attendees, attendees);
    assert.deepEqual(reviewed.reviewSource.series.recurrence, master.recurrence);
    assert.equal(reviewed.event.participants.length, 101, 'ordinary projection remains bounded');
    assert.equal(f.requests.length, 2);
    assert.ok(f.requests.every(request => request.method === 'GET' && !request.url.searchParams.has('maxAttendees')));

    for (const invalid of [
      googleEvent({ organizer, attendeesOmitted: true }),
      googleEvent({ organizer, attendees: [{ displayName: 'No identity' }] }),
      googleEvent({ organizer: undefined, attendees: [] }),
      googleEvent({ organizer, recurrence: ['RRULE:FREQ=DAILY'] }),
      googleEvent({ organizer, recurringEventId: 'series-1' }),
      googleEvent({ organizer, recurringEventId: 'series-1', originalStartTime: { date: '2026-02-31' } }),
    ]) {
      const bad = fixture('google', () => reply(invalid));
      await assert.rejects(bad.reviewEvent({ operation: 'event', eventId: 'event-1' }));
      assert.ok(bad.requests.every(request => request.method === 'GET'));
    }
    const missingMaster = fixture('google', url => reply(url.pathname.endsWith('/series-1')
      ? googleEvent({ id: 'series-1', organizer }) : occurrence));
    await assert.rejects(missingMaster.reviewEvent({ operation: 'event', eventId: 'event-1' }), /recurrence/);
    const omittedMasterAttendees = fixture('google', url => reply(url.pathname.endsWith('/series-1')
      ? { ...master, attendeesOmitted: true } : occurrence));
    await assert.rejects(omittedMasterAttendees.reviewEvent({ operation: 'event', eventId: 'event-1' }), /participants/);
    const apple = fixture('apple', () => { throw new Error('unsupported review must not fetch'); });
    await assert.rejects(apple.reviewEvent({ operation: 'event', eventId: 'event-1' }), /review source/);
    assert.equal(apple.requests.length, 0);
  });
  await check('Microsoft review preserves qualified event details and rejects uncertain recipients and recurrence', async () => {
    const participants = Array.from({ length: 101 }, (_, index) => ({
      emailAddress: { address: `person${index}@example.invalid`, name: `Person ${index}` }, type: 'required',
    }));
    const qualified = graphEvent({ changeKey: 'fixture-change', type: 'singleInstance', recurrence: null,
      seriesMasterId: null, isOrganizer: true, hideAttendees: false, isOnlineMeeting: false,
      hasAttachments: false, locations: [], organizer: { emailAddress: { address: 'owner@example.invalid' } },
      attendees: participants });
    const graph = fixture('microsoft', () => reply(qualified));
    const reviewed = await graph.reviewEvent({ operation: 'event', eventId: 'event-1' });
    assert.equal(reviewed.reviewSource.format, 'microsoft-event-v1');
    assert.deepEqual(reviewed.reviewSource.event.attendees, participants);
    assert.equal(reviewed.event.participants.length, 101);
    assert.equal(graph.requests.length, 1);
    assert.equal(graph.requests[0].method, 'GET');
    for (const change of [
      { type: 'seriesMaster' }, { type: 'occurrence' }, { type: undefined }, { seriesMasterId: undefined },
      { recurrence: { pattern: {} } }, { hideAttendees: true }, { isOrganizer: false },
      { isOnlineMeeting: true }, { hasAttachments: true }, { locations: undefined },
      { attendees: undefined }, { attendees: [{ emailAddress: {} }] },
      { attendees: Array.from({ length: 501 }, () => participants[0]) }, { changeKey: undefined },
    ]) {
      const bad = fixture('microsoft', () => reply({ ...qualified, ...change }));
      await assert.rejects(bad.reviewEvent({ operation: 'event', eventId: 'event-1' }));
      assert.ok(bad.requests.every(request => request.method === 'GET'));
    }
    for (const operation of ['create', 'update']) {
      const f = fixture('microsoft', () => reply(graphEvent()));
      const args = { operation, event: change, ...(operation === 'update'
        ? { eventId: 'event-1', revision: 'W/"revision-1"' } : {}) };
      const plan = f.microsoftWritePlan(args);
      assert.deepEqual(plan.effects, { mayNotifyAttendees: operation === 'update',
        replacesBody: operation === 'update', replacesLocations: operation === 'update' });
      await f.execute({ ...args, confirmed: true });
      const write = f.requests.find(request => request.method !== 'GET');
      assert.equal(write.method, plan.method);
      assert.equal(write.url.pathname, plan.path);
      assert.equal(write.url.origin, plan.origin);
      assert.equal(write.headers['If-Match'], plan.headers['If-Match']);
      assert.deepEqual(JSON.parse(write.body), plan.body);
    }
  });
  await check('native Calendar bridge admits reads but blocks writes without owner-session provenance', async () => {
    const crypto = require('node:crypto');
    const token = 'A'.repeat(43);
    const bridge = createCommunicationBridge({ repository: { get: async () => ({
      tokenHash: crypto.createHash('sha256').update(token).digest('hex'),
    }) } });
    const executions = [];
    const router = createCommunicationCalendarRouter({ service: {
      execute: async input => { executions.push(input.operation); return { ok: true }; },
    } });
    const app = express(); app.use(express.json());
    app.use('/native', bridge.authorize, router);
    app.use('/direct', router);
    const server = await new Promise(resolve => {
      const listening = app.listen(0, '127.0.0.1', () => resolve(listening));
    });
    try {
      const origin = `http://127.0.0.1:${server.address().port}`;
      const post = (route, body, bearer = token) => fetch(origin + route, {
        method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + bearer },
        body: JSON.stringify(body),
      });
      assert.equal((await post('/native', { operation: 'event' }, 'B'.repeat(43))).status, 401);
      for (const operation of ['calendars', 'events', 'event']) {
        assert.equal((await post('/native', { operation })).status, 200);
      }
      for (const operation of ['create', 'update', 'delete', 'future-write']) {
        const response = await post('/native', { operation, confirmed: true, actionId: randomUUID() });
        assert.equal(response.status, 403);
        assert.equal((await response.json()).code, 'calendar-owner-approval-unavailable');
      }
      assert.deepEqual(executions, ['calendars', 'events', 'event']);
      assert.equal((await post('/direct', { operation: 'create', confirmed: true })).status, 200);
      assert.equal(executions.at(-1), 'create');
    } finally { await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve())); }
  });
  await check('Calendar validation rejects impossible dates, mixed types and backwards intervals before provider access', async () => {
    for (const event of [{ ...change, summary: '' }, { ...change, start: { date: '2026-02-31' }, end: { date: '2026-03-05' } },
      { ...change, start: { dateTime: '2026-02-31T10:00:00Z' } },
      { ...change, start: { dateTime: '2026-07-01T24:00:00Z' }, end: { dateTime: '2026-07-03T00:00:00Z' } },
      { ...change, end: change.start }, { ...change, end: { date: '2026-07-02' } },
      { ...change, attendees: [] }]) assert.throws(() => validateEvent(event));
    validateEvent({ ...change, start: { date: '2028-02-29' }, end: { date: '2028-03-01' } });
    const f = fixture('google', () => { throw new Error('unexpected provider call'); });
    await assert.rejects(f.execute({ operation: 'create', event: change }), /confirm/);
    await assert.rejects(f.execute({ operation: 'events', start: '2026-01-01', end: '2026-12-01' }), /93/);
    assert.equal(f.requests.length, 0);
  });
  await check('calendar discovery follows real pages and scopes identical calendar IDs to each connected account', async () => {
    const f = fixture('google', (_url, _init, number) => reply({ items: [{
      id: number === 1 ? 'primary' : 'secondary', summary: 'Personal', accessRole: 'owner',
    }], ...(number === 1 ? { nextPageToken: 'next-page' } : {}) }));
    const result = await f.execute({ operation: 'calendars' });
    assert.equal(result.calendars.length, 2);
    assert.equal(result.calendars[0].accountId, 'personal');
    assert.equal(result.calendars[0].canEdit, true);
    assert.equal(f.requests[1].url.pathname, '/calendar/v3/users/me/calendarList');
    assert.equal(f.requests[1].url.searchParams.get('pageToken'), 'next-page');
    assert.equal(result.complete, true);
  });
  await check('foreign continuations and exhausted pages fail rather than returning success-shaped partial results', async () => {
    const foreign = fixture('microsoft', () => reply({ value: [], '@odata.nextLink': 'https://elsewhere.invalid/v1.0/me/calendars' }));
    await assert.rejects(foreign.execute({ operation: 'calendars' }), /continuation/);
    assert.equal(foreign.requests.length, 1);
    const endless = fixture('google', (_url, _init, number) => reply({ items: [], nextPageToken: String(number) }));
    await assert.rejects(endless.execute({ operation: 'calendars' }), /bounded/);
    assert.equal(endless.requests.length, 10);
  });
  await check('Google creation and revision-conditional update verify every intended field through a separate read', async () => {
    for (const operation of ['create', 'update']) {
      const f = fixture('google', () => reply(googleEvent()));
      const result = await f.execute({ operation, confirmed: true, event: change,
        ...(operation === 'update' ? { eventId: 'event-1', revision: '"revision-1"' } : {}) });
      assert.equal(result.verified, true);
      assert.equal(result.event.canEdit, true);
      const write = f.requests.find(request => request.method !== 'GET');
      assert.equal(write.method, operation === 'create' ? 'POST' : 'PATCH');
      assert.deepEqual(JSON.parse(write.body), change);
      assert.equal(write.headers['If-Match'], operation === 'update' ? '"revision-1"' : undefined);
      assert.equal(f.requests.at(-1).method, 'GET');
    }
  });
  await check('Microsoft create and update omit an empty location and verify only supplied fields', async () => {
    for (const operation of ['create', 'update']) {
      for (const location of [undefined, '', '  ']) {
        const event = { ...change, location };
        const f = fixture('microsoft', () => reply(graphEvent({
          location: { displayName: operation === 'create' ? '' : 'Existing location' },
        })));
        const input = { operation, confirmed: true, event,
          ...(operation === 'update' ? { eventId: 'event-1', revision: 'W/"revision-1"' } : {}) };
        const plan = f.microsoftWritePlan(input);
        assert.equal(Object.hasOwn(plan.body, 'location'), false);
        assert.equal(plan.effects.replacesLocations, false);
        const result = await f.execute(input);
        assert.equal(result.verified, true);
        assert.equal(Object.hasOwn(JSON.parse(f.requests.find(request => request.method !== 'GET').body), 'location'), false);
      }
    }
    const f = fixture('microsoft', () => { throw new Error('unexpected provider call'); });
    for (const location of [false, 0, {}]) assert.throws(() => f.microsoftWritePlan({ operation: 'create', event: { ...change, location } }));
  });
  await check('direct edits and deletes require complete attendee-free owner evidence', async () => {
    const cases = [
      ['microsoft', graphEvent, [
        { attendees: undefined }, { attendees: [{ emailAddress: { address: 'guest@example.invalid' } }] },
        { hideAttendees: true }, { isOrganizer: false }, { isOrganizer: undefined },
        { type: 'occurrence' }, { changeKey: undefined },
      ], 'W/"revision-1"'],
      ['google', googleEvent, [
        { attendees: undefined }, { attendees: [{ email: 'guest@example.invalid' }] },
        { attendeesOmitted: true }, { organizer: { email: 'owner@example.invalid' } },
        { recurringEventId: 'series-one' },
      ], '"revision-1"'],
    ];
    for (const [provider, makeEvent, invalids, revision] of cases) {
      for (const operation of ['update', 'delete']) for (const invalid of invalids) {
        const f = fixture(provider, () => reply(makeEvent(invalid)));
        const result = await f.execute({ operation: 'event', eventId: 'event-1' });
        assert.equal(result.event.oneStepEligible, false);
        await assert.rejects(f.execute({ operation, eventId: 'event-1', revision, confirmed: true,
          ...(operation === 'update' ? { event: change } : {}) }), /attendee-free owner event/);
        assert.ok(f.requests.every(request => request.method === 'GET'));
      }
      const f = fixture(provider, () => reply(makeEvent()));
      assert.equal((await f.execute({ operation: 'event', eventId: 'event-1' })).event.oneStepEligible, true);
      let raw = makeEvent();
      const changed = fixture(provider, () => reply(raw));
      assert.equal((await changed.execute({ operation: 'event', eventId: 'event-1' })).event.oneStepEligible, true);
      raw = makeEvent({ attendees: provider === 'google' ? [{ email: 'guest@example.invalid' }]
        : [{ emailAddress: { address: 'guest@example.invalid' } }] });
      await assert.rejects(changed.execute({ operation: 'update', eventId: 'event-1', revision,
        confirmed: true, event: change }), /attendee-free owner event/);
      assert.ok(changed.requests.every(request => request.method === 'GET'));
    }
    let appleCalls = 0;
    const accounts = { list: async () => [{ id: 'personal', provider: 'apple', capabilities: ['calendar'] }],
      withAccount: async (_id, _capability, callback) => callback({ provider: 'apple' }) };
    const apple = createCommunicationCalendarService({ accounts, apple: async () => { appleCalls++; } });
    for (const operation of ['update', 'delete']) {
      await assert.rejects(apple.execute({ accountId: 'personal', calendarId: 'primary', eventId: 'event-1',
        revision: '"revision-1"', operation, confirmed: true, ...(operation === 'update' ? { event: change } : {}) }),
      /attendee-free owner event/);
    }
    assert.equal(appleCalls, 0);
  });
  await check('description mismatch and uncertain provider acceptance never claim a confirmed change or retry it', async () => {
    const mismatch = fixture('google', (_url, _init, number) => reply(googleEvent(number > 1 ? { description: 'Different notes' } : {})));
    await assert.rejects(mismatch.execute({ operation: 'create', confirmed: true, event: change }), /readback/);
    assert.equal(mismatch.requests.filter(request => request.method === 'POST').length, 1);
    const uncertain = fixture('google', () => { throw new Error('connection lost after dispatch'); });
    await assert.rejects(uncertain.execute({ operation: 'create', confirmed: true, event: change }), /connection lost/);
    assert.equal(uncertain.requests.length, 1);
  });
  await check('throttled Calendar readback preserves an accepted-write warning and the provider retry delay', async () => {
    const f = fixture('microsoft', (_url, _init, number) => number === 1 ? reply(graphEvent())
      : new Response(null, { status: 429, headers: { 'Retry-After': '120' } }));
    await assert.rejects(f.execute({ operation: 'create', confirmed: true, event: change }),
      failure => failure.status === 502 && failure.retryAfter === 120 && /change was sent.*readback failed/.test(failure.message));
    assert.equal(f.requests.filter(request => request.method === 'POST').length, 1);
    await assert.rejects(f.execute({ operation: 'calendars' }), { status: 429 });
    assert.equal(f.requests.length, 2);
  });
  await check('Graph changes retain UTC instants and require real conditional revisions, not a local content digest', async () => {
    const f = fixture('microsoft', () => reply(graphEvent()));
    const result = await f.execute({ operation: 'update', eventId: 'event-1', revision: 'W/"revision-1"',
      confirmed: true, event: change });
    assert.equal(result.verified, true);
    const write = f.requests.find(request => request.method === 'PATCH');
    assert.equal(write.headers['If-Match'], 'W/"revision-1"');
    assert.deepEqual(JSON.parse(write.body).start, { dateTime: '2026-07-01T10:00:00.000', timeZone: 'UTC' });
    const missing = fixture('microsoft', () => reply(graphEvent({ '@odata.etag': undefined })));
    const current = await missing.execute({ operation: 'event', eventId: 'event-1' });
    assert.equal(current.event.canEdit, false, 'a content digest cannot advertise conditional-write support');
    await assert.rejects(missing.execute({ operation: 'delete', eventId: 'event-1', revision: current.event.revision,
      confirmed: true }), /conditional event revision/);
    assert.equal(missing.requests.every(request => request.method === 'GET'), true);
  });
  await check('changed revisions and provider precondition failures cannot delete or overwrite a concurrent event', async () => {
    const changed = fixture('google', () => reply(googleEvent()));
    await assert.rejects(changed.execute({ operation: 'delete', eventId: 'event-1', revision: '"obsolete"', confirmed: true }), /changed/);
    assert.equal(changed.requests.length, 1);
    const conflict = fixture('google', (_url, init) => reply(googleEvent(), init.method === 'PATCH' ? 412 : 200));
    await assert.rejects(conflict.execute({ operation: 'update', eventId: 'event-1', revision: '"revision-1"',
      confirmed: true, event: change }), /changed at the provider/);
    assert.equal(conflict.requests.length, 2);
  });
  await check('deletion requires independent missing/tombstone readback and never retries a mismatched deletion', async () => {
    for (const survives of [false, true]) {
      const f = fixture('google', (_url, init, number) => init.method === 'DELETE' ? reply(null, 204)
        : reply(googleEvent(), number === 3 && !survives ? 404 : 200));
      const operation = f.execute({ operation: 'delete', eventId: 'event-1', revision: '"revision-1"', confirmed: true });
      if (survives) await assert.rejects(operation, /readback/);
      else assert.equal((await operation).verified, true);
      assert.equal(f.requests.filter(request => request.method === 'DELETE').length, 1);
      assert.equal(f.requests.at(-1).method, 'GET');
    }
  });
  await check('Apple writes persist before dispatch and an unknown outcome cannot be replayed', async () => {
    const db = new PGlite();
    try {
      await db.exec(fs.readFileSync(path.join(__dirname, '../migrate/015_frost_effects.sql'), 'utf8'));
      const effects = createFrostEffectsStore(() => ({ query: (...args) => db.query(...args) }));
      const accounts = { list: async () => [{ id: 'personal', provider: 'apple', capabilities: ['calendar'] }],
        withAccount: async (_id, _capability, run) => run({ id: 'personal', provider: 'apple' }) };
      let writes = 0;
      const service = createCommunicationCalendarService({ accounts, effects, apple: async (_account, input) => {
        const rows = await db.query("SELECT state FROM frost_effects WHERE state = 'attempting'");
        assert.equal(rows.rows.length, 1);
        assert.equal(Object.hasOwn(input, 'actionId'), false);
        writes++;
        if (input.event.summary === change.summary) throw new Error('receipt lost');
        return { verified: true, event: { id: 'fixture-event' } };
      } });
      const input = { accountId: 'personal', calendarId: 'primary', operation: 'create', confirmed: true, event: change, actionId: randomUUID() };
      await assert.rejects(service.execute(input), /receipt lost/);
      assert.equal((await db.query('SELECT state FROM frost_effects')).rows[0].state, 'unknown');
      await assert.rejects(service.execute(input), { code: 'frost-effect-unknown' });
      await assert.rejects(service.execute({ ...input, actionId: randomUUID() }), { code: 'frost-effect-unresolved' });
      const result = await service.execute({ ...input, actionId: randomUUID(), event: { ...change, summary: 'Different appointment' } });
      assert.equal(result.verified, true);
      assert.equal(writes, 2);
      assert.equal((await db.query("SELECT count(*)::int AS count FROM frost_effects WHERE state = 'succeeded'")).rows[0].count, 1);
    } finally { await db.close(); }
  });
  await check('unconfirmed Google readback becomes unknown and blocks a second write', async () => {
    const db = new PGlite();
    try {
      await db.exec(fs.readFileSync(path.join(__dirname, '../migrate/015_frost_effects.sql'), 'utf8'));
      const effects = createFrostEffectsStore(() => ({ query: (...args) => db.query(...args) }));
      const accounts = { list: async () => [{ id: 'personal', provider: 'google', capabilities: ['calendar'] }],
        withAccount: async (_id, _capability, run) => run({ id: 'personal', provider: 'google', accessToken: 'fixture' }) };
      let writes = 0;
      const service = createCommunicationCalendarService({ accounts, effects, fetchImpl: async (_url, init) => {
        if (init.method === 'POST') { writes++; return reply(googleEvent()); }
        throw new Error('readback unavailable');
      } });
      const input = { accountId: 'personal', calendarId: 'primary', operation: 'create', confirmed: true, event: change, actionId: randomUUID() };
      await assert.rejects(service.execute(input), /readback failed/);
      const row = (await db.query('SELECT state, external_ref FROM frost_effects')).rows[0];
      assert.equal(row.state, 'unknown'); assert.equal(row.external_ref, 'event-1');
      await assert.rejects(service.execute(input), { code: 'frost-effect-unknown' });
      await assert.rejects(service.execute({ ...input, actionId: randomUUID() }), { code: 'frost-effect-unresolved' });
      assert.equal(writes, 1);
    } finally { await db.close(); }
  });
  await check('distinct identical confirmed calendar actions retain separate identities', async () => {
    const db = new PGlite();
    try {
      await db.exec(fs.readFileSync(path.join(__dirname, '../migrate/015_frost_effects.sql'), 'utf8'));
      const effects = createFrostEffectsStore(() => ({ query: (...args) => db.query(...args) }));
      const accounts = { list: async () => [{ id: 'personal', provider: 'apple', capabilities: ['calendar'] }],
        withAccount: async (_id, _capability, run) => run({ id: 'personal', provider: 'apple' }) };
      let writes = 0;
      const service = createCommunicationCalendarService({ accounts, effects,
        apple: async () => ({ verified: true, event: { id: String(++writes) } }) });
      const input = { accountId: 'personal', calendarId: 'primary', operation: 'create', confirmed: true, event: change, actionId: randomUUID() };
      await assert.rejects(service.execute({ ...input, actionId: undefined }), /action ID/);
      assert.equal(writes, 0);
      await service.execute(input);
      await assert.rejects(service.execute(input), { code: 'frost-effect-already-attempted' });
      await service.execute({ ...input, actionId: randomUUID() });
      assert.equal(writes, 2);
      assert.equal((await db.query("SELECT count(*)::int AS count FROM frost_effects WHERE state = 'succeeded'")).rows[0].count, 2);
    } finally { await db.close(); }
  });
  console.log(`\n${passed} Communication Calendar checks passed.`);
}
main().catch(error => { console.error(error); process.exitCode = 1; });
