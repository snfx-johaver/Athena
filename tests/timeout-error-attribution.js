/**
 * A backend timeout is not a broken microphone, and it is not the user's doing.
 *
 * TWO DEFECTS, ONE CAUSE.
 *
 * 1. `err.name` is not a source identifier (the peer's generalisation, earned
 *    in 5.4.9 when a 404 on a JavaScript file reported the microphone as
 *    unavailable). `AbortError` has FOUR producers here:
 *
 *        getUserMedia                          -- genuinely a device error
 *        audioWorklet.addModule                -- fixed in 5.4.9
 *        VoiceController._fetchWithTimeout     -- manufactured by us
 *        Frost.fetchWithDeadline               -- manufactured by us
 *
 *    The peer found the third and called it "safe by call-graph separation,
 *    not by design -- one refactor from not holding". They were right, and
 *    they undercounted: there were two of ours, not one. This makes it safe
 *    by design instead, at the only frame that can know -- the one that
 *    created the AbortController.
 *
 * 2. Independently of any classifier: `controller.abort()` with no argument
 *    makes the browser reject with "The user aborted a request." The user did
 *    no such thing. Every timeout in the diagnostic record was a false
 *    statement about causation, which is the same family of defect as a
 *    comment naming the wrong mechanism -- it does not merely fail to inform,
 *    it misdirects whoever reads it next.
 *
 * THE HEADLINE is a pairing, for the reason the worklet suite documents: the
 * same classifier must still answer `unavailable` for a real device
 * `AbortError`. A suite checking only that timeouts record nothing would pass
 * against a classifier broken outright.
 *
 * THE SECOND PAIRING is about the narrowness of the translation. It must fire
 * for a generic `AbortError` after the timer fired, and must NOT fire for an
 * `AbortError` when the timer did not, nor for a `TypeError` that happens to
 * land while the timer did. A translation that relabels everything would pass
 * half of this.
 *
 * These checks EXECUTE the shipped functions. Grepping for `FrostTimeoutError`
 * proves the token shipped, not that the mechanism is wired -- the classifier
 * keys on `name`, so a constructor that forgot to set it would grep identically
 * and behave like the bug. Lesson 62, one release old.
 */
const fs = require('fs');
const path = require('path');

const ERR_PATH = path.join(__dirname, '..', 'public', 'js', 'frost', 'errors.js');
const VC_PATH = path.join(__dirname, '..', 'public', 'js', 'frost', 'VoiceController.js');
const F_PATH = path.join(__dirname, '..', 'public', 'js', 'frost', 'Frost.js');
const errSrc = fs.readFileSync(ERR_PATH, 'utf8');
const vc = fs.readFileSync(VC_PATH, 'utf8');
const frost = fs.readFileSync(F_PATH, 'utf8');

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

/**
 * Remove comments, so that a source-level claim about CODE is not satisfied by
 * ENGLISH ABOUT THAT CODE.
 *
 * This is not defensive tidiness. The comment I wrote above the fixed
 * `_fetchWithTimeout` contains the literal phrase `controller.abort()` --
 * because explaining the defect requires naming it. A grep asserting that
 * phrase is gone would match my explanation of its removal and report the fix
 * as unapplied. That is lesson 62 (a symbol-presence count cannot tell code
 * from English mentioning the code), and it is checked below rather than
 * merely avoided.
 */
function stripComments(source) {
  let out = '';
  let inStr = null, inLine = false, inBlock = false;
  for (let i = 0; i < source.length; i++) {
    const c = source[i], n = source[i + 1];
    if (inLine) { if (c === '\n') { inLine = false; out += c; } continue; }
    if (inBlock) { if (c === '*' && n === '/') { inBlock = false; i++; } continue; }
    if (inStr) {
      out += c;
      if (c === '\\') { out += source[i + 1] || ''; i++; continue; }
      if (c === inStr) inStr = null;
      continue;
    }
    if (c === '/' && n === '/') { inLine = true; i++; continue; }
    if (c === '/' && n === '*') { inBlock = true; i++; continue; }
    if (c === '"' || c === "'" || c === '`') { inStr = c; out += c; continue; }
    out += c;
  }
  return out;
}

const timeoutErrBody = bodyAfter(errSrc, 'export class FrostTimeoutError extends Error');
const deadlineBody = bodyAfter(errSrc, 'export function fetchWithDeadline(fetchImpl, url, options, timeoutMs)');
const classifierBody = bodyAfter(vc, 'export function micPermissionFromDeviceError(err)');

console.log('\nA backend timeout is not a broken microphone\n');

// --- controls on the extraction itself, before anything is believed ---------
check('CONTROL: FrostTimeoutError class body located', timeoutErrBody !== null);
check('CONTROL: fetchWithDeadline body located', deadlineBody !== null && deadlineBody.length > 200);
check('CONTROL: micPermissionFromDeviceError body located', classifierBody !== null);
check('CONTROL: the extractor returns null for a symbol that is absent',
  bodyAfter(errSrc, 'export class ZzzNoSuchClassHere extends Error') === null);

