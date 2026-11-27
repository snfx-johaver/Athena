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
      return new Promise(resolve => { finishRequest = () => resolve({ ok: true, json: async () => ({ text: 'Dictated words' }) }); });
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
  dictation.dispose();
  console.log('Media frame bounds, local draft dictation, cancellation and stale recorder controls passed.');
}
main().catch(error => { console.error(error); process.exitCode = 1; });
