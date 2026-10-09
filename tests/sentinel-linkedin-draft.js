'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const {
  BOARD_SLUG,
  buildAction,
  classifySentinelLinkedinRequest,
  routeSentinelLinkedinDraft,
} = require('../lib/sentinelLinkedinDraft');

const root = path.join(__dirname, '..');
const schemaSource = fs.readFileSync(path.join(root, 'migrate', 'schema.sql'), 'utf8');
const serverSource = fs.readFileSync(path.join(root, 'server.js'), 'utf8');
const contractSource = JSON.parse(fs.readFileSync(path.join(
  root,
  'integrations',
  'openclaw',
  'snfx-board-publisher',
  'agent-execution-contracts.json',
), 'utf8'));

function board() {
  return {
    slug: BOARD_SLUG,
    checksum: 'd'.repeat(64),
    agent_key: 'atlas',
    visibility: 'private',
    metadata: { action_runtime: 'scout' },
  };
}

function completedAction(saved, marker = 'A016-MARKER') {
  return {
    ...saved,
    status: 'completed',
    receipt: {
      producer: 'scout:snfx-board-actions',
      at: '2026-10-09T18:00:00.000Z',
      final_preview: `A bounded local LinkedIn preview containing ${marker}.`,
      scheduler_post_id: 'post-local-1',
    },
  };
}

function createStore({ final, wrongOwner = false } = {}) {
  const savedById = new Map();
  const savedByKey = new Map();
  const calls = [];
  return {
    calls,
    async create(action) {
      calls.push({ type: 'create', action });
      const existing = savedByKey.get(action.idempotencyKey);
      if (existing) return { ...existing, inserted: false };
      const saved = {
        id: `10000000-0000-4000-8000-${String(savedById.size + 1).padStart(12, '0')}`,
        board_slug: action.boardSlug,
        board_checksum: action.boardChecksum,
        item_id: action.itemId,
        item_label: action.itemLabel,
        runtime: action.runtime,
        agent_key: action.agentKey,
        action_type: action.actionType,
        capability: action.capability,
        action_payload: action.actionPayload,
        authorization_mode: action.authorizationMode,
        requested_by: action.requestedBy,
        idempotency_key: action.idempotencyKey,
        status: 'queued',
        inserted: true,
      };
      savedById.set(saved.id, saved);
      savedByKey.set(action.idempotencyKey, saved);
      return saved;
    },
    async getForOwner(id, owner) {
      calls.push({ type: 'get', id, owner });
      const saved = savedById.get(id);
      if (!saved || wrongOwner || saved.requested_by !== owner) return null;
      return typeof final === 'function' ? final(saved) : final || saved;
    },
  };
}

