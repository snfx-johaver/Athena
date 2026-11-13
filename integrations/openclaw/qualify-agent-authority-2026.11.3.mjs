import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
if (process.env.SNFX_AGENT_AUTHORITY_DISPOSABLE !== 'yes') {
  throw new Error('Requires SNFX_AGENT_AUTHORITY_DISPOSABLE=yes in a private disposable container');
}
const { OUTPUTS, SUPPORT } = createRequire(import.meta.url)('./openclaw-2026.11.3.cjs');
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const dist = '/app/dist';

  assert.equal(JSON.parse(fs.readFileSync('/app/package.json', 'utf8')).version, '2026.11.3');
  for (const [name, expected] of Object.entries(OUTPUTS)) {
    assert.equal(hash(fs.readFileSync(path.join(dist, name))), expected, `Installed output: ${name}`);
  }
  for (const [name, expected] of SUPPORT) {
    assert.equal(hash(fs.readFileSync(path.join(dist, name))), expected, `Native supporting source: ${name}`);
  }
  await Promise.all([
    import('/app/dist/openclaw-tools-NIq16YKc.mjs'),
    import('/app/dist/agent-tools-BHuBO4oF.mjs'),
  ]);
  const { withPreparedEmbeddedRunToolAuthority } = await import('/app/dist/tool-authority.runtime.js');
  assert.equal(typeof withPreparedEmbeddedRunToolAuthority, 'function');
  const { createPluginPermissionReader, withPluginEffectContext } =
    await import('/app/dist/plugin-effect-context.mjs');
  const { a: closeAdmission, p: prepareAdmission, _: resolveActive } =
    await import('/app/dist/admitted-run-context-h1ULFETN.mjs');
  const { closeOpenClawAgentDatabaseByPath, openOpenClawAgentDatabase, resolveOpenClawAgentSqlitePath } =
    await import('/app/dist/openclaw-agent-db-B8yZC0_a.mjs');
  const { n: prepareSession } = await import('/app/dist/session-utils-store-worker-C2F2s3T3.mjs');
  const { resolveStorePath } = await import('/app/dist/plugin-sdk/session-store-paths.js');
  const { listDurableSqliteTargetPathsForSessionStorePath } =
    await import('/app/dist/session-sqlite-target-CNVqHS9w.mjs');
  console.log('PASS actual installed derivative module graph imports');

  const state = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-authority-owner-'));
  const env = { ...process.env, OPENCLAW_STATE_DIR: state };
  const agentId = 'main', sessionKey = 'agent:main:authority-qualification', sessionId = randomUUID();
  const storePath = resolveStorePath(undefined, { agentId, env });
  const databasePath = resolveOpenClawAgentSqlitePath({ agentId, env });
  assert(listDurableSqliteTargetPathsForSessionStorePath(storePath).includes(databasePath));
  const owner = await openOpenClawAgentDatabase({ agentId, env });
  assert.equal(owner.path, databasePath);
  const row = { sessionId, updatedAt: Date.now(), lifecycleRevision: 'fixture-revision', permissionMode: 'guarded' };
  const save = value => owner.db.prepare(
    'INSERT OR REPLACE INTO session_nodes (session_key,current_session_id,entry_json,entry_valid,updated_at) VALUES (?,?,?,?,?)',
  ).run(sessionKey, sessionId, JSON.stringify(value), 1, value.updatedAt);
  const runId = randomUUID();
  let sourceActive = true;
  const prepared = prepareAdmission({}, runId, agentId, 'fixture-only', () => {
    assert(sourceActive, 'Planted revoked admitted source');
  });
  let admitted;
  try {
    save(row);
    admitted = await prepared.admit('embedded', 'fixture-runtime');
    const assertCurrent = resolveActive(admitted);
    assert.equal(admitted.operationalRunInstance.runId, runId);
    const binding = { runId, sessionId, sessionKey, agentId };
    const loaded = await prepareSession({ cfg: {}, key: sessionKey, agentId, env, assertActive: assertCurrent });
    assert.equal(loaded.loaded.entry.sessionId, sessionId);
    assert.equal(typeof loaded.readPlan.selectPrepared, 'function');
    assert(Array.isArray(loaded.readPlan.reads));
    let escaped;
    await withPluginEffectContext({ ...binding, config: {}, env, permissionMode: 'full', assertCurrent }, async () => {
      escaped = createPluginPermissionReader(binding);
      assert.equal(await escaped(), 'guarded');
      let effects = 0;
      await escaped.withCurrent(mode => { assert.equal(mode, 'guarded'); effects++; });
      assert.equal(effects, 1, 'Current native admission must run one synchronous effect');
      await assert.rejects(escaped.withCurrent(async () => {}), /effect policy authority/);
      save({ ...row, permissionMode: 'full' });
      assert.equal(await escaped(), 'guarded', 'Native retained ceiling cannot widen');
      save({ ...row, permissionMode: 'read-only' });
      assert.equal(await escaped(), 'read-only', 'Actual native owner rereads live restriction');
      save({ ...row, permissionMode: 'invalid-mode' });
      await assert.rejects(escaped(), /effect policy authority/);
      save({ ...row, lifecycleRevision: 'replacement' });
      await assert.rejects(escaped(), /effect policy authority/);
      save(row);
      sourceActive = false;
      await assert.rejects(escaped(), error => /admitted run authority is no longer active/.test(error.message)
        && error.cause?.message === 'Planted revoked admitted source');
      sourceActive = true;
      closeAdmission(admitted);
      await assert.rejects(escaped(), /no longer active/);
    });
    await assert.rejects(escaped(), /effect policy authority/);
    await assert.rejects(escaped.withCurrent(() => {}), /effect policy authority/);
    assert.throws(assertCurrent, /no longer active/);
    console.log('PASS actual admitted run/native SQLite owner: ceiling, live restriction, invalid mode, lifecycle, source/run revocation and escaped reader denial');
  } finally {
    if (admitted) closeAdmission(admitted);
    prepared.close();
    closeOpenClawAgentDatabaseByPath(databasePath, agentId);
    fs.rmSync(state, { recursive: true, force: true });
  }
  const missing = prepareAdmission({}, randomUUID(), agentId, 'fixture-only', () => {});
  const missingState = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-authority-absent-'));
  let absentRun;
  try {
    absentRun = await missing.admit('embedded', 'fixture-runtime');
    const binding = { runId: absentRun.operationalRunInstance.runId, sessionId: 'absent',
      sessionKey: 'agent:main:absent', agentId };
    await withPluginEffectContext({ ...binding, config: {}, env: { ...env, OPENCLAW_STATE_DIR: missingState }, permissionMode: 'full',
      assertCurrent: resolveActive(absentRun) }, async () => {
      await assert.rejects(createPluginPermissionReader(binding)(), /effect policy authority/);
    });
    console.log('PASS actual admitted run with missing native session refuses; no Gateway/model/tool transport exercised');
  } finally {
    if (absentRun) closeAdmission(absentRun);
    missing.close();
    fs.rmSync(missingState, { recursive: true, force: true });
  }
