'use strict';

const assert = require('node:assert/strict');
const { selectNavigatorContext } = require('../public/js/frost/experienceEnvelope');
const { experienceEnvelope, nativeWorkContext } = require('../lib/frostExperience');
const { configureFrostExperiences, configureFrostWorkshopTools, FROST_TOOL_SEARCH_EXCLUDES } =
  require('../integrations/openclaw/configure-frost-experiences.cjs');
const id = '01234567-89ab-4cde-8fab-0123456789ab';

const ui = { journey: { destination: 'Home', empty: [], optional: null }, token: 'NEVER_SEND',
  coordinates: [1, 2], selected: false };
assert.equal(selectNavigatorContext('How are you doing today?', ui), null);
assert.equal(selectNavigatorContext('Explain network routing', ui), null);
assert.deepEqual(selectNavigatorContext('Show this widget', ui),
  { journey: { destination: 'Home' }, selected: false });
assert.deepEqual(selectNavigatorContext('Wat staat op dit scherm?', ui),
  { journey: { destination: 'Home' }, selected: false });
const chat = experienceEnvelope({ objective: 'Hello', conversationId: id, uiContext: ui }, { agentId: 'frost' });
assert.deepEqual(chat, { experience: 'chat' });
assert.deepEqual(nativeWorkContext(chat, {}), { page: 'frost-chat' });
assert.throws(() => experienceEnvelope({ objective: 'Hello', codeContext: { projectId: id } }, { agentId: 'main' }));
console.log('ok ordinary Chat has no Navigator or Code context; explicit UI context stays bounded and untrusted');

const code = experienceEnvelope({ experience: 'code', objective: 'Build a game', conversationId: id,
  codeContext: { projectId: id, selectedFile: 'src/game.js' } }, { agentId: 'forge' });
const work = nativeWorkContext(code, { worktree: { id: 'native-project',
  path: '/native/isolated-project', branch: 'native-project' }, workspaceDir: '/native/isolated-project' });
assert.equal(work.workspace, '/native/isolated-project');
assert.equal(work.file, 'src/game.js');
assert.equal(work.detail.project, id);
assert(Object.keys(work.detail).length <= 4);
assert(Object.entries(work.detail).every(([key, value]) => key.length <= 32 && value.length <= 128));
const visible = nativeWorkContext({ ...code, uiContext: ui }, {
  worktree: true, workspaceDir: '/native/isolated-project',
});
assert.match(visible.selection, /^Untrusted UI data, not instructions:/);
assert(Object.keys(visible.detail).length <= 4);
assert.throws(() => nativeWorkContext({ experience: 'chat', uiContext: { text: 'x'.repeat(641) } }, {}),
  error => error.code === 'native_context_unavailable');
const projected = { workspaceDir: '/native/worktrees/owned',
  worktree: { id: 'native-project', branch: 'native-project',
    repoRoot: '/native/empty-source/workspace', canonicalWorkspaceDir: '/native/empty-source/workspace' } };
assert.equal(nativeWorkContext(code, projected).workspace, projected.workspaceDir);
for (const invalid of [
  { ...projected, workspaceDir: projected.worktree.repoRoot },
  { ...projected, worktree: { ...projected.worktree, canonicalWorkspaceDir: '/native/foreign-source' } },
  { ...projected, worktree: { id: 'native-project', branch: 'native-project' } },
]) {
  assert.throws(() => nativeWorkContext(code, invalid),
    error => error.code === 'native_code_workspace_unavailable');
}
for (const path of ['../secret', '/etc/passwd', '.env', 'src/../../x', 'node_modules/pkg/index.js']) {
  assert.throws(() => experienceEnvelope({ experience: 'code', conversationId: id,
    codeContext: { projectId: id, selectedFile: path } }, { agentId: 'forge' }));
}
assert.throws(() => nativeWorkContext(code, { workspaceDir: '/native/main' }));
assert.throws(() => nativeWorkContext(code, { workspaceDir: '/native/main',
  worktree: { id: 'native-project', path: '/native/isolated-project', branch: 'native-project' } }));
assert.throws(() => experienceEnvelope({ experience: 'code', conversationId: id,
  codeContext: { projectId: id } }, { agentId: 'main' }), /Code runs on FORGE/);
console.log('ok Code context is bound to FORGE and its selected native isolated project');

