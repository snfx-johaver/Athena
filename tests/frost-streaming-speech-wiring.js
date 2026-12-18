'use strict';

// Structural guards for the streaming-speech wiring in VoiceController.
//
// VoiceController is a browser ES module that needs getUserMedia, MediaRecorder,
// WebSocket and HTMLAudioElement. It cannot be executed here, and there is no
// microphone or audio output to test it against even if it could be. The
// decision logic was therefore pushed into speechChunker.js and
// speechPipeline.js, which are tested properly; this file checks the remaining
// risk, which is that those modules are correct but no longer WIRED -- a
// regression that would silently restore the old serial behaviour with no test
// failing anywhere.
//
// Run: node tests/frost-streaming-speech-wiring.js

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const vcPath = path.join(__dirname, '..', 'public', 'js', 'frost', 'VoiceController.js');
const raw = fs.readFileSync(vcPath, 'utf8');
// Comments stripped: the assertions are about code, and the explanatory
// comments here necessarily mention the very things being checked for.
const src = raw.split('\n').filter((l) => !l.trim().startsWith('//')).join('\n');
const indexHtml = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');

function test(name, fn) {
  try { fn(); console.log('  \u2713 ' + name); }
  catch (err) { console.log('  \u2717 ' + name); console.log('      ' + err.message); process.exitCode = 1; }
}

const pending = [];
function asyncTest(name, fn) { pending.push({ name, fn }); }

console.log('frost-streaming-speech-wiring');

test('voice chat timing brackets the HTTP pre-request and response boundary', () => {
  assert.match(src, /if \(timing\) this\._markVoiceTiming\(timing, 'chat_request_started'\);/,
    'chat request start is not logged before the HTTP call');
  assert.match(src, /if \(timing\) this\._markVoiceTiming\(timing, 'chat_response_started'\);/,
    'chat response start is not logged after the HTTP call');
  assert.match(src, /if \(timing\) \{\s*this\._markVoiceTiming\(timing, 'llama_durations'/,
    'prompt and generation durations are not retained in the voice timing stream');
});

test('long text readouts reuse the bounded pipeline without rewriting visible text', () => {
  assert.match(src, /!wakeTrace && !voiceInput && !syncText && text\.length > 220/);
  assert.match(src, /const handle = this\._createStreamingSpeech\(\{ voiceInput: false, confirmPlayback, isCurrent, language \}\)/);
  assert.match(src, /handle\.feed\(text\);\s*const completed = await handle\.finish\(\);/);
  assert.match(src, /if \(confirmPlayback\) return completed === true/,
    'confirmed readouts must retain the measured playback result');
  const frost = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'frost', 'Frost.js'), 'utf8');
  assert.match(frost, /const clean = voiceController\._cleanForSpeech\(e\.detail\.text\)/,
    'text readouts must reuse the same numeric-comparison-safe markup cleaner');
});

asyncTest('a long readout starts a phrase early and finishes in order without microphone effects', async () => {
  const vm = require('vm');
  const bodyStart = raw.indexOf('export class VoiceController');
  assert(bodyStart >= 0, 'the real controller class must be found');
  const context = {
    console: { log() {}, warn() {}, error() {} },
    window: {
      FrostSpeechText: require('../public/js/frost/speechText'),
      FrostSpeechChunker: require('../public/js/frost/speechChunker'),
      FrostSpeechPipeline: require('../public/js/frost/speechPipeline'),
    },
  };
  vm.createContext(context);
  const Controller = vm.runInContext(raw.slice(bodyStart).replace('export class', 'class')
    + '\nVoiceController;', context);
  const controller = Object.create(Controller.prototype);
  controller.config = { VOICE_ID: 'frost' };
  controller._setState = () => {};
  controller._pauseTriggerSources = () => { throw new Error('text readout claimed microphone'); };
  controller._armHttpBargeIn = () => { throw new Error('text readout armed barge-in'); };
  const synthesized = [];
  const played = [];
  controller._synthesizeSpeech = async text => { synthesized.push(text); return { text }; };
  controller._playSynthesized = async handle => { played.push(handle.text); };
  const text = 'Your report is ready. ' + 'The API costs $1,234.56 and 3 < 5. '.repeat(16).trim();
  await controller.speak(text, { voiceInput: false });
  assert(synthesized.length > 1, 'must synthesize bounded phrases, not one complete answer');
  assert(synthesized[0].length < 64, 'first phrase must start without the complete report');
  assert.deepStrictEqual(played, synthesized);
  assert.strictEqual(played.join(' ').replace(/\s+/g, ' '), text);
  assert.strictEqual(controller._activeSpeech, null, 'completed pipeline must release its handle');
});

