'use strict';

const { extractPcm16Wav } = require('../../lib/openclawRealtime');

const PHRASES = [
  'Hello',
  'What time is it?',
  "What's the weather?",
  "What's the weather like outside?",
  'Will it rain tomorrow?',
  'Is it going to rain tomorrow?',
  "What's the weather going to be tomorrow?",
  "What's the forecast for tomorrow?",
  'Do I need an umbrella tomorrow?',
  'How cold will it be tonight?',
  "What's the temperature in the office?",
  'How warm is it in the office?',
  null,
  'Tell me a short joke.',
  'Why is the sky blue, in two sentences?',
  "What's on my calendar tomorrow?",
];

function cases(keeperPhrase) {
  if (typeof keeperPhrase !== 'string' || !keeperPhrase.trim()) {
    throw new Error('A private Keeper test phrase is required');
  }
  return PHRASES.map((phrase, index) => ({ id: index + 1, phrase: phrase || keeperPhrase.trim() }));
}

function variants(phrase) {
  return [
    { name: 'clean', text: phrase },
    { name: 'wake', text: `Frost, ${phrase}` },
    { name: 'polite', text: `${phrase.replace(/[?.!]$/, '')}, please` },
    { name: 'filler', text: `Uh, ${phrase}` },
    { name: 'quiet', text: phrase, gain: 0.35 },
    { name: 'silence', text: phrase, silenceMs: 300 },
  ];
}

function pcmWav(samples, sampleRate) {
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + samples.length, 4);
  header.write('WAVEfmt ', 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(samples.length, 40);
  return Buffer.concat([header, samples]);
}

function adjustWav(input, { gain = 1, silenceMs = 0, trailingSilenceMs = 0 } = {}) {
  if (!Number.isFinite(gain) || gain < 0 || gain > 1 || !Number.isInteger(silenceMs) || silenceMs < 0 || silenceMs > 5000
    || !Number.isInteger(trailingSilenceMs) || trailingSilenceMs < 0 || trailingSilenceMs > 10000) {
    throw new Error('Invalid WAV transformation');
  }
  const { pcm, sampleRate } = extractPcm16Wav(input);
  const leading = Math.round(sampleRate * silenceMs / 1000) * 2;
  const trailing = Math.round(sampleRate * trailingSilenceMs / 1000) * 2;
  const output = Buffer.alloc(leading + pcm.length + trailing);
  for (let i = 0; i < pcm.length; i += 2) {
    output.writeInt16LE(Math.round(pcm.readInt16LE(i) * gain), leading + i);
  }
  return pcmWav(output, sampleRate);
}

module.exports = { PHRASES, cases, variants, adjustWav };
