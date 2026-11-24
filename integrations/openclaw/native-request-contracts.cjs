'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');

const OWNERS = Object.freeze({
  'tool-search-CGFLo52n.mjs': [
    'a8f9f751357a9bab5783912d4688ee798a5f296fec8cfaafd5645c0ae8a51a6e',
    '61f186433317013b9cbbd2755c6ff7486a37305d7b2dcc90354384d278287c70',
  ],
  'tool-contract-error-BvgeNfwy.mjs': ['e04b858b3fae160f852ed814634079802bdbf20cc3fcb83a122d8d2a201be305'],
  'attempt-system-prompt-prepare-DtoGtPmb.mjs': ['221d8a4fa810d8584d86a6f11b5c33848e22d3964d8fbd7b2d52354d457d8ab9'],
  'builtin-openclaw-DBLj2bV-.mjs': ['129569a342d87dc4011584ce58b2ee14fe3f1213fe2759ea4f1db6684e792346'],
});
const HELPER = 'snfx-native-tool-results.mjs';
const hash = value => createHash('sha256').update(value).digest('hex');
function once(source, before, after) {
  if (source.split(before).length !== 2) throw new Error('Native request contract anchor missing or ambiguous');
  return source.replace(before, after);
}

function transformNativeRequestContracts(sources) {
  const outputs = new Map();
  for (const [name, accepted] of Object.entries(OWNERS)) {
    if (!accepted.includes(hash(sources.get(name) || ''))) throw new Error(`Unqualified native request owner: ${name}`);
  }
  let search = sources.get('tool-search-CGFLo52n.mjs');
  search = 'import { discoverySchema, projectNativeDiscoveryResult, prepareNativeToolResult } from "./snfx-native-tool-results.mjs";\n' + search;
  search = once(search, '\tconst serialized = serializeToolSearchControlResult(payload, options.compact);',
    '\tconst serialized = serializeToolSearchControlResult(Array.isArray(payload) ? projectNativeDiscoveryResult(payload) : payload, options.compact);');
  const batchFormatter = search.match(/function formatToolSearchBatchResponse\(results, networkContent\) \{[\s\S]+?\n\}\n(?=function shouldExposeControlTool)/)?.[0];
  if (!batchFormatter) throw new Error('Native batch discovery formatter missing');
  search = once(search, batchFormatter,
    'function formatToolSearchBatchResponse(results, networkContent) {\n'
      + '\tconst payload = { results };\n'
      + '\tconst { text } = renderToolSearchControlText(JSON.stringify(projectNativeDiscoveryResult(payload), null, 2), networkContent);\n'
      + '\tconst result = textResult(text, payload);\n'
      + '\treturn networkContent ? attachInternalToolResultContentSource(result, "network") : result;\n}\n');
  search = once(search,
    '\t\tinput: entry.source === "openclaw" ? compactToolInputHint(entry.parameters) : "unknown",',
    '\t\tinput: entry.source === "openclaw" ? compactToolInputHint(entry.parameters) : "unknown",\n'
      + '\t\t...discoverySchema(resolveAgentToolExecutionSchema(entry.tool, entry.parameters)),');
  search = once(search, '\t\tparameters: entry.parameters ?? {},',
    '\t\tparameters: resolveAgentToolExecutionSchema(entry.tool, entry.parameters) ?? {},\n'
      + '\t\tschemaCoverage: "complete",\n\t\tschemaInstruction: void 0,');
  search = once(search,
    '\treturn `Invalid arguments for tool "${entry.id}": ${details}.${hint}${signature}`;',
    '\tconst contract = discoverySchema(schema);\n'
      + '\tconst recovery = contract.parameters ? ` Current input schema: ${JSON.stringify(contract.parameters)}.`'
      + ' : ` Read tool_describe with id ${JSON.stringify(entry.id)} for its current schema.`;\n'
      + '\treturn `Invalid arguments for tool "${entry.id}": ${details}.${hint}${signature}${recovery} This call did not execute the tool.`;');
  if (search.includes('const { details: _details, ...modelResult } = callResult.result;')) {
    search = once(search, 'const { details: _details, ...modelResult } = callResult.result;',
      'const { details: _details, ...rawModelResult } = callResult.result;');
    search = once(search, 'if (images.length > 0) modelResult.content = modelResult.content.filter',
      'if (images.length > 0) rawModelResult.content = rawModelResult.content.filter');
  } else {
    search = once(search, 'const modelResult = projectDeferredModelResult(',
      'const rawModelResult = projectDeferredModelResult(');
  }
  search = once(search, '\t\t\t\t\tconst controlResult = formatToolSearchControlResult({',
    '\t\t\t\t\tconst modelResult = await prepareNativeToolResult(toToolSearchJsonSafe(rawModelResult), {\n'
      + '\t\t\t\t\t\tworkspaceDir: ctx.workspaceDir,\n'
      + '\t\t\t\t\t\tassertCurrent: () => {\n'
      + '\t\t\t\t\t\t\tsignal?.throwIfAborted();\n'
      + '\t\t\t\t\t\t\tctx.abortSignal?.throwIfAborted();\n'
      + '\t\t\t\t\t\t\tif (resolveCatalog(ctx) !== catalog) throw new Error("Native tool catalog changed after execution; do not retry effects for output.");\n'
      + '\t\t\t\t\t\t}\n'
      + '\t\t\t\t\t});\n'
      + '\t\t\t\t\tconst controlResult = formatToolSearchControlResult({');
  outputs.set('tool-search-CGFLo52n.mjs', search);

  const hints = once(sources.get('tool-contract-error-BvgeNfwy.mjs'),
    '\tconst enumUnion = compactLiteralUnion(schema.enum, limits);\n\tif (enumUnion) return finish(enumUnion);',
    '\tconst enumUnion = compactLiteralUnion(schema.enum, limits);\n\tif (enumUnion) return finish(enumUnion);\n'
      + '\tif (Object.hasOwn(schema, "enum")) return UNKNOWN_HINT;');
  outputs.set('tool-contract-error-BvgeNfwy.mjs', hints);

  let prompt = 'import { projectNativeToolContext } from "./snfx-native-tool-results.mjs";\n'
    + sources.get('attempt-system-prompt-prepare-DtoGtPmb.mjs');
  prompt = once(prompt,
    'import { a as estimateRenderedLlmBoundaryTokenPressure, r as checkMidTurnPrecheck }',
    'import { a as estimateRenderedLlmBoundaryTokenPressure, c as resolveProjectedRequestPressure, r as checkMidTurnPrecheck }');
  prompt = once(prompt, '\t\tcheckMidTurnPrecheck: (request) => {',
    '\t\tprojectToolContext: (context, options) => projectNativeToolContext(context, {\n'
      + '\t\t\tworkspaceDir: input.effectiveWorkspace,\n'
      + '\t\t\t...options,\n'
      + '\t\t\testimate: (projected) => {\n'
      + '\t\t\t\tconst request = { context: projected, contextTokenBudget, toolResultMaxChars,\n'
      + '\t\t\t\t\treserveTokens: settingsManager.getCompactionReserveTokens() };\n'
      + '\t\t\t\tconst fresh = resolveProjectedRequestPressure(request);\n'
      + '\t\t\t\tconst previous = options.previousRequest;\n'
      + '\t\t\t\tif (!previous || previous.messageCount > context.messages.length\n'
      + '\t\t\t\t\t|| projected.messages.slice(0, previous.messageCount).some((message, index) => message !== context.messages[index])) return fresh;\n'
      + '\t\t\t\tconst anchored = resolveProjectedRequestPressure({ ...request, previousRequest: previous });\n'
      + '\t\t\t\treturn anchored.estimatedPromptTokens > fresh.estimatedPromptTokens ? anchored : fresh;\n'
      + '\t\t\t}\n'
      + '\t\t}),\n'
      + '\t\tcheckMidTurnPrecheck: (request) => {');
  prompt = once(prompt, '\t\t\tconst requestAnchor = foregroundRequest ? input.onModelRequest?.(model, requestContext) : void 0;',
    '\t\t\tif (foregroundRequest && input.projectToolContext) {\n'
      + '\t\t\t\tconst projected = await input.projectToolContext(requestContext, { assertCurrent: assertRequestCurrent });\n'
      + '\t\t\t\tassertRequestCurrent();\n'
      + '\t\t\t\tif (projected !== requestContext) {\n'
      + '\t\t\t\t\trequestContext = projected;\n'
      + '\t\t\t\t\tdeclarePromptHistoryRewrite({ ...attempt, reason: "pruning" });\n'
      + '\t\t\t\t}\n'
      + '\t\t\t}\n'
      + '\t\t\tconst requestAnchor = foregroundRequest ? input.onModelRequest?.(model, requestContext) : void 0;');
  outputs.set('attempt-system-prompt-prepare-DtoGtPmb.mjs', prompt);
  let builtin = once(sources.get('builtin-openclaw-DBLj2bV-.mjs'),
    '\t\t\tonModelRequest: preparedStreamRuntime.cache.onModelRequest,',
    '\t\t\tprojectToolContext: preparedStreamRuntime.cache.projectToolContext,\n'
      + '\t\t\tonModelRequest: preparedStreamRuntime.cache.onModelRequest,');
  builtin = once(builtin, '\t\t/** Returns the measured predecessor that may anchor this exact request\'s pressure. */',
    '\t\tprojectToolContext: (context, options) => contextGuards.projectToolContext(context, {\n'
      + '\t\t\t...options, previousRequest: cacheObserver.getContextUsage()\n'
      + '\t\t}),\n'
      + '\t\t/** Returns the measured predecessor that may anchor this exact request\'s pressure. */');
  builtin = once(builtin,
    'const { onModelRequest, onModelUsage, getPromptCacheObservation, isModelCallActive } = installEmbeddedAttemptStreamGuards',
    'const { onModelRequest, onModelUsage, projectToolContext, getPromptCacheObservation, isModelCallActive } = installEmbeddedAttemptStreamGuards');
  builtin = once(builtin, '\t\tcache: {\n\t\t\tonModelRequest,',
    '\t\tcache: {\n\t\t\tprojectToolContext,\n\t\t\tonModelRequest,');
  outputs.set('builtin-openclaw-DBLj2bV-.mjs', builtin);
  outputs.set(HELPER, fs.readFileSync(path.join(__dirname, 'native-tool-results.mjs'), 'utf8'));
  return outputs;
}

function prepareNativeRequestContracts(root) {
  if (JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version !== '2026.11.3') {
    throw new Error('Native request contracts require qualified OpenClaw 2026.11.3 owners');
  }
  const dist = path.join(root, 'dist');
  if (fs.existsSync(path.join(dist, HELPER))) throw new Error('Native request contracts are already installed');
  const sources = new Map(Object.keys(OWNERS).map(name => [name, fs.readFileSync(path.join(dist, name), 'utf8')]));
  return new Map([...transformNativeRequestContracts(sources)].map(([name, value]) => [path.join(dist, name), value]));
}

if (require.main === module) {
  if (process.argv[2] !== '--image-build' || process.argv.length !== 4) {
    throw new Error('Use native-request-contracts.cjs --image-build <disposable-native-root>; never patch a running Gateway');
  }
  const outputs = prepareNativeRequestContracts(process.argv[3]);
  for (const [file, content] of outputs) fs.writeFileSync(file, content);
}
module.exports = { OWNERS, HELPER, transformNativeRequestContracts, prepareNativeRequestContracts };
