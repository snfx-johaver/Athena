'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const vm = require('node:vm');
const { createHash } = require('node:crypto');
const { pathToFileURL } = require('node:url');
const { PGlite } = require('@electric-sql/pglite');
const { buildAction, BOARD_SLUG } = require('../lib/sentinelLinkedinDraft');
const { currentActionSource } = require('../lib/frostActionSource');
const { createFrostActionStore } = require('../lib/frostActionStore');
const {
  publicPreviewAction, ISOLATED_EMPTY_OUTPUT_DIAGNOSTIC_CODE,
  projectIsolatedEmptyOutputDiagnostics,
} = require('../lib/envoyDraftContract');
const frostActions = require('../lib/frostActions');
const { catalogActionItems } = require('../lib/frostBoardActionCatalog');
const root = path.join(__dirname, '..');
const board = {
  slug: BOARD_SLUG, checksum: 'a'.repeat(64), agent_key: 'envoy', visibility: 'private',
  source_path: 'system:sentinel-linkedin-route',
  metadata: { producer: 'snfx', action_runtime: 'openclaw',
    trust_domain: 'private', prompt_route: 'sentinel-linkedin-draft' },
};
const brief = 'ENVOY, create a LinkedIn draft about public data. Marker: draft-marker-123';

function claimed(prepared, id = '12345678-1234-4234-9234-123456789abc') {
  return {
    id, board_slug: board.slug, board_checksum: board.checksum, agent_key: prepared.agentKey,
    runtime: 'openclaw', item_id: prepared.itemId, item_label: prepared.itemLabel,
    action_payload: prepared.actionPayload, action_type: 'send',
    authorization_mode: 'prepare', capability: 'linkedin.scheduler.draft',
    requested_by: prepared.requestedBy, idempotency_key: prepared.idempotencyKey,
    claimed_by: 'snfx-board-publisher', status: 'running',
    requested_at: new Date().toISOString(), expires_at: new Date(Date.now() + 600000).toISOString(),
    lease_expires_at: new Date(Date.now() + 300000).toISOString(),
    source_board_slug: board.slug, source_board_checksum: board.checksum,
    source_agent_key: 'envoy', source_visibility: 'private',
    source_path: board.source_path, source_metadata: board.metadata,
  };
}

