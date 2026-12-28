'use strict';

const FROST_TOOL_SEARCH_EXCLUDES = [
  { source: 'mcp', name: 'homeassistant__*' },
  { source: 'openclaw', name: 'outlook_calendar_read' },
  { source: 'openclaw', name: 'keeper_semantic_search' },
  { source: 'openclaw', name: 'presentation_present_widget' },
  { source: 'openclaw', name: 'sessions_*' },
];
const WORKSHOP_AGENTS = ['frost', 'grid', 'hearth', 'atlas', 'nexus', 'forge', 'keeper'];

function workshopFeatureEnabled() {
  const value = process.env.ATHENA_WORKSHOP_EXPERIMENTAL_ENABLED;
  return value === undefined ? true : value === 'true';
}

function disableWorkshop(config) {
  const record = value => !!value && typeof value === 'object' && !Array.isArray(value);
  if (config.plugins !== undefined && !record(config.plugins)) throw new Error('Require object-valued plugins.');
  const plugins = config.plugins ||= {};
  if (plugins.entries !== undefined && !record(plugins.entries)) throw new Error('Require object-valued plugins.entries.');
  const entries = plugins.entries ||= {};
  const entry = entries['skill-workshop'];
  if (entry !== undefined && !record(entry)) throw new Error('Require an object-valued Workshop plugin entry.');
  entries['skill-workshop'] = {
    ...entry,
    enabled: false,
    config: {
      ...(entry?.config && typeof entry.config === 'object' ? entry.config : {}),
      autonomous: {
        ...((entry?.config?.autonomous && typeof entry.config.autonomous === 'object')
          ? entry.config.autonomous : {}),
        mode: 'off',
      },
    },
  };
}

function configureFrostWorkshopTools(source, { enabled = workshopFeatureEnabled() } = {}) {
  const record = value => !!value && typeof value === 'object' && !Array.isArray(value);
  const resolved = value => !value || typeof value !== 'object'
    || !Object.hasOwn(value, '$include') && Object.values(value).every(resolved);
  if (!record(source) || !resolved(source) || !record(source.agents?.entries)) {
    throw new Error('Require resolved native agents.entries for Workshop tool admission.');
  }
  const config = structuredClone(source);
  if (!enabled) {
    disableWorkshop(config);
  } else {
    const plugins = config.plugins ||= {};
    if (plugins.entries !== undefined && !record(plugins.entries)) {
      throw new Error('Require object-valued plugins.entries.');
    }
    const entries = plugins.entries ||= {};
    const entry = entries['skill-workshop'];
    if (entry === undefined) {
      entries['skill-workshop'] = {
        enabled: true,
        config: { autonomous: { mode: 'auto', channelNotices: true } },
      };
    } else if (!record(entry)) {
      throw new Error('Require an object-valued Workshop plugin entry.');
    }
  }
  const workshopEnabled = enabled
    && config.plugins?.entries?.['skill-workshop']?.enabled !== false;
  for (const id of WORKSHOP_AGENTS) {
    if (!Object.hasOwn(config.agents.entries, id)) continue;
    const agent = config.agents.entries[id];
    if (!record(agent) || agent.tools !== undefined && !record(agent.tools)) {
      throw new Error(`Require object-valued tools for agent ${id}.`);
    }
    const tools = agent.tools || {};
    for (const key of ['allow', 'alsoAllow']) {
      if (tools[key] !== undefined && (!Array.isArray(tools[key])
          || tools[key].some(value => typeof value !== 'string'))) {
        throw new Error(`Require a string array for ${id} tools.${key}.`);
      }
    }
    if (tools.allow !== undefined && tools.alsoAllow !== undefined) {
      throw new Error(`Agent ${id} cannot set both tools.allow and tools.alsoAllow.`);
    }
    if (!workshopEnabled) continue;
    if (tools.allow?.length === 0) continue;
    agent.tools = tools;
    const key = tools.allow !== undefined ? 'allow' : 'alsoAllow';
    tools[key] = [...new Set([...(tools[key] || []), 'skill_workshop'])];
  }
  return config;
}

function configureFrostToolSearch(source) {
  const record = value => !!value && typeof value === 'object' && !Array.isArray(value);
  const resolved = value => !value || typeof value !== 'object'
    || !Object.hasOwn(value, '$include') && Object.values(value).every(resolved);
  if (!record(source) || !resolved(source)
      || source.tools !== undefined && !record(source.tools)) {
    throw new Error('Require a resolved native configuration with object-valued tools.');
  }
  const current = source.tools?.toolSearch;
  if (current === false || record(current) && current.enabled === false) {
    throw new Error('Native progressive tool discovery must already be authorized.');
  }
  if (current !== undefined && current !== true && !record(current)) {
    throw new Error('Native Tool Search settings must be an object or boolean.');
  }
  if (record(current) && current.exclude !== undefined && !Array.isArray(current.exclude)) {
    throw new Error('Native Tool Search exclusions must be an array.');
  }

  const config = structuredClone(source);
  config.tools ||= {};
  const search = record(current) ? current : {};
  const exclude = [...(search.exclude || [])];
  const existing = new Set(exclude.map(selector => JSON.stringify(selector)));
  for (const selector of FROST_TOOL_SEARCH_EXCLUDES) {
    const key = JSON.stringify(selector);
    if (!existing.has(key)) {
      exclude.push(selector);
      existing.add(key);
    }
  }
  config.tools.toolSearch = {
    ...search,
    enabled: true,
    mode: 'tools',
    searchDefaultLimit: 5,
    maxSearchLimit: 10,
    exclude,
  };
  return config;
}

function configureFrostExperiences(source, {
  skillsPromptChars = 7000, transcriptBytes = 98304, workshopEnabled = workshopFeatureEnabled(),
} = {}) {
  if (!source || Array.isArray(source) || typeof source !== 'object'
      || !source.agents?.defaults || !source.agents?.entries?.frost || !source.agents?.entries?.forge
      || !Number.isSafeInteger(skillsPromptChars) || skillsPromptChars < 7000
      || !Number.isSafeInteger(transcriptBytes) || transcriptBytes < 65536) {
    throw new Error('Require resolved Frost and Forge agent settings and bounded, complete-catalog budgets.');
  }
  const resolved = value => !value || typeof value !== 'object'
    || !Object.hasOwn(value, '$include') && Object.values(value).every(resolved);
  if (!resolved(source)) throw new Error('Resolve native configuration includes before applying experience defaults.');
  const config = configureFrostWorkshopTools(configureFrostToolSearch(source), { enabled: workshopEnabled });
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
  config.browser ||= {};
  config.browser.enabled = true;
  return config;
}

if (require.main === module) {
  const fs = require('node:fs');
  const input = JSON.parse(fs.readFileSync(0, 'utf8'));
  process.stdout.write(JSON.stringify(configureFrostExperiences(input), null, 2) + '\n');
}

module.exports = {
  configureFrostExperiences, configureFrostToolSearch, configureFrostWorkshopTools,
  FROST_TOOL_SEARCH_EXCLUDES, workshopFeatureEnabled, disableWorkshop,
};
