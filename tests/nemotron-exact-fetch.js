'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { spawnSync } = require('node:child_process');
const { patchManagedNemotronContextClamp, patchRelease } = require('../integrations/openclaw/upgrade-runtime.cjs');
const { projectDeferredModelResult, patchDeferredResultProjection, ORIGINAL_MODEL_RESULT,
  exactDeferredSearchMatches, patchDeferredSearchExactOperation, ORIGINAL_SEARCH_EXACT } =
  require('../integrations/openclaw/deferred-result-projection.cjs');
const { resolveCompactionThinkingOverride, patchCompactionThinkingOverride,
  COMPACTION_APPLY_ANCHOR, COMPACTION_PREPARED_ANCHOR } =
  require('../integrations/openclaw/compaction-thinking-override.cjs');

const compactionSource = `import { t as applyExtraParamsToAgent } from "./extra-params-BInExJXO.mjs";
function prepare(params) {
  const providerThinkingLevel = mapThinkingLevelForProvider(params.thinkLevel, params.effectiveModel);
  const preparedRuntimeExtraParams = params.runtimePlan?.transport.resolveExtraParams({
    thinkingLevel: providerThinkingLevel,
    agentId: params.sessionAgentId,
    workspaceDir: params.effectiveWorkspace,
    model: params.effectiveModel
  });
\treturn {
\t\t${COMPACTION_APPLY_ANCHOR}
      ${COMPACTION_PREPARED_ANCHOR}
      auth: params.runtimePlan?.auth.selectedAuthMode ? {
        mode: params.runtimePlan.auth.selectedAuthMode,
        authFlow: params.runtimePlan.auth.selectedAuthFlow
      } : void 0,
      nativeWebSearchPolicyContext: { webSearchEnabled: false, runtimeToolAllowlist: [] }
    })
  };
}
`;

