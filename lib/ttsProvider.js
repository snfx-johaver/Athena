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

// Cache TTL for a DEFINITIVE verdict: 5 seconds.
//
// A probe on every utterance would add a round-trip to every sentence Frost
// speaks, which is latency the user hears. 5s is long enough that a burst of
// utterances in one conversational turn costs one probe, and short enough that
// XTTS coming back up is picked up within a few seconds rather than needing a
// restart of the app.
const XTTS_HEALTH_TTL_MS = 5000;

// Cache TTL for an AMBIGUOUS verdict: 1 second.
//
// A probe that TIMED OUT has not proved anything, and caching a
// non-conclusion for the full 5s is what turned one unlucky moment into a
// whole degraded conversational turn. See the contention note below: during a
// streaming answer the utterances arrive in a burst, so a single 5s negative
// covers most of the reply and the owner hears the wrong voice for all of it.
// Re-asking a second later costs one cheap round-trip -- the probe is 7ms when
// XTTS is idle -- and bounds the damage from a bad guess to one sentence.
const XTTS_AMBIGUOUS_TTL_MS = 1000;

// Probe timeout: 750 milliseconds. LOWERED from 1500, which is the opposite of
// what the symptom suggests, so the measurement is recorded here.
//
// Measured against the real server at http://192.168.1.5:10024:
//
//   GET /speakers, XTTS idle .................  5-8 ms  (12 consecutive)
//   GET /speakers, first connection ..........   70 ms  (TCP + TLS-less setup)
//   GET /speakers, DURING a synthesis ........ 3998 ms  (200 OK, eventually)
//   POST /tts_to_audio/, same synthesis ...... 4128 ms
//
// So the 1.5s budget was never tripped by an idle XTTS -- it is 200x the
// observed latency. The trip is CONTENTION: xtts-api-server serialises, so a
// probe issued while a synthesis is in flight blocks for the whole synthesis
// and then answers 200. The old code aborted at 1.5s and recorded a healthy,
// busy XTTS as dead. That is the mechanism behind the owner hearing af_heart
// mid-conversation on a box that was up the entire time.
//
// Given that, a LONGER timeout is the wrong fix and a retry is useless: the
// retry queues behind the same synthesis. Waiting longer only converts "wrong
// voice" into "long stall", and the tradeoff documented in this file is
// explicit that a stall is the worse outcome. The queue is unbounded, so no
// finite budget makes the wait reliably sufficient anyway.
//
// 750ms is therefore >10x the worst measured IDLE latency (70ms, including
// first-connect) and still well under the contention floor. A probe that
// cannot answer inside it is not slow, it is queued -- and that is now
// diagnosed as an AMBIGUOUS result rather than a death sentence, which is what
// actually fixes the defect. The practical effect is that every genuinely-dead
// case gets its answer FASTER than before, and the busy case stops lying.
const XTTS_PROBE_TIMEOUT_MS = 750;

