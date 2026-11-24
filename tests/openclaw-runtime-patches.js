'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');
const { spawnSync } = require('node:child_process');
const { patchRelease: patchQualifiedRelease, prepareCandidateRelease } =
  require('../integrations/openclaw/upgrade-runtime.cjs');
const { VERSION: OPENCLAW_2026_11_2, INPUTS: OPENCLAW_2026_11_2_INPUTS,
  SUPPORT: OPENCLAW_2026_11_2_SUPPORT, OUTPUTS: OPENCLAW_2026_11_2_OUTPUTS,
  prepareOpenClaw2026112Patch } = require('../integrations/openclaw/openclaw-2026.11.2.cjs');
const candidate2026113 = require('../integrations/openclaw/openclaw-2026.11.3.cjs');
const { patchBrowserDashboardScopes, ORIGINAL_DASHBOARD_SCOPES, BROWSER_SCOPE_INPUTS,
  BROWSER_SCOPE_INPUTS_2026_11_3, prepareBrowserDashboardScopePatch2026113 } =
  require('../integrations/openclaw/browser-dashboard-scopes.cjs');
const { ORIGINAL: ORIGINAL_CONTEXT_PRESSURE, FORWARD_ANCHOR: CONTEXT_PRESSURE_FORWARD, transformContextPressureBoundary,
  patchContextPressureBoundary } = require('../integrations/openclaw/context-pressure-boundary.cjs');
const { projectDeferredModelResult, patchDeferredResultProjection, ORIGINAL_MODEL_RESULT,
  patchDeferredResultProjection2026111, OPENCLAW_2026_11_1_MODEL_RESULT,
  transformDeferredResultProjection2026111, patchDeferredSearchExactOperation2026111,
  patchUnknownDirectToolRecovery2026111,
  exactDeferredSearchMatches, patchDeferredSearchExactOperation, ORIGINAL_SEARCH_EXACT,
  patchUnknownDirectToolRecovery, ORIGINAL_UNKNOWN_DIRECT_TOOL, ORIGINAL_ADMISSION_RESOLUTION } =
  require('../integrations/openclaw/deferred-result-projection.cjs');
const { CANDIDATE_2026_11_1: TERMINAL_CANDIDATE_2026_11_1, prepareDurableTerminalPatch2026111 } =
  require('../integrations/openclaw/durable-terminal-receipts.cjs');
const { CANDIDATE_2026_11_1: AUTHORITY_CANDIDATE_2026_11_1, prepareAgentRunAuthorityPatch2026111 } =
  require('../integrations/openclaw/agent-run-authority.cjs');
const { CANDIDATE_2026_11_1: CONTINUATION_CANDIDATE_2026_11_1,
  prepareNativeContinuationProducerPatch2026111 } =
  require('../integrations/openclaw/native-continuation-producer.cjs');
const { CANDIDATE_2026_11_1: JOURNAL_CANDIDATE_2026_11_1,
  prepareNativeContinuityJournalPatch2026111 } =
  require('../integrations/openclaw/native-continuity-journal-patch.cjs');
const { CANDIDATE_2026_11_1: RESET_CANDIDATE_2026_11_1,
  prepareNativeContinuityResetPatch2026111 } =
  require('../integrations/openclaw/native-continuation-reset.cjs');
const { CANDIDATE_2026_11_1: MAINTENANCE_CANDIDATE_2026_11_1,
  prepareMaintenanceConfigPatch2026111 } =
  require('../integrations/openclaw/maintenance-config.cjs');