function checkCompactionThinkingOverride() {
  const kwargs = { enable_thinking: true, preserve_thinking: true, custom: 'retained' };
  const extras = { chat_template_kwargs: kwargs, temperature: 0.4, seed: 17 };
  const model = { api: 'openai-completions', provider: 'vllm',
    id: 'arbitrary-reasoning-model', reasoning: true, compat: { thinkingFormat: 'qwen-chat-template' } };
  const params = { thinkLevel: 'off', effectiveModel: model, config: {}, provider: model.provider,
    session: { agent: {} },
    modelId: model.id, sessionAgentId: 'fixture', effectiveWorkspace: '/fixture', agentDir: '/fixture/agent',
    runtimePlan: { auth: { selectedAuthMode: 'api-key', selectedAuthFlow: 'fixture' },
      transport: { resolveExtraParams: () => extras } } };
  const warnings = [];
  let preparations = 0;
  const bindings = {
    resolveOpenAICompletionsCompat: value => value.compat ?? {},
    normalizeProviderId: value => value?.trim().toLowerCase(),
    resolveOpenAIRequestReasoning: (_model, level) => ({ thinkingEnabled: level !== 'off' }),
    resolvePreparedExtraParams: value => {
      preparations++;
      assert.deepEqual(value, { cfg: params.config, provider: params.provider, modelId: params.modelId,
        thinkingLevel: 'off', agentId: params.sessionAgentId, workspaceDir: params.effectiveWorkspace,
        model, agentDir: params.agentDir, auth: { mode: 'api-key', authFlow: 'fixture' } });
      return extras;
    },
    resolveAliasedParamValue: (sources, keys) => {
      let value;
      for (const source of sources) for (const key of keys) if (source && Object.hasOwn(source, key)) {
        value = source[key];
        break;
      }
      return value;
    },
    sanitizeExtraParamsRecord: value => value,
    log: { warn: value => warnings.push(value) },
  };
  const helper = vm.compileFunction(`return (${resolveCompactionThinkingOverride.toString()});`,
    Object.keys(bindings))(...Object.values(bindings));
  const before = JSON.stringify({ params, extras });
  const off = helper(params, 'off', extras);
  assert.deepEqual(off.override, { chat_template_kwargs: { ...kwargs, enable_thinking: false } });
  assert.equal(off.preparedExtraParams, extras);
  assert.equal(preparations, 0, 'Reuse the already prepared native provider parameters');
  assert.deepEqual(helper(params, 'off'), off, 'Native fallback prepares the same parameters once');
  assert.equal(preparations, 1);
  for (const [level, mapped, candidate] of [
    ['low', 'low', model], ['high', 'high', model], [undefined, 'off', model],
    ['off', 'low', model], ['off', 'off', { ...model, reasoning: false }],
    ['off', 'off', { ...model, api: 'anthropic-messages' }],
    ['off', 'off', { ...model, compat: { thinkingFormat: 'qwen' } }],
    ['off', 'off', { ...model, provider: 'unknown', compat: undefined }],
    ['off', 'off', { ...model, thinkingLevelMap: { off: 'low' } }],
  ]) {
    assert.equal(helper({ ...params, provider: candidate.provider,
      thinkLevel: level, effectiveModel: candidate }, mapped), undefined);
    assert.equal(preparations, 1, 'Ineligible requests must not even prepare extra parameters');
  }
  assert.equal(helper({ ...params, provider: 'unknown' }, 'off', extras), undefined,
    'An unknown provider with even an explicit matching compatibility hint stays untouched');
  assert.equal(helper({ ...params, provider: 'ollama' }, 'off', extras), undefined);
  assert.equal(helper({ ...params, effectiveModel: { ...model, provider: 'other' } }, 'off', extras), undefined);
  const aliases = helper(params, 'off', { chatTemplateKwargs: kwargs,
    extraBody: { service_tier: 'fixture', chat_template_kwargs: { enable_thinking: true, custom: 42 } } });
  assert.deepEqual(aliases.override, {
    chat_template_kwargs: { ...kwargs, enable_thinking: false },
    extra_body: { service_tier: 'fixture', chat_template_kwargs: { enable_thinking: false, custom: 42 } },
  });
  assert.deepEqual(helper(params, 'off', {}).override, { chat_template_kwargs: { enable_thinking: false } });
  helper(params, 'off', { chat_template_kwargs: 'invalid' });
  assert.match(warnings[0], /ignoring invalid chat_template_kwargs/);
  assert.equal(JSON.stringify({ params, extras }), before, 'Never mutate configuration or prepared objects');
  const patched = patchCompactionThinkingOverride(compactionSource);
  const applyCalls = [];
  const compile = source => vm.compileFunction(
    source.replace(/^import .*;\n/gm, '') + '\nreturn prepare;',
    [...Object.keys(bindings), 'mapThinkingLevelForProvider', 'applyExtraParamsToAgent'])(
    ...Object.values(bindings), level => level, (...args) => {
      applyCalls.push(args);
      return { override: args[4], options: args[11] };
    });
  const original = compile(compactionSource);
  const changed = compile(patched);
  for (const level of ['low', 'high', undefined]) {
    const p = { ...params, thinkLevel: level };
    assert.equal(JSON.stringify(changed(p)), JSON.stringify(original(p)),
      'Summary on/default must stay byte-for-byte equivalent');
  }
  const unsupported = { ...params, provider: 'unknown',
    effectiveModel: { ...model, provider: 'unknown', compat: undefined } };
  assert.equal(JSON.stringify(changed(unsupported)), JSON.stringify(original(unsupported)));
  assert.deepEqual(changed(params).override, off.override);
  assert.deepEqual(applyCalls.at(-1)[11].nativeWebSearchPolicyContext,
    { webSearchEnabled: false, runtimeToolAllowlist: [] });
  assert.deepEqual(changed(params).options.auth, { mode: 'api-key', authFlow: 'fixture' });
  for (const broken of [patched, compactionSource + compactionSource,
    compactionSource.replace(COMPACTION_PREPARED_ANCHOR, ''),
    compactionSource.replace('modelId, void 0,', 'modelId, {},'),
    compactionSource.replace('const providerThinkingLevel =', 'let providerThinkingLevel =')]) {
    assert.throws(() => patchCompactionThinkingOverride(broken), /Expected unmodified/);
  }
}

