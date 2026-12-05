'use strict';
const assert = require('node:assert/strict');
const { frame, MAX_FRAME_BYTES } = require('../public/js/frost/mediaCapture');
const { mount } = require('../public/js/frost/dictation');

async function main() {
  const canvas = { getContext: () => ({ drawImage() {} }), toDataURL: () => 'data:image/jpeg;base64,/9j/2Q==' };
  const doc = { createElement: () => canvas };
  const captured = frame({ videoWidth: 3840, videoHeight: 2160, readyState: 2 }, 'screen.jpg', doc);
  assert.equal(canvas.width, 1600);
  assert.equal(canvas.height, 900);
  assert.equal(captured.sizeBytes, 4);
  assert.throws(() => frame({ videoWidth: 0, videoHeight: 0, readyState: 0 }, 'screen.jpg', doc), /not ready/);
  canvas.toDataURL = () => 'data:image/jpeg;base64,' + Buffer.alloc(MAX_FRAME_BYTES + 1).toString('base64');
  assert.throws(() => frame({ videoWidth: 2, videoHeight: 2, readyState: 2 }, 'screen.jpg', doc), /frame limit/);

  class Element extends EventTarget {
    constructor() { super(); this.attributes = {}; this.value = ''; this.children = []; }
    append(node) { this.children.push(node); }
    setAttribute(key, value) { this.attributes[key] = value; }
    focus() {}
    remove() {}
  }
  const input = new Element();
  input.value = 'Existing draft';
  const panel = { querySelector: () => input, ownerDocument: { createElement: () => new Element() } };
  const claims = new Set();
  const messages = [];
  const recordings = [];
  let calls = 0;
  let finishRequest;
  let finalText = 'Dictated words';
  class Recorder extends EventTarget {
    constructor() { super(); this.state = 'inactive'; this.mimeType = 'audio/webm'; recordings.push(this); }
    start() { this.state = 'recording'; }
    stop() {
      this.state = 'inactive';
      setImmediate(() => {
        this.dispatchEvent(new MessageEvent('dataavailable', { data: new Blob(['audio']) }));
        this.dispatchEvent(new Event('stop'));
      });
    }
  }
  class Reader {
    readAsDataURL() { this.result = 'data:audio/webm;base64,YXVkaW8='; queueMicrotask(() => this.onload()); }
  }
  const events = new EventTarget();
  const win = {
    MediaRecorder: Recorder, FileReader: Reader, Blob, Event, AbortController, setTimeout,
    addEventListener: events.addEventListener.bind(events), removeEventListener: events.removeEventListener.bind(events),
    Frost: { voiceController: { muted: false, stopResponse() {}, _pauseTriggerSources() {}, resumeListening() {} } },
    FrostAudioHub: { sharedAudioHub: {
      async acquire(id) { claims.add(id); return { stream: {} }; },
      release(id) { claims.delete(id); },
    } },
    async snfxCsrfFetch(url) {
      assert.equal(url, '/api/ai/transcribe');
      calls++;
      return new Promise(resolve => { finishRequest = () => resolve({ ok: true, json: async () => ({ text: finalText }) }); });
    },
  };
  const dictation = mount(panel, { win, report: message => messages.push(message) });
  const flush = async () => { for (let i = 0; i < 4; i++) await new Promise(resolve => setImmediate(resolve)); };
  dictation.element.dispatchEvent(new Event('click'));
  await flush();
  assert.equal(recordings[0].state, 'recording');
  assert.equal(dictation.element.children[0].textContent, 'STOP');
  dictation.element.dispatchEvent(new Event('click'));
  await flush();
  assert.equal(calls, 1);
  assert.equal(dictation.element.children[0].textContent, 'WAIT');
  assert.equal(input.value, 'Existing draft', 'No draft changes before transcription completes');
  finishRequest();
  await flush();
  assert.equal(input.value, 'Existing draft Dictated words');
  assert.equal(claims.size, 0);
  assert.equal(dictation.element.children[0].textContent, 'DICTATE');

  dictation.element.dispatchEvent(new Event('click'));
  await flush();
  dictation.cancel();
  dictation.element.dispatchEvent(new Event('click'));
  await flush();
  assert.equal(claims.size, 1, 'Old cancelled stop event must not release the next recording');
  recordings.at(-2).dispatchEvent(new Event('error'));
  assert.equal(claims.size, 1, 'An old recorder error cannot cancel a newer recording');
  assert.equal(recordings.at(-1).state, 'recording');
  dictation.element.dispatchEvent(new Event('click'));
  await flush();
  dictation.cancel();
  input.value = 'New conversation draft';
  finishRequest();
  await flush();
  assert.equal(input.value, 'New conversation draft', 'Late dictation cannot cross a conversation boundary');
  assert.equal(claims.size, 0);

  const sockets = [];
  const nodes = [];
  const trackedNodes = new Map();
  const destination = {};
  win.Frost.voiceController.dictationStreamConfig = () => ({ endpoint: '/api/ai/transcribe/stream', language: 'auto' });
  win.FrostSttStream = require('../public/js/frost/sttStream');
  win.location = { protocol: 'https:', host: 'local.invalid' };
  win.WebSocket = class {
    constructor(url) {
      assert.equal(url, 'wss://local.invalid/api/ai/transcribe/stream?language=auto');
      this.readyState = 1;
      this.frames = [];
      sockets.push(this);
    }
    send(bytes) { this.frames.push(bytes); }
    close() { this.closed = true; }
  };
  win.AudioWorkletNode = class {
    constructor() { this.port = {}; nodes.push(this); }
    connect(target) { this.destination = target; }
    disconnect() { this.destination = null; }
  };
  win.FrostAudioHub.sharedAudioHub.acquire = async id => {
    claims.add(id);
    return { stream: {}, context: { destination, audioWorklet: { async addModule() {} } }, source: { connect() {} } };
  };
  win.FrostAudioHub.sharedAudioHub.trackNode = (id, node) => {
    assert(claims.has(id));
    assert(nodes.includes(node));
    trackedNodes.set(id, node);
  };
  win.FrostAudioHub.sharedAudioHub.release = id => {
    claims.delete(id);
    trackedNodes.get(id)?.disconnect();
    trackedNodes.delete(id);
  };
  const partial = text => sockets.at(-1).onmessage({ data: JSON.stringify({ text }) });
  input.value = 'Existing draft';
  dictation.element.dispatchEvent(new Event('click'));
  await flush();
  assert.equal(nodes.at(-1).destination, destination, 'The silent worklet remains in the active audio graph');
  nodes.at(-1).port.onmessage({ data: { type: 'audio-chunk', data: new Float32Array(4096) } });
  assert.equal(sockets.at(-1).frames.length, 1, 'Captured PCM reaches the existing local streaming socket');
  partial('Dictated');
  assert.equal(input.value, 'Existing draft Dictated', 'Words appear while the recorder is still running');
  partial('Dictated words now');
  assert.equal(input.value, 'Existing draft Dictated words now', 'Accumulated partials replace, not duplicate, earlier words');
  assert.equal(recordings.at(-1).state, 'recording');
  dictation.element.dispatchEvent(new Event('click'));
  await flush();
  finishRequest();
  await flush();
  assert.equal(input.value, 'Existing draft Dictated words', 'The final local transcript replaces the provisional draft');
  assert.equal(sockets.at(-1).closed, true);
  assert.equal(nodes.at(-1).port.onmessage, null);
  assert.equal(nodes.at(-1).destination, null, 'Stopping dictation releases its worklet graph');
  assert.equal(claims.size, 0);

  dictation.element.dispatchEvent(new Event('click'));
  await flush();
  partial('Provisional');
  input.value = 'Manually edited draft';
  partial('Provisional revised');
  assert.equal(input.value, 'Manually edited draft', 'Live recognition cannot overwrite keyboard edits');
  dictation.element.dispatchEvent(new Event('click'));
  await flush();
  finishRequest();
  await flush();
  assert.equal(input.value, 'Manually edited draft');
  assert.match(messages.at(-1), /Transcript: Dictated words/);

  dictation.element.dispatchEvent(new Event('click'));
  await flush();
  partial('Unconfirmed words');
  sockets.at(-1).onerror(new Error('stream offline'));
  assert.match(messages.at(-1), /Live dictation failed: stream offline/);
  assert.equal(recordings.at(-1).state, 'recording', 'Streaming failure leaves final local transcription available');
  dictation.element.dispatchEvent(new Event('click'));
  await flush();
  finalText = '';
  finishRequest();
  await flush();
  assert.equal(input.value, 'Manually edited draft', 'Rejected final speech removes only unconfirmed dictation');
  assert.equal(claims.size, 0);

  dictation.element.dispatchEvent(new Event('click'));
  await flush();
  partial('Cancelled words');
  const oldSocket = sockets.at(-1);
  dictation.cancel();
  input.value = 'Another conversation';
  oldSocket.onmessage({ data: JSON.stringify({ text: 'Late words' }) });
  await flush();
  assert.equal(input.value, 'Another conversation', 'Cancelled partials cannot enter another conversation');
  assert.equal(oldSocket.closed, true);
  assert.equal(claims.size, 0);
  dictation.dispose();
  console.log('Media frame bounds, local draft dictation, cancellation and stale recorder controls passed.');
}
main().catch(error => { console.error(error); process.exitCode = 1; });
