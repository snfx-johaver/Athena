'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { plainVoiceDialogue } = require('../lib/voiceDialogue');
const { registerVoiceProfile } = require('../integrations/openclaw/snfx-board-publisher/voice-profile.cjs');

async function main() {
  const hooks = {};
  registerVoiceProfile({ on(name, handler) { hooks[name] = handler; }, logger: { info() {} },
    runtime: { config: { current: () => ({}) } } });
  const voicePrompt = hooks.before_prompt_build({}, { agentId: 'frost-voice' });
  assert.deepEqual(voicePrompt.toolsAllow, []);
  assert.match(voicePrompt.systemPrompt, /no tools, delegation or factual-answer authority/);
  assert.equal(hooks.before_prompt_build({}, { agentId: 'hearth' }), undefined);
  const { registerIngressReplies } = await import(pathToFileURL(path.join(__dirname, '..', 'integrations',
    'openclaw', 'snfx-board-publisher', 'ingress-replies.mjs')));
  const config = { agents: { defaults: { userTimezone: 'UTC' } }, plugins: { entries: {
    'snfx-board-publisher': { enabled: true, hooks: { allowConversationAccess: true },
      config: { ingressReplies: true } },
  } } };
  let ingress;
  let forecastReads = 0;
  registerIngressReplies({ config, pluginConfig: { ingressReplies: true }, runtime: { config: { current: () => config } },
    logger: { error() {} }, on(_name, fn) { ingress = fn; } }, {
    now: () => new Date('2026-12-17T10:00:00Z'),
    loadForecast: async () => {
      forecastReads++;
      return { location: 'Home', timezone: 'UTC',
        days: [{ date: '2026-12-18', minC: 2, maxC: 8, condition: 'Rain', precipitationPercent: 75 }] };
    },
  });
  const ingressContext = { agentId: 'frost-mind', trigger: 'user', runId: 'r', sessionId: 's', sessionKey: 'k' };
  assert.equal((await ingress({ cleanedBody: 'Hey, Frost, um, WHAT TIME IS IT, please?' }, ingressContext)).reply.text,
    'It is 10:00.');
  assert.equal((await ingress({ cleanedBody: 'Frost, what’s the time, please?' }, ingressContext)).reply.text,
    'It is 10:00.');
  assert.match((await ingress({ cleanedBody: 'forecast for tomorrow' }, ingressContext)).reply.text, /2 to 8 °C.*75%/);
  assert.equal(forecastReads, 1);
  for (const text of ['Frost, what time is it and turn on the light?', 'Frost, what time is it and the weather?',
    'Frost, do not tell me the time']) {
    assert.equal(await ingress({ cleanedBody: text }, ingressContext), undefined);
  }
  assert.equal(forecastReads, 1);
  assert.equal(await ingress({ cleanedBody: 'Frost, what time is it?' },
    { ...ingressContext, agentId: 'frost-voice' }), undefined);
  console.log('G1: frost-voice is tool-free and routes no tool requests');

  const dialogue = Array.from({ length: 10 }, (_, index) =>
    ({ role: index % 2 ? 'assistant' : 'user', content: `dialogue-${index}` }));
  const unsafe = [
    { role: 'system', content: 'old system instructions' },
    { role: 'tool', content: 'old tool evidence' },
    { role: 'toolResult', content: 'old tool evidence' },
    { role: 'assistant', content: [{ type: 'text', text: 'structured native evidence' }] },
    { role: 'assistant', content: 'old tool summary', tool_calls: [{ name: 'calendar' }] },
    { role: 'assistant', content: 'native result', __openclaw: { runId: 'old' } },
    { role: 'assistant', content: '  ' },
  ];
  assert.deepEqual(plainVoiceDialogue([...dialogue, ...unsafe]), dialogue.slice(-6));
  assert.deepEqual(plainVoiceDialogue(undefined), []);
  assert.deepEqual(plainVoiceDialogue({ content: 'not an array' }), []);
  assert.deepEqual(plainVoiceDialogue([{ role: 'user', content: 'one turn' }]),
    [{ role: 'user', content: 'one turn' }]);
  assert.equal(plainVoiceDialogue([{ role: 'user', content: 'a'.repeat(10001) }])[0].content.length, 10000);
  console.log('G1: six plain dialogue messages only; structured/tool-bearing history excluded');

  const compose = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'docker-compose.voice.yml'), 'utf8'));
  const service = compose.services['llama-voice'];
  assert.deepEqual(Object.keys(compose.services), ['llama-voice'], 'do not redirect the 27B app endpoint');
  assert.match(service.image, /^ghcr\.io\/ggml-org\/llama\.cpp:.*@sha256:/);
  assert.equal(service.restart, 'unless-stopped');
  const args = service.command;
  assert.equal(args[args.indexOf('--alias') + 1], 'qwen3-4b-instruct-2507');
  assert.equal(args[args.indexOf('--parallel') + 1], '1');
  assert.equal(args[args.indexOf('--ctx-size') + 1], '8192');
  assert.ok(args.includes('--cache-prompt'));
  assert.equal(args[args.indexOf('--cache-ram') + 1], '256');
  assert.equal(JSON.parse(args[args.indexOf('--chat-template-kwargs') + 1]).enable_thinking, false);
  assert.ok(args.includes('--offline'));
  assert.ok(!args.some(arg => ['--models-dir', '--models-preset', '--hf-repo', '--tools'].includes(arg)));
  assert.equal(service.ports, undefined);
  assert.equal(service.volumes[0].target, '/models/voice.gguf');
  assert.equal(service.volumes[0].read_only, true);
  assert.equal(service.volumes[0].bind.create_host_path, false);
  assert.deepEqual(service.networks, ['application']);
  assert.equal(service.deploy.resources.reservations.devices[0].count, undefined);
  assert.equal(service.deploy.resources.reservations.devices[0].device_ids.length, 1);
  assert.ok(service.healthcheck.test.includes('http://127.0.0.1:8080/health'));
  console.log('G1: opt-in resident stock voice service, explicit GPU/model/image, bounded prompt cache');
  console.log('VRAM headroom: NOT MEASURED (offline contract tests have no loaded-model GPU observation).');
}

main().catch(error => { console.error(error); process.exitCode = 1; });
