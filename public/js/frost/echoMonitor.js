const FIRST_AUDIO_TARGET_MS = 500;
const MAX_TRACKED_TURNS = 100;
const LATENCY_WINDOW_SIZE = 5;
const LATENCY_ALERT_COUNT = 3;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const TURN_ID_RE = /^[a-z0-9-]{1,40}$/i;
const MONITORED_EVENTS = new Set([
  'first_answer_text', 'first_audio_played', 'tts_playback_incomplete', 'voice_service_unavailable',
]);

async function csrfToken(fetchImpl) {
  const current = globalThis.window?.snfxRefreshCsrfToken
    ? await globalThis.window.snfxRefreshCsrfToken()
    : globalThis.window?.snfxCsrfToken?.();
  if (typeof current === 'string' && current) return current;
  const response = await fetchImpl('/api/csrf', { cache: 'no-store', credentials: 'same-origin' });
  if (!response.ok) throw new Error(`CSRF token request failed (${response.status})`);
  const body = await response.json();
  if (typeof body?.token !== 'string' || !body.token) throw new Error('CSRF token response was invalid');
  return body.token;
}

export function createEchoMonitor({
  fetchImpl = (...args) => globalThis.fetch(...args),
  defer = callback => globalThis.setTimeout(callback, 0),
  logger = globalThis.console,
} = {}) {
  const turns = new Map();
  const queued = new Set();

  function queueFix(target, issue, turn, objective) {
    const key = `${target}:${issue}`;
    if (queued.has(key)) return;
    queued.add(key);
    if (queued.size > MAX_TRACKED_TURNS * 2) queued.delete(queued.values().next().value);
    defer(() => {
      void (async () => {
        const token = await csrfToken(fetchImpl);
        const operation = target === 'grid' ? 'infrastructure.inspect' : 'implementation.plan';
        const response = await fetchImpl('/api/frost/tasks', {
          method: 'POST',
          cache: 'no-store',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': token },
          body: JSON.stringify({
            title: `ECHO: ${target === 'grid' ? 'Inspect voice service health' : 'Review voice output regression'}`,
            objective,
            runtimeId: 'openclaw',
            agentId: target,
            sensitivity: 'private',
            execution: { operation, approvalMode: 'observe' },
          }),
        });
        const result = await response.json();
        if (!response.ok || !UUID_RE.test(result?.task?.id || '')) {
          throw new Error(`Task queue rejected or returned no task receipt (${response.status})`);
        }
        logger?.log?.('[Frost] ECHO fix task queued', {
          target, taskId: result.task.id, turn,
        });
      })().catch(error => {
        logger?.warn?.('[Frost] ECHO fix task queue failed:', error?.message || 'request failed');
      });
    });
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
        queueFix('forge', 'voice-latency', record.turn,
          `ECHO measured first-answer-text to first-audio latencies of ${latencyWindow.join(', ')} ms `
          + `over ${LATENCY_WINDOW_SIZE} voice turns; ${latencyWindow.filter(sample => sample > FIRST_AUDIO_TARGET_MS).length} `
          + `exceeded ${FIRST_AUDIO_TARGET_MS} ms. Values use the same browser clock per turn. `
          + 'Inspect the voice streaming and TTS application path, identify a source-backed cause, '
          + 'and propose a tracked implementation fix. Do not infer the cause or change production.');
      }
    }
    if (record.event === 'tts_playback_incomplete'
        && Number.isSafeInteger(record.failedChunks) && record.failedChunks > 0) {
      queueFix('forge', 'playback-failure', record.turn,
        `ECHO observed ${record.failedChunks} failed voice playback chunk(s) in turn ${record.turn}; `
        + 'inspect the application voice playback and synthesis path, and propose a tracked fix '
        + 'using current evidence. No transcript or answer content was retained.');
    }
    if (record.event === 'voice_service_unavailable'
        && Number.isInteger(record.status) && (record.status === 424 || (record.status >= 500 && record.status <= 599))) {
      queueFix('grid', 'voice-service-failure', record.turn,
        `ECHO observed voice service HTTP ${record.status} in turn ${record.turn}; inspect current `
        + 'authorized voice-provider and infrastructure health, then report an evidence-backed '
        + 'remediation task. Do not change or restart services.');
    }
    return true;
  }

  return { observe };
}
