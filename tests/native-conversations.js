'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { PGlite } = require('@electric-sql/pglite');
const { uuid_ossp } = require('@electric-sql/pglite/contrib/uuid_ossp');
const { createChatHistoryRepository } = require('../migrate/chatHistoryRepository');
const { createChatHistoryRouter } = require('../lib/chatHistoryRouter');
const { createNativeConversations } = require('../lib/nativeConversations');
const {
  nativeAgentContext, nativeConversationBinding, validNativeBinding, ORIGIN, TRUSTED_TURN_LANGUAGE,
} = require('../lib/nativeAgentMode');
const { sessionKeyFor } = require('../lib/openclawAgent');
const { createOpenClawRuntimeAdapter } = require('../lib/agentRuntimeAdapters');
const { METHODS } = require('../lib/openclawConversation');

const app = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'app.js'), 'utf8');
const flush = () => new Promise(resolve => setImmediate(resolve));
function shipped(name) {
  const match = app.match(new RegExp(`^      function ${name}\\([^]*?^      \\}`, 'm'));
  assert(match, `Shipped ${name} must exist`);
  return match[0];
}

async function backend() {
  const db = new PGlite({ extensions: { uuid_ossp } });
  try {
    await db.waitReady;
    await db.exec('CREATE EXTENSION IF NOT EXISTS "uuid-ossp"');
    const schema = fs.readFileSync(path.join(__dirname, '..', 'migrate', 'schema.sql'), 'utf8');
    const block = schema.slice(schema.indexOf('CREATE TABLE IF NOT EXISTS frost_chat_conversations'),
      schema.indexOf('-- <<< FROST CHAT HISTORY END'));
    await db.exec(block);
    await db.exec(block);
    const query = (sql, params) => db.query(sql, params);
    const repository = createChatHistoryRepository({ query, connect: async () => ({ query, release() {} }) });
    const old = await repository.create('alice', { title: 'Old local title', mode: 'agent', provider: 'openclaw' });
    const oldKey = sessionKeyFor(JSON.stringify([ORIGIN, 'alice', old.id, 'openclaw']), 'main');
    const row = (agentId, key, extra = {}) => ({ agentId, key, sessionId: crypto.randomUUID(),
      displayName: `${agentId} conversation`, classification: 'direct', archived: false,
      hasActiveRun: false, lastInteractionAt: 10,
      thinkingLevels: [{ id: 'off', label: 'off' }, { id: 'low', label: 'on' }], thinkingDefault: 'off', ...extra });
    const rows = [
      row('main', oldKey, { displayName: 'Latest Frost conversation', lastInteractionAt: 20 }),
      row('forge', 'agent:forge:main', { lastInteractionAt: 50, isMain: true }),
      row('main', 'agent:main:signal:dm:fixture', { channel: 'signal', lastInteractionAt: 5 }),
      row('forge', 'agent:forge:subagent:worker', { classification: 'subagent' }),
      row('main', 'agent:main:cron:job', { classification: 'cron' }),
      row('frost', 'agent:frost:fixture', { displayName: 'Frost chat', lastInteractionAt: 15 }),
    ];
    const runId = crypto.randomUUID();
    const history = [
      { role: 'user', content: 'Native user message', __openclaw: { id: 'user-event', runId } },
      { role: 'assistant', content: [{ type: 'thinking', thinking: 'PRIVATE_REASONING' },
        { type: 'text', text: 'Canonical native answer' }], __openclaw: { id: 'reply-event', runId } },
      { role: 'system', content: 'PRIVATE_SYSTEM', __openclaw: { id: 'system-event' } },
    ];
    const calls = [];
    const legacyDialogueReads = [];
    let staleThinkingReadback = false;
    let canonicalDefaultReceipt = false;
    let foreignResolvedReceipt = false;
    let staleModelReadback = false;
    let unexpectedStart = false;
    let stops = 0;
    let worktreeAvailable = true;
    let checkoutRefreshing = false;
    let codeDiff = { files: [], truncated: false };
    const request = async (method, params) => {
      calls.push({ method, params });
      if (method === 'agents.list') return { defaultId: 'frost',
        agents: [{ id: 'frost', name: 'Frost', identity: { avatarUrl: 'PRIVATE_BLOB' } },
          { id: 'forge', name: 'Forge' }, { id: 'grid', name: 'GRID' }, { id: 'hearth', name: 'HEARTH' },
          { id: 'atlas', name: 'ATLAS' }, { id: 'nexus', name: 'NEXUS' }, { id: 'keeper', name: 'KEEPER' }] };
      if (method === 'projects.list') return { projects: [{ id: 'workspace:fixture-main',
        displayName: 'Fixture repository', source: 'workspace', repoRoot: '/PRIVATE_PROJECT_ROOT' }] };
      if (method === 'projects.checkoutOptions') {
        assert.deepEqual(params, { projectId: 'workspace:fixture-main', agentId: 'forge' });
        return { current: true, worktree: worktreeAvailable, refreshing: checkoutRefreshing };
      }
      if (method === 'sessions.list') {
        let selected = rows.filter(r => !r.archived && (!params.agentId || r.agentId === params.agentId)
          && (!params.excludeSubagents || r.classification !== 'subagent')
          && (!params.excludeCron || r.classification !== 'cron'));
        selected = selected.sort((a, b) => b.lastInteractionAt - a.lastInteractionAt);
        const offset = params.offset || 0;
        return { sessions: selected.slice(offset, offset + params.limit), hasMore: false };
      }
      if (method === 'sessions.describe') {
        const session = rows.find(r => r.key === params.key) || null;
        return { session: staleThinkingReadback && session ? { ...session, thinkingLevel: 'off' }
          : staleModelReadback && session ? { ...session, model: 'foreign-model' } : session };
      }
      if (method === 'sessions.diff') return { sessionKey: params.sessionKey, ...codeDiff };
      if (method === 'sessions.create') {
        assert(!Object.hasOwn(params, 'message') && !Object.hasOwn(params, 'task'), 'Creation cannot infer');
        let target = rows.find(r => r.key === params.key);
        if (!target) { target = row(params.agentId, params.key, { displayName: params.displayName }); rows.push(target); }
        if (params.category === 'frost-code') {
          target.category = params.category;
          target.modelProvider = 'quick-provider';
          target.model = 'quick-model';
        }
        if (params.projectId) {
          assert.equal(params.worktreeSource, undefined, 'A selected source cannot also create an empty worktree');
          assert.equal(params.worktree, true);
          target.projectId = params.projectId;
          target.worktree = { id: 'selected-project-tree', repoRoot: '/PRIVATE_PROJECT_ROOT' };
        }
        return { ok: true, key: target.key, sessionId: target.sessionId, runStarted: unexpectedStart };
      }
      if (method === 'sessions.patch') {
        const target = rows.find(r => r.key === params.key);
        assert.equal(params.agentId, target.agentId);
        assert.equal(params.expectedSessionId, target.sessionId);
        if (params.archived) { target.archived = true; target.archivedAt = Date.now(); }
        if (Object.hasOwn(params, 'model')) {
          const slash = (params.model || '').indexOf('/');
          target.providerOverride = params.model ? params.model.slice(0, slash) : undefined;
          target.modelOverride = params.model ? params.model.slice(slash + 1) : undefined;
          target.modelProvider = target.providerOverride;
          target.model = target.modelOverride;
          target.modelOverrideSource = params.model ? 'user' : null;
          if (canonicalDefaultReceipt && params.model) {
            delete target.providerOverride;
            delete target.modelOverride;
            target.modelOverrideSource = null;
          }
        }
        if (Object.hasOwn(params, 'thinkingLevel')) {
          target.thinkingLevel = params.thinkingLevel || undefined;
        }
        return { ok: true, key: target.key, entry: target,
          ...(canonicalDefaultReceipt ? { resolved: { modelProvider: target.modelProvider,
            model: foreignResolvedReceipt ? 'foreign-model' : target.model } } : {}) };
      }
      if (method === 'chat.history') {
        const target = rows.find(r => r.key === params.sessionKey);
        assert.equal(params.agentId, target.agentId);
        return { sessionKey: target.key, sessionId: target.sessionId,
          messages: params.offset ? history.slice(0, 1) : history, hasMore: !params.offset, nextOffset: 3 };
      }
      throw new Error(`Forbidden unexpected method: ${method}`);
    };
    const service = createNativeConversations({
      repository, connect: async () => ({ request, stop() { stops++; },
        methods: ['agents.list', 'sessions.list', 'sessions.describe', 'sessions.create', 'sessions.patch', 'chat.history',
          'sessions.diff', 'projects.list', 'projects.checkoutOptions'] }),
      validateModel: async () => ({ ok: true }),
      readDialogue: async (owner, id, { offset }) => {
        legacyDialogueReads.push({ owner, id, offset });
        return { messages: [{ role: 'user', content: 'Historical split-era request' },
          { role: 'assistant', content: 'Historical split-era answer' }], hasMore: false, nextOffset: null };
      },
    });
    const list = await service.list('alice');
    assert.equal(list.latestFrost.agentId, 'frost', 'The latest Frost chat belongs to the single native Frost agent');
    assert.equal(list.frostAgentId, 'frost');
    assert(list.conversations.some(value => value.id === old.id),
      'Adopt the exact existing local/native mapping of a legacy main session, never clone it');
    assert.equal(list.conversations.length, 4);
    assert.equal(list.conversations[0].agentId, 'forge', 'A newer persona must not replace the latest Frost default');
    assert.equal(list.conversations[0].isMain, true, 'Native main-session protection reaches the drawer');
    const patchesBeforeMain = calls.filter(call => call.method === 'sessions.patch').length;
    await assert.rejects(service.patch('alice', list.conversations[0].id, { archived: true }),
      error => error.status === 409 && /main conversation/.test(error.message));
    assert.equal(calls.filter(call => call.method === 'sessions.patch').length, patchesBeforeMain,
      'Protected main conversations must never be sent to native archive');
    assert(!JSON.stringify(list).includes('PRIVATE_BLOB'), 'Directory must not relay agent config/avatar blobs');
    assert(list.conversations.some(c => c.channel === 'signal'), 'Human channel conversations are included');
    rows[0].worktree = { id: 'fixture-worktree', repoRoot: '/native/private/fixture-repository' };
    rows[2].worktree = { id: 'second-worktree', repoRoot: '/native/private/fixture-repository' };
    rows[3].parentSessionKey = rows[1].key;
    rows[4].parentSessionKey = 'agent:main:parent-not-on-this-page';
    const background = await service.list('alice', { includeBackground: true });
    assert.equal(background.conversations.length, 6);
    const rootProject = background.conversations.find(value => value.id === old.id);
    const siblingProject = background.conversations.find(value => value.channel === 'signal');
    assert.equal(rootProject.project.sourceName, 'fixture-repository');
    assert.equal(rootProject.project.sourceId, siblingProject.project.sourceId, 'native source identity groups distinct worktrees');
    assert.equal(background.conversations.find(value => value.classification === 'subagent').parentId,
      background.conversations.find(value => value.agentId === 'forge' && value.isMain).id);
    assert.equal(background.conversations.find(value => value.classification === 'cron').parentOutsidePage, true);
    assert(!JSON.stringify(background).includes('/native/private'), 'navigation does not expose host workspace paths');
    assert(!JSON.stringify(background).includes('agent:main:parent-not-on-this-page'), 'unlisted parents are not guessed or disclosed');
    delete rows[0].worktree;
    delete rows[2].worktree;
    delete rows[3].parentSessionKey;
    delete rows[4].parentSessionKey;
    const binding = await repository.getMetadata('alice', old.id);
    assert.equal(binding.native_session_key, oldKey);
    assert.equal(binding.native_session_id, rows[0].sessionId);
    rows[0].modelProvider = 'quick-provider';
    rows[0].model = 'quick-model';
    rows[1].modelProvider = 'forge-provider';
    rows[1].model = 'different-default';
    await assert.rejects(service.quickEffectiveModel('alice', old.id), error => error.status === 409);
    assert.equal(await service.conversationModel('alice', list.conversations[0].id),
      'forge-provider/different-default', 'non-default Agent Auto reads its own bound session model');
    await assert.rejects(service.conversationModel('bob', list.conversations[0].id),
      error => error.status === 404);
    await assert.rejects(service.quickEffectiveModel('bob', old.id), error => error.status === 404);
    delete rows[1].modelProvider;
    delete rows[1].model;
    const native = await nativeConversationBinding(old.id, 'alice', repository.getMetadata);
    assert(validNativeBinding(native));
    const ctx = await nativeAgentContext({ turnId: crypto.randomUUID(), conversationId: old.id,
      objective: 'Only this new request', agentId: 'untrusted-client-agent', experience: 'agent' }, 'alice', repository.getMetadata);
    assert.equal(ctx.context.nativeAgent.agentId, 'main');
    assert.equal(ctx.context.nativeAgent.sessionKey, oldKey);
    assert.equal(ctx.context.nativeAgent.sessionId, rows[0].sessionId);
    const languageInput = { turnId: crypto.randomUUID(), conversationId: old.id,
      objective: 'Okay.', mode: 'native-task', experience: 'chat' };
    const untrustedLanguage = await nativeAgentContext({ ...languageInput, responseLanguage: 'nl' },
      'alice', repository.getMetadata);
    assert.equal(untrustedLanguage.context.nativeAgent.responseLanguage, undefined);
    const trustedLanguage = await nativeAgentContext({ ...languageInput, [TRUSTED_TURN_LANGUAGE]: 'nl' },
      'alice', repository.getMetadata);
    assert.equal(trustedLanguage.context.nativeAgent.responseLanguage, 'nl');
    assert.notEqual(trustedLanguage.context.nativeAgent.requestHash,
      untrustedLanguage.context.nativeAgent.requestHash);
    const invalidLanguage = await nativeAgentContext({ ...languageInput, [TRUSTED_TURN_LANGUAGE]: 'fr' },
      'alice', repository.getMetadata);
    assert.equal(invalidLanguage.status, 400);
    const beforeUnauthorized = calls.length;
    await assert.rejects(service.get('bob', old.id), error => error.status === 404);
    assert.equal(calls.length, beforeUnauthorized, 'Foreign local handles cannot trigger native RPC reads');
    const conversation = await service.get('alice', old.id);
    assert.deepEqual(conversation.messages.map(m => m.content), ['Native user message', 'Canonical native answer']);
    assert.equal(conversation.messages[1].metadata.nativeConversationId, old.id);
    assert.equal(conversation.messages[1].metadata.nativeRunId, runId);
    assert(!JSON.stringify(conversation).includes('PRIVATE_REASONING'));
    assert.equal(conversation.nextOffset, 3);
    assert.equal((await service.get('alice', old.id, { offset: 3 })).hasMore, false);
    assert.equal((await service.trace('alice', old.id, runId)).status, 'available');
    assert.equal((await service.trace('alice', old.id, crypto.randomUUID())).status, 'unavailable');
    const hearthRow = row('frost', 'agent:frost:handoff-source');
    rows.push(hearthRow);
    const hearthConversation = await repository.bindNative('alice', {
      ...hearthRow, title: 'HEARTH Chat',
    });
    const source = { taskId: crypto.randomUUID(), runId, sessionKey: hearthRow.key,
      sessionId: hearthRow.sessionId, objective: 'The exact original request for this source run' };
    const historyReads = calls.filter(call => call.method === 'chat.history').length;
    const handoffHistory = await service.readHandoffContext('alice', hearthConversation.id, 'frost', source);
    assert.deepEqual(handoffHistory.messages, [{ role: 'user', content: source.objective }]);
    assert.equal(handoffHistory.sourceRunId, runId);
    assert.equal(handoffHistory.sourceTaskId, source.taskId);
    assert.equal(calls.filter(call => call.method === 'chat.history').length, historyReads,
      'unscoped later Chat history is never copied into an earlier source handoff');
    assert.equal(handoffHistory.sourceAgentId, 'frost');
    const longRequest = 'Keep this first constraint. ' + 'x'.repeat(2000) + ' Keep this final constraint.';
    const longContext = await service.readHandoffContext('alice', hearthConversation.id, 'frost',
      { ...source, objective: longRequest });
    assert.equal(longContext.messages[0].content, longRequest, 'the entire accepted source request is preserved');
    await assert.rejects(service.readHandoffContext('alice', hearthConversation.id, 'frost',
      { ...source, sessionId: 'subsequent-session' }), error => error.status === 409);
    await assert.rejects(service.readHandoffContext('alice', hearthConversation.id, 'atlas'),
      error => error.status === 400);
    await assert.rejects(service.readHandoffContext('alice', old.id, 'frost'),
      error => error.status === 409);
    assert.equal(await repository.append('alice', old.id, { role: 'user', content: 'Do not mirror this locally' }), null);
    assert.equal((await db.query('SELECT count(*)::int AS count FROM frost_chat_messages')).rows[0].count, 0,
      'Reading native history never mirrors transcripts into local messages');
    const firstLoadCalls = calls.length;
    const firstLoad = await service.create('alice', { agentId: 'main', experience: 'code', creationId: crypto.randomUUID() });
    const firstLoadCreate = calls.slice(firstLoadCalls).find(call => call.method === 'sessions.create');
    assert.equal(firstLoadCreate.params.agentId, 'forge');
    assert.equal(firstLoadCreate.params.worktree, true);
    assert.equal(firstLoadCreate.params.worktreeSource, 'empty');
    assert(!calls.slice(firstLoadCalls).some(call => ['projects.list', 'projects.checkoutOptions', 'chat.send'].includes(call.method)));
    assert.equal(await service.quickEffectiveModel('alice', firstLoad.id), 'quick-provider/quick-model');
    const firstLoadRow = rows.find(row => row.category === 'frost-code');
    delete firstLoadRow.model;
    await assert.rejects(service.quickEffectiveModel('alice', firstLoad.id), error => error.status === 503);
    unexpectedStart = true;
    await assert.rejects(service.create('alice', { agentId: 'main', experience: 'code', creationId: crypto.randomUUID() }),
      error => error.status === 502 && /creation was not confirmed/.test(error.message));
    unexpectedStart = false;
    const forge = await service.create('alice', { agentId: 'forge', experience: 'agent', creationId: crypto.randomUUID(),
      key: 'agent:main:client-forgery', owner: 'bob' });
    assert.equal(forge.agentId, 'forge');
    const directory = await service.projects('alice');
    assert.deepEqual(directory.projects, [{ id: 'workspace:fixture-main', name: 'Fixture repository', source: 'workspace' }]);
    assert(!JSON.stringify(directory).includes('PRIVATE_PROJECT_ROOT'));
    const sourceInput = { agentId: 'main', experience: 'code', projectId: 'workspace:fixture-main', creationId: crypto.randomUUID() };
    const creationsBeforeProject = calls.filter(call => call.method === 'sessions.create').length;
    await assert.rejects(service.create('alice', { ...sourceInput, projectId: '/unlisted/browser/path' }),
      error => error.status === 400);
    worktreeAvailable = false;
    await assert.rejects(service.create('alice', sourceInput), error => error.status === 409);
    checkoutRefreshing = true;
    await assert.rejects(service.create('alice', sourceInput), error => error.status === 503 && /refreshing/.test(error.message));
    checkoutRefreshing = false;
    assert.equal(calls.filter(call => call.method === 'sessions.create').length, creationsBeforeProject,
      'Unknown paths and non-Git folders must not dispatch native creation');
    worktreeAvailable = true;
    const project = await service.create('alice', sourceInput);
    assert.equal(project.project.sourceId, sourceInput.projectId);
    assert.equal(project.project.sourceName, 'Fixture repository');
    const projectList = await service.list('alice');
    assert.equal(projectList.conversations.find(value => value.id === project.id).project.sourceName, 'Fixture repository');
    const createdBinding = await repository.getMetadata('alice', forge.id);
    assert(createdBinding.native_session_key.startsWith('agent:forge:snfx-web-'));
    await service.patch('alice', forge.id, { model: 'vllm/local-fixture' });
    canonicalDefaultReceipt = true;
    const normalized = await service.patch('alice', forge.id, { model: 'vllm/local-fixture' });
    assert.equal(normalized.conversation.model, '', 'Stock can normalize its current default to Auto');
    assert.equal(normalized.conversation.effectiveModel, 'vllm/local-fixture');
    foreignResolvedReceipt = true;
    await assert.rejects(service.patch('alice', forge.id, { model: 'vllm/local-fixture' }),
      error => error.status === 502 && /model change/.test(error.message));
    foreignResolvedReceipt = false;
    staleModelReadback = true;
    await assert.rejects(service.patch('alice', forge.id, { model: 'vllm/local-fixture' }),
      error => error.status === 502 && /model readback/.test(error.message));
    staleModelReadback = false;
    canonicalDefaultReceipt = false;
    await service.patch('alice', forge.id, { model: '' });
    const thinkingOn = await service.patch('alice', forge.id, { thinkingLevel: 'low' });
    assert.equal(thinkingOn.conversation.thinkingLevel, 'low');
    assert.deepEqual(thinkingOn.conversation.thinkingLevels, [
      { id: 'off', label: 'off' }, { id: 'low', label: 'on' },
    ]);
    assert.equal((await service.get('alice', forge.id)).thinkingLevel, 'low', 'Native thinking survives reopening');
    staleThinkingReadback = true;
    await assert.rejects(service.patch('alice', forge.id, { thinkingLevel: 'low' }),
      error => error.status === 502 && /readback/.test(error.message));
    staleThinkingReadback = false;
    assert.equal((await service.patch('alice', forge.id, { thinkingLevel: '' })).conversation.thinkingLevel, '');
    await assert.rejects(service.patch('alice', forge.id, { thinkingLevel: 'high' }), e => e.status === 400);
    await assert.rejects(service.patch('alice', forge.id, { thinkingLevel: true }), e => e.status === 400);
    const beforeForeignThinking = calls.length;
    await assert.rejects(service.patch('bob', forge.id, { thinkingLevel: 'off' }), e => e.status === 404);
    assert.equal(calls.length, beforeForeignThinking);
    await assert.rejects(service.patch('alice', forge.id, { model: '../bad' }), e => e.status === 400);
    const target = rows.find(r => r.key === createdBinding.native_session_key);
    target.hasActiveRun = true;
    await assert.rejects(service.patch('alice', forge.id, { thinkingLevel: 'low' }), e => e.status === 409);
    await assert.rejects(service.patch('alice', forge.id, { archived: true }), e => e.status === 409);
    target.hasActiveRun = false;
    await service.patch('alice', forge.id, { archived: true });
    assert(target.archivedAt);
    assert(!(await service.list('alice')).conversations.some(c => c.id === forge.id),
      'An ordinary archived conversation disappears from a fresh directory read');
    assert.equal(history.length, 3, 'Native archive does not delete transcripts');
    assert(!calls.some(call => ['sessions.delete', 'chat.send', 'agent'].includes(call.method)));
    await assert.rejects(service.get('alice', forge.id), e => e.status === 409);
    const codeRow = row('main', 'agent:main:code-fixture', {
      category: 'frost-code', worktree: { id: 'code-tree', repoRoot: '/fixture/repo' },
      workspaceDir: '/fixture/repo', lifecycleRevision: 'code-revision',
    });
    await assert.rejects(service.patch('alice', firstLoad.id, { archived: true }),
      error => error.status === 409 && /worktree could not be confirmed/.test(error.message));
    rows.push(codeRow);
    const codeDirectory = await service.list('alice');
    const codeConversation = codeDirectory.conversations.find(c => c.experience === 'code'
      && c.project?.sourceName === 'repo');
    assert(codeConversation, 'Code sessions remain discoverable as native conversations');
    codeDiff = { files: [{ path: 'src/unfinished.js' }], truncated: false };
    await assert.rejects(service.patch('alice', codeConversation.id, { archived: true }),
      error => error.status === 409 && /uncommitted work/.test(error.message));
    assert.equal(codeRow.archived, false, 'Code with uncommitted files is never archived');
    codeDiff = { files: [], truncated: true };
    await assert.rejects(service.patch('alice', codeConversation.id, { archived: true }),
      error => error.status === 409 && /could not be confirmed/.test(error.message));
    assert.equal(codeRow.archived, false, 'Incomplete Code diff evidence fails closed');
    codeDiff = { files: [], truncated: false };
    await service.patch('alice', codeConversation.id, { archived: true });
    assert(codeRow.archivedAt, 'A clean Code worktree can still be archived');
    rows[0].sessionId = crypto.randomUUID();
    await assert.rejects(service.get('alice', old.id), e => e.status === 409);
    const refreshed = await service.list('alice');
    assert.notEqual(refreshed.latestFrost.id, old.id, 'A reset gets a new handle rather than silently rebinding the visible old conversation');
    assert.equal((await repository.getMetadata('alice', old.id)).native_session_id, binding.native_session_id);
    const legacySplit = row('frost-mind', 'agent:frost-mind:legacy-history');
    rows.push(legacySplit);
    const legacyDirectory = await service.list('alice');
    const legacyConversation = legacyDirectory.conversations.find(value => value.agentId === 'frost-mind');
    assert(legacyConversation, 'Split-era conversations remain visible for historical access');
    const legacyHistory = await service.get('alice', legacyConversation.id);
    assert.deepEqual(legacyHistory.messages.map(message => message.content),
      ['Historical split-era request', 'Historical split-era answer']);
    assert.deepEqual(legacyDialogueReads, [{ owner: 'alice', id: legacyConversation.id, offset: 0 }],
      'Split-era history uses the preserved dialogue reader without turning it into a submission route');
    await assert.rejects(service.list('alice', { offset: -1 }), e => e.status === 400);
    assert(stops > 10, 'Every native operation closes its connection');
    const router = createChatHistoryRouter({ repository, nativeConversations: service });
    const handler = router.stack.find(layer => layer.route?.path === '/native-conversations/:id'
      && layer.route.methods.get).route.stack[0].handle;
    const response = { set() {}, status(code) { this.code = code; return this; },
      json(body) { this.body = body; return this; } };
    await handler({ params: { id: old.id }, query: {}, session: { username: 'bob' } }, response);
    assert.equal(response.code, 404);
    console.log('ok native directory: real PostgreSQL binding/adoption, owner isolation, native-only history, paging, agent creation and non-destructive archive');
  } finally { await db.close(); }
}

