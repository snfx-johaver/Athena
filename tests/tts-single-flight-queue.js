// Single-flight serialisation of XTTS synthesis.
//
// WHY THIS SUITE EXISTS
//
// xtts-api-server serves one caller another caller's audio when two syntheses
// overlap. Reproduced on the production port (:10024) with two DIFFERENT
// sentences dispatched together: both returned HTTP 200, both returned
// 229,452 bytes, both had md5 e40991dd9acf... -- one synthesis delivered
// twice. A second run aborted mid-copy instead, which is the other arm of the
// same race and is what has been mis-attributed to "Coqui being flaky" and to
// the Kokoro fallback for months.
//
// Byte-identity is an unusually strong signal here: XTTS is non-deterministic,
// and five syntheses of the SAME text produced five different lengths
// (171,596 to 209,484 bytes). Two calls agreeing to the byte cannot be
// coincidence; it is literally the same bytes.
//
// THE TESTS ARE TWO-SIDED ON PURPOSE. `maxDepth === 1` alone is satisfied by a
// queue that never runs anything, and by a caller that simply never overlaps.
// Every concurrency assertion below is paired with an assertion that the work
// actually happened and actually overlapped at the CALL site, so the suite
// fails against the bug AND against an over-correction into a dead or
// needlessly serial queue.

const assert = require('assert');
const { createSingleFlightQueue, speechLatencyMetadata } = require('../lib/ttsProvider');

let passed = 0;
let failed = 0;

async function test(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log('  \u2713 ' + name);
  } catch (err) {
    failed += 1;
    console.log('  \u2717 ' + name + '\n      ' + err.message);
  }
}

const tick = () => new Promise((resolve) => setImmediate(resolve));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// A stand-in for XTTS that records how many syntheses are in flight at once.
function makeUpstream() {
  let inFlight = 0;
  const state = { peak: 0, calls: 0, order: [] };
  return {
    state,
    synth(label, ms) {
      return async () => {
        state.calls += 1;
        inFlight += 1;
        if (inFlight > state.peak) state.peak = inFlight;
        state.order.push('start:' + label);
        await sleep(ms);
        state.order.push('end:' + label);
        inFlight -= 1;
        return label;
      };
    },
  };
}

console.log('tts-single-flight-queue');

