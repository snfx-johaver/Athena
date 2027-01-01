'use strict';

const assert = require('assert');
const { createCalendarFastPath, createNativeCalendarLookup, createHouseholdFastPath, parseIntent } = require('../lib/householdFastPath');

let failed = 0;
async function check(name, fn) {
  try { await fn(); console.log(`ok ${name}`); } catch (error) { failed++; console.log(`FAIL ${name}\n${error.stack}`); }
}

function fake(entities, states = {}) {
  const calls = [];
  return {
    calls,
    options: {
      resolveMcp: () => ({ servers: [{ id: 'ha', url: 'http://example.invalid/x', enabled: true }] }),
      listTools: async () => ({ ok: true, routes: { ha_search: 'r', ha_get_state: 'r', ha_call_service: 'r' } }),
      callTool: async (_route, name, args) => {
        calls.push([name, args]);
        if (name === 'ha_search') return { ok: true, text: JSON.stringify({ results: entities.filter(e => e.entity_id.startsWith(`${args.domain_filter}.`)) }) };
        if (name === 'ha_get_state') return { ok: true, text: JSON.stringify({ data: states[args.entity_id] }) };
        return { ok: true, text: JSON.stringify({ success: true }) };
      },
    },
  };
}

(async () => {
  await check('intents cover Dutch and English reads and switches', () => {
    assert.deepStrictEqual(parseIntent('Wat is de temperatuur in het kantoor?'), { kind: 'climate', action: 'state', area: 'office' });
    assert.deepStrictEqual(parseIntent('How many lights are on in my office?'), { kind: 'light', action: 'count-on', area: 'office' });
    assert.deepStrictEqual(parseIntent('Hoeveel lampen staan aan in mijn kantoor?'), { kind: 'light', action: 'count-on', area: 'office' });
    assert.strictEqual(parseIntent('zet het licht aan in het kantoor').action, 'on');
    assert.strictEqual(parseIntent('turn the lights off').action, 'off');
    assert.strictEqual(parseIntent('pause the music').action, 'pause');
  });

  await check('read-only home state fast paths cover lights, switches, covers, locks and sensors', async () => {
    const f = fake([
      { entity_id: 'light.office', friendly_name: 'Office Light' },
      { entity_id: 'switch.office_fan', friendly_name: 'Office Fan' },
      { entity_id: 'cover.office_blinds', friendly_name: 'Office Blinds' },
      { entity_id: 'lock.office_door', friendly_name: 'Office Door' },
      { entity_id: 'sensor.office_humidity', friendly_name: 'Office Humidity' },
    ], {
      'light.office': { entity_id: 'light.office', state: 'on' },
      'switch.office_fan': { entity_id: 'switch.office_fan', state: 'off' },
      'cover.office_blinds': { entity_id: 'cover.office_blinds', state: 'open' },
      'lock.office_door': { entity_id: 'lock.office_door', state: 'locked' },
      'sensor.office_humidity': { entity_id: 'sensor.office_humidity', state: '43', attributes: { unit_of_measurement: '%' } },
    });
    const run = createHouseholdFastPath(f.options);
    assert.match((await run('Are the lights on in my office')).text, /Office Light is on/);
    assert.match((await run('Is het licht aan in mijn kantoor')).text, /staat aan/);
    assert.match((await run('Zijn de lampen aan in mijn kantoor')).text, /staat aan/);
    assert.match((await run('Are the lights on in my offkce')).text, /Office Light is on/);
    assert.ok(!f.calls.some(([name]) => name === 'ha_call_service'),
      'interrogative reads, including typo correction, never change devices');
    assert.match((await run('Are the switches on in my office')).text, /Office Fan is off/);
    assert.match((await run('Are the covers open in my office')).text, /Office Blinds is open/);
    assert.match((await run('Is the office door locked')).text, /Office Door is locked/);
    assert.match((await run('What is the office humidity sensor level')).text, /Office Humidity is 43/);
  });

  await check('general living-room actions resolve one configured entity and never use the read fast path', async () => {
    const f = fake([
      { entity_id: 'light.living_room_main', friendly_name: 'Living Room Main' },
      { entity_id: 'light.office', friendly_name: 'Office Light' },
    ], {
      'light.living_room_main': { entity_id: 'light.living_room_main', state: 'off' },
    });
    const run = createHouseholdFastPath(f.options);
    const result = await run('Turn the living room lights on');
    assert.equal(result?.action, 'on');
    assert.equal(result?.entityId, 'light.living_room_main');
    assert.ok(f.calls.some(([name, args]) => name === 'ha_call_service'
      && args.domain === 'light' && args.service === 'turn_on'
      && args.entity_id === 'light.living_room_main'));
    const serviceCalls = f.calls.filter(([name]) => name === 'ha_call_service').length;
    const read = await run('Are the living room lights on', { readOnly: true });
    assert.equal(read?.action, 'state');
    assert.equal(f.calls.filter(([name]) => name === 'ha_call_service').length, serviceCalls);
  });

  await check('read-only admission never dispatches household effects for questions or commands', async () => {
    const f = fake([{ entity_id: 'light.office', friendly_name: 'Office Light' }], {
      'light.office': { entity_id: 'light.office', state: 'on' },
    });
    const run = createHouseholdFastPath(f.options);
    for (const phrase of ['Are the lights on in my office?', 'Are the lights on in my offkce?',
      'Zijn de lampen aan in mijn kantoor?', 'Staat het licht aan in het kantoor?']) {
      const result = await run(phrase, { readOnly: true });
      assert.equal(result?.action, 'state', phrase);
    }
    for (const phrase of ['Are the lights on or off in my office?',
      'Zijn de lampen aan of uit in mijn kantoor?']) {
      const result = await run(phrase, { readOnly: true });
      assert.ok(result === null || result.action === 'state', phrase);
    }
    for (const phrase of ['Turn the lights on in my office',
      'Zet de lampen aan in mijn kantoor', 'Turn the lights on in my offkce']) {
      assert.equal(await run(phrase, { readOnly: true }), null, phrase);
    }
    for (const phrase of ['How many lights are on in my office?', 'Hoeveel lampen staan aan in mijn kantoor?']) {
      assert.equal(await run(phrase, { readOnly: true }), null, phrase);
    }
    assert.ok(!f.calls.some(([name]) => name === 'ha_call_service'));
  });

    await check('fixed home reads use only Assist-exposed entities and fail closed on exposure failure', async () => {
      const { createFrostReadOnly } = require('../lib/frostReadOnly');
      const { classifyTurn } = require('../lib/turnRouter');
      const requested = [];
      let phrased = 0;
      let exposure = new Set(['light.office_public']);
      const reader = createFrostReadOnly({
        homeConfig: () => ({ url: 'https://home.example.test', token: 'fixture', mapping: {
          badges: [
            { entity: 'light.office_public', name: 'Public lamp' },
            { entity: 'light.office_private', name: 'Private lamp' },
          ],
          physicalLightGroups: [['light.office_public', 'light.office_private']],
        } }),
        readHomeExposure: async () => {
          if (exposure === null) throw new Error('fixture exposure denied');
          return exposure;
        },
        phrase: async value => { phrased++; return value; },
        logger: { warn() {} },
        fetchImpl: async (target, options) => {
          const path = new URL(target).pathname;
          requested.push([path, options.method]);
          assert.equal(path, '/api/states/light.office_public');
          return new Response(JSON.stringify({ entity_id: 'light.office_public', state: 'on',
            attributes: { friendly_name: 'Office public' } }));
        },
      });
      const text = 'Are the lights on in my office?';
      const run = () => reader(classifyTurn(text), text, { language: 'en' });
      const result = await run();
      assert.match(result.text, /Public lamp is on/);
      assert.doesNotMatch(result.text, /Private/);
      assert.deepEqual(requested, [['/api/states/light.office_public', 'GET']]);
      requested.length = 0;
      exposure = new Set();
      assert.match((await run()).text, /read stage is unavailable/);
      exposure = null;
      assert.match((await run()).text, /read stage is unavailable/);
      assert.deepEqual(requested, []);
      assert.equal(phrased, 0);
    });

    await check('Assist exposure protocol accepts only confirmed conversation exposure', async () => {
      const { EventEmitter } = require('node:events');
      const { readAssistExposure } = require('../lib/homeAssistantExposure');
      let response;
      const sent = [];
      class Socket extends EventEmitter {
        constructor(url, options) {
          super();
          assert.equal(String(url), 'wss://home.example.test/api/websocket');
          assert.equal(options.followRedirects, false);
          queueMicrotask(() => this.emit('message', Buffer.from('{"type":"auth_required"}')));
        }
        send(data) {
          const message = JSON.parse(data);
          sent.push(message);
          queueMicrotask(() => this.emit('message', Buffer.from(JSON.stringify(
            message.type === 'auth' ? { type: 'auth_ok' } : response))));
        }
        terminate() {}
      }
      const run = () => readAssistExposure(new URL('https://home.example.test'), 'fixture',
        AbortSignal.timeout(1000), Socket);
      response = { id: 1, type: 'result', success: true, result: { exposed_entities: {
        'light.public': { conversation: true }, 'light.private': { conversation: false },
        'light.alexa': { 'cloud.alexa': true }, 'light.invalid': { conversation: 'true' },
      } } };
      assert.deepEqual(await run(), new Set(['light.public']));
      assert.deepEqual(sent, [{ type: 'auth', access_token: 'fixture' },
        { id: 1, type: 'homeassistant/expose_entity/list' }]);
      for (response of [
        { id: 1, type: 'result', success: false },
        { id: 1, type: 'result', success: true, result: { exposed_entities: [] } },
        { id: 1, type: 'result', success: true, result: { exposed_entities: { 'light.x': null } } },
        { id: 2, type: 'result', success: true, result: { exposed_entities: {} } },
      ]) await assert.rejects(run, /home-exposure-unavailable/);
      const controller = new AbortController();
      controller.abort();
      await assert.rejects(() => readAssistExposure(new URL('https://home.example.test'), 'fixture',
        controller.signal, Socket), /home-exposure-unavailable/);
      let terminated = false;
      class SilentSocket extends EventEmitter {
        terminate() { terminated = true; }
      }
      const deadline = new AbortController();
      const pending = readAssistExposure(new URL('https://home.example.test'), 'fixture',
        deadline.signal, SilentSocket);
      deadline.abort();
      await assert.rejects(pending, /home-exposure-unavailable/);
      assert.equal(terminated, true);
    });

  await check('Assist exposure lookup uses the stock WebSocket handshake', async () => {
    const { WebSocketServer } = require('ws');
    const { once } = require('node:events');
    const { readAssistExposure } = require('../lib/homeAssistantExposure');
    const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
    await once(server, 'listening');
    const commands = [];
    server.on('connection', socket => {
      socket.send(JSON.stringify({ type: 'auth_required' }));
      socket.on('message', raw => {
        const command = JSON.parse(raw);
        commands.push(command);
        socket.send(JSON.stringify(command.type === 'auth' ? { type: 'auth_ok' } : {
          id: command.id, type: 'result', success: true,
          result: { exposed_entities: { 'light.office': { conversation: true } } },
        }));
      });
    });
    try {
      const base = new URL(`http://127.0.0.1:${server.address().port}`);
      assert.deepEqual(await readAssistExposure(base, 'fixture', AbortSignal.timeout(2000)),
        new Set(['light.office']));
      assert.deepEqual(commands.map(command => command.type), ['auth', 'homeassistant/expose_entity/list']);
    } finally {
      await new Promise(resolve => server.close(resolve));
    }
  });

  await check('area registry lookup sends only fixed list and get commands and fails closed', async () => {
    const { WebSocketServer } = require('ws');
    const { once } = require('node:events');
    const { readAreaRegistry } = require('../lib/homeAssistantExposure');
    const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
    await once(server, 'listening');
    const results = {
      'config/area_registry/list': [{ area_id: 'office_fixture', name: 'Office Fixture', aliases: [] }],
      // Larger than the exposure-list payload limit, like a real device registry.
      'config/device_registry/list': [{ id: 'device-1', area_id: 'office_fixture', name: 'x'.repeat(700000) }],
      'config/entity_registry/get_entries': { 'sensor.a': { area_id: null, device_id: 'device-1' }, 'sensor.b': null },
    };
    let commands = [];
    let denied = '';
    server.on('connection', socket => {
      socket.send(JSON.stringify({ type: 'auth_required' }));
      socket.on('message', raw => {
        const command = JSON.parse(raw);
        commands.push(command);
        socket.send(JSON.stringify(command.type === 'auth' ? { type: 'auth_ok' } : {
          id: command.id, type: 'result', success: command.type !== denied, result: results[command.type],
        }));
      });
    });
    try {
      const base = new URL(`http://127.0.0.1:${server.address().port}`);
      const registry = await readAreaRegistry(base, 'fixture', AbortSignal.timeout(2000), ['sensor.a', 'sensor.b']);
      assert.deepEqual(registry.areas, results['config/area_registry/list']);
      assert.deepEqual(registry.entities, results['config/entity_registry/get_entries']);
      assert.equal(registry.devices[0].area_id, 'office_fixture');
      assert.deepEqual(commands.slice(1), [
        { id: 1, type: 'config/area_registry/list' },
        { id: 2, type: 'config/device_registry/list' },
        { id: 3, type: 'config/entity_registry/get_entries', entity_ids: ['sensor.a', 'sensor.b'] },
      ]);
      for (denied of Object.keys(results)) {
        await assert.rejects(() => readAreaRegistry(base, 'fixture', AbortSignal.timeout(2000), ['sensor.a']),
          /home-area-registry-unavailable/);
      }
    } finally {
      await new Promise(resolve => server.close(resolve));
    }
  });

  await check('native chat fails closed on household read misses without dispatching effects', async () => {
    const { createOpenClawRuntimeAdapter } = require('../lib/agentRuntimeAdapters');
    const { createFrostReadOnly } = require('../lib/frostReadOnly');
    const { sessionKeyFor } = require('../lib/openclawAgent');
    const f = fake([], {});
    let modelCalls = 0;
    const adapter = createOpenClawRuntimeAdapter({
      nativeAgentAdmission: async () => ({ ok: true }),
      householdFastPath: () => { throw new Error('legacy household client used'); },
      readOnlyFastPath: async () => null,
      runConversation: async () => { modelCalls++; return { ok: true, text: 'The request is ready.' }; },
    });
    const task = { objective: '', repository_context: { nativeAgent: {
      origin: 'openclaw-native-v1', binding: 'native-chat-turn-v1', agentId: 'frost',
      sessionSeed: 'fixture', sessionKey: sessionKeyFor('fixture', 'frost'),
      runId: '00000000-0000-4000-8000-000000000002', envelope: { experience: 'chat' },
    } } };
    for (const [objective, expected] of [
      ['Are the lights on in my office?', 'I cannot check the home state: the read stage is unavailable.'],
      ['Are the lights on in my offkce?', 'I cannot check the home state: the read stage is unavailable.'],
      ['Zijn de lampen aan in mijn kantoor?', 'Ik kan de status van het huis niet controleren: de uitleesstap is niet beschikbaar.'],
      ['Wat is de temperatuur in het kantoor?', 'Ik kan de status van het huis niet controleren: de uitleesstap is niet beschikbaar.'],
    ]) {
      const events = [];
      const answer = await adapter.startNativeTurn({ ...task, objective }, {
        onLifecycleEvent: event => events.push(event),
      });
      assert.equal(answer.text, expected, objective);
      assert.equal(answer.answerSource, 'household-fast-path');
      assert.equal(answer.nativeSubmission.state, 'not_submitted');
      assert.equal(events.at(-1).text, expected);
    }
    assert.equal(modelCalls, 0);
    assert.ok(!f.calls.some(([name]) => name === 'ha_call_service'));

    const requests = [];
    const positive = createFrostReadOnly({
      readHomeExposure: async () => new Set(['light.office']),
      homeConfig: () => ({ url: 'https://home.example.test', token: 'fixture',
        mapping: { badges: [{ entity: 'light.office', name: 'Office Light' }] } }),
      phrase: async value => value,
      logger: { warn() {} },
      fetchImpl: async (url, options) => {
        requests.push({ url: String(url), method: options.method });
        return new Response(JSON.stringify({ entity_id: 'light.office', state: 'on' }), { status: 200 });
      },
    });
    const hit = await createOpenClawRuntimeAdapter({
      nativeAgentAdmission: async () => ({ ok: true }),
      readOnlyFastPath: positive,
      runConversation: async () => { modelCalls++; return { ok: true, text: 'unexpected' }; },
    }).startNativeTurn({ ...task, objective: 'Are the lights on in my office?' });
    assert.equal(hit.text, 'Office Light is on.');
    assert.equal(hit.answerSource, 'household-fast-path');
    assert.equal(hit.nativeSubmission.state, 'not_submitted');
    assert.deepEqual(requests.map(request => request.method), ['GET']);
    assert.match(requests[0].url, /\/api\/states\/light\.office$/);
    assert.equal(modelCalls, 0);

    const livingRoomRequests = [];
    const livingRoom = createFrostReadOnly({
      readHomeExposure: async () => new Set(['light.living_room_main']),
      homeConfig: () => ({ url: 'https://home.example.test', token: 'fixture',
        mapping: { badges: [] } }),
      phrase: async value => value,
      logger: { warn() {} },
      fetchImpl: async (url, options) => {
        livingRoomRequests.push({ url: String(url), method: options.method });
        return new Response(JSON.stringify({
          entity_id: 'light.living_room_main',
          state: 'on',
          attributes: { friendly_name: 'Living Room Main', area_id: 'living_room' },
        }), { status: 200 });
      },
    });
    const livingHit = await createOpenClawRuntimeAdapter({
      nativeAgentAdmission: async () => ({ ok: true }),
      readOnlyFastPath: livingRoom,
      runConversation: async () => { modelCalls++; return { ok: true, text: 'unexpected' }; },
    }).startNativeTurn({ ...task, objective: 'Are the living room lights on?' });
    assert.equal(livingHit.text, 'Living Room Main is on.');
    assert.equal(livingHit.answerSource, 'household-fast-path');
    assert.match(livingRoomRequests[0].url, /\/api\/states\/light\.living_room_main$/);
    assert.equal(livingRoomRequests.length, 1);
    assert.equal(modelCalls, 0);

    const partialMappingRequests = [];
    const partialMappingStates = [
      { entity_id: 'light.living_room_main', state: 'on', attributes: { friendly_name: 'Living Room Main' } },
      { entity_id: 'light.living_room_reading', state: 'off', attributes: { friendly_name: 'Reading Lamp', area_id: 'living_room' } },
      { entity_id: 'light.office', state: 'off', attributes: { friendly_name: 'Office Light' } },
    ];
    const partialMapping = createFrostReadOnly({
      readHomeExposure: async () => new Set(partialMappingStates.map(state => state.entity_id)),
      homeConfig: () => ({ url: 'https://home.example.test', token: 'fixture',
        mapping: { badges: [{ entity: 'light.living_room_main', name: 'Main Light' }] } }),
      phrase: async value => value,
      logger: { warn() {} },
      fetchImpl: async (url, options) => {
        partialMappingRequests.push({ url: String(url), method: options.method });
        const entityId = decodeURIComponent(new URL(url).pathname.slice('/api/states/'.length));
        const state = partialMappingStates.find(item => item.entity_id === entityId);
        return new Response(JSON.stringify(state), { status: 200 });
      },
    });
    const partialHit = await createOpenClawRuntimeAdapter({
      nativeAgentAdmission: async () => ({ ok: true }),
      readOnlyFastPath: partialMapping,
      runConversation: async () => { modelCalls++; return { ok: true, text: 'unexpected' }; },
    }).startNativeTurn({ ...task, objective: 'Are the living room lights on?' });
    assert.match(partialHit.text, /Main Light is on/);
    assert.match(partialHit.text, /Reading Lamp is off/);
    assert.equal(partialMappingRequests.filter(request => /\/api\/states$/.test(request.url)).length, 0);
    assert.equal(partialMappingRequests.filter(request => /\/api\/states\/light\./.test(request.url)).length, 3);
    assert.equal(modelCalls, 0);

    const overflowRequests = [];
    const overflow = createFrostReadOnly({
      readHomeExposure: async () => new Set(Array.from({ length: 501 }, (_, index) => `light.living_room_${index}`)),
      homeConfig: () => ({ url: 'https://home.example.test', token: 'fixture',
        mapping: { badges: [{ entity: 'light.living_room_0', name: 'Living Room 0' }] } }),
      phrase: async value => value,
      logger: { warn() {} },
      fetchImpl: async (url, options) => {
        overflowRequests.push({ url: String(url), method: options.method });
        return new Response('{}', { status: 200 });
      },
    });
    const overflowHit = await createOpenClawRuntimeAdapter({
      nativeAgentAdmission: async () => ({ ok: true }),
      readOnlyFastPath: overflow,
      runConversation: async () => { modelCalls++; return { ok: true, text: 'unexpected' }; },
    }).startNativeTurn({ ...task, objective: 'Are the living room lights on?' });
    assert.match(overflowHit.text, /read stage is unavailable/);
    assert.deepEqual(overflowRequests, []);
    assert.equal(modelCalls, 0);

    // More exposed lights than one answer may hold must not block a small area.
    const { classifyTurn } = require('../lib/turnRouter');
    const largeHome = (officeCount) => {
      const states = new Map(Array.from({ length: 105 }, (_, index) => {
        const office = index < officeCount;
        const entity_id = office ? `light.office_${index}` : `light.hall_${index}`;
        return [entity_id, { entity_id, state: 'off',
          attributes: { friendly_name: office ? `Office ${index}` : `Hall ${index}` } }];
      }));
      let active = 0;
      const stats = { peak: 0 };
      const read = createFrostReadOnly({
        readHomeExposure: async () => new Set(states.keys()),
        homeConfig: () => ({ url: 'https://home.example.test', token: 'fixture', mapping: { badges: [] } }),
        phrase: async value => value,
        logger: { warn() {} },
        fetchImpl: async url => {
          stats.peak = Math.max(stats.peak, ++active);
          await new Promise(resolve => setImmediate(resolve));
          active--;
          return new Response(JSON.stringify(states.get(decodeURIComponent(new URL(url).pathname.split('/').pop()))));
        },
      });
      return { stats, read };
    };
    for (const [objective, language, expected] of [
      ['Are the office lights on?', 'en', /^Lights in office: Office 0 is off; .*Office 4 is off\.$/],
      ['Staan de lampen in mijn kantoor aan?', 'nl', /^Lampen in kantoor: Office 0 staat uit; .*Office 4 staat uit\.$/],
    ]) {
      const { stats, read } = largeHome(5);
      const answer = await read(classifyTurn(objective), objective, { language });
      assert.match(answer.text, expected, objective);
      assert.equal(stats.peak, 8);
    }
    const tooMany = largeHome(101);
    assert.match((await tooMany.read(classifyTurn('Are the office lights on?'), 'Are the office lights on?',
      { language: 'en' })).text, /read stage is unavailable/);
    const missing = await createOpenClawRuntimeAdapter({
      nativeAgentAdmission: async () => ({ ok: true }),
      runConversation: async () => { modelCalls++; return { ok: true, text: 'unexpected' }; },
    }).startNativeTurn({ ...task, objective: 'Are the lights on in my office?' });
    assert.equal(missing.answerSource, 'household-fast-path');
    assert.match(missing.text, /read stage is unavailable/);
    assert.equal(modelCalls, 0);

    for (const variant of [
      { native: { attachments: [{ id: 'fixture' }] } },
      { native: { chatHandoff: { id: 'fixture' } } },
      { native: { executionMode: 'background' } },
      { native: { envelope: { experience: 'code' } } },
      { parent_task_id: 'fixture' },
    ]) {
      const guardedTask = { ...task, objective: 'Are the lights on in my office?',
        ...(variant.parent_task_id ? { parent_task_id: variant.parent_task_id } : {}),
        repository_context: { nativeAgent: { ...task.repository_context.nativeAgent, ...variant.native } } };
      const guarded = await createOpenClawRuntimeAdapter({
        nativeAgentAdmission: async () => ({ ok: true }),
        readOnlyFastPath: async () => { throw Error('guarded task reached read integration'); },
        runConversation: async () => { modelCalls++; return { ok: true, text: 'unexpected' }; },
      }).startNativeTurn(guardedTask);
      assert.match(guarded.text, /read stage is unavailable/);
      assert.equal(guarded.nativeSubmission.state, 'not_submitted');
    }
    assert.equal(modelCalls, 0);

    const controller = new AbortController();
    const cancelled = await createOpenClawRuntimeAdapter({
      nativeAgentAdmission: async () => ({ ok: true }),
      readOnlyFastPath: async () => { controller.abort(); return null; },
      runConversation: async () => { modelCalls++; return { ok: true, text: 'unexpected' }; },
    }).startNativeTurn({ ...task, objective: 'Are the lights on in my office?' }, { signal: controller.signal });
    assert.equal(cancelled.code, 'client_gone');
    assert.equal(modelCalls, 0);

    for (const objective of ['Turn the lights on in my office', 'Set the office temperature to 21 degrees',
      'Tell me a short joke']) {
      await adapter.startNativeTurn({ ...task, objective });
    }
    assert.equal(modelCalls, 3, 'writes and unrelated turns retain native dispatch');
    assert.ok(!f.calls.some(([name]) => name === 'ha_call_service'));
  });

  await check('read-widget requests cannot display after cancellation or on guarded turns', async () => {
    const { createOpenClawRuntimeAdapter } = require('../lib/agentRuntimeAdapters');
    const { sessionKeyFor } = require('../lib/openclawAgent');
    const native = { origin: 'openclaw-native-v1', binding: 'native-chat-turn-v1', agentId: 'frost',
      sessionSeed: 'fixture', sessionKey: sessionKeyFor('fixture', 'frost'),
      runId: '00000000-0000-4000-8000-000000000002', envelope: { experience: 'chat' } };
    const task = { objective: 'Show the weather', repository_context: { nativeAgent: native } };
    const controller = new AbortController();
    const events = [];
    const adapter = createOpenClawRuntimeAdapter({
      nativeAgentAdmission: async () => ({ ok: true }),
      readOnlyFastPath: async () => { controller.abort(); return { text: 'Read result.' }; },
      runConversation: async () => { throw new Error('Unexpected model call'); },
    });
    const cancelled = await adapter.startNativeTurn(task, {
      signal: controller.signal, onLifecycleEvent: event => events.push(event),
    });
    assert.equal(cancelled.code, 'client_gone');
    assert.ok(!events.some(event => event.presentation));
    const guarded = await adapter.startNativeTurn({
      ...task, repository_context: { nativeAgent: { ...native, attachments: [{ id: 'fixture' }] } },
    }, { onLifecycleEvent: event => events.push(event) });
    assert.match(guarded.text, /unavailable/);
    assert.ok(!events.some(event => event.presentation));
  });

  await check('filler variants keep the original intent and entity identity', () => {
    for (const [clean, spoken] of [
      ['turn the light on', 'OK Frost, turn, uh, the light on'],
      ['what is the temperature in the office', 'What, uh, is the temperature in the office?'],
    ]) assert.deepStrictEqual(parseIntent(spoken), parseIntent(clean), spoken);
    assert.equal(parseIntent('turn the light on in uh office'), null);
    assert.equal(parseIntent("What's the temperature in, uh, the office?"), null);
    assert.equal(parseIntent('turn the light on in, uh, office'), null);
    assert.equal(parseIntent('turn the uh light on', {}, { 'uh light': 'Desk Alpha' }), null);
    for (const text of ['turn, uh, the light on, tell me the time',
      "do not, uh, turn the light on", 'turn, uh, the light on and turn off the music']) {
      assert.equal(parseIntent(text), null, text);
    }
  });

  await check('ambiguous filler and combined actions never reach the connector', async () => {
    let calls = 0;
    const run = createHouseholdFastPath({ resolveMcp: () => { calls++; return null; },
      deviceAliases: () => ({ 'uh light': 'Desk Alpha' }) });
    for (const text of ['turn the uh light on', 'turn the light on in uh office',
      "What's the temperature in, uh, the office?", 'turn the light on in, uh, office',
      'turn, uh, the light on, tell me the time', "do not, uh, turn the light on"]) {
      assert.equal(await run(text), null, text);
    }
    assert.equal(calls, 0);
  });

  await check('conversational English does not turn negated or combined requests into actions', async () => {
    const f = fake([{ entity_id: 'light.desk', friendly_name: 'Desk' }]);
    const run = createHouseholdFastPath(f.options);
    for (const text of ['Hey, Frost, um, could you please TURN THE LIGHT ON, please?',
      'Frost, can you turn the light on?']) {
      assert.equal((await run(text)).action, 'on', text);
    }
    const before = f.calls.length;
    for (const text of ["Frost, don't turn the light on", 'Frost, do not turn the light off',
      'Hey Frost, turn the light on and tell me the time', 'Turn the light on, tell me the weather',
      'Turn the light on. What time is it?', 'Turn the light on tell me the time',
      'Turn the light on if the office is empty', 'Turn the light on but leave the music alone',
      'Zet het licht niet aan']) {
      assert.equal(await run(text), null, text);
    }
    assert.equal(f.calls.length, before, 'rejected requests do not reach Home Assistant');
  });

  await check('unmatched, weather and set-point turns fall back to chat', () => {
    for (const text of ['wat voor weer is het', 'what is on my calendar on friday', 'add a meeting to my calendar tomorrow',
      'set the heating to 21 degrees',
      'zet de verwarming op 21 graden', 'hallo', 'licht']) assert.strictEqual(parseIntent(text), null, text);
  });

  await check('a temperature read answers from state without a model', async () => {
    const { options, calls } = fake([{ entity_id: 'climate.office', friendly_name: 'Office' }],
      { 'climate.office': { entity_id: 'climate.office', state: 'auto', attributes: { current_temperature: 21.5, unit_of_measurement: '°C' } } });
    const hit = await createHouseholdFastPath(options)('wat is de temperatuur in het kantoor');
    assert.match(hit.text, /Office is 21\.5/);
    assert.ok(!calls.some(([name]) => name === 'ha_call_service'));
  });

  await check('settings aliases map a Dutch area name to the exact Home Assistant area', async () => {
    assert.strictEqual(parseIntent('wat is de temperatuur in het kantoor', { kantoor: 'Office Joris' }).area, 'office joris');
    const { options } = fake([{ entity_id: 'climate.office_joris', friendly_name: 'Office Joris' }, { entity_id: 'climate.office', friendly_name: 'Office' }],
      { 'climate.office_joris': { entity_id: 'climate.office_joris', state: 'auto', attributes: { current_temperature: 19, temperature_unit: '°C' } } });
    const hit = await createHouseholdFastPath({ ...options, areaAliases: () => ({ kantoor: 'Office Joris' }) })('wat is de temperatuur in het kantoor');
    assert.strictEqual(hit.entityId, 'climate.office_joris');
  });

  await check('configured temperature sensor reads only its exact entity for a Dutch area alias', async () => {
    const id = process.env.HOUSEHOLD_TEST_TEMPERATURE_ENTITY || 'sensor.office_fixture_temperature';
    const f = fake([{ entity_id: 'sensor.other_temperature' }],
      { [id]: { entity_id: id, state: '19.1', attributes: {
        device_class: 'temperature', unit_of_measurement: '°C', friendly_name: 'Office Fixture Temperature',
      } } });
    const run = createHouseholdFastPath({ ...f.options, areaAliases: () => ({ kantoor: 'Office Fixture' }),
      temperatureEntities: () => ({ 'Office Fixture': id }) });
    const hit = await run('wat is de temperatuur in het kantoor');
    assert.equal(hit.entityId, id);
    assert.equal(hit.text, 'De temperatuur bij Office Fixture Temperature is 19.1 °C.');
    assert.deepEqual(f.calls, [['ha_get_state', { entity_id: id }]]);
  });

  await check('configured temperature reads fail closed for absent, invalid or ambiguous data', async () => {
    const id = process.env.HOUSEHOLD_TEST_TEMPERATURE_ENTITY || 'sensor.office_fixture_temperature';
    const valid = { entity_id: id, state: '19.1', attributes: { device_class: 'temperature', unit_of_measurement: '°C' } };
    for (const [mapping, state] of [
      [{ 'Office Fixture': id }, undefined],
      [{ 'Office Fixture': id }, { ...valid, state: 'unavailable' }],
      [{ 'Office Fixture': id }, { ...valid, entity_id: 'sensor.other_temperature' }],
      [{ 'Office Fixture': id }, { ...valid, attributes: { device_class: 'temperature' } }],
      [{ 'Office Fixture': id }, { ...valid, attributes: { device_class: 'humidity', unit_of_measurement: '°C' } }],
      [{ 'Office Fixture': id, 'office fixture': id }, valid],
      [{ 'Office Fixture': 'light.office_fixture' }, valid],
      [null, valid],
    ]) {
      const f = fake([{ entity_id: 'climate.office_fixture', friendly_name: 'Office Fixture' }], { [id]: state });
      const run = createHouseholdFastPath({ ...f.options, areaAliases: () => ({ kantoor: 'Office Fixture' }),
        temperatureEntities: () => mapping });
      assert.equal(await run('wat is de temperatuur in het kantoor'), null);
      assert.ok(!f.calls.some(([name]) => name === 'ha_call_service' || name === 'ha_search'));
    }
  });

  await check('the logged office question reads the actual keyed state and unit without actions', async () => {
    const f = fake([{ entity_id: 'climate.kantoor', friendly_name: 'Kantoor' }]);
    const call = f.options.callTool;
    f.options.callTool = async (route, name, args) => name === 'ha_get_state'
      ? (f.calls.push([name, args]), { ok: true, text: JSON.stringify({ data: { states: {
        'climate.kantoor': { state: 'heat', attributes: { current_temperature: 20.7, unit_of_measurement: '°F' } },
      } } }) }) : call(route, name, args);
    const result = await createHouseholdFastPath(f.options)("What's the temperature in my office?");
    assert.equal(result.text, 'The temperature at Kantoor is 20.7 °F.');
    assert.equal(result.entityId, 'climate.kantoor');
    assert.ok(f.calls.some(([name, args]) => name === 'ha_search' && args.query === 'kantoor'));
    assert.ok(!f.calls.some(([name]) => name === 'ha_call_service'));
    const missingUnit = fake([{ entity_id: 'climate.office', friendly_name: 'Office' }],
      { 'climate.office': { entity_id: 'climate.office', attributes: { current_temperature: 20 } } });
    assert.equal(await createHouseholdFastPath(missingUnit.options)("What's the temperature in my office?"), null);
    const wrong = fake([{ entity_id: 'climate.bedroom', friendly_name: 'Bedroom' }]);
    assert.equal(await createHouseholdFastPath(wrong.options)("What's the temperature in my office?"), null);
    assert.ok(!wrong.calls.some(([name]) => name === 'ha_call_service'));
  });

  await check('settings device aliases map a spoken phrase to one exact device and keep ambiguity safe', async () => {
    const devices = { 'bureau lamp': 'Desk Alpha' };
    assert.strictEqual(parseIntent('zet de bureau lamp aan', {}, devices).device, 'desk alpha');
    assert.strictEqual(parseIntent('zet de bureau lamp aan', {}, {}).device, undefined);
    const { options, calls } = fake([{ entity_id: 'light.desk_alpha', friendly_name: 'Desk Alpha' }, { entity_id: 'light.desk_beta', friendly_name: 'Desk Beta' }]);
    const hit = await createHouseholdFastPath({ ...options, deviceAliases: () => devices })('zet de bureau lamp aan');
    assert.strictEqual(hit.entityId, 'light.desk_alpha');
    assert.strictEqual(calls.filter(([name]) => name === 'ha_call_service').length, 1);
    const ambiguous = fake([{ entity_id: 'light.a', friendly_name: 'Desk' }, { entity_id: 'light.b', friendly_name: 'Desk' }]);
    assert.strictEqual(await createHouseholdFastPath({ ...ambiguous.options, deviceAliases: () => ({ 'bureau lamp': 'Desk' }) })('zet de bureau lamp aan'), null);
    assert.ok(!ambiguous.calls.some(([name]) => name === 'ha_call_service'));
  });

  await check('device aliases fail closed without calling a service', async () => {
    const devices = { 'bureau lamp': 'Desk Alpha' };
    const run = async (entities, text, deviceAliases = devices) => {
      const f = fake(entities);
      const hit = await createHouseholdFastPath({ ...f.options, deviceAliases: () => deviceAliases })(text);
      assert.strictEqual(hit, null, text);
      assert.ok(!f.calls.some(([name]) => name === 'ha_call_service'), text);
    };
    // search returns only an unrelated sole device
    await run([{ entity_id: 'light.other', friendly_name: 'Other' }], 'zet de bureau lamp aan');
    // no result at all
    await run([], 'zet de bureau lamp aan');
    // conflicting explicit area
    await run([{ entity_id: 'light.desk_alpha', friendly_name: 'Desk Alpha' }], 'zet de bureau lamp aan in het kantoor');
    // two phrases naming different devices
    await run([{ entity_id: 'light.desk_alpha', friendly_name: 'Desk Alpha' }, { entity_id: 'light.desk_beta', friendly_name: 'Desk Beta' }],
      'zet de bureau lamp aan', { 'bureau lamp': 'Desk Alpha', lamp: 'Desk Beta' });
  });

  await check('multiword area aliases use the longest whole-word phrase and ignore unrelated prefixes', () => {
    const aliases = { 'living room': 'Lounge Alpha', living: 'Wrong', 'den': 'Den Beta' };
    assert.strictEqual(parseIntent('wat is de temperatuur in the living room', aliases).area, 'lounge alpha');
    assert.strictEqual(parseIntent('wat is de temperatuur in de living', aliases).area, 'wrong');
    assert.strictEqual(parseIntent('wat is de temperatuur in the living roomy', aliases), null);
    assert.strictEqual(parseIntent('wat is de temperatuur in de denmark', aliases).area, 'denmark');
    const long = { 'a b c d e': 'Long Alpha' };
    assert.strictEqual(parseIntent('wat is de temperatuur in a b c d e', long).area, 'long alpha');
    assert.strictEqual(parseIntent('wat is de temperatuur in a b c d e f', long), null);
    assert.strictEqual(parseIntent('wat is de temperatuur in the living room', { 'living room': 'Lounge Alpha' }, { lamp: 'X' }).area, 'lounge alpha');
    assert.strictEqual(parseIntent('zet de lamp aan in the living room', { 'living room': 'Lounge Alpha' }, { lamp: 'X' }), null);
  });

  await check('a configured area alias with an unrecognised trailing area fails closed without a service call', async () => {
    const f = fake([{ entity_id: 'light.office_joris', friendly_name: 'Office Joris' }]);
    const run = createHouseholdFastPath({ ...f.options, areaAliases: () => ({ kantoor: 'Office Joris' }) });
    assert.strictEqual(await run('zet het licht aan in het kantoor boven'), null);
    assert.ok(f.calls.length === 0 || !f.calls.some(([name]) => name === 'ha_call_service'));
    assert.strictEqual((await run('zet het licht aan in het kantoor')).entityId, 'light.office_joris');
  });

  await check('light on calls exactly one service on the single matched entity', async () => {
    const { options, calls } = fake([{ entity_id: 'light.desk', friendly_name: 'Desk' }]);
    const hit = await createHouseholdFastPath(options)('turn the light on');
    assert.match(hit.text, /Desk is now on/);
    assert.deepStrictEqual(calls.filter(([name]) => name === 'ha_call_service')[0][1],
      { domain: 'light', service: 'turn_on', entity_id: 'light.desk' });
  });

  await check('ambiguous targets never act and fall back', async () => {
    const { options, calls } = fake([{ entity_id: 'light.a' }, { entity_id: 'light.b' }]);
    assert.strictEqual(await createHouseholdFastPath(options)('zet het licht uit'), null);
    assert.ok(!calls.some(([name]) => name === 'ha_call_service'));
  });

  await check('a named device with extra words picks the unique fully spoken name', async () => {
    const { options, calls } = fake([{ entity_id: 'light.office_joris', friendly_name: 'Office Joris' },
      { entity_id: 'light.joris_iris_1', friendly_name: 'Joris Iris 1' }, { entity_id: 'light.joris_iris_2', friendly_name: 'Joris Iris 2' }]);
    const hit = await createHouseholdFastPath(options)('turn off the light Joris Iris 1 qa-5122');
    assert.strictEqual(hit.entityId, 'light.joris_iris_1');
    assert.strictEqual(calls.filter(([name]) => name === 'ha_call_service').length, 1);
  });

  await check('media players sharing a name prefer the playing one, else the primary', async () => {
    const players = [{ entity_id: 'media_player.office_joris_sonos', friendly_name: 'Office Joris Sonos' },
      { entity_id: 'media_player.office_joris_sonos_2', friendly_name: 'Office Joris Sonos' }];
    const second = fake(players, { 'media_player.office_joris_sonos': { entity_id: 'media_player.office_joris_sonos', state: 'idle' }, 'media_player.office_joris_sonos_2': { entity_id: 'media_player.office_joris_sonos_2', state: 'paused' } });
    assert.strictEqual((await createHouseholdFastPath(second.options)('speel de muziek op office joris sonos qa-5122')).entityId, 'media_player.office_joris_sonos_2');
    const idle = fake(players, { 'media_player.office_joris_sonos': { entity_id: 'media_player.office_joris_sonos', state: 'idle' }, 'media_player.office_joris_sonos_2': { entity_id: 'media_player.office_joris_sonos_2', state: 'idle' } });
    const none = await createHouseholdFastPath(idle.options)('pauzeer de muziek op office joris sonos');
    assert.strictEqual(none.entityId, 'media_player.office_joris_sonos');
    assert.match(none.text, /speelt niets af/);
    assert.ok(!idle.calls.some(([name]) => name === 'ha_call_service'));
    const live = fake(players, { 'media_player.office_joris_sonos': { entity_id: 'media_player.office_joris_sonos', state: 'playing' }, 'media_player.office_joris_sonos_2': { entity_id: 'media_player.office_joris_sonos_2', state: 'idle' } });
    const hit = await createHouseholdFastPath(live.options)('pauzeer de muziek op office joris sonos');
    assert.strictEqual(hit.entityId, 'media_player.office_joris_sonos');
    assert.deepStrictEqual(live.calls.filter(([name]) => name === 'ha_call_service')[0][1],
      { domain: 'media_player', service: 'media_pause', entity_id: 'media_player.office_joris_sonos' });
  });

  await check('calendar questions answer from the calendar source with a template', async () => {
    const { options, calls } = fake([{ entity_id: 'calendar.main', friendly_name: 'Calendar' },
      { entity_id: 'calendar.workday_sensor', friendly_name: 'Workday Sensor Calendar' }]);
    options.listTools = async () => ({ ok: true, routes: { ha_search: 'r', ha_get_state: 'r', ha_config_get_calendar_events: 'r' } });
    const inner = options.callTool;
    options.callTool = async (route, name, args) => name === 'ha_config_get_calendar_events'
      ? (calls.push([name, args]), { ok: true, text: JSON.stringify({ success: true, events: [
        { summary: 'Tandarts', start: '2026-12-18T14:00:00+01:00', end: '2026-12-18T15:00:00+01:00' },
        { summary: 'Standup', start: '2026-12-18T09:30:00+01:00', end: '2026-12-18T10:00:00+01:00' }] }) })
      : inner(route, name, args);
    const run = createHouseholdFastPath({ ...options, now: () => Date.parse('2026-12-17T10:00:00+01:00') });
    const hit = await run("what's on my calendar tomorrow");
    assert.strictEqual(hit.kind, 'calendar');
    assert.match(hit.text, /2 events\. 09:30 Standup; 14:00 Tandarts\./);
    const queries = calls.filter(([name]) => name === 'ha_config_get_calendar_events');
    assert.strictEqual(queries.length, 1);
    assert.deepStrictEqual([queries[0][1].start, queries[0][1].end], ['2026-12-18', '2026-12-19']);
    assert.match((await run('wat staat er morgen in mijn agenda')).text, /^Morgen: 2 afspraken/);
    assert.strictEqual(parseIntent('volgende afspraak').action, 'next');
    assert.strictEqual(parseIntent("what's my next event").action, 'next');
    assert.strictEqual(parseIntent("what's on my calendar this week").action, 'week');
    assert.match((await run("what's on my calendar this week")).text, /^This week: 2 events\./);
    const weekly = calls.filter(([name]) => name === 'ha_config_get_calendar_events').at(-1)[1];
    assert.deepStrictEqual([weekly.start, weekly.end], ['2026-12-14', '2026-12-21']);
    const dstRun = createHouseholdFastPath({ ...options, now: () => Date.parse('2026-10-25T00:15:00+02:00') });
    await dstRun("what's on my calendar tomorrow");
    const dst = calls.filter(([name]) => name === 'ha_config_get_calendar_events').at(-1)[1];
    assert.deepStrictEqual([dst.start, dst.end], ['2026-10-26', '2026-10-27']);
    options.callTool = async (route, name, args) => name === 'ha_config_get_calendar_events'
      ? { ok: true, text: JSON.stringify({ success: true }) } : inner(route, name, args);
    assert.equal(await createHouseholdFastPath(options)("what's on my calendar tomorrow"), null);
  });

  await check('calendar fast path projects synthetic Graph events on a non-empty day', async () => {
    const { options, calls } = fake([{ entity_id: 'calendar.main', friendly_name: 'Calendar' }]);
    options.listTools = async () => ({ ok: true, routes: { ha_search: 'r', ha_get_state: 'r', ha_config_get_calendar_events: 'r' } });
    const graphEvent = { id: 'synthetic-1', subject: 'Fixture meeting', isAllDay: false, isCancelled: false,
      start: { dateTime: '2026-12-18T08:30:00.0000000', timeZone: 'UTC' },
      end: { dateTime: '2026-12-18T09:30:00.0000000', timeZone: 'UTC' } };
    let events = [graphEvent, { ...graphEvent, id: 'synthetic-2', subject: 'Fixture all day', isAllDay: true,
      originalStartTimeZone: 'W. Europe Standard Time', originalEndTimeZone: 'W. Europe Standard Time',
      start: { dateTime: '2026-12-17T23:00:00.0000000', timeZone: 'UTC' },
      end: { dateTime: '2026-12-18T23:00:00.0000000', timeZone: 'UTC' } },
    { ...graphEvent, id: 'synthetic-3', subject: 'Cancelled fixture', isCancelled: true }];
    const inner = options.callTool;
    options.callTool = async (route, name, args) => name === 'ha_config_get_calendar_events'
      ? (calls.push([name, args]), { ok: true, text: JSON.stringify({ success: true, events }) })
      : inner(route, name, args);
    const run = createHouseholdFastPath({ ...options, now: () => Date.parse('2026-12-17T10:00:00Z') });
    assert.strictEqual((await run("what's on my calendar tomorrow")).text,
      'Tomorrow: 2 events. all day Fixture all day; 09:30 Fixture meeting.');
    assert.deepStrictEqual(calls.find(([name]) => name === 'ha_config_get_calendar_events')[1],
      { entity_id: 'calendar.main', start: '2026-12-18', end: '2026-12-19', max_results: 20 });
    events = [{ ...graphEvent, start: { dateTime: '2026-12-18T08:30:00', timeZone: 'unknown' } }];
    assert.strictEqual(await run("what's on my calendar tomorrow"), null);
  });

  await check('connector failure falls back instead of throwing', async () => {
    const { options } = fake([]);
    options.listTools = async () => { throw new Error('down'); };
    assert.strictEqual(await createHouseholdFastPath(options)('turn the light on'), null);
  });

  await check('calendar cache returns immediately, refreshes once and invalidates on source change', async () => {
    let source = 'one';
    let resolve;
    let calls = 0;
    const pending = new Promise(done => { resolve = done; });
    const run = createCalendarFastPath({ sourceKey: () => source, logger: { warn() {} },
      lookup: async () => { calls++; return pending; } });
    const cold = await run("what's on my calendar tomorrow");
    assert.match(cold.text, /still checking/i);
    assert.equal(cold.cacheStatus, 'miss');
    assert.match((await run("what's on my calendar tomorrow")).text, /still checking/i);
    await new Promise(done => setImmediate(done));
    assert.equal(calls, 1);
    resolve({ text: 'Tomorrow: 1 event.' });
    await new Promise(done => setImmediate(done));
    const warm = await run("what's on my calendar tomorrow");
    assert.equal(warm.text, 'Tomorrow: 1 event.');
    assert.equal(warm.cacheStatus, 'hit');
    source = 'two';
    const invalidated = await run("what's on my calendar tomorrow");
    assert.match(invalidated.text, /still checking/i);
    assert.equal(invalidated.cacheStatus, 'miss');
    assert.equal(await run('add an event to my calendar tomorrow'), null);
  });

  await check('calendar cache and lookup honor per-turn language even for shared words', async () => {
    const calls = [];
    const run = createCalendarFastPath({
      sourceKey: () => 'fixture', waitMs: 100, logger: { warn() {} },
      lookup: async (_objective, { language }) => {
        calls.push(language);
        return { text: language === 'nl' ? 'Vandaag: geen afspraken.' : 'Today: no events.' };
      },
    });
    const english = 'What is on my agenda today?';
    const dutch = 'Wat staat er vandaag op mijn agenda?';
    const cold = createCalendarFastPath({
      sourceKey: () => 'fixture', logger: { warn() {} },
      lookup: async (_objective, { language }) => ({
        text: language === 'nl' ? 'Vandaag: geen afspraken.' : 'Today: no events.',
      }),
    });
    assert.match((await cold(english, { language: 'en' })).text, /^I am still checking your calendar/);
    assert.match((await cold(dutch, { language: 'nl' })).text, /^Ik ben je agenda nog aan het controleren/);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal((await run(english, { language: 'en' })).text, 'Today: no events.');
    assert.equal((await run(dutch, { language: 'nl' })).text, 'Vandaag: geen afspraken.');
    assert.equal((await run(english, { language: 'nl' })).text, 'Vandaag: geen afspraken.',
      'the caller-resolved language is authoritative and caches remain separated');
    assert.deepStrictEqual(calls, ['en', 'nl']);
    assert.equal(await run('agenda'), null, 'uncertain language must not default to Dutch or English');
    const unavailable = createCalendarFastPath({ sourceKey() { throw new Error('offline'); }, logger: { warn() {} } });
    assert.match((await unavailable(english, { language: 'en' })).text, /^I cannot/);
    assert.match((await unavailable(dutch, { language: 'nl' })).text, /^Ik kan/);
  });

  await check('cold and expired chat reads enumerate all five native calendars and complete event pages', async () => {
    const { classifyTurn, createFastPathHandler } = require('../lib/turnRouter');
    let stamp = Date.parse('2026-10-25T10:00:00Z');
    const calls = [];
    let stopped = 0;
    const receipt = (action, items, extra = {}) => ({ ok: true, source: 'plugin', toolName: 'outlook_calendar_read',
      output: { structuredContent: { ok: true, action, items, truncated: false, ...extra } } });
    const lookup = createNativeCalendarLookup({ now: () => stamp, enabled: () => true, connect: async () => ({
      methods: ['tools.invoke'], stop() { stopped++; }, request: async (method, params) => {
        calls.push({ method, params: structuredClone(params) });
        assert.equal(method, 'tools.invoke');
        assert.equal(params.name, 'outlook_calendar_read');
        assert.equal(params.agentId, 'frost');
        const { action, calendarId, continuation } = params.args;
        if (action === 'list_calendars') return receipt(action,
          Array.from({ length: continuation ? 3 : 2 }, (_, index) => ({
            id: `calendar-${index + (continuation ? 2 : 0)}`, name: 'Holiday fixture', canEdit: false,
          })), continuation ? {} : { truncated: true, continuation: 'calendars-page-2' });
        assert.equal(action, 'list_events', 'no writes or unrelated tools');
        assert.equal(params.args.startDateTime, '2026-10-24T22:00:00.000Z');
        assert.equal(params.args.endDateTime, '2026-10-25T23:00:00.000Z', 'local DST day is 25 hours');
        return receipt(action, [{
          id: 'same-id-across-calendars' + (continuation ? '-page-2' : ''),
          subject: 'Synthetic event', isAllDay: false, isCancelled: false,
          start: { dateTime: '2026-10-25T12:00:00', timeZone: 'UTC' },
          end: { dateTime: '2026-10-25T13:00:00', timeZone: 'UTC' },
        }], calendarId === 'calendar-4' && !continuation
          ? { truncated: true, continuation: 'events-page-2' } : {});
      },
    }) });
    const calendarFastPath = createCalendarFastPath({ lookup, sourceKey: () => 'native',
      now: () => stamp, waitMs: 1500, logger: { warn() {} } });
    const handle = createFastPathHandler({ readOnlyFastPath: (_route, text, options) => calendarFastPath(text, options) });
    for (const [prompt, expected] of [
      ['What is on my calendar today?', /^Today: 6 events\./],
      ['What is on my agenda today?', /^Today: 6 events\./],
      ['Heb ik vandaag afspraken?', /^Vandaag: 6 afspraken\./],
      ['Wat staat er vandaag in mijn agenda?', /^Vandaag: 6 afspraken\./],
      ['Wat staat er vandaag op mijn agenda?', /^Vandaag: 6 afspraken\./],
      ['Do I have any events today?', /^Today: 6 events\./],
    ]) {
      assert.equal(classifyTurn(prompt).reason, 'calendar-read', prompt);
      const result = await handle(classifyTurn(prompt), prompt);
      assert.match(result.text, expected, prompt);
      stamp += 60001;
    }
    assert.equal(stopped, 6);
    assert.equal(calls.length, 48, 'two calendar pages and six event pages per refresh');
    assert.deepEqual([...new Set(calls.filter(call => call.params.args.action === 'list_events')
      .map(call => call.params.args.calendarId))].sort(), Array.from({ length: 5 }, (_, i) => `calendar-${i}`));
    for (const prompt of [
      'add an event to my calendar', 'Verplaats mijn afspraak vandaag',
      'Heb ik vandaag afspraken en zet het licht aan?',
      'Do I have any events today and send an email?',
      'Are my events today conflicting?', 'Wat staat er vandaag in mijn agenda en waarom?',
    ]) {
      assert.equal(classifyTurn(prompt).route,
        /^(?:add|verplaats)/i.test(prompt) ? 'frost' : 'fast-path', prompt);
      assert.equal(await calendarFastPath(prompt), null, prompt);
    }
    assert.equal(calls.length, 48);
    const server = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'server.js'), 'utf8');
    assert.doesNotMatch(server, /createNativeCalendarLookup|createHouseholdFastPath/);
  });

  await check('bounded calendar waits distinguish pending, empty and failed sources without leaking errors', async () => {
    const warnings = [];
    const logger = { warn: (...args) => warnings.push(args) };
    let finish;
    const run = createCalendarFastPath({ sourceKey: () => 'fixture', waitMs: 10, logger,
      lookup: () => new Promise(resolve => { finish = resolve; }) });
    const result = await Promise.race([run('What is on my calendar today?'),
      new Promise((_, reject) => { const timer = setTimeout(() => reject(Error('Unbounded foreground wait')), 500); timer.unref(); })]);
    assert.match(result.text, /still checking/);
    assert.doesNotMatch(result.text, /cannot check|no events/);
    finish({ text: 'Today: 1 event.' });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal((await run('What is on my calendar today?')).text, 'Today: 1 event.');
    for (const lookup of [async () => null, async () => { throw Error('PRIVATE_EVENT_OR_CREDENTIAL'); }]) {
      const failedRun = createCalendarFastPath({ sourceKey: () => 'fixture', waitMs: 100, lookup, logger });
      assert.match((await failedRun('What is on my calendar today?')).text, /cannot check/);
    }
    assert.doesNotMatch(JSON.stringify(warnings), /PRIVATE_EVENT_OR_CREDENTIAL/);
  });

  await check('slow calendar reads finish in the original native conversation without replay', async () => {
    const { createOpenClawRuntimeAdapter } = require('../lib/agentRuntimeAdapters');
    let finish;
    let lookupCalls = 0;
    let modelCalls = 0;
    let pendingNotice;
    const noticed = new Promise(resolve => { pendingNotice = resolve; });
    const events = [];
    const calendarFastPath = createCalendarFastPath({
      sourceKey: () => 'fixture', waitMs: 1500, refreshMs: 5000, logger: { warn() {} },
      lookup: () => { lookupCalls++; return new Promise(resolve => { finish = resolve; }); },
    });
    const adapter = createOpenClawRuntimeAdapter({
      nativeAgentAdmission: async () => ({ ok: true }),
      readOnlyFastPath: (_route, text, options) => calendarFastPath(text, options),
      runConversation: async () => { modelCalls++; return { ok: true, text: 'unexpected model answer' }; },
    });
    const task = { objective: 'What is on my calendar today?', repository_context: { nativeAgent: {
      origin: 'openclaw-native-v1', binding: 'native-session-v1', agentId: 'frost',
      sessionSeed: 'fixture', sessionKey: 'agent:frost:fixture', sessionId: 'session',
      runId: '00000000-0000-4000-8000-000000000002', envelope: { experience: 'chat' },
    } } };
    let settled = false;
    const result = adapter.startNativeTurn(task, { onLifecycleEvent: event => {
      events.push(event);
      if (event.holding) pendingNotice();
    } }).then(value => { settled = true; return value; });
    await noticed;
    await new Promise(resolve => setTimeout(resolve, 1550));
    assert.equal(settled, false, 'the 1.5-second wait must not settle the turn');
    assert.equal(lookupCalls, 1);
    finish({ text: 'Today: 1 event.' });
    const answer = await result;
    assert.equal(answer.text, 'Today: 1 event.');
    assert.equal(answer.nativeSubmission.state, 'not_submitted');
    assert.equal(answer.answerSource, 'household-fast-path');
    assert.deepEqual(events.map(event => [event.runtimeRunId, event.holding === true, event.text]),
      [['00000000-0000-4000-8000-000000000002', true, "I'm working on it. "],
        ['00000000-0000-4000-8000-000000000002', false, 'Today: 1 event.']]);
    assert.equal((await adapter.startNativeTurn(task)).text, 'Today: 1 event.');
    assert.equal(lookupCalls, 1, 'cached reads do not replay the lookup');
    assert.equal(modelCalls, 0, 'a pending calendar read never invokes the model');
  });

  await check('continued calendar reads remain bounded and cancellable', async () => {
    let aborted = false;
    const run = createCalendarFastPath({ sourceKey: () => 'fixture', waitMs: 5, refreshMs: 30,
      logger: { warn() {} }, lookup: (_text, { signal }) => new Promise(resolve => {
        signal.addEventListener('abort', () => { aborted = true; resolve(null); }, { once: true });
      }) });
    let notices = 0;
    const result = await run('What is on my calendar today?', {
      waitForRefresh: true, onWaiting: () => { notices++; },
    });

    await check('continued cold calendar reads retain the resolved language through the lookup', async () => {
      for (const [objective, language, expected] of [
        ['What is on my agenda today?', 'en', 'Today: no events.'],
        ['Wat staat er vandaag op mijn agenda?', 'nl', 'Vandaag: geen afspraken.'],
      ]) {
        let finish;
        let notices = 0;
        let receivedLanguage;
        const run = createCalendarFastPath({
          sourceKey: () => 'fixture', waitMs: 0, logger: { warn() {} },
          lookup: (_text, options) => {
            receivedLanguage = options.language;
            return new Promise(resolve => { finish = resolve; });
          },
        });
        const answer = run(objective, { language, waitForRefresh: true, onWaiting: () => { notices++; } });
        await new Promise(resolve => setImmediate(resolve));
        assert.equal(notices, 1);
        assert.equal(receivedLanguage, language);
        finish({ text: expected });
        assert.equal((await answer).text, expected);
      }
    });
    assert.match(result.text, /cannot check/);
    assert.equal(notices, 1);
    assert.equal(aborted, true);

    const controller = new AbortController();
    const cancelled = run('What is on my calendar today?', {
      signal: controller.signal, waitForRefresh: true, onWaiting: () => controller.abort(),
    });
    await assert.rejects(cancelled, { name: 'AbortError' });
  });

  await check('cancellation interrupts the caller and refresh deadlines abort native work', async () => {
    let finish;
    const run = createCalendarFastPath({ sourceKey: () => 'fixture', waitMs: 1000, logger: { warn() {} },
      lookup: () => new Promise(resolve => { finish = resolve; }) });
    const controller = new AbortController();
    const answer = run('What is on my calendar today?', { signal: controller.signal });
    await new Promise(resolve => setImmediate(resolve));
    controller.abort();
    await assert.rejects(answer, { name: 'AbortError' });
    finish({ text: 'Today: 1 event.' });
    await new Promise(resolve => setImmediate(resolve));
    let aborted = false;
    const timeoutRun = createCalendarFastPath({ sourceKey: () => 'fixture', waitMs: 100, refreshMs: 10,
      logger: { warn() {} }, lookup: (_text, { signal }) => new Promise(resolve => {
        signal.addEventListener('abort', () => { aborted = true; resolve(null); }, { once: true });
      }) });
    assert.match((await timeoutRun('What is on my calendar today?')).text, /cannot check/);
    assert.equal(aborted, true);
  });

  await check('native calendar denial, partial reads and disabled access never become an empty agenda', async () => {
    const receipt = (action, items) => ({ ok: true, source: 'plugin', toolName: 'outlook_calendar_read',
      output: { structuredContent: { ok: true, action, items, truncated: false } } });
    for (const failure of ['denied', 'partial', 'empty']) {
      let stopped = 0;
      const lookup = createNativeCalendarLookup({ enabled: () => true, connect: async () => ({
        methods: ['tools.invoke'], stop() { stopped++; }, request: async (_method, { args }) => {
          if (failure === 'denied') return { requiresApproval: true };
          if (args.action === 'list_calendars') return receipt(args.action, failure === 'empty' ? []
            : [{ id: 'one', name: 'Fixture', canEdit: false }, { id: 'two', name: 'Fixture', canEdit: false }]);
          return args.calendarId === 'two' ? { ok: false } : receipt(args.action, []);
        },
      }) });
      const run = createCalendarFastPath({ sourceKey: () => 'fixture', lookup, waitMs: 100, logger: { warn() {} } });
      assert.match((await run('What is on my calendar today?')).text, /cannot check/);
      assert.equal(stopped, 1);
    }
    const disabled = createNativeCalendarLookup({ enabled: () => false, connect: () => { throw Error('Must not connect'); } });
    await assert.rejects(disabled('What is on my calendar today?'), /disabled/);
    const empty = createNativeCalendarLookup({ enabled: () => true, connect: async () => ({
      methods: ['tools.invoke'], stop() {}, request: async (_method, { args }) => receipt(args.action,
        args.action === 'list_calendars' ? [{ id: 'one', name: 'Fixture', canEdit: false }] : []),
    }) });
    assert.match((await empty('What is on my calendar today?')).text, /You have no events today/);
  });

  await check('source changes abort old refreshes and cannot cache their late private results', async () => {
    let source = 'one';
    let finish;
    let oldSignal;
    const run = createCalendarFastPath({ sourceKey: () => source, logger: { warn() {} },
      lookup: (_text, { signal }) => source === 'one' ? new Promise(resolve => {
        finish = resolve;
        oldSignal = signal;
      }) : Promise.resolve({ text: 'Current source answer.' }) });
    await run('What is on my calendar today?');
    await new Promise(resolve => setImmediate(resolve));
    source = 'two';
    await run('What is on my calendar today?');
    assert.equal(oldSignal.aborted, true);
    finish({ text: 'OLD_PRIVATE_RESULT' });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal((await run('What is on my calendar today?')).text, 'Current source answer.');
  });

  process.exit(failed ? 1 : 0);
})();
