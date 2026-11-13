'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');

const INPUT_SHA256 = '3dd1a2a293d7aae0ea8993a9a7becd65e5a0008f0d0eab608977017e866d4c8f';
const OUTPUT_SHA256 = '7a8b3aa48cc6f1c6c08d568a4b6704381068863c12dade17d0db30e062935d2c';
const GUARD_INPUT_SHA256 = '29fa595b8093dc99bde86f33841b553f4df7df0da52dad14cc16ad2007c8e616';
const GUARD_OUTPUT_SHA256 = 'a1bd780efc845b127ef2b72633c548e874d2f7fe6df70104a0f338d6dc89b349';
const ORIGINAL = 'estimateRenderedPromptTokens(params) + (boundary ? 0 : (replay?.prefixTokens ?? 0) - (replay?.measuredTokens ?? 0))';
const REPLACEMENT = 'estimateRenderedPromptTokens(boundary && !replay && params.systemPromptAlreadyMeasured === true ? { prompt: params.prompt } : params) + (boundary ? 0 : (replay?.prefixTokens ?? 0) - (replay?.measuredTokens ?? 0))';
const GUARD_ANCHOR = 'systemPrompt: params.midTurnPrecheck.getSystemPrompt?.(),';
const FORWARD_ANCHOR = 'const estimateTranscriptPressure = (messages, replay) => estimateTranscriptBoundaryTokenPressure({\n\t\tmessages,\n\t\tsystemPrompt: params.systemPrompt,';

function transformContextPressureBoundary(source) {
  if (typeof source !== 'string'
      || [ORIGINAL, FORWARD_ANCHOR].some(anchor => source.split(anchor).length !== 2)) {
    throw new Error('Expected one unmodified native context-pressure boundary');
  }
  // Only the mid-turn guard knows this foreground is already in provider usage.
  return source.replace(ORIGINAL, REPLACEMENT).replace(FORWARD_ANCHOR,
    FORWARD_ANCHOR + '\n\t\tsystemPromptAlreadyMeasured: params.systemPromptAlreadyMeasured,');
}

function patchContextPressureBoundary(source) {
  if (typeof source !== 'string'
      || createHash('sha256').update(source).digest('hex') !== INPUT_SHA256) {
    throw new Error('Unqualified OpenClaw 2026.10.6 context-pressure bundle');
  }
  const patched = transformContextPressureBoundary(source);
  if (createHash('sha256').update(patched).digest('hex') !== OUTPUT_SHA256) {
    throw new Error('OpenClaw context-pressure output drift');
  }
  return patched;
}

function prepareContextPressurePatch(root) {
  const packageInfo = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  if (packageInfo.version !== '2026.10.6') {
    throw new Error('Only qualified OpenClaw 2026.10.6 context pressure is supported');
  }
  const file = path.join(root, 'dist', 'context-engine-lifecycle-IG5n3p4a.mjs');
  const pressure = patchContextPressureBoundary(fs.readFileSync(file, 'utf8'));
  const guardFile = path.join(root, 'dist', 'attempt-system-prompt-prepare-CPDfxUUf.mjs');
  const guard = fs.readFileSync(guardFile, 'utf8');
  if (createHash('sha256').update(guard).digest('hex') !== GUARD_INPUT_SHA256
      || guard.split(GUARD_ANCHOR).length !== 2) {
    throw new Error('Unqualified OpenClaw 2026.10.6 mid-turn guard bundle');
  }
  const patchedGuard = guard.replace(GUARD_ANCHOR,
    GUARD_ANCHOR + '\n\t\t\t\t\tsystemPromptAlreadyMeasured: true,');
  if (createHash('sha256').update(patchedGuard).digest('hex') !== GUARD_OUTPUT_SHA256) {
    throw new Error('OpenClaw mid-turn guard output drift');
  }
  return new Map([[file, pressure], [guardFile, patchedGuard]]);
}

module.exports = {
  INPUT_SHA256, OUTPUT_SHA256, GUARD_INPUT_SHA256, GUARD_OUTPUT_SHA256,
  ORIGINAL, FORWARD_ANCHOR, transformContextPressureBoundary,
  patchContextPressureBoundary, prepareContextPressurePatch,
};
