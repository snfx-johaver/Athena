'use strict';

function createAgentFabricRepository(pool) {
  function taskProjection(alias = '', includeObjective = false) {
    const p = alias ? `${alias}.` : '';
    return `${p}id, ${p}owner, ${p}title,
      ${includeObjective ? `${p}objective,` : ''}
      ${p}status, ${p}runtime_id, ${p}agent_id, ${p}parent_task_id,
      ${p}correlation_id, ${p}capability_profiles, ${p}repository_context,
      ${p}sensitivity, ${p}current_activity, ${p}progress,
      ${p}result_summary, ${p}error_code, ${p}cancellation_state,
      ${p}created_at, ${p}started_at, ${p}completed_at, ${p}updated_at`;
  }

  return {
    async listAgents() {
      const { rows } = await pool.query(
        `SELECT key AS id, name, tagline AS description,
                CASE WHEN key LIKE '%-life' OR key IN ('curator', 'grid', 'hearth')
                  THEN 'openclaw' ELSE 'copilot' END AS runtime_id,
                COALESCE(role_key, key) AS role_key,
                accent_color, image_url, visible
         FROM frost_agents WHERE visible = TRUE
         ORDER BY sort_order ASC, key ASC`
      );
      return rows;
    },

    async getAgent(agentId) {
      const { rows } = await pool.query(
        `SELECT key AS id, name, tagline AS description,
                CASE WHEN key LIKE '%-life' OR key IN ('curator', 'grid', 'hearth')
                  THEN 'openclaw' ELSE 'copilot' END AS runtime_id,
                COALESCE(role_key, key) AS role_key,
                accent_color, image_url, visible
         FROM frost_agents WHERE key = $1`,
        [agentId]
      );
      return rows[0] || null;
    },

    async createTask(task) {
      const { rows } = await pool.query(
        `INSERT INTO frost_agent_tasks
          (owner, title, objective, runtime_id, agent_id, parent_task_id,
           correlation_id, capability_profiles, repository_context, sensitivity)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
         RETURNING ${taskProjection('', true)}`,
        [
          task.owner, task.title, task.objective, task.runtimeId, task.agentId,
          task.parentTaskId, task.correlationId, JSON.stringify(task.capabilityProfiles),
          JSON.stringify(task.repositoryContext), task.sensitivity,
        ]
      );
      return rows[0];
    },

    async getTask(taskId, owner, options = {}) {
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
                ), '[]'::jsonb) AS handoffs
         FROM frost_agent_tasks t WHERE ${where}`,
        params
      );
      return rows[0] || null;
    },

    async listTasks(owner, filters = {}) {
      const params = [owner];
      let where = 't.owner = $1';
      if (filters.status) {
        params.push(String(filters.status));
        where += ` AND t.status = $${params.length}`;
      }
      params.push(Math.min(Math.max(parseInt(filters.limit, 10) || 100, 1), 200));
      const { rows } = await pool.query(
        `SELECT ${taskProjection('t')}
         FROM frost_agent_tasks t WHERE ${where}
         ORDER BY t.created_at DESC LIMIT $${params.length}`,
        params
      );
      return rows;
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
      if (patch.status === 'running') fields.push('started_at = COALESCE(started_at, NOW())');
      if (['completed', 'failed', 'cancelled'].includes(patch.status)) fields.push('completed_at = NOW()');
      fields.push('updated_at = NOW()');
      const { rows } = await pool.query(
        `UPDATE frost_agent_tasks SET ${fields.join(', ')}
         WHERE id = $1 RETURNING ${taskProjection()}`,
        params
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

    async finishRun(runId, status, resultSummary, errorCode) {
      const { rows } = await pool.query(
        `UPDATE frost_agent_runs SET status = $2, result_summary = $3,
                error_code = $4, completed_at = NOW()
         WHERE id = $1 RETURNING *`,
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
          (task_id, source_kind, source_id, action_type, safe_summary, status)
         VALUES ($1,$2,$3,$4,$5,$6)
         ON CONFLICT (task_id, source_kind, source_id)
           WHERE source_kind IS NOT NULL AND source_id IS NOT NULL
         DO NOTHING
         RETURNING *`,
        [
          taskId, approval.sourceKind, approval.sourceId, approval.actionType,
          approval.safeSummary, approval.status || 'pending',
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
         ) AS present`,
        [taskId]
      );
      return rows[0] && rows[0].present === true;
    },

    async resolveApprovalBySource(taskId, sourceKind, sourceId, decision, actor) {
      const { rows } = await pool.query(
        `UPDATE frost_agent_approvals
         SET status = $4, decided_at = NOW(), decided_by = $5
         WHERE task_id = $1 AND source_kind = $2 AND source_id = $3
           AND status = 'pending'
         RETURNING *`,
        [taskId, sourceKind, sourceId, decision, actor]
      );
      return rows[0] || null;
    },

    async decideApproval(taskId, approvalId, decision, actor) {
      const { rows } = await pool.query(
        `UPDATE frost_agent_approvals
         SET status = $3, decided_at = NOW(), decided_by = $4
         WHERE id = $2 AND task_id = $1 AND status = 'pending'
         RETURNING *`,
        [taskId, approvalId, decision, actor]
      );
      return rows[0] || null;
    },
  };
}

module.exports = { createAgentFabricRepository };
