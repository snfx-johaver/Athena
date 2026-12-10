'use strict';

/**
 * XTTS concurrency regression: two different texts must not return the same audio.
 *
 * ⚠️ THIS TEST FAILS AGAINST PRODUCTION TODAY. That is intentional and it is
 * the point of the file. It passes only once a serialising mutex ships in
 * /mnt/user/compose/voice-xtts/adapter/app.py.
 *
 * ⚠️ IT IS NOT PART OF `npm run test:unit`. It requires a reachable NAS, it
 * costs two real syntheses (several seconds each), and a unit suite that
 * depends on a host being up is not a unit suite. Run it deliberately:
 *
 *     Set XTTS_REGRESSION_URL to a reachable disposable endpoint, then run:
 *     node tests/xtts-concurrency-regression.js
 *
 * Without that variable it SKIPS and exits 0.
 *
 * THE DEFECT
 *
 * `daswer123/xtts-api-server` cannot serve two overlapping syntheses. It
 * fails in one of two ways, both observed:
 *
 *   (a) both requests return HTTP 200 with BYTE-IDENTICAL audio -- one caller
 *       is served the other caller's synthesis;
 *   (b) one request returns HTTP 500 and the other returns 200.
 *
 * (b) is the signature behind the production XTTS 500 -> Kokoro fallback that
 * was visible for months and blamed on "Coqui being flaky". Same root cause.
 *
 * Observed, adapter bypassed, from two machines:
 *
 *     concurrent  long  200  77900   md5 46ca7a22...
 *     concurrent  short 200  77900   md5 46ca7a22...     <-- same (a)
 *     concurrent  long  500  21      (error body)        <-- (b)
 *     sequential  long  200  293964  md5 7c9b7a13...
 *     sequential  short 200  91212   md5 f2e3aa12...     <-- correct, distinct
 *
 * The md5 differs between runs, so (a) is a live race, not a fixed response.
 * The "winner" varies: a 6-character input can return a long passage's audio,
 * or vice versa.
 *
 * WHY IT WENT UNDETECTED FOR MONTHS
 *
 * Because it is a 200. There is no error, no timeout, no malformed payload,
 * no short read. lib/ttsProvider.js's liveness logic cannot see it -- its
 * whole design distinguishes a refusal from a timeout, and this is neither.
 * A health check cannot see it. The browser cannot see it. Every instrument
 * we own reported success while the audio was wrong.
 *
 * It presented to the user as "some text is not being spoken, while others
 * repeat or seem to stutter, some parts go well" -- both playback slots
 * receive the same clip, so one sentence is never heard and another is heard
 * twice, while chunks that happen not to overlap are fine. It was diagnosed
 * for months as "Coqui is flaky".
 *
 * WHY THE ASSERTION IS INEQUALITY AND NOT A TRANSCRIPT CHECK
 *
 * We cannot cheaply verify that returned audio SAYS the right words. But two
 * different inputs returning byte-identical output is impossible for a
 * correct synthesiser, and it needs no model, no STT round-trip and no
 * tolerance. Cheap, deterministic, and it cannot false-positive.
 */

const assert = require('assert');
const crypto = require('crypto');

const BASE = process.env.XTTS_REGRESSION_URL;

const LONG_TEXT = 'This is a considerably longer sentence intended to produce a '
  + 'much larger audio payload than the other one.';
const SHORT_TEXT = 'Short.';

async function synth(text) {
  const res = await fetch(`${BASE}/v1/audio/speech`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: 'tts-1', input: text, voice: 'male' }),
  });
  const buf = Buffer.from(await res.arrayBuffer());
  return {
    status: res.status,
    bytes: buf.length,
    md5: crypto.createHash('md5').update(buf).digest('hex'),
  };
}

