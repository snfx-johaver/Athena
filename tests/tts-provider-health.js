// Regression probe for health-first TTS provider selection and FROST_ENABLED.
//
// The bug this defends against: /api/ai/tts routed the Frost voices (`frost`,
// `frost_clean`) to Coqui XTTS on :10024 unconditionally. There was no health
// check anywhere in the path. When XTTS was down, unloaded or restarting, the
// handler returned a bare 502 and the user got SILENCE -- while Kokoro on
// :10021, a healthy OpenAI-compatible TTS, sat idle next to it.
//
// The fix introduces a liveness probe and a fallback, which brings its own,
// worse failure mode -- and that is what most of this file is actually about.
//
// ---------------------------------------------------------------------------
// THE TRAP: /health ON :10024 DOES NOT EXIST
// ---------------------------------------------------------------------------
// xtts-api-server exposes no /health. GET :10024/health returns 404, and that
// 404 is NORMAL, not a fault. Point the probe at it and every request marks
// XTTS dead, every Frost utterance falls back to Kokoro, and every response is
// still HTTP 200. The wrong voice, permanently, with a green suite and a clean
// log: a degradation indistinguishable from success unless someone listens.
//
// So the probe targets /speakers, and this file proves that mechanically (the
// path is not /health) AND behaviourally, against a fake XTTS that reproduces
// the real service's 404-on-/health. Repoint the probe at /health and the
// behavioural assertion goes red, because the fake answers it exactly the way
// the NAS does.
//
// Like tests/music-logged-in.js and tests/kometa-sort.js, the route assertions
// execute the SHIPPED source -- the handler and its getters are lifted out of
// server.js by pattern and evaluated in a vm sandbox -- rather than a
// re-implementation, which would pass forever while the real code was broken.
//
// Run: node tests/tts-provider-health.js

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { previewText } = require('../lib/logPreview');

const ROOT = path.join(__dirname, '..');

const {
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
} = require('../lib/ttsProvider');

let pass = 0, fail = 0;
function ok(cond, name, detail) {
  if (cond) { pass++; console.log(`  \u2713 ${name}`); }
  else { fail++; console.error(`  \u2717 ${name}${detail ? `\n      ${detail}` : ''}`); }
}
function eq(actual, expected, name) {
  ok(actual === expected, name, `expected ${JSON.stringify(expected)}\n      actual   ${JSON.stringify(actual)}`);
}

// ---------------------------------------------------------------------------
// Completion guard.
//
// This suite is async, and an async suite can END EARLY AND SILENTLY: if the
// event loop drains while a promise is still pending, Node exits 0 and every
// assertion after that point simply never runs. The console shows a column of
// ticks and `npm test` goes green.
//
// That already happened once while writing this file -- the abort-timeout case
// uses an unref'd timer, nothing else held the loop open, and the run stopped
// two-thirds of the way through reporting success. It is the same class of
// silent-success failure the rest of this file guards, so it is guarded here
// rather than trusted.
//
// The floor is a deliberate under-count: it must not need editing for every
// assertion added, but it must catch a run that stops early.
const MIN_ASSERTIONS = 60;
let completed = false;
process.on('exit', (code) => {
  if (completed && fail === 0) return;
  if (!completed) {
    console.error('\n  \u2717 the suite did not run to completion -- it exited early after ' +
      `${pass + fail} assertions. An async suite that stops mid-way exits 0 and reports\n` +
      '      a green run that proves nothing. Something above left a promise pending.');
  }
  if (code === 0) process.exitCode = 1;
});

console.log('\ntts provider health-first selection\n' + '\u2500'.repeat(52));

// ===========================================================================
// A. The probe target. The single most dangerous line in the change.
// ===========================================================================
console.log('\n  probe target (lib/ttsProvider.js)');

eq(XTTS_LIVENESS_PATH, '/speakers', 'the XTTS liveness path is /speakers');

ok(XTTS_LIVENESS_PATH !== '/health',
  'the XTTS liveness path is NOT /health',
  'xtts-api-server answers 404 on /health. Probing it marks XTTS dead on every ' +
  'request, so every Frost utterance silently degrades to Kokoro while still ' +
  'returning 200 -- the wrong voice, forever, with nothing in the logs.');

