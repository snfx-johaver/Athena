'use strict';

const { randomUUID } = require('node:crypto');

const REVIEW_TTL_MS = 5 * 60 * 1000;
const MAX_PENDING_REVIEWS = 32;

function failure(message, status = 400, code = 'SESSION_ARCHIVE_INVALID') {
  return Object.assign(new Error(message), { status, code });
}

function createSessionArchiveAdmin({ readState, writeEnabled, now = Date.now }) {
  if (typeof readState !== 'function' || typeof writeEnabled !== 'function') {
    throw new TypeError('Session archive state and writer are required');
  }
  const pending = new Map();
  // Keep the stale check, write, and readback in one process-local critical section.
  let applies = Promise.resolve();

  function pruneReviews() {
    const time = now();
    for (const [id, review] of pending) {
      if (review.expiresAt <= time) pending.delete(id);
    }
    while (pending.size >= MAX_PENDING_REVIEWS) {
      pending.delete(pending.keys().next().value);
    }
  }

  async function review(enabled, actor, sessionId) {
    if (typeof enabled !== 'boolean') throw failure('Choose whether ATHENA local archiving is on or off.');
    if (typeof actor !== 'string' || !actor || typeof sessionId !== 'string' || !sessionId) {
      throw failure('An authenticated Admin session is required.', 401, 'SESSION_ARCHIVE_ADMIN_REQUIRED');
    }
    const state = await readState();
    if (state.enabled === enabled) throw failure('The selected archive setting is already active.', 409, 'SESSION_ARCHIVE_UNCHANGED');
    if (enabled && (state.native?.status !== 'ready' || state.native.safeForLocalSweep !== true)) {
      throw failure('Cannot enable ATHENA archiving until native cleanup is explicitly in warn/disabled mode and its policy is valid.',
        409, 'SESSION_ARCHIVE_NATIVE_POLICY_UNSAFE');
    }
    pruneReviews();
    const reviewId = randomUUID();
    const expiresAt = now() + REVIEW_TTL_MS;
    pending.set(reviewId, {
      actor,
      sessionId,
      enabled,
      baseEnabled: state.enabled,
      revision: state.revision,
      nativeRevision: state.native?.revision ?? null,
      expiresAt,
    });
    return {
      reviewId,
      expiresAt,
      currentEnabled: state.enabled,
      enabled,
      native: state.native,
    };
  }

  async function apply(reviewId, confirmed, actor, sessionId) {
    if (typeof reviewId !== 'string' || !reviewId) throw failure('A current review is required.');
    if (confirmed !== true) throw failure('Confirm that you reviewed the displayed archive change.');
    const record = pending.get(reviewId);
    pending.delete(reviewId);
    if (!record) throw failure('This review is unavailable or already used. Reload and review again.', 409, 'SESSION_ARCHIVE_REVIEW_USED');
    const operation = applies.catch(() => {}).then(async () => {
      if (record.actor !== actor || record.sessionId !== sessionId) {
        throw failure('This review belongs to a different Admin session.', 403, 'SESSION_ARCHIVE_REVIEW_OWNER');
      }
      if (record.expiresAt <= now()) {
        throw failure('This review expired. Reload and review again.', 409, 'SESSION_ARCHIVE_REVIEW_EXPIRED');
      }

      const current = await readState();
      if (current.revision !== record.revision || current.enabled !== record.baseEnabled) {
        throw failure('Archive settings changed after review. Reload and review the current values.', 409,
          'SESSION_ARCHIVE_REVIEW_STALE');
      }
      if (record.enabled && (current.native?.status !== 'ready'
        || current.native.safeForLocalSweep !== true
        || (current.native.revision ?? null) !== record.nativeRevision)) {
        throw failure('Native cleanup policy is no longer qualified. No archive setting was changed.', 409,
          'SESSION_ARCHIVE_NATIVE_POLICY_UNSAFE');
      }

      try {
        await writeEnabled(record.enabled, actor);
        const after = await readState();
        if (after.enabled !== record.enabled) {
          throw failure('Archive setting was saved but its readback did not match. Reload status before changing it again.',
            503, 'SESSION_ARCHIVE_READBACK_MISMATCH');
        }
        return { enabled: after.enabled, verified: true, source: 'admin' };
      } catch (error) {
        if (error?.code?.startsWith('SESSION_ARCHIVE_')) throw error;
        throw failure('Archive setting save was attempted but could not be confirmed. Reload status before reviewing again.',
          503, 'SESSION_ARCHIVE_OUTCOME_UNKNOWN');
      }
    });
    applies = operation.then(() => undefined, () => undefined);
    return operation;
  }

  return Object.freeze({ review, apply });
}

module.exports = { createSessionArchiveAdmin, REVIEW_TTL_MS };
