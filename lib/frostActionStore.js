'use strict';

const { currentActionSource } = require('./frostActionSource');
const { validateDraftReceipt, validateScoutDraftReceipt } = require('./envoyDraftContract');

function createFrostActionStore(getPool) {
  return {
    async listPrivateDraftEvidence(requestedBy, { details = false } = {}) {
      if (typeof requestedBy !== 'string' || !requestedBy.trim()) {
        throw new Error('Authenticated draft owner required');
      }
      const { rows } = await getPool().query(
        `SELECT p.id, p.updated_at${details ? `,
           p.metadata->>'title' AS title, p.status, a.id AS action_id,
           a.completed_at AS prepared_at` : ''}
         FROM social_posts p
         JOIN social_users u ON u.id = p.user_id
         JOIN frost_board_actions a ON p.idempotency_key = 'frost-action:' || a.id::text
         JOIN frost_boards b ON b.slug = a.board_slug
         WHERE u.session_username = $1 AND a.requested_by = $1
           AND a.agent_key = 'envoy' AND a.runtime = 'openclaw'
           AND a.status = 'completed' AND a.action_type = 'send'
           AND a.capability = 'linkedin.scheduler.draft'
           AND b.agent_key = 'envoy' AND b.visibility = 'private'
           AND b.metadata->>'trust_domain' = 'private'
           AND b.metadata->>'action_runtime' = 'openclaw'
           AND p.metadata->>'frostActionId' = a.id::text
           AND p.metadata->>'runtime' = 'openclaw'
           AND p.metadata->>'trust_domain' = 'private'
           AND p.status = 'draft' AND p.scheduled_at IS NULL
           AND p.platforms = ARRAY['linkedin']::text[]
         ORDER BY p.updated_at DESC, p.id LIMIT ${details ? 101 : 100}`,
        [requestedBy],
      );
      return rows;
    },

    async create(action) {
      const { rows } = await getPool().query(
        `INSERT INTO frost_board_actions
          (board_slug, board_checksum, item_id, item_label, runtime, agent_key,
           action_type, capability, action_payload, authorization_mode,
           requested_by, idempotency_key, status, not_before, expires_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,'queued',$13,$14)
         ON CONFLICT (requested_by, idempotency_key) DO UPDATE
           SET idempotency_key = EXCLUDED.idempotency_key
         RETURNING *, (xmax = 0) AS inserted`,
        [
          action.boardSlug, action.boardChecksum, action.itemId, action.itemLabel,
          action.runtime, action.agentKey, action.actionType, action.capability,
          JSON.stringify(action.actionPayload), action.authorizationMode,
          action.requestedBy, action.idempotencyKey, action.notBefore, action.expiresAt,
        ]
      );
      return rows[0];
    },

    async listForOwner(requestedBy, { boardSlug, limit = 200 } = {}) {
      const params = [requestedBy];
      let where = 'requested_by = $1';
      if (boardSlug) {
        params.push(boardSlug);
        where += ` AND board_slug = $${params.length}`;
      }
      const latestParams = params.slice();
      params.push(Math.min(Math.max(parseInt(limit, 10) || 200, 1), 500));
      const recent = await getPool().query(
        `SELECT * FROM frost_board_actions WHERE ${where}
         ORDER BY requested_at DESC, id DESC LIMIT $${params.length}`,
        params
      );
      // Existing audit rows are the canonical source of truth. Selecting the
      // newest row for every stable item keeps dispositions durable without a
      // migration or backfill, while the separate recent query stays bounded.
      // Run this second so an acknowledgement concurrent with the audit query
      // cannot be overwritten by an older snapshot during the merge below.
      const latest = await getPool().query(
        `SELECT DISTINCT ON (board_slug, item_id) *
         FROM frost_board_actions WHERE ${where}
         ORDER BY board_slug, item_id, requested_at DESC, id DESC`,
        latestParams
      );
      const byId = new Map();
      for (const row of [...recent.rows, ...latest.rows]) byId.set(String(row.id), row);
      return [...byId.values()].sort(
        (a, b) => new Date(b.requested_at).getTime() - new Date(a.requested_at).getTime()
          || String(b.id).localeCompare(String(a.id))
      );
    },

    async getForOwner(id, requestedBy) {
      const { rows } = await getPool().query(
        `SELECT * FROM frost_board_actions WHERE id = $1 AND requested_by = $2`,
        [id, requestedBy]
      );
      return rows[0] || null;
    },

    async getClaimedSource(id, runtime, workerId) {
      const { rows } = await getPool().query(
        `SELECT a.*, b.slug AS source_board_slug,
                b.checksum AS source_board_checksum,
                b.agent_key AS source_agent_key,
                b.visibility AS source_visibility,
                b.source_path AS source_path,
                b.body_md AS source_body_md,
                b.metadata AS source_metadata
         FROM frost_board_actions a
         JOIN frost_boards b ON b.slug = a.board_slug
         WHERE a.id = $1 AND a.runtime = $2 AND a.claimed_by = $3
           AND a.board_slug NOT IN ('openclaw-envoy-presentation-social-engagement', 'envoy-social-engagement',
             'openclaw-nexus-presentation-communication')
           AND a.status = 'running' AND a.lease_expires_at > NOW()
           AND a.expires_at > NOW()`,
        [id, runtime, workerId],
      );
      return rows[0] || null;
    },

    async claim(runtime, workerId, leaseSeconds = 120) {
      const client = await getPool().connect();
      try {
        await client.query('BEGIN');
        const { rows } = await client.query(
          `SELECT id FROM frost_board_actions
           WHERE runtime = $1
             AND board_slug NOT IN ('openclaw-envoy-presentation-social-engagement', 'envoy-social-engagement',
               'openclaw-nexus-presentation-communication')
             AND (capability <> 'linkedin.scheduler.draft' OR $1 <> 'scout' OR EXISTS (
               SELECT 1 FROM frost_boards b
               WHERE b.slug = frost_board_actions.board_slug
                 AND b.checksum = frost_board_actions.board_checksum
                 AND b.agent_key IN ('atlas', 'envoy')
                 AND b.visibility = 'private'
                 AND b.metadata->>'producer' = 'scout'
                 AND b.metadata->>'action_runtime' = 'scout'
                 AND b.metadata->>'trust_domain' = 'work'
             ))
             AND status = 'queued' AND not_before <= NOW()
             AND GREATEST(updated_at, not_before) > NOW() - INTERVAL '30 minutes'
             AND expires_at > NOW()
           ORDER BY requested_at ASC
           FOR UPDATE SKIP LOCKED
           LIMIT 1`,
          [runtime]
        );
        if (!rows[0]) {
          await client.query('COMMIT');
          return null;
        }
        const claimed = await client.query(
          `UPDATE frost_board_actions
           SET status = 'running', claimed_by = $2, claimed_at = NOW(),
               lease_expires_at = NOW() + ($3 * INTERVAL '1 second'),
               claim_count = claim_count + 1, updated_at = NOW()
           WHERE id = $1
           RETURNING *`,
          [rows[0].id, workerId, Math.min(Math.max(parseInt(leaseSeconds, 10) || 120, 30), 900)]
        );
        await client.query('COMMIT');
        return claimed.rows[0];
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      } finally {
        client.release();
      }
    },

    async recoverStaleActions() {
      const { rows } = await getPool().query(
        `WITH stale AS (
           SELECT id FROM frost_board_actions
           WHERE status IN ('queued', 'running')
             AND GREATEST(updated_at, not_before) <= NOW() - INTERVAL '30 minutes'
             AND (status = 'queued' OR lease_expires_at IS NULL OR lease_expires_at <= NOW())
           ORDER BY updated_at, id
           LIMIT 100 FOR UPDATE SKIP LOCKED
         )
         UPDATE frost_board_actions a
         SET status = 'failed',
             error = CASE WHEN a.status = 'queued'
               THEN 'Action was not dispatched within 30 minutes of becoming due. Nothing was replayed.'
               ELSE 'Execution lease expired with no acknowledgement for 30 minutes. Outcome is unknown; verify the destination before requesting another action.'
             END,
             completed_at = NOW(), lease_expires_at = NULL, updated_at = NOW()
         FROM stale WHERE a.id = stale.id RETURNING a.*`
      );
      return rows;
    },

    async cancel(id, requestedBy) {
      const client = await getPool().connect();
      try {
        await client.query('BEGIN');
        const locked = await client.query(
          `SELECT * FROM frost_board_actions
           WHERE id = $1 AND requested_by = $2 FOR UPDATE`, [id, requestedBy]);
        const action = locked.rows[0];
        if (!action) {
          await client.query('COMMIT');
          return null;
        }
        if (action.capability !== 'linkedin.scheduler.draft'
            || !['scout', 'openclaw'].includes(action.runtime)) {
          throw new Error('Only source-bound ENVOY draft lifecycles support cancellation');
        }
        if (!['queued', 'running'].includes(action.status)) {
          await client.query('COMMIT');
          return action;
        }
        const updated = await client.query(
          `UPDATE frost_board_actions SET status = 'cancelled', lease_expires_at = NULL,
           receipt = $3, completed_at = NOW(), updated_at = NOW()
           WHERE id = $1 AND requested_by = $2 RETURNING *`,
          [id, requestedBy, JSON.stringify({
            producer: 'snfx', at: new Date().toISOString(),
            summary: 'Owner cancelled before saved-draft persistence. Nothing was published or scheduled.',
          })]);
        await client.query('COMMIT');
        return updated.rows[0];
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      } finally {
        client.release();
      }
    },

    async acknowledge({ id, runtime, workerId, status, receipt, error, schedulerDraft }) {
      const client = await getPool().connect();
      try {
        await client.query('BEGIN');
        const locked = await client.query(
          `SELECT a.*, b.checksum AS current_board_checksum,
                  b.slug AS source_board_slug, b.checksum AS source_board_checksum,
                  b.agent_key AS source_agent_key, b.visibility AS source_visibility,
                  b.source_path AS source_path, b.metadata AS source_metadata,
                  b.body_md AS source_body_md
           FROM frost_board_actions a
           JOIN frost_boards b ON b.slug = a.board_slug
           WHERE a.id = $1 AND a.runtime = $2 AND a.claimed_by = $3
             AND (
               (a.status = 'running' AND a.lease_expires_at >= NOW())
               OR a.status IN ('completed', 'failed', 'blocked', 'needs_approval', 'cancelled')
             )
           FOR UPDATE`,
          [id, runtime, workerId]
        );
        const action = locked.rows[0];
        if (!action) {
          await client.query('ROLLBACK');
          return null;
        }
        if (['completed', 'failed', 'blocked', 'needs_approval', 'cancelled'].includes(action.status)) {
          await client.query('COMMIT');
          return action;
        }
        const feedbackAction = ['done', 'dismiss', 'snooze', 'reopen'].includes(action.action_type);
        if (!feedbackAction && action.current_board_checksum !== action.board_checksum) {
          const stale = await client.query(
            `UPDATE frost_board_actions
             SET status = 'blocked', receipt = $4,
                 error = 'Board changed after authorization; request a new action',
                 completed_at = NOW(), lease_expires_at = NULL, updated_at = NOW()
             WHERE id = $1 AND runtime = $2 AND claimed_by = $3
             RETURNING *`,
            [
              id, runtime, workerId,
              JSON.stringify({
                ...(receipt || {}),
                stale_board: true,
                authorized_checksum: action.board_checksum,
                current_checksum: action.current_board_checksum,
              }),
            ]
          );
          await client.query('COMMIT');
          return { ...stale.rows[0], stale_board: true };
        }

        let finalReceipt = { ...(receipt || {}) };
        delete finalReceipt.scheduler_post_id;
        delete finalReceipt.scheduler_draft;
        if (status === 'completed' && action.action_type === 'send'
            && action.capability === 'linkedin.scheduler.draft') {
          const content = String(schedulerDraft && schedulerDraft.content || '').trim();
          if (!content || content.length > 3000) {
            const err = new Error('A LinkedIn final preview of 1-3000 characters is required');
            err.code = 'SCHEDULER_DRAFT_REQUIRED';
            throw err;
          }
          if (runtime === 'openclaw') {
            if (!currentActionSource(action, { runtime, workerId })) {
              throw new Error('ENVOY source changed before saved-draft acknowledgement');
            }
            validateDraftReceipt(action, receipt, content);
          } else if (runtime === 'scout') {
            if (!currentActionSource(action, { runtime, workerId })) {
              throw new Error('Scout approved work source changed before saved-draft acknowledgement');
            }
            validateScoutDraftReceipt(action, receipt, content);
          } else {
            throw new Error('Unsupported scheduler draft runtime');
          }
          const socialUser = await client.query(
            `INSERT INTO social_users (session_username, display_name)
             VALUES ($1, $1)
             ON CONFLICT (session_username) DO UPDATE SET updated_at = NOW()
             RETURNING id`,
            [action.requested_by]
          );
          const post = await client.query(
            `INSERT INTO social_posts
              (user_id, content, media_urls, platforms, status, scheduled_at,
               idempotency_key, metadata)
             VALUES ($1,$2,ARRAY[]::text[],ARRAY['linkedin']::text[],'draft',NULL,$3,$4)
             ON CONFLICT (idempotency_key) DO UPDATE
               SET idempotency_key = EXCLUDED.idempotency_key
             RETURNING id`,
            [
              socialUser.rows[0].id,
              content,
              `frost-action:${action.id}`,
              JSON.stringify({
                source: 'frost-action',
                frostActionId: action.id,
                runtime: action.runtime,
                trust_domain: action.runtime === 'scout' ? 'work' : 'private',
                title: String(schedulerDraft.title || action.item_label).slice(0, 500),
              }),
            ]
          );
          const readback = await client.query(
            `SELECT p.*, u.session_username AS owner
             FROM social_posts p JOIN social_users u ON u.id = p.user_id
             WHERE p.id = $1`, [post.rows[0].id]);
          const saved = readback.rows[0];
          if (!saved || saved.owner !== action.requested_by
              || saved.user_id !== socialUser.rows[0].id
              || saved.content !== content || saved.status !== 'draft' || saved.scheduled_at !== null
              || saved.idempotency_key !== `frost-action:${action.id}`
              || saved.metadata?.frostActionId !== action.id
              || saved.metadata?.runtime !== action.runtime
              || saved.metadata?.trust_domain !== (action.runtime === 'scout' ? 'work' : 'private')
              || JSON.stringify(saved.platforms) !== '["linkedin"]'
              || saved.media_urls?.length !== 0) {
            throw new Error('Scheduler draft row readback did not match the authorized draft');
          }
          finalReceipt = { ...finalReceipt, scheduler_post_id: saved.id,
            scheduler_draft: {
              status: saved.status, scheduled_at: null, platforms: saved.platforms,
              action_id: action.id, readback_verified: true,
            } };
        }

        const updated = await client.query(
          `UPDATE frost_board_actions
           SET status = $4, receipt = $5, error = $6, completed_at = NOW(),
               lease_expires_at = NULL, updated_at = NOW()
           WHERE id = $1 AND runtime = $2 AND claimed_by = $3
           RETURNING *`,
          [
            id, runtime, workerId, status, JSON.stringify(finalReceipt),
            String(error || '').slice(0, 2000),
          ]
        );
        await client.query('COMMIT');
        return updated.rows[0] || null;
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      } finally {
        client.release();
      }
    },
  };
}

module.exports = { createFrostActionStore };
