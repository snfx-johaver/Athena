'use strict';

/**
 * A TTS degradation must be VISIBLE, and the probe must not invent one.
 *
 * Two defects, one story, so one file.
 *
 * WHAT WENT WRONG
 *
 * The owner heard Kokoro's `af_heart` -- a different voice and a different
 * gender from the Frost voice he asked for -- in the middle of a conversation,
 * and had no way to know anything had happened. Two independent faults
 * combined to produce that:
 *
 *   1. The server had been setting `X-TTS-Fallback` on every degraded
 *      response since health-first selection landed, and NOTHING in the
 *      browser ever read it. A substitution arrived as an ordinary HTTP 200
 *      with audio in it. The only detector was the human ear.
 *
 *   2. The liveness probe declared a perfectly healthy XTTS dead. Measured
 *      against the real server at 192.168.1.5:10024:
 *
 *        GET /speakers, idle .................  5-8 ms (12 consecutive)
 *        GET /speakers, first connection .....   70 ms
 *        GET /speakers, DURING a synthesis ... 3998 ms, then 200 OK
 *        POST /tts_to_audio/, same synthesis . 4128 ms
 *
 *      xtts-api-server serialises, so a probe fired while a synthesis is in
 *      flight blocks for the whole synthesis. The old 1500ms budget aborted
 *      it and recorded "dead" -- and because the negative was cached for the
 *      full 5s TTL, one unlucky probe degraded the REST OF THE TURN.
 *
 * So the 1500ms was never tripped by a slow box; it was tripped by a busy one.
 * That is why the fix LOWERS the timeout to 750ms rather than raising it, and
 * changes what a timeout MEANS instead:
 *
 *      A TIMEOUT IS NOT EVIDENCE OF DEATH. A REFUSED CONNECTION IS.
 *
 * Those two were collapsed into one boolean and they are not the same fact.
 * The assertions below are built around that distinction, because it is the
 * whole repair -- a test suite that only checked "unhealthy XTTS falls back"
 * would pass against the broken code, which is exactly what happened.
 *
 * Run: node tests/tts-fallback-honesty.js
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const {
  createXttsHealthChecker,
  selectTtsProvider,
  XTTS_PROBE_TIMEOUT_MS,
  XTTS_HEALTH_TTL_MS,
  XTTS_AMBIGUOUS_TTL_MS,
  XTTS_RECENT_SUCCESS_GRACE_MS,
  XTTS_LIVENESS_PATH,
} = require('../lib/ttsProvider');

const {
  describeTtsEngine,
  ttsEngineEvents,
  formatEngineStatus,
} = require('../public/js/frost/ttsEngineReport');

let pass = 0, fail = 0;

// A suite that dies halfway through must not look like a suite that passed.
//
// This is not hypothetical: an unsettled promise -- an XTTS probe whose abort
// never fires -- empties the event loop and Node exits 0 with half the
// assertions never reached. In a `&&` chain that reads as success, which is
// the same failure class this file exists to close: a mechanism reporting
// health it never established.
let finished = false;
process.on('exit', (code) => {
  if (finished || code !== 0) return;
  console.error(
    '\n  \u2717 the suite exited before reaching its summary.\n' +
    '      Something left a promise unsettled -- most likely a probe whose\n' +
    '      timeout never fired, so nothing held the event loop. Treating this\n' +
    '      as a pass would be exactly the dishonesty under test.\n',
  );
  process.exitCode = 1;
});

function test(name, fn) {
  try { fn(); pass++; console.log('  \u2713 ' + name); }
  catch (err) { fail++; console.error('  \u2717 ' + name + '\n      ' + err.message); }
}
async function atest(name, fn) {
  try { await fn(); pass++; console.log('  \u2713 ' + name); }
  catch (err) { fail++; console.error('  \u2717 ' + name + '\n      ' + err.message); }
}

// ---------------------------------------------------------------------------
// Fakes
// ---------------------------------------------------------------------------

/** A probe that answers with a speaker array. */
function liveFetch() {
  return async () => ({ ok: true, status: 200, json: async () => ['frost', 'frost_clean'] });
}