asyncTest('voice timing records actual playback and native deltas once without retaining content', async () => {
  const vm = require('vm');
  const queued = [];
  const logs = [];
  let audio;
  class FakeAudio {
    constructor() { audio = this; this.listeners = {}; }
    addEventListener(name, callback) { this.listeners[name] = callback; }
    play() { return Promise.resolve(); }
  }
  const context = {
    Audio: FakeAudio,
    URL: { revokeObjectURL() {} },
    CustomEvent: class CustomEvent { constructor(type, options) { this.type = type; this.detail = options.detail; } },
    console: { log: (...args) => logs.push(args), warn() {}, error() {} },
    performance: { now: () => 110 },
    setTimeout: fn => queued.push(fn),
    window: { dispatchEvent: event => logs.push(['event', event]), snfxCsrfFetch: async () => ({ ok: true }) },
  };
  vm.createContext(context);
  const Controller = vm.runInContext(raw.slice(raw.indexOf('export class VoiceController'))
    .replace('export class', 'class') + '\nVoiceController;', context);
  const controller = Object.create(Controller.prototype);
  controller._backgroundSpeechQueue = [];
  controller.onError = () => {};
  const timing = { id: 'turn-1', start: 100, endOfSpeechAt: 100, events: new Set() };
  controller._markVoiceTiming(timing, 'recording_ended');
  controller._markVoiceTiming(timing, 'transcript_ready');
  const playback = controller._playSynthesized({ url: 'blob:fixture', blob: { size: 1 } }, null, timing);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(timing.events.has('first_audio_played'), false, 'play() alone is not playback');
  audio.listeners.playing();
  audio.listeners.playing();
  audio.onended();
  await playback;
  const interruptedTiming = { id: 'interrupted', start: 100, endOfSpeechAt: 100, events: new Set() };
  const interruptedPlayback = controller._playSynthesized({ url: 'blob:fixture', blob: { size: 1 } }, null, interruptedTiming);
  await new Promise(resolve => setImmediate(resolve));
  audio.paused = true;
  audio.listeners.playing();
  audio.onended();
  await interruptedPlayback;
  assert.equal(interruptedTiming.events.has('first_audio_played'), false);
  controller._createStreamingSpeech = () => ({ feed() {}, stop() {}, finish: async () => {} });
  const native = controller.createNativeSpeech({ voiceInput: true, timing });
  native.modelDelta('12345678-1234-1234-1234-123456789abc');
  native.modelDelta();
  native.stop();
  native.modelDelta();
  queued.forEach(fn => fn());
  const records = logs.filter(row => row[0] === '[Frost] voice timing').map(row => row[1]);
  assert.deepStrictEqual(records.map(row => row.event),
    ['recording_ended', 'transcript_ready', 'first_audio_played', 'llama_durations', 'first_model_token']);
  assert(records.every(row => row.turn === 'turn-1'));
  assert.equal(records.find(row => row.event === 'llama_durations').prompt_ms, 'unavailable');
  assert.equal(records.find(row => row.event === 'first_model_token').nativeRun, '12345678-1234-1234-1234-123456789abc');
  assert(records.every(row => row.clock === 'browser'));
  assert(!JSON.stringify(records).includes('blob:fixture'));
  assert.equal(logs.filter(row => row[0] === 'event' && row[1].type !== 'frost:audio-event')
    .every(row => row[1].type === 'frost:voice-timing'), true);
  context.console.log = () => { throw new Error('logger failed'); };
  controller._markVoiceTiming({ id: 'turn-2', start: 100, events: new Set() }, 'recording_ended');
  assert.doesNotThrow(() => queued.at(-1)());
});

