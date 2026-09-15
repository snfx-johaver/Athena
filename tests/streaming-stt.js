'use strict';
// Streaming transcription client.
//
// Every assertion here is about a property that, if it broke, would break
// quietly: the transcript would look plausible and simply be wrong. That is
// why these are executed against a fake socket rather than asserted by
// reading the source -- the failure modes are behavioural, not structural.

const assert = require('assert');
const path = require('path');

const {
  createSttStream,
  floatTo16BitPCM,
  resampleLinear,
  DEFAULT_FRAME_MS,
  TARGET_SAMPLE_RATE,
} = require(path.join(__dirname, '..', 'public', 'js', 'frost', 'sttStream.js'));

// Minimal stand-in for a WebSocket. readyState is writable so a test can put
// the socket in CONNECTING and prove nothing is transmitted before open.
function makeFakeSocket() {
  return {
    readyState: 1,
    sent: [],
    closed: false,
    send(bytes) { this.sent.push(bytes); },
    close() { this.closed = true; },
    onmessage: null,
    onerror: null,
    onopen: null,
  };
}

function samplesFor(ms, value) {
  const n = Math.round((TARGET_SAMPLE_RATE * ms) / 1000);
  return new Float32Array(n).fill(value === undefined ? 0 : value);
}

let failures = 0;
function test(name, fn) {
  try {
    fn();
    console.log('  ok  ' + name);
  } catch (err) {
    failures += 1;
    console.error('  FAIL ' + name + ': ' + err.message);
  }
}

console.log('streaming-stt');

// ---- PCM16 conversion ----------------------------------------------------

test('converts float samples to little-endian PCM16', () => {
  const bytes = floatTo16BitPCM(new Float32Array([0, 0.5]));
  assert.strictEqual(bytes.length, 4, 'two samples must be four bytes');
  const view = new DataView(bytes.buffer);
  assert.strictEqual(view.getInt16(0, true), 0);
  assert.strictEqual(view.getInt16(2, true), Math.round(0.5 * 32767));
  // Little-endian is not a preference, it is what the service decodes as. If
  // this were big-endian the audio would still "work" and transcribe as noise.
  assert.notStrictEqual(view.getInt16(2, false), Math.round(0.5 * 32767));
});

test('clamps at both edges without wrapping sign', () => {
  const view = new DataView(floatTo16BitPCM(new Float32Array([2, -2])).buffer);
  assert.strictEqual(view.getInt16(0, true), 32767);
  // The dangerous case: clamping the negative edge to +32768 wraps to -32768,
  // turning a loud sample into a loud opposite-phase one. Assert the sign.
  assert.strictEqual(view.getInt16(2, true), -32768);
  assert.ok(view.getInt16(2, true) < 0, 'negative full scale must stay negative');
});

test('substitutes zero for non-finite samples', () => {
  const view = new DataView(floatTo16BitPCM(new Float32Array([NaN, Infinity])).buffer);
  assert.strictEqual(view.getInt16(0, true), 0);
  assert.strictEqual(view.getInt16(2, true), 0);
});

// ---- Resampling ----------------------------------------------------------

test('passes 16 kHz through untouched', () => {
  const input = new Float32Array([0.1, 0.2, 0.3]);
  // Identity, not merely equal: allocating a copy on the hot path for every
  // frame of every utterance is the normal case, so it must not happen.
  assert.strictEqual(resampleLinear(input, 16000, 16000), input);
});

test('halves sample count when downsampling 32 kHz to 16 kHz', () => {
  const out = resampleLinear(new Float32Array(100).fill(0.25), 32000, 16000);
  assert.strictEqual(out.length, 50);
  assert.ok(Math.abs(out[10] - 0.25) < 1e-6, 'constant signal must stay constant');
});

// ---- Framing -------------------------------------------------------------

test('sends nothing until a whole frame has accumulated', () => {
  const socket = makeFakeSocket();
  const stream = createSttStream({ openSocket: () => socket });
  stream.start();
  stream.pushSamples(samplesFor(DEFAULT_FRAME_MS - 10, 0.1));
  assert.strictEqual(socket.sent.length, 0);
  assert.strictEqual(stream.framesSent, 0);
});

test('emits exactly one frame of the expected byte length per frameMs', () => {
  const socket = makeFakeSocket();
  const stream = createSttStream({ openSocket: () => socket });
  stream.start();
  stream.pushSamples(samplesFor(DEFAULT_FRAME_MS, 0.1));
  assert.strictEqual(socket.sent.length, 1);
  const expectedSamples = Math.round((TARGET_SAMPLE_RATE * DEFAULT_FRAME_MS) / 1000);
  assert.strictEqual(socket.sent[0].length, expectedSamples * 2);
});

