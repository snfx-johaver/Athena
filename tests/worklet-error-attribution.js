/**
 * A failure building the audio graph must not be reported as a broken microphone.
 *
 * THE DEFECT THIS EXISTS FOR, as measured by a peer session in real Chrome
 * against production 5.4.7:
 *
 *     hookFired  1   at /js/frost/wake-word-processor.js?v=1
 *     gum        1   <- THE DEVICE WAS ACQUIRED SUCCESSFULLY
 *     Mic meter  unavailable   <- WRONG
 *
 * Chrome throws `DOMException('Failed to load module script', 'AbortError')`
 * when `audioWorklet.addModule()` cannot fetch its script. `AbortError` is also
 * a getUserMedia error, so `micPermissionFromDeviceError` -- which keys on
 * `err.name` -- classified a 404 on a JavaScript file as `unavailable`, two
 * lines after the microphone was successfully opened.
 *
 * The peer's generalisation is the thing worth keeping: `err.name` is not a
 * source identifier. Two subsystems inside one `try` can raise the same name,
 * and a classifier reading only the name attributes the error to the subsystem
 * it expected rather than the one that raised it. No amount of care inside the
 * classifier can fix that, because the name genuinely is ambiguous -- the
 * information only exists at the frame that knows the device already succeeded.
 *
 * THE HEADLINE CHECK is therefore a pairing, not an assertion: the SAME
 * `AbortError` must produce DIFFERENT answers depending on where it came from.
 *
 *     from getUserMedia        -> 'unavailable'   (must still work)
 *     from addModule           -> null            (must record nothing)
 *
 * A test that only checked the second half would pass just as well if the
 * classifier had been broken outright and answered null for everything. Both
 * halves, or neither is evidence.
 *
 * These checks EXECUTE both functions out of the shipped files. Grepping for
 * `WakeWordSetupError` would prove the token exists, which is not the question.
 */
const fs = require('fs');
const path = require('path');

const WWD_PATH = path.join(__dirname, '..', 'public', 'js', 'frost', 'WakeWordDetector.js');
const VC_PATH = path.join(__dirname, '..', 'public', 'js', 'frost', 'VoiceController.js');
const wwd = fs.readFileSync(WWD_PATH, 'utf8');
const vc = fs.readFileSync(VC_PATH, 'utf8');

let checks = 0;
let failed = 0;
function check(name, ok) {
  checks++;
  if (!ok) failed++;
  console.log('  ' + (ok ? 'ok  ' : 'FAIL') + ' ' + name);
}

/** Brace-match from an anchor. Returns the inner body, or null if absent. */
function bodyAfter(source, anchor) {
  const at = source.indexOf(anchor);
  if (at < 0) return null;
  const open = source.indexOf('{', at + anchor.length - 1);
  if (open < 0) return null;
  let depth = 0, inStr = null, inLine = false, inBlock = false;
  for (let i = open; i < source.length; i++) {
    const c = source[i], n = source[i + 1];
    if (inLine) { if (c === '\n') inLine = false; continue; }
    if (inBlock) { if (c === '*' && n === '/') { inBlock = false; i++; } continue; }
    if (inStr) {
      if (c === '\\') { i++; continue; }
      if (c === inStr) inStr = null;
      continue;
    }
    if (c === '/' && n === '/') { inLine = true; i++; continue; }
    if (c === '/' && n === '*') { inBlock = true; i++; continue; }
    if (c === '"' || c === "'" || c === '`') { inStr = c; continue; }
    if (c === '{') depth++;
    else if (c === '}') { depth--; if (depth === 0) return source.slice(open + 1, i); }
  }
  return null;
}

const attachBody = bodyAfter(wwd, 'async _attachWorklet(claim)');
const setupErrBody = bodyAfter(wwd, 'export class WakeWordSetupError extends Error');
const classifierBody = bodyAfter(vc, 'export function micPermissionFromDeviceError(err)');

console.log('\nA broken worklet is not a broken microphone\n');

// --- controls on the extraction itself, before anything is believed ---------
check('CONTROL: _attachWorklet body located', attachBody !== null && attachBody.length > 200);
check('CONTROL: WakeWordSetupError class body located', setupErrBody !== null);
check('CONTROL: micPermissionFromDeviceError body located', classifierBody !== null);
check('CONTROL: the extractor returns null for a symbol that is absent',
  bodyAfter(wwd, 'export class ZzzNoSuchClassHere extends Error') === null);

