'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const express = require('express');
const profiles = require('../public/js/frost/wakeProfiles');
const { inspectWakeModel, MAX_WAKE_MODEL_BYTES } = require('../lib/wakeModel');
const { createWakeProfilesRouter } = require('../lib/wakeProfilesRouter');
const { createWakeCommunicationBrief } = require('../lib/wakeCommunicationBrief');
const { sanitiseWakeWordReport } = require('../lib/wakeWordReport');

function ciResponse(states, hasNextPage = false) {
  return { data: { repository: { pullRequests: { pageInfo: { hasNextPage }, nodes: states.map(state => ({
    commits: { nodes: [{ commit: { statusCheckRollup: state ? { state } : null } }] },
  })) } } } };
}

function integer(value) {
  const bytes = [];
  do {
    let byte = value % 128;
    value = Math.floor(value / 128);
    if (value) byte |= 128;
    bytes.push(byte);
  } while (value);
  return Buffer.from(bytes);
}
function wakePlaybackHelpers(source) {
  return ['_pauseSpeechTrigger', '_restoreSpeechTrigger', '_gateCaptureForPlayback'].map(name => {
    const match = source.match(new RegExp(`^  ${name}\\([^\\n]*\\) \\{[\\s\\S]*?^  \\}`, 'm'));
    assert.ok(match, `Missing VoiceController.${name}`);
    return match[0];
  }).join(',');
}
function scalar(number, value) { return Buffer.concat([integer(number * 8), integer(value)]); }
function field(number, value) {
  const buffer = Buffer.isBuffer(value) ? value : Buffer.from(value);
  return Buffer.concat([integer(number * 8 + 2), integer(buffer.length), buffer]);
}
const message = (...values) => Buffer.concat(values);
function tensorInfo(name, dimensions) {
  return message(field(1, name), field(2, field(1, message(scalar(1, 1),
    field(2, message(...dimensions.map(dimension => field(1, scalar(1, dimension)))))))));
}
function modelFixture({ context = 16, external = false, operation = 'ReduceMean' } = {}) {
  const mean = message(field(1, 'features'), field(2, 'mean'), field(4, operation),
    field(5, message(field(1, 'keepdims'), scalar(3, 0), scalar(20, 2))));
  const sigmoid = message(field(1, 'mean'), field(2, 'probability'), field(4, 'Sigmoid'));
  const graph = message(field(1, mean), field(1, sigmoid), field(2, 'wake-fixture'),
    field(11, tensorInfo('features', [1, context, 96])), field(12, tensorInfo('probability', [])),
    ...(external ? [field(5, message(field(8, 'weights'),
      field(13, message(field(1, 'location'), field(2, 'weights.data'))), scalar(14, 1)))] : []));
  return message(scalar(1, 9), field(2, 'Athena fixture'), field(7, graph), field(8, scalar(2, 13)));
}

test('wake cards preserve literal identity substitutions, phrase specificity and independent variants', () => {
  const config = profiles.normalize(profiles.defaults());
  assert.equal(profiles.matchProfile('Hey Nova, what is new?', config.profiles, 'Nova').profileId, 'briefing');
  assert.equal(profiles.matchProfile('hello NOVA!', config.profiles, 'Nova').profileId, 'ready');
  assert.equal(profiles.matchProfile('noval', config.profiles, 'Nova'), null);
  config.profiles = config.profiles.filter(profile => profile.id !== 'welcome');
  assert.equal(profiles.matchProfile('Hey Nova', config.profiles, 'Nova'), null);
  const profile = config.profiles[1];
  assert.notEqual(profiles.selectResponse(profile, 10, {}, () => 0).text,
    profiles.selectResponse(profile, 10, {}, () => 0.99).text);
  assert.equal(profiles.render('Hello {name}, I am {assistant}', { name: '$& <b>', assistant: '$`' }),
    'Hello $& <b>, I am $`');
});

test('wake speech uses a capped full briefing and a shorter subsequent greeting', () => {
  const full = profiles.compactWakeSpeech('briefing',
    'Good morning, Reader.', 'Review the recent email: Project update.',
    'Next calendar item: Planning at 2026-01-02T09:00:00Z.',
    'Review 7 open tasks.', 'Review 4 open pull requests.',
    'Review 2 requested reviews.', 'Unrelated extra sentence.');
  assert.equal(full.split(/(?<=[.!?])\s+/).length, 5);
  assert.equal(full.split(/\s+/).length <= profiles.FULL_WAKE_MAX_WORDS, true);
  assert.doesNotMatch(full, /Unrelated extra sentence/);

  const short = profiles.compactWakeSpeech('short',
    'Good morning, Reader.', 'Ready when you are.');
  assert.equal(short.split(/\s+/).length <= profiles.SHORT_WAKE_MAX_WORDS, true);
  assert.doesNotMatch(short, /GitHub/);

  const balanced = profiles.compactWakeSpeech('briefing',
    'Greeting. GitHub update one. GitHub update two. GitHub update three.',
    'Mail update. Calendar update. Task update.');
  assert.deepEqual(balanced.split(/(?<=[.!?])\s+/),
    ['Greeting.', 'Mail update.', 'GitHub update one.', 'Calendar update.', 'GitHub update two.']);
});

test('assembled wake brief caps actual mixed-source items without parsing their punctuation', () => {
  const github = ['Fix failing PRs.', 'Review requests.', 'Open pull requests.'];
  const communication = ['Email: Dr. Smith replied.', 'Calendar: 9 a.m. meeting.', 'Review open tasks.'];
  const result = profiles.assembleWakeBrief('Good morning.', github, communication);
  assert.equal(result.itemCount, 5);
  assert.equal(result.text, 'Good morning. Email: Dr. Smith replied. Fix failing PRs. Calendar: 9 a.m. meeting. Review requests. Review open tasks.');
  assert.doesNotMatch(result.text, /Open pull requests/);
  assert.deepEqual(profiles.assembleWakeBrief('Hello.', [], []), { text: 'Hello.', itemCount: 0 });
  assert.deepEqual(profiles.assembleWakeBrief('', [], github), {
    text: github.join(' '), itemCount: 3,
  });
  const bounded = profiles.assembleWakeBrief('Hello.', ['x '.repeat(100), 'Fits.'], []);
  assert.equal(bounded.itemCount, 1);
  assert.equal(bounded.text, 'Hello. Fits.');
});

test('wake speech uses Amsterdam local time and normalizes dates, ranges, counts and abbreviations', () => {
  const now = Date.parse('2026-12-13T21:05:00Z');
  assert.equal(profiles.wakeHour(now), 22);
  assert.equal(profiles.formatWakeDateTime('2026-12-14T07:00:00Z', now),
    'tomorrow at 8:00 in the morning');
  assert.equal(profiles.formatWakeDateTime('2026-12-15T14:00:00Z', now),
    'on Tuesday at 3:00 in the afternoon');
  assert.equal(profiles.formatWakeDateTime('2026-12-14T08:00:00', now), '');
  const text = profiles.normalizeWakeSpeech(
    'Dr. Smith: Dec 06 - Dec 12; 15:00; 140 open tasks; 2026-12-14T07:00:00Z.', now);
  assert.match(text, /Doctor Smith: 6 to 12 December/);
  assert.match(text, /3:00 in the afternoon/);
  assert.match(text, /one hundred and forty open tasks/);
  assert.match(text, /tomorrow at 8:00 in the morning/);
  assert.doesNotMatch(text, /2026-|Dec 0|15:00|UTC|Z\b/);
  assert.equal(profiles.normalizeWakeSpeech(text, now), text, 'normalization is idempotent');
  assert.equal(profiles.formatWakeDateTime('2026-07-14T06:00:00Z', Date.parse('2026-07-13T18:00:00Z')),
    'tomorrow at 8:00 in the morning');
});

test('human wake briefing prioritizes calendar, unread mail and open tasks with one closing question', () => {
  const result = profiles.composeHumanWakeBrief('Reader', [
    'Planning is tomorrow at 8:00 in the morning.',
    'You have 10 unread emails, latest Project update.',
    '140 open tasks.',
  ], Date.parse('2026-12-13T21:05:00Z'));
  assert.match(result.text, /^Good evening, Reader\. Planning is tomorrow/);
  assert.match(result.text, /ten unread emails/);
  assert.match(result.text, /one hundred and forty open tasks/);
  assert.match(result.text, /What would you like to focus on\?$/);
  assert.equal((result.text.match(/\?/g) || []).length, 1);
  assert.equal(result.itemCount, 3);
  assert.ok(result.text.split(/\s+/).length <= 38);
});

test('time and verified important updates select replies without fabricating a zero count', () => {
  const profile = { responses: [
    { text: 'fallback', period: 'any', condition: 'always' },
    { text: 'morning', period: 'morning', condition: 'always' },
    { text: 'issues', period: 'any', condition: 'github-issues' },
  ] };
  assert.equal(profiles.selectResponse(profile, 8).text, 'morning');
  assert.equal(profiles.selectResponse(profile, 18).text, 'fallback');
  assert.equal(profiles.selectResponse(profile, 8, { github: { available: false, issueCount: 5 } }).text, 'morning');
  assert.equal(profiles.selectResponse(profile, 8, { github: { available: true, issueCount: 0 } }).text, 'morning');
  assert.equal(profiles.selectResponse(profile, 8, { github: { available: true, issueCount: 5 } }).text, 'issues');
  assert.equal(profiles.selectResponse({ responses: [] }, 8), null);
  assert.deepEqual([4, 5, 11, 12, 16, 17, 21, 22].map(profiles.period),
    ['night', 'morning', 'morning', 'afternoon', 'afternoon', 'evening', 'evening', 'night']);
});

