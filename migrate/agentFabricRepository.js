'use strict';

const { nativeContinuation, validStockConversationContinuation } = require('../lib/nativeAgentProjection');
const { settleNativeOrphan } = require('../lib/nativeOrphanReconciliation');
const { FORGE_DRAFT_APPROVAL } = require('../lib/forgeDelivery');
const { finalAnswer } = require('../lib/frostTurnRecovery');

const AGENT_ALIASES = Object.freeze({
  'nexus-life': 'nexus',
  'sentinel-life': 'sentinel',
  'forge-life': 'forge',
  'keeper-life': 'keeper',
});

function createAgentFabricRepository(pool) {
  async function expireApprovals(owner, taskId = null) {
    const params = [owner];
    let taskFilter = 't.owner = $1';
    if (taskId) {
      params.push(taskId);
      taskFilter += ' AND t.id = $2';
    }
    await pool.query(
      `WITH expired AS (
         UPDATE frost_agent_approvals a
         SET status = 'expired', decision = 'expired', decided_at = NOW()
         FROM frost_agent_tasks t
         WHERE a.task_id = t.id
           AND ${taskFilter}
           AND a.status = 'pending'
           AND a.expires_at IS NOT NULL
           AND a.expires_at <= NOW()
         RETURNING a.task_id
       )
       UPDATE frost_agent_tasks t
       SET status = 'failed',
           error_code = 'approval_expired',
           current_activity = 'Approval expired',
           completed_at = NOW(),
           updated_at = NOW()
       WHERE t.id IN (SELECT task_id FROM expired)
         AND t.status = 'waiting_for_approval'
         AND NOT EXISTS (
           SELECT 1 FROM frost_agent_approvals a
           WHERE a.task_id = t.id
             AND a.status = 'pending'
             AND (a.expires_at IS NULL OR a.expires_at > NOW())
         )`,
      params
    );
  }

  function taskProjection(alias = '', includeObjective = false) {
    const p = alias ? `${alias}.` : '';
    return `${p}id, ${p}owner, ${p}title,
      ${includeObjective ? `${p}objective,` : ''}
      ${p}status, ${p}lifecycle_state, ${p}verified_result, ${p}runtime_id, ${p}agent_id, ${p}parent_task_id,
      ${p}correlation_id, ${p}capability_profiles,
      ${includeObjective ? `${p}repository_context`
        : `(${p}repository_context - 'handoffOutcome' - 'handoffChildCount') #- '{execution,handoffGrants}' AS repository_context`},
      ${p}sensitivity, ${p}current_activity, ${p}progress,
      ${p}result_summary, ${p}error_code, ${p}cancellation_state,
      ${p}created_at, ${p}started_at, ${p}completed_at, ${p}updated_at,
      ${p}updated_at::text AS lifecycle_version, ${p}activity_hidden_at`;
  }

  function childProjection() {
    return `child.id, child.owner, child.title, child.parent_task_id,
      child.status, child.runtime_id, child.agent_id, child.sensitivity,
      child.current_activity, child.progress, child.result_summary, child.error_code,
      child.cancellation_state, child.created_at, child.started_at,
      child.completed_at, child.updated_at, child.activity_hidden_at,
      (SELECT COUNT(*)::int FROM frost_agent_approvals a
       WHERE a.task_id = child.id AND a.status IN ('pending', 'resolving')) AS pending_approval_count`;
  }

  return {
    settleNativeOrphan: (task, evidence, reason) => settleNativeOrphan(pool, task, evidence, reason),
    async listAgents() {
      const { rows } = await pool.query(
        `SELECT key AS id, name, tagline AS description,
                CASE WHEN COALESCE(runtimes, '[]'::jsonb) ? 'scout'
                  THEN 'copilot' ELSE 'openclaw' END AS runtime_id,
                key AS role_key, COALESCE(runtimes, '[]'::jsonb) AS runtimes,
                COALESCE(tools, '[]'::jsonb) AS tools,
                accent_color, image_url, visible
         FROM frost_agents WHERE visible = TRUE
         ORDER BY sort_order ASC, key ASC`
      );
      return rows;
    },

    async getAgent(agentId) {
      const { rows } = await pool.query(
        `SELECT key AS id, name, tagline AS description,
                CASE WHEN COALESCE(runtimes, '[]'::jsonb) ? 'scout'
                  THEN 'copilot' ELSE 'openclaw' END AS runtime_id,
                key AS role_key, COALESCE(runtimes, '[]'::jsonb) AS runtimes,
                COALESCE(tools, '[]'::jsonb) AS tools,
                accent_color, image_url, visible
         FROM frost_agents WHERE key = $1`,
        [AGENT_ALIASES[agentId] || agentId]
      );
      return rows[0] || null;
    },

    async createTask(task) {
      const { rows } = await pool.query(
        `WITH parent AS (
           UPDATE frost_agent_tasks p
           SET repository_context = jsonb_set(p.repository_context, '{handoffChildCount}',
                 to_jsonb(COALESCE((p.repository_context->>'handoffChildCount')::int, 0) + 1)),
               updated_at = NOW()
           WHERE p.id = $6 AND p.owner = $1 AND p.parent_task_id IS NULL
             AND (p.status IN ('queued', 'running', 'waiting_for_approval')
                  AND p.runtime_id = $4 AND p.sensitivity = $10
               OR p.status = 'completed' AND $5 = 'keeper'
                  AND $9::jsonb->'execution'->>'operation' = 'memory.propose'
                  AND $9::jsonb->'workflow'->>'sourceTaskId' = p.id::text)
             AND COALESCE((p.repository_context->>'handoffChildCount')::int, 0) < 3
             AND (SELECT count(*) FROM frost_agent_tasks c WHERE c.parent_task_id = p.id) < 3
           RETURNING p.id
         ), handoff_source AS MATERIALIZED (
           SELECT s.id FROM frost_agent_tasks s
           WHERE s.id = ($9::jsonb->'nativeAgent'->'chatHandoff'->>'sourceTaskId')::uuid
             AND s.owner = $1 AND s.runtime_id = 'openclaw' AND s.status = 'running'
             AND s.parent_task_id IS NULL
             AND s.repository_context->'nativeAgent'->>'origin' = 'openclaw-native-v1'
             AND s.repository_context->'nativeAgent'->>'agentId' = 'hearth'
             AND s.repository_context->'nativeAgent'->'envelope'->>'experience' = 'chat'
             AND s.repository_context->'nativeAgent'->>'runId'
               = $9::jsonb->'nativeAgent'->'chatHandoff'->>'sourceRunId'
             AND s.repository_context->'nativeAgent'->>'conversationId'
               = $9::jsonb->'nativeAgent'->'chatHandoff'->>'conversationId'
           FOR UPDATE
         )
         INSERT INTO frost_agent_tasks
          (owner, title, objective, runtime_id, agent_id, parent_task_id,
           correlation_id, capability_profiles, repository_context, sensitivity)
         SELECT $1,$2,$3,$4,$5,$6,$7,$8,$9,$10
         WHERE ($6::uuid IS NULL OR EXISTS (SELECT 1 FROM parent))
           AND ($9::jsonb->'nativeAgent'->'chatHandoff' IS NULL
             OR EXISTS (SELECT 1 FROM handoff_source))
         ${task.repositoryContext?.nativeAgent?.origin === 'openclaw-native-v1' ? 'ON CONFLICT DO NOTHING' : ''}
         RETURNING ${taskProjection('', true)}`,
        [
          task.owner, task.title, task.objective, task.runtimeId, task.agentId,
          task.parentTaskId, task.correlationId, JSON.stringify(task.capabilityProfiles),
          JSON.stringify(task.repositoryContext), task.sensitivity,
        ]
      );
      return rows[0] || null;
    },

    async getTask(taskId, owner, options = {}) {
      if (owner && options.readOnly !== true) await expireApprovals(owner, taskId);
      const params = [taskId];
      let where = 't.id = $1';
      if (owner) {
        params.push(owner);
        where += ' AND t.owner = $2';
      }
      const { rows } = await pool.query(
        `SELECT ${taskProjection('t', options.includeObjective === true)},
                COALESCE((
                  SELECT jsonb_agg(a ORDER BY a.requested_at DESC)
                  FROM frost_agent_approvals a WHERE a.task_id = t.id
                ), '[]'::jsonb) AS approvals,
                COALESCE((
                  SELECT jsonb_agg(h ORDER BY h.created_at ASC)
                  FROM frost_agent_handoffs h WHERE h.task_id = t.id
                ), '[]'::jsonb) AS handoffs,
                COALESCE((
                  SELECT jsonb_agg(c ORDER BY c.created_at ASC)
                  FROM (SELECT ${childProjection()}
                        FROM frost_agent_tasks child
                        WHERE child.parent_task_id = t.id AND child.owner = t.owner
                        ORDER BY child.created_at ASC LIMIT 3) c
                ), '[]'::jsonb) AS children
         FROM frost_agent_tasks t WHERE ${where}`,
        params
      );
      return rows[0] || null;
    },

    async getTaskByCorrelation(owner, correlationId) {
      const { rows } = await pool.query(
        `SELECT ${taskProjection('t')}
         FROM frost_agent_tasks t
         WHERE t.owner = $1 AND t.correlation_id = $2
         ORDER BY t.created_at ASC
         LIMIT 1`,
        [owner, correlationId]
      );
      return rows[0] || null;
    },

    async getChatTurnByCorrelation(owner, conversationId, correlationId) {
      const { rows } = await pool.query(
        `SELECT ${taskProjection('t')}, t.objective
         FROM frost_agent_tasks t
         WHERE t.owner = $1 AND t.correlation_id = $3
           AND t.runtime_id = 'openclaw'
           AND t.repository_context->'nativeAgent'->>'origin' = 'openclaw-native-v1'
           AND t.repository_context->'nativeAgent'->>'binding' = 'native-chat-turn-v1'
           AND t.repository_context->'nativeAgent'->>'conversationId' = $2
         ORDER BY t.created_at ASC LIMIT 1`,
        [owner, conversationId, correlationId]
      );
      return rows[0] || null;
    },

    async getNativeSourceTask(sessionKey, runId) {
      const { rows } = await pool.query(
        `SELECT ${taskProjection('t', true)} FROM frost_agent_tasks t
         WHERE t.runtime_id = 'openclaw' AND t.status = 'running'
           AND t.repository_context->'nativeAgent'->>'origin' = 'openclaw-native-v1'
           AND t.repository_context->'nativeAgent'->>'sessionKey' = $1
           AND t.repository_context->'nativeAgent'->>'runId' = $2`, [sessionKey, runId]);
      return rows.length === 1 ? rows[0] : null;
    },

    async claimTaskMessage(taskId, owner, messageId, fingerprint) {
      const { rows } = await pool.query(
        `INSERT INTO frost_agent_task_inputs (task_id, message_id, fingerprint)
         SELECT id, $3, $4 FROM frost_agent_tasks
         WHERE id = $1 AND owner = $2 AND status = 'running'
           AND repository_context->'nativeAgent'->>'origin' = 'openclaw-native-v1'
         ON CONFLICT DO NOTHING RETURNING *, TRUE AS created`, [taskId, owner, messageId, fingerprint]);
      if (rows[0]) return rows[0];
      const existing = await pool.query(
        `SELECT i.* FROM frost_agent_task_inputs i JOIN frost_agent_tasks t ON t.id = i.task_id
         WHERE i.task_id = $1 AND t.owner = $2 AND i.message_id = $3`, [taskId, owner, messageId]);
      return existing.rows[0] || null;
    },

    async finishTaskMessage(taskId, messageId, fingerprint, result) {
      const { rowCount } = await pool.query(
        `UPDATE frost_agent_task_inputs SET result = $4::jsonb
         WHERE task_id = $1 AND message_id = $2 AND fingerprint = $3 AND result IS NULL`,
        [taskId, messageId, fingerprint, JSON.stringify(result)]);
      if (rowCount !== 1) throw new Error('Native steering receipt changed before persistence');
    },

    async getActiveNativeConversationTask(owner, conversationId) {
      const { rows } = await pool.query(
        `SELECT ${taskProjection('t')} FROM frost_agent_tasks t
         WHERE t.owner = $1 AND t.runtime_id = 'openclaw'
           AND t.repository_context->'nativeAgent'->>'origin' = 'openclaw-native-v1'
           AND t.repository_context->'nativeAgent'->>'conversationId' = $2
           AND t.repository_context->'nativeAgent'->>'executionMode' IS DISTINCT FROM 'background'
           AND t.status IN ('queued', 'running', 'delegated', 'waiting_for_approval', 'cancellation_requested')
         ORDER BY t.created_at DESC LIMIT 1`, [owner, conversationId]);
      return rows[0] || null;
    },

    async listTasks(owner, filters = {}) {
      if (filters.readOnly !== true && !filters.chatHandoffConversationId
          && !filters.agentChoiceConversationId) await expireApprovals(owner);
      const params = [owner];
      let where = 't.owner = $1';
      if (filters.activity === true) {
        where += ` AND (t.activity_hidden_at IS NULL
          OR t.status NOT IN ('completed', 'failed', 'cancelled')
          OR EXISTS (SELECT 1 FROM frost_agent_approvals a
            WHERE a.task_id = t.id AND a.status IN ('pending', 'resolving'))
          OR EXISTS (SELECT 1 FROM frost_agent_tasks child
            WHERE child.parent_task_id = t.id AND child.owner = t.owner
              AND (child.activity_hidden_at IS NULL
                OR child.status NOT IN ('completed', 'failed', 'cancelled')
                OR EXISTS (SELECT 1 FROM frost_agent_approvals a
                  WHERE a.task_id = child.id AND a.status IN ('pending', 'resolving')))))`;
      }
      if (filters.status) {
        params.push(String(filters.status));
        where += ` AND t.status = $${params.length}`;
      }
      if (filters.forgeConversationId) {
        params.push(String(filters.forgeConversationId));
        where += ` AND t.agent_id = 'forge'
          AND t.repository_context->'forge'->>'conversationId' = $${params.length}
          AND t.repository_context->'execution'->>'operation' IN ('implementation.plan', 'github.write')`;
      }
      if (filters.chatHandoffConversationId) {
        params.push(String(filters.chatHandoffConversationId));
        where += ` AND t.runtime_id = 'openclaw'
          AND t.repository_context->'nativeAgent'->>'origin' = 'openclaw-native-v1'
          AND t.repository_context->'nativeAgent'->'chatHandoff'->>'sourceAgentId' = 'hearth'
          AND t.repository_context->'nativeAgent'->'chatHandoff'->>'sourceExperience' = 'chat'
          AND t.repository_context->'nativeAgent'->'chatHandoff'->>'conversationId' = $${params.length}`;
        if (filters.chatHandoffBeforeTaskId) {
          params.push(String(filters.chatHandoffBeforeTaskId));
          where += ` AND t.id < $${params.length}::uuid`;
        }
      }
      if (filters.agentChoiceConversationId) {
        params.push(String(filters.agentChoiceConversationId), String(filters.agentChoiceAgentId));
        where += ` AND t.runtime_id = 'openclaw' AND t.agent_id = $${params.length}
          AND t.repository_context->'nativeAgent'->>'origin' = 'openclaw-native-v1'
          AND t.repository_context->'nativeAgent'->>'executionMode' = 'background'
          AND t.repository_context->'nativeAgent'->'envelope'->>'experience' = 'agent'
          AND t.repository_context->'nativeAgent'->'chatHandoff' IS NULL
          AND t.repository_context->'nativeAgent'->>'conversationId' = $${params.length - 1}`;
        if (filters.agentChoiceBeforeTaskId) {
          params.push(String(filters.agentChoiceBeforeTaskId));
          where += ` AND t.id < $${params.length}::uuid`;
        }
      }
      params.push(Math.min(Math.max(parseInt(filters.limit, 10) || 100, 1), 200));
      const { rows } = await pool.query(
        `SELECT ${filters.forgeConversationId ? `(
                  SELECT a.status FROM frost_agent_approvals a
                  WHERE a.task_id = t.id AND a.source_kind = 'forge-draft'
                  ORDER BY a.requested_at DESC LIMIT 1
                ) AS forge_draft_approval_status, ` : ''}${taskProjection('t')},
                COALESCE((
                  SELECT COUNT(*)::int
                  FROM frost_agent_approvals a
                  WHERE a.task_id = t.id AND a.status IN ('pending', 'resolving')
                ), 0) AS pending_approval_count,
                (
                  SELECT a.id
                  FROM frost_agent_approvals a
                  WHERE a.task_id = t.id AND a.status = 'pending'
                    AND (a.expires_at IS NULL OR a.expires_at > NOW())
                  ORDER BY a.requested_at ASC
                  LIMIT 1
                ) AS pending_approval_id,
                (
                  SELECT a.safe_summary
                  FROM frost_agent_approvals a
                  WHERE a.task_id = t.id AND a.status = 'pending'
                    AND (a.expires_at IS NULL OR a.expires_at > NOW())
                  ORDER BY a.requested_at ASC
                  LIMIT 1
                ) AS pending_approval_summary,
                (
                  SELECT a.metadata
                  FROM frost_agent_approvals a
                  WHERE a.task_id = t.id AND a.status = 'pending'
                    AND (a.expires_at IS NULL OR a.expires_at > NOW())
                  ORDER BY a.requested_at ASC
                  LIMIT 1
                ) AS pending_approval_metadata,
                (
                  SELECT a.action_fingerprint
                  FROM frost_agent_approvals a
                  WHERE a.task_id = t.id AND a.status = 'pending'
                    AND (a.expires_at IS NULL OR a.expires_at > NOW())
                  ORDER BY a.requested_at ASC
                  LIMIT 1
                ) AS pending_approval_fingerprint,
                (
                  SELECT a.revision
                  FROM frost_agent_approvals a
                  WHERE a.task_id = t.id AND a.status = 'pending'
                    AND (a.expires_at IS NULL OR a.expires_at > NOW())
                  ORDER BY a.requested_at ASC
                  LIMIT 1
                ) AS pending_approval_revision,
                (
                  SELECT a.expires_at
                  FROM frost_agent_approvals a
                  WHERE a.task_id = t.id AND a.status = 'pending'
                  ORDER BY a.requested_at ASC
                  LIMIT 1
                ) AS pending_approval_expires_at,
                COALESCE((
                  SELECT COUNT(*)::int
                  FROM frost_agent_artifacts ar
                  WHERE ar.task_id = t.id
                ), 0) AS artifact_count,
                COALESCE((
                  SELECT jsonb_agg(c ORDER BY c.created_at ASC)
                  FROM (SELECT ${childProjection()}
                        FROM frost_agent_tasks child
                        WHERE child.parent_task_id = t.id AND child.owner = t.owner
                        ORDER BY child.created_at ASC LIMIT 3) c
                ), '[]'::jsonb) AS children
         FROM frost_agent_tasks t WHERE ${where}
         ORDER BY ${filters.chatHandoffConversationId || filters.agentChoiceConversationId ? 't.id' : 't.created_at'} DESC LIMIT $${params.length}`,
        params
      );
      return rows;
    },

    async clearTaskActivityHistory(owner, group) {
      const statuses = group === 'attention' ? ['failed']
        : group === 'recent' ? ['completed', 'cancelled'] : null;
      if (!statuses) throw new Error('Invalid activity history group');
      const { rows } = await pool.query(
        `WITH cleared AS (
           UPDATE frost_agent_tasks t SET activity_hidden_at = NOW()
           WHERE t.owner = $1 AND t.status = ANY($2::varchar[])
             AND t.activity_hidden_at IS NULL
             AND NOT EXISTS (SELECT 1 FROM frost_agent_approvals a
               WHERE a.task_id = t.id AND a.status IN ('pending', 'resolving'))
           RETURNING id
         ) SELECT COUNT(*)::int AS cleared FROM cleared`,
        [owner, statuses],
      );
      return rows[0].cleared;
    },

    async archiveCompletedTaskActivity(windowMs) {
      if (!Number.isSafeInteger(windowMs) || windowMs <= 0) {
        throw new TypeError('A positive task archive window is required');
      }
      const { rows } = await pool.query(
        `UPDATE frost_agent_tasks t SET activity_hidden_at = NOW()
         WHERE t.status IN ('completed', 'failed', 'cancelled')
           AND t.completed_at IS NOT NULL
           AND t.completed_at <= NOW() - $1 * INTERVAL '1 millisecond'
           AND t.activity_hidden_at IS NULL
           AND t.cancellation_state IS DISTINCT FROM 'unconfirmed'
           AND t.cancellation_state IS DISTINCT FROM 'force_released'
           AND t.error_code IS DISTINCT FROM 'native_submission_unknown'
           AND t.error_code IS DISTINCT FROM 'native_root_failed_unreconciled'
           AND t.error_code IS DISTINCT FROM 'cancellation_unconfirmed'
           AND t.error_code IS DISTINCT FROM 'native_cancellation_force_released'
           AND COALESCE(t.repository_context->'nativeAgent'->'envelope'->>'experience', '') <> 'code'
           AND COALESCE(t.repository_context->>'effectOutcome', '') <> 'unknown'
           AND COALESCE(t.repository_context->'nativeAgent'->>'effectOutcome', '') <> 'unknown'
           AND COALESCE(t.repository_context->'nativeOutcome'->>'effectOutcome', '') <> 'unknown'
           AND COALESCE(t.repository_context->'nativeOutcome'->>'status', '') <> 'unknown'
           AND NOT EXISTS (
             SELECT 1 FROM frost_agent_events e WHERE e.task_id = t.id
               AND (e.metadata->>'effectOutcome' = 'unknown'
                 OR e.metadata->'nativeOutcome'->>'effectOutcome' = 'unknown')
           )
           AND NOT EXISTS (
             SELECT 1 FROM frost_agent_approvals a
             WHERE a.task_id = t.id AND a.status IN ('pending', 'resolving')
           )
           AND NOT EXISTS (
             SELECT 1 FROM frost_agent_tasks child
             WHERE child.parent_task_id = t.id AND child.owner = t.owner
               AND (child.status NOT IN ('completed', 'failed', 'cancelled')
                 OR child.cancellation_state IN ('unconfirmed', 'force_released')
                 OR child.error_code IN ('native_submission_unknown', 'native_root_failed_unreconciled',
                   'cancellation_unconfirmed', 'native_cancellation_force_released')
                 OR COALESCE(child.repository_context->'nativeAgent'->'envelope'->>'experience', '') = 'code'
                 OR child.repository_context->>'effectOutcome' = 'unknown'
                 OR child.repository_context->'nativeAgent'->>'effectOutcome' = 'unknown'
                 OR child.repository_context->'nativeOutcome'->>'effectOutcome' = 'unknown'
                 OR child.repository_context->'nativeOutcome'->>'status' = 'unknown'
                 OR EXISTS (
                   SELECT 1 FROM frost_agent_approvals a
                   WHERE a.task_id = child.id AND a.status IN ('pending', 'resolving')
                 )
                 OR EXISTS (
                   SELECT 1 FROM frost_agent_events e WHERE e.task_id = child.id
                     AND (e.metadata->>'effectOutcome' = 'unknown'
                       OR e.metadata->'nativeOutcome'->>'effectOutcome' = 'unknown')
                 ))
           )
         RETURNING t.id`,
        [windowMs],
      );
      return rows.length;
    },

    async acknowledgeChatHandoffReport(owner, taskId, conversationId, correlationId) {
      const { rowCount } = await pool.query(
        `UPDATE frost_agent_tasks
         SET repository_context = jsonb_set(repository_context, '{chatHandoffReportReceipt}',
           COALESCE(repository_context->'chatHandoffReportReceipt',
             jsonb_build_object('conversationId', $3::text, 'correlationId', $4::text, 'deliveredAt', NOW())))
         WHERE owner = $1 AND id = $2 AND correlation_id = $4
           AND status IN ('completed', 'failed', 'cancelled')
           AND runtime_id = 'openclaw'
           AND repository_context->'nativeAgent'->>'origin' = 'openclaw-native-v1'
           AND repository_context->'nativeAgent'->'chatHandoff'->>'sourceAgentId' IN ('hearth', 'frost')
           AND repository_context->'nativeAgent'->'chatHandoff'->>'sourceExperience' = 'chat'
           AND repository_context->'nativeAgent'->'chatHandoff'->>'conversationId' = $3
           AND repository_context->'nativeAgent'->'chatHandoff'->>'targetAgentId'
             IN ('atlas', 'envoy', 'curator', 'nexus', 'frost')`,
        [owner, taskId, conversationId, correlationId],
      );
      return rowCount === 1;
    },

    async updateTask(taskId, patch) {
      const fields = [];
      const params = [taskId];
      const mapping = {
        status: 'status',
        currentActivity: 'current_activity',
        progress: 'progress',
        resultSummary: 'result_summary',
        errorCode: 'error_code',
        cancellationState: 'cancellation_state',
      };
      for (const [key, column] of Object.entries(mapping)) {
        if (!Object.prototype.hasOwnProperty.call(patch, key)) continue;
        params.push(patch[key]);
        fields.push(`${column} = $${params.length}`);
      }
      let contextUpdate = 'repository_context';
      if (Object.hasOwn(patch, 'replyMedia')) {
        params.push(JSON.stringify(patch.replyMedia));
        contextUpdate = `jsonb_set(${contextUpdate}, '{nativeReplyMedia}', $${params.length}::jsonb)`;
      }
      if (['greeting-template-v1', 'household-fast-path', 'weather-fast-path', 'mail-read-fast-path',
        'todo-read-fast-path', 'day-summary-fast-path', 'clock-fast-path',
        'keeper-recall-template', 'keeper-recall-unknown', 'keeper-recall-unavailable'].includes(patch.answerSource)) {
        params.push(JSON.stringify(patch.answerSource));
        contextUpdate = `jsonb_set(${contextUpdate}, '{answerSource}', $${params.length}::jsonb)`;
      }
      if (contextUpdate !== 'repository_context') fields.push(`repository_context = ${contextUpdate}`);
      if (patch.status === 'running') fields.push('started_at = COALESCE(started_at, NOW())');
      if (['completed', 'failed', 'cancelled'].includes(patch.status)) fields.push('completed_at = NOW()');
      fields.push('updated_at = NOW()');
      const cancellationGuard = patch.status === 'cancellation_requested'
        ? `AND NOT (runtime_id = 'openclaw'
             AND COALESCE(repository_context->'nativeAgent'->>'origin' = 'openclaw-native-v1', false)
             AND status IN ('completed', 'failed', 'cancelled'))`
        : '';
      const { rows } = await pool.query(
        `UPDATE frost_agent_tasks SET ${fields.join(', ')}
         WHERE id = $1 ${cancellationGuard}
           AND cancellation_state IS DISTINCT FROM 'orphaned'
           AND (status <> 'failed' OR error_code IS DISTINCT FROM 'native_cancellation_force_released')
         RETURNING ${taskProjection()}`,
        params
      );
      return rows[0] || null;
    },

    async markNativeLocalModelQueued(taskId, activity, model) {
      const { rows } = await pool.query(
        `UPDATE frost_agent_tasks t
         SET current_activity = $2, updated_at = NOW()
         WHERE t.id = $1 AND t.status = 'queued' AND t.runtime_id = 'openclaw'
           AND t.parent_task_id IS NULL
           AND t.current_activity IS DISTINCT FROM $2
           AND t.repository_context->'nativeAgent'->>'origin' = 'openclaw-native-v1'
           AND t.repository_context->'nativeAgent'->'envelope'->>'experience' = 'agent'
           AND COALESCE(t.repository_context->>'chatModel', $3) = $3
           AND NOT EXISTS (SELECT 1 FROM frost_agent_runs r WHERE r.task_id = t.id)
         RETURNING ${taskProjection('t')}`,
        [taskId, activity, model],
      );
      return rows[0] || null;
    },

    async failQueuedNativeCodeBackgroundTask(taskId, owner) {
      const { rows } = await pool.query(
        `UPDATE frost_agent_tasks t
         SET status = 'failed', error_code = 'native_code_background_unavailable',
             current_activity = 'Code background tasks are unavailable; continue in the owning Code conversation.',
             completed_at = NOW(), updated_at = NOW()
         WHERE t.id = $1 AND t.owner = $2 AND t.status = 'queued' AND t.runtime_id = 'openclaw'
           AND t.repository_context->'nativeAgent'->>'origin' = 'openclaw-native-v1'
           AND t.repository_context->'nativeAgent'->>'executionMode' = 'background'
           AND t.repository_context->'nativeAgent'->'envelope'->>'experience' = 'code'
           AND NOT EXISTS (SELECT 1 FROM frost_agent_runs r WHERE r.task_id = t.id)
         RETURNING ${taskProjection('t')}`, [taskId, owner],
      );
      return rows[0] || null;
    },

    async failQueuedNativeLocalTask(taskId, owner, activity, errorCode) {
      const { rows } = await pool.query(
        `UPDATE frost_agent_tasks t
         SET status = 'failed', error_code = $4, current_activity = $3, updated_at = NOW()
         WHERE t.id = $1 AND t.owner = $2 AND t.status = 'queued' AND t.runtime_id = 'openclaw'
           AND t.parent_task_id IS NULL
           AND t.repository_context->'nativeAgent'->>'origin' = 'openclaw-native-v1'
           AND t.repository_context->'nativeAgent'->'envelope'->>'experience' = 'agent'
           AND NOT EXISTS (SELECT 1 FROM frost_agent_runs r WHERE r.task_id = t.id)
         RETURNING ${taskProjection('t')}`,
        [taskId, owner, activity, errorCode],
      );
      return rows[0] || null;
    },

    async updateQueuedNativeTaskModel(taskId, owner, activity, expectedModel, model, pendingOnly = false) {
      const { rows } = await pool.query(
        `UPDATE frost_agent_tasks t
         SET repository_context = jsonb_set(
               jsonb_set(t.repository_context, '{chatModel}', to_jsonb($5::text), true),
               '{nativeAgent,modelChoice}', '"selected"'::jsonb, true),
             current_activity = 'Model selected; waiting for dispatch', updated_at = NOW()
         WHERE t.id = $1 AND t.owner = $2 AND t.status = 'queued' AND t.runtime_id = 'openclaw'
           AND t.parent_task_id IS NULL AND t.current_activity = $3
           AND t.repository_context->'nativeAgent'->>'origin' = 'openclaw-native-v1'
           AND t.repository_context->'nativeAgent'->'envelope'->>'experience' = 'agent'
           AND COALESCE(t.repository_context->>'chatModel', '') = COALESCE($4::text, '')
           AND (NOT $6::boolean OR t.repository_context->'nativeAgent'->>'modelChoice' = 'pending')
           AND NOT EXISTS (SELECT 1 FROM frost_agent_runs r WHERE r.task_id = t.id)
         RETURNING ${taskProjection('t')}`,
        [taskId, owner, activity, expectedModel, model, pendingOnly],
      );
      return rows[0] || null;
    },

    async forceReleaseNativeCancellation(taskId, owner) {
      const { rows } = await pool.query(
        `UPDATE frost_agent_tasks
         SET status = 'failed', cancellation_state = 'force_released',
             error_code = 'native_cancellation_force_released',
             current_activity = 'Conversation force-released; the native action may still be running',
             completed_at = NOW(), updated_at = NOW()
         WHERE id = $1 AND owner = $2
           AND status = 'cancellation_requested' AND cancellation_state = 'unconfirmed'
           AND runtime_id = 'openclaw' AND parent_task_id IS NULL
           AND repository_context->'nativeAgent'->>'origin' = 'openclaw-native-v1'
         RETURNING ${taskProjection()}`,
        [taskId, owner],
      );
      return rows[0] || null;
    },

    async readNativeCancellationEvidence(taskId, owner) {
      const { rows } = await pool.query(
        `SELECT e.id, e.metadata, r.id AS run_id FROM frost_agent_tasks t
         JOIN frost_agent_runs r ON r.task_id = t.id AND r.runtime_id = t.runtime_id
         JOIN frost_agent_events e ON e.task_id = t.id AND e.event_type = 'task.native_projection'
         WHERE t.id = $1 AND t.owner = $2 AND t.status = 'cancellation_requested'
           AND t.parent_task_id IS NULL AND t.runtime_id = 'openclaw'
           AND t.repository_context->'nativeAgent'->>'origin' = 'openclaw-native-v1'
           AND t.error_code IN ('cancelled', 'cancellation_unconfirmed')
           AND r.status = 'failed' AND r.completed_at IS NOT NULL
           AND r.error_code IN ('cancelled', 'cancellation_unconfirmed')
           AND (SELECT count(*) FROM frost_agent_runs runs WHERE runs.task_id = t.id) = 1
         ORDER BY e.id LIMIT 2`,
        [taskId, owner],
      );
      return rows.length === 1 ? rows[0] : null;
    },

    async settleNativeCancellation(taskId, runId) {
      const { rows } = await pool.query(
        `WITH candidate AS (
           SELECT t.id, r.id AS run_id FROM frost_agent_tasks t
           JOIN frost_agent_runs r ON r.task_id = t.id AND r.runtime_id = t.runtime_id
           WHERE t.id = $1 AND t.status = 'cancellation_requested'
             AND t.error_code IN ('cancelled', 'cancellation_unconfirmed')
             AND t.parent_task_id IS NULL AND t.runtime_id = 'openclaw'
             AND t.repository_context->'nativeAgent'->>'origin' = 'openclaw-native-v1'
             AND t.repository_context->'nativeAgent'->>'runId' = $2
             AND r.status = 'failed' AND r.completed_at IS NOT NULL
             AND r.error_code IN ('cancelled', 'cancellation_unconfirmed')
             AND (SELECT count(*) FROM frost_agent_runs runs WHERE runs.task_id = t.id) = 1
           FOR UPDATE OF t, r
         ), stopped_run AS (
           UPDATE frost_agent_runs r SET status = 'cancelled', error_code = 'cancelled'
           FROM candidate c WHERE r.id = c.run_id RETURNING c.id
         )
         UPDATE frost_agent_tasks t SET status = 'cancelled', cancellation_state = 'lifecycle_confirmed',
           error_code = 'cancelled', completed_at = NOW(), updated_at = NOW(),
           current_activity = 'Native cancellation lifecycle settled; physical effects remain unverified'
         FROM stopped_run s WHERE t.id = s.id AND t.status = 'cancellation_requested'
         RETURNING ${taskProjection('t')}`,
        [taskId, runId],
      );
      return rows[0] || null;
    },

    async settleNativeContinuation(taskId, runId, status, answer, continuation, cancellationRequested = false) {
      if (!['completed', 'failed', 'cancelled'].includes(status)
          || cancellationRequested && status !== 'cancelled'
          || status === 'cancelled' && continuation?.status !== 'cancelled'
          || status === 'completed' && (typeof answer !== 'string' || !answer.trim()
            || continuation?.status !== 'visible' || !continuation.continuationRunId
            || continuation.terminalReceipt?.runId !== continuation.continuationRunId
            || continuation.terminalReply?.text !== answer)) {
        throw new TypeError('Native continuation settlement requires an exact outcome and visible answer');
      }
      const summary = status === 'completed' ? answer : status === 'cancelled'
        ? 'Native continuation was cancelled' : 'Native continuation or correlated child failed';
      const errorCode = status === 'completed' ? null : `native_continuation_${status}`;
      const { rows } = await pool.query(
        `WITH candidate AS (
           SELECT t.id, t.sensitivity, r.id AS run_id FROM frost_agent_tasks t
           JOIN frost_agent_runs r ON r.task_id = t.id AND r.runtime_id = t.runtime_id
           WHERE t.id = $1 AND t.status = $8
             AND (t.error_code = 'native_continuation_unavailable'
               OR $8 = 'cancellation_requested' AND t.error_code IN ('cancelled', 'cancellation_unconfirmed'))
             AND t.parent_task_id IS NULL AND t.runtime_id = 'openclaw'
             AND t.repository_context->'nativeAgent'->>'origin' = 'openclaw-native-v1'
             AND t.repository_context->'nativeAgent'->>'runId' = $2
             AND (r.status = 'running' AND r.completed_at IS NULL
               OR $8 = 'cancellation_requested' AND r.status = 'failed' AND r.completed_at IS NOT NULL
                 AND r.error_code IN ('cancelled', 'cancellation_unconfirmed'))
             AND (SELECT count(*) FROM frost_agent_runs runs WHERE runs.task_id = t.id) = 1
           FOR UPDATE OF t, r
         ), settled_run AS (
           UPDATE frost_agent_runs r SET status = $3, result_summary = $4,
             error_code = $5, completed_at = NOW()
           FROM candidate c WHERE r.id = c.run_id RETURNING c.id
         ), evidence AS (
           INSERT INTO frost_agent_events (task_id, event_type, safe_summary, metadata, sensitivity)
           SELECT c.id, 'task.native_projection', 'Native continuation outcome verified',
             jsonb_build_object('runId', c.run_id,
               'nativeSubmission', jsonb_build_object('runId', $2::text, 'state', 'terminal'),
               'continuation', $7::jsonb), c.sensitivity
           FROM candidate c JOIN settled_run s ON s.id = c.id RETURNING task_id
         )
         UPDATE frost_agent_tasks t SET status = $3, result_summary = $4,
           cancellation_state = CASE WHEN $3::varchar = 'cancelled'
             THEN 'lifecycle_confirmed' ELSE t.cancellation_state END,
           progress = CASE WHEN $3::varchar = 'completed' THEN 100 ELSE t.progress END,
           error_code = $5, current_activity = $6, completed_at = NOW(), updated_at = NOW()
         FROM evidence e WHERE t.id = e.task_id AND t.status = $8
         RETURNING ${taskProjection('t')}`,
        [taskId, runId, status, summary, errorCode,
          status === 'completed' ? 'Native continuation and correlated children settled' : summary,
          JSON.stringify(continuation || { status: status === 'cancelled' ? 'cancelled' : 'failure' }),
          cancellationRequested ? 'cancellation_requested' : 'running'],
      );
      return rows[0] || null;
    },

    async readNativeScopeEvidence(taskId, owner) {
      const { rows } = await pool.query(
        `SELECT e.id, e.metadata, r.id AS run_id FROM frost_agent_tasks t
         JOIN frost_agent_runs r ON r.task_id = t.id AND r.runtime_id = t.runtime_id
         JOIN frost_agent_events e ON e.task_id = t.id AND e.event_type = 'task.native_projection'
         WHERE t.id = $1 AND t.owner = $2 AND t.parent_task_id IS NULL AND t.runtime_id = 'openclaw'
           AND t.repository_context->'nativeAgent'->>'origin' = 'openclaw-native-v1'
           AND (t.repository_context->'nativeAgent' ? 'capabilityScope'
             OR e.metadata ? 'nativeScopeEvidence')
           AND r.status = 'completed' AND r.completed_at IS NOT NULL
           AND (SELECT count(*) FROM frost_agent_runs runs WHERE runs.task_id = t.id) = 1
         ORDER BY e.id LIMIT 2`,
        [taskId, owner],
      );
      return rows.length === 1 ? rows[0] : null;
    },

    async isLatestNativeConversationTask(taskId, owner, sessionKey) {
      const { rows } = await pool.query(
        `SELECT id FROM frost_agent_tasks
         WHERE owner = $1 AND runtime_id = 'openclaw'
           AND repository_context->'nativeAgent'->>'origin' = 'openclaw-native-v1'
           AND repository_context->'nativeAgent'->>'sessionKey' = $2
         ORDER BY created_at DESC, id DESC LIMIT 1`, [owner, sessionKey]);
      return rows[0]?.id === taskId;
    },

    async settleNativeConversation(taskId, runId, turn) {
      const continued = turn?.status === 'continuation_observed';
      if (continued) {
        const stock = turn.evidenceSource === 'stock-requester-completion';
        const proof = stock ? null : nativeContinuation({ runId, continuation: turn.continuation }, {
          runId, sessionKey: turn.sessionKey, sessionId: turn.sessionId,
          sessionLifecycleRevision: turn.sessionLifecycleRevision,
        });
        if (stock ? !validStockConversationContinuation(turn, { runId, sessionKey: turn.sessionKey })
          : proof.status !== 'visible' || proof.terminalReply.text !== turn.text) {
          throw new TypeError('Native conversation continuation requires an exact finalized successor receipt');
        }
      }
      if (turn?.runId !== runId || !['reply_observed', 'continuation_observed', 'failed', 'aborted'].includes(turn.status)
          || typeof turn.sessionId !== 'string'
          || turn.status === 'reply_observed' && (turn.receipt?.runId !== runId
            || turn.receipt.sessionId !== turn.sessionId
            || typeof turn.text !== 'string' || !turn.text.trim())) {
        throw new TypeError('Native conversation recovery requires a bound runtime outcome');
      }
      const completed = continued || turn.status === 'reply_observed';
      const rawReply = completed ? turn.text.replace(/\r\n?/g, '\n') : '';
      const reply = /^agent:frost(?:-mind)?:/.test(turn.sessionKey || '') ? finalAnswer(rawReply) : rawReply.trim();
      const status = completed ? (reply ? 'completed' : 'failed') : turn.status === 'aborted' ? 'cancelled' : 'failed';
      const summary = status === 'completed' ? reply.slice(0, 4000)
        : status === 'cancelled' ? 'Native conversation stopped; physical effects unverified'
          : turn.error || (completed ? 'Native synthesis did not produce a final answer.' : 'Native conversation failed');
      const { rows } = await pool.query(
        `WITH candidate AS (
           SELECT t.id, t.sensitivity, r.id AS run_id FROM frost_agent_tasks t
           JOIN frost_agent_runs r ON r.task_id = t.id AND r.runtime_id = 'openclaw'
           WHERE t.id = $1 AND t.status IN ('running', 'cancellation_requested')
             AND t.runtime_id = 'openclaw' AND t.parent_task_id IS NULL
             AND t.repository_context->'nativeAgent'->>'origin' = 'openclaw-native-v1'
             AND (t.repository_context->'nativeAgent'->>'transport' = 'openclaw-chat-v1'
               OR (t.status = 'cancellation_requested'
                 AND NOT (t.repository_context->'nativeAgent' ? 'transport')
                 AND $7::jsonb->>'status' = 'aborted'
                 AND $7::jsonb->>'evidenceSource' = 'native-session-terminal'))
             AND t.repository_context->'nativeAgent'->>'runId' = $2
             AND ($7::jsonb->>'evidenceSource' IS DISTINCT FROM 'stock-requester-completion'
               OR t.status = 'running')
             AND ($7::jsonb->>'status' <> 'continuation_observed'
               OR t.repository_context->'nativeAgent'->>'sessionKey' = $7::jsonb->>'sessionKey')
             AND NOT (t.repository_context->'nativeAgent' ? 'capabilityScope')
             AND (SELECT count(*) FROM frost_agent_runs runs WHERE runs.task_id = t.id) = 1
           FOR UPDATE OF t, r
         ), settled_run AS (
           UPDATE frost_agent_runs r SET status = $3, result_summary = $4,
             error_code = $5, completed_at = NOW()
           FROM candidate c WHERE r.id = c.run_id RETURNING c.id
         ), evidence AS (
           INSERT INTO frost_agent_events (task_id, event_type, safe_summary, metadata, sensitivity)
           SELECT c.id, 'task.native_projection', 'Retained native conversational outcome',
             jsonb_build_object('runId', c.run_id, 'protocol', 'openclaw-chat-v1',
               'nativeSubmission', jsonb_build_object('runId', $2::text, 'state', 'terminal'),
               'nativeOutcome', $7::jsonb, 'effectVerification', 'unavailable'),
             c.sensitivity FROM candidate c JOIN settled_run s ON s.id = c.id RETURNING task_id
         )
         UPDATE frost_agent_tasks t SET status = $3, result_summary = $4, error_code = $5,
           verified_result = CASE WHEN $3::varchar = 'completed' THEN $7::jsonb ELSE NULL END,
           current_activity = $6, progress = CASE WHEN $3::varchar = 'completed' THEN 100 ELSE t.progress END,
           cancellation_state = CASE WHEN $3::varchar = 'cancelled' THEN 'lifecycle_confirmed'
             WHEN $3::varchar = 'completed' THEN NULL ELSE t.cancellation_state END,
           completed_at = NOW(), updated_at = NOW()
         FROM evidence e WHERE t.id = e.task_id RETURNING ${taskProjection('t')}`,
        [taskId, runId, status, summary, status === 'completed' ? null : `native_chat_${status}`,
          status === 'completed' ? 'Native reply received' : summary, JSON.stringify(turn)],
      );
      return rows[0] || null;
    },

    async settleNativeTask(taskId, runId, failed, nativeScopeEvidence) {
      const { rows } = await pool.query(
        `UPDATE frost_agent_tasks
         SET status = CASE WHEN error_code = 'native_root_failed_unreconciled' THEN 'failed' ELSE $3::varchar END,
             progress = CASE WHEN $3::varchar = 'completed'
               AND error_code <> 'native_root_failed_unreconciled' THEN 100 ELSE progress END,
             error_code = CASE WHEN error_code = 'native_root_failed_unreconciled'
               THEN 'native_root_failed' ELSE $4 END,
             current_activity = CASE WHEN error_code = 'native_root_failed_unreconciled'
               THEN 'Native root failed; correlated children settled' ELSE $5 END,
             completed_at = NOW(), updated_at = NOW()
         WHERE id = $1 AND status = 'running'
           AND error_code IN ('native_delegation_unreconciled', 'native_root_failed_unreconciled')
           AND repository_context->'nativeAgent'->>'origin' = 'openclaw-native-v1'
           AND repository_context->'nativeAgent'->>'runId' = $2
           AND (NOT (repository_context->'nativeAgent' ? 'capabilityScope')
             AND NOT EXISTS (SELECT 1 FROM frost_agent_events scoped
               WHERE scoped.task_id = frost_agent_tasks.id AND scoped.event_type = 'task.native_projection'
                 AND scoped.metadata ? 'nativeScopeEvidence') OR
             $6::jsonb IS NOT NULL AND EXISTS (
               SELECT 1 FROM frost_agent_runs r JOIN frost_agent_events e
                 ON e.task_id = r.task_id AND e.event_type = 'task.native_projection'
               WHERE r.task_id = frost_agent_tasks.id AND r.status = 'completed'
                 AND r.completed_at IS NOT NULL
                 AND e.metadata->>'runId' = r.id::text
                 AND e.metadata->'nativeScopeEvidence' = $6::jsonb
                 AND $6::jsonb->'receipt'->>'runId' = $2
                 AND $6::jsonb->'receipt'->>'sessionKey' =
                   repository_context->'nativeAgent'->>'sessionKey'
                 AND $6::jsonb->'receipt'->'appliedScope' =
                   repository_context->'nativeAgent'->'capabilityScope'
                 AND (SELECT count(*) FROM frost_agent_runs runs WHERE runs.task_id = frost_agent_tasks.id) = 1
                 AND (SELECT count(*) FROM frost_agent_events ev WHERE ev.task_id = frost_agent_tasks.id
                   AND ev.event_type = 'task.native_projection') = 1
             ))
         RETURNING ${taskProjection()}`,
        [taskId, runId, failed ? 'failed' : 'completed', failed ? 'native_child_failed' : null,
          failed ? 'Native child execution failed' : 'Native root and correlated children settled',
          nativeScopeEvidence ? JSON.stringify(nativeScopeEvidence) : null],
      );
      return rows[0] || null;
    },

    async createRun(taskId, runtimeId) {
      const { rows } = await pool.query(
        `INSERT INTO frost_agent_runs (task_id, runtime_id)
         VALUES ($1, $2) RETURNING *`,
        [taskId, runtimeId]
      );
      return rows[0];
    },

    async resolveForgeDraft(draftId, owner, decision, draft, fingerprint, write) {
      const { rows } = await pool.query(
        `WITH next_delivery AS (
           SELECT uuid_generate_v4() AS id WHERE $3 = 'approved'
         ), decided AS (
           UPDATE frost_agent_approvals a
           SET status = $3, decision = $3, decided_at = NOW(), decided_by = $2,
               metadata = CASE WHEN $3 = 'approved'
                 THEN a.metadata || jsonb_build_object('deliveryTaskId', (SELECT id FROM next_delivery))
                 ELSE a.metadata END
           FROM frost_agent_tasks t
           WHERE t.id = $1 AND t.owner = $2 AND t.status = 'completed'
             AND t.agent_id = 'forge' AND t.runtime_id = 'openclaw'
             AND t.repository_context->'execution'->>'operation' = 'implementation.plan'
             AND t.result_summary = $4 AND a.task_id = t.id
             AND a.source_kind = $8 AND a.source_id = t.id::text
             AND a.action_type = 'github.write' AND a.action_fingerprint = $5
             AND a.status = 'pending' AND a.expires_at > NOW()
           RETURNING a.id
         ), delivery AS (
           INSERT INTO frost_agent_tasks
             (id, owner, title, objective, runtime_id, agent_id, correlation_id, repository_context)
           SELECT next_delivery.id, $2, 'FORGE: Create issue', $6, 'openclaw', 'forge', next_delivery.id::text,
             $7::jsonb || jsonb_build_object('forgeApprovalId', decided.id)
           FROM decided CROSS JOIN next_delivery
           RETURNING id
         )
         SELECT decided.id AS approval_id, delivery.id AS task_id FROM decided LEFT JOIN delivery ON true`,
        [draftId, owner, decision, draft, fingerprint, write?.objective ?? null,
          write ? JSON.stringify(write.context) : null, FORGE_DRAFT_APPROVAL]
      );
      return rows[0] || null;
    },

    async claimRun(taskId, runtimeId) {
      const { rows } = await pool.query(
        `WITH claimed AS (
           UPDATE frost_agent_tasks t
           SET status = 'running', started_at = COALESCE(started_at, NOW()), updated_at = NOW()
           WHERE t.id = $1 AND t.runtime_id = $2 AND t.status = 'queued'
             AND t.lifecycle_state <> 'needs_reconciliation'
             AND NOT EXISTS (SELECT 1 FROM frost_agent_runs r WHERE r.task_id = t.id)
             AND (NOT (lower(t.agent_id) IN ('forge', 'forge-life')
                 AND COALESCE(t.repository_context->'execution'->>'operation', '') = 'github.write')
               OR EXISTS (
                 SELECT 1 FROM frost_agent_approvals a
                 JOIN frost_agent_tasks draft ON draft.id = a.task_id
                 WHERE a.id::text = t.repository_context->>'forgeApprovalId'
                   AND a.source_kind = $3 AND a.action_type = 'github.write'
                   AND a.metadata->>'deliveryTaskId' = t.id::text AND a.expires_at > NOW()
                   AND a.status = 'approved' AND a.decided_by = t.owner AND draft.owner = t.owner
               ))
           RETURNING t.id, t.repository_context->>'forgeApprovalId' AS forge_approval_id
         ), run AS (
           INSERT INTO frost_agent_runs (task_id, runtime_id)
           SELECT id, $2 FROM claimed RETURNING *
         )
         SELECT run.*, claimed.forge_approval_id FROM run JOIN claimed ON run.task_id = claimed.id`,
        [taskId, runtimeId, FORGE_DRAFT_APPROVAL]
      );
      return rows[0] || null;
    },

    async listUnclaimedDispatchTasks(afterId = null) {
      const { rows } = await pool.query(
        `SELECT t.id FROM frost_agent_tasks t
         WHERE t.status = 'queued'
           AND t.lifecycle_state <> 'needs_reconciliation'
           AND ($1::uuid IS NULL OR t.id > $1::uuid)
           AND NOT EXISTS (SELECT 1 FROM frost_agent_runs r WHERE r.task_id = t.id)
         ORDER BY t.id LIMIT 100`, [afterId]);
      return rows;
    },

    async recoverNativeTasks(activeTaskIds = []) {
      const { rows } = await pool.query(
        `UPDATE frost_agent_tasks t
         SET current_activity = 'Native outcome unknown; reconciliation required',
             cancellation_state = CASE WHEN status = 'cancellation_requested' THEN 'unconfirmed'
               ELSE cancellation_state END
         WHERE repository_context->'nativeAgent'->>'origin' = 'openclaw-native-v1'
           AND status IN ('queued', 'running', 'delegated', 'cancellation_requested', 'waiting_for_approval')
           AND updated_at <= NOW() - INTERVAL '30 minutes'
           AND (status <> 'queued' OR EXISTS (
             SELECT 1 FROM frost_agent_runs r WHERE r.task_id = t.id
           ))
           AND current_activity IS DISTINCT FROM 'Native outcome unknown; reconciliation required'
           AND NOT (id = ANY($1::uuid[]))
         RETURNING id`,
        [activeTaskIds],
      );
      return rows;
    },

    async listRestartedNativeTasks(startedBefore) {
      const { rows } = await pool.query(
        `SELECT id FROM frost_agent_tasks
         WHERE runtime_id = 'openclaw'
           AND repository_context->'nativeAgent'->>'origin' = 'openclaw-native-v1'
           AND status IN ('queued','running','delegated','waiting_for_approval','cancellation_requested')
           AND (started_at IS NULL OR started_at < $1::timestamptz
             OR updated_at <= NOW() - INTERVAL '15 minutes')
         ORDER BY id`, [startedBefore]);
      return rows;
    },

    async listNativeOrphanCandidates(activeTaskIds = []) {
      const { rows } = await pool.query(
        `SELECT id FROM frost_agent_tasks
         WHERE runtime_id = 'openclaw' AND parent_task_id IS NULL
           AND repository_context->'nativeAgent'->>'origin' = 'openclaw-native-v1'
           AND repository_context->'nativeAgent'->>'transport' = 'openclaw-chat-v1'
           AND status IN ('running','cancellation_requested')
           AND error_code IN ('native_continuation_unavailable','native_submission_unknown','cancellation_unconfirmed')
           AND updated_at <= NOW() - INTERVAL '30 minutes'
           AND NOT (id = ANY($1::uuid[]))
         ORDER BY updated_at,id LIMIT 100`, [activeTaskIds]);
      return rows;
    },

    async recoverStaleTasks(activeTaskIds = []) {
      const { rows } = await pool.query(
        `WITH stale AS (
           SELECT t.id, t.status AS old_status,
                  r.status AS run_status, r.result_summary, r.error_code, r.completed_at
           FROM frost_agent_tasks t
           LEFT JOIN LATERAL (
             SELECT * FROM frost_agent_runs WHERE task_id = t.id
             ORDER BY started_at DESC, id DESC LIMIT 1
           ) r ON TRUE
           WHERE t.status IN ('queued', 'running', 'cancellation_requested')
             AND t.updated_at <= NOW() - INTERVAL '30 minutes'
             AND (t.status <> 'queued' OR r.task_id IS NOT NULL OR (
               lower(t.agent_id) IN ('forge', 'forge-life')
               AND COALESCE(t.repository_context->'execution'->>'operation', '') = 'github.write'
               AND NOT EXISTS (
                 SELECT 1 FROM frost_agent_approvals a
                 JOIN frost_agent_tasks draft ON draft.id = a.task_id
                 WHERE a.id::text = t.repository_context->>'forgeApprovalId'
                   AND a.source_kind = $2 AND a.action_type = 'github.write'
                   AND a.metadata->>'deliveryTaskId' = t.id::text AND a.expires_at > NOW()
                   AND a.status = 'approved' AND a.decided_by = t.owner AND draft.owner = t.owner
               )
             ))
             AND NOT (t.repository_context ? 'handoffOutcome')
             AND COALESCE(t.repository_context->'nativeAgent'->>'origin', '') <> 'openclaw-native-v1'
             AND NOT (t.id = ANY($1::uuid[]))
             AND NOT EXISTS (
               SELECT 1 FROM frost_agent_approvals a
               WHERE a.task_id = t.id AND a.status IN ('pending', 'resolving')
             )
           ORDER BY t.updated_at, t.id
           LIMIT 100 FOR UPDATE OF t SKIP LOCKED
         ), recovered AS (
           UPDATE frost_agent_tasks t
           SET status = CASE
                 WHEN s.run_status = 'cancelled' AND s.completed_at IS NOT NULL THEN 'cancelled'
                 WHEN s.old_status <> 'cancellation_requested'
                   AND s.run_status = 'completed' AND s.completed_at IS NOT NULL
                   AND NULLIF(s.result_summary, '') IS NOT NULL THEN 'completed'
                 ELSE 'failed' END,
               result_summary = CASE
                 WHEN s.old_status = 'cancellation_requested' AND s.run_status <> 'cancelled'
                   THEN NULL
                 WHEN s.completed_at IS NOT NULL THEN s.result_summary ELSE NULL END,
               error_code = CASE
                 WHEN s.run_status = 'cancelled' AND s.completed_at IS NOT NULL THEN NULL
                 WHEN s.old_status <> 'cancellation_requested'
                   AND s.run_status = 'completed' AND s.completed_at IS NOT NULL
                   AND NULLIF(s.result_summary, '') IS NOT NULL THEN NULL
                 ELSE COALESCE(s.error_code, 'stale_execution') END,
               current_activity = CASE
                 WHEN s.run_status = 'cancelled' AND s.completed_at IS NOT NULL
                   THEN 'Recovered persisted runtime cancellation'
                 WHEN s.old_status <> 'cancellation_requested'
                   AND s.run_status = 'completed' AND s.completed_at IS NOT NULL
                   AND NULLIF(s.result_summary, '') IS NOT NULL
                   THEN 'Recovered persisted runtime completion'
                 WHEN s.run_status = 'failed' AND s.completed_at IS NOT NULL
                   THEN 'Recovered persisted runtime failure'
                 ELSE 'No runtime completion after 30 minutes without progress. Outcome unknown; verify external effects before retrying.' END,
               cancellation_state = CASE
                 WHEN s.run_status = 'cancelled' AND s.completed_at IS NOT NULL THEN 'confirmed'
                 WHEN s.old_status = 'cancellation_requested' THEN 'unconfirmed'
                 ELSE t.cancellation_state END,
               progress = CASE
                 WHEN s.old_status <> 'cancellation_requested'
                   AND s.run_status = 'completed' AND s.completed_at IS NOT NULL
                   AND NULLIF(s.result_summary, '') IS NOT NULL THEN 100 ELSE t.progress END,
               completed_at = NOW(), updated_at = NOW()
           FROM stale s WHERE t.id = s.id RETURNING t.*
         ), stopped_runs AS (
           UPDATE frost_agent_runs r
           SET status = 'failed', error_code = 'stale_execution', completed_at = NOW()
           FROM recovered t WHERE r.task_id = t.id AND r.status = 'running'
           RETURNING r.id
         ), audit AS (
           INSERT INTO frost_agent_events (task_id, event_type, safe_summary, metadata, sensitivity)
           SELECT id, 'task.' || status, current_activity,
                  '{"recovery":"stale_execution","idleMinutes":30}'::jsonb, sensitivity
           FROM recovered RETURNING *
         )
         SELECT * FROM audit`,
        [activeTaskIds, FORGE_DRAFT_APPROVAL]
      );
      return rows;
    },

    async isQueuedUnclaimed(taskId) {
      const { rows } = await pool.query(
        `SELECT EXISTS (
           SELECT 1 FROM frost_agent_tasks t WHERE t.id = $1 AND t.status = 'queued'
             AND t.lifecycle_state <> 'needs_reconciliation'
             AND NOT EXISTS (SELECT 1 FROM frost_agent_runs r WHERE r.task_id = t.id)
         ) AS dispatchable`,
        [taskId]
      );
      return rows.length === 1 && rows[0].dispatchable === true;
    },

    async confirmCancellation(taskId, activity) {
      const { rows } = await pool.query(
        `UPDATE frost_agent_tasks SET status = 'cancelled', cancellation_state = 'confirmed',
           current_activity = $2, completed_at = NOW(), updated_at = NOW()
         WHERE id = $1 AND status = 'cancellation_requested'
           AND NOT EXISTS (SELECT 1 FROM frost_agent_tasks c
             WHERE c.parent_task_id = frost_agent_tasks.id AND c.cancellation_state = 'unconfirmed')
           AND (NOT EXISTS (SELECT 1 FROM frost_agent_runs r WHERE r.task_id = frost_agent_tasks.id)
             OR repository_context ? 'handoffOutcome'
               AND NOT EXISTS (SELECT 1 FROM frost_agent_tasks c
                 WHERE c.parent_task_id = frost_agent_tasks.id
                   AND c.status NOT IN ('completed', 'failed', 'cancelled')))
         RETURNING ${taskProjection()}`,
        [taskId, activity]
      );
      return rows[0] || null;
    },

    async listChildren(taskId) {
      const { rows } = await pool.query(
        `SELECT ${taskProjection('c')}
         FROM frost_agent_tasks c JOIN frost_agent_tasks p ON p.id = c.parent_task_id
         WHERE p.id = $1 AND c.owner = p.owner ORDER BY c.created_at ASC`,
        [taskId]
      );
      return rows;
    },

    async listDelegations(afterId = null) {
      const { rows } = await pool.query(
        `SELECT id, owner, status FROM frost_agent_tasks
         WHERE status IN ('delegated', 'cancellation_requested')
           AND repository_context ? 'handoffOutcome'
           AND ($1::uuid IS NULL OR id > $1::uuid)
         ORDER BY id ASC LIMIT 200`,
        [afterId]
      );
      return rows;
    },

    async delegateTask(task, runId, summary, receipt, children) {
      const { rows } = await pool.query(
        `WITH parent AS (
           UPDATE frost_agent_tasks t
           SET status = 'delegated', current_activity = 'Waiting for specialist results',
               result_summary = $3, repository_context = repository_context ||
                 jsonb_build_object('handoffOutcome', $4::jsonb,
                   'handoffChildCount', jsonb_array_length($6::jsonb)), updated_at = NOW()
           WHERE t.id = $1 AND t.owner = $5 AND t.status = 'running'
             AND t.parent_task_id IS NULL
             AND NOT EXISTS (SELECT 1 FROM frost_agent_tasks c WHERE c.parent_task_id = t.id)
           RETURNING t.*
         ), children AS (
           INSERT INTO frost_agent_tasks
             (owner, title, objective, runtime_id, agent_id, parent_task_id,
              correlation_id, capability_profiles, repository_context, sensitivity)
           SELECT p.owner, c.title, c.objective, p.runtime_id, c."agentId", p.id,
                  c."correlationId", p.capability_profiles, c."repositoryContext", p.sensitivity
           FROM parent p CROSS JOIN jsonb_to_recordset($6::jsonb) AS c(
             title text, objective text, "agentId" text,
             "correlationId" text, "repositoryContext" jsonb)
           RETURNING *
         ), handoffs AS (
           INSERT INTO frost_agent_handoffs (task_id, from_runtime_id, to_runtime_id, safe_summary)
           SELECT c.id, p.runtime_id, c.runtime_id,
                  'Task delegated from ' || p.agent_id || ' to ' || c.agent_id
           FROM children c CROSS JOIN parent p RETURNING id
         ), finished AS (
           UPDATE frost_agent_runs SET status = 'completed', result_summary = $3, completed_at = NOW()
           WHERE id = $2 AND task_id IN (SELECT id FROM parent) RETURNING id
         )
         SELECT id FROM children`,
        [task.id, runId, summary, JSON.stringify(receipt), task.owner, JSON.stringify(children)]
      );
      if (rows.length !== children.length) throw new Error('Handoff parent is no longer dispatchable');
      return rows;
    },

    async settleDelegation(taskId) {
      const { rows } = await pool.query(
        `WITH outcome AS (
           SELECT p.id, p.status AS previous_status,
             bool_or(c.cancellation_state = 'unconfirmed') AS cancellation_unconfirmed,
             CASE WHEN bool_or(c.cancellation_state = 'unconfirmed') THEN 'failed'
                  WHEN p.status = 'cancellation_requested' THEN 'cancelled'
                  WHEN bool_and(c.status = 'completed') THEN 'completed' ELSE 'failed' END AS status,
             concat_ws(E'\\n', left(p.result_summary, 3000),
               string_agg(c.agent_id || ' [' || c.status || ']: ' ||
                 left(COALESCE(c.result_summary, c.current_activity, 'No specialist result'), 2000), E'\\n'
                 ORDER BY c.created_at ASC)) AS summary,
             jsonb_agg(jsonb_build_object('id', c.id, 'status', c.status,
               'agent_id', c.agent_id) ORDER BY c.created_at ASC) AS children
           FROM frost_agent_tasks p JOIN frost_agent_tasks c ON c.parent_task_id = p.id
           WHERE p.id = $1 AND p.status IN ('delegated', 'cancellation_requested')
             AND p.repository_context ? 'handoffOutcome' AND c.owner = p.owner
           GROUP BY p.id
           HAVING bool_and(c.status IN ('completed', 'failed', 'cancelled'))
         )
         UPDATE frost_agent_tasks p
         SET status = o.status, result_summary = left(o.summary, 12000),
             error_code = CASE WHEN o.cancellation_unconfirmed THEN 'cancellation_unconfirmed'
               WHEN o.status = 'failed' THEN 'handoff_failed' ELSE NULL END,
             current_activity = CASE WHEN o.status = 'completed' THEN 'Specialist results completed'
               WHEN o.status = 'cancelled' THEN 'Specialist cancellation confirmed'
               ELSE 'A specialist did not complete' END,
             progress = CASE WHEN o.status = 'completed' THEN 100 ELSE p.progress END,
             cancellation_state = CASE WHEN o.cancellation_unconfirmed THEN 'unconfirmed'
               WHEN o.status = 'cancelled' THEN 'confirmed' ELSE p.cancellation_state END,
             completed_at = NOW(), updated_at = NOW()
         FROM outcome o WHERE p.id = o.id AND p.status = o.previous_status
         RETURNING p.*, o.children`,
        [taskId]
      );
      return rows[0] || null;
    },

    async finishRun(runId, status, resultSummary, errorCode) {
      const { rows } = await pool.query(
        `UPDATE frost_agent_runs SET status = $2, result_summary = $3,
                error_code = $4, completed_at = NOW()
         WHERE id = $1 AND COALESCE(error_code, '') NOT IN ('orphaned_native_execution', 'orphaned-after-restart')
         RETURNING *`,
        [runId, status, resultSummary, errorCode]
      );
      return rows[0] || null;
    },

    async addEvent(event) {
      const { rows } = await pool.query(
        `INSERT INTO frost_agent_events
          (task_id, event_type, safe_summary, metadata, sensitivity)
         VALUES ($1,$2,$3,$4,$5) RETURNING *`,
        [
          event.taskId, event.eventType, event.safeSummary,
          JSON.stringify(event.metadata || {}), event.sensitivity,
        ]
      );
      return rows[0];
    },

    async listEvents(taskId) {
      const { rows } = await pool.query(
        `SELECT id, task_id, event_type, safe_summary, metadata, sensitivity, created_at
         FROM frost_agent_events WHERE task_id = $1 ORDER BY id ASC LIMIT 1000`,
        [taskId]
      );
      return rows;
    },

    async readNativeContinuity(taskId, owner) {
      const { rows } = await pool.query(
        `SELECT t.id AS task_id, t.objective AS goal, t.status, t.sensitivity, t.updated_at,
           t.repository_context->'nativeAgent'->>'runId' AS native_run_id,
           t.repository_context->'nativeAgent'->>'sessionKey' AS native_session_key,
           COALESCE((
             SELECT jsonb_agg(e ORDER BY e.id DESC) FROM (
               SELECT id, task_id, event_type, safe_summary, created_at,
                 metadata->>'runtimeRunId' AS runtime_run_id,
                 metadata->'nativeSubmission'->>'runId' AS submitted_run_id,
                 metadata->>'milestone' AS milestone,
                 metadata->>'milestoneElapsedMs' AS milestone_elapsed_ms,
                 metadata->'nativeTimings' AS native_timings
               FROM frost_agent_events
               WHERE task_id = t.id AND sensitivity = t.sensitivity
                 AND event_type IN ('task.created', 'task.started', 'task.progress',
                   'task.native_projection', 'task.reconciliation_required',
                   'task.completed', 'task.failed', 'task.cancelled')
               ORDER BY id DESC LIMIT 51
             ) e
           ), '[]'::jsonb) AS events
         FROM frost_agent_tasks t
         WHERE t.id = $1 AND t.owner = $2 AND t.runtime_id = 'openclaw'
           AND t.parent_task_id IS NULL AND t.sensitivity = 'private'
           AND t.repository_context->'nativeAgent'->>'origin' = 'openclaw-native-v1'
           AND t.repository_context->'nativeAgent'->>'transport' = 'openclaw-chat-v1'`,
        [taskId, owner],
      );
      return rows[0] || null;
    },

    async listArtifacts(taskId) {
      const { rows } = await pool.query(
        `SELECT id, task_id, artifact_type, title, uri, metadata, sensitivity, created_at
         FROM frost_agent_artifacts WHERE task_id = $1 ORDER BY created_at ASC`,
        [taskId]
      );
      return rows;
    },

    async createArtifact(artifact) {
      const { rows } = await pool.query(
        `INSERT INTO frost_agent_artifacts
          (task_id, artifact_type, title, uri, metadata, sensitivity)
         VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
        [
          artifact.taskId, artifact.artifactType, artifact.title, artifact.uri || null,
          JSON.stringify(artifact.metadata || {}), artifact.sensitivity,
        ]
      );
      return rows[0];
    },

    async createHandoff(handoff) {
      const { rows } = await pool.query(
        `INSERT INTO frost_agent_handoffs
          (task_id, from_runtime_id, to_runtime_id, safe_summary)
         VALUES ($1,$2,$3,$4) RETURNING *`,
        [
          handoff.taskId, handoff.fromRuntimeId, handoff.toRuntimeId,
          handoff.safeSummary,
        ]
      );
      return rows[0];
    },

    async listHandoffs(taskId) {
      const { rows } = await pool.query(
        `SELECT id, task_id, from_runtime_id, to_runtime_id, safe_summary, created_at
         FROM frost_agent_handoffs WHERE task_id = $1 ORDER BY created_at ASC`,
        [taskId]
      );
      return rows;
    },

    async upsertApproval(taskId, approval) {
      const { rows } = await pool.query(
        `INSERT INTO frost_agent_approvals
          (task_id, source_kind, source_id, action_type, safe_summary, status,
           action_fingerprint, metadata, revision, expires_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
         ON CONFLICT (task_id, source_kind, source_id)
           WHERE source_kind IS NOT NULL AND source_id IS NOT NULL
         DO NOTHING
         RETURNING *`,
        [
          taskId, approval.sourceKind, approval.sourceId, approval.actionType,
          approval.safeSummary, approval.status || 'pending',
          approval.actionFingerprint, JSON.stringify(approval.metadata || {}),
          approval.revision || 1,
          approval.expiresAtMs ? new Date(approval.expiresAtMs) : null,
        ]
      );
      if (rows[0]) return { ...rows[0], created: true };
      const existing = await pool.query(
        `SELECT * FROM frost_agent_approvals
         WHERE task_id = $1 AND source_kind = $2 AND source_id = $3`,
        [taskId, approval.sourceKind, approval.sourceId]
      );
      return existing.rows[0] ? { ...existing.rows[0], created: false } : null;
    },

    async getApproval(taskId, approvalId) {
      const { rows } = await pool.query(
        `SELECT * FROM frost_agent_approvals WHERE task_id = $1 AND id = $2`,
        [taskId, approvalId]
      );
      return rows[0] || null;
    },

    async hasPendingApprovals(taskId) {
      const { rows } = await pool.query(
        `SELECT EXISTS (
           SELECT 1 FROM frost_agent_approvals
           WHERE task_id = $1 AND status = 'pending'
             AND (expires_at IS NULL OR expires_at > NOW())
         ) AS present`,
        [taskId]
      );
      return rows[0] && rows[0].present === true;
    },

    async hasApprovedApproval(taskId) {
      const { rows } = await pool.query(
        `SELECT EXISTS (
           SELECT 1 FROM frost_agent_approvals
           WHERE task_id = $1 AND status = 'approved'
         ) AS present`,
        [taskId]
      );
      return rows[0] && rows[0].present === true;
    },

    async resolveApprovalBySource(taskId, sourceKind, sourceId, decision, actor) {
      const { rows } = await pool.query(
        `UPDATE frost_agent_approvals
         SET status = $4, decision = $4, decided_at = NOW(), decided_by = $5
         WHERE task_id = $1 AND source_kind = $2 AND source_id = $3
           AND status IN ('pending', 'resolving')
         RETURNING *`,
        [taskId, sourceKind, sourceId, decision, actor]
      );
      return rows[0] || null;
    },

    async expireApproval(taskId, approvalId) {
      const { rows } = await pool.query(
        `UPDATE frost_agent_approvals
         SET status = 'expired', decision = 'expired', decided_at = NOW()
         WHERE id = $2 AND task_id = $1 AND status = 'pending'
         RETURNING *`,
        [taskId, approvalId]
      );
      return rows[0] || null;
    },

    async claimApproval(taskId, approvalId, revision, fingerprint) {
      const { rows } = await pool.query(
        `UPDATE frost_agent_approvals
         SET status = 'resolving'
         WHERE id = $2 AND task_id = $1 AND status = 'pending'
           AND revision = $3 AND action_fingerprint = $4
           AND (expires_at IS NULL OR expires_at > NOW())
         RETURNING *`,
        [taskId, approvalId, revision, fingerprint]
      );
      return rows[0] || null;
    },

    async releaseApproval(taskId, approvalId) {
      const { rows } = await pool.query(
        `UPDATE frost_agent_approvals
         SET status = CASE
           WHEN expires_at IS NOT NULL AND expires_at <= NOW() THEN 'expired'
           ELSE 'pending'
         END,
         decision = CASE
           WHEN expires_at IS NOT NULL AND expires_at <= NOW() THEN 'expired'
           ELSE NULL
         END
         WHERE id = $2 AND task_id = $1 AND status = 'resolving'
         RETURNING *`,
        [taskId, approvalId]
      );
      return rows[0] || null;
    },

    async completeApproval(taskId, approvalId, decision, actor) {
      const { rows } = await pool.query(
        `UPDATE frost_agent_approvals
         SET status = $3, decision = $3, decided_at = NOW(), decided_by = $4
         WHERE id = $2 AND task_id = $1
           AND (
             status = 'resolving'
             OR (status = 'rejected' AND $3 = 'cancelled')
           )
         RETURNING *`,
        [taskId, approvalId, decision, actor]
      );
      return rows[0] || null;
    },
  };
}

module.exports = { createAgentFabricRepository };