asyncTest('native speech correlates eligible chunks and TTS requests without changing sentence order', async () => {
  const vm = require('vm'), queued = [], logs = [], requests = [], played = [];
  const context = {
    console: { log: (...args) => logs.push(args), warn() {}, error() {} },
    performance: { now: () => 120 }, setTimeout: fn => queued.push(fn),
    window: {
      FrostSpeechText: require('../public/js/frost/speechText'),
      FrostSpeechChunker: require('../public/js/frost/speechChunker'),
      FrostSpeechPipeline: require('../public/js/frost/speechPipeline'),
    },
  };
  vm.createContext(context);
  const Controller = vm.runInContext(raw.slice(raw.indexOf('export class VoiceController'))
    .replace('export class', 'class') + '\nVoiceController;', context);
  const controller = Object.create(Controller.prototype);
  controller._backgroundSpeechQueue = [];
  controller.config = { VOICE_ID: 'frost' };
  for (const name of ['_setState', '_pauseTriggerSources', '_armHttpBargeIn', '_cancelHttpBargeInMonitor', '_afterSpeaking']) {
    controller[name] = () => {};
  }
  controller._synthesizeSpeech = async (text, latency) => { requests.push({ text, latency }); return { text }; };
  controller._playSynthesized = async handle => { played.push(handle.latency.chunk); };
  const timing = { id: 'mivrmg00-abcdefgh', start: 100, events: new Set() };
  const speech = controller.createNativeSpeech({ voiceInput: true, timing });
  speech.modelDelta('12345678-1234-1234-1234-123456789abc');
  const text = 'First private phrase. Second private phrase.';
  speech.update(text);
  await speech.finish(text);
  queued.forEach(fn => fn());
  assert.deepStrictEqual(requests.map(row => row.text), ['First private phrase.', 'Second private phrase.']);
  assert.deepStrictEqual(played, [1, 2]);
  assert(requests.every(row => row.latency.turn === timing.id && row.latency.nativeRun === timing.nativeRun));
  const records = logs.map(row => row[1]);
  for (const event of ['first_model_token', 'first_answer_text', 'first_speech_chunk_eligible', 'first_tts_enqueue', 'tts_requested_1', 'tts_requested_2']) {
    assert.equal(records.filter(row => row.event === event).length, 1, event);
  }
  assert.doesNotMatch(JSON.stringify(records), /private phrase/);
  requests.length = 0; logs.length = 0; queued.length = 0;
  const finalTiming = { id: 'mivrmg01-abcdefgh', start: 100, events: new Set() };
  const finalOnly = controller.createNativeSpeech({ voiceInput: true, timing: finalTiming });
  finalOnly.bindRun('12345678-1234-1234-1234-123456789abc');
  finalOnly.update('Final-only private phrase.');
  await finalOnly.finish('Final-only private phrase.');
  queued.forEach(fn => fn());
  assert.equal(finalTiming.events.has('first_model_token'), false, 'binding a run must not manufacture a model delta');
  assert.equal(requests[0].latency.nativeRun, '12345678-1234-1234-1234-123456789abc');
  assert.equal(requests[0].latency.turn, finalTiming.id);
  assert(!logs.some(row => row[1].event === 'first_model_token'));
});

