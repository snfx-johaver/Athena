'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { createChatStreamParser } = require('../public/js/frost/chatStream');
const { createSpeechChunker } = require('../public/js/frost/speechChunker');
const { createSpeechPipeline } = require('../public/js/frost/speechPipeline');

function sseDelta(content) {
  return `data: ${JSON.stringify({
    choices: [{ delta: { content }, index: 0, finish_reason: null }],
  })}\n\n`;
}

function splitBytes(text, widths) {
  const bytes = Buffer.from(text);
  const parts = [];
  let offset = 0;
  let index = 0;
  while (offset < bytes.length) {
    const width = widths[index % widths.length];
    parts.push(bytes.subarray(offset, Math.min(offset + width, bytes.length)));
    offset += width;
    index += 1;
  }
  return parts;
}

async function main() {
  console.log('openclaw-talk-voice-pipeline');

  const source = fs.readFileSync(path.join(__dirname, '../public/js/frost/VoiceController.js'), 'utf8');
  const nativeStart = source.indexOf('  createNativeSpeech(');
  const nativeEnd = source.indexOf('\n  // Strip markup', nativeStart);
  assert(nativeStart > 0 && nativeEnd > nativeStart, 'execute the shipped native speech and chunking methods');
  assert(source.slice(nativeStart, nativeEnd).includes('\n  _speechText() {'),
    'execute the shipped pronunciation-aware speech helper');
  const backgroundStart = source.indexOf('  _drainBackgroundSpeechQueue() {');
  const backgroundEnd = source.indexOf('\n  /**', backgroundStart);
  assert(backgroundStart > 0 && backgroundEnd > backgroundStart
    && source.slice(backgroundStart, backgroundEnd).includes('\n  interruptBackgroundSpeech() {'),
    'execute the shipped background queue and interruption dependencies');
  const browserWindow = {
    FrostSpeechChunker: { createSpeechChunker },
    FrostSpeechPipeline: { createSpeechPipeline },
    FrostSpeechText: require('../public/js/frost/speechText'),
  };
  const Controller = vm.runInNewContext(`(class {
    ${source.slice(backgroundStart, backgroundEnd)}
    ${source.slice(nativeStart, nativeEnd)}
  })`, {
    window: browserWindow,
    console,
  });
  function nativeFixture() {
    const synthesized = [];
    const played = [];
    const errors = [];
    let armed = 0;
    let resumed = 0;
    let ended = 0;
    const controller = new Controller();
    Object.assign(controller, {
      _backgroundSpeechQueue: [],
      config: { VOICE_ID: 'frost' },
      _setState() {}, _cleanForSpeech: text => text,
      _pauseTriggerSources() { armed++; }, _armHttpBargeIn() {},
      _cancelHttpBargeInMonitor() {}, _stopAudioPlayback() {},
      _afterSpeaking() { resumed++; }, _endConversation() { ended++; }, onError: error => errors.push(error),
      _synthesizeSpeech: async text => { synthesized.push(text); return { text }; },
      _playSynthesized: async handle => { played.push(handle.text); },
    });
    return { controller, synthesized, played, errors, get armed() { return armed; },
      get resumed() { return resumed; }, get ended() { return ended; } };
  }
  const tick = () => new Promise(resolve => setImmediate(resolve));
  {
    const f = nativeFixture();
    const revealed = [];
    let lateReveal;
    let finishPlayback;
    f.controller._playSynthesized = (_handle, text, _timing, onReveal) => {
      lateReveal = () => onReveal(text);
      return new Promise(resolve => { finishPlayback = resolve; });
    };
    const speech = f.controller.createNativeSpeech({ voiceInput: true, onReveal: text => revealed.push(text) });
    speech.update('A stale sentence. ');
    await tick();
    assert.equal(typeof lateReveal, 'function');
    speech.stop();
    lateReveal();
    finishPlayback();
    await tick();
    assert.deepStrictEqual(revealed, [], 'stopped native speech cannot reveal a late callback');
  }
  for (const voiceInput of [false, true]) {
    const f = nativeFixture();
    const speech = f.controller.createNativeSpeech({ voiceInput });
    speech.update('The answer is forty-two. ');
    await tick();
    assert.deepStrictEqual(f.synthesized, ['The answer is forty-two.'],
      'native text and voice must synthesize a short sentence before terminal reconciliation');
    assert.deepStrictEqual(f.played, f.synthesized, 'playback must start before final, not just synthesis');
    assert.strictEqual(f.armed, voiceInput ? 1 : 0, 'typed output must not arm microphone input');
    speech.update('The answer is forty-two. ');
    await speech.finish('The answer is forty-two. More detail only when needed.');
    await speech.finish('The answer is forty-two. More detail only when needed.');
    assert.deepStrictEqual(f.synthesized, ['The answer is forty-two.', 'More detail only when needed.'],
      'cumulative updates and final reconciliation must speak each word exactly once');
    assert.strictEqual(f.resumed, voiceInput ? 1 : 0, 'only a voice-input turn resumes recording');
    assert.deepStrictEqual(f.errors, []);
  }
  {
    const f = nativeFixture();
    const revealed = [];
    const playing = [];
    f.controller._playSynthesized = (_handle, text, _timing, onReveal) =>
      new Promise(resolve => playing.push({ text, onReveal, resolve }));
    const speech = f.controller.createNativeSpeech({ voiceInput: false, onReveal: text => revealed.push(text) });
    speech.update('The first sentence is ready. ');
    await tick();
    assert.equal(playing.length, 1, 'typed output reaches the first playback');
    assert.deepStrictEqual(revealed, [], 'typed text waits for playback');
    speech.update('The first sentence is ready. The second sentence follows.');
    playing[0].onReveal(playing[0].text);
    assert.deepStrictEqual(revealed, ['The first sentence is ready.']);
    const completion = speech.finish('The first sentence is ready. The second sentence follows.');
    playing[0].resolve();
    await tick();
    assert.equal(playing.length, 2, 'the second typed chunk waits for the first playback');
    assert.deepStrictEqual(revealed, ['The first sentence is ready.']);
    playing[1].onReveal(playing[1].text);
    playing[1].resolve();
    await completion;
    assert.deepStrictEqual(revealed, ['The first sentence is ready.', 'The second sentence follows.']);
    assert.equal(f.armed, 0, 'typed synchronization does not acquire the microphone');
    assert.equal(f.resumed, 0, 'typed synchronization does not resume a voice conversation');
  }
  {
    const f = nativeFixture();
    const revealed = [];
    f.controller._cleanForSpeech = text => text.replace(/\*\*/g, '');
    f.controller._playSynthesized = async (_handle, text, _timing, onReveal) => onReveal(text);
    const speech = f.controller.createNativeSpeech({ voiceInput: true, onReveal: text => revealed.push(text) });
    speech.update('A **formatted** sentence. ');
    await speech.finish('A **formatted** sentence.');
    assert.deepStrictEqual(f.synthesized, ['A formatted sentence.']);
    assert.deepStrictEqual(revealed, ['A **formatted** sentence.'],
      'speech cleanup must not remove formatting from the displayed answer');
  }
  {
    const f = nativeFixture();
    const text = 'STT API HTTPS. '.repeat(40);
    const speech = f.controller.createNativeSpeech();
    speech.update(text);
    await speech.finish(text);
    assert(f.synthesized.length > 1, 'expanded technical text must use multiple bounded clips');
    assert(f.synthesized.every(chunk => f.controller._speechText().sanitizeForSpeech(chunk).length <= 220),
      'native readouts must measure the actual expanded Frost pronunciation');
    assert.deepStrictEqual(f.errors, []);
  }
  {
    const f = nativeFixture();
    const speech = f.controller.createNativeSpeech();
    speech.update('The answer is forty-two. ');
    await speech.finish('The answer is forty-two.');
    assert.deepStrictEqual(f.errors, [], 'trimming final whitespace is not a revised answer');
    assert.deepStrictEqual(f.synthesized, ['The answer is forty-two.']);
  }
  {
    const f = nativeFixture();
    const speech = f.controller.createNativeSpeech();
    f.controller._synthesizeSpeech = async text => {
      if (f.synthesized.length) assert.strictEqual(f.controller._ttsProviderPin, 'fixture-local',
        'A corrected final reply must keep the voice already selected for this answer');
      f.controller._ttsProviderPin = 'fixture-local';
      f.synthesized.push(text);
      return { text };
    };
    speech.update('The initial spoken answer. ');
    await tick();
    speech.update('The revised answer.');
    await speech.finish('The confirmed corrected answer.');
    assert.deepStrictEqual(f.synthesized, ['The initial spoken answer.', 'The confirmed corrected answer.']);
    assert.strictEqual(f.errors.length, 1);
  }
  {
    const f = nativeFixture();
    const speech = f.controller.createNativeSpeech();
    speech.update('A preliminary draft');
    speech.update('The revised answer. ');
    speech.update('The revised answer. More detail.');
    assert.deepStrictEqual(f.synthesized, [], 'Discarded typed previews must not be queued again');
    await speech.finish('The confirmed final answer.');
    assert.deepStrictEqual(f.synthesized, ['The confirmed final answer.'],
      'A revised typed reply must speak the confirmed final instead of remaining silent');
    await speech.finish('The confirmed final answer.');
    assert.strictEqual(f.synthesized.length, 1, 'Terminal reconciliation cannot repeat revised read-aloud');
    assert.strictEqual(f.errors.length, 1, 'Revision is reported once, not silently replayed');
    assert.strictEqual(f.armed, 0, 'Typed revisions never acquire microphone input');
  }
  {
    const f = nativeFixture();
    const speech = f.controller.createNativeSpeech();
    speech.update('A preliminary draft');
    speech.update('The revised answer.');
    f.controller.stopNativeSpeech();
    await speech.finish('A cancelled final answer must not play.');
    assert.deepStrictEqual(f.synthesized, [], 'Final reconciliation cannot revive a cancelled revision');
  }
  {
    const f = nativeFixture();
    const speech = f.controller.createNativeSpeech({ voiceInput: true });
    speech.update('The answer is forty-two. ');
    await tick();
    speech.update('A revised answer replaces the draft.');
    speech.update('A revised answer replaces the draft. More text.');
    await speech.finish('A revised answer replaces the draft. More text.');
    assert.strictEqual(f.errors.length, 1, 'a revised spoken prefix must be surfaced, not silently replayed');
    assert.deepStrictEqual(f.synthesized, ['The answer is forty-two.']);
    assert.strictEqual(f.ended, 1, 'a revised answer returns to wake mode without opening a follow-up');
  }
  {
    const f = nativeFixture();
    const speech = f.controller.createNativeSpeech();
    speech.update('Buffered');
    speech.stop();
    speech.update('Buffered words must not play.');
    await speech.finish('Buffered words must not play.');
    assert.deepStrictEqual(f.synthesized, [], 'reconnect or cancellation discards unsaid text');
    const stale = f.controller.createNativeSpeech();
    f.controller._speechGeneration = 1;
    stale.update('An interrupted response must never play.');
    await stale.finish('An interrupted response must never play.');
    assert.deepStrictEqual(f.synthesized, [], 'late terminal callbacks cannot revive an interrupted turn');
    const old = f.controller.createNativeSpeech({ voiceInput: true });
    old.update('An older buffered response');
    const next = f.controller.createNativeSpeech();
    await old.finish('An older buffered response must not resume.');
    await next.finish('The new response plays.');
    assert.deepStrictEqual(f.synthesized, ['The new response plays.'],
      'a new native response retires an older playback owner');
    assert.strictEqual(f.resumed, 0, 'an older terminal cannot resume the microphone over its replacement');
    f.controller.stopNativeSpeech();
    assert.strictEqual(f.controller._nativeSpeech, null, 'conversation changes release the playback owner');
  }
  {
    const f = nativeFixture();
    let releasePlayback;
    f.controller._playSynthesized = () => new Promise(resolve => { releasePlayback = resolve; });
    const speech = f.controller.createNativeSpeech({ voiceInput: true });
    speech.update('The answer is forty-two. ');
    await tick();
    let finished = false;
    const completion = speech.finish('The answer is forty-two.').then(() => { finished = true; });
    await tick();
    assert.strictEqual(finished, false, 'voice turn completion must wait for actual playback');
    releasePlayback();
    await completion;
    assert.strictEqual(f.resumed, 1);
  }
  {
    const chunkerApi = browserWindow.FrostSpeechChunker;
    browserWindow.FrostSpeechChunker = null;
    try {
      const f = nativeFixture();
      const speech = f.controller.createNativeSpeech();
      let releasePlayback;
      let options;
      f.controller.speak = (_text, inputOptions) => {
        options = inputOptions;
        return new Promise(resolve => { releasePlayback = resolve; });
      };
      const completion = speech.finish('A buffered fallback answer.');
      assert.equal(options.voiceInput, false, 'buffered typed playback must not acquire microphone authority');
      f.controller.stopNativeSpeech();
      const generation = f.controller._speechGeneration;
      assert.equal(generation, 1, 'stopping buffered playback invalidates any late TTS result');
      speech.stop();
      assert.equal(f.controller._speechGeneration, generation, 'repeated fallback cleanup cannot invalidate a new owner');
      releasePlayback();
      await completion;
    } finally {
      browserWindow.FrostSpeechChunker = chunkerApi;
    }
  }

  const synthesized = [];
  const played = [];
  const chunker = createSpeechChunker();
  const pipeline = createSpeechPipeline({
    lookahead: 1,
    synthesize: async (text) => {
      synthesized.push(text);
      return { text };
    },
    play: async (handle) => {
      played.push(handle.text);
    },
  });
  const parser = createChatStreamParser({
    onDelta: (text) => {
      for (const chunk of chunker.push(text)) pipeline.enqueue(chunk);
    },
  });

  for (const part of splitBytes(sseDelta('Hallo daar. '), [1, 2, 5, 3])) {
    parser.push(part);
  }
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepStrictEqual(
    synthesized,
    ['Hallo daar.'],
    'the first complete sentence must reach TTS before the agent finishes'
  );

  const tail = sseDelta('Dit is de tweede zin.')
    + 'data: {"choices":[{"delta":{},"index":0,"finish_reason":"stop"}]}\n\n'
    + 'data: [DONE]\n\n';
  for (const part of splitBytes(tail, [4, 1, 7, 2])) parser.push(part);
  parser.finish();
  for (const chunk of chunker.flush()) pipeline.enqueue(chunk);
  pipeline.end();
  await pipeline.done;

  assert.strictEqual(parser.done, true);
  assert.deepStrictEqual(synthesized, ['Hallo daar.', 'Dit is de tweede zin.']);
  assert.deepStrictEqual(played, synthesized);

  const failed = createChatStreamParser({ onDelta: () => {} });
  const failureFrame = `data: ${JSON.stringify({
    error: 'OpenClaw Talk failed',
    reason: 'timeout',
    provider: 'openclaw-talk',
  })}\n\n`;
  assert.throws(
    () => {
      for (const part of splitBytes(failureFrame, [2, 3, 1])) failed.push(part);
    },
    (error) => (
      error.message === 'OpenClaw Talk failed'
      && error.reason === 'timeout'
      && error.provider === 'openclaw-talk'
    ),
    'a terminal Gateway failure after partial output must not look successful'
  );

  const truncated = createChatStreamParser({ onDelta: () => {} });
  truncated.push(sseDelta('Dit antwoord is afgebroken.'));
  assert.throws(
    () => truncated.finish(),
    (error) => (
      error.message === 'Chat stream ended before completion'
      && error.reason === 'incomplete_stream'
    ),
    'a transport close without [DONE] must not look like a completed answer'
  );

  const empty = createChatStreamParser({ provider: 'hermes', onDelta: () => {} });
  empty.push('data: {"choices":[{"delta":{"role":"assistant"}}]}\n\ndata: [DONE]\n\n');
  assert.throws(
    () => empty.finish(),
    error => error
      && error.reason === 'empty_response'
      && error.provider === 'hermes',
    'a syntactically complete stream with no content must fail honestly',
  );

  console.log('  ok  Gateway SSE reaches sentence TTS before final');
  console.log('  ok  split network frames are reassembled');
  console.log('  ok  streamed terminal failures remain explicit');
  console.log('  ok  truncated streams remain explicit');
  console.log('  ok  native typed and voice previews play before final without duplication');
  console.log('  ok  native revisions, interruption and playback ownership remain bounded');
  console.log('\nAll voice pipeline checks passed');
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
