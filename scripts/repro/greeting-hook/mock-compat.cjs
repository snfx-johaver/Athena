'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const entry = '/app/openclaw.mjs';
const profilePath = process.env.FROST_REPRO_PROFILE;
if (!fs.existsSync(entry) || !profilePath || !path.isAbsolute(profilePath)) {
  throw new Error('Run in an isolated stock OpenClaw container with an absolute FROST_REPRO_PROFILE');
}
if (Object.values(os.networkInterfaces()).flat().some(item => item && !item.internal)) {
  throw new Error('Network isolation is required: run the container with --network none');
}
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'greeting-compat-'));
const plugin = path.join(root, 'plugin');
const workspace = path.join(root, 'workspace');
fs.mkdirSync(plugin);
fs.mkdirSync(workspace);
const originalProfile = fs.readFileSync(profilePath, 'utf8')
  .replaceAll("'snfx-board-publisher'", "'greeting-test'");
const guard = "    if (!enabled() || !turn?.prepared || event.runtime !== 'embedded' || event.requestKind !== 'turn'";
if (!originalProfile.includes(guard)) throw new Error('Greeting guard instrumentation point missing');
const profile = originalProfile.replace(guard, `    console.error('GREET_COMPAT ' + JSON.stringify({
      enabled: enabled(), prepared: !!turn?.prepared,
      tools: Array.isArray(payload?.tools) ? payload.tools.map(tool => tool?.function?.name ?? null) : [],
      maxTokens: payload?.max_tokens ?? payload?.max_completion_tokens ?? null
    }));
${guard}`);
fs.writeFileSync(path.join(plugin, 'voice-profile.cjs'), profile);
fs.writeFileSync(path.join(plugin, 'index.mjs'), `import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
export default { id: 'greeting-test', register(api) {
  require('./voice-profile.cjs').registerVoiceProfile(api);
} };
`);
fs.writeFileSync(path.join(plugin, 'package.json'), JSON.stringify({
  name: 'greeting-test', version: '1.0.0', type: 'module', openclaw: { extensions: ['./index.mjs'] },
}));
fs.writeFileSync(path.join(plugin, 'openclaw.plugin.json'), JSON.stringify({
  id: 'greeting-test', name: 'Greeting test', activation: { onStartup: true },
  configSchema: { type: 'object', additionalProperties: false,
    properties: { greetingModelRouting: { type: 'boolean' } } },
}));
const token = crypto.randomBytes(32).toString('hex');
const provider = (id, supportsTools) => ({
  baseUrl: 'http://127.0.0.1:19010/v1', apiKey: 'fixture-only', api: 'openai-completions',
  models: [{ id, name: id, input: ['text'], reasoning: false, contextWindow: 16384, maxTokens: 256,
    ...(supportsTools === undefined ? {} : { compat: { supportsTools } }),
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }],
});
const noTools = process.env.FROST_REPRO_NO_TOOLS === '1';
const config = {
  gateway: { mode: 'local', bind: 'loopback', port: 19011, auth: { mode: 'token', token } },
  cron: { enabled: false, triggers: { enabled: false } },
  models: { providers: { llama: provider('qwen3.8-27b'),
    'llama-voice': provider('qwen3-4b-instruct-2507', noTools ? false : undefined) } },
  agents: { defaults: { workspace, skipBootstrap: true, skills: [], heartbeat: { every: '0m' },
    model: { primary: 'llama/qwen3.8-27b', fallbacks: [] }, thinkingDefault: 'off', timeoutSeconds: 30,
    models: { 'llama-voice/qwen3-4b-instruct-2507': { params: { extraBody: { id_slot: 0 } } } } },
  entries: { 'frost-mind': { model: { primary: 'llama/qwen3.8-27b', fallbacks: [] },
    thinkingDefault: 'off', tools: { byProvider: { 'llama-voice': { deny: ['*'] },
      'llama-voice/qwen3-4b-instruct-2507': { deny: ['*'] } } } } } },
  plugins: { load: { paths: [plugin] }, allow: ['greeting-test'], slots: { memory: 'none' },
    entries: { 'greeting-test': { enabled: true, config: { greetingModelRouting: true },
      hooks: { allowConversationAccess: true, allowModelRequest: true, allowPromptModification: true } } } },
};
const configFile = path.join(root, 'openclaw.json');
fs.writeFileSync(configFile, JSON.stringify(config), { mode: 0o600 });
const env = { PATH: process.env.PATH, HOME: root, NODE_ENV: 'production',
  OPENCLAW_STATE_DIR: root, OPENCLAW_CONFIG_PATH: configFile, OPENCLAW_GATEWAY_TOKEN: token };