test('THE ANSWER IS NO LONGER BUFFERED BEFORE SPEAKING', () => {
  // The defect. The old code accumulated the entire response, cleaned it, then
  // called speak() once -- so the user waited for the whole answer to generate
  // AND the whole answer to synthesise before hearing anything.
  assert.doesNotMatch(src, /await this\.speak\(clean,\s*this\.conversationActive/,
    'the whole-answer speak() call must be gone; that is the serial path');
});

test('streamed deltas are fed to the speech pipeline', () => {
  assert.match(src, /speech\.feed\(content\)/,
    'each streamed delta must reach the chunker as it arrives');
});

test('voice synthesis starts at each complete sentence while retaining the provider ceiling', () => {
  const { createSpeechChunker } = require('../public/js/frost/speechChunker');
  const options = src.match(/const chunker = chunkerApi\.createSpeechChunker\(\{([^}]+)\}\)/);
  assert(options, 'voice must configure phrase grouping at the real call site');
  const vm = require('vm');
  const speechText = require('../public/js/frost/speechText');
  const settings = vm.runInNewContext('({' + options[1] + '})', {
    voiceInput: true,
    speechText: { sanitizeForSpeech: text => speechText.sanitizeForSpeech(text, { pronunciation: true }) },
  });
  const text = 'Of course. I can help with that. Let me check the details first. '
    + 'The weather is clear tonight. It should stay dry until tomorrow morning. '
    + 'You can leave the windows open for a while. Close them before you go to bed.';
  function collect(config, deltaSize) {
    const chunker = createSpeechChunker(config);
    const chunks = [];
    for (let i = 0; i < text.length; i += deltaSize) chunks.push(...chunker.push(text.slice(i, i + deltaSize)));
    chunks.push(...chunker.flush());
    assert.equal(chunks.join(' ').replace(/\s+/g, ' '), text);
    return chunks;
  }
  for (const deltaSize of [1, 7, text.length]) {
    const chunks = collect(settings, deltaSize);
    assert.equal(chunks[0], 'Of course.', 'the first complete sentence must not wait for another');
    assert(chunks.every(chunk => chunk.length <= 220), 'provider ceiling must remain enforced');
  }
  const chunker = createSpeechChunker(settings);
  assert.deepEqual(chunker.push('Of course. '), ['Of course.'], 'short complete sentences are sent immediately');
  const first = chunker.push('I can help with that. Let me check the details first. The weather is clear tonight. ');
  assert.equal(first.length, 3, 'each complete sentence must be queued before the complete answer');
  assert.equal([...first, ...chunker.flush()].join(' '),
    'I can help with that. Let me check the details first. The weather is clear tonight.',
    'emitted and buffered phrases must preserve every word exactly once');
  const short = createSpeechChunker(settings);
  assert.deepEqual(short.push('The answer is forty-two. '), ['The answer is forty-two.'],
    'a short factual answer must reach synthesis before the terminal event');
  short.reset();
  short.push('All done.');
  assert.deepEqual(short.flush(), ['All done.'], 'short complete answers must still be spoken');
  const stopped = createSpeechChunker(settings);
  stopped.push('Of course. ');
  stopped.reset();
  assert.deepEqual(stopped.flush(), [], 'interruption must discard buffered phrase text');
});

