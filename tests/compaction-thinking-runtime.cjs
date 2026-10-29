'use strict';

// Read-only qualifier for the pinned application tree. All completion sinks are mocks.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { pathToFileURL } = require('node:url');
const { stripTypeScriptTypes } = require('node:module');
const { spawnSync } = require('node:child_process');
const { patchCompactionThinkingOverride } = require('../integrations/openclaw/compaction-thinking-override.cjs');

const root = process.argv[2] && path.resolve(process.argv[2]);
if (!root) throw new Error('Pass the read-only OpenClaw 2026.10.6 application root');
assert.equal(JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version, '2026.10.6');

function nativeFunction(source, name, bindings) {
  const start = source.indexOf(`function ${name}(`);
  const end = source.indexOf('\n}', start);
  assert.ok(start >= 0 && end > start, `Missing pinned native function ${name}`);
  const asyncStart = source.slice(start - 6, start) === 'async ' ? start - 6 : start;
  return vm.compileFunction(`${source.slice(asyncStart, end + 2)}\nreturn ${name};`,
    Object.keys(bindings))(...Object.values(bindings));
}

function providerModule(file, bindings) {
  const source = fs.readFileSync(path.join(root, 'extensions', 'vllm', file), 'utf8');
  const withoutImports = source.replace(/^import[\s\S]*?from\s+["'][^"']+["'];\s*/gm, '');
  const names = [...withoutImports.matchAll(/^export (?:async )?function (\w+)\(/gm)].map(match => match[1]);
  assert.ok(names.length, 'Native provider must expose function exports');
  const js = stripTypeScriptTypes(withoutImports, { mode: 'transform' }).replace(/^export /gm, '');
  return vm.compileFunction(`${js}\nreturn {${names.join(',')}};`,
    Object.keys(bindings))(...Object.values(bindings));
}

(async () => {
  const moduleAt = relative => import(pathToFileURL(path.join(root, relative)).href);
  const llm = await moduleAt('dist/plugin-sdk/llm.js');
  const shared = await moduleAt('dist/plugin-sdk/provider-stream-shared.js');
  const thinking = await moduleAt('dist/plugin-sdk/provider-thinking-runtime.js');
  const metadata = await moduleAt('dist/plugin-sdk/provider-model-metadata.js');
  const transports = await moduleAt('node_modules/@openclaw/ai/dist/transports.mjs');
  const nativeExtras = await moduleAt('dist/model-extra-params-CQC82llz.mjs');
  const { r: payloadPolicy } = await moduleAt('dist/ai-transport-runtime-host-BX-WnpRd.mjs');
  const policy = providerModule('thinking-policy.ts', {
    normalizeProviderId: metadata.normalizeProviderId,
    resolveEffortThinkingProfile: thinking.resolveEffortThinkingProfile,
  });
  const provider = providerModule('stream.ts', {
    ...policy, normalizeProviderId: metadata.normalizeProviderId,
    resolveOpenAIRequestReasoning: llm.resolveOpenAIRequestReasoning,
    composeProviderStreamWrappers: shared.composeProviderStreamWrappers,
    createPayloadPatchStreamWrapper: shared.createPayloadPatchStreamWrapper,
    setQwenChatTemplateThinking: shared.setQwenChatTemplateThinking,
  });
  const transportSource = fs.readFileSync(path.join(root,
    'node_modules/@openclaw/ai/dist/openai-completions-transport-BV-OXX85.mjs'), 'utf8');
  const applyReasoning = nativeFunction(transportSource, 'applyCompletionsReasoningAndRouting', {});
  const compactSource = fs.readFileSync(path.join(root, 'dist/compact-CtMGhqaR.mjs'), 'utf8');
  const patched = patchCompactionThinkingOverride(compactSource);
  const syntax = spawnSync(process.execPath, ['--check', '--input-type=module'],
    { input: patched, encoding: 'utf8' });
  assert.equal(syntax.status, 0, `Full patched module must parse: ${syntax.stderr}`);
  const bindings = {
    resolveOpenAICompletionsCompat: transports.resolveOpenAICompletionsCompat,
    resolveOpenAIRequestReasoning: llm.resolveOpenAIRequestReasoning,
    normalizeProviderId: metadata.normalizeProviderId,
    resolveAliasedParamValue: nativeExtras.r,
    sanitizeExtraParamsRecord: nativeExtras.a,
    resolvePreparedExtraParams: () => { throw new Error('Fixture must reuse prepared native extras'); },
    log: { warn: message => { throw new Error(message); } },
  };
  const summaryOverride = nativeFunction(patched, 'resolveCompactionThinkingOverride', bindings);
  const captures = [];
  const model = { id: 'generic-reasoning-fixture', provider: 'vllm', api: 'openai-completions',
    reasoning: true, contextWindow: 32768, maxTokens: 8192,
    compat: { thinkingFormat: 'qwen-chat-template' }, baseUrl: 'http://fixture.invalid/v1' };
  const extras = { chat_template_kwargs: { enable_thinking: true, custom: 'retained' }, seed: 17 };
  const body = { model: model.id, messages: [{ role: 'user', content: 'Offline fixture' }], max_tokens: 6553 };
  async function sink(candidate, _context, options) {
    const payload = structuredClone(body);
    applyReasoning(payload, candidate,
      llm.resolveOpenAIRequestReasoning(candidate, options.reasoning),
      transports.resolveOpenAICompletionsCompat(candidate), 'direct');
    await options.onPayload?.(payload, candidate);
    return JSON.stringify(payload);
  }
  function applyNativeExtraSeam(agent, _cfg, providerId, modelId, override, level,
    _agentId, _workspace, candidate, _agentDir, _transport, options) {
    const wrapped = provider.wrapVllmProviderStream({
      provider: providerId, modelId, model: candidate, thinkingLevel: level, streamFn: agent.streamFn,
    }) ?? agent.streamFn;
    agent.streamFn = payloadPolicy(wrapped, [options.preparedExtraParams, override]);
    return { effectiveExtraParams: options.preparedExtraParams };
  }
  const preparationBindings = {
    resolveCompactionThinkingOverride: summaryOverride,
    resolveEmbeddedAgentApiKey: () => { throw new Error('No credential calls permitted'); },
    resolveEmbeddedAgentBaseStreamFn: ({ session }) => session.agent.streamFn,
    resolveEmbeddedAgentStream: ({ currentStreamFn }) => ({ streamFn: currentStreamFn }),
    resolveProviderTextTransforms: () => undefined,
    getModelProviderRuntimePluginHandle: () => undefined,
    mapThinkingLevelForProvider: level => level,
    applyExtraParamsToAgent: applyNativeExtraSeam,
  };
  const originalPrepare = nativeFunction(compactSource, 'prepareCompactionSessionAgent', preparationBindings);
  const changedPrepare = nativeFunction(patched, 'prepareCompactionSessionAgent', preparationBindings);
  async function summary(prepare, level, configured = extras, candidate = model) {
    const session = { agent: { streamFn: sink } };
    await prepare({
      session, thinkLevel: level, effectiveModel: candidate, provider: candidate.provider,
      modelId: candidate.id, config: {}, runtimePlan: { auth: {},
        transport: { resolveExtraParams: () => configured } },
    });
    return session.agent.streamFn(candidate, {}, { reasoning: level, maxTokens: 6553 });
  }
  async function ordinary(level) {
    const agent = { streamFn: sink };
    applyNativeExtraSeam(agent, {}, 'vllm', model.id, undefined, level,
      undefined, undefined, model, undefined, undefined, { preparedExtraParams: extras });
    return agent.streamFn(model, {}, { reasoning: level, maxTokens: 6553 });
  }
  const ordinaryBefore = await Promise.all(['low', 'off'].map(ordinary));
  for (const level of ['low', 'high', undefined]) {
    assert.equal(await summary(changedPrepare, level), await summary(originalPrepare, level));
  }
  for (const candidate of [
    { ...model, provider: 'unknown' }, { ...model, provider: 'ollama' },
    { ...model, compat: { thinkingFormat: 'qwen' } }, { ...model, reasoning: false },
  ]) assert.equal(await summary(changedPrepare, 'off', extras, candidate),
    await summary(originalPrepare, 'off', extras, candidate));
  for (const configured of [
    extras,
    { chatTemplateKwargs: extras.chat_template_kwargs },
    { ...extras, extra_body: { chat_template_kwargs: { enable_thinking: true, custom: 42 }, seed: 9 } },
    { chatTemplateKwargs: extras.chat_template_kwargs,
      extraBody: { chat_template_kwargs: { enable_thinking: true, custom: 42 }, seed: 9 } },
  ]) {
    const before = await summary(originalPrepare, 'off', configured);
    const after = await summary(changedPrepare, 'off', configured);
    const expected = JSON.parse(before);
    assert.equal(expected.chat_template_kwargs.enable_thinking, true,
      'Unpatched native preparation must reproduce the hostile configured-true precedence');
    expected.chat_template_kwargs.enable_thinking = false;
    assert.equal(after, JSON.stringify(expected), 'Only summary thinking flag may change');
    captures.push({ before: JSON.parse(before).chat_template_kwargs, after: JSON.parse(after).chat_template_kwargs });
  }
  assert.deepEqual(await Promise.all(['low', 'off'].map(ordinary)), ordinaryBefore,
    'Ordinary on/off payload bytes remain unchanged after all patched summary paths');
  assert.equal(extras.chat_template_kwargs.enable_thinking, true);
  console.log(JSON.stringify({ controls: 'native summary seam/provider/transport precedence passed',
    captures, inferenceCalls: 0, configurationWrites: 0 }));
})().catch(error => { console.error(error); process.exitCode = 1; });
