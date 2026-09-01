'use strict';

// Health-first TTS provider selection for /api/ai/tts.
//
// The bug this exists to fix: the Frost voices (`frost`, `frost_clean`) are
// served by Coqui XTTS on :10024, and the handler used to POST to
// /tts_to_audio/ unconditionally. If XTTS was down, unloaded or still cold,
// the response was a bare 502 and the user got SILENCE -- while Kokoro on
// :10021, a healthy OpenAI-compatible TTS, sat idle and could have spoken the
// same sentence. So: probe first, and degrade to Kokoro rather than failing.
//
// ---------------------------------------------------------------------------
// WHY /speakers AND NOT /health
// ---------------------------------------------------------------------------
// xtts-api-server does NOT expose /health. GET :10024/health returns 404, and
// that 404 is normal, not a fault. Probing it would mark XTTS dead on every
// single request, permanently and silently routing every Frost utterance to
// Kokoro -- while every response stayed HTTP 200. The wrong voice, forever,
// with a green dashboard: a failure that looks exactly like success.
//
// GET :10024/speakers is the liveness signal instead. It is instant (no
// synthesis), it returns 200 with a JSON array of the loaded speaker names,
// and it exercises the same process and model registry that /tts_to_audio/
// needs. Down or unloaded, it does not answer 200-with-an-array. So it
// genuinely distinguishes up from down, where /health cannot distinguish
// anything at all.
//
// A non-empty ARRAY is required, not merely a 200. A 200 carrying something
// else means we are not talking to xtts-api-server -- a proxy error page, a
// captive portal, the wrong container on a reused port -- and pretending that
// is a healthy XTTS is how you get a 502 one millisecond later.
//
// XTTS_LIVENESS_PATH is exported so a test can assert, mechanically, that the
// probe is not aimed at /health.
const XTTS_LIVENESS_PATH = '/speakers';

// Cache TTL: 5 seconds.
//
// A probe on every utterance would add a round-trip to every sentence Frost
// speaks, which is latency the user hears. 5s is long enough that a burst of
// utterances in one conversational turn costs one probe, and short enough that
// XTTS coming back up is picked up within a few seconds rather than needing a
// restart of the app.
const XTTS_HEALTH_TTL_MS = 5000;

// Probe timeout: 1.5 seconds.
//
// XTTS COLD-START on first synthesis can take tens of seconds -- but /speakers
// answers from memory and is effectively instant. So a short timeout is right
// here and would be badly wrong on /tts_to_audio/. If the probe cannot answer
// in 1.5s the box is not in a state to synthesise promptly either, and waiting
// longer just stalls speech. Erring towards Kokoro is audible and recoverable;
// erring towards a stalled request is not.
const XTTS_PROBE_TIMEOUT_MS = 1500;

// The voices that only XTTS can produce. Anything else was never an XTTS
// request in the first place and is untouched by this module.
const FROST_VOICES = Object.freeze(['frost', 'frost_clean']);

function isFrostVoice(voice) {
  return FROST_VOICES.includes(String(voice == null ? '' : voice).trim());
}

// ---------------------------------------------------------------------------
// FROST_ENABLED
// ---------------------------------------------------------------------------
// Tri-state parse: true / false / undefined. `undefined` means "this candidate
// said nothing", which is what lets a lower-precedence source be reached.
//
// The trap: the getters around this in server.js are written as
// `settings.x || process.env.X || default`, and for a BOOLEAN that is broken --
// a stored `false` is falsy, so it falls through to the env var and then to the
// default, and turning the flag off in the admin UI would do nothing at all.
// Hence a candidate-based resolver, the same shape as lib/redisDefaults.js:
// the first DEFINED candidate wins, including when it is `false`.
function parseFlag(value) {
  if (value === true || value === false) return value;
  if (value === null || value === undefined) return undefined;
  const s = String(value).trim().toLowerCase();
  if (s === '') return undefined;
  if (['1', 'true', 'yes', 'on', 'enabled'].includes(s)) return true;
  if (['0', 'false', 'no', 'off', 'disabled'].includes(s)) return false;
  // An unrecognised value is not a vote. Falling through to the default beats
  // guessing, and beats crashing the TTS route over a typo in .env.
  return undefined;
}

// Defaults to ENABLED so merging this changes nothing for an existing
// deployment: Frost keeps its voice unless someone opts out.
function resolveFrostEnabled(...candidates) {
  for (const candidate of candidates) {
    const parsed = parseFlag(candidate);
    if (parsed !== undefined) return parsed;
  }
  return true;
}

