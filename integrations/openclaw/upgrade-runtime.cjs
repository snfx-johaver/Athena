'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { patchDeferredResultProjection, patchDeferredSearchExactOperation,
  patchUnknownDirectToolRecovery } = require('./deferred-result-projection.cjs');
const { patchCompactionThinkingOverride } = require('./compaction-thinking-override.cjs');
const { prepareDurableTerminalPatch } = require('./durable-terminal-receipts.cjs');
const { prepareAgentRunAuthorityPatch } = require('./agent-run-authority.cjs');
const { prepareNativeContinuationProducerPatch } = require('./native-continuation-producer.cjs');
const { prepareNativeContinuityJournalPatch } = require('./native-continuity-journal-patch.cjs');
const { prepareNativeContinuityResetPatch } = require('./native-continuation-reset.cjs');
const { prepareMaintenanceConfigPatch } = require('./maintenance-config.cjs');
const { patchMidturnSchemaBudget } = require('./midturn-schema-budget.cjs');

function replaceOnce(source, before, after) {
  if (source.split(before).length !== 2) throw new Error('Release transport anchor missing or ambiguous');
  return source.replace(before, after);
}

function patchManagedNemotronContextClamp(source) {
  const anchor = 'if (clampedMaxTokens > remainingBudget) {';
  const guard = 'if (clampedMaxTokens > remainingBudget && !(policy.mode === "managed"'
    + ' && model.api === "openai-completions" && model.provider === "vllm"'
    + ' && model.id === "nemotron")) {';
  if (typeof source !== 'string'
      || source.split(anchor).length !== 2
      || !source.includes('const remainingBudget = Math.max(0, effectiveContextTokens - estimatedInputTokens - 1);')
      || !source.includes('const estimatedInputTokens = estimateOpenAICompletionsInputTokens(params);')
      || !source.includes('if (maxTokenBudget.clampToModelMaxTokens && clampedMaxTokens !== void 0 && modelMaxTokens !== void 0 && clampedMaxTokens > modelMaxTokens) {')
      || source.includes('managed Nemotron exact-token guard')) {
    throw new Error('Expected unmodified OpenClaw 2026.10.6 context-budget clamp');
  }
  return source.replace(anchor, `/* managed Nemotron exact-token guard */\n\t\t\t${guard}`);
}

