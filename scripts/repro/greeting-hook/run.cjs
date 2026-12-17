'use strict';

const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { createConfig } = require('./config.cjs');
const { localEndpoint } = require('../../../integrations/openclaw/local-endpoint.cjs');

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function command(entry, args, env, timeoutMs) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [entry, ...args], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    child.stdout.on('data', data => { stdout += data; });
    child.stderr.resume();
    const timer = setTimeout(() => child.kill('SIGKILL'), timeoutMs);
    child.on('error', error => { clearTimeout(timer); reject(error); });
    child.on('close', (code, signal) => {
      clearTimeout(timer);
      if (code !== 0) return reject(new Error(`Gateway CLI failed (exit ${code}, signal ${signal || 'none'})`));
      try { resolve(JSON.parse(stdout)); }
      catch { reject(new Error('Gateway CLI did not return JSON')); }
    });
  });
}

async function stopGateway(child) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  await new Promise(resolve => {
    const timer = setTimeout(() => child.kill('SIGKILL'), 5000);
    child.once('close', () => { clearTimeout(timer); resolve(); });
    child.kill('SIGTERM');
  });
}

async function sampleSlots(url, apiKey) {
  const response = await fetch(url, { signal: AbortSignal.timeout(3000),
    headers: apiKey ? { authorization: `Bearer ${apiKey}` } : {} });
  if (!response.ok) throw new Error(`Slots HTTP ${response.status}`);
  const slots = await response.json();
  if (!Array.isArray(slots) || !slots.length || slots.some(slot => typeof slot.is_processing !== 'boolean')) {
    throw new Error('Slots response lacks a nonempty is_processing array');
  }
  return slots.some(slot => slot.is_processing);
}

async function observe(url, apiKey, action) {
  let running = true;
  const counts = { samples: 0, busy: 0, errors: 0 };
  const sampling = (async () => {
    while (running) {
      try {
        if (await sampleSlots(url, apiKey)) counts.busy++;
        counts.samples++;
      } catch {
        counts.errors++;
      }
      await sleep(50);
    }
  })();
  try { return { result: await action(), counts }; }
  finally { running = false; await sampling; }
}

