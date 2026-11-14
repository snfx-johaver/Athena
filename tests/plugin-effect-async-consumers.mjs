import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createControlTool } from '../integrations/openclaw/snfx-unifi/controls.mjs';

const keeperSource = fs.readFileSync(new URL('../integrations/openclaw/snfx-keeper-native/index.mjs', import.meta.url), 'utf8');
const importLine = "import { definePluginEntry } from 'openclaw/plugin-sdk/plugin-entry';";
assert.equal(keeperSource.split(importLine).length, 2);
assert.equal(keeperSource.split("'./board-tools.mjs'").length, 2);
const boardTools = new URL('../integrations/openclaw/snfx-keeper-native/board-tools.mjs', import.meta.url);
const { createKeeperTools } = await import(`data:text/javascript;base64,${Buffer.from(
  keeperSource.replace(importLine, 'const definePluginEntry = entry => entry;')
    .replace("'./board-tools.mjs'", JSON.stringify(boardTools.href)),
).toString('base64')}`);

const originalToken = process.env.SNFX_KNOWLEDGE_WRITE_TOKEN;
process.env.SNFX_KNOWLEDGE_WRITE_TOKEN = 'x'.repeat(40);
try {
  let mode = 'guarded', active = true, count = 0, admitted = false;
  const permissionReader = get => {
    const read = async () => get();
    read.withCurrent = async consume => {
      const current = await read();
      admitted = true;
      try { consume(current); } finally { admitted = false; }
    };
    return read;
  };
  const endpoint = 'https://snfx.invalid/api/frost/keeper-native';
  const context = {
    agentId: 'main', sessionId: 'session', sessionKey: 'agent:main:test',
    assertInvocationCurrent() { if (!active) throw new Error('revoked'); },
    getRuntimeConfig: () => ({ plugins: { entries: {
      'snfx-keeper-native': { enabled: true, config: { endpoint } },
    } } }),
  };
  const hookContext = { ...context, runId: '123e4567-e89b-42d3-a456-426614174000',
    getPermissionMode: permissionReader(() => mode) };
  const tool = createKeeperTools({
    config: { endpoint }, context,
    fetchImpl: async () => {
      assert.equal(admitted, true, 'Keeper must initiate the write within native admission');
      count++;
      return { ok: true, text: async () => '{}' };
    },
  }).find(item => item.name === 'keeper_inventory_reconcile');
  const input = { idempotency_key: 'fixture', source: 'homeassistant',
    observed_at: '2026-10-23T00:00:00Z',
    records: [{ key: 'fixture', kind: 'place', name: 'Fixture', facts: {} }] };
  async function finalize() {
    const prepared = await tool.prepareBeforeToolCallParams(input, { toolCallId: 'call', hookContext });
    return tool.finalizeBeforeToolCallParams(prepared, prepared);
  }
  await tool.execute('call', await finalize());
  assert.equal(count, 1);
  const tightened = await finalize();
  mode = 'read-only';
  await assert.rejects(tool.execute('call', tightened), /native final effect authority/);
  assert.equal(count, 1, 'a restriction after approval must prevent the write');
  mode = 'guarded';
  const revoked = await finalize();
  active = false;
  await assert.rejects(tool.execute('call', revoked), /revoked/);
  assert.equal(count, 1);
  active = true;
  hookContext.getPermissionMode = permissionReader(() => { active = false; return 'guarded'; });
  await assert.rejects(finalize(), /revoked/, 'revocation during async permission read must fail closed');

  mode = 'guarded';
  active = true;
  let mutations = 0;
  const configuration = { enableWrites: true, origin: 'https://console.invalid' };
  const unifiContext = { ...context, agentId: 'grid', getRuntimeConfig: () => ({ plugins: { entries: {
    'snfx-unifi': { enabled: true, config: configuration },
  } } }) };
  const unifiHook = { ...unifiContext, runId: hookContext.runId,
    getPermissionMode: permissionReader(() => mode) };
  const unifi = createControlTool({ domain: 'network', enabled: true, configuration, context: unifiContext,
    client: () => ({ async change(effect, { assertAllowed }) {
      await assertAllowed(() => {
        assert.equal(admitted, true, 'UniFi must initiate the effect within native admission');
        mutations++;
      });
      return effect;
    } }) });
  const effect = { operation: 'wifi-disable', targetId: 'a'.repeat(24) };
  async function finalizeUnifi() {
    const prepared = await unifi.prepareBeforeToolCallParams(effect, { toolCallId: 'call', hookContext: unifiHook });
    return unifi.finalizeBeforeToolCallParams(prepared, prepared);
  }
  await unifi.execute('call', await finalizeUnifi());
  assert.equal(mutations, 1);
  const pending = await finalizeUnifi();
  mode = 'read-only';
  await assert.rejects(unifi.execute('call', pending), /effect authority/);
  assert.equal(mutations, 1, 'a restriction after approval must prevent the mutation');
  mode = 'guarded';
  unifiHook.getPermissionMode = permissionReader(() => { active = false; return 'guarded'; });
  await assert.rejects(finalizeUnifi(), /revoked/);
  active = true;
  unifiHook.getPermissionMode = async () => 'guarded';
  await assert.rejects(finalizeUnifi(), /effect authority/, 'a non-retaining async reader must fail closed');
  console.log('PASS staged async Keeper and UniFi effect gating controls; fixture only');
} finally {
  if (originalToken === undefined) delete process.env.SNFX_KNOWLEDGE_WRITE_TOKEN;
  else process.env.SNFX_KNOWLEDGE_WRITE_TOKEN = originalToken;
}
