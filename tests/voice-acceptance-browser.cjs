'use strict';

// Isolated real-browser Talk capture; all APIs are synthetic and local.
const assert = require('node:assert/strict');
const { execFile } = require('node:child_process');
const fs = require('node:fs/promises');
const http = require('node:http');
const path = require('node:path');
const { promisify } = require('node:util');
const { chromium } = require('playwright-core');
const { serve } = require('./control-widgets-browser.cjs');
const { observe, browserLaunchOptions } = require('../scripts/voice-acceptance/run.cjs');
const { adjustWav } = require('../scripts/voice-acceptance/corpus.cjs');
const { extractPcm16Wav } = require('../lib/openclawRealtime');

const conversationId = '415f3dde-30b2-4e36-bbd6-edc9aec35c94';
const taskId = '22222222-2222-4222-8222-222222222222';
const runId = '33333333-3333-4333-8333-333333333333';
const offlineStt = process.argv.includes('--windows-offline-stt');
const expectedTranscript = offlineStt ? 'Hello how are you today' : 'Hello';
const execFileAsync = promisify(execFile);

async function windowsSpeech(script, file) {
  const command = Buffer.from(script, 'utf16le').toString('base64');
  const { stdout } = await execFileAsync('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', command], {
    env: { ...process.env, ATHENA_FIXTURE_WAV: file }, timeout: 30000,
  });
  return stdout.trim();
}

function fakeClip() {
  const rate = 16000, samples = rate * 9;
  const output = Buffer.alloc(44 + samples * 2);
  output.write('RIFF', 0); output.writeUInt32LE(output.length - 8, 4);
  output.write('WAVEfmt ', 8); output.writeUInt32LE(16, 16);
  output.writeUInt16LE(1, 20); output.writeUInt16LE(1, 22);
  output.writeUInt32LE(rate, 24); output.writeUInt32LE(rate * 2, 28);
  output.writeUInt16LE(2, 32); output.writeUInt16LE(16, 34);
  output.write('data', 36); output.writeUInt32LE(samples * 2, 40);
  for (let i = rate; i < rate * 3; i++) {
    output.writeInt16LE(Math.round(10000 * Math.sin(2 * Math.PI * 440 * i / rate)), 44 + i * 2);
  }
  return output;
}