const { resolveCompactionThinkingOverride, patchCompactionThinkingOverride,
  patchCompactionThinkingOverride2026111,
  transformCompactionThinkingOverride2026111,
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
  const compactionSource2026111 = compactionSource
    .replace('import { t as applyExtraParamsToAgent } from "./extra-params-BInExJXO.mjs";',
      'import { t as applyExtraParamsToAgent } from "./extra-params--B6gQSPZ.mjs";')
    .replace(COMPACTION_PREPARED_ANCHOR,
      'modelCallUrgency: params.modelCallUrgency,\n      ' + COMPACTION_PREPARED_ANCHOR);
  const patched2026111 = transformCompactionThinkingOverride2026111(compactionSource2026111);
  assert.throws(() => patchCompactionThinkingOverride2026111(compactionSource2026111),
    /Unqualified OpenClaw 2026\.11\.1 compaction bundle/);
  const original2026111 = compile(compactionSource2026111);
  const changed2026111 = compile(patched2026111);
  assert.deepEqual(changed2026111(params).override, off.override,
    'OpenClaw 2026.11.1 summary compaction keeps thinking disabled');
  for (const broken of [
    patched2026111,
    compactionSource2026111 + compactionSource2026111,
    compactionSource2026111.replace('modelCallUrgency: params.modelCallUrgency,', ''),
    compactionSource2026111.replace('from "./extra-params--B6gQSPZ.mjs";', 'from "./unknown.mjs";'),
  ]) assert.throws(() => transformCompactionThinkingOverride2026111(broken), /Expected unmodified/);
  for (const level of ['low', 'high', undefined]) {
    const p = { ...params, thinkLevel: level };
    assert.equal(JSON.stringify(changed(p)), JSON.stringify(original(p)),
      'Summary on/default must stay byte-for-byte equivalent');
    assert.equal(JSON.stringify(changed2026111(p)), JSON.stringify(original2026111(p)),
      'OpenClaw 2026.11.1 summary on/default stay byte-for-byte equivalent');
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

const admissionSource = `async function resolveToolCallTool(batch, toolCall) {
  try {
    let tool = batch.currentContext.tools?.find((t) => t.name === toolCall.name);
    if (!tool) {
      const resolvedTool = await batch.config.resolveDeferredTool?.({ toolCall });
      tool = resolvedTool;
    }
    return { kind: "resolved", tool };
  } catch (error) {
    return { kind: "error", error };
  }
}
async function prepareToolCall() {}
${ORIGINAL_ADMISSION_RESOLUTION}
  let preparedToolCall;
  try {
    const preparedArguments = tool.prepareArguments ? tool.prepareArguments(toolCall.arguments) : toolCall.arguments;
    preparedToolCall = { ...toolCall, arguments: preparedArguments };
  } catch (error) {
    return immediateToolCallError(coerceErrorMessage(error));
  }
  let validatedArgs;
  try {
    validatedArgs = validateToolArguments(tool, preparedToolCall);
  } catch (error) {
    return { ...immediateToolCallError(coerceErrorMessage(error)), errorKind: "argument-validation" };
  }
  return { kind: "prepared", toolCall, tool, args: validatedArgs };
}
async function prepareToolCallExecution() {}`;

async function checkUnknownDirectToolRecovery(source = admissionSource) {
  const patched = patchUnknownDirectToolRecovery(source);
  if (source === admissionSource) {
    assert.throws(() => patchUnknownDirectToolRecovery2026111(source),
      /Unqualified OpenClaw 2026\.11\.1 agent-core bundle/);
  }
  const region = (text, start, end) => {
    const a = text.indexOf(start), z = text.indexOf(end, a);
    assert.ok(a >= 0 && z > a, 'Native admission extraction anchors must exist');
    return text.slice(a, z);
  };
  let executions = 0, validations = 0;
  const immediateToolCallError = message => ({
    kind: 'immediate', result: { content: [{ type: 'text', text: message }], details: {} }, isError: true,
  });
  const compile = text => vm.compileFunction(
    (text.startsWith('function unknownDirectToolRecoveryMessage')
      ? text.slice(0, text.indexOf('\n}') + 3) + '\n' : '')
    + region(text, 'async function resolveToolCallTool(', '\nasync function prepareToolCall(')
    + region(text, 'async function validateToolCallForBatchAdmission(', '\nasync function prepareToolCallExecution(')
    + '\nreturn validateToolCallForBatchAdmission;',
    ['immediateToolCallError', 'coerceErrorMessage', 'validateToolArguments'])(
    immediateToolCallError, error => error.message, (_tool, call) => {
      validations++;
      if (call.arguments?.invalid) throw new Error('fixture invalid arguments');
      return call.arguments;
    });
  const original = compile(source), changed = compile(patched);
  const trio = ['tool_search', 'tool_describe', 'tool_call'].map(name => ({
    name, execute: () => { executions++; },
  }));
  const batch = (tools = trio, config = {}, signal) => ({
    resolved: new Map(), currentContext: { tools }, config, signal,
  });
  const call = { name: 'web_fetch', arguments: { url: 'https://example.com' } };
  const before = JSON.stringify(call);
  const rejected = await changed(batch(), call);
  assert.equal(rejected.kind, 'immediate');
  assert.equal(rejected.isError, true);
  assert.match(rejected.result.content[0].text, /^Tool web_fetch not found\. Use tool_search/);
  assert.match(rejected.result.content[0].text, /tool_describe.*tool_call\(\{id, args\}\).*This call did not execute a tool/);
  assert.equal(validations, 0, 'Unknown calls never reach argument validation');
  for (const missing of trio) {
    const tools = trio.filter(tool => tool !== missing);
    assert.deepEqual(await changed(batch(tools), call), await original(batch(tools), call),
      `Missing ${missing.name} must leave the error unchanged`);
  }
  for (const [tools, config, signal] of [
    [[], {}, undefined], [trio, { resolveDeferredTool: () => undefined }, undefined],
    [trio, {}, { aborted: true }],
    [trio, { resolveDeferredTool: () => { throw new Error('resolver failure'); } }, undefined],
  ]) assert.deepEqual(await changed(batch(tools, config, signal), call),
    await original(batch(tools, config, signal), call));
  for (const arguments_ of [{ id: 'fixture', args: {} }, { invalid: true }]) {
    const declared = { name: 'tool_call', arguments: arguments_ };
    assert.deepEqual(await changed(batch(), declared), await original(batch(), declared),
      'Declared admission and invalid-argument guards stay unchanged');
  }
  const hydrated = { name: 'web_fetch', execute: () => { executions++; } };
  assert.deepEqual(await changed(batch([...trio, hydrated]), call),
    await original(batch([...trio, hydrated]), call), 'An already declared concrete tool stays unchanged');
  const directory = { resolveDeferredTool: () => hydrated };
  assert.deepEqual(await changed(batch(trio, directory), call), await original(batch(trio, directory), call));
  assert.equal(executions, 0, 'Neither rejection nor admission controls execute any tool');
  assert.equal(JSON.stringify(call), before);
  const syntax = spawnSync(process.execPath, ['--check', '--input-type=module'], {
    input: patched, encoding: 'utf8',
  });
  assert.equal(syntax.status, 0, `Complete patched native module must parse: ${syntax.stderr}`);
  for (const broken of [patched, source + source,
    source.replace(ORIGINAL_UNKNOWN_DIRECT_TOOL, ''),
    source.replace('const tool = resolution.tool;', 'const tool = missing;'),
    source.replace('const resolvedTool = await batch.config.resolveDeferredTool?.({', ''),
    source.replace('validatedArgs = validateToolArguments(tool, preparedToolCall);', '')]) {
    assert.throws(() => patchUnknownDirectToolRecovery(broken), /unknown direct tool admission/);
  }
}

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
  const deferredSource2026111 = `async function invoke(inputResult, formatToolSearchControlResult,
    copyInternalToolResultState, resolveToolResultFailureKind) {
  const call = { id: 'fixture' };
  const runtime = { call: async () => inputResult };
  const callResult = await runtime.call(call.id, call.input, {});
${OPENCLAW_2026_11_1_MODEL_RESULT}
  const controlResult = formatToolSearchControlResult({ tool: callResult.tool, result: modelResult }, { images });
  const failureKind = resolveToolResultFailureKind(callResult.result);
  return copyInternalToolResultState(controlResult, {
    ...controlResult,
    details: failureKind ? { ...callResult, status: failureKind } : callResult
  });
}`;
  const patched2026111 = transformDeferredResultProjection2026111(deferredSource2026111);
  assert.throws(() => patchDeferredResultProjection2026111(deferredSource2026111),
    /Unqualified OpenClaw 2026\.11\.1 tool-search bundle/);
  assert.throws(() => patchDeferredSearchExactOperation2026111(deferredSource2026111),
    /Unqualified OpenClaw 2026\.11\.1 tool-search bundle/);
  const invoke2026111 = vm.compileFunction(`${patched2026111}\nreturn invoke;`)();
  for (const candidateDetails of [details, { ...details, unrepresented: 'keep this metadata' }]) {
    const candidateResult = { content: [{ type: 'text', text: JSON.stringify(details) }], details: candidateDetails,
      isError: true };
    const candidateWrapped = await invoke2026111({ tool: { id: 'candidate' }, result: candidateResult },
      value => ({ content: [{ type: 'text', text: JSON.stringify(value) }] }),
      (_from, value) => value, () => undefined);
    const candidateProjection = JSON.parse(candidateWrapped.content[0].text).result;
    if (candidateDetails === details) assert.equal(Object.hasOwn(candidateProjection, 'details'), false);
    else assert.deepEqual(candidateProjection.details, candidateDetails,
      'OpenClaw 2026.11.1 preserves details not represented verbatim in text');
  }
  const candidateImage = { type: 'image', data: 'candidate-image' };
  let candidateImages;
  await invoke2026111({ tool: { id: 'candidate-image' },
    result: { ...result, content: [...result.content, candidateImage] } },
  (value, options) => {
    candidateImages = options.images;
    return { content: [{ type: 'text', text: JSON.stringify(value) }] };
  }, (_from, value) => value, () => undefined);
  assert.deepEqual(candidateImages, [candidateImage],
    'OpenClaw 2026.11.1 retains images in the separate control result channel');
  for (const broken of [patched2026111, deferredSource2026111 + deferredSource2026111,
    deferredSource2026111.replace('details: failureKind ? {', 'details: {'),
    deferredSource2026111.replace(OPENCLAW_2026_11_1_MODEL_RESULT, ''),
    deferredSource2026111.replace('result: modelResult', 'result: other')]) {
    assert.throws(() => transformDeferredResultProjection2026111(broken), /Expected unmodified/);
  }
  for (const drift of [patched, deferredSource + deferredSource,
    deferredSource.replace('result: modelResult', 'result: other'),
    deferredSource.replace('details: failureKind ? {', 'details: {'),
    deferredSource.replace('} : callResult', '} : other'),
    deferredSource.replace(ORIGINAL_MODEL_RESULT, 'const modelResult = callResult.result;')]) {
    assert.throws(() => patchDeferredResultProjection(drift), /Expected unmodified/);
  }
}

function checkBrowserDashboardScopes() {
  const source = patchBrowserDashboardScopes(ORIGINAL_DASHBOARD_SCOPES)
    .replaceAll(' as const', '');
  const select = vm.compileFunction(source + '\nreturn { sessionScoped, dashboardScopes };',
    ['opts', 'operatorScopes']);
  const session = { agentSessionKey: 'agent:fixture:owned' };
  const cases = [
    [undefined, 'operator.write'],
    [['operator.admin'], 'operator.write'],
    [['operator.write'], 'operator.write'],
    [['operator.sessions.write'], 'operator.sessions.write'],
    [['operator.write', 'operator.sessions.write'], 'operator.write'],
    [['operator.read'], 'operator.write'],
  ];
  const compiled = BROWSER_SCOPE_INPUTS[1], worker = BROWSER_SCOPE_INPUTS[2];
  const compiledSelect = vm.compileFunction(patchBrowserDashboardScopes(compiled.before, compiled)
    + '\nreturn { sessionScoped, dashboardScopes };', ['opts', 'operatorScopes']);
  const workerSelect = vm.compileFunction(patchBrowserDashboardScopes(worker.before, worker)
    + '\nreturn { sessionScoped: i, dashboardScopes: u };', ['e', 'Qt']);
  const candidateWorker = BROWSER_SCOPE_INPUTS_2026_11_3[2];
  const candidateWorkerSelect = vm.compileFunction(
    patchBrowserDashboardScopes(candidateWorker.before, candidateWorker)
      + '\nreturn { sessionScoped: i, dashboardScopes: u };', ['e', 'Kt']);
  for (const [hint, expected] of cases) {
    for (const result of [select(session, hint), compiledSelect(session, hint),
      workerSelect(session, () => hint), candidateWorkerSelect(session, () => hint)]) {
      assert.equal(result.sessionScoped, true);
      assert.deepEqual(result.dashboardScopes, [expected]);
      assert(!result.dashboardScopes.includes('operator.admin'),
        'A missing hint must not switch a session dashboard to host administration');
    }
  }
  assert.equal(select(undefined, undefined).sessionScoped, false);
  assert.throws(() => patchBrowserDashboardScopes(source), /one unmodified/);
  assert.throws(() => patchBrowserDashboardScopes(ORIGINAL_DASHBOARD_SCOPES.repeat(2)), /one unmodified/);
  const broken = vm.compileFunction(ORIGINAL_DASHBOARD_SCOPES.replaceAll(' as const', '')
    + '\nreturn { sessionScoped, dashboardScopes };', ['opts', 'operatorScopes']);
  assert.equal(broken(session, undefined).sessionScoped, false,
    'Negative control reproduces the original host/Admin fallback');
}

function checkReleasePatcher() {
  const patcherFile = require.resolve('../integrations/openclaw/upgrade-runtime.cjs');
  const patcherRequire = createRequire(patcherFile);
  const owners = {
    './durable-terminal-receipts.cjs': ['prepareDurableTerminalPatch', 'terminal'],
    './agent-run-authority.cjs': ['prepareAgentRunAuthorityPatch', 'authority'],
    './native-continuation-producer.cjs': ['prepareNativeContinuationProducerPatch', 'producer'],
    './native-continuity-journal-patch.cjs': ['prepareNativeContinuityJournalPatch', 'journal'],
    './native-continuation-reset.cjs': ['prepareNativeContinuityResetPatch', 'reset'],
    './maintenance-config.cjs': ['prepareMaintenanceConfigPatch', 'maintenance'],
    './browser-dashboard-scopes.cjs': ['prepareBrowserDashboardScopePatch', 'browser'],
    './context-pressure-boundary.cjs': ['prepareContextPressurePatch', 'pressure'],
  };
  let unavailable;
  const patchRelease = vm.compileFunction(fs.readFileSync(patcherFile, 'utf8')
    + '\nreturn module.exports.patchRelease;', ['require', 'module'])(
    name => Object.hasOwn(owners, name) ? {
      [owners[name][0]]: (root, staged) => {
        const phase = owners[name][1];
        if (unavailable === phase) throw new Error(`Synthetic ${phase} preparation unavailable`);
        const content = `export const ${phase} = true;`;
        const outputs = [[path.join(root, 'dist', `synthetic-${phase}.mjs`), content]];
        const caller = path.join(root, 'dist', 'synthetic-caller.mjs');
        if (phase === 'authority') outputs.push([caller, content]);
        if (phase === 'producer') {
          assert.equal(staged.find(([file]) => file === caller)?.[1], 'export const authority = true;');
          outputs.push([caller, 'export const authority = true;\n' + content]);
        }
        return outputs;
      },
    } : patcherRequire(name), { exports: {} });
  const root = fs.mkdtempSync(path.join(__dirname, '.runtime-patches-'));
  const directory = path.join(root, 'node_modules', '@openclaw', 'ai', 'dist');
  const transports = ['provider-transport-turn-state-O5JWdUL4.mjs', 'openai-completions-transport-BV-OXX85.mjs'];
  const nativeTransport = 'export const nativeClamp = (output, remaining) => Math.min(output, remaining);';
  const inputs = [
    ['tool-search-D_s5U4af.mjs', deferredSource],
    ['compact-CtMGhqaR.mjs', compactionSource],
    ['agent-core-CTKWI3oI.mjs', admissionSource],
  ];
  try {
    fs.mkdirSync(directory, { recursive: true });
    fs.mkdirSync(path.join(root, 'dist'));
    fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ version: '2026.10.6' }));
    for (const name of transports) fs.writeFileSync(path.join(directory, name), nativeTransport);
    for (const [name, content] of inputs) fs.writeFileSync(path.join(root, 'dist', name), content);
    const assertUntouched = () => {
      for (const name of transports) assert.equal(fs.readFileSync(path.join(directory, name), 'utf8'), nativeTransport);
      for (const [name, content] of inputs) assert.equal(fs.readFileSync(path.join(root, 'dist', name), 'utf8'), content);
      assert.deepEqual(fs.readdirSync(path.join(root, 'dist')).sort(), inputs.map(([name]) => name).sort(),
        'Failed preflight must not write staged native owners or leave scratch files');
    };
    for (const [name, source, broken, error] of [
      [inputs[0][0], deferredSource, deferredSource.replace('result: modelResult', 'result: missing'), /Expected unmodified/],
      [inputs[0][0], deferredSource, deferredSource.replace(ORIGINAL_SEARCH_EXACT, 'const exactMatches = [];'), /deferred search ranking/],
      [inputs[1][0], compactionSource, compactionSource.replace(COMPACTION_PREPARED_ANCHOR, ''), /Expected unmodified/],
      [inputs[2][0], admissionSource, admissionSource.replace(ORIGINAL_UNKNOWN_DIRECT_TOOL, ''), /unknown direct tool admission/],
    ]) {
      const file = path.join(root, 'dist', name);
      fs.writeFileSync(file, broken);
      assert.throws(() => patchRelease(root), error);
      assert.equal(fs.readFileSync(file, 'utf8'), broken);
      fs.writeFileSync(file, source);
      assertUntouched();
    }
    assert.throws(() => patchQualifiedRelease(root),
      error => error.code === 'ENOENT' && error.path.endsWith('agent-job-DnnZJ7iX.mjs'),
      'The real patcher refuses synthetic, unqualified terminal owners');
    assertUntouched();
    for (const [, phase] of Object.values(owners)) {
      unavailable = phase;
      assert.throws(() => patchRelease(root), new RegExp(`Synthetic ${phase} preparation unavailable`));
      assertUntouched();
    }
    unavailable = undefined;
    patchRelease(root);
    assert.equal(fs.readFileSync(path.join(root, 'dist', 'synthetic-caller.mjs'), 'utf8'),
      'export const authority = true;\nexport const producer = true;',
      'Overlapping caller patches retain authority plus continuity');
    for (const [, phase] of Object.values(owners)) {
      const file = path.join(root, 'dist', `synthetic-${phase}.mjs`);
      assert.equal(fs.readFileSync(file, 'utf8'), `export const ${phase} = true;`);
      if (process.platform !== 'win32') {
        assert.equal(fs.statSync(file).mode & 0o777, 0o644);
        assert.equal(fs.statSync(file).uid, fs.statSync(path.dirname(file)).uid);
        assert.equal(fs.statSync(file).gid, fs.statSync(path.dirname(file)).gid);
      }
    }
    const expected = [
      patchDeferredSearchExactOperation(patchDeferredResultProjection(deferredSource)),
      patchCompactionThinkingOverride(compactionSource), patchUnknownDirectToolRecovery(admissionSource),
    ];
    for (const [index, [name]] of inputs.entries()) {
      const file = path.join(root, 'dist', name);
      assert.equal(fs.readFileSync(file, 'utf8'), expected[index]);
      const syntax = spawnSync(process.execPath, ['--check', file], { encoding: 'utf8' });
      assert.equal(syntax.status, 0, `Patched compiled module must parse: ${syntax.stderr}`);
    }
    assert.deepEqual(fs.readdirSync(directory).sort(), transports.toSorted(),
      'Generic runtime patches do not install provider fetch wrappers');
    for (const name of transports) assert.equal(fs.readFileSync(path.join(directory, name), 'utf8'), nativeTransport,
      'Native transport and context-clamp behavior remains untouched');
    const before = inputs.map(([name]) => fs.readFileSync(path.join(root, 'dist', name), 'utf8'));
    assert.throws(() => patchRelease(root), /Expected unmodified/);
    assert.deepEqual(inputs.map(([name]) => fs.readFileSync(path.join(root, 'dist', name), 'utf8')), before);
    fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ version: '2026.10.7' }));
    assert.throws(() => patchRelease(root), /Only qualified OpenClaw/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

function checkContextPressureBoundary() {
  const source = `function pressure(params, boundary, replay) {
    ${CONTEXT_PRESSURE_FORWARD}
      prompt: params.prompt, replay
    });
    return ${ORIGINAL_CONTEXT_PRESSURE};
  }`;
  const compile = candidate => vm.compileFunction(candidate + '\nreturn pressure;',
    ['estimateRenderedPromptTokens'])(params => (params.systemPrompt?.length ?? 0) + params.prompt.length);
  const original = compile(source);
  const patched = compile(transformContextPressureBoundary(source));
  const params = { systemPrompt: 's'.repeat(6000), prompt: 'new input',
    systemPromptAlreadyMeasured: true };
  assert.equal(original(params, {}, undefined), 6009, 'Original counts the already measured foreground twice');
  assert.equal(patched(params, {}, undefined), 9, 'Keep pending input, not the measured system prompt');
  assert.equal(patched(params, undefined, undefined), original(params, undefined, undefined));
  assert.equal(patched({ ...params, systemPromptAlreadyMeasured: undefined }, {}, undefined),
    original(params, {}, undefined), 'Pre-prompt and other callers keep their original accounting');
  for (const boundary of [undefined, {}]) {
    const replay = { prefixTokens: 700, measuredTokens: 200 };
    assert.equal(patched(params, boundary, replay), original(params, boundary, replay),
      'Native provider replay accounting remains unchanged');
  }
  for (const broken of [source + source, source.replace(ORIGINAL_CONTEXT_PRESSURE, '0'),
    transformContextPressureBoundary(source)]) {
    assert.throws(() => transformContextPressureBoundary(broken), /one unmodified/);
  }
  assert.throws(() => patchContextPressureBoundary(source), /Unqualified/);
}

function checkOpenClaw2026111Candidate(root) {
 const packageInfo = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
 assert.equal(packageInfo.version, '2026.11.1');
 const dist = path.join(root, 'dist');
 const toolSearch = fs.readFileSync(path.join(dist, 'tool-search-cwdyTmlH.mjs'), 'utf8');
 const agentCore = fs.readFileSync(path.join(dist, 'agent-core-hFCJ9N8k.mjs'), 'utf8');
 const compaction = fs.readFileSync(path.join(dist, 'compact-DJ_TIhTs.mjs'), 'utf8');
 assert.equal(fs.readFileSync(path.join(dist, 'tool-search-cwdyTmlH.mjs'), 'utf8'), toolSearch);
 assert.equal(fs.readFileSync(path.join(dist, 'agent-core-hFCJ9N8k.mjs'), 'utf8'), agentCore);
 assert.equal(fs.readFileSync(path.join(dist, 'compact-DJ_TIhTs.mjs'), 'utf8'), compaction);
 assert.throws(() => patchDeferredSearchExactOperation2026111(`${toolSearch}\n`),
   /Unqualified OpenClaw 2026\.11\.1 tool-search bundle/);
 assert.throws(() => patchUnknownDirectToolRecovery2026111(`${agentCore}\n`),
   /Unqualified OpenClaw 2026\.11\.1 agent-core bundle/);
 assert.throws(() => patchCompactionThinkingOverride2026111(`${compaction}\n`),
   /Unqualified OpenClaw 2026\.11\.1 compaction bundle/);
 const authorityOutputs = prepareAgentRunAuthorityPatch2026111(root);
 const continuationOutputs = prepareNativeContinuationProducerPatch2026111(root, authorityOutputs);
 const candidateContinuationRead = continuationOutputs.find(([file]) =>
   path.basename(file) === 'snfx-native-continuation-read.mjs');
 assert.ok(candidateContinuationRead);
 assert.match(candidateContinuationRead[1],
   /^import \{ i as isIncognitoSessionKey \} from '\.\/incognito-session-key-BWpn88lo\.mjs';$/m,
   'Candidate continuation reads use the candidate incognito-key capability');
 const journalOutputs = prepareNativeContinuityJournalPatch2026111(root);
 const resetOutputs = prepareNativeContinuityResetPatch2026111(root);
 const maintenanceOutputs = prepareMaintenanceConfigPatch2026111(root);
 assert.equal(resetOutputs.length, RESET_CANDIDATE_2026_11_1.files.length + 1,
   'Every candidate reset owner and its helper must be qualified');
 assert.equal(maintenanceOutputs.length, MAINTENANCE_CANDIDATE_2026_11_1.files.length + 1,
   'Every candidate maintenance owner and its helper must be qualified');
 const authorityAndContinuationOutputs = [...new Map([
   ...authorityOutputs, ...continuationOutputs, ...journalOutputs, ...resetOutputs, ...maintenanceOutputs,
 ])];
 const outputs = [
   [path.join(dist, 'tool-search-cwdyTmlH.mjs'), patchDeferredSearchExactOperation2026111(toolSearch)],
   [path.join(dist, 'agent-core-hFCJ9N8k.mjs'), patchUnknownDirectToolRecovery2026111(agentCore)],
   [path.join(dist, 'compact-DJ_TIhTs.mjs'), patchCompactionThinkingOverride2026111(compaction)],
   ...prepareDurableTerminalPatch2026111(root),
   ...authorityAndContinuationOutputs,
 ];
 const preparedRelease = prepareCandidateRelease(root);
 assert.equal(preparedRelease.size, outputs.length,
   'The production orchestrator must prepare each candidate patch output exactly once');
 for (const [file, content] of outputs) {
   assert.equal(preparedRelease.get(file), content,
     `The production orchestrator output matches the full-tree qualification: ${path.basename(file)}`);
 }
 const stagedPaths = new Set(outputs.map(([file]) => path.resolve(file)));
 for (const [file, content] of outputs) {
   for (const [, specifier] of content.matchAll(/(?:from\s*|import\s*\()\s*["']([^"']+)["']/g)) {
     if (!specifier.startsWith('.')) continue;
     const dependency = path.resolve(path.dirname(file), specifier);
     assert.ok(stagedPaths.has(dependency) || fs.existsSync(dependency),
       `Candidate import resolves in the full extracted tree: ${path.basename(file)} -> ${specifier}`);
   }
 }
 const temp = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'openclaw-2026.11.1-qualification-'));
 try {
   for (const [file, content] of outputs) {
     const target = path.join(temp, path.basename(file));
     fs.writeFileSync(target, content, { flag: 'wx' });
     const syntax = spawnSync(process.execPath, ['--check', target], { encoding: 'utf8' });
     assert.equal(syntax.status, 0, `Candidate owner must parse: ${path.basename(file)}: ${syntax.stderr}`);
   }
   const failureRoot = path.join(temp, 'drift-control');
   const failureDist = path.join(failureRoot, 'dist');
   fs.mkdirSync(failureDist, { recursive: true });
   fs.copyFileSync(path.join(root, 'package.json'), path.join(failureRoot, 'package.json'));
   for (const name of [
     'agent-job-C2HgMR2r.mjs',
     'state-dir-C8s3cOPX.mjs',
     'session-lifecycle-events-76OxWRqj.mjs',
     'incognito-session-key-BWpn88lo.mjs',
   ]) fs.copyFileSync(path.join(dist, name), path.join(failureDist, name));
   fs.appendFileSync(path.join(failureDist, 'agent-job-C2HgMR2r.mjs'), '\n');
   assert.throws(() => prepareDurableTerminalPatch2026111(failureRoot),
     /Unqualified OpenClaw 2026\.11\.1 terminal owner: agent-job-C2HgMR2r\.mjs/);
   const continuationFailureRoot = path.join(temp, 'continuation-drift');
   const continuationFailureDist = path.join(continuationFailureRoot, 'dist');
   fs.mkdirSync(continuationFailureDist, { recursive: true });
   fs.copyFileSync(path.join(root, 'package.json'), path.join(continuationFailureRoot, 'package.json'));
   for (const [name] of CONTINUATION_CANDIDATE_2026_11_1.files) {
     const [file, content] = authorityOutputs.find(([target]) => path.basename(target) === name) || [];
     fs.copyFileSync(file || path.join(dist, name), path.join(continuationFailureDist, name));
     if (content) fs.writeFileSync(path.join(continuationFailureDist, name), content);
   }
   fs.copyFileSync(path.join(dist, 'incognito-session-key-BWpn88lo.mjs'),
     path.join(continuationFailureDist, 'incognito-session-key-BWpn88lo.mjs'));
   const stagedCaller = authorityOutputs.find(([file]) => path.basename(file) === 'gateway-caller-context-C_CpiC_T.mjs');
   assert.ok(stagedCaller, 'Authority prepares the shared candidate caller before continuation composition');
   const stagedContinuationCaller = path.join(continuationFailureDist, 'gateway-caller-context-C_CpiC_T.mjs');
   const stagedContinuation = [[stagedContinuationCaller, stagedCaller[1]]];
   const driftedProducer = path.join(continuationFailureDist, 'agent-turn-service-Bmd4_Dgg.mjs');
   fs.appendFileSync(driftedProducer, '\n');
   assert.throws(() => prepareNativeContinuationProducerPatch2026111(
     continuationFailureRoot, stagedContinuation),
   /Unqualified native continuation candidate owner: agent-turn-service-Bmd4_Dgg\.mjs/);
   assert.equal(fs.existsSync(path.join(continuationFailureDist, 'snfx-native-continuation-producer.mjs')), false,
     'Candidate continuation drift must fail before creating either helper');
   const journalFailureRoot = path.join(temp, 'journal-drift');
   const journalFailureDist = path.join(journalFailureRoot, 'dist');
   fs.mkdirSync(path.join(journalFailureDist, 'state'), { recursive: true });
   fs.copyFileSync(path.join(root, 'package.json'), path.join(journalFailureRoot, 'package.json'));
   for (const [name] of JOURNAL_CANDIDATE_2026_11_1.support) {
     fs.copyFileSync(path.join(dist, name), path.join(journalFailureDist, name));
   }
   const firstJournalOwner = JOURNAL_CANDIDATE_2026_11_1.files[0][0];
   const driftedJournal = path.join(journalFailureDist, firstJournalOwner);
   fs.copyFileSync(path.join(dist, firstJournalOwner), driftedJournal);
   fs.appendFileSync(driftedJournal, '\n');
   assert.throws(() => prepareNativeContinuityJournalPatch2026111(journalFailureRoot),
     /Unqualified OpenClaw 2026\.11\.1 continuity owner: subagent-registry\.store\.sqlite-B-QGYvEq\.mjs/);
   assert.equal(fs.existsSync(path.join(journalFailureDist, JOURNAL_CANDIDATE_2026_11_1.helper[0])), false,
     'Candidate journal drift must fail before creating its helper');
   const authorityControls = spawnSync(process.execPath,
     [path.join(__dirname, 'openclaw-agent-authority.cjs'), '--candidate-root', root],
     { encoding: 'utf8' });
   assert.equal(authorityControls.status, 0,
     `Candidate authority capability controls must pass: ${authorityControls.stdout}\n${authorityControls.stderr}`);
   const journalControls = spawnSync(process.execPath,
     [path.join(__dirname, 'native-continuity-journal.js'), '--candidate-root', root],
     { encoding: 'utf8' });
   assert.equal(journalControls.status, 0,
     `Candidate journal capability controls must pass: ${journalControls.stdout}\n${journalControls.stderr}`);
   const resetControls = spawnSync(process.execPath,
     [path.join(__dirname, 'native-continuation-reset.cjs'), '--candidate-root', root],
     { encoding: 'utf8' });
   assert.equal(resetControls.status, 0,
     `Candidate reset capability controls must pass: ${resetControls.stdout}\n${resetControls.stderr}`);
   const maintenanceControls = spawnSync(process.execPath,
     [path.join(__dirname, 'native-maintenance-config.cjs'), '--candidate-root', root],
     { encoding: 'utf8' });
   assert.equal(maintenanceControls.status, 0,
     `Candidate maintenance config capability controls must pass: ${maintenanceControls.stdout}\n${maintenanceControls.stderr}`);

   const failedRoot = path.join(temp, 'candidate-preflight-failure');
   const failedDist = path.join(failedRoot, 'dist');
   fs.mkdirSync(failedDist, { recursive: true });
   fs.copyFileSync(path.join(root, 'package.json'), path.join(failedRoot, 'package.json'));
   const driftedToolSearch = Buffer.concat([fs.readFileSync(path.join(dist, 'tool-search-cwdyTmlH.mjs')),
     Buffer.from('\n')]);
   fs.writeFileSync(path.join(failedDist, 'tool-search-cwdyTmlH.mjs'), driftedToolSearch);
   assert.throws(() => patchQualifiedRelease(failedRoot),
     /Unqualified OpenClaw 2026\.11\.1 tool-search bundle/);
   assert.deepEqual(fs.readFileSync(path.join(failedDist, 'tool-search-cwdyTmlH.mjs')), driftedToolSearch);
   assert.deepEqual(fs.readdirSync(failedDist), ['tool-search-cwdyTmlH.mjs'],
     'Candidate orchestrator preflight drift writes no owners or temporary files');

   const sourceOwnerNames = entries => entries.filter(entry => typeof entry[1] === 'string')
     .map(entry => entry[0]);
   const candidateInputs = new Set([
     'tool-search-cwdyTmlH.mjs', 'compact-DJ_TIhTs.mjs', 'agent-core-hFCJ9N8k.mjs',
     TERMINAL_CANDIDATE_2026_11_1.agentJob[0],
     TERMINAL_CANDIDATE_2026_11_1.stateDir[0],
     TERMINAL_CANDIDATE_2026_11_1.identityEvents[0],
     TERMINAL_CANDIDATE_2026_11_1.incognitoSessionKey[0],
     ...sourceOwnerNames(AUTHORITY_CANDIDATE_2026_11_1.files),
     ...sourceOwnerNames(AUTHORITY_CANDIDATE_2026_11_1.support),
     ...CONTINUATION_CANDIDATE_2026_11_1.files
       .filter(entry => typeof entry[2] === 'string').map(entry => entry[0]),
     ...sourceOwnerNames(JOURNAL_CANDIDATE_2026_11_1.files),
     ...sourceOwnerNames(JOURNAL_CANDIDATE_2026_11_1.support),
     ...sourceOwnerNames(RESET_CANDIDATE_2026_11_1.files),
     ...sourceOwnerNames(RESET_CANDIDATE_2026_11_1.support),
     ...sourceOwnerNames(MAINTENANCE_CANDIDATE_2026_11_1.files),
     ...sourceOwnerNames(MAINTENANCE_CANDIDATE_2026_11_1.support),
   ]);
   const applyRoot = path.join(temp, 'candidate-patch-application');
   const applyDist = path.join(applyRoot, 'dist');
   fs.mkdirSync(applyDist, { recursive: true });
   fs.copyFileSync(path.join(root, 'package.json'), path.join(applyRoot, 'package.json'));
   const originals = new Map();
   for (const name of candidateInputs) {
     const bytes = fs.readFileSync(path.join(dist, name));
     const target = path.join(applyDist, name);
     fs.mkdirSync(path.dirname(target), { recursive: true });
     fs.copyFileSync(path.join(dist, name), target);
     originals.set(name, bytes);
   }
   patchQualifiedRelease(applyRoot);
   for (const [file, content] of preparedRelease) {
     const relative = path.relative(dist, file);
     assert.equal(fs.readFileSync(path.join(applyDist, relative), 'utf8'), content,
       `Candidate orchestrator writes the exact qualified output: ${relative}`);
   }
   for (const [name, bytes] of originals) {
     const source = path.join(dist, name);
     if (!preparedRelease.has(source)) assert.deepEqual(fs.readFileSync(path.join(applyDist, name)), bytes,
       `Candidate support remains unchanged: ${name}`);
   }
   const listFiles = directory => fs.readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
     const child = path.join(directory, entry.name);
     return entry.isDirectory() ? listFiles(child) : [path.relative(applyDist, child)];
   }).sort();
   const expectedFiles = [...new Set([...candidateInputs,
     ...[...preparedRelease.keys()].map(file => path.relative(dist, file))]
     .map(file => path.normalize(file)))].sort();
   assert.deepEqual(listFiles(applyDist), expectedFiles,
     'Candidate orchestrator writes only exact owners and helper outputs');
   const beforeSecondApply = new Map(listFiles(applyDist).map(name =>
     [name, fs.readFileSync(path.join(applyDist, name))]));
   assert.throws(() => patchQualifiedRelease(applyRoot),
     /Unqualified OpenClaw 2026\.11\.1 tool-search bundle/);
   for (const [name, bytes] of beforeSecondApply) {
     assert.deepEqual(fs.readFileSync(path.join(applyDist, name)), bytes,
       `Repeated candidate application does not mutate output: ${name}`);
   }
 } finally {
   fs.rmSync(temp, { recursive: true, force: true });
 }
}

