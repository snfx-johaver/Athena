#!/usr/bin/env node
'use strict';

// The server's SearXNG call had no deadline of any kind.
//
// THE DEFECT
//
// /api/ai/search in server.js issued:
//
//     const resp = await fetch(url);
//     if (!resp.ok) return res.status(502).json({ error: 'SearXNG unreachable' });
//     const data = await resp.json();
//
// No AbortController, no timeout, no deadline. A client-side deadline was
// added to public/js/app.js and it is real -- it gives the USER their turn
// back. It does nothing whatsoever for the server: the browser walks away and
// the Node process is still holding the socket, the upstream connection and an
// open Express response, with nobody left waiting for the answer. A client
// deadline in front of an unbounded server call does not bound the hang. It
// relocates the evidence of it to the side nobody is looking at.
//
// TWO PHASES, TWO FAILURES, ONE DEADLINE
//
// A guard that covers `fetch()` settling and stops there still leaves the body
// read unbounded, and a search aggregator under load is MORE likely to be slow
// after the status line than before it: headers are cheap, results are not.
// So there are two arms below that look similar and are not -- 'hang' never
// sends headers, 'trickle' sends them immediately and then stalls. A fake that
// settled the whole response at once could not tell those apart, and would
// pass against a guard that only covered the first one.
//
// HOW IT IS TESTED
//
// The SHIPPED /api/ai/search handler is lifted out of server.js by regex and
// run in a vm sandbox against a fake upstream. It is lifted rather than
// re-implemented, and the bounded helper module is supplied to the sandbox
// rather than imported by the suite, so this file RUNS against the pre-fix
// handler -- which owns its own inline fetch -- and fails on the OUTCOME. A
// suite that required lib/searxngSearch.js at the top would have died on a
// missing module against main and proved exactly one thing, and it would not
// be the thing in the title.
//
// Time is faked and the fake upstream can be SLOW ON DEMAND. A suite that
// really waited out an 8s deadline is the first thing someone disables under
// CI pressure; a fake that always answers instantly proves no deadline exists.
//
// Run: node tests/searxng-request-deadline.js

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const SERVER_JS_PATH = process.env.SEARXNG_DEADLINE_SERVER_SRC
  || path.join(__dirname, '..', 'server.js');
const SERVER_JS = fs.readFileSync(SERVER_JS_PATH, 'utf8');

const LIB_PATH = process.env.SEARXNG_DEADLINE_LIB_SRC
  || path.join(__dirname, '..', 'lib', 'searxngSearch.js');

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

console.log('searxng-request-deadline');

// ---------------------------------------------------------------------------
// Lift the shipped handler
// ---------------------------------------------------------------------------
const HANDLER_RE = /^app\.post\('\/api\/ai\/search'[^]*?^\}\);$/m;
const HANDLER_M = HANDLER_RE.exec(SERVER_JS);
ok(HANDLER_M !== null, 'lifted the /api/ai/search handler out of the shipped server.js',
  'the anchor no longer matches -- this suite would otherwise test a fiction');
const SRC_HANDLER = HANDLER_M ? HANDLER_M[0] : 'app.post = function(){};';

// The bounded helper, if the codebase has one yet. Supplied TO the sandbox, so
// its absence makes the pre-fix handler run its own inline fetch rather than
// making this file crash on require().
let searchSearxng = null;
let LIB_SRC = '';
try {
  LIB_SRC = fs.readFileSync(LIB_PATH, 'utf8');
  searchSearxng = require(LIB_PATH).searchSearxng;
} catch (e) {
  searchSearxng = null;
}

// The deadline the sandbox runs the helper under. A FIXED fake number, not the
// shipped constant: the arms below are about whether a deadline exists and
// what it covers, and deriving the simulated timings from the shipped value
// would make every arm scale-invariant -- green against a deadline of 1ms,
// which bounds everything and searches nothing.
const FAKE_TIMEOUT_MS = 8000;
const SLOW_BUT_IN_TIME_MS = 2500;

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

function bigPayload() {
  const results = [];
  for (let i = 0; i < 9; i++) {
    results.push({
      title: 'Result ' + i,
      url: 'https://example.test/' + i,
      content: 'x'.repeat(900),
    });
  }
  return { results };
}

