'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createRequire } = require('node:module');
const { getMicrosoftAuthConfig, isMicrosoftEmailAllowed } = require('../lib/microsoftAuth');
const { resolveWeatherConfig, buildForecastUrl } = require('../lib/weather');

async function main() {
  assert.deepEqual(getMicrosoftAuthConfig({}), { clientId: '', allowedEmail: '' });
  assert.equal(isMicrosoftEmailAllowed('', ''), false);
  assert.equal(isMicrosoftEmailAllowed('owner@example.test', 'owner@example.test'), true);
  const weather = resolveWeatherConfig({});
  assert.equal(weather.enabled, false);
  assert.equal(weather.latitude, null);
  assert.equal(weather.longitude, null);
  assert.throws(() => buildForecastUrl(weather), /Configure a weather location/);

  const widgetPath = path.join(__dirname, '..', 'lib', 'widgetData.js');
  const requests = [];
  const fakeFetch = async url => {
    requests.push(String(url));
    return {
      ok: true,
      json: async () => ({
        status: { description: 'Operational' },
        full_name: 'configured/project',
        total_count: 0,
        incomplete_results: false,
        workflow_runs: [],
      }),
    };
  };
  const github = new Function('require', 'module', 'fetch',
    fs.readFileSync(widgetPath, 'utf8') + '\nreturn github;')(
    createRequire(widgetPath), { exports: {} }, fakeFetch);
  const empty = await github({ GITHUB_WIDGET_TOKEN: 'fixture-token' });
  assert.equal(empty.repository, null);
  assert.equal(empty.profile, null);
  assert.ok(requests.includes('https://www.githubstatus.com/api/v2/summary.json'));
  assert.ok(!requests.some(url => url.startsWith('https://api.github.com/')));
  const configured = await github({
    GITHUB_WIDGET_REPOSITORY: 'configured/project',
    GITHUB_WIDGET_TOKEN: 'fixture-token',
  });
  assert.equal(configured.repository, 'configured/project');
  assert.ok(requests.includes('https://api.github.com/repos/configured/project'));
  console.log('ATHENA instance defaults: authentication, weather and GitHub controls passed');
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
