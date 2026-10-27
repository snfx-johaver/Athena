'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { pathToFileURL } = require('node:url');
const { patchAgentJob, patchIdentityEvents, prepareDurableTerminalPatch } = require('../integrations/openclaw/durable-terminal-receipts.cjs');

const fixture = `
function captureAgentJobSession(routing) {
  return {
    sessionKey: routing.sessionKey,
    sessionId: routing.sessionId,
		agentId: routing.agentId,
		lifecycleGeneration: routing.lifecycleGeneration
  };
}
function getAgentJobSession(runId) {
  const job = agentJobs.get(runId);
  return job;
}
function record(entry) {
  const snapshotsBySource = agentJobs.get(entry.runId)?.snapshotsBySource ?? /* @__PURE__ */ new Map();
  const sourceSnapshot = entry;
  snapshotsBySource.set(entry.source, sourceSnapshot);
  agentJobs.set(entry.runId, { snapshotsBySource });
}
function beginAgentJob(runId, startedAt) { agentJobs.delete(runId); }
function timing(key) {
  const lifecycle = key && agentJobs.get(key.runId)?.snapshotsBySource.get("lifecycle");
  return lifecycle;
}
function snapshot(params) {
  const job = agentJobs.get(params.runId);
  return job;
}`;

async function main() {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'native-terminal-test-'));
  const storeUrl = pathToFileURL(path.resolve(__dirname, '../integrations/openclaw/durable-terminal-store.mjs')).href;
  const { createTerminalStore } = await import(storeUrl);
  const store = createTerminalStore(directory);
  const session = { sessionKey: 'agent:main:fixture', sessionId: 'session-one',
    agentId: 'main', lifecycleGeneration: 'old-boot', sessionLifecycleRevision: 'original-lifecycle' };
  const receipt = { runId: 'run-one', source: 'lifecycle', version: 1,
    session, status: 'error', stopReason: 'rpc', endedAt: 1 };
  try {
    assert.deepEqual(store.read('absent'), []);
    assert.equal(fs.existsSync(path.join(directory, 'run-receipts')), false);
    store.save(receipt);
    assert.deepEqual(store.read('run-one'), [receipt]);
    assert.deepEqual(store.read('foreign'), []);
    const restarted = spawnSync(process.execPath, ['--input-type=module', '-e',
      `import { createTerminalStore } from ${JSON.stringify(storeUrl)};
       process.stdout.write(JSON.stringify(createTerminalStore(${JSON.stringify(directory)}).read('run-one')));`],
    { encoding: 'utf8' });
    assert.equal(restarted.status, 0, restarted.stderr);
    assert.deepEqual(JSON.parse(restarted.stdout), [receipt]);
    store.save({ ...receipt, source: 'chat', version: 2, terminalReply: { disposition: 'visible', text: 'Exact saved reply' } });
    assert.equal(store.read('run-one').length, 2);
    store.save({ ...receipt, endedAt: 2 });
    assert.equal(store.read('run-one').find(item => item.source === 'lifecycle').endedAt, 2);
    assert.deepEqual(store.read('run-one').map(item => item.source), ['chat', 'lifecycle']);
    store.save({ ...receipt, source: 'chat', version: 0 });
    assert.deepEqual(store.read('run-one').map(item => item.source), ['lifecycle', 'chat']);
    store.save({ ...receipt, runId: 'other-run' });
    store.remove('run-one');
    assert.deepEqual(store.read('run-one'), []);
    assert.equal(store.read('other-run').length, 1);

    const patched = patchAgentJob(fixture);
    assert.throws(() => patchAgentJob(patched), /anchor missing or ambiguous/);
    assert.throws(() => patchAgentJob(fixture.replace('sourceSnapshot);', 'entry);')),
      /anchor missing or ambiguous/);
    assert.throws(() => patchAgentJob(fixture + '\nconst job = agentJobs.get(params.runId);'),
      /anchor missing or ambiguous/);
    const root = path.join(directory, 'bad-image');
    fs.mkdirSync(path.join(root, 'dist'), { recursive: true });
    fs.writeFileSync(path.join(root, 'dist', 'agent-job-DnnZJ7iX.mjs'), fixture);
    fs.writeFileSync(path.join(root, 'dist', 'state-dir-CYkBUd_G.mjs'), 'foreign');
    fs.writeFileSync(path.join(root, 'dist', 'session-lifecycle-events-CfTrpgyR.mjs'), 'foreign');
    assert.throws(() => prepareDurableTerminalPatch(root), /Expected qualified/);
    assert.equal(fs.existsSync(path.join(root, 'dist', 'snfx-durable-terminal-store.mjs')), false);

    const agentJobs = new Map();
    const state = { oldestCachedAt: Infinity };
    let version = 0;
    const runtime = new Function('createTerminalStore', 'resolveStateDir', 'agentJobs',
      'agentJobState', 'nextAgentRunVersion', 'getAgentRunLifecycleGeneration', 'isIncognitoSessionKey',
      'enforceAgentRunCacheMaxEntries',
      patched.replace(/^import .+;\n/gm, '')
      + '\nreturn { record, beginAgentJob, snapshot, timing, getAgentJobSession, captureAgentJobSession };')(
      createTerminalStore, () => directory, agentJobs, state, () => ++version, () => 'new-boot',
      key => key.startsWith('incognito:'), () => {});
    runtime.record(receipt);
    assert.equal(runtime.captureAgentJobSession(session).sessionLifecycleRevision, 'original-lifecycle');
    assert.equal(runtime.captureAgentJobSession({ ...session, sessionLifecycleRevision: undefined })
      .sessionLifecycleRevision, undefined, 'Boot lifecycle generation is not physical session lifecycle proof');
    agentJobs.clear();
    const job = runtime.getAgentJobSession('run-one');
    const restored = job.snapshotsBySource.get('lifecycle');
    assert.equal(restored.status, 'error');
    assert.equal(restored.stopReason, 'rpc');
    assert.equal(restored.session.sessionId, 'session-one');
    assert.equal(restored.session.lifecycleGeneration, 'new-boot');
    assert.equal(restored.session.sessionLifecycleRevision, 'original-lifecycle');
    assert.equal(runtime.snapshot({ runId: 'foreign' }), undefined);
    assert.equal(runtime.timing({ runId: 'run-one' }).session.sessionId, 'session-one');
    runtime.beginAgentJob('run-one');
    agentJobs.clear();
    assert.equal(runtime.snapshot({ runId: 'run-one' }), undefined);
    assert.equal(store.read('other-run').length, 1);
    runtime.record({ ...receipt, runId: 'private-run', session: { ...session, sessionKey: 'incognito:fixture' } });
    runtime.record({ ...receipt, runId: 'unbound-run', session: undefined });
    agentJobs.clear();
    assert.deepEqual(store.read('private-run'), []);
    assert.deepEqual(store.read('unbound-run'), []);
    store.save({ ...receipt, runId: 'delete-me' });
    store.save({ ...receipt, runId: 'other-owner', session: { ...session, agentId: 'other',
      sessionKey: 'agent:other:fixture' } });
    const identityFixture = 'function emitSessionIdentityMutation(mutation) { notify(mutation); }';
    const identityRuntime = new Function('createTerminalStore', 'resolveStateDir', 'notify',
      patchIdentityEvents(identityFixture).replace(/^import .+;\n/gm, '')
      + '\nreturn emitSessionIdentityMutation;')(createTerminalStore, () => directory, () => {});
    identityRuntime({ kind: 'create', agentId: 'main', previous: { sessionId: session.sessionId } });
    assert.equal(store.read('delete-me').length, 1);
    identityRuntime({ kind: 'delete', agentId: 'main', previous: { sessionId: session.sessionId } });
    assert.deepEqual(store.read('delete-me'), []);
    assert.equal(store.read('other-owner').length, 1);
    store.save({ ...receipt, runId: 'reset-me' });
    identityRuntime({ kind: 'reset', agentId: 'main', previous: { sessionId: session.sessionId } });
    assert.deepEqual(store.read('reset-me'), []);
    const unavailable = path.join(directory, 'not-a-directory');
    fs.writeFileSync(unavailable, 'occupied');
    assert.throws(() => createTerminalStore(unavailable).save(receipt));
    const filename = path.join(directory, 'run-receipts', 'terminals.sqlite');
    const bytes = fs.readFileSync(filename);
    fs.writeFileSync(filename, 'corrupt');
    assert.throws(() => store.read('other-run'));
    fs.writeFileSync(filename, bytes);
    if (process.platform !== 'win32') assert.equal(fs.statSync(filename).mode & 0o777, 0o600);
    console.log('Native durable terminals: restart, exact-run/source isolation, update, begin invalidation, current boot routing, corruption/storage failures and patch mutation controls passed.');
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
