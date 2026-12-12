const FIRST_AUDIO_TARGET_MS = 500;
const MAX_TRACKED_TURNS = 100;
const LATENCY_WINDOW_SIZE = 5;
const LATENCY_ALERT_COUNT = 3;
const TURN_ID_RE = /^[a-z0-9-]{1,40}$/i;
const MONITORED_EVENTS = new Set([
  'first_answer_text', 'first_audio_played', 'tts_playback_incomplete', 'voice_service_unavailable',
]);

export function createEchoMonitor({
  logger = globalThis.console,
} = {}) {
  const turns = new Map();
  const queued = new Set();

  function queueFix(issue, turn) {
    if (queued.has(issue)) return;
    queued.add(issue);
    if (queued.size > MAX_TRACKED_TURNS * 2) queued.delete(queued.values().next().value);
    logger?.warn?.('[Frost] ECHO remediation dispatch is parked: GRID-only fix-queue binding is unavailable',
      { issue, turn });
  }

  function observe(record) {
    if (!record || record.clock !== 'browser' || typeof record.turn !== 'string'
        || !TURN_ID_RE.test(record.turn) || !MONITORED_EVENTS.has(record.event)
        || !Number.isFinite(record.elapsedMs) || record.elapsedMs < 0) return false;
    const turn = turns.get(record.turn) || {};
    if (record.event === 'first_answer_text' && turn.answerMs === undefined) {
      turn.answerMs = record.elapsedMs;
    }
    turns.delete(record.turn);
    turns.set(record.turn, turn);
    while (turns.size > MAX_TRACKED_TURNS) turns.delete(turns.keys().next().value);

    logger?.log?.('[Frost] ECHO observation', {
      turn: record.turn,
      event: record.event,
      elapsedMs: record.elapsedMs,
    });

    if (record.event === 'first_audio_played' && Number.isFinite(turn.answerMs)) {
      const latencyMs = Math.round(record.elapsedMs - turn.answerMs);
      turn.latencyMs = latencyMs;
      const latencyWindow = [...turns.values()].map(item => item.latencyMs)
        .filter(Number.isFinite).slice(-LATENCY_WINDOW_SIZE);
      if (latencyWindow.length === LATENCY_WINDOW_SIZE
          && latencyWindow.filter(sample => sample > FIRST_AUDIO_TARGET_MS).length >= LATENCY_ALERT_COUNT) {
        queueFix('voice-latency', record.turn);
      }
    }
    if (record.event === 'tts_playback_incomplete'
        && Number.isSafeInteger(record.failedChunks) && record.failedChunks > 0) {
      queueFix('playback-failure', record.turn);
    }
    if (record.event === 'voice_service_unavailable'
        && Number.isInteger(record.status) && (record.status === 424 || (record.status >= 500 && record.status <= 599))) {
      queueFix('voice-service-failure', record.turn);
    }
    return true;
  }

  return { observe };
}
