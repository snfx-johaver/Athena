'use strict';

/**
 * The "transcribing…" pill that never cleared, and the emission bug under it.
 *
 * MEASURED 2026-09-16, production 5.24.7. The bottom-left pre-listener pill
 * showed "· transcribing…" permanently while the transcribe requests themselves
 * completed 200 in 548-694 ms. It read exactly like a hung backend and was not
 * one -- the network panel disproved that outright, which is worth recording
 * because the disproof is what forced the real cause into view.
 *
 * THE CAUSE. VoiceController._setState emits a full state snapshot per FIELD
 * written. The pre-listener's onState handler wrote two fields, so every
 * transition emitted twice, and the first of the two emissions carried the OLD
 * value of the second field. Driving the real shipped objects produced:
 *
 *     state:transcribing   heard   state:transcribing   state:idle
 *                                  ^^^^^^^^^^^^^^^^^^^
 *
 * That third event is a snapshot claiming `transcribing` at a moment when the
 * pre-listener had already moved to `idle`. It is not redundant, it is FALSE.
 * Frost.js renders the pending pill whenever a snapshot says `transcribing`, so
 * the pill was repainted over a result that had already been rendered one event
 * earlier, and `idle` has no branch that clears it.
 *
 * TWO HYPOTHESES WERE LIVE AND ONE IS DISPROVEN HERE. The other candidate was
 * that renderHeard threw and the bare `catch {}` in PreListener._report ate the
 * error. It did not: the `heard` event above shows the callback being invoked
 * and returning normally. The empty catch was still worth removing, because it
 * is the reason that hypothesis could not be eliminated from the logs, but it
 * was not the fault.
 *
 * ---------------------------------------------------------------------------
 * WHY THIS SUITE DRIVES THE REAL OBJECTS
 * ---------------------------------------------------------------------------
 * A re-implementation of the wiring would always agree with itself, and the
 * defect lives ENTIRELY in the wiring -- in which handler writes which field in
 * which order. A copy would have reproduced the fix, not the shipped code. So
 * this imports public/js/frost/VoiceController.js and PreListener.js as real ES
 * modules and drives `_initializePreListener`, which is the code path that
 * installs the handler under test.
 *
 * The browser globals stubbed below are the minimum needed for the module to
 * evaluate. `start()` fails inside _initializePreListener because there is no
 * AudioHub, which is caught by the controller's own try/catch and is FINE: the
 * PreListener instance and its handlers are constructed before that point, and
 * they are the subject.
 */

const path = require('path');
const fs = require('fs');
const os = require('os');
const { execFileSync } = require('child_process');

let passed = 0;
let failed = 0;

function check(name, condition, detail) {
  if (condition) {
    console.log(`  \u2713 ${name}`);
    passed++;
  } else {
    failed++;
    console.error(`  \u2717 ${name}${detail ? ` -- ${detail}` : ''}`);
  }
}

const root = path.resolve(__dirname, '..');

// ---------------------------------------------------------------------------
// Drive the real modules in a child process.
//
// A child, not this process, because the modules are ESM and need globals
// (`window`, `navigator`) defined BEFORE evaluation. `navigator` is a getter-only
// property on modern Node globals, so it has to be replaced with
// defineProperty rather than assigned -- doing that in the test process would
// leak into every other require here.
//
// And a temp directory, because the repo's package.json declares CommonJS, so
// Node refuses to evaluate these `.js` files as the ES modules they are. The
// files are COPIED BYTE-FOR-BYTE at run time rather than reimplemented, so a
// mutation applied to the shipped source is what this suite sees -- which is
// the property the mutation harness beside this file depends on.
// ---------------------------------------------------------------------------

const SRC_DIR = path.join(root, 'public', 'js', 'frost');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'frost-pill-'));

fs.writeFileSync(path.join(TMP, 'package.json'), JSON.stringify({ type: 'module' }));
let copied = 0;
for (const f of fs.readdirSync(SRC_DIR)) {
  if (!f.endsWith('.js')) continue;
  fs.copyFileSync(path.join(SRC_DIR, f), path.join(TMP, f));
  copied++;
}

function cleanup() {
  try { fs.rmSync(TMP, { recursive: true, force: true }); } catch { /* temp dir */ }
}

const asUrl = (p) => 'file:///' + p.replace(/\\/g, '/');