async function selectedAgentTransport() {
  const runId = crypto.randomUUID();
  const native = { origin: ORIGIN, transport: 'openclaw-chat-v1', binding: 'native-session-v1',
    sessionSeed: 'owned-fixture', sessionKey: 'agent:forge:existing-native-chat', agentId: 'forge',
    sessionId: 'physical-forge-session', runId };
  let replaced = false;
  const calls = [];
  class GatewayClient {
    constructor(options) { this.options = options; }
    start() { this.options.onHelloOk({ type: 'hello-ok', auth: { role: 'operator',
      scopes: ['operator.read', 'operator.write', 'operator.approvals'] }, features: { methods: METHODS } }); }
    stop() {}
    async request(method, params) {
      calls.push({ method, params });
      if (method === 'sessions.describe') return { session: { key: native.sessionKey,
        sessionId: replaced ? 'replacement' : native.sessionId } };
      if (method === 'sessions.messages.subscribe') return { subscribed: true, key: native.sessionKey, agentId: 'forge',
        approvalReplay: { sessionKey: native.sessionKey, approvals: [], truncated: false } };
      if (method === 'chat.send') {
        assert.equal(params.agentId, 'forge');
        assert.equal(params.sessionKey, native.sessionKey);
        assert.equal(params.sessionId, native.sessionId);
        assert.equal(params.message, 'New user request only');
        const event = { runId, sessionKey: native.sessionKey, state: 'final', seq: 1,
          message: { content: 'Correct selected-agent answer' } };
        this.options.onEvent({ event: 'chat', payload: { ...event, agentId: 'main', seq: 999,
          message: { content: 'FOREIGN_AGENT_REPLY' } } });
        this.options.onEvent({ event: 'chat', payload: { ...event, agentId: 'forge' } });
        return { status: 'started', runId };
      }
      if (method === 'chat.abort') return { aborted: true };
      throw new Error(`Unexpected RPC: ${method}`);
    }
  }
  const adapter = createOpenClawRuntimeAdapter({ env: { OPENCLAW_GATEWAY_URL: 'ws://inert-fixture',
    OPENCLAW_GATEWAY_PASSWORD: 'fixture' }, clientPackages: { GatewayClient, PROTOCOL_VERSION: 4 },
  deviceStore: { loadOrCreateDeviceIdentity: () => ({}) }, nativeAgentAdmission: async () => ({ ok: true }) });
  const task = { objective: 'New user request only', repository_context: { nativeAgent: native } };
  const result = await adapter.startNativeTurn(task);
  assert.equal(result.text, 'Correct selected-agent answer');
  assert(!calls.some(call => call.method === 'sessions.create'), 'An imported native conversation must not be recreated');
  assert(!calls.some(call => call.method === 'sessions.patch'), 'Preserve existing native model preferences unless explicitly changed');
  const cancel = await adapter.reconcileNativeTurn(task, {}, { kind: 'cancel' });
  assert.equal(cancel.cancellation.runId, runId);
  assert.deepEqual(calls.find(call => call.method === 'chat.abort').params,
    { sessionKey: native.sessionKey, agentId: 'forge', runId });
  replaced = true;
  const sent = calls.filter(call => call.method === 'chat.send').length;
  assert.equal((await adapter.startNativeTurn(task)).ok, false);
  assert.equal(calls.filter(call => call.method === 'chat.send').length, sent, 'A reset binding cannot dispatch or replay');
  console.log('ok selected-agent transport: exact native agent/session/run, foreign-event rejection, model preservation and no reset replay');
}