// How long a proven-live XTTS is given the benefit of the doubt: 60 seconds.
//
// THE KEY INFERENCE, and the reason this constant exists:
//
//   A TIMEOUT IS NOT EVIDENCE OF DEATH. A REFUSED CONNECTION IS.
//
// Those two were previously collapsed into one boolean, and they are not the
// same fact. A dead container refuses the TCP connection and the probe fails
// in about a millisecond on a LAN. A BUSY container accepts the connection and
// answers late -- and the single most likely reason it is busy is that it is
// synthesising speech, which is precisely the capability we are probing for.
// Treating "no answer yet" as "dead" throws away a working XTTS because it was
// working.
//
// So an ambiguous result is resolved by RECENCY: if XTTS returned a speaker
// array within the last 60 seconds, it is almost certainly the same process,
// still alive, currently mid-utterance. Prefer the correct voice and let
// /tts_to_audio/ -- which has its own, much longer and much more appropriate
// budget -- be the judge. A definitive failure ignores the grace entirely and
// degrades immediately, as before.
//
// The exposure this buys is bounded and is deliberately closed from the other
// end: an XTTS that dies by HANGING rather than refusing would ride the grace
// until it expires, so the handler calls `reportSynthesisFailure` when a real
// synthesis fails, which revokes the grace at once. One failed utterance, not
// sixty seconds of them.
const XTTS_RECENT_SUCCESS_GRACE_MS = 60000;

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
// Voice/speech provider selection — decoupled from the chat/LLM provider
// ---------------------------------------------------------------------------
// The bug this section fixes: /api/ai/tts and /api/ai/transcribe used to
// derive their own routing straight from cloudProvider (the CHAT provider
// selector). That is correct by accident for four of the five cloudProvider
// values, because 'local', 'anthropic', 'hermes' and 'openclaw' all happened
// to fall into the same "not openai" branch — but it meant a site owner could
// not pick 'openai' for chat without ALSO losing their self-hosted Coqui voice
// and Whisper transcription, with no way to keep one and not the other.
//
// ttsProvider / sttProvider are new, independent settings. Their legal values:
//   'coqui' / 'local' — always use the self-hosted voice/STT pipeline,
//                        regardless of which chat provider is selected.
//   'openai'           — always use OpenAI's cloud voice/Whisper,
//                        regardless of which chat provider is selected.
//   'auto'             — mirror cloudProvider, i.e. reproduce the OLD
//                        implicit coupling exactly (openai chat -> openai
//                        voice, everything else -> self-hosted). Offered as
//                        an explicit opt-in for anyone who actually wants that
//                        mirroring; it is not the default.
//
// The DEFAULT when the setting is absent is the self-hosted value, NOT 'auto'.
// This is deliberate and is not the same choice as resolveFrostEnabled's
// "preserve old behaviour" default above: 'auto' would faithfully reproduce
// today's coupling, but that coupling is the defect being fixed here. A site
// owner who has never touched this setting and switches cloudProvider to
// 'openai' must keep their configured voice, not silently lose it.
const TTS_PROVIDER_VALUES = Object.freeze(['coqui', 'openai', 'elevenlabs', 'auto']);
const STT_PROVIDER_VALUES = Object.freeze(['local', 'openai', 'elevenlabs', 'auto']);

function normalizeProviderMode(value, validValues, defaultValue) {
  const s = String(value == null ? '' : value).trim().toLowerCase();
  return validValues.includes(s) ? s : defaultValue;
}

// configured is whatever is stored at integrations.ttsProvider — may be
// undefined/'' for every deployment that predates this setting.
function resolveTtsProviderMode(configured) {
  return normalizeProviderMode(configured, TTS_PROVIDER_VALUES, 'coqui');
}

function resolveSttProviderMode(configured) {
  return normalizeProviderMode(configured, STT_PROVIDER_VALUES, 'local');
}

// Explicit speech providers are independent of chat; only 'auto' mirrors
// OpenAI chat to OpenAI speech and otherwise keeps self-hosted speech.
function resolveEffectiveTtsRoute(configuredTtsProvider, cloudProvider) {
  const mode = resolveTtsProviderMode(configuredTtsProvider);
  if (mode === 'auto') return cloudProvider === 'openai' ? 'openai' : 'coqui';
  return mode;
}

function resolveEffectiveSttRoute(configuredSttProvider, cloudProvider) {
  const mode = resolveSttProviderMode(configuredSttProvider);
  if (mode === 'auto') return cloudProvider === 'openai' ? 'openai' : 'local';
  return mode;
}

