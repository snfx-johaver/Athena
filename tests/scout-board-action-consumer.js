'use strict';

const assert = require('assert');
const path = require('path');
const { pathToFileURL } = require('url');

async function main() {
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
    action_type: 'send',
    capability: 'linkedin.scheduler.draft',
    authorization_mode: 'prepare',
    action_payload: {
      target: {
        type: 'snfx-linkedin-scheduler',
        mode: 'draft',
        operation: 'linkedin.draft',
      },
      payload: { source_path: 'queue.md', section_key: 'candidate-1' },
      user_comment: 'Keep it concise.',
    },
  };
  assert.deepStrictEqual(testing.linkedinDraftInput(action), {
    sourcePath: 'queue.md',
    sectionKey: 'candidate-1',
    brief: '',
    requestId: '',
    requiredMarkers: [],
    comment: 'Keep it concise.',
  });
  assert.deepStrictEqual(
    testing.linkedinDraftInput({ ...action, agent_key: 'envoy' }),
    testing.linkedinDraftInput(action),
    'ENVOY owns new drafts; already-frozen ATLAS actions keep their original shape',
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
  let claimedAction = action;
  global.fetch = async (url, init) => {
    const body = JSON.parse(init.body);
    calls.push({ url: String(url), body });
    if (String(url).endsWith('/claim')) {
      return { status: 200, ok: true, text: async () => JSON.stringify({ action: claimedAction }) };
    }
    assert.strictEqual(body.status, 'completed');
    assert.strictEqual(body.receipt.operation, 'linkedin.draft');
    assert.strictEqual(body.receipt.final_preview, 'Final bounded preview');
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
      developLinkedinDraft: async input => {
        assert.deepStrictEqual(input, {
          sourcePath: 'queue.md',
          sectionKey: 'candidate-1',
          brief: '',
          requestId: '',
          requiredMarkers: [],
          comment: 'Keep it concise.',
        });
        return {
          status: 'completed',
          summary: 'Created one scheduler draft.',
          finalPreview: 'Final bounded preview',
          title: 'Candidate 1',
          evidence: [{ source: 'queue.md#candidate-1' }],
          changes: ['scheduler draft created'],
          validation: ['final preview read back'],
        };
      },
    });
    const result = await consumer.tick();
    assert.strictEqual(result.action.receipt.scheduler_post_id, 'post-1');
    assert.strictEqual(calls.length, 2);

    calls.length = 0;
    const markerAction = {
      ...action,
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
      assert.strictEqual(body.status, 'failed');
      assert.deepStrictEqual(body.receipt.errors, ['required_marker_missing']);
      assert.strictEqual(body.receipt.final_preview, '');
      return { status: 200, ok: true, text: async () => JSON.stringify({ action: body }) };
    };
    const missingMarkerConsumer = createScoutBoardActionConsumer({
      endpoint: 'https://example.test/api/frost/actions',
      token: 'x'.repeat(32),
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
    assert.strictEqual(calls.length, 2);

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
  }

  console.log('Scout board action consumer: 14 checks passed');
}

main().catch(error => {
  console.error(error);
  process.exit(1);
});
