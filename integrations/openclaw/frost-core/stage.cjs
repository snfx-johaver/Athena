'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { PERSONAS } = require('./personas.cjs');
const { AUTOMATIONS } = require('./automations.cjs');
const { project } = require('../guidance-sync.cjs');

const digest = value => crypto.createHash('sha256').update(value).digest('hex');
const ID = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const ROOT = '/home/node/.openclaw';

function object(value, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`${label} must be an object`);
  }
  return value;
}

function assertResolved(value) {
  if (!value || typeof value !== 'object') return;
  if (Object.hasOwn(value, '$include')) throw new Error('Resolve configuration includes before staging');
  for (const child of Object.values(value)) assertResolved(child);
}

function sourceGuidance(guidance) {
  if (guidance !== undefined && (Object.keys(object(guidance, 'Local guidance')).length !== 2
      || !['FROST.md', 'VOICE.md'].every(name => Object.hasOwn(guidance, name)))) {
    throw new Error('Supply both FROST.md and VOICE.md as complete local guidance');
  }
  return ['FROST.md', 'VOICE.md'].map(name => {
    const text = guidance === undefined
      ? fs.readFileSync(path.join(__dirname, 'guidance', name), 'utf8')
      : guidance[name];
    if (typeof text !== 'string' || !text.trim() || Buffer.byteLength(text, 'utf8') > 64000
        || /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(text)) {
      throw new Error(`Invalid or empty local guidance: ${name}`);
    }
    return { name, text, sha256: digest(text) };
  });
}

function stageProviders(providers) {
  return Object.fromEntries(Object.entries(object(providers, 'models.providers')).map(([id, raw]) => {
    const provider = object(raw, 'Provider');
    const baseUrl = new URL(provider.baseUrl);
    if (!['http:', 'https:'].includes(baseUrl.protocol)
        || baseUrl.username || baseUrl.password || baseUrl.search || baseUrl.hash) {
      throw new Error('Staging model endpoints must not contain embedded credentials or query parameters');
    }
    if (!Array.isArray(provider.models)) throw new Error('Provider models must be an array');
    return [id, {
      baseUrl: provider.baseUrl,
      ...(provider.api ? { api: provider.api } : {}),
      models: provider.models.map(model => Object.fromEntries(
        ['id', 'name', 'reasoning', 'input', 'cost', 'contextWindow', 'maxTokens']
          .filter(key => Object.hasOwn(model, key))
          .map(key => [key, structuredClone(model[key])]),
      )),
    }];
  }));
}

