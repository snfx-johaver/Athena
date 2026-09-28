'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const {
  DEFAULT_WEATHER,
  applyWeatherUpdate,
  buildForecastUrl,
  normalizeForecastPayload,
  resolveWeatherConfig,
  weatherCodeInfo,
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

const defaults = resolveWeatherConfig({});
ok(defaults.enabled === true, 'weather defaults on for the requested command-center widget');
ok(defaults.location === 'Naarden, Netherlands', 'Naarden is the default display location');
ok(defaults.latitude === DEFAULT_WEATHER.latitude && defaults.longitude === DEFAULT_WEATHER.longitude,
  'Naarden coordinates are the measured Open-Meteo geocoding result');
ok(defaults.timezone === 'Europe/Amsterdam', 'forecast days use the Naarden timezone');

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

const url = new URL(buildForecastUrl(defaults));
ok(url.hostname === 'api.open-meteo.com', 'the server calls the fixed Open-Meteo host');
ok(url.searchParams.get('forecast_days') === '5', 'the upstream request asks for five days');
ok(url.searchParams.get('current').includes('relative_humidity_2m'),
  'the upstream request includes current humidity');

const forecast = normalizeForecastPayload({
  current: {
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
  },
}, defaults, Date.UTC(2026, 8, 25, 12));
ok(forecast.current.temperatureC === 14 && forecast.current.humidityPercent === 83,
  'current temperature and humidity are normalized as numbers');
ok(forecast.days.length === 5 && forecast.days[2].precipitationPercent === 80,
  'five daily forecasts survive normalization');
ok(weatherCodeInfo(95, true).label === 'Thunderstorm', 'WMO weather codes get human labels');

ok(/app\.get\('\/api\/frost\/weather', requireAuth/.test(server),
  'the weather proxy is authenticated');
ok(/weatherForecastCache/.test(server) && /expiresAt > now/.test(server),
  'the server reuses a live forecast cache');
ok(/AbortSignal\.timeout\(8000\)/.test(server),
  'a slow weather provider cannot hang the request');

const clockAttach = frost.indexOf('railLeft.appendChild(clockPanel)');
const weatherDefinition = frost.indexOf("weatherPanel.className = 'frost-cc-panel frost-cc-weather'");
const siteAttach = frost.indexOf('railLeft.appendChild(sitePanel)');
ok(clockAttach > -1 && weatherDefinition > clockAttach && siteAttach > weatherDefinition,
  'the weather widget is defined between the clock and site panels');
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

console.log(`\npassed ${pass}\n`);
