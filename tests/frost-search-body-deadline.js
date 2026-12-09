#!/usr/bin/env node
'use strict';

// A deadline that stops at the response HEADERS does not bound the request.
//
// THE DEFECT
//
// PR #212 added SEARCH_DEADLINE_MS and searchFetchWithDeadline() to
// public/js/app.js, and tests/frost-search-deadline.js proves that guard
// works. But the guard was armed around `fetch()` SETTLING and disarmed the
// moment it did:
//
//     return fetch(url, withSignal).then(function(response) {
//       clearTimeout(timer);          <-- headers have arrived; deadline over
//       return response;
//     }, ...)
//
// and the caller then read the body with nothing bounding it at all:
//
//     .then(function(r) { return r.json(); })
//
// So a SearXNG that answered `200 OK` promptly and then trickled its body
// forever was entirely OUTSIDE the deadline. The timer had already been
// cleared, nothing aborted, `response.json()` never settled, and the promise
// chain reached none of its handlers -- the same wedge PR #212 was written to
// remove, reached through the half of the request it did not cover.
//
// That shape is not a contrived one. Headers are cheap and results are not:
// an overloaded search aggregator is MORE likely to be slow after the status
// line than before it. The deadline was real; its name was wider than its
// reach.
//
// This was self-reported by the session that implemented PR #212, unprompted
// and unfixed, and confirmed by reading the shipped source before this suite
// was written.
//
// WHY THIS SUITE CANNOT BE FOLDED INTO frost-search-deadline.js
//
// That suite's fakes settle the whole response at once: `fetch` resolves with
// an object whose `json()` is already resolved. Against such a fake, a guard
// covering only the fetch and a guard covering fetch-plus-body are
// INDISTINGUISHABLE -- both look bounded. Proving this defect requires a fake
// that can be fast in its headers and slow in its body independently, which is
// what `bodyMode` below exists for. A suite whose fake cannot separate the two
// phases would pass against the unfixed code, which is the failure mode this
// whole file is a reaction to.
//
// HOW IT IS TESTED
//
// The SHIPPED functions are lifted out of public/js/app.js and run in a vm
// sandbox. The deadline helper is lifted by EITHER of its names, so this suite
// RUNS against the pre-fix source and fails on the OUTCOME -- a lift that
// failed on a missing symbol would have tested exactly one thing, and it would
// not be the thing in the title.
//
// Time is faked. A suite that really waited out a 10s deadline is the first
// thing someone disables under CI pressure, and the fake can be SLOW on
// demand -- a fake that always resolves immediately proves no deadline at all.
//
// Run: node tests/frost-search-body-deadline.js

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const APP_JS_PATH = process.env.SEARCH_BODY_DEADLINE_SRC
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

console.log('frost-search-body-deadline');

// ---------------------------------------------------------------------------
// Lifting, deliberately name-tolerant
// ---------------------------------------------------------------------------

function liftSig(signature) {
  const re = new RegExp(
    '^      function ' + signature.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') +
    ' \\{[^]*?^      \\}$', 'm');
  const m = re.exec(APP_JS);
  return m ? m[0] : null;
}

function lift(name, signature) {
  const src = liftSig(signature);
  ok(src !== null, 'lifted ' + name + '() out of the shipped app.js',
    'the anchor no longer matches -- this suite would otherwise test a fiction');
  return src || 'function ' + name + '() { throw new Error("not lifted"); }';
}

// Present only after the fix; absent before it. Returning '' rather than a
// throwing stub is what lets the PRE-FIX source run to completion and fail on
// the outcome instead of on a missing symbol.
function liftOptional(signature) {
  return liftSig(signature) || '';
}

