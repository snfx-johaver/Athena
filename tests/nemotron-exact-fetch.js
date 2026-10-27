'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');
const { spawnSync } = require('node:child_process');
const { patchManagedNemotronContextClamp, patchRelease: patchQualifiedRelease } = require('../integrations/openclaw/upgrade-runtime.cjs');
const { IMPORT_ANCHOR, PRESSURE_ANCHOR, OWNER_ANCHOR } = require('../integrations/openclaw/midturn-schema-budget.cjs');
const { projectDeferredModelResult, patchDeferredResultProjection, ORIGINAL_MODEL_RESULT,
  exactDeferredSearchMatches, patchDeferredSearchExactOperation, ORIGINAL_SEARCH_EXACT,
  patchUnknownDirectToolRecovery, ORIGINAL_UNKNOWN_DIRECT_TOOL, ORIGINAL_ADMISSION_RESOLUTION } =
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
  for (const drift of [patched, deferredSource + deferredSource,
    deferredSource.replace('result: modelResult', 'result: other'),
    deferredSource.replace('details: failureKind ? {', 'details: {'),
    deferredSource.replace('} : callResult', '} : other'),
    deferredSource.replace(ORIGINAL_MODEL_RESULT, 'const modelResult = callResult.result;')]) {
    assert.throws(() => patchDeferredResultProjection(drift), /Expected unmodified/);
  }
}