test('carries the remainder into the next frame rather than dropping it', () => {
  const socket = makeFakeSocket();
  const stream = createSttStream({ openSocket: () => socket });
  stream.start();
  // Three half-frames must produce one whole frame plus a retained half, not
  // three truncated frames and not one frame with the remainder discarded.
  stream.pushSamples(samplesFor(DEFAULT_FRAME_MS / 2, 0.1));
  stream.pushSamples(samplesFor(DEFAULT_FRAME_MS / 2, 0.1));
  stream.pushSamples(samplesFor(DEFAULT_FRAME_MS / 2, 0.1));
  assert.strictEqual(socket.sent.length, 1);
  assert.strictEqual(stream.bufferedSamples, Math.round((TARGET_SAMPLE_RATE * DEFAULT_FRAME_MS) / 1000) / 2);
});

test('buffers while the socket is still connecting and flushes on open', () => {
  const socket = makeFakeSocket();
  socket.readyState = 0; // CONNECTING
  const stream = createSttStream({ openSocket: () => socket });
  stream.start();
  stream.pushSamples(samplesFor(DEFAULT_FRAME_MS * 2, 0.1));
  assert.strictEqual(socket.sent.length, 0, 'must not send before open');
  socket.readyState = 1;
  socket.onopen();
  assert.strictEqual(socket.sent.length, 2, 'both buffered frames must flush on open');
});

test('bounds the connect-window buffer instead of growing without limit', () => {
  const socket = makeFakeSocket();
  socket.readyState = 0;
  const stream = createSttStream({ openSocket: () => socket });
  stream.start();
  stream.pushSamples(samplesFor(30000, 0.1)); // 30s against a 10s cap
  assert.ok(stream.bufferedSamples <= TARGET_SAMPLE_RATE * 10, 'buffer must be capped');
  assert.ok(stream.bufferedSamples > 0, 'but must not be emptied');
});

// ---- Silence: the load-bearing property ----------------------------------

test('transmits silence rather than suppressing it', () => {
  // This is the single most important assertion in the file. The service runs
  // its own Silero VAD and closes the stream after ~2.5s of inactivity. If a
  // future optimisation "helpfully" skips silent frames, that endpointer takes
  // over from VoiceController's SPEECH_LEVEL_THRESHOLD / SILENCE_AFTER_SPEECH_MS
  // -- constants bought with a false-trigger incident in which a washing
  // machine was transcribed. The stream would still appear to work.
  const socket = makeFakeSocket();
  const stream = createSttStream({ openSocket: () => socket });
  stream.start();
  stream.pushSamples(samplesFor(DEFAULT_FRAME_MS * 4, 0));
  assert.strictEqual(socket.sent.length, 4, 'digital silence must still be sent');
  assert.strictEqual(stream.framesSent, 4);
});

// ---- Transcript handling -------------------------------------------------

test('replaces the transcript rather than appending to it', () => {
  // The service re-sends the full accumulated transcript every time. Appending
  // produces "hello hello world hello world today" -- plausible-looking output
  // that a short demo sentence would not reveal.
  const socket = makeFakeSocket();
  const seen = [];
  const stream = createSttStream({ openSocket: () => socket, onPartial: (t) => seen.push(t) });
  stream.start();
  socket.onmessage({ data: JSON.stringify({ text: 'hello' }) });
  socket.onmessage({ data: JSON.stringify({ text: 'hello world' }) });
  assert.deepStrictEqual(seen, ['hello', 'hello world']);
  assert.strictEqual(stream.transcript, 'hello world');
});

test('accepts bare text as well as JSON', () => {
  const socket = makeFakeSocket();
  const seen = [];
  const stream = createSttStream({ openSocket: () => socket, onPartial: (t) => seen.push(t) });
  stream.start();
  socket.onmessage({ data: 'plain text transcript' });
  assert.deepStrictEqual(seen, ['plain text transcript']);
});

test('suppresses repeated identical transcripts', () => {
  const socket = makeFakeSocket();
  const seen = [];
  const stream = createSttStream({ openSocket: () => socket, onPartial: (t) => seen.push(t) });
  stream.start();
  socket.onmessage({ data: JSON.stringify({ text: 'same' }) });
  socket.onmessage({ data: JSON.stringify({ text: 'same' }) });
  socket.onmessage({ data: JSON.stringify({ text: '  same  ' }) });
  assert.deepStrictEqual(seen, ['same'], 'whitespace-only differences are not updates');
});

