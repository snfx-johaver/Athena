'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('node:vm');
const { normalizeTranscript } = require('../integrations/openclaw/snfx-board-publisher/transcript-normalization.cjs');
const {
  DEFAULT_WEATHER,
  applyWeatherUpdate,
  buildForecastUrl,
  currentWeatherAnswer,
  createWeatherFastPath,
  createWeatherSourceCache,
  normalizeForecastPayload,
  resolveWeatherConfig,
  weatherCodeInfo,
  weatherLanguage,
} = require('../lib/weather');

const ROOT = path.join(__dirname, '..');
const server = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');
const frost = fs.readFileSync(path.join(ROOT, 'public/js/frost/Frost.js'), 'utf8');
const css = fs.readFileSync(path.join(ROOT, 'public/ui/styles/frost-command-center.css'), 'utf8');
const adminHtml = fs.readFileSync(path.join(ROOT, 'public/admin/index.html'), 'utf8');
const adminJs = fs.readFileSync(path.join(ROOT, 'public/js/admin.js'), 'utf8');

let pass = 0;
function ok(condition, name) {
  assert.ok(condition, name);
  pass++;
  console.log(`  ✓ ${name}`);
}

console.log('\nFrost weather\n');

assert.equal(normalizeTranscript('What do you remember about Um Studio?'), 'What do you remember about Um Studio?');
for (const prefix of ['Frost', 'Hey Frost', 'OK Frost', 'Okay Frost']) {
  assert.equal(normalizeTranscript(`${prefix}, what time is it?`), 'what time is it?');
}
assert.equal(normalizeTranscript('Frost'), 'Frost');
assert.equal(normalizeTranscript('Okay frosted glass'), 'Okay frosted glass');
assert.equal(normalizeTranscript('Is Frost okay?'), 'Is Frost okay?');

const defaults = resolveWeatherConfig({});
ok(defaults.enabled === false, 'weather stays off until the instance configures it');
ok(defaults.location === '', 'a fresh instance does not inherit a personal location');
ok(defaults.latitude === DEFAULT_WEATHER.latitude && defaults.longitude === DEFAULT_WEATHER.longitude,
  'unconfigured coordinates remain explicitly unavailable');
ok(defaults.timezone === 'Etc/UTC', 'a fresh instance uses a neutral timezone');
assert.throws(() => buildForecastUrl(defaults), /Configure a weather location/);
pass++;
const configured = resolveWeatherConfig({
  weatherEnabled: true, weatherLocation: 'Naarden, Netherlands',
  weatherLatitude: 52.29583, weatherLongitude: 5.1625, weatherTimezone: 'Europe/Amsterdam',
});
assert.throws(() => applyWeatherUpdate({}, { weatherEnabled: true }), /Configure a weather location/);
assert.deepStrictEqual(applyWeatherUpdate({}, {
  weatherEnabled: false, weatherLocation: '', weatherLatitude: '', weatherLongitude: '',
}), {
  weatherEnabled: false, weatherLocation: '', weatherLatitude: '', weatherLongitude: '',
});
pass += 2;

const updated = applyWeatherUpdate({}, {
  weatherEnabled: false,
  weatherLocation: 'Utrecht, Netherlands',
  weatherLatitude: '52.0907',
  weatherLongitude: '5.1214',
  weatherTimezone: 'Europe/Amsterdam',
  weatherRefreshMinutes: '45',
});
ok(updated.weatherEnabled === false && updated.weatherRefreshMinutes === '45',
  'admin weather values round-trip without guessed coercions');
assert.throws(() => applyWeatherUpdate({}, { weatherLatitude: '91' }), /between -90 and 90/);
pass++;
console.log('  ✓ invalid latitude is rejected rather than silently clamped');
assert.throws(() => applyWeatherUpdate({}, { weatherRefreshMinutes: '2' }), /between 5 and 180/);
pass++;
console.log('  ✓ unsafe refresh cadence is rejected');

