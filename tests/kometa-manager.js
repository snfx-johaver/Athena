'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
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
    const compose = await fs.promises.readFile(path.join(__dirname, '..', 'docker-compose.yml'), 'utf8');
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
    const runner = await fs.promises.readFile(
      path.join(__dirname, '..', 'apps', 'kometa-runner', 'runner.js'), 'utf8'
    );
    assert.match(runner, /const COMMANDS = Object\.freeze/);
    assert.match(runner, /MAX_LOG_BYTES = 5 \* 1024 \* 1024/);
    assert.doesNotMatch(runner, /\bshell:\s*true\b/);
  });

  console.log(`\npassed ${passed}   failed 0\n`);
}

main().catch((error) => {
  console.error(`  ✗ ${error.stack || error.message}`);
  process.exit(1);
});
