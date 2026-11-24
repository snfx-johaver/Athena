'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { createHash } = require('node:crypto');
const { transformNativeRequestContracts } = require('../integrations/openclaw/native-request-contracts.cjs');

async function main() {
  const { discoverySchema, projectNativeDiscoveryResult, deduplicateModelResult, prepareNativeToolResult, projectNativeToolContext } =
    await import(pathToFileURL(path.resolve(__dirname, '../integrations/openclaw/native-tool-results.mjs')));
  const schema = { type: 'object', additionalProperties: false, required: ['action'],
    properties: { action: { enum: Array.from({ length: 10 }, (_, index) => `action-${index}`) } } };
  assert.deepEqual(discoverySchema(schema).parameters, schema);
  const largeSchema = discoverySchema({ description: 'x'.repeat(3000), ...schema });
  assert.equal(largeSchema.parameters, undefined);
  assert.equal(largeSchema.schemaCoverage, 'describe-required');
  const entries = Array.from({ length: 8 }, (_, id) => ({ id: `native:fixture-${id}`, name: `fixture-${id}`,
    source: 'mcp', description: '🔭'.repeat(1000), ...discoverySchema(schema) }));
  const discovery = projectNativeDiscoveryResult(entries);
  assert(Buffer.byteLength(JSON.stringify(discovery, null, 2)) <= 3072);
  assert.deepEqual(discovery.tools.map(entry => entry.id), entries.map(entry => entry.id));
  assert.equal(discovery.omitted, 0, 'Prefer keeping every exact identifier before optional schemas');
  for (const entry of discovery.tools) {
    assert.equal(entry.descriptionTruncated, true);
    if (entry.schemaCoverage === 'complete') assert.deepEqual(entry.parameters, schema);
    else assert.equal(entry.parameters, undefined, 'Incomplete schema must explicitly require describe');
  }
  const batch = projectNativeDiscoveryResult({ results: [{ query: 'fixture', candidates: entries, truncated: true }] });
  assert(Buffer.byteLength(JSON.stringify(batch, null, 2)) <= 3072);
  assert.equal(batch.results[0].sourceTruncated, true);
  const oversized = projectNativeDiscoveryResult([{ ...entries[0], id: 'x'.repeat(4000) }]);
  assert.equal(oversized.omitted, 1, 'Do not silently shorten an execution identifier');
  assert.equal(oversized.tools.length, 0);
  assert.throws(() => projectNativeDiscoveryResult([{ name: 'missing-id' }]), /exact catalog identifiers/);
  for (const data of [{ rows: [1, 2], status: 'failed' }, [1, 2], null, false]) {
    const result = { structuredContent: data, content: [{ type: 'text', text: JSON.stringify(data) }],
      isError: true, extra: { preserve: true } };
    const before = structuredClone(result);
    const projected = deduplicateModelResult(result);
    assert.equal(Object.hasOwn(projected, 'structuredContent'), false);
    assert.equal(projected.isError, true);
    assert.deepEqual(projected.extra, result.extra);
    assert.deepEqual(result, before);
    for (const changed of [
      { ...result, structuredContent: { different: true } },
      { ...result, content: [...result.content, { type: 'image', data: 'inert' }] },
    ]) assert.strictEqual(deduplicateModelResult(changed), changed);
  }
  const workspaceDir = await fs.mkdtemp(path.join(os.tmpdir(), 'athena-native-tool-results-'));
  try {
    const options = { workspaceDir, assertCurrent() {} };
    const small = { content: [{ type: 'text', text: '{"ok":false}' }], isError: true };
    assert.strictEqual(await prepareNativeToolResult(small, options), small);
    const data = { status: 'failed', rows: Array.from({ length: 100 }, (_, id) => ({ id, text: '🔭'.repeat(40) })) };
    const large = { structuredContent: data, content: [{ type: 'text', text: JSON.stringify(data) }], isError: true };
    const before = structuredClone(large);
    const projected = await prepareNativeToolResult(large, options);
    assert.equal(projected.isError, true, 'Projection must not turn a failed operation into success');
    const reference = JSON.parse(projected.content[0].text).openclawResultReference;
    const bytes = await fs.readFile(reference.path);
    assert.equal(reference.bytes, bytes.length, 'Measure UTF-8 bytes, not JS string length');
    assert.equal(reference.sha256, createHash('sha256').update(bytes).digest('hex'));
    assert.equal(reference.coverage, 'complete-model-result');
    assert.deepEqual(JSON.parse(bytes).result, large);
    const view = await fs.readFile(reference.readPath);
    assert.equal(view.length, reference.readBytes);
    assert.equal(createHash('sha256').update(view).digest('hex'), reference.readSha256);
    const lines = view.toString('utf8').trimEnd().split('\n');
    assert(lines.every(line => Buffer.byteLength(line) < 4096), 'Even an original giant string has bounded readable lines');
    assert.equal(lines.map(line => JSON.parse(line).text).join(''), bytes.toString('utf8'));
    assert.deepEqual(large, before, 'Retained effect/result custody is unchanged');
    if (process.platform !== 'win32') {
      assert.equal((await fs.stat(reference.path)).mode & 0o777, 0o600);
      assert.equal((await fs.stat(path.dirname(reference.path))).mode & 0o777, 0o700);
    }
    await assert.rejects(prepareNativeToolResult(large, { workspaceDir, assertCurrent() { throw new Error('retired'); } }), /retired/);
    await assert.rejects(prepareNativeToolResult(large, {}), /tool may already have executed/);

    const image = { type: 'image', data: 'fixture-image', mimeType: 'image/png' };
    const context = { systemPrompt: 'Inert fixed prefix', messages: [
      { role: 'user', content: 'Read two independent sources' },
      { role: 'toolResult', toolCallId: 'one', isError: true,
        content: [{ type: 'text', text: JSON.stringify({ rows: 'a'.repeat(2200) }) }] },
      { role: 'toolResult', toolCallId: 'two',
        content: [{ type: 'text', text: JSON.stringify({ rows: 'b'.repeat(2200) }) }, image] },
    ] };
    const snapshot = structuredClone(context);
    const estimate = value => ({ estimatedPromptTokens: 1000 + value.messages.reduce((total, message) =>
      total + (Array.isArray(message.content) ? message.content.reduce((sum, block) =>
        sum + (block.type === 'text' ? Buffer.byteLength(block.text) : 0), 0) : 0), 0),
    promptBudgetBeforeReserve: 4200 });
    assert(estimate(context).estimatedPromptTokens > estimate(context).promptBudgetBeforeReserve);
    const bounded = await projectNativeToolContext(context, { ...options, estimate });
    assert.notStrictEqual(bounded, context);
    assert(estimate(bounded).estimatedPromptTokens <= estimate(bounded).promptBudgetBeforeReserve,
      'A combined batch must fit even when each individual result was below the inline limit');
    assert.deepEqual(context, snapshot, 'Projection must never rewrite source messages or completed effect receipts');
    assert.equal(bounded.messages[1].isError, true);
    assert.strictEqual(bounded.messages[2].content.at(-1), image, 'Images keep their original native channel');
    assert.strictEqual(await projectNativeToolContext(bounded, { ...options, estimate }), bounded);
    assert.throws(() => assert(estimate(context).estimatedPromptTokens <= 4200),
      'CONTROL: passing through the same individually bounded batch must fail');
    const overfull = await projectNativeToolContext(context, {
      ...options, estimate: () => ({ estimatedPromptTokens: 9000, promptBudgetBeforeReserve: 4200 }),
    });
    assert.equal(overfull.messages.length, context.messages.length,
      'Irreducible foreground pressure must stay a native precheck/compaction failure, not a fabricated answer');
    const controlContext = { ...context, messages: ['tool_search', 'tool_describe'].map(toolName => ({
      role: 'toolResult', toolName, content: [{ type: 'text', text: JSON.stringify(discovery) }],
    })) };
    assert.strictEqual(await projectNativeToolContext(controlContext, {
      ...options, estimate: () => ({ estimatedPromptTokens: 9000, promptBudgetBeforeReserve: 4200 }),
    }), controlContext, 'Discovery and selected execution contracts must not become recursive file references');
    const spoofed = { ...controlContext, messages: controlContext.messages.map(message => ({
      ...message, toolName: 'dispatch_action',
    })) };
    assert.notStrictEqual(await projectNativeToolContext(spoofed, {
      ...options, estimate: () => ({ estimatedPromptTokens: 9000, promptBudgetBeforeReserve: 4200 }),
    }), spoofed, 'Discovery-looking untrusted content does not gain a budgeting exemption');
    await assert.rejects(projectNativeToolContext(context, { ...options, estimate: () => ({}) }), /invalid pressure/);
    await assert.rejects(projectNativeToolContext(context, {
      ...options, assertCurrent() { throw new Error('cancelled'); }, estimate,
    }), /cancelled/);
    assert.throws(() => transformNativeRequestContracts(new Map()), /Unqualified native request owner/);
  } finally { await fs.rm(workspaceDir, { recursive: true, force: true }); }
  console.log('Native result contracts: complete schema disclosure, exact deduplication, private verified references, whole-batch budgets, immutable custody and rejecting controls passed');
}
main().catch(error => { console.error(error); process.exitCode = 1; });
