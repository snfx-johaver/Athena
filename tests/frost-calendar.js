'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { readCalendarCollection, projectEvent, validateCalendarRequest, validateCalendarConfig,
  calendarEntityId, createCalendarRouter, projectGoogleEvent, googleReadCommand } = require('../lib/frostCalendar');
const { validateWidgetLayout, createWidgetLayoutRepository } = require('../lib/widgetLayout');
const express = require('express');
const event = { id: 'event-1', subject: 'Synthetic appointment', isAllDay: false, isCancelled: false,
  start: { dateTime: '2026-11-29T09:00:00.0000000', timeZone: 'UTC' },
  end: { dateTime: '2026-11-29T10:00:00.0000000', timeZone: 'UTC' },
  originalStartTimeZone: 'UTC', originalEndTimeZone: 'UTC', body: { content: 'Private fixture', contentType: 'text' },
  location: { displayName: 'Fixture room' }, accessToken: 'DO_NOT_PROJECT' };
const input = { operation: 'events', agentId: 'nexus', calendarId: 'me',
  start: '2026-11-29T00:00:00.000Z', end: '2026-12-06T00:00:00.000Z' };
const receipt = (action, items, rest = {}) => ({ ok: true, source: 'plugin', toolName: 'outlook_calendar_read',
  output: { structuredContent: { ok: true, action, items, truncated: false, ...rest } } });