async function main() {
  const safeDiagnostics = {
    code: ISOLATED_EMPTY_OUTPUT_DIAGNOSTIC_CODE,
    stopReason: 'length',
    textBlockCount: 1,
    textUtf16Units: 0,
    thinkingBlockCount: 1,
    thinkingUtf16Units: 6,
    usage: { input: 17, output: 1600 },
  };
  const projectedDiagnostics = {
    stopReason: 'length', textBlockCount: 1, textUtf16Units: 0,
    thinkingBlockCount: 1, thinkingUtf16Units: 6,
    usage: { input: 17, output: 1600 },
  };
  assert.deepEqual(projectIsolatedEmptyOutputDiagnostics(safeDiagnostics), projectedDiagnostics);
  assert.equal(projectIsolatedEmptyOutputDiagnostics({
    ...safeDiagnostics, prompt: 'private prompt must be rejected',
  }), null, 'unknown fields cannot enter a persisted diagnostic');
  assert.equal(projectIsolatedEmptyOutputDiagnostics({
    ...safeDiagnostics, thinkingUtf16Units: Number.MAX_SAFE_INTEGER,
  }), null, 'unbounded diagnostic counts are rejected');
  assert.equal(projectIsolatedEmptyOutputDiagnostics({
    ...safeDiagnostics, usage: { input: 'unknown' },
  }), null, 'unknown token values are not projected as measurements');
  const dalSource = fs.readFileSync(path.join(root, 'migrate', 'dal.js'), 'utf8');
  const upsertSource = dalSource.match(/  async upsertBoard\([^\n]*\) \{[\s\S]*?\n  \},/);
  assert.ok(upsertSource, 'extract the actual board persistence method');
  const boardDb = new PGlite();
  try {
    const schema = fs.readFileSync(path.join(root, 'migrate', 'schema.sql'), 'utf8');
    const boardTable = schema.match(/CREATE TABLE IF NOT EXISTS frost_boards \([^]*?\n\);/);
    assert.ok(boardTable);
    await boardDb.exec(boardTable[0].replace('uuid_generate_v4()', 'gen_random_uuid()'));
    await boardDb.exec(`ALTER TABLE frost_boards ADD COLUMN category TEXT,
      ADD COLUMN pinned BOOLEAN, ADD COLUMN sort_order INTEGER, ADD COLUMN synopsis JSONB,
      ADD COLUMN presentation JSONB NOT NULL DEFAULT '{}';`);
    const persistBoard = new Function('getPool', 'createHash',
      `return ({${upsertSource[0]}}).upsertBoard;`)(() => boardDb, createHash);
    const readBoard = async slug => (await boardDb.query(
      'SELECT * FROM frost_boards WHERE slug = $1', [slug])).rows[0];
    const body = '# Public preview\nExact Unicode evidence: \u{1f310}';
    await persistBoard({ slug: 'openclaw-envoy-activity', bodyMd: body });
    const checksum = (await readBoard('openclaw-envoy-activity')).checksum;
    assert.equal(checksum, createHash('sha256').update(body, 'utf8').digest('hex'));
    assert.match(checksum, /^[a-f0-9]{64}$/);
    await persistBoard({ slug: 'openclaw-envoy-activity', bodyMd: body, publishedAt: new Date() });
    assert.equal((await readBoard('openclaw-envoy-activity')).checksum, checksum,
      'timestamps cannot invalidate an unchanged public preview');
    await persistBoard({ slug: 'openclaw-envoy-activity', bodyMd: `${body}\nChanged` });
    assert.notEqual((await readBoard('openclaw-envoy-activity')).checksum, checksum,
      'actual source body changes invalidate the binding');
    await persistBoard({ slug: 'legacy', bodyMd: body, checksum: 'legacy-producer-hash' });
    assert.equal((await readBoard('legacy')).checksum, 'legacy-producer-hash',
      'existing producer and historical bindings stay intact');
  } finally {
    await boardDb.close();
  }
  console.log('ENVOY actual DAL upsert: missing checksum binds exact UTF-8 body, stable repeats, source drift and legacy preservation passed.');
  const { createEnvoyDraftAdapter: createAdapter } = await import(pathToFileURL(path.join(root,
    'integrations', 'openclaw', 'snfx-board-publisher', 'envoy-draft.mjs')).href);
  const createEnvoyDraftAdapter = options => createAdapter({ voicePath: '/fixture/VOICE.md', ...options });
  const { createActionConsumer } = await import(pathToFileURL(path.join(root,
    'integrations', 'openclaw', 'snfx-board-publisher', 'action-consumer.mjs')).href);
  const { createDraftRpc, createDraftBridgeAdapter } = await import(pathToFileURL(path.join(root,
    'integrations', 'openclaw', 'snfx-board-publisher', 'envoy-draft-rpc.mjs')).href);
  const prepared = buildAction({ board, owner: 'fixture-owner', brief, markers: ['draft-marker-123'] });
  assert.ifError(prepared.error);
  const action = claimed(prepared.action);
  const source = currentActionSource(action, { runtime: 'openclaw', workerId: action.claimed_by });
  assert.ok(source, 'actual source contract must admit the new direct action');
  const config = {
    models: { providers: { llama: { api: 'openai-completions', baseUrl: 'http://127.0.0.1:8080/v1',
      models: [{ id: 'local-fixture' }, { id: 'qwen3.8:27b-q4_K_M' }] } } },
    agents: { entries: { atlas: { model: 'llama/local-fixture' } } },
    plugins: { entries: { 'snfx-board-publisher': { llm: {
      allowAgentIdOverride: true, allowedCompletionModels: ['llama/local-fixture'],
    } } } },
  };
  const completion = {
    text: JSON.stringify({ action_id: action.id, board_checksum: action.board_checksum,
      fingerprint: action.action_payload.fingerprint, title: 'Public data',
      final_preview: 'Public data foundations. draft-marker-123', sources: ['https://example.org/report'] }),
    agentId: 'atlas', provider: 'llama', model: 'local-fixture',
    execution: { mode: 'isolated-agent-runtime', owner: { kind: 'harness', id: 'openclaw' } },
  };
  await require('./helpers/envoy-draft-bridge')({ source, row: action, config, completion, createEnvoyDraftAdapter });
  let reads = 0;
  let searches = 0;
  let models = 0;
  const runtime = {
    config: { current: () => config },
    webSearch: { async search(input) {
      searches++;
      assert.equal(input.args.count, 3);
      assert.ok(input.signal);
      return { provider: 'searxng', result: {
        results: [{ url: 'https://example.org/report', title: 'Public data', snippet: 'Public excerpt' }],
      } };
    } },
    llm: { async complete(input) {
      models++;
      assert.equal(input.agentId, 'atlas');
      assert.equal(input.execution.mode, 'isolated-agent-runtime');
      assert.equal(input.execution.timeoutMs, 90000);
      assert.equal(input.maxTokens, 1024);
      assert.equal(input.reasoning, 'xhigh');
      assert.equal(input.messages.length, 1);
      assert.equal(input.messages[0].role, 'user');
      assert.equal(input.tools, undefined);
      assert.equal(input.model, undefined);
      assert.equal(input.authProfileId, undefined);
      assert.match(input.systemPrompt, /zero tools/);
      return structuredClone(completion);
    } },
  };
  const read = async filename => {
    reads++;
    return filename.endsWith('SKILL.md') ? '---\nname: envoy-linkedin\n---\nPublic-source drafting.'
      : 'Fixture canonical voice, not workspace or memory.';
  };
  let currentCalls = 0;
  const execute = createEnvoyDraftAdapter({ runtime, read,
    configuredEndpoint: config.models.providers.llama.baseUrl });
  const input = { action, source, assertCurrent: async () => { currentCalls++; } };
  for (const voicePath of [undefined, '', 'relative/VOICE.md', '/fixture/../other/VOICE.md', '/fixture/\u0000VOICE.md']) {
    const before = [reads, searches, models];
    await assert.rejects(createAdapter({ runtime, read, voicePath })(input), /explicit absolute local canonical voice path/);
    assert.deepEqual([reads, searches, models], before);
  }
  const result = await execute(input);
  const legacyConfig = { ...config, agents: { list: [{ id: 'atlas', model: { primary: 'llama/local-fixture' } }] } };
  assert.equal((await createEnvoyDraftAdapter({
    runtime: { ...runtime, config: { current: () => legacyConfig } }, read,
  })(input)).status, 'completed');
  await assert.rejects(createEnvoyDraftAdapter({
    runtime: { ...runtime, config: { current: () => ({
      ...config, agents: { ...config.agents, list: legacyConfig.agents.list },
    }) } }, read,
  })(input), /Ambiguous/);
  await execute.verifyBeforeAck({ result });
  assert.equal(result.status, 'completed');
  assert.ok(reads >= 8 && searches === 2 && models === 2 && currentCalls >= 8);
  for (const patch of [
    { agentId: 'envoy' }, { provider: 'remote' }, { model: 'different' },
    { provider: 'llama', model: 'qwen3.8:27b-q4_K_M' },
    { execution: { mode: 'direct-provider', owner: { kind: 'provider', id: 'llama' } } },
    { execution: { mode: 'isolated-agent-runtime', owner: { kind: 'harness', id: 'other' } } },
    { toolCalls: [{ name: 'send' }] }, { tool_calls: [{ name: 'publish' }] },
    { content: [{ type: 'toolCall' }] },
  ]) {
    const bad = { ...runtime, llm: { complete: async () => ({ ...completion, ...patch }) } };
    await assert.rejects(createEnvoyDraftAdapter({ runtime: bad, read })(input), /provenance/);
  }
  for (const [model, allowedCompletionModels] of [
    ['github-copilot/claude-sonnet-5.5', ['github-copilot/claude-sonnet-5.5']],
    ['llama/local-fixture', ['llama/qwen3.8:27b-q4_K_M']],
    ['llama/local-fixture', ['llama/local-fixture', 'llama/qwen3.8:27b-q4_K_M']],
    ['llama/../invalid', ['llama/../invalid']],
  ]) {
    const denied = structuredClone(config);
    denied.agents.entries.atlas.model = model;
    denied.plugins.entries['snfx-board-publisher'].llm.allowedCompletionModels = allowedCompletionModels;
    const before = [reads, searches, models];
    await assert.rejects(createEnvoyDraftAdapter({
      runtime: { ...runtime, config: { current: () => denied } }, read,
    })(input), /admission|configuration_invalid/);
    assert.deepEqual([reads, searches, models], before,
      'cloud, malformed, mismatched and widened model policies fail before guidance, search or completion');
  }
  const qwenConfig = structuredClone(config);
  qwenConfig.agents.entries.atlas.model = 'llama/qwen3.8:27b-q4_K_M';
  qwenConfig.plugins.entries['snfx-board-publisher'].llm.allowedCompletionModels = ['llama/qwen3.8:27b-q4_K_M'];
  const qwenAdapter = createEnvoyDraftAdapter({
    runtime: { ...runtime, config: { current: () => qwenConfig },
      llm: { complete: async () => ({ ...completion, provider: 'llama', model: 'qwen3.8:27b-q4_K_M' }) } }, read,
  });
  const qwenResult = await qwenAdapter(input);
  assert.equal(qwenResult.draft_binding.provider, 'llama');
  assert.equal(qwenResult.draft_binding.model, 'qwen3.8:27b-q4_K_M');
  await qwenAdapter.verifyBeforeAck({ result: qwenResult });
  assert.doesNotThrow(() => require('../lib/envoyDraftContract').validateDraftReceipt(
    action, { ...qwenResult, producer: action.claimed_by }, qwenResult.final_preview));
  for (const patch of [
    { sources: ['https://example.org/unreturned'] }, { sources: ['https://127.0.0.1/private'] },
    { final_preview: 'draft-marker-123 https://example.org/unreturned' },
    { final_preview: 'draft-marker-123 http://localhost/private' },
    { action_id: 'foreign-action' }, { fingerprint: 'b'.repeat(64) }, { tools: [] },
  ]) {
    const bad = { ...runtime, llm: { complete: async () => ({
      ...completion, text: JSON.stringify({ ...JSON.parse(completion.text), ...patch }),
    }) } };
    await assert.rejects(createEnvoyDraftAdapter({ runtime: bad, read })(input), /result/);
  }
  for (const empty of [
    { text: '' },
    { text: '   ', content: [{ type: 'thinking', thinking: completion.text }] },
  ]) {
    let calls = 0;
    const bad = { ...runtime, llm: { complete: async request => {
      calls++;
      assert.equal(request.reasoning, 'xhigh');
      return { ...completion, ...empty };
    } } };
    await assert.rejects(createEnvoyDraftAdapter({ runtime: bad, read })(input), /JSON|result/);
    assert.equal(calls, 1, 'empty visible output must not retry or use thinking as a preview');
  }
  const badSearch = { ...runtime, webSearch: { search: async () => ({
    provider: 'searxng', result: { results: [{ url: 'https://192.168.1.5/private' }] },
  }) } };
  await assert.rejects(createEnvoyDraftAdapter({ runtime: badSearch, read })(input), /public source/);
  const changedConfig = structuredClone(config);
  for (const endpoint of ['http://8.8.8.8/v1', 'http://mixed.example/v1']) {
    const rejectedConfig = structuredClone(config);
    rejectedConfig.models.providers.llama.baseUrl = endpoint;
    await assert.rejects(createEnvoyDraftAdapter({
      configuredEndpoint: endpoint,
      runtime: { ...runtime, config: { current: () => rejectedConfig },
        webSearch: { search: () => assert.fail('Endpoint rejection must precede public research') },
        llm: { complete: () => assert.fail('Endpoint rejection must precede completion') } },
      read: () => assert.fail('Endpoint rejection must precede private voice reads'),
      lookupImpl: async () => [{ address: '127.0.0.1' }, { address: '8.8.8.8' }],
    })(input), /not_local/);
  }
  changedConfig.agents.entries.atlas.model = 'llama/different';
  await assert.rejects(createEnvoyDraftAdapter({
    runtime: { ...runtime, config: { current: () => changedConfig } }, read,
  })(input), /admission|configuration_invalid/);
  const midConfig = structuredClone(config);
  await assert.rejects(createEnvoyDraftAdapter({
    runtime: { ...runtime, config: { current: () => midConfig },
      llm: { complete: async () => {
        midConfig.agents.entries.atlas.model = 'llama/different';
        return completion;
      } } }, read,
  })(input), /admission/);
  await assert.rejects(execute({ ...input, action: { ...action, agent_key: 'envoy' } }), /source/);
  await assert.rejects(execute({ ...input, action: { ...action, runtime: 'scout' } }), /source/);
  await assert.rejects(execute({ ...input, source: { ...source, board: {
    ...source.board, metadata: { action_runtime: 'openclaw', trust_domain: 'work' },
  } } }), /source/);
  let generation = 0;
  await assert.rejects(execute({
    ...input, assertCurrent: async () => { if (++generation > 2) throw new Error('stale source'); },
  }), /stale source/);
  let voiceReads = 0;
  await assert.rejects(createEnvoyDraftAdapter({ runtime, read: async filename =>
    filename.endsWith('SKILL.md') ? 'name: envoy-linkedin' : `voice-${++voiceReads}`,
  })(input), /guidance changed/);
  const hanging = { ...runtime, llm: { complete: () => new Promise(() => {}) } };
  await assert.rejects(createEnvoyDraftAdapter({ runtime: hanging, read, timeoutMs: 10 })(input), /timed out/);
  const abort = new AbortController();
  const cancelled = createEnvoyDraftAdapter({ runtime: hanging, read })({ ...input, signal: abort.signal });
  setTimeout(() => abort.abort(new Error('owner cancellation')), 10);
  await assert.rejects(cancelled, /owner cancellation/);
  assert.equal(buildAction({
    board: { ...board, metadata: { ...board.metadata, action_runtime: 'scout', trust_domain: 'work' } },
    owner: 'fixture-owner', brief, markers: [],
  }).action, undefined);
  console.log('ENVOY real adapter: isolated public evidence, provenance, source/guidance drift, tools, timeout and abort controls passed.');

  const preview = JSON.stringify({ agent: 'envoy', status: 'preview', title: 'Public data',
    body: 'Public data foundations.', sources: ['https://example.org/report'],
    approval_required: true, scheduled_at: null, published: false });
  const item = frostActions.normaliseActionItems([publicPreviewAction(preview)]).items[0];
  const publicBoard = { ...board, slug: 'openclaw-envoy-activity', source_path: 'openclaw:envoy',
    metadata: { producer: 'openclaw', action_runtime: 'openclaw',
      trust_domain: 'private', action_items: [item] } };
  const serverSource = fs.readFileSync(path.join(root, 'server.js'), 'utf8');
  const gateEnv = {};
  let queuedByRoute = 0;
  const routeContext = {
    require: name => name === './lib/envoyDraftContract' ? {
      ...require('../lib/envoyDraftContract'), draftTransportReady: () =>
        require('../lib/envoyDraftContract').draftTransportReady(gateEnv),
    } : require(name),
    frostActions, frostSlug: value => value, frostActionOwner: () => 'fixture-owner',
    frostBoardProducts: require('../public/js/frost/boardProducts'),
    communicationModule: require('../lib/communicationModule'),
    productModules: { isEnabled: () => false },
    process: { env: gateEnv },
    dal: { frost: { getBoard: async () => publicBoard }, frostActions: {
      create: async value => { queuedByRoute++; return {
        ...claimed(value), board_slug: value.boardSlug, status: 'queued', inserted: true,
      }; },
    }, audit: { log() {} } },
    logger: { error() {}, security() {} },
  };
  vm.createContext(routeContext);
  vm.runInContext(serverSource.match(/function withCatalogActionItems\(board\) \{[^]*?\n\}/)[0]
    + '\nvar createBoardAction = ' + serverSource.match(
      /app.post\('\/api\/frost\/actions', requireAuth, verifyCsrf, (async \(req, res\) => \{[^]*?\n\})\);/
    )[1], routeContext);
  for (const flag of [undefined, 'false', 'TRUE', '1', true, 'malformed', 'true']) {
    gateEnv.FROST_ENVOY_DRAFT_TRANSPORT_READY = flag;
    const projected = routeContext.withCatalogActionItems(publicBoard);
    assert.equal(projected.draft_transport_ready, flag === 'true');
    assert.deepEqual(projected.metadata, publicBoard.metadata, 'readiness projection must not change canonical source');
    assert.equal(projected.checksum, publicBoard.checksum);
    const res = { status(value) { this.code = value; return this; }, json(value) { this.body = value; } };
    await routeContext.createBoardAction({ body: {
      board_slug: publicBoard.slug, item_id: item.id, board_checksum: publicBoard.checksum,
      action_type: 'send', idempotency_key: 'ready-route-test', draft_transport_ready: true,
    }, session: { username: 'fixture-owner' } }, res);
    assert.equal(res.code, flag === 'true' ? 201 : 503);
    assert.equal(queuedByRoute, flag === 'true' ? 1 : 0,
      'forged browser readiness cannot bypass the server-owned flag');
  }
  const queue = key => frostActions.prepareActionRequest({
    board: publicBoard, item, owner: 'fixture-owner', actionType: 'send', idempotencyKey: key,
  });
  assert.equal(queue('draft-first-12345678').action.idempotencyKey,
    queue('draft-reload-12345678').action.idempotencyKey);
  const publicRow = { ...claimed(queue('draft-first-12345678').action),
    board_slug: publicBoard.slug, source_board_slug: publicBoard.slug, source_path: publicBoard.source_path,
    source_metadata: publicBoard.metadata };
  assert.ok(currentActionSource(publicRow, { runtime: 'openclaw', workerId: action.claimed_by }));
  assert.equal(currentActionSource({ ...publicRow, source_path: 'scout:work' },
    { runtime: 'openclaw', workerId: action.claimed_by }), null);
  const oldPreviewBoard = { ...publicBoard, body_md: '# Latest OpenClaw activity\n## Result\n' + preview,
    metadata: { producer: 'openclaw', action_runtime: 'openclaw', trust_domain: 'private' } };
  assert.equal(catalogActionItems(oldPreviewBoard)[0].id, item.id);
  assert.equal(currentActionSource({ ...publicRow, source_body_md: oldPreviewBoard.body_md,
    source_metadata: oldPreviewBoard.metadata }, { runtime: 'openclaw', workerId: action.claimed_by })
    .action.item_id, item.id);
  assert.deepEqual(catalogActionItems({ ...oldPreviewBoard, source_path: 'scout:work' }), []);
  const appSource = fs.readFileSync(path.join(root, 'public', 'js', 'app.js'), 'utf8');
  const renderer = name => {
    const match = appSource.match(new RegExp(`  function ${name}\\([^]*?\\n  \\}`));
    assert.ok(match, `real ${name} renderer`);
    return match[0];
  };
  let uiAction = null;
  const context = {
    window: { SNFXExecutiveBoards: require('../public/js/executive-boards') },
    frostState: { data: { boards: [publicBoard] } },
    frostBoardActionItems: () => [item], frostBoardActionRuntime: () => 'openclaw',
    frostBoardActionStatus: () => uiAction,
    frostBoardActionDisposition: value => ({
      state: !value ? 'open' : ['queued', 'running'].includes(value.status) ? 'pending'
        : value.status === 'completed' ? 'completed' : 'open',
      label: value?.status || 'Open',
    }),
    frostSafeBoardUrl: () => '', frostFormatExecutiveDate: () => '',
    frostStatusDot: () => '', escapeHtml: value => String(value).replaceAll('<', '&lt;').replaceAll('>', '&gt;'),
  };
  vm.createContext(context);
  vm.runInContext(renderer('frostBoardActionScope') + '\n' + renderer('frostActionStatusHtml')
    + '\n' + renderer('frostBoardActionControls'), context);
  publicBoard.draft_transport_ready = true;
  const freshHtml = context.frostBoardActionControls(publicBoard);
  assert.match(freshHtml, /Create private scheduler draft/);
  assert.doesNotMatch(freshHtml, /Execute now/);
  for (const flag of [undefined, false, 'true', true]) {
    publicBoard.draft_transport_ready = flag;
    const html = context.frostBoardActionControls(publicBoard);
    assert.equal(/data-fcc-action="send" disabled/.test(html), flag !== true);
    assert.equal(/ENVOY draft transport is unavailable/.test(html), flag !== true);
  }
  publicBoard.draft_transport_ready = false;
  uiAction = { ...publicRow, status: 'running' };
  const pendingHtml = context.frostBoardActionControls(publicBoard);
  assert.match(pendingHtml, /data-fcc-action="cancel"/);
  assert.doesNotMatch(pendingHtml, /data-fcc-action="cancel" disabled/);
  assert.doesNotMatch(pendingHtml, /data-fcc-action="send"/);
  uiAction = { ...publicRow, status: 'completed', receipt: {
    final_preview: '<planted unsafe markup>', scheduler_post_id: 'saved-post',
    scheduler_draft: { readback_verified: true },
  } };
  const completeHtml = context.frostBoardActionControls(publicBoard);
  assert.match(completeHtml, /Saved private unscheduled draft/);
  assert.match(context.frostActionStatusHtml({ ...uiAction, runtime: 'scout' }), /Saved work unscheduled draft/);
  assert.match(completeHtml, /href="\/#social"/);
  assert.match(completeHtml, /&lt;planted unsafe markup&gt;/);
  assert.doesNotMatch(completeHtml, /data-fcc-action="send"/);
  console.log('ENVOY actual UI renderer: actionable public projection, pending cancellation, escaped saved receipt and scheduler link controls passed.');

  const db = new PGlite();
  const migration = fs.readFileSync(path.join(root, 'migrate', 'schema.sql'), 'utf8');
  const table = name => {
    const match = migration.match(new RegExp(`CREATE TABLE IF NOT EXISTS ${name} \\([^]*?\\n\\);`));
    assert.ok(match, `real ${name} schema`);
    return match[0].replaceAll('uuid_generate_v4()', 'gen_random_uuid()');
  };
  const socialSource = fs.readFileSync(path.join(root, 'social', 'db.js'), 'utf8');
  const posts = socialSource.match(/CREATE TABLE IF NOT EXISTS social_posts \([^]*?\n    \)/)[0];
  await db.exec(`
    CREATE TABLE frost_boards (slug TEXT PRIMARY KEY, checksum TEXT, agent_key TEXT,
      visibility TEXT, source_path TEXT, metadata JSONB, body_md TEXT DEFAULT '');
    ${table('social_users')}
    ${table('frost_board_actions')}
    ${posts.replaceAll('uuid_generate_v4()', 'gen_random_uuid()')};
    ALTER TABLE frost_board_actions DROP CONSTRAINT frost_board_actions_status_check;
    ALTER TABLE frost_board_actions ADD CHECK (status IN
      ('queued','running','completed','failed','blocked','needs_approval','cancelled'));
  `);
  let transactionBusy = false;
  const waiters = [];
  const pool = {
    query: (...args) => db.query(...args),
    async connect() {
      if (transactionBusy) await new Promise(resolve => waiters.push(resolve));
      transactionBusy = true;
      return { query: (...args) => db.query(...args), release() {
        const next = waiters.shift();
        if (next) next(); else transactionBusy = false;
      } };
    },
  };
  const store = createFrostActionStore(() => pool);
  try {
    await db.query('INSERT INTO frost_boards (slug,checksum,agent_key,visibility,source_path,metadata) VALUES ($1,$2,$3,$4,$5,$6)',
      [board.slug, board.checksum, board.agent_key, board.visibility, board.source_path,
        JSON.stringify(board.metadata)]);
    async function queued(suffix) {
      const draft = buildAction({ board, owner: 'fixture-owner', brief: `${brief} ${suffix}`,
        markers: ['draft-marker-123'] }).action;
      const [one, two] = await Promise.all([store.create(draft), store.create(draft)]);
      assert.equal(one.id, two.id);
      return one;
    }
    const first = await queued('save');
    const running = await store.claim('openclaw', action.claimed_by, 300);
    assert.equal(running.id, first.id);
    const nativeResult = await execute({
      ...input, action: running,
      source: currentActionSource(await store.getClaimedSource(running.id, 'openclaw', action.claimed_by),
        { runtime: 'openclaw', workerId: action.claimed_by }),
      // Use the same real adapter with native completion bound to the new database identity.
    }).catch(error => {
      assert.match(error.message, /result/);
      return null;
    });
    assert.equal(nativeResult, null, 'planted foreign action completion cannot pass the adapter');
    function ackFor(row) {
      const draftBinding = { ...result.draft_binding, action_id: row.id,
        board_checksum: row.board_checksum, fingerprint: row.action_payload.fingerprint };
      return { id: row.id, runtime: 'openclaw', workerId: action.claimed_by, status: 'completed',
        receipt: { producer: action.claimed_by, schemaVersion: 1, operation: 'linkedin.draft',
          draft_binding: draftBinding, evidence: result.evidence,
          final_preview: result.final_preview, title: result.title },
        schedulerDraft: { content: result.final_preview, title: result.title } };
    }
    const cloudModelAck = ackFor(running);
    cloudModelAck.receipt.draft_binding = { ...cloudModelAck.receipt.draft_binding,
      provider: 'github-copilot', model: 'claude-sonnet-5.5' };
    await assert.rejects(store.acknowledge(cloudModelAck), /source-bound/);
    assert.equal((await db.query('SELECT * FROM social_posts')).rows.length, 0,
      'cloud model provenance cannot create a new local-only scheduler draft');
    assert.equal((await store.getForOwner(running.id, 'fixture-owner')).status, 'running');
    const [saved, duplicate] = await Promise.all([
      store.acknowledge(ackFor(running)), store.acknowledge(ackFor(running)),
    ]);
    assert.equal(saved.status, 'completed');
    assert.equal(saved.receipt.scheduler_post_id, duplicate.receipt.scheduler_post_id);
    assert.equal(saved.receipt.scheduler_draft.readback_verified, true);
    const actual = (await db.query('SELECT * FROM social_posts')).rows;
    assert.equal(actual.length, 1);
    assert.equal(actual[0].status, 'draft');
    assert.equal(actual[0].scheduled_at, null);
    assert.deepEqual(actual[0].platforms, ['linkedin']);
    assert.equal(actual[0].metadata.frostActionId, running.id);
    await assert.rejects(store.listPrivateDraftEvidence(''), /owner required/);
    assert.deepEqual(await store.listPrivateDraftEvidence('different-owner'), []);
    assert.deepEqual((await store.listPrivateDraftEvidence('fixture-owner')).map(row => row.id), [actual[0].id]);
    assert.deepEqual(Object.keys((await store.listPrivateDraftEvidence('fixture-owner'))[0]).sort(), ['id', 'updated_at']);
    const detailed = await store.listPrivateDraftEvidence('fixture-owner', { details: true });
    assert.equal(detailed[0].action_id, running.id);
    assert.equal(detailed[0].status, 'draft');
    assert(detailed[0].prepared_at);
    assert.deepEqual(Object.keys(detailed[0]).sort(), ['action_id', 'id', 'prepared_at', 'status', 'title', 'updated_at']);
    assert.deepEqual(await store.listPrivateDraftEvidence('different-owner', { details: true }), []);
    await db.query("UPDATE social_posts SET metadata=metadata || '{\"runtime\":\"scout\"}' WHERE id=$1", [actual[0].id]);
    assert.deepEqual(await store.listPrivateDraftEvidence('fixture-owner', { details: true }), []);
    await db.query("UPDATE social_posts SET metadata=metadata || '{\"runtime\":\"openclaw\"}' WHERE id=$1", [actual[0].id]);
    await db.query("UPDATE frost_board_actions SET requested_by='different-owner' WHERE id=$1", [running.id]);
    assert.deepEqual(await store.listPrivateDraftEvidence('fixture-owner', { details: true }), []);
    assert.deepEqual(await store.listPrivateDraftEvidence('different-owner', { details: true }), []);
    await db.query("UPDATE frost_board_actions SET requested_by='fixture-owner' WHERE id=$1", [running.id]);
    await db.query("UPDATE social_posts SET status='scheduled', scheduled_at=NOW() WHERE id=$1", [actual[0].id]);
    assert.deepEqual(await store.listPrivateDraftEvidence('fixture-owner'), []);
    await db.query("UPDATE social_posts SET status='draft', scheduled_at=NULL WHERE id=$1", [actual[0].id]);
    await db.query("UPDATE frost_boards SET visibility='public' WHERE slug=$1", [board.slug]);
    assert.deepEqual(await store.listPrivateDraftEvidence('fixture-owner'), []);
    await db.query("UPDATE frost_boards SET visibility='private' WHERE slug=$1", [board.slug]);
    await db.query("UPDATE frost_board_actions SET runtime='scout' WHERE id=$1", [running.id]);
    assert.deepEqual(await store.listPrivateDraftEvidence('fixture-owner'), []);
    await db.query("UPDATE frost_board_actions SET runtime='openclaw' WHERE id=$1", [running.id]);
    assert.equal((await store.listPrivateDraftEvidence('fixture-owner')).length, 1);
    await db.exec('BEGIN');
    try {
      await db.query(`WITH cloned AS (
        INSERT INTO frost_board_actions
          (board_slug,board_checksum,item_id,item_label,runtime,agent_key,action_type,
           capability,action_payload,authorization_mode,requested_by,idempotency_key,status,expires_at)
        SELECT board_slug,board_checksum,item_id,item_label,runtime,agent_key,action_type,
          capability,action_payload,authorization_mode,requested_by,idempotency_key || ':bound:' || n,status,expires_at
        FROM frost_board_actions CROSS JOIN generate_series(1,101) n WHERE id=$1 RETURNING id
      )
      INSERT INTO social_posts(user_id,content,platforms,status,idempotency_key,metadata)
      SELECT p.user_id,p.content,p.platforms,p.status,'frost-action:' || c.id::text,
        p.metadata || jsonb_build_object('frostActionId',c.id)
      FROM cloned c CROSS JOIN social_posts p WHERE p.id=$2`, [running.id, actual[0].id]);
      assert.equal((await store.listPrivateDraftEvidence('fixture-owner')).length, 100,
        'Actual SQL caps a 102-record private draft population at 100');
      assert.equal((await store.listPrivateDraftEvidence('fixture-owner', { details: true })).length, 101,
        'The native reader gets one overflow record to report truncation without claiming a queue total');
    } finally { await db.exec('ROLLBACK'); }
    assert.equal((await store.cancel(running.id, 'fixture-owner')).status, 'completed');
    await queued('cancel-first');
    const cancelling = await store.claim('openclaw', action.claimed_by, 300);
    const [cancelReceipt, lostAck] = await Promise.all([
      store.cancel(cancelling.id, 'fixture-owner'), store.acknowledge(ackFor(cancelling)),
    ]);
    assert.equal(cancelReceipt.status, 'cancelled');
    assert.equal(lostAck.status, 'cancelled');
    assert.equal((await db.query('SELECT * FROM social_posts')).rows.length, 1);
    await queued('rollback');
    const rollback = await store.claim('openclaw', action.claimed_by, 300);
    await db.exec(`CREATE FUNCTION corrupt_draft() RETURNS TRIGGER AS $$
      BEGIN NEW.scheduled_at = NOW(); RETURN NEW; END $$ LANGUAGE plpgsql;
      CREATE TRIGGER planted_readback_failure BEFORE INSERT ON social_posts
      FOR EACH ROW EXECUTE FUNCTION corrupt_draft();`);
    await assert.rejects(store.acknowledge(ackFor(rollback)), /readback/);
    assert.equal((await store.getForOwner(rollback.id, 'fixture-owner')).status, 'running');
    assert.equal((await db.query('SELECT * FROM social_posts')).rows.length, 1);
    await db.exec('DROP TRIGGER planted_readback_failure ON social_posts');
    await db.query('UPDATE frost_boards SET checksum=$1', ['b'.repeat(64)]);
    assert.equal((await store.acknowledge(ackFor(rollback))).status, 'blocked');
    await db.query('UPDATE frost_board_actions SET runtime=$1, status=$2 WHERE id=$3',
      ['scout', 'queued', cancelling.id]);
    assert.equal(await store.claim('scout', 'scout-fixture', 300), null);
    await db.query('UPDATE frost_boards SET checksum=$1', [board.checksum]);
    await queued('real-consumer');
    const originalFetch = global.fetch;
    const spoolDir = fs.mkdtempSync(path.join(os.tmpdir(), 'snfx-envoy-draft-'));
    let adapterCalls = 0;
    let ackLost = false;
    let forceEmptyOutput = false;
    let acknowledgedId;
    let cancelBeforeAck = false;
    const errors = [];
    const bridgeConfig = structuredClone(config);
    bridgeConfig.plugins.entries['snfx-board-publisher'].config = { trustedSNFXDeviceId: 'd'.repeat(64) };
    const contextualRuntime = { ...runtime, config: { current: () => bridgeConfig }, llm: { async complete(message) {
      adapterCalls++;
      if (forceEmptyOutput) {
        const nativeError = Object.assign(
          new Error('Isolated completion returned empty output.'),
          { name: 'IsolatedCompletionError', code: 'output-rejected', diagnostics: {
            stopReason: 'length', textBlockCount: 1, textUtf16Units: 0,
            thinkingBlockCount: 1, thinkingUtf16Units: 6,
            usage: { input: 17, output: 1600 },
          } },
        );
        throw Object.assign(new Error('Isolated completion returned empty output.', {
          cause: nativeError,
        }), { name: 'LlmCompleteError', code: 'LLM_COMPLETION_OUTPUT_REJECTED' });
      }
      const requested = JSON.parse(message.messages[0].content).result_schema;
      return { ...completion, text: JSON.stringify({
        ...JSON.parse(completion.text), action_id: requested.action_id,
        board_checksum: requested.board_checksum, fingerprint: requested.fingerprint,
      }) };
    } } };
    const realAdapter = createEnvoyDraftAdapter({ runtime: contextualRuntime, read });
    const rpc = createDraftRpc({
      runtime: contextualRuntime, prepare: realAdapter,
      endpoint: 'https://snfx.invalid/api/frost/actions', token: 'x'.repeat(32),
      trustedDeviceId: 'd'.repeat(64), spoolPath: path.join(spoolDir, 'rpc-receipts.jsonl'),
      fetchImpl: (...args) => global.fetch(...args),
    });
    const authenticatedAdapter = createDraftBridgeAdapter({
      endpoint: 'https://snfx.invalid/api/frost/actions', token: 'x'.repeat(32),
      verifyBeforeAck: realAdapter.verifyBeforeAck,
      fetchImpl: (...args) => global.fetch(...args),
    });
    global.fetch = async (url, request) => {
      const payload = JSON.parse(request.body);
      const parts = String(url).split('/');
      const operation = parts.at(-1);
      let response;
      if (operation === 'claim') {
        const claimedRow = await store.claim('openclaw', payload.worker_id, 300);
        if (!claimedRow) return new Response(null, { status: 204 });
        response = { action: claimedRow };
      } else if (operation === 'source') {
        response = currentActionSource(await store.getClaimedSource(parts.at(-2),
          'openclaw', payload.worker_id), { runtime: 'openclaw', workerId: payload.worker_id });
        if (!response) return Response.json({ error: 'stale source' }, { status: 409 });
        return Response.json(response, { headers: { 'x-snfx-envoy-draft-transport-ready': 'true' } });
      } else if (operation === 'prepare') {
        let reply;
        await rpc.handler({
          params: { action_id: parts.at(-2), worker_id: payload.worker_id },
          client: { connect: { role: 'operator', device: { id: 'd'.repeat(64) } } },
          signal: request.signal, hasCurrentClientAuthority: () => !request.signal.aborted,
          respond: (ok, result, error) => { reply = { ok, result, error }; },
        });
        if (!reply.ok) return Response.json({ error: {
          code: 'envoy_draft_transport_failed',
          message: 'Authenticated ENVOY draft execution is unavailable',
          ...(reply.error.details ? { details: reply.error.details } : {}),
        } });
        response = { result: reply.result };
      } else if (operation === 'ack') {
        if (cancelBeforeAck) await store.cancel(parts.at(-2), 'fixture-owner');
        const savedRow = await store.acknowledge({ id: parts.at(-2), runtime: 'openclaw',
          workerId: payload.worker_id, status: payload.status, receipt: payload.receipt,
          schedulerDraft: { content: payload.receipt.final_preview, title: payload.receipt.title } });
        acknowledgedId = savedRow.id;
        if (!ackLost) {
          ackLost = true;
          return Response.json({ error: 'planted lost acknowledgement response' }, { status: 500 });
        }
        response = { action: frostActions.publicAction(savedRow) };
      } else throw new Error('unexpected runtime request');
      return Response.json(response);
    };
    const options = {
      endpoint: 'https://snfx.invalid/api/frost/actions', token: 'x'.repeat(32),
      workerId: action.claimed_by, agentIds: ['atlas'], capabilities: ['linkedin.scheduler.draft'],
      spoolPath: path.join(spoolDir, 'receipts.jsonl'), prepareLinkedinDraft: authenticatedAdapter,
      execute: async () => { throw new Error('generic subagent drafting is prohibited'); },
      logger: { error: message => errors.push(message) },
    };
    let consumer;
    try {
      consumer = createActionConsumer(options);
      await consumer.start();
      consumer.stop();
      assert.equal(adapterCalls, 1);
      assert.equal((await store.getForOwner(acknowledgedId, 'fixture-owner')).status, 'completed');
      assert.match(errors[0], /HTTP 500/);
      await db.query(`UPDATE frost_board_actions SET status='running',
        lease_expires_at=NOW()-INTERVAL '1 second' WHERE id=$1`, [acknowledgedId]);
      consumer = createActionConsumer(options);
      await consumer.start();
      consumer.stop();
      assert.equal(adapterCalls, 1, 'restart must replay the fsynced receipt, not rerun inference');
      assert.equal((await db.query('SELECT * FROM social_posts')).rows.length, 2);
      assert.equal(errors.length, 1);
      await queued('consumer-cancel');
      cancelBeforeAck = true;
      await consumer.start();
      consumer.stop();
      assert.equal((await store.getForOwner(acknowledgedId, 'fixture-owner')).status, 'cancelled');
      assert.equal((await db.query('SELECT * FROM social_posts')).rows.length, 2);
      assert.equal(errors.length, 1, 'owner cancellation must not produce a misleading failed-persistence log');
      assert.match(fs.readFileSync(options.spoolPath, 'utf8'), /"server_status":"cancelled"/);
      cancelBeforeAck = false;
      await queued('consumer-pre-ack-guard');
      const verified = authenticatedAdapter.verifyBeforeAck;
      authenticatedAdapter.verifyBeforeAck = async () => { throw new Error('planted pre-ACK guidance change'); };
      await consumer.start();
      consumer.stop();
      authenticatedAdapter.verifyBeforeAck = verified;
      assert.equal((await store.getForOwner(acknowledgedId, 'fixture-owner')).status, 'blocked');
      assert.equal(errors.length, 1);
      assert.equal((await db.query('SELECT * FROM social_posts')).rows.length, 2);
      const callsBeforeEmptyOutput = adapterCalls;
      forceEmptyOutput = true;
      const failedAction = await queued('empty-output-diagnostic');
      await consumer.start();
      consumer.stop();
      forceEmptyOutput = false;
      assert.equal(adapterCalls, callsBeforeEmptyOutput + 1, 'an empty output gets no inference retry');
      assert.equal((await store.getForOwner(failedAction.id, 'fixture-owner')).status, 'blocked');
      assert.equal((await db.query('SELECT * FROM social_posts')).rows.length, 2,
        'diagnostic-only failures never create a scheduler row');
      const spoolRecords = fs.readFileSync(options.spoolPath, 'utf8').trim().split('\n').map(JSON.parse);
      const failedRecord = spoolRecords.findLast(record => record.id === failedAction.id);
      assert.deepEqual(failedRecord.failure_diagnostics, projectedDiagnostics);
      assert.equal(JSON.stringify(failedRecord).includes('hidden'), false,
        'durable diagnostics contain no thinking or prompt text');
      assert.equal((await store.getForOwner(failedAction.id, 'fixture-owner')).receipt.failure_diagnostics,
        undefined, 'diagnostics stay out of the scheduler receipt');
      const nativeRecords = fs.readFileSync(path.join(spoolDir, 'rpc-receipts.jsonl'), 'utf8')
        .trim().split('\n').map(JSON.parse);
      const nativeFailure = nativeRecords.findLast(record => record.id === failedAction.id);
      assert.deepEqual(nativeFailure.failure_diagnostics, projectedDiagnostics);
      fs.appendFileSync(options.spoolPath, '{planted corrupt record}\n');
      await assert.rejects(createActionConsumer(options).start(), /JSON/);
      console.log('ENVOY actual consumer/adapter/store: wire schema, lost ACK, restart replay and corrupt-spool fail-closed controls passed.');
    } finally {
      consumer?.stop();
      await rpc.stop();
      global.fetch = originalFetch;
      fs.rmSync(spoolDir, { recursive: true, force: true });
    }
    console.log('ENVOY actual PostgreSQL store: duplicate create/ACK, source lock, cancellation race, verified draft-only row and rollback controls passed.');
    let workItem = frostActions.normaliseActionItems([{
      id: 'approved-work-article', label: 'Develop approved public-safe learning',
      suggested_action: 'Prepare final preview, without protected WorkIQ context',
      capability: 'linkedin.scheduler.draft',
      target: { type: 'snfx-linkedin-scheduler', mode: 'draft', operation: 'linkedin.draft' },
      payload: { source_path: 'work-articles.md', section_key: 'approved-work-article',
        brief: 'A reviewed public-safe learning.', request_id: 'a'.repeat(64), required_markers: [] },
    }]).items[0];
    let workBoard = { slug: 'scout-envoy-draft-queue', agent_key: 'envoy',
      checksum: 'c'.repeat(64), visibility: 'private', source_path: 'work-articles.md',
      metadata: { producer: 'scout', action_runtime: 'scout', trust_domain: 'work', action_items: [workItem] } };
    const draftEnv = { FROST_SCOUT_ENVOY_DRAFTS_ENABLED: 'true', FROST_SCOUT_ACTION_TOKEN: 'x'.repeat(32) };
    const prepareWork = (overrides = {}) => frostActions.prepareActionRequest({
      board: workBoard, item: workItem, actionType: 'send', owner: 'work-fixture-owner',
      idempotencyKey: 'work-fixture-approved-1234', env: draftEnv, ...overrides,
    });
    assert(prepareWork({ env: {} }).error, 'Scout work drafts fail closed before consumer verification');
    assert(prepareWork({ board: { ...workBoard,
      metadata: { ...workBoard.metadata, trust_domain: 'private' } } }).error);
    assert(prepareWork({ item: { ...workItem, payload: { ...workItem.payload, source_path: 'other.md' } } }).error);
    assert.match(prepareWork().error, /runtime is not allowed/);
    assert.match(prepareWork({ board: { ...workBoard, slug: 'atlas-work-article', agent_key: 'atlas' } }).error,
      /runtime is not allowed/);
    await db.query('INSERT INTO frost_boards (slug,checksum,agent_key,visibility,source_path,metadata) VALUES ($1,$2,$3,$4,$5,$6)',
      [workBoard.slug, workBoard.checksum, workBoard.agent_key, workBoard.visibility,
        workBoard.source_path, JSON.stringify(workBoard.metadata)]);
    workBoard = (await db.query('SELECT * FROM frost_boards WHERE slug=$1', [workBoard.slug])).rows[0];
    workItem = frostActions.normaliseActionItems(workBoard.metadata.action_items).items[0];
    // Retained pre-retirement work still needs exact source, receipt and replay controls.
    await store.create({
      boardSlug: workBoard.slug, boardChecksum: workBoard.checksum,
      itemId: workItem.id, itemLabel: workItem.label, runtime: 'scout', agentKey: 'envoy',
      actionType: 'send', capability: workItem.capability, authorizationMode: 'prepare',
      requestedBy: 'work-fixture-owner', idempotencyKey: 'work-fixture-approved-1234',
      notBefore: new Date(), expiresAt: new Date(Date.now() + 3600000),
      actionPayload: {
        fingerprint: frostActions.actionFingerprint(workBoard, workItem),
        preview: workItem.suggested_action, target: workItem.target, payload: workItem.payload,
        feedback: {}, user_comment: '',
      },
    });
    const workRunning = await store.claim('scout', 'scout-work-fixture', 300);
    assert.equal(workRunning.board_slug, workBoard.slug);
    assert.equal(await store.claim('openclaw', 'private-cannot-claim-work', 300), null);
    const sourceRow = await store.getClaimedSource(workRunning.id, 'scout', 'scout-work-fixture');
    assert.equal(currentActionSource(sourceRow, { runtime: 'scout', workerId: 'scout-work-fixture' }).sourceKind,
      'scout-work-board-item');
    assert.equal(currentActionSource({ ...sourceRow, source_metadata: { ...workBoard.metadata, trust_domain: 'private' } },
      { runtime: 'scout', workerId: 'scout-work-fixture' }), null);
    const content = 'The public-safe final preview.';
    const workAck = { id: workRunning.id, runtime: 'scout', workerId: 'scout-work-fixture', status: 'completed',
      receipt: { producer: 'scout-work-fixture', schemaVersion: 1, operation: 'linkedin.draft',
        title: 'Public learning', final_preview: content,
        evidence: [{ source_path: 'work-articles.md', section_key: 'approved-work-article' }],
        draft_binding: { action_id: workRunning.id, board_checksum: workRunning.board_checksum,
          fingerprint: workRunning.action_payload.fingerprint,
          content_sha256: createHash('sha256').update(content).digest('hex'),
          agent_id: 'envoy', runtime: 'scout', publication_scope: 'public-safe' } },
      schedulerDraft: { content, title: 'Public learning' } };
    await assert.rejects(store.acknowledge({ ...workAck,
      receipt: { ...workAck.receipt, draft_binding: { ...workAck.receipt.draft_binding, runtime: 'openclaw' } } }),
    /Scout draft requires/);
    const savedWork = await store.acknowledge(workAck);
    const replayedWork = await store.acknowledge(workAck);
    assert.equal(savedWork.receipt.scheduler_post_id, replayedWork.receipt.scheduler_post_id);
    const workPosts = (await db.query('SELECT * FROM social_posts WHERE idempotency_key=$1',
      [`frost-action:${workRunning.id}`])).rows;
    assert.equal(workPosts.length, 1);
    assert.equal(workPosts[0].content, content);
    assert.equal(workPosts[0].status, 'draft');
    assert.equal(workPosts[0].scheduled_at, null);
    assert.equal(workPosts[0].metadata.trust_domain, 'work');
    assert.equal(workPosts[0].metadata.runtime, 'scout');
    assert(!JSON.stringify(workPosts[0]).includes('WorkIQ'));
    console.log('Scout ENVOY actual PostgreSQL: new delegation denied; retained work-only source/receipt, separate claim, final-preview-only persistence and duplicate ACK controls passed.');
    const nativeSlug = 'openclaw-envoy-presentation-draft-queue';
    await db.query('INSERT INTO frost_boards (slug,checksum,agent_key,visibility,source_path,metadata) VALUES ($1,$2,$3,$4,$5,$6)',
      [nativeSlug, publicBoard.checksum, 'envoy', 'private',
        'openclaw:presentation:envoy:draft-queue', JSON.stringify(publicBoard.metadata)]);
    const nativeBoard = (await db.query('SELECT * FROM frost_boards WHERE slug=$1', [nativeSlug])).rows[0];
    const nativeItem = frostActions.normaliseActionItems(nativeBoard.metadata.action_items).items[0];
    const nativePrepared = frostActions.prepareActionRequest({
      board: nativeBoard, item: nativeItem, actionType: 'send', owner: 'fixture-owner',
      idempotencyKey: 'native-preview-test-1234',
    });
    assert.ifError(nativePrepared.error);
    const retiredSlug = 'openclaw-envoy-presentation-social-engagement';
    await db.query('INSERT INTO frost_boards (slug,checksum,agent_key,visibility,source_path,metadata) VALUES ($1,$2,$3,$4,$5,$6)',
      [retiredSlug, publicBoard.checksum, 'envoy', 'private', 'openclaw:presentation:envoy:social-engagement', JSON.stringify(publicBoard.metadata)]);
    const retiredAction = await store.create({ ...nativePrepared.action, boardSlug: retiredSlug,
      idempotencyKey: 'retired-engagement-test-1234' });
    assert.equal(await store.claim('openclaw', 'retired-worker', 300), null);
    await db.query(`UPDATE frost_board_actions SET status='running', claimed_by='retired-worker',
      lease_expires_at=NOW() + INTERVAL '5 minutes' WHERE id=$1`, [retiredAction.id]);
    assert.equal(await store.getClaimedSource(retiredAction.id, 'openclaw', 'retired-worker'), null);
    const retiredCommunication = 'openclaw-nexus-presentation-communication';
    const communicationBoard = { slug: retiredCommunication, agent_key: 'nexus', visibility: 'private',
      metadata: { action_runtime: 'openclaw' } };
    assert.deepEqual(catalogActionItems(communicationBoard), []);
    assert.deepEqual(catalogActionItems({ ...communicationBoard, slug: 'openclaw-nexus-channels' }), []);
    await db.query('INSERT INTO frost_boards (slug,checksum,agent_key,visibility,source_path,metadata) VALUES ($1,$2,$3,$4,$5,$6)',
      [retiredCommunication, publicBoard.checksum, 'nexus', 'private',
        'openclaw:presentation:nexus:communication', JSON.stringify(communicationBoard.metadata)]);
    const communicationAction = await store.create({ ...nativePrepared.action, boardSlug: retiredCommunication,
      agentKey: 'nexus', idempotencyKey: 'retired-communication-test-1234' });
    assert.equal(await store.claim('openclaw', 'communication-worker', 300), null);
    assert.equal((await db.query('SELECT status FROM frost_board_actions WHERE id=$1', [communicationAction.id])).rows[0].status, 'queued');
    await db.query(`UPDATE frost_board_actions SET status='running', claimed_by='communication-worker',
      lease_expires_at=NOW() + INTERVAL '5 minutes' WHERE id=$1`, [communicationAction.id]);
    assert.equal(await store.getClaimedSource(communicationAction.id, 'openclaw', 'communication-worker'), null);
    const beforePreview = (await db.query('SELECT COUNT(*) AS count FROM social_posts')).rows[0].count;
    const nativeAction = await store.create(nativePrepared.action);
    assert.equal((await db.query('SELECT COUNT(*) AS count FROM social_posts')).rows[0].count, beforePreview,
      'publishing and approving a native preview do not themselves save a scheduler draft');
    const nativeClaim = await store.claim('openclaw', 'native-preview-worker', 300);
    assert.equal(nativeClaim.id, nativeAction.id);
    const nativeSource = currentActionSource(
      await store.getClaimedSource(nativeClaim.id, 'openclaw', 'native-preview-worker'),
      { runtime: 'openclaw', workerId: 'native-preview-worker' });
    assert.equal(nativeSource.sourceKind, 'public-preview-board-item');
    assert.equal(nativeSource.board.source_path, nativeBoard.source_path);
    assert.equal((await store.cancel(nativeAction.id, 'fixture-owner')).status, 'cancelled');
    console.log('Native ENVOY queue: actual stored preview admission, private source binding and cancellation passed without saving a post.');
  } finally {
    await db.close();
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
