'use strict';

const assert = require('assert');
const fs = require('node:fs');
const path = require('path');
const vm = require('node:vm');
const { pathToFileURL } = require('url');
const { createFrostActionStore } = require('../lib/frostActionStore');
const { directActionSource, createFrostActionSourceHandler } = require('../lib/frostActionSource');
const { directRequestItem, requestIdentity, requiredMarkers } = require('../lib/sentinelLinkedinDraft');
const { actionFingerprint } = require('../lib/frostActions');
const { normaliseEnvoyPreview } = require('../lib/envoyPreviewResult');
const {
  validateDirectEnvoySource, directEnvoyWork, validateDirectEnvoyResult,
} = require('../integrations/scout/native-envoy-action-source.cjs');

async function nativeSourceControls() {
  const serverSource = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  const runtimeAuth = ['frostActionRuntimeToken', 'requireFrostActionRuntime'].map(name => {
    const match = serverSource.match(new RegExp(`function ${name}\\([^]*?\\n\\}`));
    assert(match, `Actual ${name} must be extractable`);
    return match[0];
  }).join('\n');
  const runtimeContext = { Buffer, crypto: require('crypto'), process: { env: {
    FROST_SCOUT_ACTION_TOKEN: 's'.repeat(32), FROST_OPENCLAW_ACTION_TOKEN: 'o'.repeat(32),
  } }, logger: { security() {} } };
  vm.runInNewContext(runtimeAuth + '\nthis.guard = requireFrostActionRuntime;', runtimeContext);
  for (const [runtime, suffix, expected] of [
    ['scout', 'claim', 410], ['scout', 'task-id/prepare', 410],
    ['scout', 'task-id/source', 200], ['scout', 'task-id/ack', 200],
    ['openclaw', 'claim', 200], ['openclaw', 'task-id/prepare', 200],
    ['unknown', 'claim', 401],
  ]) {
    const req = { path: `/api/frost/actions/${suffix}`,
      headers: { authorization: `Bearer ${runtime[0].repeat(32)}` } };
    const res = { statusCode: 200, status(code) { this.statusCode = code; return this; }, json() {} };
    let admitted = false;
    runtimeContext.guard(req, res, () => { admitted = true; });
    assert.equal(res.statusCode, expected);
    assert.equal(admitted, expected === 200);
  }
  const auth = serverSource.match(/function frostInteractiveAuth\(req, res, next\) \{[^]*?\n\}/);
  assert.ok(auth, 'Actual machine auth guard must be extractable');
  const calls = [];
  const authContext = {
    sessionGuard: require('../lib/sessionGuard'),
    requireAuth: (_req, _res, next) => { calls.push('auth'); next(); },
    requireChatMessageSaveAuth: (_req, _res, next) => { calls.push('chat-auth'); next(); },
    verifyCsrfUnsafe: (_req, _res, next) => { calls.push('csrf'); next(); },
  };
  vm.runInNewContext(auth[0] + '\nthis.guard = frostInteractiveAuth;', authContext);
  for (const [method, requestPath, machine] of [
    ['POST', '/actions/12345678-1234-4234-9234-123456789abc/source', true],
    ['GET', '/actions/12345678-1234-4234-9234-123456789abc/source', false],
    ['POST', '/actions/not-a-uuid/source', false],
    ['POST', '/actions/12345678-1234-4234-9234-123456789abc', false],
    ['POST', '/actions/12345678-1234-4234-9234-123456789abc/cancel', false],
    ['POST', '/boards/private/source', false],
  ]) {
    calls.length = 0;
    authContext.guard({ method, path: requestPath }, {}, () => calls.push('next'));
    assert.deepStrictEqual(calls, machine ? ['next'] : ['auth', 'csrf', 'next']);
  }
  calls.length = 0;
  authContext.guard({ method: 'POST', path: '/conversations/12345678-1234-4234-9234-123456789abc/messages' },
    {}, () => calls.push('next'));
  assert.deepStrictEqual(calls, ['chat-auth', 'csrf', 'next'],
    'chat message saves retain the specialized authenticated guard and CSRF check');
  assert.match(serverSource, /app\.post\('\/api\/frost\/actions\/:id\/source',\s*frostIngestLimiter,\s*requireFrostActionRuntime,\s*createFrostActionSourceHandler\(\{\s*store: dal\.frostActions,\s*workerIdFor: frostActionWorker,\s*logger,/);
  const preview = {
    agent: 'envoy', status: 'preview', title: 'Public data foundations', body: 'A public-source preview.',
    sources: ['https://example.org/report'], approval_required: true, scheduled_at: null, published: false,
  };
  const evidence = {
    runtimeId: 'openclaw', agentId: 'envoy', provider: 'ollama', model: 'qwen3.8:27b-q4_K_M',
    toolCalls: [{ id: 'search-1', name: 'web_search' }],
    toolResults: [{
      toolCallId: 'search-1', toolName: 'web_search', isError: false, text: 'https://example.org/report',
    }],
  };
  const json = JSON.stringify(preview);
  const expectedModel = 'qwen3.8:27b-q4_K_M';
  const credentialedPublicUrl = new URL('https://example.org/report');
  credentialedPublicUrl.username = 'synthetic-preview-test';
  credentialedPublicUrl.password = 'synthetic-not-a-credential';
  assert.strictEqual(normaliseEnvoyPreview(json, evidence, expectedModel).normalization, 'none');
  assert.strictEqual(normaliseEnvoyPreview(` ${json} `, evidence, expectedModel).rawCharacters, json.length + 2);
  assert.strictEqual(normaliseEnvoyPreview(`\`\`\`json\n${json}\n\`\`\``, evidence, expectedModel).normalization, 'single-json-fence');
  for (const missingModel of [undefined, null, '', '   ', ` ${expectedModel}`]) {
    assert.throws(() => normaliseEnvoyPreview(json, evidence, missingModel), /configured model/);
  }
  assert.throws(() => normaliseEnvoyPreview(json, evidence, 'different-model'), /runtime evidence/);
  assert.strictEqual(normaliseEnvoyPreview(json, { ...evidence, model: 'alternate-local-fixture' },
    'alternate-local-fixture').model, 'alternate-local-fixture',
  'a configured replacement is accepted without a hard-coded deployment model');
  for (const text of [
    `outside\n\`\`\`json\n${json}\n\`\`\``, `\`\`\`json\n${json}\n\`\`\`\noutside`,
    `\`\`\`json\n${json}\n\`\`\`\n\`\`\`json\n${json}\n\`\`\``, `${json}\n${json}`,
    json.replace('"agent":"envoy"', '"agent":"atlas","agent":"envoy"'),
    json.replace('"agent":"envoy"', '"agent":"atlas","\\u0061gent":"envoy"'),
    '{malformed}', 'null', '[]', JSON.stringify({ ...preview, extra: true }),
    JSON.stringify({ ...preview, scheduled_at: '2026-10-14' }),
    JSON.stringify({ ...preview, published: true }),
    JSON.stringify({ ...preview, approval_required: false }),
    JSON.stringify({ ...preview, title: 'AI Loop #47' }),
    JSON.stringify({ ...preview, body: 'AI Loop #47: A public-source preview.' }),
    JSON.stringify({ ...preview, body: 'Edition 47: A public-source preview.' }),
    JSON.stringify({ ...preview, body: 'word '.repeat(121) }),
    JSON.stringify({ ...preview, sources: ['https://example.org/unreturned'] }),
    JSON.stringify({ ...preview, sources: ['https://127.0.0.1/report'] }),
    JSON.stringify({ ...preview, sources: [credentialedPublicUrl.toString()] }),
    JSON.stringify({ ...preview, body: 'x'.repeat(1201) }),
    `${' '.repeat(1201)}${json}`, `${json}${' '.repeat(1201)}`,
  ]) assert.throws(() => normaliseEnvoyPreview(text, evidence, expectedModel), /Invalid ENVOY preview/);
  for (const patch of [
    { runtimeId: 'scout' }, { agentId: 'atlas' }, { provider: 'remote' }, { model: 'different' },
    { toolCalls: [] }, { toolCalls: Array(4).fill(evidence.toolCalls[0]) },
    { toolCalls: [{ id: 'search-1', name: 'send' }] }, { toolResults: [] },
    { toolResults: [{ ...evidence.toolResults[0], isError: true }] },
    { toolResults: [{ ...evidence.toolResults[0], toolCallId: 'foreign' }] },
    { toolResults: [{ ...evidence.toolResults[0], text: 'https://example.org/report-unrelated' }] },
  ]) assert.throws(() => normaliseEnvoyPreview(json, { ...evidence, ...patch }, expectedModel), /Invalid ENVOY preview/);
  const nativeSkill = fs.readFileSync(path.join(
    __dirname, '..', 'integrations', 'scout', 'envoy-linkedin', 'SKILL.md',
  ), 'utf8');
  for (const requirement of [
    'name: envoy-linkedin', 'Frost/ENVOY', 'NEXUS-owned',
    'scheduler_post_id', 'ie8whq4cmqira6uf',
  ]) {
    assert.ok(nativeSkill.includes(requirement), `Native skill missing boundary: ${requirement}`);
  }
  assert.ok(!nativeSkill.includes('/home/node/'), 'Scout must not use private OpenClaw filesystem paths');
  assert.ok(nativeSkill.includes('Never export work sources/credentials into private'));
  assert.ok(nativeSkill.includes('Never publish, comment, like, repost, publicly'));
  const now = Date.now();
  const board = {
    slug: 'envoy-linkedin-prompt-drafts', agent_key: 'envoy', checksum: 'a'.repeat(64),
    visibility: 'private', source_path: 'system:sentinel-linkedin-route',
    metadata: {
      producer: 'snfx', action_runtime: 'scout', trust_domain: 'work',
      prompt_route: 'sentinel-linkedin-draft',
    },
  };
  const brief = 'Sentinel prepare a LinkedIn draft. Marker: native-marker-123. Do not publish.';
  const owner = 'fixture-owner';
  const legacyItem = directRequestItem({ owner, brief, markers: requiredMarkers(brief) });
  const prepared = {
    itemId: legacyItem.id, itemLabel: legacyItem.label,
    idempotencyKey: `sentinel-linkedin:${requestIdentity(owner, brief)}`,
    actionPayload: {
      fingerprint: actionFingerprint(board, legacyItem), preview: legacyItem.suggested_action,
      target: legacyItem.target, payload: legacyItem.payload, feedback: {},
      user_comment: 'Direct SENTINEL prompt routed to the ENVOY-owned reversible draft lifecycle.',
    },
  };
  assert.ok(prepared);
  const row = {
    id: '12345678-1234-4234-9234-123456789abc', runtime: 'scout',
    board_slug: board.slug, board_checksum: board.checksum,
    agent_key: 'envoy', item_id: prepared.itemId, item_label: prepared.itemLabel,
    action_payload: prepared.actionPayload, action_type: 'send',
    capability: 'linkedin.scheduler.draft', authorization_mode: 'prepare',
    requested_by: owner, idempotency_key: prepared.idempotencyKey,
    claimed_by: 'scout-fixture', status: 'running',
    requested_at: new Date(now - 1000).toISOString(),
    expires_at: new Date(now + 60000).toISOString(),
    lease_expires_at: new Date(now + 30000).toISOString(),
    source_board_slug: board.slug, source_board_checksum: board.checksum,
    source_agent_key: board.agent_key, source_visibility: board.visibility,
    source_path: board.source_path, source_metadata: board.metadata,
  };
  const context = { runtime: 'scout', workerId: 'scout-fixture', now };
  const source = directActionSource(row, context);
  assert.ok(source);
  assert.ok(!JSON.stringify(source).includes(owner), 'Owner identity must not be exported');
  assert.ok(!Object.hasOwn(source.board, 'body_md'));
  assert.strictEqual(validateDirectEnvoySource(source.action, source, now).candidate.brief, brief);
  assert.ok(directEnvoyWork(source.action, source).instructions.startsWith('ENVOY:'));
  const result = {
    action_id: row.id, board_checksum: row.board_checksum, fingerprint: row.action_payload.fingerprint,
    reviewed_source: true, reviewed_user_comment: true,
    final_preview: 'A bounded draft native-marker-123.',
  };
  assert.strictEqual(validateDirectEnvoyResult(result, source.action, source), result);
  assert.throws(() => validateDirectEnvoyResult({
    ...result, final_preview: 'Missing required marker.',
  }, source.action, source), /required markers/);
  for (const patch of [
    { requested_by: 'foreign-owner' }, { claimed_by: 'foreign-worker' },
    { runtime: 'openclaw' }, { status: 'completed' },
    { expires_at: new Date(now - 1).toISOString() }, { lease_expires_at: 'invalid' },
    { source_board_checksum: 'b'.repeat(64) }, { source_visibility: 'public' },
    { source_agent_key: 'atlas' }, { agent_key: 'atlas' },
    { source_path: 'unapproved-source' }, { source_metadata: { ...board.metadata, trust_domain: 'private' } },
    { source_metadata: { ...board.metadata, producer: 'scout' } },
    { action_type: 'do_now' }, { authorization_mode: 'execute' },
    { item_id: 'changed-id' }, { idempotency_key: 'changed-key' },
    { action_payload: { ...row.action_payload, payload: { ...row.action_payload.payload, brief: 'Changed brief' } } },
    { action_payload: { ...row.action_payload, payload: { ...row.action_payload.payload, required_markers: [] } } },
    { action_payload: { ...row.action_payload, target: { ...row.action_payload.target, mode: 'publish' } } },
    { action_payload: { ...row.action_payload, fingerprint: 'b'.repeat(64) } },
  ]) assert.strictEqual(directActionSource({ ...row, ...patch }, context), null, JSON.stringify(patch));
  for (const changed of [
    { ...source, board: { ...source.board, checksum: 'b'.repeat(64) } },
    { ...source, action: { ...source.action, action_payload: { ...row.action_payload, user_comment: 'changed' } } },
    { ...source, action: { ...source.action, lease_expires_at: new Date(now - 1).toISOString() } },
  ]) assert.throws(() => validateDirectEnvoySource(source.action, changed, now), /changed/);
  let querySeen = false;
  const store = createFrostActionStore(() => ({
    async query(sql, params) {
      assert.deepStrictEqual(params, [row.id, 'scout', 'scout-fixture']);
      for (const guard of ["a.claimed_by = $3", "a.runtime = $2", "a.status = 'running'",
        'a.lease_expires_at > NOW()', 'a.expires_at > NOW()', 'JOIN frost_boards']) assert.ok(sql.includes(guard));
      querySeen = true;
      return { rows: [row] };
    },
  }));
  assert.strictEqual(await store.getClaimedSource(row.id, 'scout', 'scout-fixture'), row);
  assert.ok(querySeen);
  const { PGlite } = require('@electric-sql/pglite');
  const database = new PGlite();
  try {
    await database.exec(`
      CREATE TABLE frost_boards (
        slug TEXT PRIMARY KEY, checksum TEXT, agent_key TEXT, visibility TEXT,
        source_path TEXT, metadata JSONB, body_md TEXT DEFAULT ''
      );
      CREATE TABLE frost_board_actions (
        id UUID PRIMARY KEY, runtime TEXT, claimed_by TEXT, status TEXT,
        expires_at TIMESTAMPTZ, lease_expires_at TIMESTAMPTZ,
        requested_at TIMESTAMPTZ, requested_by TEXT, idempotency_key TEXT,
        board_slug TEXT, board_checksum TEXT, agent_key TEXT,
        item_id TEXT, item_label TEXT, action_payload JSONB,
        action_type TEXT, capability TEXT, authorization_mode TEXT
      );
    `);
    await database.query(
      'INSERT INTO frost_boards (slug,checksum,agent_key,visibility,source_path,metadata) VALUES ($1,$2,$3,$4,$5,$6)',
      [board.slug, board.checksum, board.agent_key, board.visibility,
        board.source_path, JSON.stringify(board.metadata)],
    );
    const columns = ['id', 'runtime', 'claimed_by', 'status', 'expires_at',
      'lease_expires_at', 'requested_at', 'requested_by', 'idempotency_key',
      'board_slug', 'board_checksum', 'agent_key', 'item_id', 'item_label',
      'action_payload', 'action_type', 'capability', 'authorization_mode'];
    await database.query(
      `INSERT INTO frost_board_actions (${columns.join(',')}) VALUES (${columns.map((_key, i) => `$${i + 1}`).join(',')})`,
      columns.map(key => key === 'action_payload' ? JSON.stringify(row[key]) : row[key]),
    );
    const realStore = createFrostActionStore(() => database);
    const current = await realStore.getClaimedSource(row.id, 'scout', 'scout-fixture');
    assert.ok(directActionSource(current, context));
    assert.strictEqual(await realStore.getClaimedSource(row.id, 'openclaw', 'scout-fixture'), null);
    assert.strictEqual(await realStore.getClaimedSource(row.id, 'scout', 'foreign-worker'), null);
    await database.query("UPDATE frost_board_actions SET lease_expires_at = NOW() - INTERVAL '1 second'");
    assert.strictEqual(await realStore.getClaimedSource(row.id, 'scout', 'scout-fixture'), null);
    await database.query("UPDATE frost_board_actions SET lease_expires_at = NOW() + INTERVAL '1 minute', status = 'completed'");
    assert.strictEqual(await realStore.getClaimedSource(row.id, 'scout', 'scout-fixture'), null);
    await database.query("UPDATE frost_board_actions SET status = 'running', expires_at = NOW() - INTERVAL '1 second'");
    assert.strictEqual(await realStore.getClaimedSource(row.id, 'scout', 'scout-fixture'), null);
    await database.query("UPDATE frost_board_actions SET expires_at = NOW() + INTERVAL '1 minute'");
    await database.query('UPDATE frost_boards SET checksum = $1', ['b'.repeat(64)]);
    assert.strictEqual(directActionSource(
      await realStore.getClaimedSource(row.id, 'scout', 'scout-fixture'), context,
    ), null);
  } finally {
    await database.close();
  }
  const loggerCalls = [];
  let handlerRow = row;
  const handler = createFrostActionSourceHandler({
    store: { async getClaimedSource() { return handlerRow; } },
    workerIdFor: value => value === 'scout-fixture' ? value : '',
    logger: { error(...args) { loggerCalls.push(args); } },
  });
  function response() {
    return { statusCode: 200, headers: {}, set(k, v) { this.headers[k] = v; },
      status(code) { this.statusCode = code; return this; }, json(value) { this.body = value; return this; } };
  }
  const req = { params: { id: row.id }, body: { worker_id: 'scout-fixture' }, frostActionRuntime: 'scout' };
  const good = response();
  await handler(req, good);
  assert.strictEqual(good.statusCode, 200);
  assert.strictEqual(good.headers['Cache-Control'], 'no-store');
  assert.deepStrictEqual(good.body, source);
  handlerRow = null;
  const denied = response();
  await handler(req, denied);
  assert.strictEqual(denied.statusCode, 409);
  assert.ok(!Object.hasOwn(denied.body, 'action'));
  const invalid = response();
  await handler({ ...req, params: { id: 'unbounded' } }, invalid);
  assert.strictEqual(invalid.statusCode, 400);
  assert.deepStrictEqual(loggerCalls, []);
  const unavailableHandler = createFrostActionSourceHandler({
    store: { async getClaimedSource() { throw new Error('fixture database unavailable'); } },
    workerIdFor: value => value,
    logger: { error(...args) { loggerCalls.push(args); } },
  });
  const unavailable = response();
  await unavailableHandler(req, unavailable);
  assert.strictEqual(unavailable.statusCode, 500);
  assert.strictEqual(loggerCalls.length, 1);
  assert.ok(!JSON.stringify(unavailable.body).includes('fixture database'));
  console.log('  ok  native direct source: scope, identity, frozen fields, leases, markers and no broad disclosure');
}

async function main() {
  await nativeSourceControls();
  const moduleUrl = pathToFileURL(path.join(
    __dirname, '..', 'integrations', 'scout', 'snfx-board-action-consumer.mjs'
  ));
  const { createScoutBoardActionConsumer, testing } = await import(moduleUrl.href);

  const action = {
    id: '12345678-1234-4234-9234-123456789abc',
    board_slug: 'atlas-linkedin-draft-queue',
    item_id: 'candidate-1',
    item_label: 'Develop candidate 1',
    agent_key: 'atlas',
    runtime: 'scout',
    board_checksum: 'c'.repeat(64),
    action_type: 'send',
    capability: 'linkedin.scheduler.draft',
    authorization_mode: 'prepare',
    action_payload: {
      target: {
        type: 'snfx-linkedin-scheduler',
        mode: 'draft',
        operation: 'linkedin.draft',
      },
      payload: { source_path: 'queue.md', section_key: 'candidate-1',
        brief: 'Develop the approved public-safe learning.', request_id: 'a'.repeat(64), required_markers: [] },
      fingerprint: 'b'.repeat(64),
      user_comment: 'Keep it concise.',
    },
  };
  assert.deepStrictEqual(testing.linkedinDraftInput(action), {
    sourcePath: 'queue.md',
    sectionKey: 'candidate-1',
    brief: 'Develop the approved public-safe learning.',
    requestId: 'a'.repeat(64),
    requiredMarkers: [],
    comment: 'Keep it concise.',
  });
  assert.deepStrictEqual(
    testing.linkedinDraftInput({ ...action, agent_key: 'envoy' }),
    testing.linkedinDraftInput(action),
    'ENVOY develops approved ATLAS source articles as well as work ENVOY candidates',
  );
  assert.strictEqual(testing.linkedinDraftInput({
    ...action, agent_key: 'sentinel',
  }), null, 'SENTINEL must not inherit LinkedIn drafting authority');
  assert.strictEqual(testing.linkedinDraftInput({
    ...action,
    action_payload: {
      ...action.action_payload,
      payload: { source_path: '../queue.md', section_key: 'candidate-1' },
    },
  }), null);

  const originalFetch = global.fetch;
  const calls = [];
  const receiptDirectory = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'scout-board-draft-'));
  const sourceResponse = current => ({ status: 200, ok: true, text: async () => JSON.stringify({
    sourceKind: 'scout-work-board-item',
    board: { checksum: current.board_checksum, metadata: { action_runtime: 'scout', trust_domain: 'work' } },
    action: current,
  }) });
  let claimedAction = action;
  let loseAcknowledgement = true;
  let preparations = 0;
  global.fetch = async (url, init) => {
    const body = JSON.parse(init.body);
    calls.push({ url: String(url), body });
    if (String(url).endsWith('/claim')) {
      return { status: 200, ok: true, text: async () => JSON.stringify({ action: claimedAction }) };
    }
    if (String(url).endsWith('/source')) return sourceResponse(claimedAction);
    assert.strictEqual(body.status, 'completed');
    assert.strictEqual(body.receipt.operation, 'linkedin.draft');
    assert.strictEqual(body.receipt.final_preview, 'Final bounded preview');
    if (loseAcknowledgement) {
      loseAcknowledgement = false;
      return { status: 500, ok: false, text: async () => '{"error":"planted lost acknowledgement"}' };
    }
    return {
      status: 200,
      ok: true,
      text: async () => JSON.stringify({
        action: {
          ...claimedAction,
          status: 'completed',
          receipt: { ...body.receipt, scheduler_post_id: 'post-1' },
        },
      }),
    };
  };
  try {
    claimedAction = { ...action, agent_key: 'envoy' };
    const consumer = createScoutBoardActionConsumer({
      endpoint: 'https://example.test/api/frost/actions',
      token: 'x'.repeat(32),
      receiptDirectory,
      developLinkedinDraft: async input => {
        preparations++;
        assert.deepStrictEqual(input, {
          sourcePath: 'queue.md',
          sectionKey: 'candidate-1',
          brief: 'Develop the approved public-safe learning.',
          requestId: 'a'.repeat(64),
          requiredMarkers: [],
          comment: 'Keep it concise.',
          agent: 'envoy', runtime: 'scout', actionId: action.id, idempotencyKey: action.id,
          publicationScope: 'public-safe', workContextAllowed: true, externalExecution: false,
        });
        return {
          status: 'completed',
          summary: 'Prepared one final preview.',
          finalPreview: 'Final bounded preview',
          title: 'Candidate 1',
          publicationScope: 'public-safe',
          evidence: [{ source_path: 'queue.md', section_key: 'candidate-1' }],
          changes: [],
          validation: ['public-safe final preview prepared'],
        };
      },
    });
    await assert.rejects(consumer.tick(), /acknowledgement returned HTTP 500/);
    assert.strictEqual(preparations, 1);
    calls.length = 0;
    const restarted = createScoutBoardActionConsumer({
      endpoint: 'https://example.test/api/frost/actions', token: 'x'.repeat(32), receiptDirectory,
      developLinkedinDraft: async () => { throw new Error('Replay must not repeat preparation'); },
    });
    const result = await restarted.tick();
    assert.strictEqual(preparations, 1);
    assert.strictEqual(result.action.receipt.scheduler_post_id, 'post-1');
    assert.strictEqual(calls.length, 4);
    assert.strictEqual(result.action.receipt.draft_binding.runtime, 'scout');
    assert.strictEqual(result.action.receipt.draft_binding.agent_id, 'envoy');
    assert.strictEqual(result.action.receipt.draft_binding.board_checksum, action.board_checksum);

    calls.length = 0;
    const markerAction = {
      ...action,
      id: '22345678-1234-4234-9234-123456789abc',
      action_payload: {
        ...action.action_payload,
        payload: {
          source_path: 'sentinel-linkedin-prompts.md',
          section_key: 'sentinel-linkedin:1234',
          brief: 'Keep A016-MARKER in the local preview.',
          request_id: 'a'.repeat(64),
          required_markers: ['A016-MARKER'],
        },
      },
    };
    global.fetch = async (url, init) => {
      const body = JSON.parse(init.body);
      calls.push({ url: String(url), body });
      if (String(url).endsWith('/claim')) {
        return { status: 200, ok: true, text: async () => JSON.stringify({ action: markerAction }) };
      }
      if (String(url).endsWith('/source')) return sourceResponse(markerAction);
      assert.strictEqual(body.status, 'failed');
      assert.deepStrictEqual(body.receipt.errors, ['source_bound_final_preview_required']);
      assert.strictEqual(body.receipt.final_preview, '');
      return { status: 200, ok: true, text: async () => JSON.stringify({ action: body }) };
    };
    const missingMarkerConsumer = createScoutBoardActionConsumer({
      endpoint: 'https://example.test/api/frost/actions',
      token: 'x'.repeat(32),
      receiptDirectory,
      developLinkedinDraft: async input => {
        assert.strictEqual(input.brief, 'Keep A016-MARKER in the local preview.');
        assert.deepStrictEqual(input.requiredMarkers, ['A016-MARKER']);
        return {
          status: 'completed',
          summary: 'Created a preview but lost the marker.',
          finalPreview: 'Preview without the required token.',
        };
      },
    });
    await missingMarkerConsumer.tick();
    assert.strictEqual(calls.length, 4);

    calls.length = 0;
    global.fetch = async (url, init) => {
      const body = JSON.parse(init.body);
      calls.push({ url: String(url), body });
      if (String(url).endsWith('/claim')) {
        return {
          status: 200,
          ok: true,
          text: async () => JSON.stringify({
            action: {
              ...action,
              action_type: 'dismiss',
              authorization_mode: 'feedback',
              action_payload: { feedback: {} },
            },
          }),
        };
      }
      assert.strictEqual(body.status, 'completed');
      assert.strictEqual(body.receipt.operation, 'board.dismiss');
      assert.strictEqual(body.receipt.final_preview, '');
      return { status: 200, ok: true, text: async () => JSON.stringify({ action: body }) };
    };
    const feedback = await consumer.tick();
    assert.strictEqual(feedback.action.receipt.operation, 'board.dismiss');
    assert.strictEqual(calls.length, 2);
  } finally {
    global.fetch = originalFetch;
    fs.rmSync(receiptDirectory, { recursive: true, force: true });
  }

  console.log('Scout board action consumer: 14 checks passed');
}

main().catch(error => {
  console.error(error);
  process.exit(1);
});