test('configuration rejects duplicate phrases, unsafe model locations, invalid times and unsupported tokens', () => {
  const change = mutate => { const config = profiles.defaults(); mutate(config); return config; };
  for (const config of [
    change(value => { value.modelId = 'https://example.invalid/model.onnx'; }),
    change(value => { value.profiles[1].phrases.push('HEY {assistant}'); }),
    change(value => { value.profiles[0].responses[0].text = '{password}'; }),
    change(value => { value.profiles[0].responses[0].text = 'There are {issueCount} issues'; }),
    change(value => { value.profiles[0].responses[0].period = 'tomorrow'; }),
    change(value => { value.github.repositories = ['owner/repo is:private']; }),
    change(value => { value.github.hours = 0; }),
    change(value => { value.modelProfileId = 'missing'; }),
  ]) assert.throws(() => profiles.normalize(config));
  assert.deepEqual(profiles.normalize({ ...profiles.defaults(), profiles: [], modelProfileId: '' }).profiles, []);
  assert.equal(profiles.invitation(profiles.defaults(), 'wake-word-model', 'Nova'), 'Hey Frost');
  assert.equal(profiles.invitation({ ...profiles.defaults(), modelId: 'custom', modelPhrase: 'Hello computer' },
    'wake-word-model', 'Nova'), 'Hello computer');
  assert.equal(profiles.invitation(profiles.defaults(), 'off', 'Nova'), '');
  const modelId = '00000000-0000-0000-0000-000000000000.onnx';
  assert.equal(sanitiseWakeWordReport({ chunks: 0, modelId }).modelId, modelId);
  assert.equal(sanitiseWakeWordReport({ chunks: 0 }).modelId, null);
});

test('model validation accepts the supported self-contained classifier and rejects incompatible or unsafe containers', () => {
  assert.deepEqual(inspectWakeModel(modelFixture()), { inputName: 'features', outputName: 'probability' });
  for (const buffer of [
    Buffer.from('<html>not an ONNX model</html>'), modelFixture({ context: 8 }),
    modelFixture({ external: true }), modelFixture({ operation: 'Loop' }),
    message(modelFixture(), field(25, Buffer.alloc(0))),
    modelFixture().subarray(0, 40), Buffer.alloc(MAX_WAKE_MODEL_BYTES + 1),
  ]) assert.throws(() => inspectWakeModel(buffer));
});

test('repository fields accept GitHub URLs, deduplicate case-insensitively and reject ambiguous or unsafe input', () => {
  const config = profiles.defaults();
  config.github.repositories = [' https://github.com/Owner/Project.git ', 'owner/project', 'https://github.com/owner/second/'];
  assert.deepEqual(profiles.normalize(config).github.repositories, ['Owner/Project', 'owner/second']);
  for (const value of ['', 'owner/one, owner/two', 'https://example.invalid/owner/repo',
    'https://github.com/owner/repo/issues', 'https://github.com/owner/repo?tab=readme',
    'https://user:password@github.com/owner/repo', 'owner/repo is:private']) {
    assert.throws(() => profiles.repositoryName(value), undefined, value);
  }
  config.github.repositories = Array.from({ length: 6 }, (_, index) => `owner/repo${index}`);
  assert.throws(() => profiles.normalize(config), /GitHub briefing settings/);
});

async function fixture(t, options = {}) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'athena-wake-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const values = new Map([
    ['identity', { userDisplayName: 'Reader', assistantName: 'Nova' }],
    ['settings', { retained: 'preserve', integrations: { retained: 'preserve' } }],
  ]);
  const repository = {
    async get(_scope, key) { return values.has(key) ? structuredClone(values.get(key)) : null; },
    async set(_scope, key, value) {
      if (key === 'wakeModels' && options.failModelWrite) throw new Error('Model catalogue write rejected');
      values.set(key, structuredClone(value));
      return value;
    },
    async setMany(entries) {
      if (options.failSave) throw new Error('Atomic fixture write rejected');
      entries.forEach(entry => {
        const value = structuredClone(entry.value);
        if (options.dropTriggerWrite && entry.key === 'settings') value.integrations.voiceTriggerMode = '';
        values.set(entry.key, value);
      });
    },
  };
  const app = express();
  app.use(express.json());
  app.use('/voice', createWakeProfilesRouter({
    repository, uploadsDir: directory, uploadMountCheck: () => ({ ok: true }),
    requireAuth(req, res, next) {
      if (req.headers.authorization !== 'fixture') return res.status(401).json({ error: 'Sign in' });
      req.session = { username: 'fixture' };
      next();
    },
    verifyCsrf(req, res, next) {
      if (req.headers['x-csrf-token'] !== 'fixture') return res.status(403).json({ error: 'CSRF rejected' });
      next();
    },
    readGithubCredentials: options.readGithubCredentials || (() => ({ token: 'fixture', repository: 'owner/repo' })),
    readCommunicationBrief: options.readCommunicationBrief,
    fetchImpl: options.fetchImpl || (async () => { throw new Error('Unexpected external request'); }),
  }));
  const server = await new Promise(resolve => {
    const listening = app.listen(0, '127.0.0.1', () => resolve(listening));
  });
  t.after(() => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }));
  const origin = `http://127.0.0.1:${server.address().port}/voice`;
  async function request(url, init = {}) {
    const response = await fetch(origin + url, {
      ...init, headers: { Authorization: 'fixture', 'X-CSRF-Token': 'fixture', ...init.headers },
    });
    return { status: response.status, data: await response.json() };
  }
  async function save(config, extra = {}) {
    return request('/admin/config', { method: 'PUT', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ config, triggerMode: 'speech-then-confirm', preListenerSilenceMs: '', ...extra }) });
  }
  return { request, save, values, directory, app, origin };
}

test('wake greeting logs only validated correlation and response status', async t => {
  const f = await fixture(t);
  const lines = [];
  const original = console.log;
  console.log = (...args) => { if (String(args[0]).startsWith('[WAKE]')) lines.push(args); };
  try {
    const id = '00000000-0000-4000-8000-000000000001';
    const response = await f.request(`/greeting?profile=briefing&hour=14&mode=briefing&wakeRunId=${id}`);
    assert.equal(response.status, 200);
    assert.equal(lines.length, 2);
    assert.equal(lines[0][0], '[WAKE] greeting requested');
    assert.deepEqual(JSON.parse(lines[0][1]), { runId: id, mode: 'briefing' });
    assert.deepEqual(JSON.parse(lines[1][1]), { runId: id, mode: 'briefing', status: 200 });
    assert.doesNotMatch(JSON.stringify(lines), /Reader|Nova|fixture/);
    lines.length = 0;
    await f.request('/greeting?profile=briefing&hour=14&mode=briefing&wakeRunId=private-tripwire');
    assert.equal(lines.length, 0);
    await f.request(`/greeting?profile=briefing&hour=14&mode=private-tripwire&wakeRunId=${id}`);
    assert.equal(lines.length, 0);
  } finally { console.log = original; }
});

test('live wake sources count all task lists, sample mail honestly and read every connected calendar', async () => {
  const calls = [];
  const read = createWakeCommunicationBrief({
    now: () => Date.parse('2026-01-02T00:00:00Z'),
    accounts: { list: async () => [
      { id: 'one', capabilities: ['mail', 'calendar', 'todo'] },
      { id: 'two', capabilities: ['mail', 'calendar'] },
    ] },
    mail: { async execute(input, { signal }) {
      assert.equal(input.operation, 'list'); assert.ok(signal);
      return { messages: [{ subject: 'Subject ' + input.accountId }], nextCursor: 'another-page' };
    } },
    calendar: { async execute(input) {
      calls.push(input);
      if (input.operation === 'calendars') return { complete: true, calendars: [{ id: 'calendar' }] };
      assert.equal(input.operation, 'events');
      return { complete: true, events: [
        { summary: input.accountId, start: { date: input.accountId === 'one' ? '2026-01-04' : '2026-01-03' } },
        { summary: 'Cancelled', status: 'cancelled', start: { date: '2026-01-03' } },
      ] };
    } },
    todo: { async countIncomplete(accountId, signal) {
      assert.equal(accountId, 'one'); assert.ok(signal);
      return { complete: true, count: 7, listCount: 2 };
    } },
    onError(details) { assert.fail(JSON.stringify(details)); },
  });
  const result = await read(new AbortController().signal);
  assert.equal(result.sources.mail.sampledMessages, 2);
  assert.equal(result.sources.mail.more, true);
  assert.equal(result.sources.calendar.calendarCount, 2);
  assert.equal(result.sources.calendar.eventCount, 2);
  assert.equal(result.sources.calendar.upcoming[0].title, 'two');
  assert.equal(result.sources.openLoops.count, 7);
  assert.equal(result.sources.openLoops.listCount, 2);
  assert.match(result.text, /^two is tomorrow\./);
  assert.match(result.text, /at least two unread emails, latest Subject one/);
  assert.match(result.text, /seven open tasks/);
  assert.equal(result.items.length, 3);
  assert.equal(result.text, result.items.join(' '));
  assert.ok(calls.every(input => ['calendars', 'events', 'lists', 'snapshot'].includes(input.operation)));
  assert.equal(calls.find(input => input.operation === 'events').end, '2026-01-09T00:00:00.000Z');
});

