'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const { EventEmitter } = require('node:events');
const { pathToFileURL } = require('node:url');
const path = require('node:path');
const { PGlite } = require('@electric-sql/pglite');
const { buildAction, BOARD_SLUG } = require('../lib/sentinelLinkedinDraft');
const { currentActionSource } = require('../lib/frostActionSource');
const { createFrostActionStore } = require('../lib/frostActionStore');
const { createDraftBridgeHandler } = require('../lib/openclawDraftBridge');
const { validateDraftReceipt, validateSource, publicPreviewAction } = require('../lib/envoyDraftContract');
const { normaliseActionItems, prepareActionRequest } = require('../lib/frostActions');

async function main() {
  const board = {
    slug: BOARD_SLUG, checksum: 'a'.repeat(64), agent_key: 'envoy', visibility: 'private',
    source_path: 'system:sentinel-linkedin-route',
    metadata: { producer: 'snfx', action_runtime: 'openclaw',
      trust_domain: 'private', prompt_route: 'sentinel-linkedin-draft' },
  };
  const brief = 'Create a public data draft with marker: draft-marker-123';
  const prepared = buildAction({ board, owner: 'fixture-owner', brief, markers: ['draft-marker-123'] });
  assert.ifError(prepared.error);
  assert.equal(prepared.action.agentKey, 'atlas');

  function claimed(action, sourceBoard) {
    return {
      id: '12345678-1234-4234-9234-123456789abc', board_slug: sourceBoard.slug,
      board_checksum: sourceBoard.checksum, agent_key: action.agentKey, runtime: action.runtime,
      item_id: action.itemId, item_label: action.itemLabel, action_payload: action.actionPayload,
      action_type: action.actionType, authorization_mode: action.authorizationMode,
      capability: action.capability, requested_by: action.requestedBy, idempotency_key: action.idempotencyKey,
      claimed_by: 'fixture-worker', status: 'running', requested_at: new Date().toISOString(),
      expires_at: new Date(Date.now() + 600000).toISOString(),
      lease_expires_at: new Date(Date.now() + 300000).toISOString(),
      source_board_slug: sourceBoard.slug, source_board_checksum: sourceBoard.checksum,
      source_agent_key: sourceBoard.agent_key, source_visibility: sourceBoard.visibility,
      source_path: sourceBoard.source_path, source_metadata: sourceBoard.metadata,
    };
  }
  const action = claimed(prepared.action, board);
  const context = { runtime: 'openclaw', workerId: action.claimed_by };
  const source = currentActionSource(action, context);
  assert.ok(source);
  assert.equal(source.board.agent_key, 'envoy');
  assert.equal(source.action.agent_key, 'atlas');
  for (const patch of [
    { agent_key: 'envoy' }, { source_agent_key: 'atlas' }, { source_path: 'different' },
    { source_board_checksum: 'b'.repeat(64) }, { claimed_by: 'other-worker' },
    { lease_expires_at: new Date(Date.now() - 1000).toISOString() },
    { action_payload: { ...action.action_payload, payload: { ...action.action_payload.payload, brief: 'changed' } } },
  ]) {
    assert.equal(currentActionSource({ ...action, ...patch }, context), null);
  }
  assert.throws(() => validateSource({ ...action, agent_key: 'envoy' }, source), /source/);
  let bridgeCalls = 0;
  const bridge = row => createDraftBridgeHandler({
    env: { FROST_ENVOY_DRAFT_TRANSPORT_READY: 'true' },
    store: { getClaimedSource: async () => row },
    workerIdFor: value => value,
    logger: { error() {} },
    prepare: async () => { bridgeCalls++; return { status: 'prepared' }; },
  });
  async function bridgeResponse(row) {
    const res = new EventEmitter();
    Object.assign(res, {
      statusCode: 200, writableEnded: false, destroyed: false,
      setHeader() {}, flushHeaders() {}, write() {},
      status(code) { this.statusCode = code; return this; },
      json(body) { this.body = body; this.writableEnded = true; return this; },
      end(body) { this.body = JSON.parse(body); this.writableEnded = true; },
    });
    await bridge(row)({ frostActionRuntime: 'openclaw', params: { id: action.id },
      body: { worker_id: action.claimed_by } }, res);
    return res;
  }
  assert.equal((await bridgeResponse(action)).body.result.status, 'prepared');
  assert.equal((await bridgeResponse({ ...action, agent_key: 'envoy' })).statusCode, 409);
  assert.equal(bridgeCalls, 1, 'a retired executor must not reach the draft bridge');

  const { createEnvoyDraftAdapter } = await import(pathToFileURL(path.join(__dirname, '..',
    'integrations', 'openclaw', 'snfx-board-publisher', 'envoy-draft.mjs')).href);
  const config = {
    models: { providers: { llama: { api: 'openai-completions', baseUrl: 'http://127.0.0.1:8080',
      models: [{ id: 'local-fixture' }] } } },
    agents: { entries: { atlas: { model: 'llama/local-fixture' } } },
    plugins: { entries: { 'snfx-board-publisher': { llm: {
      allowAgentIdOverride: true, allowedCompletionModels: ['llama/local-fixture'],
    } } } },
  };
  let activeAction = action;
  const runtime = {
    config: { current: () => config },
    webSearch: { search: async () => ({ provider: 'fixture',
      result: { results: [{ url: 'https://example.org/report' }] } }) },
    llm: { complete: async request => {
      assert.equal(request.agentId, 'atlas');
      return {
        agentId: 'atlas', provider: 'llama', model: 'local-fixture',
        execution: { mode: 'isolated-agent-runtime', owner: { kind: 'harness', id: 'openclaw' } },
        text: JSON.stringify({ action_id: activeAction.id, board_checksum: activeAction.board_checksum,
          fingerprint: activeAction.action_payload.fingerprint, title: 'Public data',
          final_preview: 'Public data draft-marker-123', sources: ['https://example.org/report'] }),
      };
    } },
  };
  const adapter = createEnvoyDraftAdapter({ runtime, voicePath: '/fixture/VOICE.md',
    read: async filename => filename.endsWith('SKILL.md') ? 'name: envoy-linkedin' : 'Fixture voice' });
  const result = await adapter({ action, source, assertCurrent: async () => {} });
  assert.equal(result.draft_binding.agent_id, 'atlas');
  const receipt = { ...result, producer: action.claimed_by };
  assert.doesNotThrow(() => validateDraftReceipt(action, receipt, result.final_preview));
  assert.throws(() => validateDraftReceipt(action, {
    ...receipt, draft_binding: { ...receipt.draft_binding, agent_id: 'envoy' },
  }, result.final_preview), /receipt/i);
  assert.throws(() => validateDraftReceipt(action, {
    ...receipt, draft_binding: { ...receipt.draft_binding, board_checksum: 'b'.repeat(64) },
  }, result.final_preview), /receipt/i);

  const preview = JSON.stringify({ agent: 'envoy', status: 'preview', title: 'Public data',
    body: 'Public data foundations.', sources: ['https://example.org/report'],
    approval_required: true, scheduled_at: null, published: false });
  const item = normaliseActionItems([publicPreviewAction(preview)]).items[0];
  const previewBoard = { ...board, slug: 'openclaw-envoy-activity', source_path: 'openclaw:envoy',
    metadata: { producer: 'openclaw', action_runtime: 'openclaw', trust_domain: 'private', action_items: [item] } };
  const previewAction = prepareActionRequest({ board: previewBoard, item, actionType: 'send',
    owner: 'fixture-owner', idempotencyKey: 'fixture-preview-action' });
  assert.ifError(previewAction.error);
  assert.equal(previewAction.action.agentKey, 'atlas');
  const previewRow = claimed(previewAction.action, previewBoard);
  assert.ok(currentActionSource(previewRow, context));
  assert.equal(currentActionSource({ ...previewRow, agent_key: 'envoy' }, context), null);
  assert.equal(currentActionSource({ ...previewRow, source_path: 'scout:work' }, context), null);

  const root = path.join(__dirname, '..');
  const migration = fs.readFileSync(path.join(root, 'migrate', 'schema.sql'), 'utf8');
  const table = name => {
    const match = migration.match(new RegExp(`CREATE TABLE IF NOT EXISTS ${name} \\([^]*?\\n\\);`));
    assert.ok(match);
    return match[0].replaceAll('uuid_generate_v4()', 'gen_random_uuid()');
  };
  const socialSource = fs.readFileSync(path.join(root, 'social', 'db.js'), 'utf8');
  const posts = socialSource.match(/CREATE TABLE IF NOT EXISTS social_posts \([^]*?\n    \)/);
  assert.ok(posts);
  const db = new PGlite();
  try {
    await db.exec(`
      CREATE TABLE frost_boards (slug TEXT PRIMARY KEY, checksum TEXT, agent_key TEXT,
        visibility TEXT, source_path TEXT, metadata JSONB, body_md TEXT DEFAULT '');
      ${table('social_users')}
      ${table('frost_board_actions')}
      ${posts[0].replaceAll('uuid_generate_v4()', 'gen_random_uuid()')};
      ALTER TABLE frost_board_actions DROP CONSTRAINT frost_board_actions_status_check;
      ALTER TABLE frost_board_actions ADD CHECK (status IN
        ('queued','running','completed','failed','blocked','needs_approval','cancelled'));
    `);
    const pool = {
      query: (...args) => db.query(...args),
      connect: async () => ({ query: (...args) => db.query(...args), release() {} }),
    };
    const store = createFrostActionStore(() => pool);
    await db.query('INSERT INTO frost_boards (slug,checksum,agent_key,visibility,source_path,metadata) VALUES ($1,$2,$3,$4,$5,$6)',
      [board.slug, board.checksum, board.agent_key, board.visibility, board.source_path, JSON.stringify(board.metadata)]);
    const queued = await store.create(prepared.action);
    const running = await store.claim('openclaw', action.claimed_by, 300);
    assert.equal(running.id, queued.id);
    assert.equal(running.agent_key, 'atlas');
    const claimedRow = await store.getClaimedSource(running.id, 'openclaw', action.claimed_by);
    const persistedSource = currentActionSource(claimedRow, context);
    assert.ok(persistedSource);
    activeAction = running;
    const persistedResult = await adapter({ action: running, source: persistedSource, assertCurrent: async () => {} });
    const ack = { id: running.id, runtime: 'openclaw', workerId: action.claimed_by, status: 'completed',
      receipt: { ...persistedResult, producer: action.claimed_by },
      schedulerDraft: { content: persistedResult.final_preview, title: persistedResult.title } };
    await assert.rejects(store.acknowledge({ ...ack, receipt: { ...ack.receipt,
      draft_binding: { ...ack.receipt.draft_binding, agent_id: 'envoy' } } }), /source-bound/);
    assert.equal((await db.query('SELECT * FROM social_posts')).rows.length, 0);
    const saved = await store.acknowledge(ack);
    assert.equal(saved.status, 'completed');
    assert.equal(saved.receipt.scheduler_draft.readback_verified, true);
    const postsSaved = (await db.query('SELECT * FROM social_posts')).rows;
    assert.equal(postsSaved.length, 1);
    assert.equal(postsSaved[0].status, 'draft');
    assert.equal(postsSaved[0].scheduled_at, null);
    assert.deepEqual((await store.listPrivateDraftEvidence('fixture-owner')).map(row => row.id), [postsSaved[0].id]);
    await db.query("UPDATE frost_boards SET agent_key='atlas' WHERE slug=$1", [board.slug]);
    assert.deepEqual(await store.listPrivateDraftEvidence('fixture-owner'), []);
  } finally {
    await db.close();
  }
  console.log('ATLAS draft executor: source, lease, payload and receipt identity controls passed.');
}

main().catch(error => { console.error(error); process.exitCode = 1; });