class Element {
  constructor(tag) { this.tagName = tag; this.children = []; this.dataset = {}; this.listeners = {}; this.attributes = {}; this.style = {}; }
  set innerHTML(value) { this.children = []; this.html = value; }
  get innerHTML() { return this.html || ''; }
  appendChild(child) { child.remove?.(); child.parent = this; this.children.push(child); return child; }
  append(...children) { children.forEach(child => this.appendChild(child)); }
  prepend(child) { child.remove?.(); child.parent = this; this.children.unshift(child); }
  replaceChildren(...children) { this.children = []; this.append(...children); }
  setAttribute(name, value) { this.attributes[name] = value; }
  addEventListener(name, callback) { this.listeners[name] = callback; }
  remove() { if (this.parent) this.parent.children = this.parent.children.filter(child => child !== this); }
  querySelectorAll(selector) {
    return this.children.flatMap(child => ((child.className || '').split(' ').includes(selector.slice(1)) ? [child] : [])
      .concat(child.querySelectorAll ? child.querySelectorAll(selector) : []));
  }
}

async function browserState() {
  const requests = [];
  const preferences = new Map();
  const storage = { getItem: key => preferences.get(key) || null,
    setItem: (key, value) => preferences.set(key, value) };
  const ids = [crypto.randomUUID(), crypto.randomUUID()];
  const doc = { createElement: tag => new Element(tag) };
  const c = {
    console, Promise, Set, Error, String, encodeURIComponent, document: doc, localStorage: storage,
    assistantText: require('../public/js/frost/persona').displayText,
    window: { SNFXChatHistoryState: require('../public/js/chat-history-state'), SNFXAccountScope: 'a'.repeat(64) },
    nativeConversationMode: true, nativeIncludeBackground: false, nativeHistoryLoadError: false,
    visionPreviousModel: null, activeClientTurn: null,
    retireChatTurnView() {},
    chatTurnRegistry: { list: () => [], remove() {} },
    mcpAccountScope: 'a'.repeat(64),
    nativeAgents: [], collapsedHistoryAgents: new Set(), nativeNextOffset: null, nativeFrostAgentId: 'main', nativeLatestFrostId: '',
    currentNativeAgentId: 'forge', nativeConversationReadOnly: false, nativeLoadedMessages: [],
    nativeAgentSelect: new Element('select'), historyStatus: {}, historyList: new Element('div'),
    nativeConversationLabel: new Element('p'),
    messagesEl: new Element('div'), nativeBrowserView: null, nativeComposer: { reset() {}, setThinking() {}, setEffectiveModel() {}, cancelDictation() {} },
    selectedNativeThinking: '', nativeThinkingState: {},
    historyClearGeneration: 0, historyClearing: false, browserConversationGeneration: 0, conversationListGeneration: 0,
    currentConversationId: '', currentConversationTitle: '', conversationCache: [], systemPrompt: 'never resent',
    selectedOpenclawModel: '', chatHistory: [], historyReady: Promise.resolve(), historyWriteChain: Promise.resolve(),
    experience: 'chat', codeModelSelection: '',
    experienceStore: require('../public/js/frost/codeWorkspace').createExperienceStore(storage, 'a'.repeat(64)),
    rememberExperienceSession() {},
    pendingConversationCreation: null, pendingConversationCreates: new Set(), chatInFlight: false,
    activeConversationStore: { resolve() { throw new Error('Native startup must ignore browser-stored persona selection'); }, write() {} },
    frostWriteStoredMode() {}, frostWriteStoredProvider() {}, renderInteractionMode() {},
    renderEmptyConversation() {}, scrollConversationToLatestAfterLayout() {},
    appendMessage(role, content) { const el = new Element('div'); el.role = role; el.textContent = content; c.messagesEl.append(el); return el; },
    fetch(url, options) { return new Promise((resolve, reject) => requests.push({ url, options, reject,
      reply(body) { resolve({ ok: true, json: async () => body }); } })); },
  };
  c.window.snfxCsrfFetch = c.fetch;
  c.experienceStore.setSession('chat', ids[0]);
  const groupInitStart = app.indexOf('      var historyGroupStore =');
  const groupInitEnd = app.indexOf('      var nativeFrostAgentId =', groupInitStart);
  assert(groupInitStart > 0 && groupInitEnd > groupInitStart);
  const groupInit = app.slice(groupInitStart, groupInitEnd);
  vm.runInNewContext(groupInit, c);
  const names = ['conversationApi', 'renderConversationList', 'refreshConversationList', 'openConversation',
    'forgetNativeConversationView', 'deleteNativeConversation',
    'renderOlderNativeHistory', 'reportNativeHistoryError', 'renderNativeThinking'];
  const startup = app.match(/^      var historyRestoreGeneration[^]*?^      \}\);/m);
  vm.runInNewContext(names.map(shipped).join('\n') + '\n' + startup[0], c);
  assert(requests[0].url.includes('/native-conversations?'));
  requests[0].reply({ conversations: [{ id: ids[1], title: 'Newest persona', agentId: 'forge' }],
    agents: [{ id: 'frost', name: 'Frost' }, { id: 'forge', name: 'Forge' }], frostAgentId: 'frost',
    latestFrost: { id: ids[0], title: '<img src=x onerror=bad()>', agentId: 'frost', isMain: true }, hasMore: false });
  await flush();
  assert.equal(requests[1].url, '/api/frost/native-conversations/' + ids[0], 'Restore the explicitly mapped Chat session');
  requests[1].reply({ conversation: { id: ids[0], native: true, mode: 'agent', provider: 'openclaw',
    agentId: 'frost', title: 'Native Frost', messages: [{ id: 'answer', role: 'assistant', content: 'Actual native answer' }] } });
  await c.historyReady;
  assert.equal(c.currentNativeAgentId, 'frost');
  assert.equal(c.messagesEl.children[0].textContent, 'Actual native answer');
  assert.equal(c.historyList.querySelectorAll('.frost-history-agent').length, 2);
  assert.equal(c.historyList.querySelectorAll('.frost-history-item')[1].children[0].textContent,
    'Newest persona', 'Native rows remain grouped under actual agents');
  assert.equal(c.historyList.querySelectorAll('.frost-history-item')[0].children[0].textContent,
    '<img src=x onerror=bad()>', 'Session titles are inert text, not HTML');
  const toggles = c.historyList.querySelectorAll('.frost-history-agent-toggle');
  const groups = c.historyList.querySelectorAll('.frost-history-agent');
  assert.equal(toggles.length, 2, 'Every agent has an independent disclosure button');
  assert.equal(toggles[1].tagName, 'button', 'Native buttons support Enter and Space');
  assert.equal(toggles[1].attributes['aria-controls'], groups[1].children[1].id);
  assert.equal(toggles[1].attributes['aria-expanded'], 'true');
  assert.equal(groups[1].children[1].hidden, false, 'Conversations are expanded by default');
  const beforeToggleRequests = requests.length;
  toggles[1].listeners.click();
  assert.equal(toggles[1].attributes['aria-expanded'], 'false');
  assert.equal(groups[1].children[1].hidden, true, 'Collapsing hides the entire conversation list');
  vm.runInNewContext(groupInit, c);
  assert(c.collapsedHistoryAgents.has('forge'), 'Actual widget initialization restores collapse after reopening the site');
  assert.equal(groups[0].children[1].hidden, false, 'Other agents remain expanded');
  assert.equal(groups[1].children[0].children[1].textContent, 'New chat', 'New chat stays outside the collapsed list');
  c.nativeAgents.reverse();
  c.renderConversationList(c.conversationCache);
  let forgeToggle = c.historyList.querySelectorAll('.frost-history-agent-toggle')[0];
  assert.equal(forgeToggle.textContent, 'Forge');
  assert.equal(forgeToggle.attributes['aria-expanded'], 'false', 'Collapsed state survives rerenders and agent reordering');
  forgeToggle.listeners.click();
  assert.equal(forgeToggle.attributes['aria-expanded'], 'true');
  assert.equal(c.historyList.querySelectorAll('.frost-history-agent')[0].children[1].hidden, false);
  vm.runInNewContext(groupInit, c);
  assert(!c.collapsedHistoryAgents.has('forge'), 'An expanded group also survives reopening the site');
  assert.equal(c.currentConversationId, ids[0], 'Toggling does not change the active conversation');
  assert.equal(requests.length, beforeToggleRequests, 'Toggling is local and never mutates native sessions');
  c.nativeAgents.reverse();
  c.renderConversationList(c.conversationCache);
  vm.runInNewContext(shipped('persistDurableMessage'), c);
  const priorRequests = requests.length;
  await c.persistDurableMessage('user', 'Native request');
  await c.persistDurableMessage('assistant', 'Native reply');
  assert.equal(requests.length, priorRequests, 'Native turns neither duplicate messages nor wait for directory reads');
  assert.equal(c.historyList.querySelectorAll('.frost-history-archive').length, 2,
    'The protected main chat has no misleading Archive button');
  assert.equal(c.historyList.querySelectorAll('.frost-history-delete').length, 1,
    'Only an ordinary chat offers deliberate deletion');
  assert.match(c.historyList.querySelectorAll('.frost-history-item')[0].children[1].textContent, /Main conversation/);
  const archive = c.historyList.querySelectorAll('.frost-history-archive')[0];
  c.historyHeaders = () => ({});
  archive.listeners.click();
  const mutation = requests.at(-1);
  assert.equal(mutation.options.method, 'PATCH');
  assert.deepEqual(JSON.parse(mutation.options.body), { archived: true });
  mutation.reply({ ok: true });
  await flush();
  requests.at(-1).reply({ conversations: [], agents: [{ id: 'main', name: 'Frost' }],
    frostAgentId: 'main', latestFrost: null, hasMore: false });
  await flush();
  assert.equal(c.currentConversationId, ids[0], 'Archiving another conversation cannot change current selection');
  assert(!c.historyList.querySelectorAll('.frost-history-item').some(item => item.dataset.conversationId === ids[1]),
    'A confirmed archive removes the ordinary chat from the rendered directory');
  c.experienceStore = require('../public/js/frost/codeWorkspace').createExperienceStore(storage, 'fresh-account');
  c.experienceStore.setSession('agent', ids[1]);
  c.experienceStore.setSession('code', ids[1]);
  c.currentConversationId = '';
  c.browserConversationGeneration += 1;
  let emptyChat = false;
  c.renderEmptyConversation = () => { emptyChat = true; };
  const freshRequests = requests.length;
  vm.runInNewContext(startup[0], c);
  requests.at(-1).reply({ conversations: [{ id: ids[1], title: 'Heavy Agent session', agentId: 'forge' }],
    agents: [{ id: 'frost', name: 'Frost' }, { id: 'forge', name: 'Forge' }], frostAgentId: 'frost',
    latestFrost: { id: ids[0], title: 'Heavy historical Frost', agentId: 'frost', isMain: true }, hasMore: false });
  await c.historyReady;
  assert.equal(requests.length, freshRequests + 1, 'Fresh Chat never opens latest historical or other experience history');
  assert.equal(c.currentConversationId, '', 'First send will create a dedicated Chat session');
  assert.equal(emptyChat, true);
  assert(c.historyList.querySelectorAll('.frost-history-item').some(item => item.dataset.conversationId === ids[0]),
    'Older main sessions remain explicitly available in Chats');
  const warnings = [];
  c.console = { ...console, warn: (...args) => warnings.push(args) };
  storage.setItem = () => { throw new Error('Storage blocked'); };
  c.historyList.querySelectorAll('.frost-history-agent-toggle')[0].listeners.click();
  assert.equal(c.historyStatus.hidden, false);
  assert.match(c.historyStatus.textContent, /Could not remember/);
  assert.equal(warnings.length, 1, 'Storage failure is visible and logged, not reported as persisted');
  console.log('ok shipped browser functions: dedicated Chat startup, mapped restore, explicit history, agent grouping and archive-only mutation');
}

