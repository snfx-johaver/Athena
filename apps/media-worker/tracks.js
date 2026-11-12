'use strict';
const crypto = require('node:crypto');
const invalid = message => Object.assign(new Error(message), { status: 400 });
function keepLanguages(value) {
  if (!Array.isArray(value) || value.length > 30 || value.some(language =>
    typeof language !== 'string' || !/^(?:[a-z]{2}|und)$/.test(language)) || new Set(value).size !== value.length) {
    throw invalid('Choose up to 30 unique two-letter track languages; undetermined tracks are always retained');
  }
  return value.slice().sort();
}
function language(value) {
  try {
    const result = new Intl.Locale(value || 'und').language;
    return /^[a-z]{2}$/.test(result) ? result : 'und';
  } catch { return 'und'; }
}
function planTracks(info, languages, originalLanguage) {
  const keep = keepLanguages(languages);
  if (originalLanguage !== undefined && !/^[a-z]{2}$/.test(originalLanguage)) throw invalid('Verified original language required');
  if (!info || !Array.isArray(info.streams) || info.streams.length > 200
      || info.streams.some(stream => !Number.isSafeInteger(stream.index) || stream.index < 0
        || typeof stream.codec_type !== 'string' || typeof stream.codec_name !== 'string')
      || new Set(info.streams.map(stream => stream.index)).size !== info.streams.length) throw invalid('Verified stream inventory required');
  const audio = info.streams.filter(stream => stream.codec_type === 'audio');
  const original = audio.filter(stream => stream.disposition?.original === 1
    || originalLanguage && language(stream.tags?.language) === originalLanguage);
  const keepAudio = audio.filter(stream => !keep.length || !original.length
    || original.includes(stream) || ['und', ...keep].includes(language(stream.tags?.language)));
  if (!keepAudio.length && audio.length) keepAudio.push(audio[0]);
  const selectedAudio = new Set(keepAudio.map(stream => stream.index));
  const streams = info.streams.map(stream => {
    const rawLanguage = typeof stream.tags?.language === 'string' ? stream.tags.language : '';
    const title = typeof stream.tags?.title === 'string' ? stream.tags.title : '';
    const dropping = stream.codec_type === 'audio' ? !selectedAudio.has(stream.index)
      : stream.codec_type === 'subtitle' && keep.length > 0 && !['und', ...keep].includes(language(rawLanguage));
    const rename = !dropping && ['audio', 'subtitle'].includes(stream.codec_type)
      && /https?:\/\/|www\.|(?:ripped|encoded|downloaded)\s+by\b/i.test(title);
    return { index: stream.index, type: stream.codec_type, codec: stream.codec_name,
      rawLanguage, language: language(rawLanguage), title, keep: !dropping, rename };
  });
  const duration = Number(info.format?.duration);
  const droppedAudio = info.streams.filter(stream => stream.codec_type === 'audio' && !selectedAudio.has(stream.index));
  const knownAudioBytes = duration > 0 && droppedAudio.length > 0 && droppedAudio.every(stream => Number(stream.bit_rate) > 0)
    ? Math.round(droppedAudio.reduce((sum, stream) => sum + Number(stream.bit_rate), 0) * duration / 8) : null;
  const value = { keepLanguages: keep, originalLanguage: originalLanguage || null,
    audioRetention: original.length ? 'original-and-preferred' : 'all-original-unknown',
    streams, drop: streams.filter(stream => !stream.keep),
    rename: streams.filter(stream => stream.rename), knownAudioBytes };
  return { ...value, sha256: crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex') };
}
module.exports = { keepLanguages, language, planTracks };
