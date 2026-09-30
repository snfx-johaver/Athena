'use strict';

const assert = require('assert');
const fs = require('fs');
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
  assert.strictEqual(board.synopsis.status, 'blue');
  assert.match(board.body_md, /Plan my day/);
  assert.match(board.body_md, /Done\./);

  const failed = boardPayload({
    agentId: 'sentinel-life',
    event: { success: false },
    context: {},
  });
  assert.strictEqual(failed.synopsis.status, 'red');
  assert.match(failed.summary, /failed/);

  for (const content of ['NO_REPLY', '  HEARTBEAT_OK\n', '', [{ type: 'text', text: 'NO_REPLY' }]]) {
    assert.strictEqual(boardPayload({
      agentId: 'keeper-life',
      event: { success: true, messages: [{ role: 'assistant', content }] },
      context: {},
    }), null, 'Silent successful runs must preserve the last substantive board');
  }
  const failedSilent = boardPayload({
    agentId: 'keeper-life',
    event: { success: false, messages: [{ role: 'assistant', content: 'NO_REPLY' }] },
    context: {},
  });
  assert.strictEqual(failedSilent.synopsis.status, 'red');
  assert.doesNotMatch(failedSilent.body_md, /NO_REPLY/);
  assert.match(boardPayload({
    agentId: 'forge-life',
    event: { success: true, messages: [{ role: 'assistant', content: 'NO_REPLY is a protocol marker.' }] },
    context: {},
  }).body_md, /NO_REPLY is a protocol marker/);

  const pluginPath = path.join(__dirname, '..', 'integrations', 'openclaw', 'snfx-board-publisher', 'index.mjs');
  const source = fs.readFileSync(pluginPath, 'utf8');
  const dependency = 'import { definePluginEntry } from "openclaw/plugin-sdk/plugin-entry";';
  assert.ok(source.includes(dependency), 'Plugin SDK test shim must replace a real import');
  const loaded = await import('data:text/javascript,' + encodeURIComponent(source
    .replace(dependency, 'const definePluginEntry = (entry) => entry;')
    .replace('"./payload.mjs"', JSON.stringify(moduleUrl.href))));
  let handler;
  const logs = [];
  loaded.default.register({
    pluginConfig: { endpoint: 'https://example.test/api/frost/boards' },
    on: (event, callback) => { assert.strictEqual(event, 'agent_end'); handler = callback; },
    logger: { info: (text) => logs.push(text), error: (text) => logs.push(text) },
  });
  const originalFetch = global.fetch;
  let calls = 0;
  global.fetch = async () => { calls++; throw new Error('must not publish control text'); };
  try {
    await handler({ success: true, messages: [{ role: 'assistant', content: 'NO_REPLY' }] }, { agentId: 'keeper-life' });
    assert.strictEqual(calls, 0);
    assert.ok(logs.some((text) => text.includes('skipped keeper-life; no user-facing result')));
  } finally {
    global.fetch = originalFetch;
  }

  console.log('OpenClaw board publisher: 21 checks passed');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
