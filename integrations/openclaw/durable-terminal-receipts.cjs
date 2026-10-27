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

function replaceOnce(source, before, after) {
  if (source.split(before).length !== 2) throw new Error('Native terminal persistence anchor missing or ambiguous');
  return source.replace(before, after);
}

function patchAgentJob(source) {
  let result = "import { createTerminalStore } from './snfx-durable-terminal-store.mjs';\n"
    + `import { r as resolveStateDir } from './${STATE_DIR}';\n`
    + "import { r as isIncognitoSessionKey } from './session-key-CmZ4o9-l.mjs';\n" + source;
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

function patchIdentityEvents(source) {
  return "import { createTerminalStore } from './snfx-durable-terminal-store.mjs';\n"
    + `import { r as resolveStateDir } from './${STATE_DIR}';\n`
    + replaceOnce(source, 'function emitSessionIdentityMutation(mutation) {',
      `function emitSessionIdentityMutation(mutation) {
  if (mutation.kind !== "create" && mutation.previous?.sessionId) {
    createTerminalStore(resolveStateDir()).removeSession(mutation.agentId, mutation.previous.sessionId);
  }`);
}

module.exports = { patchAgentJob, patchIdentityEvents, prepareDurableTerminalPatch };
