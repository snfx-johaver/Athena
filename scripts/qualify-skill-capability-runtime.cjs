'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { stripTypeScriptTypes } = require('node:module');

const REVISION = 'fe06181dc5ecc01cf8904abbfc26925925efefbc';
const PINS = {
  'src/agents/glob-pattern.ts': '82cb1b68b8cf4e4b4d3c66cbc14d4eab4a75d45eff2ebc9831b4996e1a79e03f',
  'src/agents/mcp-tool-filter.ts': '2ad407737bf416e602b0e3d86b99cf35db61edf8f080480344e13e00babcb951',
  'src/agents/tool-catalog.ts': '10ee1d4d70bfb032502959855294c7f3f18a521ac80884623e97a6f0735e7fd8',
  'src/agents/tool-policy-match.ts': 'be0e98c6b7cd3ed29aa7db02b23ac1c6907ea17d5c481e449f77f0c8f3c736c1',
  'src/agents/tool-policy-pipeline.ts': '3c98dd601dd00f0726577e56f8b0eaaf3f8cffc3f83b0e7ec0eadc51b2befebf',
  'src/agents/tool-policy-shared.ts': '620a711988f6287834bc876f4f0bdb1669645b3cd8eee3938176492bd2840574',
  'src/agents/tool-policy.ts': '415c0059244d038cd88e48334c5bcac5d7a14c9b80336bbd9a0eac54f5da8587',
  'src/agents/tool-search-catalog.ts': '3c69943ec7782491019d1ac356f024832b72f33ff2759177333cbe7aac7bea16',
  'src/agents/tool-search-runtime.ts': 'c98b9c0597cfe53de9d07d4ca0b637ccb341e91aaf365726bf4084c23df69047',
  'src/skills/discovery/agent-filter.ts': '3726de8eafc6f0b495f2f2f5d1fd373d705b308f92f345149f74c32c9d967987',
  'src/skills/discovery/filter.ts': '46de341d403a47d99e3e49de6840bc05a5d2e208739be53667587cdcd24fd06c',
  'src/skills/loading/config.ts': '3d9479d29899fc58582176b1ef4f50441bda3e9067d8e2706d9ce77be867f07f',
  'src/skills/loading/workspace-skill-filter.ts': '67fe09e27dd9c97918bb36f21bc55f0855ce2235bf08f025d3eec0a1a6378fca',
};

function verifySources(input) {
  const sources = {};
  for (const [name, pin] of Object.entries(PINS)) {
    const bytes = input?.[name];
    if (!Buffer.isBuffer(bytes) || crypto.createHash('sha256').update(bytes).digest('hex') !== pin) {
      throw new Error(`Native capability source pin invalid: ${name}`);
    }
    sources[name] = bytes.toString('utf8');
  }
  return sources;
}