async function startupConfiguration() {
  const start = app.indexOf('    async function buildFrostWidget()');
  const end = app.indexOf('      // Public-safe projection', start);
  assert(start > 0 && end > start);
  const prefix = app.slice(start, end);
  const pending = [];
  const notice = { setAttribute() {} };
  const errors = [];
  const c = {
    authChecked: false, frostBuildGeneration: 0, window: { SNFXAuthenticated: false }, mounted: [],
    assistantText: text => text,
    document: { querySelector: () => notice },
    console: { error: (...args) => errors.push(args) },
    fetch: () => new Promise(resolve => pending.push(resolve)),
  };
  vm.runInNewContext(prefix
    + '\n mounted.push(window.SNFXNativeAgentModeEnabled === true); }\n', c);
  const anonymous = c.buildFrostWidget();
  assert.equal(pending.length, 0, 'Anonymous startup must not fetch private configuration');
  await anonymous;
  assert.equal(c.mounted.length, 0, 'Anonymous startup must not mount a drawer');
  c.window.SNFXAuthenticated = true;
  const first = c.buildFrostWidget();
  assert.equal(c.mounted.length, 0, 'No drawer may snapshot native mode before configuration arrives');
  pending.shift()({ ok: true, json: async () => ({ nativeAgentModeEnabled: true }) });
  await first;
  assert.deepEqual(c.mounted, [true], 'The first mount must use native mode');
  c.authChecked = false;
  const stale = c.buildFrostWidget();
  c.frostBuildGeneration++;
  c.authChecked = false;
  c.window.SNFXAuthenticated = false;
  pending.shift()({ ok: true, json: async () => ({ nativeAgentModeEnabled: true }) });
  await stale;
  assert.equal(c.mounted.length, 1, 'Logout must invalidate an in-flight build');
  c.window.SNFXAuthenticated = true;
  const failure = c.buildFrostWidget();
  pending.shift()({ ok: false });
  await failure;
  assert.equal(c.mounted.length, 1, 'Config failure must not mount a success-shaped legacy drawer');
  assert.match(notice.textContent, /Frost configuration could not be loaded\. Reload to retry/);
  assert.equal(errors.length, 1);
  assert.equal(c.authChecked, false);
  c.authChecked = false;
  const legacy = c.buildFrostWidget();
  pending.shift()({ ok: true, json: async () => ({ nativeAgentModeEnabled: false }) });
  await legacy;
  assert.deepEqual(c.mounted, [true, false], 'Explicit non-native installations retain legacy behavior');
  console.log('ok delayed startup config: native first mount, logout fence, explicit failure and legacy control');
}

