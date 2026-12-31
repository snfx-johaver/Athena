'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { chromium, request } = require('playwright-core');
const { SILENCE_AFTER_SPEECH_MAX_MS } = require('../../lib/voiceTuning');
const { cases, variants, adjustWav } = require('./corpus.cjs');
const { summarize, matchingPaths, matchingTask, taskResultEvidence, requestPathTotal,
  scopedVoiceTelemetry, ttsHttpEvidence, taskEvidence } = require('./evidence.cjs');

function createBudget(minutes, now = Date.now) {
  const deadline = minutes === null ? Infinity : now() + minutes * 60000;
  return () => {
    if (now() >= deadline) throw new Error('Run budget reached');
  };
}

function installInterruptHandlers(target = process) {
  let interrupted = false;
  const onSignal = () => { interrupted = true; };
  target.on('SIGINT', onSignal);
  target.on('SIGTERM', onSignal);
  return {
    check() {
      if (interrupted) {
        const error = new Error('Interrupted');
        error.code = 'INTERRUPTED';
        throw error;
      }
    },
    dispose() {
      target.off('SIGINT', onSignal);
      target.off('SIGTERM', onSignal);
    },
  };
}

function browserLaunchOptions(clip, browserExecutable) {
  return {
    ...(browserExecutable ? { executablePath: browserExecutable } : { channel: 'msedge' }),
    headless: false,
    args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream',
      `--use-file-for-fake-audio-capture=${clip}%noloop`],
  };
}

function retainFakeCapture() {
  const devices = navigator.mediaDevices;
  const getUserMedia = devices.getUserMedia.bind(devices);
  let capture = null;
  devices.getUserMedia = async constraints => {
    if (!constraints?.audio || constraints.video) return getUserMedia(constraints);
    if (!capture) {
      const opening = getUserMedia(constraints);
      capture = opening;
      try {
        await opening;
      } catch (error) {
        if (capture === opening) capture = null;
        throw error;
      }
    }
    const stream = await capture;
    if (!stream.active) throw new Error('Fake microphone capture ended unexpectedly');
    return stream.clone();
  };
}

function options(args, env) {
  const origin = new URL(env.ATHENA_VOICE_TEST_ORIGIN || '');
  if (origin.username || origin.password || origin.pathname !== '/' || origin.search || origin.hash
    || (origin.protocol !== 'https:' && !(origin.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(origin.hostname)))) {
    throw new Error('Test origin must be an HTTPS origin or loopback HTTP origin');
  }
  if (!env.ATHENA_VOICE_TEST_USER || !env.ATHENA_VOICE_TEST_PASSWORD) throw new Error('Private test authentication is missing');
  const browserExecutable = env.ATHENA_VOICE_BROWSER_EXECUTABLE || null;
  if (browserExecutable && !path.isAbsolute(browserExecutable)) throw new Error('Browser executable path must be absolute');
  const all = args.includes('--all');
  const selected = args.find(arg => /^--case=\d+$/.test(arg));
  if (all === Boolean(selected)) throw new Error('Specify exactly one of --all or --case=N');
  if (args.some(arg => arg !== '--all' && !/^--case=\d+$/.test(arg) && !/^--variant=[a-z]+$/.test(arg)
    && !/^--budget-minutes=\d+$/.test(arg) && !/^--mode=(voice|typed)$/.test(arg))) {
    throw new Error('Unrecognized argument');
  }
  const modes = args.filter(arg => arg.startsWith('--mode='));
  if (modes.length > 1) throw new Error('Specify at most one mode');
  const selectedModes = modes.length ? [modes[0].slice(7)] : ['voice', 'typed'];
  const budgets = args.filter(arg => arg.startsWith('--budget-minutes='));
  if (budgets.length > 1) throw new Error('Specify at most one run budget');
  const budgetMinutes = budgets.length ? Number(budgets[0].slice(17)) : null;
  if (budgetMinutes !== null && (!Number.isInteger(budgetMinutes) || budgetMinutes < 1 || budgetMinutes > 240)) {
    throw new Error('Run budget must be between 1 and 240 minutes');
  }
  const variant = args.find(arg => arg.startsWith('--variant='))?.slice(10);
  if (variant && !variants('test').some(item => item.name === variant)) throw new Error('Unknown variant');
  if ((all || Number(selected.slice(7)) === 13) && !env.ATHENA_VOICE_KEEPER_PHRASE?.trim()) {
    throw new Error('A private Keeper test phrase is required for case 13');
  }
  const list = cases(env.ATHENA_VOICE_KEEPER_PHRASE || 'Keeper case not selected');
  const chosen = all ? list : list.filter(item => item.id === Number(selected.slice(7)));
  if (!chosen.length) throw new Error('Unknown case');
  return { origin: origin.origin, chosen, variant, budgetMinutes, browserExecutable, modes: selectedModes };
}

