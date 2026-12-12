'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.join(__dirname, '..');
const voicePath = path.join(root, 'public', 'js', 'frost', 'VoiceController.js');
const frostPath = path.join(root, 'public', 'js', 'frost', 'Frost.js');
const voiceSource = fs.readFileSync(voicePath, 'utf8');
const frostSource = fs.readFileSync(frostPath, 'utf8');

function controllerWithTimers() {
  const timers = [];
  const context = {
    console: { error() {}, log() {}, warn() {} },
    setTimeout(fn, delay) {
      timers.push({ fn, delay });
      return timers.length;
    },
    clearTimeout() {},
  };
  vm.createContext(context);
  const classSource = voiceSource.slice(voiceSource.indexOf('export class VoiceController'))
    .replace('export class', 'class') + '\nVoiceController;';
  const Controller = vm.runInContext(classSource, context);
  const controller = Object.create(Controller.prototype);
  Object.assign(controller, {
    _backgroundSpeechQueue: [],
    _backgroundSpeechTimer: null,
    isRecording: false,
    isProcessing: false,
    isTranscribing: false,
    isStreaming: false,
    isSpeaking: false,
    _pendingModelTurn: null,
  });
  return { controller, timers };
}

async function main() {
  const { controller, timers } = controllerWithTimers();
  const spoken = [];
  const completed = [];
  controller.speak = async (text, options) => {
    spoken.push({ text, options });
    return true;
  };
  controller.isRecording = true;
  controller.queueBackgroundSpeech('A background task completed.', {
    onComplete: status => completed.push(status),
  });
  assert.deepEqual(spoken, [], 'queued completion must not speak while recording');
  assert.equal(timers.length, 1);
  assert.equal(timers[0].delay, 250);
  controller.isRecording = false;
  timers.shift().fn();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(spoken.length, 1, 'completion must be spoken after recording stops');
  assert.equal(spoken[0].text, 'A background task completed.');
  assert.equal(spoken[0].options.voiceInput, false);
  assert.equal(spoken[0].options.confirmPlayback, true);
  assert.deepEqual(completed, ['spoken']);

  const stale = controllerWithTimers().controller;
  const staleSpeech = [];
  const staleResults = [];
  stale.speak = text => staleSpeech.push(text);
  stale.queueBackgroundSpeech('Do not leak this report.', {
    isCurrent: () => false, onComplete: status => staleResults.push(status),
  });
  assert.deepEqual(staleSpeech, []);
  assert.deepEqual(staleResults, ['stale'], 'a report is discarded when its Chat binding is no longer current');

  const appSource = fs.readFileSync(path.join(root, 'public', 'js', 'app.js'), 'utf8');
  const reportStart = appSource.indexOf('        onReport: function(report, context, onComplete) {');
  const reportEnd = appSource.indexOf('        onError: function(error) {', reportStart);
  assert(reportStart >= 0 && reportEnd > reportStart);
  const pausedSpeech = controllerWithTimers();
  const pauseSpoken = [];
  const pauseResults = [];
  pausedSpeech.controller.speak = async text => { pauseSpoken.push(text); return true; };
  const reportContext = vm.createContext({
    nativeConversationMode: true, experience: 'chat', chatInFlight: false,
    historyClearing: false, experienceSwitching: false,
    mcpAccountScope: 'account', currentConversationId: 'chat', browserConversationGeneration: 1,
    window: { Frost: { voiceController: pausedSpeech.controller } },
    CustomEvent: class { constructor(_type, options) { this.detail = options.detail; } },
    document: { dispatchEvent(event) {
      pausedSpeech.controller.queueBackgroundSpeech(event.detail.text, event.detail);
    } },
  });
  const onReport = vm.runInContext('({' + appSource.slice(reportStart, reportEnd) + '}).onReport', reportContext);
  const binding = { accountScope: 'account', conversationId: 'chat', generation: 1 };
  const report = { status: 'completed', targetAgentId: 'nexus', resultSummary: 'Done' };
  pausedSpeech.controller.isRecording = true;
  assert.equal(onReport(report, binding, status => pauseResults.push(status)), true);
  reportContext.chatInFlight = true;
  pausedSpeech.controller.isRecording = false;
  pausedSpeech.timers.shift().fn();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(pauseSpoken, [], 'queued playback cannot start during a text Chat turn');
  assert.deepEqual(pauseResults, ['stale'], 'temporary activity is not reported as spoken');
  assert.equal(onReport(report, binding, status => pauseResults.push(status)), false,
    'an active text turn cannot accept another report');
  reportContext.chatInFlight = false;
  assert.equal(onReport(report, binding, status => pauseResults.push(status)), true);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(pauseSpoken, ['NEXUS report: Done'], 'the next real pause plays the retained report once');
  assert.deepEqual(pauseResults, ['stale', 'spoken']);

  const serialized = controllerWithTimers().controller;
  const sequence = [];
  let releaseFirst;
  serialized.speak = text => {
    sequence.push(text);
    if (text === 'first') return new Promise(resolve => { releaseFirst = resolve; });
    return Promise.resolve();
  };
  serialized.queueBackgroundSpeech('first');
  serialized.queueBackgroundSpeech('second');
  assert.deepEqual(sequence, ['first'], 'queued completions must not overlap');
  releaseFirst();
  await new Promise(resolve => setImmediate(resolve));
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(sequence, ['first', 'second']);

  async function playbackCase(kind) {
    const timers = [];
    const clips = [];
    const completions = [];
    let requests = 0;
    let current = true;
    class Audio {
      constructor() {
        this.listeners = new Map();
        this.paused = true;
        this.muted = false;
        this.volume = 1;
        clips.push(this);
      }
      addEventListener(event, callback) { this.listeners.set(event, callback); }
      play() {
        this.paused = false;
        this.listeners.get('playing')?.();
        return Promise.resolve();
      }
      pause() { this.paused = true; }
      end() { this.onended?.(); }
    }
    const context = {
      console: { error() {}, log() {}, warn() {} },
      setTimeout(fn, delay) { timers.push({ fn, delay }); return timers.length; },
      clearTimeout() {},
      window: {
        FrostSpeechChunker: require('../public/js/frost/speechChunker'),
        FrostSpeechPipeline: require('../public/js/frost/speechPipeline'),
      },
      Audio,
      URL: { createObjectURL: () => 'blob:fixture', revokeObjectURL() {} },
      TTS_TIMEOUT_MS: 30000,
    };
    vm.createContext(context);
    const classSource = voiceSource.slice(voiceSource.indexOf('export class VoiceController'))
      .replace('export class', 'class') + '\nVoiceController;';
    const Controller = vm.runInContext(classSource, context);
    const target = Object.create(Controller.prototype);
    Object.assign(target, {
      _backgroundSpeechQueue: [], _backgroundSpeechTimer: null,
      isRecording: false, isProcessing: false, isTranscribing: false,
      isStreaming: false, isSpeaking: false, outputMuted: kind === 'muted',
      _pendingModelTurn: null, config: { TTS_ENDPOINT: '/fixture', TTS_MODEL: 'fixture',
        VOICE_ID: 'fixture', SPEECH_SPEED: 1 },
      _fetchWithRetry: async () => {
        requests++;
        if (kind === 'failure' || kind === 'long-partial' && requests > 1) {
          return { ok: false, status: 503, text: async () => 'unavailable' };
        }
        return { ok: true, headers: { get: () => 'audio/wav' },
          blob: async () => ({ size: 1, type: 'audio/wav' }) };
      },
      _noteTtsEngine() {},
      _setState(key, value) { this[key] = value; },
      onError() {},
    });
    const text = kind === 'long-partial' || kind === 'long-success'
      ? 'NEXUS report: ' + 'The delegated work is complete and verified. '.repeat(8)
      : 'NEXUS report: completed.';
    target.queueBackgroundSpeech(text, {
      isCurrent: () => current, onComplete: status => completions.push(status),
    });
    await new Promise(resolve => setImmediate(resolve));
    if (kind === 'muted') {
      assert.equal(requests, 0, 'muted output does not start synthesis or consume the report');
      assert.deepEqual(completions, []);
      target.setOutputMuted(false);
      timers.shift().fn();
      await new Promise(resolve => setImmediate(resolve));
      assert.equal(clips.length, 1, 'unmuting makes the queued report eligible');
      clips[0].end();
    } else if (kind === 'interrupted') {
      assert.equal(clips.length, 1);
      target._speechGeneration = (target._speechGeneration || 0) + 1;
      clips[0].pause();
      target._stopAudioPlayback();
    } else if (kind === 'muted-during-playback') {
      assert.equal(clips.length, 1);
      target.setOutputMuted(true);
      target.setOutputMuted(false);
      clips[0].end();
    } else if (kind === 'stale') {
      assert.equal(clips.length, 1);
      current = false;
      clips[0].end();
    } else if (kind === 'success' || kind === 'long-partial') {
      assert.equal(clips.length, 1);
      assert.deepEqual(completions, [], 'playing alone cannot acknowledge before the ended event');
      clips[0].end();
    } else if (kind === 'long-success') {
      for (let index = 0; index < 10 && !completions.length; index++) {
        await new Promise(resolve => setImmediate(resolve));
        if (clips[index]) clips[index].end();
      }
      assert(clips.length > 1, 'long report exercises real streamed chunks');
    }
    await new Promise(resolve => setImmediate(resolve));
    await new Promise(resolve => setImmediate(resolve));
    return completions;
  }
  assert.deepEqual(await playbackCase('failure'), ['failed'], 'TTS failure cannot acknowledge a report');
  assert.deepEqual(await playbackCase('interrupted'), ['failed'], 'interrupted audio cannot acknowledge a report');
  assert.deepEqual(await playbackCase('muted-during-playback'), ['failed'],
    'muting any part of playback cannot acknowledge a report');
  assert.deepEqual(await playbackCase('stale'), ['stale'], 'an outdated Chat cannot acknowledge a report');
  assert.deepEqual(await playbackCase('muted'), ['spoken'], 'muted reports remain queued until audible playback');
  assert.deepEqual(await playbackCase('success'), ['spoken'], 'completed unmuted playback acknowledges the report');
  assert.deepEqual(await playbackCase('long-partial'), ['failed'],
    'a missing streaming chunk cannot acknowledge an otherwise audible report');
  assert.deepEqual(await playbackCase('long-success'), ['spoken'],
    'every streamed chunk must finish before the report is acknowledged');

  assert.match(frostSource, /e\.detail\.backgroundTask === true[\s\S]{0,260}?queueBackgroundSpeech\(clean, \{/,
    'background completion events must use the idle-aware speech queue');
  const fastCompletion = voiceSource.match(/if \(agentResult\?\.backgroundTask\) \{([\s\S]*?)\n        \}/);
  assert.ok(fastCompletion, 'fast background completions must not enter the ordinary result speech path');
  assert.match(fastCompletion[1], /_continueConversation\(/,
    'the voice conversation resumes while the completion waits in the idle-aware queue');
  assert.doesNotMatch(fastCompletion[1], /agentResult\.result_summary/,
    'the queued completion is not spoken a second time as a normal result');
  assert(voiceSource.indexOf(fastCompletion[0])
    < voiceSource.indexOf('if (nativeAgentTurn && agentResult?.status === \'completed\'' ),
  'the background completion path must precede ordinary native result speech');
  const pending = voiceSource.match(/if \(agentResult\?\.backgroundPending\) \{([\s\S]*?)\n        \}/);
  assert.ok(pending, 'the real pending voice branch must exist');
  const pendingSpeech = vm.runInNewContext(`(async function(agentResult, userText, chatStarted) {${pending[1]}})`,
    { recordVoiceActivity() {}, performance });
  const ackSpeech = [];
  await pendingSpeech.call({ speak: async (text, options) => ackSpeech.push({ text, options }) },
    { backgroundPending: true, acknowledgement: 'Ik pak het op.' }, 'Zoek dit uit', performance.now());
  assert.equal(ackSpeech.length, 1, 'the selected acknowledgement must be spoken exactly once');
  assert.equal(ackSpeech[0].text, 'Ik pak het op.');
  assert.equal(ackSpeech[0].options.voiceInput, true);
  console.log('frost-background-task-speech: 6 checks passed');
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