function checkOpenClawCandidate(root, candidate = {
  VERSION: OPENCLAW_2026_11_2, INPUTS: OPENCLAW_2026_11_2_INPUTS,
  SUPPORT: OPENCLAW_2026_11_2_SUPPORT, OUTPUTS: OPENCLAW_2026_11_2_OUTPUTS,
  prepare: prepareOpenClaw2026112Patch,
}, browserInputs = []) {
  const { VERSION: version, INPUTS: inputs, SUPPORT: support, OUTPUTS: outputs, prepare } = candidate;
  const versionPattern = version.replaceAll('.', '\\.');
  const packageInfo = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  assert.equal(packageInfo.version, version);
  const prepared = new Map([...prepare(root),
    ...(browserInputs.length ? prepareBrowserDashboardScopePatch2026113(root) : [])]);
  const orchestrated = prepareCandidateRelease(root);
  assert.deepEqual(orchestrated, prepared,
    `The release orchestrator returns the exact pinned ${version} profile outputs`);
  assert.equal(prepared.size, Object.keys(outputs).length + browserInputs.length);

  const dist = path.join(root, 'dist');
  const stagedPaths = new Set([...prepared.keys()].map(file => path.resolve(file)));
  for (const [file, content] of prepared) {
    if (file.endsWith('.ts')) continue;
    for (const [, specifier] of content.matchAll(/(?:from\s*|import\s*\()\s*["']([^"']+)["']/g)) {
      if (!specifier.startsWith('.')) continue;
      const dependency = path.resolve(path.dirname(file), specifier);
      assert.ok(stagedPaths.has(dependency) || fs.existsSync(dependency),
        `Candidate import resolves in the extracted tree: ${path.basename(file)} -> ${specifier}`);
    }
  }

  const temp = fs.mkdtempSync(path.join(require('node:os').tmpdir(), `openclaw-${version}-qualification-`));
  const copyProfileInputs = targetRoot => {
    fs.mkdirSync(path.join(targetRoot, 'dist'), { recursive: true });
    fs.copyFileSync(path.join(root, 'package.json'), path.join(targetRoot, 'package.json'));
    for (const name of [...inputs, ...support].map(([name]) => path.join('dist', name))
      .concat(browserInputs.map(input => input.file))) {
      const target = path.join(targetRoot, name);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.copyFileSync(path.join(root, name), target);
    }
  };
  const listFiles = (directory, directoryRoot = directory) =>
    fs.readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    const child = path.join(directory, entry.name);
    return entry.isDirectory() ? listFiles(child, directoryRoot) : [path.relative(directoryRoot, child)];
  }).sort();
  try {
    for (const [file, content] of prepared) {
      if (file.endsWith('.ts')) continue;
      const target = path.join(temp, 'syntax', path.relative(dist, file));
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, content, { flag: 'wx' });
      const syntax = spawnSync(process.execPath, ['--check', target], { encoding: 'utf8' });
      assert.equal(syntax.status, 0,
        `Candidate owner parses: ${path.relative(dist, file)}: ${syntax.stderr}`);
    }

    for (const [label, driftedName, failure] of [
      ['owner', path.join('dist', inputs[0][0]),
        new RegExp(`Unqualified OpenClaw ${versionPattern} owner:`)],
      ['support', path.join('dist', support[0][0]),
        new RegExp(`Unqualified OpenClaw ${versionPattern} support:`)],
      ...browserInputs.map(input => ['browser', input.file, /Unqualified native Browser scope input:/]),
    ]) {
      const failureRoot = path.join(temp, `drift-${label}-${path.basename(driftedName)}`);
      copyProfileInputs(failureRoot);
      const driftedFile = path.join(failureRoot, driftedName);
      fs.appendFileSync(driftedFile, '\n');
      const before = new Map();
      for (const file of listFiles(failureRoot)) {
        before.set(file, fs.readFileSync(path.join(failureRoot, file)));
      }
      assert.throws(() => patchQualifiedRelease(failureRoot), failure);
      assert.deepEqual(listFiles(failureRoot), [...before.keys()].sort(),
        `A failed ${label} preflight creates no outputs or scratch files`);
      for (const [file, bytes] of before) {
        assert.deepEqual(fs.readFileSync(path.join(failureRoot, file)), bytes,
          `A failed ${label} preflight leaves ${file} unchanged`);
      }
    }

    const applyRoot = path.join(temp, 'candidate-application');
    copyProfileInputs(applyRoot);
    patchQualifiedRelease(applyRoot);
    for (const [file, content] of prepared) {
      const relative = path.relative(dist, file);
      assert.equal(fs.readFileSync(path.join(applyRoot, 'dist', relative), 'utf8'), content,
        `The orchestrator writes the exact qualified output: ${relative}`);
    }
    const outputSnapshot = new Map([...prepared.keys()].map(file => {
      const relative = path.relative(dist, file);
      return [relative, fs.readFileSync(path.join(applyRoot, 'dist', relative))];
    }));
    assert.throws(() => patchQualifiedRelease(applyRoot),
      new RegExp(`Unqualified OpenClaw ${versionPattern} owner:`));
    for (const [relative, bytes] of outputSnapshot) {
      assert.deepEqual(fs.readFileSync(path.join(applyRoot, 'dist', relative)), bytes,
        `A repeated application does not mutate ${relative}`);
    }

    const wrongVersionRoot = path.join(temp, 'wrong-version');
    fs.mkdirSync(path.join(wrongVersionRoot, 'dist'), { recursive: true });
    fs.writeFileSync(path.join(wrongVersionRoot, 'package.json'), JSON.stringify({ version: '0.0.0' }));
    assert.throws(() => prepare(wrongVersionRoot),
      new RegExp(`Only OpenClaw ${versionPattern} is supported`));
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
}

