'use strict';

// A search that never answers must not cost the user their question.
//
// THE DEFECT
//
// doSearchThenChat() fired `fetch('/api/ai/search', …)` with no deadline.
// Measured before the fix: ZERO AbortControllers, zero `signal:` and zero
// fetchWithDeadline calls anywhere in public/js/app.js.
//
// The promise chain around that fetch is careful -- it was hardened once
// already, and tests/search-dispatch-once.js guards that work. But every part
// of it is care about a promise that SETTLES THE WRONG WAY:
//
//     .then(onOk, onErr)          <- runs when the promise rejects
//     .then(function() { doChat(); })   <- runs when either handler settles
//
// A promise that NEVER SETTLES reaches none of them. Not onOk, not onErr, and
// not the terminal .then that owns the dispatch. So a hung SearXNG meant:
//
//     doChat() never ran            -> the question was never asked
//     endChatTurn() was never reached -> isStreaming stayed true
//                                     -> sendBtn.disabled stayed true
//
// A composer wedged for the rest of the page's life, with "Searching the web…"
// as the only clue, and no path back except a reload. It is important that the
// existing care is not mistaken for coverage of this case: a rejection handler
// cannot fire on a rejection that never happens.
//
// WHY A TIMEOUT IS SURFACED DIFFERENTLY FROM A FAILURE
//
// public/js/frost/errors.js states the rule for retries -- "A TIMEOUT IS NOT
// EVIDENCE OF FAILURE. A REFUSED CONNECTION IS." -- and it applies just as
// directly to what the user is told. "Search failed" sends the owner to debug
// an unreachable SearXNG. The deadline expiring means SearXNG is probably
// reachable and merely slow. Those are different investigations, so they get
// different strings, and this suite asserts they stay different.
//
// THE TRAP THIS SUITE IS BUILT AROUND
//
// A deadline is trivially "correct" if it is tight enough: set it to 1ms and
// every hang is bounded. It is also, at that point, a feature deletion --
// every healthy search is cut off, the turn still answers, and NOTHING LOOKS
// BROKEN. Difference alone is satisfied by breaking it. So the slow-but-in-time
// arm below is not a nicety; without it this suite would pass against a
// deadline that never lets a search through.
//
// HOW IT IS TESTED
//
// The SHIPPED source of the four functions on this path is lifted out of
// public/js/app.js by regex and run in a vm sandbox against fakes, the same
// idiom tests/search-dispatch-once.js uses. A re-implementation would agree
// with itself forever after the original changed.
//
// Time is faked rather than waited on. A suite that really slept 10s per case
// would be the first thing someone disables, and a disabled suite guards
// nothing -- the failure mode this repo already recorded for the five tests
// that existed but never ran in CI.
//
// Run: node tests/frost-search-deadline.js

const fs = require('fs');
const path = require('path');
const vm = require('vm');

// Overridable so the mutation harness beside this file can point the suite at
// a mutated COPY in a temp directory rather than editing tracked source.
const APP_JS_PATH = process.env.SEARCH_DEADLINE_SRC
  || path.join(__dirname, '..', 'public', 'js', 'app.js');
const APP_JS = fs.readFileSync(APP_JS_PATH, 'utf8');

let checks = 0;
let failed = 0;
function ok(cond, what, why) {
  checks++;
  if (cond) { console.log('  \u2713 ' + what); return; }
  failed++;
  console.log('  \u2717 ' + what);
  if (why) console.log('      ' + why);
}
function eq(actual, expected, what, why) {
  ok(actual === expected, what,
    (why ? why + '\n      ' : '') + 'expected ' + JSON.stringify(expected) +
    ', got ' + JSON.stringify(actual));
}

console.log('frost-search-deadline');

// ---------------------------------------------------------------------------
// Lift the shipped functions
// ---------------------------------------------------------------------------
// Anchored on the exact indentation they carry inside buildFrostWidget's IIFE.
// A failure to lift is reported as a failure rather than silently testing a
// stub, because a stub would pass every assertion below.

