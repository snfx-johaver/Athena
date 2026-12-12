'use strict';

// Tests for the TTS pipeline.
//
// There is no browser, no audio device and no way to hear the output in this
// environment, so `synthesize` and `play` are injected and faked. That is the
// entire reason the module is shaped this way: the logic that decides ordering,
// overlap and interruption is verified here, and the parts that genuinely
// cannot be verified (fetch, HTMLAudioElement) are kept too small to hide a bug.
//
// Run: node tests/speech-pipeline.js

const assert = require('assert');
const { createSpeechPipeline } = require('../public/js/frost/speechPipeline');

function test(name, fn) {
  return Promise.resolve()
    .then(fn)
    .then(() => console.log('  \u2713 ' + name))
    .catch((err) => {
      console.log('  \u2717 ' + name);
      console.log('      ' + (err && err.message));
      process.exitCode = 1;
    });
}

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// A controllable fake of the browser side.
function fakes(options) {
  const opts = options || {};
  const events = [];
  const synthDelay = opts.synthDelay || 10;
  const playDelay = opts.playDelay || 10;
  return {
    events,
    synthesize: async (text) => {
      events.push('synth:start:' + text);
      await wait(synthDelay);
      if (opts.failSynthFor && opts.failSynthFor.includes(text)) {
        events.push('synth:fail:' + text);
        throw new Error('synthesis failed for ' + text);
      }
      events.push('synth:done:' + text);
      return { text };
    },
    play: async (handle) => {
      events.push('play:start:' + handle.text);
      await wait(playDelay);
      if (opts.failPlayFor && opts.failPlayFor.includes(handle.text)) {
        events.push('play:fail:' + handle.text);
        throw new Error('playback failed for ' + handle.text);
      }
      events.push('play:done:' + handle.text);
    },
  };
}

function playOrder(events) {
  return events.filter((e) => e.startsWith('play:start:')).map((e) => e.slice(11));
}