async function checkGreenContinuationRetirement(root) {
  const { DatabaseSync } = require('node:sqlite');
  const { createNativeContinuityJournal } =
    await import('../integrations/openclaw/native-continuity-journal.mjs');
  const { archiveNativeContinuity, readNativeContinuity } = createNativeContinuityJournal(() => false);
  const file = path.join(root, 'dist', 'subagent-completion-mutation.kernel-xxmbtVKz.mjs');
  const extract = source => {
    const body = source.match(/^function commitCompletionMutations\(database, mutations\) \{[\s\S]*?^\}/m);
    assert.ok(body, 'Expected one pinned native commit function');
    return body[0];
  };
  const unpatched = extract(fs.readFileSync(file, 'utf8'));
  const patched = extract(candidate2026113.prepareOpenClaw2026113Patch(root).get(file));
  const requester = { sessionKey: 'agent:main:dashboard:test', sessionId: 'parent',
    sessionLifecycleRevision: 'generation', agentId: 'main' };
  const pending = { version: 1, originalRunId: 'root', requester,
    batch: { runIds: ['child'], yieldGeneration: 1, attempt: 1 },
    status: 'admitted', admission: { ...requester, runId: 'successor' } };
  const visible = { ...pending, status: 'visible',
    terminalReceipt: { runId: 'successor', sessionId: 'parent', terminalDisposition: 'visible' },
    terminalReply: { disposition: 'visible', text: 'exact final' } };
  const bind = subagent => ({ run_id: subagent.runId, child_session_key: 'agent:main:subagent:child',
    requester_session_key: requester.sessionKey, payload_json: JSON.stringify(subagent) });
  function run(source, record, failDelete = false) {
    const db = new DatabaseSync(':memory:');
    try {
      db.exec(`CREATE TABLE subagent_runs (
        run_id TEXT PRIMARY KEY, child_session_key TEXT, requester_session_key TEXT, payload_json TEXT);
        BEGIN IMMEDIATE;`);
      const old = bind({ runId: 'child', nativeContinuity: pending });
      db.prepare('INSERT INTO subagent_runs VALUES (?, ?, ?, ?)').run(...Object.values(old));
      archiveNativeContinuity(db, [old], []);
      db.exec('COMMIT; BEGIN IMMEDIATE;');
      const write = (database, rows, ids) => {
        archiveNativeContinuity(database.db, rows, ids);
        if (failDelete) throw new Error('planted registry delete failure');
        for (const id of ids) db.prepare('DELETE FROM subagent_runs WHERE run_id = ?').run(id);
      };
      const commit = vm.compileFunction(`${source}\nreturn commitCompletionMutations;`,
        ['archiveNativeContinuity', 'bindSubagentRunRecord', 'writeSubagentRunValuesInDatabase'])(
        archiveNativeContinuity, bind, write);
      const apply = () => commit({ db }, [{ retire: true, subagent: { runId: 'child', nativeContinuity: record } }]);
      if (failDelete) {
        assert.throws(apply, /planted registry delete failure/);
        db.exec('ROLLBACK');
      } else {
        assert.deepEqual(apply().retiredRunIds, ['child']);
        db.exec('COMMIT');
      }
      assert.equal(db.prepare('SELECT count(*) AS n FROM subagent_runs').get().n, failDelete ? 1 : 0);
      return readNativeContinuity(db, { type: 'subagents.continuity', runId: 'root', requester }).continuation;
    } finally { db.close(); }
  }
  assert.equal(run(unpatched, visible).status, 'unavailable', 'Old kernel loses the final receipt on retirement');
  assert.equal(run(patched, visible).terminalReply?.text, 'exact final');
  assert.equal(run(patched, pending).status, 'unavailable', 'Unfinished work must not become a visible reply');
  assert.equal(run(patched, visible, true).status, 'pending', 'Failed retirement must roll back the receipt');
  console.log('OpenClaw 2026.11.3 continuation retirement: exact receipt preserved, missing receipt and rollback stay fail-closed.');
}

