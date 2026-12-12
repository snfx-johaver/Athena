'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

async function main() {
  const source = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'frost', 'echoMonitor.js'), 'utf8');
  const frost = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'frost', 'Frost.js'), 'utf8');
  const voice = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'frost', 'VoiceController.js'), 'utf8');
  const contracts = require('../integrations/openclaw/snfx-board-publisher/agent-execution-contracts.json');
  const personas = require('../integrations/openclaw/frost-core/personas.cjs');
  assert.match(frost, /createEchoMonitor\(\)/);
  assert.match(frost, /frost:voice-timing/);
  assert.match(voice, /window\.dispatchEvent\(\s*new CustomEvent\('frost:voice-timing'/);
  assert.equal(contracts.agents.echo.runtimes.length, 0);
  assert.deepEqual(Object.keys(contracts.agents.echo.operations), []);
  assert.equal(contracts.agents.frost.handoffs.some(item => item.to === 'echo'), false);
  assert.equal(contracts.agents.nexus.handoffs.some(item => item.to === 'echo'), false);
  assert.deepEqual(contracts.agents.echo.handoffs.map(item => item.to), ['grid']);
  assert.match(personas.PERSONAS.find(item => item.id === 'echo').method, /Never speak, answer, gate, or delay/);
  assert.throws(() => personas.personaContext(['echo']), /passive monitor/);
  const requests = [], deferred = [], observations = [], warnings = [];
  const fetchImpl = async (...args) => {
    requests.push(args);
    return { ok: true, json: async () => ({ token: 'fixture', task: { id: '12345678-1234-4234-8234-123456789abc' } }) };
  };
  const context = vm.createContext({ fetch: fetchImpl, setTimeout: fn => deferred.push(fn),
    window: { snfxRefreshCsrfToken: async () => 'fixture' } });
  vm.runInContext(source.replace('export function createEchoMonitor', 'function createEchoMonitor'), context);
  const monitor = context.createEchoMonitor({
    fetchImpl, defer: fn => deferred.push(fn),
    logger: { log: (label, record) => observations.push({ label, record }),
      warn: (label, record) => warnings.push({ label, record }) },
  });
  for (const [index, audioMs] of [700, 700, 400, 700, 400].entries()) {
    const turn = 'turn-' + index;
    assert.equal(monitor.observe({
      turn, clock: 'browser', event: 'first_answer_text', elapsedMs: 100, transcript: 'private transcript',
    }), true);
    assert.equal(monitor.observe({ turn, clock: 'browser', event: 'first_audio_played', elapsedMs: audioMs }), true);
  }
  assert.equal(monitor.observe({
    turn: 'service', clock: 'browser', event: 'voice_service_unavailable', elapsedMs: 900, status: 503,
  }), true);
  assert.equal(monitor.observe({
    turn: 'playback', clock: 'browser', event: 'tts_playback_incomplete', elapsedMs: 1400, failedChunks: 2,
  }), true);
  deferred.splice(0).forEach(fn => fn());
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(requests.length, 0, 'all three anomalies must stay telemetry-only without a qualified GRID fix queue');
  assert.equal(observations.length, 12, 'read-only browser timing telemetry remains available');
  assert.deepEqual(warnings.map(item => item.record.issue),
    ['voice-latency', 'voice-service-failure', 'playback-failure']);
  assert(warnings.every(item => /parked.*GRID-only fix-queue binding is unavailable/.test(item.label)),
    'unavailable remediation is explicit, never a successful task receipt');
  assert.doesNotMatch(JSON.stringify([...warnings, ...observations]), /private transcript/);
  assert.equal(monitor.observe({
    turn: 'wrong-clock', clock: 'server', event: 'first_audio_played', elapsedMs: 900,
  }), false);
  assert.equal(monitor.observe({
    turn: 'private turn label', clock: 'browser', event: 'first_answer_text', elapsedMs: 100,
  }), false);
  assert.equal(monitor.observe({
    turn: 'turn-0', clock: 'browser', event: 'private transcript', elapsedMs: 100,
  }), false);
  monitor.observe({ turn: 'repeat', clock: 'browser', event: 'voice_service_unavailable', elapsedMs: 10, status: 503 });
  assert.equal(warnings.length, 3, 'park notices are bounded per issue category');
  console.log('ECHO: read-only telemetry retained; three anomaly paths explicitly park without dispatch');
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
