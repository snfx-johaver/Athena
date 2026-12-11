'use strict';

function configureFrostExperiences(source, { skillsPromptChars = 7000, transcriptBytes = 98304 } = {}) {
  if (!source || Array.isArray(source) || typeof source !== 'object'
      || !source.agents?.defaults || !source.agents?.entries?.main
      || !Number.isSafeInteger(skillsPromptChars) || skillsPromptChars < 7000
      || !Number.isSafeInteger(transcriptBytes) || transcriptBytes < 65536) {
    throw new Error('Require resolved native main-agent settings and bounded, complete-catalog budgets.');
  }
  const resolved = value => !value || typeof value !== 'object'
    || !Object.hasOwn(value, '$include') && Object.values(value).every(resolved);
  if (!resolved(source)) throw new Error('Resolve native configuration includes before applying experience defaults.');
  const config = structuredClone(source);
  const main = config.agents.entries.main;
  const ollamaModel = 'ollama/qwen3.8:27b-q4_K_M';
  const ollamaModels = config.models?.providers?.ollama?.models;
  if (Array.isArray(ollamaModels)
      && ollamaModels.some(entry => entry?.id === 'qwen3.8:27b-q4_K_M')) {
    const model = main.model && typeof main.model === 'object'
      ? structuredClone(main.model)
      : {};
    model.primary = ollamaModel;
    main.model = model;
  }
  main.tools ||= {};
  main.tools.fs = { ...main.tools.fs, workspaceOnly: true };
  const codeMode = main.tools.codeMode;
  main.tools.codeMode = { ...(codeMode && typeof codeMode === 'object' ? codeMode : {}),
    enabled: true, searchDefaultLimit: Math.min(codeMode?.searchDefaultLimit ?? 3, 3),
    maxOutputBytes: Math.min(codeMode?.maxOutputBytes ?? 32768, 32768) };
  main.skillsLimits = { ...main.skillsLimits,
    maxSkillsPromptChars: Math.min(main.skillsLimits?.maxSkillsPromptChars ?? skillsPromptChars, skillsPromptChars) };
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
