'use strict';

const assert = require('assert');
const path = require('path');
const { pathToFileURL } = require('url');

async function main() {
  const moduleUrl = pathToFileURL(path.join(
    __dirname,
    '..',
    'integrations',
    'openclaw',
    'snfx-board-publisher',
    'payload.mjs'
  ));
  const { boardPayload, resolveAgentId } = await import(moduleUrl.href);

  assert.strictEqual(resolveAgentId({ agentId: 'forge-life' }), 'forge-life');
  assert.strictEqual(
    resolveAgentId({ sessionKey: 'agent:keeper-life:telegram:123' }),
    'keeper-life'
  );

  const board = boardPayload({
    agentId: 'nexus-life',
    event: {
      success: true,
      runId: 'run-1',
      prompt: 'Plan my day',
      messages: [{ role: 'assistant', content: [{ type: 'text', text: 'Done.' }] }],
    },
    context: { sessionKey: 'agent:nexus-life:main' },
  });
  assert.strictEqual(board.agent_key, 'nexus-life');
  assert.strictEqual(board.slug, 'openclaw-nexus-life-activity');
  assert.strictEqual(board.metadata.producer, 'openclaw');
  assert.strictEqual(board.synopsis.status, 'completed');
  assert.match(board.body_md, /Plan my day/);
  assert.match(board.body_md, /Done\./);

  const failed = boardPayload({
    agentId: 'sentinel-life',
    event: { success: false },
    context: {},
  });
  assert.strictEqual(failed.synopsis.status, 'failed');
  assert.match(failed.summary, /failed/);

  console.log('OpenClaw board publisher: 10 checks passed');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
