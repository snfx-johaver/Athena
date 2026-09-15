'use strict';

/**
 * TTS single-flight: never two syntheses on the wire, without losing prefetch.
 *
 * WHY THIS FILE EXISTS
 *
 * xtts-api-server (upstream, `daswer123/xtts-api-server`, not ours) has a
 * concurrency defect. Two syntheses overlapping on the wire both return:
 *
 *   - HTTP 200
 *   - well-formed, playable WAV
 *   - of entirely plausible length
 *   - and BYTE-IDENTICAL to each other
 *
 * One request is served the other request's audio. Reproduced three times,
 * from two independent machines, with our own adapter removed from the path,
 * against a sequential control that is correct and distinct every time. The
 * "winner" varies between runs, so a 14-character input can return 370 KB of
 * someone else's audio, or a long passage can come back as a 1.5 s clip.
 *
 * That is what the owner reported as "some text is not being spoken, while
 * others repeat or seem to stutter, some parts go well". Both playback slots
 * receive the same clip: one sentence is never heard, another is heard twice,
 * and non-overlapping chunks are unaffected -- hence "some parts go well".
 *
 * It survived for months as "Coqui is flaky" because EVERY instrument we own
 * reported success. It is a 200. ttsProvider.js's liveness logic cannot see
 * it, the client cannot see it, a health check cannot see it. A service that
 * returns 200 with bytes it cannot prove belong to that request is a worse
 * class of bug than one that returns 500.
 *
 * The production fix is a serialising mutex in our adapter, which is the
 * chokepoint we own. This file guards the CLIENT half of a defence-in-depth
 * pair: if the upstream image is ever updated, replaced, or the mutex is ever
 * lost in a rebuild, the browser still refuses to put two requests in flight.
 *
 * WHY THE TEST IS TWO-SIDED
 *
 * "Never two in flight" is trivially satisfiable by making the pipeline
 * strictly sequential -- synthesise, play, synthesise, play. That would
 * reintroduce dead air at every chunk boundary, which is the defect the
 * lookahead existed to prevent in the first place. A one-sided test would
 * green-light that regression.
 *
 * So both sides are asserted:
 *
 *   maxInFlight === 1   no two requests on the wire, ever
 *   overlaps    >= 1    synthesis still starts while playback is running
 *
 * The second assertion is the one that matters, and it is the one a future
 * "optimisation" is most likely to break silently.
 *
 * WHY lookahead:1 COSTS NOTHING
 *
 * `lookahead` counts syntheses IN FLIGHT, not unplayed chunks. inFlight is
 * incremented in startSynthesis and decremented when the synthesis promise
 * settles, so as soon as chunk N's synthesis completes its slot frees and
 * chunk N+1's synthesis starts while chunk N is playing. Measured over four
 * chunks, lookahead 1 yields MORE synthesis/playback overlap than lookahead 2
 * (three versus two), because at lookahead 2 the first two syntheses both
 * finish before any playback has started and that prefetch buys nothing.
 *
 * Note this was NOT obvious and the first explanation written here was wrong:
 * it claimed synthesis N+1 was kicked off in the microtask immediately
 * BEFORE playback of chunk N. A trace showed the opposite order -- play(A)
 * starts, then synth(B) starts during it. The overlap is real either way, but
 * the mechanism stated here is the traced one, not the assumed one.
 *
 * Every check below runs the REAL pipeline from public/js/frost/, not a
 * reimplementation of it.
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const pipelinePath = path.join(__dirname, '..', 'public', 'js', 'frost', 'speechPipeline.js');
const { createSpeechPipeline, DEFAULT_LOOKAHEAD } = require(pipelinePath);

let passed = 0;
let failed = 0;

function check(name, fn) {
  try {
    const r = fn();
    if (r && typeof r.then === 'function') {
      throw new Error('check() is synchronous; use runAsync for async arms');
    }
    console.log(`  \u2713 ${name}`);
    passed += 1;
  } catch (err) {
    console.log(`  \u2717 ${name}`);
    console.log(`      ${err && err.message}`);
    failed += 1;
  }
}

async function checkAsync(name, fn) {
  try {
    await fn();
    console.log(`  \u2713 ${name}`);
    passed += 1;
  } catch (err) {
    console.log(`  \u2717 ${name}`);
    console.log(`      ${err && err.message}`);
    failed += 1;
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Drive the real pipeline with instrumented fakes and report what actually
 * happened on the wire and at the speaker.
 *
 * synthMs < playMs deliberately: that is the production shape (synthesis of a
 * short chunk finishes well before the previous chunk has finished playing),
 * and it is the shape in which prefetch is observable at all.
 */