async function main() {
  await test('stop disposes both prefetched and still-synthesizing handles exactly once', async () => {
    const disposed = [];
    let finishPlayback;
    let finishSynthesis;
    const pipeline = createSpeechPipeline({
      lookahead: 2,
      synthesize: text => text === 'pending'
        ? new Promise(resolve => { finishSynthesis = () => resolve(text); }) : Promise.resolve(text),
      play: () => new Promise(resolve => { finishPlayback = resolve; }),
      dispose: handle => disposed.push(handle),
    });
    pipeline.enqueue('playing');
    pipeline.enqueue('prefetched');
    pipeline.enqueue('pending');
    await wait(0);
    pipeline.stop();
    finishPlayback();
    finishSynthesis();
    await pipeline.done;
    await wait(0);
    assert.deepEqual(disposed.sort(), ['pending', 'prefetched']);
  });
  console.log('speech-pipeline');

  await test('requires synthesize and play', () => {
    assert.throws(() => createSpeechPipeline({}), TypeError);
    assert.throws(() => createSpeechPipeline({ synthesize: () => {} }), TypeError);
  });

  await test('plays a single chunk', async () => {
    const f = fakes();
    const p = createSpeechPipeline(f);
    p.enqueue('one');
    p.end();
    const result = await p.done;
    assert.deepStrictEqual(playOrder(f.events), ['one']);
    assert.strictEqual(result.spoken, 1);
  });

  await test('PLAYBACK IS STRICTLY IN ORDER', async () => {
    // Synthesis overlaps; playback must not. Out-of-order speech would be far
    // worse than the latency this whole mechanism exists to remove.
    const f = fakes();
    const p = createSpeechPipeline(f);
    ['first', 'second', 'third', 'fourth'].forEach((t) => p.enqueue(t));
    p.end();
    await p.done;
    assert.deepStrictEqual(playOrder(f.events), ['first', 'second', 'third', 'fourth']);
  });

  await test('order holds when chunks arrive while playing', async () => {
    // The real case: chunk 2 is produced by the model while chunk 1 is playing.
    const f = fakes({ synthDelay: 5, playDelay: 30 });
    const p = createSpeechPipeline(f);
    p.enqueue('a');
    await wait(10);
    p.enqueue('b');
    await wait(10);
    p.enqueue('c');
    p.end();
    await p.done;
    assert.deepStrictEqual(playOrder(f.events), ['a', 'b', 'c']);
  });

  await test('SYNTHESIS OVERLAPS PLAYBACK', async () => {
    // The actual speedup. If synthesis for chunk 2 only starts after chunk 1
    // finishes playing, the pipeline is pointless -- it would be the old serial
    // behaviour with extra steps.
    const f = fakes({ synthDelay: 5, playDelay: 50 });
    const p = createSpeechPipeline(f);
    p.enqueue('one');
    p.enqueue('two');
    p.end();
    await p.done;
    const synthTwo = f.events.indexOf('synth:start:two');
    const playOneDone = f.events.indexOf('play:done:one');
    assert.ok(synthTwo !== -1 && playOneDone !== -1);
    assert.ok(synthTwo < playOneDone,
      'synthesis of the second chunk must start before the first finishes playing');
  });

  await test('lookahead bounds concurrent synthesis', async () => {
    // Without a ceiling, a long answer opens one request per sentence at once
    // and can overwhelm the TTS service -- turning a latency fix into an outage.
    let concurrent = 0;
    let peak = 0;
    const p = createSpeechPipeline({
      lookahead: 2,
      synthesize: async (text) => {
        concurrent += 1;
        peak = Math.max(peak, concurrent);
        await wait(20);
        concurrent -= 1;
        return { text };
      },
      play: async () => { await wait(5); },
    });
    for (let i = 0; i < 10; i += 1) p.enqueue('chunk' + i);
    p.end();
    await p.done;
    assert.ok(peak <= 2, `peak concurrency was ${peak}, expected at most 2`);
  });

  await test('a failed synthesis skips that chunk and continues', async () => {
    // Losing one sentence is bad. Losing the rest of the answer is worse.
    const f = fakes({ failSynthFor: ['two'] });
    const errors = [];
    const p = createSpeechPipeline({ ...f, onError: (e, t) => errors.push(t) });
    ['one', 'two', 'three'].forEach((t) => p.enqueue(t));
    p.end();
    const result = await p.done;
    assert.deepStrictEqual(playOrder(f.events), ['one', 'three']);
    assert.strictEqual(result.spoken, 2);
    assert.strictEqual(result.failed, 1);
    assert.deepStrictEqual(errors, ['two']);
  });

  await test('a failed playback also continues', async () => {
    const f = fakes({ failPlayFor: ['two'] });
    const p = createSpeechPipeline(f);
    ['one', 'two', 'three'].forEach((t) => p.enqueue(t));
    p.end();
    const result = await p.done;
    assert.ok(f.events.includes('play:done:three'), 'the answer must carry on');
    assert.strictEqual(result.failed, 1);
  });

  await test('a synthesis failure never becomes an unhandled rejection', async () => {
    // Queued promises that reject are a real hazard: the rejection surfaces
    // later, far from the cause, and in a browser it reaches window.onerror.
    const seen = [];
    const handler = (err) => seen.push(err);
    process.on('unhandledRejection', handler);
    const f = fakes({ failSynthFor: ['b', 'c'] });
    const p = createSpeechPipeline({ ...f, lookahead: 4 });
    ['a', 'b', 'c', 'd'].forEach((t) => p.enqueue(t));
    p.end();
    await p.done;
    await wait(30);
    process.removeListener('unhandledRejection', handler);
    assert.deepStrictEqual(seen, [], 'a queued rejection escaped');
  });

  await test('STOP MEANS STOP, INCLUDING WORK ALREADY IN FLIGHT', async () => {
    // The interruption path. If a chunk synthesised before stop() still plays
    // afterwards, the user cut Frost off and Frost kept talking.
    const f = fakes({ synthDelay: 5, playDelay: 40 });
    const p = createSpeechPipeline(f);
    ['one', 'two', 'three'].forEach((t) => p.enqueue(t));
    await wait(20); // 'one' is playing, 'two' is synthesised and waiting
    p.stop();
    await p.done;
    await wait(80); // well past when 'two' would have played
    const played = playOrder(f.events);
    assert.deepStrictEqual(played, ['one'], `spoke after stop(): ${JSON.stringify(played)}`);
  });

  await test('stop before anything plays plays nothing', async () => {
    const f = fakes();
    const p = createSpeechPipeline(f);
    p.enqueue('one');
    p.stop();
    await p.done;
    await wait(40);
    assert.deepStrictEqual(playOrder(f.events), []);
  });

  await test('enqueue after stop is refused', async () => {
    const f = fakes();
    const p = createSpeechPipeline(f);
    p.stop();
    assert.strictEqual(p.enqueue('late'), false);
    await p.done;
    await wait(20);
    assert.deepStrictEqual(playOrder(f.events), []);
  });

  await test('enqueue after end is refused', async () => {
    const f = fakes();
    const p = createSpeechPipeline(f);
    p.enqueue('one');
    p.end();
    assert.strictEqual(p.enqueue('two'), false, 'the answer was already finished');
    await p.done;
    assert.deepStrictEqual(playOrder(f.events), ['one']);
  });

  await test('stop is idempotent', async () => {
    const f = fakes();
    const p = createSpeechPipeline(f);
    p.enqueue('one');
    p.stop(); p.stop(); p.stop();
    await p.done;
    assert.strictEqual(p.isStopped, true);
  });

  await test('end with nothing enqueued resolves', async () => {
    // The empty-answer case. If this hangs, the voice loop never returns to
    // listening and Frost is simply dead until the page is reloaded.
    const f = fakes();
    const p = createSpeechPipeline(f);
    p.end();
    const result = await Promise.race([p.done, wait(500).then(() => 'TIMEOUT')]);
    assert.notStrictEqual(result, 'TIMEOUT', 'end() with an empty queue must resolve');
    assert.strictEqual(result.spoken, 0);
  });

  await test('empty and whitespace chunks are refused', async () => {
    const f = fakes();
    const p = createSpeechPipeline(f);
    assert.strictEqual(p.enqueue(''), false);
    assert.strictEqual(p.enqueue('   '), false);
    assert.strictEqual(p.enqueue(null), false);
    assert.strictEqual(p.enqueue(42), false);
    p.end();
    await p.done;
    assert.deepStrictEqual(playOrder(f.events), [], 'no wasted TTS requests');
  });

  await test('text is trimmed before synthesis', async () => {
    const f = fakes();
    const p = createSpeechPipeline(f);
    p.enqueue('  spaced out  ');
    p.end();
    await p.done;
    assert.ok(f.events.includes('synth:start:spaced out'));
  });

  await test('a throwing onError listener does not break the pipeline', async () => {
    const f = fakes({ failSynthFor: ['two'] });
    const p = createSpeechPipeline({
      ...f,
      onError: () => { throw new Error('listener exploded'); },
    });
    ['one', 'two', 'three'].forEach((t) => p.enqueue(t));
    p.end();
    await p.done;
    assert.deepStrictEqual(playOrder(f.events), ['one', 'three']);
  });

  await test('done resolves exactly once', async () => {
    const f = fakes();
    const p = createSpeechPipeline(f);
    p.enqueue('one');
    p.end();
    const a = await p.done;
    const b = await p.done;
    assert.strictEqual(a, b, 'done must be a stable settled promise');
  });

  await test('a long answer plays every chunk in order', async () => {
    const f = fakes({ synthDelay: 2, playDelay: 3 });
    const p = createSpeechPipeline({ ...f, lookahead: 3 });
    const chunks = Array.from({ length: 25 }, (_, i) => 's' + i);
    chunks.forEach((c) => p.enqueue(c));
    p.end();
    const result = await p.done;
    assert.deepStrictEqual(playOrder(f.events), chunks);
    assert.strictEqual(result.spoken, 25);
  });

  if (process.exitCode) console.log('\nspeech-pipeline: FAILED');
  else console.log('\nspeech-pipeline: all checks passed');
}

main();