test('reports malformed JSON without throwing', () => {
  const socket = makeFakeSocket();
  const errors = [];
  const stream = createSttStream({
    openSocket: () => socket,
    onPartial: () => { throw new Error('should not be called'); },
    onError: (e) => errors.push(e),
  });
  stream.start();
  assert.doesNotThrow(() => socket.onmessage({ data: '{not json' }));
  assert.strictEqual(errors.length, 1);
});

test('survives a listener that throws', () => {
  // A UI callback blowing up must not take the audio stream with it.
  const socket = makeFakeSocket();
  const stream = createSttStream({
    openSocket: () => socket,
    onPartial: () => { throw new Error('ui exploded'); },
  });
  stream.start();
  assert.doesNotThrow(() => socket.onmessage({ data: JSON.stringify({ text: 'hi' }) }));
  assert.strictEqual(stream.transcript, 'hi');
});

// ---- Teardown ------------------------------------------------------------

test('flushes the tail, then closes, then emits a final', () => {
  const socket = makeFakeSocket();
  const finals = [];
  const stream = createSttStream({
    openSocket: () => socket,
    onPartial: (t, info) => { if (info.isFinal) finals.push(t); },
  });
  stream.start();
  socket.onmessage({ data: JSON.stringify({ text: 'tail' }) });
  // A partial frame's worth: the last words of the utterance live here, so
  // discarding it would truncate every turn at a frame boundary.
  stream.pushSamples(samplesFor(DEFAULT_FRAME_MS / 2, 0.2));
  assert.strictEqual(socket.sent.length, 0);
  stream.stop();
  assert.strictEqual(socket.sent.length, 1, 'remainder must be flushed on stop');
  assert.ok(socket.closed, 'socket must be closed -- closing is what triggers the final transcript');
  assert.deepStrictEqual(finals, ['tail']);
});

test('sends nothing after stop', () => {
  const socket = makeFakeSocket();
  const stream = createSttStream({ openSocket: () => socket });
  stream.start();
  stream.stop();
  const after = socket.sent.length;
  stream.pushSamples(samplesFor(DEFAULT_FRAME_MS * 3, 0.5));
  assert.strictEqual(socket.sent.length, after, 'a stopped stream must be inert');
  assert.strictEqual(stream.isStopped, true);
});

test('stop is idempotent and emits at most one final', () => {
  const socket = makeFakeSocket();
  const finals = [];
  const stream = createSttStream({
    openSocket: () => socket,
    onPartial: (t, info) => { if (info.isFinal) finals.push(t); },
  });
  stream.start();
  socket.onmessage({ data: JSON.stringify({ text: 'once' }) });
  stream.stop();
  stream.stop();
  assert.strictEqual(finals.length, 1);
});

test('ignores messages that arrive after stop', () => {
  const socket = makeFakeSocket();
  const seen = [];
  const stream = createSttStream({ openSocket: () => socket, onPartial: (t, i) => { if (!i.isFinal) seen.push(t); } });
  stream.start();
  stream.stop();
  socket.onmessage({ data: JSON.stringify({ text: 'too late' }) });
  assert.deepStrictEqual(seen, []);
});

// ---- Failure to open -----------------------------------------------------

test('degrades rather than throwing when the socket cannot be created', () => {
  // The batch path is the fallback, so failing to open must be survivable.
  const errors = [];
  const stream = createSttStream({
    openSocket: () => { throw new Error('refused'); },
    onError: (e) => errors.push(e),
  });
  assert.strictEqual(stream.start(), false);
  assert.strictEqual(errors.length, 1);
  assert.doesNotThrow(() => stream.pushSamples(samplesFor(DEFAULT_FRAME_MS, 0.1)));
});

test('requires an openSocket function', () => {
  // Constructing without one is a programming error, not a runtime condition,
  // so this is the one case that is allowed to throw.
  assert.throws(() => createSttStream({}), TypeError);
});

test('start is not repeatable', () => {
  let opens = 0;
  const socket = makeFakeSocket();
  const stream = createSttStream({ openSocket: () => { opens += 1; return socket; } });
  stream.start();
  stream.start();
  assert.strictEqual(opens, 1, 'a second start must not open a second socket');
});

if (failures > 0) {
  console.error('streaming-stt: ' + failures + ' failure(s)');
  process.exit(1);
}
console.log('streaming-stt: all passed');