// The deadline helper has had two names. searchFetchWithDeadline described a
// guard that ended at time-to-first-byte; searchJsonWithDeadline describes one
// that covers the body too. BOTH are accepted here ON PURPOSE, so that this
// suite executes against the pre-fix source and reports the behavioural
// difference. Renaming is not the fix and must not be mistaken for it.
const DEADLINE_NAMES = [
  ['searchJsonWithDeadline', 'searchJsonWithDeadline(url, options, timeoutMs)'],
  ['searchFetchWithDeadline', 'searchFetchWithDeadline(url, options, timeoutMs)'],
];
let SRC_DEADLINE = null;
let DEADLINE_NAME = null;
for (const [name, sig] of DEADLINE_NAMES) {
  const src = liftSig(sig);
  if (src) { SRC_DEADLINE = src; DEADLINE_NAME = name; break; }
}
ok(SRC_DEADLINE !== null,
  'lifted the search deadline helper out of the shipped app.js (as ' + DEADLINE_NAME + ')',
  'neither searchJsonWithDeadline nor searchFetchWithDeadline was found');
if (!SRC_DEADLINE) SRC_DEADLINE = 'function noHelper() { throw new Error("not lifted"); }';

const SRC_SEARCH = lift('doSearchThenChat', 'doSearchThenChat(query)');
const SRC_DOCHAT = lift('doChat', 'doChat(signal, voiceOptions)');
const SRC_ENDTURN = lift('endChatTurn', 'endChatTurn(turn, keepMonitor)');
const SRC_BEGINTURN = lift('beginClientTurn', 'beginClientTurn(cancel, signal, voiceInput)');
const SRC_TIMEOUT_ERR = lift('searchTimeoutError', 'searchTimeoutError(url, timeoutMs)');
const SRC_FAIL_SURFACE = lift('searchFailureSurface', 'searchFailureSurface(err)');
const SRC_COMPACT_REF = liftOptional('compactSearchReference(query, results)');
const SRC_REMEMBER = liftOptional('rememberSearchContext(query, results, fullContent)');
const SRC_CTX_CONSTS = (APP_JS.match(/^      var SEARCH_(?:CONTEXT|REF)_[A-Z_]+ = \d+;$/gm) || []).join('\n');

const DEADLINE_DECL = /var SEARCH_DEADLINE_MS = (\d+);/.exec(APP_JS);
ok(DEADLINE_DECL !== null, 'SEARCH_DEADLINE_MS is declared in app.js');
const SEARCH_DEADLINE_MS = DEADLINE_DECL ? Number(DEADLINE_DECL[1]) : 0;

// A body that arrives slowly but IN TIME, in fake milliseconds. Absolute, not
// derived from SEARCH_DEADLINE_MS: a control that scales with the constant it
// is controlling cannot notice that constant moving, and would stay green
// against a deadline tightened to 1ms.
const SLOW_BODY_MS = 2500;

// ---------------------------------------------------------------------------
// Fakes
// ---------------------------------------------------------------------------

function makeClock() {
  const timers = new Map();
  let nextId = 1;
  return {
    pending: () => timers.size,
    setTimeout(fn, ms) { const id = nextId++; timers.set(id, { fn, ms }); return id; },
    clearTimeout(id) { timers.delete(id); },
    advance(ms) {
      for (const [id, t] of Array.from(timers)) {
        if (t.ms <= ms) { timers.delete(id); t.fn(); }
      }
    },
  };
}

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