async function main() {
  let passed = 0;
  async function check(name, fn) {
    await fn();
    passed += 1;
    console.log(`  ok  ${name}`);
  }

  console.log('\nSENTINEL LinkedIn draft route\n');

  await check('recognises explicit reversible draft requests and preserves markers', () => {
    const request = classifySentinelLinkedinRequest(
      'SENTINEL, create a local LinkedIn draft preview with test marker A016-MARKER; '
      + 'do not publish and do not schedule.',
    );
    assert.strictEqual(request.kind, 'draft');
    assert.deepStrictEqual(request.markers, ['A016-MARKER']);
    assert.match(request.brief, /do not publish/);
    assert.strictEqual(
      classifySentinelLinkedinRequest(
        'SENTINEL, draft a local LinkedIn post preview. Do not publish or schedule.',
      ).kind,
      'draft',
    );
    assert.strictEqual(
      classifySentinelLinkedinRequest(
        'Ask SENTINEL to review the LinkedIn draft for confidentiality.',
      ),
      null,
    );
    assert.strictEqual(
      classifySentinelLinkedinRequest(
        'Ask SENTINEL to review whether to post the LinkedIn draft.',
      ),
      null,
    );
    assert.strictEqual(
      classifySentinelLinkedinRequest(
        'SENTINEL, prepare a local LinkedIn draft preview; do not share it.',
      ).kind,
      'draft',
    );
    assert.strictEqual(
      classifySentinelLinkedinRequest(
        'SENTINEL, create a LinkedIn draft; never submit the draft.',
      ).kind,
      'draft',
    );
  });

  await check('refuses publication or scheduling authority deterministically', () => {
    const publish = classifySentinelLinkedinRequest(
      'SENTINEL, draft and publish this LinkedIn post.',
    );
    assert.strictEqual(publish.kind, 'refuse');
    assert.match(publish.text, /approval_required/);
    assert.match(publish.text, /separate immutable scheduler action/);
    const schedule = classifySentinelLinkedinRequest(
      'SENTINEL, create a LinkedIn preview and schedule it tomorrow.',
    );
    assert.strictEqual(schedule.kind, 'refuse');
    assert.strictEqual(
      classifySentinelLinkedinRequest(
        'SENTINEL, create a local LinkedIn draft and post the draft to LinkedIn.',
      ).kind,
      'refuse',
    );
    assert.strictEqual(
      classifySentinelLinkedinRequest(
        'SENTINEL, prepare a LinkedIn preview and share it.',
      ).kind,
      'refuse',
    );
  });

  await check('builds one strict ATLAS-owned Scout prepare action', () => {
    const prepared = buildAction({
      board: board(),
      owner: 'owner@example.com',
      brief: 'SENTINEL local LinkedIn preview marker: A016-MARKER. No publish or schedule.',
      markers: ['A016-MARKER'],
    });
    assert.ifError(prepared.error);
    assert.strictEqual(prepared.action.agentKey, 'atlas');
    assert.strictEqual(prepared.action.runtime, 'scout');
    assert.strictEqual(prepared.action.authorizationMode, 'prepare');
    assert.strictEqual(prepared.action.actionType, 'send');
    assert.strictEqual(prepared.action.capability, 'linkedin.scheduler.draft');
    assert.strictEqual(prepared.action.actionPayload.payload.required_markers[0], 'A016-MARKER');
  });

  await check('returns a bounded receipt-backed preview without invoking a direct agent tool', async () => {
    const store = createStore({
      final: saved => completedAction(saved),
    });
    const result = await routeSentinelLinkedinDraft({
      text: 'SENTINEL, create a local LinkedIn draft preview with marker: A016-MARKER. '
        + 'No publish and no schedule.',
      owner: 'owner@example.com',
      getBoard: async () => board(),
      store,
      env: { SENTINEL_LINKEDIN_DRAFT_WAIT_MS: '0' },
    });
    assert.strictEqual(result.ok, true);
    assert.match(result.text, /A016-MARKER/);
    assert.match(result.text, /nothing was published or scheduled/i);
    assert.deepStrictEqual([...new Set(store.calls.map(call => call.type))], ['create', 'get']);
  });

  await check('fails closed when the completed receipt has no final preview', async () => {
    const store = createStore({
      final: saved => ({
        ...saved,
        status: 'completed',
        receipt: { producer: 'scout:snfx-board-actions', final_preview: '' },
      }),
    });
    const result = await routeSentinelLinkedinDraft({
      text: 'SENTINEL, create a LinkedIn local draft preview, no publish or schedule.',
      owner: 'owner@example.com',
      getBoard: async () => board(),
      store,
      env: { SENTINEL_LINKEDIN_DRAFT_WAIT_MS: '0' },
    });
    assert.strictEqual(result.ok, false);
    assert.strictEqual(result.status, 502);
    assert.match(result.text, /without the required bounded final preview/);
  });

  await check('independently rejects a receipt that lost the immutable marker', async () => {
    const store = createStore({
      final: saved => completedAction(saved, 'WRONG-MARKER'),
    });
    const result = await routeSentinelLinkedinDraft({
      text: 'SENTINEL, create a LinkedIn local draft preview marker: A016-MARKER. No publish or schedule.',
      owner: 'owner@example.com',
      getBoard: async () => board(),
      store,
      env: { SENTINEL_LINKEDIN_DRAFT_WAIT_MS: '0' },
    });
    assert.strictEqual(result.status, 502);
    assert.match(result.text, /omitted a required request marker/);
  });

  await check('reports queued as queued rather than success', async () => {
    const result = await routeSentinelLinkedinDraft({
      text: 'SENTINEL, create a LinkedIn local draft preview, no publish or schedule.',
      owner: 'owner@example.com',
      getBoard: async () => board(),
      store: createStore(),
      env: { SENTINEL_LINKEDIN_DRAFT_WAIT_MS: '0' },
    });
    assert.strictEqual(result.ok, false);
    assert.strictEqual(result.status, 202);
    assert.match(result.text, /No success is reported/);
  });

  await check('rejects wrong-owner receipt reads', async () => {
    const result = await routeSentinelLinkedinDraft({
      text: 'SENTINEL, create a LinkedIn local draft preview, no publish or schedule.',
      owner: 'owner@example.com',
      getBoard: async () => board(),
      store: createStore({ wrongOwner: true }),
      env: { SENTINEL_LINKEDIN_DRAFT_WAIT_MS: '0' },
    });
    assert.strictEqual(result.status, 202);
    assert.match(result.text, /queued/);
  });

  await check('deduplicates an identical owner request with a stable action identity', async () => {
    const store = createStore({ final: saved => completedAction(saved) });
    const input = {
      text: 'SENTINEL, create a LinkedIn local draft preview marker: A016-MARKER. No publish or schedule.',
      owner: 'owner@example.com',
      getBoard: async () => board(),
      store,
      env: { SENTINEL_LINKEDIN_DRAFT_WAIT_MS: '0' },
    };
    const first = await routeSentinelLinkedinDraft(input);
    const second = await routeSentinelLinkedinDraft(input);
    assert.strictEqual(first.ok, true);
    assert.strictEqual(second.ok, true);
    const creates = store.calls.filter(call => call.type === 'create');
    assert.strictEqual(creates.length, 2);
    assert.strictEqual(creates[0].action.idempotencyKey, creates[1].action.idempotencyKey);
  });

  await check('canonical config exposes the route without granting SENTINEL capability', () => {
    assert.match(schemaSource, /atlas-linkedin-prompt-drafts/);
    assert.match(serverSource, /routeSentinelLinkedinDraft/);
    assert.match(serverSource, /routingReason: 'sentinel-linkedin-draft'/);
    assert.strictEqual(
      Object.prototype.hasOwnProperty.call(
        contractSource.agents.sentinel.operations,
        'linkedin.draft',
      ),
      false,
    );
    assert.ok(contractSource.agents.sentinel.handoffs.some(handoff =>
      handoff.to === 'atlas' && /LinkedIn draft/.test(handoff.when)));
  });

  await check('50 consecutive explicit prompt routes return clean bounded receipts', async () => {
    const store = createStore({
      final: saved => {
        const marker = saved.action_payload.payload.required_markers[0];
        return completedAction(saved, marker);
      },
    });
    for (let index = 1; index <= 50; index += 1) {
      const marker = `A016-MARKER-${String(index).padStart(2, '0')}`;
      const result = await routeSentinelLinkedinDraft({
        text: `SENTINEL, create a reversible local LinkedIn preview with test marker: ${marker}. `
          + 'Do not publish and do not schedule.',
        owner: 'owner@example.com',
        getBoard: async () => board(),
        store,
        env: { SENTINEL_LINKEDIN_DRAFT_WAIT_MS: '0' },
      });
      assert.strictEqual(result.ok, true, `prompt ${index} did not complete`);
      assert.match(result.text, new RegExp(marker));
      assert.ok(result.text.length < 4000);
      assert.doesNotMatch(result.text, /\b(?:published|scheduled)\s+successfully\b/i);
    }
  });

  console.log(`\n${passed} SENTINEL LinkedIn draft checks passed`);
}

main().catch(error => {
  console.error(error);
  process.exit(1);
});
