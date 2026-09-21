'use strict';

// Graceful shutdown for a process that runs as PID 1 in a container.
//
// ---------------------------------------------------------------------------
// The defect this fixes, measured rather than reasoned about
// ---------------------------------------------------------------------------
//
// Dockerfile ships `CMD ["node", "server.js"]` -- exec form, no tini, no
// `--init` -- so node is PID 1 inside the container. Linux gives PID 1 of a
// namespace a protection the kernel calls SIGNAL_UNKILLABLE: a signal whose
// disposition is still SIG_DFL is DISCARDED rather than delivered, and that
// holds even for a signal sent from an ancestor namespace, which is exactly
// how `docker stop` sends it. Only SIGKILL and SIGSTOP are exempt.
//
// server.js registered no SIGTERM listener. So every deploy went:
//
//     docker compose up -d --build
//       -> SIGTERM to PID 1        -> discarded, process keeps running
//       -> 10s default grace       -> elapses in full
//       -> SIGKILL                 -> container exits 137
//
// Measured on the deploy host, node as PID-namespace init under `unshare`:
//
//     no JS SIGTERM listener  ->  RESULT=SIGTERM_IGNORED_survived_8s, rc=137
//     one JS SIGTERM listener ->  RESULT=EXITED_after_1s,             rc=143
//
// Registering ANY listener is what flips it: it replaces SIG_DFL with a real
// handler, so SIGNAL_UNKILLABLE stops applying. That single fact is the fix.
// Everything else in this file is about making the exit clean rather than
// merely prompt.
//
// A trap worth recording, because it cost an hour and looked authoritative:
// /proc/1/status reported `SigCgt: ...4602`, whose bit 15 says a SIGTERM
// handler IS installed -- and the process still ignored SIGTERM. SigCgt was
// identical in the surviving and the exiting run above. It is a mask of what
// libuv wired internally, not a prediction of what the process will do. The
// only instrument that answered the question was sending the signal.
//
// ---------------------------------------------------------------------------
// Why a clean exit is worth more than a fast one
// ---------------------------------------------------------------------------
//
// lib/logger.js batches log rows in memory and flushes every
// FLUSH_INTERVAL_MS = 5000. SIGKILL discards that buffer, so up to five
// seconds of rows died on every single deploy -- including the `logs` table
// corpus that server.js describes as the one that "survives a container
// recreate, which docker logs does not". It did not. Calling logger.shutdown()
// here is what makes that comment true.
//
// ---------------------------------------------------------------------------
// Shape
// ---------------------------------------------------------------------------
//
// Every dependency is injected so the whole thing is testable without booting
// a server, forking a process or sending a real signal. The handler is a pure
// orchestration over `server`, `hooks`, `exit` and a timer pair.
//
// Deliberately NOT done: draining WebSocket clients, bullmq workers and the
// social subsystem individually. Each holds its own handles, several have no
// shutdown API at all (social/index.js exports { router, init } and nothing
// else), and a partial drain that hangs is strictly worse than a bounded one
// that does not -- it reintroduces the 137 this file exists to remove. The
// watchdog below is the guarantee, and it is load-bearing.

// 128 + signal number, the shell convention, and what Docker records as the
// container exit code. 143 matters specifically: the monitor that fires on
// container death excludes 143 as a deliberate stop, so a correct shutdown
// stops looking like a crash.
const SIGNAL_EXIT_CODES = Object.freeze({
  SIGHUP: 129,
  SIGINT: 130,
  SIGQUIT: 131,
  SIGTERM: 143,
});

// Under compose's default 10s grace. If the deadline were >= the grace period
// the watchdog could never fire first and the process would still be SIGKILLed
// -- a timeout that cannot beat the thing it exists to beat is decoration.
const DEFAULT_TIMEOUT_MS = 8000;

// How long to wait for in-flight HTTP requests before moving on to the hooks.
// Short on purpose: the hooks include the log flush, and losing the flush to
// one slow client would be a poor trade.
const DEFAULT_SERVER_CLOSE_MS = 3000;

function exitCodeForSignal(signal) {
  return SIGNAL_EXIT_CODES[signal] || 143;
}

