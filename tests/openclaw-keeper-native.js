'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

async function loadPlugin() {
  const file = path.join(__dirname, '..', 'integrations', 'openclaw', 'snfx-keeper-native', 'index.mjs');
  const source = fs.readFileSync(file, 'utf8');
  const importLine = "import { definePluginEntry } from 'openclaw/plugin-sdk/plugin-entry';";
  assert.equal(source.split(importLine).length, 2);
  assert.equal(source.split("'./board-tools.mjs'").length, 2);
  const moduleSource = source.replace(importLine, 'const definePluginEntry = entry => entry;')
    .replace("'./board-tools.mjs'", JSON.stringify(pathToFileURL(path.join(path.dirname(file), 'board-tools.mjs')).href));
  return import(`data:text/javascript;base64,${Buffer.from(moduleSource).toString('base64')}`);
}

async function main() {
  const pluginModule = await loadPlugin();
  const plugin = pluginModule.default;
  const definitions = [];
  const hooks = [];
  plugin.register({ pluginConfig: { endpoint: 'https://snfx.invalid/api/frost/keeper-native' },
    registerTool(definition, options) { definitions.push({ definition, options }); },
    on(name, handler) { hooks.push({ name, handler }); } });
  const names = [
    'keeper_capabilities', 'keeper_ontology', 'keeper_entities_search',
    'keeper_observations_search', 'keeper_observation_history', 'keeper_state_list',
    'keeper_graph_traverse', 'keeper_semantic_search',
    'keeper_board_snapshot', 'keeper_board_publish',
    'keeper_discovery_next', 'keeper_discovery_complete',
    'keeper_memory_review_propose', 'keeper_turn_propose',
    'keeper_knowledge_project',
    'keeper_inventory_reconcile',
    'keeper_entity_resolve', 'keeper_observation_write', 'keeper_state_write', 'keeper_semantic_index',
  ];
  assert.equal(definitions.length, names.length);
  for (const [index, entry] of definitions.entries()) {
    assert.equal(entry.definition.contextVersion, 2);
    assert.equal(entry.options.optional, true);
    assert.deepEqual(entry.options.names, [names[index]]);
  }

  const context = {
    agentId: 'main', sessionKey: 'agent:main:test',
    runId: '123e4567-e89b-42d3-a456-426614174000',
    assertInvocationCurrent() {},
  };
  const tools = definitions.map(entry => entry.definition.create(context));
  assert.deepEqual(tools.map(item => item.name), names);
  assert.deepEqual(tools.find(item => item.name === 'keeper_graph_traverse')
    .parameters.properties.direction.enum, ['incoming', 'outgoing', 'both']);
  for (const item of tools) {
    assert.equal(item.parameters.additionalProperties, false, item.name);
  }
  const requests = [];
  const fakeFetch = async (url, init) => {
    requests.push({ url: String(url), init });
    return { ok: true, status: 200, async text() { return '{"result":[]}'; } };
  };
  const envToken = process.env.SNFX_KNOWLEDGE_READ_TOKEN;
  process.env.SNFX_KNOWLEDGE_READ_TOKEN = 'x'.repeat(40);
  try {
    const ontologyTool = pluginModule.createKeeperTools({
      config: { endpoint: 'https://snfx.invalid/api/frost/keeper-native' }, context, fetchImpl: fakeFetch,
    }).find(tool => tool.name === 'keeper_ontology');
    assert.deepEqual(ontologyTool.parameters.properties.format.enum, ['json', 'turtle', 'shacl']);
    await ontologyTool.execute('ontology-call', { format: 'turtle' });
    assert.equal(requests.at(-1).url, 'https://snfx.invalid/api/frost/keeper-native/ontology?format=turtle');
    await ontologyTool.execute('ontology-default', {});
    assert.equal(requests.at(-1).url, 'https://snfx.invalid/api/frost/keeper-native/ontology');
    async function operatorTests() {
      const start = requests.length;
      const endpoint = 'https://snfx.invalid/api/frost/keeper-native';
      const savedWrite = process.env.SNFX_KNOWLEDGE_WRITE_TOKEN;
      process.env.SNFX_KNOWLEDGE_WRITE_TOKEN = 'w'.repeat(40);
      let current = true;
      let runtimeEndpoint = endpoint;
      const operatorContext = {
        agentId: 'main', sessionKey: 'agent:main:operator-fixture',
        senderIsOwner: false, conversationReadOrigin: 'direct-operator',
        assertInvocationCurrent() { if (!current) throw new Error('operator request expired'); },
        getRuntimeConfig: () => ({ plugins: { entries: {
          'snfx-keeper-native': { enabled: true, config: { endpoint: runtimeEndpoint } },
        } } }),
      };
      const make = ctx => Object.fromEntries(pluginModule.createKeeperTools({
        config: { endpoint }, context: ctx, fetchImpl: fakeFetch,
      }).map(tool => [tool.name, tool]));
      const input = { idempotency_key: 'operator-inventory', source: 'homeassistant',
        observed_at: new Date().toISOString(), records: [
          { key: 'area:operator', kind: 'place', name: 'Operator fixture', facts: {} },
        ] };
      try {
        const operator = make(operatorContext);
        const projection = { idempotency_key: 'projection-fixture',
          vault_id: '123e4567-e89b-42d3-a456-426614174001', scope: 'private',
          captured_at: input.observed_at, snapshot: 'a'.repeat(64),
          ontology: { definitions: [{ description: 'x'.repeat(17000) }] }, records: [] };
        const deadlines = [], originalTimeout = AbortSignal.timeout;
        try {
          AbortSignal.timeout = milliseconds => {
            deadlines.push(milliseconds);
            return originalTimeout(milliseconds);
          };
          await operator.keeper_knowledge_project.execute('rpc-project', projection);
          assert.equal(requests.at(-1).url, endpoint + '/knowledge/projection');
          await operator.keeper_graph_traverse.execute('rpc-graph-deadline', {
            entity_id: '123e4567-e89b-42d3-a456-426614174001',
          });
          await operator.keeper_capabilities.execute('rpc-read-deadline', {});
        } finally { AbortSignal.timeout = originalTimeout; }
        assert.deepEqual(deadlines, [50000, 22000, 12000],
          'Projection and graph work have bounded deadlines; ordinary reads keep their shorter deadline');
        await assert.rejects(make(context).keeper_knowledge_project.execute('model-project', projection),
          /native final effect authority/);
        await assert.rejects(operator.keeper_knowledge_project.execute('rpc-too-large', {
          ...projection, ontology: { description: 'x'.repeat(64 * 1024) },
        }), /exceeds 65536 bytes/);
        await operator.keeper_capabilities.execute('rpc-operator-read', {});
        assert.equal(requests.at(-1).init.headers['x-openclaw-invocation-kind'], 'operator');
        await operator.keeper_inventory_reconcile.execute('rpc-operator-write', input);
        assert.deepEqual(JSON.parse(requests.at(-1).init.body), input);
        assert.equal(requests.at(-1).init.headers['x-openclaw-tool-call-id'], 'rpc-operator-write');
        assert.equal(requests.at(-1).init.headers['x-openclaw-run-id'], undefined,
          'An operator request is never attributed to an invented model run');
        const hook = { agentId: 'main', sessionKey: operatorContext.sessionKey, toolCallId: 'rpc-operator-write' };
        assert.equal(hooks[0].handler({ toolName: 'keeper_inventory_reconcile', params: input }, hook), undefined);
        const retraction = { idempotency_key: 'retract', entity_id: '123e4567-e89b-42d3-a456-426614174001',
          kind: 'fact', predicate: 'note', value: null, source: { system: 'fixture', key: '1' },
          observed_at: input.observed_at, valid_from: input.observed_at, expected_revision: 1, status: 'retracted' };
        assert.deepEqual(hooks[0].handler({ toolName: 'keeper_observation_write', params: retraction }, hook)
          .requireApproval.allowedDecisions, ['allow-once', 'deny']);
        const count = requests.length;
        for (const extra of [{ conversationReadOrigin: undefined },
          { assertInvocationCurrent: undefined }, { runId: context.runId }]) {
          await assert.rejects(make({ ...operatorContext, ...extra }).keeper_inventory_reconcile
            .execute('rpc-forged', input), /native OpenClaw invocation|native final effect authority/);
        }
        for (const extra of [{ conversationReadOrigin: 'direct-operator' }, { senderIsOwner: true },
          { owner: 'another' }, { toolCallId: 'forged' }]) {
          await assert.rejects(operator.keeper_inventory_reconcile.execute('rpc-forged', { ...input, ...extra }),
            /not tool inputs|Invalid Keeper write input/);
        }
        await assert.rejects(operator.keeper_inventory_reconcile.execute('bad call id', input), /native OpenClaw invocation/);
        current = false;
        await assert.rejects(operator.keeper_inventory_reconcile.execute('rpc-expired', input), /operator request expired/);
        current = true;
        runtimeEndpoint = 'https://other.invalid/api/frost/keeper-native';
        await assert.rejects(operator.keeper_inventory_reconcile.execute('rpc-endpoint-change', input), /native final effect authority/);
        assert.equal(requests.length, count, 'Forged, stale or reconfigured requests cannot reach the service');
      } finally {
        requests.splice(start);
        if (savedWrite === undefined) delete process.env.SNFX_KNOWLEDGE_WRITE_TOKEN;
        else process.env.SNFX_KNOWLEDGE_WRITE_TOKEN = savedWrite;
      }
    }
    await operatorTests();
    async function nativeV2Tests() {
      const start = requests.length;
      const endpoint = 'https://snfx.invalid/api/frost/keeper-native';
      let current = true;
      let mode = 'guarded';
      const factoryContext = {
        agentId: 'main', sessionKey: 'agent:main:cron:keeper', sessionId: 'native-v2-session',
        assertInvocationCurrent() { if (!current) throw new Error('native invocation retired'); },
        getRuntimeConfig: () => ({ plugins: { entries: {
          'snfx-keeper-native': { enabled: true, config: { endpoint } },
        } } }),
      };
      assert.equal(Object.hasOwn(factoryContext, 'runId'), false);
      const hookContext = { ...factoryContext, runId: context.runId, getPermissionMode: () => mode };
      const make = () => Object.fromEntries(pluginModule.createKeeperTools({
        config: { endpoint }, context: factoryContext, fetchImpl: fakeFetch,
      }).map(tool => [tool.name, tool]));
      const tools = make();
      const prepare = (tool, input, overrides = {}) => tool.prepareBeforeToolCallParams(input, {
        toolCallId: 'v2-call', hookContext, ...overrides,
      });
      const finalize = async (tool, input) => {
        const prepared = await prepare(tool, input);
        return tool.finalizeBeforeToolCallParams(prepared, prepared);
      };
      const savedWrite = process.env.SNFX_KNOWLEDGE_WRITE_TOKEN;
      try {
        const read = tools.keeper_observations_search;
        const params = { query: 'inventory', limit: 3 };
        await assert.rejects(read.execute('v2-call', params), /current native OpenClaw invocation/);
        await read.execute('v2-call', await finalize(read, params));
        assert.equal(requests.at(-1).init.headers['x-openclaw-run-id'], hookContext.runId);
        assert.equal(requests.at(-1).init.headers['x-openclaw-invocation-kind'], undefined,
          'A model run must not masquerade as a direct operator');
        const semantic = tools.keeper_semantic_search;
        await semantic.execute('v2-call', await finalize(semantic, { query: 'fixture' }));
        assert.deepEqual(JSON.parse(requests.at(-1).init.body), { query: 'fixture', limit: 3 });
        await semantic.execute('v2-call', await finalize(semantic, { query: 'fixture', limit: 6 }));
        assert.equal(JSON.parse(requests.at(-1).init.body).limit, 6, 'Explicit bounded evidence requests are preserved');
        const before = requests.length;
        for (const change of [{ runId: undefined }, { runId: 'not-a-run' },
          { sessionId: 'different' }, { sessionKey: 'agent:main:other' }, { agentId: 'keeper' }]) {
          assert.throws(() => prepare(read, params, { hookContext: { ...hookContext, ...change } }),
            /native.*invocation/);
        }
        const pending = prepare(read, params);
        assert.throws(() => read.finalizeBeforeToolCallParams({ ...pending, limit: 4 }, pending), /unchanged/);
        const final = await finalize(read, params);
        await assert.rejects(read.execute('other-call', final), /tool call changed/);
        await assert.rejects(read.execute('v2-call', final), /current native OpenClaw invocation/);
        const revoked = await finalize(read, params);
        current = false;
        await assert.rejects(read.execute('v2-call', revoked), /retired/);
        current = true;
        const cancelled = new AbortController();
        const prepared = prepare(read, params, { signal: cancelled.signal });
        cancelled.abort(new Error('read cancelled'));
        assert.throws(() => read.finalizeBeforeToolCallParams(prepared, prepared), /read cancelled/);
        assert.equal(requests.length, before, 'Invalid, mutated, reused and revoked bindings never dispatch');
        const write = tools.keeper_state_write;
        const input = { idempotency_key: 'v2-state',
          entity_id: '123e4567-e89b-42d3-a456-426614174001', key: 'note', value: 'fixture',
          source: { system: 'fixture', key: 'v2' }, observed_at: '2026-10-23T00:00:00Z',
          expires_at: '2026-10-24T00:00:00Z', expected_revision: 0 };
        const stockHook = { agentId: factoryContext.agentId, sessionKey: factoryContext.sessionKey,
          sessionId: factoryContext.sessionId, runId: context.runId };
        const stockRead = await prepare(read, params, { hookContext: stockHook });
        await read.execute('v2-call', read.finalizeBeforeToolCallParams(stockRead, stockRead));
        const stockRequests = requests.length;
        await assert.rejects(prepare(write, input, { hookContext: stockHook }), /native final effect authority/,
          'Stock current-invocation identity is not proof of the initial run write-policy ceiling');
        assert.equal(requests.length, stockRequests, 'Missing supported policy authority must not dispatch writes');
        process.env.SNFX_KNOWLEDGE_WRITE_TOKEN = 'w'.repeat(40);
        await write.execute('v2-call', await finalize(write, input));
        assert.equal(requests.at(-1).init.headers['x-openclaw-run-id'], hookContext.runId);
        assert.deepEqual(JSON.parse(requests.at(-1).init.body), input);
        const readOnly = await finalize(write, input);
        mode = 'read-only';
        const count = requests.length;
        await assert.rejects(write.execute('v2-call', readOnly), /native final effect authority/);
        assert.equal(requests.length, count);
      } finally {
        requests.splice(start);
        if (savedWrite === undefined) delete process.env.SNFX_KNOWLEDGE_WRITE_TOKEN;
        else process.env.SNFX_KNOWLEDGE_WRITE_TOKEN = savedWrite;
      }
    }
    await nativeV2Tests();
    async function discoveryAdmissionTests() {
      const start = requests.length;
      const endpoint = 'https://snfx.invalid/api/frost/keeper-native';
      const savedWrite = process.env.SNFX_KNOWLEDGE_WRITE_TOKEN;
      let current = true;
      let enabled = true;
      let liveEndpoint = endpoint;
      let clock = 0;
      let dispatch = fakeFetch;
      const factoryContext = {
        agentId: 'main', sessionKey: 'agent:main:cron:discovery', sessionId: 'discovery-session',
        assertInvocationCurrent() { if (!current) throw new Error('discovery generation retired'); },
        getRuntimeConfig: () => ({ plugins: { entries: {
          'snfx-keeper-native': { enabled, config: { endpoint: liveEndpoint } },
        } } }),
      };
      const hookContext = { agentId: factoryContext.agentId, sessionKey: factoryContext.sessionKey,
        sessionId: factoryContext.sessionId, runId: context.runId };
      const tools = Object.fromEntries(pluginModule.createKeeperTools({
        config: { endpoint }, context: factoryContext,
        fetchImpl: (...args) => dispatch(...args), now: () => clock,
      }).map(tool => [tool.name, tool]));
      const inputs = { keeper_discovery_next: {}, keeper_discovery_complete: {
        lease_id: '123e4567-e89b-42d3-a456-426614174001',
        candidates: [{ subject: { label: 'Fixture' }, evidence: [{ quote: 'fixture' }] }],
      }, keeper_memory_review_propose: { proposals: [{
        kind: 'preference', claim: 'Keep proposals out of facts until reviewed.',
        evidence: [{ path: 'memory/2026-12-18.md', start_line: 1, end_line: 1,
          quote: 'Keep proposals out of facts until reviewed.' }],
      }] }, keeper_turn_propose: { claim: 'The fixture project prefers blue.', confidence: 0.8 } };
      const prepare = (tool, input, extra = {}) => tool.prepareBeforeToolCallParams(input, {
        toolCallId: 'discovery-call', hookContext, ...extra,
      });
      const finalize = async (tool, input, extra) => {
        const original = await prepare(tool, input, extra);
        return tool.finalizeBeforeToolCallParams(original, original);
      };
      try {
        process.env.SNFX_KNOWLEDGE_WRITE_TOKEN = 'w'.repeat(40);
        const complete = tools.keeper_discovery_complete;
        const stockHandle = async input => {
          const bridged = JSON.parse(JSON.stringify(['keeper_discovery_complete', input]))[1] ?? {};
          return complete.execute('discovery-call', await finalize(complete, bridged));
        };
        const beforeHandle = requests.length;
        await assert.rejects(stockHandle.call(inputs.keeper_discovery_complete), /Invalid Keeper write input/);
        assert.equal(requests.length, beforeHandle, 'Function.call does not pass its thisArg as input');
        await stockHandle(inputs.keeper_discovery_complete);
        assert.deepEqual(JSON.parse(requests.at(-1).init.body), inputs.keeper_discovery_complete,
          'Calling the native handle directly preserves lease and candidates');
        for (const [name, input] of Object.entries(inputs)) {
          const tool = tools[name];
          const before = requests.length;
          await assert.rejects(tool.execute('discovery-call', input), /native final effect authority/);
          const prepared = await prepare(tool, input);
          assert.equal(Object.isFrozen(prepared), true);
          if (name === 'keeper_discovery_complete') {
            assert.throws(() => { prepared.candidates[0].subject.label = 'changed'; }, TypeError);
          }
          await assert.rejects(tool.execute('discovery-call', prepared), /native final effect authority/);
          assert.throws(() => tool.finalizeBeforeToolCallParams(prepared, { ...prepared }), /native final effect authority/);
          assert.throws(() => tool.finalizeBeforeToolCallParams({ ...prepared, unexpected: true }, prepared),
            /Invalid Keeper write input/);
          assert.throws(() => tool.finalizeBeforeToolCallParams(prepared, prepared), /native final effect authority/);
          for (const malformed of [null, [], { owner: 'forged' }, { runId: context.runId }]) {
            await assert.rejects(prepare(tool, malformed), /must be an object|not tool inputs/);
          }
          for (const mismatch of [{ agentId: 'other' }, { sessionId: 'other' },
            { sessionKey: 'agent:main:other' }, { runId: 'cron-request.' + context.runId }]) {
            await assert.rejects(prepare(tool, input, { hookContext: { ...hookContext, ...mismatch } }),
              /matching native run invocation|current native OpenClaw invocation/);
          }
          assert.equal(requests.length, before, 'Invalid bindings never dispatch discovery HTTP');
          const final = await finalize(tool, input);
          await assert.rejects(tool.execute('discovery-call', { ...final }), /native final effect authority/);
          await tool.execute('discovery-call', final);
          assert.equal(requests.at(-1).init.headers['x-openclaw-run-id'], context.runId);
          assert.deepEqual(JSON.parse(requests.at(-1).init.body), input);
          await assert.rejects(tool.execute('discovery-call', final), /native final effect authority/);
          const wrongCall = await finalize(tool, input);
          await assert.rejects(tool.execute('different-call', wrongCall), /native final effect authority/);
          await assert.rejects(tool.execute('discovery-call', wrongCall), /native final effect authority/);
          for (const change of [() => { current = false; }, () => { enabled = false; },
            () => { liveEndpoint = 'https://other.invalid/api/frost/keeper-native'; },
            () => { clock = 120001; }]) {
            const final = await finalize(tool, input);
            const count = requests.length;
            change();
            await assert.rejects(tool.execute('discovery-call', final), /retired|native final effect authority/);
            assert.equal(requests.length, count);
            current = true; enabled = true; liveEndpoint = endpoint; clock = 0;
          }
          const cancelled = new AbortController();
          const pending = await prepare(tool, input, { signal: cancelled.signal });
          cancelled.abort(new Error('native generation cancelled'));
          assert.throws(() => tool.finalizeBeforeToolCallParams(pending, pending), /native generation cancelled/);
          const executeCancelled = new AbortController();
          const cancelledFinal = await finalize(tool, input, { signal: executeCancelled.signal });
          executeCancelled.abort(new Error('native generation cancelled'));
          await assert.rejects(tool.execute('discovery-call', cancelledFinal), /native generation cancelled/);
          const transportAbort = new AbortController();
          let reached;
          const started = new Promise(resolve => { reached = resolve; });
          dispatch = (_url, init) => new Promise((_resolve, reject) => {
            reached();
            init.signal.addEventListener('abort', () => reject(init.signal.reason), { once: true });
          });
          const call = tool.execute('discovery-call', await finalize(tool, input, { signal: transportAbort.signal }));
          await started;
          transportAbort.abort(new Error('native pending cancellation'));
          await assert.rejects(call, /native pending cancellation/);
          const count = requests.length;
          dispatch = async (...args) => {
            const response = await fakeFetch(...args);
            current = false;
            return response;
          };
          const ambiguousFinal = await finalize(tool, input);
          await assert.rejects(tool.execute('discovery-call', ambiguousFinal), /retired/);
          assert.equal(requests.length, count + 1, 'Post-dispatch revocation is not success or automatic retry');
          current = true;
          await assert.rejects(tool.execute('discovery-call', ambiguousFinal), /native final effect authority/);
          dispatch = async () => ({ ok: false, status: 403, async text() {
            return '{"error":"fixture backend admission refused"}';
          } });
          const refused = await finalize(tool, input);
          await assert.rejects(tool.execute('discovery-call', refused), /backend admission refused/);
          await assert.rejects(tool.execute('discovery-call', refused), /native final effect authority/);
          dispatch = fakeFetch;
          const operator = pluginModule.createKeeperTools({ config: { endpoint },
            context: { ...factoryContext, conversationReadOrigin: 'direct-operator' }, fetchImpl: fakeFetch })
            .find(item => item.name === name);
          await assert.rejects(operator.execute('operator-call', input), /native final effect authority/);
        }
        await assert.rejects(prepare(tools.keeper_semantic_index, { observation_ids: [context.runId] }),
          /native final effect authority/, 'Other Keeper writes still require their permission reader');
      } finally {
        requests.splice(start);
        if (savedWrite === undefined) delete process.env.SNFX_KNOWLEDGE_WRITE_TOKEN;
        else process.env.SNFX_KNOWLEDGE_WRITE_TOKEN = savedWrite;
      }
    }
    await discoveryAdmissionTests();
    async function writeApprovalTests() {
    const writeToken = process.env.SNFX_KNOWLEDGE_WRITE_TOKEN;
    const savedReadToken = process.env.SNFX_KNOWLEDGE_READ_TOKEN;
    const endpoint = 'https://snfx.invalid/api/frost/keeper-native';
    let liveEndpoint = endpoint;
    let enabled = true;
    let mode = 'guarded';
    let live = true;
    let clock = 0;
    const writeContext = {
      ...context, sessionId: 'native-session',
      getRuntimeConfig: () => ({ plugins: { entries: {
        'snfx-keeper-native': { enabled, config: { endpoint: liveEndpoint } },
      } } }),
      assertInvocationCurrent() { if (!live) throw new Error('invocation revoked'); },
    };
    const hookContext = { ...writeContext, toolCallId: 'write-call', getPermissionMode: () => mode };
    const writeTools = Object.fromEntries(pluginModule.createKeeperTools({
      config: { endpoint }, context: writeContext, fetchImpl: fakeFetch, now: () => clock,
    }).map(tool => [tool.name, tool]));
    const inputByName = {
      keeper_inventory_reconcile: { idempotency_key: 'inventory-fixture', source: 'homeassistant',
        observed_at: '2026-10-23T00:00:00Z', records: [
          { key: 'floor:fixture', kind: 'place', name: 'Fixture floor', facts: {} },
        ] },
      keeper_entity_resolve: { idempotency_key: 'entity-write', kind: 'service', name: 'Home service',
        observed_at: '2026-10-23T00:00:00Z', identities: [{ namespace: 'fixture', key: 'home' }] },
      keeper_observation_write: { idempotency_key: 'observation-write',
        entity_id: '123e4567-e89b-42d3-a456-426614174001', kind: 'fact', predicate: 'note',
        value: { note: 'approved nested value' }, source: { system: 'fixture', key: 'request-1' },
        observed_at: '2026-10-23T00:00:00Z', valid_from: '2026-10-23T00:00:00Z', expected_revision: 0 },
      keeper_state_write: { idempotency_key: 'state-write',
        entity_id: '123e4567-e89b-42d3-a456-426614174001', key: 'health', value: 'ready',
        source: { system: 'fixture', key: 'request-1' }, observed_at: '2026-10-23T00:00:00Z',
        expires_at: '2026-10-24T00:00:00Z', expected_revision: 0 },
      keeper_semantic_index: { observation_ids: ['123e4567-e89b-42d3-a456-426614174001'] },
    };
    function prepare(name, input = inputByName[name], overrides = {}) {
      return writeTools[name].prepareBeforeToolCallParams(input, {
        toolCallId: 'write-call', hookContext, ...overrides,
      });
    }
    async function finalize(name, input = inputByName[name]) {
      const prepared = await prepare(name, input);
      return writeTools[name].finalizeBeforeToolCallParams(prepared, prepared);
    }
    try {
      process.env.SNFX_KNOWLEDGE_READ_TOKEN = 'r'.repeat(40);
      delete process.env.SNFX_KNOWLEDGE_WRITE_TOKEN;
      assert.equal(hooks.length, 1);
      assert.equal(hooks[0].name, 'before_tool_call');
      assert.equal(hooks[0].handler({ toolName: 'keeper_entities_search' }, hookContext), undefined);
      for (const [name, input] of Object.entries(inputByName)) {
        const tool = writeTools[name];
        const before = requests.length;
        await assert.rejects(tool.execute('write-call', input), /native final effect authority/);
        const prepared = await prepare(name);
        await assert.rejects(tool.execute('write-call', prepared), /native final effect authority/,
          'Preparation alone cannot execute a write');
        const approval = hooks[0].handler({ toolName: name, params: input }, hookContext);
        assert.equal(approval, undefined, `${name} must not add an always-ask boundary to ordinary native writes`);
        assert.equal(hooks[0].handler({ toolName: name, params: input }, { ...hookContext, toolCallId: '' }).block, true);
        await assert.rejects(tool.execute('write-call', await finalize(name)), /write credential is not configured/);
        assert.equal(requests.length, before, 'No read-token fallback or unapproved request');
        process.env.SNFX_KNOWLEDGE_WRITE_TOKEN = 'w'.repeat(40);
        const final = await finalize(name);
        await tool.execute('write-call', final);
        const sent = requests.at(-1);
        assert.equal(sent.init.headers.authorization, `Bearer ${'w'.repeat(40)}`);
        assert.equal(sent.init.redirect, 'error');
        assert.deepEqual(JSON.parse(sent.init.body), input);
        assert.equal(sent.init.method, name === 'keeper_state_write' ? 'PUT' : 'POST');
        await assert.rejects(tool.execute('write-call', final), /native final effect authority/, 'Effect binding is single-use');
        await assert.rejects(tool.execute('write-call', { ...final }), /native final effect authority/, 'JSON cloning is not authority');
        const original = await prepare(name);
        assert.throws(() => tool.finalizeBeforeToolCallParams({ ...original, owner: 'other' }, original), /not tool inputs/);
        assert.throws(() => tool.finalizeBeforeToolCallParams(original, original), /native final effect authority/,
          'Failed finalization consumes the binding');
        delete process.env.SNFX_KNOWLEDGE_WRITE_TOKEN;
      }
      const name = 'keeper_observation_write';
      const tool = writeTools[name];
      process.env.SNFX_KNOWLEDGE_WRITE_TOKEN = 'w'.repeat(40);
      const prepared = await prepare(name);
      assert.equal(Object.isFrozen(prepared.value), true, 'Approval snapshot is deeply immutable');
      assert.throws(() => { prepared.value.note = 'changed'; }, TypeError);
      assert.throws(() => tool.finalizeBeforeToolCallParams({ ...prepared, value: 'changed' }, prepared), /native final effect authority/);
      for (const change of [
        () => { live = false; }, () => { mode = 'read-only'; }, () => { enabled = false; },
        () => { liveEndpoint = 'https://other.invalid/api/frost/keeper-native'; },
        () => { clock += 120001; },
      ]) {
        live = true; mode = 'guarded'; enabled = true; liveEndpoint = endpoint; clock = 0;
        const final = await finalize(name);
        const before = requests.length;
        change();
        await assert.rejects(tool.execute('write-call', final), /native final effect authority|invocation revoked/);
        assert.equal(requests.length, before, 'Revocation/expiry/config/permission changes prevent HTTP dispatch');
      }
      live = true; mode = 'guarded'; enabled = true; liveEndpoint = endpoint; clock = 0;
      const before = requests.length;
      const aborted = new AbortController();
      const final = await finalize(name);
      aborted.abort(new Error('cancelled'));
      await assert.rejects(tool.execute('write-call', final, aborted.signal), /cancelled/);
      assert.equal(requests.length, before);
      const cancelledPrepare = new AbortController();
      const pending = await prepare(name, inputByName[name], { signal: cancelledPrepare.signal });
      cancelledPrepare.abort(new Error('cancelled while approving'));
      assert.throws(() => tool.finalizeBeforeToolCallParams(pending, pending), /cancelled while approving/);
      const wrongCall = await finalize(name);
      await assert.rejects(tool.execute('other-call', wrongCall), /native final effect authority/);
      await assert.rejects(tool.execute('write-call', wrongCall), /native final effect authority/);
      for (const allowedMode of [undefined, 'workspace', 'full']) {
        mode = allowedMode;
        await tool.execute('write-call', await finalize(name));
      }
      mode = 'guarded';
      await assert.rejects(prepare(name, inputByName[name], {
        hookContext: { ...hookContext, runId: '223e4567-e89b-42d3-a456-426614174000' },
      }), /matching native run invocation/);
      await assert.rejects(prepare(name, { ...inputByName[name], value: undefined }), /must be JSON/);
      await assert.rejects(prepare(name, { ...inputByName[name], value: 'x'.repeat(17000) }), /exceeds 16384 bytes/);
      const retraction = { ...inputByName[name], id: '123e4567-e89b-42d3-a456-426614174001',
        status: 'retracted', reason: 'user requested forgetting', expected_revision: 1 };
      assert.equal(hooks[0].handler({ toolName: name, params: {
        ...retraction, status: 'asserted',
      } }, hookContext), undefined, 'Append-only revision correction preserves history and needs no added prompt');
      const changedApproval = hooks[0].handler({ toolName: name, params: {
        ...retraction, value: 'different final value',
      } }, hookContext);
      const originalApproval = hooks[0].handler({ toolName: name, params: retraction }, hookContext);
      assert.deepEqual(originalApproval.requireApproval.allowedDecisions, ['allow-once', 'deny']);
      assert.equal(originalApproval.requireApproval.pluginId, 'snfx-keeper-native');
      assert.match(originalApproval.requireApproval.description, /Input SHA-256 [0-9a-f]{64}/);
      assert.notEqual(changedApproval.requireApproval.description, originalApproval.requireApproval.description);
      const changedTarget = hooks[0].handler({ toolName: name, params: {
        ...retraction, id: '123e4567-e89b-42d3-a456-426614174002',
      } }, hookContext);
      assert.notEqual(changedTarget.requireApproval.description, originalApproval.requireApproval.description,
        'A changed target cannot reuse the original approval binding');
      // Persona, skill, approval and credential fields are never tool authority; the schema is closed.
      for (const field of ['persona', 'skill', 'approved', 'approval', 'authorization', 'authorizationRef',
        'grant', 'token', 'credential']) {
        assert.equal(hooks[0].handler({ toolName: name, params: { ...inputByName[name], [field]: 'x' } },
          hookContext).block, true, `${field} is not a write input`);
        await assert.rejects(prepare(name, { ...inputByName[name], [field]: 'x' }), /Invalid Keeper write input/);
      }
      const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'integrations', 'openclaw',
        'snfx-keeper-native', 'openclaw.plugin.json'), 'utf8'));
      assert.deepEqual(manifest.contracts.tools, names);
    } finally {
      if (writeToken === undefined) delete process.env.SNFX_KNOWLEDGE_WRITE_TOKEN;
      else process.env.SNFX_KNOWLEDGE_WRITE_TOKEN = writeToken;
      if (savedReadToken === undefined) delete process.env.SNFX_KNOWLEDGE_READ_TOKEN;
      else process.env.SNFX_KNOWLEDGE_READ_TOKEN = savedReadToken;
    }
    }
    const clientTools = pluginModule.createKeeperTools({
      config: { endpoint: 'https://snfx.invalid/api/frost/keeper-native' },
      context: {
        agentId: 'main', sessionKey: 'agent:main:test',
        runId: '123e4567-e89b-42d3-a456-426614174000',
        assertInvocationCurrent() {},
      },
      fetchImpl: fakeFetch,
    });
    const byName = Object.fromEntries(clientTools.map(tool => [tool.name, tool]));
    await byName.keeper_observation_history.execute('call-1', {
      observation_id: '123e4567-e89b-42d3-a456-426614174001',
    });
    assert.match(requests.at(-1).url, /observations\/123e4567-e89b-42d3-a456-426614174001\/history$/);
    await byName.keeper_semantic_search.execute('call-2', { query: 'hello', limit: 2 });
    assert.equal(requests.at(-1).init.method, 'POST');
    assert.deepEqual(JSON.parse(requests.at(-1).init.body), { query: 'hello', limit: 2 });
    for (const request of requests) {
      assert.equal(request.init.headers['x-openclaw-agent-id'], 'main');
      assert.equal(request.init.headers['x-openclaw-session-key'], 'agent:main:test');
      assert.equal(request.init.headers['x-openclaw-run-id'], '123e4567-e89b-42d3-a456-426614174000');
      assert.equal(request.init.headers.authorization, `Bearer ${process.env.SNFX_KNOWLEDGE_READ_TOKEN}`);
      assert.doesNotMatch(request.init.body || '', /owner|sessionKey|runId|agentId/i);
    }
    await assert.rejects(byName.keeper_graph_traverse.execute('call-3', {
      entity_id: 'e', owner: 'attacker',
    }), /not tool inputs/);
    const workerTool = pluginModule.createKeeperTools({
      config: { endpoint: 'https://snfx.invalid/api/frost/keeper-native' },
      context: { ...context, agentId: 'keeper', sessionKey: 'agent:keeper:worker' },
      fetchImpl: fakeFetch,
    })[0];
    await workerTool.execute('worker-call', {});
    assert.equal(requests.at(-1).init.headers['x-openclaw-agent-id'], 'keeper');
    assert.equal(requests.at(-1).init.headers['x-openclaw-session-key'], 'agent:keeper:worker');
    await writeApprovalTests();
  } finally {
    if (envToken === undefined) delete process.env.SNFX_KNOWLEDGE_READ_TOKEN;
    else process.env.SNFX_KNOWLEDGE_READ_TOKEN = envToken;
  }

  let currentChecks = 0;
  const revokedDuringFetch = pluginModule.createKeeperTools({
    config: { endpoint: 'https://snfx.invalid/api/frost/keeper-native' },
    fetchImpl: fakeFetch,
    context: {
    agentId: 'main', sessionKey: 'agent:main:test',
    runId: '123e4567-e89b-42d3-a456-426614174000',
    assertInvocationCurrent() {
      currentChecks += 1;
      if (currentChecks > 1) throw new Error('invocation revoked during request');
    },
    },
  })[0];
  process.env.SNFX_KNOWLEDGE_READ_TOKEN = 'x'.repeat(40);
  try {
    await assert.rejects(revokedDuringFetch.execute('call', {}, undefined), /revoked during request/);
  } finally {
    if (envToken === undefined) delete process.env.SNFX_KNOWLEDGE_READ_TOKEN;
    else process.env.SNFX_KNOWLEDGE_READ_TOKEN = envToken;
  }

  const stale = definitions[0].definition.create({
    agentId: 'main', sessionKey: 'agent:main:test',
    runId: '123e4567-e89b-42d3-a456-426614174000',
    assertInvocationCurrent() { throw new Error('invocation closed'); },
  });
  await assert.rejects(stale.execute('call', {}), /invocation closed/);
  for (const context of [
    { agentId: '', sessionKey: 'x', runId: '123e4567-e89b-42d3-a456-426614174000', assertInvocationCurrent() {} },
    { agentId: 'main', sessionKey: 'x', runId: 'bad', assertInvocationCurrent() {} },
    { agentId: 'main', sessionKey: 'x', runId: '123e4567-e89b-42d3-a456-426614174000' },
  ]) {
    const tool = definitions[0].definition.create(context);
    await assert.rejects(tool.execute('call', {}), /current native OpenClaw invocation/);
  }
  console.log('OpenClaw Keeper plugin: reads, discovery native admission without a permission reader, distinct write credential, immutable single-use bindings, approval hook, cancellation and revocation passed');
}

main().catch(error => { console.error(error); process.exitCode = 1; });