test('wake sources distinguish an empty calendar from failed mail and incomplete task reads', async () => {
  const errors = [];
  const read = createWakeCommunicationBrief({
    accounts: { list: async () => [{ id: 'one', capabilities: ['mail', 'calendar', 'todo'] }] },
    mail: { execute: async () => { throw new Error('PRIVATE_PROVIDER_DETAIL'); } },
    calendar: { execute: async input => input.operation === 'calendars'
      ? { complete: true, calendars: [{ id: 'calendar' }] } : { complete: true, events: [] } },
    todo: { countIncomplete: async () => { throw new Error('PRIVATE_PROVIDER_DETAIL'); } },
    onError: details => errors.push(details),
  });
  const result = await read(new AbortController().signal);
  assert.equal(result.sources.mail.available, false);
  assert.equal(result.sources.calendar.available, true);
  assert.equal(result.sources.calendar.eventCount, 0);
  assert.deepEqual(result.sources.openLoops, { available: false });
  assert.equal(result.text, '');
  assert.deepEqual(result.items, []);
  assert.equal(errors.length, 2);
  assert.doesNotMatch(JSON.stringify({ result, errors }), /PRIVATE_PROVIDER_DETAIL/);
});

test('communication briefing is authenticated and disabling Communication never reads connected sources', async t => {
  let calls = 0;
  const errors = [];
  const read = createWakeCommunicationBrief({
    enabled: () => false,
    accounts: { list: async () => { calls++; return []; } },
    onError: details => errors.push(details),
  });
  const f = await fixture(t, { readCommunicationBrief: read });
  assert.equal((await f.request('/communication-briefing', { headers: { Authorization: '' } })).status, 401);
  const result = await f.request('/communication-briefing');
  assert.equal(result.status, 200);
  assert.equal(result.data.source, 'athena-wake-communication');
  assert.ok(Object.values(result.data.sources).every(source => source.available === false));
  assert.equal(calls, 0);
  assert.equal(errors.length, 3);
  assert.doesNotMatch(result.data.text, /\b0\b/);
});

test('saved wake preferences select the spoken card and prevent disabled source reads', async t => {
  const calls = [];
  const read = createWakeCommunicationBrief({
    accounts: { list: async () => [{ id: 'one', capabilities: ['mail', 'calendar', 'todo'] }] },
    mail: { execute: async () => { calls.push('mail'); return { messages: [{ subject: 'Fixture' }] }; } },
    calendar: { execute: async () => { calls.push('calendar'); throw new Error('disabled'); } },
    todo: { countIncomplete: async () => { calls.push('todo'); throw new Error('disabled'); } },
  });
  const f = await fixture(t, { readCommunicationBrief: read });
  const config = profiles.defaults();
  config.profiles[0].responses = [{ text: 'Custom hello, {name}.', period: 'any', condition: 'always' }];
  config.communication = { calendar: false, mail: true, openLoops: false };
  assert.equal((await f.save(config)).status, 200);
  assert.deepEqual((await f.request('/config')).data.config.communication, config.communication);
  const greeting = await f.request('/greeting?profile=welcome&hour=14');
  assert.equal(greeting.data.greeting, 'Custom hello, Reader.');
  const brief = await f.request('/communication-briefing');
  assert.deepEqual(calls, ['mail']);
  assert.match(brief.data.text, /unread email/);
  assert.equal(brief.data.sources.calendar.disabled, true);

  config.communication.mail = false;
  config.profiles[0].responses = [];
  assert.equal((await f.save(config)).status, 200);
  assert.equal((await f.request('/greeting?profile=welcome&hour=14')).data.greeting, '');
  await f.request('/communication-briefing');
  assert.deepEqual(calls, ['mail']);
  const old = profiles.defaults();
  delete old.communication;
  assert.deepEqual(profiles.normalize(old).communication, { calendar: true, mail: true, openLoops: true });
  assert.throws(() => profiles.normalize({ ...old, communication: { mail: 'false' } }), /Communication briefing/);
});

test('saved Admin preferences drive displayed and spoken wake output', async t => {
  const reads = [];
  const f = await fixture(t, { readCommunicationBrief: createWakeCommunicationBrief({
    accounts: { list: async () => [{ id: 'one', capabilities: ['mail', 'calendar', 'todo'] }] },
    mail: { execute: async () => { reads.push('mail'); return { messages: [{ subject: 'Fixture' }] }; } },
    calendar: { execute: async () => { reads.push('calendar'); throw new Error('disabled'); } },
    todo: { countIncomplete: async () => { reads.push('todo'); throw new Error('disabled'); } },
  }) });
  const config = profiles.defaults();
  config.communication = { calendar: false, mail: true, openLoops: false };
  config.profiles[0].responses = [{ text: 'Personal greeting, {name}.', period: 'any', condition: 'always' }];
  assert.equal((await f.save(config)).status, 200);
  const frost = fs.readFileSync(path.join(__dirname, '../public/js/frost/Frost.js'), 'utf8');
  const wake = frost.match(/  function openWakePanel\(profileId\) \{[\s\S]*?\n  \}/)[0];
  const displayed = [], spoken = [];
  let task;
  const panel = { classList: { add() {}, contains() { return true; } } };
  const context = {
    panel, orb: { style: {} }, URLSearchParams, console, setStatus() {},
    appendMessageToChat(_panel, _role, text) { displayed.push(text); },
    window: { FrostWakeProfiles: profiles, _frostStartWakeConversation: async () => true },
    voiceController: { greet(resolve) {
      task = resolve().then(text => { if (text) spoken.push(text); });
      return task;
    } },
    sharedFetchWithDeadline: async (_fn, url) => {
      const response = await f.request(url.replace('/api/instance/voice', ''));
      return { ok: response.status === 200, data: response.data };
    },
  };
  const open = vm.runInNewContext(wake + '\nopenWakePanel;', context);
  open('welcome');
  await task;
  assert.deepEqual(spoken, displayed);
  assert.match(spoken[0], /^Personal greeting, Reader\./);
  assert.doesNotMatch(spoken[0], /unread email/);
  assert.deepEqual(reads, []);
  config.profiles[0].responses = [];
  assert.equal((await f.save(config)).status, 200);
  open('welcome');
  await task;
  assert.equal(spoken.length, 1);
  assert.equal(displayed.length, 1);
  assert.deepEqual(reads, []);
});

test('wake uses selected time and GitHub variants, and never substitutes an unconfigured reply', async t => {
  for (const scenario of [
    { hour: 9, issues: 3, expected: 'Dr. Reader, Nova: 3 issues in owner/repo over 24 hours (morning); 15:00, 10 tasks.' },
    { hour: 15, issues: 3, expected: 'Afternoon Reader.' },
    { hour: 9, issues: 0, expected: 'Morning fallback Reader.' },
    { hour: 9, fail: true, expected: 'Morning fallback Reader.' },
    { hour: 23, issues: 3, expected: '' },
    { hour: 9, fail: true, conditionalOnly: true, expected: '' },
    { hour: 9, issues: 3, profile: 'missing', error: true },
  ]) {
    const f = await fixture(t, {
      readGithubCredentials: () => ({ repository: 'owner/repo' }),
      fetchImpl: async url => {
        if (scenario.fail) throw new Error('Fixture GitHub unavailable');
        const parsed = new URL(url);
        if (parsed.pathname.startsWith('/repos/')) return { ok: true, json: async () => [{ number: 1 }] };
        if (parsed.pathname === '/graphql') return { ok: true, json: async () => ciResponse([]) };
        return { ok: true, json: async () => ({ total_count: scenario.issues, incomplete_results: false }) };
      },
    });
    const config = profiles.defaults();
    config.github = { enabled: true, repositories: ['owner/repo'], hours: 24 };
    config.profiles[0].responses = [
      { period: 'morning', condition: 'github-issues',
        text: 'Dr. {name}, {assistant}: {issueCount} issues in {repositories} over {hours} hours ({timeOfDay}); 15:00, 10 tasks.' },
      ...scenario.conditionalOnly ? [] : [
        { period: 'morning', condition: 'always', text: 'Morning fallback {name}.' },
        { period: 'afternoon', condition: 'always', text: 'Afternoon {name}.' },
      ],
    ];
    assert.equal((await f.save(config)).status, 200);
    const frost = fs.readFileSync(path.join(__dirname, '../public/js/frost/Frost.js'), 'utf8');
    const wake = frost.match(/  function openWakePanel\(profileId\) \{[\s\S]*?\n  \}/)[0];
    const displayed = [], spoken = [], statuses = [], requests = [];
    let task;
    const context = {
      panel: { classList: { add() {}, contains() { return true; } } },
      orb: { style: {} }, URLSearchParams, console: { error() {}, info() {} },
      Date: class extends Date { getHours() { return scenario.hour; } },
      setStatus: status => statuses.push(status),
      appendMessageToChat(_panel, _role, text) { displayed.push(text); },
      window: { FrostWakeProfiles: profiles, _frostStartWakeConversation: async () => true },
      voiceController: { greet(resolve) {
        task = resolve().then(text => { if (text) spoken.push(text); });
        return task;
      } },
      sharedFetchWithDeadline: async (_fn, url) => {
        requests.push(url);
        assert.match(url, /^\/api\/instance\/voice\/greeting\?/);
        const response = await f.request(url.replace('/api/instance/voice', ''));
        return { ok: response.status === 200, data: response.data };
      },
    };
    vm.runInNewContext(wake + '\nopenWakePanel;', context)(scenario.profile || 'welcome');
    if (scenario.error) {
      await assert.rejects(task, /Configured wake reply could not be loaded/);
      assert.equal(statuses.at(-1), 'Wake greeting unavailable');
    } else {
      await task;
      assert.deepEqual(spoken, scenario.expected ? [scenario.expected] : []);
      assert.deepEqual(displayed, spoken);
    }
    assert.equal(requests.length, 1);
    if (scenario.error) assert.deepEqual([...spoken, ...displayed], []);
  }
});

