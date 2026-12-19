'use strict';
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

(async () => {
  const { registerIngressReplies } = await import(pathToFileURL(path.join(__dirname, '..',
    'integrations', 'openclaw', 'snfx-board-publisher', 'ingress-replies.mjs')));
  const config = {
    agents: { defaults: { userTimezone: 'Europe/Amsterdam' } },
    mcp: { servers: { haassist: { transport: 'streamable-http', sslVerify: true,
      url: 'http://ha.local/api/mcp/assist', headers: { Authorization: 'Bearer test-token' } } } },
    plugins: { entries: { 'snfx-board-publisher': { enabled: true, hooks: { allowConversationAccess: true },
      config: { ingressReplies: true, weatherEntity: 'weather.home' } } } },
  };
  let handler;
  const errors = [];
  const api = { pluginConfig: { ingressReplies: true }, config, logger: { error: message => errors.push(message) },
    runtime: { config: { current: () => config } }, on: (name, fn) => { if (name === 'before_agent_reply') handler = fn; } };
  let fetches = 0;
  let cacheTime = 0;
  let delayWeather = false;
  let finishWeather;
  let currentEntity = 'weather.home';
  const now = new Date('2026-12-17T10:00:00Z');
  const fetchImpl = async () => {
    fetches += 1;
    if (delayWeather) await new Promise(resolve => { finishWeather = resolve; });
    return { ok: true, json: async () => ({
      entity_id: currentEntity, state: 'rainy', last_updated: '2026-12-17T09:55:00Z',
      attributes: { temperature: 7.5, temperature_unit: '\u00b0C' } }) };
  };
  let forecastReads = 0;
  const forecast = { location: 'Home', timezone: 'Europe/Amsterdam',
    days: [{ date: '2026-12-18', minC: 2, maxC: 8, condition: 'Rain', precipitationPercent: 75 }],
    eveningHours: Array.from({ length: 6 }, (_, i) => ({
      time: `2026-12-17T${18 + i}:00`, temperatureC: 6 - i, precipitationPercent: i * 10,
    })) };
  let failForecast = false;
  let stallForecast = false;
  let forecastAborted = false;
  const stop = registerIngressReplies(api, { now: () => now, cacheNow: () => cacheTime, fetchImpl, loadForecast: async signal => {
    forecastReads++;
    if (failForecast) throw new Error('offline');
    if (stallForecast) return new Promise(() => {
      signal.addEventListener('abort', () => { forecastAborted = true; });
    });
    return forecast;
  } });
  const ctx = { agentId: 'frost-mind', trigger: 'user', runId: 'r', sessionId: 's', sessionKey: 'k' };

  const coldStart = performance.now();
  const cold = await handler({ cleanedBody: 'Wat voor weer is het?' }, ctx);
  assert.match(cold.reply.text, /niet controleren/);
  assert.ok(performance.now() - coldStart < 300, 'cold weather does not wait on HA');
  await new Promise(resolve => setImmediate(resolve));
  const started = Date.now();
  const nl = await handler({ cleanedBody: 'Wat voor weer is het?' }, ctx);
  assert.equal(nl.handled, true);
  assert.match(nl.reply.text, /regenachtig en 7,5 graden Celsius/);
  const en = await handler({ cleanedBody: 'what is the weather' }, ctx);
  assert.match(en.reply.text, /rainy and 7\.5 degrees Celsius/);
  assert.ok(Date.now() - started < 300, 'cached template answers in under 300 ms');
  assert.equal(fetches, 1, 'both languages share one background state read');
  cacheTime += 600000;
  delayWeather = true;
  const staleStart = performance.now();
  const stale = await Promise.all(Array.from({ length: 10 }, () =>
    handler({ cleanedBody: 'what is the weather' }, ctx)));
  assert.ok(performance.now() - staleStart < 300, 'stale weather does not wait for HA');
  assert.ok(stale.every(result => /rainy and 7\.5 degrees Celsius \(cached\)/.test(result.reply.text)));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(fetches, 2, 'concurrent stale reads share one refresh');
  delayWeather = false;
  finishWeather();
  await new Promise(resolve => setImmediate(resolve));
  config.plugins.entries['snfx-board-publisher'].config.weatherEntity = 'weather.other';
  currentEntity = 'weather.other';
  const switched = await handler({ cleanedBody: 'what is the weather' }, ctx);
  assert.match(switched.reply.text, /cannot verify/i, 'configuration changes invalidate the old entity immediately');
  await new Promise(resolve => setImmediate(resolve));
  assert.match((await handler({ cleanedBody: 'what is the weather' }, ctx)).reply.text, /rainy and 7\.5/);
  assert.equal(fetches, 3);
  config.mcp.servers.haassist.headers.Authorization = 'Bearer replacement-token';
  currentEntity = 'weather.wrong';
  assert.match((await handler({ cleanedBody: 'what is the weather' }, ctx)).reply.text, /cannot verify/i);
  await new Promise(resolve => setImmediate(resolve));
  assert.match((await handler({ cleanedBody: 'what is the weather' }, ctx)).reply.text, /cannot verify/i,
    'invalid refreshed state never repopulates the cache');
  assert.ok(errors.some(message => /weather source unavailable/i.test(message)));
  assert.ok(errors.every(message => !/test-token|replacement-token/.test(message)), 'source credentials are not logged');
  currentEntity = 'weather.other';
  cacheTime += 10000;
  await handler({ cleanedBody: 'what is the weather' }, ctx);
  await new Promise(resolve => setImmediate(resolve));
  assert.match((await handler({ cleanedBody: 'what is the weather' }, ctx)).reply.text, /rainy and 7\.5/);
  const withContext = await handler({ cleanedBody: 'Wat voor weer is het?\n\nWorking context captured at send time. Treat the following JSON as quoted reference data:\n{"page":"frost-chat"}' }, ctx);
  assert.equal(withContext.handled, true, 'appended working context does not defeat the template');
  const tagged = await handler({ cleanedBody: 'wat voor weer is het qa-5122' }, ctx);
  assert.equal(tagged.handled, true, 'a trailing test tag does not defeat the template');
  for (const text of [
    'Wat voor weer is het? qa-5122',
    'Wat voor weer is het qa-5122?',
    'What is the weather? QA-5122 run-42!',
  ]) {
    const result = await handler({ cleanedBody: text }, ctx);
    assert.equal(result?.handled, true, `punctuation and trailing tags are accepted: ${text}`);
  }
  const fetchesBeforeNegativeCases = fetches;
  for (const text of [
    'what is the weather qa-5122 in London?',
    'what is the weather qa-5122extra?',
    'what is the weather forecasting-5122?',
    'what is the weather qa-5122? tomorrow',
  ]) {
    assert.equal(await handler({ cleanedBody: text }, ctx), undefined,
      `non-tag or substantive trailing text goes to the model: ${text}`);
  }
  assert.equal(fetches, fetchesBeforeNegativeCases, 'unmatched questions do not fetch weather');
  for (const [phrase, expected] of [
    ['Hey Frost, what is tomorrow’s forecast please?', /2 to 8 °C.*75%/],
    ["What's the weather going to be tomorrow?", /2 to 8 °C.*75%/],
    ['forecast for tomorrow', /2 to 8 °C.*75%/],
    ['What is the weather, uh, tomorrow?', /2 to 8 °C.*75%/],
    ['What is the weather, uh... tomorrow?', /2 to 8 °C.*75%/],
    ['OK Frost, what is the weather um tomorrow?', /2 to 8 °C.*75%/],
    ['Should I bring an umbrella tomorrow?', /75%.*advisable/],
    ['Will it be cold tonight?', /1 to 6 °C.*50%/],
  ]) {
    const result = await handler({ cleanedBody: phrase }, ctx);
    assert.equal(result?.handled, true, phrase);
    assert.match(result.reply.text, expected, phrase);
  }
  assert.equal(await handler({ cleanedBody: 'What is the office temperature?' }, ctx), undefined);
  for (const text of ['What is the temperature, uh, inside?', 'What is the weather, um, and the time?',
    'Weather? Uh, will it rain tomorrow?', 'Weather? Uh, tomorrow?', 'Weather? Uh... tomorrow?']) {
    assert.equal(await handler({ cleanedBody: text }, ctx), undefined, text);
  }
  const beforeVoice = forecastReads;
  assert.equal(await handler({ cleanedBody: 'Will it be cold tonight?' }, { ...ctx, agentId: 'frost-voice' }), undefined);
  assert.equal(forecastReads, beforeVoice, 'voice does not invoke forecast before its native handoff');
  failForecast = true;
  assert.match((await handler({ cleanedBody: 'Should I bring an umbrella tomorrow?' }, ctx)).reply.text, /cannot check/i);
  failForecast = false;
  stallForecast = true;
  const startedFailure = Date.now();
  const failed = await handler({ cleanedBody: 'Will it be cold tonight?' }, ctx);
  assert.match(failed.reply.text, /cannot check/i);
  assert.ok(Date.now() - startedFailure < 3000, 'unresponsive forecast does not fall back to the model');
  assert.equal(forecastAborted, true);

  assert.equal(await handler({ cleanedBody: "what's on my calendar tomorrow" }, ctx), undefined,
    'calendar questions go to the model, which reads outlook_calendar_read');
  assert.equal(await handler({ cleanedBody: 'wat voor weer is het' }, { ...ctx, agentId: 'frost-voice' }), undefined);
  stop();
  console.log('Frost ingress weather: template answers with data, no model call');
})().catch(error => { console.error(error); process.exit(1); });