if (!timeoutErrBody || !deadlineBody || !classifierBody) {
  console.log('\n' + checks + ' checks, ' + ++failed + ' failed (extraction — treat as FAILED)\n');
  process.exit(1);
}

// --- the comment stripper is itself an instrument, so prove it works --------
// The positive control matters more than the negative one: a stripper that
// returned '' would satisfy every "must not appear" check below and look
// perfect.
const vcStripped = stripComments(vc);
check('CONTROL: the raw source DOES contain `controller.abort()` — in my comment',
  vc.includes('controller.abort()'));
check('CONTROL: ...and the stripper removes it, so the check below is about code',
  !vcStripped.includes('controller.abort()'));
check('CONTROL: the stripper is not simply returning nothing',
  vcStripped.includes('_fetchWithTimeout') && vcStripped.length > vc.length / 3);
check('CONTROL: the stripper keeps string literals intact',
  stripComments('const a = "// not a comment";').includes('// not a comment'));

// --- build the real functions ----------------------------------------------
const FrostTimeoutError = new Function(
  'return class FrostTimeoutError extends Error {' + timeoutErrBody + '\n};')();
const classify = new Function('err', classifierBody);
const rawDeadline = new Function(
  'fetchImpl', 'url', 'options', 'timeoutMs',
  'AbortController', 'setTimeout', 'clearTimeout', 'FrostTimeoutError',
  deadlineBody);

/** Chrome's shape: an Error subclass whose `name` is set independently. */
function domException(message, name) {
  const e = new Error(message);
  e.name = name;
  return e;
}

/**
 * A controllable browser.
 *
 * `honourReason` models the split that made the two-mechanism design
 * necessary: `abort(reason)` is newer than `AbortController` itself, so an
 * older engine ignores the argument and rejects with a generic `AbortError`.
 * Both engines are exercised; the fix must hold on both.
 */
function harness({ honourReason = true, noAbortController = false } = {}) {
  const calls = { fetches: 0, timers: 0, clears: 0, aborts: 0 };
  let timerCb = null;
  let settle = null;
  let seenOptions = null;
  let controllerRef = null;

  class FakeAbortController {
    constructor() {
      controllerRef = this;
      this.signal = { aborted: false, reason: undefined };
    }
    abort(reason) {
      calls.aborts++;
      this.signal.aborted = true;
      if (honourReason) this.signal.reason = reason;
    }
  }

  const fetchImpl = (u, o) => {
    calls.fetches++;
    seenOptions = o;
    return new Promise((resolve, reject) => { settle = { resolve, reject }; });
  };

  const promise = rawDeadline(
    fetchImpl, 'https://example.test/api', { method: 'POST' }, 30000,
    noAbortController ? undefined : FakeAbortController,
    (cb) => { calls.timers++; timerCb = cb; return 'TIMER'; },
    () => { calls.clears++; },
    FrostTimeoutError);

  return {
    promise, calls,
    get options() { return seenOptions; },
    /** Fire the deadline, then reject the fetch the way a browser would. */
    fireTimeout() {
      timerCb();
      const reason = controllerRef && controllerRef.signal.reason;
      settle.reject(reason || domException('The user aborted a request.', 'AbortError'));
    },
    rejectWith(err) { settle.reject(err); },
    resolveWith(v) { settle.resolve(v); },
    /** Whatever the code handed to abort(), if anything. */
    get abortReason() { return controllerRef && controllerRef.signal.reason; },
  };
}

async function caught(p) {
  try { await p; return null; } catch (e) { return e; }
}