test('model files use the real session guard before public static admission without a startup forward reference', async t => {
  const f = await fixture(t);
  const uploaded = await f.request('/admin/models', { method: 'POST',
    headers: { 'Content-Type': 'application/octet-stream', 'X-Upload-Name': 'private.onnx' },
    body: modelFixture() });
  const source = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  const admission = source.match(/^app\.use\('\/uploads\/wake',[^\n]+$/m);
  assert.ok(admission);
  assert.ok(admission.index < source.indexOf('app.use(express.static('));
  f.app.use('/uploads/wake', (req, _res, next) => {
    if (req.headers.authorization === 'fixture') req.session = { authenticated: true, createdAt: Date.now() };
    next();
  });
  require('node:vm').runInNewContext(admission[0], {
    app: f.app, sessionGuard: require('../lib/sessionGuard'),
  });
  f.app.use('/uploads', express.static(f.directory));
  const url = new URL(uploaded.data.model.url, f.origin);
  assert.equal((await fetch(url)).status, 401);
  const authenticated = await fetch(url, { headers: { Authorization: 'fixture' } });
  assert.equal(authenticated.status, 200);
  assert.equal(Buffer.from(await authenticated.arrayBuffer()).compare(modelFixture()), 0);
});

test('authenticated settings save/readback is atomic and preserves unrelated identity/integration state', async t => {
  const f = await fixture(t);
  assert.equal((await f.request('/config', { headers: { Authorization: '' } })).status, 401);
  assert.equal((await f.request('/admin/config', { method: 'PUT', headers: { 'X-CSRF-Token': '' } })).status, 403);
  const config = profiles.defaults();
  config.profiles.pop();
  const saved = await f.save(config, { triggerMode: 'off', preListenerSilenceMs: '700' });
  assert.equal(saved.status, 200);
  assert.deepEqual(saved.data.config, config);
  const loaded = await f.request('/config');
  assert.equal(loaded.data.triggerMode, 'off');
  assert.equal(loaded.data.preListenerSilenceMs, '700');
  assert.equal(f.values.get('settings').integrations.retained, 'preserve');
  assert.equal(f.values.get('identity').assistantName, 'Nova');
  assert.equal((await f.save(config, { preListenerSilenceMs: '199' })).status, 400);
  assert.equal((await f.save(config, { triggerMode: 'invalid' })).status, 400);
  const rejected = await fixture(t, { failSave: true });
  assert.equal((await rejected.save(config)).status, 500);
  assert.equal(rejected.values.has('wakeProfiles'), false);
  const mismatched = await fixture(t, { dropTriggerWrite: true });
  assert.equal((await mismatched.save(config, { triggerMode: 'wake-word-model' })).status, 500);
});

test('models upload durably, cannot be forged or deleted while active, and can be removed after switching back', async t => {
  const f = await fixture(t);
  assert.equal((await f.request('/admin/models', { method: 'POST',
    headers: { 'Content-Type': 'application/octet-stream', 'X-Upload-Name': 'wrong.onnx' },
    body: Buffer.from('not a model') })).status, 400);
  const uploaded = await f.request('/admin/models', { method: 'POST',
    headers: { 'Content-Type': 'application/octet-stream', 'X-Upload-Name': 'custom.onnx' },
    body: modelFixture() });
  assert.equal(uploaded.status, 201);
  const model = uploaded.data.model;
  const modelPath = path.join(f.directory, 'wake', model.id);
  assert.equal(fs.readFileSync(modelPath).compare(modelFixture()), 0);
  const config = { ...profiles.defaults(), modelId: model.id, modelPhrase: 'Hello computer' };
  const changed = Buffer.from(modelFixture());
  changed[changed.length - 1] ^= 1;
  fs.writeFileSync(modelPath, changed);
  assert.equal((await f.save(config)).status, 409);
  assert.equal(f.values.has('wakeProfiles'), false, 'A changed file must not be activated');
  fs.unlinkSync(modelPath);
  assert.equal((await f.save(config)).status, 409);
  fs.writeFileSync(modelPath, modelFixture());
  assert.equal((await f.save(config, { triggerMode: 'wake-word-model' })).status, 200);
  assert.equal((await f.request('/config')).data.model.id, model.id);
  assert.equal((await f.request('/admin/models/' + model.id, { method: 'DELETE' })).status, 409);
  assert.equal((await f.save({ ...config, modelId: '00000000-0000-0000-0000-000000000000.onnx' })).status, 400);
  assert.equal((await f.save(profiles.defaults())).status, 200);
  assert.equal((await f.request('/admin/models/' + model.id, { method: 'DELETE' })).status, 200);
  assert.equal(fs.existsSync(path.join(f.directory, 'wake', model.id)), false);
});

test('failed file or catalogue deletion retains a discoverable, retryable model entry', async t => {
  const options = {};
  const f = await fixture(t, options);
  const uploaded = await f.request('/admin/models', { method: 'POST',
    headers: { 'Content-Type': 'application/octet-stream', 'X-Upload-Name': 'retry.onnx' },
    body: modelFixture() });
  const id = uploaded.data.model.id, file = path.join(f.directory, 'wake', id);
  fs.unlinkSync(file);
  fs.mkdirSync(file);
  assert.equal((await f.request('/admin/models/' + id, { method: 'DELETE' })).status, 500);
  assert.equal(f.values.get('wakeModels').length, 1, 'A retained file must not disappear from the catalogue');
  fs.rmdirSync(file);
  fs.writeFileSync(file, modelFixture());
  options.failModelWrite = true;
  assert.equal((await f.request('/admin/models/' + id, { method: 'DELETE' })).status, 500);
  assert.equal(fs.existsSync(file), false);
  assert.equal(f.values.get('wakeModels').length, 1);
  options.failModelWrite = false;
  assert.equal((await f.request('/admin/models/' + id, { method: 'DELETE' })).status, 200);
  assert.equal(f.values.get('wakeModels').length, 0);
});

test('GitHub greetings are opt-in, read-only, scoped, bounded and do not count pull requests as new issues', async t => {
  let calls = 0, credentialReads = 0;
  const searches = [];
  const f = await fixture(t, {
    readGithubCredentials: () => { credentialReads++; return { token: 'fixture', repository: 'owner/repo' }; },
    fetchImpl: async (url, options) => {
    calls++;
    const parsed = new URL(url);
    assert.equal(parsed.origin, 'https://api.github.com');
    assert.equal(options.headers.Authorization, 'Bearer fixture');
    assert.ok(options.signal instanceof AbortSignal);
    if (parsed.pathname === '/graphql') {
      assert.equal(options.method, 'POST');
      const body = JSON.parse(options.body);
      assert.match(body.query, /pullRequests\(first: 50, states: OPEN\)/);
      assert(['first', 'second'].includes(body.variables.name));
      return { ok: true, json: async () => ciResponse(body.variables.name === 'first'
        ? ['FAILURE', 'SUCCESS', 'SUCCESS', 'PENDING'] : ['FAILURE', 'SUCCESS', 'SUCCESS']) };
    }
    assert.equal(options.method, undefined);
    assert.equal(options.body, undefined);
    if (parsed.pathname.startsWith('/repos/')) {
      assert.match(parsed.pathname, /^\/repos\/owner\/(?:first|second)\/issues$/);
      assert.equal(parsed.searchParams.get('per_page'), '1');
      return { ok: true, json: async () => [{ number: 1 }] };
    }
    if (parsed.pathname === '/user') return { ok: true, json: async () => ({ login: 'reader' }) };
    const query = parsed.searchParams.get('q');
    searches.push(query);
    assert.match(query, /^repo:owner\/first repo:owner\/second /);
    if (query.includes('review-requested:')) assert.match(query, /review-requested:reader/);
    if (query.includes('assignee:')) {
      assert.match(query, /assignee:reader/);
      if (!/ is:(?:issue|pr) /.test(query)) return { ok: false, status: 422 };
      return { ok: true, json: async () => ({ total_count: query.includes('is:issue') ? 3 : 4,
        incomplete_results: false }) };
    }
    return { ok: true, json: async () => ({ total_count: 7, incomplete_results: false }) };
  } });
  const config = profiles.defaults();
  assert.equal((await f.request('/greeting?profile=briefing&hour=9')).status, 200);
  assert.equal(calls, 0);
  config.github = { enabled: true, repositories: ['owner/first', 'owner/second'], hours: 12 };
  assert.equal((await f.save(config)).status, 200);
  const result = await f.request('/greeting?profile=briefing&hour=9');
  assert.equal(result.status, 200);
  assert.match(result.data.text, /last 12 hours: 7/);
  assert.deepEqual(result.data.github.repositories, ['owner/first', 'owner/second']);
  await f.request('/greeting?profile=briefing&hour=10');
  assert.match(result.data.text, /Fix 7 pull requests with failing commit status/);
  assert.match(result.data.text, /Fix 2 failing CI checks/);
  assert.match(result.data.text, /Complete 7 requested reviews/);
  assert.equal(searches.length, 6);
  assert(searches.some(query => /is:issue is:open created:>=/.test(query)));
  assert(searches.some(query => /is:pr is:open$/.test(query)));
  assert(searches.some(query => /is:pr is:open status:failure$/.test(query)));
  assert(searches.some(query => /is:pr is:open review-requested:reader$/.test(query)));
  assert(searches.some(query => /is:issue is:open assignee:reader$/.test(query)));
  assert(searches.some(query => /is:pr is:open assignee:reader$/.test(query)));
  assert.equal(calls, 11, 'Concurrent/repeated wakes reuse the bounded GitHub evidence');
  const welcome = await f.request('/greeting?profile=welcome&hour=9');
  assert.match(welcome.data.text, /last 12 hours: 7/, 'Enabling briefings must also work with the default wake card');
  const subsequent = await f.request('/greeting?profile=welcome&hour=9&mode=short');
  assert.doesNotMatch(subsequent.data.text, /GitHub|pull requests|review requests|assigned items/i);
  assert.equal(subsequent.data.github, null);
  const before = credentialReads;
  await f.request('/greeting?profile=ready&hour=9');
  assert.equal(credentialReads, before, 'Unconditional cards must not enter the briefing path, even with cached data');
  assert.equal(calls, 11, 'Unconditional cards do not make contextual requests');
  assert.equal((await f.request('/greeting?profile=welcome&hour=24')).status, 400);
});

test('GitHub briefing excludes empty repositories and never sends an unscoped search', async t => {
  for (const active of [true, false]) {
    const calls = [];
    const f = await fixture(t, { fetchImpl: async (url, options) => {
      const parsed = new URL(url);
      calls.push(parsed);
      if (parsed.pathname === '/repos/owner/active/issues') {
        return { ok: true, json: async () => active ? [{ number: 1 }] : [] };
      }
      if (parsed.pathname === '/repos/owner/empty/issues') return { ok: true, json: async () => [] };
      if (parsed.pathname === '/user') return { ok: true, json: async () => ({ login: 'reader' }) };
      if (parsed.pathname === '/graphql') {
        assert.equal(JSON.parse(options.body).variables.name, 'active');
        return { ok: true, json: async () => ciResponse(['SUCCESS']) };
      }
      assert.equal(parsed.pathname, '/search/issues');
      assert.match(parsed.searchParams.get('q'), /^repo:owner\/active /);
      assert.doesNotMatch(parsed.searchParams.get('q'), /owner\/empty/);
      return { ok: true, json: async () => ({ total_count: 1, incomplete_results: false }) };
    } });
    const config = profiles.defaults();
    config.github = { enabled: true, repositories: ['owner/active', 'owner/empty'], hours: 24 };
    await f.save(config);
    const result = await f.request('/greeting?profile=briefing&hour=9');
    assert.deepEqual(result.data.github.repositories, active ? ['owner/active'] : []);
    assert.equal(result.data.github.issueCount, active ? 1 : 0);
    if (!active) assert.equal(calls.length, 2, 'Only repository access checks run when both are empty');
  }
});

test('a failed assigned issue or pull-request count never produces a partial assignment total', async t => {
  for (const failedKind of ['issue', 'pr']) {
    const f = await fixture(t, { fetchImpl: async url => {
      const parsed = new URL(url);
      if (parsed.pathname === '/graphql') return { ok: true, json: async () => ciResponse(['SUCCESS']) };
      if (parsed.pathname.startsWith('/repos/')) return { ok: true, json: async () => [{ number: 1 }] };
      if (parsed.pathname === '/user') return { ok: true, json: async () => ({ login: 'reader' }) };
      const query = parsed.searchParams.get('q');
      if (query.includes('assignee:') && query.includes(`is:${failedKind} `)) return { ok: false, status: 403 };
      return { ok: true, json: async () => ({ total_count: 1, incomplete_results: false }) };
    } });
    const config = profiles.defaults();
    config.github.enabled = true;
    await f.save(config);
    const greeting = await f.request('/greeting?profile=briefing&hour=9');
    assert.equal(greeting.status, 200);
    assert.equal(greeting.data.github, null);
    assert.equal(greeting.data.warning, 'GitHub unavailable.');
    assert.doesNotMatch(greeting.data.text, /\d+ assigned items/);
  }
});

test('public repositories work without credentials and Admin checks validate unsaved settings without persisting them', async t => {
  let calls = 0;
  const f = await fixture(t, {
    readGithubCredentials: () => ({}),
    fetchImpl: async (url, options) => {
      calls++;
      assert.equal(options.headers.Authorization, undefined, 'Never send an empty bearer token');
      const parsed = new URL(url);
      if (parsed.pathname === '/graphql') return { ok: false, status: 403 };
      assert.equal(options.body, undefined);
      if (parsed.pathname === '/repos/owner/public/issues') return { ok: true, json: async () => [{ number: 1 }] };
      assert.equal(parsed.pathname, '/search/issues');
      assert.match(parsed.searchParams.get('q'), /^repo:owner\/public /);
      return { ok: true, json: async () => ({ total_count: 2, incomplete_results: false }) };
    },
  });
  const github = { enabled: true, repositories: ['https://github.com/owner/public'], hours: 24 };
  const check = () => f.request('/admin/github/check', { method: 'POST',
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ github }) });
  const result = await check();
  assert.equal(result.status, 200);
  assert.equal(result.data.github.issueCount, 2);
  assert.deepEqual(result.data.github.repositories, ['owner/public']);
  assert.equal(f.values.has('wakeProfiles'), false, 'A diagnostic must not save the form');
  await check();
  assert.equal(calls, 10, 'An explicit check must bypass a previously cached success');
  await f.save({ ...profiles.defaults(), github });
  const greeting = await f.request('/greeting?profile=briefing&hour=9');
  assert.match(greeting.data.text, /last 24 hours: 2/);
  assert.equal(greeting.data.warning, null);
  assert.match(greeting.data.text, /Review 2 open pull requests/);
  assert.doesNotMatch(greeting.data.text, /unavailable/);
  assert.equal(calls, 10);
});