async function qualify(input) {
  const sources = verifySources(input);
  for (const name of Object.keys(PINS)) {
    assert.throws(() => verifySources({ ...input, [name]: Buffer.from('changed') }), /pin invalid/);
  }
  const load = (name, exports, dependencies = {}) => {
    const code = stripTypeScriptTypes(sources[name], { mode: 'transform' })
      .replace(/^import[^\n]+;\r?\n/gm, '')
      .replace(/^export \{[^}]*\}(?: from [^;]+)?;\r?\n/gm, '')
      .replace(/^export /gm, '');
    return vm.runInNewContext(code + `\n;({${exports}})`, dependencies, { filename: name, timeout: 5000 });
  };
  const strings = {
    uniqueStrings: values => [...new Set(values)],
    normalizeLowercaseStringOrEmpty: value => typeof value === 'string' ? value.trim().toLowerCase() : '',
    normalizeOptionalLowercaseString: value => typeof value === 'string' ? value.trim().toLowerCase() || undefined : undefined,
    normalizeStringEntries: values => (values || []).filter(value => typeof value === 'string').map(value => value.trim()).filter(Boolean),
  };
  strings.normalizeTrimmedStringList = strings.normalizeStringEntries;
  const displays = Object.fromEntries([...sources['src/agents/tool-catalog.ts'].matchAll(/\b([A-Z_]+_TOOL_DISPLAY_SUMMARY)\b/g)]
    .map(([, name]) => [name, 'display-only fixture']));
  const core = load('src/agents/tool-catalog.ts', 'CORE_TOOL_GROUPS,isKnownCoreToolId,resolveCoreToolProfilePolicy', {
    ...displays, AUTOMATIONS_TOOL_NAME: 'automations',
  });
  const shared = load('src/agents/tool-policy-shared.ts',
    'normalizeToolPolicyName,normalizeToolList,expandToolGroups,readToolAllowlistIntersection,attachToolAllowlistIntersection', {
      ...strings, ...core,
    });
  const glob = load('src/agents/glob-pattern.ts', 'compileGlobPatterns,matchesAnyGlobPattern', {
    escapeRegExp: value => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'),
  });
  const matcher = load('src/agents/tool-policy-match.ts',
    'filterToolsByPolicy,createRuntimeToolMatcher,createMcpServerToolDenyMatcher', {
      ...shared, ...glob, TOOL_NAME_SEPARATOR: '__',
    });
  const policy = load('src/agents/tool-policy.ts', 'buildPluginToolGroups,expandPolicyWithPluginGroups,analyzeAllowlistByToolType', {
    ...strings, ...shared, IMPLICIT_ALLOW_ALL_FROM_ALSO_ALLOW: Symbol('fixture'), TOOL_NAME_SEPARATOR: '__',
    sanitizeServerName: value => value,
  });
  const pipeline = load('src/agents/tool-policy-pipeline.ts', 'applyToolPolicyPipeline,buildDefaultToolPolicyPipelineSteps', {
    ...core, ...shared, ...policy, ...matcher,
    isFrozenClawToolAllowPolicy: () => false, auditToolPolicyFilter: () => {},
  });
  const mcp = load('src/agents/mcp-tool-filter.ts', 'isMcpToolAllowed', {
    isRecord: value => value !== null && typeof value === 'object' && !Array.isArray(value),
    filterStringEntries: strings.normalizeStringEntries,
  });
  const meta = new WeakMap(), calls = [], admissions = [];
  const tool = (name, metadata) => {
    const result = { name, description: `synthetic ${name}`, parameters: { type: 'object' },
      async execute(_id, args) { calls.push({ name, args }); return { details: { name } }; } };
    if (metadata) meta.set(result, metadata);
    return result;
  };
  const tools = [
    tool('read'), tool('m365__read_mail', { pluginId: 'bundle-mcp', mcp: { safeServerName: 'm365' } }),
    tool('unifi_read', { pluginId: 'snfx-unifi' }),
    tool('m365__send_mail', { pluginId: 'bundle-mcp', mcp: { safeServerName: 'm365' } }),
  ];
  const declared = { pluginIds: ['snfx-unifi', 'bundle-mcp'], mcpServerNames: ['m365'] };
  const apply = (inputTools, steps) => pipeline.applyToolPolicyPipeline({
    tools: inputTools, toolMeta: value => meta.get(value), steps, declaredToolAllowlist: declared,
    warn(message) { throw new Error(`Unexpected native warning: ${message}`); },
  });
  const steps = pipeline.buildDefaultToolPolicyPipelineSteps({
    globalPolicy: { allow: ['read', 'm365__*', 'snfx-unifi'], deny: ['m365__send_mail'] },
    agentId: 'main',
  });
  const permitted = apply(tools, steps);
  assert.equal(permitted.length, 3);
  assert(permitted.includes(tools[0]) && permitted.includes(tools[1]) && permitted.includes(tools[2]));
  assert(!permitted.includes(tools[3]), 'Native deny beats an explicitly allowed MCP namespace');
  for (const layer of ['profilePolicy', 'globalProviderPolicy', 'agentPolicy', 'agentProviderPolicy', 'groupPolicy', 'senderPolicy']) {
    const denied = apply(tools, pipeline.buildDefaultToolPolicyPipelineSteps({
      globalPolicy: { allow: ['*'] }, [layer]: { deny: ['m365__*'] }, agentId: 'main',
    }));
    assert.equal(denied.some(value => value.name.startsWith('m365__')), false, layer);
  }
  assert.equal(matcher.createRuntimeToolMatcher([])('read'), false);
  assert.equal(matcher.createMcpServerToolDenyMatcher(['m365__*'])('m365'), true);
  assert.equal(matcher.createMcpServerToolDenyMatcher(['m365__read_mail'])('m365'), false);
  assert.equal(mcp.isMcpToolAllowed({ include: ['read_*'], exclude: ['*_secret'] }, 'read_mail'), true);
  assert.equal(mcp.isMcpToolAllowed({ include: ['read_*'], exclude: ['*_secret'] }, 'read_secret'), false);
  assert.equal(mcp.isMcpToolAllowed({ include: ['read_*'] }, 'send_mail'), false);

  class ToolInputError extends Error {}
  const catalogApi = load('src/agents/tool-search-catalog.ts', 'toCatalogEntry,visibleCatalogEntries,resolveCatalog,compactToolSearchCatalogEntry', {
    getPluginToolMeta: value => meta.get(value), ToolInputError,
    compactToolInputHint: () => undefined, compactToolOutputHint: () => undefined,
  });
  const entries = permitted.map(value => catalogApi.toCatalogEntry(value));
  const catalog = { entries, searchCount: 0, describeCount: 0, callCount: 0 };
  const ctx = { catalogRef: { current: catalog } };
  const { ToolSearchRuntime } = load('src/agents/tool-search-runtime.ts', 'ToolSearchRuntime', {
    ...catalogApi, ToolInputError,
    captureAgentPluginRuntimeRefresh: () => ({ assertCurrent() {} }),
    readToolSearchLimit: limit => limit,
    formatUnknownToolIdError: id => `Unknown tool ID: ${id}`,
    // Scheduling is deliberately inert: qualify native ID dispatch, not approval/effect hooks.
    async runScheduledToolSearchCall({ entry }) { admissions.push(entry.id); return { entryId: entry.id }; },
  });
  const runtime = new ToolSearchRuntime(ctx, { enabled: true, mode: 'tools' });
  assert.equal(runtime.all().length, 3);
  assert.equal(runtime.all({ includeMcp: false }).length, 2);
  assert.equal(runtime.all({ allowedIds: new Set([entries[2].id]) }).length, 1);
  for (const entry of entries) {
    const found = await runtime.search(entry.name, { limit: 1 });
    assert.equal(found[0].id, entry.id, 'Native exact lookup across core, MCP and plugin domains');
    assert.equal((await runtime.describe(entry.id)).name, entry.name);
    assert.equal((await runtime.callExactId(entry.id, {})).entryId, entry.id);
  }
  assert.equal(admissions.length, 3);
  assert.equal(calls.length, 0, 'No native or synthetic provider effect is executed by this qualifier');
  for (const id of ['mcp:m365:m365__send_mail', 'openclaw:disabled:missing', 'unifi_read']) {
    await assert.rejects(runtime.callExactId(id, {}), /Unknown tool ID/);
  }
  assert.equal(admissions.length, 3, 'Refused or guessed IDs never reach even the inert scheduler');
  ctx.catalogRef.current = undefined;
  await assert.rejects(runtime.describe(entries[0].id), /catalog is unavailable/);

  const filter = load('src/skills/discovery/filter.ts', 'normalizeSkillFilter', strings);
  const agent = load('src/skills/discovery/agent-filter.ts', 'resolveEffectiveAgentSkillFilter,isSessionSkillEnabled', {
    ...filter, resolveAgentEntry: (config, id) => config.agents?.entries?.[id],
  });
  const skillConfig = load('src/skills/loading/config.ts',
    'isSkillEntrySelected,shouldIncludeSkill,resolveBundledAllowlist', {
      ...strings, ...agent, resolveSkillSource: skill => skill.source, resolveSkillKey: entry => entry.skill.name,
      findActiveDegradedSecretOwner: () => undefined,
      evaluateRuntimeEligibility: () => true, hasBinary: () => true,
    });
  const skillLoader = load('src/skills/loading/workspace-skill-filter.ts',
    'filterSkillEntries,resolveEffectiveWorkspaceSkillFilter', {
      ...filter, ...agent, ...skillConfig,
      assertUnambiguousManagedSkillNames: () => {}, createSubsystemLogger: () => ({ debug() {} }),
    });
  const skills = [
    { skill: { name: 'network-method', source: 'openclaw-workspace' } },
    { skill: { name: 'mail-method', source: 'openclaw-workspace' } },
    { skill: { name: 'reusable-method', source: 'openclaw-workshop' } },
    { skill: { name: 'disabled-method', source: 'openclaw-workshop' } },
    { skill: { name: 'bundled-method', source: 'openclaw-bundled' } },
  ];
  const config = { agents: { defaults: {}, entries: { main: {}, grid: { skills: ['network-method'] } } },
    skills: { entries: { 'disabled-method': { enabled: false } }, allowBundled: ['different-method'] } };
  assert.equal(skillLoader.resolveEffectiveWorkspaceSkillFilter({ config, agentId: 'main' }), undefined);
  const selected = skillLoader.filterSkillEntries(skills, { config });
  assert.equal(selected.length, 3, 'Main can discover both domain methods and Workshop; disabled/bundled filters survive');
  const limited = skillLoader.resolveEffectiveWorkspaceSkillFilter({ config, agentId: 'grid' });
  assert.equal(skillLoader.filterSkillEntries(skills, { config, skillFilter: limited }).length, 2,
    'Native Workshop bypasses persona selection, but a disabled Workshop entry stays disabled');
  config.agents.defaults.skills = [];
  assert.equal(skillLoader.resolveEffectiveWorkspaceSkillFilter({ config, agentId: 'unknown' }).length, 0);
  assert.equal(skillConfig.resolveBundledAllowlist({ skills: { allowBundled: [] } }), undefined,
    'Empty native allowBundled does not disable bundled skills');
  assert(!permitted.includes(tools[3]), 'Loading reusable methods has not changed tool admission');
  return { revision: REVISION, sources: Object.keys(PINS).length,
    scope: 'native policy, MCP filters, exact catalog lookup/inert dispatch, skill selection; no effects or native approvals' };
}

if (require.main === module) {
  Promise.resolve().then(async () => {
    if (process.argv.length !== 3) throw new Error('Usage: qualify-skill-capability-runtime.cjs <flattened-public-source-directory>');
    const input = Object.fromEntries(Object.keys(PINS).map(name => [
      name, fs.readFileSync(path.join(process.argv[2], name.replaceAll('/', '--'))),
    ]));
    console.log(JSON.stringify(await qualify(input)));
  }).catch(error => { console.error(error.message); process.exitCode = 1; });
}

module.exports = { PINS, REVISION, verifySources, qualify };
