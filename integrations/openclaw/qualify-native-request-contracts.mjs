import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createHash } from 'node:crypto';

const root = path.resolve(process.argv[2] || '/app');
const expected = process.argv[3];
assert(['original', 'patched'].includes(expected), 'Specify original or patched control');
const patched = expected === 'patched';
const load = name => import(pathToFileURL(path.join(root, 'dist', name)));
const native = await load('tool-search-CGFLo52n.mjs');
const { B: installGuards } = await load('attempt-system-prompt-prepare-DtoGtPmb.mjs');
const { c: pressure } = await load('preemptive-compaction-B9Jt0RK-.mjs');
const workspaceDir = await mkdtemp(path.join(tmpdir(), 'native-request-qualification-'));
const controller = new AbortController();
const operations = Array.from({ length: 10 }, (_, index) => `fixture-operation-${index}`);
const parameters = { type: 'object', additionalProperties: false, required: ['action'],
  properties: { action: { type: 'string', enum: operations } } };
let executions = 0;
const data = { status: 'failed', rows: Array.from({ length: 100 }, (_, id) => ({ id, text: 'inert fixture '.repeat(20) })) };
const result = { structuredContent: data, content: [{ type: 'text', text: JSON.stringify(data) }], isError: true };
const fixture = { name: 'fixture_records', description: 'Offline fixture records', parameters,
  execute: async () => { executions++; return result; } };
