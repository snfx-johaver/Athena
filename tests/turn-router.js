'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const crypto = require('node:crypto');
const { classifyTurn, normalize, createFastPathHandler } = require('../lib/turnRouter');
const { createClockFastPath } = require('../lib/frostClock');

assert.match(normalize(' Frost, uh WHAT’S THE WEATHER, please! '), /^what.s the weather$/);
assert.equal(classifyTurn('Hello').route, 'fast-path');
assert.equal(classifyTurn('What time is it?').route, 'fast-path');
for (const text of ['What is the date today?', 'Welke datum is het vandaag?', 'Hoe laat is het?', 'Current time',
  'Hey, Frost, um, WHAT TIME IS IT, please?']) {
  assert.equal(classifyTurn(text).reason, 'clock', text);
}
assert.equal(classifyTurn('what’s the weather going to be tomorrow').route, 'fast-path');
assert.equal(classifyTurn('Do I need an umbrella tomorrow?').route, 'fast-path');
assert.equal(classifyTurn('What is the temperature in the office?').route, 'fast-path');
assert.equal(classifyTurn('Are the lights on in my office?').reason, 'household-state');
assert.equal(classifyTurn('Zijn de lampen aan in mijn kantoor?').reason, 'household-state');
assert.equal(classifyTurn('Are the lights on in my offkce?').reason, 'household-state');
assert.equal(classifyTurn('Wat voor weer wordt het morgen?').reason, 'weather');
assert.equal(classifyTurn('What time is it and what is the weather?').reason, 'weather');
assert.equal(classifyTurn('Unread email today').reason, 'mail-read');
assert.equal(classifyTurn('My to do list').reason, 'todo-read');
assert.equal(classifyTurn('What’s on my calendar tomorrow?').route, 'fast-path');
assert.equal(classifyTurn("What's my next event?").reason, 'calendar-read');
assert.equal(classifyTurn("What's my next appointment?").reason, 'calendar-read');
assert.equal(classifyTurn('').agentId, 'frost');
assert.equal(classifyTurn('').route, 'frost');
for (const text of ['Calendar tomorrow: create a meeting', 'Add an event to my calendar tomorrow',
  'Schedule an event tomorrow', 'Cancel the next calendar event']) {
  assert.equal(classifyTurn(text).agentId, 'frost', text);
}
assert.equal(classifyTurn('Tell me a short joke').agentId, 'frost');
assert.equal(classifyTurn('Why is the sky blue, in two sentences?').agentId, 'frost');
assert.equal(classifyTurn('Turn off the office light').agentId, 'frost');
assert.equal(classifyTurn('Send an email to Joris').agentId, 'frost');
assert.equal(classifyTurn('Add a task to my to do list').agentId, 'frost');
assert.equal(classifyTurn('Plan my afternoon around the meeting').agentId, 'frost');