/**
 * A probe that never answers -- the BUSY case. It must be aborted by the
 * checker's own timeout, so it honours the signal rather than resolving.
 *
 * The backstop matters. Without it, an implementation that fails to bound its
 * probe leaves this promise unsettled, the event loop empties and the suite
 * exits early instead of failing -- so the assertions that matter most never
 * run. The backstop keeps the loop alive long enough for the missing bound to
 * show up as a real, named failure.
 */
function hangingFetch() {
  return (url, opts) => new Promise((_resolve, reject) => {
    const backstop = setTimeout(() => {
      reject(new Error('probe was never aborted: the implementation did not bound it'));
    }, 3000);
    const signal = opts && opts.signal;
    if (!signal) return;
    signal.addEventListener('abort', () => {
      clearTimeout(backstop);
      const err = new Error('The operation was aborted.');
      err.name = 'AbortError';
      reject(err);
    });
  });
}

/** A probe whose connection is refused -- the DEAD case. */
function refusedFetch() {
  return async () => { const e = new Error('connect ECONNREFUSED 192.168.1.5:10024'); throw e; };
}

/** A clock the test drives by hand. */
function fakeClock(start) {
  let t = start || 1000;
  const now = () => t;
  now.advance = (ms) => { t += ms; };
  return now;
}

const URL_A = 'http://192.168.1.5:10024';

