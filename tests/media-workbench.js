'use strict';

const assert = require('node:assert/strict');
const workbench = require('../lib/mediaWorkbench');
const view = require('../public/js/media-workbench');
const fs = require('node:fs');
const path = require('node:path');
const devices = require('../apps/media-worker/devices');
const executive = require('../public/js/media-executive');

const integrations = {
  mediaSubtitleLanguage: 'nl',
  radarrUrl: 'https://radarr.example', radarrApiKey: 'fixture-radarr-key',
  sonarrUrl: 'https://sonarr.example', sonarrApiKey: 'fixture-sonarr-key',
  bazarrUrl: 'https://bazarr.example', bazarrApiKey: 'fixture-bazarr-key',
};
const file = (id, info = {}) => ({ id, size: 3 * 1024 ** 3, path: '/private/source.mkv',
  mediaInfo: { videoCodec: 'h264', resolution: '1920x1080', videoBitDepth: 8,
    videoBitrate: 0, audioLanguages: 'eng/dut', subtitles: 'eng/dut', ...info } });
const track = (code2, extra = {}) => ({ code2, forced: false, hi: false,
  path: '/private/subtitle.srt', ...extra });

async function main() {
  let checks = 0;
  async function check(name, run) {
    await run();
    checks++;
    console.log('  ok ' + name);
  }
  await check('subtitle coverage separates full, forced-only, HI-only, absent and unknown; routes do not invent sync', () => {
    const coverage = tracks => workbench.subtitleEvidence({ subtitles: tracks }, 'nl');
    assert.equal(coverage([track('nl')]).state, 'present');
    assert.equal(coverage([track('nl')]).route, 'available');
    assert.equal(coverage([track('nl', { forced: true })]).state, 'missing');
    assert.equal(coverage([track('nl', { hi: true })]).state, 'hi-only');
    assert.equal(coverage([track('nl', { hi: true })]).route, 'clean');
    assert.equal(coverage([track('en')]).route, 'translate');
    assert.equal(coverage([track('en', { path: null, embedded_track_id: 0 })]).route, 'inspect-embedded');
    assert.equal(coverage([]).route, 'search');
    assert.equal(workbench.subtitleEvidence(null, 'nl').state, 'unknown');
    assert.throws(() => coverage([{ code2: 'nl' }]), /invalid subtitle tracks/);
    assert(!JSON.stringify(coverage([track('nl')])).includes('/private'));
  });
  await check('technical metadata preserves unknown and zero without inventing estimates or device assumptions', () => {
    const row = workbench.fileRow(file(4, { videoCodec: 'h265', videoDynamicRangeType: 'DV HDR10' }),
      { kind: 'movie', id: 2, title: '<title>', year: 2020 }, null, 'nl');
    assert.equal(row.codec, 'hevc');
    assert.equal(row.bitrate, null);
    assert.deepEqual(row.audio, ['en', 'nl']);
    assert.equal(row.advice.operation, 'inspect-dv');
    assert.equal(row.advice.executable, false);
    assert.equal(row.subtitles.state, 'unknown');
    assert(!JSON.stringify(row).includes('/private'));
    assert(!JSON.stringify(row).includes('saving'));
    assert.equal(workbench.advice({ codec: 'h264', bitDepth: 10 }).operation, 'compatibility');
    assert.equal(workbench.advice({ codec: 'vc1' }).operation, 'compatibility');
    assert.equal(workbench.advice({ codec: null }).operation, 'inspect');
  });
  await check('configured player assumptions distinguish direct/audio/video/remux, retain unknowns and never pretend to observe playback', () => {
    const profile = { name: 'Synthetic player', containers: ['mkv', 'mp4'], videoCodecs: ['h264'],
      audioCodecs: ['aac'], dynamicRanges: ['SDR'], dvProfiles: [], maxWidth: 1920, maxHeight: 1080,
      maxBitDepth: 8, maxChannels: 2, maxFps: 60, maxBitrate: null, bitmapSubtitles: false };
    const targets = devices.profiles([profile]);
    const row = { codec: 'h264', resolution: '1920x1080', bitDepth: 8, fps: 24, dynamicRange: 'SDR',
      container: 'matroska,webm', audioCodec: 'aac', audioChannels: 2, subtitles: { tracks: [] } };
    const predict = extra => devices.predict({ ...row, ...extra }, targets)[0];
    assert.equal(predict({}).verdict, 'direct');
    assert.equal(predict({ audioCodec: 'flac' }).verdict, 'audio');
    assert.equal(predict({ codec: 'hevc' }).verdict, 'video');
    assert.equal(predict({ container: 'asf' }).verdict, 'remux');
    assert.equal(predict({ dynamicRange: null }).verdict, 'unknown');
    assert.equal(predict({ audioChannels: null }).verdict, 'unknown');
    assert.equal(predict({ dynamicRange: null, audioCodec: 'flac' }).verdict, 'unknown');
    assert.equal(predict({ subtitles: { tracks: [{ text: false }] } }).conditions.length, 1);
    assert.deepEqual(devices.predict(row, devices.profiles()), [], 'No profile never becomes universal direct play');
    for (const invalid of [null, [{}], [{ ...profile, maxHeight: 0 }], [{ ...profile, maxBitrate: 'unlimited' }],
      [{ ...profile, name: {} }], [profile, { ...profile, name: profile.name + ' ' }],
      [{ ...profile, audioCodecs: ['aac', 'aac'] }], [{ ...profile, endpoint: 'arbitrary' }]]) {
      assert.throws(() => devices.profiles(invalid), /capability profiles/);
    }
    const rows = Array.from({ length: 60 }, (_, index) => ({ ...workbench.fileRow(file(index + 1),
      { kind: 'movie', id: index + 1, title: 'Synthetic ' + index }, null, 'nl'),
    devicePredictions: [predict(index === 59 ? { codec: 'hevc' } : {})] }));
    const result = workbench.pageSnapshot({ items: rows }, workbench.validateQuery({}));
    assert.equal(result.items.length, 50);
    assert.deepEqual(result.facets.devices[0].counts, { direct: 59, video: 1 }, 'Graph covers the complete filtered population');
    assert.deepEqual(require('../lib/curatorServices').applyIntegrationUpdates({}, { mediaDeviceProfiles: [profile] }).mediaDeviceProfiles, targets);
  });
  await check('filesystem recommendations reuse conservative cleanup plans, expose additional passes and never infer original audio', () => {
    const metadata = require('../apps/media-worker/metadata');
    const item = { id: 'a'.repeat(64), root: 1, title: 'Synthetic probe', sizeBytes: 5 * 1024 ** 3, sidecars: [],
      facts: { codec: 'hevc', width: 1920, height: 1080, bitDepth: 8, dynamicRange: 'SDR', durationSeconds: 100,
        audio: [{ index: 1, codec: 'aac', language: 'en', original: true, bitrate: 128000 },
          { index: 2, codec: 'aac', language: 'fr', bitrate: 128000 }],
        subtitles: [{ index: 3, codec: 'subrip', language: 'en', source: 'embedded', text: true,
          title: 'Downloaded by fixture' }] } };
    const row = metadata.catalogueRow(item, 'nl', [], ['en', 'nl']);
    assert.equal(row.advice.operation, 'remuxclean');
    assert.equal(row.cleanup.dropAudio, 1);
    assert.equal(row.cleanup.rename, 1);
    assert.equal(row.cleanup.knownAudioBytes, 1600000);
    const additional = metadata.catalogueRow({ ...item, facts: { ...item.facts, codec: 'h264' } }, 'nl', [], ['en', 'nl']);
    assert.equal(additional.advice.operation, 'compression');
    assert.deepEqual(additional.advice.also, ['remuxclean']);
    const unknown = metadata.catalogueRow({ ...item, facts: { ...item.facts,
      audio: item.facts.audio.map(({ original, ...track }) => track) } }, 'nl', [], ['en']);
    assert.equal(unknown.cleanup.dropAudio, 0);
    assert.equal(unknown.cleanup.audioRetention, 'all-original-unknown');
    const markup = view.render({ kind: 'movie', query: workbench.validateQuery({}),
      checkedAt: new Date().toISOString(), targetLanguage: 'nl', facets: workbench.summary([row]),
      items: [row], total: 1, inventoryTotal: 1, page: 1, pageSize: 50 }, 'optimize');
    assert.match(markup, /Removed audio payload/);
    assert.equal(metadata.matches(row, workbench.validateQuery({ candidate: 'remuxclean' })), true);
  });
  await check('HEVC planning estimates reduce only the metadata-derived video portion, not copied tracks', () => {
    const row = workbench.fileRow({ ...file(4, { runTime: '1:00:00', videoBitrate: 8000000, videoDynamicRange: 'SDR' }), size: 5000000000 },
      { kind: 'movie', id: 2, title: 'Estimate' }, null, 'nl');
    const { minPercent, maxPercent, ...bytes } = row.estimate;
    assert.deepEqual(bytes, { available: true, conditionalOnSdr: false, minBytes: 720000000, maxBytes: 1440000000,
      outputMinBytes: 3560000000, outputMaxBytes: 4280000000 });
    assert(Math.abs(minPercent - 14.4) < 0.000001);
    assert(Math.abs(maxPercent - 28.8) < 0.000001);
    const facets = workbench.summary([row, { ...row, estimate: { available: false, reason: 'Bitrate unavailable' } }]);
    assert.deepEqual(facets.estimates, { files: 1, conditionalFiles: 0, minBytes: 720000000, maxBytes: 1440000000 });
    assert.deepEqual(workbench.summary([]).estimates, { files: 0, conditionalFiles: 0, minBytes: null, maxBytes: null });
  });
  await check('unsupported, incomplete and inconsistent metadata never becomes a zero or guessed saving', () => {
    const estimate = (info, size = 5000000000) => workbench.fileRow({
      ...file(4, { runTime: '1:00:00', videoBitrate: 8000000, videoDynamicRange: 'SDR', ...info }), size,
    }, { kind: 'movie', id: 2 }, null, 'nl').estimate;
    for (const info of [{ videoCodec: 'hevc' }, { resolution: '7680x4320' },
      { videoDynamicRangeType: 'DV HDR10' }, { videoDynamicRange: 'HDR' }, { videoBitDepth: 10 }, { videoBitDepth: 0 },
      { videoBitrate: 0 }, { videoBitrate: 100000000 }, { runTime: '' }, { runTime: '0:00:00' },
      { runTime: '1:99:00' }, { runTime: '49:00:00' }, { resolution: '1080p' }, { resolution: '0x0' }]) {
      const value = estimate(info);
      assert.equal(value.available, false);
      assert.equal(value.minBytes, undefined);
      assert.equal(typeof value.reason, 'string');
    }
    assert.equal(estimate({}, 0).available, false);
    assert.equal(estimate({ runTime: '01:00:00.500' }).available, true);
    assert.equal(estimate({ resolution: '3840x2160' }).available, true);
  });
  await check('unreported SDR metadata produces a conditional scenario, never an inferred SDR fact', () => {
    const row = workbench.fileRow({ ...file(4, { runTime: '1:00:00', videoBitrate: 8000000 }), size: 5000000000 },
      { kind: 'movie', id: 2, title: 'Unreported dynamic range' }, null, 'nl');
    assert.equal(row.dynamicRange, null);
    assert.equal(row.estimate.available, true);
    assert.equal(row.estimate.conditionalOnSdr, true);
    const facets = workbench.summary([row]);
    assert.equal(facets.estimates.conditionalFiles, 1);
    const markup = view.render({ kind: 'movie', query: workbench.validateQuery({}),
      checkedAt: new Date().toISOString(), targetLanguage: 'nl', facets,
      items: [row], total: 1, inventoryTotal: 1, page: 1, pageSize: 50 }, 'optimize');
    assert.match(markup, /14&ndash;29% \/ SDR unverified/);
    assert.match(markup, /1 files; 1 SDR unverified/);
    assert.match(markup, /Conditional on SDR: the provider has not reported dynamic range/);
    assert.match(markup, /worker must independently verify the source before encoding/);
  });
  await check('query allowlist rejects array injection, invalid identities, excessive pages and arbitrary paths', () => {
    for (const input of [{ kind: ['movie'] }, { path: '/private' }, { kind: 'episode' },
      { kind: 'movie', seriesId: '4' }, { page: '0' }, { page: '401' }, { q: 'a'.repeat(121) },
      { kind: 'episode', seriesId: '../2' }, { sort: 'arbitrary-sql' }]) {
      assert.throws(() => workbench.validateQuery(input), { code: 'MEDIA_INVALID_INPUT' });
    }
    assert.equal(workbench.validateQuery({ kind: 'episode', seriesId: '14' }).seriesId, 14);
  });
  await check('advanced metadata filters, route stages, facets and ascending numeric sorts preserve unknowns and reject invalid bounds', () => {
    const make = (id, info, subtitles) => workbench.fileRow(file(id, {
      runTime: '01:00:00', videoBitrate: 5000000, audioCodec: 'aac', audioChannels: 5.1,
      videoFps: 23.976, videoDynamicRange: 'SDR', ...info,
    }), { kind: 'episode', id, libraryId: 7, seasons: [2], title: 'Fixture ' + id }, { subtitles }, 'nl');
    const first = make(1, {}, [track('en', { path: null, embedded_track_id: 0 })]);
    const second = make(2, { videoCodec: 'hevc', videoBitrate: 7000000 }, [track('nl')]);
    const snapshot = { items: [first, second] };
    const selection = workbench.pageSnapshot(snapshot, workbench.validateQuery({
      resolution: '1920x1080', hdr: 'SDR', container: 'mkv', audioLanguage: 'en',
      audioCodec: 'aac', audioChannels: '5.1', subtitleLanguage: 'en', trackSource: 'embedded',
      stage: 'extract', season: '2', sizeMin: '2', sizeMax: '4', bitrateMin: '4', bitrateMax: '6',
      durationMin: '50', savingMin: '0.1',
    }));
    assert.deepEqual(selection.items.map(row => row.fileId), [1]);
    assert.equal(first.subtitlePlan.sourceLanguage, 'en');
    assert.deepEqual(first.subtitlePlan.steps, ['extract', 'translate', 'sync']);
    assert.equal(selection.facets.dimensions.audioChannels[0].label, '5.1');
    assert.equal(workbench.pageSnapshot(snapshot, workbench.validateQuery({ sort: 'bitrate', direction: 'asc' })).items[0].fileId, 1);
    assert.equal(workbench.pageSnapshot(snapshot, workbench.validateQuery({ sort: 'bitrate' })).items[0].fileId, 2);
    const bitmap = make(3, {}, [track('nl', { path: null, embedded_track_id: 0, bitmap: true })]);
    assert.equal(bitmap.subtitlePlan.tool, 'none', 'Target-language audio must not become an automatic transcription suggestion');
    const englishAudio = { ...bitmap, audio: ['en'] };
    assert.equal(workbench.subtitlePlan(englishAudio.subtitles, englishAudio.audio, 'nl').tool, 'transcribe');
    for (const invalid of [{ sizeMin: '5', sizeMax: '2' }, { bitrateMin: '-1' },
      { audioChannels: '33' }, { stage: 'shell' }, { group: '../directory' }, { source: 'arbitrary-root' }, { hdr: ['SDR'] }]) {
      assert.throws(() => workbench.validateQuery(invalid), { code: 'MEDIA_INVALID_INPUT' });
    }
  });
  await check('Admin target language is instance-scoped, validated and preserved independently of existing provider credentials', () => {
    const { applyIntegrationUpdates } = require('../lib/curatorServices');
    assert.deepEqual(applyIntegrationUpdates({ bazarrApiKey: 'fixture' }, { mediaSubtitleLanguage: ' NL ' }),
      { bazarrApiKey: 'fixture', mediaSubtitleLanguage: 'nl' });
    for (const mediaSubtitleLanguage of [null, ['nl'], 'dutch', 'n1', '<>']) {
      assert.throws(() => applyIntegrationUpdates({}, { mediaSubtitleLanguage }), { code: 'CURATOR_INVALID_INPUT' });
    }
    assert.equal(applyIntegrationUpdates({ mediaSubtitleLanguage: 'nl' }, {}).mediaSubtitleLanguage, 'nl');
    assert.equal(applyIntegrationUpdates({}, { mediaSubtitleLanguage: '' }).mediaSubtitleLanguage, '');
    const persistence = require('../lib/instanceSettingsPersistence');
    const fakeCrypto = { encrypt: value => 'enc:' + '0'.repeat(24) + ':' + '0'.repeat(32) + ':' + Buffer.from(value).toString('hex'),
      isEncrypted: value => value.startsWith('enc:') };
    const saved = persistence.protectSettings({ integrations: { mediaSubtitleLanguage: 'nl' } }, fakeCrypto);
    assert.equal(saved.settings.integrations.mediaSubtitleLanguage, 'nl');
  });
  await check('authenticated workbench route keeps queries bounded, returns explicit failures and never publishes cacheable evidence', async () => {
    const source = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    const start = source.indexOf("app.get('/api/curator/workbench'");
    const end = source.indexOf('const curatorMediaActionsPending', start);
    assert(start >= 0 && end > start);
    let handler, runs = 0;
    const requireAuth = () => {};
    const setup = new Function('app', 'requireAuth', 'normalizeSettingsStore', 'readJSON',
      'defaultIntegrations', 'mediaWorkbench', 'logger', source.slice(start, end));
    setup({ get(route, auth, run) {
      assert.equal(route, '/api/curator/workbench');
      assert.equal(auth, requireAuth);
      handler = run;
    } }, requireAuth, value => ({ settings: value }), () => ({ integrations }), () => ({}),
    { inspect: async (query, settings) => {
      runs++;
      assert.equal(settings.mediaSubtitleLanguage, 'nl');
      workbench.validateQuery(query);
      return { marker: 'provider-evidence' };
    } }, { warn() {} });
    const headers = {};
    const response = { set(key, value) { headers[key] = value; return this; },
      json(value) { this.body = value; return this; }, status(value) { this.code = value; return this; } };
    await handler({ query: {} }, response);
    assert.equal(response.body.marker, 'provider-evidence');
    assert.equal(headers['Cache-Control'], 'no-store, private');
    assert.equal(headers.Vary, 'Cookie');
    await handler({ query: { pathname: '/arbitrary' } }, response);
    assert.equal(response.code, 400);
    assert.match(response.body.error, /supported media/);
    assert.equal(runs, 2);
  });
  await check('movie inventory joins by exact provider identity, filters/paginates and caches on demand without extra calls', async () => {
    const calls = [];
    const read = async (config, pathname) => {
      calls.push(config.id + pathname);
      if (config.id === 'radarr') return [
        { id: 1, title: 'Same title', hasFile: true, movieFile: file(11) },
        { id: 2, title: 'Same title', hasFile: true, movieFile: file(12, { videoCodec: 'h265' }) },
        { id: 3, title: 'Without file', hasFile: false },
      ];
      return { total: 1, data: [{ radarrId: 2, subtitles: [track('nl')] }] };
    };
    const service = workbench.createWorkbench({ read });
    const first = await service.inspect({}, integrations, {});
    assert.equal(first.total, 2);
    assert.equal(first.items[0].subtitles.state, 'unknown');
    assert.equal(first.items[1].subtitles.state, 'present');
    assert.equal(first.facets.measuredBytes, 6 * 1024 ** 3);
    assert.equal(first.facets.knownSizes, 2);
    assert.equal(calls.length, 2);
    const review = await service.inspect({ review: '1' }, integrations, {});
    assert.equal(review.total, 1);
    assert.equal(review.items[0].providerId, 1);
    assert.equal(review.facets.files, 1);
    assert.equal(calls.length, 2);
    const filtered = await service.inspect({ codec: 'hevc', subtitle: 'present' }, integrations, {});
    assert.equal(filtered.total, 1);
    assert.equal(filtered.items[0].providerId, 2);
    assert.equal(filtered.inventoryTotal, 2);
    assert.equal(calls.length, 2);
    await service.inspect({}, { ...integrations, bazarrApiKey: 'rotated-key' }, {});
    assert.equal(calls.length, 4);
    assert(!JSON.stringify(first).includes('fixture-'));
  });
  await check('Bazarr gaps remain explicit and discard partial/duplicated pages, not fabricated NL coverage', async () => {
    const service = workbench.createWorkbench({ read: async config => config.id === 'radarr'
      ? [{ id: 1, hasFile: true, movieFile: file(2) }]
      : { total: 2, data: [{ radarrId: 1, subtitles: [track('nl')] }] } });
    const value = await service.inspect({}, integrations, {});
    assert.equal(value.state, 'degraded');
    assert.equal(value.items[0].subtitles.state, 'unknown');
    assert.match(value.gaps[0], /pagination/);
    const empty = workbench.createWorkbench({ read: async config => config.id === 'radarr' ? [] : { total: 0, data: [] } });
    const zero = await empty.inspect({}, integrations, {});
    assert.equal(zero.total, 0);
    assert.equal(zero.facets.measuredBytes, 0);
    assert.equal(zero.state, 'available');
  });
  await check('television is demand-driven per series, groups physical episode files and never searches by title', async () => {
    const calls = [];
    const service = workbench.createWorkbench({ read: async (config, pathname) => {
      calls.push(config.id + pathname);
      if (pathname === '/api/v3/series') return [{ id: 5, title: 'Series', statistics: { episodeFileCount: 1 } }];
      if (pathname === '/api/v3/series/5') return { id: 5, title: 'Series' };
      if (pathname.startsWith('/api/v3/episodefile?')) return [{ ...file(7), seriesId: 5 }];
      if (pathname.startsWith('/api/v3/episode?')) return [{ id: 8, seriesId: 5, episodeFileId: 7, seasonNumber: 1, episodeNumber: 2 }];
      if (pathname.startsWith('/api/episodes?')) return { data: [{ sonarrEpisodeId: 8, subtitles: [track('nl')] }] };
      throw Error('Unexpected read');
    } });
    const series = await service.inspect({ kind: 'series' }, integrations, {});
    assert.equal(series.total, 1);
    assert.equal(calls.length, 1);
    const episodes = await service.inspect({ kind: 'episode', seriesId: '5' }, integrations, {});
    assert.equal(episodes.total, 1);
    assert.equal(episodes.items[0].title, 'Series / S01E02');
    assert.equal(episodes.items[0].providerId, 8);
    assert.equal(episodes.items[0].subtitles.state, 'present');
    assert.equal(calls.length, 5);
  });
  await check('missing language policy and malformed successful responses fail rather than report an empty healthy library', async () => {
    await assert.rejects(workbench.createWorkbench().inspect({}, {}, {}), { code: 'MEDIA_UNCONFIGURED' });
    const service = workbench.createWorkbench({ read: async config => config.id === 'radarr' ? {} : { total: 0, data: [] } });
    await assert.rejects(service.inspect({}, integrations, {}), /invalid inventory/);
  });
  await check('a failed primary inventory aborts its concurrent reads instead of leaving provider work in the background', async () => {
    let cancelled = false;
    const service = workbench.createWorkbench({ read: async (config, _pathname, { signal }) => {
      if (config.id === 'radarr') throw Error('Primary unavailable');
      return new Promise((_resolve, reject) => signal.addEventListener('abort', () => {
        cancelled = true;
        reject(Error('Cancelled'));
      }, { once: true }));
    } });
    await assert.rejects(service.inspect({}, integrations, {}), /Primary unavailable/);
    assert.equal(cancelled, true);
  });
  await check('multi-episode files never infer full coverage from only one matching episode', async () => {
    const service = workbench.createWorkbench({ read: async (_config, pathname) => {
      if (pathname === '/api/v3/series/5') return { id: 5, title: 'Two episodes' };
      if (pathname.startsWith('/api/v3/episodefile?')) return [{ ...file(7), seriesId: 5 }];
      if (pathname.startsWith('/api/v3/episode?')) return [1, 2].map(episodeNumber =>
        ({ id: episodeNumber, seriesId: 5, episodeFileId: 7, seasonNumber: 1, episodeNumber }));
      return { data: [{ sonarrEpisodeId: 1, subtitles: [track('nl')] }, { sonarrEpisodeId: 2, subtitles: [] }] };
    } });
    const data = await service.inspect({ kind: 'episode', seriesId: '5' }, integrations, {});
    assert.equal(data.total, 1);
    assert.equal(data.items[0].subtitles.state, 'unknown');
    assert.equal(data.items[0].providerId, null);
  });
  await check('invalid episode subtitle identities discard the full response instead of retaining a healthy-looking partial map', async () => {
    const service = workbench.createWorkbench({ read: async (_config, pathname) => {
      if (pathname === '/api/v3/series/5') return { id: 5, title: 'Series' };
      if (pathname.startsWith('/api/v3/episodefile?')) return [{ ...file(7), seriesId: 5 }];
      if (pathname.startsWith('/api/v3/episode?')) {
        return [{ id: 8, seriesId: 5, episodeFileId: 7, seasonNumber: 1, episodeNumber: 2 }];
      }
      return { data: [1, 2].map(() => ({ sonarrEpisodeId: 8, subtitles: [track('nl')] })) };
    } });
    const data = await service.inspect({ kind: 'episode', seriesId: '5' }, integrations, {});
    assert.equal(data.state, 'degraded');
    assert.match(data.gaps.join(' '), /identities/);
    assert.equal(data.items[0].subtitles.state, 'unknown');
  });
  await check('workbench controller delegates existing action receipts but supplies its own bounded read and scope per selection', async () => {
    const handlers = {};
    const element = { isConnected: true, addEventListener: (name, handler) => { handlers[name] = handler; } };
    const reads = [], scopes = [];
    const state = { query: { kind: 'movie', page: '1', review: '1' }, repaint: () => { state.paints++; }, paints: 0 };
    const controller = view.createController({
      fetchImpl: async (url, options) => {
        reads.push({ url, options });
        return { ok: true, json: async () => ({ marker: 'owned-loader' }) };
      },
      pulse: { mount: async (_element, options) => {
        scopes.push(options.scope);
        assert.deepEqual(await options.loadEvidence(), { marker: 'owned-loader' });
        assert.equal(typeof options.renderView, 'function');
      } },
    });
    await controller.mount(element, { state });
    assert.equal(state.query.review, undefined);
    assert.equal(reads[0].url, '/api/curator/workbench?kind=movie&page=1');
    assert.equal(reads[0].options.cache, 'no-store');
    assert.equal(reads[0].options.credentials, 'same-origin');
    assert.equal(reads[0].options.redirect, 'error');
    assert(reads[0].options.signal instanceof AbortSignal);
    await controller.mount(element, { state, tab: 'optimize' });
    assert.equal(state.query.review, '1');
    assert.notEqual(scopes[0], scopes[1]);
    handlers.click({ target: { closest: selector => selector === '[data-mw-series]' ? { dataset: { mwSeries: '5' } } : null } });
    assert.deepEqual(state.query, { kind: 'episode', seriesId: '5', page: '1', review: '1' });
    assert.equal(state.paints, 1);
    await controller.mount(element, { state, tab: 'subtitles' });
    assert.equal(state.query.review, undefined);
    assert.notEqual(scopes[1], scopes[2]);
    const evidence = { hidden: true };
    const attributes = { 'aria-label': 'Show details: Fixture' };
    const toggle = { closest: () => ({ querySelector: () => evidence }),
      getAttribute: name => attributes[name], setAttribute: (name, value) => { attributes[name] = value; } };
    const event = { target: { closest: selector => selector === '[data-mw-details]' ? toggle : null } };
    handlers.click(event);
    assert.equal(evidence.hidden, false);
    assert.equal(attributes['aria-expanded'], 'true');
    assert.equal(attributes['aria-label'], 'Hide details: Fixture');
    handlers.click(event);
    assert.equal(evidence.hidden, true);
    assert.equal(attributes['aria-expanded'], 'false');
    assert.equal(state.paints, 1, 'Detail toggles must not refresh providers or submit work');
  });
  await check('shared controller actually uses workbench evidence and removes stale content when an explicit refresh fails', async () => {
    const pulse = require('../public/js/curator-pulse');
    let reads = 0, fail = false, listener;
    const node = { isConnected: true, attributes: {}, innerHTML: '',
      addEventListener(_name, run) { listener = run; },
      setAttribute(key, value) { this.attributes[key] = value; },
      getAttribute(key) { return this.attributes[key]; },
      removeAttribute(key) { delete this.attributes[key]; },
      querySelectorAll() { return []; } };
    await pulse.mount(node, { scope: {}, renderView: data => `<p>${data.marker}</p>`,
      fetchImpl: async () => { throw Error('Must not fetch unrelated Media Pulse evidence'); },
      loadEvidence: async () => {
        reads++;
        if (fail) throw Error('Fixture refresh unavailable');
        return { marker: 'workbench-owned' };
      } });
    assert.equal(node.innerHTML, '<p>workbench-owned</p>');
    fail = true;
    await listener({ target: { closest: selector => selector === '[data-cp-refresh]' ? {} : null } });
    assert.equal(reads, 2);
    assert.doesNotMatch(node.innerHTML, /workbench-owned/);
    assert.match(node.innerHTML, /Fixture refresh unavailable/);
    assert.match(node.innerHTML, /Previous evidence is not shown as current/);
  });
  await check('native presentation escapes provider text and separates exact-target provider searches from explicit worker operations', async () => {
    const service = workbench.createWorkbench({ read: async config => config.id === 'radarr'
      ? [{ id: 3, title: '<img src=x onerror=alert(1)>', hasFile: true, movieFile: file(9) }]
      : { total: 1, data: [{ radarrId: 3, subtitles: [track('en')], missing_subtitles: [{ code2: 'nl' }] }] } });
    const data = await service.inspect({}, integrations, {});
    const index = view.render(data);
    assert.match(index, /&lt;img/);
    assert.doesNotMatch(index, /<img|\/private|fixture-/);
    assert.match(index, /Codec distribution/);
    assert.match(index, /Unknown|unverified/);
    assert.doesNotMatch(index, /data-cp-media=/);
    const subtitles = view.render(data, 'subtitles');
    assert.match(subtitles, /search-movie-subtitles/);
    assert.match(subtitles, /isolated CPU pipeline/);
    assert.match(subtitles, /data-mp-start="[^"]*subtitle-pipeline/);
    assert.doesNotMatch(subtitles, /data-cp-media="[^"]*transcribe/);
    const optimize = view.render(data, 'optimize');
    assert.match(optimize, /data-mp-panel/);
    assert.match(optimize, /data-mp-start="[^"]*transcode[^"]*" disabled/);
    assert.match(optimize, /Savings scenario: 20/);
    assert.match(optimize, /Actual output can grow/);
    assert.match(optimize, /mw-columns/);
    assert.match(optimize, /mw-evidence" hidden/);
    assert.match(optimize, /data-mw-details aria-expanded="false"/);
    assert.doesNotMatch(optimize, /data-cp-media=/);
    for (const match of optimize.matchAll(/<button[^>]*>/g)) {
      assert.match(match[0], /aria-label="[^"]+"/);
      assert.match(match[0], /title="[^"]+"/);
    }
    assert.throws(() => view.render({}), /Current workbench evidence/);
  });
  await check('all Media tabs share queue/history panels and directional inventory paging while Index only transfers new selections', () => {
    const row = workbench.fileRow(file(1), { kind: 'movie', id: 1, title: 'Control fixture' }, null, 'nl');
    const data = { kind: 'movie', query: workbench.validateQuery({}), targetLanguage: 'nl', checkedAt: new Date().toISOString(),
      facets: workbench.summary([row]), items: [row], total: 150, inventoryTotal: 150, page: 2, pageSize: 50 };
    for (const tab of ['index', 'optimize', 'subtitles']) {
      const markup = view.render(data, tab);
      assert.match(markup, /data-mb-panel/); assert.match(markup, /data-mp-panel/);
      const previous = markup.match(/<button[^>]*data-mw-page="1"[^>]*>[\s\S]*?<\/button>/)[0];
      const next = markup.match(/<button[^>]*data-mw-page="3"[^>]*>[\s\S]*?<\/button>/)[0];
      assert(previous.includes(executive.icon('left')));
      assert(next.includes(executive.icon('right')));
      assert(!previous.includes(executive.icon('open')) && !next.includes(executive.icon('open')));
      assert.doesNotMatch(previous + next, / disabled/);
      assert.match(view.render({ ...data, page: 1 }, tab), /data-mw-page="0" disabled/);
      assert.match(view.render({ ...data, page: 3 }, tab), /data-mw-page="4" disabled/);
      const scan = view.render({ ...data, source: 'disk', scan: { running: true, status: 'running',
        processed: 2, found: 5, probed: 2, unchanged: 0, errors: 0 } }, tab);
      assert.match(scan, /read only filesystem scan|read-only filesystem scan/);
      const scanProgress = scan.match(/<progress[^>]*>/)[0];
      assert.doesNotMatch(scanProgress, / value=/, 'A growing filesystem discovery count is not a known total');
      assert(scan.match(/<button[^>]*data-mw-catalogue="stop"[^>]*>[\s\S]*?<\/button>/)[0].includes(executive.icon('stop')));
      if (tab === 'index') {
        assert.doesNotMatch(markup, /data-mp-start|data-mb-preview|data-mb-submit/);
        assert.match(markup, /data-kmt-open-tab="optimize"/);
        assert.match(markup, /data-kmt-open-tab="subtitles"/);
      } else assert.match(markup, /<span>Preview selected batch<\/span>/);
    }
  });
  await check('Index and both managers mount the same read-only queue/job controllers without submitting or losing selection', async () => {
    const reads = [], actionScope = { mediaBatches: { selected: new Map([['movie:1', { kind: 'movie', fileId: 1 }]]),
      pending: false, uncertain: new Set(), view: 'queue', page: 1, historyPage: 1, historyQuery: {}, message: '' } };
    const panel = () => ({ innerHTML: '', querySelectorAll: () => [], querySelector: () => null });
    const batchPanel = panel(), jobPanel = panel();
    const element = { isConnected: true, addEventListener() {}, removeEventListener() {},
      querySelectorAll: () => [], querySelector: selector => selector === '[data-mb-panel]' ? batchPanel
        : selector === '[data-mp-panel]' ? jobPanel : null };
    const controller = view.createController({ pulse: { mount: async (_element, options) =>
      options.onRender({ processingConfigured: true }) },
    fetchImpl: async (url, options) => {
      assert.notEqual(options.method, 'POST', 'Mounting inventory must never start, purge or queue anything');
      reads.push(url);
      return { ok: true, json: async () => url.includes('/batches') ? {
        schemaVersion: 1, batches: [], policy: {}, totalBatches: 0, pageSize: 1,
      } : { jobs: [], capabilities: { profile: 'cpu', operations: [] } } };
    } });
    for (const tab of ['index', 'optimize', 'subtitles']) {
      const before = reads.length;
      await controller.mount(element, { tab, state: {}, actionScope });
      await new Promise(resolve => setImmediate(resolve));
      assert.deepEqual(reads.slice(before).sort(), [
        '/api/curator/processing', '/api/curator/processing/batches?page=1',
      ]);
      assert.equal(actionScope.mediaBatches.selected.size, 1);
      assert.match(batchPanel.innerHTML, /Batch control/); assert.match(jobPanel.innerHTML, /On-demand processing/);
    }
  });
  await check('row and aggregate estimates remain labelled scenarios rather than measured reductions', async () => {
    const service = workbench.createWorkbench({ read: async config => config.id === 'radarr'
      ? [{ id: 3, title: 'Savings fixture', hasFile: true,
        movieFile: { ...file(9, { runTime: '1:00:00', videoBitrate: 8000000, videoDynamicRange: 'SDR' }), size: 5000000000 } }]
      : { total: 0, data: [] } });
    const data = await service.inspect({}, integrations, {});
    const markup = view.render(data, 'optimize');
    assert.match(markup, /Estimated saving/);
    assert.match(markup, /HEVC scenario, not measured/);
    assert.match(markup, /14&ndash;29% \/ HEVC scenario/);
    assert.match(markup, /Estimated output:/);
    assert.match(markup, /Assumes 20&ndash;40% smaller video with other tracks unchanged/);
    assert.doesNotMatch(view.render(data, 'index'), /class="mw-estimate"/);
    assert.doesNotMatch(view.render(data, 'subtitles'), /class="mw-estimate"/);
  });
  await check('upstream reader bounds bodies, rejects HTML/redirects and redacts credential-bearing errors', async () => {
    const previous = global.fetch;
    const config = { configured: true, label: 'Fixture', url: 'https://fixture.example', apiKey: 'private-key' };
    try {
      global.fetch = async (_url, options) => {
        assert.equal(options.redirect, 'error');
        assert.equal(options.headers['X-Api-Key'], 'private-key');
        return new Response('{"ok":true}');
      };
      assert.deepEqual(await workbench.readJson(config, '/read'), { ok: true });
      await assert.rejects(workbench.readJson(config, '/read', { maxBytes: 4 }), /evidence limit/);
      global.fetch = async () => new Response('<html>SPA</html>');
      await assert.rejects(workbench.readJson(config, '/read'), /valid JSON/);
      global.fetch = async () => { throw Error('https://private-key@private-host/'); };
      await assert.rejects(workbench.readJson(config, '/read'), error =>
        error.message === 'Fixture request failed' && !error.message.includes('private'));
      global.fetch = async () => ({ ok: true, body: { getReader: () => ({
        read: async () => { throw Error('https://private-key@private-host/body'); },
        cancel: async () => { throw Error('https://private-key@private-host/cleanup'); },
      }) } });
      await assert.rejects(workbench.readJson(config, '/read'), error =>
        error.message === 'Fixture response cleanup failed' && !error.message.includes('private'));
    } finally { global.fetch = previous; }
  });
  console.log(`Media workbench: ${checks} checks passed`);
}

main().catch(error => { console.error(error); process.exitCode = 1; });
