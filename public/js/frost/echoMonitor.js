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
  const pending = new Map();

  function queueFix(issue, evidence) {
    if (queued.has(issue)) return;
    queued.add(issue);
    if (queued.size > MAX_TRACKED_TURNS * 2) queued.delete(queued.values().next().value);
    defer(() => {
      void (async () => {
        if (!pending.has(issue)) pending.set(issue, {
          idempotencyKey: globalThis.crypto.randomUUID(), kind: issue, evidence,
        });
        const token = await csrfToken(fetchImpl);
        const response = await fetchImpl('/api/frost/grid/findings', {
          method: 'POST',
          cache: 'no-store',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': token },
          body: JSON.stringify(pending.get(issue)),
        });
        const result = await response.json();
        if (!response.ok || !UUID_RE.test(result?.finding?.id || '')
            || result.finding.source !== 'echo-browser-monitor' || result.finding.kind !== issue) {
          throw new Error(`GRID findings queue rejected or returned an invalid receipt (${response.status})`);
        }
        logger?.log?.('[Frost] ECHO browser finding queued', {
          findingId: result.finding.id, kind: issue,
        });
        pending.delete(issue);
      })().catch(error => {
        queued.delete(issue);
        logger?.warn?.('[Frost] ECHO finding queue failed:', error?.message || 'request failed');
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
          && latencyWindow.every(sample => Number.isSafeInteger(sample) && sample >= 0 && sample <= 600000)
          && latencyWindow.filter(sample => sample > FIRST_AUDIO_TARGET_MS).length >= LATENCY_ALERT_COUNT) {
        queueFix('voice-latency', { latenciesMs: latencyWindow });
      }
    }
    if (record.event === 'tts_playback_incomplete'
        && Number.isSafeInteger(record.failedChunks) && record.failedChunks > 0 && record.failedChunks <= 1000) {
      queueFix('playback-failure', { failedChunks: record.failedChunks });
    }
    if (record.event === 'voice_service_unavailable'
        && Number.isInteger(record.status) && (record.status === 424 || (record.status >= 500 && record.status <= 599))) {
      queueFix('voice-service-failure', { status: record.status });
    }
    return true;
  }

  return { observe };
}