function checkReleasePatcher() {
  const patcherFile = require.resolve('../integrations/openclaw/upgrade-runtime.cjs');
  const patcherRequire = createRequire(patcherFile);
  let terminalPreparationUnavailable = true;
  let authorityPreparationUnavailable = true;
  let continuityPreparationUnavailable = 'producer';
  let maintenancePreparationUnavailable = true;
  const terminalSource = 'export const syntheticTerminalFixture = true;';
  const authoritySource = 'export const syntheticAuthorityFixture = true;';
  const continuityPreparations = {
    './native-continuation-producer.cjs': ['prepareNativeContinuationProducerPatch', 'producer'],
    './native-continuity-journal-patch.cjs': ['prepareNativeContinuityJournalPatch', 'journal'],
    './native-continuation-reset.cjs': ['prepareNativeContinuityResetPatch', 'reset'],
  };
  // Synthetic transport fixtures cannot impersonate the hash-pinned native terminal owners.
  const patchRelease = vm.compileFunction(fs.readFileSync(patcherFile, 'utf8')
    + '\nreturn module.exports.patchRelease;', ['require', 'module', '__dirname'])(
    name => Object.hasOwn(continuityPreparations, name) ? {
      [continuityPreparations[name][0]]: (root, staged) => {
        const phase = continuityPreparations[name][1];
        if (continuityPreparationUnavailable === phase) throw new Error(`Synthetic ${phase} preparation unavailable`);
        const outputs = [[path.join(root, 'dist', `synthetic-${phase}.mjs`), `export const ${phase} = true;`]];
        if (phase === 'producer') {
          const caller = path.join(root, 'dist', 'gateway-caller-context-B7uUpcbg.mjs');
          assert.equal(staged.find(([file]) => file === caller)?.[1], authoritySource);
          outputs.push([caller, authoritySource + '\nexport const syntheticContinuityFixture = true;']);
        }
        return outputs;
      },
    } : name === './durable-terminal-receipts.cjs'
      ? { prepareDurableTerminalPatch: root => {
        if (terminalPreparationUnavailable) throw new Error('Synthetic terminal preparation unavailable');
        return [[path.join(root, 'dist', 'snfx-durable-terminal-store.mjs'), terminalSource]];
      } } : name === './agent-run-authority.cjs'
        ? { prepareAgentRunAuthorityPatch: root => {
          if (authorityPreparationUnavailable) throw new Error('Synthetic authority preparation unavailable');
          return [[path.join(root, 'dist', 'plugin-effect-context.mjs'), authoritySource],
            [path.join(root, 'dist', 'gateway-caller-context-B7uUpcbg.mjs'), authoritySource]];
        } } : name === './maintenance-config.cjs'
          ? { prepareMaintenanceConfigPatch: root => {
            if (maintenancePreparationUnavailable) throw new Error('Synthetic maintenance preparation unavailable');
            return [[path.join(root, 'dist', 'synthetic-maintenance.mjs'),
              'export const syntheticMaintenanceFixture = true;']];
          } } : patcherRequire(name),
    { exports: {} }, path.dirname(patcherFile));
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'snfx-upgrade-'));
  const directory = path.join(root, 'node_modules', '@openclaw', 'ai', 'dist');
  const simple = path.join(directory, 'provider-transport-turn-state-O5JWdUL4.mjs');
  const managed = path.join(directory, 'openai-completions-transport-BV-OXX85.mjs');
  const deferred = path.join(root, 'dist', 'tool-search-D_s5U4af.mjs');
  const compaction = path.join(root, 'dist', 'compact-CtMGhqaR.mjs');
  const admission = path.join(root, 'dist', 'agent-core-CTKWI3oI.mjs');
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
    fs.writeFileSync(admission, admissionSource);
    fs.writeFileSync(path.join(root, 'dist', 'attempt-system-prompt-prepare-CPDfxUUf.mjs'),
      `${IMPORT_ANCHOR}
function installEmbeddedAttemptContextGuards(input) {
const { activeContextEngine, activeSession, attempt, settingsManager } = input;
const midTurnPrecheckOptions = attempt.config?.agents?.defaults?.compaction?.midTurnPrecheck?.enabled === true;
${OWNER_ANCHOR}
${OWNER_ANCHOR}
${PRESSURE_ANCHOR}
}`);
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
    fs.writeFileSync(admission, admissionSource.replace(ORIGINAL_UNKNOWN_DIRECT_TOOL, ''));
    assert.throws(() => patchRelease(root), /unknown direct tool admission/);
    for (const [file, expected] of [[simple, simpleSource], [managed, managedSource],
      [deferred, deferredSource], [compaction, compactionSource]]) {
      assert.equal(fs.readFileSync(file, 'utf8'), expected,
        'Incomplete admission anchors must refuse before any release module write');
    }
    assert.equal(fs.existsSync(path.join(directory, 'snfx-nemotron-exact-fetch.mjs')), false);
    fs.writeFileSync(admission, admissionSource);
    assert.throws(() => patchQualifiedRelease(root),
      error => error.code === 'ENOENT' && error.path.endsWith('agent-job-DnnZJ7iX.mjs'),
      'The production patcher must not accept synthetic, unqualified terminal owners');
    assert.throws(() => patchRelease(root), /Synthetic terminal preparation unavailable/);
    for (const [file, expected] of [[simple, simpleSource], [managed, managedSource],
      [deferred, deferredSource], [compaction, compactionSource], [admission, admissionSource]]) {
      assert.equal(fs.readFileSync(file, 'utf8'), expected,
        'Terminal preparation failure must prevent all earlier release writes');
    }
    assert.equal(fs.existsSync(path.join(directory, 'snfx-nemotron-exact-fetch.mjs')), false);
    terminalPreparationUnavailable = false;
    assert.throws(() => patchRelease(root), /Synthetic authority preparation unavailable/);
    for (const [file, expected] of [[simple, simpleSource], [managed, managedSource],
      [deferred, deferredSource], [compaction, compactionSource], [admission, admissionSource]]) {
      assert.equal(fs.readFileSync(file, 'utf8'), expected,
        'Authority preflight failure must prevent all existing release writes');
    }
    assert.equal(fs.existsSync(path.join(root, 'dist', 'snfx-durable-terminal-store.mjs')), false);
    assert.equal(fs.existsSync(path.join(root, 'dist', 'plugin-effect-context.mjs')), false);
    authorityPreparationUnavailable = false;
    for (const phase of ['producer', 'journal', 'reset']) {
      continuityPreparationUnavailable = phase;
      assert.throws(() => patchRelease(root), new RegExp(`Synthetic ${phase} preparation unavailable`));
      for (const [file, expected] of [[simple, simpleSource], [managed, managedSource],
        [deferred, deferredSource], [compaction, compactionSource], [admission, admissionSource]]) {
        assert.equal(fs.readFileSync(file, 'utf8'), expected,
          'Every continuity owner must qualify before any staged release writes');
      }
      assert.equal(fs.existsSync(path.join(root, 'dist', 'plugin-effect-context.mjs')), false);
      assert.equal(fs.existsSync(path.join(root, 'dist', 'snfx-durable-terminal-store.mjs')), false);
    }
    continuityPreparationUnavailable = null;
    assert.throws(() => patchRelease(root), /Synthetic maintenance preparation unavailable/);
    for (const [file, expected] of [[simple, simpleSource], [managed, managedSource],
      [deferred, deferredSource], [compaction, compactionSource], [admission, admissionSource]]) {
      assert.equal(fs.readFileSync(file, 'utf8'), expected,
        'Maintenance owner preparation failure must prevent every earlier release write');
    }
    assert.equal(fs.existsSync(path.join(root, 'dist', 'synthetic-maintenance.mjs')), false);
    maintenancePreparationUnavailable = false;
    patchRelease(root);
    assert.equal(fs.readFileSync(path.join(root, 'dist', 'synthetic-maintenance.mjs'), 'utf8'),
      'export const syntheticMaintenanceFixture = true;');
    assert.equal(fs.readFileSync(path.join(root, 'dist', 'gateway-caller-context-B7uUpcbg.mjs'), 'utf8'),
      authoritySource + '\nexport const syntheticContinuityFixture = true;',
      'Overlapping caller patches must retain authority plus continuity rather than overwrite or stage twice');
    assert.equal(fs.readFileSync(path.join(root, 'dist', 'plugin-effect-context.mjs'), 'utf8'),
      authoritySource, 'Authority participates in the existing staged release write');
    const authorityStat = fs.statSync(path.join(root, 'dist', 'plugin-effect-context.mjs'));
    if (process.platform !== 'win32') {
      assert.equal(authorityStat.mode & 0o777, 0o644);
      assert.equal(authorityStat.uid, fs.statSync(path.join(root, 'dist')).uid);
      assert.equal(authorityStat.gid, fs.statSync(path.join(root, 'dist')).gid);
    }
    assert.equal(fs.readFileSync(path.join(root, 'dist', 'snfx-durable-terminal-store.mjs'), 'utf8'),
      terminalSource, 'Prepared terminal outputs participate in the existing staged release writes');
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
    assert.equal(fs.readFileSync(admission, 'utf8'), patchUnknownDirectToolRecovery(admissionSource));
    for (const file of [simple, managed, deferred, compaction, admission, path.join(directory, 'snfx-nemotron-exact-fetch.mjs')]) {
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
  await checkUnknownDirectToolRecovery();
  if (process.argv[2] === '--native-admission') {
    assert.ok(process.argv[3], 'Pass the actual installed agent-core module path');
    await checkUnknownDirectToolRecovery(fs.readFileSync(process.argv[3], 'utf8'));
    console.log('Actual installed native admission: conditional recovery, unchanged directory/declared calls, zero execution and drift controls passed.');
  }
  checkReleasePatcher();
  const { withNemotronExactBudget } = await import('../integrations/openclaw/nemotron-exact-fetch.mjs');
  async function run({ count = 24576, output = 8192, invalid = false, truncated = false,
    requestInput = false, inspectError } = {}) {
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
    if (inspectError) await inspectError(await response.json());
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
  let overflow;
  await run({ count: 24931, inspectError: value => { overflow = value.error; } });
  assert.equal(overflow.code, 'context_length_exceeded');
  assert.equal(overflow.message, "This model's maximum context length is 32768 tokens. However, your messages resulted in 33123 tokens (exact input 24931 plus reserved output 8192).");
  if (process.argv[2] === '--native-overflow') {
    const { pathToFileURL } = require('node:url');
    const root = process.argv[3];
    assert.ok(root, 'Pass the actual installed native dist directory');
    const classifier = await import(pathToFileURL(path.join(root, 'classify-BRO0f9Sd.mjs')).href);
    const helpers = await import(pathToFileURL(path.join(root, 'embedded-agent-helpers-BdPRoYnS.mjs')).href);
    const patterns = await import(pathToFileURL(path.join(root, 'message-patterns-DU8N-ZQt.mjs')).href);
    const accepted = message => {
      assert.equal(classifier.r(message), true);
      assert.equal(classifier.t(message), 'context_overflow');
      assert.equal(patterns.d(message), false, 'Recoverable overflow is not a request-size ceiling');
      assert.equal(helpers._(message), 33123);
    };
    accepted('400 ' + overflow.message);
    assert.throws(() => accepted('400 Context window exceeded: exact input 24931 plus reserved output 8192 exceeds 32768.'),
      assert.AssertionError, 'The old error contract must reproduce the missed native overflow classification');
    assert.equal(classifier.r('rate limit TPM exceeded'), false);
    console.log('Native exact-overflow classification and observed-token extraction passed; old-message negative control failed as expected.');
  }
  const fetch = () => {};
  assert.equal(withNemotronExactBudget({ provider: 'other' }, fetch), fetch);
  console.log('Native deferred projection: lossless JSON, nonidentical/adversarial/image/error/receipt and drift controls passed.');
  console.log('Native discovery: exact MCP operation, native ID precedence, visibility, ambiguity and drift controls passed.');
  console.log('Native admission: conditional deferred recovery, unchanged refusal/directory/declared calls, zero execution and atomic anchor controls passed.');
  console.log('Native compaction: explicit off precedence, unchanged on/default/unknown-provider and anchor controls passed.');
  console.log('Nemotron exact fetch: exact boundary, unchanged thinking/tools, overflow and malformed/truncated controls passed.');
})().catch(error => { console.error(error); process.exitCode = 1; });