test('SSE frames are reassembled by the tested stream parser', () => {
  assert.match(src, /FrostChatStream/);
  assert.match(src, /createChatStreamParser\(/);
  assert.match(src, /parser\.push\(value\)/);
  assert.match(src, /parser\.finish\(\)/);
});

test('the stream is closed and awaited', () => {
  assert.match(src, /await speech\.finish\(\)/,
    'the turn must wait for playback to finish before moving on');
});

test('synthesis and playback are separable', () => {
  // The pipeline can only overlap them if they are distinct operations.
  assert.match(src, /_synthesizeSpeech\(text, latency = null, language = this\._speechLanguage\)/, 'synthesis must be callable on its own');
  assert.match(src, /_playSynthesized\(handle/, 'playback must be callable on its own');
  assert.match(src, /await this\._synthesizeSpeech\(this\._cleanForSpeech\(text\), latency, language\)/);
  assert.match(src, /play: \(handle, text\) => this\._playSynthesized/);
});

test('_synthesizeSpeech does not play and exposes synthesis state', () => {
  // If it did, the pipeline could not synthesise ahead: it would start playing
  // the next sentence over the current one.
  const start = src.indexOf('async _synthesizeSpeech');
  const end = src.indexOf('async _playSynthesized', start);
  assert.ok(start !== -1 && end > start, 'could not delimit _synthesizeSpeech');
  const body = src.slice(start, end);
  assert.doesNotMatch(body, /new Audio\(/, 'synthesis must not construct a player');
  assert.doesNotMatch(body, /\.play\(\)/, 'synthesis must not start playback');
  assert.match(body, /_setState\('isSynthesizing', true\)/,
    'synthesis must expose its distinct visual state');
  assert.match(body, /_setState\('isSynthesizing', false\)/,
    'synthesis must clear its visual state on every exit');
});

test('INTERRUPTION ABANDONS QUEUED AND IN-FLIGHT SPEECH', () => {
  // Pausing the audible clip is no longer sufficient: a whole answer can be
  // queued, so the next chunk would start playing after the user said stop.
  assert.match(src, /this\._activeSpeech = null;/, 'the active pipeline must be tracked');
  assert.match(src, /this\._activeSpeech\.stop\(\);/,
    'stopping must abandon the pipeline, not just the current clip');
  const stopIdx = src.indexOf('this._activeSpeech.stop()');
  const pauseIdx = src.indexOf('this.currentAudio.pause()');
  assert.ok(stopIdx !== -1 && pauseIdx !== -1);
  assert.ok(stopIdx < pauseIdx,
    'the pipeline must be stopped before the current clip, or a queued chunk can start in the gap');
});

test('the pipeline handle is cleared on the error path', () => {
  // A stale handle would make the next interruption call stop() on a dead
  // pipeline and leave the real one running.
  //
  // Anchored on the onError CALL rather than on the message it renders. It
  // used to anchor on the literal "Chat failed" string, which broke the moment
  // that sentence moved into the shared renderer in public/js/chat-failure.js
  // -- the teardown this test actually guards had not changed at all. An
  // assertion about state teardown must not be coupled to error WORDING; the
  // two change for entirely unrelated reasons.
  const chatIdx = src.indexOf('async _doChat(userText)');
  const catchIdx = src.indexOf('} catch (err) {', chatIdx);
  assert.ok(catchIdx !== -1, 'the chat error handler must still exist');
  const finallyIdx = src.indexOf('} finally {', catchIdx);
  assert.ok(finallyIdx !== -1, 'the chat error handler must still end in a finally block');
  const handler = src.slice(catchIdx, finallyIdx);
  assert.match(handler, /this\.onError\(voiceChatFailureMessage\(/,
    'the shared voice failure renderer must still run');
  assert.match(handler, /speech\.stop\(\)/,
    'a streamed terminal error must abandon queued partial speech');
  assert.match(handler, /_activeSpeech = null/, 'the handle must be cleared when a turn fails');
  // Either spelling. The flag used to be written with a per-field
  // `_setState('isSpeaking', false)`; the teardown is now batched into the
  // single `_setStates({...})` that ends the turn, which emits ONE snapshot
  // instead of four. The property guarded here is that the failed turn clears
  // isSpeaking -- not which method writes it.
  assert.match(handler, /_setState\('isSpeaking', false\)|_setStates\(\{[^}]*isSpeaking: false/,
    'a failed turn must not leave Frost stuck in the speaking state');
});

test('THERE IS A FALLBACK IF THE MODULES FAIL TO LOAD', () => {
  // They are loaded as separate classic scripts. If one 404s after a bad
  // deploy, Frost must still talk -- slower is acceptable, mute is not.
  assert.match(src, /streaming: false/, 'there must be a non-streaming fallback path');
  assert.match(src, /window\.FrostSpeechChunker/);
  assert.match(src, /window\.FrostSpeechPipeline/);
  // Anchored on the definition, not the call site in _doChat, which appears
  // earlier in the file.
  const start = src.search(/^  _createStreamingSpeech\(/m);
  assert.ok(start !== -1, 'could not find the _createStreamingSpeech definition');
  const body = src.slice(start, start + 2000);
  assert.match(body, /if \(!chunkerApi \|\| !pipelineApi\)/,
    'the absence of either module must be detected, not assumed away');
  assert.match(body, /await this\.speak\(clean/,
    'the fallback must still speak the answer');
});

test('both speech paths return to listening', () => {
  // If only one path resumed listening, that path would end the conversation
  // dead and the user would have to reload.
  assert.match(src, /_afterSpeaking\(\)/, 'the resume logic must be shared');
  const start = src.indexOf('_afterSpeaking(followUpSeconds) {');
  const body = src.slice(start, start + 500);

  // This used to assert `this.startRecording()` literally in the body. That was
  // an assert-the-spelling check: the property is "conversation mode records
  // again", and 5.1.5 satisfies it through the single _continueConversation gate
  // that bounds how long one wake word may hold the microphone open. The literal
  // call moved one level down and the property is unchanged, so the check is
  // rewritten to follow the delegation rather than to pin the old text.
  assert.match(body, /this\._continueConversation\(/,
    'conversation mode must record again, via the gate that can also stop');
  assert.match(body, /this\.resumeListening\(\)/, 'otherwise the wake word must resume');

  // Following the delegation is only honest if the target really does re-arm.
  // Without this, the check above would pass against a gate that does nothing.
  const gate = src.indexOf('_continueConversation(');
  const gateBody = src.slice(gate, src.indexOf('\n  }', gate));
  assert.match(gateBody, /this\.startRecording\(options\)/,
    'the gate must be where the re-arm actually happens');
});

test('markup stripping is shared, not duplicated', () => {
  // It was inline in _doChat and now applies per chunk. Two copies would drift,
  // and Frost would read code fences aloud on one path and not the other.
  assert.match(src, /_cleanForSpeech\(text\)/);
  const occurrences = (src.match(/replace\(\/```\[\\s\\S\]\*\?```\/g/g) || []).length;
  assert.strictEqual(occurrences, 1, 'the cleaning regexes must exist in exactly one place');
});

test('the modules are actually loaded by the page', () => {
  // Everything above is dead code if the script tags are missing.
  assert.match(indexHtml, /src="\/js\/frost\/speechChunker\.js\?v=\d+"/,
    'speechChunker.js must be served to the browser');
  assert.match(indexHtml, /src="\/js\/frost\/speechPipeline\.js\?v=\d+"/,
    'speechPipeline.js must be served to the browser');
  assert.match(indexHtml, /src="\/js\/frost\/chatStream\.js\?v=\d+"/,
    'chatStream.js must be served to the browser');
});

test('the classic scripts are loaded before the module that uses them', () => {
  // A module script is deferred; a classic script is not. Order still matters
  // if that ever changes, and the intent should be visible in the markup.
  const chunker = indexHtml.indexOf('speechChunker.js');
  const pipeline = indexHtml.indexOf('speechPipeline.js');
  const chatStream = indexHtml.indexOf('chatStream.js');
  const frost = indexHtml.indexOf('type="module" src="/js/frost/Frost.js');
  assert.ok(chunker !== -1 && pipeline !== -1 && chatStream !== -1 && frost !== -1);
  assert.ok(chunker < frost && pipeline < frost && chatStream < frost,
    'the helpers must be declared before the module that consumes them');
});

if (process.exitCode) console.log('\nfrost-streaming-speech-wiring: FAILED');
else Promise.resolve().then(async () => {
  for (const { name, fn } of pending) {
    try { await fn(); console.log('  \u2713 ' + name); }
    catch (error) { console.error('  \u2717 ' + name, error); process.exitCode = 1; }
  }
  console.log('\nfrost-streaming-speech-wiring: ' + (process.exitCode ? 'FAILED' : 'all checks passed'));
});
