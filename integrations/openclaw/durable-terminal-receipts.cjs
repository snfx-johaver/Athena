'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');

const AGENT_JOB = 'agent-job-DnnZJ7iX.mjs';
const AGENT_JOB_SHA = 'd1360079920394d3a3b8869bf82b403e782765d298e7ac1f85e67b015227115b';
const STATE_DIR = 'state-dir-CYkBUd_G.mjs';
const STATE_DIR_SHA = 'f18c1153a532214e9efb50e1f4b99a5a6af2c41229292c4895c328747093c3e1';
const IDENTITY_EVENTS = 'session-lifecycle-events-CfTrpgyR.mjs';
const IDENTITY_EVENTS_SHA = 'fcf4b6f789167ad762e359facd17bcbe6e4462f9122c81b900a619fd298f3dd0';
const CANDIDATE_2026_11_1 = Object.freeze({
  version: '2026.11.1',
  agentJob: Object.freeze([
    'agent-job-C2HgMR2r.mjs',
    '087a834e8620e4c0c1c74d0f3f468c2f40f376cf38b5f535e7621b1a34b5d919',
  ]),
  stateDir: Object.freeze([
    'state-dir-C8s3cOPX.mjs',
    '03029530ea5168240dfe2ab326088b3c9103e39305b7ff73576cac97893a0f1e',
  ]),
  identityEvents: Object.freeze([
    'session-lifecycle-events-76OxWRqj.mjs',
    'c3ad2969ac2f12addf221af071278456bef871472cabfa5d516249877196d5a4',
  ]),
  incognitoSessionKey: Object.freeze([
    'incognito-session-key-BWpn88lo.mjs',
    '2541c7ae2c877cee57e2142d01fa74ea638fa47881b584eb55cf6b17d1dc13ec',
  ]),
  outputs: Object.freeze({
    'agent-job-C2HgMR2r.mjs': '233a5749389ac3aa4c59eb3444ae944fa7f2e258c65222fc688d500ffbd0ed85',
    'session-lifecycle-events-76OxWRqj.mjs': 'b497c4b5896016bf505d7fb764d4def9fc0b0acb474639c5fc727b99e52c4efb',
    'snfx-durable-terminal-store.mjs': '47de3f312fb48241aa4dbf27986e850e60fb587078cc095a2f5ca9ddb024e2ab',
  }),
});

function replaceOnce(source, before, after) {
  if (source.split(before).length !== 2) throw new Error('Native terminal persistence anchor missing or ambiguous');
  return source.replace(before, after);
}

function patchAgentJob(source, imports = {}) {
  const stateDir = imports.stateDir ?? STATE_DIR;
  const sessionKey = imports.sessionKey ?? 'session-key-CmZ4o9-l.mjs';
  let result = "import { createTerminalStore } from './snfx-durable-terminal-store.mjs';\n"
    + `import { r as resolveStateDir } from './${stateDir}';\n`
    + `import { ${imports.sessionKeyExport ?? 'r as isIncognitoSessionKey'} } from './${sessionKey}';\n` + source;
  result = replaceOnce(result, 'function captureAgentJobSession(routing) {',
    `const durableTerminals = createTerminalStore(resolveStateDir());
function getRetainedAgentJob(runId) {
  const cached = agentJobs.get(runId);
  if (cached) return cached;
  const retained = durableTerminals.read(runId);
  if (!retained.length) return;
  const now = Date.now();
  const snapshotsBySource = new Map(retained.map(snapshot => [
    snapshot.source, {
      ...snapshot, cachedAt: now, version: nextAgentRunVersion(),
      // Boot generation is transient; existing authorization still checks the current session ID and sharing.
      session: snapshot.session ? { ...snapshot.session, lifecycleGeneration: getAgentRunLifecycleGeneration() } : undefined,
    },
  ]));
  const job = { cachedAt: now, snapshotsBySource };
  agentJobs.set(runId, job);
  agentJobState.oldestCachedAt = Math.min(agentJobState.oldestCachedAt, now);
  enforceAgentRunCacheMaxEntries();
  return job;
}
function captureAgentJobSession(routing) {`);
  result = replaceOnce(result, 'const job = agentJobs.get(runId);',
    'const job = getRetainedAgentJob(runId);');
  result = replaceOnce(result,
    'const snapshotsBySource = agentJobs.get(entry.runId)?.snapshotsBySource ?? /* @__PURE__ */ new Map();',
    'const snapshotsBySource = getRetainedAgentJob(entry.runId)?.snapshotsBySource ?? /* @__PURE__ */ new Map();');
  result = replaceOnce(result, 'snapshotsBySource.set(entry.source, sourceSnapshot);',
    'if (sourceSnapshot.session && !isIncognitoSessionKey(sourceSnapshot.session.sessionKey)) durableTerminals.save(sourceSnapshot);'
    + '\n\tsnapshotsBySource.set(entry.source, sourceSnapshot);');
  result = replaceOnce(result, 'function beginAgentJob(runId, startedAt) {',
    'function beginAgentJob(runId, startedAt) {\n\tdurableTerminals.remove(runId);');
  result = replaceOnce(result, '\t\tagentId: routing.agentId,\n\t\tlifecycleGeneration: routing.lifecycleGeneration',
    '\t\tagentId: routing.agentId,\n'
    + '\t\t...(typeof routing.sessionLifecycleRevision === "string" ? { sessionLifecycleRevision: routing.sessionLifecycleRevision } : {}),\n'
    + '\t\tlifecycleGeneration: routing.lifecycleGeneration');
  result = replaceOnce(result,
    'const lifecycle = key && agentJobs.get(key.runId)?.snapshotsBySource.get("lifecycle");',
    'const lifecycle = key && getRetainedAgentJob(key.runId)?.snapshotsBySource.get("lifecycle");');
  return replaceOnce(result, 'const job = agentJobs.get(params.runId);',
    'const job = getRetainedAgentJob(params.runId);');
}

