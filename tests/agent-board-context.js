'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const {
  buildAgentBoardContext,
  buildAgentTaskContext,
  detectAgentBoardRequest,
  executiveBoardText,
  selectBoards,
} = require('../lib/agentBoardContext');

let checks = 0;
function check(label, fn) {
  fn();
  checks += 1;
  console.log(`  ok  ${label}`);
}

console.log('\nagent board chat context');

check('explicit agent status requests select the canonical agent', () => {
  assert.deepStrictEqual(
    detectAgentBoardRequest('Tell me the latest status about my Nexus agent.'),
    { agentKeys: ['nexus'], allAgents: false }
  );
  assert.deepStrictEqual(
    detectAgentBoardRequest('Give me an overview of all my agents.'),
    { agentKeys: [], allAgents: true }
  );
  assert.deepStrictEqual(
    detectAgentBoardRequest('Give me status update on agents.'),
    { agentKeys: [], allAgents: true }
  );
  assert.deepStrictEqual(
    detectAgentBoardRequest('Okay tell me about my heart agent.'),
    { agentKeys: ['hearth'], allAgents: false }
  );
  assert.strictEqual(detectAgentBoardRequest('Open Google.com in a browser.'), null);
  assert.strictEqual(detectAgentBoardRequest('What does nexus mean?'), null);
  // v5.122.0: the executable roster is Frost's six personas.
  for (const retired of ['echo', 'sentinel', 'curator', 'aureus', 'pulse', 'envoy']) {
    assert.strictEqual(detectAgentBoardRequest(`Open the ${retired} board and summarize its current briefing.`), null, retired);
  }
  for (const agent of ['nexus', 'atlas', 'forge', 'keeper', 'grid', 'hearth']) {
    for (const surface of ['widget', 'board', 'briefing']) {
      const intent = detectAgentBoardRequest(`Open the ${agent} ${surface} and summarize its current briefing.`);
      assert.deepStrictEqual(intent, { agentKeys: [agent], allAgents: false });
      const context = buildAgentBoardContext([{
        id: `test-${agent}`,
        agent_key: agent,
        title: `${agent} briefing`,
        body_md: 'The current priority is reviewing the plan.',
      }], intent);
      assert.strictEqual(context.sources.length, 1);
      assert.match(context.message.content, /The current priority is reviewing the plan/);
    }
  }
});

const boards = [
  {
    id: 1,
    slug: 'scout-nexus-daily-brief',
    agent_key: 'nexus',
    title: 'NEXUS Daily Brief',
    summary: 'Current professional priorities.',
    body_md: 'Priority one is preparing the quarterly review.',
    updated_at: '2026-10-01T10:00:00.000Z',
    metadata: { action_runtime: 'scout', trust_domain: 'work' },
  },
  {
    id: 2,
    slug: 'openclaw-nexus-commitments',
    agent_key: 'nexus',
    title: 'NEXUS Commitments',
    summary: 'Current private commitments.',
    body_md: 'Follow up on the household insurance renewal.',
    updated_at: '2026-10-01T11:00:00.000Z',
    metadata: { action_runtime: 'openclaw', trust_domain: 'private' },
  },
  {
    id: 3,
    slug: 'openclaw-keeper-memory',
    agent_key: 'keeper',
    title: 'KEEPER Memory',
    body_md: 'Unrelated governed memory.',
    updated_at: '2026-10-01T12:00:00.000Z',
  },
];

check('specific requests include private boards without retained work or unrelated agents', () => {
  const intent = detectAgentBoardRequest('What is the latest Nexus agent status?');
  const selected = selectBoards(boards, intent);
  assert.deepStrictEqual(selected.map((board) => board.id), [2]);
  const context = buildAgentBoardContext(boards, intent);
  assert.strictEqual(context.sources.length, 1);
  assert.match(context.message.content, /NEXUS Commitments/);
  assert.match(context.message.content, /trust_domain=private/);
  assert.doesNotMatch(context.message.content, /trust_domain=work|quarterly review/);
  assert.doesNotMatch(context.message.content, /KEEPER Memory/);
  assert.strictEqual(buildAgentBoardContext([{
    ...boards[1], agent_key: 'hub', body_md: 'Retained people context',
  }], { allAgents: true, agentKeys: [] }).message, null);
});

