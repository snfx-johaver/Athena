'use strict';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const TEMPLATE_ROUTES = {
  'greeting-template-v1': 'greeting template',
  'household-fast-path': 'household',
  'weather-fast-path': 'weather',
  'clock-fast-path': 'clock',
  'keeper-recall-template': 'Keeper recall',
  'keeper-recall-unknown': 'Keeper recall',
  'keeper-recall-unavailable': 'Keeper recall',
};

function elapsedAfter(events, event, reference) {
  const base = events.find(item => item.event === reference && typeof item.turn === 'string'
    && item.turn && Number.isFinite(item.elapsedMs));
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

function matchingTask(candidates, mode, text) {
  if (typeof text !== 'string' || !text.trim()) return null;
  const surface = mode === 'voice' ? 'voice' : 'text';
  const matches = candidates.filter(item => item.surface === surface && item.objective === text
    && UUID.test(item.taskId || '') && UUID.test(item.runId || '')
    && (mode !== 'voice' || UUID.test(item.turnId || '')));
  return matches.length === 1 ? { taskId: matches[0].taskId, runId: matches[0].runId,
    ...(UUID.test(matches[0].turnId || '') ? { turnId: matches[0].turnId } : {}) } : null;
}

function scopedVoiceTelemetry(state, reference) {
  if (!reference?.turnId || !UUID.test(reference.turnId) || !UUID.test(reference.runId || '')) {
    return { ...state, timings: [], audio: [] };
  }
  return {
    ...state,
    timings: state.timings.filter(item => item.turn === reference.turnId
      && (item.event !== 'first_model_token' || item.nativeRun === reference.runId)),
    audio: state.audio.filter(item => item.turnId === reference.turnId),
  };
}

function taskEvidence(reference, events) {
  const empty = { route: null, foregroundCap: null, firstTextDeltaFromDispatchMs: null };
  if (!reference || !UUID.test(reference.taskId || '') || !UUID.test(reference.runId || '')
    || !Array.isArray(events)) return { ...empty, status: 'invalid_evidence' };
  const routes = new Set();
  const caps = new Set();
  const deltas = new Set();
  for (const event of events) {
    if (event?.task_id !== reference.taskId) continue;
    const meta = event.metadata;
    if (!meta || typeof meta !== 'object') continue;
    if (event.event_type === 'task.template_answer' && meta.reservedRunId === reference.runId
      && Object.hasOwn(TEMPLATE_ROUTES, meta.answerSource)) {
      routes.add(TEMPLATE_ROUTES[meta.answerSource]);
      caps.add(false);
    }
    if (event.event_type !== 'task.native_projection' || meta.nativeSubmission?.runId !== reference.runId) continue;
    if (meta.nativeOutcome?.runId === reference.runId
      && meta.nativeOutcome.status === 'reply_observed'
      && meta.nativeOutcome.evidenceSource === 'foreground-cap') caps.add(true);
    const delta = meta.nativeTimings?.timeToFirstTextDeltaMs;
    if (Number.isFinite(delta) && delta >= 0) deltas.add(Math.round(delta));
  }
  if (routes.size > 1 || caps.size > 1 || deltas.size > 1) return { ...empty, status: 'conflicting_evidence' };
  return {
    status: routes.size || caps.size || deltas.size ? 'observed' : 'unavailable',
    route: routes.size ? [...routes][0] : null,
    foregroundCap: caps.size ? [...caps][0] : null,
    firstTextDeltaFromDispatchMs: deltas.size ? [...deltas][0] : null,
  };
}

function summarize({ timings = [], audio = [], paths = [], frames = [] }) {
  const path = paths.find(item => typeof item.route === 'string') || null;
  const transcripts = frames.filter(item => item.type === 'conversation.item.input_audio_transcription.completed'
    && typeof item.transcript === 'string' && item.transcript.trim());
  const audioStart = audio.find(item => item.item === 'ack' && item.event === 'playback-started');
  const ready = timings.find(item => item.event === 'transcript_ready' && typeof item.turn === 'string'
    && item.turn && Number.isFinite(item.elapsedMs));
  const ackMs = audioStart && ready && audioStart.turnId === ready.turn && Number.isFinite(audioStart.elapsedMs)
    ? Math.round(audioStart.elapsedMs - ready.elapsedMs) : null;
  return {
    transcript: transcripts.length === 1 ? transcripts[0].transcript : null,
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

module.exports = { summarize, matchingPaths, matchingTask, scopedVoiceTelemetry, taskEvidence };