function prepareDurableTerminalPatch(root) {
  const file = path.join(root, 'dist', AGENT_JOB);
  const source = fs.readFileSync(file);
  const resolver = fs.readFileSync(path.join(root, 'dist', STATE_DIR));
  const identityFile = path.join(root, 'dist', IDENTITY_EVENTS);
  const identitySource = fs.readFileSync(identityFile);
  if (createHash('sha256').update(source).digest('hex') !== AGENT_JOB_SHA
      || createHash('sha256').update(resolver).digest('hex') !== STATE_DIR_SHA
      || createHash('sha256').update(identitySource).digest('hex') !== IDENTITY_EVENTS_SHA) {
    throw new Error('Expected qualified OpenClaw 2026.10.6 terminal owner and state resolver');
  }
  return [
    [file, patchAgentJob(source.toString('utf8'))],
    [identityFile, patchIdentityEvents(identitySource.toString('utf8'))],
    [path.join(root, 'dist', 'snfx-durable-terminal-store.mjs'),
      fs.readFileSync(path.join(__dirname, 'durable-terminal-store.mjs'), 'utf8')],
  ];
}

function prepareDurableTerminalPatch2026111(root) {
  const packageInfo = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  if (packageInfo.version !== CANDIDATE_2026_11_1.version) {
    throw new Error('Only qualified OpenClaw 2026.11.1 supports candidate terminal persistence');
  }
  const dist = path.join(root, 'dist');
  const inputs = [
    CANDIDATE_2026_11_1.agentJob,
    CANDIDATE_2026_11_1.stateDir,
    CANDIDATE_2026_11_1.identityEvents,
    CANDIDATE_2026_11_1.incognitoSessionKey,
  ];
  for (const [name, expected] of inputs) {
    const bytes = fs.readFileSync(path.join(dist, name));
    if (createHash('sha256').update(bytes).digest('hex') !== expected) {
      throw new Error(`Unqualified OpenClaw 2026.11.1 terminal owner: ${name}`);
    }
  }
  const storeFile = path.join(dist, 'snfx-durable-terminal-store.mjs');
  if (fs.existsSync(storeFile)) throw new Error('OpenClaw 2026.11.1 terminal store already exists');
  const agentJobFile = path.join(dist, CANDIDATE_2026_11_1.agentJob[0]);
  const identityFile = path.join(dist, CANDIDATE_2026_11_1.identityEvents[0]);
  const agentJob = fs.readFileSync(agentJobFile, 'utf8');
  const identityEvents = fs.readFileSync(identityFile, 'utf8');
  const outputs = [
    [agentJobFile, patchAgentJob(agentJob, {
      stateDir: CANDIDATE_2026_11_1.stateDir[0],
      sessionKey: CANDIDATE_2026_11_1.incognitoSessionKey[0],
      sessionKeyExport: 'i as isIncognitoSessionKey',
    })],
    [identityFile, patchIdentityEvents(identityEvents, CANDIDATE_2026_11_1.stateDir[0])],
    [storeFile, fs.readFileSync(path.join(__dirname, 'durable-terminal-store.mjs'), 'utf8')],
  ];
  for (const [file, content] of outputs) {
    const name = path.basename(file);
    if (createHash('sha256').update(content).digest('hex') !== CANDIDATE_2026_11_1.outputs[name]) {
      throw new Error(`OpenClaw 2026.11.1 terminal patch output drift: ${name}`);
    }
  }
  return outputs;
}

function patchIdentityEvents(source, stateDir = STATE_DIR) {
  return "import { createTerminalStore } from './snfx-durable-terminal-store.mjs';\n"
    + `import { r as resolveStateDir } from './${stateDir}';\n`
    + replaceOnce(source, 'function emitSessionIdentityMutation(mutation) {',
      `function emitSessionIdentityMutation(mutation) {
  if (mutation.kind !== "create" && mutation.previous?.sessionId) {
    createTerminalStore(resolveStateDir()).removeSession(mutation.agentId, mutation.previous.sessionId);
  }`);
}

module.exports = { CANDIDATE_2026_11_1, patchAgentJob, patchIdentityEvents,
  prepareDurableTerminalPatch, prepareDurableTerminalPatch2026111 };
