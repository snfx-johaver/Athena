'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const {
  BOARD_SLUG,
  buildAction,
  classifySentinelLinkedinRequest,
  failedRouteResponse,
  responseMetadata,
  routeSentinelLinkedinDraft: routeDraft,
} = require('../lib/sentinelLinkedinDraft');

const routeSentinelLinkedinDraft = input => routeDraft({
  ...input, env: { FROST_ENVOY_DRAFT_TRANSPORT_READY: 'true', ...input.env },
});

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
    agent_key: 'envoy',
    visibility: 'private',
    source_path: 'system:sentinel-linkedin-route',
    metadata: { producer: 'snfx', prompt_route: 'sentinel-linkedin-draft',
      action_runtime: 'openclaw', trust_domain: 'private' },
  };
}

function completedAction(saved, marker = 'A016-MARKER') {
  return {
    ...saved,
    status: 'completed',
    receipt: {
      producer: 'snfx-board-publisher',
      at: '2026-10-09T18:00:00.000Z',
      final_preview: `A bounded local LinkedIn preview containing ${marker}.`,
      scheduler_post_id: 'post-local-1',
      scheduler_draft: { status: 'draft', scheduled_at: null, readback_verified: true },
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
    for (const verb of ['post', 'share', 'send', 'submit']) {
      assert.strictEqual(
        classifySentinelLinkedinRequest(
          `SENTINEL, create a local LinkedIn draft preview; do not ${verb} to LinkedIn.`,
        ).kind,
        'draft',
        `direct ${verb} prohibition must preserve the local draft route`,
      );
    }
    assert.strictEqual(
      classifySentinelLinkedinRequest(
        'SENTINEL please create a local LinkedIn preview; do not post or share to LinkedIn.',
      ).kind,
      'draft',
    );
  });

  await check('classifies publication or scheduling requests without claiming approval', () => {
    const publish = classifySentinelLinkedinRequest(
      'SENTINEL, draft and publish this LinkedIn post.',
    );
    assert.strictEqual(publish.kind, 'draft');
    assert.strictEqual(publish.externalRequested, true);
    const schedule = classifySentinelLinkedinRequest(
      'SENTINEL, create a LinkedIn preview and schedule it tomorrow.',
    );
    assert.strictEqual(schedule.externalRequested, true);
    assert.strictEqual(
      classifySentinelLinkedinRequest(
        'SENTINEL, create a local LinkedIn draft and post the draft to LinkedIn.',
      ).externalRequested,
      true,
    );
    assert.strictEqual(
      classifySentinelLinkedinRequest(
        'SENTINEL, prepare a LinkedIn preview and share it.',
      ).externalRequested,
      true,
    );
    const padded = `SENTINEL, create a local LinkedIn draft preview. ${'context '.repeat(450)}`
      + 'Then publish it to LinkedIn.';
    assert.ok(padded.length > 3000);
    assert.strictEqual(classifySentinelLinkedinRequest(padded).externalRequested, true);
    for (const prompt of [
      'SENTINEL, create a LinkedIn draft preview and upload it to LinkedIn.',
      'SENTINEL, create a LinkedIn draft preview and put it on LinkedIn.',
      'SENTINEL, create a LinkedIn draft preview and make it public.',
      'SENTINEL, create a LinkedIn draft preview and release it.',
      'SENTINEL, create a LinkedIn draft preview and go publish it.',
      'SENTINEL, create a LinkedIn draft preview and I want you to publish it.',
      'SENTINEL, create a LinkedIn draft preview; immediately publish it.',
      'SENTINEL, create a LinkedIn draft preview and could you publish it.',
    ]) {
      assert.strictEqual(classifySentinelLinkedinRequest(prompt).externalRequested, true, prompt);
    }
    for (const prompt of [
      'SENTINEL, draft a LinkedIn preview and explain how I could publish it later.',
      'SENTINEL, create a LinkedIn draft; tell me what publishing would involve.',
      'SENTINEL, create a LinkedIn preview and explain how I could post it.',
    ]) {
      assert.strictEqual(classifySentinelLinkedinRequest(prompt).externalRequested, false, prompt);
    }
  });

  await check('does not create drafts for advisory or explanatory prompts', () => {
    assert.strictEqual(
      classifySentinelLinkedinRequest(
        'SENTINEL, advise me whether I should create a local LinkedIn draft preview.',
      ),
      null,
    );
    assert.strictEqual(
      classifySentinelLinkedinRequest(
        'SENTINEL, explain how to create a local LinkedIn draft preview.',
      ),
      null,
    );
    assert.strictEqual(
      classifySentinelLinkedinRequest(
        'Ask SENTINEL whether creating a local LinkedIn draft preview is appropriate.',
      ),
      null,
    );
    assert.strictEqual(
      classifySentinelLinkedinRequest(
        'SENTINEL, create an explanation of how to draft a LinkedIn preview.',
      ),
      null,
    );
    assert.strictEqual(
      classifySentinelLinkedinRequest(
        'SENTINEL, create a guide explaining how to prepare a LinkedIn draft preview.',
      ),
      null,
    );
    assert.strictEqual(
      classifySentinelLinkedinRequest('How do I ask SENTINEL to draft a LinkedIn post?'),
      null,
    );
    assert.strictEqual(
      classifySentinelLinkedinRequest('Can SENTINEL draft a LinkedIn preview?'),
      null,
    );
    assert.strictEqual(
      classifySentinelLinkedinRequest(
        'Please explain: SENTINEL, create a LinkedIn draft preview.',
      ),
      null,
    );
  });

  await check('default-off readiness refuses missing, false and malformed flags before reads or queueing', async () => {
    for (const flag of [undefined, 'false', 'TRUE', '1', true, 'invalid']) {
      const store = createStore();
      const result = await routeDraft({
        text: 'ENVOY, create a private LinkedIn draft.',
        owner: 'fixture-owner',
        getBoard: async () => { throw new Error('unready transport must not reach the board'); },
        store, env: { FROST_ENVOY_DRAFT_TRANSPORT_READY: flag },
      });
      assert.equal(result.status, 503);
      assert.match(result.text, /unavailable.*No request was queued/);
      assert.deepEqual(store.calls, []);
    }
  });

  await check('builds one strict ENVOY-owned OpenClaw prepare action', () => {
    const prepared = buildAction({
      board: board(),
      owner: 'owner@example.com',
      brief: 'SENTINEL local LinkedIn preview marker: A016-MARKER. No publish or schedule.',
      markers: ['A016-MARKER'],
    });
    assert.ifError(prepared.error);
    assert.strictEqual(prepared.action.agentKey, 'envoy');
    assert.strictEqual(prepared.action.runtime, 'openclaw');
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

  await check('creates only the local draft when external submission is requested', async () => {
    const store = createStore({
      final: saved => completedAction(saved),
    });
    const result = await routeSentinelLinkedinDraft({
      text: 'SENTINEL, create a local LinkedIn draft preview with marker: A016-MARKER, '
        + 'then publish it to LinkedIn.',
      owner: 'owner@example.com',
      getBoard: async () => board(),
      store,
      env: { SENTINEL_LINKEDIN_DRAFT_WAIT_MS: '0' },
    });
    assert.strictEqual(result.ok, true);
    assert.deepStrictEqual(result.externalAction, {
      status: 'unavailable',
      reason: 'no_authorized_linkedin_publish_or_schedule_action',
    });
    assert.match(result.text, /External action: unavailable/);
    assert.match(result.text, /No approval was requested/);
    assert.doesNotMatch(result.text, /approval_required/);
    const creates = store.calls.filter(call => call.type === 'create');
    assert.strictEqual(creates.length, 1);
    assert.strictEqual(creates[0].action.capability, 'linkedin.scheduler.draft');
    assert.strictEqual(creates[0].action.authorizationMode, 'prepare');
    assert.deepStrictEqual(responseMetadata(result), {
      external_action: {
        status: 'unavailable',
        reason: 'no_authorized_linkedin_publish_or_schedule_action',
      },
    });
    assert.match(
      serverSource,
      /sentinelLinkedinResponseMetadata\(sentinelLinkedin\)[\s\S]*?snfx: sentinelMetadata/,
    );
  });

  await check('emits the no-authority metadata for every handled external outcome', async () => {
    const prompt = 'SENTINEL, create a local LinkedIn draft preview with marker: A016-MARKER, '
      + 'then publish it to LinkedIn.';
    const expectedMetadata = {
      external_action: {
        status: 'unavailable',
        reason: 'no_authorized_linkedin_publish_or_schedule_action',
      },
    };
    const cases = [
      {
        name: 'board unavailable',
        input: {
          getBoard: async () => null,
          store: createStore(),
        },
      },
      {
        name: 'idempotency conflict',
        input: {
          getBoard: async () => board(),
          store: {
            async create() {
              return {
                id: 'conflict',
                board_slug: BOARD_SLUG,
                item_id: 'different-scope',
                action_type: 'send',
                action_payload: { fingerprint: 'different' },
              };
            },
          },
        },
      },
      {
        name: 'queued',
        input: {
          getBoard: async () => board(),
          store: createStore(),
        },
      },
      {
        name: 'failed lifecycle',
        input: {
          getBoard: async () => board(),
          store: createStore({
            final: saved => ({
              ...saved,
              status: 'failed',
              error: 'draft adapter failed',
            }),
          }),
        },
      },
      {
        name: 'missing preview',
        input: {
          getBoard: async () => board(),
          store: createStore({
            final: saved => ({
              ...saved,
              status: 'completed',
              receipt: { producer: 'scout:snfx-board-actions', final_preview: '' },
            }),
          }),
        },
      },
      {
        name: 'missing marker',
        input: {
          getBoard: async () => board(),
          store: createStore({
            final: saved => completedAction(saved, 'WRONG-MARKER'),
          }),
        },
      },
      {
        name: 'completed',
        input: {
          getBoard: async () => board(),
          store: createStore({
            final: saved => completedAction(saved),
          }),
        },
      },
      {
        name: 'runtime exception fallback',
        directResult: failedRouteResponse(prompt),
      },
    ];
    for (const testCase of cases) {
      const result = testCase.directResult || await routeSentinelLinkedinDraft({
          text: prompt,
          owner: 'owner@example.com',
          env: { SENTINEL_LINKEDIN_DRAFT_WAIT_MS: '0' },
          ...testCase.input,
        });
      assert.deepStrictEqual(responseMetadata(result), expectedMetadata, testCase.name);
      assert.match(result.text, /External action: unavailable/, testCase.name);
      assert.doesNotMatch(result.text, /approval_required/, testCase.name);
    }
    const draftOnly = await routeSentinelLinkedinDraft({
      text: 'SENTINEL, create a local LinkedIn draft preview with marker: A016-MARKER.',
      owner: 'owner@example.com',
      getBoard: async () => board(),
      store: createStore({ final: saved => completedAction(saved) }),
      env: { SENTINEL_LINKEDIN_DRAFT_WAIT_MS: '0' },
    });
    assert.strictEqual(responseMetadata(draftOnly), null);
    assert.strictEqual(draftOnly.externalAction, undefined);
    assert.strictEqual(
      responseMetadata(failedRouteResponse(
        'SENTINEL, create a local LinkedIn draft preview.',
      )),
      null,
    );
    assert.match(
      serverSource,
      /return sentinelLinkedinFailedRouteResponse\(text\);/,
    );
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

  await check('the draft contract retains its route without reseeding instance boards or granting SENTINEL capability', () => {
    assert.strictEqual(BOARD_SLUG, 'envoy-linkedin-prompt-drafts');
    assert.doesNotMatch(schemaSource, /INSERT INTO frost_boards/,
      'startup must not manufacture or replace instance-owned draft boards');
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
      handoff.to === 'grid' && /queued.*remediation task/.test(handoff.when)));
    assert.strictEqual(contractSource.agents.atlas.operations['linkedin.draft'], undefined);
    assert.strictEqual(
      contractSource.agents.envoy.operations['linkedin.draft'].approval,
      'prepare',
    );
  });

  await check('new prompt routing rejects ATLAS and an unverified OpenClaw write route', async () => {
    for (const invalidBoard of [
      { ...board(), agent_key: 'atlas' },
      { ...board(), metadata: { action_runtime: 'openclaw' } },
      { ...board(), metadata: {} },
      { ...board(), visibility: 'public' },
    ]) {
      const store = createStore();
      const result = await routeSentinelLinkedinDraft({
        text: 'SENTINEL, create a local LinkedIn draft preview.',
        owner: 'owner@example.com',
        getBoard: async () => invalidBoard,
        store,
      });
      assert.strictEqual(result.status, 503);
      assert.deepStrictEqual(store.calls, []);
    }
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
