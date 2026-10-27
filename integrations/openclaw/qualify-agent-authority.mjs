import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';

if (process.env.SNFX_AGENT_AUTHORITY_DISPOSABLE !== 'yes') {
  throw new Error('Requires SNFX_AGENT_AUTHORITY_DISPOSABLE=yes in a private disposable container');
}
const require = createRequire(import.meta.url);
const { FILES, SUPPORT, prepareAgentRunAuthorityPatch } = require('./agent-run-authority.cjs');
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const dist = '/app/dist';

if (process.argv.length === 3 && process.argv[2] === '--source-controls') {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-authority-source-'));
  const target = path.join(root, 'dist');
  try {
    fs.mkdirSync(target);
    const originals = [...FILES.filter(([, before]) => before), ...SUPPORT];
    for (const [name, expected] of originals) {
      const bytes = fs.readFileSync(path.join(dist, name));
      assert.equal(hash(bytes), expected, `Exact source: ${name}`);
      fs.writeFileSync(path.join(target, name), bytes);
    }
    const outputs = prepareAgentRunAuthorityPatch(root);
    assert.equal(outputs.length, 5);
    for (const [file, content] of outputs) {
      assert.equal(hash(content), FILES.find(([name]) => name === path.basename(file))[2]);
      console.log(`PASS exact prepared output ${path.basename(file)} ${hash(content)}`);
    }
    for (const [name] of originals) {
      const file = path.join(target, name), bytes = fs.readFileSync(file);
      fs.appendFileSync(file, '\n// planted drift\n');
      assert.throws(() => prepareAgentRunAuthorityPatch(root), /SHA-256 mismatch/);
      assert.equal(fs.existsSync(path.join(target, FILES[4][0])), false);
      fs.writeFileSync(file, bytes);
    }
    const helperDirectory = path.join(root, 'patcher');
    fs.mkdirSync(helperDirectory);
    fs.copyFileSync(new URL('./agent-run-authority.cjs', import.meta.url),
      path.join(helperDirectory, 'agent-run-authority.cjs'));
    fs.writeFileSync(path.join(helperDirectory, FILES[4][0]),
      fs.readFileSync(new URL('./plugin-effect-context.mjs', import.meta.url), 'utf8') + '\n// planted drift\n');
    assert.throws(() => require(path.join(helperDirectory, 'agent-run-authority.cjs'))
      .prepareAgentRunAuthorityPatch(root), /SHA-256 mismatch: patched plugin-effect-context/);
    assert.equal(fs.existsSync(path.join(target, FILES[4][0])), false);
    for (const [file, content] of outputs) fs.writeFileSync(file, content);
    const before = FILES.map(([name]) => hash(fs.readFileSync(path.join(target, name))));
    assert.throws(() => prepareAgentRunAuthorityPatch(root), /SHA-256 mismatch|already exists/);
    assert.deepEqual(FILES.map(([name]) => hash(fs.readFileSync(path.join(target, name)))), before);
    console.log('PASS all seven source/support drift controls, helper-output drift and reapplication refuse without writes');
    const release = path.join(root, 'full-release');
    const ai = path.join('node_modules', '@openclaw', 'ai', 'dist');
    const nativeInputs = [
      'package.json',
      ...originals.map(([name]) => path.join('dist', name)),
      ...['tool-search-D_s5U4af.mjs', 'compact-CtMGhqaR.mjs', 'agent-core-CTKWI3oI.mjs',
        'agent-job-DnnZJ7iX.mjs', 'session-lifecycle-events-CfTrpgyR.mjs', 'state-dir-CYkBUd_G.mjs']
        .map(name => path.join('dist', name)),
      ...['provider-transport-turn-state-O5JWdUL4.mjs', 'openai-completions-transport-BV-OXX85.mjs']
        .map(name => path.join(ai, name)),
    ];
    for (const file of nativeInputs) {
      fs.mkdirSync(path.dirname(path.join(release, file)), { recursive: true });
      fs.copyFileSync(path.join('/app', file), path.join(release, file));
    }
    const { patchRelease } = require('./upgrade-runtime.cjs');
    const driftFile = path.join(release, 'dist', FILES[3][0]);
    const original = fs.readFileSync(driftFile);
    fs.appendFileSync(driftFile, '\n// planted final authority drift\n');
    const unchanged = nativeInputs.map(file => hash(fs.readFileSync(path.join(release, file))));
    assert.throws(() => patchRelease(release), /SHA-256 mismatch/);
    assert.deepEqual(nativeInputs.map(file => hash(fs.readFileSync(path.join(release, file)))), unchanged);
    assert.equal(fs.existsSync(path.join(release, 'dist', FILES[4][0])), false);
    assert.equal(fs.existsSync(path.join(release, 'dist', 'snfx-durable-terminal-store.mjs')), false);
    fs.writeFileSync(driftFile, original);
    fs.chmodSync(path.join(release, 'dist', FILES[0][0]), 0o640);
    patchRelease(release);
    for (const [name, , expected] of FILES) {
      const file = path.join(release, 'dist', name), stat = fs.statSync(file);
      assert.equal(hash(fs.readFileSync(file)), expected);
      assert.equal(stat.uid, process.getuid());
      assert.equal(stat.gid, process.getgid());
    }
    assert.equal(fs.statSync(path.join(release, 'dist', FILES[0][0])).mode & 0o777, 0o640);
    assert.equal(fs.statSync(path.join(release, 'dist', FILES[4][0])).mode & 0o777, 0o644);
    for (const [name, expected] of [
      ['agent-job-DnnZJ7iX.mjs', 'af26d38f405dd5e98093e405094c34adcd4a6b8b8d915d05fa139b3d54d6c67f'],
      ['session-lifecycle-events-CfTrpgyR.mjs', '820a2f49def26d8c8fb12fff79cb0c130bb4221b45e0b2a292fea0b2e104ac4e'],
      ['snfx-durable-terminal-store.mjs', '47de3f312fb48241aa4dbf27986e850e60fb587078cc095a2f5ca9ddb024e2ab'],
    ]) assert.equal(hash(fs.readFileSync(path.join(release, 'dist', name))), expected);
    assert.throws(() => patchRelease(release), /already patched/);
    console.log('PASS actual full patchRelease on disposable official source: preflight no-write, exact five outputs, preserved ownership/mode, unchanged terminal outputs and reapplication refusal');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
} else {
  assert.equal(process.argv.length, 2, 'Only --source-controls is supported');
  for (const [name, , expected] of FILES) {
    assert.equal(hash(fs.readFileSync(path.join(dist, name))), expected, `Installed output: ${name}`);
    console.log(`PASS installed output ${name} ${expected}`);
  }
  for (const [name, expected] of SUPPORT) {
    assert.equal(hash(fs.readFileSync(path.join(dist, name))), expected, `Native supporting source: ${name}`);
  }
  await Promise.all([
    import('/app/dist/openclaw-tools-CxUqgPlW.mjs'),
    import('/app/dist/agent-tools-BShSbQUS.mjs'),
  ]);
  const { withPreparedEmbeddedRunToolAuthority } = await import('/app/dist/tool-authority.runtime.js');
  assert.equal(typeof withPreparedEmbeddedRunToolAuthority, 'function');
  const { createPluginPermissionReader, withPluginEffectContext } =
    await import('/app/dist/plugin-effect-context.mjs');
  const { a: closeAdmission, p: prepareAdmission, _: resolveActive } =
    await import('/app/dist/admitted-run-context-7KnB5WMp.mjs');
  const { closeOpenClawAgentDatabaseByPath, openOpenClawAgentDatabase, resolveOpenClawAgentSqlitePath } =
    await import('/app/dist/openclaw-agent-db-yIwfRBiN.mjs');
  const { n: prepareSession } = await import('/app/dist/session-utils-store-worker-DXU9dAPH.mjs');
  const { resolveStorePath } = await import('/app/dist/plugin-sdk/session-store-paths.js');
  const { listDurableSqliteTargetPathsForSessionStorePath } =
    await import('/app/dist/session-sqlite-target-DwiM78ve.mjs');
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
    assert.equal(typeof loaded.readPlan.retainNative, 'function');
    let escaped;
    await withPluginEffectContext({ ...binding, config: {}, env, permissionMode: 'full', assertCurrent }, async () => {
      escaped = createPluginPermissionReader(binding);
      assert.equal(escaped(), 'guarded');
      save({ ...row, permissionMode: 'full' });
      assert.equal(escaped(), 'guarded', 'Native retained ceiling cannot widen');
      save({ ...row, permissionMode: 'read-only' });
      assert.equal(escaped(), 'read-only', 'Actual native owner rereads live restriction');
      save({ ...row, permissionMode: 'invalid-mode' });
      assert.throws(escaped, /effect policy authority/);
      save({ ...row, lifecycleRevision: 'replacement' });
      assert.throws(escaped, /effect policy authority/);
      save(row);
      sourceActive = false;
      assert.throws(escaped, error => /admitted run authority is no longer active/.test(error.message)
        && error.cause?.message === 'Planted revoked admitted source');
      sourceActive = true;
      closeAdmission(admitted);
      assert.throws(escaped, /no longer active/);
    });
    assert.throws(escaped, /effect policy authority/);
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
      assert.throws(createPluginPermissionReader(binding), /effect policy authority/);
    });
    console.log('PASS actual admitted run with missing native session refuses; no Gateway/model/tool transport exercised');
  } finally {
    if (absentRun) closeAdmission(absentRun);
    missing.close();
    fs.rmSync(missingState, { recursive: true, force: true });
  }
}
