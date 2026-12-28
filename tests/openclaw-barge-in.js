'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const vm = require('vm');

const root = path.join(__dirname, '..');
const sourceDir = path.join(root, 'public', 'js', 'frost');
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'openclaw-barge-in-'));

try {
  fs.writeFileSync(path.join(tempDir, 'package.json'), JSON.stringify({ type: 'module' }));
  for (const file of fs.readdirSync(sourceDir)) {
    if (file.endsWith('.js')) {
      fs.copyFileSync(path.join(sourceDir, file), path.join(tempDir, file));
    }
  }
  fs.writeFileSync(path.join(tempDir, 'run.mjs'), `
    import assert from 'node:assert';
    import { createRequire } from 'node:module';
    import { VoiceController } from './VoiceController.js';
    import { VOICE_CONFIG } from './config.js';
    import { isMeasuredRoomFloor } from './voiceTranscript.js';
    import './sourcePolicy.js';

    let processor;
    const sent = [];
    const states = [];
    const interruptions = [];
    const hub = {
      async acquire() {
        return {
          stream: {},
          source: { connect() {} },
          context: {
            destination: {},
            createScriptProcessor() {
              processor = { connect() {}, disconnect() {}, onaudioprocess: null };
              return processor;
            },
          },
        };
      },
      trackNode() {},
      release() {},
    };
    globalThis.window = {
      FrostSourcePolicy: globalThis.FrostSourcePolicy,
      location: { protocol: 'https:', host: 'example.test' },
      FrostAudioHub: { sharedAudioHub: hub },
      _frostSetListening() {},
      _frostSetSpeaking() {},
      _frostSetAudioLevel() {},
      SNFXTime: { preferences: { siteTimeZone: 'UTC' } },
      dispatchEvent() { return true; },
    };
    globalThis.self = globalThis.window;
    globalThis.WebSocket = { OPEN: 1 };

    const voice = new VoiceController({}, {
      onStateChange: (state) => states.push(state),
      onInterrupted: (event) => interruptions.push(event),
    });
    voice.realtimeWs = {
      readyState: 1,
      send(value) { sent.push(JSON.parse(value)); },
    };
    voice.isSpeaking = true;
    let stopped = 0;
    voice._scheduledSources = [{ source: { stop() { stopped += 1; } } }];
    await voice._startRealtimeMic();

    function frame(level) {
      const samples = new Float32Array(4096);
      samples.fill(level);
      processor.onaudioprocess({
        inputBuffer: { getChannelData: () => samples },
      });
    }

    frame(0.2);
    frame(0.2);
    frame(0.2);
    assert.strictEqual(sent.length, 0, 'realtime playback must gate microphone frames');
    voice._handleRealtimeEvent(JSON.stringify({ type: 'input_audio_buffer.speech_started' }));
    assert.strictEqual(stopped, 0, 'delayed speech-start must not interrupt playback');
    assert.deepStrictEqual(interruptions, []);
    assert.strictEqual(voice.isSpeaking, true);
    assert.strictEqual(voice.isRecording, true);

    voice.isSpeaking = false;
    voice._acknowledgementPlaying = true;
    frame(0.2);
    assert.strictEqual(sent.length, 0, 'acknowledgement must gate realtime microphone frames');
    voice._acknowledgementPlaying = false;
    frame(0.2);
    assert.strictEqual(sent[0].type, 'input_audio_buffer.append',
      'realtime microphone frames resume after playback');

    const httpVoice = new VoiceController({}, {
      onStateChange() {},
      onInterrupted: (event) => interruptions.push(event),
    });
    let speechStops = 0;
    let audioStops = 0;
    let pauses = 0;
    let aborts = 0;
    httpVoice._httpBargeInDetected = true;
    httpVoice._activeSpeech = { stop() { speechStops += 1; } };
    httpVoice._stopAudioPlayback = () => { audioStops += 1; };
    httpVoice.currentAudio = { currentTime: 8, pause() { pauses += 1; } };
    httpVoice._activeChatAbort = { abort() { aborts += 1; } };
    httpVoice._interruptHttpSpeech();
    assert.strictEqual(speechStops, 1, 'HTTP barge-in abandons queued speech');
    assert.strictEqual(audioStops, 1, 'HTTP barge-in stops scheduled audio');
    assert.strictEqual(pauses, 1, 'HTTP barge-in pauses current audio');
    assert.strictEqual(aborts, 1, 'HTTP barge-in aborts active generation');
    assert.deepStrictEqual(interruptions.at(-1), { transport: 'http' },
      'HTTP barge-in is surfaced to the chat UI');
    assert.strictEqual(httpVoice.isSpeaking, false);

    const explicitStop = new VoiceController({}, { onStateChange() {}, onInterrupted() {} });
    let responseCancelled = 0;
    let explicitSpeechStopped = 0;
    let explicitAudioPaused = 0;
    let recorderStopped;
    explicitStop.conversationActive = true;
    explicitStop.isSpeaking = true;
    explicitStop.isSynthesizing = true;
    explicitStop._pendingModelTurn = { cancel() { responseCancelled++; } };
    explicitStop._activeSpeech = { stop() { explicitSpeechStopped++; } };
    explicitStop.currentAudio = { currentTime: 4, pause() { explicitAudioPaused++; } };
    explicitStop._stopRecorder = reason => { recorderStopped = reason; };
    explicitStop.resumeListening = () => {};
    explicitStop.stopResponse();
    assert.strictEqual(responseCancelled, 1);
    assert.strictEqual(explicitSpeechStopped, 1);
    assert.strictEqual(explicitAudioPaused, 1);
    assert.strictEqual(explicitStop.currentAudio.currentTime, 0);
    assert.strictEqual(explicitStop.isSpeaking, false);
    assert.strictEqual(explicitStop.isSynthesizing, false);
    assert.strictEqual(explicitStop.conversationActive, false);
    assert.strictEqual(recorderStopped, 'responseStopped');
    assert.strictEqual(explicitStop._pendingModelTurn, null);
    const mutedCapture = new VoiceController({}, { onStateChange() {} });
    mutedCapture.muted = true;
    mutedCapture._pauseTriggerSources = () => { throw new Error('Muted capture reached microphone setup'); };
    await mutedCapture.startRecording();
    await mutedCapture.startRealtimeSession();
    assert.equal(mutedCapture.isRecording, false, 'Manual capture cannot bypass Mic off');
    const captureOnly = new VoiceController({}, { onStateChange() {} });
    let captureReason;
    let captureReleased = 0;
    captureOnly.conversationActive = true;
    captureOnly._activeTranscription = {};
    captureOnly._stopRecorder = reason => { captureReason = reason; };
    captureOnly._cleanupRecording = () => { captureReleased++; };
    captureOnly._activeSpeech = { stop() { throw new Error('Muting capture stopped speaker output'); } };
    const nativePending = { cancel() { throw new Error('Muting capture cancelled native work'); } };
    captureOnly._pendingModelTurn = nativePending;
    captureOnly.stopCapture();
    assert.equal(captureReason, 'muted');
    assert.equal(captureReleased, 1);
    assert.equal(captureOnly._activeTranscription, null);
    assert.equal(captureOnly.conversationActive, false);
    assert.equal(captureOnly._pendingModelTurn, nativePending,
      'Mute controls microphone capture, not native task cancellation');

    let armedWith = null;
    httpVoice.startRecording = async (options) => { armedWith = options; };
    httpVoice.conversationActive = true;
    httpVoice.isRecording = false;
    httpVoice.config.OPENCLAW_BROWSER_TALK = false;
    httpVoice._armHttpBargeIn();
    await Promise.resolve();
    assert.deepStrictEqual(armedWith, { bargeIn: true });

    const originalRecorderHub = window.FrostAudioHub.sharedAudioHub;
    const originalMediaRecorder = globalThis.MediaRecorder;
    for (const failure of [
      { stage: 'analyser', name: 'TypeError', permission: 'granted', message: /Voice recording could not start/ },
      { stage: 'recorder', name: 'NotSupportedError', permission: 'granted', message: /Voice recording could not start/ },
      { stage: 'recorder', name: 'NotAllowedError', permission: 'granted', message: /Voice recording could not start/ },
      { stage: 'recorder', name: 'SecurityError', permission: 'granted', message: /Voice recording could not start/ },
      { stage: 'start', name: 'NotSupportedError', permission: 'granted', message: /Voice recording could not start/ },
      { stage: 'acquire', name: 'NotAllowedError', permission: 'denied', message: /Mic access denied/ },
      { stage: 'acquire', name: 'SecurityError', permission: 'denied', message: /Mic access denied/ },
      { stage: 'acquire', name: 'NotReadableError', permission: 'unavailable', message: /Microphone unavailable/ },
      { stage: 'acquire', name: 'TypeError', permission: 'unavailable', message: /Microphone unavailable/ },
    ].flatMap(failure => [false, true].map(bargeIn => ({ ...failure, bargeIn })))) {
      const errors = [];
      const released = [];
      let resumed = 0;
      const recording = new VoiceController({}, {
        onStateChange() {},
        onError: message => errors.push(message),
      });
      recording.muted = false;
      recording.micPermission = 'unknown';
      recording._pendingModelTurn = { interrupted: false };
      recording.resumeListening = () => { resumed += 1; };
      const injected = () => { throw Object.assign(new Error('synthetic ' + failure.stage), { name: failure.name }); };
      window.FrostAudioHub.sharedAudioHub = {
        async acquire() {
          if (failure.stage === 'acquire') injected();
          return {
            stream: {},
            source: { connect() {} },
            context: {
              createAnalyser() {
                if (failure.stage === 'analyser') injected();
                return {};
              },
            },
          };
        },
        trackNode() {},
        release(id) { released.push(id); },
      };
      globalThis.MediaRecorder = class {
        constructor() {
          this.state = 'inactive';
          if (failure.stage === 'recorder') injected();
        }
        start() {
          if (failure.stage === 'start') injected();
        }
      };
      await recording.startRecording({ bargeIn: failure.bargeIn });
      assert.strictEqual(recording.micPermission, failure.permission, failure.stage + ':' + failure.name);
      assert.strictEqual(errors.length, 1, 'Every failure stays visible');
      assert.match(errors[0], failure.message);
      assert.strictEqual(recording.isRecording, false, 'Failure clears recorder state');
      assert.strictEqual(Boolean(recording._httpBargeInMonitor), false,
        'Failed recorder start must not leave a phantom barge-in monitor');
      assert.strictEqual(recording._pendingModelTurn.interrupted, false,
        'Optional recorder failure must not cancel the typed model turn');
      assert.strictEqual(recording.muted, false, 'Failure does not change opted-in mute preference');
      assert.strictEqual(resumed, 1, 'Existing trigger-resume policy is preserved');
      assert.deepStrictEqual(released, failure.stage === 'acquire' ? [] : ['recorder'],
        'A successfully acquired recorder claim is released on setup failure');
    }
    const explicitAcquireErrors = [];
    const acquiring = new VoiceController({}, {
      onStateChange() {}, onError: message => explicitAcquireErrors.push(message),
    });
    acquiring.resumeListening = () => {};
    let completeAcquisition;
    let releasedAcquisition = 0;
    window.FrostAudioHub.sharedAudioHub = {
      acquire: () => new Promise(resolve => { completeAcquisition = resolve; }),
      release() { releasedAcquisition++; },
    };
    const acquisition = acquiring.startRecording();
    assert.strictEqual(typeof completeAcquisition, 'function',
      'The positive control must reach pending microphone acquisition');
    acquiring.stopResponse();
    completeAcquisition({
      stream: {}, source: { connect() { throw new Error('Stopped capture must not start'); } },
      context: { createAnalyser() { throw new Error('Stopped capture must not create an analyser'); } },
    });
    await acquisition;
    assert.equal(explicitAcquireErrors.length, 0, 'A stopped acquisition must not resume recorder setup');
    assert.equal(acquiring.isRecording, false);
    assert.equal(releasedAcquisition, 1, 'A late microphone claim must be released after Stop');
    window.FrostAudioHub.sharedAudioHub = originalRecorderHub;
    globalThis.MediaRecorder = originalMediaRecorder;

    const originalWorkletNode = globalThis.AudioWorkletNode;
    const originalAudioNow = Date.now;
    let audioNow = 5000;
    let detectorNode;
    const moduleUrls = [];
    globalThis.AudioWorkletNode = class {
      constructor(context, name) {
        assert.equal(name, 'frost-wake-word-processor');
        this.port = {};
        detectorNode = this;
      }
      connect() {}
      disconnect() {}
    };
    try {
      Date.now = () => audioNow;
      const detector = new VoiceController({}, { onStateChange() {} });
      detector.isRecording = true;
      detector.mediaRecorder = {};
      detector._audioHub = { trackNode() {}, release() {} };
      detector._stopSttStream = () => {};
      const claim = {
        context: {
          destination: {},
          audioWorklet: { async addModule(url) { moduleUrls.push(url); } },
        },
        source: { connect() {} },
      };
      let armed = true;
      const onsets = [];
      await detector._startHttpBargeInDetector(
        claim, detector.mediaRecorder, () => armed, at => onsets.push(at));
      assert.deepEqual(moduleUrls, ['/js/frost/wake-word-processor.js?v=1']);
      const capturedFrame = level => {
        audioNow += 250; // UI message delivery is slower than captured audio.
        detectorNode.port.onmessage({
          data: { type: 'audio-chunk', data: new Float32Array(1280).fill(level) },
        });
      };
      for (let i = 0; i < 3; i++) capturedFrame(0.2);
      assert.equal(onsets.length, 0, '240 ms of sound must not interrupt despite delayed delivery');
      capturedFrame(0);
      capturedFrame(0);
      for (let i = 0; i < 6; i++) capturedFrame(0.2);
      assert.equal(onsets.length, 0, 'Quiet audio must reset the audio-thread onset');
      capturedFrame(0);
      capturedFrame(0.2);
      assert.equal(onsets.length, 1, 'Captured speech must interrupt despite slow UI delivery');
      assert.equal(onsets[0], 5400, 'Onset trim must follow captured audio, not delayed callbacks');
      armed = false;
      for (let i = 0; i < 8; i++) capturedFrame(0.2);
      assert.equal(onsets.length, 1, 'Unarmed voice must not interrupt');
      armed = true;
      capturedFrame(0.2);
      assert.equal(onsets.length, 1, 'Unarmed audio must not become onset evidence');
      detector._cleanupRecording();
      assert.equal(detectorNode.port.onmessage, null, 'Cleanup detaches audio-thread messages');
      let releaseModule;
      detector.isRecording = true;
      detector.mediaRecorder = {};
      const pendingDetector = detector._startHttpBargeInDetector({
        ...claim, context: {
          ...claim.context,
          audioWorklet: { addModule: () => new Promise(resolve => { releaseModule = resolve; }) },
        },
      }, detector.mediaRecorder, () => true, () => { throw Error('Stale detector started'); });
      detector._cleanupRecording();
      releaseModule();
      await pendingDetector;
      assert.equal(detector._bargeInNode, null, 'Stopped recorder must not acquire a late detector');
    } finally {
      Date.now = originalAudioNow;
      globalThis.AudioWorkletNode = originalWorkletNode;
    }

    const realNow = Date.now;
    const realInterval = globalThis.setInterval;
    const realClearInterval = globalThis.clearInterval;
    const realTimeout = globalThis.setTimeout;
    const realClearTimeout = globalThis.clearTimeout;
    let now = 1000;
    let poll;
    let amplitude = 0;
    let stoppedRecording;
    let converted;
    let transcribed;
    const recording = new VoiceController({}, { onStateChange() {} });
    recording.conversationActive = true;
    recording.isSpeaking = true;
    recording._startSttStream = () => {};
    recording._interruptHttpSpeech = () => { recording.isSpeaking = false; };
    recording._convertToWav = async (blob, tailMs) => {
      const bytes = new Uint8Array(await blob.arrayBuffer());
      assert.strictEqual(bytes[0], 0x1a,
        'barge-in must retain the original WebM container header');
      converted = { tailMs, bytes: bytes.length };
      return new Blob([new Uint8Array(6000)], { type: 'audio/wav' });
    };
    recording._transcribeAudio = async (blob) => { transcribed = blob; };
    hub.acquire = async () => ({
      stream: {},
      source: { connect() {} },
      context: {
        createAnalyser() {
          return {
            frequencyBinCount: 8,
            getByteTimeDomainData(data) { data.fill(128 + amplitude); },
            getByteFrequencyData(data) { data.fill(1); },
          };
        },
      },
    });
    globalThis.MediaRecorder = class {
      state = 'inactive';
      mimeType = 'audio/webm';
      start() { this.state = 'recording'; }
      stop() {
        this.state = 'inactive';
        stoppedRecording = this.onstop();
      }
    };
    try {
      Date.now = () => now;
      globalThis.setInterval = (callback) => { poll = callback; return 1; };
      globalThis.clearInterval = () => {};
      globalThis.setTimeout = () => 2;
      globalThis.clearTimeout = () => {};
      const timerClaim = await hub.acquire();
      const savedWorklet = globalThis.AudioWorkletNode;
      try {
        let captureNode;
        globalThis.AudioWorkletNode = class {
          constructor() { this.port = {}; captureNode = this; }
          connect() {}
          disconnect() {}
        };
        hub.acquire = async () => ({
          ...timerClaim,
          context: {
            ...timerClaim.context,
            destination: {},
            audioWorklet: { async addModule() {} },
          },
        });
        let cancelled = 0;
        let paused = 0;
        let interrupted = 0;
        let transcribedCapture = 0;
        const capture = new VoiceController({}, {
          onStateChange() {},
          onInterrupted(event) {
            assert.deepEqual(event, { transport: 'http' });
            interrupted++;
          },
        });
        capture.isSpeaking = true;
        capture.conversationActive = true;
        capture._pendingModelTurn = { cancel() { cancelled++; } };
        capture.currentAudio = { currentTime: 3, pause() { paused++; } };
        capture._startSttStream = () => {};
        capture._stopAudioPlayback = () => {};
        capture._convertToWav = async blob => {
          assert.equal(new Uint8Array(await blob.arrayBuffer())[0], 0x1a);
          return new Blob([new Uint8Array(6000)], { type: 'audio/wav' });
        };
        capture._transcribeAudio = async () => {
          assert(capture._turnAcoustics.peak > 10,
            'Captured onset evidence must survive missed analyser polls');
          assert.equal(isMeasuredRoomFloor(capture._turnAcoustics), false);
          transcribedCapture++;
        };
        await capture.startRecording({ bargeIn: true });
        capture.mediaRecorder.ondataavailable({ data: new Blob([new Uint8Array([0x1a, 2, 3])]) });
        const deliverCapture = level => {
          now += 250;
          poll(); // The delayed UI analyser sees silence, not the captured syllables.
          captureNode.port.onmessage({
            data: { type: 'audio-chunk', data: new Float32Array(1280).fill(level) },
          });
        };
        for (let i = 0; i < 20; i++) deliverCapture(0);
        for (let i = 0; i < 3; i++) deliverCapture(0.2);
        assert.equal(interrupted, 0, 'Integrated audio capture must reject short noise');
        for (let i = 0; i < 4; i++) deliverCapture(0.2);
        assert.equal(interrupted, 1, 'Captured onset must interrupt through the real recorder closure');
        assert.equal(cancelled, 1, 'Captured onset must cancel pending native work');
        assert.equal(paused, 1, 'Captured onset must pause the real playback owner');
        assert.equal(capture.isSpeaking, false);
        capture.mediaRecorder.ondataavailable({ data: new Blob(['retained interrupted speech']) });
        capture._stopRecorder('testComplete');
        await stoppedRecording;
        assert.equal(transcribedCapture, 1, 'Accepted audio-clock interruption must reach transcription once');
        assert.equal(captureNode.port.onmessage, null);
      } finally {
        globalThis.AudioWorkletNode = savedWorklet;
        hub.acquire = async () => timerClaim;
      }
      for (const peak of [44, 22]) {
        let interrupts = 0;
        let transcripts = 0;
        let streamStarts = 0;
        const noise = new VoiceController({}, { onStateChange() {} });
        noise.isSpeaking = true;
        noise.conversationActive = true;
        noise._startSttStream = () => { streamStarts++; };
        noise._interruptHttpSpeech = () => { interrupts++; noise.isSpeaking = false; };
        noise._transcribeAudio = async () => { transcripts++; };
        await noise.startRecording({ bargeIn: true });
        noise.mediaRecorder.ondataavailable({ data: new Blob(['noise']) });
        amplitude = peak;
        for (let index = 0; index < 3; index++) { now += 50; poll(); }
        assert.equal(interrupts, 0, 'Observed three-poll noise must not interrupt at peak ' + peak);
        assert.equal(streamStarts, 0, 'Noise must not start streaming recognition');
        amplitude = 0;
        for (let index = 0; index < 469; index++) { now += 50; poll(); }
        noise._stopRecorder('bargeMonitorEnded');
        await stoppedRecording;
        assert.equal(transcripts, 0, 'Rejected monitor noise must never become a user turn');
      }

      for (const bargeIn of [true, false]) {
        let interrupts = 0;
        let streamStarts = 0;
        const onset = new VoiceController({}, { onStateChange() {} });
        onset.isSpeaking = true;
        onset.conversationActive = true;
        onset._pendingModelTurn = { cancel() {} };
        onset._startSttStream = () => { streamStarts++; };
        onset._interruptHttpSpeech = () => {
          interrupts++;
          onset.isSpeaking = false;
          onset._pendingModelTurn = null;
        };
        await onset.startRecording({ bargeIn });
        amplitude = 30;
        for (let index = 0; index < 11; index++) { now += 1; poll(); }
        assert.equal(interrupts, 0, 'Poll count alone must not replace elapsed sound duration');
        amplitude = 0;
        now += 200; poll();
        amplitude = 30;
        for (let index = 0; index < 10; index++) { now += 50; poll(); }
        assert.equal(interrupts, 0, '450 ms since first sound is below the onset duration');
        amplitude = 0;
        now += 200; poll();
        amplitude = 30;
        for (let index = 0; index < 10; index++) { now += 50; poll(); }
        assert.equal(interrupts, 0, 'A longer quiet gap must reset the entire onset');
        now += 50; poll();
        assert.equal(interrupts, 1, '500 ms and eleven loud observations must interrupt');
        assert.equal(streamStarts, 1, 'Recognition starts once for the accepted recording');
        onset._stopRecorder('testComplete');
        await stoppedRecording;
      }

      for (const bargeIn of [true, false]) {
        let interrupts = 0;
        const syllables = new VoiceController({}, { onStateChange() {} });
        syllables.isSpeaking = true;
        syllables.conversationActive = true;
        syllables._pendingModelTurn = { cancel() {} };
        syllables._startSttStream = () => {};
        syllables._interruptHttpSpeech = () => {
          interrupts++;
          syllables.isSpeaking = false;
          syllables._pendingModelTurn = null;
        };
        await syllables.startRecording({ bargeIn });
        const levels = [30, 30, 30, 0, 30, 30, 30, 0, 30, 30, 30, 0, 30, 30];
        for (const [index, level] of levels.entries()) {
          amplitude = level;
          now += 50;
          poll();
          if (index < levels.length - 1) {
            assert.equal(interrupts, 0, 'Quiet gaps must not count as voiced observations');
          }
        }
        assert.equal(interrupts, 1,
          'Syllabic speech must interrupt despite brief gaps between voiced sounds');
        syllables._stopRecorder('testComplete');
        await stoppedRecording;
      }

      // A short answer while listening has no interruption-duration gate.
      let shortAnswers = 0;
      const listening = new VoiceController({}, { onStateChange() {} });
      listening._startSttStream = () => {};
      listening._convertToWav = async () => new Blob(['short speech']);
      listening._transcribeAudio = async () => { shortAnswers++; };
      await listening.startRecording();
      listening.mediaRecorder.ondataavailable({ data: new Blob(['yeah']) });
      amplitude = 22;
      for (let index = 0; index < 3; index++) { now += 50; poll(); }
      amplitude = 0;
      now += 500;
      listening.stopRecording();
      await stoppedRecording;
      assert.equal(shortAnswers, 1, 'A genuine short answer while listening still reaches STT');

      const followStates = [];
      const originalFollowUpSeconds = VOICE_CONFIG.FOLLOW_UP_SECONDS;
      VOICE_CONFIG.FOLLOW_UP_SECONDS = 2;
      const follow = new VoiceController({}, { onStateChange: state => followStates.push(state) });
      follow.beginConversation();
      follow.resumeListening = () => {};
      follow._startSttStream = () => {};
      follow._convertToWav = async () => new Blob([new Uint8Array(6000)]);
      follow._fetchWithRetry = async () => { throw new Error('measured silence must not reach STT'); };
      now = 100000;
      amplitude = 0;
      await follow.startRecording({ followUp: true, followUpSeconds: 8 });
      follow.mediaRecorder.ondataavailable({ data: new Blob(['silence']) });
      for (let index = 0; index < 79; index++) { now += 100; poll(); }
      assert.equal(follow.isRecording, true, 'the follow-up remains open through 7.9 seconds');
      assert(followStates.some(state => state.isRecording), 'follow-up exposes the listening state');
      now += 200; poll();
      await stoppedRecording;
      assert.equal(follow.conversationActive, false, 'silence returns to wake-word mode');
      assert.equal(follow.isRecording, false);

      const quietFollow = new VoiceController({}, { onStateChange() {} });
      quietFollow.beginConversation();
      quietFollow.resumeListening = () => {};
      quietFollow._startSttStream = () => {};
      quietFollow._convertToWav = async () => new Blob([new Uint8Array(6000)]);
      quietFollow._blobToBase64 = async () => 'audio';
      quietFollow._fetchWithRetry = async () => ({ ok: true, json: async () => ({ text: 'Quiet answer.' }) });
      let quietFollowTurns = 0;
      quietFollow._doChat = async () => { quietFollowTurns++; };
      now = 200000;
      amplitude = 8;
      await quietFollow.startRecording({ followUp: true, followUpSeconds: 8 });
      quietFollow.mediaRecorder.ondataavailable({ data: new Blob(['quiet speech']) });
      for (let index = 0; index < 81; index++) { now += 100; poll(); }
      await stoppedRecording;
      assert.equal(quietFollowTurns, 1, 'quiet speech below the endpointing threshold still reaches STT');

      let queuedFollow;
      const realFakeTimeout = globalThis.setTimeout;
      globalThis.setTimeout = callback => { queuedFollow = callback; return 2; };
      const gatedFollow = new VoiceController({}, { onStateChange() {} });
      gatedFollow.beginConversation();
      gatedFollow.resumeListening = () => {};
      gatedFollow._httpBargeInMonitor = true;
      let followStarts = 0;
      gatedFollow.startRecording = options => {
        assert.equal(options.followUp, true);
        assert.equal(options.followUpSeconds, 8);
        followStarts++;
      };
      gatedFollow._afterSpeaking(8);
      assert.equal(followStarts, 0, 'follow-up cannot begin synchronously with playback completion');
      queuedFollow();
      assert.equal(followStarts, 0, 'follow-up waits for a stopping barge-in recorder');
      assert.equal(typeof gatedFollow._followUpAfterMonitor, 'function');
      gatedFollow.muted = true;
      gatedFollow._followUpAfterMonitor();
      assert.equal(followStarts, 0, 'a stale recorder callback cannot restart capture while muted');
      gatedFollow.muted = false;
      gatedFollow._followUpAfterMonitor();
      assert.equal(followStarts, 1, 'the deferred callback starts the follow-up once it is safe');

      const acquiringFollow = new VoiceController({}, { onStateChange() {} });
      acquiringFollow.beginConversation();
      acquiringFollow.isSpeaking = true;
      acquiringFollow.resumeListening = () => {};
      let finishBargeAcquire;
      let acquiredFollowStarts = 0;
      acquiringFollow.startRecording = options => {
        if (options.bargeIn) {
          acquiringFollow.isRecording = true;
          return new Promise(resolve => { finishBargeAcquire = resolve; });
        }
        assert.equal(options.followUp, true);
        acquiredFollowStarts++;
        return Promise.resolve();
      };
      acquiringFollow._armHttpBargeIn();
      acquiringFollow.isSpeaking = false;
      acquiringFollow._afterSpeaking();
      queuedFollow();
      assert.equal(acquiredFollowStarts, 0, 'capture acquisition must finish before the follow-up');
      acquiringFollow.isRecording = false;
      finishBargeAcquire();
      for (let index = 0; index < 5; index++) await Promise.resolve();
      assert.equal(acquiredFollowStarts, 1, 'a late cancelled barge-in acquisition resumes the follow-up');

      let realtimeDelay;
      globalThis.setTimeout = (callback, delay) => { queuedFollow = callback; realtimeDelay = delay; return 2; };
      const realtimeFollow = new VoiceController({}, { onStateChange() {} });
      realtimeFollow.beginConversation();
      realtimeFollow.resumeListening = () => {};
      realtimeFollow.realtimeWs = { close() {}, onclose() { throw new Error('intentional close must not fall back'); } };
      realtimeFollow._armRealtimeFollowUp(8);
      assert.equal(realtimeDelay, 8000, 'wake follow-up overrides the configured window');
      assert.equal(realtimeFollow.isRecording, true);
      queuedFollow();
      assert.equal(realtimeFollow.conversationActive, false, 'realtime silence returns to wake mode');
      VOICE_CONFIG.FOLLOW_UP_SECONDS = originalFollowUpSeconds;
      globalThis.setTimeout = realFakeTimeout;

      amplitude = 0;
      await recording.startRecording({ bargeIn: true });
      for (let index = 0; index < 20; index += 1) {
        now += 100;
        recording.mediaRecorder.ondataavailable({
          data: new Blob([new Uint8Array([index === 0 ? 0x1a : index])]),
        });
        poll();
      }
      for (const level of [30, 30, 30, 0, 30, 30, 30, 0, 30, 30, 30, 0, 30, 30]) {
        amplitude = level;
        now += 50;
        poll();
      }
      recording.mediaRecorder.ondataavailable({ data: new Blob(['user audio']) });
      now += 800;
      recording.stopRecording();
      await stoppedRecording;
      assert.strictEqual(converted.tailMs, 1500,
        'monitor audio must be trimmed with a bounded speech onset pre-roll');
      assert.strictEqual(converted.bytes, 30, 'no encoded container fragments may be dropped');
      assert.strictEqual(transcribed.type, 'audio/wav');

      let output;
      globalThis.Audio = class {
        constructor() { output = this; }
        addEventListener() {}
        play() { return Promise.resolve(); }
        pause() {}
      };
      for (const mode of ['streamed', 'buffered']) {
        const gated = new VoiceController({}, { onStateChange() {} });
        gated.conversationActive = true;
        gated.isSpeaking = true;
        gated._startSttStream = () => {};
        gated.resumeListening = () => {};
        gated._afterSpeaking = () => {};
        let submissions = 0;
        gated._transcribeAudio = async () => { submissions++; };
        gated._playAcknowledgement = () => {};
        gated._convertToWav = async blob => blob;
        gated._speechText = () => ({ sanitizeForSpeech: text => text, hasSpeakableText: () => true });
        gated._fetchWithRetry = async () => ({
          ok: true, headers: new Headers({ 'Content-Type': 'audio/wav' }),
          blob: async () => new Blob(['audio']),
        });
        gated._noteTtsEngine = () => {};
        await gated.startRecording();
        gated.mediaRecorder.ondataavailable({ data: new Blob(['recorded audio']) });
        now += 1000;
        const playing = mode === 'streamed'
          ? gated._playSynthesized({ url: URL.createObjectURL(new Blob(['audio'])) }, null)
          : gated.speak('A test answer.');
        for (let index = 0; index < 15; index++) await Promise.resolve();
        assert(output && gated._answerPlaybackOwner, mode + ' answer must reach playback');
        await stoppedRecording;
        assert.equal(submissions, 0, mode + ' playback must discard the active recorder');
        assert.equal(gated.isRecording, false, mode + ' playback must discard the active recorder');
        await gated.startRecording();
        assert.equal(gated.isRecording, false, mode + ' playback must block a new recorder');
        output.onended();
        await playing;
        assert.equal(gated._answerPlaybackOwner, null);
        await gated.startRecording();
        assert.equal(gated.isRecording, true, mode + ' capture must resume after playback');
        gated._stopRecorder('testComplete');
        await stoppedRecording;
        output = null;
      }

      const ackGate = new VoiceController({ VOICE_ID_VERIFIED: true, VOICE_ID: 'frost' }, { onStateChange() {} });
      ackGate.conversationActive = true;
      ackGate._startSttStream = () => {};
      ackGate._audioEvent = () => {};
      ackGate.resumeListening = () => {};
      let ackSubmissions = 0;
      ackGate._transcribeAudio = async () => { ackSubmissions++; };
      const ackClip = { paused: false, muted: false, volume: 1, play: async () => {}, pause() {} };
      ackGate._ackClips.set('en', ackClip);
      await ackGate.startRecording();
      ackGate.mediaRecorder.ondataavailable({ data: new Blob(['recorded audio']) });
      ackGate._playAcknowledgement({ id: 'ack-gate', events: new Set() });
      await stoppedRecording;
      assert.equal(ackSubmissions, 0, 'acknowledgement must discard an active recorder');
      await ackGate.startRecording();
      assert.equal(ackGate.isRecording, false, 'acknowledgement must block a new recorder');
      ackClip.onplaying();
      ackClip.onended();
      await ackGate._ackPlayback;
      await ackGate.startRecording();
      assert.equal(ackGate.isRecording, true, 'capture must resume after acknowledgement');
      ackGate._stopRecorder('testComplete');
      await stoppedRecording;

      const releaseBeforeRace = hub.release;
      for (const resolveAfterPlayback of [false, true]) {
        const acquiring = new VoiceController({}, { onStateChange() {} });
        acquiring.conversationActive = true;
        let completeAcquire;
        let releases = 0;
        hub.acquire = () => new Promise(resolve => { completeAcquire = resolve; });
        hub.release = () => { releases++; };
        const starting = acquiring.startRecording();
        const playing = acquiring._playSynthesized({ url: URL.createObjectURL(new Blob(['audio'])) }, null);
        for (let index = 0; index < 5; index++) await Promise.resolve();
        assert(output && acquiring._answerPlaybackOwner, 'acquisition race must reach playback');
        if (resolveAfterPlayback) { output.onended(); await playing; }
        completeAcquire({ context: { createAnalyser() { throw new Error('stale microphone claim used'); } } });
        await starting;
        assert.equal(releases, 1, 'playback must release an in-flight microphone claim');
        assert.equal(acquiring.isRecording, false);
        assert.equal(acquiring.mediaRecorder, null);
        if (!resolveAfterPlayback) { output.onended(); await playing; }
        output = null;
      }
      hub.acquire = async () => timerClaim;
      hub.release = releaseBeforeRace;
    } finally {
      Date.now = realNow;
      globalThis.setInterval = realInterval;
      globalThis.clearInterval = realClearInterval;
      globalThis.setTimeout = realTimeout;
      globalThis.clearTimeout = realClearTimeout;
    }

    let playbackAudio;
    globalThis.Audio = class {
      constructor() { playbackAudio = this; }
      addEventListener() {}
      play() { return Promise.resolve(); }
      pause() {}
    };
    const playback = new VoiceController({}, { onStateChange() {} });
    const playing = playback._playSynthesized({
      url: URL.createObjectURL(new Blob(['audio'])),
      blob: new Blob(['audio']),
    }, null);
    for (let index = 0; index < 5; index += 1) await Promise.resolve();
    assert(playbackAudio, 'the cancellation control must start actual playback');
    playback._interruptHttpSpeech();
    await Promise.race([
      playing,
      new Promise((_, reject) => realTimeout(
        () => reject(new Error('interrupted playback never settled')), 100)),
    ]);
    assert.strictEqual(playback.currentAudio, null);

    for (const muted of [false, true]) {
      for (const active of [false, true]) {
        const textErrors = [];
        const textVoice = new VoiceController({}, {
          onStateChange() {}, onError: message => textErrors.push(message),
        });
        textVoice.muted = muted;
        textVoice.isListening = true;
        textVoice.conversationActive = active;
        textVoice.preListener = { running: true, pause() { this.running = false; } };
        let acquisitions = 0;
        let resumed = 0;
        const previousHub = window.FrostAudioHub.sharedAudioHub;
        window.FrostAudioHub.sharedAudioHub = {
          async acquire() { acquisitions += 1; throw new Error('typed microphone acquisition'); },
        };
        textVoice.resumeListening = () => { resumed += 1; textVoice.preListener.running = true; };
        textVoice._continueConversation = () => {
          throw new Error('typed speech continued the voice conversation');
        };
        textVoice._speechText = () => ({
          sanitizeForSpeech: text => text,
          hasSpeakableText: text => text !== 'emoji-only',
        });
        textVoice._noteTtsEngine = () => {};
        textVoice._fetchWithRetry = async () => ({
          ok: true, headers: new Headers({ 'Content-Type': 'audio/wav' }),
          blob: async () => new Blob(['audio']),
        });
        for (const explicitOption of [undefined, { voiceInput: false }]) {
          const typedTurn = textVoice.beginPendingModelTurn(() => {}, explicitOption);
          assert(!textVoice._pendingModelTurn, 'typed turn must not acquire voice ownership');
          typedTurn.finish();
        }
        const textSpeech = textVoice.speak('A typed answer.', { voiceInput: false });
        for (let index = 0; index < 10; index += 1) await Promise.resolve();
        assert(textVoice.currentAudio, 'typed answer playback remains available without microphone');
        assert.strictEqual(textVoice.preListener.running, false, 'typed playback must gate the active trigger');
        textVoice.currentAudio.onended();
        await textSpeech;
        await textVoice.speak('emoji-only', { voiceInput: false });
        textVoice._fetchWithRetry = async () => { throw new Error('synthetic typed TTS failure'); };
        await textVoice.speak('Failed typed playback.', { voiceInput: false });
        assert.strictEqual(textErrors.length, 1, 'typed TTS failure remains visible');
        assert.strictEqual(acquisitions, 0, 'typed lifecycle must never acquire the microphone');
        assert.strictEqual(resumed, muted || active ? 0 : 2,
          'typed playback restores only a previously active, unmuted trigger outside a conversation');
        assert.strictEqual(textVoice.isRecording, false);
        assert.strictEqual(textVoice.muted, muted, 'typed use must preserve microphone preference');
        assert.strictEqual(textVoice.preListener.running, !(muted || active),
          'typed playback must not restart a muted or conversation-owned trigger');
        window.FrostAudioHub.sharedAudioHub = previousHub;
      }
    }

    const standalone = new VoiceController({}, { onStateChange() {} });
    let standaloneArmed = 0;
    let continued = 0;
    standalone._speechText = () => ({
      sanitizeForSpeech: (text) => text,
      hasSpeakableText: () => true,
    });
    standalone._fetchWithRetry = async () => ({
      ok: true,
      headers: new Headers({ 'Content-Type': 'audio/wav' }),
      blob: async () => new Blob(['audio']),
    });
    standalone._noteTtsEngine = () => {};
    standalone.resumeListening = () => {};
    standalone._armHttpBargeIn = () => { standaloneArmed += 1; };
    standalone._continueConversation = () => { continued += 1; return true; };
    const speaking = standalone.speak('A standalone greeting.');
    for (let index = 0; index < 10; index += 1) await Promise.resolve();
    assert(standalone.currentAudio, 'standalone speech must reach playback');
    assert.strictEqual(standaloneArmed, 1, 'standalone speech may arm monitoring before playback');
    standalone._httpBargeInDetected = true;
    standalone._interruptHttpSpeech();
    await Promise.race([
      speaking,
      new Promise((_, reject) => realTimeout(
        () => reject(new Error('standalone interruption never settled')), 100)),
    ]);
    assert.strictEqual(continued, 0, 'interrupted speech must not schedule another recording');
    const standaloneErrors = [];
    standalone.onError = (error) => standaloneErrors.push(error);
    standalone._fetchWithRetry = async () => { throw new Error('synthetic TTS failure'); };
    await standalone.speak('A failed standalone greeting.');
    assert.strictEqual(standaloneErrors.length, 1,
      'standalone synthesis failure must be visible, not console-only success');
    const wakeGreeting = new VoiceController({}, { onStateChange() {} });
    let greetingMonitor = 0;
    let greetingPaused = 0;
    let greetingContinued = 0;
    wakeGreeting._speechText = standalone._speechText;
    wakeGreeting._fetchWithRetry = async () => ({
      ok: true, headers: new Headers({ 'Content-Type': 'audio/wav' }),
      blob: async () => new Blob(['audio']),
    });
    wakeGreeting._noteTtsEngine = () => {};
    wakeGreeting._pauseTriggerSources = () => { greetingPaused++; };
    wakeGreeting._armHttpBargeIn = () => { greetingMonitor++; };
    wakeGreeting._continueConversation = () => { greetingContinued++; return true; };
    const greetingPlayback = wakeGreeting.speak('Hey! What can I help you with?', { allowBargeIn: false });
    for (let index = 0; index < 10; index++) await Promise.resolve();
    assert(wakeGreeting.currentAudio, 'wake greeting must reach real playback');
    assert.equal(greetingPaused, 1, 'wake greeting must pause trigger capture');
    assert.equal(greetingMonitor, 0, 'wake greeting must not record its own speaker output');
    assert.equal(greetingContinued, 0, 'wake greeting must finish before user capture resumes');
    wakeGreeting.currentAudio.onended();
    await greetingPlayback;
    assert.equal(greetingContinued, 1, 'wake greeting must resume conversation after playback');
    const delayed = new VoiceController({}, { onStateChange() {} });
    delayed._speechText = standalone._speechText;
    delayed._noteTtsEngine = () => {};
    delayed._stopRecorder = () => {};
    delayed.resumeListening = () => {};
    let releaseSynthesis;
    delayed._fetchWithRetry = () => new Promise(resolve => { releaseSynthesis = resolve; });
    const delayedSpeech = delayed.speak('A buffered response cancelled before audio arrives.');
    for (let index = 0; index < 10; index++) await Promise.resolve();
    assert.strictEqual(typeof releaseSynthesis, 'function',
      'The control must reach the actual pending synthesis request');
    delayed.stopResponse();
    releaseSynthesis({
      ok: true, headers: new Headers({ 'Content-Type': 'audio/wav' }),
      blob: async () => new Blob(['audio']),
    });
    await Promise.race([
      delayedSpeech,
      new Promise((_, reject) => realTimeout(
        () => reject(new Error('cancelled synthesis resumed playback')), 100)),
    ]);
    assert.strictEqual(delayed.currentAudio, null, 'Late synthesis must not restart playback');
    assert.strictEqual(delayed.isSpeaking, false);
    const lateTranscripts = [];
    const lateTranscript = new VoiceController({}, {
      onStateChange() {}, onTranscript: text => lateTranscripts.push(text),
    });
    lateTranscript.resumeListening = () => {};
    lateTranscript._stopRecorder = () => {};
    lateTranscript._blobToBase64 = async () => 'audio';
    let completeTranscript;
    lateTranscript._fetchWithRetry = () => new Promise(resolve => { completeTranscript = resolve; });
    const transcribing = lateTranscript._transcribeAudio(new Blob(['x'.repeat(6000)]));
    for (let index = 0; index < 10; index++) await Promise.resolve();
    assert.equal(typeof completeTranscript, 'function', 'The control must reach pending transcription');
    lateTranscript.stopResponse();
    lateTranscript.conversationActive = true;
    lateTranscript._doChat = () => { throw new Error('Stopped transcription started a new task'); };
    completeTranscript({ ok: true, json: async () => ({ text: 'An old utterance.' }) });
    await transcribing;
    assert.equal(lateTranscripts.length, 0, 'Stopped transcription must not enter the next conversation');
    assert.equal(lateTranscript.isTranscribing, false);
    continued = 0;

    await import('./speechChunker.js');
    await import('./speechPipeline.js');
    const typedTrigger = new VoiceController({}, { onStateChange() {} });
    let typedResumes = 0;
    typedTrigger.preListener = {
      running: true,
      pause() { this.running = false; },
      resume() { typedResumes++; this.running = true; return true; },
    };
    const oldTyped = typedTrigger._createStreamingSpeech({ voiceInput: false });
    assert.equal(typedTrigger.preListener.running, false, 'streamed typed speech gates the trigger');
    await typedTrigger.resumeListening();
    assert.equal(typedResumes, 0, 'external rearm cannot open the trigger during speech');
    const newTyped = typedTrigger._createStreamingSpeech({ voiceInput: false });
    oldTyped.stop();
    assert.equal(typedResumes, 0, 'an old speech owner cannot restore a replacement trigger');
    newTyped.stop();
    assert.equal(typedResumes, 1, 'the replacement owner restores the previously active trigger');

    const streamingErrors = [];
    const streaming = new VoiceController({}, {
      onStateChange() {},
      onError: (error) => streamingErrors.push(error),
    });
    streaming.resumeListening = () => {};
    streaming._armHttpBargeIn = () => {};
    streaming._cleanForSpeech = (text) => text;
    streaming._synthesizeSpeech = async () => ({
      blob: new Blob(['audio']),
      url: URL.createObjectURL(new Blob(['audio'])),
    });
    streaming._afterSpeaking = () => { continued += 1; };
    const oldSpeech = streaming._createStreamingSpeech();
    oldSpeech.feed('An old streaming response with enough phrase context to start playing before the answer finishes. ');
    for (let index = 0; index < 10; index += 1) await Promise.resolve();
    assert(streaming.currentAudio, 'the old streaming response must reach playback');
    const oldFinish = oldSpeech.finish();
    streaming._interruptHttpSpeech();
    const replacement = streaming._createStreamingSpeech();
    await oldFinish;
    assert.strictEqual(streaming.isSpeaking, true,
      'a cancelled old response must not clear a replacement response state');
    assert.strictEqual(continued, 0, 'a cancelled old response must not rearm listening');
    replacement.stop();
    streaming._synthesizeSpeech = async () => { throw new Error('synthetic TTS failure'); };
    const failedSpeech = streaming._createStreamingSpeech();
    failedSpeech.feed('A failed response.');
    await failedSpeech.finish();
    assert.strictEqual(streamingErrors.length, 1,
      'streamed synthesis failure must be visible, not console-only success');

    let offset;
    let renderedLength;
    globalThis.OfflineAudioContext = class {
      constructor(_channels, length) { renderedLength = length; }
      async decodeAudioData() { return { duration: 3 }; }
      createBufferSource() {
        return { connect() {}, start(_at, start) { offset = start; } };
      }
      async startRendering() {
        return { getChannelData: () => new Float32Array(renderedLength) };
      }
    };
    const convertedWav = await playback._convertToWav(new Blob(['container']), 1100);
    assert.strictEqual(offset, 1.9, 'trim must occur on decoded audio, not encoded fragments');
    assert.strictEqual(convertedWav.size, 44 + Math.ceil(1.1 * 16000) * 2);
    globalThis.OfflineAudioContext = class {
      async decodeAudioData() { throw new Error('synthetic decode failure'); }
    };
    const originalBlob = new Blob(['container']);
    assert.strictEqual(await playback._convertToWav(originalBlob), originalBlob,
      'ordinary recording keeps its existing encoded-upload fallback');
    await assert.rejects(() => playback._convertToWav(originalBlob, 1100),
      /Could not decode interruption audio/,
      'failed interruption decoding must not upload the old assistant audio');

    let pendingCancelled = 0;
    const pendingVoice = new VoiceController({}, { onStateChange() {} });
    pendingVoice.isListening = true;
    let pendingArm;
    pendingVoice.startRecording = async (options) => { pendingArm = options; };
    pendingVoice.resumeListening = async () => {};
    const typedPending = pendingVoice.beginPendingModelTurn(() => { pendingCancelled += 1; }, { voiceInput: true });
    assert.deepStrictEqual(pendingArm, { bargeIn: true },
      'an explicit voice model run must listen before the first token');
    pendingVoice._interruptHttpSpeech();
    assert.strictEqual(pendingCancelled, 1);
    const nextPending = pendingVoice.beginPendingModelTurn(() => {}, { voiceInput: true });
    typedPending.finish();
    assert.strictEqual(pendingVoice._pendingModelTurn, nextPending,
      'late old cleanup must not release the new pending turn');
    assert.strictEqual(pendingVoice.isProcessing, true);
    nextPending.finish();
    pendingVoice.muted = true;
    pendingArm = null;
    const mutedPending = pendingVoice.beginPendingModelTurn(() => {}, { voiceInput: true });
    assert.strictEqual(pendingArm, null, 'voice model runs must never acquire a muted microphone');
    mutedPending.finish();

    const acknowledgement = new VoiceController({ VOICE_ID_VERIFIED: true, VOICE_ID: 'frost' }, { onStateChange() {} });
    const ackAudio = { paused: false, muted: false, volume: 1, play: async () => {}, pause() {} };
    acknowledgement._ackClips.set('en', ackAudio);
    acknowledgement._audioEvent = () => {};
    acknowledgement.resumeListening = async () => {};
    acknowledgement.isListening = true;
    let acknowledgementArms = 0;
    acknowledgement.startRecording = async () => { acknowledgementArms++; };
    acknowledgement._playAcknowledgement({ id: 'test', events: new Set() });
    const ackTurn = acknowledgement.beginPendingModelTurn(() => {}, { voiceInput: true });
    acknowledgement._armHttpBargeIn();
    assert.strictEqual(acknowledgementArms, 0, 'acknowledgement playback must gate capture');
    ackAudio.onplaying();
    ackAudio.onended();
    await acknowledgement._ackPlayback;
    await Promise.resolve();
    assert.strictEqual(acknowledgementArms, 1, 'capture must resume once after acknowledgement');
    ackTurn.finish();

    acknowledgement._playAcknowledgement({ id: 'test-2', events: new Set() });
    acknowledgement.beginPendingModelTurn(() => {}, { voiceInput: true });
    acknowledgement._pendingModelTurn = null;
    ackAudio.onplaying();
    ackAudio.onended();
    await acknowledgement._ackPlayback;
    await Promise.resolve();
    assert.strictEqual(acknowledgementArms, 1, 'an expired turn must not rearm after acknowledgement');

    acknowledgement._playAcknowledgement({ id: 'test-3', events: new Set() });
    acknowledgement.beginPendingModelTurn(() => {}, { voiceInput: true });
    const replacementAckTurn = acknowledgement.beginPendingModelTurn(() => {}, { voiceInput: true });
    ackAudio.onplaying();
    ackAudio.onended();
    await acknowledgement._ackPlayback;
    await Promise.resolve();
    assert.strictEqual(acknowledgementArms, 2, 'a replacement turn must rearm once after acknowledgement');
    replacementAckTurn.finish();

    const cleanupVoice = new VoiceController({}, { onStateChange() {} });
    cleanupVoice.isRecording = true;
    cleanupVoice.mediaRecorder = {};
    cleanupVoice._audioHub = { release() { cleanupVoice.released = true; } };
    cleanupVoice._stopSttStream = () => {};
    const newRecorder = {};
    cleanupVoice.startRecording = () => { cleanupVoice.mediaRecorder = newRecorder; cleanupVoice.isRecording = true; };
    cleanupVoice.onStateChange = state => {
      if (!state.isRecording) {
        assert.strictEqual(cleanupVoice.released, true, 'old claim must be released before notification');
        assert.strictEqual(cleanupVoice.mediaRecorder, null, 'old recorder must be cleared before notification');
        cleanupVoice.startRecording();
      }
    };
    cleanupVoice._cleanupRecording();
    assert.strictEqual(cleanupVoice.mediaRecorder, newRecorder, 'old cleanup must not erase a replacement recorder');

    let resolveModel;
    let requestSignal;
    let responses = 0;
    const modelVoice = new VoiceController({}, {
      onStateChange() {},
      onResponse() { responses += 1; },
      onError(error) { throw new Error('Old model must not report an error: ' + error); },
    });
    modelVoice.conversationActive = true;
    modelVoice.startRecording = async () => { pendingArm = true; };
    modelVoice.resumeListening = async () => {};
    modelVoice._fetchWithRetry = async (_url, options) => {
      requestSignal = options.signal;
      return new Promise(resolve => { resolveModel = resolve; });
    };
    const pendingChat = modelVoice._doChat('A slow model question.');
    for (let index = 0; index < 10; index += 1) await Promise.resolve();
    assert(requestSignal && !requestSignal.aborted, 'the pending model control must reach fetch');
    modelVoice._interruptHttpSpeech();
    assert.strictEqual(requestSignal.aborted, true, 'speech onset must abort the pending model request');
    const replacementPending = modelVoice.beginPendingModelTurn(() => {}, { voiceInput: true });
    resolveModel({ headers: new Headers(), ok: true });
    await pendingChat;
    assert.strictEqual(responses, 0, 'late pending-model output must not reach the replacement turn');
    assert.strictEqual(modelVoice._pendingModelTurn, replacementPending);
    assert.strictEqual(modelVoice.isProcessing, true,
      'late pending-model abort completion must not reset the replacement state');
    replacementPending.finish();

    let finishAgent;
    let agentSignal;
    modelVoice.tryAgentTask = (_text, options) => {
      agentSignal = options.signal;
      return new Promise(resolve => { finishAgent = resolve; });
    };
    const agentChat = modelVoice._doChat('An explicit delegated request.');
    assert(agentSignal && !agentSignal.aborted, 'voice delegation must receive its turn signal');
    modelVoice._interruptHttpSpeech();
    const newerPending = modelVoice.beginPendingModelTurn(() => {}, { voiceInput: true });
    finishAgent();
    await agentChat;
    assert(agentSignal.aborted, 'voice delegated interruption must reach the app lifecycle signal');
    assert.strictEqual(modelVoice._pendingModelTurn, newerPending,
      'late delegated receipt must not reset the replacement voice state');
    assert.strictEqual(modelVoice.isProcessing, true);
    newerPending.finish();

    let extraRearms = 0;
    modelVoice.tryAgentTask = async () => ({ status: 'direct_chat', speechHandled: true });
    modelVoice._continueConversation = () => { extraRearms++; return true; };
    await modelVoice._doChat('A routed direct voice question.');
    assert.equal(extraRearms, 0, 'a direct speech owner controls its own follow-up');

    await import('./chatStream.js');
    const revealOrder = [];
    const attributedVoice = new VoiceController({}, {
      onStateChange() {},
      onResponseStart(response) {
        revealOrder.push('execution');
        assert.strictEqual(response.headers.get('X-SNFX-Runtime-Id'), 'local');
      },
      onResponse() { revealOrder.push('text'); },
      onError(error) { throw new Error(error); },
    });
    attributedVoice.resumeListening = async () => {};
    attributedVoice._createStreamingSpeech = () => ({ feed() {}, stop() {}, finish: async () => {} });
    let readIndex = 0;
    attributedVoice._fetchWithRetry = async () => ({
      ok: true, headers: new Headers({ 'X-SNFX-Runtime-Id': 'local' }),
      body: { getReader: () => ({ read: async () => readIndex++ === 0
        ? { done: false, value: new TextEncoder().encode(
          'data: {"choices":[{"delta":{"content":"A direct voice answer."}}]}\\n\\ndata: [DONE]\\n\\n') }
        : { done: true } }) },
    });
    await attributedVoice._doChat('A direct voice question.');
    assert.deepStrictEqual(revealOrder, ['execution', 'text'],
      'voice response must expose execution before its first text delta');

    const roomFloor = { peak: 3, polls: 50, loudFrames: 0, threshold: 10 };
    assert(isMeasuredRoomFloor(roomFloor), 'measured false-turn floor must be recognized');
    assert(isMeasuredRoomFloor({ ...roomFloor, peak: 0 }), 'digital silence must be recognized');
    for (const peak of [1, 2, 4, 5, 6]) {
      assert(isMeasuredRoomFloor({ ...roomFloor, peak }), 'measured silence corpus must not reach recognition');
    }
    for (const invalid of [
      null, {}, { ...roomFloor, polls: 0 }, { ...roomFloor, polls: 9 },
      { ...roomFloor, polls: 1001 }, { ...roomFloor, polls: 10.5 },
      { ...roomFloor, peak: NaN }, { ...roomFloor, peak: -1 },
      { ...roomFloor, peak: '1' }, { ...roomFloor, threshold: 1 },
      { ...roomFloor, threshold: 6 },
      { ...roomFloor, loudFrames: 1 },
    ]) assert(!isMeasuredRoomFloor(invalid), 'incomplete or contradictory evidence is not silence');

    const quietTranscripts = [];
    const quietVoice = new VoiceController({}, {
      onStateChange() {}, onTranscript: text => quietTranscripts.push(text),
    });
    quietVoice.conversationActive = true;
    quietVoice.beginConversation();
    let rearmed = 0;
    const savedTimeout = globalThis.setTimeout;
    quietVoice.startRecording = () => { rearmed += 1; };
    let quietRequests = 0;
    let quietChats = 0;
    quietVoice._blobToBase64 = async () => '';
    quietVoice._fetchWithRetry = async () => {
      quietRequests += 1;
      return { ok: true, json: async () => ({ text: 'A quiet genuine utterance.' }) };
    };
    quietVoice._doChat = async () => { quietChats += 1; };
    quietVoice._turnAcoustics = roomFloor;
    try {
      globalThis.setTimeout = callback => { callback(); return 1; };
      await quietVoice._transcribeAudio(new Blob([new Uint8Array(6000)]));
    } finally {
      globalThis.setTimeout = savedTimeout;
    }
    assert.strictEqual(quietRequests, 0, 'room floor must not reach the recognizer');
    assert.strictEqual(quietChats, 0, 'room floor must not dispatch a model turn');
    assert.deepStrictEqual(quietTranscripts, [''], 'room floor must not appear as user words');
    assert.strictEqual(quietVoice._turnAcoustics, null, 'room-floor measurement must not leak to next turn');
    assert.strictEqual(rearmed, 1, 'room-floor rejection must rearm continuous listening');
    assert.strictEqual(quietVoice.conversationActive, true);
    assert.strictEqual(quietVoice._unusableTurns, 1, 'rejected silence must retain existing idle bounds');
    for (const acoustics of [
      { ...roomFloor, peak: 8 }, { ...roomFloor, peak: 9 },
      { ...roomFloor, peak: 17, loudFrames: 1 },
      { peak: 128, loudFrames: 42, polls: 109, threshold: 10 },
      null,
    ]) {
      assert(!isMeasuredRoomFloor(acoustics), 'quiet speech must not use the endpointing threshold as a gate');
      quietVoice._turnAcoustics = acoustics;
      await quietVoice._transcribeAudio(new Blob([new Uint8Array(6000)]));
    }
    assert.strictEqual(quietRequests, 5, 'quiet and unmeasured clips must retain transcription');
    assert.strictEqual(quietChats, 5, 'quiet speech must retain automatic conversation dispatch');

    const transcriptionVoice = new VoiceController({}, { onStateChange() {} });
    transcriptionVoice.conversationActive = true;
    transcriptionVoice.resumeListening = async () => {};
    transcriptionVoice._blobToBase64 = async () => '';
    let finishOldModel;
    let finishNextTranscription;
    let transcriptionRequests = 0;
    transcriptionVoice._fetchWithRetry = async () => {
      transcriptionRequests += 1;
      if (transcriptionRequests === 1) return { ok: true, json: async () => ({ text: 'A first utterance.' }) };
      return new Promise(resolve => { finishNextTranscription = resolve; });
    };
    transcriptionVoice._doChat = async () => new Promise(resolve => { finishOldModel = resolve; });
    const oldTranscription = transcriptionVoice._transcribeAudio(new Blob([new Uint8Array(6000)]));
    for (let index = 0; index < 10; index += 1) await Promise.resolve();
    assert(finishOldModel, 'transcription ownership control must reach the old model await');
    assert.strictEqual(transcriptionVoice._activeTranscription, null,
      'transcription ownership must end before model execution');
    const nextTranscription = transcriptionVoice._transcribeAudio(new Blob([new Uint8Array(6000)]));
    for (let index = 0; index < 10; index += 1) await Promise.resolve();
    finishOldModel();
    await oldTranscription;
    assert.strictEqual(transcriptionVoice.isTranscribing, true,
      'a completed model must not clear the replacement transcription');
    transcriptionVoice.conversationActive = false;
    finishNextTranscription({ ok: true, json: async () => ({ text: '' }) });
    await nextTranscription;
    assert.strictEqual(transcriptionVoice.isTranscribing, false);

    for (const pending of [false, true]) {
      const duplicateVoice = new VoiceController({}, {
        onStateChange() {},
        onTranscript() { throw new Error('duplicate transcript must not be delivered'); },
      });
      duplicateVoice.conversationActive = true;
      duplicateVoice._voiceTiming = { id: 'b0b13130-1f91-4b89-a51a-11e23a2abcde', events: new Set() };
      const captureTiming = { id: 'a0b13130-1f91-4b89-a51a-11e23a2abcde', events: new Set() };
      duplicateVoice._pendingModelTurn = pending ? {} : null;
      duplicateVoice._blobToBase64 = async () => '';
      duplicateVoice._fetchWithRetry = async (_url, options) => {
        assert.strictEqual(JSON.parse(options.body).turnId, captureTiming.id,
          'capture must retain its own turn ID even when a later capture replaces the current timing');
        return { ok: true, json: async () => ({ text: '', filtered: 'duplicate-turn' }) };
      };
      duplicateVoice._continueConversation = () => { throw new Error('duplicate must not rearm capture'); };
      duplicateVoice._doChat = () => { throw new Error('duplicate must not start a chat'); };
      await duplicateVoice._transcribeAudio(new Blob([new Uint8Array(6000)]), captureTiming);
      assert.strictEqual(duplicateVoice.isTranscribing, false);
      assert.strictEqual(duplicateVoice.isProcessing, pending,
        'duplicate cleanup must preserve the state of another pending turn');
    }

    let finishEmpty, finishReplacement;
    transcriptionRequests = 0;
    transcriptionVoice._fetchWithRetry = () => new Promise(resolve => {
      if (++transcriptionRequests === 1) finishEmpty = resolve;
      else finishReplacement = resolve;
    });
    const emptyTranscription = transcriptionVoice._transcribeAudio(new Blob([new Uint8Array(6000)]));
    for (let index = 0; index < 10; index += 1) await Promise.resolve();
    const replacementTranscription = transcriptionVoice._transcribeAudio(new Blob([new Uint8Array(6000)]));
    for (let index = 0; index < 10; index += 1) await Promise.resolve();
    finishEmpty({ ok: true, json: async () => ({ text: '' }) });
    await emptyTranscription;
    assert.strictEqual(transcriptionVoice.isTranscribing, true,
      'an older empty transcript must not clear the replacement transcription');
    finishReplacement({ ok: true, json: async () => ({ text: '' }) });
    await replacementTranscription;
    assert.strictEqual(transcriptionVoice.isTranscribing, false);

    for (const status of [200, 401, 424, 502, 504]) {
      const errors = [];
      const transcripts = [];
      const httpVoice = new VoiceController({}, {
        onStateChange() {},
        onError: error => errors.push(error),
        onTranscript: text => transcripts.push(text),
      });
      httpVoice.beginConversation();
      httpVoice._unusableTurns = 1;
      httpVoice._blobToBase64 = async () => '';
      let jsonReads = 0;
      let resumes = 0;
      let captures = 0;
      let chats = 0;
      httpVoice.resumeListening = () => { resumes += 1; };
      httpVoice.startRecording = () => { captures += 1; };
      httpVoice._doChat = async () => { chats += 1; };
      httpVoice._fetchWithRetry = async (_url, _options, retry) => {
        assert.strictEqual(retry.maxRetries, 1, 'one clip must not dispatch duplicate STT work');
        assert.strictEqual(retry.retryOnTimeout, false);
        assert.strictEqual(retry.timeoutMs, 35000, 'client must outlast the server STT deadline');
        return {
          ok: status === 200,
          status,
          json: async () => { jsonReads += 1; return status === 200
            ? { text: '', filtered: 'empty' } : { error: 'Transcription failed' }; },
        };
      };
      try {
        globalThis.setTimeout = callback => { callback(); return 1; };
        await httpVoice._transcribeAudio(new Blob([new Uint8Array(6000)]));
      } finally {
        globalThis.setTimeout = savedTimeout;
      }
      assert.strictEqual(chats, 0, 'empty or failed STT must not dispatch a model');
      assert.strictEqual(httpVoice.isTranscribing, false, 'HTTP terminal must clear transcription state');
      assert.strictEqual(httpVoice.isProcessing, false);
      assert.strictEqual(httpVoice._activeTranscription, null);
      assert.strictEqual(httpVoice.conversationActive, true, 'HTTP recovery must preserve continuous conversation');
      if (status !== 200) {
        const message = status === 401 ? 'Sign in again to use transcription.'
          : status === 424 ? 'Transcription service is not configured.'
            : status === 504 ? 'Transcription timed out.' : 'Transcription failed (HTTP 502).';
        assert.deepStrictEqual(errors, [message], 'non-OK STT must surface a specific visible failure');
        assert.deepStrictEqual(transcripts, [], 'non-OK STT is not a successful empty transcript');
        assert.strictEqual(jsonReads, 0, 'failed response must not enter successful transcript parsing');
        assert.strictEqual(httpVoice._unusableTurns, 1, 'backend error must not consume the silent-turn allowance');
        assert.strictEqual(resumes, 1, 'backend error must use existing listening recovery');
        assert.strictEqual(captures, 0, 'backend error must not pretend a completed silent voice turn');
      } else {
        assert.deepStrictEqual(errors, [], 'genuine empty 200 is not an error');
        assert.deepStrictEqual(transcripts, ['']);
        assert.strictEqual(jsonReads, 1);
        assert.strictEqual(httpVoice._unusableTurns, 2, 'genuine silence must retain existing idle limits');
        assert.strictEqual(captures, 1, 'empty VAD result must rearm continuous capture');
        assert.strictEqual(resumes, 0);
      }
    }

    const require = createRequire(import.meta.url);
    window.SNFXResponseLanguage = require(${JSON.stringify(path.join(root, 'public', 'js', 'response-language.js'))});
    window.SNFXChatFailure = require(${JSON.stringify(path.join(root, 'public', 'js', 'chat-failure.js'))});
    for (const [transcript, expected] of [
      ['Show the requested view.', "Sorry, I couldn't reach the server. Check your connection and try again."],
      ['Laat de gevraagde weergave zien.', 'De server is niet bereikbaar. Controleer je verbinding.'],
    ]) for (const stage of ['delivery', 'chat']) {
      const failures = [];
      let modelCalls = 0;
      const downstream = new VoiceController({}, {
        onStateChange() {},
        onTranscript: () => { if (stage === 'delivery') throw new Error('Presentation unavailable'); },
        onError: message => failures.push(message),
      });
      downstream.conversationActive = true;
      downstream.resumeListening = () => {};
      downstream._blobToBase64 = async () => '';
      downstream._fetchWithRetry = async () => ({
        ok: true, json: async () => ({ text: transcript }),
      });
      downstream._doChat = async () => {
        modelCalls++;
        assert.strictEqual(downstream.isTranscribing, false);
        throw new Error('Native chat unavailable');
      };
      await downstream._transcribeAudio(new Blob([new Uint8Array(6000)]));
      assert.deepStrictEqual(failures, [expected],
        'successful STT followed by delivery/chat failure must not report a transcription failure');
      assert.strictEqual(modelCalls, stage === 'chat' ? 1 : 0);
      assert.strictEqual(downstream.isTranscribing, false);
      assert.strictEqual(downstream.isProcessing, false);
    }

    amplitude = 0;
    now = 10000;
    const waiting = new VoiceController({}, { onStateChange() {} });
    waiting.conversationActive = true;
    waiting.resumeListening = async () => {};
    waiting._startSttStream = () => {};
    let onsetCancellations = 0;
    try {
      Date.now = () => now;
      globalThis.setInterval = callback => { poll = callback; return 1; };
      globalThis.clearInterval = () => {};
      globalThis.setTimeout = () => 2;
      globalThis.clearTimeout = () => {};
      const longRun = waiting.beginPendingModelTurn(() => { onsetCancellations += 1; }, { voiceInput: true });
      for (let index = 0; index < 10; index += 1) await Promise.resolve();
      assert(waiting.mediaRecorder, 'pending model must acquire the real recorder path');
      for (let index = 0; index < 40; index += 1) { now += 50; poll(); }
      assert(waiting.mediaRecorder && waiting.mediaRecorder.state === 'recording',
        'long first-token delay must not stop the pending-run microphone');
      amplitude = 30;
      for (let index = 0; index < 11; index += 1) { now += 50; poll(); }
      assert.strictEqual(onsetCancellations, 1, 'bounded onset must cancel the silent pending model');
      assert.strictEqual(longRun.interrupted, true);
      assert.strictEqual(waiting.isRecording, true, 'the next utterance must retain its recorder');
      waiting._stopRecorder('teardown');
      await stoppedRecording;
      const mutedDuringRun = waiting.beginPendingModelTurn(() => { onsetCancellations += 1; }, { voiceInput: true });
      for (let index = 0; index < 10; index += 1) await Promise.resolve();
      waiting.muted = true;
      poll();
      await stoppedRecording;
      assert.strictEqual(waiting.isRecording, false, 'muting a pending run must release its recorder');
      assert.strictEqual(mutedDuringRun.interrupted, false, 'mute is not task cancellation');
      mutedDuringRun.finish();
    } finally {
      Date.now = realNow;
      globalThis.setInterval = realInterval;
      globalThis.clearInterval = realClearInterval;
      globalThis.setTimeout = realTimeout;
      globalThis.clearTimeout = realClearTimeout;
    }

    const acquisitionErrors = [];
    const acquisitionVoice = new VoiceController({}, {
      onStateChange() {},
      onError: error => acquisitionErrors.push(error),
    });
    acquisitionVoice.isListening = true;
    acquisitionVoice.resumeListening = async () => {};
    let completeAcquire;
    let releasedClaims = 0;
    hub.acquire = async () => new Promise(resolve => { completeAcquire = resolve; });
    hub.release = () => { releasedClaims += 1; };
    const completedBeforeMic = acquisitionVoice.beginPendingModelTurn(() => {}, { voiceInput: true });
    assert(completeAcquire, 'acquisition-race control must be waiting on the hub');
    completedBeforeMic.finish();
    completeAcquire({ context: { createAnalyser() { throw new Error('stale claim used'); } } });
    for (let index = 0; index < 10; index += 1) await Promise.resolve();
    assert.strictEqual(acquisitionErrors.length, 0,
      'a model ending during mic acquisition must not fabricate a microphone failure');
    assert.strictEqual(releasedClaims, 1);
    assert.strictEqual(acquisitionVoice.isRecording, false);
  `);
  const runFile = path.join(tempDir, 'run.mjs');
  execFileSync(process.execPath, [runFile], { cwd: tempDir, stdio: 'inherit' });

  const controllerPath = path.join(tempDir, 'VoiceController.js');
  const source = fs.readFileSync(controllerPath, 'utf8');
  const mutations = [
    ['realtime playback gate', 'if (this.isSpeaking || this._acknowledgementPlaying) return;',
      'if (false) return;', 'realtime playback must gate microphone frames'],
    ['answer playback recorder gate', 'this._gateCaptureForPlayback();\n      await new Promise((resolve, reject) => {',
      'await new Promise((resolve, reject) => {', 'streamed playback must discard the active recorder'],
    ['capture generation', 'if (captureGeneration !== (this._playbackCaptureGeneration || 0)) {',
      'if (false) {', 'streamed playback must discard the active recorder'],
    ['HTTP onset duration', 'const HTTP_BARGE_IN_ONSET_MS = 500;',
      'const HTTP_BARGE_IN_ONSET_MS = 100;', '240 ms of sound must not interrupt despite delayed delivery'],
    ['HTTP elapsed time', '&& Date.now() - bargeInOnsetAt >= HTTP_BARGE_IN_ONSET_MS',
      '&& true', 'Poll count alone must not replace elapsed sound duration'],
    ['HTTP quiet reset', 'bargeInOnsetFrames = 0;\n            bargeInOnsetAt = null;',
      '/* quiet reset removed */', '450 ms since first sound is below the onset duration'],
    ['HTTP syllable gap', 'const HTTP_BARGE_IN_GAP_MS = 150;',
      'const HTTP_BARGE_IN_GAP_MS = 50;', 'Captured speech must interrupt despite slow UI delivery'],
    ['HTTP voiced evidence', '&& bargeInOnsetFrames >= HTTP_BARGE_IN_ONSET_POLLS',
      '&& true', 'Quiet gaps must not count as voiced observations'],
    ['audio clock evidence', 'if (loudSamples / 16000 * 1000 >= HTTP_BARGE_IN_ONSET_MS)',
      'if (true)', '240 ms of sound must not interrupt despite delayed delivery'],
    ['audio quiet reset', 'if (quietSamples / 16000 * 1000 > HTTP_BARGE_IN_GAP_MS)',
      'if (false)', 'Quiet audio must reset the audio-thread onset'],
    ['audio message cleanup', 'this._bargeInNode.port.onmessage = null;',
      '', 'Cleanup detaches audio-thread messages'],
    ['captured onset acoustics', 'acoustics.peak = Math.max(acoustics.peak, capturedPeak);',
      '', 'Captured onset evidence must survive missed analyser polls'],
    ['transcription HTTP error', "if (!res.ok) {\n        const error = new Error('Transcription returned HTTP ' + res.status);",
      "if (false) {\n        const error = new Error('Transcription returned HTTP ' + res.status);",
      'non-OK STT must surface a specific visible failure'],
    ['room-floor admission', 'if (isMeasuredRoomFloor(this._turnAcoustics))',
      'if (false)', 'silence returns to wake-word mode'],
    ['typed microphone boundary', 'const armed = voiceInput && !this.muted',
      'const armed = !this.muted', 'typed turn must not acquire voice ownership'],
    ['typed speech rearm', 'if (voiceInput) this._afterSpeaking(followUpSeconds);',
      'this._afterSpeaking(followUpSeconds);', 'typed speech continued the voice conversation'],
    ['typed speech failure rearm', 'if (voiceInput) this._endConversation();\n    }\n  }\n\n  getVisualAudioSources',
      'this._endConversation();\n    }\n  }\n\n  getVisualAudioSources', 'typed playback restores only a previously active'],
    ['typed emoji rearm', 'if (syncText) (onReveal || this.onResponse)(syncText);\n      if (voiceInput) this._endConversation();',
      'if (syncText) (onReveal || this.onResponse)(syncText);\n      this._endConversation();', 'typed playback restores only a previously active'],
    ['container header', 'preRoll.push(e.data);',
      'preRoll.push(e.data); if (preRoll.length > 4) preRoll.shift();',
      'barge-in must retain the original WebM container header'],
    ['trimmed onset', 'this._convertToWav(audioBlob, bargeInMode ? speechDurationMs : null)',
      'this._convertToWav(audioBlob)', 'monitor audio must be trimmed'],
    ['playback settlement', 'this._resolveCurrentAudio = resolve;',
      '/* cancellation settlement removed */', 'interrupted playback never settled'],
    ['wake greeting echo', 'if (voiceInput && allowBargeIn) this._armHttpBargeIn();',
      'if (voiceInput) this._armHttpBargeIn();', 'wake greeting must not record its own speaker output'],
    ['standalone monitor', 'this._httpBargeInDetected = false;\n      if (voiceInput && allowBargeIn) this._armHttpBargeIn();',
      'this._httpBargeInDetected = false;', 'standalone speech may arm monitoring before playback'],
    ['turn ownership', 'if (this._activeSpeech !== pipeline || this._speechOwner !== speechOwner) return;',
      '/* ownership guard removed */', 'a cancelled old response must not clear'],
    ['visible speech failure',
      "if (result.failed > 0) this.onError('Voice response could not be fully played. Please try again.');",
      '/* visible failure removed */', 'streamed synthesis failure must be visible'],
    ['visible standalone failure', "this.onError('Voice response failed. Please try again.');",
      '/* visible standalone failure removed */', 'typed TTS failure remains visible'],
    ['unsafe decode fallback',
      "if (tailMs !== null) throw new Error('Could not decode interruption audio', { cause: err });",
      '/* interruption decode failure hidden */', 'Missing expected rejection'],
    ['pending model monitor', 'if (this.muted || (!this.isSpeaking && !this._pendingModelTurn))',
      'if (this.muted || !this.isSpeaking)', 'long first-token delay must not stop'],
    ['armed voice monitor', 'this.conversationActive || this.isListening || this.isRecording',
      'this.conversationActive || this.isRecording', 'an explicit voice model run must listen'],
    ['pending model ownership', 'if (this._pendingModelTurn !== turn) return;',
      '/* pending ownership removed */', 'typed playback restores only a previously active'],
    ['transcription ownership', 'if (this._activeTranscription === transcription)',
      'if (true)', 'an older empty transcript must not clear'],
    ['pending acquisition race', 'bargeInMode && (this.muted || (!this.isSpeaking && !this._pendingModelTurn))',
      'false', 'model ending during mic acquisition must not fabricate'],
    ['explicit stop acquisition', 'this._responseStopGeneration = (this._responseStopGeneration || 0) + 1;',
      '', 'A stopped acquisition must not resume recorder setup'],
    ['voice execution onset', 'this.onResponseStart(res);', '',
      'voice response must expose execution before'],
  ];
  for (const [name, needle, replacement, expectedFailure] of mutations) {
    assert(source.includes(needle), `mutation did not match: ${name}`);
    fs.writeFileSync(controllerPath, source.replaceAll(needle, replacement));
    let failure;
    try {
      execFileSync(process.execPath, [runFile], { cwd: tempDir, stdio: 'pipe', timeout: 10000 });
    } catch (error) {
      failure = error;
    }
    assert(failure && failure.status === 1, `mutation must fail assertions: ${name}`);
    assert(String(failure.stderr).includes(expectedFailure),
      `mutation failed for the wrong reason: ${name}\n${failure.stderr}`);
    console.log(`  MUST-FAIL caught: ${name}`);
  }
  console.log('OpenClaw barge-in: recorder, playback, ownership and failure controls passed');
} finally {
  fs.rmSync(tempDir, { recursive: true, force: true });
}