const searchSource = `async function search(query, options) {
  const catalog = resolveCatalog(this.ctx);
  const limit = readToolSearchLimit(options?.limit, this.config);
  const entries = visibleCatalogEntries(catalog, options);
  const compactEntry = entry => entry.id;
  const spelling = query.trim();
  ${ORIGINAL_SEARCH_EXACT}
  if (limit === 1 && exactMatches.length === 1) return exactMatches.slice(0, limit).map(compactEntry);
  const index = getToolSearchLexicalIndex(catalog.entries, entries);
  const hits = scoreLexical(index, tokenizeQuery(query));
  const exactMatchSet = new Set(exactMatches);
  const exactEntries = exactMatches.filter((entry) => !hits.some((hit) => entries[hit.value] === entry));
  const remaining = limit - exactEntries.length;
  const ranked = remaining > 0 ? sortAndLimitBy(hits, remaining, (a, b) =>
    Number(exactMatchSet.has(entries[b.value])) - Number(exactMatchSet.has(entries[a.value]))
    || Number(b.matchedLiteral) - Number(a.matchedLiteral) || b.score - a.score
    || entries[a.value].id.localeCompare(entries[b.value].id)).map((hit) => entries[hit.value]) : [];
  return [...exactEntries, ...ranked].slice(0, limit).map(compactEntry);
}`;

const deferredSource = `async function invoke(callResult, formatToolSearchControlResult,
    copyInternalToolResultState, resolveToolResultFailureKind) {
  const images = callResult.result.content.filter((block) => block.type === "image");
  ${ORIGINAL_MODEL_RESULT}
  const controlResult = formatToolSearchControlResult({ tool: callResult.tool, result: modelResult }, { images });
  const failureKind = resolveToolResultFailureKind(callResult.result);
  return copyInternalToolResultState(controlResult, {
    ...controlResult,
    details: failureKind ? { ...callResult, status: failureKind } : callResult
  });
}
${searchSource}`;

async function checkDeferredSearch() {
  const entry = (server, name, operation = 'tool') => ({
    id: `${server}__${name}`, name: `${server}__${name}`, source: 'mcp',
    mcp: { toolName: name, operation },
  });
  const listing = entry('homeassistant', 'ha_list_services');
  const call = entry('homeassistant', 'ha_call_service');
  const alternate = entry('alternate', 'ha_call_service');
  const hidden = entry('hidden', 'ha_call_service');
  const pseudo = entry('pseudo', 'ha_call_service', 'prompts_get');
  const entries = [listing, call, alternate, pseudo];
  const parameters = {
    resolveCatalog: () => ({ entries: [...entries, hidden] }),
    readToolSearchLimit: limit => limit || 4,
    visibleCatalogEntries: () => entries,
    getToolSearchLexicalIndex: (_all, visible) => visible,
    scoreLexical: visible => visible.map((_entry, value) => ({ value, matchedLiteral: true, score: 100 - value })),
    tokenizeQuery: value => value,
    sortAndLimitBy: (hits, limit, compare) => hits.toSorted(compare).slice(0, limit),
  };
  const build = source => vm.compileFunction(`${source}\nreturn search;`, Object.keys(parameters))(...Object.values(parameters));
  const original = build(searchSource);
  assert.deepEqual(await original('ha_call_service'), entries.map(entry => entry.id),
    'CONTROL: lexical description mentions can outrank the actual namespaced MCP operation');
  const patched = patchDeferredSearchExactOperation(searchSource);
  const search = build(patched);
  assert.deepEqual(await search('ha_call_service'), [call.id, alternate.id, listing.id, pseudo.id]);
  assert.equal((await search('  HA_CALL_SERVICE  '))[0], call.id);
  assert.deepEqual(await search(call.id, { limit: 1 }), [call.id]);
  assert.deepEqual(await search('service overview'), await original('service overview'));
  assert.equal((await search('ha_call_service')).includes(hidden.id), false, 'Invisible tools remain invisible');
  assert.deepEqual(exactDeferredSearchMatches(entries, 'ha_call_service'), [call, alternate],
    'Ambiguous operation aliases retain all visible servers; search never resolves execution aliases');
  const native = { id: 'native:ha_call_service', name: 'ha_call_service', source: 'openclaw' };
  assert.deepEqual(exactDeferredSearchMatches([...entries, native], 'ha_call_service'), [native],
    'Existing exact native tool name keeps precedence over MCP aliases');
  assert.deepEqual(exactDeferredSearchMatches(entries, 'ha_call_service(domain="light")'), []);
  for (const broken of [patched, searchSource + searchSource,
    searchSource.replace(ORIGINAL_SEARCH_EXACT, ''),
    searchSource.replace('visibleCatalogEntries(catalog, options)', 'catalog.entries')]) {
    assert.throws(() => patchDeferredSearchExactOperation(broken), /Expected unmodified/);
  }
}