async function main() {
  console.log('xtts-concurrency-regression');

  if (!BASE) {
    console.log('  - SKIPPED (set XTTS_REGRESSION_URL to run; needs a reachable NAS)');
    console.log('  0 passed, 0 failed, 1 skipped');
    return;
  }

  let passed = 0;
  let failed = 0;

  // Sequential control FIRST. If this fails, the service is simply broken and
  // the concurrency result below would be uninterpretable -- we would not know
  // whether we had found a race or just a sick synthesiser.
  const seqLong = await synth(LONG_TEXT);
  const seqShort = await synth(SHORT_TEXT);
  console.log(`  sequential  long : ${seqLong.status} ${seqLong.bytes} ${seqLong.md5}`);
  console.log(`  sequential  short: ${seqShort.status} ${seqShort.bytes} ${seqShort.md5}`);

  try {
    assert.strictEqual(seqLong.status, 200, 'sequential long status');
    assert.strictEqual(seqShort.status, 200, 'sequential short status');
    assert.notStrictEqual(
      seqLong.md5, seqShort.md5,
      'even SEQUENTIAL requests returned identical audio -- this is no longer a '
      + 'concurrency bug, the service is broken outright and the concurrent '
      + 'result below means nothing',
    );
    console.log('  \u2713 CONTROL: sequential requests return correct, distinct audio');
    passed += 1;
  } catch (err) {
    console.log('  \u2717 CONTROL: sequential requests return correct, distinct audio');
    console.log(`      ${err && err.message}`);
    failed += 1;
  }

  // The actual regression.
  const [conLong, conShort] = await Promise.all([synth(LONG_TEXT), synth(SHORT_TEXT)]);
  console.log(`  concurrent  long : ${conLong.status} ${conLong.bytes} ${conLong.md5}`);
  console.log(`  concurrent  short: ${conShort.status} ${conShort.bytes} ${conShort.md5}`);

  try {
    // BOTH conditions, and the status check must come first. An earlier
    // version of this test asserted only md5 inequality and PASSED VACUOUSLY
    // against a broken service: one concurrent request returned HTTP 500 with
    // a 21-byte error body, whose md5 naturally differs from real audio.
    //
    // That was not a false alarm in the test -- it revealed that the upstream
    // defect has TWO manifestations under concurrency, not one:
    //
    //   (a) both requests return 200 with byte-identical audio, or
    //   (b) one request returns 500 and the other returns 200.
    //
    // (b) is the signature behind the production XTTS 500 -> Kokoro fallback
    // that was visible for months and attributed to "Coqui being flaky". It
    // is the same root cause as (a): two syntheses overlapping on one worker.
    //
    // Either outcome is a failure. A correct service returns two 200s with
    // two different payloads.
    assert.strictEqual(
      conLong.status, 200,
      `concurrent long request returned ${conLong.status}, not 200 -- the `
      + 'service refused one of two overlapping syntheses. This is the 500 that '
      + 'forces the Kokoro fallback in production.',
    );
    assert.strictEqual(
      conShort.status, 200,
      `concurrent short request returned ${conShort.status}, not 200 -- the `
      + 'service refused one of two overlapping syntheses. This is the 500 that '
      + 'forces the Kokoro fallback in production.',
    );
    assert.notStrictEqual(
      conLong.md5, conShort.md5,
      `two DIFFERENT texts returned byte-identical audio (${conLong.bytes} bytes, `
      + `md5 ${conLong.md5}). One caller was served the other caller's synthesis. `
      + 'Both responses are HTTP 200 and both are playable, so nothing downstream '
      + 'can detect this.',
    );
    console.log('  \u2713 concurrent requests both succeed AND return distinct audio');
    passed += 1;
  } catch (err) {
    console.log('  \u2717 concurrent requests both succeed AND return distinct audio');
    console.log(`      ${err && err.message}`);
    failed += 1;
  }

  console.log(`  ${passed} passed, ${failed} failed`);
  // exitCode, not process.exit(): killing the process while keep-alive sockets
  // are still open aborts libuv on Windows with an assertion, which buries the
  // result under a crash dump.
  if (failed > 0) process.exitCode = 1;
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