function lift(name, signature) {
  const re = new RegExp(
    '^      function ' + signature.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') +
    ' \\{[^]*?^      \\}$', 'm');
  const m = re.exec(APP_JS);
  ok(m !== null, 'lifted ' + name + '() out of the shipped app.js',
    'the anchor no longer matches -- this suite would otherwise test a fiction');
  return m ? m[0] : 'function ' + name + '() { throw new Error("not lifted"); }';
}

const SRC_SEARCH = lift('doSearchThenChat', 'doSearchThenChat(query)');
const SRC_DOCHAT = lift('doChat', 'doChat(signal, voiceOptions)');
const SRC_ENDTURN = lift('endChatTurn', 'endChatTurn(turn, keepMonitor)');
const SRC_BEGINTURN = lift('beginClientTurn', 'beginClientTurn(cancel, signal, voiceInput)');
const SRC_TIMEOUT_ERR = lift('searchTimeoutError', 'searchTimeoutError(url, timeoutMs)');
const SRC_DEADLINE = lift('searchJsonWithDeadline', 'searchJsonWithDeadline(url, options, timeoutMs)');
const SRC_FAIL_SURFACE = lift('searchFailureSurface', 'searchFailureSurface(err)');
// The search path now also registers each injected block for later bounding
// (tests/frost-search-context-bound.js owns that property). Lifted rather than
// stubbed: a stub would let the success arm below pass while the SHIPPED
// registration threw, and a throw there is caught by doSearchThenChat's own
// try/catch and surfaced as "couldn't read the web results" -- a silent
// downgrade of every healthy search.
const SRC_COMPACT_REF = lift('compactSearchReference', 'compactSearchReference(query, results)');
const SRC_REMEMBER = lift('rememberSearchContext', 'rememberSearchContext(query, results, fullContent)');

// The context-bounding constants, read out of the source for the same reason
// SEARCH_DEADLINE_MS is: supplying them would let this suite pass against a
// shipped value of 0.
const SRC_CTX_CONSTS = (APP_JS.match(/^      var SEARCH_(?:CONTEXT|REF)_[A-Z_]+ = \d+;$/gm) || []).join('\n');
ok(SRC_CTX_CONSTS.split('\n').filter(Boolean).length >= 5,
  'the search-context constants are declared in app.js',
  'found ' + SRC_CTX_CONSTS.split('\n').filter(Boolean).length + ' -- without them the '
  + 'lifted rememberSearchContext() throws and every search is downgraded');

// The deadline constant is a `var` in the same scope, not a parameter, so it is
// read out of the source rather than supplied. Supplying it would let this
// suite pass against a shipped constant of 0.
const DEADLINE_DECL = /var SEARCH_DEADLINE_MS = (\d+);/.exec(APP_JS);
ok(DEADLINE_DECL !== null, 'SEARCH_DEADLINE_MS is declared in app.js',
  'without a named constant the deadline is a magic number at the call site');
const SEARCH_DEADLINE_MS = DEADLINE_DECL ? Number(DEADLINE_DECL[1]) : 0;

// How long a slow-but-healthy SearXNG takes to answer, in fake milliseconds.
//
// Deliberately a FIXED number rather than something derived from
// SEARCH_DEADLINE_MS. The slow-but-in-time arm is the positive control against
// a deadline tightened until nothing gets through; if the simulated response
// time moves whenever the deadline moves, the control can never notice the
// deadline moving, and it degrades into a restatement of the shipped value.
// The floor assertion near the end of this file requires the shipped deadline
// to sit above this, so the two are ordered on purpose and not by luck.
const SLOW_RESPONSE_MS = 2500;

// ---------------------------------------------------------------------------
// A controllable clock and a controllable AbortController
// ---------------------------------------------------------------------------
// Only the timers the code under test creates are faked. Promise resolution
// still runs on the real microtask queue, so the ordering between "the timer
// fired" and "the rejection reached the handler" is the real ordering.