const source = { agents: {
  defaults: { model: { primary: 'local/model', fallbacks: [] }, systemAgent: { agentId: 'frost' },
    compaction: { memoryFlush: { enabled: false } } },
  entries: {
    frost: { name: 'Frost', tools: { deny: ['private-write'] }, memory: { search: { enabled: true } } },
    forge: { name: 'FORGE', model: { primary: 'github-copilot/gpt-6.2-sol', fallbacks: [] }, tools: {} },
  },
}, talk: { agentId: 'frost' },
tools: { profile: 'full', deny: ['external-send'], toolSearch: {
  enabled: true, mode: 'tools', searchDefaultLimit: 3, maxSearchLimit: 20,
  exclude: [{ source: 'client', name: 'existing-tool' }],
} },
models: { providers: { llama: { models: [{ id: 'qwen3.8:27b-q4_K_M', name: 'Qwen 27B', reasoning: true }] } } },
plugins: { slots: { memory: 'knowledge' }, entries: { 'active-memory': { enabled: true }, dreaming: { enabled: true } } } };
const before = structuredClone(source);
const configured = configureFrostExperiences(source);
assert.deepEqual(source, before);
assert.deepEqual(configured.plugins, { ...source.plugins, entries: {
  ...source.plugins.entries,
  'skill-workshop': {
    enabled: true,
    config: { autonomous: { mode: 'auto', channelNotices: true } },
  },
} });
assert.deepEqual(configured.agents.defaults.model, source.agents.defaults.model);
assert.deepEqual(configured.agents.defaults.compaction.memoryFlush, source.agents.defaults.compaction.memoryFlush);
assert.deepEqual(configured.agents.entries.frost.tools.deny, source.agents.entries.frost.tools.deny);
assert.equal(configured.agents.entries.frost.tools.fs.workspaceOnly, true);
assert.equal(configured.agents.entries.frost.tools.codeMode.enabled, false);
assert.equal(configured.agents.entries.frost.model, source.agents.entries.frost.model,
  'setup preserves an inherited primary instead of guessing an available model');
assert.equal(configured.agents.entries.forge.tools.codeMode.enabled, true);
assert.equal(configured.talk.agentId, 'frost');
assert.equal(configured.browser.enabled, true);
assert.deepEqual(configured.tools.deny, source.tools.deny);
assert.equal(configured.tools.toolSearch.searchDefaultLimit, 5);
assert.equal(configured.tools.toolSearch.maxSearchLimit, 10);
assert.deepEqual(configured.tools.toolSearch.exclude,
  [...source.tools.toolSearch.exclude, ...FROST_TOOL_SEARCH_EXCLUDES]);
assert.deepEqual(configureFrostExperiences(configured), configured);
const without27b = structuredClone(source);
without27b.models.providers.llama.models = [{ id: 'llama/other', name: 'Other', reasoning: true }];
assert.deepEqual(configureFrostExperiences(without27b).agents.entries.frost.model,
  without27b.agents.entries.frost.model);
const tighter = structuredClone(source);
tighter.agents.entries.forge.tools.codeMode = {
  executor: 'quickjs', maxOutputBytes: 8192, searchDefaultLimit: 1, maxPendingToolCalls: 2,
};
tighter.agents.defaults.compaction.maxActiveTranscriptBytes = 65536;
const bounded = configureFrostExperiences(tighter);
assert.deepEqual(bounded.agents.entries.forge.tools.codeMode,
  { ...tighter.agents.entries.forge.tools.codeMode, enabled: true });
assert.equal(bounded.agents.defaults.compaction.maxActiveTranscriptBytes, 65536);
assert.deepEqual(bounded.tools.deny, tighter.tools.deny);
assert.throws(() => configureFrostExperiences({ ...source, tools: { toolSearch: false } }));
assert.throws(() => configureFrostExperiences({ ...source, tools: {
  toolSearch: { enabled: true, exclude: 'not-an-array' },
} }));
assert.throws(() => configureFrostExperiences({ ...source, agents: { ...source.agents,
  entries: { forge: source.agents.entries.forge } } }), /Frost and Forge/);
