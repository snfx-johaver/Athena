'use strict';
const positive = value => Number.isSafeInteger(value) && value > 0;
const devices = require('./devices');
function fileStamp(stat) {
  if (!stat.isFile() || !['dev', 'ino', 'size', 'mtimeNs', 'ctimeNs'].every(key => typeof stat[key] === 'bigint')
      || stat.size < 0n || stat.size > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw Object.assign(new Error('Media file identity is unavailable or exceeds the supported byte range'), { status: 409 });
  }
  return { dev: stat.dev.toString(), ino: stat.ino.toString(), size: Number(stat.size),
    mtimeNs: stat.mtimeNs.toString(), ctimeNs: stat.ctimeNs.toString() };
}
function primaryAdvice(row) {
  if (!row.codec) return { operation: 'inspect', reason: 'Technical metadata unavailable', executable: false };
  if (['vc1', 'vc-1', 'mpeg2video', 'mpeg-2', 'mpeg4', 'xvid'].includes(row.codec)) {
    return { operation: 'compatibility', reason: 'Legacy codec; check the target player before re-encoding', executable: false };
  }
  if (row.codec === 'h264' && row.bitDepth >= 10) {
    return { operation: 'compatibility', reason: '10-bit H.264 requires a player-specific compatibility review', executable: false };
  }
  if (/\bDV\b|Dolby Vision/i.test(row.dynamicRange || '')) {
    return { operation: 'inspect-dv', reason: 'Verify Dolby Vision profile and base-layer compatibility before conversion', executable: false };
  }
  if (row.codec === 'h264' && row.sizeBytes >= 2 * 1024 ** 3) {
    return { operation: 'compression', reason: 'HEVC candidate; savings and visual quality require a measured output', executable: false };
  }
  return { operation: 'none', reason: 'No specific candidate from available metadata; not a playback guarantee', executable: false };
}
function advice(row) {
  const primary = primaryAdvice(row);
  if (!row.cleanup?.needs) return primary;
  if (primary.operation === 'none') return { operation: 'remuxclean',
    reason: 'Cached probe identifies removable tracks or advertising names; preview rechecks the exact plan',
    executable: false, also: [] };
  return { ...primary, also: ['remuxclean'] };
}
function conversionEstimate(row, info) {
  const unavailable = reason => ({ available: false, reason });
  if (row.codec !== 'h264') return unavailable(row.codec === 'hevc' ? 'Already HEVC' : 'No HEVC estimate');
  if (row.dynamicRange && row.dynamicRange.toUpperCase() !== 'SDR' || row.bitDepth !== 8) return unavailable('Requires 8-bit SDR');
  const resolution = /^(\d+)x(\d+)$/i.exec(row.resolution || '');
  if (!resolution || Number(resolution[1]) <= 0 || Number(resolution[2]) <= 0) return unavailable('Resolution unavailable');
  if (Number(resolution[1]) > 3840 || Number(resolution[2]) > 2160) return unavailable('Outside CPU 4K profile');
  if (!positive(row.sizeBytes)) return unavailable('File size unavailable');
  if (!(row.bitrate > 0)) return unavailable('Video bitrate unavailable');
  const time = typeof info.runTime === 'string' && /^(\d{1,2}):([0-5]\d):([0-5]\d(?:\.\d+)?)$/.exec(info.runTime);
  if (!time) return unavailable('Duration unavailable');
  const seconds = Number(time[1]) * 3600 + Number(time[2]) * 60 + Number(time[3]);
  if (seconds <= 0 || seconds > 48 * 3600) return unavailable('Duration unavailable');
  const videoBytes = Math.round(row.bitrate * seconds / 8);
  if (!positive(videoBytes) || videoBytes > row.sizeBytes) return unavailable('Inconsistent size metadata');
  const minBytes = Math.floor(videoBytes * 0.2), maxBytes = Math.floor(videoBytes * 0.4);
  return { available: true, conditionalOnSdr: !row.dynamicRange, minBytes, maxBytes, outputMinBytes: row.sizeBytes - maxBytes,
    outputMaxBytes: row.sizeBytes - minBytes, minPercent: minBytes / row.sizeBytes * 100, maxPercent: maxBytes / row.sizeBytes * 100 };
}
function subtitleState(tracks, target) {
  if (tracks === null) return 'unknown';
  const full = tracks.filter(track => track.language === target && !track.forced && track.text !== false);
  return full.some(track => !track.hi) ? 'present' : full.length ? 'hi-only' : 'missing';
}
function subtitlePlan(subtitles, audio, target) {
  const full = (subtitles.tracks || []).filter(track => !track.forced);
  const targetTrack = full.find(track => track.language === target && !track.hi && track.text !== false);
  if (targetTrack) return { steps: [], tool: 'none', sourceLanguage: target,
    reason: 'Target subtitles available; timing remains unverified' };
  const choices = full.filter(track => track.text !== false).sort((a, b) =>
    Number(b.language === target) - Number(a.language === target)
    || Number(b.language === 'en') - Number(a.language === 'en')
    || Number(a.hi) - Number(b.hi) || Number(a.source === 'embedded') - Number(b.source === 'embedded'));
  const track = choices[0];
  if (track) {
    const steps = [...(track.source === 'embedded' ? ['extract'] : []), ...(track.hi ? ['clean'] : []),
      ...(track.language !== target ? ['translate'] : []), 'sync'];
    return { steps, tool: track.source === 'unknown' ? 'inspect' : steps[0],
      sourceLanguage: track.language, reason: track.text === null ? 'Verify text format before executing' : 'Reuse existing text before audio' };
  }
  if (subtitles.tracks === null) return { steps: [], tool: 'inspect', sourceLanguage: null,
    reason: 'Subtitle evidence unavailable; inspect before choosing a tool' };
  if (audio?.includes(target)) return { steps: [], tool: 'none', sourceLanguage: target,
    reason: 'Target-language audio; no automatic transcription recommended' };
  return { steps: ['transcribe', ...(target === 'en' ? [] : ['translate']), 'sync'],
    tool: 'transcribe', sourceLanguage: 'en', reason: 'Text unavailable or bitmap-only. Audio to English requires a warned single-file action.' };
}
function matches(row, query) {
  return (!query.q || row.title.toLowerCase().includes(query.q.toLowerCase()))
    && (!query.codec || row.codec === query.codec)
    && (!query.subtitle || row.subtitles.state === query.subtitle)
    && (!query.review || row.advice.operation !== 'none')
    && (!query.resolution || row.resolution === query.resolution)
    && (!query.hdr || row.dynamicRange === query.hdr)
    && (!query.dv || row.dolbyVisionProfile === Number(query.dv))
    && (!query.container || row.container === query.container)
    && (!query.audioLanguage || row.audio?.includes(query.audioLanguage))
    && (!query.audioCodec || row.audioCodec === query.audioCodec || row.streams?.audio.some(track => track.codec === query.audioCodec))
    && (!query.audioChannels || row.audioChannels === Number(query.audioChannels) || row.streams?.audio.some(track => track.channels === Number(query.audioChannels)))
    && (!query.subtitleLanguage || row.subtitles.tracks?.some(track => track.language === query.subtitleLanguage))
    && (!query.trackSource || row.subtitles.tracks?.some(track => track.source === query.trackSource))
    && (!query.stage || row.subtitlePlan?.steps.includes(query.stage) || row.subtitlePlan?.tool === query.stage)
    && (!query.candidate || row.advice.operation === query.candidate)
    && (!query.season || row.seasons?.includes(Number(query.season)))
    && (!query.sizeMin || row.sizeBytes !== null && row.sizeBytes >= Number(query.sizeMin) * 1024 ** 3)
    && (!query.sizeMax || row.sizeBytes !== null && row.sizeBytes <= Number(query.sizeMax) * 1024 ** 3)
    && (!query.bitrateMin || row.bitrate !== null && row.bitrate >= Number(query.bitrateMin) * 1000000)
    && (!query.bitrateMax || row.bitrate !== null && row.bitrate <= Number(query.bitrateMax) * 1000000)
    && (!query.durationMin || row.durationSeconds !== null && row.durationSeconds >= Number(query.durationMin) * 60)
    && (!query.savingMin || row.estimate?.available && row.estimate.minBytes >= Number(query.savingMin) * 1024 ** 3);
}
function sortValue(row, sort) {
  if (sort === 'title') return row.title;
  if (sort === 'codec') return row.codec || '';
  const value = sort === 'height' ? Number(row.resolution?.split('x')[1])
    : sort === 'saving' ? row.estimate?.minBytes : sort === 'size' ? row.sizeBytes : row[sort];
  return typeof value === 'number' && Number.isFinite(value) ? value : -1;
}
function catalogueRow(item, target, profiles = [], keepLanguages = []) {
  const info = item.facts, seconds = info.durationSeconds;
  const tracks = item.problem ? null : [...(info.subtitles || []), ...item.sidecars].map(track => ({
    index: track.index, codec: track.codec, language: track.language, forced: track.forced, hi: track.hi,
    source: track.source, text: track.text, name: track.name,
  }));
  const state = subtitleState(tracks, target);
  const english = (tracks || []).filter(track => track.language === 'en' && !track.forced && track.text !== false);
  const row = { id: 'file:' + item.id, fileId: item.id, libraryId: item.root, providerId: null, kind: 'file',
    title: item.title, year: null, quality: null, sizeBytes: item.sizeBytes,
    codec: info.codec || null, resolution: info.width && info.height ? `${info.width}x${info.height}` : null,
    bitDepth: info.bitDepth ?? null, bitrate: info.bitrate ?? null, dynamicRange: info.dynamicRange ?? null,
    audio: info.audio ? [...new Set(info.audio.map(track => track.language))] : null,
    audioCodec: info.audio?.[0]?.codec || null, audioChannels: info.audio?.[0]?.channels ?? null,
    fps: info.fps ?? null, durationSeconds: seconds ?? null, dolbyVisionProfile: info.dolbyVisionProfile ?? null,
    container: info.container || null, seasons: [],
    subtitles: { state, tracks, missing: null, route: state === 'present' ? 'available' : state === 'hi-only' ? 'clean'
      : english.some(track => track.source === 'sidecar') ? 'translate' : english.length ? 'inspect-embedded'
        : state === 'unknown' ? 'inspect' : 'search' },
    reportedSubtitleLanguages: tracks ? [...new Set(tracks.map(track => track.language))] : null,
    observedSource: 'Filesystem probe', group: item.group, groupLabel: item.groupLabel,
    missing: item.missing, problem: item.problem, streams: { audio: info.audio || [], subtitles: info.subtitles || [] },
    encoder: info.encoder, pixelFormat: info.pixelFormat, fieldOrder: info.fieldOrder };
  const runTime = seconds > 0 ? [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, Math.floor(seconds) % 60]
    .map(value => String(value).padStart(2, '0')).join(':') : '';
  if (!item.problem && Array.isArray(info.audio) && Array.isArray(info.subtitles)) {
    const stream = (track, type) => ({ index: track.index, codec_type: type, codec_name: track.codec,
      bit_rate: track.bitrate, tags: { language: track.language, title: track.title },
      disposition: { original: track.original ? 1 : 0 } });
    const plan = require('./tracks').planTracks({ format: { duration: seconds },
      streams: [...info.audio.map(track => stream(track, 'audio')), ...info.subtitles.map(track => stream(track, 'subtitle'))] },
    keepLanguages);
    row.cleanup = { needs: plan.drop.length + plan.rename.length > 0, dropAudio: plan.drop.filter(track => track.type === 'audio').length,
      dropSubtitles: plan.drop.filter(track => track.type === 'subtitle').length, rename: plan.rename.length,
      knownAudioBytes: plan.knownAudioBytes, audioRetention: plan.audioRetention };
  }
  row.advice = advice(row); row.estimate = conversionEstimate(row, { runTime });
  row.subtitlePlan = subtitlePlan(row.subtitles, row.audio, target);
  row.devicePredictions = devices.predict(row, profiles);
  return row;
}
function summary(items) {
  const codecs = new Map(), subtitles = new Map(), candidates = new Map(), dimensions = {}, players = new Map();
  const fields = { resolutions: row => [row.resolution], ranges: row => [row.dynamicRange],
    profiles: row => [row.dolbyVisionProfile], containers: row => [row.container],
    audioLanguages: row => row.audio || [], audioCodecs: row => [row.audioCodec],
    audioChannels: row => [row.audioChannels], subtitleLanguages: row => (row.subtitles.tracks || []).map(track => track.language),
    seasons: row => row.seasons || [] };
  for (const name of Object.keys(fields)) dimensions[name] = new Map();
  let files = 0, measuredBytes = 0, knownSizes = 0, estimatedFiles = 0, conditionalFiles = 0, minBytes = 0, maxBytes = 0;
  for (const row of items) {
    files++;
    codecs.set(row.codec || 'Unknown', (codecs.get(row.codec || 'Unknown') || 0) + 1);
    subtitles.set(row.subtitles.state, (subtitles.get(row.subtitles.state) || 0) + 1);
    candidates.set(row.advice.operation, (candidates.get(row.advice.operation) || 0) + 1);
    for (const prediction of row.devicePredictions || []) {
      if (!players.has(prediction.name)) players.set(prediction.name, { name: prediction.name, counts: {} });
      const counts = players.get(prediction.name).counts;
      counts[prediction.verdict] = (counts[prediction.verdict] || 0) + 1;
    }
    if (row.sizeBytes !== null) { measuredBytes += row.sizeBytes; knownSizes++; }
    if (row.estimate?.available) {
      estimatedFiles++;
      if (row.estimate.conditionalOnSdr) conditionalFiles++;
      minBytes += row.estimate.minBytes; maxBytes += row.estimate.maxBytes;
    }
    for (const [name, values] of Object.entries(fields)) for (const value of new Set(values(row))) {
      if (value !== null && value !== undefined && value !== '') {
        const label = String(value), map = dimensions[name]; map.set(label, (map.get(label) || 0) + 1);
      }
    }
  }
  const counts = map => [...map].map(([label, total]) => ({ label, total })).sort((a, b) => b.total - a.total);
  return { files, measuredBytes, knownSizes, codecs: counts(codecs), devices: [...players.values()],
    dimensions: Object.fromEntries(Object.entries(dimensions).map(([name, map]) => [name, counts(map)])),
    subtitles: counts(subtitles), candidates: counts(candidates),
    estimates: { files: estimatedFiles, conditionalFiles, minBytes: estimatedFiles ? minBytes : null,
      maxBytes: estimatedFiles ? maxBytes : null } };
}
function validateQuery(input = {}) {
  const numeric = ['sizeMin', 'sizeMax', 'bitrateMin', 'bitrateMax', 'durationMin', 'savingMin'];
  const allowed = ['kind', 'seriesId', 'q', 'codec', 'subtitle', 'sort', 'page', 'review', 'direction', 'source', 'root', 'group', 'missing',
    'resolution', 'hdr', 'dv', 'container', 'audioLanguage', 'audioCodec', 'audioChannels',
    'subtitleLanguage', 'trackSource', 'stage', 'candidate', 'season', ...numeric];
  if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).some(key => !allowed.includes(key))
      || Object.values(input).some(value => typeof value !== 'string')
      || !['movie', 'series', 'episode'].includes(input.kind || 'movie')
      || !['', 'disk'].includes(input.source || '')
      || !['', '1'].includes(input.missing || '')
      || input.root && !/^[1-9]\d?$/.test(input.root)
      || input.group && !/^[a-f0-9]{64}$/.test(input.group)
      || (input.q || '').length > 120 || (input.codec || '').length > 30
      || !['', 'present', 'missing', 'hi-only', 'unknown'].includes(input.subtitle || '')
      || !['', '1'].includes(input.review || '')
      || !['title', 'size', 'codec', 'bitrate', 'year', 'height', 'saving'].includes(input.sort || 'title')
      || !['', 'asc', 'desc'].includes(input.direction || '')
      || !['', 'embedded', 'sidecar', 'unknown'].includes(input.trackSource || '')
      || !['', 'extract', 'transcribe', 'clean', 'translate', 'sync', 'inspect', 'none'].includes(input.stage || '')
      || !['', 'inspect', 'compatibility', 'inspect-dv', 'compression', 'remuxclean', 'none'].includes(input.candidate || '')
      || ['resolution', 'hdr', 'container', 'audioCodec'].some(key => (input[key] || '').length > 40)
      || ['audioLanguage', 'subtitleLanguage'].some(key => input[key] && !/^[a-z]{2,3}$/.test(input[key]))
      || ['dv', 'season'].some(key => input[key] && !/^\d{1,2}$/.test(input[key]))
      || input.audioChannels && (!/^\d{1,2}(?:\.\d)?$/.test(input.audioChannels) || Number(input.audioChannels) > 32)
      || numeric.some(key => input[key] && (!/^\d{1,6}(?:\.\d{1,3})?$/.test(input[key]) || Number(input[key]) > 100000))
      || input.sizeMin && input.sizeMax && Number(input.sizeMin) > Number(input.sizeMax)
      || input.bitrateMin && input.bitrateMax && Number(input.bitrateMin) > Number(input.bitrateMax)
      || input.page !== undefined && (!/^[1-9]\d{0,3}$/.test(input.page) || Number(input.page) > 400)
      || input.kind === 'episode' && (!/^[1-9]\d{0,8}$/.test(input.seriesId || ''))
      || input.kind !== 'episode' && input.seriesId !== undefined) {
    throw Object.assign(new Error('Choose a supported media view and valid filters'), { code: 'MEDIA_INVALID_INPUT', status: 400 });
  }
  return { ...Object.fromEntries(allowed.filter(key => !['kind', 'seriesId', 'q', 'codec', 'subtitle', 'sort', 'page', 'review'].includes(key))
    .map(key => [key, input[key] || ''])),
    kind: input.kind || 'movie', seriesId: input.seriesId ? Number(input.seriesId) : null,
    q: input.q || '', codec: input.codec || '', subtitle: input.subtitle || '',
    sort: input.sort || 'title', page: input.page ? Number(input.page) : 1, review: input.review === '1' };
}
module.exports = { advice, conversionEstimate, subtitleState, subtitlePlan, matches, sortValue, catalogueRow, summary, validateQuery, fileStamp };
