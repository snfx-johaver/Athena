'use strict';

/**
 * Duplicate agent dispatch: the voice chat turn must not be retried on a
 * timeout, and an abandoned run must actually be cancelled.
 *
 * WHAT THIS EXISTS TO PREVENT, measured rather than imagined. From the
 * production OpenClaw gateway log, one session key, 2026-09-14 23:15:
 *
 *     run 988756b2  agent.wait 44 955 ms  "Hey Joris. I'm doing well -- ..."
 *     run 50bfe0f7  agent.wait 15 484 ms  "Doing well, Joris. Late Monday ..."
 *     run 6349dc20  agent.wait  5 343 ms  "Hey Joris."
 *
 * Three distinct runIds on three distinct gateway connections, each executed to
 * completion, each producing its own answer, for one greeting. The first two
 * are spaced 30.5 s apart -- `timeoutMs + baseDelayMs` exactly, the retry's
 * signature. The gateway's lane diagnostics for that session record
 * `activeAhead=1`, proving the abandoned first run was still executing while
 * the retry queued behind it.
 *
 * Across the full retained window, 10 of 24 agent.wait responses (42%) exceeded
 * the old 30 000 ms client budget, so this was the common case and not an edge
 * one.
 *
 * It is a SAFETY defect, not a latency one: these agents hold tools, and the
 * host runs signal-cli-rest-api and whatsapp-server. A turn that sends a
 * message and takes 31 s sent it once per dispatch.
 *
 * Three independent properties are asserted, because each alone leaves the
 * defect reachable:
 *
 *   1. the retry loop can be told not to retry OUR OWN deadline, and it
 *      distinguishes that from a transport error (which is safe to retry);
 *   2. the voice chat call actually uses that, with a budget that outlasts the
 *      server's own ceiling so the client never invents a failure;
 *   3. the server cancels the gateway run when the client goes away.
 *
 * (1) is executed, not grepped. A regex proving `retryOnTimeout` appears in the
 * source does not prove the loop honours it, and that gap is precisely how a
 * guard ships green while the behaviour is wrong.
 */

const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');
const VOICE_SRC = fs.readFileSync(path.join(ROOT, 'public/js/frost/VoiceController.js'), 'utf8');
const ERRORS_SRC = fs.readFileSync(path.join(ROOT, 'public/js/frost/errors.js'), 'utf8');
const SERVER_SRC = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');
const AGENT_SRC = fs.readFileSync(path.join(ROOT, 'lib/openclawAgent.js'), 'utf8');

let passed = 0;
let failed = 0;

function check(name, condition, detail) {
  if (condition) {
    passed++;
  } else {
    failed++;
    console.error(`  \u2717 ${name}${detail ? ` -- ${detail}` : ''}`);
  }
}

// ---------------------------------------------------------------------------
// 1. the retry loop itself, EXECUTED against fakes
// ---------------------------------------------------------------------------

const RETRY_SRC = (/^ {2}async _fetchWithRetry\([^]*?^ {2}\}$/m.exec(VOICE_SRC) || [null])[0];
check('_fetchWithRetry was lifted out of VoiceController.js', typeof RETRY_SRC === 'string',
  'the method signature changed shape; this suite is no longer testing what it claims to');

if (RETRY_SRC) {
  // A timeout carries the name the real deadline gives it. Anything else here
  // would make the test pass for a reason the production code does not share.
  const TIMEOUT_NAME = (/this\.name\s*=\s*'([^']+)'/.exec(ERRORS_SRC) || [null, null])[1];
  check('errors.js still names its deadline error FrostTimeoutError',
    TIMEOUT_NAME === 'FrostTimeoutError',
    `found ${JSON.stringify(TIMEOUT_NAME)}; isTimeoutError keys on this exact name`);

  function makeHarness(failures) {
    const attempts = [];
    const sandbox = {
      isTimeoutError: (err) => Boolean(err) && err.name === 'FrostTimeoutError',
      setTimeout: (fn) => fn(), // collapse the backoff; this suite is not about wall time
      harness: {
        _fetchWithTimeout(url, options, timeoutMs) {
          attempts.push({ url, timeoutMs });
          const outcome = failures[attempts.length - 1];
          if (outcome === 'timeout') {
            const err = new Error('Timed out');
            err.name = 'FrostTimeoutError';
            return Promise.reject(err);
          }
          if (outcome === 'network') {
            return Promise.reject(new TypeError('Failed to fetch'));
          }
          return Promise.resolve({ ok: true, body: outcome });
        },
      },
      attempts,
    };
    vm.createContext(sandbox);
    vm.runInContext(`harness._fetchWithRetry = ${RETRY_SRC.replace(/^\s*async _fetchWithRetry/, 'async function')}`, sandbox);
    return sandbox;
  }

  (async () => {
    // THE PROPERTY THAT MATTERS: a timeout with retryOnTimeout:false is raised
    // to the caller after exactly one dispatch. A second dispatch here is a
    // second real agent run in production.
    const h1 = makeHarness(['timeout', 'ok']);
    let raised = null;
    try {
      await h1.harness._fetchWithRetry('/api/ai/chat', {}, { retryOnTimeout: false });
    } catch (e) {
      raised = e;
    }
    check('a timeout with retryOnTimeout:false dispatches exactly ONCE',
      h1.attempts.length === 1,
      `dispatched ${h1.attempts.length} times; each extra dispatch is a duplicate agent run`);
    check('...and the timeout is raised to the caller rather than swallowed',
      raised !== null && raised.name === 'FrostTimeoutError');

    // The other half of the distinction. A transport error proves the request
    // did NOT land, so retrying it cannot duplicate anything and must still
    // happen -- otherwise this change trades one defect for a flakier client.
    const h2 = makeHarness(['network', 'ok']);
    const res2 = await h2.harness._fetchWithRetry('/api/ai/chat', {}, { retryOnTimeout: false });
    check('a NETWORK error is still retried even when retryOnTimeout is false',
      h2.attempts.length === 2 && res2 && res2.ok === true,
      `dispatched ${h2.attempts.length} times; a refused connection is safe to retry and must be`);

    // Every pre-existing caller passes no flag and must be untouched.
    const h3 = makeHarness(['timeout', 'ok']);
    const res3 = await h3.harness._fetchWithRetry('/api/ai/tts', {}, {});
    check('the default is unchanged: a timeout IS retried when no flag is passed',
      h3.attempts.length === 2 && res3 && res3.ok === true,
      'other callers were written against the retrying behaviour and must keep it');

    report();
  })().catch((e) => {
    console.error(e);
    process.exit(1);
  });
} else {
  report();
}

