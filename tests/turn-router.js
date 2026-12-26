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
assert.equal(classifyTurn('Plan my afternoon around the meeting').agentId, 'frost');

(async () => {
  const clockFastPath = createClockFastPath({
    settings: () => ({ siteTimeZone: 'Europe/Amsterdam', siteTimeFormat: '24' }),
    now: () => new Date('2026-09-30T22:00:00Z'),
  });
  const handle = createFastPathHandler({ clockFastPath });
  let observedReadOnly = false;
  const safeHome = createFastPathHandler({
    householdFastPath: async (_text, options) => {
      observedReadOnly = options.readOnly === true;
      return null;
    },
  });
  const failedHome = await safeHome(classifyTurn('Are the lights on in my office?'),
    'Are the lights on in my office?', { language: 'en', readOnly: false });
  assert.equal(observedReadOnly, true);
  assert.match(failedHome.text, /read stage is unavailable/);
  for (const [text, expected] of [
    ['What time is it?', 'It is 00:00 (Europe/Amsterdam).'],
    ['Current time', 'It is 00:00 (Europe/Amsterdam).'],
    ['Welke datum is het vandaag?', 'Het is donderdag 1 oktober 2026 (Europe/Amsterdam).'],
  ]) {
    assert.equal((await handle(classifyTurn(text), text)).text, expected);
  }
  const compound = 'What time is it and turn off the lights?';
  assert.equal(await handle(classifyTurn(compound), compound), null);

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
    createFastPathHandler, calendarFastPath() {}, weatherFastPath() {}, householdFastPath() {},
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
  assert.match((await chatTurn(compound)).output, /The requested action is complete/);
  assert.equal(nativeCalls, 1, 'a combined request remains on the agent path');
  settings = { siteTimeZone: 'Invalid/Zone' };
  const invalidClock = await chatTurn('What time is it?');
  assert.equal(invalidClock.statusCode, 503);
  assert.equal(invalidClock.body.error, 'The fast response is unavailable.');
  assert.equal(nativeCalls, 1, 'invalid clock settings do not dispatch a native turn');
  console.log('turn-router: PASS');
})().catch(error => { console.error(error); process.exitCode = 1; });