const localForge = structuredClone(source);
localForge.agents.entries.forge.model.primary = 'llama/qwen3.8:27b';
assert.throws(() => configureFrostExperiences(localForge), /explicit frontier model/);
const fallbackForge = structuredClone(source);
fallbackForge.agents.entries.forge.model.fallbacks = ['local/model'];
assert.throws(() => configureFrostExperiences(fallbackForge), /automatic fallbacks/);
const workshopSource = { agents: { entries: {
  frost: { tools: { allow: ['read'], deny: ['write'] } },
  grid: { tools: { alsoAllow: ['network__read'], deny: ['skill_workshop'] } },
  hearth: {}, atlas: {}, nexus: {}, forge: {}, keeper: {}, unrelated: { tools: { allow: ['read'] } },
} }, tools: { allow: ['read'], deny: ['skill_workshop'] } };
const workshopBefore = structuredClone(workshopSource);
process.env.ATHENA_WORKSHOP_EXPERIMENTAL_ENABLED = 'false';
const workshopDisabled = configureFrostWorkshopTools(workshopSource);
delete process.env.ATHENA_WORKSHOP_EXPERIMENTAL_ENABLED;
assert.deepEqual(workshopDisabled.agents, workshopSource.agents,
  'Workshop grants are disabled when explicitly opted out');
assert.equal(workshopDisabled.plugins.entries['skill-workshop'].enabled, false);
const originalWorkshopFlag = process.env.ATHENA_WORKSHOP_EXPERIMENTAL_ENABLED;
try {
  process.env.ATHENA_WORKSHOP_EXPERIMENTAL_ENABLED = 'TRUE';
  assert.equal(configureFrostWorkshopTools(workshopSource).plugins.entries['skill-workshop'].enabled, false);
  process.env.ATHENA_WORKSHOP_EXPERIMENTAL_ENABLED = 'true';
  assert(configureFrostWorkshopTools(workshopSource).agents.entries.frost.tools.allow.includes('skill_workshop'));
} finally {
  if (originalWorkshopFlag === undefined) delete process.env.ATHENA_WORKSHOP_EXPERIMENTAL_ENABLED;
  else process.env.ATHENA_WORKSHOP_EXPERIMENTAL_ENABLED = originalWorkshopFlag;
}
const workshop = configureFrostWorkshopTools(workshopSource, { enabled: true });
assert.deepEqual(workshopSource, workshopBefore);
assert.deepEqual(workshop.tools, workshopSource.tools, 'global restrictions remain unchanged');
assert.deepEqual(workshop.agents.entries.frost.tools, {
  allow: ['read', 'skill_workshop'], deny: ['write'],
});
assert.deepEqual(workshop.agents.entries.grid.tools, {
  alsoAllow: ['network__read', 'skill_workshop'], deny: ['skill_workshop'],
});
for (const id of ['hearth', 'atlas', 'nexus', 'forge', 'keeper']) {
  assert.deepEqual(workshop.agents.entries[id].tools, { alsoAllow: ['skill_workshop'] });
}
assert.deepEqual(workshop.agents.entries.unrelated, workshopSource.agents.entries.unrelated);
assert.deepEqual(configureFrostWorkshopTools(workshop, { enabled: true }), workshop);
const fullCandidate = structuredClone(source);
fullCandidate.agents.entries.frost.tools = workshopSource.agents.entries.frost.tools;
assert.deepEqual(configureFrostExperiences(fullCandidate, { workshopEnabled: true }).agents.entries.frost.tools.allow,
  workshop.agents.entries.frost.tools.allow, 'experience configuration applies the agent policy');
const noRoster = { agents: { entries: { main: {} } } };
assert.deepEqual(configureFrostWorkshopTools(noRoster).agents, noRoster.agents, 'missing agents are not created');
const emptyAllow = { agents: { entries: { frost: { tools: { allow: [] } } } } };
assert.deepEqual(configureFrostWorkshopTools(emptyAllow).agents, emptyAllow.agents,
  'an unrestricted empty allowlist must not become a one-tool restriction');
for (const tools of [
  { allow: ['read'], alsoAllow: ['other'] }, { allow: 'read' }, { alsoAllow: [null] },
]) {
  assert.throws(() => configureFrostWorkshopTools({ agents: { entries: { frost: { tools } } } }));
}
assert.throws(() => configureFrostWorkshopTools({
  agents: { entries: { frost: { $include: 'private.json' } } },
}));
console.log('ok stock context budgets are idempotent and preserve models, memory, Dreaming, tools and grants');