// ---------------------------------------------------------------------------
// Voice chat route
// ---------------------------------------------------------------------------
//
// Same shape as the two above, one layer up: which CHAT provider answers a
// spoken turn, decoupled from which one answers a typed turn.
//
// The reason is latency, and it is measured rather than assumed. A voice turn
// on the openclaw route was captured at 37.56 s for POST /api/ai/chat, against
// TTS calls of 2.5-13 s beside it in the same turn. Chunking cannot fix a
// first token that arrives 37 s in -- there is nothing to chunk yet. The local
// route answers in low single-digit seconds, which is the difference between a
// conversation and a wait.
//
// Legal values, mirroring TTS_PROVIDER_VALUES:
//   'local'   - always answer spoken turns with the local model.
//   'openai' / 'anthropic' / 'hermes' / 'openclaw'
//             - always use that provider for spoken turns.
//   'auto'    - mirror cloudProvider, i.e. reproduce the OLD implicit coupling
//               exactly: one assistant, same backend for voice and text. An
//               operator who wants that sets it explicitly rather than having
//               it hardcoded.
//
// DEFAULT WHEN ABSENT IS 'local', NOT 'auto' -- the same choice, for the same
// reason, as ttsProvider defaulting to 'coqui'. 'auto' would faithfully
// reproduce today's coupling, and that coupling is the defect being fixed.
//
// WHAT THIS DELIBERATELY DOES NOT DO: it does not touch typed chat. The text
// path sends an explicit `provider` on every request (app.js), so it never
// reaches this resolver, and `cloudProvider` keeps meaning exactly what it
// means today. A new key's DEFAULT must not override an operator's EXPLICIT
// existing setting; the ruling on that was to leave text alone.
const VOICE_CHAT_PROVIDER_VALUES = Object.freeze([
  'local', 'openai', 'anthropic', 'hermes', 'openclaw', 'openclaw-talk', 'auto',
]);

function resolveVoiceChatProviderMode(configured) {
  return normalizeProviderMode(configured, VOICE_CHAT_PROVIDER_VALUES, 'local');
}

