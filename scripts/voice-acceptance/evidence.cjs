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

function taskResultEvidence(reference, snapshots) {
  const empty = { status: 'unavailable', terminal: null, text: null };
  if (!reference || !UUID.test(reference.taskId || '') || !UUID.test(reference.runId || '')) return empty;
  const matching = snapshots.filter(item => (item.requestedTaskId || item.taskId) === reference.taskId);
  if (matching.some(item => item.taskId !== reference.taskId || item.runId !== reference.runId)) {
    return { ...empty, status: 'invalid_evidence' };
  }
  const terminal = matching.filter(item => ['completed', 'failed', 'cancelled'].includes(item.status));
  if (!terminal.length) return empty;
  const first = terminal[0];
  if (terminal.some(item => item.status !== first.status || item.text !== first.text)) {
    return { ...empty, status: 'conflicting_evidence' };
  }
  return { status: 'observed', terminal: first.status,
    text: first.status === 'completed' && typeof first.text === 'string' && first.text.trim()
      ? first.text : null };
}

function requestPathTotal(paths, reference, terminal) {
  if (!reference || !terminal) return null;
  const matches = paths.filter(item => item.taskId === reference.taskId && item.route === 'agent-task'
    && ['completed', 'failed', 'interrupted'].includes(item.status));
  const path = matches[0];
  return matches.length === 1 && path.status === terminal && Number.isFinite(path.totalMs)
    && path.totalMs >= 0 ? path.totalMs : null;
}

function scopedVoiceTelemetry(state, reference) {
  if (!reference?.turnId || !UUID.test(reference.turnId) || !UUID.test(reference.runId || '')) {
    return { ...state, timings: [], audio: [] };
  }
  return {
    ...state,
    timings: state.timings.filter(item => item.turn === reference.turnId
      && (!item.nativeRun || item.nativeRun === reference.runId)
      && (item.event !== 'first_model_token' || item.nativeRun === reference.runId)),
    audio: state.audio.filter(item => item.turnId === reference.turnId),
  };
}

function ttsHttpEvidence(reference, requests) {
  const empty = { status: 'unavailable', requestToHeadersMs: null, requestToBodyEndMs: null };
  if (!reference?.turnId || !UUID.test(reference.turnId) || !UUID.test(reference.runId || '')) return empty;
  const matches = requests.filter(item => item.turn === reference.turnId && item.chunk === 1
    && (!item.nativeRun || item.nativeRun === reference.runId));
  if (matches.length > 1) return { ...empty, status: 'ambiguous' };
  const timing = matches[0];
  if (timing && (timing.failed || Number.isInteger(timing.httpStatus)
    && (timing.httpStatus < 200 || timing.httpStatus >= 300))) return { ...empty, status: 'failed' };
  if (!timing || !Number.isFinite(timing.responseStart) || !Number.isFinite(timing.responseEnd)
    || !Number.isInteger(timing.httpStatus) || timing.responseStart < 0
    || timing.responseEnd < timing.responseStart) return empty;
  return {
    status: 'observed',
    requestToHeadersMs: Math.round(timing.responseStart),
    requestToBodyEndMs: Math.round(timing.responseEnd),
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
  const completions = frames.filter(item => item.type === 'conversation.item.input_audio_transcription.completed');
  const transcripts = completions.filter(item => typeof item.transcript === 'string' && item.transcript.trim());
  const audioStart = audio.find(item => item.item === 'ack' && item.event === 'playback-started');
  const ready = timings.find(item => item.event === 'transcript_ready' && typeof item.turn === 'string'
    && item.turn && Number.isFinite(item.elapsedMs));
  const audioEnd = audio.find(item => item.item === 'ack' && item.event === 'playback-ended'
    && item.turnId === ready?.turn && Number.isFinite(item.elapsedMs));
  const ackMs = audioStart && ready && audioStart.turnId === ready.turn && Number.isFinite(audioStart.elapsedMs)
    ? Math.round(audioStart.elapsedMs - ready.elapsedMs) : null;
  return {
    transcript: transcripts.length === 1 ? transcripts[0].transcript : null,
    observedTranscriptCompletionCount: completions.length,
    observedNonemptyTranscriptCount: transcripts.length,
    transcriptEvidenceStatus: transcripts.length === 0 ? 'missing' : transcripts.length === 1 ? 'unique' : 'ambiguous',
    route: null,
    observedPath: path?.route || null,
    ackMs,
    ackEndedMs: audioEnd && ready ? Math.round(audioEnd.elapsedMs - ready.elapsedMs) : null,
    firstAnswerTextMs: elapsedAfter(timings, 'first_answer_text', 'transcript_ready'),
    firstTtsEnqueueMs: elapsedAfter(timings, 'first_tts_enqueue', 'transcript_ready'),
    firstTtsRequestMs: elapsedAfter(timings, 'tts_requested_1', 'transcript_ready'),
    firstTokenMs: elapsedAfter(timings, 'first_model_token', 'transcript_ready'),
    firstAudioMs: elapsedAfter(timings, 'first_audio_played', 'transcript_ready'),
    foregroundCap: null,
    acknowledgementSpeaker: null,
    answerSpeaker: null,
    pass: null,
  };
}

module.exports = { summarize, matchingPaths, matchingTask, taskResultEvidence, requestPathTotal,
  scopedVoiceTelemetry, ttsHttpEvidence, taskEvidence };
