'use strict';

const { createHash } = require('node:crypto');

const OPENCLAW_2026_11_1_COMPACTION_SHA256 =
  '00703e39b0e8d4b334a5d41948c21727c6d33fdf55a3d17b76afdb421d4906bc';
const OPENCLAW_2026_11_1_COMPACTION_PATCH_SHA256 =
  '52e71b516e7214649b2d2ddb4e5c3f696672954e5ef2a2c825d6fea15243107e';

/* global resolveOpenAICompletionsCompat, resolveOpenAIRequestReasoning, resolvePreparedExtraParams,
  resolveAliasedParamValue, sanitizeExtraParamsRecord, normalizeProviderId, log */
// Injected into the pinned native module; these bindings remain native-owned.
function resolveCompactionThinkingOverride(params, providerThinkingLevel, preparedExtraParams) {
  const model = params.effectiveModel;
  if (params.thinkLevel !== 'off' || providerThinkingLevel !== 'off'
      || normalizeProviderId(params.provider) !== 'vllm'
      || normalizeProviderId(model.provider) !== 'vllm'
      || !model.reasoning || model.api !== 'openai-completions'
      || resolveOpenAICompletionsCompat(model).thinkingFormat !== 'qwen-chat-template'
      || resolveOpenAIRequestReasoning(model, model.thinkingLevelMap?.off ?? 'off').thinkingEnabled !== false) {
    return;
  }
  const effective = preparedExtraParams ?? resolvePreparedExtraParams({
    cfg: params.config,
    provider: params.provider,
    modelId: params.modelId,
    thinkingLevel: providerThinkingLevel,
    agentId: params.sessionAgentId,
    workspaceDir: params.effectiveWorkspace,
    model,
    agentDir: params.agentDir,
    auth: params.runtimePlan?.auth.selectedAuthMode ? {
      mode: params.runtimePlan.auth.selectedAuthMode,
      authFlow: params.runtimePlan.auth.selectedAuthFlow,
    } : undefined,
  });
  function record(value, name) {
    if (value === undefined || value === null) return {};
    if (typeof value !== 'object' || Array.isArray(value)) {
      log.warn(`ignoring invalid ${name} param: ${typeof value === 'string' ? value : typeof value}`);
      return {};
    }
    return Object.fromEntries(Object.entries(sanitizeExtraParamsRecord(value) ?? {})
      .filter(([, entry]) => entry !== undefined));
  }
  const kwargs = record(resolveAliasedParamValue([effective],
    ['chat_template_kwargs', 'chatTemplateKwargs']), 'chat_template_kwargs');
  const body = record(resolveAliasedParamValue([effective], ['extra_body', 'extraBody']), 'extra_body');
  const override = { chat_template_kwargs: { ...kwargs, enable_thinking: false } };
  // Native extra_body is applied after kwargs, so its template projection must agree.
  if (Object.hasOwn(body, 'chat_template_kwargs')) {
    override.extra_body = {
      ...body,
      chat_template_kwargs: {
        ...record(body.chat_template_kwargs, 'extra_body.chat_template_kwargs'),
        enable_thinking: false,
      },
    };
  }
  return { preparedExtraParams: effective, override };
}

const COMPACTION_APPLY_ANCHOR = '...applyExtraParamsToAgent(params.session.agent, params.config, params.provider, params.modelId, void 0, providerThinkingLevel, params.sessionAgentId, params.effectiveWorkspace, params.effectiveModel, params.agentDir, void 0, {';
const COMPACTION_PREPARED_ANCHOR = '...preparedRuntimeExtraParams ? { preparedExtraParams: preparedRuntimeExtraParams } : {},';
const COMPACTION_RETURN_ANCHOR = '\treturn {\n\t\t' + COMPACTION_APPLY_ANCHOR;
const OPENCLAW_2026_11_1_COMPACTION_IMPORT =
  'import { t as applyExtraParamsToAgent } from "./extra-params--B6gQSPZ.mjs";';
const OPENCLAW_2026_11_1_COMPACTION_RETURN_ANCHOR =
  '\treturn {\n\t\t...applyExtraParamsToAgent(params.session.agent, params.config, params.provider, params.modelId, void 0, providerThinkingLevel, params.sessionAgentId, params.effectiveWorkspace, params.effectiveModel, params.agentDir, void 0, {';

