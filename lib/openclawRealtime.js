'use strict';

const crypto = require('crypto');
const { supportedTranscriptionLanguage, ttsLanguage } = require('./transcriptionLanguage');
const { handoverHoldingAnswer, resolveResponseLanguage, responseLanguageUnavailable,
  responseLanguageStageFailure } = require('./responseLanguage');
const { validTalkTurn } = require('./talkTurnIdentity');

const INPUT_SAMPLE_RATE = 24000;
const WHISPER_SAMPLE_RATE = 16000;
const MAX_TRANSCRIPT_CHARS = 12000;

async function loadTalkAgent(connect) {
  const connection = await connect({
    scopes: ['operator.admin'],
    requireExistingScopes: true,
    clientDisplayName: 'Athena native Talk configuration',
  });
  try {
    const snapshot = await connection.request('config.get', {});
    const agentId = snapshot?.config?.talk?.agentId;
    if (snapshot?.valid !== true || agentId !== 'frost') {
      throw new Error('Native Talk agent must be frost');
    }
    return agentId;
  } finally {
    await connection.stop();
  }
}

function sendJson(ws, value) {
  if (ws && ws.readyState === 1) {
    ws.send(JSON.stringify(value));
    return true;
  }
  return false;
}

function parseTranscript(data, allowedLanguages = [], onLanguage = () => {}) {
  const raw = Buffer.isBuffer(data) ? data.toString('utf8') : String(data || '');
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (!trimmed.startsWith('{')) {
    if (allowedLanguages.length) throw new Error('Realtime transcript language could not be verified.');
    onLanguage(undefined);
    return trimmed.slice(0, MAX_TRANSCRIPT_CHARS);
  }
  let parsed;
  try {
    parsed = JSON.parse(trimmed);
  } catch (error) {
    if (allowedLanguages.length) throw new Error('Realtime transcript language could not be verified.');
    return '';
  }
  if (!supportedTranscriptionLanguage(parsed, allowedLanguages)) {
    throw new Error('Realtime transcript language is not enabled or could not be verified.');
  }
  const text = typeof parsed.text === 'string' ? parsed.text.trim().slice(0, MAX_TRANSCRIPT_CHARS) : '';
  if (text) onLanguage(parsed.language);
  return text;
}

function decodePcm16Base64(value) {
  if (typeof value !== 'string' || !value || value.length > 2_000_000) return null;
  const buffer = Buffer.from(value, 'base64');
  if (!buffer.length || buffer.length % 2 !== 0) return null;
  return new Int16Array(buffer.buffer, buffer.byteOffset, buffer.length / 2);
}

function resamplePcm16(samples, fromRate = INPUT_SAMPLE_RATE, toRate = WHISPER_SAMPLE_RATE) {
  if (fromRate === toRate) return Buffer.from(samples.buffer, samples.byteOffset, samples.byteLength);
  const ratio = fromRate / toRate;
  const length = Math.floor(samples.length / ratio);
  const output = Buffer.allocUnsafe(length * 2);
  for (let index = 0; index < length; index += 1) {
    const source = index * ratio;
    const left = Math.floor(source);
    const right = Math.min(left + 1, samples.length - 1);
    const fraction = source - left;
    const value = Math.round(samples[left] * (1 - fraction) + samples[right] * fraction);
    output.writeInt16LE(Math.max(-32768, Math.min(32767, value)), index * 2);
  }
  return output;
}

function pcmPeak(samples) {
  let peak = 0;
  for (let index = 0; index < samples.length; index += 1) {
    peak = Math.max(peak, Math.abs(samples[index]));
  }
  return peak / 32768;
}