async function deletion() {
  const id = crypto.randomUUID();
  const row = { agentId: 'main', key: 'agent:main:synthetic-delete-fixture', sessionId: crypto.randomUUID(),
    lifecycleRevision: 'fixture-revision', archived: false, hasActiveRun: false };
  const calls = [];
  const fixture = { current: { ...row }, denyArchive: false, denyDelete: false, replaceAfterArchive: false,
    activeAfterArchive: false, badReceipt: false, staleReadback: false, preserved: false, failReadback: false,
    diffAvailable: true, diff: { files: [], truncated: false } };
  let stops = 0;
  const request = async (method, params) => {
    calls.push({ method, params });
    if (method === 'sessions.describe') {
      if (fixture.failReadback && !fixture.current) throw new Error('Synthetic readback transport failure');
      return { session: fixture.current };
    }
    if (method === 'sessions.diff') return { sessionKey: params.sessionKey, ...fixture.diff };
    if (method === 'sessions.patch') {
      assert.equal(params.expectedSessionId, fixture.current.sessionId);
      assert.equal(params.expectedLifecycleRevision, row.lifecycleRevision);
      if (fixture.denyArchive) throw Object.assign(new Error('Synthetic archive denial'), { status: 403 });
      fixture.current = { ...fixture.current, archived: true, archivedAt: 123 };
      const entry = { ...fixture.current };
      if (fixture.replaceAfterArchive) fixture.current.sessionId = crypto.randomUUID();
      if (fixture.activeAfterArchive) fixture.current.hasActiveRun = true;
      return { ok: true, key: row.key, entry };
    }
    if (method === 'sessions.delete') {
      assert.deepEqual(Object.keys(params).sort(),
        ['agentId', 'archivedOnly', 'deleteTranscript', 'expectedSessionId', 'key'],
        'Stock archived-only write envelope must not silently require admin');
      assert.equal(params.archivedOnly, true);
      assert.equal(params.deleteTranscript, true, 'Stock archives transcript bytes; Athena never unlinks files');
      assert.equal(params.expectedSessionId, row.sessionId);
      assert.equal(fixture.current.archived, true);
      if (fixture.denyDelete) throw Object.assign(new Error('Synthetic stock plugin ownership denial'), { status: 403 });
      if (!fixture.staleReadback) fixture.current = null;
      return { ok: true, key: row.key, deleted: !fixture.badReceipt, archived: ['/PRIVATE_ARCHIVE_PATH'],
        ...(fixture.preserved ? { worktreePreserved: { id: 'fixture-tree', path: '/PRIVATE_WORKTREE_PATH',
          branch: 'private-branch', reason: 'busy' } } : {}) };
    }
    throw new Error(`Forbidden synthetic deletion method: ${method}`);
  };
  const service = createNativeConversations({
    repository: { async getMetadata(owner, handle) {
      return owner === 'alice' && handle === id ? { native_agent_id: row.agentId,
        native_session_key: row.key, native_session_id: row.sessionId } : null;
    } },
    connect: async () => ({ methods: ['sessions.describe', 'sessions.patch', 'sessions.delete',
      ...(fixture.diffAvailable ? ['sessions.diff'] : [])], request,
      stop() { stops++; } }),
  });
  await assert.rejects(service.remove('alice', id, {}), e => e.status === 400);
  await assert.rejects(service.remove('alice', id, { confirm: true, key: 'foreign' }), e => e.status === 400);
  await assert.rejects(service.remove('bob', id, { confirm: true }), e => e.status === 404);
  assert.equal(calls.length, 0, 'No confirmation or foreign local handle may touch native state');
  for (const extra of [{ isMain: true }, { hasActiveRun: true }, { sessionId: 'replaced' }]) {
    fixture.current = { ...row, ...extra };
    await assert.rejects(service.remove('alice', id, { confirm: true }), e => e.status === 409);
  }
  assert(!calls.some(call => call.method !== 'sessions.describe'), 'Main, active and replaced sessions cannot mutate');
  fixture.current = null;
  await assert.rejects(service.remove('alice', id, { confirm: true }), e => e.status === 409);
  const codeRow = { ...row, category: 'frost-code', worktree: { id: 'code-tree' }, workspaceDir: '/fixture' };
  for (const archived of [false, true]) {
    for (const diff of [{ files: [{ path: 'unfinished.js' }] }, { files: [], truncated: true }]) {
      fixture.current = { ...codeRow, archived };
      fixture.diff = diff;
      const before = calls.length;
      await assert.rejects(service.remove('alice', id, { confirm: true }), e => e.status === 409);
      assert(!calls.slice(before).some(call => ['sessions.patch', 'sessions.delete'].includes(call.method)),
        'Removing Code must not archive or delete with dirty or incomplete worktree evidence');
    }
  }
  fixture.current = { ...codeRow, worktree: null };
  await assert.rejects(service.remove('alice', id, { confirm: true }), e => e.status === 409);
  fixture.current = { ...codeRow };
  fixture.diffAvailable = false;
  await assert.rejects(service.remove('alice', id, { confirm: true }), e => e.status === 503);
  fixture.diffAvailable = true;
  fixture.diff = { files: [], truncated: false };
  assert.equal((await service.remove('alice', id, { confirm: true })).deleted, true,
    'A clean Code worktree can be removed with an explicit confirmation');
  for (const mode of ['denyArchive', 'replaceAfterArchive', 'activeAfterArchive', 'denyDelete',
    'badReceipt', 'staleReadback', 'failReadback']) {
    fixture.current = { ...row };
    fixture[mode] = true;
    const before = calls.length;
    await assert.rejects(service.remove('alice', id, { confirm: true }), e => {
      assert(e.deletion, `${mode} must carry explicit partial/uncertain accounting`);
      assert.notEqual(e.deletion.state, 'removed');
      assert.match(e.message, /not confirmed|verification failed/);
      return true;
    });
    const mutations = calls.slice(before).filter(call => call.method === 'sessions.delete');
    assert.equal(mutations.length, ['denyArchive', 'replaceAfterArchive', 'activeAfterArchive'].includes(mode) ? 0 : 1,
      'Never dispatch after unsafe archive/readback or automatically retry uncertain deletion');
    if (mode === 'denyDelete') assert.equal(fixture.current.archived, true, 'Deletion denial preserves the archive-only outcome');
    fixture[mode] = false;
  }
  fixture.current = { ...row, archived: true, archivedAt: 123 };
  fixture.preserved = true;
  const before = calls.length;
  const result = await service.remove('alice', id, { confirm: true });
  assert.equal(result.state, 'removed');
  assert.equal(result.transcriptArchives, 1);
  assert.equal(result.worktreePreserved, 'busy');
  assert(!JSON.stringify(result).includes('PRIVATE'), 'No native archive or worktree path is exposed');
  assert(!calls.slice(before).some(call => call.method === 'sessions.patch'), 'Explicit archived retry does not rearchive');
  fixture.current = { ...row };
  fixture.preserved = false;
  assert.equal((await service.remove('alice', id, { confirm: true })).deleted, true);
  assert.equal(fixture.current, null, 'A confirmed deletion requires native absent-state readback');
  assert(stops > 10, 'Deletion and its failures release the connection');
  fixture.current = { ...row };
  fixture.denyDelete = true;
  const errors = [];
  const router = createChatHistoryRouter({ nativeConversations: service, onError: error => errors.push(error) });
  const handler = router.stack.find(layer => layer.route?.path === '/native-conversations/:id'
    && layer.route.methods.delete).route.stack[0].handle;
  const response = { headers: {}, set(key, value) { this.headers[key] = value; },
    status(code) { this.code = code; return this; }, json(body) { this.body = body; return this; } };
  await handler({ params: { id }, body: { confirm: true }, session: { username: 'alice' } }, response);
  assert.equal(response.code, 403);
  assert.equal(response.body.deletion.state, 'archived');
  assert.match(response.body.error, /archived, but deletion was not confirmed/);
  assert.match(response.headers['Cache-Control'], /no-store/);
  assert.equal(errors.length, 1);
  console.log('ok synthetic native deletion: guarded stock envelope, active/stale/ownership refusal, partial archive, absent readback and retained-copy accounting');
}

