'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { spawnSync } = require('node:child_process');
const { patchManagedNemotronContextClamp, patchRelease } = require('../integrations/openclaw/upgrade-runtime.cjs');

function checkReleasePatcher() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'snfx-upgrade-'));
  const directory = path.join(root, 'node_modules', '@openclaw', 'ai', 'dist');
  const simple = path.join(directory, 'provider-transport-turn-state-O5JWdUL4.mjs');
  const managed = path.join(directory, 'openai-completions-transport-BV-OXX85.mjs');
  const simpleSource = 'const client = { fetch: getAiTransportHost().buildModelFetch(model) };';
  const managedSource = `function createManagedCompletionsClient() {
  const client = { fetch: doneDetectingFetch, };
}
  if (maxTokenBudget.clampToModelMaxTokens && clampedMaxTokens !== void 0 && modelMaxTokens !== void 0 && clampedMaxTokens > modelMaxTokens) {
  clampedMaxTokens = modelMaxTokens;
}
const estimatedInputTokens = estimateOpenAICompletionsInputTokens(params);
const remainingBudget = Math.max(0, effectiveContextTokens - estimatedInputTokens - 1);
if (clampedMaxTokens > remainingBudget) {
  clampedMaxTokens = remainingBudget;
}`;
  try {
    fs.mkdirSync(directory, { recursive: true });
    fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ version: '2026.10.6' }));
    fs.writeFileSync(simple, simpleSource);
    fs.writeFileSync(managed, managedSource.replace('fetch: doneDetectingFetch,', 'fetch: missingAnchor,'));
    assert.throws(() => patchRelease(root), /anchor missing or ambiguous/);
    assert.equal(fs.readFileSync(simple, 'utf8'), simpleSource);
    const unwrappedManaged = fs.readFileSync(managed, 'utf8');
    assert.equal(fs.existsSync(path.join(directory, 'snfx-nemotron-exact-fetch.mjs')), false,
      'Do not install a context-clamp bypass unless the exact-token wrapper anchor exists');
    fs.writeFileSync(managed, managedSource.replace('if (clampedMaxTokens > remainingBudget) {', 'if (true) {'));
    assert.throws(() => patchRelease(root), /Expected unmodified/);
    assert.equal(fs.readFileSync(simple, 'utf8'), simpleSource,
      'Validate every native anchor before writing any patched client');
    assert.equal(fs.readFileSync(managed, 'utf8'), managedSource.replace(
      'if (clampedMaxTokens > remainingBudget) {', 'if (true) {'));
    fs.writeFileSync(managed, unwrappedManaged);
    fs.writeFileSync(managed, managedSource + managedSource);
    assert.throws(() => patchRelease(root), /anchor missing or ambiguous/);
    assert.equal(fs.readFileSync(simple, 'utf8'), simpleSource);
    fs.writeFileSync(managed, managedSource);
    patchRelease(root);
    assert.match(fs.readFileSync(simple, 'utf8'),
      /withNemotronExactBudget\(model, getAiTransportHost\(\).buildModelFetch\(model\)\)/);
    const patchedManaged = fs.readFileSync(managed, 'utf8');
    assert.match(patchedManaged,
      /withNemotronExactBudget\(model, doneDetectingFetch, baseFetch\)/);
    assert.match(patchedManaged,
      /clampedMaxTokens > remainingBudget && !\(policy\.mode === "managed" && model\.api === "openai-completions" && model\.provider === "vllm" && model\.id === "nemotron"\)/);
    assert.match(patchedManaged, /if \(maxTokenBudget\.clampToModelMaxTokens && clampedMaxTokens !== void 0 && modelMaxTokens !== void 0 && clampedMaxTokens > modelMaxTokens\) \{/,
      'The configured model output ceiling remains enforced');
    const condition = patchedManaged.match(/clampedMaxTokens > remainingBudget && !\(policy\.mode === "managed" && model\.api === "openai-completions" && model\.provider === "vllm" && model\.id === "nemotron"\)/)?.[0];
    assert.ok(condition, 'Managed-only bypass condition must be present');
    const shouldClamp = vm.compileFunction(`return (${condition});`,
      ['policy', 'model', 'clampedMaxTokens', 'remainingBudget']);
    assert.equal(shouldClamp({ mode: 'managed' },
      { api: 'openai-completions', provider: 'vllm', id: 'nemotron' }, 8192, 847), false,
    'Managed Nemotron keeps its configured output for the exact tokenizer');
    assert.equal(shouldClamp({ mode: 'direct' },
      { api: 'openai-completions', provider: 'vllm', id: 'nemotron' }, 8192, 847), true,
    'The managed bypass predicate does not cover direct mode');
    assert.equal(shouldClamp({ mode: 'managed' },
      { api: 'openai-completions', provider: 'other', id: 'nemotron' }, 8192, 847), true,
    'Other managed providers retain heuristic clamping');
    assert.equal(shouldClamp({ mode: 'managed' },
      { api: 'openai-completions', provider: 'vllm', id: 'other' }, 8192, 847), true,
    'Other vLLM models retain heuristic clamping');
    assert.equal(patchManagedNemotronContextClamp(managedSource).split('managed Nemotron exact-token guard').length, 2);
    for (const broken of [
      managedSource.replace('if (clampedMaxTokens > remainingBudget) {', 'if (true) {'),
      managedSource + managedSource,
      managedSource.replace('const estimatedInputTokens = estimateOpenAICompletionsInputTokens(params);', ''),
      managedSource.replace('if (maxTokenBudget.clampToModelMaxTokens && clampedMaxTokens !== void 0 && modelMaxTokens !== void 0 && clampedMaxTokens > modelMaxTokens) {', 'if (true) {'),
      patchedManaged,
    ]) assert.throws(() => patchManagedNemotronContextClamp(broken), /Expected unmodified/);
    assert.equal(fs.readFileSync(path.join(directory, 'snfx-nemotron-exact-fetch.mjs'), 'utf8'),
      fs.readFileSync(path.join(__dirname, '../integrations/openclaw/nemotron-exact-fetch.mjs'), 'utf8'));
    for (const file of [simple, managed, path.join(directory, 'snfx-nemotron-exact-fetch.mjs')]) {
      const syntax = spawnSync(process.execPath, ['--check', file], { encoding: 'utf8' });
      assert.equal(syntax.status, 0, `Patched compiled module must parse: ${syntax.stderr}`);
    }
    const patched = fs.readFileSync(simple, 'utf8');
    assert.throws(() => patchRelease(root), /already patched/);
    assert.equal(fs.readFileSync(simple, 'utf8'), patched);
    assert.equal(fs.readFileSync(managed, 'utf8'), patchedManaged);
    fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ version: '2026.10.7' }));
    assert.throws(() => patchRelease(root), /Only qualified OpenClaw/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

(async () => {
  checkReleasePatcher();
  const { withNemotronExactBudget } = await import('../integrations/openclaw/nemotron-exact-fetch.mjs');
  async function run({ count = 24576, output = 8192, invalid = false, truncated = false,
    requestInput = false } = {}) {
    let sent = 0;
    const model = { provider: 'vllm', api: 'openai-completions', id: 'nemotron',
      baseUrl: 'http://127.0.0.1:18000/v1', maxTokens: 8192, contextWindow: 32768 };
    const body = JSON.stringify({ model: 'nemotron', messages: [{ role: 'user', content: 'fixture' }],
      max_tokens: output, stream: true, tools: [{ type: 'function' }], chat_template_kwargs: { enable_thinking: true },
      ...(truncated ? { truncate_prompt_tokens: 100 } : {}) });
    const complete = async (input, init) => {
      sent++;
      assert.equal(input instanceof Request ? await input.text() : init.body, body);
      return Response.json({ ok: true });
    };
    const wrapper = withNemotronExactBudget(model, complete, async (url, init) => {
      assert.equal(url.pathname, '/tokenize');
      const payload = JSON.parse(init.body);
      assert.equal(payload.chat_template_kwargs.enable_thinking, true);
      assert.equal(payload.stream, false);
      assert.equal(payload.tools.length, 1);
      return Response.json({ count, max_model_len: 32768, tokens: Array(invalid ? 0 : count).fill(1) });
    });
    const url = model.baseUrl + '/chat/completions';
    const response = requestInput
      ? await wrapper(new Request(url, { method: 'POST', body }))
      : await wrapper(url, { method: 'POST', body });
    return { status: response.status, sent };
  }
  assert.deepEqual(await run(), { status: 200, sent: 1 });
  assert.deepEqual(await run({ requestInput: true }), { status: 200, sent: 1 });
  assert.deepEqual(await run({ count: 24481, output: 847 }), { status: 200, sent: 1 },
    'Fetch guard preserves an already-clamped request; it cannot recover the original budget');
  assert.deepEqual(await run({ count: 24481, output: 8192 }), { status: 200, sent: 1 },
    'Measured Keeper input fits the unchanged full output budget under exact tokenization');
  for (const options of [{ count: 24577 }, { output: 8193 }, { output: 0 }, { output: 1.5 },
    { invalid: true }, { truncated: true }]) {
    assert.deepEqual(await run(options), { status: 400, sent: 0 });
  }
  const fetch = () => {};
  assert.equal(withNemotronExactBudget({ provider: 'other' }, fetch), fetch);
  console.log('Nemotron exact fetch: exact boundary, unchanged thinking/tools, overflow and malformed/truncated controls passed.');
})().catch(error => { console.error(error); process.exitCode = 1; });
