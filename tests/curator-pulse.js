'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const express = require('express');
const pulse = require('../lib/curatorPulse');
const services = require('../lib/curatorServices');
const view = require('../public/js/curator-pulse');
const { catalogActionItems } = require('../lib/frostBoardActionCatalog');
const { createBoardFrameworkRouter } = require('../lib/boardFrameworkRouter');
const at = '2026-11-11T12:00:00Z';
const fixture = () => ({
  plex: { state: 'available', movies: 100, series: 20, url: 'https://plex.test' },
  seerr: { state: 'available', url: 'https://seerr.test', requests: [
    { title: '<script>request</script>', mediaType: 'movie', status: 5, updatedAt: at },
  ] },
  radarr: { state: 'available', url: 'https://radarr.test', inventory: { missing: 4 },
    health: ['Indexer failed'], fileCoverage: { quality: [{ label: 'Bluray-1080p', total: 70 }] } },
  sonarr: { state: 'available', url: 'https://sonarr.test', inventory: { missingEpisodes: 8 }, health: [] },
  kometa: { configured: true },
  pulse: { checkedAt: at,
    requests: { total: 52, pending: 0, approved: 17, declined: 1, completed: 34 },
    radarr: { queue: { total: 1, sampled: 1, truncated: false, items: [
      { title: 'Blocked movie', blocked: true, progress: 100, state: 'importBlocked', detail: 'Import requires review' },
    ] }, recent: [{ title: 'New movie', date: at }] },
    sonarr: { queue: { total: 325, sampled: 0, truncated: true, items: [] }, recent: [] },
    signals: { movies: 0, episodes: null, activeSessions: 1, detail: 'Fixture source scope' },
  },
});
let checks = 0;
async function check(name, run) {
  await run();
  checks++;
  console.log('  ok ' + name);
}
function mediaElement(input) {
  const feedback = { hidden: true, dataset: {}, textContent: '' };
  const fallback = { hidden: true, dataset: { cpProviderFeedback: input.service }, textContent: '' };
  const control = { dataset: { cpMedia: JSON.stringify(input) }, attributes: {},
    setAttribute(key, value) { this.attributes[key] = value; },
    closest() { return { querySelector: () => feedback }; } };
  const node = { isConnected: true, attributes: {}, nodes: { textContent: '' }, innerHTML: '',
    setAttribute(k, v) { this.attributes[k] = v; }, removeAttribute(k) { delete this.attributes[k]; },
    getAttribute(k) { return this.attributes[k]; },
    querySelectorAll(selector) {
      if (selector === '[data-cp-provider-feedback]') return [fallback];
      return selector === '[data-cp-media]'
        && this.innerHTML.includes(`data-cp-media="${control.dataset.cpMedia.replace(/"/g, '&quot;')}"`) ? [control] : [];
    },
    querySelector() { return this.nodes; },
    addEventListener(_name, listener) { this.listener = listener; } };
  return { node, control, feedback, fallback,
    event: { target: { closest: selector => selector === '[data-cp-media]' ? control : null } } };
}
function providerFixture() {
  return { ...fixture(), profilarr: { state: 'available', databases: { total: 1,
    items: [{ id: 7, name: 'DB', enabled: true }] } },
  bazarr: { state: 'available', movies: { total: 1, items: [{ id: 7, title: 'Movie' }] } } };
}
async function main() {
  await check('only known obsolete Curator boards consolidate; originals and other roles remain intact', () => {
    const rows = [...pulse.RETIRED.map(slug => ({ slug, agent_key: 'curator' })),
      { slug: pulse.SLUG, agent_key: 'curator' }, { slug: 'custom-user-board', agent_key: 'curator' },
      { slug: pulse.RETIRED[0], agent_key: 'grid' }];
    const before = structuredClone(rows);
    assert.deepEqual(pulse.visibleBoards(rows).map(row => row.slug), [pulse.SLUG, 'custom-user-board', pulse.RETIRED[0]]);
    assert.deepEqual(rows, before);
    assert.equal(pulse.visibleBoards(rows.filter(row => row.slug !== pulse.SLUG)).length, 5);
    assert.equal(catalogActionItems({ slug: pulse.SLUG, agent_key: 'curator', visibility: 'private',
      metadata: { action_runtime: 'openclaw' } })[0].capability, 'media.read');
  });
  await check('retired identities cannot be recreated through either ingest contract', () => {
    const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    const source = server.match(/function frostSlug\(value\) \{[\s\S]*?\n\}/)[0] + '\n'
      + server.match(/function normaliseFrostBoard\(raw, knownTabKeys\) \{[\s\S]*?\n\}/)[0];
    const normalize = new Function('frostBoardProducts', source + '\nreturn normaliseFrostBoard;')(
      require('../public/js/frost/boardProducts'));
    for (const slug of pulse.RETIRED) {
      assert.match(normalize({ slug, agent_key: 'curator' }, new Set(['curator'])).error,
        /existing Media section; standalone CURATOR boards are retired/);
    }
    const producer = require('../integrations/openclaw/publish-runtime-boards');
    assert.equal(producer.buildRuntimeBoards({}, at)[0].slug, pulse.SLUG);
  });
  await check('invalid or unknown queue counts/progress never become measured zero or a false completion', () => {
    for (const value of [null, {}, { totalRecords: null, records: [] }, { totalRecords: '1', records: [] },
      { totalRecords: 0, records: [{}] }, { totalRecords: 1, records: [null] }]) assert.equal(pulse.queuePage(value), null);
    const page = pulse.queuePage({ totalRecords: 325, records: [
      { title: 'A', size: 100, sizeleft: 25, trackedDownloadState: 'downloading' },
      { title: 'B', size: 0, sizeleft: 0, trackedDownloadState: 'importBlocked' },
    ] });
    assert.equal(page.total, 325);
    assert.equal(page.truncated, true);
    assert.equal(page.items[0].progress, 75);
    assert.equal(page.items[1].progress, null);
    assert.equal(page.items[1].blocked, true);
    assert.equal(pulse.historyPage({ totalRecords: 1, records: [{ date: null }] }), null);
    assert.equal(pulse.requestCounts({ total: 0, pending: null }), null);
    assert.equal(pulse.requestCounts({ total: 1, pending: 0, approved: 1, declined: 0, completed: 1 }), null);
    assert.deepEqual(pulse.requestCounts(fixture().pulse.requests), fixture().pulse.requests);
    assert.equal(services.fileCoverage([{ hasFile: null }], 'radarr'), null);
    assert.equal(services.fileCoverage([{ statistics: { episodeFileCount: 1 } }], 'sonarr'), null);
    assert.deepEqual(services.fileCoverage([{ hasFile: true, movieFile: {} }, { hasFile: false }], 'radarr'),
      { files: 1, episodes: null, quality: [{ label: 'Unknown quality', total: 1 }] });
  });
  await check('media reads are bounded GETs, hydrate real titles and keep failures unknown', async () => {
    const previous = global.fetch;
    const calls = [];
    global.fetch = async (url, options) => {
      calls.push({ url, options });
      if (url.endsWith('/api/v1/status')) return { ok: true, json: async () => ({ version: 'test' }) };
      if (url.includes('/api/v1/request?')) return { ok: true, json: async () => ({ results: [
        { id: 7, type: 'tv', media: { tmdbId: 99 }, status: 5 },
      ] }) };
      if (url.endsWith('/api/v1/tv/99')) return { ok: true, json: async () => ({ name: 'Measured title' }) };
      return { ok: false, status: 503 };
    };
    try {
      const config = { configured: true, missing: [], id: 'seerr', label: 'Seerr',
        url: 'https://seerr.test', apiKey: 'fixture-key' };
      const result = await services.inspectSeerr(config, { pulse: true });
      assert.equal(result.requests[0].title, 'Measured title');
      const all = await pulse.inspectPulse({ seerrUrl: config.url, seerrApiKey: config.apiKey,
        radarrUrl: 'https://radarr.test', radarrApiKey: 'fixture-key' }, {}, {
        listTools: async () => ({ ok: false }), callTool: async () => { throw Error('Must not execute'); },
      });
      assert.equal(all.radarr.queue, null);
      assert.equal(all.radarr.recent, null);
      assert.equal(all.requests, null);
      assert(calls.every(call => call.options.method === 'GET'));
      assert(calls.some(call => call.url.includes('pageSize=20')));
      assert(calls.some(call => call.url.includes('pageSize=8')));
    } finally { global.fetch = previous; }
  });
  await check('ambiguous, incomplete or write-capable MCP discovery never executes a media tool', async () => {
    let executed = 0;
    const tool = { name: 'media__get_subtitle_status', annotations: { readOnlyHint: true } };
    for (const catalogue of [
      { ok: false }, { ok: true, tools: [tool], errors: [], warnings: ['incomplete'] },
      { ok: true, tools: [tool, tool], errors: [], warnings: [], routes: {} },
      { ok: true, tools: [{ ...tool, annotations: {} }], errors: [], warnings: [], routes: {} },
    ]) {
      const result = await pulse.inspectSignals({}, { listTools: async () => catalogue,
        callTool: async () => { executed++; throw Error('Control'); } });
      assert.equal(result.movies, null);
    }
    assert.equal(executed, 0);
    const result = await pulse.inspectSignals({}, {
      listTools: async () => ({ ok: true, tools: [tool], errors: [], warnings: [], routes: { [tool.name]: {} } }),
      callTool: async (_route, name, args) => {
        assert.equal(name, tool.name); assert.equal(args.limit, 1);
        return { ok: true, text: JSON.stringify({ totalMissing: args.kind === 'movies' ? 0 : null }) };
      },
    });
    assert.equal(result.movies, 0);
    assert.equal(result.episodes, null);
    assert.equal(result.activeSessions, null);
  });
  await check('executive charts retain actual totals, sample bounds, unknowns and escaped source text', () => {
    const html = view.buildView(fixture());
    assert.match(html, /326/);
    assert.match(html, /325/);
    assert.match(html, /34/);
    assert.match(html, /sampled lower bounds/);
    assert.match(html, /&lt;script&gt;request&lt;\/script&gt;/);
    assert.doesNotMatch(html, /<script>/);
    assert.match(html, /Plex.*movies? and series|Plex movie and series/);
    assert.match(html, /si-donut/);
    assert.match(html, /si-rank-fill/);
    assert.match(html, /data-cp-job="collections"/);
    assert.match(view.ring('unknown', [{ value: null }]), /unavailable/);
    assert.match(view.ring('zero', [{ value: 0 }]), /Measured total: 0/);
    const missing = fixture(); missing.pulse.radarr.queue = null;
    assert.match(view.buildView(missing), /One or both queues unavailable/);
    assert.throws(() => view.buildView({}), /not returned/);
  });
  await check('maintenance requires confirmation and CSRF; uncertain writes are never retried', async () => {
    function element() {
      return { isConnected: true, attributes: {}, nodes: { textContent: '' },
        setAttribute(key, value) { this.attributes[key] = value; }, removeAttribute(key) { delete this.attributes[key]; },
        getAttribute(key) { return this.attributes[key]; }, querySelectorAll() { return []; },
        querySelector() { return this.nodes; }, addEventListener(_name, listener) { this.listener = listener; } };
    }
    for (const mode of ['cancel', 'no-csrf', 'uncertain', 'queued']) {
      const node = element(); let posts = 0;
      await view.mount(node, { board: {}, scope: {}, confirmImpl: () => mode !== 'cancel',
        csrfToken: async () => mode === 'no-csrf' ? '' : 'fixture-csrf',
        fetchImpl: async (url, options) => {
          if (options.method !== 'POST') return { ok: true, json: async () => fixture() };
          posts++;
          assert.equal(url, '/api/kometa/jobs');
          assert.equal(options.headers['X-CSRF-Token'], 'fixture-csrf');
          assert.deepEqual(JSON.parse(options.body), { kind: 'collections', confirm: true });
          if (mode === 'uncertain') throw Error('Connection lost');
          return { ok: true, json: async () => ({ id: 'test-job', kind: 'collections', status: 'queued' }) };
        } });
      const event = { target: { closest: selector => selector === '[data-cp-job]' ? { dataset: { cpJob: 'collections' } } : null } };
      await node.listener(event);
      await node.listener(event);
      assert.equal(posts, ['cancel', 'no-csrf'].includes(mode) ? 0 : 1);
      if (mode === 'uncertain') assert.match(node.nodes.textContent, /No automatic retry/);
      if (mode === 'queued') assert.match(node.nodes.textContent, /Queued is not completed/);
    }
  });
  await check('provider cards show genuine scoped evidence, unknowns, bounded controls and escaped failures', () => {
    const data = fixture();
    data.sabnzbd = { state: 'available', queue: { total: 1, sampled: 1, state: 'Paused', paused: true,
      kibPerSecond: 0, remainingMiB: 12, items: [{ id: 'SABnzbd_nzo_fixture', title: 'Download', state: 'Paused', progress: 5 }] },
    history: { sampled: 1, failedSample: 1, items: [{ title: 'Failure', state: 'Failed', detail: '<secret-script>' }] } };
    data.bazarr = { configured: true, state: 'available', movies: { total: 44, items: [{ id: 7,
      title: 'Movie', languages: ['English'] }] }, episodes: null };
    data.profilarr = { state: 'available', databases: { total: 1, items: [{ id: 7, name: 'DB', enabled: true,
      lastSyncedAt: null, autoPull: null }] } };
    data.prowlarr = { state: 'available', health: [], indexers: { total: 2, enabled: 1,
      items: [{ id: 7, name: 'Indexer', enabled: true, failureEvidenceKnown: false }] } };
    const html = view.buildView(data);
    assert.match(html, /SABnzbd.*download execution/);
    assert.match(html, /0 KiB\/s/);
    assert.match(html, /5%/);
    assert.match(html, /&lt;secret-script&gt;/);
    assert.match(html, /resume-download/);
    assert.match(html, /search-movie-subtitles/);
    assert.match(html, /sync-database/);
    assert.match(html, /test-indexer/);
    assert.match(html, /failure evidence unavailable/);
    assert.match(html, /Enablement is not reachability/);
    assert.doesNotMatch(html, /<secret-script>/);
    assert.match(view.buildView(fixture()), /SABnzbd queue unavailable/);
  });
  await check('media provider controls confirm, require CSRF and never retry an uncertain POST', async () => {
    for (const mode of ['cancel', 'no-csrf', 'uncertain', 'queued']) {
      const input = { service: 'profilarr', operation: 'sync-database', id: 7 };
      const { node, event, feedback, control } = mediaElement(input);
      let writes = 0;
      await view.mount(node, { board: {}, scope: {}, confirmImpl: () => mode !== 'cancel',
        csrfToken: async () => mode === 'no-csrf' ? '' : 'fixture',
        fetchImpl: async (url, options) => {
          if (options.method !== 'POST') return { ok: true, json: async () => providerFixture() };
          writes++;
          assert.equal(url, '/api/curator/media/action');
          assert.equal(options.headers['X-CSRF-Token'], 'fixture');
          assert.deepEqual(JSON.parse(options.body), { ...input, confirm: true });
          if (mode === 'uncertain') throw Error('Connection lost');
          return { ok: true, json: async () => ({ ...input, result: 'queued', message: 'Queued, not completed.' }) };
        } });
      await node.listener(event); await node.listener(event);
      assert.equal(writes, ['cancel', 'no-csrf'].includes(mode) ? 0 : 1);
      if (mode === 'uncertain') {
        assert.match(feedback.textContent, /No automatic retry/);
        assert.equal(feedback.dataset.state, 'error');
        assert.equal(control.textContent, 'Not confirmed');
      }
      if (mode === 'queued') {
        assert.match(feedback.textContent, /not completed/);
        assert.equal(feedback.hidden, false);
        assert.equal(control.textContent, 'Sync queued');
      }
      assert.equal(node.nodes.textContent, '');
    }
  });
  await check('subtitle submission shows immediate local progress and acknowledgement, never a false completed download', async () => {
    const input = { service: 'bazarr', operation: 'search-movie-subtitles', id: 7 };
    const { node, event, feedback, control } = mediaElement(input);
    let finish;
    const response = new Promise(resolve => { finish = resolve; });
    let writes = 0;
    await view.mount(node, { board: {}, scope: {}, csrfToken: async () => 'fixture', confirmImpl: () => true,
      fetchImpl: async (_url, options) => {
        if (options.method !== 'POST') return { ok: true, json: async () => providerFixture() };
        writes++; return response;
      } });
    const pending = node.listener(event);
    assert.equal(feedback.hidden, false);
    assert.equal(feedback.dataset.state, 'pending');
    assert.match(feedback.textContent, /Waiting for the provider/);
    assert.equal(control.textContent, 'Submitting...');
    assert.equal(control.attributes['aria-busy'], 'true');
    assert.equal(control.disabled, true);
    await node.listener(event);
    finish({ ok: true, json: async () => ({ ...input, result: 'acknowledged',
      message: 'Bazarr acknowledged the search. This does not confirm subtitle coverage.' }) });
    await pending;
    assert.equal(writes, 1);
    assert.equal(feedback.dataset.state, 'accepted');
    assert.match(feedback.textContent, /does not confirm subtitle coverage/);
    assert.equal(control.textContent, 'Search acknowledged');
    assert.equal(control.attributes['aria-busy'], 'false');
    assert.doesNotMatch(feedback.textContent, /downloaded|completed/);
  });
  await check('local failure feedback survives refresh and moves to its provider when the selected item leaves the sample', async () => {
    const input = { service: 'profilarr', operation: 'sync-database', id: 7 };
    const { node, event, feedback, fallback, control } = mediaElement(input);
    let data = providerFixture(); let writes = 0;
    await view.mount(node, { board: {}, scope: {}, csrfToken: async () => 'fixture', confirmImpl: () => true,
      fetchImpl: async (_url, options) => {
        if (options.method !== 'POST') return { ok: true, json: async () => data };
        writes++; return { ok: false, json: async () => ({ error: 'Provider unavailable' }) };
      } });
    await node.listener(event);
    assert.match(feedback.textContent, /Provider unavailable/);
    const refresh = { target: { closest: selector => selector === '[data-cp-refresh]' ? {} : null } };
    await node.listener(refresh);
    assert.equal(control.disabled, true);
    assert.equal(feedback.dataset.state, 'error');
    data = fixture();
    await node.listener(refresh);
    assert.equal(fallback.hidden, false);
    assert.equal(fallback.dataset.state, 'error');
    assert.match(fallback.textContent, /Provider unavailable.*No automatic retry/);
    assert.equal(writes, 1);
  });
  await check('canonical history includes retained reports without deleting or rewriting any source row', async () => {
    const app = express();
    const canonical = { slug: pulse.SLUG, agent_key: 'curator' };
    const old = { slug: pulse.RETIRED[0], agent_key: 'curator', title: 'Older library report',
      body_md: '# Retained source', updated_at: at };
    app.use('/api/boards', createBoardFrameworkRouter({
      store: { getBoard: async slug => slug === pulse.SLUG ? canonical : slug === old.slug ? old : null,
        publications: async () => [] },
      requireAuth: (_req, _res, next) => next(), logger: { error() {} },
      requirePublisher: (_req, _res, next) => next(), verifyCsrf: (_req, _res, next) => next(),
      writeLimiter: (_req, _res, next) => next(),
    }));
    const server = await new Promise(resolve => { const http = app.listen(0, '127.0.0.1', () => resolve(http)); });
    try {
      const response = await fetch(`http://127.0.0.1:${server.address().port}/api/boards/${pulse.SLUG}/history`);
      assert.equal(response.status, 200);
      const data = await response.json();
      assert.equal(data.publications.length, 1);
      assert.equal(data.publications[0].origin, old.title);
      assert.match(data.publications[0].body_html, /Retained source/);
      assert.equal(old.body_md, '# Retained source');
    } finally { await new Promise(resolve => server.close(resolve)); }
  });
  console.log(`Curator Media Pulse: ${checks} checks passed.`);
}
main().catch(error => { console.error(error); process.exitCode = 1; });
