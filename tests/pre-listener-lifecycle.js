'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const express = require('express');
const rateLimit = require('express-rate-limit');
const { PRELISTENER_SERVER_MAX_PER_MINUTE, PRE_LISTENER_SOURCE } = require('../lib/preListener');
const { stateFromFlags } = require('../public/js/frost/FrostState');
const source = fs.readFileSync(path.join(__dirname, '../public/js/frost/PreListener.js'), 'utf8')
  .replace(/^import .*;$/gm, '').replace(/^export \{.*;$/gm, '').replace(/^export /gm, '');
const errors = fs.readFileSync(path.join(__dirname, '../public/js/frost/errors.js'), 'utf8')
  .replace(/^export /gm, '');
const controllerSource = fs.readFileSync(path.join(__dirname, '../public/js/frost/VoiceController.js'), 'utf8');
const resumeSource = controllerSource.match(/^  async resumeListening\(\) \{[^]*?^  \}/m)?.[0];
assert.ok(resumeSource, 'The shipped controller resume path must be executed');
const resumeListening = vm.runInNewContext('({' + resumeSource + '}).resumeListening', {
  PRE_LISTENER_STATES: { PAUSED: 'paused' },
});
const deferred = () => {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
};
const settle = () => new Promise(resolve => setImmediate(resolve));

function fixture(fetch, { recorder = true, timeout = 200, acquisitionError = null, acquisition = null } = {}) {
  const states = [], heard = [], triggers = [], warnings = [];
  let releases = 0, acquisitions = 0;
  class Recorder {
    state = 'inactive';
    start() { this.state = 'recording'; }
    stop() { this.state = 'inactive'; }
  }
  const analyser = { fftSize: 2048, getByteTimeDomainData: data => data.fill(128) };
  const claim = { stream: {}, context: { createAnalyser: () => analyser }, source: { connect() {} } };
  const hub = { acquire: async () => {
    acquisitions++;
    if (acquisition) await acquisition;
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
  return { listener, states, heard, triggers, warnings, releases: () => releases, acquisitions: () => acquisitions };
}

async function main() {
  const serverSource = fs.readFileSync(path.join(__dirname, '../server.js'), 'utf8');
  const limiterSource = ['aiLimiter', 'preListenerLimiter'].map(name => {
    const block = serverSource.match(new RegExp(`^const ${name} = rateLimit\\(\\{[^]*?^\\}\\);`, 'm'));
    assert.ok(block, `The shipped ${name} must be executed`);
    return block[0];
  });
  const dispatchSource = serverSource.match(/^function transcribeLimiter\(req, res, next\) \{[^]*?^\}/m);
  assert.ok(dispatchSource, 'The shipped transcription pool dispatcher must be executed');
  const dispatch = vm.runInNewContext(limiterSource.join('\n') + '\n' + dispatchSource[0]
    + '\ntranscribeLimiter;', { rateLimit, PRELISTENER_SERVER_MAX_PER_MINUTE, PRE_LISTENER_SOURCE });
  const app = express();
  app.use(express.json());
  app.post('/fixture-transcribe', dispatch, (_req, res) => res.status(204).end());
  const server = await new Promise(resolve => {
    const listening = app.listen(0, '127.0.0.1', () => resolve(listening));
  });
  try {
    const request = body => fetch(`http://127.0.0.1:${server.address().port}/fixture-transcribe`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    for (let count = 1; count <= 100; count++) {
      assert.equal((await request({ source: PRE_LISTENER_SOURCE })).status, 204,
        `Wake transcription ${count} must fit the tenfold dedicated budget`);
    }
    const exhausted = await request({ source: PRE_LISTENER_SOURCE });
    assert.equal(exhausted.status, 429, 'Wake transcription 101 must still be bounded');
    assert.equal((await exhausted.json()).speculative, true);
    assert.match(exhausted.headers.get('Retry-After'), /^\d+$/);
    assert(Number(exhausted.headers.get('Retry-After')) <= 60);
    for (let count = 1; count <= 30; count++) {
      assert.equal((await request(count === 1 ? {} : { source: 'unrecognised-source' })).status, 204,
        'Exhausting wake requests cannot spend the conversation budget');
    }
    const committed = await request({});
    assert.equal(committed.status, 429, 'The separate conversation budget remains 30/minute');
    assert.match((await committed.json()).error, /Too many AI requests/);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }

  assert.equal(stateFromFlags({ preListenerState: 'capturing' }), 'listening');
  assert.equal(stateFromFlags({ preListenerState: 'transcribing' }), 'transcribing');
  assert.equal(stateFromFlags({ preListenerState: 'idle' }), 'idle');
  assert.equal(stateFromFlags({ preListenerState: 'unavailable' }), 'degraded');
  assert.equal(stateFromFlags({ preListenerState: 'unavailable', isSpeaking: true }), 'speaking');

  for (const action of ['suspend', 'pause', 'stop']) {
    const device = deferred();
    const pending = fixture(() => { throw new Error('No fetch expected'); }, { acquisition: device.promise });
    const start = pending.listener.start();
    pending.listener[action]();
    device.resolve();
    try {
      assert.equal(await start, false, `${action} must cancel permission acquisition in flight`);
      assert.equal(pending.listener.running, false, `${action} cannot leave a late recorder running`);
      assert.equal(pending.listener._claim, null);
      assert.equal(pending.releases(), 1, 'A late device claim must be released');
      assert.equal(pending.listener.state, { suspend: 'suspended', pause: 'paused', stop: null }[action]);
    } finally { pending.listener.stop(); }
  }

  const permission = deferred();
  const rearming = fixture(() => { throw new Error('No fetch expected'); }, { acquisition: permission.promise });
  const firstArm = rearming.listener.start();
  const duplicateArm = rearming.listener.start();
  assert.equal(rearming.acquisitions(), 1, 'Concurrent arm calls share a single device acquisition');
  rearming.listener.suspend();
  const freshArm = rearming.listener.resumeFromSuspend();
  assert.equal(rearming.acquisitions(), 1, 'Rearming must wait for the retired claim to be released');
  permission.resolve();
  try {
    assert.equal(await firstArm, false);
    assert.equal(await duplicateArm, false);
    assert.equal(await freshArm, true);
    assert.equal(rearming.acquisitions(), 2);
    assert.equal(rearming.releases(), 1, 'Retired acquisition releases before the fresh claim');
    assert.equal(rearming.listener.running, true);
  } finally { rearming.listener.stop(); }
  assert.equal(rearming.releases(), 2);

  const refused = deferred();
  const retiredError = fixture(() => { throw new Error('No fetch expected'); }, { acquisition: refused.promise });
  const refusedArm = retiredError.listener.start();
  retiredError.listener.suspend();
  refused.reject(new Error('Late permission denial'));
  assert.equal(await refusedArm, false);
  assert.equal(retiredError.listener.state, 'suspended', 'A late failure cannot overwrite mute');
  assert.equal(retiredError.heard.length, 0, 'A canceled permission request cannot publish a stale error');

  const pausedDevice = deferred();
  const paused = fixture(() => { throw new Error('No fetch expected'); }, { acquisition: pausedDevice.promise });
  const pausedArm = paused.listener.start();
  paused.listener.pause();
  const controller = { preListener: paused.listener, muted: false, conversationActive: true,
    _setState(key, value) { this[key] = value; } };
  await resumeListening.call(controller);
  assert.equal(paused.acquisitions(), 1, 'An active conversation cannot restart wake capture');
  controller.conversationActive = false;
  const resumed = resumeListening.call(controller);
  pausedDevice.resolve();
  try {
    assert.equal(await pausedArm, false);
    await resumed;
    assert.equal(controller.isListening, true, 'Wake capture returns after a paused pending acquisition');
    assert.equal(paused.acquisitions(), 2);
    paused.listener.suspend();
    await resumeListening.call(controller);
    assert.equal(controller.isListening, false, 'Resume cannot override mute suspension');
    assert.equal(paused.acquisitions(), 2);
  } finally { paused.listener.stop(); }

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

  let requests = 0;
  const limited = fixture(async () => {
    requests++;
    return { ok: false, status: 429, headers: { get: () => '1' } };
  });
  try {
    const listener = limited.listener;
    await listener.start();
    const recorder = listener._recorder;
    await listener._send([new Blob(['limited'])]);
    assert.equal(recorder.state, 'inactive', 'The rolling recorder stops while the budget is refused');
    assert.equal(listener._recorder, null);
    assert.equal(listener._maySend(Date.now()), false);
    assert.match(limited.heard[0].message, /rate limited; retrying in 1 seconds/);
    await listener._send([new Blob(['must not send'])]);
    assert.equal(requests, 1);
    listener.pause();
    listener.resume();
    assert.equal(listener._recorder, null, 'Pause and resume cannot bypass the cooldown');
    await new Promise(resolve => setTimeout(resolve, 1100));
    assert.equal(listener._recorder.state, 'recording', 'Recording resumes after the server deadline');
    assert.equal(limited.heard.at(-1), null, 'The expired rate-limit notice is cleared');
    listener._throttle(null);
    assert(listener._retryAt - Date.now() > 59000, 'Missing Retry-After uses a bounded fallback');
    listener._retryAt = 0;
    const deadline = Date.now() + 15000;
    listener._throttle(new Date(deadline).toUTCString());
    assert(listener._retryAt <= deadline && listener._retryAt > Date.now() + 13000,
      'HTTP-date Retry-After is honored');
    listener.stop();
    await new Promise(resolve => setTimeout(resolve, 5));
    assert.equal(listener._recorder, null, 'A stopped listener cannot be rearmed by the timer');
  } finally { limited.listener.stop(); }
  console.log('Wake capture lifecycle: pending permission cancellation/recovery, recorder failures, overlapping state, stale callbacks and body-deadline controls passed.');
}
main().catch(error => { console.error(error); process.exitCode = 1; });