// bodyMode: 'trickle' -> headers immediately, body never settles on its own
//           'slow'    -> headers immediately, body released by the test
//           'fast'    -> headers and body both immediate
function run(opts) {
  const o = opts || {};
  const clock = makeClock();
  const state = { dispatches: 0, chatHistory: [], aborted: 0, bodyReads: 0 };
  const searchDiv = makeEl();
  let releaseBody = null;

  const sandbox = {
    console: { log() {}, error() {} },
    performance: { now: () => 0 },
    JSON, Promise, Error, String, Array, Boolean, Number,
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

    // THE POINT OF THIS SUITE. The two phases of the request settle
    // INDEPENDENTLY. The response object -- status line and headers -- is
    // handed back immediately on every mode; only `json()` is slow.
    fetch(url, options) {
      const signal = options && options.signal;
      const payload = { results: [{ title: 't', url: 'https://e.test', content: 'c' }] };
      const response = {
        ok: true,
        status: 200,
        json: () => {
          state.bodyReads++;
          if (o.bodyMode === 'fast') return Promise.resolve(payload);
          return new Promise((resolve, reject) => {
            releaseBody = () => resolve(payload);
            if (!signal) return; // no signal reaches the body: unbounded
            // Spec behaviour: aborting the signal ERRORS the response body
            // stream, so an in-progress read rejects. This is what makes the
            // abort end a trickling body rather than merely detach from it.
            signal._listeners.push((reason) => {
              state.aborted++;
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
      };
      return Promise.resolve(response);
    },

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

  return settle().then(settle)
    .then(() => {
      if (o.bodyMode === 'trickle') clock.advance(SEARCH_DEADLINE_MS);
      if (o.bodyMode === 'slow') {
        clock.advance(SLOW_BODY_MS);
        if (releaseBody) releaseBody();
      }
    })
    .then(settle).then(settle).then(settle).then(settle).then(settle)
    .then(() => ({
      dispatches: state.dispatches,
      surfaced: searchDiv.textContent,
      aborted: state.aborted,
      bodyReads: state.bodyReads,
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

  // ---- 1. THE DEFECT: headers fast, body never -----------------------------
  {
    const r = await run({ bodyMode: 'trickle' });

    eq(r.bodyReads, 1,
      'the body read is actually reached (the fake is exercising the right phase)',
      'if this is 0 the arms below prove nothing about the BODY -- they would '
      + 'be re-testing the headers deadline that already has a suite');

    eq(r.dispatches, 1,
      'A TRICKLING BODY STILL ASKS THE QUESTION, exactly once',
      'THIS IS THE BUG. The headers arrived inside the deadline, so the timer\n      '
      + 'was cleared and the guard was over. response.json() then hung with\n      '
      + 'nothing bounding it, no handler ran, and doChat() was never called --\n      '
      + 'the user lost their question to a request that had already been\n      '
      + 'reported as successful at the transport layer');

    ok(r.isStreaming === false && r.chatInFlight === false && r.sendDisabled === false,
      'a trickling body releases the composer instead of wedging it',
      'isStreaming and sendBtn.disabled are set before the search starts and\n      '
      + 'are cleared only through doChat() -> endChatTurn(). A body that never\n      '
      + 'settles never reaches either, so the composer stays disabled for the\n      '
      + 'life of the page with no path back except a reload');

    eq(r.aborted, 1,
      'the deadline ABORTS the in-flight body read',
      'without the abort the socket stays open and the deadline only hides the\n      '
      + 'hang from the user instead of ending it -- the browser keeps reading a\n      '
      + 'body nobody is waiting for');

    eq(r.historyLen, 0,
      'a body that timed out contributes NO context to the model',
      'a partially-read result set is worse than none: the injected block\n      '
      + 'instructs the model to answer FROM these results');
  }

  // ---- 2. a slow body is a timeout, not a failure --------------------------
  {
    const r = await run({ bodyMode: 'trickle' });
    ok(r.surfaced.indexOf(TIMED_OUT) !== -1,
      'a body that outran the deadline is surfaced as a TIMEOUT',
      'the distinction survives the phase it happened in: slow headers and a\n      '
      + 'slow body are both "reachable but slow", and neither is "unreachable"');
    ok(r.surfaced.indexOf(FAILED) === -1,
      'a slow body is not reported as a search FAILURE',
      '"Search failed" sends the owner to debug an unreachable SearXNG. A\n      '
      + 'SearXNG that answered 200 OK is demonstrably reachable');
  }

  // ---- 3. the older-engine arm --------------------------------------------
  {
    const r = await run({ bodyMode: 'trickle', legacyAbort: true });
    eq(r.dispatches, 1,
      'an engine that ignores abort(reason) still ends the turn on a slow body');
    ok(r.surfaced.indexOf(TIMED_OUT) !== -1,
      'a generic AbortError raised from OUR deadline during the body read is still a timeout',
      'the one-argument form of abort() is newer than AbortController itself;\n      '
      + 'the timedOut flag is the only thing that can identify the expiry');
  }

  // ---- 4. THE TRAP: a slow body that arrives in time must still be used ----
  //
  // Without this arm, bounding the body at 1ms passes every assertion above
  // while discarding every search whose results take any time to transfer --
  // and nothing looks broken, because the turn still answers.
  {
    const r = await run({ bodyMode: 'slow' });

    eq(r.dispatches, 1, 'a slow-but-in-time body dispatches exactly once');

    eq(r.historyLen, 1,
      'A BODY THAT ARRIVES IN TIME STILL REACHES THE MODEL',
      'THIS IS THE ARM THAT STOPS THE FIX BEING A DELETION. Bounding the body\n      '
      + 'read at 1ms bounds every trickle and passes every assertion above\n      '
      + 'while cutting off every healthy search');

    eq(r.aborted, 0, 'an in-time body is never aborted');

    ok(r.surfaced.indexOf(TIMED_OUT) === -1 && r.surfaced.indexOf(FAILED) === -1,
      'an in-time search shows results, not an excuse');
  }

  // ---- 5. the happy path and the timer -------------------------------------
  {
    const r = await run({ bodyMode: 'fast' });
    eq(r.dispatches, 1, 'the happy path is unchanged');
    eq(r.historyLen, 1, 'the happy path still injects the results');
    eq(r.timersPending, 0,
      'the deadline timer is cleared once the BODY has been read',
      'clearing it earlier is the defect; never clearing it leaks a closure\n      '
      + 'and fires an abort at a request that already completed');
  }

  // ---- 6. the shape, asserted lexically ------------------------------------
  //
  // The behavioural arms run against a fake. They would all still pass if the
  // helper were correct and the CALL SITE read the body outside it, so the
  // structural property is pinned directly.
  {
    const firstClear = SRC_DEADLINE.indexOf('clearTimeout(timer)');
    const bodyRead = SRC_DEADLINE.indexOf('.json()');

    ok(bodyRead !== -1,
      'the deadline helper is the thing that reads the body',
      'if the helper hands back a Response, the body is read by the caller --\n      '
      + 'outside the timer, which is exactly the defect this suite exists for');

    ok(firstClear === -1 || bodyRead === -1 || bodyRead < firstClear,
      'the timer is NOT cleared before the body has been read',
      'THE DEFECT, stated structurally: a clearTimeout reached on the arrival\n      '
      + 'of the HEADERS ends the deadline while the request is still running.\n      '
      + 'Found clearTimeout at ' + firstClear + ' and the body read at ' + bodyRead);

    ok(!/\.then\(function\(r\) \{ return r\.json\(\); \}\)/.test(SRC_SEARCH),
      'the call site does not read the body outside the deadline',
      'this exact line is the pre-fix shape: the guarded fetch resolves, the\n      '
      + 'timer is gone, and THEN the body is read with nothing watching it');

    ok(/searchJsonWithDeadline\('\/api\/ai\/search'/.test(SRC_SEARCH),
      'the call site goes through the body-covering helper by name',
      'a helper that covers the body but is not the one being called is the\n      '
      + 'most comfortable way for this fix to revert while staying green');

    ok(!/[^.\w]fetch\('\/api\/ai\/search'/.test(SRC_SEARCH),
      'no bare fetch() to /api/ai/search survives');
  }

  console.log('\n' + checks + ' checks, ' + failed + ' failed');
  if (failed) {
    console.log('frost-search-body-deadline: FAILED');
    process.exit(1);
  }
  console.log('frost-search-body-deadline: all checks passed');
})().catch((e) => {
  console.error('\nSUITE CRASHED \u2014 that is a failure, not a pass');
  console.error(e);
  process.exit(1);
});