function createStage(source, { port = 18790, token = crypto.randomBytes(32).toString('hex'), guidance } = {}) {
  object(source, 'Configuration');
  assertResolved(source);
  const agents = object(object(source.agents, 'agents').entries, 'agents.entries');
  const ids = Object.keys(agents);
  if (!ids.includes('main') || ids.length > 128 || ids.some(id => !ID.test(id))) {
    throw new Error('Expected main and at most 128 valid retained agent IDs');
  }
  if (!Number.isInteger(port) || port < 1024 || port > 65535
      || port === (source.gateway?.port ?? 18789)) {
    throw new Error('Use a non-production staging port');
  }
  if (typeof token !== 'string' || token.length < 32
      || token === source.gateway?.auth?.token) {
    throw new Error('Use a new staging token with at least 32 characters');
  }
  const defaults = object(source.agents.defaults, 'agents.defaults');
  const primary = typeof defaults.model === 'string' ? defaults.model : defaults.model?.primary;
  if (typeof primary !== 'string' || !primary.trim()) throw new Error('An explicit primary model is required');
  const entries = Object.fromEntries(ids.map(id => {
    const entry = object(agents[id], 'Agent');
    return [id, {
      name: typeof entry.name === 'string' ? entry.name : id,
      workspace: `${ROOT}/workspaces/${id}`,
      agentDir: `${ROOT}/agents/${id}/agent`,
    }];
  }));
  const config = {
    gateway: { mode: 'local', bind: 'loopback', port, auth: { mode: 'token', token } },
    models: { providers: stageProviders(source.models?.providers) },
    agents: {
      ownership: 'explicit',
      defaults: {
        workspace: `${ROOT}/workspaces/main`,
        model: { primary, fallbacks: [] },
        skills: ['frost-context'],
        elevatedDefault: 'off',
        heartbeat: { every: '0m' },
        subagents: { allowAgents: [] },
      },
      entries,
    },
    tools: {
      allow: ['read', 'session_status'],
      fs: { workspaceOnly: true },
    },
    skills: { allowBundled: [] },
    cron: { enabled: false, triggers: { enabled: false } },
    plugins: { slots: { memory: 'none' } },
    channels: {},
    bindings: [],
  };
  // Integration credentials and legacy policies remain in the private snapshot,
  // not in an active staging channel, plugin, MCP connection or workspace.
  const sources = sourceGuidance(guidance);
  const files = {
    'openclaw.stage.json': JSON.stringify(config, null, 2) + '\n',
    'automation-plan.json': JSON.stringify(AUTOMATIONS, null, 2) + '\n',
  };
  const outputCatalogue = JSON.stringify(AUTOMATIONS.map(
    ({ id, persona, actingAgent, boards, deferredWorkBoards }) =>
      ({ id, persona, actingAgent, boards, deferredWorkBoards }),
  ), null, 2) + '\n';
  const context = JSON.stringify({
    reasoningOwner: 'frost', grantsAuthority: false, personas: PERSONAS,
  }, null, 2) + '\n';
  const skill = fs.readFileSync(path.join(__dirname, 'skills', 'frost-context', 'SKILL.md'), 'utf8');
  const inventorySkill = fs.readFileSync(path.join(__dirname, 'skills', 'keeper-inventory', 'SKILL.md'), 'utf8');
  for (const id of ids) {
    const persona = PERSONAS.find(entry => entry.id === id);
    const instructions = [
      `Runtime identity: ${id}.`,
      persona ? `When explicitly assigned as a worker, contribute ${persona.name} expertise: ${persona.method}`
        : 'Act as Frost, the primary cognitive partner. Combine relevant personas in this reasoning loop.',
      'For routine domain reasoning, context selection does not require worker delegation.',
      'This isolated rehearsal has no live integration credentials, active channels or automation.',
    ].join('\n');
    files[`workspaces/${id}/AGENTS.md`] = project(sources, instructions);
    for (const sourceFile of sources) files[`workspaces/${id}/${sourceFile.name}`] = sourceFile.text;
    files[`workspaces/${id}/PERSONAS.json`] = context;
    files[`workspaces/${id}/AUTOMATIONS.json`] = outputCatalogue;
    files[`workspaces/${id}/skills/frost-context/SKILL.md`] = skill;
    files[`workspaces/${id}/skills/keeper-inventory/SKILL.md`] = inventorySkill;
  }
  const manifest = {
    version: 1,
    phase: 'isolated-guidance-rehearsal',
    productionCutover: false,
    primaryAgent: 'main',
    retainedAgents: ids,
    personas: PERSONAS.map(persona => persona.id),
    snapshotSections: Object.keys(source).sort(),
    integrations: {
      providers: Object.keys(source.models.providers).sort(),
      channels: Object.keys(source.channels || {}).sort(),
      plugins: Object.keys(source.plugins?.entries || {}).sort(),
      mcpServers: Object.keys(source.mcp?.servers || {}).sort(),
      activeInStage: false,
    },
    guidance: sources.map(({ name, sha256 }) => ({ name, sha256 })),
    guidanceOrigin: guidance === undefined ? 'repository-generic' : 'explicit-local',
    files: Object.fromEntries(Object.entries(files).map(([name, content]) => [name, digest(content)])),
    requiresBeforeCutover: [
      'Qualify one native effect-approval boundary, including final concrete MCP calls.',
      'Reconnect preserved integrations individually without restoring legacy policy or guidance.',
      'Align integration-local ownership guards with primary Frost execution.',
      'Prove cross-domain reads, consequential-action approvals, async recovery and voice in the isolated target.',
      'Implement and qualify structured Keeper knowledge and presentation tools.',
      'Obtain explicit production-cutover approval.',
    ],
  };
  return { config, files, manifest };
}

function writeStage(sourceFile, outputDirectory, options) {
  const sourcePath = fs.realpathSync(sourceFile);
  if (!fs.statSync(sourcePath).isFile()) throw new Error('Source must be a configuration file');
  const bytes = fs.readFileSync(sourcePath);
  const stage = createStage(JSON.parse(bytes.toString('utf8')), options);
  const output = path.resolve(outputDirectory);
  const parent = fs.realpathSync(path.dirname(output));
  if (parent !== path.dirname(output)) throw new Error('Staging parent must not traverse a symlink');
  if (fs.existsSync(output)) throw new Error('Staging directory must not already exist');
  fs.mkdirSync(output, { mode: 0o700 });
  const write = (name, content) => {
    const target = path.join(output, ...name.split('/'));
    fs.mkdirSync(path.dirname(target), { recursive: true, mode: 0o700 });
    fs.writeFileSync(target, content, { mode: 0o600, flag: 'wx' });
  };
  write('source.private.json', bytes);
  for (const [name, content] of Object.entries(stage.files)) write(name, content);
  const manifest = {
    ...stage.manifest,
    sourceSha256: digest(bytes),
    snapshotSha256: digest(fs.readFileSync(path.join(output, 'source.private.json'))),
  };
  if (manifest.sourceSha256 !== manifest.snapshotSha256
      || digest(fs.readFileSync(sourcePath)) !== manifest.sourceSha256) {
    throw new Error('Source changed during staging; do not use this incomplete rehearsal');
  }
  write('manifest.json', JSON.stringify(manifest, null, 2) + '\n');
  return manifest;
}

module.exports = { createStage, writeStage };