async function login(api, env) {
  const csrf = await api.get('/api/csrf', { maxRedirects: 0 });
  if (!csrf.ok()) throw new Error('CSRF setup failed');
  const { token } = await csrf.json();
  if (typeof token !== 'string' || !token) throw new Error('CSRF response was invalid');
  const payload = { username: env.ATHENA_VOICE_TEST_USER, password: env.ATHENA_VOICE_TEST_PASSWORD };
  if (env.ATHENA_VOICE_TEST_CODE) payload.code = env.ATHENA_VOICE_TEST_CODE;
  const response = await api.post('/api/login', {
    maxRedirects: 0, headers: { 'X-CSRF-Token': token }, data: payload,
  });
  if (!response.ok()) throw new Error(`Test login failed (HTTP ${response.status()})`);
  const check = await api.get('/api/auth/check', { maxRedirects: 0 });
  const state = check.ok() ? await check.json() : null;
  if (!state?.authenticated || state.mustChangeCredentials) throw new Error('Test session was not authenticated and ready');
}

async function logout(api) {
  const response = await api.post('/api/logout', { maxRedirects: 0 });
  if (!response.ok() || (await response.json()).success !== true) throw new Error('Test logout was not confirmed');
  const check = await api.get('/api/auth/check', { maxRedirects: 0 });
  if (!check.ok() || (await check.json()).authenticated !== false) throw new Error('Test session remains authenticated');
}

async function synthesize(api, text) {
  const response = await api.post('/api/ai/tts', {
    maxRedirects: 0, timeout: 120000,
    data: { input: text, voice: 'frost', language: 'en', providerPin: 'xtts' },
  });
  if (!response.ok() || response.headers()['x-tts-provider'] !== 'xtts') {
    throw new Error(`Pinned XTTS synthesis failed (HTTP ${response.status()})`);
  }
  return adjustWav(await response.body());
}

async function readTaskEvidence(api, origin, reference) {
  const validity = taskEvidence(reference, []);
  if (validity.status === 'invalid_evidence') return validity;
  let response;
  try {
    response = await api.get(`${origin}/api/frost/tasks/${reference.taskId}/events`, { maxRedirects: 0, timeout: 10000 });
  } catch {
    return { status: 'request_error', route: null, foregroundCap: null, firstTextDeltaFromDispatchMs: null };
  }
  if (!response.ok()) return {
    status: 'request_failed', httpStatus: response.status(), route: null,
    foregroundCap: null, firstTextDeltaFromDispatchMs: null,
  };
  let payload;
  try {
    payload = await response.json();
  } catch {
    return { status: 'invalid_response', route: null, foregroundCap: null, firstTextDeltaFromDispatchMs: null };
  }
  return taskEvidence(reference, payload?.events);
}

async function drainBodies(pending, timeoutMs = 10000) {
  const deadline = Date.now() + timeoutMs;
  while (pending.size) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) return false;
    let timer;
    const settled = await Promise.race([
      Promise.all([...pending]).then(() => true),
      new Promise(resolve => { timer = setTimeout(() => resolve(false), remaining); }),
    ]);
    clearTimeout(timer);
    if (!settled) return false;
  }
  return true;
}

