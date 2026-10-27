'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { createHash } = require('node:crypto');
const { patchNemotronBudget } = require('../integrations/openclaw/nemotron-budget.cjs');
const input = process.argv[2];
if (!input) throw new Error('Pass the original installed provider-transport-turn-state module');
const original = fs.readFileSync(input, 'utf8');
const patched = patchNemotronBudget(original);

function load(source) {
  const start = source.indexOf('function requiresVllmExactBudget(');
  const end = source.indexOf('//#endregion', start);
  assert.ok(start >= 0 && end > start, 'Actual installed exact-budget code must be present');
  return vm.compileFunction(source.slice(start, end) + '\nreturn withVllmExactBudget;', [
    'isRecord', 'createHash', 'emitModelTransportDebug', 'log', 'resolveModelPayloadDebugMode',
  ])(v => v !== null && typeof v === 'object' && !Array.isArray(v), createHash, () => {}, {}, () => undefined);
}

async function exercise(wrapper, { output = 8192, count = 100, serverLimit = 32768,
  maxTokens = 8192, contextWindow = 32768, invalidTokenizer = false,
  tokenizeStatus = 200, truncate, toolChoice } = {}) {
  let completions = 0;
  let tokenizations = 0;
  const model = { api: 'openai-completions', provider: 'vllm', id: 'nemotron',
    maxTokens, contextWindow, baseUrl: 'http://127.0.0.1:12345/v1' };
  const body = JSON.stringify({ model: 'nemotron', messages: [{ role: 'user', content: 'fixture' }],
    max_tokens: output, ...(truncate !== undefined ? { truncate_prompt_tokens: truncate } : {}),
    ...(toolChoice ? { tool_choice: toolChoice, tools: [{}] } : {}),
    chat_template_kwargs: { enable_thinking: true } });
  const response = await wrapper(model, async (_input, init) => {
    completions++;
    assert.equal(init.body, body, 'Completion payload is not silently modified');
    return Response.json({ ok: true });
  }, async (_url, init) => {
    tokenizations++;
    const request = JSON.parse(init.body);
    assert.equal(request.chat_template_kwargs.enable_thinking, true);
    return Response.json({ count, max_model_len: serverLimit,
      tokens: Array(invalidTokenizer ? 0 : count).fill(1) }, { status: tokenizeStatus });
  })('http://127.0.0.1:12345/v1/chat/completions', { method: 'POST', body });
  return { status: response.status, completions, tokenizations };
}

(async () => {
  const before = load(original), after = load(patched);
  assert.deepEqual(await exercise(before), { status: 400, completions: 0, tokenizations: 0 },
    'Original must reject the reasoning output budget');
  assert.deepEqual(await exercise(after), { status: 200, completions: 1, tokenizations: 1 });
  for (const output of [1, 1024, 8192]) assert.equal((await exercise(after, { output })).status, 200);
  assert.equal((await exercise(after, { output: 8192, count: 24576 })).status, 200, 'Exact context boundary');
  for (const options of [
    { output: 8193 }, { output: 0 }, { output: -1 }, { output: 1.5 }, { output: '8192' },
    { maxTokens: 0 }, { maxTokens: 1.5 }, { maxTokens: null }, { maxTokens: NaN },
    { maxTokens: Infinity }, { maxTokens: '8192' }, { output: 9000 },
    { output: 8192, count: 24577 }, { count: 100, serverLimit: 8200 },
    { count: 100, contextWindow: 8200 }, { count: 10, invalidTokenizer: true },
    { tokenizeStatus: 500 }, { truncate: 1024 }, { toolChoice: 'none' },
  ]) {
    const result = await exercise(after, options);
    assert.equal(result.status, 400, JSON.stringify(options));
    assert.equal(result.completions, 0, 'Invalid/overflowing requests must never reach completion');
  }
  console.log('nemotron-budget-runtime: original failing control, 8192 output, exact-limit boundary, overflow, '
    + 'invalid budgets, tokenizer failure, and no-truncation guards passed against installed code');
})().catch(error => { console.error(error); process.exitCode = 1; });