// PreListener imports config through a CACHE-BUSTED specifier (`config.js?v=N`),
// and Node treats `config.js` and `config.js?v=8` as DIFFERENT module instances.
// A driver that imports the bare path gets its own copy of VOICE_CONFIG and any
// value it sets there is invisible to the module under test -- which is exactly
// what happened while writing this, and it cost a ten-second test run before it
// was noticed. Read the version the source actually uses rather than hardcoding
// one that goes stale at the next bump.
const preListenerSrc = fs.readFileSync(path.join(SRC_DIR, 'PreListener.js'), 'utf8');
const configSpecifier = (preListenerSrc.match(/from\s+'\.\/(config\.js(?:\?v=\d+)?)'/) || [])[1];

const DRIVER = `
globalThis.window = { addEventListener(){}, removeEventListener(){} };
globalThis.document = { addEventListener(){}, removeEventListener(){}, hidden:false, visibilityState:'visible' };
Object.defineProperty(globalThis, 'navigator', { value: { mediaDevices: {} }, configurable: true });

const { VoiceController } = await import(${JSON.stringify(asUrl(path.join(TMP, 'VoiceController.js')))});
const { PRE_LISTENER_STATES } = await import(${JSON.stringify(asUrl(path.join(TMP, 'PreListener.js')))});

const events = [];
const vc = new VoiceController({ WHISPER_ENDPOINT: '/api/ai/transcribe' }, {
  // Record the state the snapshot CLAIMS alongside the state the pre-listener
  // is actually in at that instant. A snapshot that disagrees with its own
  // source is the defect, stated directly.
  onStateChange: (s) => events.push({
    t: 'state',
    claimed: s.preListenerState === undefined ? null : s.preListenerState,
    actual: vc.preListener ? vc.preListener.state : null,
  }),
  onHeard: () => events.push({ t: 'heard' }),
});

await vc._initializePreListener();
if (!vc.preListener) { console.log('NOPRELISTENER'); process.exit(0); }

// Only the transcribe cycle. Arming noise from _initializePreListener above is
// not the subject and would make the sequence assertions depend on it.
events.length = 0;

// The real transition sequence of one pre-listener turn, driven through the
// pre-listener's OWN _setState so its de-duplication participates too.
vc.preListener._setState(PRE_LISTENER_STATES.TRANSCRIBING);
vc.preListener._report({ ok: true, filtered: null, text: 'frost are you there', verdict: { matched: true } });
vc.preListener._setState(PRE_LISTENER_STATES.IDLE);

console.log('EVENTS:' + JSON.stringify(events));
`;