function extractPcm16Wav(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 44) {
    throw new Error('XTTS returned an invalid WAV payload');
  }
  if (buffer.toString('ascii', 0, 4) !== 'RIFF' || buffer.toString('ascii', 8, 12) !== 'WAVE') {
    throw new Error('XTTS response is not a WAV file');
  }

  let offset = 12;
  let format = null;
  let pcm = null;
  while (offset + 8 <= buffer.length) {
    const id = buffer.toString('ascii', offset, offset + 4);
    const size = buffer.readUInt32LE(offset + 4);
    const start = offset + 8;
    const end = start + size;
    if (end > buffer.length) throw new Error('XTTS WAV chunk is truncated');
    if (id === 'fmt ' && size >= 16) {
      format = {
        audioFormat: buffer.readUInt16LE(start),
        channels: buffer.readUInt16LE(start + 2),
        sampleRate: buffer.readUInt32LE(start + 4),
        bitsPerSample: buffer.readUInt16LE(start + 14),
      };
    } else if (id === 'data') {
      pcm = buffer.subarray(start, end);
    }
    offset = end + (size % 2);
  }

  if (!format || format.audioFormat !== 1 || format.channels !== 1 || format.bitsPerSample !== 16) {
    throw new Error('XTTS WAV must be mono PCM16');
  }
  if (format.sampleRate < 8000 || format.sampleRate > 96000) {
    throw new Error('XTTS WAV sample rate must be between 8000 and 96000 Hz');
  }
  if (!pcm || !pcm.length) throw new Error('XTTS WAV contains no audio');
  if (pcm.length % 2 !== 0) throw new Error('XTTS WAV contains an incomplete PCM16 sample');
  return { pcm, sampleRate: format.sampleRate };
}