check('all-agent overviews stay bounded to the newest board per agent', () => {
  const context = buildAgentBoardContext(
    boards,
    detectAgentBoardRequest('Give me the latest overview of all my agents.')
  );
  assert.deepStrictEqual(context.sources.map((source) => source.title), [
    'KEEPER Memory',
    'NEXUS Commitments',
  ]);
});

check('structured executive context replaces operational Markdown narration', () => {
  const text = executiveBoardText({
    executive: {
      schema_version: 1,
      headline: '1 approval needs owner input',
      as_of: '2026-10-09T12:00:00.000Z',
      items: [{
        id: 'approval-1',
        type: 'approval',
        title: 'Approve the renewal',
        status: 'open',
        owner: 'Joris',
        due_date: '2026-10-11',
        priority: 'high',
      }],
      kpis: [],
      source_sections: [{ id: 'read', label: 'Read source', source: 'Existing configured source',
        state: 'error', detail: 'The source read failed; do not infer an all-clear.', observed_at: '' }],
    },
  }, 1200);
  assert.match(text, /Approve the renewal/);
  assert.doesNotMatch(text, /Bottom line|Today summary|acting agent/i);
  assert.match(text, /source_sections/);
  assert.match(text, /do not infer an all-clear/);

  const context = buildAgentBoardContext([{
    id: 4,
    slug: 'nexus-structured',
    agent_key: 'nexus',
    title: 'Structured board',
    body_md: '## Bottom line\nActing agent: NEXUS. Audit loop details.',
    updated_at: '2026-10-09T12:00:00.000Z',
    metadata: {
      executive: JSON.parse(text),
      action_runtime: 'openclaw',
      trust_domain: 'private',
    },
  }], detectAgentBoardRequest('What is the Nexus board status?'));
  assert.match(context.message.content, /executive:/);
  assert.match(context.message.content, /Approve the renewal/);
  assert.doesNotMatch(context.message.content, /Audit loop details/);
});

check('agent context stays compact enough for the direct local model', () => {
  const manyBoards = Array.from({ length: 20 }, (_, index) => ({
    id: index + 1,
    slug: `board-${index + 1}`,
    agent_key: index % 2 ? 'nexus' : 'keeper',
    title: `Board ${index + 1}`,
    summary: 'S'.repeat(800),
    body_md: 'B'.repeat(3000),
    updated_at: new Date(Date.UTC(2026, 9, 1, 0, index)).toISOString(),
  }));
  const boardContext = buildAgentBoardContext(
    manyBoards,
    detectAgentBoardRequest('Give me a status update on all my agents.')
  );
  assert(boardContext.message.content.length < 7000);

  const manyTasks = Array.from({ length: 30 }, (_, index) => ({
    id: `task-${index + 1}`,
    title: `Task ${index + 1}`,
    agent_id: index % 2 ? 'nexus' : 'keeper',
    runtime_id: 'openclaw',
    status: index % 3 ? 'completed' : 'running',
    current_activity: 'A'.repeat(1000),
    result_summary: 'R'.repeat(1000),
  }));
  const taskContext = buildAgentTaskContext(
    manyTasks,
    detectAgentBoardRequest('Give me a status update on all my agents.')
  );
  assert(taskContext.message.content.length < 6000);
});