async function deletionUi() {
  const id = crypto.randomUUID(), selected = crypto.randomUUID();
  const calls = [], messages = [];
  const c = {
    Promise, Number, Error, encodeURIComponent, console: { warn() {} },
    nativeConversationMode: true, historyClearing: false, chatInFlight: false,
    currentConversationId: selected, browserConversationGeneration: 7, historyStatus: {},
    historyHeaders: () => ({}), forgetNativeConversationView(handle, generation) { messages.push({ handle, generation }); },
    refreshConversationList: async () => { calls.push('refresh'); },
    window: { confirm(message) { c.confirmation = message; return c.confirmed; },
      snfxCsrfFetch: async (url, options) => {
        calls.push({ url, options });
        return { ok: c.ok, json: async () => c.body };
      } },
    confirmed: false, ok: true, body: { ok: true, id, deleted: true, state: 'removed', transcriptArchives: 1 },
  };
  vm.runInNewContext(['conversationApi', 'deleteNativeConversation', 'reportNativeHistoryError'].map(shipped).join('\n'), c);
  const conversation = { id, title: 'Synthetic saved chat' }, button = {};
  assert.equal(await c.deleteNativeConversation(conversation, button), false);
  assert.equal(calls.length, 0, 'Cancelling confirmation makes no requests');
  assert.match(c.confirmation, /first archives this chat/);
  assert.match(c.confirmation, /Native transcript archives are retained/);
  assert.match(c.confirmation, /Other chats are unchanged/);
  c.confirmed = true;
  assert.equal(await c.deleteNativeConversation({ ...conversation, active: true }, button), false);
  assert.equal(await c.deleteNativeConversation({ ...conversation, isMain: true }, button), false);
  c.ok = false;
  c.body = { error: 'This chat was archived, but deletion was not confirmed.', deletion: { state: 'archived' } };
  assert.equal(await c.deleteNativeConversation(conversation, button), false);
  assert.match(c.historyStatus.textContent, /archived, but deletion was not confirmed/);
  assert.equal(messages.length, 0, 'Partial failure cannot clear another or the current chat');
  assert.equal(calls.length, 1, 'No automatic retry or refresh hides the partial result');
  c.ok = true;
  c.body = { ok: true };
  assert.equal(await c.deleteNativeConversation(conversation, button), false);
  assert.equal(messages.length, 0, 'Success-shaped null cannot clear the UI');
  c.body = { ok: true, id, deleted: true, state: 'removed', transcriptArchives: 1, worktreePreserved: 'busy' };
  assert.equal(await c.deleteNativeConversation(conversation, button), true);
  assert.equal(c.currentConversationId, selected);
  assert.equal(messages[0].handle, id);
  assert.equal(messages[0].generation, 7);
  assert.equal(calls.at(-1), 'refresh');
  assert.match(c.historyStatus.textContent, /archives are retained/);
  assert.match(c.historyStatus.textContent, /preserved the Code worktree/);
  assert.equal(button.disabled, false);
  assert.deepEqual(JSON.parse(calls[0].options.body), { confirm: true });
  assert.equal(calls[0].options.method, 'DELETE');
  c.refreshConversationList = async () => { throw new Error('Synthetic directory failure'); };
  assert.equal(await c.deleteNativeConversation(conversation, button), false);
  assert.match(c.historyStatus.textContent, /confirmed removal, but Chats could not refresh/);
  console.log('ok shipped deletion UI: scoped confirmation, retained-copy wording, partial failure, strict receipt and refresh failure');
}