const largeParameters = { ...parameters, description: 'Inert schema documentation. '.repeat(200) };
const discoveryFixtures = [fixture, ...Array.from({ length: 7 }, (_, index) => ({
  ...fixture, name: `fixture_records_${index}`,
  description: 'Offline fixture records with inert extended documentation. '.repeat(50),
  parameters: index === 6 ? largeParameters : parameters,
}))];
const catalogRef = native.m();
native.g({ catalogRef, tools: discoveryFixtures });
const ctx = { catalogRef, workspaceDir, agentId: 'offline-fixture', abortSignal: controller.signal };
const runtime = new native.r(ctx);
const entry = runtime.all()[0];
assert(entry, 'Actual native catalog must contain the inert fixture');
if (patched) {
  assert.deepEqual(entry.parameters, parameters);
  assert.equal(entry.schemaCoverage, 'complete');
  assert(!/action:\s*string/.test(entry.input), 'A restricted enum must not masquerade as an unrestricted string');
  const raw = catalogRef.current.entries[0];
  assert.deepEqual(native.p({ ...raw, source: 'mcp' }).parameters, parameters);
  const large = { ...parameters, description: 'fixture '.repeat(400) };
  const incomplete = native.p({ ...raw, parameters: large, tool: { ...fixture, parameters: large } });
  assert.equal(incomplete.schemaCoverage, 'describe-required');
  assert.equal(incomplete.parameters, undefined);
  assert.match(incomplete.schemaInstruction, /tool_describe/);
} else {
  assert.equal(entry.parameters, undefined);
  assert.match(entry.input, /action:\s*string/, 'CONTROL must reproduce the misleading compact enum');
}
const dispatcher = native.n(ctx).find(tool => tool.name === native.y);
assert(dispatcher, 'Use the actual native dispatcher, not a local imitation');
try {
  const search = native.n(ctx).find(tool => tool.name === 'tool_search');
  const describe = native.n(ctx).find(tool => tool.name === 'tool_describe');
  assert(search && describe, 'Exercise native model-facing search and describe controls');
  const searched = await search.execute('fixture-search', { query: 'offline fixture', limit: 8 }, controller.signal);
  assert.equal(searched.details.length, 8, 'Keep the complete native programmatic search payload');
  assert(searched.details.some(candidate => candidate.description.length > 2000));
  const batch = await search.execute('fixture-batch-search', {
    queries: [{ query: 'offline fixture', limit: 8 }],
  }, controller.signal);
  if (patched) {
    assert.equal(batch.details.results[0].candidates.length, 8,
      'Model budgeting must not remove candidates from the native programmatic batch');
    for (const [result, grouped] of [[searched, false], [batch, true]]) {
      assert(Buffer.byteLength(result.content[0].text) <= 3072,
        'Bound actual single and batch native model discovery before request pressure projection');
      const body = JSON.parse(result.content[0].text);
      const index = grouped ? body.results[0] : body;
      assert(index.tools.length > 0);
      assert.equal(index.tools.length + index.omitted, 8);
      for (const candidate of index.tools) {
        assert(runtime.all().some(entry => entry.id === candidate.id && entry.name === candidate.name));
        if (candidate.schemaCoverage === 'complete') assert.deepEqual(candidate.parameters, parameters);
        else assert.equal(candidate.schemaCoverage, 'describe-required');
      }
      assert(!result.content[0].text.includes('openclawResultReference'));
    }
    const described = await describe.execute('fixture-describe', { id: runtime.all().at(-1).id }, controller.signal);
    assert.deepEqual(described.details.parameters, largeParameters);
    assert.equal(described.details.schemaCoverage, 'complete', 'Describe must not recursively require itself');
    assert.equal(described.details.schemaInstruction, undefined);
  } else assert(Buffer.byteLength(searched.content[0].text) > 4096,
    'CONTROL must reproduce oversized native discovery, not a toy compact fixture');
  await assert.rejects(dispatcher.execute('invalid-input', { id: entry.id, args: { action: 'invalid' } },
    controller.signal), error => {
    assert.match(error.message, /Invalid arguments/);
    if (patched) {
      assert.match(error.message, /Current input schema:/);
      assert.match(error.message, /This call did not execute the tool/);
    }
    return true;
  });
  assert.equal(executions, 0, 'Invalid input cannot execute or retry the target');
  const dispatched = await dispatcher.execute('valid-input', {
    id: entry.id, args: { action: operations[0] },
  }, controller.signal);
  assert.equal(executions, 1, 'Result preservation must never replay the target');
  assert.deepEqual(dispatched.details.result, result, 'Native raw result and failure custody remain intact');
  const modelResult = JSON.parse(dispatched.content[0].text).result;
  if (patched) {
    const reference = JSON.parse(modelResult.content[0].text).openclawResultReference;
    const bytes = await readFile(reference.path);
    assert.equal(bytes.length, reference.bytes);
    assert.equal(createHash('sha256').update(bytes).digest('hex'), reference.sha256);
    assert.equal(reference.coverage, 'complete-model-result');
    const preserved = JSON.parse(bytes).result;
    assert.deepEqual(preserved, result);
    assert.equal(modelResult.isError, true);
    assert(Buffer.byteLength(dispatched.content[0].text) < 4096);
  } else {
    assert.deepEqual(modelResult.structuredContent, data);
    assert.equal(modelResult.content[0].text, JSON.stringify(data),
      'CONTROL must reproduce model-visible duplicated data');
  }

  const model = { id: 'offline-fixture', provider: 'ollama', api: 'ollama', input: ['text'],
    contextWindow: 32768, maxTokens: 8192, compat: {} };
  const messages = [
    { role: 'user', content: [{ type: 'text', text: 'Read independent offline evidence.' }], timestamp: 0 },
    { role: 'assistant', api: 'ollama', provider: 'ollama', model: model.id, timestamp: 1,
      content: ['one', 'two'].map(id => ({ type: 'toolCall', id, name: 'fixture_records', arguments: {} })) },
    ...['one', 'two'].map((id, index) => ({ role: 'toolResult', toolCallId: id,
      toolName: 'fixture_records', timestamp: 2 + index, isError: index === 0,
      content: [{ type: 'text', text: String(index).repeat(15800) }] })),
  ];
  const context = { systemPrompt: '', messages, tools: [] };
  const measure = value => pressure({ context: value, contextTokenBudget: 32768, reserveTokens: 8192, toolResultMaxChars: 16000 });
  let repetitions = 3600;
  for (let attempt = 0; attempt < 8; attempt++) {
    context.systemPrompt = 'offline fixed words '.repeat(repetitions);
    const baseline = measure({ ...context, messages: messages.slice(0, 2) }).estimatedPromptTokens;
    if (baseline >= 17000 && baseline <= 19000) break;
    repetitions = Math.max(1, Math.round(repetitions * 18000 / Math.max(1, baseline)));
  }
  const original = structuredClone(context);
  const before = measure(context);
  assert(before.estimatedPromptTokens > before.promptBudgetBeforeReserve,
    'CONTROL requires a combined request that really exceeds the current native budget');
  const agent = { state: { tools: [] } };
  const guards = installGuards({
    activeSession: { agent }, effectiveWorkspace: workspaceDir,
    attempt: { contextTokenBudget: 32768, model, provider: model.provider, modelId: model.id,
      config: { agents: { defaults: { compaction: { midTurnPrecheck: { enabled: true } } } } },
      sessionId: 'offline-request-fixture', workspaceDir },
    settingsManager: { getCompactionReserveTokens: () => 8192, getBlockImages: () => false },
    getCompactionReplayEnabled: () => false,
  });
  let after = before;
  try {
    assert.throws(() => guards.checkMidTurnPrecheck({ context }),
      'Original native precheck must reject the individually capped batch');
    if (patched) {
      assert.equal(typeof guards.projectToolContext, 'function');
      const previousRequest = { requestIndex: 1, messageCount: 2, contextTokens: 23000 };
      const bounded = await guards.projectToolContext(context, {
        assertCurrent: () => controller.signal.throwIfAborted(), previousRequest,
      });
      after = measure(bounded);
      assert(after.estimatedPromptTokens <= after.promptBudgetBeforeReserve);
      assert.doesNotThrow(() => guards.checkMidTurnPrecheck({ context: bounded, previousRequest }),
        'The actual unchanged native precheck must admit the projected whole request');
      const anchored = pressure({ context: bounded, previousRequest,
        contextTokenBudget: 32768, reserveTokens: 8192, toolResultMaxChars: 16000 });
      assert.equal(anchored.pressureSource, 'provider_context_usage');
      assert(anchored.estimatedPromptTokens <= anchored.promptBudgetBeforeReserve);
      assert.deepEqual(context, original, 'Native projection cannot edit durable receipts/history');
      assert.equal(bounded.messages[2].isError, true);
      const overfull = { ...context, systemPrompt: context.systemPrompt.repeat(3) };
      const stillOverfull = await guards.projectToolContext(overfull, {
        assertCurrent: () => controller.signal.throwIfAborted(),
      });
      assert.throws(() => guards.checkMidTurnPrecheck({ context: stillOverfull }),
        'Irreducible non-tool pressure must still fail closed');
    } else assert.equal(guards.projectToolContext, undefined);
  } finally { guards.remove(); }
  console.log(JSON.stringify({ kind: 'actual-native-request-contracts', expected, schema: true,
    executionCount: executions, completedReceiptPreserved: true, before, after,
    modelCalls: 0, productionWrites: 0 }));
} finally {
  native.d({ catalogRef });
  await rm(workspaceDir, { recursive: true, force: true });
}