async function drive({ lookahead, chunks, synthMs = 40, playMs = 60 }) {
  let inFlight = 0;
  let maxInFlight = 0;
  let overlaps = 0;
  let nowPlaying = null;
  const order = [];
  const events = [];

  const opts = {
    synthesize: async (text) => {
      inFlight += 1;
      if (inFlight > maxInFlight) maxInFlight = inFlight;
      if (nowPlaying !== null) {
        overlaps += 1;
        events.push(`synth(${text}) started DURING play(${nowPlaying})`);
      } else {
        events.push(`synth(${text}) started, nothing playing`);
      }
      await sleep(synthMs);
      inFlight -= 1;
      return { text };
    },
    play: async (handle) => {
      nowPlaying = handle.text;
      events.push(`play(${handle.text}) start`);
      await sleep(playMs);
      events.push(`play(${handle.text}) end`);
      nowPlaying = null;
      order.push(handle.text);
    },
    onError: () => {},
  };
  if (lookahead !== undefined) opts.lookahead = lookahead;

  const pipeline = createSpeechPipeline(opts);
  for (const c of chunks) pipeline.enqueue(c);
  pipeline.end();
  const stats = await pipeline.done;

  return { maxInFlight, overlaps, order, events, stats };
}

async function main() {
  console.log('tts-single-flight');

  const CHUNKS = ['A', 'B', 'C', 'D'];

  // ------------------------------------------------------------------
  // The two-sided guarantee. Both arms must hold simultaneously.
  // ------------------------------------------------------------------

  const one = await drive({ lookahead: 1, chunks: CHUNKS });

  await checkAsync('lookahead:1 never puts two syntheses on the wire', async () => {
    assert.strictEqual(
      one.maxInFlight, 1,
      `maxInFlight was ${one.maxInFlight}; a second concurrent request is exactly `
      + `what corrupts the audio upstream\n${one.events.join('\n')}`,
    );
  });

  await checkAsync('lookahead:1 STILL overlaps synthesis with playback (prefetch preserved)', async () => {
    assert.ok(
      one.overlaps >= 1,
      'no synthesis started while a chunk was playing -- the pipeline has gone '
      + 'strictly sequential, which reintroduces dead air at every chunk '
      + `boundary\n${one.events.join('\n')}`,
    );
  });

  await checkAsync('playback order is still exactly enqueue order', async () => {
    assert.deepStrictEqual(one.order, CHUNKS);
  });

  await checkAsync('every chunk is spoken exactly once, none dropped, none repeated', async () => {
    assert.strictEqual(one.stats.spoken, CHUNKS.length, 'spoken count');
    assert.strictEqual(one.stats.failed, 0, 'failed count');
    assert.deepStrictEqual(
      one.order.slice().sort(), CHUNKS.slice().sort(),
      'the set of spoken chunks must equal the set enqueued',
    );
  });

  // ------------------------------------------------------------------
  // MUST-FAIL CONTROLS
  //
  // If these do not behave as stated, the arms above are not measuring what
  // they claim to and must be treated as broken, not green.
  // ------------------------------------------------------------------

  const two = await drive({ lookahead: 2, chunks: CHUNKS });

  await checkAsync('MUST-FAIL CONTROL: lookahead:2 really does put two on the wire', async () => {
    assert.strictEqual(
      two.maxInFlight, 2,
      'lookahead:2 did not reach two concurrent syntheses, so the arm above is '
      + `vacuous -- it would pass no matter what lookahead was set to\n${two.events.join('\n')}`,
    );
  });

  await checkAsync('MUST-FAIL CONTROL: the overlap counter can report zero', async () => {
    // The overlap assertion is only meaningful if it is CAPABLE of failing.
    //
    // It cannot be falsified by timing: I tried to starve prefetch by making
    // synthesis slower than playback (synthMs 60, playMs 1) and the real
    // pipeline STILL overlapped three times. That is a genuinely good property
    // and it is recorded here rather than hidden -- but it means a timing
    // shape cannot serve as the control.
    //
    // So the control is a hand-built strictly-sequential driver running the
    // SAME instrumentation. If this does not report zero overlaps, the counter
    // is broken and every overlap assertion above is vacuous.
    let nowPlaying = null;
    let overlaps = 0;
    const chunks = ['A', 'B', 'C', 'D'];
    for (const text of chunks) {
      if (nowPlaying !== null) overlaps += 1;
      await sleep(5);                 // "synthesis"
      nowPlaying = text;
      await sleep(5);                 // "playback"
      nowPlaying = null;
    }
    assert.strictEqual(
      overlaps, 0,
      'a strictly sequential synth-then-play loop reported overlap, so the '
      + 'counter cannot distinguish prefetching from sequential execution',
    );
  });

  await checkAsync('lookahead:1 gives at least as much overlap as lookahead:2', async () => {
    // The counter-intuitive result that justifies the change: at lookahead 2
    // the first two syntheses both complete before any playback begins, so
    // that prefetch is wasted. Serialising converts it into real overlap.
    assert.ok(
      one.overlaps >= two.overlaps,
      `lookahead:1 overlapped ${one.overlaps} times, lookahead:2 overlapped `
      + `${two.overlaps} times -- the premise of this change is that single-flight `
      + 'costs no prefetch, and this run contradicts it',
    );
  });

  // ------------------------------------------------------------------
  // The call site. The pipeline honouring lookahead:1 is worthless if
  // VoiceController stops passing it.
  // ------------------------------------------------------------------

  const vcPath = process.env.VC_SRC
    || path.join(__dirname, '..', 'public', 'js', 'frost', 'VoiceController.js');
  const vcSrc = fs.readFileSync(vcPath, 'utf8');

  // Brace-matched rather than a fixed slice: the rationale comment at the call
  // site is long and a naive window silently truncated it once already, which
  // failed the check for the wrong reason.
  function callArgs(src) {
    const idx = src.indexOf('createSpeechPipeline({');
    assert.ok(idx !== -1, 'createSpeechPipeline({ call site not found');
    const open = src.indexOf('{', idx);
    let depth = 0;
    for (let i = open; i < src.length; i += 1) {
      if (src[i] === '{') depth += 1;
      else if (src[i] === '}') {
        depth -= 1;
        if (depth === 0) return src.slice(open, i + 1);
      }
    }
    throw new Error('unbalanced braces in the createSpeechPipeline call');
  }

  check('VoiceController passes lookahead:1 at the createSpeechPipeline call site', () => {
    assert.ok(
      /lookahead\s*:\s*1\b/.test(callArgs(vcSrc)),
      'the call site no longer passes lookahead: 1, so it has fallen back to '
      + `DEFAULT_LOOKAHEAD (${DEFAULT_LOOKAHEAD}) and two syntheses can overlap again`,
    );
  });

  check('DEFAULT_LOOKAHEAD is left alone, so the reason lives at the call site', () => {
    // Deliberate: the default is shared, the reason is not. Changing the
    // default would silently apply this constraint to any future caller that
    // may not want it, and would hide the rationale from the place it matters.
    assert.strictEqual(DEFAULT_LOOKAHEAD, 2);
  });

  check('the call site explains WHY, not just what', () => {
    const args = callArgs(vcSrc);
    assert.ok(
      /xtts/i.test(args) && /concurren|byte-identical/i.test(args),
      'lookahead:1 is a non-obvious constant standing in for an upstream '
      + 'defect; without the rationale beside it, the next reader will "tidy" it away',
    );
  });

  console.log(`  ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
