import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

const source = new URL('../integrations/openclaw/plugin-effect-context-2026.11.3.mjs', import.meta.url);
const fixture = globalThis.__pluginEffectProbe = {
  entry: { sessionId: 'session', lifecycleRevision: 'one', permissionMode: 'guarded' },
  current: undefined,
  active: true,
  sourceCurrent: true,
};
fixture.current = { ...fixture.entry };
fixture.plan = {
  reads: [{}],
  assertCurrent() { if (!fixture.sourceCurrent) throw new Error('source changed'); },
  selectPrepared() { return fixture.current; },
};
const mocks = {
  './session-utils-store-worker-C2F2s3T3.mjs':
    'export const n = async () => ({ loaded: { entry: globalThis.__pluginEffectProbe.entry }, readPlan: globalThis.__pluginEffectProbe.plan });',
  './session-entry-read-runtime-CgqUrGct.mjs':
    'export const c = async (_reads, select) => { const f = globalThis.__pluginEffectProbe; f.admitted = true; try { return select([{}]); } finally { f.admitted = false; } };',
  './gateway-caller-context-Be176_GV.mjs':
    'export const intersectSessionPermissionModes = (a,b) => a === "read-only" || b === "read-only" ? "read-only" : a === "guarded" || b === "guarded" ? "guarded" : b ?? a;',
};
const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (context.parentURL === source.href && Object.hasOwn(mocks, specifier)) {
      return { shortCircuit: true,
        url: `data:text/javascript;base64,${Buffer.from(mocks[specifier]).toString('base64')}` };
    }
    return next(specifier, context);
  },
});
try {
  const { withPluginEffectContext, createPluginPermissionReader } = await import(source.href);
  const binding = { runId: 'run', sessionId: 'session', sessionKey: 'agent:main:test', agentId: 'main' };
  let reader;
  await withPluginEffectContext({ ...binding, permissionMode: 'full', assertCurrent() {
    if (!fixture.active) throw new Error('run revoked');
  } }, async () => {
    reader = createPluginPermissionReader(binding);
    assert.equal(await reader(), 'guarded');
    let effects = 0;
    await reader.withCurrent(mode => {
      assert.equal(mode, 'guarded');
      assert.equal(fixture.admitted, true, 'effect must start inside native admission');
      effects++;
    });
    assert.equal(fixture.admitted, false);
    assert.equal(effects, 1);
    await assert.rejects(reader.withCurrent(async () => {}), /effect policy authority/);
    fixture.current.permissionMode = 'full';
    assert.equal(await reader(), 'guarded', 'the original ceiling must not widen');
    fixture.current.permissionMode = 'read-only';
    assert.equal(await reader(), 'read-only', 'a live restriction must be observed');
    fixture.current.permissionMode = 'invalid';
    await assert.rejects(reader(), /effect policy authority/);
    fixture.current = { ...fixture.entry, lifecycleRevision: 'two' };
    await assert.rejects(reader(), /effect policy authority/);
    fixture.current = { ...fixture.entry };
    fixture.sourceCurrent = false;
    await assert.rejects(reader(), /source changed/);
    fixture.sourceCurrent = true;
    fixture.active = false;
    await assert.rejects(reader(), /run revoked/);
    fixture.active = true;
    const wrong = createPluginPermissionReader({ ...binding, runId: 'different' });
    await assert.rejects(wrong(), /effect policy authority/);
  });
  await assert.rejects(reader(), /effect policy authority/);
  fixture.entry = undefined;
  await withPluginEffectContext({ ...binding, permissionMode: 'full', assertCurrent() {} }, async () => {
    await assert.rejects(createPluginPermissionReader(binding)(), /effect policy authority/);
  });
  console.log('PASS async candidate bridge mock controls; no real native runtime or effect boundary tested');
} finally {
  hooks.deregister();
  delete globalThis.__pluginEffectProbe;
}