const url = new URL(buildForecastUrl(configured));
ok(url.hostname === 'api.open-meteo.com', 'the server calls the fixed Open-Meteo host');
ok(url.searchParams.get('forecast_days') === '5', 'the upstream request asks for five days');
ok(url.searchParams.get('current').includes('relative_humidity_2m'),
  'the upstream request includes current humidity');

const forecastPayload = {
  current: {
    time: '2026-09-25T22:15',
    temperature_2m: 14.2,
    relative_humidity_2m: 83,
    apparent_temperature: 13.1,
    is_day: 1,
    weather_code: 2,
    wind_speed_10m: 11.6,
  },
  daily: {
    time: ['2026-09-25', '2026-09-26', '2026-09-27', '2026-09-28', '2026-09-29'],
    weather_code: [2, 3, 61, 0, 95],
    temperature_2m_max: [16.2, 15.1, 14.4, 17.8, 13.9],
    temperature_2m_min: [9.1, 8.8, 7.5, 10.2, 8.1],
    precipitation_probability_max: [20, 30, 80, 5, 90],
    sunrise: ['2026-09-25T06:30', '2026-09-26T06:31', '2026-09-27T06:33', '2026-09-28T06:35', '2026-09-29T06:36'],
    sunset: ['2026-09-25T19:30', '2026-09-26T19:28', '2026-09-27T19:26', '2026-09-28T19:24', '2026-09-29T19:22'],
  },
  hourly: {
    time: ['2026-09-25T22:00', '2026-09-25T23:00', '2026-09-26T00:00', '2026-09-26T01:00', '2026-09-26T02:00', '2026-09-26T03:00'],
    temperature_2m: [14, 13.4, 12.2, 11, 10.8, 10.1],
    weather_code: [2, 0, 3, 61, 1, 2],
    precipitation_probability: [20, 0, 30, 80, 5, 10],
    is_day: [0, 0, 0, 0, 0, 0],
  },
};
const forecast = normalizeForecastPayload(forecastPayload, configured, Date.UTC(2026, 8, 25, 12));
ok(forecast.current.temperatureC === 14 && forecast.current.humidityPercent === 83,
  'current temperature and humidity are normalized as numbers');
ok(currentWeatherAnswer('Tell me about the weather today', forecast)
  === 'In Naarden, Netherlands, it is 14 °C and partly cloudy, feels like 13 °C, with 83% humidity and 12 km/h wind.',
  'narrow current-weather questions receive the measured widget reading directly');
ok(currentWeatherAnswer("What's the weather like?", forecast)
  === 'In Naarden, Netherlands, it is 14 °C and partly cloudy, feels like 13 °C, with 83% humidity and 12 km/h wind.',
  'natural weather-like phrasing bypasses the agent tool path');
ok(currentWeatherAnswer('What is the weather and time?', forecast) === null
  && currentWeatherAnswer('What is the weather in Tokyo?', forecast) === null,
  'combined and other-location weather questions remain on the normal chat route');
ok(forecast.days.length === 5 && forecast.days[2].precipitationPercent === 80,
  'five daily forecasts survive normalization');
ok(forecast.days[1].sunrise === '2026-09-26T04:31:00.000Z'
  && forecast.days[1].sunset === '2026-09-26T17:28:00.000Z',
  'provider-local sunrise and sunset are normalized to instants for site-time display');
ok(weatherCodeInfo(95, true).label === 'Thunderstorm', 'WMO weather codes get human labels');
ok(url.searchParams.get('hourly') === 'temperature_2m,weather_code,precipitation_probability,is_day',
  'hourly temperature, condition, rain probability and day/night come from the provider');
ok(url.searchParams.get('daily').includes('sunrise') && url.searchParams.get('daily').includes('sunset'),
  'daily forecast requests solar times for the clock widget');
