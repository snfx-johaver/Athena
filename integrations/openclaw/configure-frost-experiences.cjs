'use strict';

function configureFrostExperiences(source, { skillsPromptChars = 7000, transcriptBytes = 98304 } = {}) {
  if (!source || Array.isArray(source) || typeof source !== 'object'
      || !source.agents?.defaults || !source.agents?.entries?.frost || !source.agents?.entries?.forge
      || !Number.isSafeInteger(skillsPromptChars) || skillsPromptChars < 7000
      || !Number.isSafeInteger(transcriptBytes) || transcriptBytes < 65536) {
    throw new Error('Require resolved Frost and Forge agent settings and bounded, complete-catalog budgets.');
  }
  const resolved = value => !value || typeof value !== 'object'
    || !Object.hasOwn(value, '$include') && Object.values(value).every(resolved);
  if (!resolved(source)) throw new Error('Resolve native configuration includes before applying experience defaults.');
  const config = structuredClone(source);
  const frost = config.agents.entries.frost;
  const forge = config.agents.entries.forge;
  const forgeModel = typeof forge.model === 'string' ? forge.model : forge.model?.primary;
  if (forgeModel !== 'github-copilot/gpt-6.2-sol'
      || forge.model?.fallbacks?.length > 0) {
    throw new Error('FORGE must use the explicit frontier model without automatic fallbacks.');
  }
  for (const [id, entry] of Object.entries(config.agents.entries)) {
    entry.tools ||= {};
    entry.tools.fs = { ...entry.tools.fs, workspaceOnly: true };
    if (id !== 'forge' && entry.tools.codeMode?.enabled !== false) {
      entry.tools.codeMode = { ...(entry.tools.codeMode || {}), enabled: false };
    }
  }
  frost.skillsLimits = { ...frost.skillsLimits,
    maxSkillsPromptChars: Math.min(frost.skillsLimits?.maxSkillsPromptChars ?? skillsPromptChars, skillsPromptChars) };
  const codeMode = forge.tools.codeMode;
  forge.tools.codeMode = { ...(codeMode && typeof codeMode === 'object' ? codeMode : {}),
    enabled: true, searchDefaultLimit: Math.min(codeMode?.searchDefaultLimit ?? 3, 3),
    maxOutputBytes: Math.min(codeMode?.maxOutputBytes ?? 32768, 32768) };
  const compaction = config.agents.defaults.compaction ||= {};
  if (compaction.enabled === false) {
    throw new Error('Bounded native history requires enabled stock compaction.');
  }
  if (compaction.maxActiveTranscriptBytes !== undefined
      && (!Number.isSafeInteger(compaction.maxActiveTranscriptBytes) || compaction.maxActiveTranscriptBytes < 1)) {
    throw new Error('Require an enabled numeric native transcript bound; preserve an operator-selected disabled or formatted bound.');
  }
  compaction.maxActiveTranscriptBytes = Math.min(compaction.maxActiveTranscriptBytes ?? transcriptBytes, transcriptBytes);
  compaction.keepRecentTokens = Math.min(compaction.keepRecentTokens ?? 4096, 4096);
  compaction.recentTurnsPreserve = Math.min(compaction.recentTurnsPreserve ?? 4, 4);
  compaction.maxSummaryChars = Math.min(compaction.maxSummaryChars ?? 6000, 6000);
  // This is a model-facing catalogue, not a new grant or a replacement tool policy.
  if (config.tools?.toolSearch === false || config.tools?.toolSearch?.enabled === false) {
    throw new Error('Native progressive tool discovery must already be authorized.');
  }
  const search = config.tools?.toolSearch;
  config.tools ||= {};
  config.tools.toolSearch = { ...(search && typeof search === 'object' ? search : {}),
    enabled: true, mode: 'tools', searchDefaultLimit: Math.min(search?.searchDefaultLimit ?? 3, 3) };
  config.browser ||= {};
  config.browser.enabled = true;
  return config;
}

if (require.main === module) {
  const fs = require('node:fs');
  const input = JSON.parse(fs.readFileSync(0, 'utf8'));
  process.stdout.write(JSON.stringify(configureFrostExperiences(input), null, 2) + '\n');
}

module.exports = { configureFrostExperiences };
