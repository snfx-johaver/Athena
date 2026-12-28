'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const vm = require('node:vm');
const { AsyncLocalStorage } = require('node:async_hooks');
const { isDeepStrictEqual } = require('node:util');
const { FILES, CANDIDATE_2026_11_1, CANDIDATE, patchMaintenanceConfig, prepareMaintenanceConfigPatch,
  prepareMaintenanceConfigPatch2026111 } =
  require('../integrations/openclaw/maintenance-config.cjs');

const helper = fs.readFileSync(path.join(__dirname, '../integrations/openclaw/maintenance-config.mjs'), 'utf8');
let activeHelper = helper;
let checks = 0;
async function check(label, fn) {
  await fn();
  checks++;
  console.log(`PASS ${label}`);
}

function fixture() {
  let current = { meta: { lastTouchedVersion: 'fixture' },
    plugins: { entries: { 'skill-workshop': { enabled: true,
      config: { autonomous: { mode: 'off' } } } } },
    privateGrant: ['unchanged'], memory: { retained: true } };
  let revision = 1;
  let busy = false;
  let leaseCurrent = true;
  let transportCurrent = true;
  let authorityCurrent = true;
  let gate;
  let nativeWrites = 0;
  let patchedExtraPath = false;
  let restartRequired = false;
  let requestedPaths = ['plugins.entries.skill-workshop.config.autonomous.mode'];
  let stampMetadata = false;
  let preflightExtraPath = false;
  const client = { connect: { role: 'operator', scopes: ['operator.admin'] } };
  let scope;
  const nativeHandlers = {
    'config.get': async ({ respond }) => {
      if (gate) await gate;
      respond(true, { valid: true, hash: `revision-${revision}`, config: structuredClone(current) });
    },
    'config.patch': async ({ params, respond }) => {
      const raw = JSON.parse(params.raw);
      assert.deepEqual(Object.keys(raw), ['plugins']);
      scope.assertMaintenanceConfigWrite(requestedPaths, restartRequired, current);
      const writeOptions = scope.maintenanceConfigWriteOptions({
        assertCurrent: () => assert.ok(authorityCurrent, 'native write owner changed'),
      });
      if (gate) await gate;
      writeOptions.assertCurrent();
      if (params.baseHash !== `revision-${revision}`) {
        respond(false, undefined, { code: 'INVALID_REQUEST', message: 'native stale hash' });
        return;
      }
      const candidate = structuredClone(current);
      candidate.plugins.entries['skill-workshop'].config.autonomous.mode =
        raw.plugins.entries['skill-workshop'].config.autonomous.mode;
      if (stampMetadata) candidate.meta = { lastTouchedVersion: '2026.10.6',
        migrations: { modelPolicyAllowlist: true, utilityModelSeparation: true } };
      if (preflightExtraPath) candidate.privateGrant.push('FORBIDDEN-MIGRATION');
      await writeOptions.preCommitRuntimePreflight(candidate);
      current = candidate;
      if (patchedExtraPath) current.privateGrant.push('UNEXPECTED');
      revision++;
      nativeWrites++;
      respond(true, { hash: `revision-${revision}`,
        changedPaths: ['plugins.entries.skill-workshop.config.autonomous.mode'] });
    },
  };
  const source = activeHelper.replace(/^import .+;\r?\n/gm, '').replace(/^export /gm, '')
    .replace(/await import\('\.\/config-[^']+\.mjs'\)/, 'await loadConfigHandlers()');
  scope = vm.compileFunction(`${source}\nreturn { handleMaintenanceConfig, assertMaintenanceConfigWrite, maintenanceConfigWriteOptions };`,
    ['AsyncLocalStorage', 'isDeepStrictEqual', 'acquireGatewayConfigMaintenance',
      'readGatewayRequestMutationAuthority', 'captureGatewayRequestOperatorGuard', 'loadConfigHandlers'])(
    AsyncLocalStorage, isDeepStrictEqual,
    (id, owner) => {
      assert.equal(id, 'owned-lease', 'wrong lease');
      assert.equal(owner, client, 'foreign owner');
      assert.ok(leaseCurrent, 'expired lease');
      assert.equal(busy, false, 'busy lease');
      busy = true;
      let released = false;
      return {
        run: async run => await run(),
        assertCurrent: () => assert.ok(!released && leaseCurrent, 'expired or released lease'),
        release: () => { released = true; busy = false; },
      };
    },
    () => ({ assertCurrent: () => assert.ok(transportCurrent, 'request invalidated') }),
    () => () => assert.ok(authorityCurrent, 'operator revoked'),
    async () => ({ configHandlers: nativeHandlers }),
  );
  async function request(params, owner = client) {
    let response;
    await scope.handleMaintenanceConfig({
      params: { path: 'plugins.entries.skill-workshop.config.autonomous.mode', suspensionId: 'owned-lease', ...params },
      client: owner,
      respond: (ok, payload, error) => { assert.equal(response, undefined); response = { ok, payload, error }; },
    });
    return response;
  }
  return {
    request, client, scope,
    patch: (baseHash = `revision-${revision}`,
      expectedValue = current.plugins.entries['skill-workshop'].config.autonomous.mode, value = 'auto') =>
      request({ operation: 'patch', baseHash, expectedValue, value }),
    count: () => nativeWrites,
    config: () => structuredClone(current),
    expire: () => { leaseCurrent = false; },
    revoke: () => { authorityCurrent = false; },
    disconnect: () => { transportCurrent = false; },
    extraPath: () => { patchedExtraPath = true; },
    requireRestart: () => { restartRequired = true; },
    unqualifiedPath: () => { requestedPaths = ['tools.allow']; },
    stampMetadata: () => { stampMetadata = true; },
    preflightExtraPath: () => { preflightExtraPath = true; },
    hold: () => { let release; gate = new Promise(resolve => { release = resolve; }); return () => { gate = undefined; release(); }; },
    nativeChange: () => { revision++; },
  };
}

async function main(candidateRoot) {
  await check('read, exact expected-value CAS, readback and conditional reverse patch', async () => {
    const f = fixture();
    const original = f.config();
    const read = await f.request({ operation: 'read' });
    assert.deepEqual(read.payload, {
      hash: 'revision-1',
      path: 'plugins.entries.skill-workshop.config.autonomous.mode',
      value: 'off',
    });
    const changed = await f.patch();
    assert.equal(changed.ok, true);
    assert.equal(changed.payload.verified, true);
    assert.equal(changed.payload.value, 'auto');
    assert.equal((await f.patch('revision-1', 'auto', 'off')).ok, false);
    assert.equal(f.count(), 1);
    const reverse = await f.patch(changed.payload.hash, 'auto', 'off');
    assert.equal(reverse.ok, true);
    assert.deepEqual(f.config(), original);
  });
  await check('missing admin, node, wrong lease and foreign connection perform zero native writes', async () => {
    const f = fixture();
    for (const owner of [{}, { connect: { role: 'node', scopes: ['operator.admin'] } },
      { connect: { role: 'operator', scopes: ['operator.read'] } },
      { connect: { role: 'operator', scopes: ['operator.admin'] } }]) {
      assert.equal((await f.request({ operation: 'read' }, owner)).ok, false);
    }
    assert.equal((await f.request({ operation: 'read', suspensionId: 'wrong' })).ok, false);
    assert.equal(f.count(), 0);
  });
  await check('expired lease, revoked authority and disconnected transport reject without writes', async () => {
    for (const invalidate of ['expire', 'revoke', 'disconnect']) {
      const f = fixture();
      f[invalidate]();
      assert.equal((await f.patch()).ok, false);
      assert.equal(f.count(), 0);
    }
  });
  await check('path injection, hashless patch, wrong old mode and extra fields fail closed', async () => {
    const f = fixture();
    for (const params of [
      { operation: 'patch', baseHash: 'revision-1', value: 'auto', expectedValue: 'auto' },
      { operation: 'patch', value: 'auto', expectedValue: 'off' },
      { operation: 'patch', baseHash: 'revision-1', value: 'on', expectedValue: 'off' },
      { operation: 'read', path: 'gateway.auth' },
      { operation: 'read', raw: '{"tools":{"allow":["*"]}}' },
      { operation: 'apply' },
    ]) assert.equal((await f.request(params)).ok, false);
    assert.equal(f.count(), 0);
  });
  await check('busy lease rejects concurrent requests; invalidation during await prevents publication', async () => {
    const f = fixture();
    const release = f.hold();
    const pending = f.patch();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal((await f.patch()).ok, false);
    f.expire();
    release();
    assert.equal((await pending).ok, false);
    assert.equal(f.count(), 0);
  });
  await check('native revision race is not retried and unrelated readback changes cannot look verified', async () => {
    const f = fixture();
    const release = f.hold();
    const pending = f.patch('revision-1');
    await new Promise(resolve => setImmediate(resolve));
    f.nativeChange();
    release();
    assert.equal((await pending).ok, false);
    assert.equal(f.count(), 0);
    const altered = fixture();
    altered.extraPath();
    assert.equal((await altered.patch()).ok, false);
    assert.equal(altered.count(), 1);
  });
  await check('ordinary config writes retain their write options outside maintenance', async () => {
    const f = fixture();
    const options = { assertCurrent() {} };
    assert.equal(f.scope.maintenanceConfigWriteOptions(options), options);
    assert.doesNotThrow(() => f.scope.assertMaintenanceConfigWrite(['unrelated'], true));
  });
  await check('native restart or extra policy path is rejected before persistence; native metadata alone is accepted', async () => {
    const restart = fixture();
    restart.requireRestart();
    assert.equal((await restart.patch()).ok, false);
    assert.equal(restart.count(), 0);
    const extra = fixture();
    extra.unqualifiedPath();
    assert.equal((await extra.patch()).ok, false);
    assert.equal(extra.count(), 0);
    const metadata = fixture();
    metadata.stampMetadata();
    assert.equal((await metadata.patch()).payload.verified, true);
    const migrated = fixture();
    migrated.preflightExtraPath();
    assert.equal((await migrated.patch()).ok, false);
    assert.equal(migrated.count(), 0);
  });
  await check('patch guard rejects missing, ambiguous, drifted and repeated native owners before writes', () => {
    const owners = candidateRoot ? CANDIDATE_2026_11_1.files : Object.entries(FILES);
    for (const entry of owners) {
      const name = Array.isArray(entry) ? entry[0] : entry;
      assert.throws(() => patchMaintenanceConfig(name, '', candidateRoot ? CANDIDATE : undefined), /anchor/);
      assert.throws(() => patchMaintenanceConfig(name, '"gateway.suspend.config"', candidateRoot ? CANDIDATE : undefined),
        /already present/);
    }
    assert.throws(() => patchMaintenanceConfig('unknown', ''), /Unknown/);
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'maintenance-patcher-control-'));
    try {
      fs.mkdirSync(path.join(root, 'dist'));
      fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ version: 'wrong' }));
      if (!candidateRoot) {
        const admission = 'function createGatewayRootWorkRelease(admission) {';
        assert.throws(() => patchMaintenanceConfig('gateway-work-admission-BI6ttcDD.mjs',
          `${admission}\n${admission}`), /ambiguous/);
        assert.equal(Object.keys(FILES).length, 6);
        assert(Object.values(FILES).every(hash => /^[0-9a-f]{64}$/.test(hash)));
        assert.throws(() => prepareMaintenanceConfigPatch(root), /Only qualified/);
        fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ version: '2026.10.6' }));
        const firstOwner = Object.keys(FILES)[0];
        const file = path.join(root, 'dist', firstOwner);
        fs.writeFileSync(file, admission);
        assert.throws(() => prepareMaintenanceConfigPatch(root), /Unqualified/);
        assert.equal(fs.readFileSync(file, 'utf8'), admission);
        assert.deepEqual(fs.readdirSync(path.join(root, 'dist')), [firstOwner]);
        return;
      }
      assert.throws(() => prepareMaintenanceConfigPatch2026111(root), /Only qualified/);
      fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ version: '2026.11.1' }));
      for (const [name] of CANDIDATE_2026_11_1.support) {
        fs.copyFileSync(path.join(candidateRoot, 'dist', name), path.join(root, 'dist', name));
      }
      const firstOwner = CANDIDATE_2026_11_1.files[0][0];
      const file = path.join(root, 'dist', firstOwner);
      const original = fs.readFileSync(path.join(candidateRoot, 'dist', firstOwner));
      fs.writeFileSync(file, Buffer.concat([original, Buffer.from('\n')]));
      assert.throws(() => prepareMaintenanceConfigPatch2026111(root),
        error => error.message === `Unqualified OpenClaw 2026.11.1 maintenance config owner: ${firstOwner}`);
      assert.deepEqual(fs.readFileSync(file), Buffer.concat([original, Buffer.from('\n')]));
      assert.deepEqual(fs.readdirSync(path.join(root, 'dist')).sort(),
        [...CANDIDATE_2026_11_1.support.map(([name]) => name), firstOwner].sort());
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
  console.log(`Native maintenance config${candidateRoot ? ' candidate' : ''}: ${checks} checks passed`);
}

if (process.argv[2] === '--candidate-root') {
  const root = path.resolve(process.argv[3] || '');
  const outputs = prepareMaintenanceConfigPatch2026111(root);
  activeHelper = outputs.find(([file]) => path.basename(file) === CANDIDATE_2026_11_1.helper[0])[1];
  main(root).catch(error => { console.error(error); process.exitCode = 1; });
} else {
  main().catch(error => { console.error(error); process.exitCode = 1; });
}
