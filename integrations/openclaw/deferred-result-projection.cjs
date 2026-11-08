'use strict';

const { createHash } = require('node:crypto');

const OPENCLAW_2026_11_1_TOOL_SEARCH_SHA256 =
  '4faee178be674d78ff34c0cb98636dde60423b85686bede54a767bbc0555805f';
const OPENCLAW_2026_11_1_AGENT_CORE_SHA256 =
  'c535e043d443fe6c75e935aa49c30fa5bf463dafb5a8fa8f1c1ab447754fe433';
const OPENCLAW_2026_11_1_TOOL_SEARCH_PATCH_SHA256 =
  'ecbb1f2072bbef179ec527b976b02c91a3fef6f25b087ca3a557aabeb61991db';
const OPENCLAW_2026_11_1_AGENT_CORE_PATCH_SHA256 =
  'd7c6cf3382a5c1bb9117851f5dd56224fad4fb8dc628b1d935a294ab05059424';

function projectDeferredModelResult(result) {
  const details = result?.details;
  if (!details || typeof details !== 'object' || !Array.isArray(result.content)
      || result.content.length !== 1 || result.content[0]?.type !== 'text') return result;
  const active = new Set();
  function jsonData(value, depth = 0) {
    if (value === null || typeof value === 'string' || typeof value === 'boolean') return true;
    if (typeof value === 'number') return Number.isFinite(value);
    if (typeof value !== 'object' || depth > 128 || active.has(value)) return false;
    const array = Array.isArray(value);
    const prototype = Object.getPrototypeOf(value);
    if (array ? prototype !== Array.prototype : prototype !== Object.prototype && prototype !== null) return false;
    const keys = Reflect.ownKeys(value);
    if (array && keys.length !== value.length + 1) return false;
    active.add(value);
    try {
      return keys.every(key => {
        if (array && key === 'length') return true;
        if (typeof key !== 'string' || key === 'toJSON') return false;
        if (array && (!/^(0|[1-9]\d*)$/.test(key) || Number(key) >= value.length)) return false;
        const property = Object.getOwnPropertyDescriptor(value, key);
        return property.enumerable && Object.hasOwn(property, 'value')
          && jsonData(property.value, depth + 1);
      });
    } finally {
      active.delete(value);
    }
  }
  if (!jsonData(details) || result.content[0].text !== JSON.stringify(details)) return result;
  // The model already has every detail verbatim in the sole text block.
  const { details: duplicate, ...projected } = result;
  return projected;
}

const ORIGINAL_MODEL_RESULT = `const modelResult = images.length > 0 ? {
\t\t\t\t\t\t...callResult.result,
\t\t\t\t\t\tcontent: callResult.result.content.filter((block) => block.type !== "image")
\t\t\t\t\t} : callResult.result;`;

const OPENCLAW_2026_11_1_MODEL_RESULT = `\t\t\t\t\tconst { details: _details, ...modelResult } = callResult.result;
\t\t\t\t\tconst images = callResult.result.content.filter((block) => block.type === "image");
\t\t\t\t\tif (images.length > 0) modelResult.content = modelResult.content.filter((block) => block.type !== "image");`;

function patchDeferredResultProjection(source) {
  if (typeof source !== 'string' || source.includes('projectDeferredModelResult')
      || source.split(ORIGINAL_MODEL_RESULT).length !== 2
      || source.split('result: modelResult').length !== 2
      || !source.includes('details: failureKind ? {')
      || !source.includes('} : callResult')
      || !source.includes('const images = callResult.result.content.filter((block) => block.type === "image");')) {
    throw new Error('Expected unmodified OpenClaw 2026.10.6 deferred result projection');
  }
  const replacement = ORIGINAL_MODEL_RESULT.replace('= images.length', '= projectDeferredModelResult(images.length')
    .replace('} : callResult.result;', '} : callResult.result);');
  return `${projectDeferredModelResult.toString()}\n${source.replace(ORIGINAL_MODEL_RESULT, replacement)}`;
}