async function thinkingWrites() {
  const requests = [], reports = [];
  const c = {
    nativeConversationMode: true, currentConversationId: crypto.randomUUID(),
    currentConversationTitle: 'Fixture', interactionMode: 'agent', currentProvider: 'openclaw',
    selectedOpenclawModel: '', selectedNativeThinking: 'off', nativeThinkingState: {},
    nativeModelWriteError: false, historyWriteChain: Promise.resolve(),
    historyHeaders: () => ({}), console: { error() {} }, historyStatus: { hidden: true },
    renderNativeThinking(conversation) { c.selectedNativeThinking = conversation.thinkingLevel; },
    nativeComposer: { report(message) { reports.push(message); }, setThinking() {} },
    window: { snfxCsrfFetch(url, options) {
      return new Promise((resolve, reject) => requests.push({ url, options, resolve, reject }));
    } },
  };
  vm.runInNewContext(shipped('conversationApi') + '\n' + shipped('updateConversationMetadata'), c);
  const first = c.updateConversationMetadata();
  await flush();
  c.selectedNativeThinking = 'low';
  const second = c.updateConversationMetadata();
  assert.equal(requests.length, 1, 'Native setting writes must be serialized');
  requests[0].reject(new Error('Old save failed'));
  await first;
  await flush();
  assert.equal(c.nativeModelWriteError, false, 'A stale failure cannot poison the current selection');
  assert.equal(reports.length, 0, 'A stale failure cannot replace current status');
  assert.deepEqual(JSON.parse(requests[1].options.body), { model: '', thinkingLevel: 'low' });
  requests[1].resolve({ ok: true, json: async () => ({ ok: true, conversation: { thinkingLevel: 'low' } }) });
  await second;
  assert.equal(c.selectedNativeThinking, 'low');
  c.selectedNativeThinking = 'off';
  const failure = c.updateConversationMetadata();
  await flush();
  requests[2].resolve({ ok: false });
  await failure;
  assert.equal(c.nativeModelWriteError, true, 'Unconfirmed current settings must fence new native turns');
  assert.match(reports.at(-1), /could not be saved/);
  assert.match(shipped('doOpenclawTurn'), /Promise\.resolve\(historyWriteChain\)\.then[^]*?nativeTurn && nativeModelWriteError[^]*?\/api\/frost\/tasks/);
  console.log('ok native thinking writes: serialization, stale-failure fencing, confirmed saves and visible send-blocking failure');
}

