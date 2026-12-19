'use strict';

function elapsedAfter(events, event, reference) {
  const base = events.find(item => item.event === reference && Number.isFinite(item.elapsedMs));
  const first = base && events.find(item => item.turn === base.turn && item.event === event
    && Number.isFinite(item.elapsedMs));
  if (!first || !base || first.elapsedMs < base.elapsedMs) return null;
  return Math.round(first.elapsedMs - base.elapsedMs);
}

function matchingPaths(paths, mode, text) {
  if (typeof text !== 'string' || !text.trim()) return [];
  const expected = text.replace(/\s+/g, ' ').trim().slice(0, 180);
  const surface = mode === 'voice' ? 'voice' : 'text';
  return paths.filter(item => item.surface === surface && item.request === expected);
}

function summarize({ timings = [], audio = [], paths = [], frames = [] }) {
  const path = paths.find(item => typeof item.route === 'string') || null;
  const transcript = frames.find(item => item.type === 'conversation.item.input_audio_transcription.completed');
  const audioStart = audio.find(item => item.item === 'ack' && item.event === 'playback-started');
  const ready = timings.find(item => item.event === 'transcript_ready');
  const ackMs = audioStart && ready && audioStart.turnId === ready.turn && Number.isFinite(audioStart.elapsedMs)
    ? Math.round(audioStart.elapsedMs - ready.elapsedMs) : null;
  return {
    transcript: typeof transcript?.transcript === 'string' ? transcript.transcript : null,
    route: null,
    observedPath: path?.route || null,
    ackMs,
    firstTokenMs: elapsedAfter(timings, 'first_model_token', 'transcript_ready'),
    firstAudioMs: elapsedAfter(timings, 'first_audio_played', 'transcript_ready'),
    foregroundCap: null,
    acknowledgementSpeaker: null,
    answerSpeaker: null,
    pass: null,
  };
}

module.exports = { summarize, matchingPaths };