test('GitHub access diagnostics retain authentication guards and give actionable failures without partial success', async t => {
  for (const [status, message] of [
    [401, /token is invalid or expired/],
    [403, /read-only Issues permission/],
    [404, /owner\/private.*Private repositories need a token/],
    [422, /Check the repository name/],
    [429, /rate limit resets/],
    [503, /Try again later/],
  ]) {
    let searches = 0;
    const f = await fixture(t, { fetchImpl: async url => {
      if (new URL(url).pathname === '/repos/owner/public/issues') return { ok: true, json: async () => [] };
      if (new URL(url).pathname === '/search/issues') searches++;
      return { ok: false, status };
    } });
    const config = profiles.defaults();
    config.github = { enabled: true, repositories: ['owner/public', 'owner/private'], hours: 24 };
    const init = { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ github: config.github }) };
    assert.equal((await f.request('/admin/github/check', { ...init,
      headers: { ...init.headers, Authorization: '' } })).status, 401);
    assert.equal((await f.request('/admin/github/check', { ...init,
      headers: { ...init.headers, 'X-CSRF-Token': '' } })).status, 403);
    const result = await f.request('/admin/github/check', init);
    assert.equal(result.status, 400);
    assert.match(result.data.error, message);
    assert.equal(result.data.github, undefined);
    assert.equal(searches, 0, 'Never accept a partial aggregate count when a selected repository is inaccessible');
    await f.save(config);
    const greeting = await f.request('/greeting?profile=briefing&hour=9');
    assert.equal(greeting.data.github, null);
    assert.equal(greeting.data.warning, 'GitHub unavailable.');
  }
});

test('CI read is bounded and partial failures do not suppress PRs, reviews or the brief', async t => {
  for (const response of [
    { ok: false, status: 403 },
    { ok: true, json: async () => ciResponse(['FAILURE', null], true) },
  ]) {
    const f = await fixture(t, { fetchImpl: async url => {
      const parsed = new URL(url);
      if (parsed.pathname === '/graphql') return response;
      if (parsed.pathname.startsWith('/repos/')) return { ok: true, json: async () => [{ number: 1 }] };
      if (parsed.pathname === '/user') return { ok: true, json: async () => ({ login: 'reader' }) };
      const query = parsed.searchParams.get('q');
      if (query.includes('status:failure')) return { ok: false, status: 403 };
      if (query.includes('assignee:')) return { ok: true,
        json: async () => ({ total_count: 1, incomplete_results: false }) };
      return { ok: true, json: async () => ({ total_count: 2, incomplete_results: false }) };
    } });
    const config = profiles.defaults();
    config.github.enabled = true;
    await f.save(config);
    const greeting = await f.request('/greeting?profile=briefing&hour=9');
    assert.equal(greeting.status, 200);
    assert.match(greeting.data.text, /Complete 2 requested reviews/);
    assert.match(greeting.data.text, /Work on 2 assigned GitHub items/);
    assert.equal(greeting.data.github.ciChecks.incomplete, true);
    assert.equal(greeting.data.github.ciChecks.failing, response.ok ? 1 : 0);
  }
});

test('GitHub checks reject invalid configuration and redact unexpected internal failures', async t => {
  const f = await fixture(t, { readGithubCredentials: () => ({}) });
  const check = github => f.request('/admin/github/check', { method: 'POST',
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ github }) });
  const github = profiles.defaults().github;
  assert.match((await check(github)).data.error, /Add a briefing repository/);
  const invalid = await check({ ...github, repositories: ['owner/repo is:private'] });
  assert.equal(invalid.status, 400);
  assert.match(invalid.data.error, /owner\/repository/);
  const broken = await fixture(t, { readGithubCredentials() { throw new Error('Private credential-store diagnostic'); } });
  const internal = await broken.request('/admin/github/check', { method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ github: { ...github, repositories: ['owner/repo'] } }) });
  assert.equal(internal.status, 500);
  assert.doesNotMatch(internal.data.error, /Private credential-store diagnostic/);
});

test('a failed or incomplete important-update check is spoken as unavailable, never as zero', async t => {
  for (const fetchImpl of [
    async () => { throw new Error('Fixture unavailable'); },
    async url => ({ ok: true, json: async () => new URL(url).pathname.startsWith('/repos/')
      ? [{ number: 1 }] : { total_count: 0, incomplete_results: true } }),
  ]) {
    const f = await fixture(t, { fetchImpl });
    const config = profiles.defaults();
    config.github.enabled = true;
    await f.save(config);
    const response = await f.request('/greeting?profile=briefing&hour=14');
    assert.equal(response.status, 200);
    assert.match(response.data.text, /GitHub unavailable\./);
    assert.equal(response.data.github, null);
    assert.doesNotMatch(response.data.text, /issues.*: 0/);
  }
});