async function main() {
  const entry = process.env.OPENCLAW_ENTRY;
  if (!entry || !path.isAbsolute(entry) || !fs.existsSync(entry)) throw new Error('OPENCLAW_ENTRY must name the stock entrypoint');
  const mindUrl = localEndpoint(process.env.FROST_REPRO_MIND_URL, { label: 'Mind', pathname: '/v1' });
  const voiceUrl = localEndpoint(process.env.FROST_REPRO_VOICE_URL, { label: 'Voice', pathname: '/v1' });
  const slotsUrl = localEndpoint(process.env.FROST_REPRO_SLOTS_URL, { label: 'Slots', pathname: '/slots' });
  const apiKey = process.env.FROST_REPRO_API_KEY;
  const port = Number(process.env.FROST_REPRO_PORT || '18790');
  await new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once('error', () => reject(new Error('Isolated gateway port is unavailable')));
    probe.listen(port, '127.0.0.1', () => probe.close(resolve));
  });
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'frost-hook-run-'));
  let gateway;
  try {
    for (let i = 0; i < 3; i++) {
      if (await sampleSlots(slotsUrl, apiKey)) throw new Error('4B slots are busy before the isolated run');
      await sleep(100);
    }
    const positive = await observe(slotsUrl, apiKey, async () => {
      const response = await fetch(`${voiceUrl}/chat/completions`, {
        method: 'POST', signal: AbortSignal.timeout(90000),
        headers: { 'content-type': 'application/json', ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {}) },
        body: JSON.stringify({ model: 'qwen3-4b-instruct-2507', max_tokens: 256,
          messages: [{ role: 'user', content: 'Count slowly from one to one hundred, spelling every number.' }] }),
      });
      if (!response.ok) throw new Error(`Positive control HTTP ${response.status}`);
      await response.arrayBuffer();
    });
    console.log(JSON.stringify({ case: '4b-positive-control', ...positive.counts }));
    if (!positive.counts.samples || !positive.counts.busy || positive.counts.errors) {
      throw new Error('Slots positive control did not establish reliable busy detection');
    }
    await sleep(300);
    if (await sampleSlots(slotsUrl, apiKey)) throw new Error('4B did not return to idle after the positive control');
    const allVariants = [
      { scope: 'default', modelRequest: false, promptModification: false, override: 'qualified' },
      ...[false, true].flatMap(modelRequest => [false, true].map(promptModification =>
        ({ scope: 'plugin', modelRequest, promptModification, override: 'qualified' }))),
      { scope: 'plugin', modelRequest: true, promptModification: true, override: 'split' },
    ];
    const variants = process.env.FROST_REPRO_CASE === 'split' ? allVariants.slice(-1) : allVariants;
    for (const variant of variants) {
      const caseRoot = path.join(root, crypto.randomUUID());
      const workspace = path.join(caseRoot, 'workspace');
      fs.mkdirSync(workspace, { recursive: true, mode: 0o700 });
      const config = createConfig({ workspace, plugin: path.join(__dirname, 'plugin'),
        mindUrl, voiceUrl, apiKey, port, ...variant });
      const configFile = path.join(caseRoot, 'openclaw.json');
      fs.writeFileSync(configFile, JSON.stringify(config), { mode: 0o600 });
      const env = { PATH: process.env.PATH, HOME: caseRoot, USERPROFILE: caseRoot,
        TMPDIR: caseRoot, NODE_ENV: 'production',
        ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}),
        OPENCLAW_STATE_DIR: caseRoot, OPENCLAW_CONFIG_PATH: configFile,
        OPENCLAW_GATEWAY_TOKEN: config.gateway.auth.token, FROST_REPRO_OVERRIDE: variant.override };
      const hooks = [];
      let pending = '';
      const registrationModes = new Set();
      let rawControlSeen = false;
      gateway = spawn(process.execPath, [entry, 'gateway', '--port', String(port)],
        { env, stdio: ['ignore', 'pipe', 'pipe'] });
      gateway.stdout.resume();
      gateway.stderr.on('data', chunk => {
        pending += chunk;
        const lines = pending.split('\n');
        pending = lines.pop().slice(-4096);
        for (const line of lines) {
          if (line.includes('registration-control')) rawControlSeen = true;
          for (const match of line.matchAll(/greeting-hook-repro registered:(full|discovery|tool-discovery|setup-only|setup-runtime|cli-metadata|memory-backend|unknown)/g)) {
            registrationModes.add(match[1]);
          }
          try {
            const value = JSON.parse(line);
            if (Object.keys(value).sort().join(',') === 'agentId,trigger') hooks.push(value);
          } catch { /* Gateway emits non-JSON startup logs. */ }
        }
      });
      const deadline = Date.now() + 30000;
      let ready = false;
      while (Date.now() < deadline && gateway.exitCode === null) {
        try {
          const response = await fetch(`http://127.0.0.1:${port}/healthz`, { signal: AbortSignal.timeout(1000) });
          if (response.ok) { ready = true; break; }
        } catch { /* Wait for the isolated gateway to bind. */ }
        await sleep(200);
      }
      if (!ready) throw new Error('Isolated gateway did not become ready');
      const inspection = await command(entry,
        ['plugins', 'inspect', 'greeting-hook-repro', '--runtime', '--json'], env, 45000);
      console.log(JSON.stringify({ case: 'plugin-inspection', status: inspection.plugin?.status ?? null,
        gatewayState: inspection.gatewayRuntime?.state ?? null,
        cliHookRegistered: inspection.typedHooks?.some(hook => hook.name === 'before_model_resolve') ?? false,
        gatewayRegistrationModes: [...registrationModes], rawControlSeen,
        parsedControlSeen: hooks.some(hook => hook.trigger === 'registration-control') }));
      if (inspection.plugin?.status !== 'loaded' || !inspection.gatewayRuntime
          || inspection.gatewayRuntime.state !== 'active' || !registrationModes.has('full')) {
        throw new Error('Plugin runtime registration was not confirmed in both CLI and gateway');
      }
      if (!hooks.some(hook => hook.trigger === 'registration-control')) {
        throw new Error('Hook log parser positive control failed');
      }
      hooks.length = 0;
      const sessionKey = `agent:frost-mind:repro-${crypto.randomUUID()}`;
      const idempotencyKey = crypto.randomUUID();
      const probe = await observe(slotsUrl, apiKey, async () => {
        const sent = await command(entry, ['gateway', 'call', 'chat.send', '--params',
          JSON.stringify({ sessionKey, message: 'Hallo', idempotencyKey }), '--json'], env, 30000);
        assert.equal(typeof sent.runId, 'string', 'chat.send must return a runId');
        const wait = await command(entry, ['gateway', 'call', 'agent.wait', '--params',
          JSON.stringify({ runId: sent.runId, timeoutMs: 120000 }), '--json', '--timeout', '130000'], env, 140000);
        const status = ['ok', 'error', 'timeout'].includes(wait.status) ? wait.status : 'unknown';
        const error = typeof wait.error === 'string' ? wait.error : '';
        const errorKind = /context|tokens|prompt is too long/i.test(error) ? 'context'
          : /model.*(not found|unknown|not allowed)|unknown model/i.test(error) ? 'model'
            : /provider/i.test(error) ? 'provider' : error ? 'other' : null;
        return { status, errorKind };
      });
      console.log(JSON.stringify({ case: variant, hooks, ...probe.counts, ...probe.result }));
      if (!probe.counts.samples || probe.counts.errors) throw new Error('Slot observations were incomplete');
      if (probe.result.status !== 'ok') throw new Error('Agent did not complete successfully');
      await stopGateway(gateway);
      gateway = undefined;
      await sleep(300);
      if (await sampleSlots(slotsUrl, apiKey)) throw new Error('4B slots busy between variants');
    }
  } finally {
    await stopGateway(gateway);
    fs.rmSync(root, { recursive: true, force: true });
  }
}

main().catch(error => { console.error(`Repro failed: ${error.message}`); process.exitCode = 1; });