const PROBE_URL = buildXttsProbeUrl('http://192.168.1.5:10024');
eq(PROBE_URL, 'http://192.168.1.5:10024/speakers', 'the probe URL is built against /speakers');
ok(!/\/health\/?$/.test(PROBE_URL), 'the probe URL does not end in /health');
eq(buildXttsProbeUrl('http://192.168.1.5:10024/'), 'http://192.168.1.5:10024/speakers',
  'a trailing slash on the configured base does not produce a double slash');

// ===========================================================================
// B. A fake XTTS that answers the way the real one does.
//
// Fixture, measured against voice-coqui-xtts on the NAS:
//   GET /speakers -> 200 ["calm_female","female","male","frost","frost_clean"]
//   GET /health   -> 404   (no such route; this is normal, not a fault)
//
// Any probe path other than /speakers therefore looks DOWN to this fake, which
// is precisely how the real service would behave.
// ===========================================================================
console.log('\n  liveness probe against a fake xtts-api-server');

const REAL_SPEAKERS = ['calm_female', 'female', 'male', 'frost', 'frost_clean'];

// Every URL any fake XTTS is asked for, across every case in this file, so the
// "never /health" claim can be made about the shipped handler's real probe and
// not just about the library in isolation.
const ALL_PROBE_URLS = [];

function fakeXtts({ up = true } = {}) {
  const seen = [];
  const impl = async (url) => {
    seen.push(url);
    ALL_PROBE_URLS.push(url);
    if (!up) throw Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' });
    const p = new URL(url).pathname;
    if (p === '/speakers') {
      return { ok: true, status: 200, json: async () => REAL_SPEAKERS };
    }
    // Everything else -- /health included -- is a 404 from this server.
    return { ok: false, status: 404, json: async () => { throw new Error('not json'); } };
  };
  impl.seen = seen;
  return impl;
}