async function forgeArtifactRecovery() {
  const messages = [], submissions = [];
  const conversationId = crypto.randomUUID();
  const element = () => ({
    dataset: {}, children: [], listeners: {}, classList: { add() {} },
    appendChild(child) { this.children.push(child); },
    addEventListener(name, listener) { this.listeners[name] = listener; },
  });
  const c = {
    currentConversationId: conversationId, browserConversationGeneration: 4, chatInFlight: false,
    document: { createElement: element }, console: { error() {} },
    appendMessage(role, text) { const message = element(); messages.push({ role, text, message }); return message; },
    doOpenclawTurn(...args) { submissions.push(args); },
  };
  vm.runInNewContext(shipped('appendForgeDraftActions') + '\n' + shipped('renderForgeArtifacts'), c);
  const draft = { id: 'draft', agent_id: 'forge', operation: 'implementation.plan', status: 'completed',
    pending_approval_id: 'approval', result_summary: 'Recorded draft',
    repository_context: { forge: { action: 'draft', conversationId, repository: 'owner/repo' },
      execution: { operation: 'implementation.plan' } } };
  const result = { id: 'delivery', agent_id: 'forge', operation: 'github.write', status: 'completed',
    result_summary: 'Created issue #1; assignment unknown.',
    repository_context: { forge: { action: 'deliver', conversationId, repository: 'owner/repo' },
      execution: { operation: 'github.write' } } };
  const foreign = { ...draft, repository_context: { ...draft.repository_context,
    forge: { action: 'draft', conversationId: crypto.randomUUID() } } };
  c.renderForgeArtifacts({ tasks: [foreign, result, draft], limited: false }, conversationId, 4);
  assert.equal(messages.length, 2);
  assert.equal(messages[0].message.children.length, 2, 'Pending drafts recover confirmation controls');
  assert.match(messages[1].text, /FORGE task artifact[\s\S]*assignment unknown/);
  assert.equal(submissions.length, 0, 'Reload renders artifacts without native submission');
  const confirm = messages[0].message.children[0];
  c.currentConversationId = crypto.randomUUID();
  confirm.listeners.click();
  assert.equal(submissions.length, 0, 'A stale conversation card cannot confirm');
  c.currentConversationId = conversationId;
  confirm.listeners.click();
  confirm.listeners.click();
  assert.equal(submissions.length, 1, 'Only an explicit confirmation submits, once');
  c.renderForgeArtifacts({ tasks: [draft], limited: false }, conversationId, 3);
  assert.equal(messages.length, 2, 'Stale render generations cannot restore cards');
  c.renderForgeArtifacts({ tasks: [{ ...draft, pending_approval_id: null }], limited: false }, conversationId, 4);
  assert.equal(messages[2].message.children.length, 0, 'Decided drafts have no confirmation controls');
  const reads = [];
  const nativeConversations = {
    async get(ownerId, id) {
      reads.push(['native', ownerId, id]);
      if (ownerId !== 'alice') throw Object.assign(new Error('Denied'), { status: 404 });
      return { id, messages: [{ id: 'native', content: 'Native transcript' }] };
    },
  };
  const router = createChatHistoryRouter({ nativeConversations,
    async readForgeArtifacts(ownerId, id) { reads.push(['artifacts', ownerId, id]); return { tasks: [draft, result] }; },
  });
  const route = router.stack.find(layer => layer.route && layer.route.path === '/native-conversations/:id'
    && layer.route.methods.get).route.stack[0].handle;
  const responses = [];
  const response = { set() {}, status(code) { this.code = code; return this; }, json(value) { responses.push(value); return this; } };
  await route({ params: { id: conversationId }, query: {}, session: { username: 'alice' } }, response);
  assert.deepEqual(reads.map(read => read[0]), ['native', 'artifacts']);
  assert.equal(responses[0].conversation.messages.length, 1, 'Artifacts never become native transcript entries');
  assert.equal(responses[0].forgeArtifacts.tasks.length, 2);
  reads.length = 0;
  await route({ params: { id: conversationId }, query: {}, session: { username: 'bob' } }, response);
  assert.deepEqual(reads.map(read => read[0]), ['native'], 'Denied native ownership never reads task artifacts');
  console.log('ok Forge artifact recovery: separate native transcript, ownership, pending/result reload and no replay');
}

async function main() { await startupConfiguration(); await backend(); await selectedAgentTransport(); await browserState(); await deletion(); await deletionUi(); await thinkingWrites(); await forgeArtifactRecovery(); }
if (require.main === module) main().catch(error => { console.error(error); process.exitCode = 1; });
module.exports = { main };