async function checkDeferredProjection() {
  const details = { records: [{ id: 'record-1', source: 'fixture', status: 'unresolved',
    observed_at: '2026-10-24T19:08:00Z', text: 'All source content retained' }],
  range: { from: '2026-10-23', to: '2026-10-24' }, truncated: true,
  nextOffset: 2, unavailable: ['calendar'], provenance: { sessionKey: 'fixture-session' } };
  const result = { content: [{ type: 'text', text: JSON.stringify(details) }], details,
    isError: true, terminate: false, errorCode: 'source-partial' };
  const original = JSON.stringify(result);
  const projected = projectDeferredModelResult(result);
  assert.notEqual(projected, result);
  assert.equal(Object.hasOwn(projected, 'details'), false);
  assert.deepEqual(JSON.parse(projected.content[0].text), details);
  assert.equal(projected.isError, true);
  assert.equal(projected.terminate, false);
  assert.equal(projected.errorCode, 'source-partial');
  assert.equal(JSON.stringify(result), original);
  const sparse = Array(2);
  sparse.extra = 1;
  sparse.other = 2;
  const cycle = {};
  cycle.self = cycle;
  const getter = Object.defineProperty({}, 'source', { enumerable: true,
    get() { throw new Error('Must not execute getter to deduplicate'); } });
  const jsonHook = { toJSON() { throw new Error('Must not execute toJSON'); } };
  for (const nonJson of [cycle, sparse, getter, jsonHook, new Date(), { value: undefined },
    { value: Infinity }, { value: NaN }, { value: BigInt(1) }, { [Symbol('source')]: 'hidden' }]) {
    const input = { ...result, details: nonJson };
    assert.equal(projectDeferredModelResult(input), input);
  }
  for (const input of [
    { ...result, details: { ...details, extra: 'Unrepresented provenance must survive' } },
    { ...result, content: [{ type: 'text', text: 'Summary, not identical source records' }] },
    { ...result, content: [...result.content, { type: 'image', data: 'fixture' }] },
    { ...result, content: [...result.content, { type: 'text', text: 'Range truncated' }] },
    { ...result, content: [{ type: 'text', text: JSON.stringify(details, null, 2) }] },
    { ...result, details: null }, { content: result.content }, null,
  ]) assert.equal(projectDeferredModelResult(input), input);
  const array = [details, 'unchanged'];
  assert.deepEqual(JSON.parse(projectDeferredModelResult({
    content: [{ type: 'text', text: JSON.stringify(array) }], details: array,
  }).content[0].text), array);
  const patched = patchDeferredResultProjection(deferredSource);
  const invoke = vm.compileFunction(`${patched}\nreturn invoke;`)();
  for (const failure of [undefined, 'error']) {
    const raw = { tool: { id: 'fixture' }, result };
    const wrapped = await invoke(raw,
      value => ({ content: [{ type: 'text', text: JSON.stringify(value, null, 2) }] }),
      (_from, value) => value, () => failure);
    assert.deepEqual(JSON.parse(wrapped.content[0].text).result, projected);
    assert.equal(wrapped.details.result, result, 'Original native receipt/UI details retained');
    if (failure) assert.equal(wrapped.details.status, failure, 'Native failure classification retained');
  }
  const image = { type: 'image', data: 'fixture-image', mimeType: 'image/png' };
  const imageResult = { ...result, content: [...result.content, image] };
  let projectedImages;
  const imageWrapped = await invoke({ tool: { id: 'fixture-image' }, result: imageResult },
    (value, options) => {
      projectedImages = options.images;
      return { content: [{ type: 'text', text: JSON.stringify(value) }] };
    }, (_from, value) => value, () => undefined);
  assert.deepEqual(projectedImages, [image], 'Native separate image channel retained');
  assert.equal(imageWrapped.details.result, imageResult, 'Native image result custody retained');
  assert.deepEqual(JSON.parse(JSON.parse(imageWrapped.content[0].text).result.content[0].text), details);
  for (const drift of [patched, deferredSource + deferredSource,
    deferredSource.replace('result: modelResult', 'result: other'),
    deferredSource.replace('details: failureKind ? {', 'details: {'),
    deferredSource.replace('} : callResult', '} : other'),
    deferredSource.replace(ORIGINAL_MODEL_RESULT, 'const modelResult = callResult.result;')]) {
    assert.throws(() => patchDeferredResultProjection(drift), /Expected unmodified/);
  }
}

