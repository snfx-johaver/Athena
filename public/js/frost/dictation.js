(function(root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.SNFXDictation = api;
}(typeof globalThis !== 'undefined' ? globalThis : this, function() {
  'use strict';
  function mount(panel, { report, win = window } = {}) {
    const input = panel.querySelector('.frost-input');
    const button = panel.ownerDocument.createElement('button');
    button.type = 'button';
    button.className = 'frost-dictation-btn';
    button.innerHTML = '<svg class="frost-control-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M9 5a3 3 0 0 1 6 0v7a3 3 0 0 1-6 0V5ZM5 10v2a7 7 0 0 0 14 0v-2M12 19v3"></path></svg>';
    const label = panel.ownerDocument.createElement('span');
    label.className = 'frost-control-label';
    label.textContent = 'DICTATE';
    button.append(label);
    button.setAttribute('aria-label', 'Dictate a message without sending');
    button.title = 'Dictate into your draft; review it before sending';
    let recorder = null;
    let timer = null;
    let generation = 0;
    let busy = false;
    let controller = null;
    let consumerId = null;
    let liveStream = null;
    let liveNode = null;
    let draftState = null;
    const hub = () => win.FrostAudioHub?.sharedAudioHub;
    function writeTranscript(text) {
      if (!draftState || draftState.changed) return false;
      if (input.value !== draftState.applied) {
        draftState.changed = true;
        return false;
      }
      draftState.applied = draftState.base + (draftState.base && !/\s$/.test(draftState.base) ? ' ' : '') + text;
      input.value = draftState.applied;
      input.dispatchEvent(new win.Event('input', { bubbles: true }));
      return true;
    }
    function restoreDraft() {
      if (draftState && !draftState.changed && input.value === draftState.applied) {
        input.value = draftState.base;
        input.dispatchEvent(new win.Event('input', { bubbles: true }));
      }
      draftState = null;
    }
    function stopLive() {
      if (liveNode) liveNode.port.onmessage = null;
      liveNode = null;
      liveStream?.stop();
      liveStream = null;
    }
    function idle() {
      stopLive();
      busy = false;
      label.textContent = 'DICTATE';
      button.setAttribute('aria-pressed', 'false');
      button.setAttribute('aria-busy', 'false');
      button.setAttribute('aria-label', 'Dictate a message without sending');
      button.title = 'Dictate into your draft; review it before sending';
      clearTimeout(timer);
      if (consumerId) hub()?.release(consumerId);
      consumerId = null;
    }
    function cancel({ resume = false } = {}) {
      const wasBusy = busy;
      generation++;
      controller?.abort();
      controller = null;
      if (recorder?.state === 'recording') recorder.stop();
      recorder = null;
      restoreDraft();
      idle();
      if (wasBusy && resume) void win.Frost?.voiceController?.resumeListening();
    }
    async function start() {
      if (recorder?.state === 'recording') { recorder.stop(); return; }
      if (busy) return;
      if (win.Frost?.voiceController?.muted) { report('Microphone is off. Enable it before dictating.'); return; }
      if (!hub() || !win.MediaRecorder) { report('Local dictation is unavailable in this browser.'); return; }
      const version = ++generation;
      const claimId = 'frost-dictation-' + version;
      draftState = { base: input.value, applied: input.value, changed: false };
      busy = true;
      label.textContent = 'WAIT';
      button.setAttribute('aria-busy', 'true');
      win.Frost?.voiceController?.stopResponse();
      win.Frost?.voiceController?._pauseTriggerSources();
      try {
        const claim = await hub().acquire(claimId);
        if (version !== generation) { hub().release(claimId); return; }
        consumerId = claimId;
        const chunks = [];
        recorder = new win.MediaRecorder(claim.stream);
        const recording = recorder;
        let bytes = 0;
        recording.addEventListener('dataavailable', event => {
          if (event.data.size) { chunks.push(event.data); bytes += event.data.size; }
          if (bytes > 3 * 1024 * 1024 && recording.state === 'recording') recording.stop();
        });
        recording.addEventListener('error', event => {
          if (version !== generation) return;
          report('Dictation recording failed: ' + (event.error?.message || 'device error'));
          cancel({ resume: true });
        });
        recording.addEventListener('stop', async () => {
          if (version !== generation) return;
          recorder = null;
          idle();
          if (!bytes) { restoreDraft(); report('No audio was recorded.'); void win.Frost?.voiceController?.resumeListening(); return; }
          if (bytes > 3 * 1024 * 1024) { restoreDraft(); report('Dictation exceeded the audio limit. Record a shorter message.'); void win.Frost?.voiceController?.resumeListening(); return; }
          busy = true;
          label.textContent = 'WAIT';
          button.setAttribute('aria-busy', 'true');
          button.setAttribute('aria-label', 'Transcribing your dictation');
          report('Transcribing locally. Your draft will not be sent.');
          controller = new win.AbortController();
          const requestController = controller;
          timer = win.setTimeout(() => requestController.abort(new Error('Local dictation timed out. Try a shorter recording.')), 45000);
          try {
            const audio = await new Promise((resolve, reject) => {
              const reader = new win.FileReader();
              reader.onload = () => resolve(String(reader.result).split(',')[1]);
              reader.onerror = () => reject(new Error('Recorded audio could not be read.'));
              reader.readAsDataURL(new win.Blob(chunks, { type: recording.mimeType }));
            });
            if (version !== generation) return;
            const response = await win.snfxCsrfFetch('/api/ai/transcribe', {
              method: 'POST', headers: { 'Content-Type': 'application/json' },
              signal: controller.signal,
              body: JSON.stringify({ audio, language: 'auto', source: 'chat-mic' }),
            });
            if (!response.ok) throw new Error('Dictation failed (HTTP ' + response.status + ').');
            const body = await response.json();
            if (version !== generation) return;
            const text = typeof body.text === 'string' ? body.text.trim() : '';
            if (!text) { restoreDraft(); report('No speech was detected.'); return; }
            if (!writeTranscript(text)) {
              report('Your draft changed while dictating. Transcript: ' + text);
              return;
            }
            input.focus();
            report('Dictation added to your draft. Review and send when ready.');
          } catch (error) {
            if (version === generation) {
              restoreDraft();
              report(requestController.signal.aborted
                ? requestController.signal.reason?.message || 'Dictation was interrupted.'
                : error.message || 'Dictation failed.');
            }
          } finally {
            if (version === generation) {
              controller = null;
              draftState = null;
              idle();
              void win.Frost?.voiceController?.resumeListening();
            }
          }
        }, { once: true });
        recording.start(250);
        label.textContent = 'STOP';
        button.setAttribute('aria-pressed', 'true');
        button.setAttribute('aria-busy', 'false');
        button.setAttribute('aria-label', 'Stop dictation');
        button.title = 'Stop dictation and transcribe into your draft';
        report('Dictating locally. Click the microphone again when finished; no message is sent automatically.');
        timer = win.setTimeout(() => { if (recording.state === 'recording') recording.stop(); }, 30000);
        const isCurrent = () => version === generation && recording.state === 'recording';
        try {
          const config = win.Frost?.voiceController?.dictationStreamConfig?.();
          const api = win.FrostSttStream;
          if (!config || !api || !win.WebSocket || !win.AudioWorkletNode || !claim.context?.audioWorklet || !claim.source) {
            report('Live dictation is unavailable. Stop recording to transcribe locally into your draft.');
            return;
          }
          await claim.context.audioWorklet.addModule('/js/frost/wake-word-processor.js?v=1');
          if (!isCurrent()) return;
          liveNode = new win.AudioWorkletNode(claim.context, 'frost-wake-word-processor');
          hub().trackNode(claimId, liveNode);
          claim.source.connect(liveNode);
          liveNode.connect(claim.context.destination);
          const protocol = win.location.protocol === 'https:' ? 'wss:' : 'ws:';
          liveStream = api.createSttStream({
            openSocket: () => new win.WebSocket(protocol + '//' + win.location.host + config.endpoint
              + '?language=' + encodeURIComponent(config.language)),
            inputSampleRate: api.TARGET_SAMPLE_RATE,
            onPartial(text, info) {
              if (isCurrent() && !info?.isFinal && typeof text === 'string' && text.trim()) writeTranscript(text.trim());
            },
            onError(error) {
              if (isCurrent()) report('Live dictation failed: ' + (error?.message || 'connection error')
                + '. Stop recording to finish local transcription.');
            },
          });
          if (!liveStream.start()) {
            stopLive();
            report('Live dictation could not start. Stop recording to finish local transcription.');
            return;
          }
          liveNode.port.onmessage = event => {
            if (isCurrent() && event.data?.type === 'audio-chunk') liveStream?.pushSamples(event.data.data);
          };
        } catch (error) {
          if (isCurrent()) {
            stopLive();
            report('Live dictation could not start: ' + error.message + '. Stop recording to finish local transcription.');
          }
        }
      } catch (error) {
        if (version === generation) { restoreDraft(); idle(); report('Dictation could not start: ' + error.message); void win.Frost?.voiceController?.resumeListening(); }
      }
    }
    button.addEventListener('click', () => { void start(); });
    win.addEventListener('pagehide', cancel);
    return { element: button, cancel, busy: () => busy,
      dispose: () => { cancel(); win.removeEventListener('pagehide', cancel); button.remove(); } };
  }
  return { mount };
}));