async function main() {
  await fs.mkdir('.tmp', { recursive: true });
  const dir = await fs.mkdtemp(path.join(await fs.realpath('.tmp'), 'voice-browser-'));
  const clip = path.join(dir, 'capture.wav');
  try {
    if (offlineStt) {
      if (process.platform !== 'win32') throw new Error('Offline speech fixture requires Windows System.Speech');
      await windowsSpeech(`$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Speech
$s = [System.Speech.Synthesis.SpeechSynthesizer]::new()
try { $s.SetOutputToWaveFile($env:ATHENA_FIXTURE_WAV); $s.Speak('Hello how are you today') } finally { $s.Dispose() }`, clip);
      await fs.writeFile(clip, adjustWav(await fs.readFile(clip), { silenceMs: 1000, trailingSilenceMs: 6000 }));
    } else {
      await fs.writeFile(clip, fakeClip());
    }
  } catch (error) {
    await fs.rm(dir, { recursive: true, force: true });
    throw error;
  }
  let transcript = offlineStt ? null : expectedTranscript;
  let conversation = null, task = null, audioTurnId = null, capturedAudio = false, telemetryFailures = 0;
  const fixtureErrors = [];
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const json = (body, status = 200) => {
      res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify(body));
    };
    const body = async () => {
      let raw = '';
      for await (const chunk of req) raw += chunk;
      return JSON.parse(raw);
    };
    try {
      if (url.pathname === '/api/ai/config') return json({ enabled: true, cloudProvider: 'openclaw',
        chatProvider: 'openclaw', nativeAgentModeEnabled: true, configuredProviders: ['openclaw'], openclawExclusive: true });
      if (url.pathname === '/api/ai/models') return json({ data: [] });
      if (url.pathname.startsWith('/audio/frost-ack-')) return json({ error: 'Fixture acknowledgement unavailable' }, 503);
      if (url.pathname === '/api/frost/voice/events') {
        telemetryFailures++;
        return json({ error: 'Fixture telemetry unavailable' }, 503);
      }
      if (url.pathname === '/api/frost/runtimes') return json({ runtimes: [{
        id: 'openclaw', runtimeType: 'agent-runtime', configured: true, enabled: true, canStartTasks: true,
      }] });
      if (url.pathname === '/api/frost/native-conversations') {
        if (req.method === 'POST') {
          const input = await body();
          conversation = { id: conversationId, native: true, mode: 'agent', provider: 'openclaw',
            experience: input.experience, agentId: input.agentId, title: 'Fixture', messages: [] };
          return json({ conversation });
        }
        return json({ conversations: conversation ? [conversation] : [], agents: [{ id: 'main', name: 'Frost' }],
          frostAgentId: 'main', hasMore: false });
      }
      if (url.pathname === '/api/frost/native-conversations/' + conversationId) return json({ conversation });
      if (url.pathname === '/api/ai/transcribe' && req.method === 'POST') {
        const input = await body();
        assert.equal(input.source, 'frost');
        const { pcm } = extractPcm16Wav(Buffer.from(input.audio, 'base64'));
        let audibleSamples = 0;
        for (let i = 0; i < pcm.length; i += 2) if (Math.abs(pcm.readInt16LE(i)) > 100) audibleSamples++;
        capturedAudio = audibleSamples > 1000;
        assert(capturedAudio, 'STT fixture must receive real, non-silent recorded PCM');
        audioTurnId = input.turnId;
        if (offlineStt) {
          const recorded = path.join(dir, 'recorded.wav');
          await fs.writeFile(recorded, Buffer.from(input.audio, 'base64'));
          transcript = await windowsSpeech(`$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Speech
$r = [System.Speech.Recognition.SpeechRecognitionEngine]::new([cultureinfo]'en-US')
try {
  $r.LoadGrammar([System.Speech.Recognition.DictationGrammar]::new())
  $r.SetInputToWaveFile($env:ATHENA_FIXTURE_WAV)
  $result = $r.Recognize()
  if ($null -eq $result) { throw 'No speech recognized' }
  [Console]::Write($result.Text)
} finally { $r.Dispose() }`, recorded);
          assert.equal(transcript.toLowerCase(), expectedTranscript.toLowerCase(), 'recorded speech must be recognized');
        }
        return json({ text: transcript, language: 'en' });
      }
      if (url.pathname === '/api/frost/tasks' && req.method === 'POST') {
        const input = await body();
        assert.equal(input.objective, transcript);
        assert.equal(input.turnId, audioTurnId);
        task = { id: taskId, status: 'completed', correlation_id: input.turnId, result_summary: 'Hello back.',
          runtime_id: 'openclaw', agent_id: 'frost',
          repository_context: { nativeAgent: { origin: 'openclaw-native-v1', binding: 'native-chat-turn-v1',
            conversationId, runId } } };
        return json({ task: { ...task, status: 'running' } });
      }
      if (url.pathname === `/api/frost/tasks/${taskId}/events/stream`) {
        res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' });
        return res.end('event: task.completed\ndata: {}\n\n');
      }
      if (url.pathname === `/api/frost/tasks/${taskId}/events`) return json({ events: [{
        task_id: taskId, event_type: 'task.template_answer',
        metadata: { reservedRunId: runId, answerSource: 'greeting-template-v1' },
      }] });
      if (url.pathname === `/api/frost/tasks/${taskId}`) return json({ task });
      return await serve(req, res);
    } catch (error) {
      fixtureErrors.push(error);
      if (!res.headersSent) res.writeHead(500);
      res.end();
    }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const browserPath = process.env.FROST_EXPERIENCE_BROWSER || (process.platform === 'win32'
    ? 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe' : undefined);
  const origin = `http://127.0.0.1:${server.address().port}`;
  let browser;
  try {
    browser = await chromium.launch({ ...browserLaunchOptions(clip, browserPath), headless: true });
    const newContext = browser.newContext.bind(browser);
    const warnings = [];
    let visibleMessages = [];
    const observedBrowser = { newContext: async (...args) => {
      const context = await newContext(...args);
      const close = context.close.bind(context);
      context.close = async () => {
        visibleMessages = await context.pages()[0].locator('.frost-msg').allTextContents();
        return close();
      };
      await context.route('**/*', route => {
        const url = new URL(route.request().url());
        return url.origin === origin ? route.continue() : route.abort();
      });
      context.on('page', page => {
        page.on('console', message => {
          if (message.type() === 'warning') warnings.push(message.text());
        });
      });
      return context;
    } };
    const result = await observe(observedBrowser, origin, {}, 'voice', expectedTranscript);
    assert.deepEqual(fixtureErrors, []);
    assert(capturedAudio);
    assert(telemetryFailures > 0);
    assert(warnings.some(text => text.includes('Frost XTTS acknowledgement audio is unavailable.')));
    assert(warnings.some(text => text.includes('Voice measurement could not be saved.')));
    assert(visibleMessages.includes(transcript), 'the user transcript is visible in the conversation');
    assert(visibleMessages.includes('Frost XTTS acknowledgement audio is unavailable.'));
    assert(visibleMessages.includes('Voice measurement could not be saved. This turn cannot pass audio acceptance.'));
    assert.equal(result.transcript, transcript);
    assert.equal(result.transcriptEvidenceStatus, 'unique');
    assert.deepEqual(result.correlation, { turnId: audioTurnId, nativeRunId: runId, taskId });
    assert.equal(result.terminal, 'completed');
    assert.equal(result.taskResultText, 'Hello back.');
    console.log(`${offlineStt ? 'Windows offline recognition' : 'Synthetic transcript'}: "${transcript}" attributed to turn ${audioTurnId}, task ${taskId}, run ${runId}.`);
  } finally {
    if (browser) await browser.close();
    await new Promise(resolve => server.close(resolve));
    await fs.rm(dir, { recursive: true, force: true });
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