const evidence = { noToolsCompat: noTools, requests: [], hooks: [], guardInputs: [], outcomes: [] };
function command(args, timeout) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [entry, ...args], { env, stdio: ['ignore', 'pipe', 'ignore'] });
    let output = '';
    child.stdout.on('data', data => { output += data; });
    const timer = setTimeout(() => child.kill('SIGKILL'), timeout);
    child.on('error', error => { clearTimeout(timer); reject(error); });
    child.on('close', code => {
      clearTimeout(timer);
      if (code !== 0) return reject(new Error('Gateway CLI failed'));
      try { resolve(JSON.parse(output)); } catch { reject(new Error('Gateway CLI response was not JSON')); }
    });
  });
}
const server = http.createServer((req, res) => {
  const chunks = [];
  req.on('data', chunk => chunks.push(chunk));
  req.on('end', () => {
    if (req.url === '/v1/models') {
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ object: 'list', data: [] }));
      return;
    }
    if (req.url !== '/v1/chat/completions') { res.writeHead(404); res.end(); return; }
    const body = JSON.parse(Buffer.concat(chunks).toString());
    evidence.requests.push({ model: body.model,
      tools: Array.isArray(body.tools) ? body.tools.map(tool => tool.function?.name) : [],
      maxTokens: body.max_tokens ?? body.max_completion_tokens ?? null,
      slot: body.id_slot ?? null, messages: body.messages?.length });
    const chunk = (delta, finish_reason) => `data: ${JSON.stringify({ id: 'mock',
      object: 'chat.completion.chunk', created: 0, model: body.model,
      choices: [{ index: 0, delta, finish_reason }] })}\n\n`;
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.end(chunk({ role: 'assistant', content: 'Hallo!' }, null) + chunk({}, 'stop') + 'data: [DONE]\n\n');
  });
});
function logInspector() {
  let pending = '';
  return data => {
    pending += data.toString();
    const lines = pending.split('\n');
    pending = lines.pop().slice(-4096);
    for (const text of lines) {
      for (const hook of ['before_model_resolve', 'before_prompt_build']) {
        if (text.includes('Frost greeting hook') && text.includes(hook) && !evidence.hooks.includes(hook))
          evidence.hooks.push(hook);
      }
      const match = text.match(/GREET_COMPAT (\{[^\n]*\})/);
      if (match) evidence.guardInputs.push(JSON.parse(match[1]));
    }
  };
}
(async () => {
  let gateway;
  try {
    await new Promise(resolve => server.listen(19010, '127.0.0.1', resolve));
    gateway = spawn(process.execPath, [entry, 'gateway', '--port', '19011'],
      { env, stdio: ['ignore', 'pipe', 'pipe'] });
    gateway.stdout.on('data', logInspector());
    gateway.stderr.on('data', logInspector());
    let ready = false;
    for (let i = 0; i < 150 && gateway.exitCode === null; i++) {
      try { ready = (await fetch('http://127.0.0.1:19011/healthz', { signal: AbortSignal.timeout(500) })).ok; }
      catch { /* Wait for the isolated gateway. */ }
      if (ready) break;
      await new Promise(resolve => setTimeout(resolve, 200));
    }
    if (!ready) throw new Error('Gateway did not start');
    for (const message of ['Hallo', 'Explain a simple concept']) {
      const sent = await command(['gateway', 'call', 'chat.send', '--params', JSON.stringify({
        sessionKey: `agent:frost-mind:probe-${crypto.randomUUID()}`, message, idempotencyKey: crypto.randomUUID(),
      }), '--json'], 30000);
      const result = await command(['gateway', 'call', 'agent.wait', '--params',
        JSON.stringify({ runId: sent.runId, timeoutMs: 30000 }), '--json', '--timeout', '35000'], 40000);
      evidence.outcomes.push({ greeting: message === 'Hallo', status: result.status });
    }
    assert.deepEqual(evidence.outcomes.map(outcome => outcome.status), [noTools ? 'ok' : 'error', 'ok']);
    assert(evidence.hooks.includes('before_model_resolve') && evidence.hooks.includes('before_prompt_build'));
    const guarded = evidence.guardInputs.find(item => item.enabled && item.prepared);
    assert(guarded, 'The prepared greeting must reach the guard');
    assert.equal(guarded.maxTokens, 256);
    assert.deepEqual(guarded.tools.sort(), noTools ? [] : ['dispatch_action', 'tool_describe', 'tool_search']);
    const voice = evidence.requests.filter(request => request.model === 'qwen3-4b-instruct-2507');
    const mind = evidence.requests.filter(request => request.model === 'qwen3.8-27b');
    assert.equal(voice.length, noTools ? 1 : 0);
    if (noTools) assert.deepEqual(voice[0], { model: 'qwen3-4b-instruct-2507',
      tools: [], maxTokens: 256, slot: 0, messages: 2 });
    assert.equal(mind.length, 1);
    for (const name of ['tool_search', 'tool_describe', 'dispatch_action']) assert(mind[0].tools.includes(name));
    console.log(JSON.stringify(evidence));
  } catch (error) {
    console.error(`Mock compatibility repro failed: ${error.message}`);
    console.log(JSON.stringify(evidence));
    process.exitCode = 1;
  } finally {
    if (gateway && gateway.exitCode === null) gateway.kill('SIGKILL');
    server.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
})();