const appSource = fs.readFileSync(path.join(root, 'public', 'js', 'app.js'), 'utf8');
const frostSource = fs.readFileSync(path.join(sourceDir, 'Frost.js'), 'utf8');
const responseHandler = frostSource.match(/document\.addEventListener\('frost-response', \(e\) => \{[\s\S]*?\n  \}\);/);
assert(responseHandler, 'actual typed response handler must be exercised');
const controllerSource = fs.readFileSync(path.join(sourceDir, 'VoiceController.js'), 'utf8');
async function assertWakeGreeting() {
  const wakePanel = frostSource.match(/  function openWakePanel\(profileId\) \{[\s\S]*?\n  \}/);
  const greeting = controllerSource.match(/^  async greet\(resolveGreeting\) \{[\s\S]*?^  \}/m);
  assert(wakePanel && greeting, 'actual wake greeting entry and capture arbitration must exist');
  const greet = vm.runInNewContext(`({${greeting[0]}}).greet`);
  let greetingOptions, greetingTask, paused = false, wakeSessions = 0, ended = 0;
  const requests = [];
  const spoken = [];
  const controller = {
    beginConversation() { this.conversationActive = true; },
    _pauseTriggerSources() { paused = true; },
    _setState(key, value) { this[key] = value; },
    _endConversation() { ended++; this.conversationActive = false; },
    speak(text, options) { spoken.push(text); greetingOptions = options; },
    greet(resolveGreeting) { greetingTask = greet.call(this, resolveGreeting); return greetingTask; },
  };
  vm.runInNewContext(wakePanel[0] + '\nopenWakePanel();', {
    panel: null, orb: null, window: {
      FrostWakeProfiles: require('../public/js/frost/wakeProfiles'),
      async _frostStartWakeConversation() { wakeSessions++; return () => true; },
    }, setStatus() {}, URLSearchParams, fetch,
    VOICE_CONFIG: { WAKE_PROFILES: require('../public/js/frost/wakeProfiles').defaults() },
    sharedFetchWithDeadline: async (_fetch, url) => {
      requests.push(url);
      if (url.startsWith('/api/instance/voice/greeting?')) return { ok: true,
        data: { greeting: 'Hello, Reader.', items: [], warning: null } };
      assert.equal(url, '/api/instance/voice/communication-briefing');
      return { ok: true, data: { source: 'athena-wake-communication', items: ['One upcoming appointment.'] } };
    },
    voiceController: controller,
  });
  assert(paused, 'wake capture must pause before asynchronous greeting resolution');
  await greetingTask;
  assert.equal(wakeSessions, 1, 'wake entry must open exactly one fresh conversation before greeting');
  assert.equal(requests.length, 2, 'wake resolves the configured greeting before the communication briefing');
  assert.deepEqual(spoken, ['Hello, Reader. One upcoming appointment.']);
  assert.equal(ended, 0, 'a successful wake greeting must retain its conversation');
  assert.equal(greetingOptions.allowBargeIn, false, 'wake entry must disable greeting self-capture');
}
const cleanMethod = controllerSource.match(/^  _cleanForSpeech\(text\) \{[\s\S]*?^  \}/m);
assert(cleanMethod, 'actual shared speech cleaner must be exercised');
const cleanForSpeech = vm.runInNewContext(`({${cleanMethod[0]}})._cleanForSpeech`);
let typedResponse;
const spokenOptions = [];
vm.runInNewContext(responseHandler[0], {
  document: { addEventListener(_name, callback) { typedResponse = callback; } },
  voiceController: {
    conversationActive: false, _cleanForSpeech: cleanForSpeech,
    speak(text, options) { spokenOptions.push({ text, options }); },
  },
  voiceTriggered: false,
});
typedResponse({ detail: { text: '**Typed answer**' } });
assert.equal(spokenOptions[0].text, 'Typed answer', 'typed completion must use the shared markup cleaner');
assert.strictEqual(spokenOptions[0].options.voiceInput, false,
  'actual typed completion must choose playback without microphone ownership');
