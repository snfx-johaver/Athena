'use strict';

const assert = require('assert');
const { createHouseholdFastPath, parseIntent } = require('../lib/householdFastPath');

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
    assert.strictEqual(parseIntent('zet het licht aan in het kantoor').action, 'on');
    assert.strictEqual(parseIntent('turn the lights off').action, 'off');
    assert.strictEqual(parseIntent('pause the music').action, 'pause');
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
  });

  await check('calendar today, tomorrow and this week use direct bounded ranges', async () => {
    const { options, calls } = fake([{ entity_id: 'calendar.main', friendly_name: 'Calendar' }]);
    options.listTools = async () => ({ ok: true, routes: { ha_search: 'r', ha_get_state: 'r', ha_config_get_calendar_events: 'r' } });
    const inner = options.callTool;
    options.callTool = async (route, name, args) => name === 'ha_config_get_calendar_events'
      ? (calls.push([name, args]), { ok: true, text: JSON.stringify({ success: true, events: [] }) })
      : inner(route, name, args);
    const run = createHouseholdFastPath({ ...options, now: () => Date.parse('2026-12-16T10:00:00+01:00') });
    assert.match((await run("What's on my calendar today?")).text, /no events today/i);
    assert.deepStrictEqual(calls.at(-1)[1], { entity_id: 'calendar.main', start: '2026-12-16', end: '2026-12-17', max_results: 20 });
    assert.match((await run("What's on my calendar tomorrow?")).text, /no events tomorrow/i);
    assert.deepStrictEqual(calls.at(-1)[1], { entity_id: 'calendar.main', start: '2026-12-17', end: '2026-12-18', max_results: 20 });
    assert.match((await run("What's on my calendar this week?")).text, /no events this week/i);
    assert.deepStrictEqual(calls.at(-1)[1], { entity_id: 'calendar.main', start: '2026-12-14', end: '2026-12-21', max_results: 20 });
  });

  await check('calendar reasoning and specific-date this-week questions fall through to chat', () => {
    for (const text of [
      'Do I have calendar conflicts tomorrow?',
      'Plan my calendar this week',
      'Are there overlaps in my agenda tomorrow?',
      "What's on my calendar this week on Monday?",
      "What's on my calendar this week 15 December?",
      "What's on my calendar next Monday?",
      "What's on my calendar next week?",
      "What's on my calendar next month?",
      "What's my next calendar event this week?",
      "What's on my calendar this week in October?",
      "What's on my calendar this week in November?",
      "What's on my calendar this week in December?",
    ]) assert.strictEqual(parseIntent(text), null, text);
    assert.deepStrictEqual(parseIntent('What is my next calendar event?'), { kind: 'calendar', action: 'next' });
    assert.deepStrictEqual(parseIntent("What's on my calendar this week?"), { kind: 'calendar', action: 'week' });
  });

  await check('this-week answers include a date for every event', async () => {
    const { options } = fake([{ entity_id: 'calendar.main', friendly_name: 'Calendar' }]);
    options.listTools = async () => ({ ok: true, routes: { ha_search: 'r', ha_get_state: 'r', ha_config_get_calendar_events: 'r' } });
    const inner = options.callTool;
    options.callTool = async (route, name, args) => name === 'ha_config_get_calendar_events'
      ? { ok: true, text: JSON.stringify({ success: true, events: [
        { summary: 'Monday meeting', start: '2026-12-14T09:30:00+01:00', end: '2026-12-14T10:30:00+01:00' },
        { summary: 'Wednesday meeting', start: '2026-12-16T14:00:00+01:00', end: '2026-12-16T15:00:00+01:00' },
      ] }) }
      : inner(route, name, args);
    const hit = await createHouseholdFastPath({
      ...options,
      now: () => Date.parse('2026-12-16T10:00:00+01:00'),
    })("What's on my calendar this week?");
    assert.match(hit.text, /Mon/i);
    assert.match(hit.text, /14/i);
    assert.match(hit.text, /09:30 Monday meeting/);
    assert.match(hit.text, /Wed/i);
    assert.match(hit.text, /16/i);
    assert.match(hit.text, /14:00 Wednesday meeting/);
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
    const run = createHouseholdFastPath({ ...options, now: () => Date.parse('2026-12-17T10:00:00Z'), ttlMs: 0 });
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

  process.exit(failed ? 1 : 0);
})();