function transformDeferredResultProjection2026111(source) {
  if (typeof source !== 'string' || source.includes('projectDeferredModelResult')
      || source.split(OPENCLAW_2026_11_1_MODEL_RESULT).length !== 2
      || source.split('result: modelResult').length !== 2
      || !source.includes('details: failureKind ? {')
      || !source.includes('} : callResult')
      || !source.includes('const callResult = await runtime.call(call.id, call.input, {')) {
    throw new Error('Expected unmodified OpenClaw 2026.11.1 deferred result projection');
  }
  const replacement = `\t\t\t\t\tconst images = callResult.result.content.filter((block) => block.type === "image");
\t\t\t\t\tconst modelResult = projectDeferredModelResult(images.length > 0 ? {
\t\t\t\t\t\t...callResult.result,
\t\t\t\t\t\tcontent: callResult.result.content.filter((block) => block.type !== "image")
\t\t\t\t\t} : callResult.result);`;
  return `${projectDeferredModelResult.toString()}\n${source.replace(OPENCLAW_2026_11_1_MODEL_RESULT, replacement)}`;
}

function patchDeferredResultProjection2026111(source) {
  if (typeof source !== 'string'
      || createHash('sha256').update(source).digest('hex') !== OPENCLAW_2026_11_1_TOOL_SEARCH_SHA256) {
    throw new Error('Unqualified OpenClaw 2026.11.1 tool-search bundle');
  }
  return transformDeferredResultProjection2026111(source);
}

function patchDeferredSearchExactOperation2026111(source) {
  if (typeof source !== 'string'
      || createHash('sha256').update(source).digest('hex') !== OPENCLAW_2026_11_1_TOOL_SEARCH_SHA256) {
    throw new Error('Unqualified OpenClaw 2026.11.1 tool-search bundle');
  }
  const patched = patchDeferredSearchExactOperation(transformDeferredResultProjection2026111(source));
  if (createHash('sha256').update(patched).digest('hex') !== OPENCLAW_2026_11_1_TOOL_SEARCH_PATCH_SHA256) {
    throw new Error('OpenClaw 2026.11.1 tool-search patch output drift');
  }
  return patched;
}

function exactDeferredSearchMatches(entries, spelling) {
  const exactId = entries.find(entry => entry.id === spelling);
  if (exactId) return [exactId];
  const exact = spelling.toLowerCase();
  const names = entries.filter(entry => entry.name.toLowerCase() === exact || entry.id.toLowerCase() === exact);
  if (names.length) return names;
  return entries.filter(entry => entry.source === 'mcp' && entry.mcp?.operation === 'tool'
    && typeof entry.mcp.toolName === 'string' && entry.mcp.toolName.toLowerCase() === exact);
}

const ORIGINAL_SEARCH_EXACT = `const exact = spelling.toLowerCase();
\t\t\tconst exactIdEntry = entries.find((entry) => entry.id === spelling);
\t\t\tconst exactMatches = exactIdEntry ? [exactIdEntry] : entries.filter((entry) => entry.name.toLowerCase() === exact || entry.id.toLowerCase() === exact);`;

function patchDeferredSearchExactOperation(source) {
  if (typeof source !== 'string' || source.includes('exactDeferredSearchMatches')
      || source.split(ORIGINAL_SEARCH_EXACT).length !== 2
      || !source.includes('const entries = visibleCatalogEntries(catalog, options);')
      || !source.includes('const exactMatchSet = new Set(exactMatches);')
      || !source.includes('const hits = scoreLexical(index, tokenizeQuery(query));')) {
    throw new Error('Expected unmodified OpenClaw 2026.10.6 deferred search ranking');
  }
  return `${exactDeferredSearchMatches.toString()}\n${source.replace(ORIGINAL_SEARCH_EXACT,
    'const exactMatches = exactDeferredSearchMatches(entries, spelling);')}`;
}