test('every wake opens a new conversation and speaks only the configured reply without an acknowledgement', async () => {
  const frost = fs.readFileSync(path.join(__dirname, '../public/js/frost/Frost.js'), 'utf8');
  const voice = fs.readFileSync(path.join(__dirname, '../public/js/frost/VoiceController.js'), 'utf8');
  const wake = frost.match(/  function openWakePanel\(profileId\) \{[\s\S]*?\n  \}/);
  const greet = voice.match(/^  async greet\(resolveGreeting\) \{[\s\S]*?^  \}/m);
  assert(wake && greet, 'The shipped wake and speech entry points must be exercised');
  const greetImpl = vm.runInNewContext(`({${greet[0]}}).greet`);
    const spoken = [];
    const wakeTraces = [];
    const openLogs = [];
    let sessions = 0;
    let task;
    const controller = {
      beginConversation() { this.conversationActive = true; },
      _pauseTriggerSources() {}, _setState() {},
      speak(text, options) { spoken.push(text); wakeTraces.push(options?.wakeTrace); },
      greet(resolve) { task = greetImpl.call(this, resolve); return task; },
    };
    const context = {
      panel: null, orb: null, URLSearchParams,
      console: { ...console, info(...args) { openLogs.push(args); } }, setStatus() {},
      window: { FrostWakeProfiles: profiles, FrostPersona: { userName: () => 'Reader' },
        SNFXNativeAgentModeEnabled: true,
        _frostStartWakeConversation: async current => { assert.equal(current(), true); sessions++; return true; },
        SNFXAcknowledgements: { select() { assert.fail('wake must not choose an acknowledgement'); } },
        crypto: { randomUUID: () => `00000000-0000-4000-8000-${String(sessions + 1).padStart(12, '0')}` } },
      VOICE_CONFIG: { WAKE_PROFILES: profiles.defaults() },
      voiceController: controller,
      sharedFetchWithDeadline: async (_fn, url) => {
        if (url.includes('/greeting?')) return { ok: true, data: { greeting: 'Custom hello, Reader.', items: [], warning: null } };
        throw new Error(`Wake reply must not request extra source ${url}`);
      },
    };
    const openWakePanel = vm.runInNewContext(wake[0] + '\nopenWakePanel;', context);
    openWakePanel('welcome');
    await task;
    openWakePanel('welcome');
    await task;
    assert.equal(sessions, 2);
    assert.deepEqual(wakeTraces.map(trace => trace.mode), ['briefing', 'briefing']);
    assert.ok(wakeTraces.every(trace => trace.kind === 'briefing'));
    assert.equal(openLogs.filter(row => row[0] === '[WAKE] open').length, 2);
    assert.equal(spoken.length, 2);
    for (const text of spoken) {
      assert.match(text, /^Custom hello, Reader\./);
      assert.equal(text, 'Custom hello, Reader.');
      assert.doesNotMatch(text, /Planning|unread emails|GitHub|calendar|email|tasks/i);
    }
});

test('configured wake reply has no extra item assembly', async () => {
  const frost = fs.readFileSync(path.join(__dirname, '../public/js/frost/Frost.js'), 'utf8');
  const wake = frost.match(/  function openWakePanel\(profileId\) \{[\s\S]*?\n  \}/)[0];
  let task;
  const context = {
    panel: null, orb: null, URLSearchParams, console, setStatus() {},
    appendMessageToChat(_panel, _role, text) { this.displayed = text; },
    window: { FrostWakeProfiles: profiles, _frostStartWakeConversation: async () => true },
    voiceController: { greet(resolve) { task = resolve(); return task; } },
    sharedFetchWithDeadline: async (_fn, url) => {
      assert.ok(url.includes('/greeting?'));
      assert.doesNotMatch(url, /communication-briefing/);
      return { ok: true, data: { greeting: 'Custom hello.', items: ['Do not add this item'],
        warning: 'Do not add this warning' } };
    },
  };
  vm.runInNewContext(wake + '\nopenWakePanel("welcome");', context);
  assert.equal(await task, 'Custom hello.');
});

test('closed or superseded wake lookups cannot display a late reply', async () => {
  const frost = fs.readFileSync(path.join(__dirname, '../public/js/frost/Frost.js'), 'utf8');
  const wake = frost.match(/  function openWakePanel\(profileId\) \{[\s\S]*?\n  \}/)[0];
  for (const ending of ['closed', 'superseded']) {
    let open = false;
    const displayed = [], tasks = [], pending = [];
    const context = {
      panel: { classList: { add() { open = true; }, contains() { return open; } } },
      orb: { style: {} }, URLSearchParams, console, setStatus() {},
      appendMessageToChat(_panel, _role, text) { displayed.push(text); },
      window: { _frostStartWakeConversation: async () => true },
      voiceController: { greet(resolve) {
        const task = resolve(); tasks.push(task); return task;
      } },
      sharedFetchWithDeadline: async () => new Promise(resolve => pending.push(resolve)),
    };
    const openWakePanel = vm.runInNewContext(wake + '\nopenWakePanel;', context);
    openWakePanel('welcome');
    await new Promise(resolve => setImmediate(resolve));
    if (ending === 'closed') open = false;
    else {
      openWakePanel('welcome');
      await new Promise(resolve => setImmediate(resolve));
      pending[1]({ ok: true, data: { greeting: 'Current.', items: [] } });
      assert.equal(await tasks[1], 'Current.');
    }
    pending[0]({ ok: true, data: { greeting: 'Old.', items: [] } });
    assert.equal(await tasks[0], '');
    assert.deepEqual(displayed, ending === 'closed' ? [] : ['Current.']);
  }
});

test('wake fails closed when a fresh conversation cannot be created', async () => {
  const frost = fs.readFileSync(path.join(__dirname, '../public/js/frost/Frost.js'), 'utf8');
  const wake = frost.match(/  function openWakePanel\(profileId\) \{[\s\S]*?\n  \}/)[0];
  for (const bridge of [undefined, async () => false]) {
    let task, fetches = 0, speech = 0;
    const context = {
      panel: null, orb: null, setStatus() {}, console: { error() {} },
      window: { _frostStartWakeConversation: bridge, FrostWakeProfiles: profiles },
      voiceController: {
        greet(resolve) {
          task = resolve().then(() => { speech++; });
          return task;
        },
      },
      sharedFetchWithDeadline() { fetches++; },
    };
    vm.runInNewContext(wake + '\nopenWakePanel("welcome");', context);
    await assert.rejects(task, /conversation/i);
    assert.equal(fetches, 0);
    assert.equal(speech, 0);
  }
});

test('wake greeting lookup makes no communication-source request', async () => {
  const frost = fs.readFileSync(path.join(__dirname, '../public/js/frost/Frost.js'), 'utf8');
  const wake = frost.match(/  function openWakePanel\(profileId\) \{[\s\S]*?\n  \}/)[0];
  let task;
  const context = {
    panel: null, orb: null, URLSearchParams, console: { warn() {}, error() {} }, setStatus() {},
    window: { FrostWakeProfiles: profiles, _frostStartWakeConversation: async () => true },
    voiceController: { greet(resolve) { task = resolve(); return task; } },
    sharedFetchWithDeadline: async (_fn, url) => {
      assert.ok(url.includes('/greeting?'));
      assert.doesNotMatch(url, /communication-briefing/);
      return { ok: true, data: { greeting: 'Custom hello.', items: [], warning: null } };
    },
  };
  vm.runInNewContext(wake + '\nopenWakePanel("welcome");', context);
  assert.equal(await task, 'Custom hello.');
});