(async () => {
  const clockFastPath = createClockFastPath({
    settings: () => ({ siteTimeZone: 'Europe/Amsterdam', siteTimeFormat: '24' }),
    now: () => new Date('2026-09-30T22:00:00Z'),
  });
  const handle = createFastPathHandler({ clockFastPath });
  let observedLegacy = false;
  const safeHome = createFastPathHandler({
    householdFastPath: async () => { observedLegacy = true; return { text: 'Unsafe fallback' }; },
  });
  const failedHome = await safeHome(classifyTurn('Are the lights on in my office?'),
    'Are the lights on in my office?', { language: 'en', readOnly: false });
  assert.equal(observedLegacy, false);
  assert.match(failedHome.text, /read stage is unavailable/);
  for (const [text, expected] of [
    ['What time is it?', 'It is 00:00 (Europe/Amsterdam).'],
    ['Current time', 'It is 00:00 (Europe/Amsterdam).'],
    ['Welke datum is het vandaag?', 'Het is donderdag 1 oktober 2026 (Europe/Amsterdam).'],
  ]) {
    assert.equal((await handle(classifyTurn(text), text)).text, expected);
  }
  const compound = 'What time is it and turn off the lights?';
  assert.match((await handle(classifyTurn(compound), compound, { language: 'en' })).text, /read stage is unavailable/);

  const { createFrostReadOnly, createReadPhraser } = require('../lib/frostReadOnly');
  let modelBody;
  const phraser = createReadPhraser({
    connection: () => ({ baseUrl: 'http://127.0.0.1:8080', apiKey: '' }),
    model: () => 'fixture',
    fetchInference: async (_base, path, request) => {
      assert.equal(path, '/chat/completions');
      modelBody = JSON.parse(request.body);
      return new Response(JSON.stringify({ model: 'fixture', choices: [{ finish_reason: 'stop', message: { content: 'Office is on.' } }] }));
    },
  });
  assert.equal(await phraser('Office is on.', 'en'), 'Office is on.');
  assert.deepEqual(modelBody.tools, []);
  assert.equal(modelBody.tool_choice, 'none');
  assert.equal(modelBody.id_slot, 0);
  const invalidPhraser = createReadPhraser({
    connection: () => ({ baseUrl: 'http://127.0.0.1:8080' }), model: () => 'fixture',
    fetchInference: async () => new Response(JSON.stringify({
      model: 'fixture', choices: [{ finish_reason: 'stop', message: { content: 'Done', tool_calls: [{}] } }],
    })),
  });
  await assert.rejects(() => invalidPhraser('Office is on.', 'en'), /read-phrasing-invalid/);
  const requests = [];
  const readLogs = [];
  const account = { id: 'fixture', provider: 'microsoft', capabilities: ['mail', 'calendar', 'todo'] };
  let nextLink = false;
  let phraseFailure = false;
  const reader = createFrostReadOnly({
    accounts: { list: async () => [account], withAccount: async (_id, _cap, fn) => fn({ ...account, accessToken: 'fixture' }) },
    homeConfig: () => ({ url: 'https://home.example.test', token: 'fixture',
      mapping: { badges: [{ entity: 'light.office', name: 'Office' }] } }),
    settings: () => ({ siteTimeZone: 'Europe/Amsterdam' }),
    now: () => new Date('2026-09-30T12:00:00Z'),
    weatherFastPath: async () => ({ text: 'Weather fixture.\nSource: https://open-meteo.com/' }),
    phrase: async value => {
      if (phraseFailure) throw new Error('fixture phrase failure');
      return value;
    },
    logger: { warn(category, message, metadata) { readLogs.push({ category, message, metadata }); } },
    fetchImpl: async (target, init) => {
      const url = new URL(target);
      requests.push({ url, method: init.method, redirect: init.redirect });
      assert.equal(init.method, 'GET');
      assert.equal(init.redirect, 'error');
      let payload;
      if (url.pathname === '/api/states/light.office') payload = { entity_id: 'light.office', state: 'on', attributes: {} };
      else if (url.pathname.endsWith('/mailFolders/inbox/messages')) payload = { value: [{ id: '1' }] };
      else if (url.pathname.endsWith('/calendars')) payload = { value: [{ id: 'calendar1' }, { id: 'calendar2' }] };
      else if (url.pathname.endsWith('/calendars/calendar1/calendarView')) payload = { value: [{ subject: 'Fixture', isCancelled: false }] };
      else if (url.pathname.endsWith('/calendars/calendar2/calendarView')) payload = { value: [{ subject: 'Other', isCancelled: false }] };
      else if (url.pathname.endsWith('/todo/lists')) payload = { value: [{ id: 'list1' }] };
      else if (url.pathname.endsWith('/todo/lists/list1/tasks')) payload = { value: [{ title: 'Fixture', status: 'notStarted' }] };
      else throw new Error('unexpected URL');
      if (nextLink) payload['@odata.nextLink'] = 'https://graph.microsoft.com/next';
      return new Response(JSON.stringify(payload), { status: 200 });
    },
  });
  const read = (text, language = 'en') => reader(classifyTurn(text), text, { language });
  assert.equal((await read('Are the lights on in my office?')).text, 'Office is on.');
  assert.equal((await read('Zijn de lampen aan in mijn kantoor?', 'nl')).text, 'Office staat aan.');
  assert.equal((await read('Any unread email from today?')).text, 'You have 1 unread email from today in your inbox.');
  assert.equal((await read("What's on my calendar today?")).text, 'Today on your calendar: Fixture; Other.');
  assert.equal((await read("What's on my To Do list?")).text, 'Your open tasks: Fixture.');
  assert.match((await read("What's the weather tomorrow?")).text, /Source: https:\/\/open-meteo\.com\/$/);
  const beforeUnsupported = requests.length;
  assert.match((await read('What meetings are on my calendar next week?')).text, /calendar.*unavailable/);
  assert.equal(requests.length, beforeUnsupported);
  nextLink = true;
  assert.match((await read('Any unread email from today?')).text, /unavailable/);
  nextLink = false;
  phraseFailure = true;
  assert.match((await read('Are the lights on in my office?')).text, /read stage is unavailable/);
  assert.deepEqual(readLogs.at(-1).metadata, {
    reason: 'household-state', stage: 'local-inference-phrasing', errorClass: 'read-phrasing-error',
  });
  phraseFailure = false;
  assert.ok(requests.every(request => request.method === 'GET'
    && !request.url.pathname.includes('ha_call_service')));

  const providerLogs = [];
  const failedProviderRead = createFrostReadOnly({
    accounts: { list: async () => [account],
      withAccount: async (_id, _cap, fn) => fn({ ...account, accessToken: 'fixture' }) },
    settings: () => ({ siteTimeZone: 'Europe/Amsterdam' }),
    phrase: async value => value,
    logger: { warn(category, message, metadata) { providerLogs.push({ category, message, metadata }); } },
    fetchImpl: async () => new Response('private-provider-body', { status: 403 }),
  });
  assert.match((await failedProviderRead(classifyTurn('Any unread email from today?'),
    'Any unread email from today?', { language: 'en' })).text, /read stage is unavailable/);
  assert.deepEqual(providerLogs.at(-1).metadata, {
    reason: 'mail-read', stage: 'microsoft-mail-messages',
    errorClass: 'provider-http-error', providerStatus: 403,
  });
  assert.doesNotMatch(JSON.stringify(providerLogs), /private-provider-body/);

  const inferenceFailureLogs = [];
  const unavailablePhraser = createReadPhraser({
    connection: () => ({ baseUrl: 'http://127.0.0.1:8080' }),
    model: () => 'fixture',
    fetchInference: async () => new Response('', { status: 503 }),
  });
  const failedInferenceRead = createFrostReadOnly({
    homeConfig: () => ({ url: 'https://home.example.test', token: 'fixture',
      mapping: { badges: [{ entity: 'light.office', name: 'Office' }] } }),
    phrase: unavailablePhraser,
    logger: { warn(category, message, metadata) {
      inferenceFailureLogs.push({ category, message, metadata });
    } },
    fetchImpl: async () => new Response(JSON.stringify({ entity_id: 'light.office',
      state: 'on', attributes: {} }), { status: 200 }),
  });
  assert.match((await failedInferenceRead(classifyTurn('Are the lights on in my office?'),
    'Are the lights on in my office?', { language: 'en' })).text, /read stage is unavailable/);
  assert.deepEqual(inferenceFailureLogs.at(-1).metadata, {
    reason: 'household-state', stage: 'local-inference-phrasing',
    errorClass: 'read-phrasing-unavailable', providerStatus: 503,
  });

  const server = fs.readFileSync(require.resolve('../server'), 'utf8');
  const start = server.indexOf("app.post('/api/ai/chat'");
  const end = server.indexOf("\napp.post('/api/frost/voice/events'", start);
  assert.ok(start >= 0 && end > start);
  const setupStart = server.indexOf('const clockFastPath = createClockFastPath(');
  const setupEnd = server.indexOf('\n', server.indexOf('const handleFastPath = ', setupStart));
  assert.ok(setupStart >= 0 && setupEnd > setupStart);
  let settings = { siteTimeZone: 'Europe/Amsterdam', siteTimeFormat: '24' };
  const wiredHandle = vm.runInNewContext(`${server.slice(setupStart, setupEnd)}\nhandleFastPath`, {
    createClockFastPath: ({ settings }) => createClockFastPath({
      settings, now: () => new Date('2026-09-30T22:00:00Z'),
    }),
    createFastPathHandler, calendarFastPath() {}, weatherFastPath() {}, householdFastPath() {}, readOnlyFastPath: reader,
    readJSON: () => settings,
  });
  let chat;
  let nativeCalls = 0;
  vm.runInNewContext(server.slice(start, end), {
    app: { post(_path, ...handlers) { chat = handlers.at(-1); } },
    aiLimiter() {}, requireAuth() {}, AbortController, AbortSignal, crypto,
    DIRECT_CHAT_TIMEOUT_MS: 1000, KEEPER_RECALL_TURN_TIMEOUT_MS: 1000,
    classifyTurn, handleFastPath: wiredHandle,
    ...require('../lib/responseLanguage'),
    greetingTemplate: require('../lib/frostGreetingTemplate').greetingTemplate,
    shouldRecall: () => false, safeRecallDiagnostic: () => null,
    bindClientAbandonment: () => () => {},
    logger: { warn() {}, info() {} }, console: { log() {}, error() {} },
    setInterval, clearInterval, pkg: { version: 'test' },
    setExecutionVisibilityHeaders(res, value) { res.visibility = value; },
    startStreamingAiResponse() {}, mcpContentChunk: text => `answer:${text}\n`,
    executionVisibility: () => ({}), getGatewayEnv: () => ({}),
    async runOpenclawConversation() { nativeCalls++; return { ok: true, text: 'The requested action is complete.' }; },
  });
  async function chatTurn(text) {
    const req = { body: { messages: [{ role: 'user', content: text }] }, app: { locals: {} } };
    const res = {
      output: '', headers: {}, setHeader(name, value) { this.headers[name] = value; },
      write(chunk) { this.output += chunk; }, end() { this.writableEnded = true; },
      status(code) { this.statusCode = code; return this; },
      json(value) { this.body = value; return this; },
    };
    await chat(req, res);
    return res;
  }
  for (const [text, expected] of [
    ['What time is it?', 'It is 00:00 (Europe/Amsterdam).'],
    ['What is the date today?', 'It is Thursday, 1 October 2026 (Europe/Amsterdam).'],
    ['Hoe laat is het?', 'Het is 00:00 (Europe/Amsterdam).'],
  ]) {
    const response = await chatTurn(text);
    assert.equal(response.visibility.runtimeId, 'athena-template', text);
    assert.equal(response.visibility.routingReason, 'clock', text);
    assert.match(response.output, new RegExp(expected.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
    assert.match(response.output, /"terminalOutcome":"success"/);
    assert.equal(nativeCalls, 0, text);
  }
  nextLink = false;
  for (const text of ['Are the lights on in my office?', 'Are the lights on in my offkce?',
    'Any unread email from today?', "What's on my calendar today?", "What's on my To Do list?",
    "What's the weather tomorrow?"]) {
    const response = await chatTurn(text);
    assert.equal(response.visibility.routingReason, classifyTurn(text).reason, text);
    assert.match(response.output, /"terminalOutcome":"success"/, text);
    assert.equal(nativeCalls, 0, text);
  }
  assert.match((await chatTurn(compound)).output, /read stage is unavailable/);
  assert.equal(nativeCalls, 0, 'a combined read and write request never reaches Frost');
  settings = { siteTimeZone: 'Invalid/Zone' };
  const invalidClock = await chatTurn('What time is it?');
  assert.equal(invalidClock.statusCode, 503);
  assert.equal(invalidClock.body.error, 'The fast response is unavailable.');
  assert.equal(nativeCalls, 0, 'invalid clock settings do not dispatch a native turn');
  console.log('turn-router: PASS');
})().catch(error => { console.error(error); process.exitCode = 1; });