if (!attachBody || !setupErrBody || !classifierBody) {
  console.log('\n' + checks + ' checks, ' + ++failed + ' failed (extraction — treat as FAILED)\n');
  process.exit(1);
}

// --- build the real functions ----------------------------------------------
const SetupError = new Function(
  'return class WakeWordSetupError extends Error {' + setupErrBody + '\n};')();
const classify = new Function('err', classifierBody);

/** Chrome's shape: an Error subclass whose `name` is set independently. */
function domException(message, name) {
  const e = new Error(message);
  e.name = name;
  return e;
}

/**
 * @param {Object} opts
 * @param {Error|null} opts.failAddModule   reject addModule with this
 * @param {Error|null} opts.failNodeCtor    throw from `new AudioWorkletNode`
 * @param {Error|null} opts.failConnect     throw from source.connect
 * @param {boolean}    opts.secure
 */
function makeHarness(opts = {}) {
  const secure = opts.secure !== false;
  const calls = { addModule: 0, workletNodes: 0, connects: 0, warn: [] };

  const fakeWindow = { isSecureContext: secure };
  class FakeAudioWorkletNode {
    constructor() {
      calls.workletNodes++;
      if (opts.failNodeCtor) throw opts.failNodeCtor;
      this.port = { onmessage: null, postMessage() {} };
    }
  }
  const fakeConsole = { log() {}, warn(...a) { calls.warn.push(a.join(' ')); }, error() {} };

  const analyserObj = { __kind: 'analyser' };
  const source = {
    connect() {
      calls.connects++;
      if (opts.failConnect) throw opts.failConnect;
    },
  };
  const audioContext = {
    sampleRate: 48000,
    createAnalyser() { return analyserObj; },
    audioWorklet: {
      addModule(url) {
        calls.addModule++;
        calls.addModuleUrl = url;
        return opts.failAddModule ? Promise.reject(opts.failAddModule) : Promise.resolve();
      },
    },
  };
  const claim = { source, context: audioContext };

  const detector = {
    audioContext,
    running: false,
    modelsLoaded: true,
    onAudioLevel: null,
    _resetState() {},
  };

  const factory = new Function('window', 'AudioWorkletNode', 'console', 'WakeWordSetupError',
    'return async function _attachWorklet(claim) {' + attachBody + '\n};');
  const attach = factory(fakeWindow, FakeAudioWorkletNode, fakeConsole, SetupError);

  return { detector, calls, run: () => attach.call(detector, claim) };
}

async function runCatching(h) {
  try { await h.run(); return null; } catch (e) { return e; }
}