test('wake never starts acknowledgement audio while briefing loads', async () => {
  const frost = fs.readFileSync(path.join(__dirname, '../public/js/frost/Frost.js'), 'utf8');
  const voice = fs.readFileSync(path.join(__dirname, '../public/js/frost/VoiceController.js'), 'utf8');
  const wake = frost.match(/  function openWakePanel\(profileId\) \{[\s\S]*?\n  \}/)[0];
  const greet = voice.match(/^  async greet\(resolveGreeting\) \{[\s\S]*?^  \}/m)[0];
  const speak = voice.match(/^  async speak\(text, \{ syncText,[\s\S]*?^  \}/m)[0];
  const flush = async () => { for (let i = 0; i < 4; i++) await new Promise(resolve => setImmediate(resolve)); };
  async function scenario(source, language, muted = false, close = false) {
    const calls = [], audio = [], traces = [];
    let releaseLookup, task;
    const lookup = new Promise(resolve => { releaseLookup = resolve; });
    const config = profiles.defaults();
    class FakeAudio {
      constructor() { audio.push(this); }
      addEventListener() {}
      play() { calls.push('playing'); return Promise.resolve(); }
    }
    const methods = vm.runInNewContext(`({${greet},${speak},${wakePlaybackHelpers(voice)}})`, {
      console: { log() {}, error() {} }, TTS_TIMEOUT_MS: 10000,
      window: { FrostSpeechChunker: {}, FrostSpeechPipeline: {} },
      setTimeout, clearTimeout,
      URL: { createObjectURL: () => 'blob:fixture', revokeObjectURL() {} }, Audio: FakeAudio,
    });
    const controller = {
      ...methods, outputMuted: muted, _speechGeneration: 0,
      config: { TTS_ENDPOINT: '/tts', TTS_MODEL: 'test', VOICE_ID: 'test', SPEECH_SPEED: 1 },
      beginConversation() { this.conversationActive = true; },
      activeTrigger() { return null; },
      _pauseTriggerSources() { calls.push('pause'); },
      _stopRecorder(reason) { calls.push(`stop:${reason}`); this.isRecording = false; },
      _setState() {}, _noteTtsEngine() {}, _cancelHttpBargeInMonitor() {}, _audioEvent() {},
      _markVoiceTiming() {},
      _afterSpeaking() { calls.push('follow-up'); }, _endConversation() { calls.push('end'); },
      _speechText() { return { sanitizeForSpeech: text => text, hasSpeakableText: text => !!text }; },
      _createStreamingSpeech() { throw new Error('wake speech must retain its trace'); },
      _readTtsAudio(response) { return response.blob(); },
      _fetchWithRetry(_url, options) {
        const body = JSON.parse(options.body);
        calls.push(body.input);
        traces.push(body.wakeTrace);
        return Promise.resolve({ ok: true, headers: { get: () => 'audio/wav' },
          blob: async () => ({ size: 1, type: 'audio/wav' }) });
      },
      onError(message) { throw new Error(message); },
      greet(resolve) { task = methods.greet.call(this, resolve); return task; },
    };
    const context = {
      panel: null, orb: null, URLSearchParams, console, setStatus() {}, fetch() {},
      window: { FrostWakeProfiles: profiles, _frostStartWakeConversation: async () => true,
        FrostPersona: { userName: () => 'Reader' },
        SNFXAcknowledgements: { select() { assert.fail('wake must not select an acknowledgement'); } } },
      VOICE_CONFIG: { WAKE_PROFILES: config, WHISPER_LANGUAGE: language },
      voiceController: controller,
      sharedFetchWithDeadline: async (_fetch, url) => {
        calls.push('lookup');
        await lookup;
        assert.ok(url.includes('/greeting?'));
        return { ok: true, data: { greeting: 'Custom hello.', items: [], warning: null } };
      },
    };
    vm.runInNewContext(source + '\nopenWakePanel("welcome");', context);
    await flush();
    assert.equal(calls[0], 'pause');
    assert.equal(audio.length, 0, 'wake must not play an acknowledgement');
    assert.equal(calls.filter(item => item === 'lookup').length, 1);
    if (close) { controller.conversationActive = false; controller._speechGeneration++; }
    if (!close) controller.isRecording = true;
    releaseLookup();
    await flush();
    if (close) {
      await task;
      assert.equal(audio.length, 0, 'closing must suppress a late briefing');
      return;
    }
    assert.equal(audio.length, 1, 'only the briefing reaches playback');
    assert.ok(calls.includes('stop:playback') && calls.includes('playing'),
      'recording and playback events must both be observed');
    assert.ok(calls.indexOf('stop:playback') < calls.indexOf('playing'),
      'active recording must stop before briefing playback');
    assert.equal(controller._playbackCaptureGeneration, 1);
    assert.ok(calls.some(item => typeof item === 'string' && item.includes('Custom hello.')),
      'only the configured wake reply must reach TTS');
    assert.ok(traces.every(trace => trace && trace.runId === null),
      'wake speech stays private when randomUUID is unavailable');
    assert.equal(traces.at(-1).kind, 'briefing');
    assert.equal(audio.at(-1).muted, muted);
    audio.at(-1).onended();
    await task;
    assert.equal(calls.filter(item => item === 'follow-up').length, 1);
  }
  await scenario(wake, 'en');
  await scenario(wake, 'nl');
  await scenario(wake, 'en', true);
  await scenario(wake, 'en', false, true);
});

test('wake playback stays within thirty seconds with bounded timer delay and keeps the eight-second follow-up', async () => {
  const voice = fs.readFileSync(path.join(__dirname, '../public/js/frost/VoiceController.js'), 'utf8');
  const greet = voice.match(/^  async greet\(resolveGreeting\) \{[\s\S]*?^  \}/m)[0];
  const speak = voice.match(/^  async speak\(text, \{ syncText,[\s\S]*?^  \}/m)[0];
  async function scenario(greetSource, { duration = 49.017324, delayMs = 0, muted = false,
    speakOptions } = {}) {
    let audio, timer, timerMs, followUp, ttsBody, timerCleared = false;
    const speechLogs = [];
    class FakeAudio {
      constructor() { audio = this; this.paused = true; this.currentTime = 0; this.listeners = {}; }
      addEventListener(event, callback) { (this.listeners[event] ||= []).push(callback); }
      play() {
        this.paused = false;
        for (const callback of this.listeners.playing || []) callback();
        return Promise.resolve();
      }
      pause() { this.paused = true; }
    }
    const methods = vm.runInNewContext(`({${greetSource},${speak},${wakePlaybackHelpers(voice)}})`, {
      console: { log(...args) { speechLogs.push(args); }, error() {} }, TTS_TIMEOUT_MS: 10000, Audio: FakeAudio,
      URL: { createObjectURL: () => 'blob:fixture', revokeObjectURL() {} },
      setTimeout(fn, ms) { timer = fn; timerMs = ms; return 1; },
      clearTimeout(id) { if (id === 1) timerCleared = true; },
    });
    const controller = {
      ...methods, config: {}, outputMuted: muted, beginConversation() { this.conversationActive = true; },
      activeTrigger() { return null; },
      _pauseTriggerSources() {}, _setState() {}, _noteTtsEngine() {}, _cancelHttpBargeInMonitor() {},
      _armHttpBargeIn() {}, _audioEvent() {}, _markVoiceTiming() {}, _endConversation() {},
      onError(message) { assert.fail(message); },
      _afterSpeaking(seconds) { followUp = seconds; },
      _speechText() { return { sanitizeForSpeech: text => text, hasSpeakableText: () => true }; },
      _readTtsAudio(response) { return response.blob(); },
      _fetchWithRetry: async (_url, options) => {
        ttsBody = JSON.parse(options.body);
        return { ok: true, headers: { get: () => 'audio/wav' },
          blob: async () => ({ size: 1, type: 'audio/wav' }) };
      },
    };
    const greeting = async () => 'Private fixture briefing.';
    greeting.wakeTrace = { runId: '00000000-0000-4000-8000-000000000001', mode: 'briefing' };
    const task = speakOptions ? controller.speak('Private fixture briefing.', speakOptions)
      : controller.greet(greeting);
    for (let i = 0; i < 4; i++) await new Promise(resolve => setImmediate(resolve));
    if (!speakOptions) {
      assert.deepEqual(ttsBody.wakeTrace, { ...greeting.wakeTrace, kind: 'briefing' });
      assert.doesNotMatch(JSON.stringify(speechLogs), /Private fixture briefing/);
      assert.equal(followUp, undefined, 'follow-up must wait for playback completion');
    }
    assert.equal(audio.paused, false);
    assert.equal(audio.currentTime, 0);
    assert.equal(audio.muted, muted);
    const dispatchTime = timer ? (timerMs + delayMs) / 1000 : Infinity;
    const endedNaturally = duration <= dispatchTime;
    audio.currentTime = Math.min(duration, dispatchTime);
    if (endedNaturally) {
      audio.paused = true;
      audio.onended();
    } else timer();
    await task;
    assert.equal(audio.paused, true);
    if (timer) assert.equal(timerCleared, true, 'completed playback must clear its cap timer');
    if (!speakOptions) assert.equal(followUp, 8);
    return { playedSeconds: audio.currentTime, endedNaturally, timerMs };
  }
  async function assertBoundedPlayback(greetSource, delayMs, muted) {
    const result = await scenario(greetSource, { delayMs, muted });
    assert.equal(result.endedNaturally, false, 'long audio must stop before its natural ending');
    assert.ok(result.playedSeconds <= 30,
      `Wake played ${result.playedSeconds}s with ${delayMs}ms timer delay`);
    return result;
  }
  for (const muted of [false, true]) {
    for (const delayMs of [0, 136, 1000]) await assertBoundedPlayback(greet, delayMs, muted);
    for (const duration of [25.867029, 1.311927]) {
      const result = await scenario(greet, { duration, delayMs: 136, muted });
      assert.equal(result.endedNaturally, true);
      assert.equal(result.playedSeconds, duration, 'short first/later greetings must finish unchanged');
    }
  }
  const oldGreet = greet.replace('maxPlaybackMs: 29000', 'maxPlaybackMs: 30000');
  assert.notEqual(oldGreet, greet, 'the contrary control must restore the old Wake budget');
  await assert.rejects(assertBoundedPlayback(oldGreet, 136, true), /Wake played 30\.136s/);
  await assert.rejects(assertBoundedPlayback(greet, 1500, true), /Wake played 30\.5s/);
  const uncapped = await scenario(greet, { speakOptions: {} });
  assert.equal(uncapped.timerMs, undefined, 'general speech must remain uncapped by default');
  assert.equal(uncapped.playedSeconds, 49.017324);
  const explicitCap = await scenario(greet, { speakOptions: { maxPlaybackMs: 5000 }, delayMs: 136 });
  assert.equal(explicitCap.timerMs, 5000, 'general speech must preserve caller-supplied budgets');
  assert.equal(explicitCap.playedSeconds, 5.136);
});

test('wake trigger can be saved beside its control and survives a reload', async t => {
  const f = await fixture(t);
  const savedConfig = profiles.defaults();
  savedConfig.communication.calendar = false;
  f.values.set('wakeProfiles', savedConfig);
  let activeFixture = f;
  function element(tag) {
    return {
      tag, children: [], attributes: {}, listeners: {}, value: '', textContent: '',
      append(...children) { this.children.push(...children); },
      replaceChildren(...children) { this.children = children; },
      get lastChild() { return this.children.at(-1); },
      setAttribute(name, value) { this.attributes[name] = value; },
      addEventListener(name, handler) { this.listeners[name] = handler; },
    };
  }
  const root = element('div'), top = element('div'), status = element('div');
  const trigger = element('select'), silence = element('input');
  const followUpEnabled = element('input'), followUpSeconds = element('input');
  followUpEnabled.checked = true;
  followUpSeconds.value = '8';
  const controls = {
    'wake-configurator': root, 'wake-save-top': top, 'wake-config-status': status,
    'int-voice-trigger-mode': trigger, 'int-prelistener-silence': silence,
    'int-voice-follow-up-enabled': followUpEnabled,
    'int-voice-follow-up-seconds': followUpSeconds,
  };
  function descendants(parent) { return [parent, ...parent.children.flatMap(descendants)]; }
  const window = { FrostWakeProfiles: profiles, snfxAdminCsrfToken: 'fixture' };
  const source = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'wake-configurator.js'), 'utf8');
  vm.runInNewContext(source.replace('  void initialize();', '  window.initialize = initialize;'), {
    window, document: {
      createElement: element,
      getElementById: id => controls[id] || descendants(root).find(child => child.id === id),
    },
    fetch: async (url, options) => {
      const result = await activeFixture.request(url.replace('/api/instance/voice', ''), options);
      return { ok: result.status >= 200 && result.status < 300, status: result.status, json: async () => result.data };
    },
  });
  await window.initialize();
  assert.equal(trigger.disabled, false);
  assert.equal(descendants(root).some(item => item.textContent === 'Communication briefing'), false);
  trigger.value = 'wake-word-model';
  silence.value = '700';
  const save = top.children[0];
  assert.equal(save.children[1].textContent, 'Save wake experience');
  await save.listeners.click();
  assert.match(status.textContent, /Saved and read back/);
  assert.equal(top.children[0].disabled, false);
  trigger.value = '';
  silence.value = '';
  await window.initialize();
  assert.equal(trigger.value, 'wake-word-model');
  assert.equal(silence.value, '700');
  assert.equal((await f.request('/config')).data.config.communication.calendar, false);
  activeFixture = await fixture(t, { dropTriggerWrite: true });
  await window.initialize();
  trigger.value = 'wake-word-model';
  await top.children[0].listeners.click();
  assert.match(status.textContent, /unavailable; no success was recorded/);
  assert.equal(status.className, 'status-msg error');
  assert.equal(top.children[0].disabled, false);
});