async function observe(browser, origin, storageState, mode, phrase, progress = () => {}, checkInterrupt = () => {}) {
  const context = await browser.newContext({ storageState });
  const frames = [];
  const pending = new Set();
  const evidenceRequests = new Map();
  const taskCandidates = [];
  const taskSnapshots = [];
  const ttsRequests = [];
  const ttsStatuses = new WeakMap();
  let bodyReadFailures = 0;
  let evidenceRequestFailures = 0;
  let evidenceIncomplete = false;
  let observationError = null;
  let contextCloseError = null;
  let observation = null;
  let state = { timings: [], audio: [], paths: [] };
  let voiceStartObserved = false;
  let active = false;
  const step = name => { progress(name); checkInterrupt(); };
  function readBody(response, consume) {
    const body = Promise.resolve().then(() => response.json()).then(consume)
      .catch(() => { bodyReadFailures++; });
    pending.add(body);
    body.then(() => pending.delete(body));
  }
  function finishEvidenceRequest(request, failed) {
    const resolve = evidenceRequests.get(request);
    if (!resolve) return;
    evidenceRequests.delete(request);
    if (failed) evidenceRequestFailures++;
    resolve();
  }
  try {
    step('context-permissions');
    if (mode === 'voice') await context.grantPermissions([], { origin });
    step('new-page');
    const page = await context.newPage();
    let startupPermissionDenied = false;
    page.on('console', message => {
      const text = message.text();
      if (text.startsWith('[Frost] Not arming at load') && text.includes('permission "denied"')) {
        startupPermissionDenied = true;
      }
    });
    await page.addInitScript(({ voice }) => {
      localStorage.setItem('frost:muted', voice ? 'false' : 'true');
      window.__acceptance = { timings: [], audio: [], paths: [] };
      window.addEventListener('frost:voice-timing', event => window.__acceptance.timings.push(event.detail));
      window.addEventListener('frost:audio-event', event => window.__acceptance.audio.push(event.detail));
      window.addEventListener('frost:request-path', event => window.__acceptance.paths.push({
        route: event.detail.route, status: event.detail.status,
        surface: event.detail.surface, request: event.detail.request,
        taskId: event.detail.taskId, totalMs: event.detail.totalMs,
      }));
    }, { voice: mode === 'voice' });
    if (mode === 'voice') await page.addInitScript(retainFakeCapture);
    page.on('websocket', socket => {
      if (new URL(socket.url()).pathname !== '/api/ai/openclaw/realtime') return;
      socket.on('framereceived', frame => {
        if (!active) return;
        try {
          const event = JSON.parse(String(frame.payload));
          if (['conversation.item.input_audio_transcription.completed', 'response.done', 'error'].includes(event.type)) {
            frames.push({ type: event.type, transcript: event.transcript });
          }
        } catch { /* Binary and non-JSON frames are not telemetry. */ }
      });
    });
    page.on('request', request => {
      if (!active) return;
      const url = new URL(request.url());
      const taskRead = request.method() === 'GET'
        && /^\/api\/frost\/tasks\/[0-9a-f-]{36}$/i.test(url.pathname);
      if (url.origin !== origin || (!taskRead && (request.method() !== 'POST'
        || !['/api/frost/tasks', '/api/ai/transcribe'].includes(url.pathname)))) return;
      if (url.pathname === '/api/ai/transcribe') {
        if (mode !== 'voice') return;
        try {
          if (request.postDataJSON()?.source !== 'frost') return;
        } catch { return; }
      }
      let resolve;
      const task = new Promise(done => { resolve = done; });
      evidenceRequests.set(request, resolve);
      pending.add(task);
      task.then(() => pending.delete(task));
    });
    page.on('response', response => {
      if (!active) return;
      const url = new URL(response.url());
      if (url.origin !== origin) return;
      const pathname = url.pathname;
      finishEvidenceRequest(response.request(), !response.ok());
      if (pathname === '/api/ai/tts') ttsStatuses.set(response.request(), response.status());
      if (!response.ok()) return;
      if (response.request().method() === 'GET' && /^\/api\/frost\/tasks\/[0-9a-f-]{36}$/i.test(pathname)) {
        readBody(response, data => {
          const task = data?.task;
          taskSnapshots.push({ requestedTaskId: pathname.slice('/api/frost/tasks/'.length),
            taskId: task?.id, runId: task?.repository_context?.nativeAgent?.runId,
            status: task?.status, text: task?.result_summary });
        });
        return;
      }
      if (pathname === '/api/frost/tasks' && response.request().method() === 'POST') {
        let body;
        try { body = response.request().postDataJSON(); } catch { return; }
        readBody(response, data => {
          taskCandidates.push({ objective: body?.objective, surface: body?.surface,
            turnId: body?.turnId, taskId: data?.task?.id,
            runId: data?.task?.repository_context?.nativeAgent?.runId });
        });
        return;
      }
      if (mode !== 'voice' || pathname !== '/api/ai/transcribe') return;
      let requestBody;
      try { requestBody = response.request().postDataJSON(); } catch { return; }
      if (requestBody?.source !== 'frost') return;
      readBody(response, data => {
        if (typeof data.text === 'string') frames.push({
          type: 'conversation.item.input_audio_transcription.completed', transcript: data.text,
          turnId: requestBody.turnId,
        });
      });
    });
    function captureTtsRequest(request, failed) {
      if (!active || mode !== 'voice' || request.method() !== 'POST') return;
      const url = new URL(request.url());
      if (url.origin !== origin || url.pathname !== '/api/ai/tts') return;
      let latency;
      try { latency = request.postDataJSON()?.latency; } catch { return; }
      if (!latency || latency.chunk !== 1) return;
      const timing = request.timing();
      ttsRequests.push({ turn: latency.turn, nativeRun: latency.nativeRun, chunk: latency.chunk,
        responseStart: timing.responseStart, responseEnd: timing.responseEnd,
        httpStatus: ttsStatuses.get(request), failed });
    }
    page.on('requestfinished', request => {
      finishEvidenceRequest(request, true);
      captureTtsRequest(request, false);
    });
    page.on('requestfailed', request => {
      finishEvidenceRequest(request, true);
      captureTtsRequest(request, true);
    });
    step('navigate-frost');
    await page.goto(`${origin}/frost`, { waitUntil: 'domcontentloaded', timeout: 30000 });
    step('wait-frost-input');
    await page.waitForFunction(() => window.Frost && document.querySelector('.frost-input'), null, { timeout: 30000 });
    if (mode === 'voice') {
      step('wait-microphone-unarmed');
      const permissionDeadline = Date.now() + 30000;
      while (!startupPermissionDenied && Date.now() < permissionDeadline) {
        checkInterrupt();
        await page.waitForTimeout(100);
      }
      if (!startupPermissionDenied) {
        const error = new Error('Voice startup did not confirm microphone remained unarmed');
        error.code = 'VOICE_STARTUP_UNCONFIRMED';
        throw error;
      }
      step('grant-microphone');
      await context.grantPermissions(['microphone'], { origin });
    }
    step('reset-telemetry');
    await page.evaluate(() => { window.__acceptance = { timings: [], audio: [], paths: [] }; });
    active = true;
    if (mode === 'voice') {
      step('click-microphone');
      await page.locator('.frost-mic-btn').click();
    } else {
      step('fill-input');
      await page.locator('.frost-input').fill(phrase);
      step('click-send');
      await page.locator('.frost-send-btn').click();
    }
    let terminal = null;
    const deadline = Date.now() + 35000;
    let relatedPaths = [];
    step('wait-turn-terminal');
    while (Date.now() < deadline) {
      checkInterrupt();
      progress('read-turn-telemetry');
      state = await page.evaluate(() => window.__acceptance);
      if (mode === 'voice') progress('read-microphone-pressed');
      if (mode === 'voice' && await page.locator('.frost-mic-btn').getAttribute('aria-pressed') === 'true') {
        voiceStartObserved = true;
      }
      const transcript = frames.find(frame => frame.type === 'conversation.item.input_audio_transcription.completed');
      const expected = mode === 'voice' ? transcript?.transcript : phrase;
      relatedPaths = matchingPaths(state.paths, mode, expected);
      if (transcript && frames.some(frame => frame.type === 'response.done')) {
        terminal = 'completed';
        break;
      }
      const last = relatedPaths.findLast(item => item.status === 'completed' || item.status === 'failed');
      if (last) {
        terminal = last.status;
        break;
      }
      await page.waitForTimeout(100);
    }
    step('read-response-bodies');
    evidenceIncomplete = !(await drainBodies(pending));
    step('read-telemetry');
    state = await page.evaluate(() => window.__acceptance);
    const preliminary = summarize({ ...state, paths: relatedPaths, frames });
    if (mode === 'voice' && !preliminary.transcript) terminal = null;
    const reference = matchingTask(taskCandidates, mode, mode === 'voice' ? preliminary.transcript : phrase);
    if (mode === 'voice' && terminal && reference) {
      step('wait-first-audio');
      const audioDeadline = Date.now() + 3000;
      do {
        checkInterrupt();
        state = await page.evaluate(() => window.__acceptance);
        if (scopedVoiceTelemetry(state, reference).timings.some(item => item.event === 'first_audio_played')) break;
        await page.waitForTimeout(100);
      } while (Date.now() < audioDeadline);
    }
    const scopedState = mode === 'voice' ? scopedVoiceTelemetry(state, reference) : state;
    step('read-task-evidence');
    const evidence = reference && terminal ? await readTaskEvidence(context.request, origin, reference)
      : { status: reference ? 'turn_not_terminal' : 'task_not_observed', route: null,
        foregroundCap: null, firstTextDeltaFromDispatchMs: null };
    observation = { reference, evidence, terminal, state: scopedState, transcript: preliminary.transcript };
  } catch (error) {
    observationError = error;
    error.observation = {};
    throw error;
  } finally {
    try {
      evidenceIncomplete = !(await drainBodies(pending)) || evidenceIncomplete;
      await context.close();
    } catch (error) {
      if (!observationError) {
        error.contextCloseFailed = true;
        contextCloseError = error;
      } else {
        observationError.contextCloseFailed = true;
      }
    } finally {
      active = false;
      evidenceIncomplete = !(await drainBodies(pending)) || evidenceIncomplete;
      if (observationError?.observation) {
        const partial = summarize({ frames });
        observationError.observation = { ...partial, terminal: null, finalText: null,
          transcriptEvidenceStatus: mode === 'voice' ? 'incomplete' : 'not_applicable',
          taskEvidenceStatus: 'interrupted', ...(mode === 'voice' ? { voiceStartObserved } : {}),
          bodyReadFailures, evidenceRequestFailures, evidenceIncomplete };
      }
    }
  }
  const transcript = summarize({ frames }).transcript;
  const finalReference = matchingTask(taskCandidates, mode, mode === 'voice' ? transcript : phrase);
  const transcriptFrame = frames.filter(frame => frame.type === 'conversation.item.input_audio_transcription.completed'
    && typeof frame.transcript === 'string' && frame.transcript.trim());
  const reference = observation.reference;
  const attributed = !contextCloseError && !evidenceIncomplete && bodyReadFailures === 0
    && evidenceRequestFailures === 0 && reference && finalReference
    && reference.taskId === finalReference.taskId && reference.runId === finalReference.runId
    && reference.turnId === finalReference.turnId
    && (mode !== 'voice' || (transcript === observation.transcript && transcriptFrame.length === 1
      && transcriptFrame[0].turnId === reference.turnId));
  const expected = mode === 'voice' ? transcript : phrase;
  const finalState = attributed ? observation.state : { ...state, timings: [], audio: [] };
  const result = summarize({ ...finalState, paths: attributed ? matchingPaths(state.paths, mode, expected) : [], frames });
  const taskResult = taskResultEvidence(attributed ? reference : null, taskSnapshots);
  const verifiedTerminal = taskResult.terminal === observation.terminal ? taskResult.terminal : null;
  const evidence = attributed ? observation.evidence : {
    status: contextCloseError ? 'context_close_failed' : evidenceIncomplete ? 'evidence_incomplete'
      : bodyReadFailures ? 'body_read_failed' : evidenceRequestFailures ? 'evidence_request_failed' : 'uncorrelated',
    route: null, foregroundCap: null, firstTextDeltaFromDispatchMs: null,
  };
  const finalObservation = { ...result,
    transcriptEvidenceStatus: mode !== 'voice' ? 'not_applicable'
      : contextCloseError || evidenceIncomplete || bodyReadFailures || evidenceRequestFailures
        ? 'incomplete' : result.transcriptEvidenceStatus,
    route: evidence.route, foregroundCap: evidence.foregroundCap,
    firstTextDeltaFromDispatchMs: evidence.firstTextDeltaFromDispatchMs,
    ...(mode === 'voice' ? { ttsHttp: ttsHttpEvidence(attributed ? reference : null, ttsRequests),
      correlation: attributed ? { turnId: reference.turnId, nativeRunId: reference.runId, taskId: reference.taskId } : null,
      voiceStartObserved } : {}),
    taskEvidenceStatus: evidence.status, ...(evidence.httpStatus ? { taskEvidenceHttpStatus: evidence.httpStatus } : {}),
    taskResultStatus: !attributed ? 'uncorrelated'
      : taskResult.terminal && !verifiedTerminal ? 'terminal_mismatch' : taskResult.status,
    taskResultText: verifiedTerminal ? taskResult.text : null,
    requestPathTotalMs: attributed ? requestPathTotal(matchingPaths(state.paths, mode, expected), reference, verifiedTerminal) : null,
    finalText: null, terminal: verifiedTerminal,
    bodyReadFailures, evidenceRequestFailures, evidenceIncomplete };
  if (contextCloseError) {
    contextCloseError.observation = finalObservation;
    throw contextCloseError;
  }
  return finalObservation;
}

