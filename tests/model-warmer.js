'use strict';

// Regression tests for lib/modelWarmer.js.
//
// The warmer is an optimisation that runs on a timer against a remote service,
// which makes it exactly the kind of component that can quietly cause an
// outage: a hot loop, an unhandled rejection, a held-open process, or log spam
// when the model server is down. Most of what follows tests that it stays
// harmless rather than that it works.

const assert = require('assert');
const {
  DEFAULT_INTERVAL_MS,
  MIN_INTERVAL_MS,
  MAX_INTERVAL_MS,
  clampInterval,
  buildWarmupBody,
  createModelWarmer,
} = require('../lib/modelWarmer');

// --- clampInterval ---

assert.strictEqual(clampInterval(DEFAULT_INTERVAL_MS), DEFAULT_INTERVAL_MS);
assert.strictEqual(clampInterval(0), MIN_INTERVAL_MS, 'zero must not become a hot loop');
assert.strictEqual(clampInterval(-5000), MIN_INTERVAL_MS, 'negatives must not become a hot loop');
assert.strictEqual(clampInterval(10), MIN_INTERVAL_MS);
assert.strictEqual(clampInterval(999 * 60 * 60 * 1000), MAX_INTERVAL_MS);
assert.strictEqual(clampInterval('nonsense'), DEFAULT_INTERVAL_MS);
// null / undefined / '' mean "not configured" and must reach the default, not
// be coerced to 0 and clamped to the floor.
assert.strictEqual(clampInterval(undefined), DEFAULT_INTERVAL_MS);
assert.strictEqual(clampInterval(null), DEFAULT_INTERVAL_MS);
assert.strictEqual(clampInterval(''), DEFAULT_INTERVAL_MS);
assert.strictEqual(clampInterval(NaN), DEFAULT_INTERVAL_MS);
assert.strictEqual(clampInterval(Infinity), DEFAULT_INTERVAL_MS);
// An explicit numeric 0 is a real configured value and is clamped, not defaulted.
assert.strictEqual(clampInterval(0), MIN_INTERVAL_MS);

// --- buildWarmupBody ---

const warm = buildWarmupBody('qwen3:8b');
assert.strictEqual(warm.model, 'qwen3:8b');
assert.strictEqual(warm.max_tokens, 1, 'the warm-up must not generate a real answer');
assert.strictEqual(warm.stream, false);
assert.strictEqual(warm.reasoning_effort, 'none',
  'a reasoning model would otherwise think for seconds about a discarded prompt');

// --- createModelWarmer: configuration guards ---

async function run() {
  let calls = 0;
  const fetchImpl = async () => { calls += 1; return { ok: true, status: 200 }; };

  // Unconfigured must be a no-op, not a crash and not a request.
  const unconfigured = createModelWarmer({
    getBaseUrl: () => '', getModel: () => 'm', fetchImpl,
  });
  assert.deepStrictEqual(await unconfigured.warmOnce(), { skipped: 'unconfigured' });
  assert.strictEqual(calls, 0, 'no request may be made without a base url');

  const noModel = createModelWarmer({
    getBaseUrl: () => 'http://x', getModel: () => '', fetchImpl,
  });
  assert.deepStrictEqual(await noModel.warmOnce(), { skipped: 'unconfigured' });
  assert.strictEqual(calls, 0, 'no request may be made without a model');

  // --- happy path ---

  let capturedUrl = null;
  let capturedInit = null;
  const okWarmer = createModelWarmer({
    getBaseUrl: () => 'http://localhost:10000',
    getModel: () => 'qwen3:8b',
    fetchImpl: async (url, init) => {
      capturedUrl = url; capturedInit = init;
      return { ok: true, status: 200 };
    },
  });
  const okResult = await okWarmer.warmOnce();
  assert.strictEqual(okResult.ok, true);
  assert.strictEqual(okResult.status, 200);
  assert.strictEqual(typeof okResult.ms, 'number');
  assert.strictEqual(capturedUrl, 'http://localhost:10000/v1/chat/completions');
  assert.strictEqual(capturedInit.method, 'POST');
  const sentBody = JSON.parse(capturedInit.body);
  assert.strictEqual(sentBody.max_tokens, 1);
  assert.strictEqual(sentBody.reasoning_effort, 'none');
  assert.ok(!('Authorization' in capturedInit.headers),
    'no Authorization header when no key is configured');

  // --- api key handling ---

  const keyed = createModelWarmer({
    getBaseUrl: () => 'http://x',
    getModel: () => 'm',
    getApiKey: () => 'secret-value',
    fetchImpl: async (url, init) => { capturedInit = init; return { ok: true, status: 200 }; },
  });
  await keyed.warmOnce();
  assert.strictEqual(capturedInit.headers.Authorization, 'Bearer secret-value');

  // --- failure must be swallowed ---

  let reported = null;
  const failing = createModelWarmer({
    getBaseUrl: () => 'http://x',
    getModel: () => 'm',
    fetchImpl: async () => { throw new Error('ECONNREFUSED'); },
    onResult: (r) => { reported = r; },
  });
  const failResult = await failing.warmOnce();
  assert.strictEqual(failResult.ok, false,
    'a down model server must be reported, not thrown');
  assert.match(failResult.error, /ECONNREFUSED/);
  assert.strictEqual(reported.ok, false, 'onResult still fires on failure');

  // A non-ok HTTP status is also not an exception.
  const notOk = createModelWarmer({
    getBaseUrl: () => 'http://x',
    getModel: () => 'm',
    fetchImpl: async () => ({ ok: false, status: 503 }),
  });
  assert.strictEqual((await notOk.warmOnce()).status, 503);

  // --- overlap guard ---

  let concurrent = 0;
  let maxConcurrent = 0;
  const slow = createModelWarmer({
    getBaseUrl: () => 'http://x',
    getModel: () => 'm',
    fetchImpl: async () => {
      concurrent += 1;
      maxConcurrent = Math.max(maxConcurrent, concurrent);
      await new Promise((r) => setTimeout(r, 20));
      concurrent -= 1;
      return { ok: true, status: 200 };
    },
  });
  const results = await Promise.all([slow.warmOnce(), slow.warmOnce(), slow.warmOnce()]);
  assert.strictEqual(maxConcurrent, 1, 'warm-ups must never overlap');
  assert.strictEqual(results.filter((r) => r.skipped === 'in-flight').length, 2);

  // --- timer lifecycle ---

  const timed = createModelWarmer({
    getBaseUrl: () => 'http://x', getModel: () => 'm', fetchImpl, intervalMs: 0,
  });
  assert.strictEqual(timed.intervalMs, MIN_INTERVAL_MS, 'interval is clamped at construction');
  assert.doesNotThrow(() => timed.start());
  assert.doesNotThrow(() => timed.start(), 'start must be idempotent');
  assert.doesNotThrow(() => timed.stop());
  assert.doesNotThrow(() => timed.stop(), 'stop must be idempotent');

  // Constructed with no arguments at all it must not throw.
  assert.doesNotThrow(() => createModelWarmer());

  console.log('model-warmer: all assertions passed');
}

run().catch((err) => { console.error(err); process.exit(1); });