function makeClock() {
  const timers = new Map();
  let nextId = 1;
  let cleared = 0;
  return {
    cleared: () => cleared,
    pending: () => timers.size,
    setTimeout(fn, ms) {
      const id = nextId++;
      timers.set(id, { fn, ms });
      return id;
    },
    clearTimeout(id) {
      if (timers.has(id)) cleared++;
      timers.delete(id);
    },
    // Fire everything due at or before `ms`. Nothing here advances on its own,
    // so a deadline that is never armed simply never fires -- which is the
    // pre-fix behaviour, and shows up as a missing dispatch rather than a pass.
    advance(ms) {
      for (const [id, t] of Array.from(timers)) {
        if (t.ms <= ms) { timers.delete(id); t.fn(); }
      }
    },
  };
}

// Mirrors the engine the helper defends against MOST: one that honours
// abort(reason) and rejects with it verbatim.
function makeAbortController() {
  return function AbortControllerFake() {
    const listeners = [];
    this.signal = { aborted: false, _listeners: listeners };
    this.abort = (reason) => {
      if (this.signal.aborted) return;
      this.signal.aborted = true;
      this.signal.reason = reason;
      listeners.forEach((fn) => fn(reason));
    };
  };
}

function makeEl() {
  return {
    className: '', _html: '', _text: '',
    set innerHTML(v) { this._html = String(v); this._text = String(v); },
    get innerHTML() { return this._html; },
    set textContent(v) { this._text = String(v); this._html = String(v); },
    get textContent() { return this._text; },
    appendChild() {}, scrollTop: 0, scrollHeight: 0,
  };
}

// opts.mode : 'hang' | 'slow' | 'reject' | 'ok'
// opts.legacyAbort : abort() ignores its argument (older engines)
function run(opts) {
  const o = opts || {};
  const clock = makeClock();
  const state = { dispatches: 0, chatHistory: [], aborted: 0 };
  const searchDiv = makeEl();
  let releaseSlow = null;

  const sandbox = {
    console: { log() {}, error() {} },
    performance: { now: () => 0 },
    JSON,
    Promise,
    Error,
    setTimeout: clock.setTimeout,
    clearTimeout: clock.clearTimeout,
    AbortController: makeAbortController(),
    SEARCH_DEADLINE_MS,
    isStreaming: false,
    historyClearGeneration: 0,
    chatInFlight: false,
    activeClientTurn: null,
    clientTurnGeneration: 0,
    syncStopResponseControl() {},
    window: {},
    sendBtn: { disabled: false },
    messagesEl: makeEl(),
    chatHistory: state.chatHistory,
    searchContextEntries: [],
    document: { createElement: () => searchDiv },
    recordActivity() {},
    hideTyping() {},
    appendMessage() {},
    chatFailureMessage() { return 'GENERIC FAILURE BUBBLE'; },
    renderSearchResults() { return '<ol>results</ol>'; },
    fetch(url, options) {
      const body = {
        json: () => Promise.resolve({
          results: [{ title: 't', url: 'https://e.test', content: 'c' }],
        }),
      };
      if (o.mode === 'reject') return Promise.reject(new Error('network'));
      if (o.mode === 'ok') return Promise.resolve(body);
      // 'hang' and 'slow' both return a promise that only settles when
      // something else makes it settle -- the abort, or the test.
      return new Promise((resolve, reject) => {
        releaseSlow = () => resolve(body);
        const signal = options && options.signal;
        if (!signal) return; // unbounded: the pre-fix shape, never settles
        signal._listeners.push((reason) => {
          state.aborted++;
          // What a real fetch does on abort: reject with the reason if the
          // engine carried it, otherwise a generic AbortError.
          if (o.legacyAbort || !reason) {
            const generic = new Error('The operation was aborted.');
            generic.name = 'AbortError';
            reject(generic);
          } else {
            reject(reason);
          }
        });
      });
    },
    // A chat turn that COMPLETES. The real doChatInner ends the turn from its
    // stream handler; the fake ends it synchronously so this suite can assert
    // that the composer is usable again afterwards. Without this, dispatching
    // and then leaving the turn open would look identical to a wedge, since
    // isStreaming is set before the search either way.
    doChatInner() {
      state.dispatches++;
      vm.runInContext('endChatTurn()', sandbox);
    },
  };
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(
    SRC_CTX_CONSTS + '\n'
    + SRC_BEGINTURN + '\n' + SRC_ENDTURN + '\n' + SRC_DOCHAT + '\n' + SRC_TIMEOUT_ERR + '\n'
    + SRC_DEADLINE + '\n' + SRC_FAIL_SURFACE + '\n'
    + SRC_COMPACT_REF + '\n' + SRC_REMEMBER + '\n' + SRC_SEARCH + '\n', sandbox);

  vm.runInContext('doSearchThenChat("q")', sandbox);

  const settle = () => new Promise((r) => setImmediate(r));

  return settle()
    .then(() => {
      if (o.mode === 'hang') clock.advance(SEARCH_DEADLINE_MS);
      if (o.mode === 'slow') {
        // A slow-but-healthy SearXNG, expressed as an ABSOLUTE duration.
        //
        // This previously advanced by SEARCH_DEADLINE_MS - 1, which made the
        // arm scale-invariant: tighten the shipped constant to 1ms and the
        // clock advanced by 0, the timer never fired, and the arm stayed
        // green -- the exact positive control it claims to be, passing
        // against the exact defect it exists to catch. Measured: with the
        // relative form, the 1ms mutant was killed ONLY by the
        // SEARCH_DEADLINE_MS >= 3000 floor below, and that floor is a
        // statement about a literal, not about behaviour.
        //
        // Absolute, so the response time does not move when the deadline
        // does. Any deadline at or under SLOW_RESPONSE_MS now fires first,
        // aborts the search, and this arm goes red.
        clock.advance(SLOW_RESPONSE_MS);
        if (releaseSlow) releaseSlow();
      }
    })
    .then(settle).then(settle).then(settle).then(settle)
    .then(() => ({
      dispatches: state.dispatches,
      surfaced: searchDiv.textContent,
      aborted: state.aborted,
      timersCleared: clock.cleared(),
      timersPending: clock.pending(),
      isStreaming: vm.runInContext('isStreaming', sandbox),
      chatInFlight: vm.runInContext('chatInFlight', sandbox),
      sendDisabled: vm.runInContext('sendBtn.disabled', sandbox),
      historyLen: state.chatHistory.length,
    }));
}