// Unlike the TTS/STT resolvers there is no two-value collapse here: every
// non-'auto' value is already a concrete chat provider id, and the caller
// validates it against the server's CHAT_PROVIDERS allowlist before use.
//
// 'auto' returns cloudProvider VERBATIM, including values this module has
// never heard of. Sanitising it here would silently answer a spoken turn with
// a provider the operator did not choose, which is the failure mode the
// not_configured 424 exists to make visible instead.
function resolveEffectiveVoiceChatRoute(configuredVoiceChatProvider, cloudProvider) {
  const mode = resolveVoiceChatProviderMode(configuredVoiceChatProvider);
  if (mode === 'auto') return String(cloudProvider || 'local');
  return mode;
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
//
// `xttsDetail` is the probe's own account of itself, threaded through so the
// X-TTS-Fallback header can say WHY rather than merely THAT. "xtts liveness
// probe failed" is true of a stopped container and of a busy one, and those
// call for completely different responses from whoever reads the header.
function selectTtsProvider({ voice, frostEnabled, xttsHealthy, xttsDetail }) {
  if (!isFrostVoice(voice)) {
    return { provider: 'default', fellBack: false, reason: 'voice is not an XTTS-only Frost voice' };
  }
  if (!frostEnabled) {
    return { provider: 'kokoro', fellBack: true, reason: 'FROST_ENABLED is off' };
  }
  if (xttsHealthy === true) {
    return { provider: 'xtts', fellBack: false, reason: 'xtts liveness probe passed' };
  }
  const reason = xttsDetail
    ? `xtts liveness probe failed: ${xttsDetail}`
    : 'xtts liveness probe failed';
  return { provider: 'kokoro', fellBack: true, reason };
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
  const ambiguousTtlMs = Number.isFinite(opts.ambiguousTtlMs)
    ? opts.ambiguousTtlMs
    // Never longer than the definitive TTL. A test that pins ttlMs to 0 to
    // disable caching must not silently retain a 1s ambiguous cache and then
    // fail for a reason that has nothing to do with what it is testing.
    : Math.min(XTTS_AMBIGUOUS_TTL_MS, ttlMs);
  const graceMs = Number.isFinite(opts.graceMs) ? opts.graceMs : XTTS_RECENT_SUCCESS_GRACE_MS;
  const timeoutMs = Number.isFinite(opts.timeoutMs) ? opts.timeoutMs : XTTS_PROBE_TIMEOUT_MS;
  const onResult = typeof opts.onResult === 'function' ? opts.onResult : null;

  // Keyed by base URL: the configured endpoint can change at runtime through
  // the admin settings, and a cache entry for the old host must not answer for
  // the new one.
  const cache = new Map();

  // `kind` is the part that matters, and it is why this returns a verdict
  // rather than a boolean:
  //
  //   'live'      -- 200 with a non-empty speaker array. It is up.
  //   'dead'      -- it ANSWERED, and the answer was wrong (refused connection,
  //                  non-2xx, a body that is not a speaker array, an empty
  //                  one). A conclusion.
  //   'ambiguous' -- it did not answer inside the budget. NOT a conclusion.
  //
  // Collapsing 'dead' and 'ambiguous' into one false is the defect this file
  // now exists to correct.
  async function probe(baseUrl) {
    const url = buildXttsProbeUrl(baseUrl);
    const controller = new AbortController();
    // Two mechanisms, same reasoning as public/js/frost/errors.js: the flag is
    // set before the abort and is therefore reliable on every runtime, whereas
    // keying off `err.name === 'AbortError'` alone would misread a caller's
    // own abort, and an engine that reports the abort reason differently would
    // silently reclassify every timeout as a death.
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; controller.abort(); }, timeoutMs);
    // Deliberately NOT unref'd. An unreferenced timer is skipped outright if
    // nothing else is holding the event loop, which turns the abort -- the one
    // thing guaranteeing this probe is bounded -- into something that fires
    // only most of the time. The timer lives at most XTTS_PROBE_TIMEOUT_MS and
    // is cleared in `finally` on every path, so it cannot delay shutdown by
    // more than the budget it enforces.
    try {
      const resp = await fetchImpl(url, { method: 'GET', signal: controller.signal });
      if (!resp || !resp.ok) {
        return { healthy: false, kind: 'dead', detail: `probe returned HTTP ${resp ? resp.status : 'no response'}` };
      }
      const body = await resp.json();
      if (!Array.isArray(body)) return { healthy: false, kind: 'dead', detail: 'probe body is not a speaker array' };
      if (body.length === 0) return { healthy: false, kind: 'dead', detail: 'probe returned no speakers' };
      return { healthy: true, kind: 'live', detail: `${body.length} speakers loaded` };
    } catch (e) {
      if (timedOut) {
        return {
          healthy: false,
          kind: 'ambiguous',
          detail: `probe did not answer within ${timeoutMs}ms`,
        };
      }
      // Did not time out, so the transport itself objected -- ECONNREFUSED,
      // DNS failure, the port answering nothing. That is a real answer and it
      // means down.
      return { healthy: false, kind: 'dead', detail: (e && e.message) || 'probe threw' };
    } finally {
      clearTimeout(timer);
    }
  }

  // Turns a raw probe verdict into the decision, applying the recency grace.
  // Separated from `probe` so the grace is testable without a fake clock
  // inside the fetch layer.
  function decide(verdict, lastLiveAt, t) {
    if (verdict.kind !== 'ambiguous') return verdict;
    const provenLiveRecently = lastLiveAt !== null && (t - lastLiveAt) < graceMs;
    if (!provenLiveRecently) return verdict;
    return {
      healthy: true,
      kind: 'graced',
      detail: `${verdict.detail}, but it answered ${t - lastLiveAt}ms ago -- ` +
        'treating the timeout as contention, not death',
    };
  }

  async function check(baseUrl) {
    const key = String(baseUrl || '');
    const entry = cache.get(key);
    const t = now();

    if (entry && entry.inflight) return entry.inflight;
    if (entry) {
      const entryTtl = entry.kind === 'ambiguous' ? ambiguousTtlMs : ttlMs;
      if (t - entry.at < entryTtl) return entry.healthy;
    }

    // `lastLiveAt` outlives individual cache entries on purpose -- it is the
    // memory that makes the grace possible, and expiring it with the verdict
    // it came from would defeat the whole mechanism.
    const lastLiveAt = entry && typeof entry.lastLiveAt === 'number' ? entry.lastLiveAt : null;

    // `probe` is total -- it returns a result object on every path, including
    // throws and timeouts -- so this chain cannot reject and needs no .catch().
    // Both outcomes are cached: caching only the healthy answer would put a
    // probe round-trip in front of every utterance for exactly as long as XTTS
    // is down, which is when latency is already worst.
    const inflight = probe(baseUrl).then((raw) => {
      const at = now();
      const result = decide(raw, lastLiveAt, at);
      cache.set(key, {
        at,
        healthy: result.healthy,
        kind: result.kind,
        detail: result.detail,
        lastLiveAt: raw.kind === 'live' ? at : lastLiveAt,
        inflight: null,
      });
      if (onResult) {
        // A logging failure must not be able to flip a healthy XTTS to dead.
        try { onResult({ url: buildXttsProbeUrl(baseUrl), ...result }); } catch { /* not worth losing speech over */ }
      }
      return result.healthy;
    });

    cache.set(key, {
      at: entry ? entry.at : 0,
      healthy: entry ? entry.healthy : false,
      kind: entry ? entry.kind : 'dead',
      detail: entry ? entry.detail : '',
      lastLiveAt,
      inflight,
    });
    return inflight;
  }

  // Why the probe reached its verdict, for the X-TTS-Fallback header. A
  // degradation the caller cannot explain is only half-visible: "xtts liveness
  // probe failed" does not distinguish a stopped container from a busy one,
  // and those need different responses from whoever reads it.
  check.lastVerdict = function lastVerdict(baseUrl) {
    const entry = cache.get(String(baseUrl || ''));
    if (!entry) return null;
    return { healthy: entry.healthy, kind: entry.kind, detail: entry.detail };
  };

  // Closes the grace window from the other end.
  //
  // The grace assumes an unanswered probe means "busy", which is right for a
  // live box and wrong for one that died by hanging rather than by refusing
  // connections. This is how the handler reports that it actually tried to
  // synthesise and failed: the proof of liveness is revoked, so the next
  // ambiguous probe degrades immediately instead of riding the remaining
  // grace. Without it, a black-holed XTTS would be retried for a full minute
  // and every one of those turns would stall before falling back.
  check.reportSynthesisFailure = function reportSynthesisFailure(baseUrl, detail) {
    const key = String(baseUrl || '');
    cache.set(key, {
      at: now(),
      healthy: false,
      kind: 'dead',
      detail: detail || 'a real synthesis request failed',
      lastLiveAt: null,
      inflight: null,
    });
  };

  check.reset = function reset() { cache.clear(); };
  return check;
}