check('agent status includes the same owner-visible task groups as the dashboard', () => {
  const context = buildAgentTaskContext([
    {
      id: 'task-active',
      title: 'NEXUS: Prepare review',
      agent_id: 'nexus',
      runtime_id: 'copilot',
      status: 'running',
      progress: 40,
      current_activity: 'Collecting evidence',
      updated_at: '2026-10-05T20:00:00.000Z',
    },
    {
      id: 'task-complete',
      title: 'Main: Show the time',
      agent_id: 'main',
      runtime_id: 'openclaw',
      status: 'completed',
      result_summary: 'Displayed the clock widget.',
      artifact_count: 1,
      updated_at: '2026-10-05T19:00:00.000Z',
    },
    {
      id: 'task-approval',
      title: 'KEEPER: Publish protected update',
      agent_id: 'keeper',
      runtime_id: 'openclaw',
      status: 'waiting_for_approval',
      pending_approval_count: 1,
      pending_approval_summary: 'Approve publishing the update.',
      updated_at: '2026-10-05T21:00:00.000Z',
    },
  ], detectAgentBoardRequest('Give me a status update on my agents.'));

  assert.strictEqual(context.sources.length, 3);
  assert.match(context.message.content, /need_attention=1/);
  assert.match(context.message.content, /active=1/);
  assert.match(context.message.content, /recent=1/);
  assert.match(context.message.content, /current_activity=Collecting evidence/);
  assert.match(context.message.content, /result_summary=Displayed the clock widget/);
  assert.match(context.message.content, /pending_approvals=1/);
});

check('specific agent status excludes unrelated task details', () => {
  const context = buildAgentTaskContext([
    {
      id: 'nexus-task',
      title: 'NEXUS: Prepare review',
      agent_id: 'nexus',
      status: 'running',
    },
    {
      id: 'keeper-task',
      title: 'KEEPER: Govern memory',
      agent_id: 'keeper',
      status: 'completed',
    },
  ], detectAgentBoardRequest('What is the Nexus agent status?'));

  assert.deepStrictEqual(context.sources.map((source) => source.id), ['nexus-task']);
  assert.match(context.message.content, /NEXUS: Prepare review/);
  assert.doesNotMatch(context.message.content, /KEEPER: Govern memory/);
});

check('the native chat route no longer injects board or live task context itself', () => {
  const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  assert.match(server, /agentFabricRepository\.listTasks\(owner, \{ limit: 20 \}\)/);
  assert.match(
    server,
    /if \(agentBoardContext\.detectAgentBoardRequest\(query\)\) \{\s*setSiteRagHeaders\(res, 'agent_context'\);\s*return messages;\s*\}/
  );
  assert.match(server, /X-SNFX-Board-Source-Count/);
  assert.match(server, /X-SNFX-Agent-Task-Source-Count/);
  assert.doesNotMatch(server, /X-SNFX-Board-Sources/);
  assert.doesNotMatch(server, /X-SNFX-Agent-Task-Sources/);
  const route = server.slice(server.indexOf("app.post('/api/ai/chat'"),
    server.indexOf("app.post('/api/frost/voice/events'"));
  assert.ok(route.length > 200, 'actual native chat route extracted');
  function assertRouting(source) {
    assert.doesNotMatch(source, /withAgentBoardContext\(|withSiteRag\(|boardMessages|modelMessages/);
    assert.match(source, /let turnMessages = \[\s*\{ role: 'system', content: responseLanguageInstruction\(responseLanguage\) \},\s*\.\.\.messages\.slice\(-13\),\s*\];/);
    assert.match(source, /const modelInput = \{[\s\S]*?messages: turnMessages,/);
    assert.match(source, /runOpenclawConversation\(modelInput\)/);
  }
  assertRouting(route);
  for (const [before, after] of [
    ['messages: turnMessages,', 'messages: [],'],
    ['...messages.slice(-13),', '...[],'],
    ['runOpenclawConversation(modelInput)', 'runOpenclawConversation({})'],
    ['let turnMessages = [', 'let turnMessages = [withSiteRag(messages),'],
  ]) {
    const mutant = route.replace(before, after);
    assert.notStrictEqual(mutant, route);
    assert.throws(() => assertRouting(mutant), assert.AssertionError);
  }
});

check('OpenClaw receives task grounding inside its dispatched user turn', () => {
  const openclaw = fs.readFileSync(path.join(__dirname, '..', 'lib', 'openclawAgent.js'), 'utf8');
  assert.match(openclaw, /content\.startsWith\('The following CURRENT FROST AGENT TASKS'\)/);
});

console.log(`\n${checks} agent board context checks passed.\n`);
