'use strict';

// Regression tests for lib/gracefulShutdown.js.
//
// The defect being guarded: node runs as PID 1 in this container
// (Dockerfile ships `CMD ["node", "server.js"]`, exec form, no init), and
// Linux discards a signal sent to PID 1 while its disposition is still
// SIG_DFL. With no SIGTERM listener, every `docker compose up -d --build`
// burned the full 10s grace and ended in SIGKILL -> exit 137, which the
// container-death monitor reports as a crash because it only excludes 143.
//
// Measured on the deploy host with node as PID-namespace init under unshare:
//
//     no JS SIGTERM listener  ->  survived 8s, had to SIGKILL, rc=137
//     one JS SIGTERM listener ->  exited after 1s,             rc=143
//
// So the assertions that matter most here are the unglamorous ones: that a
// listener is actually registered, that the handler always reaches exit(),
// and that it does so within a deadline shorter than the grace period. A
// shutdown routine that hangs is indistinguishable from the bug.
//
// Everything is driven through injected timers and an injected exit, so no
// test forks a process, sends a real signal or waits on a real clock.
//
// Run: node tests/graceful-shutdown.js

const assert = require('assert');
const {
  SIGNAL_EXIT_CODES,
  DEFAULT_TIMEOUT_MS,
  DEFAULT_SERVER_CLOSE_MS,
  exitCodeForSignal,
  closeServer,
  createShutdownHandler,
  installShutdownHandlers,
} = require('../lib/gracefulShutdown');

let pass = 0, fail = 0;
function ok(cond, name, detail) {
  if (cond) { pass++; console.log(`  \u2713 ${name}`); }
  else { fail++; console.error(`  \u2717 ${name}${detail ? `\n      ${detail}` : ''}`); }
}

console.log('\ngraceful shutdown\n' + '\u2500'.repeat(52));

// A controllable clock. Nothing here sleeps; tests advance time by hand, so a
// "timeout" assertion tests the timeout logic rather than the test runner's
// patience.
function makeTimers() {
  let seq = 0;
  const pending = new Map();
  return {
    setTimeout(fn, ms) { const id = ++seq; pending.set(id, { fn, ms }); return id; },
    clearTimeout(id) { pending.delete(id); },
    // Fire every timer whose delay is <= ms, soonest first.
    advance(ms) {
      const due = [...pending.entries()]
        .filter(([, t]) => t.ms <= ms)
        .sort((a, b) => a[1].ms - b[1].ms);
      for (const [id, t] of due) { pending.delete(id); t.fn(); }
      return due.length;
    },
    get outstanding() { return pending.size; },
  };
}

function makeRecorder() {
  const exits = [];
  const lines = [];
  return {
    exits, lines,
    exit: (c) => exits.push(c),
    log: (...a) => lines.push(a.join(' ')),
    logError: (...a) => lines.push(a.join(' ')),
  };
}

// ---------------------------------------------------------------------------
// exitCodeForSignal -- 128 + signo, and 143 in particular
// ---------------------------------------------------------------------------
//
// 143 is not cosmetic. The Grafana rule excludes exit 143 as a deliberate
// stop; any other code is reported to Signal as a crash. Shutting down
// correctly but exiting 0 would swap a false alarm for a silent one.

ok(exitCodeForSignal('SIGTERM') === 143, 'SIGTERM exits 143 (the code the monitor excludes)',
  `got ${exitCodeForSignal('SIGTERM')}`);
ok(exitCodeForSignal('SIGINT') === 130, 'SIGINT exits 130', `got ${exitCodeForSignal('SIGINT')}`);
ok(exitCodeForSignal('SIGHUP') === 129, 'SIGHUP exits 129');
ok(exitCodeForSignal('SIGQUIT') === 131, 'SIGQUIT exits 131');
ok(exitCodeForSignal('NOT_A_SIGNAL') === 143, 'an unknown signal still exits 143, never 0',
  'exiting 0 would be read as a clean voluntary stop and hide a real fault');
ok(SIGNAL_EXIT_CODES.SIGTERM === 143 && Object.isFrozen(SIGNAL_EXIT_CODES),
  'the exit-code table is frozen');

// The table must be 128 + signo rather than four numbers that happen to look
// right; a transposed digit here is invisible to every other assertion.
const SIGNO = { SIGHUP: 1, SIGINT: 2, SIGQUIT: 3, SIGTERM: 15 };
ok(Object.entries(SIGNO).every(([sig, n]) => SIGNAL_EXIT_CODES[sig] === 128 + n),
  'every entry equals 128 + its signal number',
  JSON.stringify(SIGNAL_EXIT_CODES));