// mode: 'hang'    -> no headers, ever
//       'trickle' -> headers immediately, body never settles on its own
//       'slow'    -> headers immediately, body released by the test
//       'ok'      -> both immediate
//       'refused' -> rejects like a dead socket
//       'http500' -> headers arrive carrying a 5xx
function run(mode) {
  const clock = makeClock();
  const state = { aborted: 0, bodyReads: 0, fetchCalls: 0, signalled: 0 };
  let releaseBody = null;

  function fakeFetch(url, options) {
    state.fetchCalls++;
    const signal = options && options.signal;
    if (signal) state.signalled++;
    if (mode === 'refused') {
      const err = new Error('connect ECONNREFUSED');
      return Promise.reject(err);
    }

    function stalled(onAbort) {
      return new Promise((resolve, reject) => {
        releaseBody = () => resolve(onAbort.payload);
        if (!signal) return; // nothing bounds this: the pre-fix shape
        signal.addEventListener('abort', () => {
          state.aborted++;
          const reason = signal.reason;
          if (reason && reason.name) return reject(reason);
          const generic = new Error('The operation was aborted.');
          generic.name = 'AbortError';
          reject(generic);
        });
      });
    }

    if (mode === 'hang') return stalled({ payload: null });

    const response = {
      ok: mode !== 'http500',
      status: mode === 'http500' ? 503 : 200,
      json: () => {
        state.bodyReads++;
        if (mode === 'ok') return Promise.resolve(bigPayload());
        return stalled({ payload: bigPayload() });
      },
    };
    return Promise.resolve(response);
  }

  const res = {
    _status: 200, _body: null, _sent: false,
    status(n) { this._status = n; return this; },
    json(o) { this._body = o; this._sent = true; return this; },
  };

  const sandbox = {
    console: { log() {}, error() {} },
    JSON, Promise, Error, String, Array, Boolean, Number, Object,
    setTimeout: clock.setTimeout,
    clearTimeout: clock.clearTimeout,
    AbortController,
    encodeURIComponent,
    fetch: fakeFetch,
    getSearxngBase: () => 'http://searx.test',
    aiLimiter: null,
    requireAuth: null,
    // The helper under the fake clock and the fake upstream. If the codebase
    // has no helper yet this is undefined and the pre-fix handler simply never
    // calls it -- which is the point.
    searchSearxng: searchSearxng
      ? (opts) => searchSearxng(Object.assign({}, opts, {
          fetchImpl: fakeFetch,
          setTimeoutImpl: clock.setTimeout,
          clearTimeoutImpl: clock.clearTimeout,
          timeoutMs: FAKE_TIMEOUT_MS,
        }))
      : undefined,
    app: {
      post(route, ...rest) { sandbox.__handler = rest[rest.length - 1]; },
    },
  };
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(SRC_HANDLER, sandbox);

  const handler = sandbox.__handler;
  ok(typeof handler === 'function', 'the lifted handler is callable');

  const req = { body: { query: 'a real query' } };
  const done = Promise.resolve(handler(req, res)).catch((e) => { state.threw = e; });

  const settle = () => new Promise((r) => setImmediate(r));

  return settle().then(settle)
    .then(() => {
      if (mode === 'hang' || mode === 'trickle') clock.advance(FAKE_TIMEOUT_MS);
      if (mode === 'slow') {
        clock.advance(SLOW_BUT_IN_TIME_MS);
        if (releaseBody) releaseBody();
      }
    })
    .then(settle).then(settle).then(settle).then(settle).then(settle)
    .then(() => ({
      sent: res._sent,
      status: res._status,
      body: res._body,
      aborted: state.aborted,
      bodyReads: state.bodyReads,
      fetchCalls: state.fetchCalls,
      signalled: state.signalled,
      timersPending: clock.pending(),
      threw: state.threw,
      done,
    }));
}

