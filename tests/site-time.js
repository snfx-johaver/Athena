'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const time = require('../public/utils/siteTime');
const { createHouseholdFastPath, validateHouseholdSetting } = require('../lib/householdFastPath');
const root = path.join(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const server = read('server.js');
const instant = new Date('2026-09-30T22:15:31Z');
let checks = 0;
async function check(name, fn) {
  await fn();
  console.log('  ok ' + name);
  checks++;
}

async function main() {
  await check('site zone and clock format override the browser zone, including midnight and fractional offsets', () => {
    const previous = process.env.TZ;
    try {
      process.env.TZ = 'America/Los_Angeles';
      assert.notEqual(new Date(instant).getHours(), 0);
      time.configure({ siteTimeZone: 'Europe/Amsterdam', siteTimeFormat: '24' });
      assert.equal(time.time(instant), '00:15:31');
      assert.equal(time.dateInput(instant), '2026-10-01');
      assert.equal(time.parts(instant).hour, '00');
      time.configure({ siteTimeZone: 'Asia/Kolkata', siteTimeFormat: '12' });
      assert.equal(time.time(instant), '03:45:31 AM');
      assert.equal(time.time('2026-10-01T07:00:00Z'), '12:30:00 PM');
      assert.equal(time.time('2026-09-30T18:30:00Z'), '12:00:00 AM');
    } finally {
      if (previous === undefined) delete process.env.TZ; else process.env.TZ = previous;
    }
  });
  await check('all formatter paths apply settings without shifting calendar-only dates', () => {
    time.configure({ siteTimeZone: 'America/Los_Angeles', siteTimeFormat: '12' });
    assert.equal(time.date('2026-10-01', { year: 'numeric', month: '2-digit', day: '2-digit' }, 'en-GB'), '01/10/2026');
    assert.match(time.dateTime(instant), /03:15:31 PM/);
    assert.equal(time.format(instant, { hour: '2-digit', minute: '2-digit', hour12: false }), '03:15 PM');
    assert.equal(time.timeInput(instant), '15:15');
  });
  await check('wall-clock scheduling is independent of browser timezone and roundtrips without drift', () => {
    time.configure({ siteTimeZone: 'Europe/Amsterdam', siteTimeFormat: '24' });
    assert.equal(time.fromWallTime('2026-09-17', '14:41').toISOString(), '2026-09-17T12:41:00.000Z');
    let date = instant;
    for (let i = 0; i < 5; i++) date = time.fromWallTime(time.dateInput(date), time.timeInput(date));
    assert.equal(date.toISOString(), '2026-09-30T22:15:00.000Z');
    assert.equal(time.dayAfter(instant, 1), '2026-10-02');
    time.configure({ siteTimeZone: 'Asia/Kolkata' });
    assert.equal(time.fromWallTime('2026-10-01', '03:45').toISOString(), '2026-09-30T22:15:00.000Z');
  });
  await check('AM/PM entry roundtrips noon and midnight and rejects missing or invalid periods', () => {
    time.configure({ siteTimeZone: 'Europe/Amsterdam', siteTimeFormat: '12' });
    for (const [clock, displayed] of [['00:00', '12:00 AM'], ['12:00', '12:00 PM'],
      ['09:00', '9:00 AM'], ['23:59', '11:59 PM']]) {
      assert.equal(time.clockInput(clock), displayed);
      assert.equal(time.parseClockInput(displayed), clock);
    }
    assert.equal(time.parseClockInput(' 2:30 pm '), '14:30');
    assert.equal(time.fromWallTime('2026-09-17', time.parseClockInput('2:30 PM')).toISOString(),
      '2026-09-17T12:30:00.000Z');
    for (const value of ['14:30', '0:30 AM', '13:00 PM', '1:60 PM', '9:00']) {
      assert.throws(() => time.parseClockInput(value), /AM or PM/);
    }
    time.configure({ siteTimeZone: 'UTC', siteTimeFormat: '24' });
    assert.equal(time.clockInput('14:30'), '14:30');
    assert.equal(time.parseClockInput('14:30'), '14:30');
    assert.throws(() => time.parseClockInput('24:00'), /24-hour time/);
  });
  await check('DST gaps, repeated hours and malformed values reject rather than silently moving appointments', () => {
    time.configure({ siteTimeZone: 'Europe/Amsterdam' });
    assert.throws(() => time.fromWallTime('2026-03-29', '02:30'), /does not exist/);
    assert.throws(() => time.fromWallTime('2026-10-25', '02:30'), /occurs twice/);
    assert.equal(time.fromWallTime('2026-03-29', '03:30').toISOString(), '2026-03-29T01:30:00.000Z');
    for (const [date, clock] of [['2026-02-30', '12:00'], ['2026-10-01', '24:00'], ['2026-10-01', 'bad']]) {
      assert.throws(() => time.fromWallTime(date, clock), /valid date and time/);
    }
    for (const zone of [null, '', 7, {}, 'Not/AZone', '+02:00']) {
      assert.throws(() => time.resolve({ siteTimeZone: zone }), /IANA timezone/);
    }
    for (const format of [null, '', 12, 'AM/PM']) {
      assert.throws(() => time.resolve({ siteTimeFormat: format }), /12 or 24/);
    }
  });
  await check('real settings write handler validates atomically, persists both fields, and preserves unrelated settings', async () => {
    let stored = { siteName: 'Fixture', defaults: { music: 'off' }, unrelated: 'keep' };
    let writes = 0;
    let failWrite = false;
    let put;
    let get;
    let adminGet;
    const requireAuth = () => {};
    const verifyCsrf = () => {};
    const context = vm.createContext({
      app: {
        put(_route, ...handlers) {
          assert.equal(handlers[0], requireAuth);
          assert.equal(handlers[1], verifyCsrf);
          put = handlers.at(-1);
        },
        get(route, ...handlers) {
          if (route === '/api/admin/settings') {
            assert.equal(handlers[0], requireAuth);
            adminGet = handlers.at(-1);
          } else get = handlers.at(-1);
        },
      },
      requireAuth, verifyCsrf, RangeError, console: { log() {}, warn() {} },
      siteTime: time, readJSON: () => stored, validateHouseholdSetting,
      normalizeSettingsStore: value => ({ settings: value, changed: false }),
      FROST_CC_SETTING: 'frostCommandCenter',
      persistSettingsForRequest: async (_req, res, value) => {
        if (failWrite) { res.status(503).json({ error: 'Persistence failed' }); return false; }
        stored = structuredClone(value); writes++; return true;
      },
      dal: { audit: { log() {} } },
      instancePresentationSettings: null, resolveDefaults: () => ({}),
      redactSettingsCredentials: value => ({ ...value }),
      logger: { DEFAULT_VOICE_TEXT_RETENTION_DAYS: 30, validateVoiceTextRetentionDays: value => value },
      publicGaId: () => '', getPublicMicrosoftAuthSettings: () => ({}), publicFlagPayload: () => ({}),
    });
    const putStart = server.indexOf("app.put('/api/admin/settings'");
    const putEnd = server.indexOf('\n// --- SECURITY: Only allow known content fields', putStart);
    const adminGetStart = server.indexOf("app.get('/api/admin/settings'");
    const getStart = server.indexOf("app.get('/api/settings/public'");
    const getEnd = server.indexOf('\nconst weatherForecastCache', getStart);
    assert.ok(adminGetStart > 0 && putStart > adminGetStart && putEnd > putStart && getStart > 0 && getEnd > getStart);
    vm.runInContext(server.slice(adminGetStart, putStart), context);
    vm.runInContext(server.slice(putStart, putEnd), context);
    vm.runInContext(server.slice(getStart, getEnd), context);
    function response() {
      return { statusCode: 200, status(code) { this.statusCode = code; return this; },
        json(body) { this.body = body; return this; } };
    }
    const res = response();
    await put({ body: { siteTimeZone: 'Asia/Kolkata', siteTimeFormat: '12' }, session: { username: 'fixture' } }, res);
    assert.equal(res.statusCode, 200);
    assert.equal(res.body.success, true);
    assert.equal(writes, 1);
    assert.equal(stored.siteTimeZone, 'Asia/Kolkata');
    assert.equal(stored.siteTimeFormat, '12');
    assert.equal(stored.unrelated, 'keep');
    const publicResponse = response();
    get({}, publicResponse);
    assert.equal(publicResponse.body.siteTimeZone, 'Asia/Kolkata');
    assert.equal(publicResponse.body.siteTimeFormat, '12');
    for (const body of [{ siteTimeZone: 'Not/AZone', siteTimeFormat: '24' }, { siteTimeFormat: 'bad' }]) {
      const rejected = response();
      await put({ body, session: { username: 'fixture' } }, rejected);
      assert.equal(rejected.statusCode, 400);
      assert.equal(writes, 1);
      assert.equal(stored.siteTimeFormat, '12');
    }
    const mappings = { householdAreaAliases: { study: 'Room A' },
      householdTemperatureEntities: { 'Room A': 'sensor.room_a_temperature' } };
    const accepted = response();
    await put({ body: { ...mappings, unknownSetting: { admin: true }, _csrf: 'fixture' },
      session: { username: 'fixture' } }, accepted);
    assert.equal(accepted.body.success, true);
    assert.deepEqual(Array.from(accepted.body.ignored), ['unknownSetting']);
    assert.deepEqual(stored.householdAreaAliases, mappings.householdAreaAliases);
    assert.deepEqual(stored.householdTemperatureEntities, mappings.householdTemperatureEntities);
    assert.equal(stored.unknownSetting, undefined);
    assert.equal(stored.unrelated, 'keep');
    const loaded = response();
    await adminGet({}, loaded);
    assert.deepEqual(loaded.body.householdAreaAliases, mappings.householdAreaAliases);
    assert.deepEqual(loaded.body.householdTemperatureEntities, mappings.householdTemperatureEntities);
    const calls = [];
    const run = createHouseholdFastPath({
      areaAliases: () => stored.householdAreaAliases,
      temperatureEntities: () => stored.householdTemperatureEntities,
      resolveMcp: () => ({ servers: [{ id: 'ha', url: 'http://example.invalid', enabled: true }] }),
      listTools: async () => ({ ok: true, routes: { ha_search: 'r', ha_get_state: 'r' } }),
      callTool: async (_route, name, args) => {
        calls.push([name, args]);
        return { ok: true, text: JSON.stringify({ data: { entity_id: args.entity_id, state: '20',
          attributes: { device_class: 'temperature', unit_of_measurement: '°C' } } }) };
      },
    });
    assert.equal((await run('what is the temperature in the study')).entityId, 'sensor.room_a_temperature');
    assert.deepEqual(calls, [['ha_get_state', { entity_id: 'sensor.room_a_temperature' }]]);
    for (const body of [
      { householdAreaAliases: null }, { householdAreaAliases: [] },
      { householdAreaAliases: { study: { nested: 'Room A' } } },
      { householdAreaAliases: { study: 'Room A', Study: 'Room B' } },
      { householdAreaAliases: JSON.parse('{"__proto__":"Room A"}') },
      { householdAreaAliases: { x: 'Room A' } },
      { householdTemperatureEntities: { 'Room A': 'light.room_a' } },
      { householdTemperatureEntities: { 'Room A': 'sensor.ROOM' } },
      { householdTemperatureEntities: { 'Room A': ['sensor.room_a'] } },
      { householdTemperatureEntities: { 'Room A': 'sensor.room_a', 'room a': 'climate.room_a' } },
      { householdTemperatureEntities: Object.fromEntries(Array.from({ length: 101 }, (_, i) => [`room ${i}`, 'sensor.room'])) },
    ]) {
      const rejected = response();
      await put({ body: { ...body, siteTimeFormat: '24' }, session: { username: 'fixture' } }, rejected);
      assert.equal(rejected.statusCode, 400, JSON.stringify(body));
      assert.match(rejected.body.error, /^household/);
      assert.equal(writes, 2);
      assert.equal(stored.siteTimeFormat, '12');
    }
    failWrite = true;
    const failed = response();
    await put({ body: { householdTemperatureEntities: { 'Room A': 'climate.room_a' } },
      session: { username: 'fixture' } }, failed);
    assert.equal(failed.statusCode, 503);
    assert.deepEqual(stored.householdTemperatureEntities, mappings.householdTemperatureEntities);
    failWrite = false;
    const partial = response();
    await put({ body: { householdTemperatureEntities: { 'Room A': 'climate.room_a' } },
      session: { username: 'fixture' } }, partial);
    assert.equal(partial.body.success, true);
    assert.deepEqual(stored.householdAreaAliases, mappings.householdAreaAliases);
    assert.equal(stored.householdTemperatureEntities['Room A'], 'climate.room_a');
    const cleared = response();
    await put({ body: { householdAreaAliases: {}, householdTemperatureEntities: {} },
      session: { username: 'fixture' } }, cleared);
    assert.equal(cleared.body.success, true);
    assert.deepEqual(stored.householdAreaAliases, {});
    assert.deepEqual(stored.householdTemperatureEntities, {});
    assert.equal(writes, 4);
    stored.frost = { runtimeMode: 'frontier', backgroundTasks: true };
    const obsolete = response();
    await put({ body: { frost: { runtimeMode: 'local' } }, session: { username: 'fixture' } }, obsolete);
    assert.equal(obsolete.statusCode, 400, 'The removed global preference cannot be written');
    assert.equal(writes, 4);
    const background = response();
    await put({ body: { frost: { backgroundTasks: false } }, session: { username: 'fixture' } }, background);
    assert.equal(background.body.success, true);
    assert.equal(stored.frost.backgroundTasks, false);
    assert.equal(stored.frost.runtimeMode, 'frontier', 'Background saves must not delete existing data');
  });
  await check('clock hands and digital rows share site parts and every entrypoint loads the formatter first', () => {
    const frost = read('public/js/frost/Frost.js');
    assert.match(frost, /const parts = window\.SNFXTime\.parts\(now\)/);
    assert.match(frost, /Number\(parts\.hour\)/);
    const renderStart = frost.indexOf('    function renderClock() {');
    const digitalStart = frost.indexOf('      const time = window.SNFXTime.time(now);', renderStart);
    const digitalEnd = frost.indexOf('\n      const phase =', digitalStart);
    assert.ok(renderStart > 0 && digitalStart > renderStart && digitalEnd > digitalStart,
      'Execute the actual digital Clock rendering block');
    const { document } = require('./helpers/native-widget-dom.cjs').fixtureDom();
    for (const [format, expected] of [['24', '00:15:31'], ['12', '12:15:31 AM']]) {
      time.configure({ siteTimeZone: 'Europe/Amsterdam', siteTimeFormat: format });
      const digitalClock = document.createElement('span');
      const clockFace = document.createElement('button');
      const context = {
        window: { SNFXTime: time }, now: instant, document, digitalClock, clockFace, clockMode: 'digital',
      };
      vm.runInNewContext(`{${frost.slice(digitalStart, digitalEnd)}}`, context);
      assert.equal(digitalClock.textContent, expected, 'Styled segments preserve the exact site-zone clock output');
      assert.equal(clockFace.getAttribute('aria-label'), `${expected}. Switch to analogue clock`);
      assert.deepEqual(digitalClock.children.filter(segment => segment.className === 'frost-cc-clock-colon')
        .map(segment => segment.textContent), [':', ':'], 'Only the two separators receive gradient styling');
      assert.equal(digitalClock.querySelector('.frost-cc-clock-seconds').textContent, '31',
        'Only the seconds, not AM/PM, receive smaller styling');
      const separators = digitalClock.children.filter(segment => segment.className === 'frost-cc-clock-colon');
      context.now = new Date(instant.getTime() + 1000);
      vm.runInNewContext(`{${frost.slice(digitalStart, digitalEnd)}}`, context);
      assert.equal(digitalClock.textContent, expected.replace('31', '32'));
      assert.equal(digitalClock.querySelector('.frost-cc-clock-seconds').textContent, '32');
      separators.forEach((segment, index) => assert.strictEqual(
        digitalClock.children[index * 2 + 1], segment, 'Clock ticks preserve the animated separator nodes'));
    }
    assert.match(frost, /clockRows\.date\.set\(window\.SNFXTime\.date\(now/);
    for (const entry of ['public/index.html', 'public/frost/index.html', 'public/admin/index.html']) {
      const html = read(entry);
      const formatterAt = html.indexOf('/utils/siteTime.js?v=');
      const consumerAt = html.indexOf(entry.includes('admin') ? '/js/admin.js?v=' : '/js/app.js?v=');
      assert.ok(formatterAt > 0 && formatterAt < consumerAt, entry);
    }
  });
  time.configure({});
  console.log(`Site time: ${checks} checks passed.`);
}

main().catch(error => { console.error(error); process.exitCode = 1; });