ok(forecast.hours.length === 5 && forecast.hours[0].time === '2026-09-25T23:00'
  && forecast.hours[1].time === '2026-09-26T00:00',
  'next five hours use provider-local time across midnight, independent of server timezone');
ok(forecast.hours[0].temperatureC === 13 && forecast.hours[0].precipitationPercent === 0
  && forecast.hours[0].icon === '🌙' && forecast.hourlyError === null,
  'hourly values retain zero rain and correct nighttime icon');
const journeyForecast = normalizeForecastPayload(forecastPayload, { ...configured, timezone: 'Etc/UTC' },
  Date.UTC(2026, 8, 25, 22, 15), { includeCurrentHour: true });
ok(journeyForecast.hours.length === 5 && journeyForecast.hours[0].time === '2026-09-25T22:00'
  && forecast.hours[0].time === '2026-09-25T23:00',
  'journey normalization includes the current interval without changing the existing widget forecast');
for (const mutate of [
  data => { delete data.hourly; },
  data => { delete data.current.time; },
  data => { data.hourly.temperature_2m[1] = null; },
  data => { data.hourly.precipitation_probability[1] = 101; },
  data => { data.hourly.time = data.hourly.time.slice(0, 3); },
  data => { data.hourly.is_day[1] = 4; },
]) {
  const data = structuredClone(forecastPayload);
  mutate(data);
  const result = normalizeForecastPayload(data, defaults);
  assert.deepStrictEqual(result.hours, []);
  assert.equal(result.hourlyError, 'Hourly forecast unavailable');
  assert.equal(result.days.length, 5);
}
ok(true, 'missing or malformed hourly readings remain explicitly unavailable without losing daily data');

function weatherHarness() {
  function node() {
    return {
      children: [], attributes: {}, listeners: {}, isConnected: true,
      append(...children) { this.children.push(...children); },
      appendChild(child) { this.children.push(child); },
      replaceChildren(...children) { this.children = children; },
      setAttribute(key, value) { this.attributes[key] = value; },
      addEventListener(key, handler) { this.listeners[key] = handler; },
      remove() { this.isConnected = false; },
    };
  }
  const start = frost.indexOf("    const weatherPanel = document.createElement('section');");
  const end = frost.indexOf('    // ---- Site telemetry panel', start);
  assert.ok(start > 0 && end > start);
  const solarTimes = [];
  const siteTime = require('../public/utils/siteTime');
  siteTime.configure({ siteTimeZone: 'Europe/Amsterdam', siteTimeFormat: '24' });
  const ui = new Function('document', 'window', 'renderSolarTime', `${frost.slice(start, end)}
    return { renderWeather, renderWeatherError, weatherForecast, weatherViewButtons };`)(
    { createElement: node }, { SNFXTime: siteTime }, data => solarTimes.push(data));
  ui.solarTimes = solarTimes;
  return ui;
}
const ui = weatherHarness();
ui.renderWeather(forecast);
ok(ui.solarTimes.at(-1) === forecast
  && forecast.latitude === configured.latitude && forecast.longitude === configured.longitude,
  'weather refresh supplies configured coordinates to the clock widget');
ok(ui.weatherForecast.children.length === 5 && ui.weatherViewButtons.get('daily').attributes['aria-pressed'] === 'true',
  'actual widget defaults to daily with pressed-state accessibility');
ui.weatherViewButtons.get('hourly').listeners.click();
ok(ui.weatherForecast.children[0].children[0].textContent === '23:00'
  && ui.weatherForecast.children[0].children[2].textContent === '13°'
  && ui.weatherViewButtons.get('daily').attributes['aria-pressed'] === 'false'
  && ui.weatherViewButtons.get('hourly').attributes['aria-pressed'] === 'true',
  'actual toggle renders hourly time/temperature and updates both pressed states');
ui.renderWeather({ ...forecast, hours: [{ ...forecast.hours[0], temperatureC: 9 }] });
ok(ui.weatherForecast.children[0].children[2].textContent === '9°',
  'refresh preserves the chosen view and updates its real readings');
