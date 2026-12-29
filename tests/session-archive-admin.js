'use strict';

const assert = require('node:assert/strict');
const { createSessionArchiveAdmin, REVIEW_TTL_MS } = require('../lib/sessionArchiveAdmin');

function nativeState(overrides = {}) {
  return {
    status: 'ready',
    revision: 'native-revision-1',
    safeForLocalSweep: true,
    policy: { completedTaskAfterMs: 3600000, conversationAfterMs: 604800000, archivedRetentionMs: 2592000000 },
    ...overrides,
  };
}

function deferred() {
  let resolve;
  const promise = new Promise(complete => { resolve = complete; });
  return { promise, resolve };
}

async function main() {
  let state = { enabled: false, revision: 'local-1', native: nativeState() };
  const writes = [];
  const editor = createSessionArchiveAdmin({
    readState: async () => structuredClone(state),
    writeEnabled: async enabled => {
      writes.push(enabled);
      state = { ...state, enabled, revision: `local-${writes.length + 1}` };
    },
  });

  const review = await editor.review(true, 'owner', 'session-a');
  assert.equal(writes.length, 0, 'review never changes the setting');
  await assert.rejects(editor.apply(review.reviewId, false, 'owner', 'session-a'),
    error => error.status === 400);
  const applied = await editor.apply(review.reviewId, true, 'owner', 'session-a');
  assert.deepEqual(applied, { enabled: true, verified: true, source: 'admin' });
  assert.deepEqual(writes, [true]);
  await assert.rejects(editor.apply(review.reviewId, true, 'owner', 'session-a'),
    error => error.code === 'SESSION_ARCHIVE_REVIEW_USED');

  state = { enabled: false, revision: 'local-3',
    native: nativeState({ safeForLocalSweep: false }) };
  await assert.rejects(editor.review(true, 'owner', 'session-a'),
    error => error.code === 'SESSION_ARCHIVE_NATIVE_POLICY_UNSAFE');
  state = { ...state, enabled: true, revision: 'local-4' };
  const disableReview = await editor.review(false, 'owner', 'session-a');
  assert.equal((await editor.apply(disableReview.reviewId, true, 'owner', 'session-a')).enabled, false);

  state = { enabled: false, revision: 'local-5', native: nativeState() };
  const staleReview = await editor.review(true, 'owner', 'session-a');
  state = { ...state, revision: 'local-changed' };
  await assert.rejects(editor.apply(staleReview.reviewId, true, 'owner', 'session-a'),
    error => error.code === 'SESSION_ARCHIVE_REVIEW_STALE');
  assert.deepEqual(writes, [true, false], 'stale review never writes');

  const ownedReview = await editor.review(true, 'owner', 'session-a');
  await assert.rejects(editor.apply(ownedReview.reviewId, true, 'other', 'session-a'),
    error => error.code === 'SESSION_ARCHIVE_REVIEW_OWNER');
  assert.deepEqual(writes, [true, false], 'another Admin session cannot apply a review');

  state = { ...state, enabled: true };
  let time = 10;
  const expiring = createSessionArchiveAdmin({
    readState: async () => state,
    writeEnabled: async () => assert.fail('expired review must not write'),
    now: () => time,
  });
  const expiringReview = await expiring.review(false, 'owner', 'session-b');
  time += REVIEW_TTL_MS + 1;
  await assert.rejects(expiring.apply(expiringReview.reviewId, true, 'owner', 'session-b'),
    error => error.code === 'SESSION_ARCHIVE_REVIEW_EXPIRED');

  let concurrentState = { enabled: false, revision: 'concurrent-0', native: nativeState() };
  const firstWriteStarted = deferred();
  const releaseFirstWrite = deferred();
  const concurrentWrites = [];
  let holdFirstWrite = true;
  const concurrentEditor = createSessionArchiveAdmin({
    readState: async () => structuredClone(concurrentState),
    writeEnabled: async enabled => {
      concurrentWrites.push(enabled);
      concurrentState = {
        ...concurrentState,
        enabled,
        revision: `concurrent-${concurrentWrites.length}`,
      };
      if (enabled && holdFirstWrite) {
        holdFirstWrite = false;
        firstWriteStarted.resolve();
        await releaseFirstWrite.promise;
      }
    },
  });
  const enableReview = await concurrentEditor.review(true, 'owner', 'session-c');
  const enableApply = concurrentEditor.apply(enableReview.reviewId, true, 'owner', 'session-c');
  await firstWriteStarted.promise;
  const concurrentDisableReview = await concurrentEditor.review(false, 'owner', 'session-c');
  const disableApply = concurrentEditor.apply(concurrentDisableReview.reviewId, true, 'owner', 'session-c');
  await new Promise(resolve => setImmediate(resolve));
  releaseFirstWrite.resolve();
  const concurrentResults = await Promise.allSettled([enableApply, disableApply]);
  assert.deepEqual(concurrentResults.map(result => result.status), ['fulfilled', 'fulfilled'],
    'overlapping opposite applies must serialize without making the earlier outcome unconfirmed');
  assert.deepEqual(concurrentWrites, [true, false]);
  assert.equal(concurrentState.enabled, false, 'the later reviewed disable remains effective');

  console.log('ok  session archive Admin review is one-use, session-bound, stale-safe, and fail-closed');
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