const TIMED_OUT = 'timed out';
const FAILED = 'Search failed';

// ---------------------------------------------------------------------------
(async function main() {

  // ---- 1. the hang, bounded ----------------------------------------------
  {
    const r = await run({ mode: 'hang' });

    eq(r.dispatches, 1,
      'A HUNG SEARCH STILL ASKS THE QUESTION, exactly once',
      'THIS IS THE BUG. With no deadline the promise never settled, so no\n      '
      + 'handler ran and doChat() was never called -- the user\'s question was\n      '
      + 'lost outright. A search timeout must DEGRADE the answer, not lose it');

    ok(r.isStreaming === false && r.chatInFlight === false && r.sendDisabled === false,
      'a hung search releases the composer instead of wedging it',
      'isStreaming and sendBtn.disabled are set BEFORE the search starts and\n      '
      + 'are only cleared by endChatTurn(), which is reached through doChat().\n      '
      + 'With no deadline the hang never reached doChat(), so the turn never\n      '
      + 'ended and the composer stayed disabled for the life of the page');

    eq(r.historyLen, 0,
      'a timed-out search contributes NO context to the model',
      'half a result set is worse than none: the injected block instructs the\n      '
      + 'model to answer FROM these results');

    ok(r.aborted === 1, 'the in-flight request is actually aborted',
      'without the abort the socket stays open and the deadline only hides\n      '
      + 'the hang from the user instead of ending it');
  }

  // ---- 2. a timeout is not a failure -------------------------------------
  {
    const r = await run({ mode: 'hang' });
    ok(r.surfaced.indexOf(TIMED_OUT) !== -1,
      'a hung search is surfaced as a TIMEOUT',
      'the user has to be told the answer has no web context behind it');
    ok(r.surfaced.indexOf(FAILED) === -1,
      'a TIMEOUT is not reported as a search FAILURE',
      '"Search failed" means SearXNG is unreachable and sends the owner to\n      '
      + 'debug a dead backend. A slow backend is a different investigation');
  }

  {
    const r = await run({ mode: 'reject' });
    eq(r.dispatches, 1, 'a genuinely failed search still dispatches exactly once');
    ok(r.surfaced.indexOf(FAILED) !== -1,
      'a REJECTED search is still reported as a failure, not a timeout',
      'the distinction has to cut both ways or it is just a renamed string');
    ok(r.surfaced.indexOf(TIMED_OUT) === -1,
      'a transport failure is never relabelled a timeout',
      'inventing a timeout that did not happen is the mirror-image lie');
  }

  // ---- 3. THE TRAP: the deadline must still let a search through ---------
  {
    const r = await run({ mode: 'slow' });

    eq(r.dispatches, 1, 'a slow-but-in-time search dispatches exactly once');

    eq(r.historyLen, 1,
      'A SEARCH THAT ANSWERS IN TIME STILL REACHES THE MODEL',
      'THIS IS THE ARM THAT STOPS THE FIX BEING A DELETION. A deadline of\n      '
      + '1ms bounds every hang and passes every assertion above while cutting\n      '
      + 'off every healthy search -- and nothing looks broken, because the\n      '
      + 'turn still answers. Difference alone is satisfied by breaking it');

    ok(r.surfaced.indexOf(TIMED_OUT) === -1 && r.surfaced.indexOf(FAILED) === -1,
      'an in-time search shows results, not an excuse');

    eq(r.aborted, 0, 'an in-time search is never aborted');
  }

  // ---- 4. the timer does not outlive the request --------------------------
  {
    const r = await run({ mode: 'ok' });
    eq(r.dispatches, 1, 'the happy path is unchanged');
    eq(r.timersPending, 0,
      'the deadline timer is cleared once the request settles',
      'a timer left armed past a settled request keeps the closure alive and\n      '
      + 'fires an abort at a controller whose work is already done');
    ok(r.timersCleared >= 1, 'clearTimeout is actually called, on the success path');
  }

  {
    const r = await run({ mode: 'reject' });
    eq(r.timersPending, 0,
      'the deadline timer is cleared on the REJECTION path too',
      'clearing on only one arm is the standard way this leaks');
  }

  // ---- 5. the older-engine arm -------------------------------------------
  //
  // The one-argument form of abort() is newer than AbortController itself. On
  // an engine that ignores the reason, the rejection arrives as a generic
  // AbortError and the `timedOut` flag is the only thing that can identify it.
  {
    const r = await run({ mode: 'hang', legacyAbort: true });
    eq(r.dispatches, 1,
      'an engine that ignores abort(reason) still ends the turn');
    ok(r.surfaced.indexOf(TIMED_OUT) !== -1,
      'a generic AbortError from our OWN deadline is still reported as a timeout',
      'this is what the `timedOut` flag exists for: abort(reason) alone is\n      '
      + 'not available everywhere AbortController is');
  }

  // ---- 6. the shape, asserted lexically -----------------------------------
  //
  // The behavioural arms above run against a fake fetch. They would all still
  // pass if the SHIPPED call site quietly went back to a bare fetch() while
  // the helper sat unused beside it, so the wiring is asserted directly.
  {
    // The helper was renamed searchFetchWithDeadline -> searchJsonWithDeadline
    // when its deadline was widened to cover the BODY READ as well as the
    // fetch settling; the old name described a guard that stopped at
    // time-to-first-byte. tests/frost-search-body-deadline.js owns that
    // property behaviourally. This assertion only pins that the call site goes
    // through whichever bounded helper exists rather than around it.
    ok(/searchJsonWithDeadline\('\/api\/ai\/search'/.test(SRC_SEARCH),
      'the search call site goes through the deadline helper',
      'a helper that exists but is not called is the most comfortable way for\n      '
      + 'this fix to revert: every behavioural test above still passes');

    ok(!/[^.\w]fetch\('\/api\/ai\/search'/.test(SRC_SEARCH),
      'no bare fetch() to /api/ai/search survives',
      'a second, unbounded call path reintroduces the hang while the guarded\n      '
      + 'one keeps the suite green');

    ok(/SEARCH_DEADLINE_MS/.test(SRC_SEARCH),
      'the call site passes the named constant, not a literal');

    // Caught by CI, not by this suite: the failure surface was written through
    // innerHTML. tests/frost-markdown-escaping.js pins the property that no
    // unreviewed innerHTML sink exists between appendMessage and frostVoice,
    // and this was a new one. The strings searchFailureSurface returns are
    // plain text, so nothing was injectable TODAY -- but the sink is what
    // decides that, not the current contents. The moment anyone interpolates
    // err.message, a server-controlled string reaches the DOM as markup.
    // textContent cannot, whatever the string turns into later.
    ok(/searchDiv\.textContent = searchFailureSurface\(err\)/.test(SRC_SEARCH),
      'the failure surface is written as TEXT, not as markup',
      'innerHTML here is an injection waiting for someone to add the error\n      '
      + 'text to the message. The adjacent "Searching the web" line already\n      '
      + 'uses textContent; there was never a reason for this one to differ');

    // NOT "no innerHTML at all". This mirrors the allowlist in
    // tests/frost-markdown-escaping.js exactly -- a static literal, or the
    // reviewed escaping renderer -- rather than inventing a stricter rule that
    // happens to be red against correct code. The first two versions of this
    // assertion did precisely that: banned the lot, then banned everything but
    // the renderer, and each went red on a line that was never a defect.
    // A guard whose wording is broader than the property it defends is a guard
    // that will be edited until it stops complaining.
    const sinks = (SRC_SEARCH.match(/searchDiv\.innerHTML\s*=\s*[^;]+/g) || [])
      .filter((s) => !/=\s*renderSearchResults\(/.test(s))
      .filter((s) => !/=\s*['"`]/.test(s));
    ok(sinks.length === 0,
      'the only innerHTML sinks on the search path are reviewed ones',
      'every innerHTML on this path must be a static literal or go through\n      '
      + 'renderSearchResults. Found: ' + sinks.join(' | '));

    ok(SEARCH_DEADLINE_MS > SLOW_RESPONSE_MS,
      'the deadline is long enough to be a deadline and not a cap',
      'measured at ' + SEARCH_DEADLINE_MS + 'ms, against a simulated slow\n      '
      + 'search of ' + SLOW_RESPONSE_MS + 'ms. Below that this stops bounding\n      '
      + 'a hang and starts cutting off working searches -- and the slow arm\n      '
      + 'above will have gone red too, which is the assertion that matters');

    ok(/timedOut/.test(SRC_DEADLINE) && /abort\(/.test(SRC_DEADLINE),
      'the helper keeps BOTH mechanisms: the flag and abort(reason)',
      'they fail in opposite directions -- abort(reason) is precise but not\n      '
      + 'universally supported; the flag is true on every engine that runs it');

    ok(/typeof AbortController === 'undefined'/.test(SRC_DEADLINE),
      'the helper still works where AbortController does not exist',
      'an engine without it must get an unbounded fetch, not a TypeError that\n      '
      + 'loses the turn entirely');

    const clears = (SRC_DEADLINE.match(/clearTimeout\(timer\)/g) || []).length;
    ok(clears >= 2,
      'clearTimeout appears on both settle paths of the helper',
      'found ' + clears + '. One is a leak on whichever arm was forgotten');
  }

  console.log('\n' + checks + ' checks, ' + failed + ' failed');
  if (failed) {
    console.log('frost-search-deadline: FAILED');
    process.exit(1);
  }
  console.log('frost-search-deadline: all checks passed');
})().catch((e) => {
  console.error('\nSUITE CRASHED — that is a failure, not a pass');
  console.error(e);
  process.exit(1);
});