function createOpenclawRealtimeSession(options) {
  const {
    clientWs,
    createWhisperSocket,
    runAgentTurn,
    cancelAgentTurn,
    synthesize,
    logger = console,
    agentId = 'frost',
    allowedLanguages = [],
    sessionId = `browser-talk-${crypto.randomUUID()}`,
    logTiming = value => console.log('[Frost] latency', JSON.stringify(value)),
  } = options;

  let whisper = null;
  let latestTranscript = '';
  let latestLanguage;
  let previousResponseLanguage = null;
  let processing = false;
  let closed = false;
  let configured = false;
  let queuedAudio = [];
  let responseGeneration = 0;
  let activeResponse = null;

  function admittedTask(response, taskId, identity) {
    if (typeof taskId !== 'string' || !identity) return;
    response.taskId = taskId;
    if (response.cancelRequested) requestTaskCancellation(response, identity);
  }

  function requestTaskCancellation(response, identity) {
    if (response.cancellationSent || !response.taskId || typeof cancelAgentTurn !== 'function') return;
    response.cancellationSent = true;
    Promise.resolve().then(() => cancelAgentTurn(response.taskId, identity))
      .then(result => {
        if (!result?.ok) logger.error('[OpenClaw Talk] Task cancellation was not confirmed');
      }, error => logger.error('[OpenClaw Talk] Task cancellation failed', { message: error.message }));
  }

  function reportTaskFailure(result, identity) {
    if (!identity || !validTalkTurn(identity) || typeof result?.taskId !== 'string'
        || !['failed', 'cancelled'].includes(result.terminalStatus)) return;
    sendJson(clientWs, { type: 'response.task_terminal', taskId: result.taskId,
      status: result.terminalStatus, talkRecovery: identity, physicalQuiescence: false });
  }

  function timing(event, startedAt, turnId, extra = {}) {
    let finished = false;
    return (status, boundaryKind, censored = false) => {
      if (finished) return;
      finished = true;
      if (!status) return;
      logTiming({ clock: 'server', unit: 'ms', turn: turnId, event,
        elapsedMs: Math.min(86400000, Math.max(0, Math.round(performance.now() - startedAt))),
        status, boundaryKind, censored, ...extra });
    };
  }

  function closeWhisper() {
    if (!whisper) return;
    try { whisper.close(); } catch { /* already closed */ }
    whisper = null;
  }

  function openWhisper() {
    closeWhisper();
    latestTranscript = '';
    latestLanguage = undefined;
    queuedAudio = [];
    whisper = createWhisperSocket();
    whisper.on('open', () => {
      for (const frame of queuedAudio) whisper.send(frame);
      queuedAudio = [];
    });
    whisper.on('message', (data) => {
      let text;
      try {
        text = parseTranscript(data, allowedLanguages, language => {
          latestLanguage = language === undefined || language === null ? undefined : ttsLanguage(language);
        });
      } catch (error) {
        latestTranscript = '';
        latestLanguage = undefined;
        logger.warn('[OpenClaw Talk] Transcript language rejected', { message: error.message });
        sendJson(clientWs, { type: 'error',
          error: { code: 'transcript_language_rejected',
            message: responseLanguageUnavailable(previousResponseLanguage) } });
        return;
      }
      if (!text || text === latestTranscript) return;
      latestTranscript = text;
      sendJson(clientWs, {
        type: 'conversation.item.input_audio_transcription.delta',
        transcript: text,
      });
    });
    whisper.on('error', (error) => {
      logger.warn('[OpenClaw Talk] Whisper stream failed', { message: error.message });
      sendJson(clientWs, {
        type: 'error',
        error: { code: 'transcription_unavailable',
          message: responseLanguageUnavailable(previousResponseLanguage) },
      });
    });
  }

  async function commitTextTurn(rawText, inputLanguage, talkRecovery) {
      if (processing || closed) return;
      if (talkRecovery !== undefined && !validTalkTurn(talkRecovery)) {
        sendJson(clientWs, { type: 'error',
          error: { code: 'invalid_turn_identity', message: 'Talk turn identity is invalid.' } });
        return;
      }
      const text = typeof rawText === 'string' ? rawText.trim().slice(0, MAX_TRANSCRIPT_CHARS) : '';
      if (!text) {
        sendJson(clientWs, {
          type: 'error',
          error: { code: 'empty_text', message: responseLanguageUnavailable(previousResponseLanguage) },
        });
        return;
      }

      processing = true;
      closeWhisper();
      const generation = ++responseGeneration;
      const controller = new AbortController();
      const deliveryStartedAtMs = performance.now();
      const timingTurnId = crypto.randomUUID();
      const finishTiming = timing('talk_turn_failed', deliveryStartedAtMs, timingTurnId);
      const response = { generation, controller, identity: talkRecovery,
        abandonTiming: () => finishTiming('unknown', 'talk_text_abandoned', true) };
      activeResponse = response;
      sendJson(clientWs, {
        type: 'conversation.item.input_text.completed',
        text,
        language: inputLanguage || undefined,
      });
      let responseLanguage = resolveResponseLanguage(text, '', inputLanguage) || previousResponseLanguage;
      if (['en', 'nl'].includes(responseLanguage)) previousResponseLanguage = responseLanguage;
      sendJson(clientWs, { type: 'response.text.delta', delta: handoverHoldingAnswer(responseLanguage) });

      try {
        const result = await runAgentTurn({
          agentId,
          sessionId,
          messages: [{ role: 'user', content: text }],
          signal: controller.signal,
          timingTurnId,
          inputLanguage: ['en', 'nl'].includes(inputLanguage) ? inputLanguage : undefined,
          textOnly: true,
          ...(talkRecovery ? { talkRecovery } : {}),
          onTaskAdmitted: taskId => admittedTask(response, taskId, talkRecovery),
        });
        if (closed || controller.signal.aborted || generation !== responseGeneration) return;
        if (!result || !result.ok || typeof result.text !== 'string' || !result.text.trim()) {
          reportTaskFailure(result, talkRecovery);
          const error = new Error(`OpenClaw agent failed: ${(result && result.reason) || 'unknown'}`);
          error.responseLanguage = result?.responseLanguage;
          error.reason = result?.reason;
          throw error;
        }
        responseLanguage = result.responseLanguage || responseLanguage;
        if (['en', 'nl'].includes(responseLanguage)) previousResponseLanguage = responseLanguage;
        if (typeof result.taskId === 'string') {
          sendJson(clientWs, { type: 'response.text.done', text: result.text,
            taskId: result.taskId, status: 'running' });
        }
        let finalResult = result;
        if (result.backgroundContinuation && typeof result.backgroundContinuation.then === 'function') {
          finalResult = await result.backgroundContinuation;
          if (closed || controller.signal.aborted || generation !== responseGeneration) return;
          if (!finalResult || !finalResult.ok || typeof finalResult.text !== 'string'
              || !finalResult.text.trim()) {
            reportTaskFailure(finalResult, talkRecovery);
            const error = new Error('Background Talk task returned no answer');
            error.responseLanguage = finalResult?.responseLanguage;
            error.reason = finalResult?.reason;
            throw error;
          }
        }
        sendJson(clientWs, { type: 'response.text.delta', delta: finalResult.text, replace: true });
        sendJson(clientWs, { type: 'response.text.done', text: finalResult.text,
          ...(typeof finalResult.taskId === 'string' ? { taskId: finalResult.taskId }
            : typeof result.taskId === 'string' ? { taskId: result.taskId } : {}),
          status: 'completed' });
        const sent = sendJson(clientWs, { type: 'response.done',
          timingTurnId,
          ...(talkRecovery ? { talkRecovery } : {}) });
        if (sent) finishTiming();
        else finishTiming('unknown', 'talk_text_abandoned', true);
        if (sent) logTiming({
          clock: 'server', unit: 'ms', turn: timingTurnId,
          event: 'talk_response_done_enqueued', elapsedMs: Math.max(0, Math.round(performance.now() - deliveryStartedAtMs)),
          status: 'enqueued', boundaryKind: 'talk_text_response_done_enqueue',
          language: ['en', 'nl'].includes(inputLanguage) ? inputLanguage : 'unknown',
          censored: false,
        });
      } catch (error) {
        if (controller.signal.aborted || generation !== responseGeneration || closed) return;
        logger.error('[OpenClaw Talk] Text turn failed', { message: error.message });
        const sent = sendJson(clientWs, {
          type: 'error',
          error: { code: 'openclaw_turn_failed',
            message: responseLanguageStageFailure(error.reason, error.responseLanguage || responseLanguage) },
        });
        finishTiming(sent ? 'failed' : 'unknown',
          sent ? 'talk_text_error_send' : 'talk_text_abandoned', !sent);
      } finally {
        finishTiming('unknown', 'talk_text_abandoned', true);
        if (generation === responseGeneration) {
          processing = false;
          activeResponse = null;
        }
      }
  }

  async function recoverTextTask(taskId, talkRecovery) {
    if ((!taskId && !validTalkTurn(talkRecovery))
        || taskId && typeof taskId !== 'string'
        || talkRecovery !== undefined && !validTalkTurn(talkRecovery)) {
      sendJson(clientWs, {
        type: 'error',
        error: { code: 'invalid_task_id', message: responseLanguageUnavailable(previousResponseLanguage) },
      });
      return;
    }
    if (processing || closed) return;
    processing = true;
    closeWhisper();
    const controller = new AbortController();
    const generation = ++responseGeneration;
    const finishTiming = timing('talk_recovery_terminal', performance.now(), crypto.randomUUID(),
      { attemptId: crypto.randomUUID() });
    const response = { generation, controller, identity: talkRecovery, taskId,
      abandonTiming: () => finishTiming('unknown', 'talk_recovery_abandoned', true) };
    activeResponse = response;
    try {
      const result = await runAgentTurn({
        agentId,
        sessionId,
        messages: [],
        signal: controller.signal,
        textOnly: true,
        taskId,
        recoveringTextTask: true,
        ...(talkRecovery ? { talkRecovery } : {}),
        onTaskAdmitted: admitted => admittedTask(response, admitted, talkRecovery),
      });
      if (closed || controller.signal.aborted || generation !== responseGeneration) return;
      if (!result || !result.ok || typeof result.text !== 'string' || !result.text.trim()) {
        reportTaskFailure(result, talkRecovery);
        if (result?.taskId === taskId && result.reason === 'talk_task_running') {
          const sent = sendJson(clientWs, { type: 'response.text.done', text: '', taskId, status: 'running' });
          finishTiming(sent ? 'pending' : 'unknown',
            sent ? 'talk_recovery_pending' : 'talk_recovery_abandoned', !sent);
          return;
        }
        const error = new Error(`Text task recovery failed: ${(result && result.reason) || 'unknown'}`);
        error.responseLanguage = result?.responseLanguage;
        error.reason = result?.reason;
        throw error;
      }
      if (!taskId && typeof result.taskId === 'string') taskId = result.taskId;
      if (typeof result.taskId === 'string') {
        sendJson(clientWs, { type: 'response.text.done', text: result.text,
          taskId: result.taskId, status: 'running' });
      }
      if (result.backgroundContinuation && typeof result.backgroundContinuation.then === 'function') {
        const finalResult = await result.backgroundContinuation;
        if (closed || controller.signal.aborted || generation !== responseGeneration) return;
        if (!finalResult || !finalResult.ok || typeof finalResult.text !== 'string'
            || !finalResult.text.trim()) {
          reportTaskFailure(finalResult, talkRecovery);
          const error = new Error('Text task recovery returned no answer');
          error.responseLanguage = finalResult?.responseLanguage || result.responseLanguage;
          error.reason = finalResult?.reason;
          throw error;
        }
        sendJson(clientWs, { type: 'response.text.delta', delta: finalResult.text, replace: true });
        sendJson(clientWs, { type: 'response.text.done', text: finalResult.text,
          taskId, status: 'completed' });
        const sent = sendJson(clientWs, { type: 'response.done',
          ...(talkRecovery ? { talkRecovery } : {}) });
        finishTiming(sent ? 'delivered' : 'unknown',
          sent ? 'talk_recovery_response_done_send' : 'talk_recovery_abandoned', !sent);
        return;
      }
      sendJson(clientWs, { type: 'response.text.delta', delta: result.text, replace: true });
      sendJson(clientWs, { type: 'response.text.done', text: result.text, taskId, status: 'completed' });
      const sent = sendJson(clientWs, { type: 'response.done',
        ...(talkRecovery ? { talkRecovery } : {}) });
      finishTiming(sent ? 'delivered' : 'unknown',
        sent ? 'talk_recovery_response_done_send' : 'talk_recovery_abandoned', !sent);
    } catch (error) {
      if (controller.signal.aborted || generation !== responseGeneration || closed) return;
      const sent = sendJson(clientWs, {
        type: 'error',
        error: { code: 'text_task_recovery_failed',
          message: responseLanguageStageFailure(error.reason, error.responseLanguage || previousResponseLanguage) },
      });
      finishTiming(sent ? 'failed' : 'unknown',
        sent ? 'talk_recovery_error_send' : 'talk_recovery_abandoned', !sent);
    } finally {
      finishTiming('unknown', 'talk_recovery_abandoned', true);
      if (generation === responseGeneration) {
        processing = false;
        activeResponse = null;
      }
    }
  }

  async function commitTurn(talkRecovery) {
    if (processing || closed) return;
    if (talkRecovery !== undefined && !validTalkTurn(talkRecovery)) {
      sendJson(clientWs, { type: 'error',
        error: { code: 'invalid_turn_identity', message: 'Talk turn identity is invalid.' } });
      return;
    }
    const transcript = latestTranscript.trim();
    const language = latestLanguage;
    if (!transcript) {
      sendJson(clientWs, {
        type: 'error',
        error: { code: 'empty_transcript', message: responseLanguageUnavailable(previousResponseLanguage) },
      });
      openWhisper();
      return;
    }
    processing = true;
    closeWhisper();
    const generation = ++responseGeneration;
    const controller = new AbortController();
    const deliveryStartedAtMs = performance.now();
    const timingTurnId = crypto.randomUUID();
    const finishTiming = timing('talk_turn_failed', deliveryStartedAtMs, timingTurnId);
    const response = { generation, controller, identity: talkRecovery,
      abandonTiming: () => finishTiming('unknown', 'talk_audio_abandoned', true) };
    activeResponse = response;
    sendJson(clientWs, { type: 'input_audio_buffer.speech_stopped' });
    sendJson(clientWs, {
      type: 'conversation.item.input_audio_transcription.completed',
      transcript,
      language,
    });

    let responseLanguage = resolveResponseLanguage(transcript, '', language) || previousResponseLanguage;
    if (['en', 'nl'].includes(responseLanguage)) previousResponseLanguage = responseLanguage;
    try {
      const resultPromise = runAgentTurn({
        agentId,
        sessionId,
        messages: [{ role: 'user', content: transcript }],
        inputLanguage: language,
        signal: controller.signal,
        timingTurnId,
        ...(talkRecovery ? { textOnly: true, inputLanguage: language, talkRecovery } : {}),
        onTaskAdmitted: taskId => admittedTask(response, taskId, talkRecovery),
      });
      sendJson(clientWs, { type: 'response.audio_transcript.delta', delta: handoverHoldingAnswer(responseLanguage) });
      let result = await resultPromise;
      if (closed || controller.signal.aborted || generation !== responseGeneration) return;
      if (!result || !result.ok || !result.text) {
        reportTaskFailure(result, talkRecovery);
        const error = new Error(`OpenClaw agent failed: ${(result && result.reason) || 'unknown'}`);
        error.responseLanguage = result?.responseLanguage;
        error.reason = result?.reason;
        throw error;
      }
      const taskId = result.taskId;
      if (typeof taskId === 'string') {
        sendJson(clientWs, { type: 'response.text.done', text: result.text, taskId, status: 'running' });
      }
      if (result.backgroundContinuation && typeof result.backgroundContinuation.then === 'function') {
        result = await result.backgroundContinuation;
        if (closed || controller.signal.aborted || generation !== responseGeneration) return;
        if (!result?.ok || typeof result.text !== 'string' || !result.text.trim()) {
          reportTaskFailure(result, talkRecovery);
          const error = new Error('Background Talk task returned no answer');
          error.responseLanguage = result?.responseLanguage;
          error.reason = result?.reason;
          throw error;
        }
      }
      sendJson(clientWs, { type: 'response.audio_transcript.delta', delta: result.text, replace: true });
      responseLanguage = ['en', 'nl'].includes(result.responseLanguage) ? result.responseLanguage
        : ['en', 'nl'].includes(language) ? language : previousResponseLanguage;
      if (['en', 'nl'].includes(responseLanguage)) previousResponseLanguage = responseLanguage;
      if (!responseLanguage) {
        sendJson(clientWs, { type: 'response.audio.done' });
        sendJson(clientWs, { type: 'response.done' });
        return;
      }
      const wav = await synthesize(result.text, { signal: controller.signal, language: responseLanguage });
      if (closed || controller.signal.aborted || generation !== responseGeneration) return;
      const audio = extractPcm16Wav(wav);
      let pcm = audio.pcm;
      if (audio.sampleRate !== INPUT_SAMPLE_RATE) {
        const samples = new Int16Array(pcm.length / 2);
        for (let index = 0; index < samples.length; index += 1) {
          samples[index] = pcm.readInt16LE(index * 2);
        }
        pcm = resamplePcm16(samples, audio.sampleRate, INPUT_SAMPLE_RATE);
      }
      if (!pcm.length) throw new Error('XTTS audio is too short for 24000 Hz playback');
      sendJson(clientWs, {
        type: 'response.audio.delta',
        delta: pcm.toString('base64'),
      });
      sendJson(clientWs, { type: 'response.audio.done' });
      if (typeof taskId === 'string') {
        sendJson(clientWs, { type: 'response.text.done', text: result.text, taskId, status: 'completed' });
      }
      const sent = sendJson(clientWs, { type: 'response.done',
        timingTurnId,
        ...(talkRecovery ? { talkRecovery } : {}) });
      if (sent) finishTiming();
      else finishTiming('unknown', 'talk_audio_abandoned', true);
      if (sent) logTiming({
        clock: 'server', unit: 'ms', turn: timingTurnId,
        event: 'talk_response_done_enqueued', elapsedMs: Math.max(0, Math.round(performance.now() - deliveryStartedAtMs)),
        status: 'enqueued', boundaryKind: 'talk_audio_response_done_enqueue',
        language: latestLanguage || 'unknown', censored: false,
      });
    } catch (error) {
      if (controller.signal.aborted || generation !== responseGeneration || closed) return;
      logger.error('[OpenClaw Talk] Turn failed', { message: error.message });
      const errorLanguage = error.responseLanguage || responseLanguage || previousResponseLanguage;
      const sent = sendJson(clientWs, {
        type: 'error',
        error: { code: 'openclaw_turn_failed',
          message: responseLanguageStageFailure(error.reason, errorLanguage) },
      });
      finishTiming(sent ? 'failed' : 'unknown',
        sent ? 'talk_audio_error_send' : 'talk_audio_abandoned', !sent);
    } finally {
      finishTiming('unknown', 'talk_audio_abandoned', true);
      if (generation === responseGeneration) {
        processing = false;
        activeResponse = null;
        if (!closed) openWhisper();
      }
    }
  }

  function handleMessage(raw) {
    let event;
    try {
      event = JSON.parse(Buffer.isBuffer(raw) ? raw.toString('utf8') : String(raw));
    } catch {
      sendJson(clientWs, {
        type: 'error',
        error: { code: 'invalid_message', message: responseLanguageUnavailable(previousResponseLanguage) },
      });
      return;
    }

    if (event.type === 'session.update') {
      configured = true;
      openWhisper();
      sendJson(clientWs, {
        type: 'session.created',
        session: {
          id: sessionId,
          transport: 'snfx-openclaw-websocket',
          input_audio_format: 'pcm16',
          input_sample_rate: INPUT_SAMPLE_RATE,
          output_audio_format: 'pcm16',
          output_sample_rate: INPUT_SAMPLE_RATE,
        },
      });
      return;
    }

    if (!configured) {
      sendJson(clientWs, {
        type: 'error',
        error: { code: 'session_not_configured',
          message: responseLanguageUnavailable(previousResponseLanguage) },
      });
      return;
    }

    if (event.type === 'input_audio_buffer.append') {
      if (processing || !whisper) return;
      const samples = decodePcm16Base64(event.audio);
      if (!samples) {
        sendJson(clientWs, {
          type: 'error',
          error: { code: 'invalid_audio', message: responseLanguageUnavailable(previousResponseLanguage) },
        });
        return;
      }
      const frame = resamplePcm16(samples);
      if (whisper.readyState === 1) whisper.send(frame);
      else if (whisper.readyState === 0 && queuedAudio.length < 20) queuedAudio.push(frame);
      return;
    }

    if (event.type === 'input_audio_buffer.commit') {
      void commitTurn(event.talkRecovery);
      return;
    }

    if (event.type === 'input_text') {
      void commitTextTurn(event.text, event.language, event.talkRecovery);
      return;
    }

    if (event.type === 'task.recover') {
      void recoverTextTask(event.taskId, event.talkRecovery);
      return;
    }

    if (event.type === 'conversation.item.create'
        && event.item?.role === 'user'
        && Array.isArray(event.item?.content)) {
      const input = event.item.content.find(content =>
        content?.type === 'input_text' || content?.type === 'text');
      if (typeof input?.text === 'string') {
        void commitTextTurn(input.text, event.item.input_language || event.language, event.talkRecovery);
      } else {
        sendJson(clientWs, {
          type: 'error',
          error: { code: 'invalid_text', message: responseLanguageUnavailable(previousResponseLanguage) },
        });
      }
      return;
    }

    if (event.type === 'response.cancel') {
      responseGeneration += 1;
      activeResponse?.abandonTiming?.();
      if (activeResponse) {
        activeResponse.cancelRequested = true;
        if (activeResponse.identity) requestTaskCancellation(activeResponse, activeResponse.identity);
        activeResponse.controller.abort();
      }
      activeResponse = null;
      processing = false;
      openWhisper();
      sendJson(clientWs, { type: 'response.cancelled' });
    }
  }

  function close() {
    closed = true;
    activeResponse?.abandonTiming?.();
    if (activeResponse) activeResponse.controller.abort();
    activeResponse = null;
    closeWhisper();
  }

  return {
    close,
    commitTurn,
    commitTextTurn,
    recoverTextTask,
    handleMessage,
    get transcript() { return latestTranscript; },
    get processing() { return processing; },
  };
}

module.exports = {
  INPUT_SAMPLE_RATE,
  WHISPER_SAMPLE_RATE,
  createOpenclawRealtimeSession,
  decodePcm16Base64,
  extractPcm16Wav,
  loadTalkAgent,
  parseTranscript,
  pcmPeak,
  resamplePcm16,
};