async function main(args = process.argv.slice(2), env = process.env, runtime = {}) {
  const config = options(args, env);
  const io = runtime.fs || fs;
  const http = runtime.request || request;
  const browserType = runtime.chromium || chromium;
  const observeTurn = runtime.observe || observe;
  const checkInterrupt = runtime.checkInterrupt || (() => {});
  const root = path.resolve('.tmp');
  await io.mkdir(root, { recursive: true, mode: 0o700 });
  const directory = await io.mkdtemp(path.join(root, 'voice-acceptance-'));
  const api = await http.newContext({ baseURL: config.origin, timeout: 30000 });
  const rows = [];
  let loginAttempted = false;
  let stage = 'login';
  let outcome = 'failed';
  let failure = null;
  let logoutStatus = 'not_attempted';
  const cleanupFailures = [];
  let thrown = null;
  const ensureBudget = createBudget(config.budgetMinutes);
  function checkBudget() {
    checkInterrupt();
    try {
      ensureBudget();
    } catch (error) {
      outcome = 'budget_exceeded';
      throw error;
    }
  }
  try {
    checkInterrupt();
    loginAttempted = true;
    await login(api, env);
    const storageState = await api.storageState();
    for (const item of config.chosen) {
      const selectedVariants = variants(item.phrase).filter(v => !config.variant || v.name === config.variant);
      let clean;
      for (const variant of selectedVariants) {
        checkBudget();
        stage = `case ${item.id} ${variant.name} synthesis`;
        if (!clean || !['quiet', 'silence'].includes(variant.name)) {
          const bytes = await synthesize(api, variant.text);
          if (variant.name === 'clean' || ['quiet', 'silence'].includes(variant.name)) clean = bytes;
          if (!['quiet', 'silence'].includes(variant.name)) variant.bytes = bytes;
        }
        const bytes = adjustWav(variant.bytes || adjustWav(clean, variant), {
          trailingSilenceMs: SILENCE_AFTER_SPEECH_MAX_MS + 1000,
        });
        const clip = path.join(directory, `${item.id}-${variant.name}.wav`);
        await io.writeFile(clip, bytes, { mode: 0o600, flag: 'wx' });
        checkBudget();
        stage = `case ${item.id} ${variant.name} browser`;
        const browser = await browserType.launch(browserLaunchOptions(clip, config.browserExecutable));
        let browserFailure = null;
        try {
          for (const mode of config.modes) {
            checkBudget();
            stage = `case ${item.id} ${variant.name} ${mode}`;
            let browserStep = 'start';
            try {
              const observation = await observeTurn(browser, config.origin, storageState, mode, variant.text,
                value => { browserStep = value; }, checkInterrupt);
              rows.push({ caseId: item.id, variant: variant.name, phrase: variant.text, mode, ...observation });
            } catch (error) {
              if (error.contextCloseFailed) cleanupFailures.push('context_close');
              rows.push({ caseId: item.id, variant: variant.name, phrase: variant.text, mode,
                ...summarize({}), terminal: null, finalText: null, ...error.observation,
                browserStep, failure: { kind: error?.name === 'TimeoutError' ? 'TimeoutError' : 'Error',
                  ...(error?.code === 'INTERRUPTED' ? { code: 'INTERRUPTED' } : {}) } });
              throw error;
            }
          }
        } catch (error) {
          browserFailure = error;
          throw error;
        } finally {
          try { await browser.close(); } catch (error) {
            cleanupFailures.push('browser_close');
            if (!browserFailure) throw error;
          }
        }
      }
    }
    if (args.includes('--all')) rows.push({ caseId: 17, mode: 'forced-voice-failure', terminal: null, pass: null,
      reason: 'No non-invasive forced-failure control is available in this harness' });
    checkInterrupt();
    outcome = 'completed_unverified';
  } catch (error) {
    thrown = error;
    if (error?.code === 'INTERRUPTED') outcome = 'interrupted';
    failure = {
      kind: error?.name === 'TimeoutError' ? 'TimeoutError' : 'Error',
      ...(['VOICE_STARTUP_UNCONFIRMED', 'INTERRUPTED'].includes(error?.code) ? { code: error.code } : {}),
    };
  } finally {
    try {
      if (loginAttempted) {
        logoutStatus = 'unconfirmed';
        await logout(api);
        logoutStatus = 'confirmed';
      }
    } catch (error) {
      outcome = 'logout_unconfirmed';
      cleanupFailures.push('logout');
      thrown ||= error;
    }
    try { await api.dispose(); } catch (error) {
      cleanupFailures.push('api_dispose');
      thrown ||= error;
      if (outcome === 'completed_unverified') outcome = 'cleanup_failed';
    }
    await io.writeFile(path.join(directory, 'report.json'),
      JSON.stringify({ stage, outcome, failure, logoutStatus, cleanupFailures, rows }, null, 2), { mode: 0o600 });
  }
  if (thrown) {
    thrown.reportDirectory = directory;
    throw thrown;
  }
  return { directory, rows };
}

if (require.main === module) {
  const interrupts = installInterruptHandlers();
  main(process.argv.slice(2), process.env, { checkInterrupt: interrupts.check }).then(({ directory }) => {
    console.log(`Evidence saved locally in ${directory}; unverified fields are null.`);
    process.exitCode = 1;
  }, error => {
    console.error('Voice acceptance did not complete; inspect the private local report and service status.');
    if (error.reportDirectory) console.error(`Evidence saved locally in ${error.reportDirectory}.`);
    process.exitCode = 1;
  }).finally(() => {
    interrupts.dispose();
  });
}

module.exports = { createBudget, installInterruptHandlers, browserLaunchOptions, retainFakeCapture, options, login, logout, synthesize, readTaskEvidence, drainBodies, observe, main };
