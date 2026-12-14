'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const os = require('node:os');
const crypto = require('node:crypto');
const { EventEmitter } = require('node:events');
const { ruleIntent, decideIntent, turnMessages } = require('../lib/frost/intentRouter');
const { createChatTurnService, createChatTurnHandler, localChatModel } = require('../lib/frost/chatTurn');
const { createChatSources } = require('../lib/frost/chatSources');
const { createRoutedChatHistory } = require('../lib/frost/chatHistory');
const { validateRouteRecord } = require('../lib/frost/routeRecord');
const { checkTurn, runGolden } = require('../scripts/frost-chat-golden.cjs');
const { buildFixture, expectedTranscript, scoreEffect } = require('../lib/frost/chatGolden');

async function main() {
  const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  const binding = server.slice(server.indexOf("app.post('/api/frost/chat-turn'"))
    .match(/service: (async \(\.\.\.args\) => \{[\s\S]*?\n    \}),/);
  assert(binding, 'Foreground Chat must participate in the existing worker admission counter');
  const pending = [];
  const context = vm.createContext({
    activeFrostRequests: 0,
    frostChatActivityRevision: 0,
    frostChatTurnService: () => new Promise((resolve, reject) => pending.push({ resolve, reject })),
  });
  const foregroundService = vm.runInContext(`(${binding[1]})`, context);
  const successful = foregroundService();
  const controller = new AbortController();
  const cancelled = foregroundService({}, { signal: controller.signal });
  assert.equal(context.activeFrostRequests, 2);
  pending[0].resolve('Actual answer');
  assert.equal(await successful, 'Actual answer');
  assert.equal(context.activeFrostRequests, 1);
  controller.abort();
  assert.equal(context.activeFrostRequests, 1, 'Cancellation must await actual service settlement');
  pending[1].reject(new Error('Actual cancellation settled'));
  await assert.rejects(cancelled, /Actual cancellation settled/);
  assert.equal(context.activeFrostRequests, 0);

  const controls = [
    'Turn on the office lights.', 'Turn off the kitchen light.', 'Switch the bedroom lamp on.',
    'Dim the living room lights to 30 percent.', 'Set the thermostat to 20 degrees.',
    'Zet de kantoorverlichting aan.', 'Doe de lamp uit.', 'Schakel de verlichting uit.',
    'Sluit de gordijnen.', 'Verhoog de thermostaat naar 21 graden.',
  ];
  const observations = [
    'How much energy did we use last week?', 'Hoeveel energie is vandaag verbruikt?',
    'What time is it?', 'Hoe laat is het?', 'What is the weather tomorrow?',
    'Wat is het weer?', 'What is the latest news?', 'Wie is de president van de VS?',
    'Which lights are on?', 'Turn on the lights is an example, do not execute it.',
  ];
  for (const text of controls) assert.equal(ruleIntent(text)?.category, 'device', text);
  for (const text of observations) assert.notEqual(ruleIntent(text)?.category, 'device', text);
  assert.equal(ruleIntent('Unlock the front door'), null);
  assert.equal(ruleIntent('Turn on the lights and unlock the door').protected, true);
  assert.equal(ruleIntent('Explain how to turn on a light').category, 'general');
  await assert.rejects(decideIntent('A genuinely unclassified request', async () => ({ category: 'device', confidence: 1 })));
  assert.equal((await decideIntent('Zet de lamp aan', () => { throw new Error('classifier must not run'); })).category, 'device');
  const config = { valid: true, config: { agents: { list: [{ id: 'hearth', model: { primary: 'ollama/fixture:4b', fallbacks: [] } }] } } };
  assert.equal(localChatModel(config, 'hearth'), 'ollama/fixture:4b');
  for (const model of ['cloud/fixture:4b', 'ollama/fixture:27b']) {
    assert.throws(() => localChatModel({ valid: true, config: { agents: { entries: { hearth: { model } } } } }, 'hearth'));
  }
  assert.throws(() => localChatModel({ valid: true, config: { agents: { defaults: { model: { fallbacks: ['cloud/fixture'] } },
    entries: { hearth: { model: 'ollama/fixture:4b' } } } } }, 'hearth'));
  const messages = turnMessages('Who is president?', [
    { role: 'system', content: 'Earlier weather tool response' },
    { role: 'assistant', content: 'Joe Biden and sunny weather' },
    { role: 'user', content: 'What is the weather?' },
  ], { results: [{ title: 'Current source', content: 'Current fact' }] });
  assert(!JSON.stringify(messages).includes('Joe Biden'));
  assert(!JSON.stringify(messages).includes('Earlier weather tool response'));
  assert(JSON.stringify(messages).includes('Current fact'));

  const saves = [], calls = [];
  const signal = new AbortController().signal;
  const run = createChatTurnService({
    classify: async () => ({ category: 'general', confidence: 0.9 }),
    now: (() => { let time = Date.parse('2026-12-14T09:30:00Z'); return () => time++; })(),
    save: async record => { saves.push(structuredClone(validateRouteRecord(record))); },
    model: async options => {
      calls.push(['model', options.persona, options.sessionId, options.messages]);
      options.onDelta('answer');
      return { ok: true, text: 'A new answer', model: 'observed-local-model' };
    },
    web: async options => { calls.push(['web', options]); return { results: [{ title: 'Verified source', url: 'https://example.org/fact', content: 'fresh' }] }; },
    weather: async () => ({ current: { temperatureC: 4 }, days: [{ temperatureMaxC: 5 }], stale: false }),
    energy: async () => { const error = new Error('energy unavailable'); error.code = 'energy_unavailable'; throw error; },
    device: async () => { calls.push(['device']); return { answer: 'Done', verified: true, deviceChanges: 1 }; },
  });
  const input = (turnId, transcript) => ({ turnId, sessionId: 'owned-session', transcript,
    trigger: 'manual', inputMode: 'text', sttMs: null });
  const current = await run(input('turn-one', 'Who is the president of the US?'), { ownerId: 'operator', signal });
  assert.equal(current.record.category, 'current');
  assert.deepEqual(calls.map(call => call[0]), ['web', 'model']);
  assert.deepEqual(calls[0][1], { query: 'Who is the president of the US?' });
  assert(current.record.grounded && current.record.foreground);
  assert(!current.record.path.includes('main'));
  assert(current.record.firstTokenMs > 0);
  assert.equal(current.record.firstAudioMs, null);
  assert(current.answer.includes('Verified source'));
  calls.length = 0;
  const general = await run(input('turn-two', 'Explain why leaves are green'), { ownerId: 'operator', signal });
  assert.deepEqual(calls.map(call => call[0]), ['model']);
  assert(!JSON.stringify(calls).includes('Verified source'));
  assert(!JSON.stringify(calls).includes('fresh'));
  assert.equal(general.record.persona, 'hearth');
  const clock = await run(input('turn-three', 'Hoe laat is het?'), { ownerId: 'operator', signal });
  assert(clock.answer.includes('10:30'));
  assert.equal(clock.record.model, null);
  const unavailable = await run(input('turn-four', 'Energy last week'), { ownerId: 'operator', signal });
  assert.equal(unavailable.answer, 'energy unavailable');
  assert.deepEqual(unavailable.record.tools.map(tool => [tool.name, tool.ok]), [['energy_statistics', false]]);
  calls.length = 0;
  const protectedResult = await run(input('turn-five', 'Turn on lights and unlock door'), { ownerId: 'operator', signal });
  assert.equal(protectedResult.record.status, 'failed');
  assert.equal(calls.length, 0);
  assert.equal(protectedResult.record.deviceChanges, 0);
  calls.length = 0;
  for (const [status, expected] of [['registry_unavailable', 'failed'], ['needs_clarification', 'ok']]) {
    const lightRun = createChatTurnService({
      classify: async () => ({ category: 'general', confidence: 0.9 }),
      now: () => Date.parse('2026-12-14T09:30:00Z'), save: async () => {},
      lights: async () => ({ answer: 'No change.', status, noChange: true, verified: false, deviceChanges: 0 }),
    });
    const result = await lightRun(input(`light-${status}`, 'Turn on the office light'), { ownerId: 'operator', signal });
    assert.equal(result.answer, 'No change.');
    assert.equal(result.record.deviceChanges, 0);
    assert.equal(result.record.status, expected);
    assert.equal(result.record.grounded, expected === 'ok');
    assert.deepEqual(result.record.tools.map(tool => [tool.name, tool.ok]), [['ha_light_control', expected === 'ok']]);
  }
  calls.length = 0;
  const dutchRun = createChatTurnService({
    classify: async () => ({ category: 'general', confidence: 0.9 }),
    now: () => Date.parse('2026-12-14T09:30:00Z'), save: async () => {},
    lights: async text => { calls.push(['lights', text]); return { answer: 'Klaar', verified: true, deviceChanges: 1 }; },
    device: async () => { calls.push(['device']); return { answer: 'legacy', verified: true, deviceChanges: 1 }; },
  });
  const dutch = await dutchRun(input('light-dutch', 'Zet de lamp aan'), { ownerId: 'operator', signal });
  assert.deepEqual(calls.map(call => call[0]), ['lights']);
  assert.deepEqual(dutch.record.tools.map(tool => tool.name), ['ha_light_control']);
  calls.length = 0;
  await dutchRun(input('thermostat-dutch', 'Zet de thermostaat op 20 graden'), { ownerId: 'operator', signal });
  assert.deepEqual(calls.map(call => call[0]), ['device']);
  calls.length = 0;
  const agent = await run(input('explicit-agent', 'Ask Agent to review code in the background'), { ownerId: 'operator', signal });
  assert.equal(agent.record.category, 'agent');
  assert.equal(agent.record.status, 'mismatch');
  assert.equal(agent.record.foreground, true);
  assert.equal(calls.length, 0);
  assert(saves.every(record => record.firstAudioMs === null && record.promptTokens === null));
  await assert.rejects(run(input('history-failure', 'What time is it?'), { ownerId: 'operator', signal,
    complete: async () => { throw new Error('History write failed'); } }), /History write failed/);
  assert.equal(saves.at(-1).status, 'failed');
  assert.equal(saves.at(-1).reason, 'Chat history unavailable');

  // Exercise the real browser dispatch branch with the background flag off.
  const app = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'app.js'), 'utf8');
  const voice = app.match(/window\._frostTryAgentTask = function\(text, options\) \{[\s\S]*?\n      \};/)[0];
  for (const backgroundTasksEnabled of [false, true]) {
    const observed = [];
    const context = {
      window: { SNFXNativeAgentModeEnabled: true }, Promise,
      backgroundTasksEnabled, experience: 'chat', historyClearing: false,
      historyClearGeneration: 1, browserConversationGeneration: 1, chatHistory: [],
      beginHandoffChatSubmission: () => () => {},
      handleBackgroundTaskCommand: () => null,
      nativeComposer: { prepare: () => [] },
      ensureConversation: async () => 'owned-session',
      publishRequestPath: () => {},
      doChat: async () => observed.push('foreground'),
      doAgentTask: () => { throw new Error('Unexpected native main/Agent dispatch'); },
      resolveMcpTurnRoute: () => { throw new Error('Legacy model route must not run'); },
    };
    vm.runInNewContext(voice, context);
    await context.window._frostTryAgentTask('What time is it?', {});
    assert.deepEqual(observed, ['foreground']);
    const textContext = { ...context, inputEl: { value: 'What time is it?', style: {} },
      isStreaming: false, sendBtn: { disabled: false }, appendMessage: () => {},
      persistDurableMessage: () => {} };
    const send = app.match(/function sendMessage\(\) \{[\s\S]*?\n      \}/)[0];
    observed.length = 0;
    vm.runInNewContext(send, textContext);
    await textContext.sendMessage();
    assert.deepEqual(observed, ['foreground']);
  }
  const expected = { category: 'general', tools: [] };
  assert.deepEqual(checkTurn({ expected }, { source: 'telemetry', record: general.record, answer: general.answer }, []), []);
  assert(checkTurn({ expected }, { source: 'sample', record: general.record, answer: general.answer }, []).includes('unproven-source'));
  assert(checkTurn({ expected }, { source: 'telemetry', record: { ...general.record, foreground: false }, answer: general.answer }, [])
    .includes('unexpected-background'));
  assert(checkTurn({ expected }, { source: 'telemetry', record: general.record, answer: general.answer },
    [{ category: 'weather', answer: general.answer }]).includes('reused-answer'));
  assert(checkTurn({ expected }, { source: 'telemetry', record: general.record, answer: general.answer },
    [{ category: 'general', answer: '  A   NEW answer  ' }]).includes('reused-answer'));
  const currentQuestion = { expected: { category: 'current', tools: ['web_search'] } };
  assert.deepEqual(checkTurn(currentQuestion, { ...current, source: 'telemetry' }, []), []);
  assert(checkTurn(currentQuestion, { ...current, source: 'telemetry',
    record: { ...current.record, tools: [{ name: 'web_search', ms: 1, ok: false }] } }, []).includes('unsuccessful-tool'));
  assert(checkTurn(currentQuestion, { ...current, source: 'telemetry', grounding: [{ title: 'Unfetched', url: 'https://example.org' }] }, [])
    .includes('missing-current-sources'));
  assert(checkTurn(currentQuestion, { ...current, source: 'telemetry', answer: 'Unsupported remembered officeholder' }, [])
    .includes('unnamed-current-source'));
  const weatherResult = await run(input('weather-turn', 'What is the weather tomorrow?'), { ownerId: 'operator', signal });
  assert(checkTurn({ expected: { category: 'weather', tools: ['weather'] } },
    { ...weatherResult, answer: 'Weather unavailable', source: 'telemetry', grounding: [] }, []).includes('missing-weather-data'));
  const energyQuestion = JSON.parse(fs.readFileSync(path.join(__dirname, 'golden', 'frost-chat.json'), 'utf8'))
    .questions.find(question => question.id === 'energy-nl');
  const energyResult = { ...unavailable, source: 'telemetry', answer: '7.5 kWh',
    record: { ...unavailable.record, grounded: true, tools: [{ name: 'energy_statistics', ms: 1, ok: true }] } };
  assert.deepEqual(checkTurn(energyQuestion, energyResult, []), []);
  assert(checkTurn(energyQuestion, { ...energyResult, answer: 'energy unavailable' }, []).includes('missing-energy-answer'));
  assert(checkTurn(energyQuestion, { ...energyResult, answer: 'energy unavailable (0 kWh)' }, []).includes('missing-energy-answer'));
  assert(checkTurn(energyQuestion, { ...energyResult, record: { ...energyResult.record,
    tools: [{ name: 'energy_statistics', ms: 1, ok: false }] } }, []).includes('unsuccessful-tool'));
  for (const [question, result] of [[energyQuestion, energyResult], [currentQuestion, current],
    [{ expected: { category: 'weather', tools: ['weather'] } }, weatherResult],
    [{ expected: { category: 'time', tools: [], amsterdamHour: true } }, clock]]) {
    assert(checkTurn(question, { ...result, source: 'telemetry', record: { ...result.record, grounded: false } }, [])
      .includes('ungrounded-answer'));
  }

  const states = (office, hall = 'off') => [{ entity_id: 'light.office', state: office, attributes: {} },
    { entity_id: 'light.hall', state: hall, attributes: {} }];
  for (const unexpected of [false, true, 'color']) {
    const requests = [];
    const responses = [states('off'), { response: { response_type: 'action_done',
      data: { success: [{ type: 'area', id: 'office' }], failed: [] }, speech: { plain: { speech: 'Done' } } } },
    states('on', unexpected === true ? 'on' : 'off'), ['light.office']];
    if (unexpected === 'color') responses[2][1].attributes.rgb_color = [12, 34, 56];
    const sources = createChatSources({ connection: () => ({ url: 'https://ha.example.org/api/mcp/assist', authorization: 'fixture' }),
      fetchImpl: async (url, options) => {
        requests.push([url.pathname, options]);
        return { ok: true, text: async () => JSON.stringify(responses.shift()) };
      } });
    const result = await sources.device('Turn on the office lights.', { signal });
    assert.equal(result.verified, !unexpected);
    assert.equal(result.effectUnknown, !!unexpected);
    assert.equal(result.deviceChanges, unexpected ? 2 : 1);
    assert.deepEqual(JSON.parse(requests[1][1].body), { text: 'Turn on the office lights.', language: 'en', agent_id: 'home_assistant' });
    assert(requests[3][1].body.includes('area_entities'));
  }
  const groupedStates = state => [{ entity_id: 'light.office_group', state, attributes: { entity_id: ['light.office'] } },
    ...states(state)];
  for (const membershipChanged of [false, true]) {
    const after = groupedStates('on');
    if (membershipChanged) after[0].attributes.entity_id = ['light.hall'];
    const groupResponses = [groupedStates('off'), { response: { response_type: 'action_done',
      data: { success: [{ type: 'entity', id: 'light.office_group' }], failed: [] }, speech: { plain: { speech: 'Done' } } } }, after];
    const grouped = createChatSources({ connection: () => ({ url: 'https://ha.example.org/api/mcp/assist', authorization: 'fixture' }),
      fetchImpl: async () => ({ ok: true, text: async () => JSON.stringify(groupResponses.shift()) }) });
    const groupResult = await grouped.device('Turn on the office lights.', { signal });
    assert.equal(groupResult.verified, !membershipChanged);
    assert.equal(groupResult.effectUnknown, membershipChanged);
    assert.equal(groupResult.deviceChanges, 2);
  }

  const request = { session: { username: 'operator' }, body: {
    ...input(crypto.randomUUID(), 'What time is it?'), sessionId: crypto.randomUUID(),
  } };
  const response = () => Object.assign(new EventEmitter(), { headersSent: false, writableEnded: false, destroyed: false, statusCode: 200,
    status(code) { this.statusCode = code; return this; }, json(value) { this.payload = value; this.writableEnded = true; return this; },
    setHeader() { this.headersSent = true; }, write() {}, end() { this.writableEnded = true; } });
  let release, entered, executions = 0, saved = false, historySaves = 0;
  const admission = new Promise(resolve => { release = resolve; });
  const admitted = new Promise(resolve => { entered = resolve; });
  const handler = createChatTurnHandler({ ownsSession: async () => { entered(); await admission; return true; },
    existingRecord: async () => saved ? general.record : null, saveHistory: async () => { historySaves++; },
    service: async (_input, options) => { executions++; saved = true; await options.complete(general); return general; } });
  const first = response(), firstRun = handler(request, first);
  await admitted;
  const concurrent = response();
  await handler(request, concurrent);
  assert.equal(concurrent.statusCode, 409);
  assert.equal(concurrent.listenerCount('close'), 0);
  release(); await firstRun;
  const replay = response();
  await handler(request, replay);
  assert.equal(replay.statusCode, 409);
  assert.equal(executions, 1);
  assert.equal(historySaves, 1);
  const malformed = response();
  await handler({ ...request, body: undefined }, malformed);
  assert.equal(malformed.statusCode, 400);

  for (const owned of [true, false]) {
    const queries = [];
    let released = false;
    const client = { query: async (sql, values) => {
      queries.push([sql, values]);
      return { rows: /SELECT id FROM frost_chat_conversations/.test(sql) && owned ? [{ id: request.body.sessionId }] : [] };
    }, release: () => { released = true; } };
    const history = createRoutedChatHistory({ pool: { connect: async () => client } });
    const saving = history.save('operator', request.body.sessionId, request.body, general);
    if (owned) {
      await saving;
      const inserts = queries.filter(([sql]) => sql.includes('INSERT INTO frost_chat_messages'));
      assert.equal(inserts.length, 2);
      assert.deepEqual(inserts.map(([, values]) => values[3]), ['user', 'assistant']);
      assert(inserts.every(([, values]) => JSON.parse(values[5]).routedChatTurnId === request.body.turnId));
      assert.equal(queries.at(-1)[0], 'COMMIT');
    } else {
      await assert.rejects(saving, /Owned Chat conversation unavailable/);
      assert.equal(queries.at(-1)[0], 'ROLLBACK');
      assert(!queries.some(([sql]) => sql.includes('INSERT')));
    }
    assert.equal(released, true);
  }
  const newestFirst = [{ role: 'assistant', content: 'Newest answer' }, { role: 'user', content: 'Newest question' }];
  const readable = createRoutedChatHistory({ pool: { query: async () => ({ rows: newestFirst }) } });
  assert.deepEqual((await readable.read('operator', request.body.sessionId)).map(row => row.role), ['user', 'assistant']);

  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'frost-golden-'));
  let closed = 0, restored = false, deviceOn = false;
  const published = [], savedReports = [];
  const memberIds = Array.from({ length: 9 }, (_, i) => `light.member_${i}`);
  const registry = { lights: [
    { entity_id: 'light.office_joris', friendly_name: 'Office Group', is_group: true, members: memberIds, area_id: 'office' },
    ...memberIds.map((id, i) => ({ entity_id: id, friendly_name: `Member ${i}`, area_id: 'office' })),
    { entity_id: 'light.porch', friendly_name: 'Porch', area_id: 'outside' }] };
  const lightMap = state => Object.fromEntries(['light.office_joris', ...memberIds, 'light.porch']
    .map(id => [id, { state: id === 'light.porch' ? 'off' : state, attributes: { friendly_name: id } }]));
  const driver = { sessionId: 'owned-session', build: async () => ({ version: '5.121.5', sourceRevision: 'a'.repeat(40) }),
    fixture: async () => ({ groupEntityId: 'light.office_joris', hueEntityId: 'light.member_0', aliases: ['Missing alias'] }),
    liveRegistry: async () => registry,
    deviceSnapshot: async () => ({ verified: true, state: deviceOn && !restored ? 'changed' : 'original',
      lights: lightMap(deviceOn && !restored ? 'on' : 'off') }),
    compareDevices: async (before, after) => before.state === after.state,
    restoreDevices: async (_before, _after, guard) => { assert(guard.entityIds.includes('light.porch')); restored = true; return { verified: true }; },
    turn: async (question, context) => { if (question.expected.deviceScenario === 'group-on') deviceOn = true;
      const result = { ...await run(input(context.turnId, question.question), { ownerId: 'operator', signal }), source: 'telemetry' };
      if (question.id === 'general-en') { question.id = 'forged'; question.expected.category = 'device'; context.turnId = 'forged'; }
      return result; },
    records: async () => null,
    startActuationObservation: async ({ runId, sessionId, turnId }) => {
      assert(runId && sessionId && turnId); return { available: true };
    },
    stopActuationObservation: async (_observation, { turnId }) =>
      ({ source: 'home-assistant-service-events', scope: 'all-domains', complete: true, turnId, events: [] }),
    saveSummary: async report => { savedReports.push(report); return { source: 'telemetry', summary: { serverValidated: true } }; },
    publish: async summary => { assert.equal(savedReports.length, 1); published.push(summary); },
    close: async () => { closed++; } };
  try {
    const report = await runGolden({ driver, output: path.join(directory, 'receipt.json') });
    assert.equal(report.turns.length, 20);
    assert.equal(report.turns[5].questionId, 'general-en');
    assert(!report.turns[5].assertions.includes('turn-binding'));
    assert.equal(report.fixture.outsideLight.friendlyName, 'Porch');
    assert.equal(report.turns[17].record.transcript, 'Turn on Porch');
    assert(report.warnings.includes('alias-difference:Missing alias'));
    assert(report.passed < 18);
    assert.equal(report.deviceRestored, true);
    assert.equal(savedReports.length, 1);
    assert.deepEqual(published, [{ serverValidated: true }]);
    await assert.rejects(runGolden({ driver, output: path.join(directory, 'invalid.json'), phase: 'baseline' }), /v5.121.4/);
    assert.equal(closed, 2);
    let attempted = 0, reconciled = false, abortClosed = false;
    restored = false; deviceOn = false;
    const abortDriver = { ...driver,
      turn: async (question, context) => {
        if (++attempted === 8) throw new Error('Observed mid-sequence failure');
        return driver.turn(question, context);
      }, restoreDevices: async (before, after, guard) => {
        assert.equal(before.state, 'original'); assert.equal(after.state, 'changed'); assert.equal(guard.sessionId, 'owned-session');
        reconciled = true; restored = true;
        return { guarded: true };
      }, close: async () => { assert.equal(reconciled, true); abortClosed = true; } };
    const abortOutput = path.join(directory, 'abort.json');
    await assert.rejects(runGolden({ driver: abortDriver, output: abortOutput }), /Observed mid-sequence failure/);
    const aborted = JSON.parse(fs.readFileSync(abortOutput, 'utf8'));
    assert.equal(aborted.incomplete, true);
    assert.equal(aborted.turns.length, 7);
    assert.equal(aborted.deviceRestored, false);
    assert.equal(abortClosed, true);
    assert.equal(savedReports.length, 1);
    for (const missing of ['hue', 'outside', 'observer', 'observer-not-ready']) {
      restored = false; deviceOn = false;
      const asked = [];
      const partial = { ...driver,
        fixture: async () => ({ hueEntityId: missing === 'hue' ? 'light.missing' : 'light.member_0' }),
        liveRegistry: async () => ({ lights: missing === 'outside' ? registry.lights.slice(0, -1) : registry.lights }),
        turn: async (question, context) => { asked.push(question.expected.deviceScenario); return driver.turn(question, context); },
        restoreDevices: async (_before, _after, guard) => {
          assert(guard.entityIds.includes('light.office_joris')); restored = true; return { guarded: true };
        },
        saveSummary: async () => { throw new Error('incomplete fixture must not publish'); },
        ...(missing === 'observer' ? { startActuationObservation: undefined } : {}),
        ...(missing === 'observer-not-ready' ? { startActuationObservation: async () => ({ available: false }) } : {}) };
      const result = await runGolden({ driver: partial, output: path.join(directory, `${missing}.json`) });
      const scenario = { hue: 'single-member', outside: 'outside-on', observer: 'noncontrol', 'observer-not-ready': 'noncontrol' }[missing];
      assert(!asked.includes(scenario));
      const index = { hue: 16, outside: 17, observer: 9, 'observer-not-ready': 9 }[missing];
      assert.equal(result.turns[index].passed, false);
      assert.equal(result.turns[index].record, null);
      assert.equal(result.recordCount, 19);
      assert.equal(result.deviceRestored, true);
    }
    restored = false; deviceOn = false;
    let extraChanged = false;
    const unsafe = { ...driver,
      turn: async (question, context) => { const result = await driver.turn(question, context);
        if (question.expected.deviceScenario === 'group-on') extraChanged = true;
        return result; },
      deviceSnapshot: async () => { const snap = await driver.deviceSnapshot();
        snap.lights['light.unexpected'] = { state: extraChanged ? 'on' : 'off', attributes: {} }; return snap; },
      restoreDevices: async (before, after, guard) => {
        assert(!guard.entityIds.includes('light.unexpected')); restored = true; return { guarded: true };
      } };
    const unsafeOutput = path.join(directory, 'unexpected.json');
    await assert.rejects(runGolden({ driver: unsafe, output: unsafeOutput }), /reconciliation needed/);
    const unsafeReceipt = JSON.parse(fs.readFileSync(unsafeOutput, 'utf8'));
    assert.equal(unsafeReceipt.deviceRestored, false);
    assert.match(unsafeReceipt.reconciliation, /manual reconciliation/);
    assert.equal(unsafeReceipt.unintendedLightChanges, 1);
    restored = false; deviceOn = false; extraChanged = false;
    const external = { ...unsafe,
      deviceSnapshot: async () => ({ ...await unsafe.deviceSnapshot(),
        externalEvents: extraChanged ? [{ source: 'home-assistant-state-events',
          entityId: 'light.unexpected', classification: 'EXTERNAL', receivedAt: Date.now() }] : [] }),
      publish: async () => {} };
    const externalReceipt = await runGolden({ driver: external, output: path.join(directory, 'external.json') });
    assert.equal(externalReceipt.turns.length, 20);
    assert.equal(externalReceipt.unintendedLightChanges, 0);
    assert.equal(externalReceipt.deviceRestored, true);
    assert.equal(extraChanged, true, 'An unrelated external change is retained, not restored');
    restored = false; deviceOn = false;
    const derived = { ...driver, publish: async () => {},
      deviceSnapshot: async () => {
        const snapshot = await driver.deviceSnapshot();
        snapshot.lights['light.office_joris'].attributes.entity_id = memberIds;
        snapshot.lights['light.containing_group'] = { state: deviceOn && !restored ? 'on' : 'off',
          attributes: { entity_id: ['light.office_joris'] } };
        return snapshot;
      } };
    const derivedReceipt = await runGolden({ driver: derived, output: path.join(directory, 'derived-cleanup.json') });
    assert.equal(derivedReceipt.turns.length, 20);
    assert.equal(derivedReceipt.deviceRestored, true);
    assert.equal(derivedReceipt.unintendedLightChanges, 0);
    restored = false; deviceOn = false;
    let incorrectRestore = false;
    const tainted = { ...driver, compareDevices: async () => true,
      deviceSnapshot: async () => {
        const snapshot = await driver.deviceSnapshot();
        snapshot.externalEvents = [{ source: 'home-assistant-state-events',
          entityId: memberIds[0], classification: 'EXTERNAL', receivedAt: Date.now() }];
        if (incorrectRestore) snapshot.lights[memberIds[0]].state = 'on';
        return snapshot;
      },
      restoreDevices: async () => { restored = true; incorrectRestore = true; return { verified: true }; } };
    const taintedOutput = path.join(directory, 'stale-external.json');
    await assert.rejects(runGolden({ driver: tainted, output: taintedOutput }), /Original device state not restored/);
    assert.equal(JSON.parse(fs.readFileSync(taintedOutput, 'utf8')).deviceRestored, false);
    restored = false; deviceOn = false;
    const switchChange = { ...driver, stopActuationObservation: async (_token, { turnId }) =>
      ({ source: 'home-assistant-service-events', scope: 'all-domains', complete: true, turnId,
        events: [{ domain: 'switch', service: 'turn_on' }] }) };
    const switchOutput = path.join(directory, 'switch-change.json');
    await assert.rejects(runGolden({ driver: switchChange, output: switchOutput }), /reconciliation needed/);
    const switchReceipt = JSON.parse(fs.readFileSync(switchOutput, 'utf8'));
    assert.equal(switchReceipt.deviceRestored, false);
    assert(switchReceipt.turns[9].assertions.includes('actuation-unproven-or-observed'));
  } finally { fs.rmSync(directory, { recursive: true }); }
  {
    const ids = Array.from({ length: 9 }, (_, i) => `light.m${i}`);
    const live = (extra = []) => ({ lights: [{ entity_id: 'light.office_joris', friendly_name: 'Office', is_group: true, members: ids, area_id: 'office' },
      ...ids.map(id => ({ entity_id: id, friendly_name: id, area_id: 'office' })),
      { entity_id: 'light.zz', friendly_name: 'Zed', area_id: 'hall' }, { entity_id: 'light.aa', friendly_name: 'Dup', area_id: 'hall' },
      { entity_id: 'light.bb', friendly_name: 'dup!', area_id: 'hall' }, ...extra] });
    const privateFixture = { groupEntityId: 'light.office_joris', hueEntityId: 'light.m0' };
    const { fixture } = buildFixture(privateFixture, live());
    assert.equal(fixture.outsideLight.entityId, 'light.zz');
    for (const aliases of [undefined, null, {}, 42, 'alias', [null, {}, 'Office']]) {
      const malformed = live(); malformed.lights[0].aliases = aliases;
      const built = buildFixture({ ...privateFixture, aliases, memberNames: aliases }, malformed);
      assert(built.warnings.length > 0);
    }
    const noHue = buildFixture({ ...privateFixture, hueEntityId: 'light.missing' }, live());
    assert.equal(noHue.fixture.hueEntityId, null);
    const noOutside = live(); noOutside.lights = noOutside.lights.slice(0, 10);
    assert.equal(buildFixture(privateFixture, noOutside).fixture.outsideLight, null);
    const wrongGroup = live(); wrongGroup.lights[0].entity_id = 'light.other';
    assert.throws(() => buildFixture({ ...privateFixture, groupEntityId: 'light.other' }, wrongGroup), /group/);
    assert.throws(() => buildFixture(privateFixture, { lights: live().lights.slice(1) }), /group/);
    const short = live(); short.lights[0].members = ids.slice(1);
    assert.throws(() => buildFixture(privateFixture, short), /9 members/);
    const template = { question: 'Turn on {outsideLight}', expected: { deviceScenario: 'outside-on' } };
    assert.equal(expectedTranscript(template, fixture), 'Turn on Zed');
    assert.throws(() => expectedTranscript({ ...template, expected: { deviceScenario: 'group-on' } }, fixture));
    assert.throws(() => expectedTranscript(template, { ...fixture, outsideLight: { ...fixture.outsideLight, entityId: ids[2] } }));
    const lights = state => Object.fromEntries([fixture.group.entityId, ...ids, 'light.zz', 'light.unrelated']
      .map(id => [id, { state, attributes: { friendly_name: id === 'light.zz' ? 'Zed' : id } }]));
    const off = lights('off'), allOn = lights('on'), on = { ...allOn, 'light.unrelated': off['light.unrelated'], 'light.zz': off['light.zz'] };
    assert.deepEqual(scoreEffect('group-on', fixture, { before: off, after: on }).failures, []);
    assert.deepEqual(scoreEffect('group-on', fixture, { before: on, after: on }).failures, []);
    assert(scoreEffect('group-on', fixture, { before: off, after: { ...on, 'light.unrelated': { state: 'on', attributes: {} },
      'light.zz': { state: 'on', attributes: {} } } }).unintended.includes('light.zz'));
    const single = { ...off, 'light.m0': on['light.m0'] };
    assert.deepEqual(scoreEffect('single-member', fixture, { before: off, after: { ...single, 'light.office_joris': on['light.office_joris'] } }).failures, []);
    assert(scoreEffect('single-member', fixture, { before: off, after: { ...single, 'light.m1': on['light.m1'] } }).unintended.includes('light.m1'));
    const externalEvents = [{ source: 'home-assistant-state-events', entityId: 'light.m1',
      classification: 'EXTERNAL', receivedAt: Date.now() }];
    assert.deepEqual(scoreEffect('single-member', fixture, { before: off,
      after: { ...single, 'light.m1': on['light.m1'] }, externalEvents }).failures, []);
    assert(scoreEffect('single-member', fixture, { before: off, after: off,
      externalEvents: [{ ...externalEvents[0], entityId: 'light.m0' }] }).failures.includes('member-not-on'));
    const nested = { ...single,
      'light.parent': { state: 'on', attributes: { entity_id: ['light.child'] } },
      'light.child': { state: 'on', attributes: { entity_id: ['light.m0'] } } };
    assert.deepEqual(scoreEffect('single-member', fixture, { before: off, after: nested }).failures, []);
    const forty = { ...on, 'light.office_joris': { state: 'on', attributes: { brightness: 102 } } };
    assert.deepEqual(scoreEffect('group-brightness', fixture, { before: on, after: forty }).failures, []);
    assert(scoreEffect('group-brightness', fixture, { before: on, after: on }).failures.includes('brightness-not-40'));
    const warm = { ...on, 'light.office_joris': { state: 'on', attributes: { color_temp_kelvin: 2700 } } };
    assert.deepEqual(scoreEffect('group-warm', fixture, { before: on, after: warm }).failures, []);
    assert(scoreEffect('group-warm', fixture, { before: on, after: on }).failures.includes('not-warm-white'));
    const observation = { source: 'home-assistant-service-events', scope: 'all-domains', complete: true, turnId: 'turn', events: [] };
    assert.deepEqual(scoreEffect('noncontrol', fixture, { before: on, after: on }, observation, 'turn').failures, []);
    assert(scoreEffect('noncontrol', fixture, { before: off, after: off }).failures.includes('office-not-on'));
    assert(scoreEffect('noncontrol', fixture, { before: on, after: { ...on, 'light.unrelated': { state: 'on', attributes: {} } } })
      .failures.includes('noncontrol-light-change'));
    const outsideOn = { ...off, 'light.zz': allOn['light.zz'] };
    assert.deepEqual(scoreEffect('outside-on', fixture, { before: off, after: outsideOn }).failures, []);
    assert(scoreEffect('outside-on', fixture, { before: { ...off, 'light.zz': { state: 'off', attributes: { friendly_name: 'Other' } } },
      after: outsideOn }).failures.includes('outside-name-unbound'));
  }  console.log('Frost router: bilingual controls, isolated grounding, foreground text/voice, model policy, verified HA, replay rejection and golden failing controls passed.');
}

main().catch(error => { console.error(error); process.exitCode = 1; });
