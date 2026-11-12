'use strict';
const invalid = () => Object.assign(new Error('Choose up to 12 explicit player capability profiles; unknown capabilities must not be invented'), { status: 400 });
function profiles(value = []) {
  const keys = ['name', 'containers', 'videoCodecs', 'audioCodecs', 'dynamicRanges', 'dvProfiles',
    'maxWidth', 'maxHeight', 'maxBitDepth', 'maxChannels', 'maxFps', 'maxBitrate', 'bitmapSubtitles'];
  const list = values => Array.isArray(values) && values.length > 0 && values.length <= 30
    && values.every(value => typeof value === 'string' && /^[a-z0-9._+-]{1,30}$/.test(value))
    && new Set(values).size === values.length;
  if (!Array.isArray(value) || value.length > 12 || new Set(value.map(item =>
    typeof item?.name === 'string' ? item.name.trim() : null)).size !== value.length
      || value.some(item => !item || typeof item !== 'object' || Array.isArray(item)
        || Object.keys(item).some(key => !keys.includes(key))
        || typeof item.name !== 'string' || !item.name.trim() || item.name.length > 80 || /[\0\r\n]/.test(item.name)
        || !['containers', 'videoCodecs', 'audioCodecs'].every(key => list(item[key]))
        || !Array.isArray(item.dynamicRanges) || !item.dynamicRanges.length || item.dynamicRanges.length > 5
        || new Set(item.dynamicRanges).size !== item.dynamicRanges.length
        || item.dynamicRanges.some(range => !['SDR', 'HDR10', 'HDR10+', 'HLG', 'DV'].includes(range))
        || !Array.isArray(item.dvProfiles) || item.dvProfiles.length > 9 || new Set(item.dvProfiles).size !== item.dvProfiles.length
        || item.dvProfiles.some(profile => !Number.isSafeInteger(profile) || profile < 1 || profile > 9)
        || !['maxWidth', 'maxHeight'].every(key => Number.isSafeInteger(item[key]) && item[key] > 0 && item[key] <= 16384)
        || ![8, 10, 12, 16].includes(item.maxBitDepth) || !Number.isSafeInteger(item.maxChannels) || item.maxChannels < 1 || item.maxChannels > 32
        || !Number.isFinite(item.maxFps) || item.maxFps < 1 || item.maxFps > 240
        || item.maxBitrate !== null && (!Number.isSafeInteger(item.maxBitrate) || item.maxBitrate < 1 || item.maxBitrate > 1000000000)
        || typeof item.bitmapSubtitles !== 'boolean')) throw invalid();
  if (encodeURIComponent(JSON.stringify(value)).length > 6000) throw invalid();
  return value.map(item => ({ ...item, name: item.name.trim() }));
}
const container = value => ({ mkv: 'matroska', m4v: 'mp4', mov: 'mp4' })[value] || value;
function predict(row, targets) {
  return targets.map(target => {
    const video = [], audio = [], remux = [], unknown = [], conditions = [];
    const measure = (value, allowed, failures, label) => {
      if (value === null || value === undefined || value === '') unknown.push(label + ' unknown');
      else if (!allowed.includes(value)) failures.push(label + ': ' + value);
    };
    const dimensions = /^(\d+)x(\d+)$/.exec(row.resolution || '');
    const upper = (value, limit, failures, label) => {
      if (!(value > 0)) unknown.push(label + ' unknown');
      else if (value > limit) failures.push(label + ' exceeds assumed limit');
    };
    const codec = value => typeof value === 'string' && /^[a-z0-9._+-]{1,30}$/i.test(value) ? value.toLowerCase() : null;
    measure(codec(row.codec), target.videoCodecs, video, 'Video codec');
    upper(dimensions ? Number(dimensions[1]) : null, target.maxWidth, video, 'Width');
    upper(dimensions ? Number(dimensions[2]) : null, target.maxHeight, video, 'Height');
    upper(row.bitDepth, target.maxBitDepth, video, 'Bit depth');
    upper(row.fps, target.maxFps, video, 'Frame rate');
    const range = /dolby|\bDV\b/i.test(row.dynamicRange || '') ? 'DV'
      : ['SDR', 'HDR10', 'HDR10+', 'HLG'].includes(row.dynamicRange) ? row.dynamicRange : null;
    measure(range, target.dynamicRanges, video, 'Dynamic range');
    if (range === 'DV' && target.dynamicRanges.includes('DV')) {
      measure(row.dolbyVisionProfile, target.dvProfiles, video, 'Dolby Vision profile');
    }
    const formats = row.container ? String(row.container).toLowerCase().split(',').map(container) : [];
    if (!formats.length) unknown.push('Container unknown');
    else if (!formats.some(format => target.containers.map(container).includes(format))) remux.push('Container needs remux');
    if (target.maxBitrate !== null) {
      const average = row.sizeBytes > 0 && row.durationSeconds > 0 ? row.sizeBytes * 8 / row.durationSeconds : null;
      upper(average, target.maxBitrate, video, 'Average file bitrate');
      conditions.push('Average bitrate only; network peaks are not measured');
    }
    const primary = row.streams?.audio.find(track => track.default) || row.streams?.audio[0];
    if (!(row.streams && row.streams.audio.length === 0)) {
      measure(codec(primary?.codec || row.audioCodec), target.audioCodecs, audio, 'Primary audio codec');
      upper(primary?.channels ?? row.audioChannels, target.maxChannels, audio, 'Primary audio channels');
    }
    if (!target.bitmapSubtitles && row.subtitles.tracks?.some(track => track.text === false)) {
      conditions.push('Selecting a bitmap subtitle would require video conversion');
    }
    return { name: target.name, verdict: video.length ? 'video' : unknown.length ? 'unknown'
      : audio.length ? 'audio' : remux.length ? 'remux' : 'direct',
    reasons: [...video, ...audio, ...remux, ...unknown], conditions };
  });
}
module.exports = { profiles, predict };
