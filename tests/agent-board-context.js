'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const {
  buildAgentBoardContext,
  detectAgentBoardRequest,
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
  assert.strictEqual(detectAgentBoardRequest('Open Google.com in a browser.'), null);
  assert.strictEqual(detectAgentBoardRequest('What does nexus mean?'), null);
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

check('specific requests include current work and private boards without unrelated agents', () => {
  const intent = detectAgentBoardRequest('What is the latest Nexus agent status?');
  const selected = selectBoards(boards, intent);
  assert.deepStrictEqual(selected.map((board) => board.id), [2, 1]);
  const context = buildAgentBoardContext(boards, intent);
  assert.strictEqual(context.sources.length, 2);
  assert.match(context.message.content, /NEXUS Commitments/);
  assert.match(context.message.content, /trust_domain=private/);
  assert.match(context.message.content, /trust_domain=work/);
  assert.doesNotMatch(context.message.content, /KEEPER Memory/);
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

check('server injects board context before RAG and shares it with both OpenClaw modes', () => {
  const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  assert.match(server, /const boardMessages = await withAgentBoardContext\(clean, res\);\s*const modelMessages = await withSiteRag\(boardMessages, req, res\);/);
  assert.match(server, /runOpenclawTalkTurn\(\{[\s\S]*?messages: modelMessages,/);
  assert.match(server, /runOpenclawAgentTurn\(\{[\s\S]*?messages: modelMessages,/);
});

console.log(`\n${checks} agent board context checks passed.\n`);