typedResponse = null;
vm.runInNewContext(responseHandler[0], {
  document: { addEventListener(_name, callback) { typedResponse = callback; } },
  voiceController: {
    conversationActive: true, _cleanForSpeech: cleanForSpeech,
    speak(text, options) { spokenOptions.push({ text, options }); },
  },
  voiceTriggered: false,
});
typedResponse({ detail: { text: '**Typed** while voice is armed. C# issue #42: 3 < 5 and 8 > 4.' } });
assert.equal(spokenOptions.length, 2, 'typed completion must speak even with an active voice conversation');
assert.equal(spokenOptions[1].text, 'Typed while voice is armed. C# issue #42: 3 < 5 and 8 > 4.',
  'typed completion must retain comparisons and identifiers while removing markup');

function appHarness(source, cancellationFails = false, nativePlayback = false) {
  const agentStart = source.indexOf('      function doOpenclawTurn(');
  const agentEnd = source.indexOf('      function showTyping()', agentStart);
  const chatStart = source.indexOf('      var chatInFlight = false;');
  const chatEnd = source.indexOf('      // ---- VOICE SYSTEM', chatStart);
  assert(agentStart >= 0 && agentEnd > agentStart && chatStart >= 0 && chatEnd > chatStart,
    'the app lifecycle extractor must locate the shipped functions');
  const requests = [];
  const events = [];
  const messages = [];
  const elements = [];
  const voiceTurns = [];
  const speechUpdates = [];
  const speechFinishes = [];
  const registeredTurns = new Map();
  let speechStops = 0;
  let voiceEnds = 0;
  let releasePlayback;
  let recovery;
  let recoveryStops = 0;
  let now = 0, nextTimer = 0;
  const timers = new Map();
  function element(tag) {
    const node = {
      tagName: tag, textContent: '', innerHTML: '', children: [], attributes: {}, removed: false,
      appendChild(child) { this.children.push(child); },
      append(child) { this.children.push(child); },
      before(node) { this.precedingSibling = node; },
      replaceChildren(...children) { this.children = children; },
      setAttribute(name, value) { this.attributes[name] = value; },
      remove() { this.removed = true; },
      updateTask() {},
    };
    elements.push(node);
    return node;
  }
  const voice = {
    _endConversation() { voiceEnds++; },
    _cleanForSpeech: cleanForSpeech,
    beginPendingModelTurn(cancel, inputOptions) {
      const turn = { cancel, inputOptions, finished: false, finish(options) {
        this.finished = true; this.options = options;
      } };
      voiceTurns.push(turn);
      return turn;
    },
  };
  if (nativePlayback) voice.createNativeSpeech = options => ({
    update(text) { speechUpdates.push({ text, options }); },
    modelDelta() {},
    stop() { speechStops++; },
    finish(text) {
      speechFinishes.push(text);
      return new Promise(resolve => { releasePlayback = resolve; });
    },
  });
  const sandbox = {
    assistantText: require('../public/js/frost/persona').displayText,
    console, AbortController, AbortSignal, Headers, Intl, performance,
    setInterval: () => 1, clearInterval() {},
    setTimeout(callback, delay) {
      const id = ++nextTimer;
      timers.set(id, { callback, at: now + delay });
      return id;
    },
    clearTimeout(id) { timers.delete(id); },
    window: {
      Frost: { voiceController: voice },
      SNFXTime: { preferences: { siteTimeZone: 'UTC' } },
      SNFXNativeAgentModeEnabled: nativePlayback,
      SNFXNativeReplyMedia: require('../public/js/frost/nativeReplyMedia'),
      SNFXNativeExecutionDetails: { append: () => ({ updateLive() {}, finishLive() {} }) },
      SNFXChatHistoryState: { buildAgentTaskObjective: (_history, objective) => objective },
      SNFXAgentTaskRecovery: {
        create(options) {
          recovery = options;
          return { start: () => ({ stop() { recoveryStops += 1; } }) };
        },
      },
      snfxCsrfToken: () => '',
      _frostSetSpeaking() {}, _frostSetAudioLevel() {},
      FrostChatStream: require('../public/js/frost/chatStream'),
      FrostSpeechText: require('../public/js/frost/speechText'),
    },
    document: { createElement: element },
    EventSource: function() {},
    historyClearGeneration: 0, browserConversationGeneration: 0,
    chatTurnRegistry: {
      save(conversationId, turnId) { registeredTurns.set(turnId, conversationId); },
      remove(conversationId, turnId) {
        if (registeredTurns.get(turnId) === conversationId) registeredTurns.delete(turnId);
      },
    },
    historyWriteChain: Promise.resolve(), currentConversationId: 'conversation',
    currentProvider: 'openclaw', currentModel: 'existing-model', openclawConfigured: true,
    selectedOpenclawModel: '', experience: 'agent',
    openclawModelError: '', openclawModelEntries: [],
    codeModelError: '', codeModelEntries: [],
    nativeConversationReadOnly: false, nativeModelWriteError: false, currentNativeAgentId: 'main', nativeAgents: [],
    backgroundTasksEnabled: true,
    nativeComposer: { applyRuntimeProgress() {}, setBusy() {}, commit() {} },
    nativeBrowserView: null,
    interactionMode: 'agent', createNativeTurnId: () => 'fixture-turn',
    isStreaming: false, pendingMcpTurnRoute: null, directCapabilityDefaults: [],
    isMcpEnabled: false, lifecycleProjector: null,
    chatHistory: [{ role: 'user', content: 'A model question.', channel: 'direct' }],
    sendBtn: { disabled: false }, inputEl: { value: '', style: {} },
    stopResponseBtn: { hidden: true }, voiceResponseBusy: false,
    messagesEl: { scrollHeight: 0 },
    resolveAgentTaskOwner: () => ({ id: 'main', name: 'Frost' }),
    backgroundPhrase: (_request, _kind, phase) => phase === 'complete' ? 'Done. Details are in Activity.'
      : phase === 'failed' ? 'Task failed. Details are in Activity.' : "I'm on it.",
    explicitAgentTaskExecution: () => null,
    taskVoiceResponse: async () => 'Done. Details are in Activity.',
    ensureConversation: async () => 'conversation',
    publishRequestPath: () => ({ id: 'request' }),
    updateRequestPath() {}, showTyping() {}, hideTyping() {},
    isExplicitHomeAssistantControlRequest: () => false,
    resolveHomeAssistantControlProvider: () => '',
    createAgentTaskCancelControl: element,
    appendMessage(_role, text, metadata) {
      const node = element(); node.textContent = text; node.metadata = metadata;
      messages.push(node); return node;
    },
    formatMarkdown: text => text,
    appendExecutionVisibility(node, metadata) { node.metadata = metadata; },
    persistDurableMessage() {}, recordActivity() {}, chatFailureMessage: () => 'Model failed',
    readExecutionVisibility: () => null, readRagSources: () => [],
    applyRequestPathSignal() {}, appendRagCitations(node) { node.citationsAdded = true; },
  };
  sandbox.document.dispatchEvent = event => events.push(event);
  sandbox.CustomEvent = class { constructor(type, options) { this.type = type; this.detail = options.detail; } };
  sandbox.fetch = (url, options) => new Promise((resolve, reject) => requests.push({ url, options, resolve, reject }));
  sandbox.window.snfxCsrfFetch = (url, options) => {
    if (url.endsWith('/cancel')) {
      requests.push({ url, options });
      return Promise.resolve({
        ok: !cancellationFails,
        json: async () => cancellationFails ? { error: 'synthetic cancellation failure' }
          : { task: { id: 'task', status: 'cancellation_requested' } },
      });
    }
    return sandbox.fetch(url, options);
  };
  vm.createContext(sandbox);
  const visibility = ['agentTaskVisibility', 'delegatedAgentLabel', 'syncStopResponseControl',
    'stripAssistantStatusBlocks', 'backgroundResultSpeech'].map(name => {
    const fn = source.match(new RegExp(`      function ${name}\\([^)]*\\) \\{[\\s\\S]*?\\n      \\}`));
    assert(fn, `${name} must be extracted from the actual app`);
    return fn[0];
  }).join('\n');
  vm.runInContext(visibility + source.slice(agentStart, agentEnd) + source.slice(chatStart, chatEnd), sandbox);
  return { sandbox, requests, messages, elements, voiceTurns, events, speechUpdates, speechFinishes,
    advance(ms) {
      now += ms;
      for (const [id, timer] of [...timers]) {
        if (timer.at <= now && timers.delete(id)) timer.callback();
      }
    },
    releasePlayback() { assert(releasePlayback, 'speech playback must have begun'); releasePlayback(); },
    get speechStops() { return speechStops; },
    get voiceEnds() { return voiceEnds; },
    get recovery() { return recovery; }, get recoveryStops() { return recoveryStops; } };
}

