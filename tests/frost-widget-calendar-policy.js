'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { PGlite } = require('@electric-sql/pglite');
const { ownerTestCalendarEligible } = require('../lib/frostWidgetCalendarApproval');
const { createFrostWidgetReceipts } = require('../lib/frostWidgetReceipts');
const { createFrostEffectsStore } = require('../lib/frostEffects');

async function main() {
  const target = { accountId: 'account', calendarId: 'calendar', name: 'Haverkort - Family Calendar' };
  const calendar = { id: target.calendarId, name: target.name };
  const input = { accountId: target.accountId, calendarId: target.calendarId, operation: 'create',
    event: { summary: 'FROST TEST - delete me' } };
  const writePlan = (operation, action) => ({ origin: 'https://graph.microsoft.com',
    method: operation === 'create' ? 'POST' : 'PATCH',
    path: `/v1.0/me/calendars/${encodeURIComponent(action.calendarId)}/events`
      + (operation === 'update' ? `/${encodeURIComponent(action.eventId)}` : ''),
    headers: operation === 'update' ? { 'If-Match': action.revision } : {},
    body: { subject: action.event.summary, body: {}, location: {}, isAllDay: false, start: {}, end: {} } });
  const create = { format: 'microsoft-create-v1', mutationScope: 'event', write: writePlan('create', input) };
  assert.equal(ownerTestCalendarEligible(input, 'microsoft', calendar, create, target), true);
  for (const [candidate, provider, displayed, source, configured] of [
    [input, 'microsoft', calendar, create, null],
    [input, 'google', calendar, create, target],
    [{ ...input, accountId: 'other' }, 'microsoft', calendar, create, target],
    [{ ...input, calendarId: 'other' }, 'microsoft', calendar, create, target],
    [input, 'microsoft', { ...calendar, name: 'Other' }, create, target],
    [input, 'microsoft', calendar, create, { ...target, name: 'Other' }],
    [{ ...input, operation: 'delete' }, 'microsoft', calendar, create, target],
    [{ ...input, event: { summary: 'Other' } }, 'microsoft', calendar, create, target],
    [input, 'microsoft', calendar, { format: 'other' }, target],
    [{ ...input, event: { ...input.event, attendees: [] } }, 'microsoft', calendar, create, target],
    [{ ...input, event: { ...input.event, recurrence: null } }, 'microsoft', calendar, create, target],
    [input, 'microsoft', calendar, { ...create, write: { ...create.write,
      body: { ...create.write.body, recurrence: null } } }, target],
  ]) assert.equal(ownerTestCalendarEligible(candidate, provider, displayed, source, configured), false);
  const update = { ...input, operation: 'update', eventId: 'event', revision: '"one"' };
  const raw = { id: 'event', subject: input.event.summary, type: 'singleInstance', recurrence: null,
    etag: '"one"', seriesMasterId: null, isOrganizer: true, hideAttendees: false,
    isOnlineMeeting: false, hasAttachments: false, locations: [],
    organizer: { emailAddress: { address: 'owner@example.invalid' } }, attendees: [] };
  const source = { format: 'microsoft-event-v1', mutationScope: 'event', event: raw,
    write: writePlan('update', update) };
  assert.equal(ownerTestCalendarEligible(update, 'microsoft', calendar, source, target), true);
  for (const changed of [
    { id: 'other' }, { subject: 'Other' }, { etag: '"other"' }, { type: 'occurrence' }, { recurrence: {} },
    { recurrence: undefined }, { seriesMasterId: 'series' }, { hideAttendees: true },
    { isOrganizer: false }, { isOnlineMeeting: true }, { hasAttachments: true }, { locations: null },
    { organizer: null }, { attendees: [{}] }, { attendees: undefined },
  ]) {
    assert.equal(ownerTestCalendarEligible(update, 'microsoft', calendar,
      { ...source, event: { ...raw, ...changed } }, target), false);
  }

  const db = new PGlite();
  try {
    for (const file of ['015_frost_effects.sql', '020_frost_widget_receipts.sql', '021_frost_effect_audit.sql']) {
      await db.exec(fs.readFileSync(path.join(__dirname, '..', 'migrate', file), 'utf8'));
    }
    await db.exec(`CREATE TABLE admin_users (id uuid PRIMARY KEY, username text, credential_version integer, must_change_credentials boolean);
      CREATE TABLE user_sessions (sid text PRIMARY KEY, sess json NOT NULL, expire timestamp NOT NULL);
      CREATE TABLE audit_log (username text, action text, details jsonb, ip text);
      INSERT INTO admin_users VALUES ('00000000-0000-4000-8000-000000000101','owner',3,false);`);
    const principal = 'admin:00000000-0000-4000-8000-000000000101';
    const session = { authenticated: true, userId: principal, username: 'owner', credentialVersion: 3, createdAt: Date.now() };
    await db.query("INSERT INTO user_sessions VALUES ($1,$2,clock_timestamp() + interval '1 hour')", ['fixture', session]);
    const query = (...args) => db.query(...args);
    const pool = { query, connect: async () => ({ query, release() {} }) };
    const ownerPrincipal = () => principal;
    const receipts = createFrostWidgetReceipts({ getPool: () => pool, ownerPrincipal });
    const effects = createFrostEffectsStore(() => pool, { widgetOwnerPrincipal: ownerPrincipal });
    const request = { sessionID: 'fixture', session, socket: { destroyed: false } };
    const origin = { widget: 'calendar', conversationId: randomUUID(), language: 'en',
      turnRef: 'a'.repeat(64), reviewHash: 'b'.repeat(64), execution: true };
    const action = n => ({ actionId: randomUUID(), idempotencyKey: randomUUID(), taskId: `event-${n}`,
      tool: n === 1 ? 'calendar.create' : 'calendar.update', args: { event: n }, guardArgs: { event: n } });
    const first = action(1), second = action(2);
    const firstReceipt = await receipts.issue(request, first, origin);
    const secondReceipt = await receipts.issue(request, second, origin);
    const firstAuth = { request, receipt: firstReceipt, origin };
    const secondAuth = { request, receipt: secondReceipt, origin };
    await assert.rejects(effects.beginWidgetAttempt({ ...first, args: { event: 3 } }, firstAuth),
      { code: 'widget-receipt-unavailable' });
    await assert.rejects(effects.beginWidgetAttempt(first, { ...firstAuth,
      origin: { ...origin, conversationId: randomUUID() } }), { code: 'widget-receipt-unavailable' });
    assert.equal((await effects.beginWidgetAttempt(first, firstAuth)).state, 'attempting');
    await assert.rejects(effects.beginWidgetAttempt(first, firstAuth), { code: 'widget-receipt-unavailable' });
    await assert.rejects(effects.beginWidgetAttempt(second, secondAuth), { code: 'frost-effect-unresolved' });
    await effects.settle(first.idempotencyKey, 'unknown');
    await assert.rejects(effects.beginWidgetAttempt(second, secondAuth), { code: 'frost-effect-unresolved' });
    assert.equal((await db.query('SELECT consumed_at FROM frost_widget_receipts WHERE id=$1', [secondReceipt.id])).rows[0].consumed_at, null);
    await effects.settle(first.idempotencyKey, 'succeeded', { expectedState: 'unknown' });
    assert.equal((await effects.beginWidgetAttempt(second, secondAuth)).state, 'attempting');
    const lock = await db.query('SELECT effect_id FROM frost_widget_effect_locks WHERE owner_id=$1', [principal.slice(6)]);
    assert.equal(lock.rows[0].effect_id, second.actionId);
  } finally { await db.close(); }
  console.log('Owner Calendar policy, receipt binding and unresolved-effect lock passed');
}

main().catch(error => { console.error(error); process.exitCode = 1; });