// Resolve when the server is closed OR when the grace elapses, whichever comes
// first. Never rejects: a shutdown path that can throw is a shutdown path that
// can hang.
function closeServer(server, graceMs, timers) {
  if (!server || typeof server.close !== 'function') {
    return Promise.resolve('no-server');
  }
  return new Promise((resolve) => {
    let settled = false;
    const done = (how) => {
      if (settled) return;
      settled = true;
      resolve(how);
    };
    const timer = timers.setTimeout(() => done('timeout'), graceMs);
    try {
      server.close(() => {
        timers.clearTimeout(timer);
        done('closed');
      });
      // Keep-alive sockets hold close() open indefinitely; Node >= 18.2 can
      // retire the idle ones at once, which is almost always the real case.
      if (typeof server.closeIdleConnections === 'function') {
        server.closeIdleConnections();
      }
    } catch (err) {
      timers.clearTimeout(timer);
      done(`error: ${err && err.message}`);
    }
  });
}

/**
 * Build the shutdown routine. Returns an async function of (signal).
 *
 * @param {object}   opts
 * @param {object}   [opts.server]            http.Server to stop accepting on.
 * @param {Array}    [opts.hooks]             [{ name, fn }] run in order after close.
 * @param {number}   [opts.timeoutMs]         Hard deadline before forced exit.
 * @param {number}   [opts.serverCloseMs]     Grace for in-flight requests.
 * @param {Function} [opts.exit]              Defaults to process.exit.
 * @param {Function} [opts.log]               Defaults to console.log.
 * @param {Function} [opts.logError]          Defaults to console.error.
 * @param {object}   [opts.timers]            { setTimeout, clearTimeout }.
 */
function createShutdownHandler(opts = {}) {
  const {
    server = null,
    hooks = [],
    timeoutMs = DEFAULT_TIMEOUT_MS,
    serverCloseMs = DEFAULT_SERVER_CLOSE_MS,
    exit = (code) => process.exit(code),
    log = (...a) => console.log(...a),
    logError = (...a) => console.error(...a),
    timers = { setTimeout, clearTimeout },
  } = opts;

  let started = false;
  let finished = false;

  // Exactly one exit(), whoever gets there first. Without this the watchdog
  // and the happy path can both call it, and a second exit() after the first
  // is a confusing no-op in production and a duplicate observation in tests.
  function finish(code, why) {
    if (finished) return;
    finished = true;
    log(`[shutdown] exiting ${code} (${why})`);
    exit(code);
  }

  return async function shutdown(signal) {
    const code = exitCodeForSignal(signal);

    // A second signal must not restart the sequence. Docker sends SIGTERM once,
    // but a human pressing Ctrl+C twice is ordinary, and re-entering would run
    // every hook a second time -- including a log flush against a pool that the
    // first pass already closed.
    if (started) {
      log(`[shutdown] ${signal} ignored, shutdown already in progress`);
      return;
    }
    started = true;
    log(`[shutdown] ${signal} received, draining`);

    // Armed BEFORE any awaited work, so a hook that never settles cannot
    // outlive the grace period. This is the line that guarantees we beat
    // SIGKILL; everything after it is best-effort.
    const watchdog = timers.setTimeout(() => {
      finish(code, `timed out after ${timeoutMs}ms`);
    }, timeoutMs);

    try {
      const how = await closeServer(server, serverCloseMs, timers);
      log(`[shutdown] http server: ${how}`);

      for (const hook of hooks) {
        if (!hook || typeof hook.fn !== 'function') continue;
        const name = hook.name || 'anonymous';
        try {
          await hook.fn();
          log(`[shutdown] ${name}: done`);
        } catch (err) {
          // One failing hook must not strand the others. The log flush is
          // usually last and is the one with data to lose.
          logError(`[shutdown] ${name} failed: ${err && err.message}`);
        }
      }
    } catch (err) {
      logError(`[shutdown] drain failed: ${err && err.message}`);
    } finally {
      timers.clearTimeout(watchdog);
      finish(code, 'drained');
    }
  };
}

/**
 * Register the handler on the signals a container actually receives.
 * Returns a function that removes the listeners again (used by tests).
 */
function installShutdownHandlers(opts = {}) {
  const { signals = ['SIGTERM', 'SIGINT'], proc = process } = opts;
  const shutdown = createShutdownHandler(opts);
  const bound = signals.map((signal) => {
    const listener = () => { shutdown(signal); };
    proc.on(signal, listener);
    return { signal, listener };
  });
  return function uninstall() {
    for (const { signal, listener } of bound) proc.removeListener(signal, listener);
  };
}

module.exports = {
  SIGNAL_EXIT_CODES,
  DEFAULT_TIMEOUT_MS,
  DEFAULT_SERVER_CLOSE_MS,
  exitCodeForSignal,
  closeServer,
  createShutdownHandler,
  installShutdownHandlers,
};
