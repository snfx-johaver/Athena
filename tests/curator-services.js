'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const curator = require('../lib/curatorServices');
const providers = require('../lib/curatorMediaProviders');
const definitions = require('../lib/kometaDefinitions');
const packageJson = require('../package.json');
const kometaConfig = require('../lib/kometaConfig');
const plex = require('../lib/plex');
const siteTime = require('../public/utils/siteTime');

let pass = 0;
function check(name, fn) {
  try {
    const value = fn();
    if (value && typeof value.then === 'function') {
      return value.then(() => {
        pass++;
        console.log(`  ✓ ${name}`);
      });
    }
    pass++;
    console.log(`  ✓ ${name}`);
    return Promise.resolve();
  } catch (error) {
    return Promise.reject(new Error(`${name}\n${error.stack || error.message}`));
  }
}

async function main() {
  console.log('\ncurator media services\n' + '─'.repeat(52));

  await check('YAML parser is a production dependency', () => {
    assert.match(packageJson.dependencies && packageJson.dependencies.yaml || '', /^\^?2\./);
  });

  await check('base URLs accept http(s), remove trailing slashes, and reject credentials', () => {
    assert.strictEqual(curator.normalizeBaseUrl('https://seerr.example.test///'), 'https://seerr.example.test');
    assert.strictEqual(curator.normalizeBaseUrl('http://192.0.2.10:7878/'), 'http://192.0.2.10:7878');
    assert.strictEqual(curator.normalizeBaseUrl('https://user:pass@example.test'), '');
    assert.strictEqual(curator.normalizeBaseUrl('file:///etc/passwd'), '');
  });

  await check('unconfigured services name missing settings instead of inventing healthy values', () => {
    const config = curator.resolveServiceConfig('radarr', {}, {});
    assert.strictEqual(config.configured, false);
    assert.deepStrictEqual(config.missing, ['RADARR_URL', 'RADARR_API_KEY']);
  });

  await check('masked integration responses never disclose media API keys', () => {
    const masked = curator.maskSecrets({
      seerrApiKey: 'seerr-secret-value',
      radarrApiKey: 'radarr-secret-value',
      sonarrApiKey: 'tiny',
    });
    assert.strictEqual(masked.seerrApiKey, '••••••••alue');
    assert.strictEqual(masked.radarrApiKey, '••••••••alue');
    assert.strictEqual(masked.sonarrApiKey, '••••');
    assert.ok(!JSON.stringify(masked).includes('secret'));
  });

  await check('saved updates reject malformed URLs and preserve masked secrets', () => {
    assert.throws(
      () => curator.applyIntegrationUpdates({}, { seerrUrl: 'javascript:alert(1)' }),
      /Seerr URL must be/
    );
    const updated = curator.applyIntegrationUpdates(
      { seerrApiKey: 'kept', radarrApiKey: 'old' },
      { seerrApiKey: '••••••••kept', radarrApiKey: 'new', sonarrUrl: 'https://sonarr.test/' }
    );
    assert.strictEqual(updated.seerrApiKey, 'kept');
    assert.strictEqual(updated.radarrApiKey, 'new');
    assert.strictEqual(updated.sonarrUrl, 'https://sonarr.test');
  });

  await check('all four new Admin integrations preserve keys, reject invalid URLs and mask credentials', () => {
    for (const id of providers.IDS) {
      const current = { [`${id}ApiKey`]: 'fixture-secret', unrelated: { keep: true } };
      const next = curator.applyIntegrationUpdates(current, { [`${id}Url`]: `https://${id}.test/`,
        [`${id}ApiKey`]: '' });
      assert.strictEqual(next[`${id}ApiKey`], 'fixture-secret');
      assert.strictEqual(next[`${id}Url`], `https://${id}.test`);
      assert.deepStrictEqual(next.unrelated, current.unrelated);
      assert.ok(!JSON.stringify(curator.maskSecrets(next)).includes('fixture-secret'));
      assert.throws(() => curator.applyIntegrationUpdates(next, { [`${id}Url`]: 'file:///private' }), /URL must/);
      assert.strictEqual(curator.resolveServiceConfig(id, next, {}).configured, true);
    }
  });

  await check('provider projections reject success-shaped nulls and never project raw credentials', () => {
    for (const value of [null, {}, { queue: { slots: [], noofslots_total: null } }]) {
      assert.strictEqual(providers.sabQueue(value), null);
    }
    const queue = providers.sabQueue({ queue: { noofslots_total: 12, paused: false, status: 'Downloading',
      kbpersec: '1024.5', mbleft: '50.0', slots: [{ nzo_id: 'SABnzbd_nzo_fixture', filename: 'One',
        status: 'Downloading', percentage: '25.5', password: 'must-not-project' }] } });
    assert.strictEqual(queue.total, 12);
    assert.strictEqual(queue.truncated, true);
    assert.strictEqual(queue.items[0].progress, 25.5);
    assert.strictEqual(queue.kibPerSecond, 1024.5);
    assert.ok(!JSON.stringify(queue).includes('must-not-project'));
    assert.strictEqual(providers.sabHistory({ history: { noofslots: 1, slots: [{ status: 'Failed',
      fail_message: 'Repair failed', completed: 1794400000 }] } }).failedSample, 1);
    assert.strictEqual(providers.wanted({ total: null, data: [] }, 'movies'), null);
    assert.strictEqual(providers.wanted({ total: 0, data: [] }, 'movies').total, 0);
    assert.strictEqual(providers.databases([{ id: 1, name: 'DB', enabled: null }]), null);
    const database = providers.databases([{ id: 1, name: 'DB', enabled: 1, last_synced_at: null,
      personal_access_token: 'must-not-project' }]);
    assert.strictEqual(database.items[0].lastSyncedAt, null);
    assert.ok(!JSON.stringify(database).includes('must-not-project'));
    assert.strictEqual(providers.indexers([{ id: 1, name: 'I', enable: true }], null).items[0].failureEvidenceKnown, false);
  });

  await check('provider evidence is bounded GET-only and errors redact credential-bearing SAB URLs', async () => {
    const previous = global.fetch;
    const calls = [];
    global.fetch = async (url, options) => {
      calls.push({ url, options });
      if (new URL(url).hostname === 'sabnzbd.test') {
        assert.strictEqual(new URL(url).searchParams.get('apikey'), 'private-fixture');
        return Response.json({ error: `API Key Incorrect: ${url}` });
      }
      if (url.includes('/movies/wanted')) return Response.json({ total: 0, data: [] });
      if (url.includes('/episodes/wanted')) return Response.json({ total: null, data: [] });
      if (url.includes('/api/system/status')) return Response.json({ data: { bazarr_version: 'fixture' } });
      throw new Error('Failure includes private-fixture');
    };
    try {
      const integrations = Object.fromEntries(providers.IDS.flatMap(id => [
        [`${id}Url`, `https://${id}.test`], [`${id}ApiKey`, 'private-fixture'],
      ]));
      const result = await providers.inspectMediaProviders(integrations, {});
      assert.strictEqual(result.sabnzbd.state, 'unavailable');
      assert.strictEqual(result.sabnzbd.queue, null);
      assert.strictEqual(result.bazarr.state, 'degraded');
      assert.strictEqual(result.bazarr.movies.total, 0);
      assert.strictEqual(result.bazarr.episodes, null);
      assert.ok(!JSON.stringify(result).includes('private-fixture'));
      assert.ok(!JSON.stringify(result).includes('apikey='));
      assert.ok(calls.every(call => call.options.method === 'GET'
        && call.options.redirect === (new URL(call.url).pathname === '/' ? 'manual' : 'error')));
      assert.ok(calls.filter(call => new URL(call.url).hostname !== 'sabnzbd.test'
        && new URL(call.url).pathname !== '/')
        .every(call => call.options.headers['X-Api-Key'] === 'private-fixture'));
      for (const mode of ['html', 'large']) {
        global.fetch = async () => new Response(mode === 'html' ? '<html>Sign in</html>' : 'x'.repeat(1024 * 1024 + 1));
        const invalid = await providers.inspectProvider(curator.resolveServiceConfig('sabnzbd', integrations, {}));
        assert.strictEqual(invalid.state, 'unavailable');
        assert.ok(invalid.gaps.length);
      }
    } finally { global.fetch = previous; }
  });

  await check('Profilarr root reachability is unauthenticated and only transport failures are down', async () => {
    const previous = global.fetch;
    const config = curator.resolveServiceConfig('profilarr',
      { profilarrUrl: 'https://profilarr.test', profilarrApiKey: 'fixture-secret' }, {});
    try {
      for (const [status, expected] of [[200, 'available'], [401, 'available'], [403, 'available'], [503, 'degraded']]) {
        const calls = [];
        global.fetch = async (url, options) => {
          calls.push({ url, options });
          const pathname = new URL(url).pathname;
          if (pathname === '/') return new Response(null, { status });
          if (pathname === '/api/v1/health') return Response.json({ status: 'healthy', timestamp: '2026-12-10T00:00:00Z' });
          return Response.json([]);
        };
        const result = await providers.inspectProvider(config, { timeoutMs: 100 });
        const root = calls.find(call => new URL(call.url).pathname === '/');
        assert.ok(root);
        assert.strictEqual(root.options.method, 'GET');
        assert.strictEqual(root.options.headers['X-Api-Key'], undefined);
        assert.strictEqual(root.options.redirect, 'manual');
        assert.strictEqual(result.rootStatus, status);
        assert.strictEqual(result.state, expected);
      }

      for (const failedPaths of [
        ['/api/v1/health'],
        ['/api/v1/health', '/api/v1/databases', '/api/v1/arr'],
      ]) {
        global.fetch = async url => {
          const pathname = new URL(url).pathname;
          if (pathname === '/') return new Response(null, { status: 403 });
          if (failedPaths.includes(pathname)) return new Response(null, { status: 401 });
          if (pathname === '/api/v1/health') return Response.json({ status: 'healthy', timestamp: '2026-12-10T00:00:00Z' });
          return Response.json([]);
        };
        const result = await providers.inspectProvider(config, { timeoutMs: 100 });
        assert.strictEqual(result.rootStatus, 403);
        assert.strictEqual(result.state, 'degraded');
        assert.strictEqual(result.gaps.length, failedPaths.length);
      }

      for (const failureMode of ['connection', 'timeout']) {
        global.fetch = async (url, options) => {
          if (new URL(url).pathname !== '/') throw new TypeError('Fixture API data is unavailable');
          if (failureMode === 'connection') throw new TypeError('fetch failed');
          return new Promise((resolve, reject) => {
            const abort = () => reject(options.signal.reason);
            if (options.signal.aborted) abort();
            else options.signal.addEventListener('abort', abort, { once: true });
          });
        };
        const result = await providers.inspectProvider(config, { timeoutMs: 1 });
        assert.strictEqual(result.rootStatus, null);
        assert.strictEqual(result.state, 'unavailable');
      }
    } finally { global.fetch = previous; }
  });

  await check('provider actions reject arbitrary methods, bulk scopes and missing confirmation before fetching', async () => {
    const previous = global.fetch;
    let calls = 0;
    global.fetch = async () => { calls++; throw Error('Must not execute'); };
    try {
      for (const input of [
        {}, { service: 'sabnzbd', operation: 'delete', id: 'SABnzbd_nzo_fixture', confirm: true },
        { service: 'bazarr', operation: 'search-movie-subtitles', id: 0, confirm: true },
        { service: 'profilarr', operation: 'sync-database', id: 1, confirm: false },
        { service: 'profilarr', operation: 'sync-database', id: 1, confirm: true, url: 'https://arbitrary.test' },
        { service: 'prowlarr', operation: 'test-indexer', id: [1, 2], confirm: true },
        { service: 'constructor', operation: 'test-indexer', id: 1, confirm: true },
        { service: '__proto__', operation: 'test-indexer', id: 1, confirm: true },
        { service: ['sabnzbd'], operation: 'pause-download', id: 1, confirm: true },
        { service: {}, operation: 'test-indexer', id: 1, confirm: true },
      ]) await assert.rejects(() => providers.executeAction(input, {}, {}), /supported media action/);
      assert.strictEqual(calls, 0);
    } finally { global.fetch = previous; }
  });

  await check('fixed provider actions target one validated object and distinguish queued, acknowledged and observed', async () => {
    const previous = global.fetch;
    const integrations = Object.fromEntries(providers.IDS.flatMap(id => [
      [`${id}Url`, `https://${id}.test`], [`${id}ApiKey`, 'private-fixture'],
    ]));
    const calls = [];
    let paused = false;
    let confirmPause = true;
    global.fetch = async (url, options) => {
      calls.push({ url, options });
      const u = new URL(url);
      if (u.hostname === 'sabnzbd.test') {
        if (options.method === 'POST') {
          const form = new URLSearchParams(options.body);
          assert.strictEqual(form.get('mode'), 'queue');
          assert.strictEqual(form.get('value'), 'SABnzbd_nzo_fixture');
          assert.strictEqual(form.get('name'), 'pause');
          if (confirmPause) paused = true;
          return Response.json({ status: true });
        }
        return Response.json({ queue: { noofslots_total: 1, paused: false, status: 'Downloading',
          slots: [{ nzo_id: 'SABnzbd_nzo_fixture', filename: 'One', status: paused ? 'Paused' : 'Downloading' }] } });
      }
      if (u.hostname === 'bazarr.test') {
        if (options.method === 'GET') return Response.json({ data: [{ radarrId: 7, missing_subtitles: [{ code2: 'en' }] }] });
        assert.strictEqual(u.searchParams.get('radarrid'), '7');
        assert.strictEqual(u.searchParams.get('action'), 'search-missing');
        assert.strictEqual(options.body, undefined);
        return new Response(null, { status: 204 });
      }
      if (u.hostname === 'profilarr.test') {
        if (options.method === 'GET') return Response.json([{ id: 7, name: 'DB', enabled: 1 }]);
        assert.strictEqual(u.pathname, '/api/v1/databases/7/sync');
        return Response.json({ jobId: 42 }, { status: 202 });
      }
      if (options.method === 'GET') return Response.json({ id: 7, name: 'Indexer', enable: true, fields: [{ value: 'server-only-key' }] });
      assert.strictEqual(u.pathname, '/api/v1/indexer/test');
      assert.strictEqual(JSON.parse(options.body).id, 7);
      return Response.json('{}');
    };
    try {
      for (const [service, operation, result] of [
        ['sabnzbd', 'pause-download', 'observed'], ['bazarr', 'search-movie-subtitles', 'acknowledged'],
        ['profilarr', 'sync-database', 'queued'], ['prowlarr', 'test-indexer', 'tested'],
      ]) {
        const receipt = await providers.executeAction({ service, operation, id: service === 'sabnzbd' ? 'SABnzbd_nzo_fixture' : 7,
          confirm: true }, integrations, {});
        assert.strictEqual(receipt.result, result);
        assert.ok(!JSON.stringify(receipt).includes('server-only-key'));
      }
      paused = false; confirmPause = false;
      await assert.rejects(() => providers.executeAction({ service: 'sabnzbd', operation: 'pause-download',
        id: 'SABnzbd_nzo_fixture', confirm: true }, integrations, {}), /not confirmed/);
      assert.strictEqual(calls.filter(call => call.options.method === 'POST' && call.url.includes('sabnzbd.test')).length, 2);
    } finally { global.fetch = previous; }
  });

  await check('Admin retains edited media keys for failed-save retries and hydrates successful masked saves', () => {
    const source = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'admin.js'), 'utf8');
    const functions = ['collectAdditionalCuratorFields', 'applyAdditionalCuratorFields'].map(name =>
      source.match(new RegExp(`  function ${name}\\(data\\) \\{[\\s\\S]*?\\n  \\}`))[0]).join('\n');
    const nodes = {};
    nodes['int-media-subtitle-language'] = { value: ' NL ' };
    nodes['int-media-worker-url'] = { value: 'http://worker.test' };
    nodes['int-media-worker-token'] = { value: 'a'.repeat(64) };
    nodes['int-media-keep-languages'] = { value: 'en, nl' };
    nodes['int-media-device-profiles'] = { value: '[]' };
    nodes['int-media-index-options'] = { value: '{"extensions":["mkv"],"ignoreDirectories":[]}' };
    nodes['int-media-daily-limit'] = { value: '20' };
    nodes['int-media-runtime-hours'] = { value: '0' };
    nodes['int-media-stall-minutes'] = { value: '60' };
    nodes['int-media-input-read-rate'] = { value: '4' };
    nodes['int-media-concurrency'] = { value: '1' };
    nodes['int-media-time-zone'] = { value: 'Europe/Amsterdam' };
    nodes['int-media-automatic'] = { checked: false };
    for (const prefix of ['weekday', 'weekend']) for (const field of ['start', 'end']) {
      nodes[`int-media-${prefix}-${field}`] = { value: field === 'start' ? '01:00' : '07:00' };
    }
    for (const id of providers.IDS) {
      nodes[`int-${id}-url`] = { value: `https://${id}.test` };
      nodes[`int-${id}-key`] = { value: 'edited-fixture-key', placeholder: '(not set)' };
    }
    const api = new Function('document', 'window', functions
      + '\nreturn {collectAdditionalCuratorFields,applyAdditionalCuratorFields};')({
      getElementById: id => nodes[id],
    }, { SNFXTime: siteTime });
    const first = {}; api.collectAdditionalCuratorFields(first);
    assert.strictEqual(first.mediaSubtitleLanguage, 'nl');
    assert.deepStrictEqual(first.mediaBatchPolicy, { dailyLimit: 20, maxRuntimeHours: 0, stallMinutes: 60, inputReadRate: 4,
      concurrency: 1, timeZone: 'Europe/Amsterdam',
      automatic: false, weekdays: { start: '01:00', end: '07:00' }, weekend: { start: '01:00', end: '07:00' } });
    for (const [value, expected] of [['', null], ['0', 0]]) {
      nodes['int-media-daily-limit'].value = value;
      const collected = {}; api.collectAdditionalCuratorFields(collected);
      assert.strictEqual(collected.mediaBatchPolicy.dailyLimit, expected);
    }
    nodes['int-media-daily-limit'].value = '20';
    const retry = {}; api.collectAdditionalCuratorFields(retry);
    assert.deepStrictEqual(retry, first);
    assert.strictEqual(nodes['int-sabnzbd-key'].value, 'edited-fixture-key');
    nodes['int-media-index-options'].value = '{invalid';
    assert.throws(() => api.collectAdditionalCuratorFields({}), { code: 'MEDIA_ADMIN_JSON' });
    assert.strictEqual(nodes['int-media-index-options'].value, '{invalid', 'Invalid edits remain available for correction');
    assert.strictEqual(nodes['int-sabnzbd-key'].value, 'edited-fixture-key');
    const saveStart = source.indexOf('// Save integrations');
    const saveEnd = source.indexOf("\n  document.getElementById('refresh-models-btn').addEventListener", saveStart);
    assert.ok(saveStart >= 0 && saveEnd > saveStart, 'The retained refresh control must bound the integration save handler');
    const saveHandler = source.slice(saveStart, saveEnd);
    assert(saveHandler.indexOf('try {') < saveHandler.indexOf('collectAdditionalCuratorFields(data)'),
      'Field parsing must execute inside the save error boundary');
    assert.match(saveHandler, /e\.code === 'MEDIA_ADMIN_JSON' \? e\.message/);
    const refreshed = curator.maskSecrets(first);
    api.applyAdditionalCuratorFields(refreshed);
    assert.strictEqual(nodes['int-media-input-read-rate'].value, 4);
    api.applyAdditionalCuratorFields({ ...refreshed, mediaBatchPolicy: { ...first.mediaBatchPolicy, inputReadRate: undefined } });
    assert.strictEqual(nodes['int-media-input-read-rate'].value, 2, 'Older saved policies hydrate the generic pacing default');
    for (const id of providers.IDS) {
      assert.strictEqual(nodes[`int-${id}-key`].value, '');
      assert.strictEqual(nodes[`int-${id}-key`].placeholder, refreshed[`${id}ApiKey`]);
      assert.strictEqual(nodes[`int-${id}-url`].value, refreshed[`${id}Url`]);
    }
    const confirmedStart = source.indexOf("const res = await fetch('/api/admin/integrations', {", saveStart);
    assert.ok(confirmedStart > saveStart && confirmedStart < saveEnd);
    const confirmedBranch = source.slice(confirmedStart, saveEnd);
    assert.ok(confirmedBranch.indexOf('if (res.ok)') < confirmedBranch.indexOf('applyAdditionalCuratorFields(refreshed)'));
  });

  await check('HTTP media control boundary enforces authentication, CSRF, fixed inputs and provider single-flight', async () => {
    const express = require('express');
    const app = express();
    app.use(express.json());
    const serverSource = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    const start = serverSource.indexOf('const curatorMediaActionsPending = new Set();');
    const end = serverSource.indexOf("app.get('/api/curator/overview'", start);
    assert.ok(start >= 0 && end > start);
    let runs = 0;
    let release;
    const waiting = new Promise(resolve => { release = resolve; });
    const load = new Function('app', 'require', 'requireAuth', 'verifyCsrf', 'frostIngestLimiter',
      'normalizeSettingsStore', 'readJSON', 'defaultIntegrations', 'dal', 'logger', serverSource.slice(start, end));
    load(app, () => ({ ...providers, executeAction: async input => {
      runs++; await waiting; return { ...input, result: 'queued' };
    } }), (req, res, next) => {
      if (req.headers['x-fixture-user'] !== 'operator') return res.sendStatus(401);
      req.session = { username: 'operator' }; next();
    }, (req, res, next) => req.headers['x-csrf-token'] === 'fixture' ? next() : res.sendStatus(403),
    (_req, _res, next) => next(), () => ({ settings: {} }), () => ({}), () => ({}),
    { audit: { log() {} } }, { warn() {} });
    const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
    const url = `http://127.0.0.1:${server.address().port}/api/curator/media/action`;
    const input = { service: 'profilarr', operation: 'sync-database', id: 1, confirm: true };
    const post = headers => fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify(input) });
    const headers = { 'x-fixture-user': 'operator', 'x-csrf-token': 'fixture' };
    try {
      assert.strictEqual((await post({})).status, 401);
      assert.strictEqual((await post({ 'x-fixture-user': 'operator' })).status, 403);
      assert.strictEqual(runs, 0);
      const first = post(headers);
      for (let attempt = 0; runs === 0 && attempt < 100; attempt++) await new Promise(resolve => setTimeout(resolve, 5));
      assert.strictEqual(runs, 1);
      assert.strictEqual((await post(headers)).status, 409);
      assert.strictEqual((await post(headers)).status, 409);
      assert.strictEqual(runs, 1);
      release();
      assert.strictEqual((await first).status, 200);
      const bad = await fetch(url, { method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...input, pathname: '/api/v1/arbitrary' }) });
      assert.strictEqual(bad.status, 400);
      assert.strictEqual(runs, 1);
    } finally { release(); await new Promise(resolve => server.close(resolve)); }
  });

  await check('Seerr and arr calls use header credentials and read-only GET routes', async () => {
    const calls = [];
    const originalFetch = global.fetch;
    global.fetch = async (url, options) => {
      calls.push({ url, options });
      if (url.endsWith('/api/v1/status')) return response({ version: '2.0.0' });
      if (url.includes('/api/v1/request?')) return response({ results: [] });
      if (url.endsWith('/api/v3/system/status')) return response({ version: '5.0.0' });
      if (url.endsWith('/api/v3/queue/status')) return response({ totalCount: 0 });
      if (url.endsWith('/api/v3/health')) return response([]);
      if (url.endsWith('/api/v3/importlist')) return response([]);
      if (url.endsWith('/api/v3/movie')) return response([]);
      if (url.endsWith('/api/v3/series')) return response([]);
      throw new Error(`Unexpected URL ${url}`);
    };
    try {
      const result = await curator.inspectMediaServices({
        seerrUrl: 'https://seerr.test', seerrApiKey: 'seerr-key',
        radarrUrl: 'https://radarr.test', radarrApiKey: 'radarr-key',
        sonarrUrl: 'https://sonarr.test', sonarrApiKey: 'sonarr-key',
      }, {});
      assert.strictEqual(result.seerr.requestCount, 0);
      assert.strictEqual(result.seerr.state, 'available');
      assert.ok(calls.some((call) =>
        call.url === 'https://seerr.test/api/v1/request?take=8&skip=0&sort=modified'));
      assert.strictEqual(result.radarr.queue, 0);
      assert.strictEqual(result.sonarr.queue, 0);
      assert.ok(calls.length >= 10);
      assert.ok(calls.every((call) => call.options.method === 'GET'));
      assert.ok(calls.every((call) => call.options.headers['X-Api-Key']));
      assert.ok(calls.every((call) => !call.url.includes('apiKey=') && !call.url.includes('apikey=')));
    } finally {
      global.fetch = originalFetch;
    }
  });

  await check('Seerr requests use its accepted modified sort and retain real request data', async () => {
    const originalFetch = global.fetch;
    global.fetch = async (url) => {
      if (url.endsWith('/api/v1/status')) return response({ version: '3.4.1' });
      assert.strictEqual(new URL(url).searchParams.get('sort'), 'modified');
      return response({ results: [{ id: 12, type: 'movie', status: 2,
        media: { title: 'Synthetic movie', status: 3 }, requestedBy: { displayName: 'Fixture user' },
      }] });
    };
    try {
      const result = await curator.inspectSeerr({
        id: 'seerr', label: 'Seerr', url: 'https://seerr.test',
        apiKey: 'test-key', configured: true, missing: [],
      });
      assert.strictEqual(result.state, 'available');
      assert.strictEqual(result.requestCount, 1);
      assert.strictEqual(result.requests[0].title, 'Synthetic movie');
      assert.deepStrictEqual(result.detail, { status: null, requests: null });
    } finally {
      global.fetch = originalFetch;
    }
  });

  await check('Seerr malformed successful request responses remain explicitly degraded', async () => {
    const originalFetch = global.fetch;
    try {
      for (const data of [{}, null, { results: null }, { results: {} }, { results: [null] }]) {
        global.fetch = async (url) => response(url.endsWith('/api/v1/status') ? { version: '3.4.1' } : data);
        const result = await curator.inspectSeerr({
          id: 'seerr', label: 'Seerr', url: 'https://seerr.test',
          apiKey: 'test-key', configured: true, missing: [],
        });
        assert.strictEqual(result.state, 'degraded');
        assert.strictEqual(result.requests, null);
        assert.strictEqual(result.requestCount, null);
        assert.strictEqual(result.detail.requests.reason, 'invalid_response');
      }
      global.fetch = async (url) => url.endsWith('/api/v1/status')
        ? response({ version: '3.4.1' }) : { ok: false, status: 403 };
      const denied = await curator.inspectSeerr({
        id: 'seerr', label: 'Seerr', url: 'https://seerr.test',
        apiKey: 'test-key', configured: true, missing: [],
      });
      assert.strictEqual(denied.state, 'degraded');
      assert.strictEqual(denied.requestCount, null);
      assert.strictEqual(denied.detail.requests.status, 403);
    } finally {
      global.fetch = originalFetch;
    }
  });

  await check('unreachable configured services expose null metrics, not success-shaped zeroes', async () => {
    const originalFetch = global.fetch;
    global.fetch = async () => { throw new Error('connection refused'); };
    try {
      const result = await curator.inspectArr({
        id: 'radarr', label: 'Radarr', url: 'https://radarr.test',
        apiKey: 'secret', configured: true, missing: [],
      }, 'radarr');
      assert.strictEqual(result.state, 'unavailable');
      assert.strictEqual(result.queue, undefined);
      assert.strictEqual(result.inventory, undefined);
      assert.strictEqual(result.checkedAt, null);
    } finally {
      global.fetch = originalFetch;
    }
  });

  await check('inventory summaries preserve a measured zero and an unknown count as different states', () => {
    assert.deepStrictEqual(curator.summarizeRadarrInventory([]), { total: 0, monitored: 0, missing: 0 });
    assert.deepStrictEqual(curator.summarizeSonarrInventory([]), {
      total: 0, monitored: 0, missingEpisodes: 0,
    });
    assert.strictEqual(curator.summarizeSonarrInventory([{ monitored: true }]).missingEpisodes, null);
  });

  await check('arr import lists stay read-only and retain measured enabled states', () => {
    assert.deepStrictEqual(curator.summarizeImportLists([
      { id: 7, name: 'Kometa people', implementationName: 'TMDb Person', enable: true },
      { id: 8, name: 'Paused list', implementation: 'TMDb List', enabled: false },
    ]), {
      count: 2,
      items: [
        {
          id: 7, name: 'Kometa people', implementation: 'TMDb Person',
          enabled: true, automaticAdd: null, searchOnAdd: null,
        },
        {
          id: 8, name: 'Paused list', implementation: 'TMDb List',
          enabled: false, automaticAdd: null, searchOnAdd: null,
        },
      ],
      truncated: false,
    });
  });

  await check('workit inventory validates syntax without exposing definition contents', async () => {
    const directory = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'snfx-workit-'));
    try {
      await fs.promises.writeFile(path.join(directory, 'valid.yml'), 'collections:\n  Space:\n    sort_title: _!_100\n');
      await fs.promises.writeFile(path.join(directory, 'broken.yml'), 'collections:\n  - unclosed: [\n');
      await fs.promises.writeFile(path.join(directory, 'notes.txt'), 'not a definition');
      const result = await definitions.inspectDefinitions(directory);
      assert.strictEqual(result.available, true);
      assert.strictEqual(result.count, 2);
      assert.strictEqual(result.checked, 2);
      assert.strictEqual(result.valid, 1);
      assert.strictEqual(result.invalid, 1);
      assert.deepStrictEqual(
        result.files.find((file) => file.name === 'valid.yml').keys,
        ['collections']
      );
      assert.ok(result.files.every((file) => !Object.hasOwn(file, 'content')));
    } finally {
      await fs.promises.rm(directory, { recursive: true, force: true });
    }
  });

  await check('missing workit storage is reported unavailable rather than as zero definitions', async () => {
    const result = await definitions.inspectDefinitions(path.join(os.tmpdir(), 'snfx-workit-does-not-exist'));
    assert.strictEqual(result.available, false);
    assert.strictEqual(result.count, null);
    assert.strictEqual(result.valid, null);
    assert.strictEqual(result.invalid, null);
  });

  await check('Kometa config summary exposes library wiring without credentials', async () => {
    const directory = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'snfx-kometa-config-'));
    const file = path.join(directory, 'config.yml');
    try {
      await fs.promises.writeFile(file, [
        'libraries:',
        '  Movies:',
        '    collection_files:',
        '      - file: config/workit/MovieDefaultCollection-People.yml',
        '      - url: https://curator-user:curator-password@example.test/collections.yml?token=query-secret#fragment',
        '      - https://string-user:string-password@example.test/shared.yml?apikey=string-secret',
        '    overlay_files:',
        '      - default: resolution',
        '    operations:',
        '      mass_genre_update: tmdb',
        'plex:',
        '  url: http://plex.test:32400',
        '  token: secret-token',
        'tmdb:',
        '  apikey: secret-key',
        '',
      ].join('\n'));
      const result = await kometaConfig.inspectConfig(file);
      assert.strictEqual(result.available, true);
      assert.strictEqual(result.valid, true);
      assert.strictEqual(result.libraryCount, 1);
      assert.deepStrictEqual(result.libraries[0].operations, ['mass_genre_update']);
      assert.strictEqual(result.integrations.plex, true);
      assert.strictEqual(result.integrations.tmdb, true);
      assert.deepStrictEqual(result.libraries[0].collectionFiles, [
        'file: config/workit/MovieDefaultCollection-People.yml',
        'url: https://example.test/collections.yml',
        'https://example.test/shared.yml',
      ]);
      const serialized = JSON.stringify(result);
      for (const secret of [
        'secret-token', 'secret-key', 'curator-user', 'curator-password',
        'query-secret', 'fragment', 'string-user', 'string-password', 'string-secret',
      ]) {
        assert.ok(!serialized.includes(secret), `${secret} must not reach the browser summary`);
      }
    } finally {
      await fs.promises.rm(directory, { recursive: true, force: true });
    }
  });

  await check('Plex person metrics distinguish movie and TV counts and preserve partial failures', async () => {
    const originalFetch = global.fetch;
    const calls = [];
    global.fetch = async (url) => {
      calls.push(url);
      const parsed = new URL(url);
      if (parsed.pathname === '/library/sections') {
        return response({ MediaContainer: { Directory: [
          { key: '1', title: 'Movies', type: 'movie' },
          { key: '4', title: 'TV Shows', type: 'show' },
        ] } });
      }
      const name = parsed.searchParams.get('actor') || parsed.searchParams.get('director');
      if (parsed.pathname.includes('/sections/1/all')) {
        return response({ MediaContainer: { totalSize: name === 'Al Pacino' ? 8 : 2 } });
      }
      if (parsed.pathname.includes('/sections/4/all') && name === 'Al Pacino') {
        return response({ MediaContainer: { totalSize: 1 } });
      }
      if (parsed.pathname.includes('/sections/4/all')) return response({}, 500);
      throw new Error(`Unexpected Plex URL ${url}`);
    };
    try {
      const result = await plex.plexPeopleMetrics({
        actors: ['Al Pacino'],
        directors: ['Christopher Nolan'],
      }, { PLEX_URL: 'https://plex.test', PLEX_TOKEN: 'token' }, { force: true });
      assert.deepStrictEqual(result.actors['Al Pacino'], {
        movies: { count: 8, complete: true, unreadable: [] },
        tv: { count: 1, complete: true, unreadable: [], unit: 'series' },
        complete: true,
      });
      assert.strictEqual(result.directors['Christopher Nolan'].movies.count, 2);
      assert.strictEqual(result.directors['Christopher Nolan'].tv.count, null);
      assert.strictEqual(result.directors['Christopher Nolan'].tv.unit, 'episodes');
      assert.strictEqual(result.directors['Christopher Nolan'].complete, false);
      assert.strictEqual(result.state, 'degraded');
      assert.ok(calls.some((url) => url.includes('type=2&actor=Al%20Pacino')));
      assert.ok(calls.some((url) => url.includes('type=4&director=Christopher%20Nolan')));
    } finally {
      global.fetch = originalFetch;
    }
  });

  await check('the browser boundary exposes only validated Radarr mutations and keeps Sonarr read-only', () => {
    const app = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'app.js'), 'utf8');
    const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    assert.match(app, /kometaFetch\('\/api\/curator\/overview\?pulse=1'/);
    assert.match(app, /kometaFetch\('\/api\/kometa\/people-metrics'/);
    assert.match(app, /^  async function kometaLoadPeopleMetrics\(force\)/m);
    assert.match(app, /await Promise\.all\(\[kometaLoadPeople\(\), kometaLoadOverview\(\)\]\);[\s\S]{0,120}kometaLoadPeopleMetrics\(false\)/);
    assert.match(app, /kometaState\.peopleMetrics = null;[\s\S]{0,500}kometaLoadPeopleMetrics\(true\)/);
    assert.match(app, /kometaFetch\('\/api\/kometa\/plex\/collection-index'/);
    assert.match(app, /data-kmt-tab="configuration"/);
    assert.doesNotMatch(app, /\/api\/v3\/(movie|series|command)/);
    assert.doesNotMatch(app, /\/api\/v3\/importlist/);
    assert.match(server, /app\.get\('\/api\/curator\/overview', requireAuth/);
    assert.match(server, /app\.get\('\/api\/kometa\/definitions', requireAuth/);
    assert.match(server, /app\.get\('\/api\/kometa\/people-metrics', requireAuth/);
    assert.match(server, /app\.get\('\/api\/kometa\/config-summary', requireAuth/);
    assert.match(server, /app\.get\('\/api\/kometa\/plex\/collection-index', requireAuth/);
    assert.match(server, /plex\.plexTvLibraries\(\)/);
    assert.match(server, /Promise\.allSettled\(\[plex\.plexMovieLibraries\(\), plex\.plexTvLibraries\(\)\]\)/);
    assert.match(server, /tvLibraries:\s*tv\s*\?\s*tv\.libraries\.length\s*:\s*null/);
    assert.match(server, /app\.post\('\/api\/curator\/radarr\/import-lists', requireAuth, verifyCsrf/);
    assert.match(server, /app\.post\('\/api\/curator\/radarr\/sync', requireAuth, verifyCsrf/);
    assert.doesNotMatch(server, /app\.(post|put|delete)\('\/api\/curator\/sonarr/);
    assert.match(server, /app\.put\('\/api\/kometa\/definitions\/editor\/:id', requireAuth, verifyCsrf/);
    assert.doesNotMatch(server, /app\.(post|put|delete)\('\/api\/kometa\/people-metrics/);
    assert.doesNotMatch(server, /app\.(post|put|delete)\('\/api\/kometa\/plex\/collection-index/);
  });

  await check('compose permits atomic workit renames while the checked-in manifest gates writes', () => {
    const compose = fs.readFileSync(path.join(__dirname, '..', 'docker-compose.legacy.yml'), 'utf8');
    assert.match(compose, /\$\{KOMETA_WORKIT_DIR:[^}]+\}:\/app\/kometa\/workit:rw/);
    assert.match(compose, /\$\{KOMETA_CONFIG_FILE:[^}]+\}:\/app\/kometa\/config\.yml:ro/);
    assert.doesNotMatch(compose, /\/app\/kometa\/workit\/[^:\n]+:rw/);
    assert.match(compose, /KOMETA_WORKIT_DIR=\/app\/kometa\/workit/);
    assert.match(compose, /KOMETA_CONFIG_FILE=\/app\/kometa\/config\.yml/);
    const manifest = JSON.parse(fs.readFileSync(
      path.join(__dirname, '..', 'config', 'kometa-manager-manifest.json'), 'utf8'
    ));
    assert.equal(Object.keys(manifest.definitions).length, 9);
  });

  await check('Curator mobile controls and one-column operational layouts are explicit', () => {
    const css = fs.readFileSync(path.join(__dirname, '..', 'public', 'css', 'style.css'), 'utf8');
    assert.match(css, /@media \(max-width: 768px\)[^]*?\.kmt-tab\s*(?:,\s*\.social-view-link\s*)?\{[^}]*min-height:\s*44px/);
    assert.match(css, /@media \(max-width: 768px\)[^]*?\.kmt-btn\s*\{[^}]*min-height:\s*44px/);
    assert.match(css, /@media \(max-width: 768px\)[^]*?\.kmt-ops-grid\s*\{[^}]*grid-template-columns:\s*1fr/);
    assert.match(css, /@media \(max-width: 768px\)[^]*?\.kmt-collection-head\s*\{[^}]*flex-direction:\s*column/);
  });

  console.log(`\npassed ${pass}   failed 0\n`);
}

function response(data, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => data,
  };
}

main().catch((error) => {
  console.error(`  ✗ ${error.message}`);
  process.exit(1);
});
