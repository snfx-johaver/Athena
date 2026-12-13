'use strict';

const {
  UUID_RE, validReservation, validDiagnosticHandoffBudget,
} = require('../lib/diagnosticHandoffBudget');

function createDiagnosticHandoffBudgetRepository(pool) {
  const sourceWhere = `id = $1 AND owner = $2 AND status = 'running'
    AND parent_task_id IS NULL AND runtime_id = 'openclaw'
    AND repository_context->'nativeAgent'->>'origin' = 'openclaw-native-v1'
    AND repository_context->'nativeAgent'->>'agentId' = 'hearth'
    AND repository_context->'nativeAgent'->'envelope'->>'experience' = 'chat'
    AND COALESCE(repository_context->'nativeAgent'->>'executionMode', '') <> 'background'
    AND repository_context->'nativeAgent'->>'runId' = $3
    AND repository_context->'nativeAgent'->>'conversationId' = $4`;
  const refused = (code, error) => ({ ok: false, status: 409, code, error });

  return {
    async reserve({ owner, sourceTaskId, sourceRunId, conversationId,
      requestId, targetAgentId, objectiveHash }) {
      const reservation = { requestId, targetAgentId, objectiveHash };
      if (typeof owner !== 'string' || !owner || owner.length > 255
          || ![sourceTaskId, sourceRunId, conversationId].every(value =>
            typeof value === 'string' && UUID_RE.test(value))
          || !validReservation(reservation)) {
        return { ok: false, status: 400, code: 'diagnostic_handoff_binding_invalid',
          error: 'Invalid diagnostic handoff binding' };
      }
      const params = [sourceTaskId, owner, sourceRunId, conversationId];
      const { rows } = await pool.query(`SELECT repository_context ? 'diagnosticHandoffBudget' AS has_budget,
        repository_context->'diagnosticHandoffBudget' AS budget
        FROM frost_agent_tasks WHERE ${sourceWhere}`, params);
      if (!rows[0]) return refused('diagnostic_handoff_source_changed',
        'The current diagnostic source task and run are unavailable');
      if (!rows[0].has_budget) return { ok: true, diagnostic: false };
      const budget = rows[0].budget;
      if (!validDiagnosticHandoffBudget(budget)) {
        return refused('diagnostic_handoff_budget_invalid', 'The diagnostic handoff budget is invalid');
      }
      if (budget.sourceRunId !== null && budget.sourceRunId !== sourceRunId) {
        return refused('diagnostic_handoff_run_changed', 'The diagnostic budget belongs to another run');
      }
      const prior = budget.reservations.find(row => row.requestId === requestId);
      if (prior && (prior.targetAgentId !== targetAgentId || prior.objectiveHash !== objectiveHash)) {
        return refused('diagnostic_handoff_request_conflict',
          'The diagnostic request ID is already bound to another handoff');
      }
      // The row update serializes reservations; a failed/unknown child creation never returns its slot.
      const result = await pool.query(`UPDATE frost_agent_tasks
        SET repository_context = jsonb_set(repository_context, '{diagnosticHandoffBudget}',
          (repository_context->'diagnosticHandoffBudget') || jsonb_build_object(
            'sourceRunId', $3::text,
            'reservations', CASE
              WHEN repository_context->'diagnosticHandoffBudget'->'reservations' @> $6::jsonb
                THEN repository_context->'diagnosticHandoffBudget'->'reservations'
              ELSE (repository_context->'diagnosticHandoffBudget'->'reservations') || $6::jsonb
            END)),
          updated_at = NOW()
        WHERE ${sourceWhere}
          AND repository_context->'diagnosticHandoffBudget'->>'attemptId' = $5
          AND repository_context->'diagnosticHandoffBudget'->'version' = '1'::jsonb
          AND repository_context->'diagnosticHandoffBudget'->'maxChildren' = '5'::jsonb
          AND (repository_context->'diagnosticHandoffBudget'->'sourceRunId' = 'null'::jsonb
            OR repository_context->'diagnosticHandoffBudget'->>'sourceRunId' = $3)
          AND (repository_context->'diagnosticHandoffBudget'->'reservations' @> $6::jsonb
            OR (jsonb_array_length(repository_context->'diagnosticHandoffBudget'->'reservations') < 5
              AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(
                repository_context->'diagnosticHandoffBudget'->'reservations') entry
                WHERE entry->>'requestId' = $7)))
        RETURNING repository_context->'diagnosticHandoffBudget' AS budget`,
      [...params, budget.attemptId, JSON.stringify([reservation]), requestId]);
      if (!result.rows[0]) return refused('diagnostic_handoff_admission_refused',
        'Diagnostic capacity is exhausted or the source/budget binding changed');
      return { ok: true, diagnostic: true, attemptId: budget.attemptId,
        reservedChildren: result.rows[0].budget.reservations.length, maxChildren: 5 };
    },
  };
}

module.exports = { createDiagnosticHandoffBudgetRepository };