(async () => {
  // =========================================================================
  // 1. The classifier still works. Without this every null below is vacuous.
  // =========================================================================
  check('CONTROL: a real getUserMedia AbortError is still "unavailable"',
    classify(domException('Could not start audio source', 'AbortError')) === 'unavailable');

  check('CONTROL: NotAllowedError is still "denied"',
    classify(domException('Permission denied', 'NotAllowedError')) === 'denied');

  check('CONTROL: NotReadableError is still "unavailable"',
    classify(domException('Device in use', 'NotReadableError')) === 'unavailable');

  check('CONTROL: an unrelated error already recorded nothing',
    classify(domException('boom', 'TypeError')) === null);

  // =========================================================================
  // 2. addModule failure — the population the peer measured in real Chrome
  // =========================================================================
  const abort = domException('Failed to load module script', 'AbortError');
  const h1 = makeHarness({ failAddModule: abort });
  const e1 = await runCatching(h1);

  check('addModule failure: the error is rethrown, not swallowed', e1 !== null);
  check('addModule failure: it arrives as WakeWordSetupError',
    !!e1 && e1.name === 'WakeWordSetupError');
  check('addModule failure: the original is kept as `cause` for a human',
    !!e1 && !!e1.cause && e1.cause.name === 'AbortError');
  check('addModule failure: the message survives',
    !!e1 && /Failed to load module script/.test(e1.message));
  check('addModule failure: running is NOT set — nothing is listening',
    h1.detector.running !== true);

  // ---- THE HEADLINE: same name, different origin, different answer --------
  check('HEADLINE: the SAME AbortError records nothing when it came from the worklet',
    classify(e1) === null);
  check('HEADLINE: ...while the SAME AbortError from the device still says unavailable',
    classify(abort) === 'unavailable');
  check('HEADLINE: so the two answers genuinely differ — origin is what changed',
    classify(e1) !== classify(abort));

  // =========================================================================
  // 3. The two failures one line further down. Scoping the catch to addModule
  //    alone would have left these unattributed — the same defect, moved.
  // =========================================================================
  const ctorErr = domException('processor not registered', 'InvalidStateError');
  const h2 = makeHarness({ failNodeCtor: ctorErr });
  const e2 = await runCatching(h2);
  check('AudioWorkletNode failure: also attributed',
    !!e2 && e2.name === 'WakeWordSetupError' && e2.cause === ctorErr);
  check('AudioWorkletNode failure: running is NOT set', h2.detector.running !== true);

  // AbortError specifically, because InvalidStateError was already harmless.
  const connErr = domException('cannot connect', 'AbortError');
  const h3 = makeHarness({ failConnect: connErr });
  const e3 = await runCatching(h3);
  check('source.connect failure: also attributed',
    !!e3 && e3.name === 'WakeWordSetupError' && e3.cause === connErr);
  check('source.connect failure: an AbortError from here records nothing too',
    classify(e3) === null);

  // =========================================================================
  // 4. The success path is untouched. A catch that swallowed everything would
  //    pass every check above and break the product.
  // =========================================================================
  const ok = makeHarness({});
  const eOk = await runCatching(ok);
  check('CONTROL: the healthy path does not throw', eOk === null);
  check('CONTROL: the healthy path sets running', ok.detector.running === true);
  check('CONTROL: the healthy path stamps listeningSince',
    typeof ok.detector.listeningSince === 'number');
  check('CONTROL: the healthy path constructs exactly one worklet node',
    ok.calls.workletNodes === 1);
  check('CONTROL: the worklet URL is still versioned',
    typeof ok.calls.addModuleUrl === 'string' && /\?v=\d+/.test(ok.calls.addModuleUrl));

  // =========================================================================
  // 5. The insecure branch still returns early rather than throwing. The new
  //    try must not have swallowed the guard's `return` into a failure.
  // =========================================================================
  const ins = makeHarness({ secure: false });
  const eIns = await runCatching(ins);
  check('CONTROL: insecure context still returns without throwing', eIns === null);
  check('CONTROL: insecure context still does not set running', ins.detector.running !== true);
  check('CONTROL: insecure context never reaches addModule', ins.calls.addModule === 0);

  // =========================================================================
  // 6. WakeWordSetupError's name must stay outside the getUserMedia family.
  //    That is the entire mechanism — no shared marker string, no agreement
  //    between the two files. Assert the property the mechanism relies on.
  // =========================================================================
  check('the wrapper name is not classified as a device error',
    classify(new SetupError(domException('x', 'NotAllowedError'))) === null);
  check('...even though its cause would have been classified as denied',
    classify(domException('x', 'NotAllowedError')) === 'denied');

  // =========================================================================
  // 7. The observable the wrapper owes its caller. Asserting that the source
  //    contains `super(cause.message)` would be a symbol-presence check: it
  //    proves the token is written, not that the message survives to someone
  //    reading `err.message`. So construct the REAL class and read the
  //    property a caller reads. (Owed to the peer session, who sharpened the
  //    ask from "is the call present" to "does the message arrive".)
  // =========================================================================
  const orig = domException('Failed to load module script', 'AbortError');
  const wrapped = new SetupError(orig);
  check('the original message survives to err.message on the wrapper',
    wrapped.message === 'Failed to load module script');
  // Discriminator. Several plausible rewrites still yield a non-empty
  // message, so equality alone could pass while the message got worse.
  // `super(String(cause))` would prepend the name; a fixed literal would
  // drop the detail. Both must fail the pair below.
  check('...and is not the stringified cause',
    wrapped.message !== String(orig));
  check('CONTROL: String(cause) really would have differed',
    String(orig) === 'AbortError: Failed to load module script');
  check('the cause stays reachable for callers that want the name',
    wrapped.cause === orig && wrapped.cause.name === 'AbortError');

  // The String() fallback branch must carry information rather than
  // collapsing to "undefined" — a non-Error cause is what a rejected
  // promise hands you when someone rejects with a string.
  check('a string cause survives to err.message',
    new SetupError('worklet went missing').message === 'worklet went missing');
  check('a null cause neither throws nor reads "undefined"',
    new SetupError(null).message === 'null');

    console.log('\n' + checks + ' checks, ' + failed + ' failed\n');
  process.exit(failed === 0 ? 0 : 1);
})();
