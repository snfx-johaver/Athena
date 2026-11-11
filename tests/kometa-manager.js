'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');
const editor = require('../lib/kometaDefinitionsEditor');
const jobs = require('../lib/kometaJobs');
const manager = require('../lib/curatorManager');

let passed = 0;
async function check(name, fn) {
  await fn();
  passed++;
  console.log(`  ✓ ${name}`);
}

function jsonResponse(data, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => data === null ? '' : JSON.stringify(data),
  };
}

function extractNamedFunction(source, name) {
  const marker = `function ${name}(`;
  const functionStart = source.indexOf(marker);
  assert.notStrictEqual(functionStart, -1, `${name} declaration is missing`);
  const start = source.slice(functionStart - 6, functionStart) === 'async '
    ? functionStart - 6
    : functionStart;
  const open = source.indexOf('{', functionStart + marker.length);
  assert.notStrictEqual(open, -1, `${name} body is missing`);
  for (let end = open + 1; end < source.length; end++) {
    if (source[end] !== '}') continue;
    const candidate = source.slice(start, end + 1);
    try {
      new vm.Script(`(${candidate})`);
      return { name, start, end: end + 1, source: candidate };
    } catch {
      // Keep looking until the complete declaration parses.
    }
  }
  assert.fail(`${name} declaration is incomplete`);
}

