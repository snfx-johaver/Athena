'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { createStage } = require('./stage.cjs');
const { buildNativeCandidate, preservedPolicyPaths } = require('../build-native-candidate.cjs');

const STATE_ROOT = '/home/node/.openclaw';
const digest = value => crypto.createHash('sha256').update(value).digest('hex');

function createTarget(source, { runtimeRoot, keeperEndpoint, guidance, useGenericGuidance = false } = {}) {
  if (JSON.stringify(source).includes('__OPENCLAW_REDACTED__')) {
    throw new Error('Complete target requires private unredacted configuration, not a CLI display snapshot');
  }
  if (typeof runtimeRoot !== 'string'
      || runtimeRoot !== runtimeRoot.trim()
      || !/^\/home\/node\/\.openclaw\/frost-native-[a-z0-9-]+$/.test(runtimeRoot)) {
    throw new Error('Use a new versioned frost-native directory under the native state root');
  }
  const endpoint = new URL(keeperEndpoint);
  if (endpoint.protocol !== 'https:' || endpoint.username || endpoint.password
      || endpoint.search || endpoint.hash || !endpoint.pathname.endsWith('/api/frost/keeper-native')) {
    throw new Error('Keeper requires an HTTPS native bridge endpoint without embedded credentials');
  }
  if (typeof useGenericGuidance !== 'boolean' || (guidance !== undefined && useGenericGuidance)
      || (guidance === undefined && !useGenericGuidance)) {
    throw new Error('Complete target requires explicit local guidance or useGenericGuidance: true for a new generic installation');
  }
  const rehearsal = createStage(source, { guidance });
  const config = buildNativeCandidate(source);
  const compositionSkill = fs.readFileSync(path.join(__dirname, 'skills', 'capability-composition', 'SKILL.md'), 'utf8');
  const files = {};
  for (const [name, content] of Object.entries(rehearsal.files)) {
    if (name === 'openclaw.stage.json') continue;
    files[name] = name.endsWith('/AGENTS.md') ? content.replace(
      'This isolated rehearsal has no live integration credentials, active channels or automation.',
      'Use native tools and approvals. Automation definitions do not mean schedules are active.',
    ) : content;
  }
  for (const [id, entry] of Object.entries(config.agents.entries)) {
    const oldAgentDir = entry.agentDir || `${STATE_ROOT}/agents/${id}/agent`;
    if (!path.posix.isAbsolute(oldAgentDir) || path.posix.normalize(oldAgentDir) !== oldAgentDir) {
      throw new Error('Agent credential source must be an absolute normalized native path');
    }
    entry.workspace = `${runtimeRoot}/workspaces/${id}`;
    entry.agentDir = id === 'main' ? oldAgentDir : `${runtimeRoot}/agents/${id}/agent`;
    files[`workspaces/${id}/skills/capability-composition/SKILL.md`] = compositionSkill;
  }
  config.agents.defaults.workspace = config.agents.entries.main.workspace;
  config.agents.defaults.systemAgent = { agentId: 'main' };
  config.agents.entries.main.identity = config.agents.entries.main.identity || { name: 'Frost' };
  config.skills = structuredClone(source.skills || {});
  config.bindings = (config.bindings || []).map(binding => ({ ...binding, agentId: 'main' }));
  if (config.talk) config.talk.agentId = 'main';
  const plugins = config.plugins || (config.plugins = {});
  plugins.entries = plugins.entries || {};
  if (plugins.entries['snfx-board-publisher']) {
    const publisher = plugins.entries['snfx-board-publisher'];
    publisher.config = { ...publisher.config, nativePrimary: true };
  }
  const keeper = plugins.entries['snfx-keeper-native'];
  if (keeper) {
    keeper.config = { ...keeper.config, endpoint: endpoint.toString() };
  }
  const reviewedPlugins = ['snfx-board-publisher', 'snfx-unifi', 'snfx-keeper-native']
    .filter(id => plugins.entries[id]?.enabled === true);
  plugins.load = {
    ...plugins.load,
    paths: [
      ...reviewedPlugins.map(id => `${runtimeRoot}/extensions/${id}`),
      ...(plugins.load?.paths || []).filter(value =>
        !reviewedPlugins.some(id => value.replace(/\/+$/, '').endsWith(`/${id}`))),
    ],
  };
  files['openclaw.target.private.json'] = JSON.stringify(config, null, 2) + '\n';
  return {
    config,
    files,
    manifest: {
      version: 1,
      phase: 'complete-native-candidate',
      productionCutover: false,
      runtimeRoot,
      retainedAgents: Object.keys(config.agents.entries),
      guidance: rehearsal.manifest.guidance,
      guidanceOrigin: rehearsal.manifest.guidanceOrigin,
      authProfileHandling: {
        mainAgentDir: config.agents.entries.main.agentDir,
        workers: 'native-inherit-main',
        fileCopies: [],
      },
      memoryPolicy: 'preserve-native-configuration-without-enabling-or-importing-memory',
      legacyGuidanceLoaderPolicy: 'preserve-source-state; review-before-transition',
      reviewedPlugins,
      schedulingPolicy: 'preserve-source-configuration; inventory-before-schedule-changes',
      preservedPolicyPaths: preservedPolicyPaths(source),
      policyReview: preservedPolicyPaths(source).map(policyPath => ({
        path: policyPath,
        reason: policyPath.endsWith('.skills')
          ? 'Unknown-provenance skill discovery selection, not tool authorization; review generated persona origin before retiring.'
          : 'Unknown-provenance native access setting; distinguish intentional control from generated legacy restriction before changing.',
      })),
      rolePolicyMigration: 'review-required; private workspace authority rules are not translated automatically',
      capabilitySelection: 'native; personas select expertise, not executable rights',
      files: Object.fromEntries(Object.entries(files).map(([name, content]) => [name, digest(content)])),
      requiresBeforeCutover: [
        'Review preservedPolicyPaths: distinguish intentional native controls from generated legacy selectors using provenance before removing either. Skill selectors affect discovery, not tool grants.',
        'Review native plugin allow and optional-tool selection for the new Keeper bridge; packaging does not authorize its tools.',
        'Review the private-guidance loader implementation, enabled state and autoload behavior before changing its native entry or plugin/tool allowlists.',
        'Retain native memory configuration as supplied; qualify local embedding and private recall boundaries before enabling any new memory capability.',
        'Review private per-agent AGENTS.md and execution-contract gates; this candidate does not translate them into native ACLs or carry them forward automatically.',
        'Preserve the main native auth store; qualify worker profile inheritance without copying old prompts or memory.',
        'Install the reviewed plugin sources into the candidate and validate with the installed native build.',
        'Qualify native invocation, owner binding, final-effect approvals, recovery and typed/voice routing.',
        'This candidate preserves source cron, trigger and heartbeat settings but does not inspect native job records; inventory active jobs before changing schedules.',
        'Take verified application, native configuration and database backups; verify rollback.',
      ],
    },
  };
}

module.exports = { createTarget };