// ---------------------------------------------------------------------------
// 2. the voice chat call uses it, with a budget that outlasts the server
// ---------------------------------------------------------------------------

function report() {
  const chatCall = /this\._fetchWithRetry\(this\.config\.CHAT_ENDPOINT,[^]*?\}, \{([^}]*)\}\);/.exec(VOICE_SRC);
  check('the voice chat call still passes retry options', Boolean(chatCall));
  if (chatCall) {
    check('the voice chat call opts OUT of retrying a timeout',
      /retryOnTimeout\s*:\s*false/.test(chatCall[1]),
      'without this the 30.5s duplicate-dispatch measured in production returns');
    check('the voice chat call does not hardcode the old 30s budget',
      !/timeoutMs\s*:\s*30000/.test(chatCall[1]),
      '30000 sits at the middle of the measured turn distribution (p50 15.5s, p90 46s)');
  }

  const budget = /const CHAT_TIMEOUT_MS\s*=\s*(\d+)/.exec(VOICE_SRC);
  check('CHAT_TIMEOUT_MS is a named, documented constant', Boolean(budget),
    'a bare literal is how the old 30000 survived without anyone measuring it');

  // The server's own ceiling, read from the server rather than restated, so the
  // two cannot drift apart silently.
  const serverCeiling = /const DEFAULT_TIMEOUT_MS\s*=\s*(\d+)/.exec(AGENT_SRC);
  check('the gateway ceiling is readable from lib/openclawAgent.js', Boolean(serverCeiling));
  if (budget && serverCeiling) {
    check('the client budget outlasts the server ceiling it is waiting on',
      Number(budget[1]) > Number(serverCeiling[1]) + 5000,
      `client ${budget[1]}ms vs agent.wait ceiling ${Number(serverCeiling[1]) + 5000}ms -- ` +
      'the browser must never be the component that invents a failure');
  }
  if (budget) {
    check('the client budget is still bounded',
      Number(budget[1]) > 0 && Number(budget[1]) <= 300000,
      'an unbounded wait is a different defect, not a fix for this one');
  }

  // ---------------------------------------------------------------------------
  // 3. an abandoned run is cancelled, not merely un-awaited
  // ---------------------------------------------------------------------------

  const branchStart = SERVER_SRC.indexOf("app.post('/api/ai/chat'");
  const branchEnd = SERVER_SRC.indexOf("app.post('/api/frost/voice/events'", branchStart + 1);
  const openclawBranch = branchStart >= 0 && branchEnd > branchStart
    ? SERVER_SRC.slice(branchStart, branchEnd) : '';
  check('the native /api/ai/chat route was located', openclawBranch.length > 0);
  check('the native route binds genuine client-abandonment signals',
    /bindClientAbandonment/.test(openclawBranch),
    'IncomingMessage close is normal after body completion and must not cancel');
  check('...and threads that liveness into the conversation turn',
    /signal\s*[:,]/.test(openclawBranch),
    'a close handler that does not reach the gateway cancels nothing');
  check('...and does not write a response to a client that has gone',
    /client_gone|writableEnded/.test(openclawBranch));
  check('runOpenclawAgentTurn accepts a caller-liveness signal',
    /options\.signal/.test(AGENT_SRC));
  check('an abandoned run is cancelled through the gateway sessions.abort RPC',
    /'sessions\.abort'/.test(AGENT_SRC),
    'this is the gateway method that actually stops a run and its tool calls');
  check('the abort is best-effort and cannot throw at a departed caller',
    /async function confirmRemoteStop\(\) \{\s*try \{[^]*?await client\.request\('sessions\.abort'[^]*?\} catch \{[^]*?return false;\s*\}/.test(AGENT_SRC));
  check('the abort listener is removed before the gateway socket closes',
    /removeEventListener\(\s*'abort'/.test(AGENT_SRC),
    'otherwise a late abort fires down a client being torn down');

  console.log(`passed ${passed}   failed ${failed}`);
  process.exit(failed ? 1 : 0);
}
