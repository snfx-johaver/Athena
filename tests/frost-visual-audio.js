'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const source = fs.readFileSync(path.join(__dirname, '../public/js/frost/visualAudio.js'), 'utf8');
const api = {};
vm.runInNewContext(source.replace(/^export /gm, '') + '\nObject.assign(api,{visibleLevel,createVisualAudioMeter});',
  { api, Float32Array, Uint8Array, Math, Number, console });

let peak = 128, band = 5, contexts = 0, closed = 0, disconnected = 0;
function analyser(context) {
  return {
    context, fftSize: 1024, frequencyBinCount: 512,
    getByteTimeDomainData(data) { data.fill(128); data[0] = peak; },
    getByteFrequencyData(data) { data.fill(0); data[band] = 255; },
    disconnect() { disconnected++; },
  };
}
class Context {
  constructor() { contexts++; this.state = 'running'; this.sampleRate = 48000; }
  createAnalyser() { return analyser(this); }
  createMediaStreamSource() { return { connect() {}, disconnect() { disconnected++; } }; }
  close() { closed++; this.state = 'closed'; return Promise.resolve(); }
}
const input = analyser({ state: 'running', sampleRate: 48000 });
let state = { input, muted: false };
const warnings = [];
const meter = api.createVisualAudioMeter({ readSources: () => state, AudioContext: Context, warn: (...args) => warnings.push(args) });
assert.equal(meter.read().level, 0, 'digital silence is not animated as speech');
peak = 137;
const quiet = meter.read();
assert.ok(quiet.level > .45 && quiet.level < .55, 'quiet measured speech is visibly scaled');
assert.ok(quiet.bands.some(value => value > 0), 'real spectral data drives bars');
const firstBands = Array.from(quiet.bands);
band = 40;
assert.notDeepEqual(Array.from(meter.read().bands), firstBands, 'changing frequency changes band composition');
assert.equal(contexts, 0, 'input borrows the existing analyser without any context or stream');
state.muted = true;
assert.equal(meter.read().level, 0, 'mute suppresses input');
const audio = { paused: false, ended: false, readyState: 4, captureStream: () => ({ getAudioTracks: () => [{}] }) };
state.audio = audio;
assert.ok(meter.read().speaking, 'actual playback is measured even with microphone muted');
assert.equal(contexts, 1);
assert.ok(meter.read().level > .45);
assert.equal(contexts, 1, 'same clip reuses its meter');
audio.paused = true;
assert.equal(meter.read().level, 0, 'stopped playback drops to silence');
assert.equal(meter.read().speaking, false);
assert.ok(disconnected >= 2);
state.audio = { paused: false, readyState: 4 };
assert.equal(meter.read().level, 0);
meter.read();
assert.equal(warnings.length, 1, 'unsupported capture reports once, never fakes output');
const connected = new Set();
const node = { connect: target => connected.add(target), disconnect: target => connected.delete(target) };
state = { muted: true, sources: [node], realtimeContext: { state: 'running', sampleRate: 48000, createAnalyser() { return analyser(this); } } };
assert.equal(meter.read().speaking, true);
assert.equal(connected.size, 1, 'realtime source receives only a parallel metering tap');
state.sources = [];
meter.read();
assert.equal(connected.size, 0, 'only metering connection is removed');
meter.dispose();
meter.dispose();
assert.equal(closed, 1);
assert.equal(meter.read().level, 0);
assert.doesNotMatch(source, /getUserMedia|\.play\(|\.pause\(|\.stop\(|\.destination|setInterval/);
const controller = fs.readFileSync(path.join(__dirname, '../public/js/frost/VoiceController.js'), 'utf8');
assert.match(controller, /this\._visualRecordingAnalyser = analyser/);
const cleanupMethod = controller.match(/^  _cleanupRecording\(\) \{[\s\S]*?^  \}/m);
assert.ok(cleanupMethod, 'Execute the shipped recording cleanup, not its statement order');
const recording = {
  _visualRecordingAnalyser: input, _bargeInNode: { port: { onmessage() {} } },
  _httpBargeInMonitor: true, _setState() {}, _stopSttStream() {},
  _audioHub: { release: id => releasedClaims.push(id) },
};
const releasedClaims = [], bargePort = recording._bargeInNode.port;
vm.runInNewContext('({' + cleanupMethod[0] + '})',
  { RECORDER_CONSUMER_ID: 'fixture-recorder' })._cleanupRecording.call(recording);
assert.equal(recording._visualRecordingAnalyser, null);
assert.equal(recording._bargeInNode, null);
assert.equal(bargePort.onmessage, null);
assert.equal(recording._httpBargeInMonitor, false);
assert.deepEqual(releasedClaims, ['fixture-recorder']);
assert.match(controller, /getVisualAudioSources\(\)/);
const frost = fs.readFileSync(path.join(__dirname, '../public/js/frost/Frost.js'), 'utf8');
const wiringStart = frost.indexOf('  const readVisualAudio =');
const wiringEnd = frost.indexOf("  window.addEventListener('pagehide', onVisualPageHide);", wiringStart);
assert.ok(wiringStart > 0 && wiringEnd > wiringStart);
const wiring = frost.slice(wiringStart, wiringEnd) + "  window.addEventListener('pagehide', onVisualPageHide);";
for (const trigger of ['removal', 'navigation', 'new-owner']) {
  const listeners = new Map();
  let observer, disposals = 0;
  const panel = { isConnected: true };
  const window = {
    addEventListener: (name, fn) => listeners.set(name, fn),
    removeEventListener: name => listeners.delete(name),
  };
  vm.runInNewContext(wiring, {
    window, panel, document: { body: {} },
    holograms: [{ dispose() {} }],
    visualAudio: { read: () => ({ level: .5 }), dispose: () => disposals++ },
    MutationObserver: class {
      constructor(callback) { this.callback = callback; observer = this; }
      observe() {}
      disconnect() { this.disconnected = true; }
    },
  });
  assert.equal(window._frostReadVisualAudio().level, .5);
  listeners.get('pagehide')({ persisted: true });
  assert.equal(disposals, 0, 'bfcache retains a live meter');
  const nextOwner = () => ({ level: .8 });
  if (trigger === 'new-owner') window._frostReadVisualAudio = nextOwner;
  if (trigger === 'navigation') listeners.get('pagehide')({ persisted: false });
  else {
    panel.isConnected = false;
    observer.callback();
  }
  assert.equal(disposals, 1);
  assert.ok(observer.disconnected);
  assert.equal(listeners.size, 0);
  assert.equal(window._frostReadVisualAudio, trigger === 'new-owner' ? nextOwner : undefined);
}
console.log('Visual audio: silence, quiet speech, frequency, mute, actual playback, realtime taps, failure and disposal controls passed.');