async function main() {
  console.log('\nkometa manager parity\n' + '─'.repeat(52));

  await check('definition manifest exposes exactly the approved nine files', async () => {
    const manifest = require('../config/kometa-manager-manifest.json');
    assert.deepStrictEqual(
      Object.values(manifest.definitions).map((entry) => entry.path).sort(),
      [
        'MovieCustom-Separators.yml',
        'MovieCustomOverlays-AudioNL.yml',
        'MovieCustomOverlays-Resolution.yml',
        'MovieCustomOverlays-Subtitle.yml',
        'MovieDefaultCollection-AudioNL.yml',
        'MovieDefaultCollection-People.yml',
        'templates/languages.yml',
        'templates/playlist.yml',
        'templates/templates.yml',
      ].sort()
    );
    const dockerfile = await fs.promises.readFile(path.join(__dirname, '..', 'Dockerfile'), 'utf8');
    assert.match(dockerfile, /^COPY config\/ \.\/config\/$/m,
      'production image must include the manager manifest loaded at startup');
  });

  await check('YAML preview validates roots, emits a unified diff, and save enforces SHA with history', async () => {
    const root = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'snfx-yaml-'));
    const history = path.join(root, 'history');
    try {
      await fs.promises.writeFile(
        path.join(root, 'MovieCustom-Separators.yml'),
        '# keep this comment\ncollections:\n  One:\n    sort_title: 1\n'
      );
      const current = await editor.read(root, 'movie-separators');
      const proposed = '# keep this comment\ncollections:\n  One:\n    sort_title: 2\n';
      const preview = await editor.preview(root, 'movie-separators', proposed);
      assert.strictEqual(preview.valid, true);
      assert.strictEqual(preview.changed, true);
      assert.match(preview.diff, /^--- movie-separators:current/m);
      await assert.rejects(
        () => editor.preview(root, 'movie-separators', 'settings:\n  foo: bar\n'),
        /at least one of/
      );
      await assert.rejects(
        () => editor.save(root, history, 'movie-separators', proposed, '0'.repeat(64)),
        /changed on disk/
      );
      const saved = await editor.save(root, history, 'movie-separators', proposed, current.sha256);
      assert.strictEqual(await fs.promises.readFile(
        path.join(root, 'MovieCustom-Separators.yml'), 'utf8'
      ), proposed);
      assert.match(await fs.promises.readFile(saved.snapshot, 'utf8'), /keep this comment/);
      const concurrent = await Promise.allSettled([
        editor.save(
          root,
          history,
          'movie-separators',
          '# keep this comment\ncollections:\n  One:\n    sort_title: 3\n',
          saved.sha256
        ),
        editor.save(
          root,
          history,
          'movie-separators',
          '# keep this comment\ncollections:\n  One:\n    sort_title: 4\n',
          saved.sha256
        ),
      ]);
      assert.strictEqual(concurrent.filter((result) => result.status === 'fulfilled').length, 1);
      assert.strictEqual(concurrent.filter((result) => result.status === 'rejected').length, 1);
      assert.match(concurrent.find((result) => result.status === 'rejected').reason.message, /changed on disk/);
    } finally {
      await fs.promises.rm(root, { recursive: true, force: true });
    }
  });

  await check('definition resolution rejects traversal, unknown IDs, and symlinks', async () => {
    const root = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'snfx-yaml-'));
    try {
      await assert.rejects(() => editor.resolveDefinition(root, '../config'), /Unknown/);
      await fs.promises.symlink(
        path.join(root, 'target.yml'),
        path.join(root, 'MovieCustom-Separators.yml')
      );
      await assert.rejects(
        () => editor.resolveDefinition(root, 'movie-separators'),
        /regular file|symlink/
      );
    } finally {
      await fs.promises.rm(root, { recursive: true, force: true });
    }
  });

  await check('TMDb search is bounded and never returns the server-side key', async () => {
    const original = global.fetch;
    global.fetch = async (url) => {
      assert.match(url, /search\/person/);
      return jsonResponse({ results: [{ id: 7, name: 'Person', known_for: [{ title: 'Film' }] }] });
    };
    try {
      const result = await manager.searchPeople('Person', 'server-secret');
      assert.deepStrictEqual(result[0].knownFor, ['Film']);
      assert.ok(!JSON.stringify(result).includes('server-secret'));
      await assert.rejects(() => manager.searchPeople('x', 'server-secret'), /between 2 and 80/);
    } finally {
      global.fetch = original;
    }
  });

  await check('Radarr person creation validates live profile/root options and uses a fixed contract', async () => {
    const original = global.fetch;
    const calls = [];
    global.fetch = async (url, options) => {
      calls.push({ url, options });
      if (url.endsWith('/qualityprofile')) return jsonResponse([{ id: 4, name: 'HD' }]);
      if (url.endsWith('/rootfolder')) return jsonResponse([{ id: 3, path: '/movies' }]);
      if (url.endsWith('/importlist')) return jsonResponse(JSON.parse(options.body), 201);
      throw new Error(`Unexpected ${url}`);
    };
    try {
      const config = { configured: true, url: 'http://radarr.test', apiKey: 'secret', missing: [] };
      const result = await manager.createRadarrPersonList(config, {
        confirm: true,
        personId: 55,
        name: 'Person 55',
        qualityProfileId: 4,
        rootFolderPath: '/movies',
        cast: true,
      });
      assert.strictEqual(result.implementation, 'TMDbPersonImport');
      assert.strictEqual(result.enable, true);
      assert.ok(calls.every((call) => call.options.headers['X-Api-Key'] === 'secret'));
      assert.ok(calls.every((call) => !call.url.includes('secret')));
      await assert.rejects(
        () => manager.createRadarrPersonList(config, {
          confirm: false, personId: 55, name: 'No', qualityProfileId: 4, rootFolderPath: '/movies',
        }),
        /confirmation/
      );
    } finally {
      global.fetch = original;
    }
  });

  await check('file-backed jobs accept only fixed kinds, support cancellation, and bound log reads', async () => {
    const root = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'snfx-jobs-'));
    try {
      await assert.rejects(() => jobs.create(root, 'shell', true), /Unsupported/);
      await assert.rejects(() => jobs.create(root, 'collections', false), /confirmation/);
      const job = await jobs.create(root, 'collections', true);
      assert.strictEqual(job.command, 'collections-only');
      const canceled = await jobs.cancel(root, job.id);
      assert.strictEqual(canceled.status, 'canceled');
      await fs.promises.writeFile(path.join(root, `${job.id}.log`), 'x'.repeat(jobs.MAX_LOG_BYTES + 20));
      const output = await jobs.log(root, job.id);
      assert.strictEqual(output.logTruncated, true);
      assert.ok(Buffer.byteLength(output.log) <= jobs.MAX_LOG_BYTES + 100);
    } finally {
      await fs.promises.rm(root, { recursive: true, force: true });
    }
  });

  await check('server mutations require auth and CSRF and web service has no Docker socket', async () => {
    const server = await fs.promises.readFile(path.join(__dirname, '..', 'server.js'), 'utf8');
    const compose = await fs.promises.readFile(path.join(__dirname, '..', 'docker-compose.legacy.yml'), 'utf8');
    const deploy = await fs.promises.readFile(
      path.join(__dirname, '..', 'scripts', 'deploy-snfx-5.0.sh'), 'utf8'
    );
    assert.match(server, /app\.put\('\/api\/kometa\/definitions\/editor\/:id', requireAuth, verifyCsrf/);
    assert.match(server, /app\.post\('\/api\/curator\/radarr\/import-lists', requireAuth, verifyCsrf/);
    assert.match(server, /app\.post\('\/api\/kometa\/jobs', requireAuth, verifyCsrf/);
    assert.match(server, /app\.delete\('\/api\/curator\/radarr\/import-lists\/:id', requireAuth, verifyCsrf/);
    assert.match(server, /app\.put\('\/api\/kometa\/people', requireAuth, verifyCsrf/);
    assert.match(server, /expectedSha256/);
    const webService = compose.split(/^  kometa-runner:/m)[0];
    assert.doesNotMatch(webService, /\/var\/run\/docker\.sock/);
    assert.match(compose, /kometa-runner:[\s\S]*\/var\/run\/docker\.sock:\/var\/run\/docker\.sock/);
    assert.match(compose, /KOMETA_WORKIT_DIR:[^}]+\}:\/app\/kometa\/workit:rw/);
    assert.match(deploy, /KOMETA_RUNNER_SERVICE="kometa-runner"/);
    assert.match(deploy, /docker compose up -d --build "\$CONTAINER" "\$KOMETA_RUNNER_SERVICE"/);
    assert.match(deploy, /Kometa runner is running and isolated/);
    const runner = await fs.promises.readFile(
      path.join(__dirname, '..', 'apps', 'kometa-runner', 'runner.js'), 'utf8'
    );
    assert.match(runner, /const COMMANDS = Object\.freeze/);
    assert.match(runner, /MAX_LOG_BYTES = 5 \* 1024 \* 1024/);
    assert.doesNotMatch(runner, /\bshell:\s*true\b/);
  });

  await check('every Curator tab renderer is IIFE-scoped and executes its real branch', async () => {
    const app = await fs.promises.readFile(
      path.join(__dirname, '..', 'public', 'js', 'app.js'), 'utf8'
    );
    const renderers = [
      'kometaRenderOverview',
      'kometaRenderOperations',
      'kometaRenderConfiguration',
      'kometaRenderPeople',
      'kometaRenderSeparators',
      'kometaRenderPeopleManager',
      'kometaRenderYaml',
      'kometaRenderRun',
      'kometaRenderDocs',
      'kometaRenderActivity',
      'kometaRenderGalaxy',
      'kometaRenderPanel',
    ].map((name) => extractNamedFunction(app, name));
    const helpers = [
      'kometaRadarrOptions',
      'kometaRenderTmdbResult',
      'kometaRenderFilmography',
      'kometaRenderRadarrLists',
    ].map((name) => extractNamedFunction(app, name));
    const actions = [
      'kometaLoadOverview',
      'kometaLoadCollectionIndex',
      'kometaLoadSeparators',
      'kometaLoadRadarrManager',
      'kometaSearchTmdb',
      'kometaSelectTmdbPerson',
      'kometaCreateRadarrList',
      'kometaMutateRadarrList',
      'kometaSyncRadarr',
      'kometaLoadDefinitions',
      'kometaLoadDefinition',
      'kometaDefinitionContent',
      'kometaPreviewDefinition',
      'kometaSaveDefinition',
      'kometaLoadJobs',
      'kometaCreateJob',
      'kometaLoadJobLog',
      'kometaCancelJob',
      'kometaReplaceSeparator',
      'kometaWire',
    ].map((name) => extractNamedFunction(app, name));
    const scopedDeclarations = renderers.concat(helpers, actions);

    for (const declaration of scopedDeclarations) {
      const enclosing = scopedDeclarations.find((candidate) =>
        candidate !== declaration &&
        candidate.start < declaration.start &&
        candidate.end > declaration.end
      );
      assert.strictEqual(
        enclosing,
        undefined,
        `${declaration.name} is nested inside ${enclosing && enclosing.name}`
      );
    }

    const state = {
      tab: 'overview',
      overviewLoading: false,
      overviewError: null,
      overview: {
        pulse: { checkedAt: new Date().toISOString(), radarr: {}, sonarr: {} },
        plex: {},
        seerr: { requests: [] },
        kometa: {
          latestRun: null,
          definitions: { files: [] },
          config: { libraries: [], playlistFiles: [], integrations: {} },
        },
        radarr: {},
        sonarr: {},
      },
      configured: false,
      peoplePath: '/app/kometa/workit/MovieDefaultCollection-People.yml',
      peopleMetricsError: null,
      peopleMetricsLoading: false,
      saving: false,
      dirty: false,
      separatorsLoading: true,
      separators: null,
      separatorsError: null,
      separatorSaving: null,
      radarrOptions: null,
      radarrLists: null,
      radarrLoading: true,
      radarrError: null,
      tmdbPerson: null,
      tmdbQuery: '',
      tmdbSearching: false,
      tmdbError: null,
      tmdbResults: [],
      filmographyLoading: false,
      filmography: null,
      definitions: [],
      definition: null,
      definitionLoading: false,
      definitionSaving: false,
      definitionNotice: '',
      definitionDiff: '',
      jobs: [],
      jobLog: null,
      collectionIndex: null,
      collectionIndexLoading: false,
      collectionIndexError: null,
      collectionQuery: '',
      logsConfigured: false,
      logsPath: '/app/kometa/logs',
      logs: [],
      galaxyLoading: true,
      galaxyLoaded: false,
    };
    const declarations = renderers.concat(helpers).map((item) => item.source).join('\n');
    const sandbox = { result: null, window: { SNFXMediaExecutive: require('../public/js/media-executive') } };
    vm.createContext(sandbox);
    vm.runInContext(`
      let kometaState = ${JSON.stringify(state)};
      const KOMETA_LISTS = [];
      function escapeHtml(value) { return String(value == null ? '' : value); }
      function kometaUnconfigured(what) {
        return '<div class="kmt-empty"><h4>Curator is not configured</h4><p>' + escapeHtml(what) + '</p></div>';
      }
      function kometaDisplay(value) {
        return value == null || value === '' ? 'Unavailable' : escapeHtml(value);
      }
      function kometaNotice() { return ''; }
      function kometaScheduleLabel() { return 'the externally managed schedule'; }
      function kometaServiceTone() { return 'muted'; }
      function kometaServiceState() { return 'Unknown'; }
      function kometaExternalLink() { return ''; }
      function kometaOverviewCard(id, title, service, body, action) {
        return '<article data-kmt-service="' + id + '"><h4>' + title + '</h4>' + body + (action || '') + '</article>';
      }
      function kometaRequestStatus(value) { return value == null ? 'Unavailable' : String(value); }
      ${declarations}
      result = function (tab) {
        kometaState.tab = tab;
        return kometaRenderPanel();
      };
    `, sandbox);

    const expectations = new Map([
      ['overview', 'Your library. The essentials.'],
      ['operations', 'Seerr / Recent requests'],
      ['configuration', 'Live Kometa configuration'],
      ['people', 'Find a person on TMDb'],
      ['separators', 'Loading separator posters'],
      ['yaml', 'Select an allowlisted definition'],
      ['run', 'Collections only'],
      ['docs', 'Official Kometa references'],
      ['activity', 'Curator is not configured'],
      ['galaxy', 'Reading movie libraries from Plex'],
    ]);
    for (const [tab, expected] of expectations) {
      const markup = sandbox.result(tab);
      assert.strictEqual(typeof markup, 'string', `${tab} renderer did not return markup`);
      assert.match(markup, new RegExp(expected), `${tab} renderer returned the wrong panel`);
    }

    const clickFunctions = [
      'kometaWire',
      'kometaLoadOverview',
      'kometaLoadCollectionIndex',
      'kometaLoadSeparators',
      'kometaLoadRadarrManager',
      'kometaLoadDefinitions',
      'kometaLoadDefinition',
      'kometaLoadJobs',
    ].map((name) => extractNamedFunction(app, name).source).join('\n');
    const clickSandbox = { clickTab: null };
    vm.createContext(clickSandbox);
    vm.runInContext(`
      let kometaState = {};
      const calls = [];
      const pending = [];
      function kometaPaint() {}
      function kometaSetNotice() {}
      function kometaGalaxyDeactivate() {}
      function kometaShowActivity() { calls.push('kometaShowActivity'); }
      function kometaShowGalaxy() { calls.push('kometaShowGalaxy'); }
      async function kometaFetch(url) {
        let body = {};
        if (url === '/api/curator/radarr/options') {
          body = { qualityProfiles: [], rootFolders: [] };
        } else if (url === '/api/curator/radarr/import-lists') {
          body = { lists: [] };
        } else if (url === '/api/kometa/definitions/editor') {
          body = { definitions: [] };
        } else if (url === '/api/kometa/jobs') {
          body = { jobs: [] };
        } else if (url === '/api/kometa/separators') {
          body = { configured: true, assets: [] };
        }
        return { ok: true, json: async function () { return body; } };
      }
      ${clickFunctions}
      for (const name of [
        'kometaLoadOverview',
        'kometaLoadCollectionIndex',
        'kometaLoadSeparators',
        'kometaLoadRadarrManager',
        'kometaLoadDefinitions',
        'kometaLoadJobs',
      ]) {
        const original = eval(name);
        eval(name + ' = function () {' +
          'calls.push("' + name + '");' +
          'const promise = original.apply(null, arguments);' +
          'pending.push(promise);' +
          'return promise;' +
        '}');
      }
      let clickHandler = null;
      kometaWire({
        addEventListener: function (type, handler) {
          if (type === 'click') clickHandler = handler;
        },
      });
      clickTab = async function (tab) {
        kometaState = {
          tab: 'overview',
          overview: null,
          overviewLoading: false,
          collectionIndex: null,
          collectionIndexLoading: false,
          separators: null,
          separatorsLoading: false,
          radarrLists: null,
          radarrLoading: false,
          definitions: null,
          jobs: null,
          jobsLoading: false,
        };
        calls.length = 0;
        clickHandler({
          target: {
            closest: function (selector) {
              return selector === '.kmt-tab' ? { dataset: { kmtTab: tab } } : null;
            },
          },
        });
        await Promise.all(pending.splice(0));
        return calls.slice();
      };
    `, clickSandbox);

    const clickExpectations = new Map([
      ['overview', ['kometaLoadOverview']],
      ['operations', ['kometaLoadOverview']],
      ['configuration', ['kometaLoadOverview', 'kometaLoadCollectionIndex']],
      ['people', ['kometaLoadRadarrManager']],
      ['separators', ['kometaLoadSeparators']],
      ['yaml', ['kometaLoadDefinitions']],
      ['run', ['kometaLoadJobs']],
      ['docs', []],
      ['activity', ['kometaShowActivity']],
      ['galaxy', ['kometaShowGalaxy']],
    ]);
    for (const [tab, expectedCalls] of clickExpectations) {
      assert.deepStrictEqual(
        Array.from(await clickSandbox.clickTab(tab)),
        expectedCalls,
        `${tab} click did not run the expected lazy loader`
      );
    }
  });

  await check('Activity cards are accessible full-log filters and do not show results for another selection', async () => {
    const app = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'app.js'), 'utf8');
    const context = {
      kometaState: { logs: [], activeLog: 'meta.log', logFilter: 'error',
        logData: { name: 'meta.log', filter: 'error', lines: ['[ERROR] | Specific failure |'],
          kinds: ['e'], matchedLines: 4, totalLines: 12000,
          stats: { status: 'Finished (errors)', errors: 4, warnings: 71, collections: 0 } } },
      escapeHtml: value => String(value).replace(/[&<>"']/g, char =>
        ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]),
      KOMETA_LINE_CLASS: { e: 'error', w: 'warning' },
    };
    vm.createContext(context);
    vm.runInContext(extractNamedFunction(app, 'kometaRenderActivity').source, context);
    let markup = context.kometaRenderActivity();
    for (const filter of ['all', 'issues', 'error', 'warning', 'collections']) {
      assert.match(markup, new RegExp('<button type="button"[^>]+data-kmt-log-filter="' + filter + '"'));
    }
    assert.match(markup, /data-kmt-log-filter="error" aria-pressed="true"/);
    assert.match(markup, /1 of 4 matching lines \(12000 total\)/);
    assert.match(markup, /Specific failure/);
    context.kometaState.logFilter = 'warning';
    markup = context.kometaRenderActivity();
    assert.doesNotMatch(markup, /Specific failure/);
    assert.match(markup, /data-kmt-log-filter="warning" aria-pressed="true"/);
  });

  await check('Activity ignores superseded requests and surfaces HTTP failure instead of a success-shaped empty view', async () => {
    const app = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'app.js'), 'utf8');
    const pending = [];
    const context = {
      kometaState: { activeLog: 'meta.log', logFilter: 'error', logRequest: 0 },
      kometaFetch: url => new Promise(resolve => pending.push({ url, resolve })),
    };
    vm.createContext(context);
    vm.runInContext(extractNamedFunction(app, 'kometaLoadLog').source, context);
    const first = context.kometaLoadLog();
    context.kometaState.logFilter = 'warning';
    const second = context.kometaLoadLog();
    assert.match(pending[0].url, /\?filter=error$/);
    assert.match(pending[1].url, /\?filter=warning$/);
    pending[1].resolve({ ok: true, json: async () => ({ name: 'meta.log', filter: 'warning', lines: ['warning'] }) });
    await second;
    pending[0].resolve({ ok: true, json: async () => ({ name: 'meta.log', filter: 'error', lines: ['stale error'] }) });
    await first;
    assert.equal(context.kometaState.logData.filter, 'warning');
    const failed = context.kometaLoadLog();
    pending[2].resolve({ ok: false, status: 503 });
    await failed;
    assert.match(context.kometaState.logError, /HTTP 503/);
    assert.equal(context.kometaState.loadingLog, false);
  });

  await check('the real Activity endpoint applies validated filters before its bounded tail', async () => {
    const source = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    const start = source.indexOf("app.get('/api/kometa/logs/:name'");
    const end = source.indexOf('// The collection map behind the Galaxy tab.', start);
    assert.ok(start >= 0 && end > start);
    const directory = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'athena-log-filter-'));
    try {
      await fs.promises.copyFile(path.join(__dirname, 'fixtures', 'kometa-fullrun-excerpt.log'),
        path.join(directory, 'meta.log'));
      let handler;
      vm.runInNewContext(source.slice(start, end), {
        app: { get(route, auth, fn) { assert.equal(route, '/api/kometa/logs/:name'); handler = fn; } },
        requireAuth() {}, fs, path, readline: require('readline'),
        kometaLog: require('../lib/kometaLog'), KOMETA_LOGS_DIR: directory,
        logger: { error() { assert.fail('Unexpected log-read failure'); } },
      });
      async function request(filter) {
        let body, status = 200;
        const response = { set() {}, status(code) { status = code; return this; }, json(value) { body = value; } };
        await handler({ params: { name: 'meta.log' }, query: { filter, lines: 2 } }, response);
        return { body, status };
      }
      const error = await request('error'), warning = await request('warning');
      assert.equal(error.status, 200);
      assert.equal(error.body.lines.length, 2);
      assert.equal(error.body.matchedLines, 3);
      assert.ok(error.body.kinds.every(kind => kind === 'e'));
      assert.ok(warning.body.kinds.every(kind => kind === 'w'));
      assert.equal(warning.body.stats.errors, 3, 'Filtering never changes full-file stats');
      assert.equal((await request(['error'])).status, 400);
      assert.equal((await request('not-a-filter')).status, 400);
    } finally { await fs.promises.rm(directory, { recursive: true, force: true }); }
  });

  console.log(`\npassed ${passed}   failed 0\n`);
}

main().catch((error) => {
  console.error(`  ✗ ${error.stack || error.message}`);
  process.exit(1);
});
