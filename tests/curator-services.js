'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const curator = require('../lib/curatorServices');
const definitions = require('../lib/kometaDefinitions');
const packageJson = require('../package.json');
const kometaConfig = require('../lib/kometaConfig');
const plex = require('../lib/plex');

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
    assert.match(app, /kometaFetch\('\/api\/curator\/overview'/);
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
    assert.match(css, /@media \(max-width: 768px\)[^]*?\.kmt-tab\s*\{[^}]*min-height:\s*44px/);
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
