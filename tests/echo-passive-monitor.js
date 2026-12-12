'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const sourcePath = path.join(__dirname, '..', 'public', 'js', 'frost', 'echoMonitor.js');
const source = fs.readFileSync(sourcePath, 'utf8');
const frost = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'frost', 'Frost.js'), 'utf8');
const voice = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'frost', 'VoiceController.js'), 'utf8');
const personas = require('../integrations/openclaw/frost-core/personas.cjs');
const contracts = require('../integrations/openclaw/snfx-board-publisher/agent-execution-contracts.json');
const { operationFor } = require('../lib/agentExecutionContracts');

const context = { globalThis: null, moduleValue: null };
context.globalThis = context;
vm.createContext(context);
vm.runInContext(source.replace('export function createEchoMonitor', 'function createEchoMonitor')
  + '\nmoduleValue = createEchoMonitor;', context);
const createEchoMonitor = context.moduleValue;

function harness(fetchImpl, defer, logger = { log() {}, warn() {} }) {
  const monitor = createEchoMonitor({
    fetchImpl, defer, logger,
  });
  return monitor;
}

async function drain() {
  await new Promise(resolve => setImmediate(resolve));
}

async function main() {
  console.log('ECHO passive voice monitor');
  assert.match(frost, /createEchoMonitor\(\)/);
  assert.match(frost, /frost:voice-timing/);
  assert.match(voice, /window\.dispatchEvent\(\s*new CustomEvent\('frost:voice-timing'/);
  assert.match(voice, /setTimeout\(\(\) => \{/);
  assert.equal(contracts.agents.echo.runtimes.length, 0);
  assert.deepEqual(Object.keys(contracts.agents.echo.operations), []);
  assert.equal(contracts.agents.frost.handoffs.some(item => item.to === 'echo'), false);
  assert.equal(contracts.agents.nexus.handoffs.some(item => item.to === 'echo'), false);
  assert.deepEqual(contracts.agents.echo.handoffs.map(item => item.to), ['grid']);
  assert.equal(operationFor('grid', 'openclaw', 'infrastructure.inspect').policy.approval, 'observe');
  assert.equal(operationFor('forge', 'openclaw', 'implementation.plan').policy.approval, 'observe');
  assert.match(personas.PERSONAS.find(item => item.id === 'echo').method, /Never speak, answer, gate, or delay/);
  assert.throws(() => personas.personaContext(['echo']), /passive monitor/);

  const deferred = [];
  const requests = [];
  const observations = [];
  context.window = { snfxRefreshCsrfToken: async () => 'csrf-test' };
  const monitor = harness(async (url, options) => {
    requests.push({ url, options });
    return { ok: true, json: async () => ({ task: { id: '12345678-1234-4234-8234-123456789abc' } }) };
  }, callback => deferred.push(callback), { log: (label, record) => observations.push({ label, record }), warn() {} });
  for (const [index, audioMs] of [700, 700, 400, 700, 400].entries()) {
    const turn = `turn-${index}`;
    assert.equal(monitor.observe({
      turn, clock: 'browser', event: 'first_answer_text', elapsedMs: 100, transcript: 'secret transcript',
    }), true);
    assert.equal(monitor.observe({ turn, clock: 'browser', event: 'first_audio_played', elapsedMs: audioMs }), true);
  }
  assert.equal(monitor.observe({
    turn: 'turn-secret transcript', clock: 'browser', event: 'first_answer_text', elapsedMs: 100,
  }), false, 'untrusted turn labels are rejected');
  assert.equal(monitor.observe({
    turn: 'turn-0', clock: 'browser', event: 'secret transcript', elapsedMs: 100,
  }), false, 'unrecognized event names are rejected');
  assert.equal(observations.length, 10, 'safe timing events are recorded without transcript content');
  assert.doesNotMatch(JSON.stringify(observations), /secret transcript/i);
  assert.equal(requests.length, 0, 'the monitor defers task admission outside the voice callback');
  deferred.splice(0).forEach(callback => callback());
  await drain();
  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, '/api/frost/tasks');
  const latencyTask = JSON.parse(requests[0].options.body);
  assert.equal(latencyTask.agentId, 'grid');
  assert.deepEqual(latencyTask.execution, { operation: 'infrastructure.inspect', approvalMode: 'observe' });
  assert.match(latencyTask.objective, /600, 600, 300, 600, 300 ms/);
  assert.doesNotMatch(JSON.stringify(latencyTask), /transcript|answer text:|private response/i);
  assert.equal(monitor.observe({ turn: 'turn-5', clock: 'browser', event: 'first_answer_text', elapsedMs: 100 }), true);
  assert.equal(monitor.observe({ turn: 'turn-5', clock: 'browser', event: 'first_audio_played', elapsedMs: 700 }), true);
  assert.equal(deferred.length, 0, 'a page queues at most one task per issue category');

  const controlDeferred = [];
  const controlMonitor = harness(async () => {
    assert.fail('two slow turns in five must not queue a fix task');
  }, callback => controlDeferred.push(callback));
  for (const [index, audioMs] of [700, 400, 400, 700, 400].entries()) {
    const turn = `control-${index}`;
    controlMonitor.observe({
      turn, clock: 'browser', event: 'first_answer_text', elapsedMs: 100, transcript: 'secret transcript',
    });
    controlMonitor.observe({ turn, clock: 'browser', event: 'first_audio_played', elapsedMs: audioMs });
  }
  assert.equal(controlDeferred.length, 0, 'isolated latency spikes do not trigger tasks');

  const gridDeferred = [];
  const gridRequests = [];
  const gridMonitor = harness(async (url, options) => {
    gridRequests.push({ url, options });
    return { ok: true, json: async () => ({ task: { id: '22345678-1234-4234-8234-123456789abc' } }) };
  }, callback => gridDeferred.push(callback));
  assert.equal(gridMonitor.observe({
    turn: 'turn-b', clock: 'browser', event: 'voice_service_unavailable', elapsedMs: 900, status: 503,
  }), true);
  gridDeferred.splice(0).forEach(callback => callback());
  await drain();
  const gridTask = JSON.parse(gridRequests[0].options.body);
  assert.equal(gridTask.agentId, 'grid');
  assert.deepEqual(gridTask.execution, { operation: 'infrastructure.inspect', approvalMode: 'observe' });
  assert.equal(gridMonitor.observe({
    turn: 'turn-c', clock: 'server', event: 'first_audio_played', elapsedMs: 900,
  }), false, 'cross-clock data is not compared');

  const incompleteDeferred = [];
  const incompleteRequests = [];
  const incompleteMonitor = harness(async (url, options) => {
    incompleteRequests.push({ url, options });
    return { ok: true, json: async () => ({ task: { id: '32345678-1234-4234-8234-123456789abc' } }) };
  }, callback => incompleteDeferred.push(callback));
  incompleteMonitor.observe({
    turn: 'turn-d', clock: 'browser', event: 'tts_playback_incomplete', elapsedMs: 1400, failedChunks: 2,
  });
  incompleteDeferred.splice(0).forEach(callback => callback());
  await drain();
  const incompleteTask = JSON.parse(incompleteRequests[0].options.body);
  assert.equal(incompleteTask.agentId, 'grid');
  assert.deepEqual(incompleteTask.execution, { operation: 'infrastructure.inspect', approvalMode: 'observe' });

  const neverResolves = harness(() => new Promise(() => {}), callback => callback());
  assert.equal(neverResolves.observe({
    turn: 'turn-e', clock: 'browser', event: 'voice_service_unavailable', elapsedMs: 10, status: 503,
  }), true, 'monitoring returns without waiting for task transport');
  console.log('  ok  measured voice anomalies are recorded and queued asynchronously without conversational ECHO access');
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