function checkReleasePatcher() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'snfx-upgrade-'));
  const directory = path.join(root, 'node_modules', '@openclaw', 'ai', 'dist');
  const simple = path.join(directory, 'provider-transport-turn-state-O5JWdUL4.mjs');
  const managed = path.join(directory, 'openai-completions-transport-BV-OXX85.mjs');
  const deferred = path.join(root, 'dist', 'tool-search-D_s5U4af.mjs');
  const compaction = path.join(root, 'dist', 'compact-CtMGhqaR.mjs');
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
    fs.mkdirSync(path.dirname(deferred), { recursive: true });
    fs.writeFileSync(deferred, deferredSource);
    fs.writeFileSync(compaction, compactionSource);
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
    fs.writeFileSync(deferred, deferredSource.replace('result: modelResult', 'result: missing'));
    assert.throws(() => patchRelease(root), /Expected unmodified/);
    assert.equal(fs.readFileSync(simple, 'utf8'), simpleSource);
    assert.equal(fs.readFileSync(managed, 'utf8'), managedSource);
    fs.writeFileSync(deferred, deferredSource.replace(ORIGINAL_SEARCH_EXACT, 'const exactMatches = [];'));
    assert.throws(() => patchRelease(root), /deferred search ranking/);
    assert.equal(fs.readFileSync(simple, 'utf8'), simpleSource);
    assert.equal(fs.readFileSync(managed, 'utf8'), managedSource);
    assert.equal(fs.readFileSync(compaction, 'utf8'), compactionSource);
    assert.equal(fs.existsSync(path.join(directory, 'snfx-nemotron-exact-fetch.mjs')), false,
      'Missing search-ranking anchors must prevent every release write');
    fs.writeFileSync(deferred, deferredSource);
    fs.writeFileSync(compaction, compactionSource.replace(COMPACTION_PREPARED_ANCHOR, ''));
    assert.throws(() => patchRelease(root), /Expected unmodified/);
    assert.equal(fs.readFileSync(simple, 'utf8'), simpleSource);
    assert.equal(fs.readFileSync(managed, 'utf8'), managedSource);
    assert.equal(fs.readFileSync(deferred, 'utf8'), deferredSource);
    fs.writeFileSync(compaction, compactionSource);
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
    assert.equal(fs.readFileSync(deferred, 'utf8'),
      patchDeferredSearchExactOperation(patchDeferredResultProjection(deferredSource)));
    assert.equal(fs.readFileSync(compaction, 'utf8'), patchCompactionThinkingOverride(compactionSource));
    for (const file of [simple, managed, deferred, compaction, path.join(directory, 'snfx-nemotron-exact-fetch.mjs')]) {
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
  checkCompactionThinkingOverride();
  await checkDeferredSearch();
  await checkDeferredProjection();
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
  console.log('Native deferred projection: lossless JSON, nonidentical/adversarial/image/error/receipt and drift controls passed.');
  console.log('Native discovery: exact MCP operation, native ID precedence, visibility, ambiguity and drift controls passed.');
  console.log('Native compaction: explicit off precedence, unchanged on/default/unknown-provider and anchor controls passed.');
  console.log('Nemotron exact fetch: exact boundary, unchanged thinking/tools, overflow and malformed/truncated controls passed.');
})().catch(error => { console.error(error); process.exitCode = 1; });