// ---------------------------------------------------------------------------
(async function main() {

  // ---- 1. THE DEFECT: an upstream that never sends headers -----------------
  {
    const r = await run('hang');

    eq(r.sent, true,
      'A HUNG SEARXNG STILL GETS AN ANSWER OUT OF THE HANDLER',
      'THIS IS THE BUG. `await fetch(url)` with no signal never settles, so\n      '
      + 'the handler never reaches res.*, the Express response stays open, and\n      '
      + 'the socket plus the upstream connection are held for as long as\n      '
      + 'SearXNG feels like holding them -- with nobody waiting for the result');

    eq(r.status, 504,
      'a deadline expiry is reported as a GATEWAY TIMEOUT, not as unreachable',
      'A TIMEOUT IS NOT EVIDENCE OF FAILURE. A REFUSED CONNECTION IS. 502\n      '
      + '"Cannot reach SearXNG" sends the owner to debug a dead backend; a slow\n      '
      + 'one is a different investigation with a different fix');

    eq(r.signalled, 1,
      'the upstream request carries an abort signal',
      'without a signal the deadline can only stop WAITING for the request --\n      '
      + 'it cannot end it, and the connection leaks for the hang\'s full length');

    eq(r.aborted, 1,
      'the in-flight upstream request is actually aborted');
  }

  // ---- 2. THE NARROWER DEFECT: headers fast, body trickling ---------------
  {
    const r = await run('trickle');

    eq(r.bodyReads, 1,
      'the body read is actually reached (this arm exercises the right phase)',
      'if this is 0 the arm below is re-testing the headers and proves nothing\n      '
      + 'about the body');

    eq(r.sent, true,
      'A TRICKLING BODY STILL GETS AN ANSWER OUT OF THE HANDLER',
      'a guard that covers fetch() settling and stops there leaves this case\n      '
      + 'completely unbounded -- and it is the LIKELIER one, because an\n      '
      + 'overloaded aggregator answers 200 quickly and produces results slowly');

    eq(r.status, 504,
      'a body that outran the deadline is a timeout, not an unreachable backend');

    eq(r.aborted, 1,
      'the deadline aborts the in-flight BODY read',
      'aborting only errors an unstarted request unless the signal reaches the\n      '
      + 'body stream; without it the process keeps reading a body nobody wants');
  }

  // ---- 3. THE TRAP: the deadline must still let a search through ----------
  //
  // Without this arm a timeout of 1ms satisfies every assertion above while
  // making /api/ai/search incapable of ever returning a result -- and nothing
  // looks broken, because the endpoint still answers promptly.
  {
    const r = await run('slow');

    eq(r.sent, true, 'a slow-but-in-time search answers');
    eq(r.status, 200,
      'A SEARCH THAT ANSWERS IN TIME IS NOT CUT OFF',
      'THIS IS THE ARM THAT STOPS THE FIX BEING A DELETION');
    eq(r.aborted, 0, 'an in-time search is never aborted');
    ok(r.body && Array.isArray(r.body.results) && r.body.results.length > 0,
      'an in-time search returns results');
  }

  // ---- 4. the caps the client's context arithmetic depends on -------------
  {
    const r = await run('ok');
    eq(r.status, 200, 'a healthy search answers 200');
    ok(r.body && r.body.results.length === 5,
      'at most 5 results are forwarded',
      'the client injects every forwarded result into chatHistory; an\n      '
      + 'unbounded result count is an unbounded context cost. Got '
      + (r.body && r.body.results ? r.body.results.length : 'none'));
    ok(r.body && r.body.results.every((x) => x.content.length <= 300),
      'each result\'s content is capped at 300 chars',
      'the per-search token ceiling is a product of these two caps; without\n      '
      + 'them the ceiling does not exist');
    eq(r.timersPending, 0,
      'the deadline timer is cleared once the request completes',
      'a timer left armed keeps the closure alive and fires an abort at a\n      '
      + 'request that already finished');
  }

  // ---- 5. a refused connection is still a refused connection --------------
  {
    const r = await run('refused');
    eq(r.sent, true, 'a refused connection answers');
    eq(r.status, 502,
      'an unreachable SearXNG is reported as unreachable, not as a timeout',
      'the distinction has to cut both ways or it is just a renamed string --\n      '
      + 'inventing a timeout that never happened hides a genuinely dead backend');
    eq(r.timersPending, 0, 'the timer is cleared on the failure path too');
  }

  // ---- 6. an upstream error status ----------------------------------------
  {
    const r = await run('http500');
    eq(r.sent, true, 'an upstream 5xx answers');
    eq(r.status, 502, 'an upstream 5xx is reported as a bad gateway');
  }

  // ---- 7. the shape, asserted lexically ------------------------------------
  {
    ok(!/[^.\w]fetch\(url\)\s*;/.test(SRC_HANDLER)
      && !/await fetch\([^)]*\)\s*;/.test(SRC_HANDLER.replace(/signal/g, 'SIGNAL')),
      'the handler contains no bare, unbounded fetch()',
      'THE SHIPPED BUG, stated structurally. A second unguarded call path\n      '
      + 'reintroduces the hang while the guarded one keeps this suite green');

    ok(/searchSearxng\(/.test(SRC_HANDLER),
      'the handler goes through the bounded helper',
      'a helper that exists but is not called is the most comfortable way for\n      '
      + 'this fix to revert: every behavioural arm above still passes');

    ok(LIB_SRC !== '', 'lib/searxngSearch.js exists',
      'the behavioural arms above have already reported the outcome; this is\n      '
      + 'the structural statement of the same thing');

    if (LIB_SRC) {
      const firstClear = LIB_SRC.indexOf('clearTimer(timer)');
      const bodyRead = LIB_SRC.indexOf('resp.json()');
      ok(bodyRead !== -1 && (firstClear === -1 || bodyRead < firstClear),
        'the helper reads the body INSIDE the timer\'s lifetime',
        'clearing the timer when the headers land ends the deadline while the\n      '
        + 'request is still running. clearTimer at ' + firstClear
        + ', body read at ' + bodyRead);

      const TO = /const SEARXNG_TIMEOUT_MS = (\d+);/.exec(LIB_SRC);
      ok(TO !== null, 'the timeout is a named constant, not a literal at the call site');
      const shipped = TO ? Number(TO[1]) : 0;
      ok(shipped > SLOW_BUT_IN_TIME_MS,
        'the shipped timeout is long enough to be a deadline and not a cap',
        'measured at ' + shipped + 'ms against a simulated slow search of '
        + SLOW_BUT_IN_TIME_MS + 'ms.\n      Below that this stops bounding a hang and '
        + 'starts cutting off working searches');
      ok(/controller\.abort\(/.test(LIB_SRC),
        'the helper aborts rather than merely stopping waiting');
    }
  }

  console.log('\n' + checks + ' checks, ' + failed + ' failed');
  if (failed) {
    console.log('searxng-request-deadline: FAILED');
    process.exit(1);
  }
  console.log('searxng-request-deadline: all checks passed');
})().catch((e) => {
  console.error('\nSUITE CRASHED \u2014 that is a failure, not a pass');
  console.error(e);
  process.exit(1);
});