(async () => {
  // --- 1. the error type itself --------------------------------------------
  const sample = new FrostTimeoutError('https://example.test/x', 1234);
  check('the name is FrostTimeoutError', sample.name === 'FrostTimeoutError');
  check('the name is NOT AbortError', sample.name !== 'AbortError');
  check('it is a real Error', sample instanceof Error);
  check('the message names the endpoint', sample.message.includes('https://example.test/x'));
  check('the message names the budget that was exceeded', sample.message.includes('1234'));
  check('the url is kept as a field', sample.url === 'https://example.test/x');
  check('the budget is kept as a field', sample.timeoutMs === 1234);
  check('the message does NOT blame the user',
    !/user aborted/i.test(sample.message));

  // --- 2. THE HEADLINE PAIRING ---------------------------------------------
  const fromTimeout = classify(sample);
  const fromDevice = classify(domException('Aborted', 'AbortError'));
  check('HEADLINE: a timeout records nothing about the microphone',
    fromTimeout === null);
  check('HEADLINE: ...while a real device AbortError still says unavailable',
    fromDevice === 'unavailable');
  check('HEADLINE: so the two genuinely differ — the name is what changed',
    fromTimeout !== fromDevice);

  // --- 3. a modern engine, which honours abort(reason) ----------------------
  {
    const h = harness({ honourReason: true });
    check('modern: the fetch was actually issued', h.calls.fetches === 1);
    check('modern: a deadline was armed', h.calls.timers === 1);
    check('modern: the signal was handed to fetch', !!(h.options && h.options.signal));
    check('modern: the caller options survive', h.options.method === 'POST');
    h.fireTimeout();
    const e = await caught(h.promise);
    check('modern: the rejection is a FrostTimeoutError', e instanceof FrostTimeoutError);
    check('modern: the rejection IS the object handed to abort() — the reason path ran, not the fallback',
      e === h.abortReason);
    check('modern: abort() was called exactly once', h.calls.aborts === 1);
    check('modern: the timer was cleared, so nothing leaks', h.calls.clears === 1);
  }

  // --- 4. an older engine, which ignores the argument to abort() ------------
  // This is the arm that would silently regress if the `timedOut` flag were
  // removed and only `abort(reason)` remained.
  {
    const h = harness({ honourReason: false });
    h.fireTimeout();
    const e = await caught(h.promise);
    check('legacy: still a FrostTimeoutError, via the timedOut flag',
      e instanceof FrostTimeoutError);
    check('legacy: and therefore still records nothing', classify(e) === null);
  }

  // --- 5. NARROWNESS — the translation must not relabel everything ----------
  {
    const h = harness();
    h.rejectWith(domException('Failed to fetch', 'TypeError'));
    const e = await caught(h.promise);
    check('narrow: a network TypeError is NOT relabelled a timeout',
      !(e instanceof FrostTimeoutError) && e.name === 'TypeError');
  }
  {
    // An AbortError arriving when our deadline never fired is not ours, and
    // must pass through untouched — otherwise the flag is not being consulted
    // at all and arm 4 above would pass for the wrong reason.
    const h = harness();
    h.rejectWith(domException('Aborted', 'AbortError'));
    const e = await caught(h.promise);
    check('narrow: an AbortError with the timer unfired stays an AbortError',
      !(e instanceof FrostTimeoutError) && e.name === 'AbortError');
    check('narrow: ...and so is still classified as a device failure',
      classify(e) === 'unavailable');
    check('narrow: no abort was issued when no deadline expired', h.calls.aborts === 0);
  }

  // --- 6. the healthy path -------------------------------------------------
  {
    const h = harness();
    h.resolveWith({ ok: true, status: 200 });
    const res = await h.promise;
    check('healthy: the response is returned unchanged', res.status === 200);
    check('healthy: the timer is cleared on success too', h.calls.clears === 1);
    check('healthy: nothing was aborted', h.calls.aborts === 0);
  }

  // --- 7. an engine with no AbortController at all --------------------------
  {
    let h = null, threw = null;
    try { h = harness({ noAbortController: true }); } catch (e) { threw = e; }
    check('no AbortController: the helper does not throw', threw === null);
    check('no AbortController: the fetch still happens', !!h && h.calls.fetches === 1);
    check('no AbortController: no deadline is armed rather than throwing',
      !!h && h.calls.timers === 0);
    check('no AbortController: no signal is fabricated',
      !!h && !(h.options && h.options.signal));
    if (h) h.resolveWith({ ok: true, status: 200 });
    check('no AbortController: the response still arrives',
      !!h && (await h.promise).status === 200);
  }

  // --- 8. both call sites actually use it (code, not comments) -------------
  const frostStripped = stripComments(frost);
  check('WIRING: VoiceController owns only an explicit chat-cancellation controller',
    (vcStripped.match(/new AbortController/g) || []).length === 1
      && /typeof AbortController !== 'undefined' \? new AbortController\(\) : null/.test(vcStripped)
      && /chatAbort \? \{ signal: chatAbort\.signal \}/.test(vcStripped));
  check('WIRING: Frost no longer builds its own AbortController',
    !frostStripped.includes('new AbortController'));
  check('WIRING: VoiceController imports the shared deadline',
    /import\s*\{[^}]*fetchWithDeadline[^}]*\}\s*from\s*'\.\/errors\.js\?v=\d+'/.test(vc));
  check('WIRING: Frost imports the shared deadline',
    /import\s*\{[^}]*fetchWithDeadline[^}]*\}\s*from\s*'\.\/errors\.js\?v=\d+'/.test(frost));
  check('WIRING: the errors module import is versioned like every other asset',
    /errors\.js\?v=\d+/.test(vc) && /errors\.js\?v=\d+/.test(frost));

  console.log('\n' + checks + ' checks, ' + failed + ' failed\n');
  process.exit(failed === 0 ? 0 : 1);
})();