test('briefing editor adds and removes individual repositories, normalizes pasted URLs and reports access errors inline', async () => {
  const root = element('div');
  const top = element('div');
  function descendants(parent) { return [parent, ...parent.children.flatMap(descendants)]; }
  function element(tag) {
    return {
      tag, children: [], attributes: {}, listeners: {}, value: '', textContent: '',
      append(...children) { this.children.push(...children); },
      replaceChildren(...children) { this.children = children; },
      get lastChild() { return this.children.at(-1); },
      setAttribute(name, value) { this.attributes[name] = value; },
      addEventListener(name, handler) { this.listeners[name] = handler; },
      setCustomValidity(value) { this.validationMessage = value; },
      reportValidity() { this.validityReported = true; },
      focus() { this.focused = true; },
      querySelector() {
        return descendants(this).filter(child => child.className === 'wake-repository-row').at(-1)?.children[0];
      },
    };
  }
  let checkError = '', submitted, calls = 0;
  const window = { FrostWakeProfiles: profiles, snfxAdminCsrfToken: 'csrf-fixture' };
  const source = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'wake-configurator.js'), 'utf8');
  assert.ok(source.includes('  void initialize();'));
  require('node:vm').runInNewContext(source.replace('  void initialize();',
    '  window.editor = { state, render };'), {
    window, document: {
      createElement: element,
      getElementById: id => id === 'wake-configurator' ? root
        : id === 'wake-save-top' ? top : descendants(root).find(child => child.id === id),
    },
    fetch: async (url, options) => {
      calls++;
      assert.equal(url, '/api/instance/voice/admin/github/check');
      assert.equal(options.headers['X-CSRF-Token'], 'csrf-fixture');
      submitted = JSON.parse(options.body);
      return { ok: !checkError, json: async () => checkError ? { error: checkError }
        : { github: { repositories: submitted.github.repositories, issueCount: 0 } } };
    },
  });
  window.editor.state.config = profiles.defaults();
  window.editor.render();
  const findButton = label => descendants(root).find(child =>
    child.tag === 'button' && child.children.some(span => span.textContent === label));
  const fields = () => descendants(root).filter(child => child.attributes['aria-label']?.startsWith('Briefing repository '));
  const status = () => descendants(root).find(child => child.attributes.role === 'status');
  await findButton('Add repository').listeners.click();
  assert.equal(fields().length, 1);
  assert.equal(fields()[0].focused, true);
  fields()[0].value = 'https://github.com/owner/project.git';
  fields()[0].listeners.input();
  fields()[0].listeners.change();
  assert.equal(fields()[0].value, 'owner/project');
  assert.equal(window.editor.state.config.github.repositories[0], 'owner/project');
  await findButton('Check GitHub access').listeners.click();
  assert.deepEqual(submitted.github.repositories, ['owner/project']);
  assert.match(status().textContent, /Access verified.*0 new open issues/);
  checkError = 'Token is expired; replace it in Admin Widgets.';
  await findButton('Check GitHub access').listeners.click();
  assert.equal(status().textContent, checkError);
  assert.equal(findButton('Check GitHub access').disabled, false);
  fields()[0].value = 'owner/one, owner/two';
  fields()[0].listeners.input();
  fields()[0].listeners.change();
  assert.match(fields()[0].validationMessage, /owner\/repository/);
  assert.equal(fields()[0].validityReported, true);
  await findButton('Check GitHub access').listeners.click();
  assert.equal(calls, 2, 'Malformed input must fail locally before requesting a check');
  descendants(root).find(child => child.attributes['aria-label'] === 'Remove repository 1').listeners.click();
  assert.equal(fields().length, 0);
  for (let index = 0; index < 5; index++) findButton('Add repository').listeners.click();
  assert.equal(fields().length, 5);
  assert.equal(findButton('Add repository').disabled, true);
});

test('wake acknowledgement pauses capture before lookup and suppresses late replies after close', async () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'frost', 'VoiceController.js'), 'utf8');
  function method(signature, name) {
    const start = source.indexOf(signature);
    const end = source.indexOf('\n  /**', start);
    assert.ok(start > 0 && end > start);
    return new Function('clearTimeout', `return (class {${source.slice(start, end)}}).prototype.${name};`)(clearTimeout);
  }
  const greet = method('  async greet(resolveGreeting) {', 'greet');
  const beginConversation = method('  beginConversation() {', 'beginConversation');
  const endConversation = method('  _endConversation() {', '_endConversation');
  function controller() {
    const calls = [];
    return { calls, _speechGeneration: 0,
      beginConversation, _endConversation: endConversation,
      _followUpPending: true, _followUpAfterMonitor() {},
      _pauseTriggerSources() { calls.push('pause'); },
      _setState(key, value) { calls.push([key, value]); },
      _setStates(states) { calls.push(['states', states]); },
      async speak(text, options) { calls.push(['speak', text, options]); },
      resumeListening() { calls.push('resume'); },
    };
  }
  function assertEnded(c) {
    assert.equal(c.conversationActive, false);
    assert.equal(c._conversationStartedAt, 0);
    assert.equal(c._followUpPending, false);
    assert.equal(c._followUpAfterMonitor, null);
    assert.equal(c._realtimeFollowUpTimer, null);
    assert.deepEqual(c.calls.find(call => call[0] === 'states'),
      ['states', { isRecording: false, isProcessing: false }]);
    assert.equal(c.calls.filter(call => call === 'resume').length, 1);
  }
  let resolve;
  const c = controller();
  const operation = greet.call(c, () => {
    assert.equal(c.calls[0], 'pause', 'Capture must pause before the greeting lookup starts');
    return new Promise(done => { resolve = done; });
  });
  assert.equal(c.calls[0], 'pause');
  c.conversationActive = false;
  c._speechGeneration++;
  resolve('Too late');
  await operation;
  assert.equal(c.calls.some(call => call[0] === 'speak'), false);
  assert.equal(c.calls.includes('resume'), false);
  const active = controller();
  await greet.call(active, async () => 'Good morning');
  assert.deepEqual(active.calls.find(call => call[0] === 'speak'),
    ['speak', 'Good morning', { allowBargeIn: false, maxPlaybackMs: 29000, followUpSeconds: 8 }]);
  const silent = controller();
  await greet.call(silent, async () => '');
  assertEnded(silent);
  const failed = controller();
  const failure = new Error('Fixture failure');
  await assert.rejects(greet.call(failed, async () => { throw failure; }), error => error === failure);
  assertEnded(failed);
});

test('browser classifier validation runs the actual input shape, rejects invalid scores and releases sessions', async t => {
  const original = globalThis.ort;
  t.after(() => { if (original === undefined) delete globalThis.ort; else globalThis.ort = original; });
  let released = 0, score = 0.6;
  globalThis.ort = {
    env: { wasm: {} },
    Tensor: class { constructor(type, data, dims) { this.type = type; this.data = data; this.dims = dims; } },
    InferenceSession: { async create() {
      return { inputNames: ['features'], outputNames: ['probability'],
        async run(inputs) {
          assert.deepEqual(inputs.features.dims, [1, 16, 96]);
          assert.equal(inputs.features.type, 'float32');
          return { probability: { data: new Float32Array([score]) } };
        },
        async release() { released++; },
      };
    } },
  };
  const source = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'frost', 'WakeWordDetector.js'), 'utf8');
  const module = await import('data:text/javascript;base64,' + Buffer.from(source).toString('base64'));
  await module.validateCustomWakeModel(modelFixture());
  assert.equal(released, 1);
  score = NaN;
  await assert.rejects(module.validateCustomWakeModel(modelFixture()), /finite probability/);
  assert.equal(released, 2);
  assert.throws(() => new module.WakeWordDetector({ model: { url: 'https://example.invalid/model.onnx' } }), /same-origin/);
});

module.exports = { modelFixture };
