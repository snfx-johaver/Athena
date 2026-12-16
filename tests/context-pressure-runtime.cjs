'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { createHash } = require('node:crypto');
const { INPUT_SHA256, OUTPUT_SHA256, GUARD_INPUT_SHA256, GUARD_OUTPUT_SHA256 } =
  require('../integrations/openclaw/context-pressure-boundary.cjs');

async function main() {
  const root = path.resolve(process.argv[2] || '/app');
  const expected = process.argv[3];
  assert.ok(['original', 'patched'].includes(expected), 'Specify original or patched control');
  const patched = expected === 'patched';
  const load = file => import(pathToFileURL(path.join(root, 'dist', file)).href);
  const hashes = {};
  for (const [file, hash] of [
    ['context-engine-lifecycle-IG5n3p4a.mjs', patched ? OUTPUT_SHA256 : INPUT_SHA256],
    ['attempt-system-prompt-prepare-CPDfxUUf.mjs', patched ? GUARD_OUTPUT_SHA256 : GUARD_INPUT_SHA256],
  ]) {
    hashes[file] = createHash('sha256').update(fs.readFileSync(path.join(root, 'dist', file))).digest('hex');
    assert.equal(hashes[file], hash, `Unexpected native source: ${file}`);
  }
  const { p: pressure } = await load('context-engine-lifecycle-IG5n3p4a.mjs');
  const { F: installGuards } = await load('attempt-system-prompt-prepare-CPDfxUUf.mjs');
  const { r: MidTurnPrecheckSignal } = await load('messages-DtvCZA06.mjs');
  const systemPrompt = 's'.repeat(21660);
  const model = { id: 'offline-fixture', provider: 'llama', api: 'openai-completions',
    contextWindow: 32768, maxTokens: 8192, input: ['text'], compat: {} };
  const start = [{ role: 'user', content: [{ type: 'text', text: 'Read evidence, then publish.' }], timestamp: 0 }];
  const call = tokens => ({ role: 'assistant', api: 'openai-completions', provider: 'llama', model: model.id,
    content: [{ type: 'toolCall', id: 'effect-1', name: 'fixture_write', arguments: { slug: 'fixture' } }],
    usage: { input: 1, output: 100, cacheRead: tokens - 101, cacheWrite: 0,
      totalTokens: tokens, contextUsage: { state: 'available', promptTokens: tokens - 100, totalTokens: tokens } },
    timestamp: 1 });
  const receipt = { role: 'toolResult', toolCallId: 'effect-1', toolName: 'fixture_write',
    content: [{ type: 'text', text: '{"status":"persisted","slug":"fixture"}' }], timestamp: 2 };
  const messages = tokens => [...structuredClone(start), call(tokens), structuredClone(receipt)];
  const base = { systemPrompt, prompt: '', contextTokenBudget: 32768, reserveTokens: 16384, toolSchemaTokens: 2825 };
  const measured = messages(20000);
  const ordinary = pressure({ ...base, messages: measured });
  const midTurn = pressure({ ...base, messages: measured, systemPromptAlreadyMeasured: true });
  assert.equal(ordinary.route, 'compact_only', 'Other native boundary callers retain original conservative accounting');
  assert.equal(midTurn.route, patched ? 'fits' : 'compact_only');
  assert.equal(midTurn.effectiveReserveTokens, 8192);
  assert.equal(midTurn.promptBudgetBeforeReserve, 24576);
  assert.equal(midTurn.pressureSource, 'provider_context_usage');
  const pending = pressure({ ...base, messages: measured, prompt: 'new input '.repeat(100),
    systemPromptAlreadyMeasured: true });
  assert.ok(pending.estimatedPromptTokens > midTurn.estimatedPromptTokens, 'Pending user input still costs tokens');
  const fresh = pressure({ ...base, messages: start, systemPromptAlreadyMeasured: true });
  assert.equal(fresh.estimatedPromptTokens, pressure({ ...base, messages: start }).estimatedPromptTokens,
    'Without provider measurement the complete foreground and schemas are still counted');
  assert.ok(fresh.estimatedPromptTokens > 8000);

  async function guard(sequence, enabled = true, prePromptCount = start.length) {
    const snapshot = structuredClone(sequence);
    const agent = { state: { tools: [] } };
    const handle = installGuards({
      activeSession: { agent },
      attempt: { contextTokenBudget: 32768, model,
        config: { agents: { defaults: { compaction: { midTurnPrecheck: { enabled } } } } },
        sessionId: 'offline-context-fixture', workspaceDir: '/tmp', provider: model.provider, modelId: model.id },
      settingsManager: { getCompactionReserveTokens: () => 16384, getBlockImages: () => false },
      getSystemPrompt: () => systemPrompt, getPrePromptMessageCount: () => prePromptCount,
      getCompactionReplayEnabled: () => false, effectiveWorkspace: '/tmp',
      sessionAgentId: 'offline-context-fixture', computerContextEpoch: {},
    });
    let blocked = false;
    try {
      try {
        await agent.transformContext(sequence, new AbortController().signal);
      } catch (error) {
        if (!(error instanceof MidTurnPrecheckSignal)) throw error;
        blocked = true;
      }
      assert.deepEqual(sequence, snapshot, 'Guard cannot mutate source messages or completed effect receipts');
      return { blocked, request: handle.takePendingMidTurnPrecheckRequest() };
    } finally { handle.remove(); }
  }
  const medium = await guard(measured);
  assert.equal(medium.blocked, !patched,
    'Original falsely compacts a measured 20K request; repaired guard admits it');
  const high = await guard(messages(25000));
  assert.equal(high.blocked, true, 'Both must stop real pressure before provider submission');
  assert.ok(high.request.estimatedPromptTokens > 24576);
  const disabled = await guard(messages(25000), false);
  assert.equal(disabled.blocked, false, 'Disabled flag control must admit the same high-pressure request');
  const afterCompaction = messages(25000);
  const restart = await guard(afterCompaction, true, afterCompaction.length);
  assert.equal(restart.blocked, false, 'Native compaction continuation can obtain a fresh provider measurement');
  const refreshed = [...afterCompaction, { ...call(12000), content: [{
    type: 'toolCall', id: 'read-2', name: 'fixture_read', arguments: {},
  }] }, { ...receipt, toolCallId: 'read-2', toolName: 'fixture_read' }];
  const continuation = await guard(refreshed, true, afterCompaction.length);
  assert.equal(continuation.blocked, false, 'Fresh lower provider usage does not enter a compaction loop');
  console.log(JSON.stringify({ kind: 'actual-native-midturn-boundary', expected, hashes,
    contextTokens: 32768, ordinary, midTurn, pending, fresh, medium, high, disabled,
    postCompaction: { restart, continuation }, completedReceiptPreserved: true,
    modelCalls: 0, productionWrites: 0,
    limitation: 'Actual native guard/estimator, synthetic measured messages and foreground; no live summarization/publication.' }));
}

main().catch(error => { console.error(error.stack); process.exitCode = 1; });