function runDriver(source) {
  return execFileSync(process.execPath, ['--input-type=module', '--eval', source], {
    encoding: 'utf8',
    cwd: TMP,
    // A bare `fetch` against the never-resolving stub below hangs forever. That
    // is the defect, so the driver must be able to survive meeting it.
    timeout: 60000,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

let out;
try {
  out = runDriver(DRIVER);
} catch (e) {
  console.error('DRIVER CRASHED:\n' + ((e.stdout || '') + (e.stderr || '')));
  cleanup();
  process.exit(1);
}

check('CONTROL: the driver copied the shipped modules rather than a stand-in',
  copied > 5 && fs.existsSync(path.join(TMP, 'VoiceController.js')),
  `copied ${copied} file(s)`);

check('CONTROL: the config specifier PreListener actually imports was located',
  Boolean(configSpecifier),
  'without it the deadline driver would mutate a second, unrelated copy of '
  + 'VOICE_CONFIG and silently measure the shipped value instead');

check('CONTROL: the driver loaded the real VoiceController and wired a PreListener',
  !/NOPRELISTENER/.test(out) && /EVENTS:/.test(out),
  'without this every assertion below is about an empty array');

const line = (out.split(/\r?\n/).find((l) => l.startsWith('EVENTS:')) || 'EVENTS:[]');
const events = JSON.parse(line.slice('EVENTS:'.length));

check('CONTROL: the transcribe cycle actually emitted events',
  events.length > 0, `got ${events.length}`);

const shape = events.map((e) => (e.t === 'state' ? 'state:' + e.claimed : 'heard'));
console.log('    observed sequence: ' + shape.join(' -> '));

// ---------------------------------------------------------------------------
// The defect, stated three independent ways.
// ---------------------------------------------------------------------------

check('CONTROL: the cycle reported a result at all',
  shape.includes('heard'),
  'the ordering checks below are vacuous without a result to order against');

const heardAt = shape.indexOf('heard');
const pendingAfterResult = shape
  .slice(heardAt + 1)
  .filter((s) => s === 'state:transcribing');

check('no snapshot re-announces `transcribing` after the result has been reported',
  pendingAfterResult.length === 0,
  `found ${pendingAfterResult.length}; Frost.js renders the pending pill on `
  + 'every such snapshot, so one of these repaints "· transcribing…" over the '
  + 'transcript and nothing clears it again');

const transcribingSnapshots = shape.filter((s) => s === 'state:transcribing');
check('one transcribe transition announces `transcribing` exactly once',
  transcribingSnapshots.length === 1,
  `found ${transcribingSnapshots.length}; a second emission for one transition `
  + 'means a field was written without its companion');

// The general statement, of which the pill is one symptom: a snapshot must
// never describe a pre-listener state that the pre-listener has already left.
const incoherent = events.filter((e) => e.t === 'state' && e.claimed !== e.actual);
check('every emitted snapshot agrees with the pre-listener it describes',
  incoherent.length === 0,
  'incoherent snapshots: ' + JSON.stringify(incoherent));

check('the cycle ends in idle, not in a pending state',
  shape[shape.length - 1] === 'state:idle',
  'last event was ' + shape[shape.length - 1]);

// ---------------------------------------------------------------------------
// POSITIVE CONTROL for the predicates themselves.
//
// Every check above is a "found zero" assertion, and a found-zero proves
// nothing until the same predicate has been shown to return non-zero on a
// planted instance. These replay the PRE-FIX sequence -- the one actually
// measured -- through the identical expressions.
// ---------------------------------------------------------------------------

const BROKEN = [
  { t: 'state', claimed: 'transcribing', actual: 'transcribing' },
  { t: 'heard' },
  { t: 'state', claimed: 'transcribing', actual: 'idle' },
  { t: 'state', claimed: 'idle', actual: 'idle' },
];
const brokenShape = BROKEN.map((e) => (e.t === 'state' ? 'state:' + e.claimed : 'heard'));

check('POSITIVE CONTROL: the after-result predicate fires on the measured broken sequence',
  brokenShape.slice(brokenShape.indexOf('heard') + 1)
    .filter((s) => s === 'state:transcribing').length === 1,
  'the predicate cannot see the defect it was written for, so its zero above '
  + 'means nothing');

check('POSITIVE CONTROL: the once-per-transition predicate fires on the broken sequence',
  brokenShape.filter((s) => s === 'state:transcribing').length === 2);

check('POSITIVE CONTROL: the coherence predicate fires on the broken sequence',
  BROKEN.filter((e) => e.t === 'state' && e.claimed !== e.actual).length === 1);

// ---------------------------------------------------------------------------
// DEFECT 3: the transcribe fetch had no deadline.
//
// Latent rather than observed -- on 2026-09-16 the endpoint answered 200 in
// 548-694 ms every time, so this was never the cause of anything that night.
// It is a real defect anyway: a bare `fetch` has no timeout of its own, so a
// backend that accepts the connection and never answers leaves the promise
// pending forever. `_send`'s `finally` never runs, the pre-listener never
// returns to IDLE, and the listener goes deaf with no error raised. That is
// indistinguishable from a quiet room, which is the one failure shape this
// whole surface exists to prevent.
//
// ASSERTED BY BEHAVIOUR, NOT BY GREP. A search proving `fetchWithDeadline`
// appears in the file proves only that the identifier is present -- it would
// pass just as happily if the deadline were wired to the wrong argument or the
// result ignored. So this drives the real `_send` against a fetch that NEVER
// resolves and requires a report to come back anyway.
// ---------------------------------------------------------------------------

const DEADLINE_DRIVER = `
globalThis.window = { addEventListener(){}, removeEventListener(){} };
globalThis.document = { addEventListener(){}, removeEventListener(){}, hidden:false, visibilityState:'visible' };
Object.defineProperty(globalThis, 'navigator', { value: { mediaDevices: {} }, configurable: true });

// Node has Blob but not FileReader, and _blobToBase64 needs one.
globalThis.FileReader = class {
  readAsDataURL() { setTimeout(() => { this.result = 'data:audio/webm;base64,AAAA'; this.onloadend(); }, 0); }
};

// The hang being simulated: a backend that accepts the request and never answers.
let fetchCalls = 0;
let sawSignal = false;
globalThis.fetch = (url, opts) => {
  fetchCalls++;
  if (opts && opts.signal) sawSignal = true;
  return new Promise((_resolve, reject) => {
    if (opts && opts.signal) {
      opts.signal.addEventListener('abort', () => {
        const r = opts.signal.reason;
        reject(r instanceof Error ? r : Object.assign(new Error('aborted'), { name: 'AbortError' }));
      });
    }
  });
};

const { VOICE_CONFIG } = await import(${JSON.stringify(asUrl(path.join(TMP, 'x')).replace(/\/x$/, '/') + (configSpecifier || 'config.js'))});
const { PreListener, PRE_LISTENER_STATES } = await import(${JSON.stringify(asUrl(path.join(TMP, 'PreListener.js')))});

const configured = VOICE_CONFIG.PRE_LISTENER_TRANSCRIBE_TIMEOUT_MS;
// Shortened only so the suite does not sit for the real ceiling. The VALUE
// shipped is asserted separately, against config.js, below.
VOICE_CONFIG.PRE_LISTENER_TRANSCRIBE_TIMEOUT_MS = 250;

const reports = [];
const pl = new PreListener({
  getAudioHub: () => { throw new Error('not needed for _send'); },
  onHeard: (r) => reports.push(r),
});
pl.running = true;

const started = Date.now();
await pl._send([new Blob(['x'], { type: 'audio/webm' })]);
const elapsed = Date.now() - started;

console.log('DEADLINE:' + JSON.stringify({
  configured,
  fetchCalls,
  sawSignal,
  elapsed,
  reports,
  endState: pl.state,
}));
`;

let dOut;
try {
  dOut = runDriver(DEADLINE_DRIVER);
} catch (e) {
  console.error('DEADLINE DRIVER CRASHED:\n' + ((e.stdout || '') + (e.stderr || '')));
  cleanup();
  process.exit(1);
}

const dLine = (dOut.split(/\r?\n/).find((l) => l.startsWith('DEADLINE:')) || '');
check('CONTROL: the deadline driver ran _send to completion',
  dLine !== '',
  'output was:\n' + dOut);

if (dLine) {
  const d = JSON.parse(dLine.slice('DEADLINE:'.length));

  check('CONTROL: the request was actually attempted',
    d.fetchCalls === 1, `fetch called ${d.fetchCalls} times`);

  check('the transcribe request carries an abort signal',
    d.sawSignal === true,
    'without a signal there is no deadline, whatever the source says');

  check('a backend that never answers still produces a report',
    d.reports.length === 1,
    `got ${d.reports.length}; a hung transcribe used to report NOTHING, which `
    + 'the owner experiences as Frost having gone deaf');

  check('the hang is reported as a failure, not as a non-match',
    d.reports.length === 1 && d.reports[0].ok === false,
    JSON.stringify(d.reports));

  check('the reported message names the deadline that expired',
    d.reports.length === 1 && /timed out/i.test(String(d.reports[0].message || '')),
    'got: ' + JSON.stringify(d.reports[0] && d.reports[0].message));

  check('the pre-listener returns to idle instead of staying stuck transcribing',
    d.endState === 'idle',
    `ended in ${d.endState}; a stuck state is the visible half of this defect`);

  check('the deadline actually bounded the wait',
    d.elapsed < 5000, `took ${d.elapsed}ms against a 250ms deadline`);

  // Bounded from BELOW as well. A call that passed no timeout at all, or a
  // hardcoded one unrelated to config, would abort almost immediately and
  // satisfy the upper bound above while ignoring the configured value
  // entirely. Requiring the wait to reach the deadline the driver set is what
  // proves the configured number is the one actually in force.
  check('the deadline in force is the one config.js declares',
    d.elapsed >= 200,
    `aborted after ${d.elapsed}ms against the 250ms the driver configured -- `
    + 'the request is being bounded by something other than the config value');

  // The shipped ceiling, checked against the value in config.js rather than
  // the shortened one the driver used.
  check('CONTROL: config.js ships a finite transcribe deadline',
    typeof d.configured === 'number' && isFinite(d.configured) && d.configured > 0,
    'got ' + JSON.stringify(d.configured));

  check('the shipped deadline leaves headroom over every measured response',
    d.configured >= 694 * 5,
    `${d.configured}ms against a slowest measured response of 694ms -- a `
    + 'deadline close to the measurement would cut off healthy requests, which '
    + 'is a worse defect than the one being fixed');
}

//
// ---------------------------------------------------------------------------
// The consumer half.
//
// Frost.js is a DOM-bound module and is not driven here; these are source
// assertions and are weaker than everything above, which is stated plainly
// rather than dressed up. They exist because _setStates fixes the ONE repeated
// emission that was observed, while a level-triggered consumer would be
// clobbered again by any future second writer of a controller field during a
// transcribe.
// ---------------------------------------------------------------------------

const frostSrc = fs.readFileSync(path.join(root, 'public', 'js', 'frost', 'Frost.js'), 'utf8');
check('CONTROL: Frost.js was read and still renders a pending pill',
  /renderHeard\(\{\s*pending:\s*true\s*\}\)/.test(frostSrc),
  'the anchor moved; the two checks below would pass vacuously');

const pendingRenders = (frostSrc.match(/renderHeard\(\{\s*pending:\s*true\s*\}\)/g) || []).length;
check('exactly one site renders the pending pill',
  pendingRenders === 1,
  `found ${pendingRenders}; a second site would need its own edge guard and `
  + 'this check is how that gets noticed');

check('the pending pill is rendered on a state TRANSITION, not on every matching snapshot',
  /state\.preListenerState\s*!==\s*lastPreListenerState/.test(frostSrc),
  'a level-triggered render repaints the pending pill over a result that has '
  + 'already been shown -- the defect measured 2026-09-16');

// ---------------------------------------------------------------------------
// The swallowed diagnostic.
//
// Not the cause of the pill, and recorded as such. It IS the reason the
// hypothesis could not be eliminated from the logs, which cost an evening.
// ---------------------------------------------------------------------------

const plSrc = fs.readFileSync(path.join(root, 'public', 'js', 'frost', 'PreListener.js'), 'utf8');
const vcSrc = fs.readFileSync(path.join(root, 'public', 'js', 'frost', 'VoiceController.js'), 'utf8');

// SCOPED TO THE THREE RENDER-PATH HANDLERS, deliberately. PreListener.js has
// other bare catches around device teardown, and they are a separate argument
// on separate evidence -- widening this check to the whole file would be
// scope creep dressed as rigour. These three are the ones that carry the
// pre-listener's account of itself to the screen, so a failure in them is
// exactly the class of event that went missing on 2026-09-16.
const HANDLER_SITES = [
  ['PreListener._report -> onHeard', plSrc, /this\.onHeard\(result\);\s*\}\s*catch/],
  ['PreListener._setState -> onState', plSrc, /this\.onState\(next\);\s*\}\s*catch/],
  ['VoiceController onHeard forward', vcSrc, /this\.onHeard\(result\);\s*\}\s*catch/],
];

