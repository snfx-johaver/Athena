'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { stateFromFlags } = require('../public/js/frost/FrostState');
const source = fs.readFileSync(path.join(__dirname, '../public/js/frost/PreListener.js'), 'utf8')
  .replace(/^import .*;$/gm, '').replace(/^export \{.*;$/gm, '').replace(/^export /gm, '');
const errors = fs.readFileSync(path.join(__dirname, '../public/js/frost/errors.js'), 'utf8')
  .replace(/^export /gm, '');
const deferred = () => {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
};
const settle = () => new Promise(resolve => setImmediate(resolve));

function fixture(fetch, { recorder = true, timeout = 200, acquisitionError = null } = {}) {
  const states = [], heard = [], triggers = [], warnings = [];
  let releases = 0;
  class Recorder {
    state = 'inactive';
    start() { this.state = 'recording'; }
    stop() { this.state = 'inactive'; }
  }
  const analyser = { fftSize: 2048, getByteTimeDomainData: data => data.fill(128) };
  const claim = { stream: {}, context: { createAnalyser: () => analyser }, source: { connect() {} } };
  const hub = { acquire: async () => {
    if (acquisitionError) throw acquisitionError;
    return claim;
  }, trackNode() {}, release() { releases++; } };
  const context = { console: { warn: (...args) => warnings.push(args), error: (...args) => warnings.push(args) },
    Blob, AbortController, Uint8Array, Date, setInterval, clearInterval, setTimeout, clearTimeout, fetch,
    ...(recorder ? { MediaRecorder: Recorder } : {}),
    VOICE_CONFIG: { WHISPER_ENDPOINT: '/fixture-transcribe', WHISPER_MODEL: 'fixture',
      PRE_LISTENER_TRANSCRIBE_TIMEOUT_MS: timeout, PRE_LISTENER_MIN_INTERVAL_MS: 1000,
      PRE_LISTENER_MAX_PER_MINUTE: 10 },
    window: { FrostNameMatch: { matchFrostName: text => ({ matched: text === 'Hi Frost', token: text }) } },
  };
  vm.runInNewContext(errors + '\n' + source + '\nglobalThis.Listener = PreListener;', context);
  const listener = new context.Listener({ getAudioHub: () => hub,
    onState: state => states.push(state), onHeard: value => heard.push(value),
    onTrigger: value => triggers.push(value) });
  listener._blobToBase64 = async () => 'fixture-audio';
  return { listener, states, heard, triggers, warnings, releases: () => releases };
}

async function main() {
  assert.equal(stateFromFlags({ preListenerState: 'capturing' }), 'listening');
  assert.equal(stateFromFlags({ preListenerState: 'transcribing' }), 'transcribing');
  assert.equal(stateFromFlags({ preListenerState: 'idle' }), 'idle');
  assert.equal(stateFromFlags({ preListenerState: 'unavailable' }), 'degraded');
  assert.equal(stateFromFlags({ preListenerState: 'unavailable', isSpeaking: true }), 'speaking');

  const noDevice = fixture(() => { throw new Error('No fetch expected'); },
    { acquisitionError: new Error('Requested device not found') });
  assert.equal(await noDevice.listener.start(), false);
  assert.equal(noDevice.listener.state, 'unavailable');
  assert.equal(noDevice.heard[0].reason, 'microphone-unavailable');
  assert.equal(noDevice.heard[0].message, 'Requested device not found');

  const absent = fixture(() => { throw new Error('No fetch expected'); }, { recorder: false });
  assert.equal(await absent.listener.start(), false);
  assert.equal(absent.listener.running, false);
  assert.equal(absent.listener.state, 'unavailable');
  assert.equal(absent.heard[0].reason, 'recorder-failed');
  assert.equal(absent.releases(), 1);

  const broken = fixture(() => { throw new Error('No fetch expected'); });
  await broken.listener.start();
  broken.listener._recorder.onerror({ error: new Error('fixture encoder failure') });
  assert.equal(broken.listener.state, 'unavailable');
  assert.equal(broken.listener.running, false);
  assert.equal(broken.heard[0].message, 'fixture encoder failure');

  const replies = [deferred(), deferred()];
  let request = 0;
  const overlap = fixture(() => replies[request++].promise);
  const p = overlap.listener;
  try {
    await p.start();
    const first = p._send([new Blob(['first'])]);
    const second = p._send([new Blob(['second'])]);
    await settle();
    replies[0].resolve({ ok: true, json: async () => ({ text: 'no name' }) });
    await first;
    assert.equal(p.state, 'transcribing', 'An older result cannot hide a newer transcription');
    p._beginCapture(Date.now());
    replies[1].resolve({ ok: true, json: async () => ({ text: 'no name' }) });
    await second;
    assert.equal(p.state, 'capturing', 'A completed transcription cannot hide live speech capture');
    assert.equal(p._pendingTranscriptions, 0);
  } finally { p.stop(); }

  const late = deferred();
  const stale = fixture(() => late.promise);
  try {
    await stale.listener.start();
    const pending = stale.listener._send([new Blob(['old capture'])]);
    await settle();
    const oldRecorder = stale.listener._recorder;
    const oldStop = oldRecorder.onstop;
    stale.listener.pause();
    stale.listener.resume();
    const currentRecorder = stale.listener._recorder;
    oldStop();
    assert.equal(stale.listener._recorder, currentRecorder, 'A retired stop event cannot replace the new recorder');
    late.resolve({ ok: true, json: async () => ({ text: 'Hi Frost' }) });
    await pending;
    assert.equal(stale.triggers.length, 0, 'Retired transcripts cannot trigger a new conversation');
    assert.equal(stale.heard.length, 0);
    assert.equal(stale.listener.state, 'idle');
    assert.equal(stale.listener._pendingTranscriptions, 0);
  } finally { stale.listener.stop(); }

  const stalled = fixture(async (_url, options) => ({ ok: true, json: () => new Promise((_resolve, reject) => {
    options.signal.addEventListener('abort', () => reject(options.signal.reason), { once: true });
  }) }), { timeout: 15 });
  try {
    await stalled.listener.start();
    await stalled.listener._send([new Blob(['stalled body'])]);
    assert.equal(stalled.listener.state, 'idle');
    assert.equal(stalled.heard[0].reason, 'error');
    assert.match(stalled.heard[0].message, /Timed out after 15ms/);
    assert.equal(stalled.listener._pendingTranscriptions, 0);
  } finally { stalled.listener.stop(); }
  console.log('Wake capture lifecycle: actual recorder failures, overlapping state, stale callbacks and body-deadline controls passed.');
}
main().catch(error => { console.error(error); process.exitCode = 1; });
