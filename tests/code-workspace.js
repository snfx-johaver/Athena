'use strict';

const assert = require('node:assert/strict');
const { createCodeWorkspace } = require('../lib/codeWorkspace');
const { createExperienceStore } = require('../public/js/frost/codeWorkspace');

const conversationId = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const sessionKey = 'agent:forge:fixture-owned';
const root = '/native/worktrees/owned';
const metadata = {
  id: conversationId,
  mode: 'agent',
  provider: 'openclaw',
  native_agent_id: 'forge',
  native_session_key: sessionKey,
  native_session_id: 'session-1',
};
const patch = 'diff --git a/index.html b/index.html\n+<h1>Updated</h1>';
const calls = [];
const gateway = {
  methods: ['sessions.describe', 'sessions.diff'],
  async request(method, params) {
    calls.push({ method, params });
    if (method === 'sessions.describe') return { session: {
      key: sessionKey,
      agentId: 'forge',
      sessionId: 'session-1',
      workspaceDir: root,
      worktree: { id: 'worktree-1', path: root, branch: 'quick-fixture' },
      lifecycleRevision: 'r1',
    } };
    return {
      sessionKey,
      root,
      files: [
        { path: 'index.html', status: 'modified', additions: 1, deletions: 0, patch },
        { path: '.env', status: 'modified', additions: 1, deletions: 0, patch: 'private value' },
      ],
      additions: 2,
      deletions: 0,
    };
  },
  stop() {},
};

async function main() {
  const storage = new Map([['frost:experiences:v1:owner', JSON.stringify({
    sessions: { code: conversationId }, models: { chat: 'chat-model', code: 'legacy-code-model' },
  })]]);
  const storageAdapter = {
    getItem: key => storage.get(key) || null,
    setItem: (key, value) => storage.set(key, value),
  };
  const previousInfo = console.info;
  const migrationLogs = [];
  console.info = message => migrationLogs.push(message);
  const experienceStore = createExperienceStore(storageAdapter, 'owner');
  console.info = previousInfo;
  assert.equal(experienceStore.session('code'), conversationId);
  assert.equal(experienceStore.model('code'), '');
  assert(!JSON.parse(storage.get('frost:experiences:v1:owner')).models.code);
  assert.deepEqual(migrationLogs, ['[FORGE] Removed legacy Code model preference']);

  const workspace = createCodeWorkspace({
    connect: async ({ writing }) => {
      assert.equal(writing, false);
      return gateway;
    },
    readConversation: async owner => owner === 'owner' ? metadata : null,
  });
  const changes = await workspace.execute('owner', 'changes', { conversationId });
  assert.equal(changes.supported, true);
  assert.equal(changes.scope, 'uncommitted');
  assert.equal(changes.content, patch);
  assert.deepEqual(changes.files.map(file => file.path), ['index.html']);
  assert(!JSON.stringify(changes).includes('private value'));
  assert(calls.every(call => ['sessions.describe', 'sessions.diff'].includes(call.method)));
  const nonForgeWorkspace = createCodeWorkspace({
    connect: async () => { throw new Error('Non-FORGE session must not connect'); },
    readConversation: async () => ({ ...metadata, native_agent_id: 'main',
      native_session_key: 'agent:main:fixture-owned' }),
  });
  await assert.rejects(nonForgeWorkspace.execute('owner', 'changes', { conversationId }),
    error => error.code === 'code_forge_required');
  for (const operation of ['list', 'read', 'save', 'preview', 'output']) {
    await assert.rejects(workspace.execute('owner', operation, { conversationId }), /Only the Quick uncommitted diff/);
  }
  console.log('Quick changes bridge passed');
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