ui.renderWeatherError();
ui.weatherViewButtons.get('daily').listeners.click();
ok(ui.weatherForecast.children[0].textContent === 'Daily forecast unavailable',
  'switching after a failed refresh cannot resurrect stale forecast tiles');
ui.renderWeather({ ...forecast, hours: [] });
ui.weatherViewButtons.get('hourly').listeners.click();
ok(ui.weatherForecast.children[0].textContent === 'Hourly forecast unavailable',
  'older or incomplete server payloads show an explicit hourly unavailable state');
ui.weatherViewButtons.get('daily').listeners.click();
ok(ui.weatherForecast.children.length === 5, 'daily forecast remains usable when hourly data is unavailable');
ok(/\.frost-cc-weather-view button \{ min-height: 44px; \}/.test(css)
  && /\.frost-cc-weather-view button:focus-visible/.test(css),
  'compact forecast controls retain mobile touch targets and keyboard focus');

ok(/app\.get\('\/api\/frost\/weather', requireAuth/.test(server),
  'the weather proxy is authenticated');
ok(/weatherForecastCache/.test(server) && /expiresAt > now/.test(server),
  'the server reuses a live forecast cache');
ok(/AbortSignal\.timeout\(8000\)/.test(server),
  'a slow weather provider cannot hang the request');

const clockAttach = frost.indexOf('railLeft.appendChild(clockPanel)');
const weatherDefinition = frost.indexOf("weatherPanel.className = 'frost-cc-panel frost-cc-weather'");
ok(clockAttach > -1 && weatherDefinition > clockAttach
  && /widgetManager\.attach\(weatherPanel, 'left'\)/.test(frost)
  && /railLeft\.appendChild\(weatherPanel\)/.test(frost),
  'weather is defined after the clock and supports managed and standalone left rails');
const clockRegistration = frost.indexOf("registerWidget(clockPanel, 'clock', 'left')");
const weatherRegistration = frost.indexOf("registerWidget(weatherPanel, 'weather', 'left')");
ok(clockRegistration > -1 && weatherRegistration > clockRegistration,
  'the weather widget registers after the clock in the shared rail');
ok(/if \(active\) \{[^]*?startWeather\(\)[^]*?\} else \{[^]*?stopWeather\(\)/.test(frost),
  'weather polling starts and stops with command-center visibility');
ok(/setTimeout\(\(\) => runWeather\(generation\), minutes \* 60 \* 1000\)/.test(frost),
  'the browser honours the configured refresh cadence');
ok(/generation !== weatherGeneration/.test(frost),
  'a close-and-reopen race cannot leave duplicate weather timers running');

for (const id of [
  'widget-weather-location',
  'widget-weather-latitude',
  'widget-weather-longitude',
  'widget-weather-timezone',
  'widget-weather-refresh',
]) {
  ok(adminHtml.includes(`id="${id}"`) && adminJs.includes(`getElementById('${id}')`),
    `${id} is wired through the widget admin panel`);
}
ok(/id="widget-weather-settings-template"/.test(adminHtml)
  && !/id="int-weather-enabled"/.test(adminHtml),
  'weather configuration lives with the Weather catalogue card, whose checkbox owns enablement');
ok(/applyWeatherUpdate\(normalized\.settings\.integrations \|\| \{\}, weatherUpdate\)/.test(server),
  'the widget save route validates and persists weather configuration through the canonical helper');

ok(/@keyframes frost-cc-weather-float/.test(css)
  && /prefers-reduced-motion[^]*?frost-cc-weather-icon/.test(css),
  'weather animation has a reduced-motion override');

ok(/\.frost-cc-rail > \.frost-cc-panel\s*\{\s*flex-shrink:\s*0;\s*\}/.test(css)
  && /\.frost-cc-rail\s*\{[^}]*overflow-y:\s*auto/.test(css),
  'crowded rails scroll instead of shrinking and clipping the expanded forecast');

async function fastPathCases() {
  await sourceCacheCases();
  let calls = 0;
  const run = createWeatherFastPath({
    loadForecast: async () => { calls++; return forecast; },
    logger: { warn() {} },
    now: () => new Date('2026-09-25T20:15:00Z'),
  });
  for (const phrase of ["What's the weather today?", "What's the weather?",
    "What’s the weather?", 'Wat voor weer is het vandaag?', 'Hoe is het weer nu?']) {
    assert.ok((await run(phrase)).text.includes('14 °C'), phrase);
  }
  assert.equal(await run('What is the weather in Tokyo?'), null);
  for (const phrase of ['Gaat het morgen regenen?', 'Will it rain tomorrow?', 'Is it going to rain tomorrow?']) {
    const answer = (await run(phrase)).text;
    assert.match(answer, /30%/, phrase);
    assert.doesNotMatch(answer, /14 °C|20%/, phrase);
  }
  for (const phrase of ['Wat voor weer wordt het morgen?', 'What is the weather tomorrow?',
    'Hoeveel graden wordt het buiten morgen?', 'What is the forecast tomorrow?', 'Wordt het morgen koud buiten?']) {
    const answer = (await run(phrase)).text;
    assert.match(answer, /9.*15 °C/, phrase);
    assert.match(answer, /30%/, phrase);
  }
  for (const phrase of ['Hoe is het weer buiten vandaag?', 'Hoeveel graden is het buiten nu?',
    'What is the wind now?', 'Is it raining now?']) {
    assert.ok((await run(phrase)).text.includes('14 °C'), phrase);
  }
  for (const phrase of ['Gaat het morgen waaien?', 'Will it be windy tomorrow?', 'Hoe hard waait het morgen?']) {
    assert.match((await run(phrase)).text, /niet controleren|cannot check/i, phrase);
  }
  for (const phrase of ['Hoe warm is het in de woonkamer?', 'Zet de verwarming morgen aan',
    'When is my meeting tomorrow?', 'Hoe is het?', 'What is the weather and time?', 'Open the weather widget']) {
    assert.equal(await run(phrase), null, phrase);
  }
  assert.equal(calls, 20);
  const eveningPayload = structuredClone(forecastPayload);
  eveningPayload.hourly = {
    time: Array.from({ length: 6 }, (_, index) => `2026-09-25T${18 + index}:00`),
    temperature_2m: [15, 14, 12, 11, 10, 9],
    precipitation_probability: [10, 20, 40, 60, 30, 0],
    weather_code: [2, 2, 3, 61, 3, 0],
    is_day: [1, 1, 0, 0, 0, 0],
  };
  const evening = normalizeForecastPayload(eveningPayload, configured);
  const english = createWeatherFastPath({
    loadForecast: async () => evening, logger: { warn() {} },
    now: () => new Date('2026-09-25T15:00:00Z'),
  });
  for (const phrase of ["Hey Frost, could you please tell me what is tomorrow's forecast, please?",
    "What's the forecast for tomorrow?", 'What will the weather be like tomorrow?',
    "What's the weather going to be like tomorrow?", "What's the weather going to be tomorrow?",
    'forecast for tomorrow', "Um, hey Frost, what's the weather going to be tomorrow please?",
    'weather - tomorrow', 'Erm... Frost? weather — tomorrow?',
    'Erm, Frost, weather,   tomorrow?', 'Will it be sunny tomorrow?', 'Will it snow tomorrow?',
    'Will it be hot tomorrow?']) {
    assert.match((await english(phrase)).text, /9 to 15 °C.*30%/, phrase);
  }
  for (const phrase of ['What is the weather, uh, tomorrow?', 'What is the weather, uh... tomorrow?',
    'What is the weather, um... tomorrow?', 'OK Frost, what is the weather um tomorrow?',
    'Hey Frost, erm, what is the weather tomorrow?', 'What is the weather, erm, tomorrow please?']) {
    assert.equal(weatherLanguage(phrase), 'en', phrase);
    assert.match((await english(phrase)).text, /9 to 15 °C.*30%/, phrase);
  }
  assert.equal(weatherLanguage('Wat wordt het weer, uh, morgen?'), 'nl');
  assert.equal(weatherLanguage('What is the weather?!'), 'en');
  assert.match((await english('Wat wordt het weer, uh, morgen?')).text, /9 tot 15 °C.*30%/);
  assert.match((await english('Will it be cold this, uh, evening?')).text, /18:00 to midnight/);
  assert.match((await english('Should I bring an umbrella tomorrow?')).text, /30%.*may not be necessary/);
  assert.match((await english('Do I need an umbrella today?')).text, /20%/);
  assert.match((await english("Frost? What's the weather?")).text, /14 °C/);
  assert.match((await english('Will it be wet tomorrow?')).text, /30%/);
  assert.match((await english('Will it be hot this,  afternoon?')).text, /cannot check/);
  assert.match((await english('Will it snow this evening?')).text, /cannot check/);
  assert.match((await english('Weather tomorrow this evening?')).text, /cannot check/);
  assert.match((await english('Is it sunny now?')).text, /14 °C/);
  assert.match((await english('Hey Frost, is it going to be cold tonight please?')).text,
    /18:00 to midnight.*9 to 15 °C.*60%/);
  assert.match((await english('Erm, Frost, will it be hot this evening?')).text,
    /18:00 to midnight.*9 to 15 °C.*60%/);
  const later = createWeatherFastPath({
    loadForecast: async () => evening, logger: { warn() {} },
    now: () => new Date('2026-09-25T19:15:00Z'),
  });
  assert.match((await later('How cold will it be tonight?')).text, /21:00 to midnight.*9 to 11 °C.*60%/);
  for (const phrase of ['What is the temperature in the office?', 'Is the office going to be cold tonight?',
    'How cold is it inside tonight?', 'Will the office be hot this afternoon?',
    'Weather, tomorrow in London?', 'Should I bring an umbrella in London tomorrow?',
    'What is the weather and time?', 'Forecast for tomorrow and set a reminder',
    'What is the weather? Turn on the lights.', 'weather? will it rain tomorrow?',
    'weather - tomorrow and turn on the heating', 'Tell me the weather then turn on the heating']) {
    assert.equal(await english(phrase), null, phrase);
  }
  for (const phrase of ['What is the temperature, uh, inside?', 'What is the weather, um, in the office?',
    'What is the weather, uh, and the time?', 'Weather? Uh, will it rain tomorrow?',
    'Weather, uh, then turn on the lights', 'What is the weather, uh, in London?',
    'Weather? Uh, tomorrow?', 'Weather? Uh... tomorrow?']) {
    assert.equal(weatherLanguage(phrase), null, phrase);
    assert.equal(await english(phrase), null, phrase);
  }
  const missingEvening = createWeatherFastPath({
    loadForecast: async () => ({ ...evening, eveningHours: evening.eveningHours.slice(1) }),
    now: () => new Date('2026-09-25T15:00:00Z'), logger: { warn() {} },
  });
  assert.match((await missingEvening('Will it be cold tonight?')).text, /cannot check/);
  const rainy = createWeatherFastPath({
    loadForecast: async () => ({ ...evening, days: evening.days.map((day, i) =>
      i === 1 ? { ...day, precipitationPercent: 80 } : day) }),
    now: () => new Date('2026-09-25T15:00:00Z'), logger: { warn() {} },
  });
  assert.match((await rainy('Do I need an umbrella tomorrow?')).text, /80%.*advisable/);
  const missingTomorrow = createWeatherFastPath({
    loadForecast: async () => ({ ...forecast, days: [] }), logger: { warn() {} },
    now: () => new Date('2026-09-25T20:15:00Z'),
  });
  assert.match((await missingTomorrow('Gaat het morgen regenen?')).text, /niet controleren/);
  const acrossMidnight = createWeatherFastPath({
    loadForecast: async () => forecast, logger: { warn() {} },
    now: () => new Date('2026-09-25T22:15:00Z'),
  });
  assert.match((await acrossMidnight('Gaat het morgen regenen?')).text, /80%/);
  const unavailable = createWeatherFastPath({ loadForecast: async () => ({ enabled: false }), logger: { warn() {} } });
  assert.match((await unavailable("What's the weather?")).text, /cannot check/i);
  let aborted = false;
  const slow = createWeatherFastPath({ loadForecast: signal => new Promise(() => {
    signal.addEventListener('abort', () => { aborted = true; });
  }), logger: { warn() {} } });
  const start = Date.now();
  assert.match((await slow("What's the weather today?")).text, /cannot check/i);
  const elapsed = Date.now() - start;
  assert.ok(elapsed >= 2900 && elapsed < 4000, `source deadline was ${elapsed} ms`);
  assert.equal(aborted, true);
  const express = require('express');
  const { createMusicAdmission } = require('../lib/instanceMusic');
  const app = express();
  app.use(createMusicAdmission(() => ({})));
  app.use(express.static(path.join(ROOT, 'public'), { index: false, redirect: false }));
  app.use((_req, res) => res.type('html').send('SPA fallback'));
  const server = await new Promise(resolve => {
    const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
  });
  try {
    for (const language of ['en', 'nl']) {
      const response = await fetch(`http://127.0.0.1:${server.address().port}/audio/frost-ack-${language}.wav`);
      assert.equal(response.status, 200);
      assert.match(response.headers.get('content-type'), /^audio\/(?:x-)?wav\b/);
      const body = Buffer.from(await response.arrayBuffer());
      assert.deepEqual(body, fs.readFileSync(path.join(ROOT, 'public', 'audio', `frost-ack-${language}.wav`)));
      assert.ok(body.length > 1000 && !body.subarray(0, 100).includes(Buffer.from('<html')));
    }
  } finally {
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
  console.log(`\npassed ${pass} plus fast-path cases\n`);
}

async function sourceCacheCases() {
  let clock = 0;
  let key = 'location-a';
  const requests = [];
  const warnings = [];
  const cache = createWeatherSourceCache({
    sourceKey: () => key,
    load: (signal, requestedKey) => new Promise((resolve, reject) => {
      requests.push({ signal, requestedKey, resolve, reject });
    }),
    now: () => clock,
    logger: { warn: (...args) => warnings.push(args) },
  });
  const run = createWeatherFastPath({
    loadForecast: () => cache.read(),
    logger: { warn() {} },
    now: () => new Date('2026-09-25T20:15:00Z'),
  });
  const callbackStart = server.indexOf('    readWeather: async () => {');
  const callbackEnd = server.indexOf('\n    },\n    readPulse:', callbackStart);
  assert.ok(callbackStart >= 0 && callbackEnd > callbackStart);
  const presentationWeather = vm.runInNewContext(
    `(${server.slice(callbackStart + '    readWeather: '.length, callbackEnd + 6)})`,
    { weatherSourceCache: cache },
  );
  const settle = () => new Promise(resolve => setImmediate(resolve));
  try {
    const start = performance.now();
    await assert.rejects(presentationWeather(), /not cached yet/);
    const cold = await Promise.all(Array.from({ length: 10 }, () => run("What's the weather?")));
    assert.ok(performance.now() - start < 300, 'cold fast paths do not wait for the source');
    assert.ok(cold.every(answer => /cannot check/i.test(answer.text)));
    await settle();
    assert.equal(requests.length, 1, 'cold concurrent reads share one refresh');
    requests[0].resolve(forecast);
    await settle();
    const warmPresentation = await presentationWeather();
    assert.equal(warmPresentation.location, forecast.location);
    assert.equal(warmPresentation.stale, false);
    assert.equal(warmPresentation.current, forecast.current);
    assert.equal(warmPresentation.days, forecast.days);
    const phrases = ["What's the weather?", "What's the weather like outside?",
      'Will it rain tomorrow?', 'Is it going to rain tomorrow?',
      "What's the weather going to be tomorrow?", "What's the forecast for tomorrow?",
      'Do I need an umbrella tomorrow?'];
    const hotStart = performance.now();
    for (const phrase of phrases) {
      assert.doesNotMatch((await run(phrase)).text, /cannot check/i, phrase);
    }
    assert.ok(performance.now() - hotStart < 300, 'warm forecast phrases complete within 300 ms');
    assert.equal(requests.length, 1);

    clock = 600000;
    const staleStart = performance.now();
    const stalePresentation = await presentationWeather();
    assert.equal(stalePresentation.stale, true);
    assert.equal(stalePresentation.sections[0].state, 'stale');
    const stale = await Promise.all(Array.from({ length: 10 }, () => run('Will it rain tomorrow?')));
    assert.ok(performance.now() - staleStart < 300, 'stale fast paths do not wait for the source');
    assert.ok(stale.every(answer => /30%.*cached/i.test(answer.text)));
    await settle();
    assert.equal(requests.length, 2, 'stale concurrent reads share one refresh');
    requests[1].reject(new Error('offline fixture'));
    await settle();
    assert.match((await run('Will it rain tomorrow?')).text, /30%.*cached/i);
    assert.equal(requests.length, 2, 'failed refresh is throttled');
    assert.ok(warnings.some(args => args[1] === 'Forecast cache refresh failed'));

    clock += 10000;
    await run('Will it rain tomorrow?');
    await settle();
    assert.equal(requests.length, 3);
    key = 'location-b';
    await assert.rejects(presentationWeather(), /not cached yet/);
    assert.match((await run("What's the weather?")).text, /cannot check/i);
    assert.equal(requests[2].signal.aborted, true);
    await settle();
    assert.equal(requests.length, 4);
    assert.equal(requests[3].requestedKey, 'location-b');
    requests[2].resolve(forecast);
    await settle();
    assert.equal(cache.read(), null, 'an obsolete source cannot populate the new cache');
    requests[3].resolve({ ...forecast, location: 'New location' });
    await settle();
    assert.match((await run("What's the weather?")).text, /New location/);
    assert.equal((await presentationWeather()).location, 'New location');
    key = 'disabled';
    await assert.rejects(presentationWeather(), /not cached yet/);
    await settle();
    requests[4].resolve({ enabled: false });
    await settle();
    await assert.rejects(presentationWeather(), /disabled/);
  } finally {
    cache.close();
  }

  let timedOut = false;
  let timeoutWarning = false;
  const stalled = createWeatherSourceCache({
    sourceKey: () => 'stalled',
    load: signal => new Promise(() => {
      signal.addEventListener('abort', () => { timedOut = true; });
    }),
    timeoutMs: 20,
    logger: { warn: () => { timeoutWarning = true; } },
  });
  try {
    assert.equal(stalled.read(), null);
    await new Promise(resolve => setTimeout(resolve, 60));
    assert.equal(timedOut, true, 'a stalled refresh is aborted');
    assert.equal(timeoutWarning, true, 'a stalled refresh is reported');
    assert.equal(stalled.read(), null);
  } finally {
    stalled.close();
  }

  let periodicCalls = 0;
  const periodic = createWeatherSourceCache({
    sourceKey: () => 'periodic',
    load: async () => { periodicCalls++; return forecast; },
    refreshMs: 20,
    now: () => 0,
    logger: { warn() {} },
  });
  try {
    await new Promise(resolve => setTimeout(resolve, 75));
    assert.ok(periodicCalls >= 2, 'refresh runs periodically without reads');
  } finally {
    periodic.close();
  }
}

fastPathCases().catch(error => { console.error(error); process.exitCode = 1; });