(async () => {
  await test('latency metadata keeps only bounded generated IDs and chunk numbers', async () => {
    const value = { turn: 'mivrmg00-abcdefgh', chunk: 1, nativeRun: '12345678-1234-1234-1234-123456789abc' };
    assert.deepStrictEqual(speechLatencyMetadata({ ...value, text: 'private-tripwire', key: 'secret-tripwire' }), value);
    const uuid = { ...value, turn: 'A0B13130-1F91-4B89-A51A-11E23A2ABCDE' };
    assert.deepStrictEqual(speechLatencyMetadata({ ...uuid, text: 'private-tripwire' }), uuid);
    for (const invalid of [null, [], {}, { ...value, turn: 'private text' }, { ...value, chunk: 0 },
      { ...value, turn: 'a0b13130-1f91-4b89-a51a-11e23a2abcdeg' },
      { ...value, turn: 'a0b13130-1f91-4b89-a51a-11e23a2abcde-extra' },
      { ...value, chunk: 1.5 }, { ...value, chunk: 10001 }, { ...value, nativeRun: 'private-tripwire' }]) {
      assert.strictEqual(speechLatencyMetadata(invalid), null);
    }
  });
  await test('actual TTS relay logs completion only after a complete upstream body', async () => {
    const source = require('node:fs').readFileSync(require('node:path').join(__dirname, '../server.js'), 'utf8');
    const start = source.indexOf("logLatency('tts_queue_admitted'");
    const end = source.indexOf('const resp = relayed.resp;', start);
    assert(start >= 0 && end > start, 'the real queue/relay block must be found');
    const relay = new Function('xttsSynthesisQueue', 'logLatency', 'fetch', 'endpoint', 'input', 'voiceName', 'res', 'req', 'language',
      'return (async () => {' + source.slice(start, end) + '; return relayed; })();');
    for (const failedBody of [false, true]) {
      const events = [], queue = createSingleFlightQueue();
      let reads = 0, ended = false, destroyed = false, statusCode = null;
      const response = { ok: true, headers: { get: () => 'audio/wav' }, body: { getReader: () => ({
        async read() {
          if (reads++ === 0) return { done: false, value: Buffer.from('audio-fixture') };
          if (failedBody) throw Error('inert transfer failure');
          return { done: true };
        },
        cancel: async () => {},
      }) } };
      const relayed = await relay(queue, event => events.push(event), async () => response, 'https://inert.invalid',
        'private-input-tripwire', 'fixture-voice', {
          destroyed: false, headersSent: false,
          setHeader() {},
          write() { this.headersSent = true; },
          end() { ended = true; events.push('response_ended'); },
          destroy() { destroyed = true; events.push('response_destroyed'); },
          status(code) { statusCode = code; return this; },
          json() { ended = true; events.push('response_json'); },
        }, { on() {} }, 'en');
      assert.equal(events[0], 'tts_queue_admitted');
      assert.equal(events[1], 'tts_synthesis_started');
      assert.equal(events.includes('tts_synthesis_complete'), !failedBody);
      assert.equal(events.includes('tts_synthesis_transfer_failed'), failedBody);
      assert.equal(relayed.ok, !failedBody);
      assert.equal(relayed.transferFailed, failedBody);
      assert.equal(ended, !failedBody);
      assert.equal(destroyed, failedBody, 'a partial response is aborted instead of ended successfully');
      assert.equal(statusCode, null, 'the downstream already received audio before the failed read');
      assert(events.includes(failedBody ? 'response_destroyed' : 'response_ended'));
      assert.equal(events.at(-1), failedBody ? 'tts_synthesis_failed' : 'tts_queue_finished');
      assert.equal(queue.depth(), 0);
      assert(!events.join(' ').includes('private-input-tripwire'));
    }

    const queue = createSingleFlightQueue();
    let statusCode = null, responseJson = false;
    const failedBeforeHeaders = { ok: true, headers: { get: () => 'audio/wav' }, body: { getReader: () => ({
      read: async () => { throw Error('inert pre-header transfer failure'); },
      cancel: async () => {},
    }) } };
    const earlyFailure = await relay(queue, () => {}, async () => failedBeforeHeaders, 'https://inert.invalid',
      'fixture', 'fixture-voice', {
        destroyed: false, headersSent: false, setHeader() {}, write() {}, end() {},
        status(code) { statusCode = code; return this; },
        json() { responseJson = true; },
      }, { on() {} });
    assert.equal(earlyFailure.transferFailed, true);
    assert.equal(statusCode, 502);
    assert.equal(responseJson, true, 'a pre-header failure returns an HTTP error');
    assert.equal(queue.depth(), 0);
  });
  await test('two overlapping syntheses never run at the same time', async () => {
    const q = createSingleFlightQueue();
    const up = makeUpstream();

    const a = q(up.synth('A', 40));
    const b = q(up.synth('B', 40));

    // The bug side: without the queue, peak would be 2.
    // The over-correction side: assert the queue genuinely saw both at once,
    // otherwise this passes on a workload that never overlapped in the first
    // place and proves nothing.
    assert.strictEqual(q.maxDepth(), 2, 'both tasks must be enqueued concurrently for this test to mean anything');

    const results = await Promise.all([a, b]);

    assert.deepStrictEqual(results, ['A', 'B'], 'both syntheses must complete and return their own value');
    assert.strictEqual(up.state.calls, 2, 'both syntheses must actually have run');
    assert.strictEqual(up.state.peak, 1, 'at most one synthesis may be on the wire at a time');
    assert.deepStrictEqual(
      up.state.order,
      ['start:A', 'end:A', 'start:B', 'end:B'],
      'the second synthesis must not start until the first has finished',
    );
  });

  await test('results are not cross-delivered between callers', async () => {
    // This is the defect in its user-visible form: caller B receiving caller
    // A's audio. Distinct values, and each caller must get its own.
    const q = createSingleFlightQueue();
    const out = await Promise.all([
      q(async () => { await sleep(20); return 'chunk-one'; }),
      q(async () => { await sleep(5); return 'chunk-two'; }),
      q(async () => 'chunk-three'),
    ]);
    assert.deepStrictEqual(out, ['chunk-one', 'chunk-two', 'chunk-three']);
    assert.strictEqual(new Set(out).size, 3, 'no two callers may receive the same result');
  });

  await test('order is preserved: callers are served first-come, first-served', async () => {
    const q = createSingleFlightQueue();
    const done = [];
    await Promise.all([
      q(async () => { await sleep(30); done.push(1); }),
      q(async () => { await sleep(1); done.push(2); }),
      q(async () => { await sleep(1); done.push(3); }),
    ]);
    // A shorter job must NOT overtake. Speech chunks are ordered; reordering
    // them would produce a sentence spoken out of sequence.
    assert.deepStrictEqual(done, [1, 2, 3]);
  });

  await test('a rejected synthesis does not poison the queue', async () => {
    // The upstream defect produces 500s and aborted transfers. If a rejection
    // broke the chain, ONE upstream failure would kill TTS for the life of the
    // process -- a worse outage than the bug being fixed.
    const q = createSingleFlightQueue();

    const bad = q(async () => { throw new Error('upstream 500'); });
    const good = q(async () => 'still-works');

    await assert.rejects(bad, /upstream 500/, 'the failing caller must see its own error');
    assert.strictEqual(await good, 'still-works', 'the next caller must be unaffected');

    // And the queue must still be usable afterwards, not merely once.
    assert.strictEqual(await q(async () => 'and-again'), 'and-again');
  });

  await test('a rejection is delivered ONLY to the caller that caused it', async () => {
    const q = createSingleFlightQueue();
    const results = await Promise.allSettled([
      q(async () => { await sleep(10); throw new Error('boom'); }),
      q(async () => 'fine'),
    ]);
    assert.strictEqual(results[0].status, 'rejected');
    assert.strictEqual(results[1].status, 'fulfilled');
    assert.strictEqual(results[1].value, 'fine');
  });

  await test('a synchronous throw is handled like a rejection', async () => {
    const q = createSingleFlightQueue();
    await assert.rejects(q(() => { throw new Error('sync boom'); }), /sync boom/);
    assert.strictEqual(await q(async () => 'ok'), 'ok');
  });

  await test('the uncontended path is not serialised into slowness', async () => {
    // The over-correction side of the fix. A single request acquires an
    // uncontended queue and must cost microseconds, not a timer tick. If this
    // regresses, every non-overlapping turn pays for a defect it cannot hit.
    const q = createSingleFlightQueue();
    const start = process.hrtime.bigint();
    for (let i = 0; i < 200; i += 1) {
      // eslint-disable-next-line no-await-in-loop
      await q(async () => i);
    }
    const elapsedMs = Number(process.hrtime.bigint() - start) / 1e6;
    assert.ok(
      elapsedMs < 50,
      '200 uncontended round trips took ' + elapsedMs.toFixed(1) + ' ms; expected well under 50 ms',
    );
    assert.strictEqual(q.maxDepth(), 1, 'sequential callers must never see depth above 1');
  });

  await test('depth returns to zero once the queue drains', async () => {
    // A depth that never falls is a leak: it would make maxDepth meaningless
    // and, if anything ever bounded on depth, would wedge the queue.
    const q = createSingleFlightQueue();
    await Promise.allSettled([
      q(async () => { await sleep(5); return 1; }),
      q(async () => { throw new Error('x'); }),
      q(async () => 3),
    ]);
    await tick();
    assert.strictEqual(q.depth(), 0, 'depth must return to 0 after the queue drains, including after a rejection');
    assert.strictEqual(q.maxDepth(), 3, 'maxDepth must still record the peak that occurred');
  });

  await test('there is no depth limit and no shedding', async () => {
    // Deliberate: a 503 under load would degrade Frost to the Kokoro fallback
    // voice mid-answer, which is one of the symptoms being fixed. Waiting is
    // correct; refusing is not. Callers bound the wait with their own timeout.
    const q = createSingleFlightQueue();
    const many = [];
    for (let i = 0; i < 64; i += 1) many.push(q(async () => i));
    assert.strictEqual(q.maxDepth(), 64, 'all 64 must be accepted, none shed');
    const out = await Promise.all(many);
    assert.strictEqual(out.length, 64);
    assert.strictEqual(out[63], 63, 'the last caller must still get its own result');
  });

  await test('separate queues do not serialise against each other', async () => {
    // Guards the opposite mistake: one process-wide queue is required for XTTS,
    // but the primitive itself must not be a hidden global.
    const q1 = createSingleFlightQueue();
    const q2 = createSingleFlightQueue();
    const up = makeUpstream();
    await Promise.all([q1(up.synth('A', 20)), q2(up.synth('B', 20))]);
    assert.strictEqual(up.state.peak, 2, 'independent queues must run independently');
  });

  await test('reset() restores a clean queue for test isolation', async () => {
    const q = createSingleFlightQueue();
    await Promise.allSettled([q(async () => 1), q(async () => { throw new Error('y'); })]);
    q.reset();
    assert.strictEqual(q.depth(), 0);
    assert.strictEqual(q.maxDepth(), 0);
    assert.strictEqual(await q(async () => 'clean'), 'clean');
  });

  console.log('  ' + passed + ' passed, ' + failed + ' failed');
  if (failed) process.exitCode = 1;
})();