async function settle() {
  for (let index = 0; index < 30; index += 1) await Promise.resolve();
}

async function appPendingControls(source) {
  for (const muted of [true, false]) {
    for (const outcome of ['answer', 'early-answer', 'completed', 'failed', 'cancel', 'switch', 'reconnect']) {
      const native = appHarness(source, false, true);
      native.sandbox.experience = 'chat';
      native.sandbox.window.Frost.voiceController.outputMuted = muted;
      const started = native.sandbox.doOpenclawTurn('A question.', 'text', 'openclaw');
      await settle();
      native.requests[0].resolve({ ok: true, json: async () => ({ task: {
        id: 'holding-task', status: 'running',
        repository_context: { nativeAgent: { runId: 'owned-run' } },
      } }) });
      await settle();
      const answer = () => native.recovery.onEvent('task.answer_delta', { metadata: {
        purpose: 'interactive_chat', callerComponent: 'openclawConversation',
        correlationId: 'owned-run', runtimeRunId: 'owned-run',
        sequence: 1, replace: true, text: 'The answer.',
      } });
      if (outcome === 'early-answer') answer();
      native.advance(11999);
      assert(!native.elements.some(node => node.attributes.role === 'status'), 'no holding line before 12 seconds');
      native.advance(1);
      const status = native.elements.find(node => node.attributes.role === 'status');
      if (outcome === 'early-answer') assert(!status, 'an early answer suppresses the timer');
      else {
        assert(status && !status.removed, 'a pending typed Chat turn displays a live status at 12 seconds');
        assert.equal(status.textContent, 'Still working on that, one moment.');
      }
      if (outcome === 'answer') answer();
      if (outcome === 'cancel') native.sandbox.activeClientTurn.interrupt();
      if (outcome === 'switch') {
        native.sandbox.activeClientTurn.clearHolding();
        native.sandbox.browserConversationGeneration++;
      }
      if (outcome === 'reconnect') native.recovery.onReconnecting();
      if (status && !['completed', 'failed'].includes(outcome)) assert(status.removed, `${outcome} removes the status`);
      native.recovery.onTerminal({ id: 'holding-task', status: outcome === 'failed' ? 'failed' : 'completed',
        result_summary: 'The answer.', repository_context: { nativeAgent: {
          conversationId: 'conversation', runId: 'owned-run',
        } } });
      await settle();
      if (status) assert(status.removed, 'terminal outcomes remove the status');
      if (!muted && native.speechFinishes.length) native.releasePlayback();
      await started;
      assert(!native.sandbox.chatHistory.some(message => message.content === 'Still working on that, one moment.'),
        'the transient status never enters conversation history');
    }
  }
  for (const outcome of ['cancel-before-delay', 'creation-error']) {
    const native = appHarness(source, false, true);
    native.sandbox.experience = 'chat';
    const started = native.sandbox.doOpenclawTurn('A question.', 'text', 'openclaw');
    await settle();
    if (outcome === 'cancel-before-delay') {
      native.sandbox.activeClientTurn.interrupt();
      native.requests[0].resolve({ ok: true, json: async () => ({ task: { id: 'holding-task', status: 'queued' } }) });
    } else {
      native.advance(12000);
      native.requests[0].resolve({ ok: false, status: 400,
        json: async () => ({ error: 'Task creation rejected' }) });
    }
    await started;
    native.advance(20000);
    assert(!native.elements.some(node => node.attributes.role === 'status' && !node.removed),
      `${outcome} cannot leave or revive a holding status`);
  }
  {
    const voice = appHarness(source, false, true);
    voice.sandbox.experience = 'chat';
    const started = voice.sandbox.doOpenclawTurn('A question.', 'voice', 'openclaw');
    await settle();
    voice.advance(12000);
    assert(!voice.elements.some(node => node.attributes.role === 'status'), 'voice does not show a typed holding line');
    voice.sandbox.activeClientTurn.interrupt();
    voice.requests[0].resolve({ ok: true, json: async () => ({ task: { id: 'holding-task', status: 'queued' } }) });
    await started;
  }
  const ordinary = appHarness(source);
  const completed = ordinary.sandbox.doChat();
  assert.strictEqual(ordinary.sandbox.stopResponseBtn.hidden, false, 'Pending turns expose Stop response');
  const frames = ['data: {"choices":[{"delta":{"content":"An ordinary answer."}}]}\n\n',
    'data: [DONE]\n\n'];
  let frameIndex = 0;
  ordinary.requests[0].resolve({ ok: true, headers: new Headers(), body: { getReader() {
    return { read: async () => frameIndex < frames.length
      ? { done: false, value: Buffer.from(frames[frameIndex++]) } : { done: true } };
  } } });
  await completed;
  assert.strictEqual(ordinary.sandbox.chatHistory.length, 2,
    'uninterrupted typed model must preserve its actual response');
  assert.strictEqual(ordinary.sandbox.chatInFlight, false);
  assert.strictEqual(ordinary.sandbox.stopResponseBtn.hidden, true, 'Settled quiet turns hide Stop response');
  assert.strictEqual(ordinary.voiceTurns[0].inputOptions.voiceInput, false,
    'typed response must not own a microphone monitor');
  assert.equal(ordinary.events.filter(e => e.type === 'frost-response').length, 1,
    'direct typed completion must emit exactly one spoken answer');

  for (const failure of ['http401', 'http500', 'fetch']) {
    for (const voiceInput of [true, false]) {
      const direct = appHarness(source, false, true);
      const started = direct.sandbox.doChat(undefined, voiceInput ? { voiceInput: true } : undefined);
      if (failure === 'fetch') direct.requests[0].reject(new Error('Network unavailable'));
      else direct.requests[0].resolve({
        ok: false, status: failure === 'http401' ? 401 : 500,
        headers: new Headers(), json: async () => ({ reason: 'synthetic_failure' }),
      });
      await started;
      assert.equal(direct.voiceEnds, voiceInput ? 1 : 0,
        `${failure} must end only a voice conversation before speech is created`);
      assert.equal(direct.speechUpdates.length, 0);
      assert.equal(direct.sandbox.chatInFlight, false);
      assert.equal(direct.messages.at(-1).textContent, 'Model failed');
    }
  }

  for (const voiceInput of [true, false]) {
    const direct = appHarness(source, false, true);
    const pendingReads = [];
    let completed = false;
    const started = direct.sandbox.doChat(undefined, { voiceInput })
      .then(() => { completed = true; });
    direct.requests[0].resolve({ ok: true, headers: new Headers(), body: { getReader() {
      return { read: () => new Promise(resolve => pendingReads.push(resolve)) };
    } } });
    await settle();
    const sendFrame = async (text) => {
      assert(pendingReads.length, 'the actual chat reader is waiting for a frame');
      pendingReads.shift()({ done: false, value: Buffer.from(text) });
      await settle();
    };
    await sendFrame('data: {"choices":[{"delta":{"content":"First sentence. "}}]}\n\n');
    assert.equal(direct.speechUpdates.length, 1, 'speech receives the first sentence before EOF');
    assert.equal(direct.speechUpdates[0].options.voiceInput, voiceInput);
    assert.equal(direct.messages[0].innerHTML, '', 'the answer is hidden before playback');
    direct.speechUpdates[0].options.onReveal('First sentence.');
    assert.equal(direct.messages[0].innerHTML, 'First sentence.', 'playback start reveals the first sentence');
    await sendFrame('data: {"choices":[{"delta":{"content":"Second sentence."}}]}\n\n');
    assert.equal(direct.messages[0].innerHTML, 'First sentence.', 'later text remains hidden before playback');
    direct.speechUpdates[1].options.onReveal(' Second sentence.');
    assert.equal(direct.messages[0].innerHTML, 'First sentence. Second sentence.');
    await sendFrame('data: [DONE]\n\n');
    pendingReads.shift()({ done: true });
    await settle();
    assert.equal(direct.speechFinishes.length, 1);
    assert.equal(completed, false, 'voice turn remains active until playback ends');
    assert.equal(direct.messages[0].citationsAdded, undefined, 'citations wait for the voice answer');
    assert.equal(direct.events.filter(event => event.type === 'frost-response').length, 0,
      'voice output must not replay the complete answer at EOF');
    direct.releasePlayback();
    await started;
    assert.equal(completed, true);
    assert.equal(direct.messages[0].citationsAdded, true, 'voice completion preserves citations');
  }

  {
    const direct = appHarness(source, false, true);
    direct.sandbox.window.Frost.voiceController.outputMuted = true;
    const frames = ['data: {"choices":[{"delta":{"content":"Muted text."}}]}\n\n'];
    let index = 0;
    const started = direct.sandbox.doChat();
    direct.requests[0].resolve({ ok: true, headers: new Headers(), body: { getReader() {
      return { read: async () => index < frames.length
        ? { done: false, value: Buffer.from(frames[index++]) } : { done: true } };
    } } });
    await started;
    assert.equal(direct.messages[0].innerHTML, 'Muted text.');
    assert.equal(direct.speechUpdates.length, 0);
    assert.equal(direct.events.filter(event => event.type === 'frost-response').length, 0);
  }

  {
    const direct = appHarness(source, false, true);
    const started = direct.sandbox.doChat();
    direct.requests[0].resolve({ ok: true, headers: new Headers(), body: { getReader() {
      return { read: async () => { throw new Error('stream failure'); } };
    } } });
    await started;
    assert.equal(direct.voiceEnds, 0, 'a typed stream failure must not end the active microphone conversation');
    assert.equal(direct.speechStops, 1);
    assert.equal(direct.messages[0].textContent, 'Model failed');
  }

  {
    const direct = appHarness(source, false, true);
    let resolveRead;
    const started = direct.sandbox.doChat(undefined, { voiceInput: true });
    direct.requests[0].resolve({ ok: true, headers: new Headers(), body: { getReader() {
      return { read: () => new Promise(resolve => { resolveRead = resolve; }) };
    } } });
    await settle();
    resolveRead({ done: false, value: Buffer.from('data: {"choices":[{"delta":{"content":"An interrupted sentence. "}}]}\n\n') });
    await settle();
    const reveal = direct.speechUpdates[0].options.onReveal;
    direct.sandbox.activeClientTurn.interrupt();
    assert(direct.speechStops > 0, 'interruption stops the direct voice queue');
    reveal('A stale sentence.');
    assert.equal(direct.messages[0].innerHTML, '', 'late playback cannot reveal interrupted text');
    resolveRead({ done: true });
    await started;
    assert.equal(direct.events.filter(event => event.type === 'frost-response').length, 0);
  }

  for (const surface of ['text', 'voice']) {
    for (const tool of ['browser', 'web_search', 'web_fetch', 'x_search',
      'code_execution', 'apply_patch', 'edit', 'sessions_spawn']) {
      const native = appHarness(source, false, true);
      const started = native.sandbox.doOpenclawTurn('Use a tool.', surface, 'openclaw');
      await settle();
      native.requests[0].resolve({ ok: true, json: async () => ({ task: {
        id: 'tool-task', status: 'running', repository_context: { nativeAgent: { runId: 'owned-run' } },
      } }) });
      await settle();
      const progress = (name, runId = 'owned-run', id = 'tool-1') =>
        native.recovery.onEvent('task.progress', { metadata: {
          code: 'tool_started', tool: name, toolCallId: id, runtimeRunId: runId,
        } });
      progress(tool, 'foreign-run');
      progress(tool, 'owned-run', 'invalid id');
      assert(!native.messages.some(message => message.textContent === "Request received."),
        'foreign or invalid tool events cannot acknowledge a task');
      progress(tool);
      native.advance(1000);
      if (surface === 'voice') {
        native.advance(3000);
        assert.equal(native.sandbox.chatInFlight, true, 'native voice stays one in-flight turn');
        native.recovery.onTerminal({ id: 'tool-task', status: 'completed', result_summary: 'Real tool result.',
          repository_context: { nativeAgent: { conversationId: 'conversation', runId: 'owned-run' } } });
        await settle();
        if (native.speechFinishes.length) native.releasePlayback();
        await started;
        assert.equal(native.requests.length, 1);
        continue;
      }
      assert(native.messages.some(message => message.textContent === "Request received."),
        `${tool} must reuse the admission acknowledgement after its one-second grace`);
      assert.equal(native.sandbox.chatInFlight, false,
        `${tool} must promote its existing owned task after the admission grace`);
      assert.equal(native.requests.length, 1, 'promotion cannot dispatch another native run');
      if (surface === 'voice') assert.equal((await started).backgroundPending, true);
      progress(tool);
      native.advance(3000);
      assert.equal(native.messages.filter(message => message.textContent === "Request received.").length, 1);
      native.recovery.onTerminal({ id: 'tool-task', status: 'completed', result_summary: 'Real tool result.',
        repository_context: { nativeAgent: { conversationId: 'conversation', runId: 'owned-run' } } });
      await started;
      assert.equal(native.messages[0].innerHTML, 'Real tool result.');
      assert.equal(native.events.filter(event => event.detail?.backgroundTask === true
        && event.detail.text === 'Done. Details are in Activity.').length, 1,
      'a promoted task speaks its phrased completion exactly once');
      assert.equal(native.requests.length, 1);
    }
  }

  for (const surface of ['text', 'voice']) {
    const native = appHarness(source, false, true);
    const started = native.sandbox.doOpenclawTurn('Use several tools.', surface, 'openclaw');
    await settle();
    native.requests[0].resolve({ ok: true, json: async () => ({ task: {
      id: 'tool-task', status: 'running', repository_context: { nativeAgent: { runId: 'owned-run' } },
    } }) });
    await settle();
    const event = (code, tool, toolCallId, parentToolCallId) => native.recovery.onEvent('task.progress', {
      metadata: { code, tool, toolCallId, parentToolCallId, runtimeRunId: 'owned-run' },
    });
    event('tool_started', 'exec', 'parent');
    event('tool_started', 'tool_call', 'deferred');
    event('tool_started', 'memory_search', 'tool_call:parent:0123456789abcdef01234567:memory_search:1', 'parent');
    event('tool_result_received', 'memory_search', 'tool_call:parent:0123456789abcdef01234567:memory_search:1');
    event('tool_started', 'memory_search', 'tool_call:parent:0123456789abcdef01234567:memory_search:1', 'parent');
    event('tool_result_received', 'exec', 'parent');
    event('tool_started', 'exec', 'parent');
    assert(!native.messages.some(message => message.textContent === "Request received."),
      'wrappers and a replayed logical call must not count as multiple steps');
    event('tool_started', 'exec', 'second-exec');
    native.advance(1000);
    if (surface === 'voice') {
      native.advance(3000);
      assert.equal(native.sandbox.chatInFlight, true, 'native voice is never promoted to background work');
      assert.equal(native.requests.length, 1);
      native.recovery.onTerminal({ id: 'tool-task', status: 'completed', result_summary: 'Real result.',
        repository_context: { nativeAgent: { conversationId: 'conversation', runId: 'owned-run' } } });
      await settle();
      if (native.speechFinishes.length) native.releasePlayback();
      await started;
      continue;
    }
    assert(native.messages.some(message => message.textContent === "Request received."),
      'multi-step work reuses the admission acknowledgement without another dispatch');
    assert.equal(native.sandbox.chatInFlight, false,
      'a second distinct logical tool must promote multi-step work after admission');
    assert.equal(native.requests.length, 1, 'multi-step handoff must retain the existing run');
    if (surface === 'voice') assert.equal((await started).backgroundPending, true);
    native.recovery.onTerminal({ id: 'tool-task', status: 'completed', result_summary: 'Real result.',
      repository_context: { nativeAgent: { conversationId: 'conversation', runId: 'owned-run' } } });
    await started;
  }

  for (const phase of ['initial', 'reconnect']) {
    for (const outcome of ['active', 'finished', 'terminal', 'truncated']) {
      const native = appHarness(source, false, true);
      const started = native.sandbox.doOpenclawTurn('Use a tool.', 'text', 'openclaw');
      await settle();
      native.requests[0].resolve({ ok: true, json: async () => ({ task: {
        id: 'tool-task', status: 'running', repository_context: { nativeAgent: { runId: 'owned-run' } },
      } }) });
      await settle();
      if (phase === 'reconnect') native.recovery.onReconnecting();
      native.recovery.onReplayStart();
      const event = code => native.recovery.onEvent('task.progress', {
        metadata: { code, tool: 'browser', toolCallId: 'tool-1', runtimeRunId: 'owned-run' },
      }, true);
      event('tool_started');
      assert(!native.messages.some(message => message.textContent === "Request received."),
        'a replayed start alone must not acknowledge before the replay boundary');
      if (outcome === 'active') {
        native.advance(1000);
        assert.equal(native.sandbox.chatInFlight, true,
          'replayed tools cannot promote before the replay boundary');
      }
      if (['finished', 'terminal'].includes(outcome)) event('tool_result_received');
      if (outcome === 'terminal') native.recovery.onEvent('task.completed', {}, true);
      native.recovery.onReplayComplete({ complete: outcome !== 'truncated' });
      assert.equal(native.messages.some(message => message.textContent === "Request received."), outcome === 'active',
        outcome === 'active' ? 'Admission acknowledgement deadline is one second'
          : 'tool replay does not bypass the admission grace');
      native.advance(3000);
      assert.equal(native.messages.some(message => message.textContent === "Request received."), outcome !== 'terminal',
        'only a terminal reply suppresses the accepted-request acknowledgement');
      assert.equal(native.sandbox.chatInFlight, outcome !== 'active',
        'only a complete replay with an active tool may detach the existing task');
      native.recovery.onTerminal({ id: 'tool-task', status: 'completed', result_summary: 'Real result.',
        repository_context: { nativeAgent: { conversationId: 'conversation', runId: 'owned-run' } } });
      if (outcome !== 'active') { await settle(); native.releasePlayback(); }
      await started;
      assert.equal(native.requests.length, 1, 'replay must not submit another native turn');
    }
  }

  {
    const native = appHarness(source, false, true);
    const started = native.sandbox.doOpenclawTurn('Use several tools.', 'text', 'openclaw');
    await settle();
    native.requests[0].resolve({ ok: true, json: async () => ({ task: {
      id: 'tool-task', status: 'running', repository_context: { nativeAgent: { runId: 'owned-run' } },
    } }) });
    await settle();
    native.recovery.onReplayStart();
    const replay = (code, tool, toolCallId, parentToolCallId) =>
      native.recovery.onEvent('task.progress', {
        metadata: { code, tool, toolCallId, parentToolCallId, runtimeRunId: 'owned-run' },
      }, true);
    replay('tool_started', 'exec', 'first');
    replay('tool_started', 'memory_get', 'nested', 'first');
    replay('tool_result_received', 'memory_get', 'nested', 'first');
    replay('tool_result_received', 'exec', 'first');
    replay('tool_started', 'exec', 'second');
    native.recovery.onReplayComplete({ complete: true });
    native.advance(1000);
    assert(native.messages.some(message => message.textContent === "Request received."),
      'an active second distinct exec must be acknowledged after replay, not counted as a nested alias');
    assert.equal(native.requests.length, 1);
    native.recovery.onTerminal({ id: 'tool-task', status: 'completed', result_summary: 'Real result.',
      repository_context: { nativeAgent: { conversationId: 'conversation', runId: 'owned-run' } } });
    await started;
  }

  for (const surface of ['text', 'voice']) {
    const native = appHarness(source);
    native.sandbox.window.SNFXNativeAgentModeEnabled = true;
    const started = native.sandbox.doOpenclawTurn('A native question.', surface, 'openclaw');
    await settle();
    native.requests[0].resolve({ ok: true,
      json: async () => ({ task: { id: 'spoken-task', status: 'queued' } }) });
    await settle();
    assert(native.recovery, 'native completion must use the real recovery callback');
    native.recovery.onTerminal({ id: 'spoken-task', status: 'completed', result_summary: 'A native answer.',
      repository_context: { nativeAgent: { conversationId: 'conversation', runId: 'owned-run' } } });
    await started;
    const spoken = native.events.filter(e => e.type === 'frost-response');
    assert.equal(spoken.length, surface === 'text' ? 1 : 0,
      'native text must speak once and voice must not duplicate playback');
    if (spoken.length) assert.equal(spoken[0].detail.text, 'A native answer.');
  }

  for (const surface of ['text', 'voice']) {
    for (const outcome of ['completed', 'failed', 'reconnect', 'interrupted', 'conversation-changed']) {
      const native = appHarness(source, false, true);
      let settled = false;
      const started = native.sandbox.doOpenclawTurn('A native question.', surface, 'openclaw')
        .then(result => { settled = true; return result; });
      await settle();
      native.requests[0].resolve({ ok: true, json: async () => ({ task: {
        id: 'spoken-task', status: 'queued',
        repository_context: { nativeAgent: { runId: 'owned-run' } },
      } }) });
      await settle();
      const preview = text => native.recovery.onEvent('task.answer_delta', { metadata: {
        purpose: 'interactive_chat', callerComponent: 'openclawConversation',
        correlationId: 'owned-run', runtimeRunId: 'owned-run',
        sequence: native.speechUpdates.length + 1, replace: native.speechUpdates.length === 0, text,
      } });
      preview('A native answer. ');
      assert.equal(native.speechUpdates.length, 1, 'owned native deltas must reach speech before terminal');
      assert.equal(native.speechUpdates[0].options.voiceInput, surface === 'voice');
      if (outcome === 'completed') {
        assert(!native.messages[0].children.some(child => child.textContent.includes('A native answer')),
          'voice preview must not reveal the answer before playback starts');
        native.speechUpdates[0].options.onReveal('A native answer.');
        assert(native.messages[0].children.some(child => child.textContent === 'A native answer.'),
          'voice preview reveals the sentence when playback starts');
      }
      assert.equal(native.speechFinishes.length, 0, 'preview playback must not wait for final completion');
      if (outcome === 'reconnect') {
        native.recovery.onReconnecting();
        preview('Not safe after a stream gap.');
        assert.equal(native.speechUpdates.length, 1, 'reconnect cannot resume a partial speech stream');
      }
      if (outcome === 'interrupted') native.sandbox.activeClientTurn.interrupt();
      if (outcome === 'conversation-changed') native.sandbox.browserConversationGeneration++;
      native.recovery.onTerminal({ id: 'spoken-task',
        status: outcome === 'failed' ? 'failed' : 'completed', result_summary: 'A native answer.',
        repository_context: { nativeAgent: { conversationId: 'conversation', runId: 'owned-run' } } });
      await settle();
      if (['completed', 'reconnect'].includes(outcome)) {
        assert.equal(native.speechFinishes.length, 1, 'terminal completes the existing speech owner once');
        if (surface === 'voice') assert.equal(settled, false, 'voice transport must await playback completion');
        if (outcome === 'completed') {
          assert.equal(native.messages[0].children[0].innerHTML, '',
            'terminal answer must not render in full before playback completes');
        }
        native.releasePlayback();
      } else {
        assert.equal(native.speechFinishes.length, 0, 'failed or unowned results must stop, not finish speech');
        assert(native.speechStops > 0);
      }
      await started;
      assert.equal(native.events.filter(event => event.type === 'frost-response').length, 0,
        'native streaming speech must never also dispatch whole-answer playback');
      assert.equal(native.requests.filter(request => request.url === '/api/ai/chat').length, 0,
        'speech integration must not start a legacy model turn');
    }
  }

  for (const surface of ['text', 'voice']) {
    for (const outcome of ['fast', 'completed', 'failed']) {
      const slow = outcome !== 'fast' && surface !== 'voice';
      const native = appHarness(source, false, true);
      const started = native.sandbox.doOpenclawTurn('Use a tool.', surface, 'openclaw');
      await settle();
      native.requests[0].resolve({ ok: true, json: async () => ({ task: {
        id: 'tool-task', status: 'running', repository_context: { nativeAgent: { runId: 'owned-run' } },
      } }) });
      await settle();
      const event = (code, id = 'tool-1', runId = 'owned-run') => native.recovery.onEvent('task.progress',
        { metadata: { code, toolCallId: id, runtimeRunId: runId } });
      native.recovery.onEvent('task.answer_delta', { metadata: {
        purpose: 'interactive_chat', callerComponent: 'openclawConversation',
        correlationId: 'owned-run', runtimeRunId: 'owned-run', sequence: 1,
        replace: true, text: 'Partial response.',
      } });
      event('tool_started', 'foreign', 'other-run');
      event('tool_started', 'invalid id');
      event('tool_started');
      event('tool_started', 'tool-2');
      event('tool_result_received', 'tool-2');
      native.advance(2999);
      assert.equal(native.messages.filter(message => message.textContent === 'Request received.').length, 0,
        'an answer preview suppresses the admission acknowledgement');
      if (!slow) event('tool_result_received');
      native.advance(1);
      if (slow) {
        assert(native.messages.some(message => message.textContent === "I'm on it."),
          'a tool active for three seconds must be acknowledged');
        assert.equal(native.sandbox.chatInFlight, false,
          'a tool active for three seconds must promote its existing task');
        assert.equal(native.requests.length, 1, 'backgrounding must not dispatch another native run');
        native.speechUpdates[0].options.onReveal('Stale playback.');
        assert(!native.messages[0].children.some(child => child.textContent === 'Stale playback.'),
          'detached speech cannot reveal a late playback sentence');
        if (surface === 'voice') assert.equal((await started).backgroundPending, true);
        event('tool_started', 'other-tool');
        native.advance(3000);
        assert.equal(native.messages.filter(message => message.textContent === "I'm on it.").length, 1);
      } else {
        assert.equal(native.messages.filter(message => message.textContent === "I'm on it.").length, 0,
          'a foreground turn does not announce a background handoff');
      }
      native.recovery.onTerminal({ id: 'tool-task', status: outcome === 'failed' ? 'failed' : 'completed',
        result_summary: 'Tool result.',
        repository_context: { nativeAgent: { conversationId: 'conversation', runId: 'owned-run' } } });
      await settle();
      if (!slow && outcome !== 'failed') native.releasePlayback();
      await started;
      const completions = native.events.filter(event => event.detail?.text === 'Done. Details are in Activity.');
      assert.equal(completions.length, slow ? 1 : 0, 'only detached work emits background completion');
    }
  }

  for (const surface of ['text', 'voice']) {
    for (const [result, expected] of [
      ['A complete short answer.', 'A complete short answer.'],
      [Array(60).fill('word').join(' '), Array(60).fill('word').join(' ')],
      [Array(61).fill('word').join(' '),
        Array(61).fill('word').join(' ')],
      ['One clear sentence. ' + Array(65).fill('detail').join(' '),
        'One clear sentence. ' + Array(65).fill('detail').join(' ')],
      ['One. Two. Three. Four. Five. Six.', 'One. Two. Three. Four. Five...'],
      ['The command returned data.\n```json\n' + 'x'.repeat(100) + '\n```',
        'The command returned data.'],
      ['```json\n' + 'x'.repeat(100) + '\n```',
        'Done. Details are in Activity.'],
      [JSON.stringify({ records: [1, 2, 3] }),
        'Done. Details are in Activity.'],
    ]) {
      const native = appHarness(source, false, true);
      assert.equal(native.sandbox.backgroundResultSpeech({ status: 'completed', result_summary: result }) ||
        'Done. Details are in Activity.', expected, 'background speech sanitizes and limits task output');
      native.sandbox.taskVoiceResponse = async (taskId, _correlationId, conversationId) => {
        assert.equal(taskId, 'tool-task');
        assert.equal(conversationId, 'conversation');
        return native.sandbox.backgroundResultSpeech({ status: 'completed', result_summary: result }) ||
          'Done. Details are in Activity.';
      };
      const started = native.sandbox.doOpenclawTurn('A question.', surface, 'openclaw');
      await settle();
      native.requests[0].resolve({ ok: true, json: async () => ({ task: {
        id: 'tool-task', status: 'running', repository_context: { nativeAgent: { runId: 'owned-run' } },
      } }) });
      await settle();
      native.recovery.onEvent('task.progress', { metadata: {
        code: 'tool_started', tool: 'browser', toolCallId: 'tool-1', runtimeRunId: 'owned-run',
      } });
      native.advance(1000);
      native.recovery.onTerminal({ id: 'tool-task', status: 'completed', result_summary: result,
        repository_context: { nativeAgent: { conversationId: 'conversation', runId: 'owned-run' } } });
      await settle();
      if (surface === 'voice') native.releasePlayback();
      await started;
      const speechEvents = native.events.filter(event => event.type === 'frost-response');
      if (surface === 'text') assert.equal(speechEvents.at(-1).detail.text, expected,
        'detached completion speaks the server result once');
      else assert.equal(speechEvents.length, 0, 'foreground voice does not replay the result');
      assert(native.messages[0].children.some(child => child.tagName === 'br'),
        'native activity must start on its own line');
    }
  }

  for (const stop of ['disabled', 'foreign', 'missing-run', 'invalid', 'reconnect', 'interrupted', 'terminal', 'unconfirmed']) {
    const native = appHarness(source, false, true);
    if (stop === 'disabled') native.sandbox.backgroundTasksEnabled = false;
    const started = native.sandbox.doOpenclawTurn('Use a tool.', 'text', 'openclaw');
    await settle();
    native.requests[0].resolve({ ok: true, json: async () => ({ task: {
      id: 'tool-task', status: 'running',
      repository_context: { nativeAgent: stop === 'missing-run' ? {} : { runId: 'owned-run' } },
    } }) });
    await settle();
    native.recovery.onEvent('task.progress', { metadata: { code: 'tool_started',
      toolCallId: stop === 'invalid' ? 'invalid id' : 'tool-1',
      runtimeRunId: stop === 'foreign' ? 'other-run' : stop === 'missing-run' ? undefined : 'owned-run' } });
    if (stop === 'reconnect') native.recovery.onReconnecting();
    if (stop === 'interrupted') native.sandbox.activeClientTurn.interrupt();
    if (stop === 'terminal') native.recovery.onEvent('task.completed', {});
    if (stop === 'unconfirmed') {
      native.recovery.onSnapshot({ error_code: 'native_submission_unknown' });
      native.recovery.onEvent('task.progress', { metadata: {
        code: 'tool_started', tool: 'browser', toolCallId: 'tool-2', runtimeRunId: 'owned-run',
      } });
    }
    native.advance(3000);
    assert.equal(native.messages.filter(message => message.textContent === 'Request received.').length,
      ['interrupted', 'terminal', 'unconfirmed'].includes(stop) ? 0 : 1,
      `${stop} cannot turn admission acknowledgement into tool-authority evidence`);
    native.recovery.onTerminal({ id: 'tool-task', status: 'failed',
      repository_context: { nativeAgent: { conversationId: 'conversation', runId: 'owned-run' } } });
    await started;
  }

  for (const fastFinal of [true, false]) {
    const native = appHarness(source, false, true);
    const pending = native.sandbox.doOpenclawTurn('Find two points from the Node.js LTS docs.', 'text', 'openclaw');
    await settle();
    native.requests[0].resolve({ ok: true, json: async () => ({ task: {
      id: 'admission-task', status: 'running',
      repository_context: { nativeAgent: { runId: 'owned-run' } },
    } }) });
    await settle();
    native.advance(649);
    assert.equal(native.messages.length, 1, 'No acknowledgement precedes the 650ms deadline');
    if (fastFinal) {
      native.recovery.onTerminal({ id: 'admission-task', status: 'completed', result_summary: 'Two sourced points.',
        repository_context: { nativeAgent: { conversationId: 'conversation', runId: 'owned-run' } } });
      await settle();
      native.advance(1);
      assert.equal(native.messages.length, 1, 'A final before the deadline suppresses the acknowledgement');
    } else {
      native.advance(1);
      assert.equal(native.messages.length, 2, 'Admission is acknowledged at the 650ms deadline');
      assert.equal(native.messages[1].textContent, 'Request received.',
        'The request is acknowledged without any tool event');
      assert.strictEqual(native.messages[0].precedingSibling, native.messages[1],
        'The acknowledgement precedes the final-answer slot');
      assert.equal(native.speechStops, 0, 'Admission feedback cannot interrupt synchronized answer playback');
      assert.equal(native.sandbox.chatInFlight, true, 'An acknowledgement is not a request reroute');
      native.recovery.onTerminal({ id: 'admission-task', status: 'completed', result_summary: 'Two sourced points.',
        repository_context: { nativeAgent: { conversationId: 'conversation', runId: 'owned-run' } } });
    }
    await settle();
    native.releasePlayback();
    await pending;
    native.advance(5000);
    assert.equal(native.messages.filter(message => message.textContent === 'Request received.').length, fastFinal ? 0 : 1);
    assert.equal(native.requests.length, 1);
  }

  {
    const native = appHarness(source, false, true);
    const pending = native.sandbox.doOpenclawTurn('A pending request.', 'text', 'openclaw');
    await settle();
    native.advance(650);
    assert.equal(native.messages[1].textContent, 'Request received.',
      'before admission the acknowledgement must not claim the task was accepted');
    native.requests[0].resolve({ ok: false, status: 400,
      json: async () => ({ error: 'Task creation rejected' }) });
    await pending;
    assert.equal(native.requests.length, 1, 'a rejected admission is not resubmitted');
  }

  for (const [objective, expected] of [
    ['Research the topic for me', /^(On it|Consider|Right|Leave|I'll|Working|Very|Give|In hand|Underway)/],
    ['Onderzoek mijn onderwerp even', /^(Komt|Ik |Laat|Ben|Moment|Wordt)/],
  ]) {
    const selector = require('../public/js/frost/acknowledgements');
    const recent = [];
    for (let index = 0; index < 5; index++) {
      const native = appHarness(source, false, true);
      native.sandbox.backgroundPhrase = (request, kind, phase) =>
        selector.select({ request, kind, phase, name: 'Taylor' });
      const start = performance.now();
      const pending = native.sandbox.doOpenclawTurn(objective, 'text', 'openclaw', null, { backgroundTask: true });
      assert(performance.now() - start < 1000, 'a known background task must show its acknowledgement within one second');
      const ack = native.messages[0].textContent;
      assert.equal(pending.acknowledgement, ack);
      assert.match(ack, expected);
      assert(!recent.slice(-3).includes(ack));
      recent.push(ack);
      await settle();
      native.requests[0].resolve({ ok: true, json: async () => ({ task: {
        id: 'tool-task', status: 'running', repository_context: { nativeAgent: { runId: 'owned-run' } },
      } }) });
      await settle();
      native.recovery.onTerminal({ id: 'tool-task', status: 'completed', result_summary: 'Real result.',
        repository_context: { nativeAgent: { conversationId: 'conversation', runId: 'owned-run' } } });
      await pending;
      assert.equal(native.messages[0].innerHTML, 'Real result.');
      assert.equal(native.events.length, 1);
      assert(native.events[0].detail.text.trim().split(/\s+/).length <= 6);
      assert.equal(native.requests.length, 1, 'completion must not submit another task');
    }
  }

  {
    const native = appHarness(source, false, true);
    const abort = new AbortController();
    const started = native.sandbox.doOpenclawTurn('A native question.', 'voice', 'openclaw', abort.signal);
    await settle();
    native.requests[0].resolve({ ok: true, json: async () => ({ task: {
      id: 'timeout-task', status: 'queued', repository_context: { nativeAgent: { runId: 'owned-run' } },
    } }) });
    await settle();
    const message = 'Native response timed out. The outcome is unknown; reconcile the reserved run. This turn will not be replayed.';
    const snapshot = { id: 'timeout-task', status: 'running', error_code: 'native_submission_unknown',
      current_activity: message };
    native.recovery.onSnapshot(snapshot);
    const result = await started;
    assert.equal(result.status, 'unconfirmed', 'voice wait must settle without inventing a native terminal result');
    assert.equal(native.messages[0].textContent, message);
    assert.equal(native.speechStops, 1);
    assert.equal(native.sandbox.chatInFlight, false, 'unconfirmed work releases the client turn');
    abort.abort();
    assert.equal(native.events.filter(event => event.type === 'frost-response').length, 1);
    assert.equal(native.events.at(-1).detail.text, message);
    native.recovery.onSnapshot(snapshot);
    native.recovery.onProgress({ safe_summary: 'late progress' });
    native.recovery.onReconnecting(snapshot);
    assert.equal(native.messages[0].textContent, message, 'reconciliation must not hide the timeout');
    assert.equal(native.events.filter(event => event.type === 'frost-response').length, 1);
    assert.equal(native.requests.length, 1, 'the timed-out native turn is never resent');
    native.recovery.onTerminal({ id: 'timeout-task', status: 'completed', result_summary: 'A later confirmed answer.',
      repository_context: { nativeAgent: { conversationId: 'conversation', runId: 'owned-run' } } });
    await settle();
    assert.equal(native.events.filter(event => event.type === 'frost-response').length, 2);
    assert.equal(native.events.at(-1).detail.text, 'Done. Details are in Activity.');
    assert.equal(native.messages[0].innerHTML, 'A later confirmed answer.',
      'the full confirmed result remains available in chat');
  }

  {
    const native = appHarness(source, false, true);
    native.sandbox.window.Frost.voiceController.outputMuted = true;
    const started = native.sandbox.doOpenclawTurn('A native question.', 'text', 'openclaw');
    await settle();
    native.requests[0].resolve({ ok: true, json: async () => ({ task: {
      id: 'muted-task', status: 'queued', repository_context: { nativeAgent: { runId: 'owned-run' } },
    } }) });
    await settle();
    native.recovery.onEvent('task.answer_delta', { metadata: {
      purpose: 'interactive_chat', callerComponent: 'openclawConversation',
      correlationId: 'owned-run', runtimeRunId: 'owned-run',
      sequence: 1, replace: true, text: 'Muted native text.',
    } });
    assert(native.messages[0].children.some(child => child.textContent === 'Muted native text.'));
    native.recovery.onTerminal({ id: 'muted-task', status: 'completed', result_summary: 'Muted native text.',
      repository_context: { nativeAgent: { conversationId: 'conversation', runId: 'owned-run' } } });
    await started;
    assert.equal(native.speechUpdates.length, 0);
    assert.equal(native.events.filter(event => event.type === 'frost-response').length, 0);
  }

  const typed = appHarness(source);
  const oldRequest = typed.sandbox.doChat();
  const oldOwner = typed.sandbox.activeClientTurn;
  assert.strictEqual(typed.requests.length, 1, 'typed pending control must dispatch exactly once');
  const oldTurn = typed.voiceTurns[0];
  oldTurn.cancel();
  assert(typed.requests[0].options.signal && typed.requests[0].options.signal.aborted,
    'typed model interruption must abort its actual request');
  const nextRequest = typed.sandbox.doChat();
  typed.sandbox.endChatTurn(oldOwner);
  assert.strictEqual(typed.sandbox.chatInFlight, true,
    'late typed cleanup must not release the replacement composer');
  typed.requests[0].resolve({ ok: true, headers: new Headers() });
  await oldRequest;
  assert.strictEqual(typed.sandbox.chatInFlight, true,
    'late typed response must not release the replacement composer');
  assert.strictEqual(typed.messages.length, 0, 'late typed response must not append a model result or error');
  typed.voiceTurns[1].cancel();
  typed.requests[1].resolve({ ok: true, headers: new Headers() });
  await nextRequest;

  for (const cancellationFails of [false, true]) {
    const delegated = appHarness(source, cancellationFails);
    const creation = delegated.sandbox.doOpenclawTurn('Research a topic.', 'text', 'openclaw');
    assert.strictEqual(delegated.voiceTurns[0].inputOptions.voiceInput, false,
      'text delegation must not acquire the microphone');
    await settle();
    assert.strictEqual(delegated.requests.length, 1, 'agent control must dispatch one durable task');
    assert.strictEqual(delegated.requests[0].options.signal, undefined,
      'task creation must not be abandoned without receiving its durable identity');
    delegated.voiceTurns[0].cancel();
    const nextTyped = delegated.sandbox.doChat();
    delegated.requests[0].resolve({ ok: true,
      json: async () => ({ task: { id: 'late-task', status: 'queued' } }) });
    await creation;
    await settle();
    const cancellations = delegated.requests.filter(request => request.url.endsWith('/cancel'));
    assert.strictEqual(cancellations.length, 1,
      'a task identity arriving after interruption must be cancelled exactly once');
    assert(cancellations[0].options.signal,
      'task cancellation must carry a bounded request signal');
    assert.strictEqual(delegated.sandbox.chatInFlight, true,
      'late task creation must not clear the replacement composer');
    assert.strictEqual(delegated.sandbox.chatHistory.length, 1,
      'late delegated result must not attach to the replacement history');
    assert.strictEqual(!!delegated.recovery, !cancellationFails,
      'accepted late task cancellation must reconcile its terminal status, not model output');
    const receipt = delegated.messages[0].textContent;
    assert(receipt.includes(cancellationFails ? 'could not be confirmed' : 'cancellation requested'),
      'task cancellation receipt must distinguish request status from remote completion');
    assert(!receipt.includes('stopped'), 'request receipt must not invent remote stop confirmation');
    if (!cancellationFails) {
      delegated.recovery.onTerminal({ id: 'late-task', status: 'cancelled' });
      assert(delegated.messages[0].textContent.includes('cancelled'),
        'measured terminal cancellation must replace the request-only status');
    }
    delegated.voiceTurns[1].cancel();
    delegated.requests[1].resolve({ ok: true, headers: new Headers() });
    await nextTyped;
  }

  const activeAgent = appHarness(source);
  const created = activeAgent.sandbox.doOpenclawTurn('Research a topic.', 'text', 'openclaw');
  assert.strictEqual(activeAgent.voiceTurns[0].inputOptions.voiceInput, false,
    'typed Agent task must not own a microphone monitor');
  await settle();
  activeAgent.requests[0].resolve({ ok: true,
    json: async () => ({ task: { id: 'active-task', status: 'queued' } }) });
  await created;
  assert(activeAgent.recovery, 'active delegated control must establish recovery callbacks');
  activeAgent.voiceTurns[0].cancel();
  const nextTyped = activeAgent.sandbox.doChat();
  await settle();
  activeAgent.recovery.onProgress({ safe_summary: 'Old progress' });
  activeAgent.recovery.onTerminal({ id: 'active-task', status: 'completed', result_summary: 'Old result' });
  await settle();
  assert.strictEqual(activeAgent.sandbox.chatHistory.length, 1,
    'late interrupted agent completion must not append history');
  assert.strictEqual(activeAgent.sandbox.chatInFlight, true,
    'late interrupted agent completion must not release the replacement composer');
  assert.strictEqual(activeAgent.recoveryStops, 0,
    'task status recovery must remain until cancellation reaches a measured terminal state');
  activeAgent.voiceTurns[1].cancel();
  const replacementRequest = activeAgent.requests.find(request => request.url === '/api/ai/chat');
  assert(replacementRequest, 'the replacement chat must have its own request');
  replacementRequest.resolve({ ok: true, headers: new Headers() });
  await nextTyped;

  for (const interrupted of [false, true]) {
    const failedAgent = appHarness(source);
    const failedCreation = failedAgent.sandbox.doOpenclawTurn('Research a topic.', 'text', 'openclaw');
    await settle();
    if (interrupted) failedAgent.voiceTurns[0].cancel();
    failedAgent.requests[0].resolve({ ok: false, json: async () => ({
      error: 'Measured task creation failure',
      task: { id: 'failed-task', agent_id: 'envoy', runtime_id: 'openclaw', status: 'failed' },
    }) });
    await failedCreation;
    assert.strictEqual(failedAgent.messages[0].metadata.agentId, 'envoy',
      'durable error receipt must retain its measured owner');
    assert.strictEqual(failedAgent.messages[0].metadata.requested, false);
    if (interrupted) {
      assert(failedAgent.messages[0].textContent.includes('failed'),
        'interrupted terminal failure receipt must not claim its task identity was lost');
      assert.strictEqual(failedAgent.requests.length, 1,
        'measured terminal failure must not send a redundant cancellation');
    }
  }

  const normalAgent = appHarness(source);
  normalAgent.sandbox.resolveAgentTaskOwner = () => ({ id: 'keeper', name: 'Keeper' });
  const normalCreation = normalAgent.sandbox.doOpenclawTurn('Research a topic.', 'text', 'openclaw');
  assert.strictEqual(normalAgent.messages[0].metadata.agentId, 'keeper',
    'pending delegated turn must visibly retain its requested owner');
  assert.strictEqual(normalAgent.messages[0].metadata.requested, true,
    'pending attribution must not claim confirmed specialist execution');
  await settle();
  normalAgent.requests[0].resolve({ ok: true,
    json: async () => ({ task: { id: 'normal-task', agent_id: 'main', runtime_id: 'openclaw', status: 'queued' } }) });
  await normalCreation;
  assert.strictEqual(normalAgent.messages.length, 1,
    'task receipt must update its original per-turn bubble instead of duplicating it');
  assert.strictEqual(normalAgent.messages[0].metadata.agentId, 'main',
    'confirmed task owner must override requested specialist');
  assert.strictEqual(normalAgent.messages[0].metadata.requested, false);
  assert.strictEqual(normalAgent.sandbox.chatInFlight, true,
    'normal durable creation must retain ownership until a terminal task result');
  normalAgent.recovery.onTerminal({ id: 'normal-task', status: 'completed',
    result_summary: 'A measured ordinary task result.' });
  assert.strictEqual(normalAgent.sandbox.chatHistory.length, 2);
  assert.strictEqual(normalAgent.sandbox.chatInFlight, false);
}

function composerInputControls(source) {
  const listener = source.match(/      inputEl\.addEventListener\('input', function\([^)]*\) \{[\s\S]*?\n      \}\);/);
  assert(listener, 'composer input listener must be extracted from the app');
  let onInput;
  let stops = 0;
  const inputEl = {
    value: 'new draft', style: {}, scrollHeight: 100,
    addEventListener(_type, callback) { onInput = callback; },
  };
  const voice = { isSpeaking: true, isProcessing: false, stopResponse() { stops++; this.isSpeaking = false; } };
  vm.runInNewContext(listener[0], { inputEl, window: { Frost: { voiceController: voice } } });
  onInput({ isTrusted: false, inputType: 'insertText' });
  onInput({ isTrusted: true, inputType: 'deleteContentBackward' });
  assert.equal(stops, 0, 'synthetic input and deletion must not stop playback');
  onInput({ isTrusted: true, inputType: 'insertText' });
  onInput({ isTrusted: true, inputType: 'insertText' });
  assert.equal(stops, 1, 'trusted typing must stop playback once');
  assert.equal(inputEl.value, 'new draft', 'interruption must preserve the draft');
  assert.equal(inputEl.style.height, '80px', 'input must still resize the composer');
  voice.isProcessing = true;
  onInput({ isTrusted: true, inputType: 'insertText' });
  assert.equal(stops, 1, 'editing while only thinking must not stop the response');
  voice.isSpeaking = true;
  onInput({ isTrusted: true, inputType: 'insertFromPaste' });
  assert.equal(stops, 2, 'pasting must also interrupt spoken playback');
}

async function runAppControls() {
  await assertWakeGreeting();
  composerInputControls(appSource);
  assert.throws(() => composerInputControls(appSource.replace('          voice.stopResponse();', '')),
    /trusted typing must stop playback once/);
  const routeContext = {
    window: { FrostPersona: { simpleCommandKind: () => '' },
      FrostSourcePolicy: require('../public/js/frost/sourcePolicy') },
    interactionMode: 'direct', currentModel: 'existing-model',
    resolveMcpRoutingProvider: () => 'local', isExplicitAgentDelegation: () => false,
    AbortController, setTimeout: () => 1, clearTimeout() {},
    chatHistory: [], appendMessage() {}, persistDurableMessage() {},
    fetch: async () => ({ ok: false, status: 503, json: async () => ({
      requiredTelemetryUnavailable: true, label: 'WhatsApp', capability: 'message-read',
    }) }),
  };
  const routeFunctions = ['requiredConnectorTelemetryCapability', 'requiredConnectorTelemetryLabel',
    'isMcpRoutingFailure', 'resolveMcpTurnRoute', 'renderRequiredTelemetryUnavailable'].map(name =>
    appSource.match(new RegExp(`      function ${name}\\([^)]*\\) \\{[\\s\\S]*?\\n      \\}`))[0]).join('\n');
  vm.createContext(routeContext);
  vm.runInContext(routeFunctions, routeContext);
  let routeFetches = 0;
  routeContext.fetch = async () => { routeFetches++; throw new Error('the native route must not classify in the browser'); };
  const nativeRoute = await routeContext.resolveMcpTurnRoute('Check my WhatsApp messages');
  assert.deepStrictEqual({ route: nativeRoute.route, provider: nativeRoute.provider, agentId: nativeRoute.agentId },
    { route: 'agent', provider: 'openclaw', agentId: 'frost' });
  assert.strictEqual(routeFetches, 0, 'v5.122.0 routes every turn natively without a browser classifier call');
  const unavailable = { label: 'WhatsApp', capability: 'message-read' };
  const failureCopy = routeContext.renderRequiredTelemetryUnavailable(unavailable);
  assert(failureCopy.includes('No message summary has been verified.'));
  assert(!failureCopy.includes('connection status'), 'message read failure must not become status-only copy');
  assert.strictEqual(routeContext.requiredConnectorTelemetryLabel('Is WhatsApp connected now?'), 'WhatsApp');
  assert(routeContext.renderRequiredTelemetryUnavailable({ label: 'WhatsApp' })
    .includes('No connection status is being asserted.'));
  console.log('Message-read unavailable: receipt and transport capability/copy controls passed');
  await appPendingControls(appSource);
  const mutations = [
    ['typed request abort', 'signal: controller.signal,', '', 'typed model interruption must abort'],
    ['late task cancellation', 'if (task) requestInterruptedTaskCancellation(task);',
      'if (task) { /* late cancellation removed */ }', 'task identity arriving after interruption'],
    ['late client cleanup', 'if (turn && activeClientTurn !== turn) return;',
      '/* ownership guard removed */', 'late typed cleanup must not release'],
    ['pending attribution', "nativeTurn ? undefined : taskExecution",
      "{}",
      'pending delegated turn must visibly retain'],
    ['confirmed attribution', 'if (task) taskExecution = agentTaskVisibility(task, false);',
      '/* receipt identity ignored */', 'confirmed task owner must override'],
    ['slow tool deadline', 'setTimeout(promoteNativeTool, 3000)', 'setTimeout(promoteNativeTool, 3001)',
      'a tool active for three seconds must be acknowledged'],
    ['immediate tool promotion', "'apply_patch', 'edit', 'sessions_spawn'].includes(progress.tool)",
      "'apply_patch', 'edit', 'sessions_spawn'].includes('disabled')",
      'must promote its existing owned task after the admission grace'],
    ['multi-step promotion', '&& observedNativeTools.size > 1)', '&& false)',
      'a second distinct logical tool must promote multi-step work after admission'],
    ['completed replay suppression', 'if (replaying) {', 'if (false) {',
      'replayed tools cannot promote before the replay boundary'],
    ['truncated replay suppression', 'if (replay && replay.complete === true) {', 'if (true) {',
      'only a complete replay with an active tool may detach the existing task'],
    ['admission acknowledgement deadline', '}, 650);\n        }\n        var requestPath',
      '}, 651);\n        }\n        var requestPath', 'Admission is acknowledged at the 650ms deadline'],
  ];
  for (const [name, needle, replacement, expectedFailure] of mutations) {
    assert(appSource.includes(needle), `app mutation did not match: ${name}`);
    let failure;
    try { await appPendingControls(appSource.replaceAll(needle, replacement)); }
    catch (error) { failure = error; }
    assert(failure && failure.message.includes(expectedFailure),
      `app mutation must fail the intended assertion: ${name}\n${failure && failure.stack}`);
    console.log(`  MUST-FAIL caught: app ${name}`);
  }
  console.log('Pending model interruption: typed and delegated request controls passed');
}

let appControlsCompleted = false;
process.on('beforeExit', () => {
  if (!appControlsCompleted) {
    console.error('Pending model interruption controls did not finish');
    process.exitCode = 1;
  }
});
runAppControls().then(() => { appControlsCompleted = true; }).catch(error => {
  appControlsCompleted = true;
  console.error(error);
  process.exitCode = 1;
});