(async () => {
  // ---- up ----
  {
    const fetchImpl = fakeXtts({ up: true });
    const check = createXttsHealthChecker({ fetchImpl, ttlMs: 0 });
    ok(await check('http://192.168.1.5:10024'), 'a running XTTS probes healthy',
      'the fake answers 200 with the real speaker array on /speakers and 404 everywhere ' +
      'else. A false here means the probe is aimed somewhere the service does not serve ' +
      '-- /health being the obvious candidate.');
    ok(fetchImpl.seen.every(u => new URL(u).pathname !== '/health'),
      'the probe never requested /health',
      `probe requested: ${fetchImpl.seen.join(', ')}`);
  }

  // ---- down: the other half of "distinguishes up from down" ----
  {
    const fetchImpl = fakeXtts({ up: false });
    const check = createXttsHealthChecker({ fetchImpl, ttlMs: 0 });
    eq(await check('http://192.168.1.5:10024'), false, 'a refused connection probes unhealthy');
  }

  // A probe that returns true for everything is not a probe. These pin down the
  // ways a 200 can still mean "do not send synthesis here".
  {
    const check = createXttsHealthChecker({ ttlMs: 0, fetchImpl: async () => ({ ok: false, status: 503, json: async () => [] }) });
    eq(await check('http://x:10024'), false, 'a 5xx probes unhealthy');
  }
  {
    const check = createXttsHealthChecker({ ttlMs: 0, fetchImpl: async () => ({ ok: true, status: 200, json: async () => [] }) });
    eq(await check('http://x:10024'), false, 'a 200 with no speakers loaded probes unhealthy');
  }
  {
    // A proxy error page, a captive portal, or the wrong container on a reused
    // port. Treating that as a healthy XTTS just moves the 502 one step later.
    const check = createXttsHealthChecker({ ttlMs: 0, fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ status: 'ok' }) }) });
    eq(await check('http://x:10024'), false, 'a 200 that is not a speaker array probes unhealthy');
  }
  {
    const check = createXttsHealthChecker({ ttlMs: 0, fetchImpl: async () => { throw new Error('boom'); } });
    eq(await check('http://x:10024'), false, 'a probe that throws is unhealthy, not a crash');
  }

  // ---- timeout: short, because /speakers is instant even when synthesis is not ----
  ok(XTTS_PROBE_TIMEOUT_MS > 0 && XTTS_PROBE_TIMEOUT_MS <= 3000,
    `the probe timeout is short (${XTTS_PROBE_TIMEOUT_MS}ms)`,
    'XTTS cold-start on first synthesis takes tens of seconds, but /speakers answers ' +
    'from memory. A long timeout here stalls speech for no benefit.');
  {
    let aborted = false;
    // The probe timer is unref'd on purpose (a pending health check must not
    // hold a shutdown open), so nothing here would keep the event loop alive
    // while we wait for it. This keepalive does.
    const keepalive = setInterval(() => {}, 5);
    const check = createXttsHealthChecker({
      ttlMs: 0,
      timeoutMs: 10,
      fetchImpl: (url, opts) => new Promise((resolve, reject) => {
        opts.signal.addEventListener('abort', () => { aborted = true; reject(new Error('aborted')); });
      }),
    });
    eq(await check('http://x:10024'), false, 'a hanging probe times out and reports unhealthy');
    ok(aborted, 'the hanging probe was actually aborted, not merely abandoned');
    clearInterval(keepalive);
  }

  // ---- caching ----
  console.log('\n  probe caching');

  ok(XTTS_HEALTH_TTL_MS > 0 && XTTS_HEALTH_TTL_MS <= 30000,
    `the health cache TTL is a few seconds (${XTTS_HEALTH_TTL_MS}ms)`,
    'no cache puts a round-trip in front of every utterance; a long one keeps ' +
    'serving the wrong voice for minutes after XTTS comes back.');

  {
    let clock = 1000;
    let hits = 0;
    const check = createXttsHealthChecker({
      now: () => clock,
      ttlMs: 5000,
      fetchImpl: async () => { hits++; return { ok: true, status: 200, json: async () => REAL_SPEAKERS }; },
    });
    await check('http://x:10024');
    await check('http://x:10024');
    await check('http://x:10024');
    eq(hits, 1, 'repeat requests inside the TTL reuse the cached result');
    clock += 5001;
    await check('http://x:10024');
    eq(hits, 2, 'the result is re-probed once the TTL expires');
  }
  {
    // The expensive half. If only the healthy answer were cached, a down XTTS
    // would add a probe round-trip to every single utterance -- exactly when
    // latency is already at its worst.
    let clock = 1000;
    let hits = 0;
    const check = createXttsHealthChecker({
      now: () => clock,
      ttlMs: 5000,
      fetchImpl: async () => { hits++; throw new Error('down'); },
    });
    await check('http://x:10024');
    await check('http://x:10024');
    eq(hits, 1, 'an UNHEALTHY result is cached too, not re-probed every request');
  }
  {
    // The observability hook is on the hot path. A logger that throws must not
    // be able to report a healthy XTTS as dead -- that would be the silent
    // wrong-voice failure again, arriving via the code that exists to make the
    // fallback visible.
    let clock = 1000;
    const check = createXttsHealthChecker({
      now: () => clock,
      ttlMs: 5000,
      onResult: () => { throw new Error('logger blew up'); },
      fetchImpl: async () => ({ ok: true, status: 200, json: async () => REAL_SPEAKERS }),
    });
    eq(await check('http://x:10024'), true, 'a throwing onResult logger does not flip a healthy probe to dead');
  }
  {
    // The configured endpoint can change at runtime through admin settings.
    let hits = 0;
    const check = createXttsHealthChecker({
      ttlMs: 60000,
      fetchImpl: async () => { hits++; return { ok: true, status: 200, json: async () => REAL_SPEAKERS }; },
    });
    await check('http://a:10024');
    await check('http://b:10024');
    eq(hits, 2, 'the cache is keyed by base URL, so a changed endpoint is re-probed');
  }

  // =========================================================================
  // C. FROST_ENABLED resolution
  // =========================================================================
  console.log('\n  FROST_ENABLED');

  eq(resolveFrostEnabled(undefined, undefined), true, 'unset defaults to ENABLED (merging changes nothing)');
  eq(resolveFrostEnabled(undefined, 'false'), false, 'FROST_ENABLED=false disables');
  eq(resolveFrostEnabled(undefined, '0'), false, 'FROST_ENABLED=0 disables');
  eq(resolveFrostEnabled(undefined, 'off'), false, 'FROST_ENABLED=off disables');
  eq(resolveFrostEnabled(undefined, 'true'), true, 'FROST_ENABLED=true enables');
  eq(resolveFrostEnabled(undefined, ''), true, 'an empty env var is not a vote');
  eq(resolveFrostEnabled(undefined, 'banana'), true, 'an unrecognised value falls through rather than crashing TTS');

  // The trap the surrounding getters in server.js would have walked into. Every
  // other getter there is `settings.x || process.env.X || default`, and for a
  // boolean that CANNOT express false: a stored `false` is falsy, so it would
  // fall through to the env var and the admin toggle would be silently inert.
  eq(resolveFrostEnabled(false, 'true'), false,
    'a stored `false` beats an enabling env var (the `a || b` idiom cannot do this)');
  eq(resolveFrostEnabled(true, 'false'), true, 'a stored `true` beats a disabling env var');
  eq(resolveFrostEnabled(undefined, 'false'), false, 'an absent setting defers to the env var');
  eq(parseFlag(false), false, 'parseFlag distinguishes false from absent');
  eq(parseFlag(undefined), undefined, 'parseFlag reports absent as undefined');

  // =========================================================================
  // D. Selection logic
  // =========================================================================
  console.log('\n  provider selection');

  ok(isFrostVoice('frost') && isFrostVoice('frost_clean'), 'both Frost voices are recognised');
  ok(!isFrostVoice('af_heart') && !isFrostVoice('') && !isFrostVoice(undefined), 'other voices are not Frost voices');

  eq(shouldProbeXtts({ voice: 'frost', frostEnabled: true }), true, 'a Frost voice with the flag on is probed');
  eq(shouldProbeXtts({ voice: 'frost', frostEnabled: false }), false, 'the flag off means XTTS is not probed at all');
  eq(shouldProbeXtts({ voice: 'af_heart', frostEnabled: true }), false, 'a non-Frost voice never probes XTTS');

  eq(selectTtsProvider({ voice: 'frost', frostEnabled: true, xttsHealthy: true }).provider, 'xtts',
    'healthy XTTS serves the Frost voice');
  eq(selectTtsProvider({ voice: 'frost', frostEnabled: true, xttsHealthy: false }).provider, 'kokoro',
    'unhealthy XTTS falls back to Kokoro');
  eq(selectTtsProvider({ voice: 'frost', frostEnabled: true, xttsHealthy: false }).fellBack, true,
    'the fallback is flagged so it can be surfaced in a header');
  eq(selectTtsProvider({ voice: 'frost', frostEnabled: false, xttsHealthy: null }).provider, 'kokoro',
    'the flag off routes the Frost voice to Kokoro');
  eq(selectTtsProvider({ voice: 'frost', frostEnabled: true, xttsHealthy: null }).provider, 'kokoro',
    'an unprobed (null) health state is never treated as healthy');
  eq(selectTtsProvider({ voice: 'af_heart', frostEnabled: true, xttsHealthy: null }).provider, 'default',
    'a non-Frost voice keeps its existing routing');

  // =========================================================================
  // E. The shipped route handler, lifted out of server.js and executed.
  // =========================================================================
  console.log('\n  the shipped /api/ai/tts handler (server.js)');

  const SERVER_JS = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');

  const HANDLER_SRC = (/^app\.post\('\/api\/ai\/tts'[^]*?^\}\);$/m.exec(SERVER_JS) || [null])[0];
  const GETTER_SRC = ['getFrostEnabled', 'getKokoroTtsUrl', 'getTtsFallbackVoice', 'getCoquiTtsUrl']
    .map(name => (new RegExp(`^function ${name}\\(\\) \\{[^]*?^\\}$`, 'm').exec(SERVER_JS) || [null])[0]);

  // Anti-vacuous. A failed lift would leave every assertion below exercising an
  // empty string, and the suite would report success while the route went
  // unchecked -- the same shape of silent green this whole file exists to stop.
  ok(typeof HANDLER_SRC === 'string' && HANDLER_SRC.includes('checkXttsHealth'),
    'the /api/ai/tts handler was lifted out of server.js',
    'the route was reindented, renamed or removed -- every assertion below would be vacuous');
  GETTER_SRC.forEach((src, i) => {
    ok(typeof src === 'string',
      `the ${['getFrostEnabled', 'getKokoroTtsUrl', 'getTtsFallbackVoice', 'getCoquiTtsUrl'][i]} getter was lifted out of server.js`);
  });

  const COQUI_BASE = 'http://192.168.1.5:10024';
  const KOKORO_BASE = 'http://192.168.1.5:10021';

  function upstream({ ok: okFlag = true, status = 200, contentType = null, payload = 'AUDIODATA' }) {
    let sent = false;
    return {
      ok: okFlag,
      status,
      headers: { get: (n) => (String(n).toLowerCase() === 'content-type' ? contentType : null) },
      text: async () => payload,
      json: async () => JSON.parse(payload),
      body: {
        getReader: () => ({
          read: async () => (sent ? { done: true } : (sent = true, { done: false, value: Buffer.from(payload) })),
          cancel() {},
        }),
      },
    };
  }

  // Runs the SHIPPED handler with stubbed upstreams and returns what it did.
  async function invokeTts({ voice, env = {}, integrations = {}, xtts = 'up' }) {
    const fetched = [];
    const headers = {};
    const chunks = [];
    let statusCode = 200;
    let jsonBody = null;
    let finished;
    const done = new Promise((r) => { finished = r; });

    const settings = { integrations: Object.assign({ coquiTtsUrl: COQUI_BASE }, integrations) };

    const sandbox = {
      console: { log() {}, warn() {}, error() {} },
      Buffer,
      URL,
      process: { env },
      resolveFrostEnabled,
      shouldProbeXtts,
      selectTtsProvider,
      readJSON: () => JSON.parse(JSON.stringify(settings)),
      getCloudProvider: () => 'local',
      getOpenAIKey: () => '',
      getLocalAIBase: () => 'http://192.168.1.5:10000',
      getLocalAIKey: () => '',
      // The real checker, over a fake XTTS that 404s everything but /speakers.
      checkXttsHealth: createXttsHealthChecker({ ttlMs: 0, fetchImpl: fakeXtts({ up: xtts === 'up' }) }),
      aiLimiter: null,
      requireAuth: null,
      // The REAL previewText, not a stub.
      //
      // 5.4.24 added the chunk text to the TTS request log so an overlap
      // between consecutive chunks can be told from a clean split, which a
      // length alone cannot express. This sandbox executes the shipped handler,
      // so it needs the shipped helper -- and supplying a stub here would let a
      // preview that throws, or that emits a raw newline into the log, pass
      // this suite while breaking in production.
      previewText,
      app: { post: (_p, _a, _b, handler) => { sandbox.__handler = handler; } },
      fetch: async (url, opts) => {
        fetched.push({ url, opts });
        if (url.startsWith(COQUI_BASE)) {
          return xtts === 'up'
            ? upstream({ contentType: 'audio/wav', payload: 'RIFFWAVE' })
            : upstream({ ok: false, status: 502, payload: 'xtts is down' });
        }
        // Kokoro deliberately answers WITHOUT a content-type, so the handler's
        // own default is what gets asserted.
        return upstream({ contentType: null, payload: 'ID3MP3' });
      },
      req: {
        body: { input: 'hello', voice },
        on() {},
      },
      res: {
        setHeader: (k, v) => { headers[k] = v; },
        status: (c) => { statusCode = c; return sandbox.res; },
        json: (b) => { jsonBody = b; finished(); return sandbox.res; },
        write: (c) => { chunks.push(c); },
        end: () => { finished(); },
      },
    };

    vm.createContext(sandbox);
    for (const src of GETTER_SRC) if (src) vm.runInContext(src, sandbox);
    vm.runInContext(HANDLER_SRC, sandbox);

    await sandbox.__handler(sandbox.req, sandbox.res);
    await done;

    return {
      headers,
      statusCode,
      jsonBody,
      body: Buffer.concat(chunks.map(Buffer.from)).toString(),
      fetched,
      urls: fetched.map(f => f.url),
    };
  }

  if (HANDLER_SRC && GETTER_SRC.every(Boolean)) {
    // ---- (a) XTTS healthy -> XTTS is used for `frost` ----
    {
      const r = await invokeTts({ voice: 'frost', xtts: 'up' });
      eq(r.statusCode, 200, 'a healthy XTTS request succeeds');
      eq(r.headers['X-TTS-Provider'], 'xtts', 'the provider header reports xtts');
      ok(r.urls.some(u => u === COQUI_BASE + '/tts_to_audio/'), 'XTTS synthesis was called',
        `called: ${r.urls.join(', ') || '(nothing)'}`);
      ok(!r.urls.some(u => u.startsWith(KOKORO_BASE)), 'Kokoro was not called when XTTS is healthy');
      eq(r.headers['X-TTS-Fallback'], undefined, 'no fallback header on the happy path');
      eq(r.headers['Content-Type'], 'audio/wav', 'the XTTS WAV content-type is passed through');
      eq(r.body, 'RIFFWAVE', 'the XTTS audio reached the client');

      const withFrostBody = r.fetched.find(f => f.url.endsWith('/tts_to_audio/'));
      eq(JSON.parse(withFrostBody.opts.body).speaker_wav, 'frost',
        'the requested Frost speaker is the one XTTS is asked for');
    }
    {
      const r = await invokeTts({ voice: 'frost_clean', xtts: 'up' });
      eq(r.headers['X-TTS-Provider'], 'xtts', 'frost_clean also routes to xtts when healthy');
    }

    // ---- (b) XTTS unhealthy -> Kokoro, request still succeeds, header says so ----
    {
      const r = await invokeTts({ voice: 'frost', xtts: 'down' });
      eq(r.statusCode, 200, 'a Frost request still SUCCEEDS when XTTS is down (no 502)');
      eq(r.jsonBody, null, 'no error body was returned');
      eq(r.headers['X-TTS-Provider'], 'kokoro', 'the provider header reports the degradation');
      ok(typeof r.headers['X-TTS-Fallback'] === 'string' && r.headers['X-TTS-Fallback'].length > 0,
        'a fallback reason header is set',
        'a silent degradation to the wrong voice is the exact failure this work prevents -- ' +
        'the caller must be able to tell which voice it got without listening to it');
      ok(r.urls.some(u => u.startsWith(KOKORO_BASE)), 'Kokoro served the request',
        `called: ${r.urls.join(', ') || '(nothing)'}`);
      ok(!r.urls.some(u => u === COQUI_BASE + '/tts_to_audio/'), 'XTTS synthesis was not attempted');
      eq(r.body, 'ID3MP3', 'the Kokoro audio reached the client');

      // Kokoro returns MP3, XTTS returns WAV. Labelling an MP3 stream audio/wav
      // can break browser playback -- a fallback that plays nothing is not a
      // fallback.
      eq(r.headers['Content-Type'], 'audio/mpeg',
        'a Kokoro fallback with no upstream content-type is not mislabelled as WAV');

      // "frost" is an XTTS speaker_wav filename. Kokoro has no such voice, so
      // passing it straight through turns the fallback into a second failure.
      const kokoroCall = r.fetched.find(f => f.url.startsWith(KOKORO_BASE));
      const sentVoice = JSON.parse(kokoroCall.opts.body).voice;
      ok(sentVoice !== 'frost' && sentVoice !== 'frost_clean',
        'the fallback re-voices the request rather than asking Kokoro for an XTTS speaker',
        `Kokoro was asked for voice "${sentVoice}"`);
      eq(sentVoice, 'af_heart', 'the default fallback voice is used');
    }
    {
      const r = await invokeTts({ voice: 'frost', xtts: 'down', env: { TTS_FALLBACK_VOICE: 'af_bella' } });
      const kokoroCall = r.fetched.find(f => f.url.startsWith(KOKORO_BASE));
      eq(JSON.parse(kokoroCall.opts.body).voice, 'af_bella',
        'TTS_FALLBACK_VOICE overrides the fallback voice without a code change');
    }

    // ---- (c) FROST_ENABLED=false -> XTTS is never contacted ----
    for (const off of ['false', '0', 'off', 'no']) {
      const r = await invokeTts({ voice: 'frost', xtts: 'up', env: { FROST_ENABLED: off } });
      ok(!r.urls.some(u => u.startsWith(COQUI_BASE)),
        `FROST_ENABLED=${off}: nothing on :10024 is contacted at all`,
        `called: ${r.urls.join(', ') || '(nothing)'} -- the flag must skip the liveness ` +
        'probe as well as synthesis, or a disabled Frost still hammers a service ' +
        'the operator has explicitly taken out of the path');
      eq(r.statusCode, 200, `FROST_ENABLED=${off}: the request still succeeds`);
      eq(r.headers['X-TTS-Provider'], 'kokoro', `FROST_ENABLED=${off}: Kokoro serves it`);
    }
    {
      // Stored setting beats the env var, including when it is boolean false.
      const r = await invokeTts({
        voice: 'frost', xtts: 'up',
        env: { FROST_ENABLED: 'true' },
        integrations: { frostEnabled: false },
      });
      ok(!r.urls.some(u => u.startsWith(COQUI_BASE)),
        'a stored frostEnabled:false wins over FROST_ENABLED=true in the shipped getter',
        'the admin toggle is inert if the getter uses the `settings.x || env.X` idiom');
    }
    {
      const r = await invokeTts({ voice: 'frost', xtts: 'up', env: {} });
      eq(r.headers['X-TTS-Provider'], 'xtts', 'with FROST_ENABLED unset the flag defaults to ON');
    }

    // ---- non-Frost voices are untouched by any of this ----
    {
      const r = await invokeTts({ voice: 'af_heart', xtts: 'up' });
      ok(!r.urls.some(u => u.startsWith(COQUI_BASE)), 'a non-Frost voice never touches XTTS');
      ok(r.urls.some(u => u.startsWith('http://192.168.1.5:10000')),
        'a non-Frost voice keeps its existing LocalAI routing',
        `called: ${r.urls.join(', ')}`);
      eq(r.headers['X-TTS-Fallback'], undefined, 'a non-Frost voice is not reported as a fallback');
    }

    // ---- (d) the guard, asserted against the shipped route ----
    ok(ALL_PROBE_URLS.length > 0,
      `the shipped handler's probe was observed (${ALL_PROBE_URLS.length} requests)`,
      'no probe was recorded at all -- the assertion below would be vacuously true');
    ok(!ALL_PROBE_URLS.some(u => new URL(u).pathname === '/health'),
      'the shipped handler never probes :10024/health',
      'GET :10024/health is a 404 by design. A probe aimed there marks XTTS dead ' +
      'on every request and wedges the system into permanent, silent fallback.');
    ok(ALL_PROBE_URLS.some(u => new URL(u).pathname === '/speakers'),
      'the shipped handler probes /speakers',
      `observed: ${[...new Set(ALL_PROBE_URLS.map(u => new URL(u).pathname))].join(', ')}`);
  }

  // ---- (d) continued: source-level guard ----
  console.log('\n  /health guard (source)');

  const TTS_LIB = fs.readFileSync(path.join(ROOT, 'lib/ttsProvider.js'), 'utf8');
  const codeOnly = (src) => src.split(/\r?\n/).filter(l => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n');

  ok(!/XTTS_LIVENESS_PATH\s*=\s*['"]\/health/.test(TTS_LIB),
    'the liveness constant is not defined as /health');
  ok(!/getCoquiTtsUrl\(\)\s*\+\s*['"]\/health/.test(codeOnly(SERVER_JS)),
    'server.js does not concatenate /health onto the XTTS base URL');
  ok(/getCoquiTtsUrl\(\)/.test(codeOnly(HANDLER_SRC || '')) && /checkXttsHealth\(/.test(codeOnly(HANDLER_SRC || '')),
    'the handler probes the configured XTTS base before using it');

  ok(pass + fail >= MIN_ASSERTIONS,
    `the suite ran a meaningful number of assertions (${pass + fail})`,
    `fewer than ${MIN_ASSERTIONS} assertions ran -- the suite was cut short or a whole ` +
    'section was skipped, and a green run would prove far less than it appears to');

  completed = true;
  console.log(`\npassed ${pass}   failed ${fail}\n`);
  process.exit(fail === 0 ? 0 : 1);
})().catch((e) => {
  console.error('\n  \u2717 the suite threw:', e && e.stack || e);
  process.exit(1);
});