for (const [label, src, anchor] of HANDLER_SITES) {
  const m = anchor.exec(src);
  check(`CONTROL: the ${label} call site was located`, Boolean(m),
    'the anchor moved; the check below would pass vacuously');
  if (!m) continue;
  // The catch body, with comments stripped so the window measures CODE rather
  // than prose -- the reporting call sits behind a long explanatory comment in
  // two of these three sites. Bounded at 200 code characters so it cannot run
  // past the end of the handler and borrow the next method's logging.
  const tail = src.slice(m.index + m[0].length, m.index + m[0].length + 2000)
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\/\/[^\n]*/g, '')
    .slice(0, 200);
  check(`${label} reports its failure rather than discarding it`,
    /console\.(error|warn)/.test(tail),
    'a bare `catch {}` here is a diagnostic that cannot be recovered after the '
    + 'fact -- it is why the stuck-pill hypothesis could not be ruled out');
}

check('POSITIVE CONTROL: the handler-catch predicate rejects a planted bare catch',
  !/console\.(error|warn)/.test(
    ' { /* a display must not break the mic */ }\n  }\n\n  _blobToBase64(blob) {'
      .replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '').slice(0, 200)),
  'the checks above would otherwise be decorative');

console.log(`\npassed ${passed}   failed ${failed}`);
cleanup();
process.exit(failed ? 1 : 0);
