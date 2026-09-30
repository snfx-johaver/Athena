'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const os = require('os');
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
  const actionModuleUrl = pathToFileURL(path.join(
    __dirname,
    '..',
    'integrations',
    'openclaw',
    'snfx-board-publisher',
    'action-consumer.mjs'
  ));
  const { createActionConsumer, testing: actionTesting } = await import(actionModuleUrl.href);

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
  assert.strictEqual(board.metadata.action_runtime, 'openclaw');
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
    .replace('"./payload.mjs"', JSON.stringify(moduleUrl.href))
    .replace('"./action-consumer.mjs"', JSON.stringify(actionModuleUrl.href))));
  let handler;
  let service;
  const logs = [];
  loaded.default.register({
    pluginConfig: { endpoint: 'https://example.test/api/frost/boards' },
    on: (event, callback) => { assert.strictEqual(event, 'agent_end'); handler = callback; },
    registerService: (value) => { service = value; },
    runtime: { subagent: { complete: async () => ({ text: '{}' }) } },
    logger: { info: (text) => logs.push(text), error: (text) => logs.push(text) },
  });
  assert.strictEqual(service.id, 'snfx-board-action-consumer');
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

  assert.strictEqual(actionTesting.safeWorkerId('openclaw:nas:snfx-board-publisher'),
    'openclaw:nas:snfx-board-publisher');
  assert.strictEqual(actionTesting.safeAction({ id: 'bad' }), null);
  assert.deepStrictEqual(actionTesting.parseAgentResult(
    '{"status":"completed","summary":"Sent exactly once.","evidence":{"messageId":"1"}}'
  ), {
    status: 'completed',
    summary: 'Sent exactly once.',
    evidence: { messageId: '1' },
  });
  assert.strictEqual(actionTesting.parseAgentResult('not json').status, 'failed');

  const spoolPath = path.join(os.tmpdir(), `snfx-openclaw-actions-${process.pid}.jsonl`);
  const claimed = {
    id: '12345678-1234-4234-9234-123456789abc',
    board_slug: 'openclaw-keeper-life-activity',
    board_checksum: 'a'.repeat(64),
    item_id: 'follow-up-1',
    item_label: 'Send the agreed reminder',
    agent_key: 'keeper-life',
    action_type: 'do_now',
    capability: 'message.send',
    action_payload: {
      fingerprint: 'b'.repeat(64),
      preview: 'Send the agreed reminder to Joris.',
      target: { type: 'message', recipient: 'Joris' },
      payload: { text: 'Reminder' },
      feedback: {},
      user_comment: 'Keep it short.',
    },
    authorization_mode: 'execute',
  };
  let executeCalls = 0;
  let claimCalls = 0;
  let ackCalls = 0;
  global.fetch = async (url, init) => {
    const body = JSON.parse(init.body);
    if (String(url).endsWith('/claim')) {
      claimCalls++;
      assert.strictEqual(body.worker_id, 'openclaw:test:snfx-board-publisher');
      return { status: 200, ok: true, text: async () => JSON.stringify({ action: claimed }) };
    }
    ackCalls++;
    assert.strictEqual(body.receipt.producer, 'openclaw:test:snfx-board-publisher');
    if (ackCalls === 1) return { status: 503, ok: false, text: async () => '{"error":"retry"}' };
    return {
      status: 200,
      ok: true,
      text: async () => JSON.stringify({ action: { ...claimed, status: 'completed' } }),
    };
  };
  const consumerLogs = [];
  const consumer = createActionConsumer({
    endpoint: 'https://example.test/api/frost/actions',
    token: 'x'.repeat(32),
    workerId: 'openclaw:test:snfx-board-publisher',
    pollMs: 300000,
    spoolPath,
    agentIds: ['keeper-life'],
    execute: async ({ agentId, message }) => {
      executeCalls++;
      assert.strictEqual(agentId, 'keeper-life');
      assert.match(message, /without another approval|Authorization mode: execute/);
      return { text: '{"status":"completed","summary":"Sent once.","evidence":{"messageId":"m1"}}' };
    },
    logger: { error: text => consumerLogs.push(text) },
  });
  try {
    await consumer.start();
    assert.strictEqual(executeCalls, 1);
    assert.ok(consumerLogs.some(text => /acknowledgement returned HTTP 503/.test(text)));
    await consumer.tick();
    assert.strictEqual(executeCalls, 1, 'reclaimed action executed twice instead of replaying its spool');
    assert.strictEqual(claimCalls, 2);
    assert.strictEqual(ackCalls, 2);
    assert.match(fs.readFileSync(spoolPath, 'utf8'), /"messageId":"m1"/);
  } finally {
    consumer.stop();
    global.fetch = originalFetch;
    fs.rmSync(spoolPath, { force: true });
  }

  console.log('OpenClaw board publisher: 33 checks passed');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