async function main() {
  let checks = 0;
  async function check(label, run) { await run(); checks++; console.log('  passed: ' + label); }
  await check('native reads follow complete bounded pages and never write or send caller arguments', async () => {
    const calls = [];
    const gateway = { request: async (method, params) => {
      calls.push({ method, params: structuredClone(params) });
      return receipt('list_events', [{ ...event, id: 'event-' + calls.length }],
        calls.length === 1 ? { truncated: true, continuation: 'opaque-next' } : {});
    } };
    const result = await readCalendarCollection(gateway, input);
    assert.equal(result.events.length, 2); assert.equal(result.complete, true);
    assert.equal(calls[0].method, 'tools.invoke');
    assert.equal(calls[0].params.agentId, 'nexus');
    assert.equal(calls[0].params.name, 'outlook_calendar_read');
    assert.equal(calls[0].params.args.calendarId, undefined);
    assert.equal(calls[0].params.args.timeZone, 'UTC');
    assert.equal(calls[1].params.args.continuation, 'opaque-next');
    assert.doesNotMatch(JSON.stringify(result), /DO_NOT_PROJECT|accessToken/);
  });
  await check('provider failures, wrong receipts, truncated pages, duplicates and exhausted pagination cannot look empty', async () => {
    for (const value of [{ ok: false }, { ...receipt('list_events', []), source: 'core' },
      receipt('list_calendars', []), receipt('list_events', [], { truncated: true }),
      receipt('list_events', [event, event]), receipt('list_events', [], { continuation: 'unexpected' }),
      { ...receipt('list_events', []), output: { isError: true } }]) {
      await assert.rejects(readCalendarCollection({ request: async () => value }, input));
    }
    await assert.rejects(readCalendarCollection({ request: async () => receipt('list_events', [],
      { truncated: true, continuation: 'same-page' }) }, input));
    let pages = 0;
    await assert.rejects(readCalendarCollection({ request: async () => receipt('list_events', [],
      { truncated: true, continuation: 'page-' + ++pages }) }, input));
    assert.equal(pages, 10);
    await assert.rejects(readCalendarCollection({ request: async () => { throw Error('Denied'); } }, input), /Denied/);
    assert.equal((await readCalendarCollection({ request: async () => receipt('list_events', []) }, input)).events.length, 0);
  });
  await check('all-day dates preserve their original Windows timezone and exclusive end across DST', () => {
    const value = projectEvent({ ...event, isAllDay: true,
      originalStartTimeZone: 'W. Europe Standard Time', originalEndTimeZone: 'W. Europe Standard Time',
      start: { dateTime: '2026-10-24T22:00:00', timeZone: 'UTC' },
      end: { dateTime: '2026-10-25T23:00:00', timeZone: 'UTC' } });
    assert.deepEqual(value.start, { date: '2026-10-25' }); assert.deepEqual(value.end, { date: '2026-10-26' });
    assert.throws(() => projectEvent({ ...event, isAllDay: true, originalStartTimeZone: 'unknown' }));
    const timed = projectEvent(event);
    assert.equal(timed.start.dateTime, '2026-11-29T09:00:00.000Z');
    assert.throws(() => projectEvent({ ...event, end: event.start }));
    assert.throws(() => projectEvent({ ...event, body: { content: '<script>bad</script>', contentType: 'html' } }));
  });
  await check('Google reads use only stock gog, exact account/calendar routing and native completed exits', async () => {
    const google = { ...input, provider: 'google', account: 'fixture-account', calendarId: 'fixture@group.calendar.google.com' };
    const raw = { id: 'google-event', summary: 'Google fixture', status: 'confirmed',
      start: { dateTime: '2026-11-29T10:00:00+01:00' }, end: { dateTime: '2026-11-29T11:00:00+01:00' } };
    const calls = [];
    const completed = value => ({ ok: true, toolName: 'exec', source: 'core',
      output: { details: { status: 'completed', exitCode: 0, aggregated: JSON.stringify(value) } } });
    const result = await readCalendarCollection({ request: async (method, params) => {
      calls.push(params); return completed({ events: [raw], nextPageToken: '' });
    } }, google);
    assert.equal(result.source, 'openclaw-google'); assert.equal(result.events[0].start.dateTime, event.start.dateTime.slice(0, 19) + '.000Z');
    assert.equal(calls[0].name, 'exec'); assert.equal(calls[0].confirm, undefined);
    assert.equal(calls[0].args.security, undefined);
    assert.match(calls[0].args.command, /'gog' '--readonly' '--no-input' '--json'/);
    assert.match(calls[0].args.command, /'--account' 'fixture-account'/);
    assert.match(calls[0].args.command, /'--' 'fixture@group.calendar.google.com'$/);
    assert.doesNotMatch(calls[0].args.command, /--cal'|--all|--force|--access-token/);
    assert.match(googleReadCommand({ ...google, calendarId: "fixture'quoted" }), /fixture'\\''quoted/);
    const allDay = projectGoogleEvent({ ...raw, start: { date: '2026-10-25' }, end: { date: '2026-10-26' } });
    assert.equal(allDay.start.date, '2026-10-25');
    assert.notEqual(calendarEntityId('same', 'google', 'first'), calendarEntityId('same', 'google', 'second'));
    assert.notEqual(calendarEntityId('same', 'google'), calendarEntityId('same'));
    for (const receipt of [{ ok: false, requiresApproval: true },
      { ...completed({ events: [], nextPageToken: '' }), source: 'plugin' },
      { ...completed({ events: [] }), output: { details: { status: 'running', exitCode: 0 } } },
      { ...completed({ events: [] }), output: { details: { status: 'completed', exitCode: 1, aggregated: '{}' } } },
      completed({ events: [], nextPageTokens: [] }), completed({ events: [] })]) {
      await assert.rejects(readCalendarCollection({ request: async () => receipt }, google));
    }
  });
  await check('read bounds reject dates, action injection and arbitrary IDs before invoking OpenClaw', () => {
    validateCalendarRequest(input);
    for (const value of [{ ...input, operation: 'delete' }, { ...input, calendarId: '../other' },
      { ...input, args: { action: 'write' } }, { ...input, end: '2027-11-29T00:00:00.000Z' },
      { ...input, start: '2026-02-30T00:00:00.000Z' }]) assert.throws(() => validateCalendarRequest(value));
  });
  await check('calendar configuration and all four layouts persist through account revision CAS', async () => {
    for (const view of ['list', 'column', 'grid', 'month']) {
      const config = validateCalendarConfig({ view, entities: [{ entity: calendarEntityId('me'), label: 'Work',
        color: '#abcdef', blocklist: 'Private' }], time_grid: { start_time: '06:30', overlap_layout: 'columns' } });
      const layout = { columns: { left: 1, right: 1 }, widgets: { calendar: {
        rail: 'right', column: 0, order: 0, minimized: false, removed: false, calendar: config,
      } } };
      assert.deepEqual(validateWidgetLayout(layout).widgets.calendar.calendar, config);
      let stored;
      const repository = createWidgetLayoutRepository({ query: async (sql, params) => {
        if (sql.startsWith('SELECT')) return { rows: stored ? [stored] : [] };
        if (stored) return { rows: [] };
        stored = { revision: 1, layout: JSON.parse(params[1]) }; return { rows: [{ revision: 1 }] };
      } });
      await repository.save('fixture-owner', 0, layout);
      assert.deepEqual((await repository.get('fixture-owner')).layout.widgets.calendar.calendar, config);
      assert.equal(await repository.save('fixture-owner', 0, layout), null);
    }
    for (const value of [{ days_to_show: 100 }, { refresh_interval: 0 }, { entities: ['calendar.anything'] },
      JSON.parse('{"constructor":{"prototype":{"polluted":true}}}')]) assert.throws(() => validateCalendarConfig(value));
  });
  await check('voice commands distinguish presentation from event writes, negations and quoted examples', () => {
    const source = fs.readFileSync(path.join(__dirname, '../public/js/frost/calendarWidget.js'), 'utf8')
      .replace(/^import .*;\r?\n/gm, '').replace(/^export /gm, '');
    const { calendarVoiceCommand, calendarPresentationIntent } = new Function(source
      + '\nreturn {calendarVoiceCommand,calendarPresentationIntent};')();
    assert.deepEqual(calendarVoiceCommand('Show calendar in month view'), { action: 'view', view: 'month' });
    assert.deepEqual(calendarVoiceCommand('Refresh calendar'), { action: 'refresh' });
    assert.equal(calendarVoiceCommand('Delete my next calendar meeting'), null);
    assert.equal(calendarVoiceCommand('Do not switch calendar to grid'), null);
    assert.equal(calendarVoiceCommand('Explain "show calendar in grid view"'), null);
    assert.equal(calendarPresentationIntent("What's on my agenda today?"), true);
  });
  await check('native presentation admits bounded calendar display commands but not writes or other widgets', () => {
    const { validateWidgetPresentation } = require('../public/js/frost/widgetCoordinator');
    const policy = { knownWidgetIds: new Set(['calendar', 'clock']), enabledWidgetIds: new Set(['calendar', 'clock']),
      authorizedWidgetIds: new Set(['calendar', 'clock']) };
    const request = { type: 'widget.present', version: 1, requestId: 'fixture', widgetId: 'calendar',
      behavior: ['open', 'expand'], reason: 'runtime-request', source: 'openclaw', ttlMs: 10000 };
    for (const calendar of [{ action: 'view', view: 'month' }, { action: 'refresh' }, { action: 'next' }, { action: 'previous' }]) {
      assert.deepEqual(validateWidgetPresentation({ ...request, calendar }, policy).action.calendar, calendar);
    }
    for (const calendar of [{ action: 'delete' }, { action: 'view' }, { action: 'next', view: 'month' },
      { action: 'refresh', command: 'exec' }]) assert.equal(validateWidgetPresentation({ ...request, calendar }, policy).ok, false);
    assert.equal(validateWidgetPresentation({ ...request, widgetId: 'clock', calendar: { action: 'refresh' } }, policy).ok, false);
  });
  await check('widget queues native navigation, uses standard header markup and retires event selection with its conversation', async () => {
    const { fixtureDom, settle } = require('./helpers/native-widget-dom.cjs');
    const dom = fixtureDom(), win = dom.globals.window, doc = dom.document, listeners = {}, posts = [];
    doc.documentElement = doc.createElement('html'); doc.documentElement.lang = 'en';
    win.FrostCalendarConfig = require('../public/js/frost/calendarConfig');
    win.location = { origin: 'http://fixture.invalid' }; win.navigator = { language: 'en' };
    win.getComputedStyle = () => ({ getPropertyValue: () => '' });
    win.matchMedia = () => ({ matches: false });
    win.MutationObserver = class { observe() {} };
    win.addEventListener = (name, listener) => { listeners[name] = listener; };
    const create = doc.createElement;
    doc.createElement = tag => {
      const element = create(tag);
      if (tag === 'iframe') element.contentWindow = { postMessage: message => posts.push(message) };
      return element;
    };
    const { createCalendarWidget } = dom.load('calendarWidget.js', ['createCalendarWidget']);
    let conversation = 'first', proposed = '';
    const widget = createCalendarWidget({ document: doc, window: win,
      conversation: () => conversation, propose: value => { proposed = value; return true; },
      fetch: async () => ({ ok: true, json: async () => ({
        source: 'openclaw-m365', operation: 'calendars', complete: true, checkedAt: new Date().toISOString(),
        defaultEntityId: calendarEntityId('me'), calendars: [
          { id: 'me', entityId: calendarEntityId('me'), name: 'Fixture calendar' },
        ],
      }) }) });
    widget.configure({ entities: [calendarEntityId('me')] }); doc.body.append(widget.element);
    widget.start(); widget.command({ action: 'next' }); await settle();
    const frame = widget.element.querySelector('iframe');
    const send = data => listeners.message({ source: frame.contentWindow, origin: win.location.origin,
      data: { channel: 'frost-calendar', ...data } });
    send({ type: 'ready' });
    assert.equal(posts.some(post => post.type === 'command'), false);
    const configuration = posts.findLast(post => post.type === 'configure');
    send({ type: 'configured', configurationId: configuration.configurationId });
    assert.equal(posts.filter(post => post.type === 'command' && post.action === 'next').length, 1);
    widget.command({ action: 'refresh' }); assert.equal(posts.at(-1).type, 'refresh');
    assert.equal(widget.element.children[0].tagName, 'h2');
    assert.equal(widget.element.children[0].className, 'frost-cc-title');
    assert.equal(widget.element.children[1].className, 'frost-calendar-content');
    assert.equal(dom.button(widget.element, 'Full size calendar'), null);
    assert.equal(widget.context(), null);
    send({ type: 'selected', calendarId: calendarEntityId('me'), eventId: 'event' });
    assert.equal(widget.context().eventId, 'event');
    dom.button(widget.element, 'Edit selected event through Frost').fire('click');
    assert.match(proposed, /Re-read this exact event/);
    assert.match(proposed, /"eventId":"event"/);
    proposed = ''; conversation = 'second';
    assert.equal(widget.context(), null);
    dom.button(widget.element, 'Edit selected event through Frost').fire('click');
    assert.equal(proposed, '');
    send({ type: 'selected', calendarId: 'unknown', eventId: 'event' });
    assert.equal(widget.context(), null);
    widget.stop(); assert.equal(widget.element.querySelector('iframe'), null);
    assert.equal(dom.timers.size, 0);
  });
  await check('router logs native denial, enforces enabled state and closes the Gateway', async () => {
    const serverSource = fs.readFileSync(path.join(__dirname, '../server.js'), 'utf8');
    assert.match(serverSource, /app\.use\('\/api\/frost\/calendar', requireAuth, verifyCsrfUnsafe, createCalendarRouter/);
    let stopped = 0, failures = 0, enabled = true;
    const app = express(); app.use(express.json());
    app.use('/calendar', createCalendarRouter({ enabled: () => enabled,
      connect: async () => ({ methods: ['tools.invoke'], stop: () => stopped++,
        request: async () => ({ ok: false, error: { message: 'SENSITIVE_PROVIDER_ERROR' } }) }),
      onError: () => failures++ }));
    const server = app.listen(0, '127.0.0.1'); await new Promise(resolve => server.once('listening', resolve));
    const base = 'http://127.0.0.1:' + server.address().port;
    try {
      const send = body => fetch(base + '/calendar', { method: 'POST',
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      const response = await send(input);
      assert.equal(response.status, 503); assert.doesNotMatch(await response.text(), /SENSITIVE_PROVIDER_ERROR/);
      assert.equal(stopped, 1); assert.equal(failures, 1);
      enabled = false; assert.equal((await send(input)).status, 403); assert.equal(stopped, 1);
    } finally { await new Promise(resolve => server.close(resolve)); }
  });
  console.log(`Calendar: ${checks} focused checks passed.`);
}
main().catch(error => { console.error(error); process.exitCode = 1; });