// ---------------------------------------------------------------------------
// Probe URL
// ---------------------------------------------------------------------------
function buildXttsProbeUrl(baseUrl) {
  const base = String(baseUrl == null ? '' : baseUrl).trim().replace(/\/+$/, '');
  return base + XTTS_LIVENESS_PATH;
}

// ---------------------------------------------------------------------------
// Selection
// ---------------------------------------------------------------------------
// Split deliberately in two. `shouldProbeXtts` answers "may we even talk to
// XTTS", so the FROST_ENABLED=false case is provable without needing to observe
// that no HTTP call happened; `selectTtsProvider` is then a pure function of
// facts already gathered.
function shouldProbeXtts({ voice, frostEnabled }) {
  return Boolean(frostEnabled) && isFrostVoice(voice);
}

// xttsHealthy is `null` when no probe was run (not a Frost voice, or the flag
// is off). It is never treated as "healthy".
function selectTtsProvider({ voice, frostEnabled, xttsHealthy }) {
  if (!isFrostVoice(voice)) {
    return { provider: 'default', fellBack: false, reason: 'voice is not an XTTS-only Frost voice' };
  }
  if (!frostEnabled) {
    return { provider: 'kokoro', fellBack: true, reason: 'FROST_ENABLED is off' };
  }
  if (xttsHealthy === true) {
    return { provider: 'xtts', fellBack: false, reason: 'xtts liveness probe passed' };
  }
  return { provider: 'kokoro', fellBack: true, reason: 'xtts liveness probe failed' };
}

// ---------------------------------------------------------------------------
// Health checker
// ---------------------------------------------------------------------------
// A factory rather than a module-level singleton so a test gets its own cache
// and its own clock, and cannot be polluted by another test's probe.
function createXttsHealthChecker(options) {
  const opts = options || {};
  const fetchImpl = opts.fetchImpl || globalThis.fetch;
  const now = opts.now || Date.now;
  const ttlMs = Number.isFinite(opts.ttlMs) ? opts.ttlMs : XTTS_HEALTH_TTL_MS;
  const timeoutMs = Number.isFinite(opts.timeoutMs) ? opts.timeoutMs : XTTS_PROBE_TIMEOUT_MS;
  const onResult = typeof opts.onResult === 'function' ? opts.onResult : null;

  // Keyed by base URL: the configured endpoint can change at runtime through
  // the admin settings, and a cache entry for the old host must not answer for
  // the new one.
  const cache = new Map();

  async function probe(baseUrl) {
    const url = buildXttsProbeUrl(baseUrl);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    if (typeof timer.unref === 'function') timer.unref();
    try {
      const resp = await fetchImpl(url, { method: 'GET', signal: controller.signal });
      if (!resp || !resp.ok) return { healthy: false, detail: `probe returned HTTP ${resp ? resp.status : 'no response'}` };
      const body = await resp.json();
      if (!Array.isArray(body)) return { healthy: false, detail: 'probe body is not a speaker array' };
      if (body.length === 0) return { healthy: false, detail: 'probe returned no speakers' };
      return { healthy: true, detail: `${body.length} speakers loaded` };
    } catch (e) {
      return { healthy: false, detail: (e && e.message) || 'probe threw' };
    } finally {
      clearTimeout(timer);
    }
  }

  async function check(baseUrl) {
    const key = String(baseUrl || '');
    const entry = cache.get(key);
    const t = now();

    if (entry && entry.inflight) return entry.inflight;
    if (entry && t - entry.at < ttlMs) return entry.healthy;

    // `probe` is total -- it returns a result object on every path, including
    // throws and timeouts -- so this chain cannot reject and needs no .catch().
    // Both outcomes are cached: caching only the healthy answer would put a
    // probe round-trip in front of every utterance for exactly as long as XTTS
    // is down, which is when latency is already worst.
    const inflight = probe(baseUrl).then((result) => {
      cache.set(key, { at: now(), healthy: result.healthy, inflight: null });
      if (onResult) {
        // A logging failure must not be able to flip a healthy XTTS to dead.
        try { onResult({ url: buildXttsProbeUrl(baseUrl), ...result }); } catch { /* not worth losing speech over */ }
      }
      return result.healthy;
    });

    cache.set(key, { at: entry ? entry.at : 0, healthy: entry ? entry.healthy : false, inflight });
    return inflight;
  }

  check.reset = function reset() { cache.clear(); };
  return check;
}

module.exports = {
  FROST_VOICES,
  XTTS_LIVENESS_PATH,
  XTTS_HEALTH_TTL_MS,
  XTTS_PROBE_TIMEOUT_MS,
  isFrostVoice,
  parseFlag,
  resolveFrostEnabled,
  buildXttsProbeUrl,
  shouldProbeXtts,
  selectTtsProvider,
  createXttsHealthChecker,
};
