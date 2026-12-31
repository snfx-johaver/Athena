'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { readCalendarCollection, projectEvent, validateCalendarRequest, validateCalendarConfig,
  calendarEntityId, createCalendarRouter, projectGoogleEvent } = require('../lib/frostCalendar');
const googleClient = require('../integrations/openclaw/snfx-calendar/client.cjs');
const GOOGLE_READ_METHOD = 'snfx.calendar.google.read';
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
  await check('calendar failures distinguish Microsoft recovery and consent from unavailable Google execution', async () => {
    for (const [code, expected] of [['credential_reauthorization_required', 'microsoft-calendar-recovery-required'],
      ['credential_scope_missing', 'microsoft-calendar-consent-required']]) {
      for (const output of [{ structuredContent: { ok: false, code } },
        { content: [{ type: 'text', text: JSON.stringify({ ok: false, code }) }] }]) {
        await assert.rejects(readCalendarCollection({ request: async () => ({
          ok: true, source: 'plugin', toolName: 'outlook_calendar_read', output,
        }) }, input), { code: expected });
      }
    }
    await assert.rejects(readCalendarCollection({ request: async () => ({
      ok: false, toolName: 'exec', error: { code: 'not_found', message: 'PRIVATE_ERROR' },
    }) }, { ...input, provider: 'google' }), { code: 'google-calendar-tool-unavailable' });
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
  await check('Google reads use the bounded native reader and preserve hash calendar IDs without shell transport', async () => {
    const google = { ...input, provider: 'google', account: 'fixture-account', calendarId: 'en.fixture#holiday@group.v.calendar.google.com' };
    const raw = { id: 'google-event', summary: 'Google fixture', status: 'confirmed',
      start: { dateTime: '2026-11-29T10:00:00+01:00' }, end: { dateTime: '2026-11-29T11:00:00+01:00' } };
    const calls = [];
    const client = googleClient.createGoogleCalendarClient({ run: async args => {
      assert.deepEqual(args.slice(0, 5), ['--readonly', '--no-input', '--json', '--color', 'never']);
      assert(args.includes('--enable-commands-exact=calendar.calendars,calendar.events'));
      assert(args.includes('--account=fixture-account'));
      assert.deepEqual(args.slice(-2), ['--', google.calendarId]);
      return JSON.stringify({ events: [raw], nextPageToken: '' });
    } });
    validateCalendarRequest(google);
    const result = await readCalendarCollection({ methods: [GOOGLE_READ_METHOD], request: async (method, params) => {
      calls.push({ method, params }); return client.read(params, undefined, () => {});
    } }, google);
    assert.equal(result.source, 'openclaw-google'); assert.equal(result.events[0].start.dateTime, event.start.dateTime.slice(0, 19) + '.000Z');
    assert.equal(calls[0].method, GOOGLE_READ_METHOD);
    assert.deepEqual(calls[0].params, { operation: 'events', account: 'fixture-account',
      calendarId: google.calendarId, start: input.start, end: input.end });
    let pages = 0;
    const calendars = await readCalendarCollection({ methods: [GOOGLE_READ_METHOD], request: async (method, params) => {
      assert.equal(params.continuation, pages ? '--opaque=second' : undefined);
      return { source: 'google-calendar', operation: 'calendars', items: [{ id: pages++ ? 'primary' : google.calendarId,
        summary: 'Synthetic calendar', accessRole: 'reader' }], truncated: pages === 1,
      ...(pages === 1 ? { continuation: '--opaque=second' } : {}) };
    } }, { operation: 'calendars', agentId: 'nexus', provider: 'google' });
    assert.equal(calendars.calendars.length, 2);
    assert.equal(calendars.calendars[0].id, google.calendarId);
    assert(googleClient.readArguments({ operation: 'calendars', continuation: '--opaque=second' }).includes('--page=--opaque=second'));
    const allDay = projectGoogleEvent({ ...raw, start: { date: '2026-10-25' }, end: { date: '2026-10-26' } });
    assert.equal(allDay.start.date, '2026-10-25');
    assert.notEqual(calendarEntityId('same', 'google', 'first'), calendarEntityId('same', 'google', 'second'));
    assert.notEqual(calendarEntityId('same', 'google'), calendarEntityId('same'));
    const complete = { source: 'google-calendar', operation: 'events', items: [], truncated: false };
    for (const value of [{ ok: false, requiresApproval: true }, { ...complete, source: 'core' },
      { ...complete, operation: 'calendars' }, { ...complete, truncated: true }, { ...complete, items: null },
      { ...complete, items: [raw, raw] }, { ...complete, continuation: 'unexpected' }]) {
      await assert.rejects(readCalendarCollection({ methods: [GOOGLE_READ_METHOD], request: async () => value }, google));
    }
  });
  await check('native Google input, output, subprocess failures and revoked authority fail closed', async () => {
    const nativeInput = { operation: 'events', calendarId: "fixture'#calendar", start: input.start, end: input.end };
    for (const value of [{ ...nativeInput, command: 'write' }, { operation: 'delete' },
      { operation: 'calendars', account: '--access-token=tripwire' }, { operation: 'calendars', start: input.start },
      { ...nativeInput, calendarId: 'bad\nid' }, { ...nativeInput, end: '2027-11-29T00:00:00.000Z' },
      { operation: 'calendars', continuation: '\u0000' }]) assert.throws(() => googleClient.readArguments(value));
    let calls = 0;
    for (const output of ['{', '{}', JSON.stringify({ events: null, nextPageToken: '' }),
      JSON.stringify({ events: Array(101).fill({}), nextPageToken: '' }),
      JSON.stringify({ events: [], nextPageToken: '', error: 'PRIVATE' }),
      JSON.stringify({ events: [], nextPageTokens: [] }), ' '.repeat(2 * 1024 * 1024 + 1)]) {
      const client = googleClient.createGoogleCalendarClient({ run: async () => output });
      await assert.rejects(client.read(nativeInput, undefined, () => {}), /invalid-google-calendar-response/);
    }
    const client = googleClient.createGoogleCalendarClient({ run: async () => {
      calls++; return '{"events":[],"nextPageToken":""}';
    } });
    await assert.rejects(client.read(nativeInput, undefined, () => { throw Error('revoked'); }), /revoked/);
    assert.equal(calls, 0);
    const controller = new AbortController(); controller.abort();
    await assert.rejects(client.read(nativeInput, controller.signal, () => {}));
    assert.equal(calls, 0);
    let assertions = 0;
    await assert.rejects(client.read(nativeInput, undefined, () => {
      if (++assertions === 2) throw Error('revoked after read');
    }), /revoked after read/);
    assert.equal(calls, 1);
    const source = fs.readFileSync(path.join(__dirname, '../integrations/openclaw/snfx-calendar/client.cjs'), 'utf8');
    for (const code of [1, 'ENOENT', 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER', 'ABORT_ERR']) {
      const module = { exports: {} };
      new Function('require', 'module', source)(name => name === 'node:child_process' ? {
        execFile: (binary, args, options, done) => {
          assert.equal(binary, 'gog'); assert.equal(options.shell, undefined);
          assert.equal(options.timeout, 15000); assert.equal(options.maxBuffer, 2 * 1024 * 1024);
          done(Object.assign(Error('PRIVATE_STDERR'), { code }), '{"events":[],"nextPageToken":""}');
        },
      } : require(name), module);
      await assert.rejects(module.exports.createGoogleCalendarClient().read(nativeInput, undefined, () => {}), error => {
        assert.equal(error.code, code === 'ENOENT' ? 'google-calendar-cli-unavailable' : 'google-calendar-command-failed');
        assert.doesNotMatch(error.message, /PRIVATE/); return true;
      });
    }
    const empty = googleClient.createGoogleCalendarClient({ run: async () => '{"calendars":null,"nextPageToken":""}' });
    assert.deepEqual((await empty.read({ operation: 'calendars' }, undefined, () => {})).items, []);
    const env = googleClient.nativeEnvironment({ env: { vars: { GOG_ACCOUNT: 'fixture-account', GOG_HOME: 'fixture-home',
      UNRELATED: 'do-not-copy' } }, tools: { exec: { pathPrepend: ['fixture-bin'] } } }, { PATH: 'base-path' });
    assert.equal(env.GOG_ACCOUNT, 'fixture-account'); assert.equal(env.GOG_HOME, 'fixture-home');
    assert.equal(env.UNRELATED, undefined); assert.equal(env.PATH, ['fixture-bin', 'base-path'].join(path.delimiter));
  });
  await check('native Google gateway method requires current operator read authority before and after the read', async () => {
    const { pathToFileURL } = require('node:url');
    const folder = path.join(__dirname, '../integrations/openclaw/snfx-calendar');
    const source = fs.readFileSync(path.join(folder, 'index.mjs'), 'utf8')
      .replace("import { definePluginEntry } from 'openclaw/plugin-sdk/plugin-entry';", 'const definePluginEntry = value => value;')
      .replace("'./client.cjs'", JSON.stringify(pathToFileURL(path.join(folder, 'client.cjs')).href));
    const plugin = (await import('data:text/javascript;base64,' + Buffer.from(source).toString('base64'))).default;
    const original = googleClient.createGoogleCalendarClient;
    let handler, scope, calls = 0, revoke = false, current = true;
    const warnings = [];
    googleClient.createGoogleCalendarClient = () => ({ read: async () => {
      calls++; if (revoke) current = false; return { source: 'google-calendar' };
    } });
    try {
      plugin.register({ config: {}, logger: { warn: value => warnings.push(value) },
        registerGatewayMethod: (method, callback, options) => {
          assert.equal(method, GOOGLE_READ_METHOD); handler = callback; scope = options.scope;
        } });
    } finally { googleClient.createGoogleCalendarClient = original; }
    assert.equal(scope, 'operator.read');
    const invoke = async (connect, authority = () => current) => {
      let response;
      await handler({ params: { operation: 'calendars' }, client: { connect },
        hasCurrentClientAuthority: authority, respond: (...args) => { response = args; } });
      return response;
    };
    for (const connect of [{ role: 'agent', scopes: ['operator.read'] }, { role: 'operator', scopes: [] }]) {
      assert.equal((await invoke(connect))[0], false);
    }
    const operator = { role: 'operator', scopes: ['operator.read'] };
    assert.equal((await invoke(operator, null))[0], false);
    assert.equal((await invoke(operator, () => false))[0], false);
    assert.equal(calls, 0);
    assert.equal((await invoke(operator))[0], true); assert.equal(calls, 1);
    revoke = true;
    assert.equal((await invoke(operator))[0], false); assert.equal(calls, 2);
    assert(warnings.every(value => value.endsWith('google-calendar-authority-required')));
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
  await check('frame uses calendar colors for event accents and popup indicators without repeating saved event labels', async () => {
    const vm = require('node:vm');
    const source = fs.readFileSync(path.join(__dirname, '../public/js/frost/calendarFrame.js'), 'utf8');
    const configure = source.match(/^function configure\(data\) \{[\s\S]*?^\}/m)?.[0];
    assert(configure, 'exercise the shipped renderer adapter');
    const id = calendarEntityId('fixture'), second = calendarEntityId('second');
    let rendered;
    const context = vm.createContext({
      reset() {}, host: { append() {} }, send() {},
      document: { documentElement: { style: {} }, createElement: () => ({
        setConfig(value) { rendered = value; }, updateComplete: Promise.resolve(),
      }) },
    });
    vm.runInContext(`let card = null, hass = null; ${configure}`, context);
    for (const view of ['list', 'column', 'grid', 'month']) {
      const config = { view, entities: [{ entity: id, label: 'Repeated prefix', color: '#e3b341', blocklist: 'Private' }, second] };
      context.configure({ config, calendars: [{ entityId: id, name: 'First', color: '#ee0000' },
        { entityId: second, name: 'Second', color: '#00aa88' }] });
      await Promise.resolve();
      assert.equal(rendered.entities[0].label, undefined);
      assert.equal(rendered.entities[0].accent_color, '#e3b341', 'selected calendar color drives renderer event and popup accents');
      assert.equal(rendered.entities[1].accent_color, '#00aa88', 'provider color applies when no override is selected');
      assert.equal(rendered.entities[0].blocklist, 'Private');
      assert.equal(config.entities[0].label, 'Repeated prefix', 'display changes do not rewrite stored settings');
      assert.equal(rendered.event_tap_action.action, 'details');
    }
  });
  await check('renderer adapter preserves event ranges and provider failures without external network access', async () => {
    const vm = require('node:vm');
    const source = fs.readFileSync(path.join(__dirname, '../public/js/frost/calendarFrame.js'), 'utf8');
    const configure = source.match(/^function configure\(data\) \{[\s\S]*?^\}/m)?.[0];
    const id = calendarEntityId('fixture'), pending = new Map(), posts = [];
    let adapter;
    const context = vm.createContext({
      reset() {}, host: { append() {} }, URL, pending, setTimeout, clearTimeout,
      send: (type, values) => posts.push({ type, ...values }),
      document: { documentElement: { style: {} }, createElement: () => ({
        setConfig() {}, set hass(value) { adapter = value; }, updateComplete: Promise.resolve(),
      }) },
    });
    vm.runInContext(`let card = null, hass = null, sequence = 0; ${configure}`, context);
    context.configure({ config: { entities: [id] }, calendars: [] });
    assert.equal(adapter, undefined, 'unavailable calendars must not trigger renderer reads');
    assert.match(context.host.textContent, /unavailable/);
    context.configure({ config: { entities: [id] }, calendars: [{ entityId: id, name: 'Fixture' }] });
    const read = adapter.callApi('GET', `calendars/${id}?start=${input.start}&end=${input.end}`);
    const posted = posts.find(post => post.type === 'read');
    assert.equal(posted.entityId, id); assert.equal(posted.start, input.start); assert.equal(posted.end, input.end);
    const request = pending.get(posted.requestId);
    clearTimeout(request.timer); pending.delete(posted.requestId);
    request.reject(new Error('Synthetic provider denial'));
    await assert.rejects(read, /Synthetic provider denial/);
    for (const [method, target] of [['POST', `calendars/${id}`], ['GET', 'states'],
      ['GET', 'calendars/calendar.other']]) {
      await assert.rejects(adapter.callApi(method, target), /Unsupported calendar read/);
    }
    assert.equal(posts.filter(post => post.type === 'read').length, 1);
    assert.equal(pending.size, 0);
  });
  await check('frame renders only discovered selections and restores unavailable choices without changing saved configuration', async () => {
    const vm = require('node:vm');
    const source = fs.readFileSync(path.join(__dirname, '../public/js/frost/calendarFrame.js'), 'utf8');
    const configure = source.match(/^function configure\(data\) \{[\s\S]*?^\}/m)?.[0];
    const first = calendarEntityId('first'), second = calendarEntityId('second'), other = calendarEntityId('other');
    let rendered;
    const context = vm.createContext({
      reset() { rendered = null; }, host: { append() {} }, send() {},
      document: { documentElement: { style: {} }, createElement: () => ({
        setConfig(value) { rendered = value; }, updateComplete: Promise.resolve(),
      }) },
    });
    vm.runInContext(`let card = null, hass = null; ${configure}`, context);
    const config = { entities: [{ entity: first, blocklist: 'Private' }, second,
      { entity: first, allowlist: 'Shared' }] };
    const saved = JSON.stringify(config);
    context.configure({ config, calendars: [{ entityId: other, name: 'Unselected' }] });
    assert.equal(rendered, null, 'zero available selections must not create a renderer or provoke reads');
    assert.match(context.host.textContent, /unavailable/);
    context.configure({ config, calendars: [{ entityId: first, name: 'First' }] });
    assert.deepEqual(Array.from(rendered.entities, entry => entry.entity), [first, first],
      'mixed discovery must omit missing entities while retaining repeated selected entries');
    assert.equal(rendered.entities[0].blocklist, 'Private');
    assert.equal(rendered.entities[1].allowlist, 'Shared');
    context.configure({ config, calendars: [{ entityId: first, name: 'First' }, { entityId: second, name: 'Second' }] });
    assert.deepEqual(Array.from(rendered.entities, entry => entry.entity), [first, second, first]);
    assert.equal(JSON.stringify(config), saved, 'render filtering must never erase the saved selection');
    await Promise.resolve();
  });
  await check('vendored renderer omits promotional startup output but keeps diagnostics and license attribution', () => {
    const folder = path.join(__dirname, '../public/vendor/calendar-card-pro');
    const renderer = fs.readFileSync(path.join(folder, 'calendar-card-pro.js'), 'utf8');
    assert.equal(/console\.groupCollapsed|%c GitHub:|%c Description:/.test(renderer), false,
      'renderer constructors must not print upstream promotion');
    assert.match(renderer, /fetch(?:ing)? events for/);
    assert.match(renderer, /console\.error/);
    assert.match(fs.readFileSync(path.join(folder, 'LICENSE'), 'utf8'), /Copyright \(c\) 2025 Alex Pfau/);
    assert.match(fs.readFileSync(path.join(folder, 'LICENSE'), 'utf8'), /Permission is hereby granted/);
  });
  await check('renderer fetch failures retain the actual provider error message instead of an empty Error spread', async () => {
    const vm = require('node:vm');
    const renderer = fs.readFileSync(path.join(__dirname, '../public/vendor/calendar-card-pro/calendar-card-pro.js'), 'utf8');
    const logger = renderer.match(/function et\([\s\S]*?(?=function tt\()/)?.[0];
    const prefix = renderer.match(/function at\([\s\S]*?(?=const st=)/)?.[0];
    const fetchEvents = renderer.match(/async function mh\([\s\S]*?(?=function ph\()/)?.[0];
    assert(logger && prefix && fetchEvents, 'exercise the shipped renderer fetch and logger');
    const messages = [], id = calendarEntityId('fixture');
    const context = vm.createContext({ Error, setTimeout, clearTimeout, Me: 30000,
      Su: () => [id], it() {}, Xe: () => 0, Qe: { error: '' }, _e: 'Calendar',
      console: { error: (...args) => messages.push(args) },
    });
    vm.runInContext(`${logger}${prefix}${fetchEvents}`, context);
    const result = await context.mh({ callApi: async () => { throw new Error('Synthetic provider denial'); } },
      [], { start: new Date(input.start), end: new Date(input.end) });
    assert.equal(result.events.length, 0); assert.equal(result.failedEntities[0], id);
    assert.match(messages.flat().join(' '), /Synthetic provider denial/);
    messages.length = 0;
    const closed = new Error('Calendar view closed.');
    closed.name = 'AbortError';
    await context.mh({ callApi: async () => { throw closed; } },
      [], { start: new Date(input.start), end: new Date(input.end) });
    assert.equal(messages.length, 0, 'expected view teardown is not a provider error');
    const adapter = fs.readFileSync(path.join(__dirname, '../public/js/frost/calendarFrame.js'), 'utf8');
    const cancel = adapter.match(/^function cancelPending\(\) \{[\s\S]*?^\}/m)?.[0];
    assert(cancel);
    const pending = new Map(), cache = new Map([['old', []]]);
    let cancellation;
    pending.set(1, { reject: error => { cancellation = error; }, timer: setTimeout(() => {}, 1000) });
    vm.runInNewContext(`${cancel}; cancelPending();`, { pending, cache, clearTimeout, DOMException });
    assert.equal(cancellation.name, 'AbortError');
    assert.equal(pending.size, 0);
    assert.equal(cache.size, 0);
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
    win.crypto = require('node:crypto').webcrypto;
    win.getComputedStyle = () => ({ getPropertyValue: () => '' });
    win.matchMedia = () => ({ matches: false });
    win.MutationObserver = class { observe() {} };
    win.addEventListener = (name, listener) => { listeners[name] = listener; };
    const create = doc.createElement;
    doc.createElement = tag => {
      const element = create(tag);
      if (tag === 'iframe') element.contentWindow = { postMessage: message => posts.push(message) };
      if (tag === 'dialog') {
        element.open = false;
        element.showModal = () => { element.open = true; };
        element.close = () => { element.open = false; element.fire('close'); };
      }
      return element;
    };
    const { createCalendarWidget } = dom.load('calendarWidget.js', ['createCalendarWidget']);
    let conversation = 'first', proposed = '', releaseDiscovery;
    const discovery = new Promise(resolve => { releaseDiscovery = resolve; });
    const widget = createCalendarWidget({ document: doc, window: win,
      conversation: () => conversation, propose: value => { proposed = value; return true; },
      fetch: async url => url === '/api/communication/accounts'
        ? { ok: true, json: async () => ({ accounts: [] }) }
        : { ok: true, json: async () => {
          await discovery;
          return {
            source: 'openclaw-m365', operation: 'calendars', complete: true, checkedAt: new Date().toISOString(),
            defaultEntityId: calendarEntityId('me'), calendars: [
              { id: 'me', entityId: calendarEntityId('me'), name: 'Fixture calendar' },
            ],
          };
        } } });
    widget.configure({ entities: [calendarEntityId('me')] });
    doc.body.append(widget.element);
    widget.start(); await settle();
    const initialFrame = widget.element.querySelector('iframe');
    const connect = (frame, overrides = {}) => {
      const port = { postMessage: data => posts.push(data), close() {} };
      listeners.message({ source: frame.contentWindow, origin: 'null', ports: [port],
        data: { channel: 'frost-calendar', nonce: frame.src.split('#')[1] }, ...overrides });
      return port;
    };
    assert.equal(initialFrame.getAttribute('sandbox'), 'allow-scripts');
    assert.equal(connect(initialFrame, { source: {} }).onmessage, undefined);
    assert.equal(connect(initialFrame, { origin: win.location.origin }).onmessage, undefined);
    assert.equal(connect(initialFrame, { data: { channel: 'frost-calendar', nonce: 'wrong' } }).onmessage, undefined);
    const port = connect(initialFrame);
    assert.equal(posts.some(post => post.type === 'configure'), false, 'discovery must precede renderer event reads');
    releaseDiscovery(); await settle();
    assert.equal(posts.filter(post => post.type === 'configure').length, 1, 'ready frame is configured after discovery');
    widget.configure(widget.config()); await settle();
    assert(widget.element.querySelector('iframe') === initialFrame, 'unchanged layout application must preserve the frame');
    const dialog = widget.element.querySelector('dialog'), form = dialog.querySelector('form');
    const settingsButton = dom.button(widget.element, 'Calendar settings');
    assert.equal(widget.element.querySelector('a'), null, 'calendar settings must not link to an upstream integration');
    assert.equal(dialog.open, false, 'calendar discovery must not open settings');
    assert.equal(widget.element.querySelector('.frost-calendar-content').contains(form), false);
    assert.equal(settingsButton.getAttribute('aria-haspopup'), 'dialog');
    settingsButton.fire('click');
    assert.equal(dialog.open, true); assert.equal(settingsButton.getAttribute('aria-expanded'), 'true');
    assert.equal(form.querySelector('input').type, 'checkbox');
    dom.button(widget.element, 'Close calendar settings').fire('click');
    assert.equal(dialog.open, false); assert.equal(settingsButton.getAttribute('aria-expanded'), 'false');
    assert.equal(doc.activeElement, settingsButton);
    widget.configure({ entities: [{ entity: calendarEntityId('me'), label: 'Legacy prefix', blocklist: 'Private' }] });
    await settle(); settingsButton.fire('click');
    const calendarName = form.querySelector(`[data-calendar-name="${calendarEntityId('me')}"]`);
    calendarName.value = 'Calendar alias';
    form.fire('submit');
    assert.equal(dialog.open, false, 'applying settings closes the dialog');
    assert.equal(settingsButton.getAttribute('aria-expanded'), 'false');
    widget.command({ action: 'next' }); await settle();
    const frame = widget.element.querySelector('iframe');
    assert.equal(frame, initialFrame, 'updating presentation settings must not reload Calendar');
    const send = data => port.onmessage({ data });
    assert.equal(posts.some(post => post.type === 'command'), false);
    const configuration = posts.findLast(post => post.type === 'configure');
    assert.equal(configuration.config.entities[0].name, 'Calendar alias', 'the name setting changes calendar identity, not event prefixes');
    assert.equal(configuration.config.entities[0].blocklist, 'Private', 'unrelated calendar filters remain intact');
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
    widget.configure(widget.config());
    assert.equal(widget.context().eventId, 'event', 'unchanged settings must retain the selected event');
    dom.button(widget.element, 'Edit selected event').fire('click');
    assert.match(proposed, /Re-read this exact event/);
    assert.match(proposed, /"eventId":"event"/);
    proposed = ''; conversation = 'second';
    assert.equal(widget.context(), null);
    dom.button(widget.element, 'Edit selected event').fire('click');
    assert.equal(proposed, '');
    send({ type: 'selected', calendarId: 'unknown', eventId: 'event' });
    assert.equal(widget.context(), null);
    settingsButton.fire('click'); assert.equal(dialog.open, true);
    widget.stop(); assert.equal(widget.element.querySelector('iframe'), null);
    assert.equal(dialog.open, false, 'stopping the widget dismisses settings');
    assert.equal(dom.timers.size, 0);
  });
  await check('Frost Calendar retires an editor when its conversation changes', async () => {
    const { fixtureDom, settle } = require('./helpers/native-widget-dom.cjs');
    const dom = fixtureDom(), win = dom.globals.window, doc = dom.document, listeners = {};
    doc.documentElement = doc.createElement('html'); doc.documentElement.lang = 'en';
    win.FrostCalendarConfig = require('../public/js/frost/calendarConfig');
    win.location = { origin: 'http://fixture.invalid' }; win.navigator = { language: 'en' };
    win.crypto = require('node:crypto').webcrypto;
    win.getComputedStyle = () => ({ getPropertyValue: () => '' });
    win.matchMedia = () => ({ matches: false });
    win.MutationObserver = class { observe() {} disconnect() {} };
    win.addEventListener = (name, listener) => { listeners[name] = listener; };
    const create = doc.createElement;
    doc.createElement = tag => {
      const element = create(tag);
      if (tag === 'iframe') element.contentWindow = { postMessage() {} };
      if (tag === 'dialog') {
        element.open = false;
        element.showModal = () => { element.open = true; };
        element.close = () => { element.open = false; element.fire('close'); };
      }
      return element;
    };
    const { createCalendarWidget } = dom.load('calendarWidget.js', ['createCalendarWidget']);
    const entity = calendarEntityId('calendar-one', 'google');
    let conversation = '00000000-0000-4000-8000-000000000101', viewGeneration = 1, writes = 0;
    let language = 'en', turnRef = 'a'.repeat(64), releaseContext = null, blockContext = false, contextFailure = null;
    let createConversation = false;
    const approvalCalls = [];
    const fetch = async (url, init) => {
      if (url === '/api/communication/accounts') return { ok: true, json: async () => ({ accounts: [] }) };
      const input = JSON.parse(init.body);
      if (url.startsWith('/api/frost/calendar/approval/')) approvalCalls.push(url);
      if (url === '/api/frost/calendar/approval/context') {
        if (blockContext) await new Promise(resolve => { releaseContext = resolve; });
        if (contextFailure === 'network') throw Error('PRIVATE_NETWORK_DETAIL');
        if (contextFailure) return { ok: false, status: contextFailure, json: async () => ({ error: 'PRIVATE_SERVER_DETAIL' }) };
        return { ok: true, json: async () => ({ conversationId: input.conversationId, language, turnRef }) };
      }
      if (input.operation !== 'calendars') writes++;
      return { ok: true, json: async () => ({ source: 'athena-communication-calendar',
        operation: input.operation, provider: 'google', accountId: input.accountId, complete: true,
        checkedAt: new Date().toISOString(), calendars: [{ id: 'calendar-one', entityId: entity,
          name: 'Fixture calendar', canEdit: true }] }) };
    };
    const widget = createCalendarWidget({ document: doc, window: win, conversation: () => conversation,
      conversationContext: () => ({ id: conversation, generation: viewGeneration }),
      ensureConversation: async isCurrent => {
        if (createConversation && isCurrent()) conversation = '00000000-0000-4000-8000-000000000102';
        return conversation;
      },
      randomUUID: () => '00000000-0000-4000-8000-000000000201', fetch });
    widget.configure({ accountIds: ['personal'], entities: [entity] });
    doc.body.append(widget.element);
    widget.start(); await settle();
    dom.button(widget.element, 'Add event').fire('click'); await settle();
    const save = [...widget.element.querySelectorAll('button')].find(button => button.textContent === 'Save event');
    assert.ok(save, widget.element.querySelector('.frost-native-message').textContent);
    assert.equal(save.disabled, false);
    const editor = [...widget.element.querySelectorAll('dialog')].find(dialog => dialog.open);
    assert.ok(editor);
    assert.equal(writes, 0, 'opening the held editor cannot dispatch a Frost write');
    conversation = '00000000-0000-4000-8000-000000000102';
    viewGeneration++;
    listeners['snfx:native-conversation-changed']();
    assert.equal(editor.open, false);
    assert.equal(writes, 0);
    language = 'nl';
    dom.button(widget.element, 'Add event').fire('click'); await settle();
    const dutchSave = [...widget.element.querySelectorAll('button')].find(button => button.textContent === 'Afspraak opslaan');
    assert.ok(dutchSave);
    assert.equal(dutchSave.disabled, false);
    const dutchEditor = [...widget.element.querySelectorAll('dialog')].find(dialog => dialog.open);
    assert.equal(dutchEditor.getAttribute('aria-label'), 'Afspraak bewerken');
    assert.match(dutchEditor.textContent, /Controleer het account/);
    listeners['snfx:native-conversation-changed']();
    const status = widget.element.querySelector('.frost-native-message');
    conversation = '';
    dom.button(widget.element, 'Add event').fire('click'); await settle();
    assert.match(status.textContent, /Frost conversation could not be opened/);
    doc.documentElement.lang = 'nl';
    dom.button(widget.element, 'Add event').fire('click'); await settle();
    assert.match(status.textContent, /Frost-gesprek kon niet worden geopend/);
    doc.documentElement.lang = 'en';
    createConversation = true; language = 'en';
    dom.button(widget.element, 'Add event').fire('click'); await settle();
    const newConversationEditor = [...widget.element.querySelectorAll('dialog')].find(dialog => dialog.open);
    assert.ok(newConversationEditor, 'the editor opens a conversation without requiring a chat message');
    newConversationEditor.close(); createConversation = false;
    for (const [failure, expected] of [[403, /check owner access/], [503, /check calendar approval settings/],
      ['network', /check calendar approval settings/]]) {
      contextFailure = failure;
      dom.button(widget.element, 'Add event').fire('click'); await settle();
      assert.match(status.textContent, expected);
      assert.doesNotMatch(status.textContent, /PRIVATE/);
    }
    contextFailure = null;
    language = null;
    dom.button(widget.element, 'Add event').fire('click'); await settle();
    assert.match(status.textContent, /Calendar approval language is unavailable/);
    assert.equal([...widget.element.querySelectorAll('dialog')].filter(dialog => dialog.open).length, 0);
    turnRef = null;
    dom.button(widget.element, 'Add event').fire('click'); await settle();
    assert.match(status.textContent, /Calendar approval context is unavailable/);
    language = 'nl'; turnRef = null;
    dom.button(widget.element, 'Add event').fire('click'); await settle();
    assert.match(status.textContent, /context voor agendagoedkeuring is niet beschikbaar/);
    assert.equal([...widget.element.querySelectorAll('dialog')].filter(dialog => dialog.open).length, 0);
    turnRef = 'not-a-valid-reference';
    dom.button(widget.element, 'Add event').fire('click'); await settle();
    assert.match(status.textContent, /kon niet worden gecontroleerd/);
    turnRef = 'a'.repeat(64);
    language = 'en'; blockContext = true;
    dom.button(widget.element, 'Add event').fire('click'); await settle();
    assert.equal(typeof releaseContext, 'function');
    viewGeneration++;
    releaseContext(); await settle();
    assert.equal([...widget.element.querySelectorAll('dialog')].filter(dialog => dialog.open).length, 0,
      'a same-conversation generation change must discard a late context response');
    assert.ok(approvalCalls.length > 0);
    assert.ok(approvalCalls.every(url => url.endsWith('/context')), 'the held editor never reviews, approves or dispatches');
    widget.stop();
    const page = createCalendarWidget({ document: doc, window: win, surface: 'page', fetch,
      randomUUID: () => '00000000-0000-4000-8000-000000000202' });
    page.configure({ accountIds: ['personal'], entities: [entity] });
    doc.body.append(page.element);
    page.start(); await settle();
    dom.button(page.element, 'Add event').fire('click'); await settle();
    const pageSave = [...page.element.querySelectorAll('button')].find(button => button.textContent === 'Save event');
    assert.ok(pageSave);
    assert.equal(pageSave.disabled, false, 'the authenticated Communication page retains its existing editor');
    page.stop();
  });
  await check('owner event creation checks conflicts inline without requiring a review', async () => {
    const { fixtureDom, settle } = require('./helpers/native-widget-dom.cjs');
    for (const language of ['en', 'nl']) for (const mode of ['overlap', 'clear', 'unavailable', 'stall-fetch', 'stall-body']) {
      const dom = fixtureDom(), win = dom.globals.window, doc = dom.document, calls = [];
      let releaseRead, readSignal;
      doc.documentElement = doc.createElement('html'); doc.documentElement.lang = language;
      win.FrostCalendarConfig = require('../public/js/frost/calendarConfig');
      win.location = { origin: 'http://fixture.invalid' }; win.navigator = { language };
      win.crypto = require('node:crypto').webcrypto;
      win.getComputedStyle = () => ({ getPropertyValue: () => '' });
      win.matchMedia = () => ({ matches: false });
      win.MutationObserver = class { observe() {} disconnect() {} };
      win.addEventListener = () => {};
      const create = doc.createElement;
      doc.createElement = tag => {
        const element = create(tag);
        if (tag === 'iframe') element.contentWindow = { postMessage() {} };
        if (tag === 'dialog') {
          element.open = false;
          element.showModal = () => { element.open = true; };
          element.close = () => { element.open = false; element.fire('close'); };
        }
        return element;
      };
      const conversation = '00000000-0000-4000-8000-000000000101';
      const entity = calendarEntityId('calendar-one', 'microsoft', 'personal');
      const fetch = async (url, init) => {
        if (url === '/api/communication/accounts') return { ok: true, json: async () => ({ accounts: [] }) };
        const input = JSON.parse(init.body); calls.push({ url, input });
        if (url.endsWith('/approval/context')) return { ok: true, json: async () => ({
          conversationId: conversation, language, turnRef: 'a'.repeat(64),
        }) };
        const base = { source: 'athena-communication-calendar', provider: 'microsoft',
          accountId: 'personal', operation: input.operation, complete: true, checkedAt: new Date().toISOString() };
        if (input.operation === 'calendars') return { ok: true, json: async () => ({ ...base,
          calendars: [{ id: 'calendar-one', entityId: entity, name: 'Fixture', canEdit: true }] }) };
        if (input.operation === 'events') {
          if (mode === 'unavailable') throw new Error('fixture unavailable');
          const events = { ...base, events: mode === 'clear' ? [] : [{
            status: 'confirmed', start: { dateTime: input.start }, end: { dateTime: input.end },
          }] };
          if (mode.startsWith('stall')) {
            readSignal = init.signal;
            const pending = new Promise(resolve => { releaseRead = resolve; });
            if (mode === 'stall-fetch') return pending;
            return { ok: true, json: () => pending };
          }
          return { ok: true, json: async () => events };
        }
        assert.equal(input.operation, 'create');
        assert.equal(url, '/api/communication/calendar');
        assert.equal(Object.hasOwn(input.event, 'location'), false);
        assert.equal(Object.hasOwn(input.event, 'attendees'), false);
        return { ok: true, json: async () => ({ ...base, verified: true }) };
      };
      const { createCalendarWidget } = dom.load('calendarWidget.js', ['createCalendarWidget']);
      const widget = createCalendarWidget({ document: doc, window: win, fetch, conversation: () => conversation,
        conversationContext: () => ({ id: conversation, generation: 1 }), randomUUID: () => conversation });
      widget.configure({ accountIds: ['personal'], entities: [entity] });
      doc.body.append(widget.element); widget.start(); await settle();
      dom.button(widget.element, 'Add event').fire('click'); await settle();
      const dialog = [...widget.element.querySelectorAll('dialog')].find(item => item.open);
      const form = dialog.querySelector('form'), inputs = form.querySelectorAll('input');
      inputs[0].value = 'Fixture'; inputs[2].value = '2027-01-01T10:00'; inputs[3].value = '2027-01-01T11:00';
      assert.equal([...dialog.querySelectorAll('button')].some(button => /Review Microsoft|Microsoft-wijziging bekijken/.test(button.textContent)), false);
      form.fire('submit'); await settle();
      if (mode.startsWith('stall')) {
        assert.equal(calls.filter(call => call.input.operation === 'create').length, 0);
        const deadline = [...dom.timers.values()].find(timer => timer.delay === 2000);
        assert.ok(deadline, 'the conflict check has a two-second deadline');
        deadline.callback(); await settle();
        assert.equal(readSignal.aborted, true);
      }
      assert.equal(calls.filter(call => call.input.operation === 'create').length, 1);
      assert.ok(calls.findIndex(call => call.input.operation === 'events') < calls.findIndex(call => call.input.operation === 'create'));
      assert.match(dialog.textContent, language === 'en' ? /Event created/ : /Afspraak gemaakt/);
      if (mode !== 'clear') assert.match(dialog.textContent, mode === 'overlap'
        ? language === 'en' ? /another event in this calendar overlaps/ : /andere afspraak in deze agenda overlapt/
        : language === 'en' ? /conflicts in this calendar could not be checked/ : /conflicten in deze agenda konden niet worden gecontroleerd/);
      form.fire('submit'); await settle();
      assert.equal(calls.filter(call => call.input.operation === 'create').length, 1);
      if (mode.startsWith('stall')) {
        const late = { source: 'athena-communication-calendar', provider: 'microsoft', accountId: 'personal',
          operation: 'events', complete: true, checkedAt: new Date().toISOString(), events: [] };
        releaseRead(mode === 'stall-fetch' ? { ok: true, json: async () => late } : late);
        await settle();
        assert.equal(calls.filter(call => call.input.operation === 'create').length, 1);
        assert.match(dialog.textContent, language === 'en' ? /could not be checked/ : /konden niet worden gecontroleerd/);
      }
      widget.stop();
    }
  });
  await check('verified attendee-free edits and deletions use one step', async () => {
    const { fixtureDom, settle } = require('./helpers/native-widget-dom.cjs');
    for (const language of ['en', 'nl']) for (const operation of ['edit', 'delete']) {
      const dom = fixtureDom(), win = dom.globals.window, doc = dom.document, listeners = {}, calls = [];
      doc.documentElement = doc.createElement('html'); doc.documentElement.lang = language;
      win.FrostCalendarConfig = require('../public/js/frost/calendarConfig');
      win.location = { origin: 'http://fixture.invalid' }; win.navigator = { language };
      win.crypto = require('node:crypto').webcrypto;
      win.getComputedStyle = () => ({ getPropertyValue: () => '' });
      win.matchMedia = () => ({ matches: false });
      win.MutationObserver = class { observe() {} disconnect() {} };
      win.addEventListener = (name, listener) => { listeners[name] = listener; };
      const create = doc.createElement;
      doc.createElement = tag => {
        const element = create(tag);
        if (tag === 'iframe') element.contentWindow = { postMessage() {} };
        if (tag === 'dialog') {
          element.open = false;
          element.showModal = () => { element.open = true; };
          element.close = () => { element.open = false; element.fire('close'); };
        }
        return element;
      };
      const conversation = '00000000-0000-4000-8000-000000000101';
      const entity = calendarEntityId('calendar-one', 'microsoft', 'personal');
      const fetch = async (url, init) => {
        if (url === '/api/communication/accounts') return { ok: true, json: async () => ({ accounts: [] }) };
        const input = JSON.parse(init.body); calls.push({ url, input });
        if (url.endsWith('/approval/context')) return { ok: true, json: async () => ({
          conversationId: conversation, language, turnRef: 'a'.repeat(64),
        }) };
        const base = { source: 'athena-communication-calendar', provider: 'microsoft',
          accountId: 'personal', operation: input.operation, complete: true, checkedAt: new Date().toISOString() };
        if (input.operation === 'calendars') return { ok: true, json: async () => ({ ...base,
          calendars: [{ id: 'calendar-one', entityId: entity, name: 'Fixture', canEdit: true }] }) };
        if (input.operation === 'event') return { ok: true, json: async () => ({ ...base, event: {
          id: 'event-one', revision: 'W/"revision-one"', canEdit: true, oneStepEligible: true,
          summary: 'Fixture', start: { dateTime: '2027-01-01T10:00:00Z' }, end: { dateTime: '2027-01-01T11:00:00Z' },
        } }) };
        if (input.operation === 'events') return { ok: true, json: async () => ({ ...base, events: [{
          id: 'event-one', status: 'confirmed', start: { dateTime: input.start }, end: { dateTime: input.end },
        }] }) };
        assert.equal(input.operation, operation === 'edit' ? 'update' : 'delete');
        assert.equal(url, '/api/communication/calendar');
        return { ok: true, json: async () => ({ ...base, verified: true }) };
      };
      const { createCalendarWidget } = dom.load('calendarWidget.js', ['createCalendarWidget']);
      const widget = createCalendarWidget({ document: doc, window: win, fetch, conversation: () => conversation,
        conversationContext: () => ({ id: conversation, generation: 1 }), randomUUID: () => conversation });
      widget.configure({ accountIds: ['personal'], entities: [entity] });
      doc.body.append(widget.element); widget.start(); await settle();
      const frame = widget.element.querySelector('iframe'), port = { postMessage() {}, close() {} };
      listeners.message({ source: frame.contentWindow, origin: 'null',
        data: { channel: 'frost-calendar', nonce: frame.src.split('#')[1] }, ports: [port] });
      port.onmessage({ data: { type: 'selected', calendarId: entity, eventId: 'event-one' } });
      dom.button(widget.element, operation === 'edit' ? 'Edit selected event' : 'Delete selected event').fire('click');
      await settle();
      const dialog = [...widget.element.querySelectorAll('dialog')].find(item => item.open);
      const form = dialog.querySelector('form');
      assert.equal([...dialog.querySelectorAll('button')].some(button => /Review Microsoft|Microsoft-wijziging bekijken/.test(button.textContent)), false);
      form.fire('submit'); await settle();
      const write = operation === 'edit' ? 'update' : 'delete';
      assert.equal(calls.filter(call => call.input.operation === write).length, 1);
      assert.equal(calls.filter(call => call.input.operation === 'events').length, operation === 'edit' ? 1 : 0);
      assert.match(dialog.textContent, operation === 'edit'
        ? language === 'en' ? /Event updated/ : /Afspraak gewijzigd/
        : language === 'en' ? /Event deleted/ : /Afspraak verwijderd/);
      assert.doesNotMatch(dialog.textContent, /overlaps|overlapt/);
      form.fire('submit'); await settle();
      assert.equal(calls.filter(call => call.input.operation === write).length, 1);
      widget.stop();
    }
  });
  await check('Microsoft widget reviews exact updates without activating owner confirmation', async () => {
    const { fixtureDom, settle } = require('./helpers/native-widget-dom.cjs');
    const { createCommunicationCalendarService } = require('../lib/communicationCalendar');
    const planner = createCommunicationCalendarService({ accounts: {} });
    for (const language of ['en', 'nl']) {
      const dom = fixtureDom(), win = dom.globals.window, doc = dom.document, listeners = {}, calls = [];
      doc.documentElement = doc.createElement('html'); doc.documentElement.lang = language;
      win.FrostCalendarConfig = require('../public/js/frost/calendarConfig');
      win.location = { origin: 'http://fixture.invalid' }; win.navigator = { language };
      win.crypto = require('node:crypto').webcrypto;
      win.getComputedStyle = () => ({ getPropertyValue: () => '' });
      win.matchMedia = () => ({ matches: false });
      win.MutationObserver = class { observe() {} disconnect() {} };
      win.addEventListener = (name, listener) => { listeners[name] = listener; };
      const create = doc.createElement;
      doc.createElement = tag => {
        const element = create(tag);
        if (tag === 'iframe') element.contentWindow = { postMessage() {} };
        if (tag === 'dialog') {
          element.open = false;
          element.showModal = () => { element.open = true; };
          element.close = () => { element.open = false; element.fire('close'); };
        }
        return element;
      };
      const conversation = '00000000-0000-4000-8000-000000000101', turnRef = 'a'.repeat(64);
      const entity = calendarEntityId('calendar-one', 'microsoft', 'personal');
      let generation = 1, mismatch = false, oversized = false, wrongRevision = false;
      let delayReview = false, releaseReview, executionAvailable = false;
      const currentEvent = { id: 'event-one', revision: 'W/"revision-one"', canEdit: true,
        summary: 'Existing fixture', location: '', description: '',
        start: { dateTime: '2027-01-01T10:00:00Z' }, end: { dateTime: '2027-01-01T11:00:00Z' } };
      const fetch = async (url, init) => {
        if (url === '/api/communication/accounts') return { ok: true, json: async () => ({ accounts: [] }) };
        const input = JSON.parse(init.body);
        if (url.startsWith('/api/frost/calendar/approval/')) calls.push({ url, input });
        if (url.endsWith('/approval/context')) return { ok: true, json: async () => ({ conversationId: conversation, language, turnRef }) };
        if (url.endsWith('/approval/review')) {
          if (delayReview) await new Promise(resolve => { releaseReview = resolve; });
          const args = { accountId: input.accountId, provider: 'microsoft', calendarId: input.calendarId,
            operation: input.operation, eventId: input.eventId || null, event: input.event || null, revision: input.revision || null };
          const write = planner.microsoftWritePlan(input);
          if (wrongRevision) write.headers['If-Match'] = 'wrong-revision';
          if (oversized) write.body.extra = 'x'.repeat(1024 * 1024);
          return { ok: true, json: async () => ({ reviewId: '00000000-0000-4000-8000-000000000202',
            language, receiptExecutionAvailable: executionAvailable,
            origin: { widget: 'calendar', conversationId: conversation, language, turnRef: mismatch ? 'b'.repeat(64) : turnRef, reviewHash: 'c'.repeat(64), execution: executionAvailable },
            action: { actionId: '00000000-0000-4000-8000-000000000203', tool: `calendar.${input.operation}`, args },
            calendar: { id: input.calendarId, name: 'Fixture calendar' },
            existing: input.operation === 'update' ? currentEvent : null,
            reviewSource: { format: input.operation === 'update' ? 'microsoft-event-v1' : 'microsoft-create-v1',
              mutationScope: 'event', ...(input.operation === 'update' ? { event: currentEvent } : {}),
              write } }) };
        }
        if (url.endsWith('/approval/decision') || url.endsWith('/approval/dispatch')) {
          assert.fail('The owner action must not be simulated by this fixture');
        }
        if (input.operation === 'event') return { ok: true, json: async () => ({ source: 'athena-communication-calendar',
          operation: 'event', provider: 'microsoft', accountId: input.accountId, complete: true,
          checkedAt: new Date().toISOString(), event: currentEvent }) };
        assert.equal(input.operation, 'calendars', 'no provider mutation may be requested');
        return { ok: true, json: async () => ({ source: 'athena-communication-calendar',
          operation: 'calendars', provider: 'microsoft', accountId: input.accountId, complete: true,
          checkedAt: new Date().toISOString(), calendars: [{ id: 'calendar-one', entityId: entity,
            name: 'Fixture calendar', canEdit: true }] }) };
      };
      const { createCalendarWidget } = dom.load('calendarWidget.js', ['createCalendarWidget']);
      const widget = createCalendarWidget({ document: doc, window: win, fetch, conversation: () => conversation,
        conversationContext: () => ({ id: conversation, generation }), randomUUID: () => conversation });
      widget.configure({ accountIds: ['personal'], entities: [entity] });
      doc.body.append(widget.element); widget.start(); await settle();
      const frame = widget.element.querySelector('iframe'), port = { postMessage() {}, close() {} };
      listeners.message({ source: frame.contentWindow, origin: 'null',
        data: { channel: 'frost-calendar', nonce: frame.src.split('#')[1] }, ports: [port] });
      const open = async () => {
        port.onmessage({ data: { type: 'selected', calendarId: entity, eventId: 'event-one' } });
        dom.button(widget.element, 'Edit selected event').fire('click'); await settle();
        const dialog = [...widget.element.querySelectorAll('dialog')].find(item => item.open);
        const form = dialog.querySelector('form'), inputs = form.querySelectorAll('input');
        inputs[0].value = '<script>fixture</script>'; inputs[2].value = '2027-01-01T10:00'; inputs[3].value = '2027-01-01T11:00';
        return { dialog, form, inputs };
      };
      const find = (root, text) => [...root.querySelectorAll('button')].find(button => button.textContent === text);
      const inspect = language === 'en' ? 'Review Microsoft change' : 'Microsoft-wijziging bekijken';
      const decision = language === 'en' ? 'Record approval only' : 'Alleen goedkeuring vastleggen';
      const apply = language === 'en' ? 'Confirm and apply change' : 'Wijziging bevestigen en uitvoeren';
      let { dialog, form, inputs } = await open();
      assert.equal(dialog.querySelector('header').getAttribute('aria-label'), language === 'en'
        ? 'Move window. Use Alt and arrow keys.' : 'Venster verplaatsen. Gebruik Alt en de pijltjestoetsen.');
      inputs[1].checked = true; inputs[1].fire('change');
      inputs[2].value = '2027-01-01'; inputs[3].value = '2027-01-01';
      const beforeInvalid = calls.length;
      find(dialog, inspect).fire('click'); await settle();
      assert.equal(calls.length, beforeInvalid, 'equal all-day dates cannot be submitted for review');
      inputs[1].checked = false; inputs[1].fire('change');
      inputs[2].value = '2027-01-01T10:00'; inputs[3].value = '2027-01-01T11:00';
      find(dialog, inspect).fire('click'); await settle();
      assert.equal(find(dialog, decision), undefined);
      assert.equal(find(dialog, apply), undefined, 'an unavailable action has no confirmation control');
      assert.equal(find(dialog, language === 'en' ? 'Alleen goedkeuring vastleggen' : 'Record approval only'), undefined);
      assert.match(dialog.textContent, /<script>fixture<\/script>/);
      assert.equal(dialog.querySelector('script'), null, 'provider text is never interpreted as HTML');
      assert.match(dialog.textContent, language === 'en' ? /cannot be approved/ : /niet worden goedgekeurd/);
      assert.equal(calls.some(call => call.url.endsWith('/dispatch')), false);
      inputs[0].value = 'Changed'; form.fire('input');
      assert.equal(dialog.querySelector('dl'), null, 'editing retires the displayed review');
      mismatch = true; find(dialog, inspect).fire('click'); await settle();
      assert.equal(find(dialog, decision), undefined, 'a changed owner turn cannot be approved');
      mismatch = false; oversized = true; find(dialog, inspect).fire('click'); await settle();
      assert.equal(find(dialog, decision), undefined, 'oversized provider data cannot be silently truncated');
      oversized = false;
      dialog.close();
      port.onmessage({ data: { type: 'selected', calendarId: entity, eventId: 'event-one' } });
      dom.button(widget.element, 'Edit selected event').fire('click'); await settle();
      dialog = [...widget.element.querySelectorAll('dialog')].find(item => item.open);
      wrongRevision = true; find(dialog, inspect).fire('click'); await settle();
      assert.equal(find(dialog, decision), undefined, 'a changed conditional revision cannot be approved');
      wrongRevision = false;
      find(dialog, inspect).fire('click'); await settle();
      assert.equal(find(dialog, decision), undefined, 'an unavailable update cannot be approved');
      assert.match(dialog.textContent, /event-one/);
      assert.match(dialog.textContent, language === 'en' ? /may notify attendees/ : /kan deelnemers informeren/);
      assert.match(dialog.textContent, /If-Match/);
      dialog.close(); delayReview = true;
      ({ dialog } = await open()); find(dialog, inspect).fire('click'); await settle();
      assert.equal(typeof releaseReview, 'function');
      generation++; listeners['snfx:native-conversation-changed']();
      releaseReview(); await settle();
      assert.equal(dialog.open, false);
      assert.equal(find(dialog, decision), undefined, 'a late review cannot survive a conversation switch');
      assert.equal(calls.some(call => call.url.endsWith('/dispatch')), false);
      delayReview = false; executionAvailable = true;
      ({ dialog } = await open()); find(dialog, inspect).fire('click'); await settle();
      assert.ok(find(dialog, apply));
      const saveAfterReview = find(dialog, language === 'en' ? 'Save event' : 'Afspraak opslaan');
      assert.ok(saveAfterReview);
      assert.equal(saveAfterReview.disabled, false, 'saving is enabled only after a successful executable review');
      assert.match(dialog.textContent, language === 'en' ? /will apply this exact change/ : /deze exacte wijziging/);
      assert.equal(calls.some(call => /\/(?:decision|dispatch)$/.test(call.url)), false);
      widget.stop();
    }
  });
  await check('Refresh rediscovers partial failures and missing selections without rewriting saved configuration', async () => {
    const { fixtureDom, settle } = require('./helpers/native-widget-dom.cjs');
    const first = calendarEntityId('first'), second = calendarEntityId('second', 'google');
    for (const mode of ['failure', 'missing']) for (const entities of [[second], [first, second]]) {
      const dom = fixtureDom(), win = dom.globals.window, doc = dom.document, listeners = {}, posts = [], calls = [];
      doc.documentElement = doc.createElement('html'); doc.documentElement.lang = 'en';
      win.FrostCalendarConfig = require('../public/js/frost/calendarConfig');
      win.location = { origin: 'http://fixture.invalid' }; win.navigator = { language: 'en' };
      win.crypto = require('node:crypto').webcrypto;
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
      let recovered = false;
      const { createCalendarWidget } = dom.load('calendarWidget.js', ['createCalendarWidget']);
      const widget = createCalendarWidget({ document: doc, window: win, fetch: async (url, init) => {
        if (url === '/api/communication/accounts') return { ok: true, json: async () => ({ accounts: [] }) };
        const request = JSON.parse(init.body); calls.push(request);
        if (!recovered && mode === 'failure' && request.provider === 'google') {
          throw new Error('Synthetic Google discovery failure.');
        }
        return { ok: true, json: async () => ({
          source: request.provider === 'google' ? 'openclaw-google' : 'openclaw-m365',
          operation: request.operation, complete: true, checkedAt: new Date().toISOString(),
          ...(request.operation === 'events' ? { events: [] } : {
            defaultEntityId: calendarEntityId('me'), calendars: request.provider === 'google'
              ? recovered ? [{ id: 'second', entityId: second, name: 'Second' }] : []
              : [{ id: 'first', entityId: first, name: 'First' }],
          }),
        }) };
      } });
      widget.configure({ sources: ['outlook', 'google'], entities });
      const saved = JSON.stringify(widget.config());
      doc.body.append(widget.element); widget.start(); await settle();
      const frame = widget.element.querySelector('iframe');
      const port = { postMessage: data => posts.push(data), close() {} };
      listeners.message({ source: frame.contentWindow, origin: 'null', ports: [port],
        data: { channel: 'frost-calendar', nonce: frame.src.split('#')[1] } });
      const send = data => port.onmessage({ data });
      const status = widget.element.querySelector('.frost-native-message');
      assert.equal(status.dataset.state, 'error', 'missing selected calendars must stay visibly unavailable');
      if (mode === 'failure') assert.match(status.textContent, /Synthetic Google discovery failure/);
      if (entities.includes(first)) {
        await send({ type: 'configured', configurationId: posts.findLast(post => post.type === 'configure').configurationId });
        await send({ type: 'read', requestId: 1, entityId: first, start: input.start, end: input.end });
        assert.equal(status.dataset.state, 'error', 'a successful source read must not conceal partial discovery');
        await send({ type: 'selected', calendarId: first, eventId: 'fixture-event' });
        assert.equal(status.dataset.state, 'error', 'selecting an available event must retain the partial-failure notice');
      }
      recovered = true;
      widget.voice('Refresh calendar'); await settle();
      assert.equal(calls.filter(call => call.operation === 'calendars').length, 4,
        'Refresh must rediscover when another provider succeeded, including before any renderer is configured');
      assert(posts.findLast(post => post.type === 'configure').calendars.some(calendar => calendar.entityId === second));
      assert.equal(JSON.stringify(widget.config()), saved, 'recovery must preserve the saved configuration');
      await send({ type: 'read', requestId: 2, entityId: second, start: input.start, end: input.end });
      assert.equal(status.dataset.state, 'ready', 'recovered discovery clears the partial-failure notice');
      assert(posts.some(post => post.type === 'result' && post.requestId === 2 && !post.error));
      widget.stop();
      assert.equal(dom.timers.size, 0);
    }
  });
  await check('router logs native denial, enforces enabled state and closes the Gateway', async () => {
    const serverSource = fs.readFileSync(path.join(__dirname, '../server.js'), 'utf8');
    assert.match(serverSource, /app\.use\('\/api\/frost\/calendar', requireAuth, verifyCsrfUnsafe, createCalendarRouter/);
    let stopped = 0, failures = 0, enabled = true, methods = ['tools.invoke'];
    let nativeReceipt = { ok: false, error: { message: 'SENSITIVE_PROVIDER_ERROR' } };
    const app = express(); app.use(express.json());
    app.use('/calendar', createCalendarRouter({ enabled: () => enabled,
      connect: async () => ({ methods, stop: () => stopped++,
        request: async () => nativeReceipt }),
      onError: () => failures++ }));
    const server = app.listen(0, '127.0.0.1'); await new Promise(resolve => server.once('listening', resolve));
    const base = 'http://127.0.0.1:' + server.address().port;
    try {
      const send = body => fetch(base + '/calendar', { method: 'POST',
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      const response = await send(input);
      assert.equal(response.status, 503); assert.doesNotMatch(await response.text(), /SENSITIVE_PROVIDER_ERROR/);
      assert.equal(stopped, 1); assert.equal(failures, 1);
      nativeReceipt = receipt('list_events', [], { ok: false, code: 'credential_reauthorization_required' });
      const recovery = await send(input), recoveryBody = await recovery.json();
      assert.equal(recovery.status, 503); assert.equal(recoveryBody.code, 'microsoft-calendar-recovery-required');
      assert.match(recoveryBody.message, /Recover Microsoft access/);
      nativeReceipt = { ok: false, toolName: 'exec', error: { code: 'not_found', message: 'SENSITIVE_PROVIDER_ERROR' } };
      const google = await send({ ...input, provider: 'google' }), googleBody = await google.json();
      assert.equal(google.status, 503); assert.equal(googleBody.code, 'google-calendar-tool-unavailable');
      assert.doesNotMatch(googleBody.message, /SENSITIVE_PROVIDER_ERROR/);
      assert.match(googleBody.message, /Install and enable the native snfx-calendar plugin/);
      methods = [GOOGLE_READ_METHOD];
      nativeReceipt = { source: 'google-calendar', operation: 'events', items: [], truncated: false };
      const connected = await send({ ...input, provider: 'google', calendarId: 'fixture#calendar' });
      assert.equal(connected.status, 200);
      const connectedBody = await connected.json();
      assert.equal(connectedBody.source, 'openclaw-google'); assert.equal(connectedBody.complete, true);
      assert.deepEqual(connectedBody.events, []);
      enabled = false; assert.equal((await send(input)).status, 403); assert.equal(stopped, 4);
    } finally { await new Promise(resolve => server.close(resolve)); }
  });
  if (process.argv.includes('--browser-layout')) {
    await check('calendar frame grows with docked and floating panels in a browser', async () => {
      const { chromium } = require('playwright-core');
      const browser = await chromium.launch({ headless: true,
        ...(process.env.BROWSER_EXECUTABLE_PATH ? { executablePath: process.env.BROWSER_EXECUTABLE_PATH } : {}) });
      try {
        const page = await browser.newPage({ viewport: { width: 1200, height: 1000 } });
        await page.setContent('<!doctype html><html><body></body></html>');
        for (const file of ['frost-command-center.css', 'frost-media.css', 'frost-native-widgets.css', 'frost-widget-controls.css']) {
          await page.addStyleTag({ content: fs.readFileSync(path.join(__dirname, '../public/ui/styles', file), 'utf8') });
        }
        for (const mode of ['is-docked-sized', 'frost-media-float']) {
          const measurements = await page.evaluate(mode => {
            document.body.innerHTML = `<section class="frost-cc-panel frost-cc-widget frost-native-widget frost-calendar-widget ${mode}"
              style="width: 500px; height: 600px"><h2 class="frost-cc-widget-heading frost-cc-title">Calendar</h2>
              <div class="frost-calendar-content"><div class="frost-native-toolbar">Controls</div>
              <p class="frost-native-message">Ready</p><div class="frost-calendar-host">
              <iframe class="frost-calendar-frame"></iframe></div></div></section>`;
            const panel = document.querySelector('section'), frame = document.querySelector('iframe');
            const first = frame.getBoundingClientRect().height;
            panel.style.display = 'block';
            const withoutFlex = frame.getBoundingClientRect().height;
            panel.style.removeProperty('display');
            panel.style.height = '700px';
            const second = frame.getBoundingClientRect().height;
            panel.style.height = '500px';
            const smaller = frame.getBoundingClientRect().height;
            panel.classList.add('is-minimized');
            return { first, withoutFlex, second, smaller, minimized: getComputedStyle(panel).display };
          }, mode);
          assert.ok(measurements.first > 350, `${mode}: frame must fill the initial panel`);
          assert.ok(measurements.first - measurements.withoutFlex > 100, `${mode}: control must reproduce the unfixed layout`);
          assert.ok(measurements.second - measurements.first > 90, `${mode}: frame must grow when the panel grows`);
          assert.ok(measurements.first - measurements.smaller > 90, `${mode}: frame must shrink when the panel shrinks`);
          assert.notEqual(measurements.minimized, 'flex', `${mode}: minimized layout stays unchanged`);
        }
      } finally { await browser.close(); }
    });
  }
  console.log(`Calendar: ${checks} focused checks passed.`);
}
main().catch(error => { console.error(error); process.exitCode = 1; });