// ---------------------------------------------------------------------------
// The deadline must be able to beat the grace period
// ---------------------------------------------------------------------------
//
// scripts/deploy-snfx-5.0.sh runs `docker compose up -d --build` with no -t,
// so compose's default 10s applies. A watchdog at >= 10s cannot fire before
// SIGKILL does, which would make this whole module decorative.

ok(DEFAULT_TIMEOUT_MS < 10000,
  `the shutdown deadline (${DEFAULT_TIMEOUT_MS}ms) is under the 10s compose grace`,
  'a deadline at or past the grace period can never beat SIGKILL');
ok(DEFAULT_SERVER_CLOSE_MS < DEFAULT_TIMEOUT_MS,
  'the server-close grace is shorter than the overall deadline',
  `${DEFAULT_SERVER_CLOSE_MS} vs ${DEFAULT_TIMEOUT_MS}`);

// ---------------------------------------------------------------------------
// closeServer
// ---------------------------------------------------------------------------

(async () => {
  {
    const timers = makeTimers();
    const how = await closeServer(null, 1000, timers);
    ok(how === 'no-server', 'a missing server resolves rather than throwing', `got ${how}`);
    ok(timers.outstanding === 0, 'no timer is left behind when there is no server');
  }

  {
    const timers = makeTimers();
    let idleClosed = false;
    const server = {
      close(cb) { cb(); },
      closeIdleConnections() { idleClosed = true; },
    };
    const how = await closeServer(server, 1000, timers);
    ok(how === 'closed', 'a server that closes reports "closed"', `got ${how}`);
    ok(idleClosed, 'idle keep-alive sockets are retired',
      'without this, close() waits for every idle browser connection and the ' +
      'drain routinely outlives the grace period');
    ok(timers.outstanding === 0, 'the close timer is cleared on success');
  }

  {
    // The case that produced the bug: close() is called and never calls back.
    const timers = makeTimers();
    const server = { close() { /* never calls back */ } };
    const p = closeServer(server, 3000, timers);
    timers.advance(3000);
    const how = await p;
    ok(how === 'timeout', 'a server that never finishes closing still resolves, via timeout',
      `got ${how}`);
  }

  {
    const timers = makeTimers();
    const server = { close() { throw new Error('boom'); } };
    const how = await closeServer(server, 1000, timers);
    ok(typeof how === 'string' && how.startsWith('error:'),
      'a throwing close() is caught and reported, not propagated', `got ${how}`);
    ok(timers.outstanding === 0, 'the close timer is cleared when close() throws');
  }

  // ---------------------------------------------------------------------------
  // createShutdownHandler -- the happy path
  // ---------------------------------------------------------------------------

  {
    const timers = makeTimers();
    const rec = makeRecorder();
    const order = [];
    const shutdown = createShutdownHandler({
      server: { close: (cb) => cb() },
      hooks: [
        { name: 'warmer', fn: async () => { order.push('warmer'); } },
        { name: 'logger', fn: async () => { order.push('logger'); } },
        { name: 'dal', fn: async () => { order.push('dal'); } },
      ],
      timers, exit: rec.exit, log: rec.log, logError: rec.logError,
    });

    await shutdown('SIGTERM');

    ok(rec.exits.length === 1 && rec.exits[0] === 143,
      'a clean SIGTERM shutdown exits exactly once, with 143',
      `got ${JSON.stringify(rec.exits)}`);
    ok(order.join(',') === 'warmer,logger,dal',
      'hooks run in the order given', `got ${order.join(',')}`);
    ok(timers.outstanding === 0,
      'the watchdog is cleared once the drain completes',
      'a live timer would hold the event loop open and delay the exit it exists to force');
  }

  // Hook order is load-bearing: logger.shutdown() flushes through the pg pool,
  // so closing the pool first would discard the very rows the flush exists to
  // save. Prove the handler preserves a caller-specified order rather than
  // happening to match one arrangement.
  {
    const timers = makeTimers();
    const rec = makeRecorder();
    const order = [];
    const shutdown = createShutdownHandler({
      server: { close: (cb) => cb() },
      hooks: [
        { name: 'dal', fn: async () => { order.push('dal'); } },
        { name: 'logger', fn: async () => { order.push('logger'); } },
      ],
      timers, exit: rec.exit, log: rec.log, logError: rec.logError,
    });
    await shutdown('SIGTERM');
    ok(order.join(',') === 'dal,logger',
      'hook order follows the array, not an internal preference',
      `got ${order.join(',')}`);
  }

  // ---------------------------------------------------------------------------
  // The failure modes that matter
  // ---------------------------------------------------------------------------

  {
    // One bad hook must not cost the others. The log flush is last and is the
    // one with unsaved data.
    const timers = makeTimers();
    const rec = makeRecorder();
    let flushed = false;
    const shutdown = createShutdownHandler({
      server: { close: (cb) => cb() },
      hooks: [
        { name: 'explodes', fn: async () => { throw new Error('nope'); } },
        { name: 'logger', fn: async () => { flushed = true; } },
      ],
      timers, exit: rec.exit, log: rec.log, logError: rec.logError,
    });

    await shutdown('SIGTERM');

    ok(flushed, 'a hook that throws does not strand the hooks after it',
      'the log flush runs last and is exactly what a partial drain would lose');
    ok(rec.exits.length === 1 && rec.exits[0] === 143,
      'a throwing hook still exits 143', `got ${JSON.stringify(rec.exits)}`);
    ok(rec.lines.some(l => l.includes('explodes failed')),
      'the failing hook is named in the log',
      'a silent swallow here would be its own success-shaped null');
  }

  {
    // The guarantee. A hook that never settles must not outlive the deadline,
    // because the alternative is the SIGKILL this module exists to prevent.
    const timers = makeTimers();
    const rec = makeRecorder();
    const shutdown = createShutdownHandler({
      server: { close: (cb) => cb() },
      hooks: [{ name: 'hangs', fn: () => new Promise(() => {}) }],
      timeoutMs: 8000,
      timers, exit: rec.exit, log: rec.log, logError: rec.logError,
    });

    shutdown('SIGTERM');
    await Promise.resolve(); await Promise.resolve(); await Promise.resolve();
    ok(rec.exits.length === 0, 'before the deadline, a hanging hook has not exited yet');

    timers.advance(8000);
    ok(rec.exits.length === 1 && rec.exits[0] === 143,
      'a hook that never settles is overridden by the watchdog, still exiting 143',
      `got ${JSON.stringify(rec.exits)}`);
    ok(rec.lines.some(l => l.includes('timed out')),
      'the forced exit says it was forced',
      'a forced exit logged as a clean one would misreport the next incident');
  }

  {
    // Both paths can reach exit(); only one may call it.
    const timers = makeTimers();
    const rec = makeRecorder();
    let release;
    const shutdown = createShutdownHandler({
      server: { close: (cb) => cb() },
      hooks: [{ name: 'slow', fn: () => new Promise(r => { release = r; }) }],
      timeoutMs: 8000,
      timers, exit: rec.exit, log: rec.log, logError: rec.logError,
    });

    const done = shutdown('SIGTERM');
    await Promise.resolve(); await Promise.resolve();
    timers.advance(8000);          // watchdog fires -> exit #1
    release();                     // hook then settles -> drain completes
    await done;

    ok(rec.exits.length === 1,
      'exit() is called exactly once even when the watchdog and the drain race',
      `got ${JSON.stringify(rec.exits)}`);
  }

  {
    // Ctrl+C twice is ordinary. Re-entering would flush a second time through
    // a pool the first pass already closed.
    const timers = makeTimers();
    const rec = makeRecorder();
    let hookRuns = 0;
    const shutdown = createShutdownHandler({
      server: { close: (cb) => cb() },
      hooks: [{ name: 'once', fn: async () => { hookRuns++; } }],
      timers, exit: rec.exit, log: rec.log, logError: rec.logError,
    });

    await shutdown('SIGTERM');
    await shutdown('SIGTERM');

    ok(hookRuns === 1, 'a second signal does not re-run the hooks', `ran ${hookRuns}x`);
    ok(rec.exits.length === 1, 'a second signal does not exit twice',
      `got ${JSON.stringify(rec.exits)}`);
    ok(rec.lines.some(l => l.includes('already in progress')),
      'the ignored second signal is logged rather than silently dropped');
  }

  {
    // Degenerate inputs must not throw: a shutdown path that can throw is a
    // shutdown path that can hang.
    const timers = makeTimers();
    const rec = makeRecorder();
    const shutdown = createShutdownHandler({
      server: null,
      hooks: [null, undefined, {}, { name: 'real', fn: async () => {} }],
      timers, exit: rec.exit, log: rec.log, logError: rec.logError,
    });
    await shutdown('SIGTERM');
    ok(rec.exits.length === 1 && rec.exits[0] === 143,
      'malformed hooks and a missing server still exit 143',
      `got ${JSON.stringify(rec.exits)}`);
  }

  {
    // No server, no hooks at all -- the shape a future refactor could produce.
    const timers = makeTimers();
    const rec = makeRecorder();
    const shutdown = createShutdownHandler({ timers, exit: rec.exit, log: rec.log, logError: rec.logError });
    await shutdown('SIGINT');
    ok(rec.exits.length === 1 && rec.exits[0] === 130,
      'an empty handler still terminates, with the right code',
      `got ${JSON.stringify(rec.exits)}`);
  }

  // ---------------------------------------------------------------------------
  // installShutdownHandlers -- the assertion the production bug actually needs
  // ---------------------------------------------------------------------------
  //
  // Everything above tests a function that is only reached if a listener was
  // registered. Registration is the fix; the rest is hygiene. A fake `proc`
  // records the wiring without touching this test runner's own signals.

  {
    const seen = [];
    const removed = [];
    const proc = {
      on: (sig, fn) => seen.push({ sig, fn }),
      removeListener: (sig, fn) => removed.push({ sig, fn }),
    };
    const uninstall = installShutdownHandlers({ proc, exit: () => {}, log: () => {}, logError: () => {} });

    ok(seen.length === 2, 'two signals are wired', `got ${seen.length}`);
    ok(seen.some(s => s.sig === 'SIGTERM'),
      'SIGTERM is registered -- the registration IS the fix',
      'with no listener the kernel discards SIGTERM at PID 1 and docker falls ' +
      'through to SIGKILL, which is exit 137: the entire defect');
    ok(seen.some(s => s.sig === 'SIGINT'), 'SIGINT is registered');
    ok(seen.every(s => typeof s.fn === 'function'), 'each registration is a function');

    uninstall();
    ok(removed.length === 2, 'uninstall removes both listeners', `got ${removed.length}`);
  }

  {
    // The listener must invoke the handler. Registering a function that does
    // nothing would satisfy the kernel (SIGTERM stops being discarded) while
    // never draining -- a fix that half works and reads as complete.
    const timers = makeTimers();
    const rec = makeRecorder();
    let captured = null;
    const proc = { on: (sig, fn) => { if (sig === 'SIGTERM') captured = fn; }, removeListener: () => {} };
    let hookRan = false;
    installShutdownHandlers({
      proc,
      hooks: [{ name: 'h', fn: async () => { hookRan = true; } }],
      timers, exit: rec.exit, log: rec.log, logError: rec.logError,
    });

    ok(typeof captured === 'function', 'the SIGTERM listener was captured');
    captured();
    await new Promise(r => setImmediate(r));

    ok(hookRan, 'firing the registered listener actually runs the drain',
      'a registered no-op would stop the kernel discarding SIGTERM without ever draining');
    ok(rec.exits.length === 1 && rec.exits[0] === 143,
      'firing the registered listener exits 143', `got ${JSON.stringify(rec.exits)}`);
  }

  // ---------------------------------------------------------------------------
  // server.js must actually install it
  // ---------------------------------------------------------------------------
  //
  // Every assertion above passes whether or not server.js requires this file.
  // That is precisely the enrolment failure tests/suite-enrolment.js was
  // written about: a correct module nobody calls. Checked against source
  // rather than by booting the server, which needs PostgreSQL.

  {
    const fs = require('fs');
    const path = require('path');
    const src = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');

    ok(/require\(['"]\.\/lib\/gracefulShutdown['"]\)/.test(src),
      'server.js requires lib/gracefulShutdown',
      'the module is correct and unreachable otherwise');
    ok(/installShutdownHandlers\s*\(/.test(src),
      'server.js calls installShutdownHandlers()',
      'requiring it without calling it registers no listener and fixes nothing');

    // The anti-vacuous half: this regex approach would report success against
    // an empty or unreadable file, so prove the haystack is the real one.
    ok(src.length > 50000 && /server\.listen\(/.test(src),
      'the server.js being scanned is the real one',
      `read ${src.length} bytes -- too small or missing listen(), so the two ` +
      'assertions above may have been checked against nothing');
  }

  console.log(`\npassed ${pass}   failed ${fail}\n`);
  process.exit(fail === 0 ? 0 : 1);
})();