function patchRelease(root) {
  const packageInfo = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  if (packageInfo.version !== '2026.10.6') throw new Error('Only qualified OpenClaw 2026.10.6 is supported');
  const directory = path.join(root, 'node_modules', '@openclaw', 'ai', 'dist');
  const patches = [
    ['provider-transport-turn-state-O5JWdUL4.mjs',
      'fetch: getAiTransportHost().buildModelFetch(model)',
      'fetch: withNemotronExactBudget(model, getAiTransportHost().buildModelFetch(model))'],
    ['openai-completions-transport-BV-OXX85.mjs',
      'fetch: doneDetectingFetch,',
      'fetch: withNemotronExactBudget(model, doneDetectingFetch, baseFetch),'],
  ];
  const outputs = patches.map(([name, before, after]) => {
    const file = path.join(directory, name);
    const source = fs.readFileSync(file, 'utf8');
    if (source.includes('withNemotronExactBudget')) throw new Error('Release already patched');
    return [file, "import { withNemotronExactBudget } from './snfx-nemotron-exact-fetch.mjs';\n"
      + replaceOnce(source, before, after)];
  });
  const managedFile = path.join(directory, 'openai-completions-transport-BV-OXX85.mjs');
  const managedPatched = outputs.find(([file]) => file === managedFile)?.[1];
  if (!managedPatched || !managedPatched.includes('withNemotronExactBudget(model, doneDetectingFetch, baseFetch)')
      || !managedPatched.includes('function createManagedCompletionsClient')) {
    throw new Error('Managed Nemotron exact-token guard is not installed on the managed client');
  }
  const clampPatched = patchManagedNemotronContextClamp(managedPatched);
  const managedIndex = outputs.findIndex(([file]) => file === managedFile);
  outputs[managedIndex] = [managedFile, clampPatched];
  const exactFetch = path.join(directory, 'snfx-nemotron-exact-fetch.mjs');
  if (fs.existsSync(exactFetch)) throw new Error('Release already patched');
  const fetchSource = fs.readFileSync(path.join(__dirname, 'nemotron-exact-fetch.mjs'), 'utf8');
  if (!fetchSource.includes('!Number.isSafeInteger(output)')
      || !fetchSource.includes('model.maxTokens < output')
      || !fetchSource.includes('measured.tokens.length !== measured.count')
      || !fetchSource.includes('const context = Math.min(model.contextWindow, measured.max_model_len);')
      || !fetchSource.includes('measured.count + output > context')
      || !fetchSource.includes('return completionFetch(input, init)')) {
    throw new Error('Exact Nemotron fetch guard is missing its model/context checks');
  }
  const deferredFile = path.join(root, 'dist', 'tool-search-D_s5U4af.mjs');
  const deferredPatched = patchDeferredSearchExactOperation(
    patchDeferredResultProjection(fs.readFileSync(deferredFile, 'utf8')));
  const compactionFile = path.join(root, 'dist', 'compact-CtMGhqaR.mjs');
  const compactionPatched = patchCompactionThinkingOverride(fs.readFileSync(compactionFile, 'utf8'));
  const admissionFile = path.join(root, 'dist', 'agent-core-CTKWI3oI.mjs');
  const admissionPatched = patchUnknownDirectToolRecovery(fs.readFileSync(admissionFile, 'utf8'));
  const promptFile = path.join(root, 'dist', 'attempt-system-prompt-prepare-CPDfxUUf.mjs');
  const promptPatched = patchMidturnSchemaBudget(fs.readFileSync(promptFile, 'utf8'));
  const terminalOutputs = prepareDurableTerminalPatch(root);
  const authorityOutputs = prepareAgentRunAuthorityPatch(root);
  const nativeOutputs = new Map([...terminalOutputs, ...authorityOutputs,
    ...prepareNativeContinuationProducerPatch(root, authorityOutputs),
    ...prepareNativeContinuityJournalPatch(root), ...prepareNativeContinuityResetPatch(root),
    ...prepareMaintenanceConfigPatch(root)]);
  const staged = [...outputs.map(([file, content]) => [`${file}.${process.pid}.tmp`, file, content]),
    [`${deferredFile}.${process.pid}.tmp`, deferredFile, deferredPatched],
    [`${compactionFile}.${process.pid}.tmp`, compactionFile, compactionPatched],
    [`${admissionFile}.${process.pid}.tmp`, admissionFile, admissionPatched],
    [`${promptFile}.${process.pid}.tmp`, promptFile, promptPatched],
    ...[...nativeOutputs].map(([file, content]) => {
      const owner = fs.existsSync(file) ? fs.statSync(file)
        : { ...fs.statSync(path.dirname(file)), mode: 0o644 };
      return [`${file}.${process.pid}.tmp`, file, content, owner];
    }),
    [`${exactFetch}.${process.pid}.tmp`, exactFetch, fetchSource]];
  try {
    for (const [temporary, , content, owner] of staged) {
      fs.writeFileSync(temporary, content, { flag: 'wx' });
      if (owner) {
        fs.chmodSync(temporary, owner.mode & 0o777);
        if (process.platform !== 'win32') fs.chownSync(temporary, owner.uid, owner.gid);
      }
    }
    for (const [temporary, file] of staged) fs.renameSync(temporary, file);
  } catch (error) {
    for (const [temporary] of staged) fs.rmSync(temporary, { force: true });
    throw error;
  }
}

if (require.main === module) patchRelease(process.argv[2] || '/app');
module.exports = { patchManagedNemotronContextClamp, patchRelease };
