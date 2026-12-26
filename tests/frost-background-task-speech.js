'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createHandoffReportPoller } = require('../public/js/agent-task-recovery');

const root = path.join(__dirname, '..');
const voicePath = path.join(root, 'public', 'js', 'frost', 'VoiceController.js');
const frostPath = path.join(root, 'public', 'js', 'frost', 'Frost.js');
const voiceSource = fs.readFileSync(voicePath, 'utf8');
const frostSource = fs.readFileSync(frostPath, 'utf8');

function controllerWithTimers(globals = {}) {
  const timers = [];
  const context = {
    console: { error() {}, log() {}, warn() {} },
    Blob,
    setTimeout(fn, delay) {
      timers.push({ fn, delay });
      return timers.length;
    },
    clearTimeout() {},
    ...globals,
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

function makePcm16Wav({ leadingSilenceFrames, audioFrames, sampleRate = 24000 }) {
  const dataBytes = (leadingSilenceFrames + audioFrames) * 2;
  const bytes = new Uint8Array(44 + dataBytes);
  const view = new DataView(bytes.buffer);
  const writeText = (offset, text) => {
    for (let index = 0; index < text.length; index++) bytes[offset + index] = text.charCodeAt(index);
  };
  writeText(0, 'RIFF');
  view.setUint32(4, bytes.byteLength - 8, true);
  writeText(8, 'WAVE');
  writeText(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeText(36, 'data');
  view.setUint32(40, dataBytes, true);
  for (let frame = leadingSilenceFrames; frame < leadingSilenceFrames + audioFrames; frame++) {
    view.setInt16(44 + frame * 2, 1024, true);
  }
  return bytes;
}

async function ttsStreamCases() {
  const { controller } = controllerWithTimers();
  const completeWav = makePcm16Wav({ leadingSilenceFrames: 0, audioFrames: 2400 });
  const laterAudio = makePcm16Wav({ leadingSilenceFrames: 0, audioFrames: 1200 });
  let finishResponse;
  let readCalls = 0;
  let settled = false;
  const completeResult = controller._readTtsAudio({
    headers: { get: () => 'audio/wav' },
    body: { getReader: () => ({
      read() {
        readCalls++;
        if (readCalls === 1) return Promise.resolve({ done: false, value: completeWav });
        if (readCalls === 2) return Promise.resolve({ done: false, value: laterAudio });
        return new Promise(resolve => { finishResponse = resolve; });
      },
    }) },
  }).then(blob => { settled = true; return blob; });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(settled, false, 'a complete first WAV does not prove the response has finished');
  assert.equal(readCalls, 3);
  assert.equal(typeof finishResponse, 'function');
  finishResponse({ done: true });
  const completeBlob = await completeResult;
  assert.deepEqual(new Uint8Array(await completeBlob.arrayBuffer()),
    new Uint8Array([...completeWav, ...laterAudio]), 'all later audio bytes must be preserved');

  const transferError = new Error('TTS transfer failed after a complete WAV');
  let errorReadCalls = 0;
  await assert.rejects(controller._readTtsAudio({
    headers: { get: () => 'audio/wav' },
    body: { getReader: () => ({
      async read() {
        if (++errorReadCalls === 1) return { done: false, value: completeWav };
        throw transferError;
      },
    }) },
  }), error => error === transferError, 'a late transfer failure must reject synthesis');

  const partialWav = makePcm16Wav({ leadingSilenceFrames: 720, audioFrames: 2400 });
  let partialRead = 0;
  let finishPartial;
  let partialSettled = false;
  const partialResult = controller._readTtsAudio({
    headers: { get: () => 'audio/wav' },
    body: { getReader: () => ({
      read() {
        partialRead++;
        if (partialRead === 1) return Promise.resolve({ done: false, value: partialWav.subarray(0, 20) });
        if (partialRead === 2) return Promise.resolve({ done: false, value: partialWav.subarray(20) });
        return new Promise(resolve => { finishPartial = resolve; });
      },
    }) },
  }).then(blob => { partialSettled = true; return blob; });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(partialSettled, false, 'an incomplete first chunk does not start playback');
  assert.equal(partialRead, 3, 'the complete response remains buffered until it closes');
  finishPartial({ done: true });
  const trimmedBlob = await partialResult;
  assert(trimmedBlob.size < partialWav.byteLength, 'material WAV leading silence is trimmed');
  const trimmed = new Uint8Array(await trimmedBlob.arrayBuffer());
  const trimmedView = new DataView(trimmed.buffer);
  assert.equal(trimmedView.getUint32(4, true) + 8, trimmed.byteLength, 'RIFF size matches trimmed audio');
  assert.equal(trimmedView.getUint32(40, true) + 44, trimmed.byteLength, 'data size matches trimmed audio');
  assert.equal(trimmedView.getInt16(44 + 4 * 24 * 2, true), 0, 'five milliseconds of silence remain as pre-roll');
  assert.notEqual(trimmedView.getInt16(44 + 6 * 24 * 2, true), 0, 'trimmed audio becomes audible after pre-roll');

  const shortSilence = makePcm16Wav({ leadingSilenceFrames: 100, audioFrames: 2400 });
  assert.strictEqual(controller._trimLeadingWavSilence(shortSilence), shortSilence,
    'silence shorter than ten milliseconds is not altered');

  const mp3Blob = new Blob([new Uint8Array([0x49, 0x44, 0x33])], { type: 'audio/mpeg' });
  let mp3StreamRead = false;
  const mp3Result = await controller._readTtsAudio({
    headers: { get: () => 'audio/mpeg' },
    body: { getReader: () => { mp3StreamRead = true; throw new Error('MP3 must stay buffered'); } },
    blob: async () => mp3Blob,
  });
  assert.strictEqual(mp3Result, mp3Blob, 'non-WAV providers retain the existing buffered playback path');
  assert.equal(mp3StreamRead, false);
}

async function main() {
  await ttsStreamCases();

  for (const streamed of [false, true]) for (const synthesisFails of [false, true]) {
    const clips = [];
    const revoked = [];
    let releaseSynthesis;
    class Audio {
      constructor() { this.listeners = new Map(); this.paused = true; clips.push(this); }
      addEventListener(name, callback) { this.listeners.set(name, callback); }
      play() { this.paused = false; this.listeners.get('playing')?.(); return Promise.resolve(); }
      pause() { this.paused = true; }
    }
    const context = vm.createContext({
      console: { error() {}, log() {}, warn() {} }, setTimeout, clearTimeout, Audio, TTS_TIMEOUT_MS: 30000,
      window: { FrostSpeechChunker: require('../public/js/frost/speechChunker'),
        FrostSpeechPipeline: require('../public/js/frost/speechPipeline') },
      URL: { createObjectURL: () => 'blob:stalled', revokeObjectURL: url => revoked.push(url) },
    });
    const Controller = vm.runInContext(voiceSource.slice(voiceSource.indexOf('export class VoiceController'))
      .replace('export class', 'class') + '\nVoiceController;', context);
    const voice = Object.create(Controller.prototype);
    Object.assign(voice, {
      _backgroundSpeechQueue: [], outputMuted: false, config: {},
      _setState(key, value) { this[key] = value; }, _noteTtsEngine() {}, onError() {},
      _fetchWithRetry: () => new Promise((resolve, reject) => {
        releaseSynthesis = () => synthesisFails ? reject(new Error('Late synthesis failure'))
          : resolve({ ok: true, headers: { get: () => 'audio/wav' },
            blob: async () => new Blob([new Uint8Array([0])], { type: 'audio/wav' }) });
      }),
    });
    const stored = new Map();
    const server = new Set();
    const offered = [];
    const statuses = [];
    let tail = Promise.resolve();
    function tab(name) {
      const scheduled = [];
      const poller = createHandoffReportPoller({
        storage: { getItem: key => stored.get(key), setItem: (key, value) => stored.set(key, value) },
        withReceiptLock: (_context, run) => {
          const next = tail.then(run); tail = next.catch(() => {}); return next;
        },
        getContext: () => ({ accountScope: 'account', conversationId: 'chat', generation: 1, paused: true }),
        fetch: async () => ({ ok: true, json: async () => ({
          choices: [], reports: server.has('task') ? [] : [{
            taskId: 'task', correlationId: 'correlation', status: 'completed',
          }], coverage: { deliveredTaskIds: [...server] },
        }) }),
        acknowledge: async report => { server.add(report.taskId); },
        onReport: (_report, _context, complete) => {
          offered.push(name);
          if (name === 'muted') {
            voice.queueBackgroundSpeech(streamed ? 'Long report. '.repeat(30) : 'Short report.', {
              onComplete: status => { statuses.push(status); return complete(status); },
            });
          } else complete('spoken');
          return true;
        },
        schedule(fn) { scheduled.push(fn); return scheduled.length; }, cancelSchedule() {},
        visibility: () => 'visible',
      });
      return { poller, scheduled };
    }
    const muted = tab('muted');
    const other = tab('other');
    muted.poller.start();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(typeof releaseSynthesis, 'function');
    other.poller.start();
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(offered, ['muted'], 'the first tab owns playback while synthesis is stalled');
    voice.setOutputMuted(true);
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(statuses, ['stale'], 'mute completes cancellation without waiting for synthesis');
    assert.deepEqual(offered, ['muted', 'other'], 'mute releases the Chat lock before stalled synthesis returns');
    assert.deepEqual([...server], ['task'], 'only the other tab confirms delivery');
    voice.setOutputMuted(false);
    let finishNewSpeech;
    voice.speak = () => {
      voice._speechOwner = {};
      voice.isSpeaking = true;
      return new Promise(resolve => { finishNewSpeech = resolve; });
    };
    voice.queueBackgroundSpeech('New owned report.');
    const newer = voice._backgroundSpeechPlayback;
    releaseSynthesis();
    await new Promise(resolve => setImmediate(resolve));
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(clips.length, 0, 'stale synthesis never plays after cancellation');
    assert.equal(voice._backgroundSpeechPlayback, newer, 'late completion cannot clear the new playback owner');
    assert.equal(voice._backgroundSpeechActive, true);
    assert.equal(voice.isSpeaking, true);
    assert.deepEqual(statuses, ['stale'], 'late synthesis cannot acknowledge the cancelled report again');
    if (streamed && !synthesisFails) assert.deepEqual(revoked, ['blob:stalled'], 'late streamed synthesis is disposed');
    finishNewSpeech(true);
    await new Promise(resolve => setImmediate(resolve));
    muted.scheduled.shift()();
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(offered, ['muted', 'other'], 'fresh server receipt prevents replay in the cancelled tab');
    muted.poller.stop();
    other.poller.stop();
  }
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
    clientTurnGeneration: 0,
    handoffRoutingInFlight: 0, handoffSubmissionGeneration: 0,
    historyClearing: false, experienceSwitching: false,
    mcpAccountScope: 'account', currentConversationId: 'chat', browserConversationGeneration: 1,
    window: { Frost: { voiceController: pausedSpeech.controller },
      FrostSpeechText: require('../public/js/frost/speechText') },
    handoffSpeechReady: () => pausedSpeech.controller.canPlayBackgroundSpeech(),
    taskVoiceResponse: async () => 'Done',
    CustomEvent: class { constructor(_type, options) { this.detail = options.detail; } },
    document: { dispatchEvent(event) {
      pausedSpeech.controller.queueBackgroundSpeech(event.detail.text, event.detail);
    } },
  });
  const onReport = vm.runInContext('({' + appSource.slice(reportStart, reportEnd) + '}).onReport', reportContext);
  const binding = { accountScope: 'account', conversationId: 'chat', generation: 1 };
  const report = { status: 'completed', targetAgentId: 'nexus', resultSummary: 'Done' };
  pausedSpeech.controller.isRecording = true;
  assert.equal(onReport(report, binding, status => pauseResults.push(status)), false,
    'report dispatch refuses blocked playback instead of queuing while holding the receipt lock');
  reportContext.chatInFlight = true;
  pausedSpeech.controller.isRecording = false;
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(pauseSpoken, [], 'queued playback cannot start during a text Chat turn');
  assert.deepEqual(pauseResults, [], 'temporary activity is not reported as spoken');
  assert.equal(onReport(report, binding, status => pauseResults.push(status)), false,
    'an active text turn cannot accept another report');
  reportContext.chatInFlight = false;
  assert.equal(onReport(report, binding, status => pauseResults.push(status)), true);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(pauseSpoken, ['Done'], 'the next real pause speaks the actual answer once without a persona prefix');
  assert.deepEqual(pauseResults, ['spoken']);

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
    let releaseBackground;
    const revoked = [];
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
      URL: { createObjectURL: () => 'blob:fixture', revokeObjectURL(url) { revoked.push(url); } },
      TTS_TIMEOUT_MS: 30000,
    };
    vm.createContext(context);
    const classSource = voiceSource.slice(voiceSource.indexOf('export class VoiceController'))
      .replace('export class', 'class') + '\nVoiceController;';
    const Controller = vm.runInContext(classSource, context);
    const target = Object.create(Controller.prototype);
    Object.assign(target, {
      _backgroundSpeechQueue: [], _backgroundSpeechTimer: null,
      isRecording: false, isProcessing: kind === 'queued-only-conversation-switch', isTranscribing: false,
      isStreaming: false, isSpeaking: false, outputMuted: kind === 'muted',
      _pendingModelTurn: null, config: { TTS_ENDPOINT: '/fixture', TTS_MODEL: 'fixture',
        VOICE_ID: 'fixture', SPEECH_SPEED: 1 },
      _fetchWithRetry: async () => {
        requests++;
        if ((kind.includes('delayed-') || kind === 'long-stopped-synthesis') && requests === 1) {
          await new Promise(resolve => { releaseBackground = resolve; });
          if (kind === 'delayed-failure') throw new Error('Delayed synthesis failed');
        }
        if (kind === 'failure' || kind === 'long-partial' && requests > 1) {
          return { ok: false, status: 503, text: async () => 'unavailable' };
        }
        return { ok: true, headers: { get: () => 'audio/wav' },
          blob: async () => new Blob([new Uint8Array([0])], { type: 'audio/wav' }) };
      },
      _noteTtsEngine() {},
      _setState(key, value) { this[key] = value; },
      onError() {},
    });
    const text = kind.startsWith('long-')
      ? 'NEXUS report: ' + 'The delegated work is complete and verified. '.repeat(8)
      : 'NEXUS report: completed.';
    target.queueBackgroundSpeech(text, {
      isCurrent: () => current, onComplete: status => completions.push(status),
    });
    await new Promise(resolve => setImmediate(resolve));
    if (kind === 'long-stopped-synthesis') {
      assert.equal(clips.length, 0);
      target.interruptBackgroundSpeech();
      releaseBackground();
      await new Promise(resolve => setImmediate(resolve));
      await new Promise(resolve => setImmediate(resolve));
      assert.equal(clips.length, 0, 'interrupted streamed synthesis never plays');
      assert.deepEqual(revoked, ['blob:fixture'], 'discarded synthesis revokes its blob URL exactly once');
    } else if (kind.endsWith('routing-cycle')) {
      const helper = appSource.match(/function beginHandoffChatSubmission\(\) \{[\s\S]*?\n      \}/);
      assert(helper);
      const routing = vm.createContext({
        experience: 'chat', handoffRoutingInFlight: 0, handoffSubmissionGeneration: 0,
        window: { Frost: { voiceController: target } },
      });
      vm.runInContext(helper[0], routing);
      const finish = routing.beginHandoffChatSubmission();
      assert.equal(clips[0].paused, true, 'submission interrupts playback before async routing');
      assert.equal(routing.handoffRoutingInFlight, 1, 'routing is not a Chat pause');
      await new Promise(resolve => setImmediate(resolve));
      finish();
      finish();
      assert.equal(routing.handoffRoutingInFlight, 0, 'routing completion clears its pause hold once');
      clips[0].end();
    } else if (kind.includes('delayed-')) {
      assert.equal(clips.length, 0, 'background synthesis remains pending');
      current = false;
      const foreground = target.speak('A newer foreground reply.', { voiceInput: false });
      await new Promise(resolve => setImmediate(resolve));
      assert.equal(clips.length, 1);
      const foregroundAudio = clips[0];
      const foregroundResolve = target._resolveCurrentAudio;
      releaseBackground();
      await new Promise(resolve => setImmediate(resolve));
      await new Promise(resolve => setImmediate(resolve));
      assert.equal(clips.length, 1, 'stale synthesis never creates or plays another audio handle');
      assert.equal(target.currentAudio, foregroundAudio, 'stale synthesis cannot replace or clear foreground audio');
      assert.equal(target._resolveCurrentAudio, foregroundResolve, 'foreground interruption remains attached');
      assert.equal(target.isSpeaking, true, 'stale synthesis cannot clear newer speaking state');
      target.interruptBackgroundSpeech();
      assert.equal(foregroundAudio.paused, false, 'background cancellation cannot stop a newer foreground clip');
      foregroundAudio.end();
      await foreground;
    } else if (kind.endsWith('conversation-switch')) {
      const start = appSource.indexOf('      function openConversation(id) {');
      const end = appSource.indexOf('        return fetch(', start);
      assert(start >= 0 && end > start, 'execute the real context invalidation before the conversation read');
      const chat = vm.createContext({
        historyClearing: false, visionPreviousModel: null, experience: 'chat',
        retireChatTurnView() {},
        activeClientTurn: { clearHolding() { chat.holdingCleared = true; } },
        nativeConversationMode: true, nativeConversationReadOnly: false,
        historyClearGeneration: 1, nativeBrowserView: null, browserConversationGeneration: 1,
        historyStatus: {}, window: { Frost: { voiceController: target } },
      });
      vm.runInContext(appSource.slice(start, end) + '\n      }', chat);
      const oldAudio = clips[0];
      if (oldAudio) assert.equal(oldAudio.paused, false);
      else assert.equal(target._backgroundSpeechQueue.length, 1, 'busy Chat holds the first report pending');
      target.queueBackgroundSpeech('Queued report without a caller currentness guard.', {
        onComplete: status => completions.push(status),
      });
      const requestCount = requests;
      chat.openConversation('another-chat');
      assert.equal(chat.holdingCleared, true, 'switching Chat immediately removes the old holding status');
      current = false;
      assert.equal(chat.browserConversationGeneration, 2);
      if (oldAudio) assert.equal(oldAudio.paused, true, 'switching Chat immediately pauses a playing report');
      assert.deepEqual(completions, ['stale', 'stale'],
        'context switch invalidates active and pending reports, including producers without isCurrent');
      assert.equal(target._backgroundSpeechPlayback || null, null, 'context switch releases receipt-lock ownership');
      assert.equal(target._backgroundSpeechQueue.length, 0, 'old-context queue is drained without starting speech');
      assert.equal(target._backgroundSpeechTimer, null, 'pending-only context cancellation clears its retry timer');
      if (oldAudio) oldAudio.end();
      await new Promise(resolve => setImmediate(resolve));
      await new Promise(resolve => setImmediate(resolve));
      assert.equal(requests, requestCount, 'cancellation cannot synthesize a queued old-context report');
      assert.deepEqual(completions, ['stale', 'stale'], 'late ended event cannot acknowledge partial playback');
      if (kind.startsWith('long-')) {
        assert(clips.every(audio => audio.paused), 'no remaining streamed chunks play in the wrong Chat');
      }
      current = true;
      target.isProcessing = false;
      target.queueBackgroundSpeech('NEXUS report: retry at the source Chat pause.', {
        isCurrent: () => current, onComplete: status => completions.push(status),
      });
      await new Promise(resolve => setImmediate(resolve));
      const retry = clips.at(-1);
      assert.notEqual(retry, oldAudio, 'returning to the source pause offers an unacknowledged report again');
      retry.end();
    } else if (kind.endsWith('chat-cycle')) {
      const begin = appSource.match(/function beginClientTurn\(cancel, signal, voiceInput\) \{[\s\S]*?\n      \}/);
      const end = appSource.match(/function endChatTurn\(turn, keepMonitor\) \{[\s\S]*?\n      \}/);
      assert(begin && end);
      const chat = vm.createContext({
        activeClientTurn: null, chatInFlight: true, clientTurnGeneration: 0,
        isStreaming: true, sendBtn: { disabled: true }, syncStopResponseControl() {},
        window: { Frost: { voiceController: target } },
      });
      target.beginPendingModelTurn = () => ({ finish() {} });
      vm.runInContext(begin[0] + '\n' + end[0], chat);
      const turn = chat.beginClientTurn(() => {}, null, false);
      assert.equal(clips[0].paused, true, 'starting text Chat immediately interrupts report playback');
      chat.endChatTurn(turn);
      clips[0].end();
      assert.equal(chat.chatInFlight, false, 'Chat can finish before the old report settles');
    } else if (kind === 'muted') {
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
      assert.equal(clips[0].paused, true, 'muting immediately interrupts active report audio instead of holding its lock');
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
  assert.deepEqual(await playbackCase('chat-cycle'), ['stale'],
    'a Chat turn starting and ending during a report permanently invalidates that playback');
  assert.deepEqual(await playbackCase('long-chat-cycle'), ['stale'],
    'Chat immediately interrupts a streamed background report too');
  assert.deepEqual(await playbackCase('conversation-switch'), ['stale', 'stale', 'spoken'],
    'short report playback stops on conversation switch and only a later complete retry is acknowledged');
  assert.deepEqual(await playbackCase('long-conversation-switch'), ['stale', 'stale', 'spoken'],
    'streamed report playback stops on conversation switch and partial delivery remains unacknowledged');
  assert.deepEqual(await playbackCase('queued-only-conversation-switch'), ['stale', 'stale', 'spoken'],
    'switching a busy Chat cancels queued-only reports but permits new-context speech');
  assert.deepEqual(await playbackCase('routing-cycle'), ['stale'],
    'short playback cannot survive submission and settle as spoken during routing');
  assert.deepEqual(await playbackCase('long-routing-cycle'), ['stale'],
    'streamed playback cannot survive submission and settle as spoken during routing');
  assert.deepEqual(await playbackCase('delayed-success'), ['stale'],
    'delayed background success cannot clobber a newer foreground clip');
  assert.deepEqual(await playbackCase('delayed-failure'), ['stale'],
    'delayed background failure cannot clear a newer foreground clip');
  assert.deepEqual(await playbackCase('long-delayed-success'), ['stale'],
    'a delayed streaming chunk cannot replace newer foreground audio or clear its speaking state');
  assert.deepEqual(await playbackCase('long-stopped-synthesis'), ['stale'],
    'interruption disposes in-flight synthesized audio without a durable receipt');

  for (const start of ['      function sendMessage() {', '      window._frostTryAgentTask = function(text, options) {']) {
    const methodStart = appSource.indexOf(start);
    const submissionStart = appSource.indexOf('beginHandoffChatSubmission()', methodStart);
    const turnStart = appSource.indexOf('doOpenclawTurn(', methodStart);
    assert(methodStart >= 0 && submissionStart > methodStart && submissionStart < turnStart,
      'typed and voice native submissions invalidate reports before any asynchronous routing');
    assert.match(appSource.slice(turnStart, turnStart + 600),
      /\.finally\(finish\)/, 'routing holds are released on both success and failure');
  }
  assert.deepEqual(await playbackCase('interrupted'), ['failed'], 'interrupted audio cannot acknowledge a report');
  assert.deepEqual(await playbackCase('muted-during-playback'), ['stale'],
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
  const { controller: ack } = controllerWithTimers();
  const events = [], errors = [];
  Object.assign(ack, {
    config: { WHISPER_LANGUAGE: 'en', VOICE_ID: 'frost', VOICE_ID_VERIFIED: true },
    _ackClips: new Map(),
    _audioEvent: (_timing, _item, event) => events.push(event),
    onError: message => errors.push(message),
  });
  ack._playAcknowledgement({});
  assert.deepEqual(events, ['end-of-speech', 'playback-error']);
  assert.match(errors[0], /XTTS acknowledgement audio is unavailable/);
  const audio = { paused: false, muted: false, volume: 1, play: async () => {}, pause() {} };
  ack._ackClips.set('en', audio);
  events.length = 0;
  ack._playAcknowledgement({});
  audio.onplaying();
  audio.onended();
  await ack._ackPlayback;
  assert.deepEqual(events, ['end-of-speech', 'playback-started', 'playback-ended']);
  ack.config.VOICE_ID = 'frost_clean';
  events.length = 0;
  ack._playAcknowledgement({});
  assert.deepEqual(events, ['end-of-speech', 'playback-error'], 'a different voice cannot use these clips');
  ack.config.VOICE_ID = 'frost';
  ack.config.VOICE_ID_VERIFIED = false;
  events.length = 0;
  ack._playAcknowledgement({});
  assert.deepEqual(events, ['end-of-speech', 'playback-error'], 'an unverified voice cannot use these clips');

  const { webcrypto, createHash } = require('node:crypto');
  const assets = {};
  const audioPaths = [];
  const globals = {
    crypto: webcrypto,
    URL: { createObjectURL(blob) { audioPaths.push(blob); return 'blob:verified'; } },
    Audio: class { load() {} },
    fetch: async assetPath => {
      const bytes = fs.readFileSync(path.join(root, 'public', assetPath.slice(1)));
      assets[assetPath] = bytes;
      return { ok: true, headers: { get: () => 'audio/wav' },
        arrayBuffer: async () => Uint8Array.from(bytes).buffer };
    },
  };
  const loaded = controllerWithTimers(globals).controller;
  loaded._ackClips = new Map();
  await loaded._loadAcknowledgementClips();
  assert.equal(loaded._ackClips.size, 2);
  assert.equal(audioPaths.length, 2);
  for (const asset of Object.values(loaded.constructor.acknowledgementAssets)) {
    const bytes = assets[asset.path];
    assert.equal(createHash('sha256').update(bytes).digest('hex'), asset.sha256);
    assert.equal(bytes.toString('ascii', 0, 4), 'RIFF');
    assert.equal(bytes.toString('ascii', 8, 12), 'WAVE');
    assert.ok(bytes.length > 1000 && bytes.some((byte, index) => index > 44 && byte !== 0));
  }
  for (const badResponse of [
    { ok: true, headers: { get: () => 'text/html' }, arrayBuffer: async () => new ArrayBuffer(16) },
    { ok: true, headers: { get: () => 'audio/wav' }, arrayBuffer: async () => new ArrayBuffer(16) },
    { ok: false, headers: { get: () => 'audio/wav' } },
  ]) {
    const rejected = controllerWithTimers({ ...globals, fetch: async () => badResponse }).controller;
    rejected._ackClips = new Map();
    await rejected._loadAcknowledgementClips();
    assert.equal(rejected._ackClips.size, 0, 'fallback, changed bytes and failed responses never become playable');
  }
  console.log('frost-background-task-speech: 6 checks passed');
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
