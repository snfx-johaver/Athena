'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const view = require('../public/js/media-executive');
const controller = require('../public/js/curator-pulse');
const workbenchView = require('../public/js/media-workbench');
const workbench = require('../lib/mediaWorkbench');

function renderControls(data, service) {
  if (service !== 'bazarr') return view.render(data, 'operations');
  const items = data.bazarr.movies.items.map(item => workbench.fileRow({ id: item.id, size: 0 },
    { kind: 'movie', id: item.id, title: item.title }, { subtitles: [], missing_subtitles: [{ code2: 'nl' }] }, 'nl'));
  return workbenchView.render({ checkedAt: data.checkedAt, kind: 'movie', targetLanguage: 'nl',
    query: { kind: 'movie' }, items, facets: workbench.summary(items), gaps: [],
    total: items.length, inventoryTotal: items.length, page: 1, pageSize: 50 }, 'subtitles');
}

function fixture() {
  const at = new Date().toISOString();
  const source = id => ({ id, state: 'available', configured: true, checkedAt: at, url: `https://${id}.example`, health: [] });
  return {
    checkedAt: at,
    plex: { ...source('plex'), movies: 160, series: 40, movieLibraries: 2, tvLibraries: 1, partial: false },
    seerr: { ...source('seerr'), requests: [{ title: 'A new film', mediaType: 'movie', status: 2, updatedAt: at }] },
    radarr: { ...source('radarr'), inventory: { total: 180, monitored: 175, missing: 20 },
      fileCoverage: { files: 160, quality: [{ label: 'Bluray 1080p', total: 100 }, { label: 'WEBDL 2160p', total: 60 }] },
      importLists: { count: 1, items: [{ name: 'Favourites', enabled: true, implementation: 'TMDb Person' }] } },
    sonarr: { ...source('sonarr'), inventory: { total: 40, monitored: 39, missingEpisodes: 8 } },
    kometa: { ...source('kometa'), latestRun: { status: 'Completed', lastActivity: '10:32' },
      definitions: { count: 4, valid: 4, invalid: 0, files: [] }, config: { libraryCount: 2, libraries: [], integrations: {} } },
    pulse: { checkedAt: at, requests: { total: 40, completed: 25, approved: 10, pending: 3, declined: 2 },
      radarr: { state: 'available', queue: { total: 2, sampled: 1, truncated: true,
        items: [{ title: 'Import needs review', blocked: true, state: 'importBlocked', progress: 100, detail: 'Check path mapping' }] },
      recent: [{ title: 'Yesterday movie', date: at }] },
      sonarr: { state: 'available', queue: { total: 0, sampled: 0, truncated: false, items: [] }, recent: [] } },
    sabnzbd: { ...source('sabnzbd'), queue: { total: 1, sampled: 1, truncated: false, state: 'Downloading', paused: false,
      kibPerSecond: 1280, remainingMiB: 640, timeLeft: '00:08:32',
      items: [{ id: 'SABnzbd_nzo_fixture', title: 'Download fixture', state: 'Downloading', progress: 65 }] },
    history: { sampled: 1, failedSample: 1, items: [{ title: 'Failed fixture', state: 'Failed', detail: 'Missing blocks', completedAt: at }] } },
    bazarr: { ...source('bazarr'), movies: { total: 1, items: [{ id: 7, title: 'Subtitle fixture', languages: ['Dutch'] }] },
      episodes: { total: 0, items: [] } },
    profilarr: { ...source('profilarr'), databases: { total: 1, items: [{ id: 8, name: 'Profile fixture', enabled: true, autoPull: false, lastSyncedAt: at }] },
      applications: { total: 1, items: [{ name: 'Radarr', type: 'radarr', enabled: true, version: 'fixture', detectedAt: at }] } },
    prowlarr: { ...source('prowlarr'), indexers: { total: 2, enabled: 1, items: [
      { id: 9, name: 'Indexer fixture', enabled: true, failureEvidenceKnown: true },
      { id: 10, name: 'Disabled fixture', enabled: false, failureEvidenceKnown: false },
    ] } },
  };
}
function extract(source, name) {
  const marker = `function ${name}(`;
  const start = source.indexOf(marker);
  assert(start >= 0, `Missing ${name}`);
  const open = source.indexOf('{', start + marker.length);
  for (let end = open + 1; end < source.length; end++) {
    if (source[end] !== '}') continue;
    const candidate = source.slice(source.slice(start - 6, start) === 'async ' ? start - 6 : start, end + 1);
    try { new vm.Script(`(${candidate})`); return candidate; } catch { /* Continue to the function boundary. */ }
  }
  throw Error(`Incomplete ${name}`);
}
function element(input) {
  const feedback = { hidden: true, dataset: {}, textContent: '' };
  const fallback = { hidden: true, dataset: { cpProviderFeedback: input.service }, textContent: '' };
  const control = { dataset: { cpMedia: JSON.stringify(input) }, setAttribute() {},
    closest: () => ({ querySelector: () => feedback }) };
  const node = { isConnected: true, attributes: {}, innerHTML: '',
    setAttribute(k, v) { this.attributes[k] = v; }, removeAttribute(k) { delete this.attributes[k]; },
    getAttribute(k) { return this.attributes[k]; },
    querySelectorAll(selector) {
      if (selector === '[data-cp-provider-feedback]') return [fallback];
      return selector === '[data-cp-media]' && this.innerHTML.includes(control.dataset.cpMedia.replace(/"/g, '&quot;')) ? [control] : [];
    },
    querySelector: () => ({ textContent: '' }),
    addEventListener(_name, listener) { this.listener = listener; },
  };
  const event = { target: { closest: selector => selector === '[data-cp-media]' ? control : null } };
  return { node, control, feedback, fallback, event };
}
async function main() {
  let checks = 0;
  async function check(name, run) { await run(); checks++; console.log('  ok ' + name); }
  await check('executive charts use measured populations, preserve zero/unknown/stale, and escape provider text', () => {
    const data = fixture();
    const overview = view.render(data);
    assert.match(overview, /160<\/strong>/);
    assert.match(overview, /Movie library items, not playable total/);
    assert.match(overview, /Radarr current movie files: 160 denominator/);
    assert.match(overview, /2 observed exceptions/);
    assert.equal((overview.match(/data-me-service=/g) || []).length, 9);
    assert(overview.indexOf('me-services') < overview.indexOf('me-kpis'));
    data.pulse.signals = { activeSessions: 2 };
    assert.match(view.render(data), /Active Plex sessions<\/dt><dd>2<\/dd>/);
    assert.match(view.render(data, 'operations'), /SABnzbd history sample outcomes/);
    data.assessment = { state: 'available', executive: { as_of: '2020-01-01T00:00:00Z',
      stale_after: '2020-01-02T00:00:00Z', items: [{ id: 'proposal', title: 'Retained proposal',
        detail: '<untrusted>', status: 'open' }] } };
    const retained = view.render(data);
    assert.match(retained, /stale or undated/);
    assert.match(retained, /&lt;untrusted&gt;/);
    assert.match(retained, /boardFollowup=openclaw-curator-presentation-media-pulse/);
    assert.doesNotMatch(overview, /data-cp-media=/);
    assert.match(view.chart('Population', [{ label: 'One', value: 0 }], 'Source now'), /measured total 0/);
    assert.doesNotMatch(view.chart('Population', [{ label: 'One', value: null }], ''), /<svg/);
    assert.doesNotMatch(view.chart('Population', [{ label: 'One', value: -1 }], ''), /<svg/);
    data.plex.movies = null;
    data.plex.partial = true;
    data.pulse.radarr.queue = null;
    data.pulse.checkedAt = '2020-01-01T00:00:00Z';
    data.sabnzbd.queue.items[0].title = '<img src=x onerror=alert(1)>';
    data.sabnzbd.url = 'javascript:alert(1)';
    assert.match(view.render(data), /Stale or undated evidence/);
    assert.match(view.render(data), /Partial read \/ lower bound/);
    assert.match(view.render(data), /measurement unavailable; unknown is not zero/);
    const operations = view.render(data, 'operations');
    assert.doesNotMatch(operations, /<img|href="javascript:/);
    assert.match(operations, /&lt;img/);
    assert.throws(() => view.render({}), /Current media evidence/);
  });
  await check('all four providers expose evidence and only supported exact-target controls, no bulk or disabled mutations', () => {
    const operations = view.render(fixture(), 'operations');
    for (const service of ['SABnzbd', 'Bazarr', 'Profilarr', 'Prowlarr', 'Radarr', 'Sonarr', 'Seerr']) assert(operations.includes(service));
    for (const operation of ['pause-download', 'sync-database', 'test-indexer']) assert(operations.includes(operation));
    assert.match(operations, /data-kmt-open-tab="subtitles"/);
    assert.doesNotMatch(operations, /search-movie-subtitles/);
    assert.equal((operations.match(/data-cp-media=/g) || []).length, 3);
    assert.match(operations, /1,280 KiB\/s/);
    assert.match(operations, /640 MiB/);
    assert.match(operations, /65% downloaded/);
    assert.match(operations, /1 failed in latest 1/);
    assert.match(operations, /failure evidence unavailable/);
    assert.match(operations, /Enablement is not reachability/);
    assert.match(operations, /Backlog counts follow Bazarr language profiles/);
    assert.match(operations, /first 6 shown/);
    assert.match(operations, /Import lists \/ 1/);
    assert.doesNotMatch(operations, /search-episode|grab-indexer|delete-download|data-cp-job/);
    for (const match of operations.matchAll(/<button[^>]*>/g)) {
      assert.match(match[0], /aria-label="[^"]+"/);
      assert.match(match[0], /title="[^"]+"/);
    }
  });
  await check('main Media reuses repaired confirmations/CSRF/receipts, retains feedback on remount and never retries writes', async () => {
    const cases = [
      ['sabnzbd', 'pause-download', 'SABnzbd_nzo_fixture', 'observed'],
      ['bazarr', 'search-movie-subtitles', 7, 'acknowledged'],
      ['profilarr', 'sync-database', 8, 'queued'],
      ['prowlarr', 'test-indexer', 9, 'tested'],
    ];
    for (const [service, operation, id, result] of cases) {
      const input = { service, operation, id };
      const target = element(input);
      const data = fixture();
      const scope = {};
      let posts = 0;
      let reads = 0;
      let release;
      const fetchImpl = async (url, init) => {
        if (init.method !== 'POST') { reads++; return { ok: true, json: async () => data }; }
        posts++;
        assert.equal(url, '/api/curator/media/action');
        assert.equal(init.headers['X-CSRF-Token'], 'fixture-csrf');
        assert.deepEqual(JSON.parse(init.body), { ...input, confirm: true });
        await new Promise(resolve => { release = resolve; });
        return { ok: true, json: async () => ({ ...input, result, message: 'Fixture receipt, not completion.' }) };
      };
      const options = { scope, initialData: data, renderView: value => renderControls(value, service),
        csrfToken: async () => 'fixture-csrf', confirmImpl: () => true, fetchImpl };
      await controller.mount(target.node, options);
      assert.equal(reads, 0, 'Initial snapshot must not trigger duplicate reads');
      const pending = target.node.listener(target.event);
      await new Promise(resolve => setImmediate(resolve));
      assert.equal(target.feedback.dataset.state, 'pending');
      assert.equal(target.control.disabled, true);
      await target.node.listener(target.event);
      release();
      await pending;
      assert.equal(posts, 1);
      assert.equal(target.feedback.dataset.state, 'accepted');
      assert.match(target.feedback.textContent, /not completion/);
      const remount = element(input);
      await controller.mount(remount.node, options);
      assert.equal(remount.control.disabled, true);
      assert.match(remount.feedback.textContent, /not completion/);
      await remount.node.listener(remount.event);
      assert.equal(posts, 1);
      const filtered = element(input);
      await controller.mount(filtered.node, { ...options, scope: {}, actionScope: scope });
      assert.equal(filtered.control.disabled, true, 'Changing evidence filters cannot authorize a duplicate write');
      await filtered.node.listener(filtered.event);
      assert.equal(posts, 1);
      if (service === 'bazarr') {
        data.bazarr.movies.items = [];
        await controller.mount(remount.node, options);
        assert.equal(remount.fallback.hidden, false);
        assert.match(remount.fallback.textContent, /not completion/);
      }
    }
    for (const authorized of [false, true]) {
      const target = element({ service: 'bazarr', operation: 'search-movie-subtitles', id: 7 });
      let posts = 0;
      await controller.mount(target.node, { scope: {}, initialData: fixture(), renderView: value => renderControls(value, 'bazarr'),
        csrfToken: async () => authorized ? 'fixture-csrf' : '', confirmImpl: () => true,
        fetchImpl: async () => { posts++; throw Error('Fixture uncertain write'); } });
      await target.node.listener(target.event);
      await target.node.listener(target.event);
      assert.equal(posts, authorized ? 1 : 0);
      assert.equal(target.feedback.dataset.state, 'error');
      assert.match(target.feedback.textContent, /No automatic retry/);
    }
    const target = element({ service: 'bazarr', operation: 'search-movie-subtitles', id: 7 });
    await controller.mount(target.node, { scope: {}, initialData: fixture(), renderView: value => renderControls(value, 'bazarr'),
      confirmImpl: () => false, fetchImpl: async () => { throw Error('Declined action must not fetch'); } });
    await target.node.listener(target.event);
    assert.equal(target.feedback.hidden, true);
  });
  await check('all Media tabs share status enhancement without changing protected layouts or action-controller boundaries', () => {
    const app = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'app.js'), 'utf8');
    for (const tab of ['galaxy', 'people', 'separators', 'configuration', 'yaml', 'run', 'docs', 'activity', 'overview', 'operations']) {
      const panel = { innerHTML: '', querySelector: () => ({}) };
      let mounts = 0;
      let enhancements = 0;
      let statuses = 0;
      const root = { querySelectorAll: () => [], querySelector: () => panel };
      const state = { tab, overview: fixture() };
      vm.runInNewContext(`(${extract(app, 'kometaPaint')})()`, {
        document: { querySelectorAll: () => [root] }, kometaState: state,
        kometaRenderPanel: () => '<section>Original panel</section>', frostCsrfToken: () => '',
        window: { SNFXCuratorPulse: { mount: () => { mounts++; } },
          SNFXMediaExecutive: { enhanceStatuses: () => { statuses++; }, enhance: () => { enhancements++; } } },
      });
      assert.equal(statuses, 1, tab + ' must enhance its explicit status fields');
      if (['galaxy', 'people', 'separators'].includes(tab)) {
        assert.equal(panel.innerHTML, '<section>Original panel</section>');
        assert.equal(mounts + enhancements, 0);
      } else if (['overview', 'operations'].includes(tab)) assert.equal(mounts, 1);
      else { assert.match(panel.innerHTML, /media-executive me-workspace/); assert.equal(enhancements, 1); }
    }
    const css = fs.readFileSync(path.join(__dirname, '..', 'public', 'css', 'media-executive.css'), 'utf8');
    const selectors = css.replace(/@keyframes\s+me-status-\w+\s*\{(?:[^{}]*\{[^{}]*\})*\s*\}/g, '')
      .replace(/@media[^{]*\{/g, '').match(/[^{}]+(?=\{)/g);
    assert(selectors.length > 50);
    for (const selector of selectors) for (const part of selector.split(',')) {
      assert(part.trim().startsWith('.media-executive') || part.trim().startsWith('.custom-body--kometa .me-status'), part);
    }
    assert.doesNotMatch(css, /:root|!important|kmt-galaxy|kmt-poster|kmt-person/);
    assert.doesNotMatch(css, /(?:^|[;{])\s*--(?:muted|text|bg)\s*:/, 'Media must not shadow shared theme tokens');
    assert.match(css, /prefers-reduced-motion: reduce/);
    assert.match(css, /\.me-status-icon \{ animation: none;/);
    const reducedMotion = css.match(/@media \(prefers-reduced-motion: reduce\) \{([\s\S]*?)\n\}/);
    assert(reducedMotion, 'Status motion must have a reduced-motion override');
    const stoppedSelectors = new Set([...reducedMotion[1].matchAll(/([^{}]+)\{[^{}]*animation: none;/g)]
      .flatMap(rule => rule[1].split(',').map(selector => selector.trim())));
    for (const rule of css.replace(reducedMotion[0], '').matchAll(/([^{}]+)\{[^{}]*animation: me-status-[^;]+;/g)) {
      for (const selector of rule[1].split(',').map(value => value.trim())) {
        assert(stoppedSelectors.has(selector),
          'Reduced motion must override the exact animated selector specificity: ' + selector);
      }
    }
    for (const [state, kind] of [['running', 'active'], ['accepted', 'complete'], ['failed', 'warning'], ['review', 'waiting']]) {
      const markup = view.status(state, '<' + state + '>');
      assert.match(markup, new RegExp('data-status="' + kind + '"'));
      assert.match(markup, /aria-hidden="true"/);
      assert(markup.includes('&lt;' + state + '&gt;'));
    }
    const indicators = [
      { textContent: 'Running <fixture>', dataset: { mediaState: 'running' } },
      { textContent: 'Invalid PNG', dataset: { mediaState: 'invalid' } },
      { textContent: 'Paused', dataset: {} },
    ].map(indicator => ({ ...indicator, classList: { contains: () => false } }));
    view.enhanceStatuses({ querySelectorAll: () => indicators });
    assert.match(indicators[0].innerHTML, /data-status="active"/);
    assert.match(indicators[0].innerHTML, /Running &lt;fixture&gt;/);
    assert.match(indicators[1].innerHTML, /data-status="warning"/);
    assert.match(indicators[2].innerHTML, /data-status="waiting"/);
    let click;
    let jobsRead = 0;
    const state = { tab: 'overview', jobs: null };
    const wire = vm.runInNewContext(`(${extract(app, 'kometaWire')})`, {
      kometaState: state, kometaPaint() {}, kometaLoadJobs() { jobsRead++; },
    });
    wire({ addEventListener(name, listener) { if (name === 'click') click = listener; } });
    click({ target: { closest: selector => selector === '[data-kmt-open-tab]' ? { dataset: { kmtOpenTab: 'run' } } : null } });
    assert.equal(state.tab, 'run');
    assert.equal(jobsRead, 1, 'Overview job shortcut must load actual job history, not render an unread empty list');
  });
  console.log(`Media executive: ${checks} checks passed.`);
}
if (require.main === module) main().catch(error => { console.error(error); process.exitCode = 1; });
module.exports = { fixture, extract };