function speechLatencyMetadata(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)
      || typeof value.turn !== 'string' || !(/^[a-z0-9]{6,12}-[a-z0-9]{4,16}$/i.test(value.turn)
        || /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(value.turn))
      || !Number.isSafeInteger(value.chunk) || value.chunk < 1 || value.chunk > 10000
      || value.nativeRun !== undefined && (typeof value.nativeRun !== 'string'
        || !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(value.nativeRun))) return null;
  return { turn: value.turn, chunk: value.chunk, ...(value.nativeRun ? { nativeRun: value.nativeRun } : {}) };
}

// Serialise XTTS synthesis. ONE request on the wire, ever.
//
// WHY THIS EXISTS
//
// xtts-api-server corrupts its output when two syntheses overlap. Two
// concurrent requests for DIFFERENT text come back HTTP 200, well-formed,
// of plausible length, and BYTE-IDENTICAL -- one caller is served the
// other's audio. A second arm of the same race returns 500 or aborts the
// response stream mid-copy, which is the XTTS->Kokoro fallback that was
// attributed to "Coqui being flaky" for months.
//
// Reproduced repeatedly against http://192.168.1.5:10024 -- the port
// production actually uses -- including with two real sentences from an
// answer the owner heard go wrong:
//
//   A : 200  229452 bytes  md5 e40991dd9acf...
//   B : 200  229452 bytes  md5 e40991dd9acf...   <-- identical
//
// A sequential control over the same texts is always correct and distinct.
// The defect is upstream and we cannot patch it. This is the chokepoint we
// own, so it is serialised here.
//
// WHY THE LOCK IS HELD THROUGH THE RESPONSE BODY, NOT JUST THE HEADERS
//
// fetch() resolves when XTTS STARTS replying; the audio is still being read
// off the far side at that point. Releasing there would let the next
// synthesis begin while the previous response was still draining.
//
// That is not a theoretical worry. Across repeated concurrent runs against
// :10024 the second arm of this race showed up as
// `Error while copying content to a stream` -- once on BOTH halves of a
// pair, and once on one half while the other returned 200. Those are
// failures DURING body transfer, not at connect time, which is what an
// output file being replaced mid-read looks like. A headers-release design
// would have rebuilt the race one layer down and left exactly this arm open.
//
// The cost is the previous response's transfer time, tens of milliseconds
// on this LAN against a multi-second synthesis. Streaming to the client is
// unaffected; only the START of the next synthesis waits.
//
// WHAT THE OWNER HEARD, AND WHY
//
// The client dispatches two chunks at once. Chunk A's audio was returned
// for both, so A was spoken twice and B was never spoken at all. That is
// exactly "some text is not being spoken, while others repeat".
//
// WHY NOT IN THE ADAPTER ON :10022
//
// There is an OpenAI-shaped adapter in front of XTTS and it does hold a
// mutex, but production does not use it: coquiTtsUrl is
// http://192.168.1.5:10024 and the handler posts /tts_to_audio/ directly.
// A lock on a door nobody opens protects nothing. Before fixing a
// component, prove production traffic reaches it.
//
// CONSTRAINTS THIS MUST KEEP
//
//   - No queue-depth limit and no 503. Dropping audio is worse than
//     waiting for it.
//   - A rejected predecessor must NOT poison the queue -- the chain is
//     advanced on both settle paths.
//   - The uncontended path must not get slower: with an empty queue the
//     task starts on the next microtask, with no timer and no polling.
//   - Callers that serialise here now wait longer, so any client-side
//     timeout must cover a queued wait. See the TTS call sites in
//     public/js/frost/VoiceController.js, which set retryOnTimeout:false
//     for exactly this reason: our own deadline expiring is not evidence
//     the far side failed, and retrying a queued request starts a SECOND
//     synthesis rather than replacing the first.
function createSingleFlightQueue() {
  let tail = Promise.resolve();
  let depth = 0;
  let maxDepth = 0;

  function run(task) {
    depth += 1;
    if (depth > maxDepth) maxDepth = depth;
    const started = tail.then(task, task);
    // Advance the chain on BOTH paths. If a synthesis rejects and we chained
    // only the success path, every later caller would inherit that rejection
    // and the queue would be permanently broken after one upstream 500 --
    // which is a failure mode this very defect produces.
    tail = started.then(() => {}, () => {});
    return started.then(
      (value) => { depth -= 1; return value; },
      (err) => { depth -= 1; throw err; },
    );
  }

  run.depth = () => depth;
  run.maxDepth = () => maxDepth;
  run.reset = () => { tail = Promise.resolve(); depth = 0; maxDepth = 0; };
  return run;
}

module.exports = {
  speechLatencyMetadata,
  FROST_VOICES,
  XTTS_LIVENESS_PATH,
  XTTS_HEALTH_TTL_MS,
  XTTS_AMBIGUOUS_TTL_MS,
  XTTS_RECENT_SUCCESS_GRACE_MS,
  XTTS_PROBE_TIMEOUT_MS,
  TTS_PROVIDER_VALUES,
  STT_PROVIDER_VALUES,
  isFrostVoice,
  parseFlag,
  resolveFrostEnabled,
  resolveTtsProviderMode,
  resolveSttProviderMode,
  resolveEffectiveTtsRoute,
  resolveEffectiveSttRoute,
  resolveVoiceChatProviderMode,
  resolveEffectiveVoiceChatRoute,
  VOICE_CHAT_PROVIDER_VALUES,
  buildXttsProbeUrl,
  shouldProbeXtts,
  selectTtsProvider,
  createXttsHealthChecker,
  createSingleFlightQueue,
};
