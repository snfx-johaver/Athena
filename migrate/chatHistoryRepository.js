'use strict';

const crypto = require('crypto');
const { modelRoute } = require('../lib/openclawModels');

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const MODES = new Set(['direct', 'agent']);
const ROLES = new Set(['user', 'assistant']);

function text(value, max) {
  return String(value || '').trim().slice(0, max);
}

function conversationModel(input) {
  if (input.model === undefined || input.model === '') return '';
  modelRoute(input.model);
  if (input.mode !== 'agent' || input.provider !== 'openclaw') {
    throw new Error('Conversation model overrides require OpenClaw Agent mode');
  }
  return input.model;
}

function createChatHistoryRepository(pool) {
  async function recoverNativeAnswersWithClient(client, owner, conversationId, taskId = null) {
    const { rows: tasks } = await client.query(
      `SELECT t.id, t.correlation_id, t.agent_id,
              t.repository_context->'nativeAgent'->>'runId' AS native_run_id,
              r.result_summary, r.completed_at, t.repository_context->>'answerSource' AS answer_source,
              (t.status = 'completed'
                AND t.repository_context->>'answerSource' IN ('greeting-template-v1', 'household-fast-path',
                  'weather-fast-path', 'clock-fast-path', 'keeper-recall-template', 'keeper-recall-unknown', 'keeper-recall-unavailable')
                AND EXISTS (
                SELECT 1 FROM frost_agent_events e WHERE e.task_id = t.id
                  AND e.event_type = 'task.template_answer'
                  AND e.metadata->>'runId' = r.id::text
                  AND e.metadata->>'reservedRunId' = t.repository_context->'nativeAgent'->>'runId'
                  AND e.metadata->>'answerSource' = t.repository_context->>'answerSource'
              )) AS template_answer
       FROM frost_agent_tasks t
       JOIN frost_chat_conversations c ON c.id::text = t.repository_context->'nativeAgent'->>'conversationId'
         AND c.owner = t.owner
       JOIN frost_agent_runs r ON r.task_id = t.id AND r.runtime_id = t.runtime_id
       WHERE c.id = $1 AND c.owner = $2 AND ($3::uuid IS NULL OR t.id = $3)
         AND t.parent_task_id IS NULL AND t.runtime_id = 'openclaw'
         AND t.repository_context->'nativeAgent'->>'origin' = 'openclaw-native-v1'
         AND (t.repository_context->'nativeAgent'->>'executionMode' IS DISTINCT FROM 'background'
           OR (t.agent_id = 'frost'
             AND t.repository_context->'nativeAgent'->'talkRecovery'->>'turnId' = t.correlation_id::text
             AND t.repository_context->'nativeAgent'->'talkRecovery'->>'conversationId' ~* $4
             AND t.repository_context->'nativeAgent'->'envelope'->>'experience' = 'chat'))
         AND t.repository_context->'nativeAgent'->>'runId' ~* $4
         AND t.correlation_id IS NOT NULL
         AND (t.error_code IS NULL OR t.error_code NOT IN
           ('native_root_failed', 'native_root_failed_unreconciled', 'native_submission_unknown'))
         AND r.status = 'completed' AND r.error_code IS NULL AND r.completed_at IS NOT NULL
         AND char_length(btrim(r.result_summary)) BETWEEN 1 AND 20000
         AND t.result_summary = r.result_summary
         AND (SELECT count(*) FROM frost_agent_runs all_runs WHERE all_runs.task_id = t.id) = 1
         AND (EXISTS (
           SELECT 1 FROM frost_agent_events e WHERE e.task_id = t.id
             AND e.event_type = 'task.native_projection'
             AND e.metadata->'nativeSubmission'->>'state' = 'terminal'
             AND e.metadata->'nativeSubmission'->>'runId' = t.repository_context->'nativeAgent'->>'runId'
         ) AND NOT EXISTS (
           SELECT 1 FROM frost_agent_events e WHERE e.task_id = t.id
             AND e.event_type = 'task.template_answer'
             AND e.metadata->>'runId' = r.id::text
             AND e.metadata->>'reservedRunId' = t.repository_context->'nativeAgent'->>'runId'
             AND e.metadata->>'answerSource' IN ('greeting-template-v1', 'household-fast-path',
               'weather-fast-path', 'clock-fast-path', 'keeper-recall-template', 'keeper-recall-unknown', 'keeper-recall-unavailable')
         ) OR (
           t.status = 'completed'
           AND t.repository_context->>'answerSource' IN ('greeting-template-v1', 'household-fast-path',
             'weather-fast-path', 'clock-fast-path', 'keeper-recall-template', 'keeper-recall-unknown', 'keeper-recall-unavailable')
           AND EXISTS (
             SELECT 1 FROM frost_agent_events e WHERE e.task_id = t.id
               AND e.event_type = 'task.template_answer'
               AND e.metadata->>'runId' = r.id::text
               AND e.metadata->>'reservedRunId' = t.repository_context->'nativeAgent'->>'runId'
               AND e.metadata->>'answerSource' = t.repository_context->>'answerSource'
           )
           AND NOT EXISTS (
             SELECT 1 FROM frost_agent_events e WHERE e.task_id = t.id
               AND e.event_type = 'task.native_projection'
               AND e.metadata->'nativeSubmission'->>'state' = 'terminal'
               AND e.metadata->'nativeSubmission'->>'runId' = t.repository_context->'nativeAgent'->>'runId'
           )
         ))
       ORDER BY r.completed_at, t.id`,
      [conversationId, owner, taskId, UUID_RE.source],
    );
    const messages = [];
    for (const task of tasks) {
      const metadata = task.template_answer
        ? { mode: 'agent', runtimeId: 'athena-template', agentId: task.agent_id,
          taskId: task.id, turnId: task.correlation_id, answerSource: task.answer_source }
        : { mode: 'agent', runtimeId: 'openclaw', agentId: task.agent_id,
          taskId: task.id, turnId: task.correlation_id, nativeRunId: task.native_run_id,
          nativeRootResponse: true };
      const matching = await client.query(
        `SELECT id, conversation_id, owner, role, content, metadata, created_at
         FROM frost_chat_messages WHERE id = $1 OR
           (conversation_id = $2 AND owner = $3 AND role = 'assistant' AND metadata->>'taskId' = $1::text)`,
        [task.id, conversationId, owner],
      );
      function verify(row) {
        if (row.owner !== owner || row.conversation_id !== conversationId || row.role !== 'assistant'
            || row.metadata?.taskId !== task.id || row.content !== task.result_summary
            || row.metadata?.mode !== 'agent' || row.metadata?.runtimeId !== metadata.runtimeId
            || row.metadata?.agentId != null && row.metadata.agentId !== task.agent_id
            || row.metadata?.nativeRunId != null && row.metadata.nativeRunId !== task.native_run_id
            || row.metadata?.turnId != null && row.metadata.turnId !== task.correlation_id) {
          throw new Error('Native root message identity conflict');
        }
      }
      if (matching.rows.length > 1) throw new Error('Duplicate native root message bindings');
      let message;
      if (matching.rows.length) {
        verify(matching.rows[0]);
        message = matching.rows[0];
        if (message.metadata.nativeRootResponse !== metadata.nativeRootResponse
            || message.metadata.nativeRunId !== metadata.nativeRunId
            || message.metadata.answerSource !== metadata.answerSource
            || message.metadata.turnId !== task.correlation_id
            || message.metadata.agentId !== task.agent_id
            || new Date(message.created_at).getTime() !== new Date(task.completed_at).getTime()) {
          const updated = await client.query(
            `UPDATE frost_chat_messages SET metadata = $2::jsonb, created_at = $3
             WHERE id = $1 RETURNING id, role, content, metadata, created_at`,
            [message.id, JSON.stringify(metadata), task.completed_at],
          );
          message = updated.rows[0];
        }
      } else {
        const inserted = await client.query(
          `INSERT INTO frost_chat_messages (id, conversation_id, owner, role, content, metadata, created_at)
           VALUES ($1, $2, $3, 'assistant', $4, $5::jsonb, $6)
           ON CONFLICT (id) DO NOTHING RETURNING id, role, content, metadata, created_at`,
          [task.id, conversationId, owner, task.result_summary, JSON.stringify(metadata), task.completed_at],
        );
        message = inserted.rows[0];
        if (!message) {
          const collision = await client.query(
            'SELECT id, conversation_id, owner, role, content, metadata, created_at FROM frost_chat_messages WHERE id = $1',
            [task.id],
          );
          if (!collision.rows[0]) throw new Error('Native root message insert was not confirmed');
          verify(collision.rows[0]);
          message = collision.rows[0];
        }
      }
      messages.push({ id: message.id, role: message.role, content: message.content,
        metadata: message.metadata, created_at: message.created_at });
    }
    return messages;
  }

  async function recoverNativeAnswers(owner, conversationId) {
    if (!UUID_RE.test(conversationId)) return [];
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const owned = await client.query(
        'SELECT id, native_session_key FROM frost_chat_conversations WHERE id = $1 AND owner = $2 FOR UPDATE',
        [conversationId, owner],
      );
      const messages = owned.rows[0] && !owned.rows[0].native_session_key
        ? await recoverNativeAnswersWithClient(client, owner, conversationId) : [];
      await client.query('COMMIT');
      return messages;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  async function create(owner, input = {}) {
    const id = crypto.randomUUID();
    const title = text(input.title, 120) || 'New conversation';
    const mode = MODES.has(input.mode) ? input.mode : 'direct';
    const provider = text(input.provider, 80);
    const model = conversationModel(input);
    const { rows } = await pool.query(
      `INSERT INTO frost_chat_conversations (id, owner, title, mode, provider, model)
       VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING id, title, mode, provider, model, created_at, updated_at, archived_at`,
      [id, owner, title, mode, provider, model],
    );
    return rows[0];
  }

  async function list(owner, limit = 30) {
    const bounded = Math.max(1, Math.min(Number(limit) || 30, 50));
    const { rows } = await pool.query(
      `SELECT id, title, mode, provider, model, created_at, updated_at
       FROM frost_chat_conversations
       WHERE owner = $1 AND archived_at IS NULL
       ORDER BY updated_at DESC
       LIMIT $2`,
      [owner, bounded],
    );
    return rows;
  }

  async function archiveInactiveConversations(windowMs) {
    if (!Number.isSafeInteger(windowMs) || windowMs <= 0) {
      throw new TypeError('A positive conversation archive window is required');
    }
    const { rows } = await pool.query(
      `UPDATE frost_chat_conversations
       SET archived_at = NOW()
       WHERE archived_at IS NULL AND native_session_key IS NULL
         AND updated_at <= NOW() - $1 * INTERVAL '1 millisecond'
       RETURNING id`,
      [windowMs],
    );
    return rows.length;
  }

  async function clear(owner) {
    const result = await pool.query(
      'DELETE FROM frost_chat_conversations WHERE owner = $1',
      [owner],
    );
    return { deleted: result.rowCount };
  }

  async function getMetadata(owner, id) {
    if (!UUID_RE.test(id)) return null;
    const conversation = await pool.query(
      `SELECT id, title, mode, provider, model, created_at, updated_at, archived_at,
              native_agent_id, native_session_key, native_session_id
       FROM frost_chat_conversations
       WHERE id = $1 AND owner = $2`,
      [id, owner],
    );
    return conversation.rows[0] || null;
  }

  async function nativeCandidates(owner) {
    const { rows } = await pool.query(
      `SELECT id FROM frost_chat_conversations WHERE owner = $1
       AND mode = 'agent' AND provider = 'openclaw' AND native_session_key IS NULL`, [owner],
    );
    return rows;
  }

  async function bindNative(owner, native, preferredId) {
    const values = [owner, native.agentId, native.key, native.sessionId, text(native.title, 120)];
    if (preferredId) {
      await pool.query(
        `UPDATE frost_chat_conversations SET native_agent_id = $2,
           native_session_key = $3, native_session_id = $4
         WHERE owner = $1 AND id = $5 AND native_session_key IS NULL
           AND NOT EXISTS (SELECT 1 FROM frost_chat_conversations
             WHERE owner = $1 AND native_agent_id = $2 AND native_session_key = $3 AND native_session_id = $4)`,
        [owner, native.agentId, native.key, native.sessionId, preferredId],
      );
    }
    const { rows } = await pool.query(
      `INSERT INTO frost_chat_conversations
         (owner, native_agent_id, native_session_key, native_session_id, title, mode, provider)
       VALUES ($1, $2, $3, $4, $5, 'agent', 'openclaw')
       ON CONFLICT (owner, native_agent_id, native_session_key, native_session_id) WHERE native_session_key IS NOT NULL
       DO UPDATE SET title = EXCLUDED.title, archived_at = NULL
       RETURNING id, title, mode, provider, model, native_agent_id, native_session_key, native_session_id`,
      values,
    );
    return rows[0];
  }

  async function get(owner, id) {
    const conversation = await getMetadata(owner, id);
    if (!conversation) return null;
    await recoverNativeAnswers(owner, id);
    const messages = await pool.query(
      `SELECT id, role, content, metadata, created_at
       FROM frost_chat_messages
       WHERE conversation_id = $1 AND owner = $2
       ORDER BY created_at ASC, id ASC
       LIMIT 300`,
      [id, owner],
    );
    return { ...conversation, messages: messages.rows };
  }

  async function update(owner, id, input = {}) {
    if (!UUID_RE.test(id)) return null;
    const mode = MODES.has(input.mode) ? input.mode : 'direct';
    const model = conversationModel(input);
    const { rows } = await pool.query(
      `UPDATE frost_chat_conversations
       SET title = $3, mode = $4, provider = $5, model = $6, updated_at = NOW(), archived_at = NULL
       WHERE id = $1 AND owner = $2
       RETURNING id, title, mode, provider, model, created_at, updated_at, archived_at`,
      [id, owner, text(input.title, 120) || 'New conversation', mode, text(input.provider, 80), model],
    );
    return rows[0] || null;
  }

  async function append(owner, conversationId, input = {}) {
    if (!UUID_RE.test(conversationId) || !ROLES.has(input.role)) return null;
    const content = text(input.content, 20000);
    if (!content) return null;
    const metadata = input.metadata && typeof input.metadata === 'object' && !Array.isArray(input.metadata)
      ? input.metadata
      : {};
    const metadataJson = JSON.stringify(metadata);
    const boundedMetadata = metadataJson.length <= 8000
      ? metadataJson
      : JSON.stringify({ truncated: true });
    const id = crypto.randomUUID();
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const owned = await client.query(
        'SELECT id, native_session_key FROM frost_chat_conversations WHERE id = $1 AND owner = $2 FOR UPDATE',
        [conversationId, owner],
      );
      if (!owned.rows[0] || owned.rows[0].native_session_key) {
        await client.query('ROLLBACK');
        return null;
      }
      if (input.role === 'assistant' && UUID_RE.test(metadata.taskId)) {
        const native = await client.query(
          `SELECT owner, repository_context->'nativeAgent'->>'conversationId' AS conversation_id
           FROM frost_agent_tasks WHERE id = $1
             AND repository_context->'nativeAgent'->>'origin' = 'openclaw-native-v1'`,
          [metadata.taskId],
        );
        if (native.rows[0]) {
          if (native.rows[0].owner !== owner || native.rows[0].conversation_id !== conversationId) {
            throw new Error('Native root message owner or conversation mismatch');
          }
          const canonical = await recoverNativeAnswersWithClient(client, owner, conversationId, metadata.taskId);
          if (!canonical[0]) throw new Error('Authoritative native root answer is unavailable');
          await client.query('COMMIT');
          return canonical[0];
        }
      }
      const { rows } = await client.query(
        `INSERT INTO frost_chat_messages
           (id, conversation_id, owner, role, content, metadata)
         VALUES ($1, $2, $3, $4, $5, $6::jsonb)
         RETURNING id, role, content, metadata, created_at`,
        [id, conversationId, owner, input.role, content, boundedMetadata],
      );
      await client.query(
        'UPDATE frost_chat_conversations SET updated_at = NOW(), archived_at = NULL WHERE id = $1 AND owner = $2',
        [conversationId, owner],
      );
      await client.query('COMMIT');
      return rows[0];
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  return { append, archiveInactiveConversations, bindNative, clear, create, get, getMetadata,
    list, nativeCandidates, recoverNativeAnswers, update };
}

module.exports = { createChatHistoryRepository, UUID_RE };