function unknownDirectToolRecoveryMessage(batch, toolCall) {
  const message = `Tool ${toolCall.name} not found`;
  // Directory mode owns its direct-name resolver; do not change that contract.
  if (batch.config.resolveDeferredTool !== undefined || batch.signal?.aborted
      || !['tool_search', 'tool_describe', 'tool_call'].every(name =>
        batch.currentContext.tools?.some(tool => tool.name === name))) return message;
  return `${message}. Use tool_search to find an available tool, tool_describe to inspect its input schema,`
    + ' then tool_call with the exact result id in id and schema-valid tool parameters in args'
    + ' (tool_call({id, args})). Deferred tool names are not directly callable. This call did not execute a tool.';
}

const ORIGINAL_UNKNOWN_DIRECT_TOOL = 'if (!tool) return immediateToolCallError(`Tool ${toolCall.name} not found`);';
const ORIGINAL_ADMISSION_RESOLUTION = `async function validateToolCallForBatchAdmission(batch, toolCall) {
\tconst resolution = await resolveToolCallTool(batch, toolCall);
\tif (resolution.kind === "error") return immediateToolCallError(batch.signal?.aborted ? "Operation aborted" : coerceErrorMessage(resolution.error));
\tconst tool = resolution.tool;
\t${ORIGINAL_UNKNOWN_DIRECT_TOOL}`;

function patchUnknownDirectToolRecovery(source) {
  if (typeof source !== 'string' || source.includes('unknownDirectToolRecoveryMessage')
      || source.split(ORIGINAL_ADMISSION_RESOLUTION).length !== 2
      || source.split(ORIGINAL_UNKNOWN_DIRECT_TOOL).length !== 2
      || source.split('async function resolveToolCallTool(batch, toolCall) {').length !== 2
      || !source.includes('let tool = batch.currentContext.tools?.find((t) => t.name === toolCall.name);')
      || !source.includes('const resolvedTool = await batch.config.resolveDeferredTool?.({')
      || !source.includes('validatedArgs = validateToolArguments(tool, preparedToolCall);')) {
    throw new Error('Expected unmodified OpenClaw 2026.10.6 unknown direct tool admission');
  }
  return `${unknownDirectToolRecoveryMessage.toString()}\n${source.replace(ORIGINAL_UNKNOWN_DIRECT_TOOL,
    'if (!tool) return immediateToolCallError(unknownDirectToolRecoveryMessage(batch, toolCall));')}`;
}

function patchUnknownDirectToolRecovery2026111(source) {
  if (typeof source !== 'string'
      || createHash('sha256').update(source).digest('hex') !== OPENCLAW_2026_11_1_AGENT_CORE_SHA256) {
    throw new Error('Unqualified OpenClaw 2026.11.1 agent-core bundle');
  }
  const patched = patchUnknownDirectToolRecovery(source);
  if (createHash('sha256').update(patched).digest('hex') !== OPENCLAW_2026_11_1_AGENT_CORE_PATCH_SHA256) {
    throw new Error('OpenClaw 2026.11.1 agent-core patch output drift');
  }
  return patched;
}

module.exports = { projectDeferredModelResult, patchDeferredResultProjection, ORIGINAL_MODEL_RESULT,
  patchDeferredResultProjection2026111, transformDeferredResultProjection2026111,
  patchDeferredSearchExactOperation2026111, patchUnknownDirectToolRecovery2026111,
  OPENCLAW_2026_11_1_TOOL_SEARCH_SHA256, OPENCLAW_2026_11_1_AGENT_CORE_SHA256,
  OPENCLAW_2026_11_1_TOOL_SEARCH_PATCH_SHA256, OPENCLAW_2026_11_1_AGENT_CORE_PATCH_SHA256,
  OPENCLAW_2026_11_1_MODEL_RESULT,
  exactDeferredSearchMatches, patchDeferredSearchExactOperation, ORIGINAL_SEARCH_EXACT,
  unknownDirectToolRecoveryMessage, patchUnknownDirectToolRecovery,
  ORIGINAL_UNKNOWN_DIRECT_TOOL, ORIGINAL_ADMISSION_RESOLUTION };