function patchCompactionThinkingOverride(source) {
  const imports = 'import { t as applyExtraParamsToAgent } from "./extra-params-BInExJXO.mjs";';
  if (typeof source !== 'string' || source.includes('resolveCompactionThinkingOverride')
      || [imports, COMPACTION_RETURN_ANCHOR, COMPACTION_PREPARED_ANCHOR,
        'const providerThinkingLevel = mapThinkingLevelForProvider(params.thinkLevel, params.effectiveModel);',
        'const preparedRuntimeExtraParams = params.runtimePlan?.transport.resolveExtraParams({']
        .some(anchor => source.split(anchor).length !== 2)) {
    throw new Error('Expected unmodified OpenClaw 2026.10.6 compaction stream preparation');
  }
  return source.replace(imports,
    'import { a as resolvePreparedExtraParams, t as applyExtraParamsToAgent } from "./extra-params-BInExJXO.mjs";\n'
    + 'import { resolveOpenAICompletionsCompat } from "@openclaw/ai/transports";\n'
    + 'import { resolveOpenAIRequestReasoning } from "./plugin-sdk/llm.js";\n'
    + 'import { normalizeProviderId } from "./plugin-sdk/provider-model-metadata.js";\n'
    + 'import { a as sanitizeExtraParamsRecord, r as resolveAliasedParamValue } from "./model-extra-params-CQC82llz.mjs";\n'
    + `${resolveCompactionThinkingOverride.toString()}\n`)
    .replace(COMPACTION_RETURN_ANCHOR,
      '\tconst summaryThinkingOverride = resolveCompactionThinkingOverride(params, providerThinkingLevel, preparedRuntimeExtraParams);\n'
      + COMPACTION_RETURN_ANCHOR.replace('modelId, void 0,', 'modelId, summaryThinkingOverride?.override,'))
    .replace(COMPACTION_PREPARED_ANCHOR,
      '...(summaryThinkingOverride?.preparedExtraParams ?? preparedRuntimeExtraParams) ? { preparedExtraParams: summaryThinkingOverride?.preparedExtraParams ?? preparedRuntimeExtraParams } : {},');
}

function transformCompactionThinkingOverride2026111(source) {
  if (typeof source !== 'string' || source.includes('resolveCompactionThinkingOverride')
      || [OPENCLAW_2026_11_1_COMPACTION_IMPORT, OPENCLAW_2026_11_1_COMPACTION_RETURN_ANCHOR,
        '...preparedRuntimeExtraParams ? { preparedExtraParams: preparedRuntimeExtraParams } : {},',
        'modelCallUrgency: params.modelCallUrgency,',
        'const providerThinkingLevel = mapThinkingLevelForProvider(params.thinkLevel, params.effectiveModel);',
        'const preparedRuntimeExtraParams = params.runtimePlan?.transport.resolveExtraParams({']
        .some(anchor => source.split(anchor).length !== 2)) {
    throw new Error('Expected unmodified OpenClaw 2026.11.1 compaction stream preparation');
  }
  const updatedImport = 'import { a as resolvePreparedExtraParams, t as applyExtraParamsToAgent }'
    + ' from "./extra-params--B6gQSPZ.mjs";\n'
    + 'import { resolveOpenAICompletionsCompat } from "@openclaw/ai/transports";\n'
    + 'import { resolveOpenAIRequestReasoning } from "./plugin-sdk/llm.js";\n'
    + 'import { normalizeProviderId } from "./plugin-sdk/provider-model-metadata.js";\n'
    + 'import { a as sanitizeExtraParamsRecord, r as resolveAliasedParamValue }'
    + ' from "./model-extra-params-HwiZgNCH.mjs";\n'
    + `${resolveCompactionThinkingOverride.toString()}\n`;
  return source.replace(OPENCLAW_2026_11_1_COMPACTION_IMPORT, updatedImport)
    .replace(OPENCLAW_2026_11_1_COMPACTION_RETURN_ANCHOR,
      '\tconst summaryThinkingOverride = resolveCompactionThinkingOverride(params, providerThinkingLevel, preparedRuntimeExtraParams);\n'
      + OPENCLAW_2026_11_1_COMPACTION_RETURN_ANCHOR.replace('modelId, void 0,', 'modelId, summaryThinkingOverride?.override,'))
    .replace('...preparedRuntimeExtraParams ? { preparedExtraParams: preparedRuntimeExtraParams } : {},',
      '...(summaryThinkingOverride?.preparedExtraParams ?? preparedRuntimeExtraParams) ? { preparedExtraParams: summaryThinkingOverride?.preparedExtraParams ?? preparedRuntimeExtraParams } : {},');
}

function patchCompactionThinkingOverride2026111(source) {
  if (typeof source !== 'string'
      || createHash('sha256').update(source).digest('hex') !== OPENCLAW_2026_11_1_COMPACTION_SHA256) {
    throw new Error('Unqualified OpenClaw 2026.11.1 compaction bundle');
  }
  const patched = transformCompactionThinkingOverride2026111(source);
  if (createHash('sha256').update(patched).digest('hex') !== OPENCLAW_2026_11_1_COMPACTION_PATCH_SHA256) {
    throw new Error('OpenClaw 2026.11.1 compaction patch output drift');
  }
  return patched;
}

module.exports = {
  resolveCompactionThinkingOverride, patchCompactionThinkingOverride,
  patchCompactionThinkingOverride2026111, transformCompactionThinkingOverride2026111,
  OPENCLAW_2026_11_1_COMPACTION_SHA256, OPENCLAW_2026_11_1_COMPACTION_PATCH_SHA256,
  COMPACTION_APPLY_ANCHOR, COMPACTION_PREPARED_ANCHOR,
};