(async function run() {
  console.log('\ntts fallback honesty\n' + '\u2500'.repeat(52));

  // -------------------------------------------------------------------------
  console.log('\n  --- the budget, and the reasoning behind it ---');

  test('the probe timeout was LOWERED, not raised', () => {
    assert.ok(
      XTTS_PROBE_TIMEOUT_MS < 1500,
      `probe timeout is ${XTTS_PROBE_TIMEOUT_MS}ms. Raising it is the intuitive ` +
      'fix and it is wrong: the trip was contention, not slowness, and the ' +
      'queue is unbounded, so a longer budget only converts "wrong voice" into ' +
      '"long stall" -- which lib/ttsProvider.js argues is the worse outcome.',
    );
  });

  test('the probe timeout is still far above the measured idle latency', () => {
    // Measured worst idle case was 70ms including first connect. Anything
    // near that would start aborting healthy idle probes, which is the
    // original defect with a smaller number.
    assert.ok(
      XTTS_PROBE_TIMEOUT_MS >= 500,
      `probe timeout is ${XTTS_PROBE_TIMEOUT_MS}ms, which is too close to the ` +
      '70ms first-connect measurement to absorb ordinary variance',
    );
  });

  test('an ambiguous verdict is cached for much less time than a definitive one', () => {
    assert.ok(
      XTTS_AMBIGUOUS_TTL_MS < XTTS_HEALTH_TTL_MS,
      'a timeout proves nothing, so caching it for the full health TTL is what ' +
      'turned one unlucky probe into a whole degraded conversational turn',
    );
  });

  test('the liveness path is still /speakers and never /health', () => {
    // xtts-api-server returns 404 for /health; probing it would mark XTTS dead
    // on every request, forever, with every response still HTTP 200.
    assert.strictEqual(XTTS_LIVENESS_PATH, '/speakers');
  });

  // -------------------------------------------------------------------------
  console.log('\n  --- a refused connection is a CONCLUSION: degrade at once ---');

  await atest('a refused connection is unhealthy', async () => {
    const check = createXttsHealthChecker({ fetchImpl: refusedFetch(), ttlMs: 0 });
    assert.strictEqual(await check(URL_A), false);
  });

  await atest('a refused connection ignores the recency grace entirely', async () => {
    // THE ASYMMETRY, asserted directly. A box that answered a moment ago and
    // is now REFUSING connections has been stopped. The grace exists for
    // ambiguity and this is not ambiguous, so honouring it here would keep
    // routing to a container that is provably gone.
    const now = fakeClock(1000);
    let mode = 'live';
    const check = createXttsHealthChecker({
      now,
      ttlMs: 0,
      graceMs: 60000,
      fetchImpl: (u, o) => (mode === 'live' ? liveFetch()(u, o) : refusedFetch()(u, o)),
    });

    assert.strictEqual(await check(URL_A), true, 'setup: it should be live first');
    mode = 'refused';
    now.advance(500); // well inside the grace window

    assert.strictEqual(
      await check(URL_A), false,
      'a refused connection was treated as merely "busy" because XTTS was ' +
      'alive half a second ago. Refusal is an answer, and the answer is down.',
    );
  });

  // -------------------------------------------------------------------------
  console.log('\n  --- a timeout is AMBIGUOUS: recency decides ---');

  await atest('a timeout with no proven liveness is unhealthy', async () => {
    // Nothing has ever answered, so there is nothing to extend credit against.
    // Falling back here is right.
    const check = createXttsHealthChecker({
      fetchImpl: hangingFetch(), ttlMs: 0, timeoutMs: 20, graceMs: 60000,
    });
    assert.strictEqual(await check(URL_A), false);
  });

  await atest('a timeout SHORTLY AFTER a success keeps the Frost voice', async () => {
    // THE REGRESSION TEST FOR THE ACTUAL BUG. This is the measured scenario:
    // XTTS answered 7ms ago, is now mid-synthesis, and does not answer the
    // next probe inside the budget. The old code called that death and sent
    // the owner to af_heart.
    const now = fakeClock(1000);
    let mode = 'live';
    const check = createXttsHealthChecker({
      now,
      ttlMs: 0,
      timeoutMs: 20,
      graceMs: 60000,
      fetchImpl: (u, o) => (mode === 'live' ? liveFetch()(u, o) : hangingFetch()(u, o)),
    });

    assert.strictEqual(await check(URL_A), true, 'setup: it should be live first');
    mode = 'hang';
    now.advance(3000); // mid-utterance, well inside the grace

    assert.strictEqual(
      await check(URL_A), true,
      'a healthy XTTS that was merely BUSY synthesising was recorded as dead. ' +
      'This is the exact defect: the probe blocks behind the synthesis, times ' +
      'out, and a working custom voice is replaced by a female stock voice ' +
      'with no indication to the user.',
    );
  });

  await atest('the grace expires: a timeout long after the last success degrades', async () => {
    const now = fakeClock(1000);
    let mode = 'live';
    const check = createXttsHealthChecker({
      now, ttlMs: 0, timeoutMs: 20, graceMs: 60000,
      fetchImpl: (u, o) => (mode === 'live' ? liveFetch()(u, o) : hangingFetch()(u, o)),
    });

    assert.strictEqual(await check(URL_A), true);
    mode = 'hang';
    now.advance(60001); // past the window

    assert.strictEqual(
      await check(URL_A), false,
      'the grace never expires, so a box that died by hanging would be ' +
      'retried forever and every turn would stall before falling back',
    );
  });

  await atest('a real synthesis failure revokes the grace immediately', async () => {
    // Closes the window from the other end. An XTTS that dies by HANGING
    // rather than refusing would otherwise ride the full grace, stalling every
    // turn inside it. One failed utterance is the evidence that the
    // "busy, not dead" theory is wrong.
    const now = fakeClock(1000);
    let mode = 'live';
    const check = createXttsHealthChecker({
      now, ttlMs: 0, timeoutMs: 20, graceMs: 60000,
      fetchImpl: (u, o) => (mode === 'live' ? liveFetch()(u, o) : hangingFetch()(u, o)),
    });

    assert.strictEqual(await check(URL_A), true);
    mode = 'hang';
    now.advance(100);
    assert.strictEqual(await check(URL_A), true, 'setup: the grace should apply here');

    check.reportSynthesisFailure(URL_A, 'synthesis returned HTTP 500');
    now.advance(100);

    assert.strictEqual(
      await check(URL_A), false,
      'the handler reported that a REAL synthesis failed and the checker still ' +
      'extended credit on the strength of an older success',
    );
  });

  // -------------------------------------------------------------------------
  console.log('\n  --- one unlucky probe must not poison the whole turn ---');

  await atest('an ambiguous negative expires quickly, a definitive one does not', async () => {
    // The TTL half of the defect. During a streaming answer the utterances
    // arrive in a burst, so a 5s negative covers most of the reply and the
    // owner hears the wrong voice for all of it.
    const now = fakeClock(1000);
    let calls = 0;
    const check = createXttsHealthChecker({
      now,
      ttlMs: 5000,
      ambiguousTtlMs: 1000,
      timeoutMs: 20,
      graceMs: 0, // no grace, so the ambiguous result stays negative
      fetchImpl: (u, o) => { calls++; return hangingFetch()(u, o); },
    });

    assert.strictEqual(await check(URL_A), false);
    assert.strictEqual(calls, 1);

    now.advance(500);
    await check(URL_A);
    assert.strictEqual(calls, 1, 'inside the ambiguous TTL, it should be cached');

    now.advance(600); // total 1100ms: past the ambiguous TTL, inside the 5s one
    await check(URL_A);
    assert.strictEqual(
      calls, 2,
      'a TIMEOUT was cached for the full definitive TTL. A non-conclusion is ' +
      'being remembered as firmly as a conclusion, which is what made one bad ' +
      'moment degrade an entire conversational turn.',
    );
  });

  await atest('a definitive negative IS cached for the full TTL', async () => {
    // The other side of the same rule: re-probing a refused port on every
    // utterance adds a round-trip when latency is already worst.
    const now = fakeClock(1000);
    let calls = 0;
    const check = createXttsHealthChecker({
      now, ttlMs: 5000, ambiguousTtlMs: 1000,
      fetchImpl: (u, o) => { calls++; return refusedFetch()(u, o); },
    });

    assert.strictEqual(await check(URL_A), false);
    now.advance(1500);
    await check(URL_A);
    assert.strictEqual(calls, 1, 'a definitive "down" is being re-probed too eagerly');
  });

  // -------------------------------------------------------------------------
  console.log('\n  --- the degradation can explain itself ---');

  await atest('lastVerdict distinguishes a busy box from a stopped one', async () => {
    const busy = createXttsHealthChecker({ fetchImpl: hangingFetch(), ttlMs: 0, timeoutMs: 20, graceMs: 0 });
    await busy(URL_A);
    assert.strictEqual(busy.lastVerdict(URL_A).kind, 'ambiguous');

    const stopped = createXttsHealthChecker({ fetchImpl: refusedFetch(), ttlMs: 0 });
    await stopped(URL_A);
    assert.strictEqual(
      stopped.lastVerdict(URL_A).kind, 'dead',
      'a stopped container and a busy one report the same verdict, so the ' +
      'X-TTS-Fallback header cannot tell the owner which one happened -- and ' +
      'they need completely different responses',
    );
  });

  test('the fallback reason carries the probe detail verbatim', () => {
    const sel = selectTtsProvider({
      voice: 'frost', frostEnabled: true, xttsHealthy: false,
      xttsDetail: 'probe did not answer within 750ms',
    });
    assert.strictEqual(sel.fellBack, true);
    assert.ok(
      sel.reason.includes('probe did not answer within 750ms'),
      `reason was "${sel.reason}". "xtts liveness probe failed" is true of a ` +
      'stopped container and of a busy one; the header must say which.',
    );
  });

  test('a missing detail still produces a usable reason', () => {
    const sel = selectTtsProvider({ voice: 'frost', frostEnabled: true, xttsHealthy: false });
    assert.ok(sel.reason.length > 0 && sel.fellBack === true);
  });

  // -------------------------------------------------------------------------
  console.log('\n  --- the client REACTS to X-TTS-Fallback ---');

  /** A response object shaped like the bits of `fetch`'s that we read. */
  function fakeRes(headers) {
    return { headers: { get: (k) => (k in headers ? headers[k] : null) } };
  }

  test('a degraded response is recognised as degraded', () => {
    const r = describeTtsEngine(fakeRes({
      'X-TTS-Provider': 'kokoro',
      'X-TTS-Fallback': 'xtts liveness probe failed: probe did not answer within 750ms',
    }));
    assert.strictEqual(r.degraded, true);
    assert.strictEqual(r.engine, 'kokoro', 'the report must name the engine that ACTUALLY spoke');
    assert.ok(r.reason.includes('750ms'), 'the server reason must survive verbatim');
  });

  test('a healthy XTTS response is not reported as degraded', () => {
    const r = describeTtsEngine(fakeRes({ 'X-TTS-Provider': 'xtts' }));
    assert.strictEqual(r.degraded, false);
    assert.strictEqual(r.engine, 'xtts');
  });

  test('an unreadable response yields no report at all', () => {
    // Must NOT come back as "healthy". Absence of information is not good news,
    // and rendering it as good news is the defect this whole file is about.
    assert.strictEqual(describeTtsEngine(null), null);
    assert.strictEqual(describeTtsEngine({}), null);
    assert.strictEqual(ttsEngineEvents(null).status, null);
  });

  test('a degradation raises an activity entry marked as a failure', () => {
    const { activity } = ttsEngineEvents(describeTtsEngine(fakeRes({
      'X-TTS-Provider': 'kokoro', 'X-TTS-Fallback': 'FROST_ENABLED is off',
    })));
    assert.ok(activity, 'no activity entry, so nothing appears in the rail');
    assert.strictEqual(activity.ok, false, 'must render with the failure styling');
    assert.ok(activity.label.includes('kokoro'), 'the entry must name the engine that spoke');
    assert.strictEqual(activity.detail, 'FROST_ENABLED is off', 'and why');
    assert.strictEqual(activity.ms, null, 'nothing was timed, so no duration is claimed');
  });

  test('a healthy turn raises NO activity entry', () => {
    // The rail is a log of things that went wrong. Logging every healthy
    // utterance would bury the one that did not inside eight lines of noise --
    // the rail keeps only ACTIVITY_MAX entries.
    const { activity } = ttsEngineEvents(describeTtsEngine(fakeRes({ 'X-TTS-Provider': 'xtts' })));
    assert.strictEqual(activity, null);
  });

  console.log('\n  --- and it CLEARS when a later turn recovers ---');

  test('a healthy turn still emits a status, which is what clears the warning', () => {
    const { status } = ttsEngineEvents(describeTtsEngine(fakeRes({ 'X-TTS-Provider': 'xtts' })));
    assert.ok(status, 'a healthy response emits no status at all, so a stale ' +
      'degradation warning has nothing to overwrite it and persists forever');
    assert.strictEqual(status.degraded, false);
  });

  test('degrade then recover: the rendered status returns to normal', () => {
    // The full sequence, as the rail's Voice row would see it.
    const render = (headers) => {
      const { status } = ttsEngineEvents(describeTtsEngine(fakeRes(headers)));
      return { text: formatEngineStatus(status), bad: Boolean(status && status.degraded) };
    };

    const degraded = render({
      'X-TTS-Provider': 'kokoro',
      'X-TTS-Fallback': 'xtts liveness probe failed: probe did not answer within 750ms',
    });
    assert.strictEqual(degraded.bad, true);
    assert.ok(degraded.text.includes('kokoro') && degraded.text.includes('750ms'),
      `the degraded row must say which engine and why; got "${degraded.text}"`);

    const recovered = render({ 'X-TTS-Provider': 'xtts' });
    assert.strictEqual(
      recovered.bad, false,
      'the warning survived a turn that succeeded on XTTS. A degradation ' +
      'notice that outlives the degradation is the same class of lie as one ' +
      'that never appears.',
    );
    assert.strictEqual(recovered.text, 'xtts');
    assert.ok(!recovered.text.includes('750ms'), 'the stale reason is still on screen');
  });

  // -------------------------------------------------------------------------
  console.log('\n  --- wiring: the pieces are actually connected ---');

  function stripComments(src) {
    return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/[^\n]*/g, '$1');
  }
  const P = (...p) => path.join(__dirname, '..', ...p);
  const vc = stripComments(fs.readFileSync(P('public', 'js', 'frost', 'VoiceController.js'), 'utf8'));
  const frost = stripComments(fs.readFileSync(P('public', 'js', 'frost', 'Frost.js'), 'utf8'));
  const server = stripComments(fs.readFileSync(P('server.js'), 'utf8'));
  const html = fs.readFileSync(P('public', 'index.html'), 'utf8');

  test('control: comment stripping works and keeps code', () => {
    assert.ok(!/_noteTtsEngine/.test(stripComments('// _noteTtsEngine\nvar x=1;')));
    assert.ok(/_noteTtsEngine/.test(stripComments('// note\nthis._noteTtsEngine(res);')));
  });

  test('BOTH TTS fetch paths report the engine', () => {
    // There are two: the streaming synthesiser and the one-shot speak(). A fix
    // applied to only one leaves half the utterances silently degraded, and
    // which half depends on whether streaming speech happened to be available.
    const calls = (vc.match(/this\._noteTtsEngine\(res\)/g) || []).length;
    assert.strictEqual(
      calls, 2,
      `found ${calls} call(s) to _noteTtsEngine(res); expected one in ` +
      '_synthesizeSpeech and one in speak()',
    );
  });

  test('streaming speech pins one provider for the whole response', () => {
    assert.ok(/this\._ttsProviderPin = ''/.test(vc),
      'a new response does not clear the previous provider pin');
    assert.ok(/providerPin:\s*this\._ttsProviderPin \|\| undefined/.test(vc),
      'streaming TTS requests do not send the response provider pin');
    assert.ok(/provider changed from \$\{this\._ttsProviderPin\}/.test(vc),
      'the client does not reject a mid-response provider switch');
    assert.ok(/providerPin === 'xtts'/.test(server)
      && /providerPin === 'kokoro'/.test(server),
    'the server does not honor both supported response pins');
  });

  test('one degraded response produces one activity warning, not one per chunk', () => {
    assert.ok(/events\.activity && !this\._ttsReportedDegradation/.test(vc),
      'degradation activity is still emitted for every streamed chunk');
    assert.ok(/this\._ttsReportedDegradation = true/.test(vc),
      'the first degradation is not remembered for the response');
  });

  test('the header is read through the shared module, not re-parsed by hand', () => {
    assert.ok(/describeTtsEngine\(/.test(vc), 'VoiceController does not use the shared reader');
    assert.ok(/FrostTtsEngineReport/.test(vc), 'the module global is never resolved');
  });

  test('EVERY call site is guarded by a res.ok check', () => {
    // A 502 carries no provider headers. Reporting "unknown, not degraded"
    // from one would CLEAR a degradation that is still in force -- so it is
    // not enough for one of the two paths to get this right.
    const sites = [];
    const re = /this\._noteTtsEngine\(res\)/g;
    let m;
    while ((m = re.exec(vc)) !== null) sites.push(m.index);
    assert.ok(sites.length > 0, 'no call sites found at all');
    sites.forEach((i, n) => {
      const before = vc.slice(Math.max(0, i - 700), i);
      assert.ok(
        /!res\.ok/.test(before) && /throw new Error/.test(before),
        `call site ${n + 1} is not preceded by a !res.ok guard that throws, so ` +
        'an error response can clear a live degradation warning',
      );
    });
  });

  test('the command centre renders a Voice row and listens for the event', () => {
    assert.ok(/voice:\s*row\('Voice'\)/.test(frost), 'no Voice row in the service rail');
    assert.ok(/frost:voice-engine/.test(frost), 'nothing listens for the engine status');
    assert.ok(/rows\.voice\.set\(/.test(frost), 'the Voice row is never written to');
  });

  test('the server threads the probe detail into the fallback header', () => {
    assert.ok(/xttsDetail/.test(server), 'server.js never reads the probe detail');
    assert.ok(/lastVerdict\(/.test(server), 'server.js never asks the checker why it failed');
    assert.ok(/X-TTS-Fallback/.test(server), 'the fallback header is gone entirely');
  });

  test('the server revokes the grace when a real synthesis fails', () => {
    assert.ok(
      /reportSynthesisFailure\(/.test(server),
      'nothing closes the grace window from the synthesis side, so an XTTS ' +
      'that dies by hanging is retried for the whole grace period and every ' +
      'one of those turns stalls before falling back',
    );
  });

  test('ttsEngineReport.js is loaded by index.html as a classic script', () => {
    assert.ok(
      /<script src="\/js\/frost\/ttsEngineReport\.js\?v=\d+"><\/script>/.test(html),
      'the module is not loaded, so window.FrostTtsEngineReport is undefined, ' +
      '_noteTtsEngine returns early and the degradation is invisible again -- ' +
      'with every behavioural test in this file still passing',
    );
  });

  finished = true;
  console.log(`\npassed ${pass}   failed ${fail}\n`);
  if (fail > 0) process.exit(1);
})();