function checkNativeBuildQualificationOrder() {
  const source = fs.readFileSync(path.join(__dirname, '../integrations/openclaw/upgrade-runtime.Dockerfile'), 'utf8');
  const authority = 'RUN --network=none env SNFX_AGENT_AUTHORITY_DISPOSABLE=yes';
  const request = 'RUN --network=none node /tmp/snfx-upgrade/native-request-contracts.cjs';
  const qualifier = 'RUN --network=none env HOME=/tmp OPENCLAW_STATE_DIR=/tmp/native-request-qualification';
  const check = value => {
    const positions = [authority, request, qualifier].map(marker => {
      assert.equal(value.split(marker).length, 2, `Missing/ambiguous native build owner: ${marker}`);
      return value.indexOf(marker);
    });
    assert(positions[0] < positions[1] && positions[1] < positions[2],
      'Validate exact profile hashes before extending their owners, then qualify the final request runtime');
  };
  check(source);
  const broken = source.replace(authority, '__authority__').replace(request, authority).replace('__authority__', request);
  assert.throws(() => check(broken), /Validate exact profile hashes/,
    'CONTROL: qualifying the old profile after the incremental patch must fail');
}

(async () => {
  checkCompactionThinkingOverride();
  await checkDeferredSearch();
  await checkDeferredProjection();
  await checkUnknownDirectToolRecovery();
  if (process.argv[2] === '--native-admission') {
    assert.ok(process.argv[3], 'Pass the actual installed agent-core module path');
    await checkUnknownDirectToolRecovery(fs.readFileSync(process.argv[3], 'utf8'));
    console.log('Actual installed native admission: conditional recovery, unchanged directory/declared calls, zero execution and drift controls passed.');
  }
  checkReleasePatcher();
  checkNativeBuildQualificationOrder();
  checkContextPressureBoundary();
  if (process.argv[2] === '--openclaw-2026.11.1-root') {
    assert.ok(process.argv[3], 'Pass the extracted OpenClaw 2026.11.1 /app root');
    checkOpenClaw2026111Candidate(path.resolve(process.argv[3]));
    console.log('OpenClaw 2026.11.1 candidate owners: exact source pins, source-drift rejection and transformed syntax passed.');
  }
  if (process.argv[2] === '--openclaw-2026.11.2-root') {
    assert.ok(process.argv[3], 'Pass the extracted OpenClaw 2026.11.2 /app root');
    checkOpenClawCandidate(path.resolve(process.argv[3]));
    console.log('OpenClaw 2026.11.2 candidate profile: exact source/output pins, drift rejection, import closure, syntax and transactional application passed.');
  }
  if (process.argv[2] === '--openclaw-2026.11.3-root') {
    assert.ok(process.argv[3], 'Pass the extracted OpenClaw 2026.11.3 /app root');
    const root = path.resolve(process.argv[3]);
    await checkGreenContinuationRetirement(root);
    checkOpenClawCandidate(root, {
      ...candidate2026113, prepare: candidate2026113.prepareOpenClaw2026113Patch,
    }, BROWSER_SCOPE_INPUTS_2026_11_3);
    console.log('OpenClaw 2026.11.3 candidate: source/output pins, browser scopes, import closure, syntax and rejecting no-write drift controls passed.');
  }
  checkBrowserDashboardScopes();
  console.log('Generic runtime patches: compaction, deferred projection/search, admission and transactional native-owner controls passed.');
})().catch(error => { console.error(error); process.exitCode = 1; });
