'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');
const { spawnSync } = require('node:child_process');
const { patchRelease: patchQualifiedRelease } = require('../integrations/openclaw/upgrade-runtime.cjs');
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
  const owners = {
    './durable-terminal-receipts.cjs': ['prepareDurableTerminalPatch', 'terminal'],
    './agent-run-authority.cjs': ['prepareAgentRunAuthorityPatch', 'authority'],
    './native-continuation-producer.cjs': ['prepareNativeContinuationProducerPatch', 'producer'],
    './native-continuity-journal-patch.cjs': ['prepareNativeContinuityJournalPatch', 'journal'],
    './native-continuation-reset.cjs': ['prepareNativeContinuityResetPatch', 'reset'],
    './maintenance-config.cjs': ['prepareMaintenanceConfigPatch', 'maintenance'],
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
  console.log('Generic runtime patches: compaction, deferred projection/search, admission and transactional native-owner controls passed.');
})().catch(error => { console.error(error); process.exitCode = 1; });
