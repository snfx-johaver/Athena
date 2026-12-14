'use strict';

const crypto = require('node:crypto');
const { UUID_RE } = require('../../migrate/chatHistoryRepository');

function createRoutedChatHistory({ pool }) {
  return {
    async save(owner, sessionId, { transcript, turnId }, result) {
      if (!UUID_RE.test(sessionId) || !UUID_RE.test(turnId)) throw new Error('Invalid routed Chat identity');
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const owned = await client.query(
          'SELECT id FROM frost_chat_conversations WHERE id = $1 AND owner = $2 FOR UPDATE', [sessionId, owner]);
        if (!owned.rows.length) throw new Error('Owned Chat conversation unavailable');
        const duplicate = await client.query(
          `SELECT id FROM frost_chat_messages WHERE conversation_id = $1 AND owner = $2
           AND metadata->>'routedChatTurnId' = $3 LIMIT 1`, [sessionId, owner, turnId]);
        if (duplicate.rows.length) throw new Error('Routed Chat turn already saved');
        // These are Athena's routed Chat messages, not forged native root
        // messages. Native Agent/Code transcript ownership is unchanged.
        for (const [role, content] of [['user', transcript], ['assistant', result.answer]]) {
          await client.query(
            `INSERT INTO frost_chat_messages (id, conversation_id, owner, role, content, metadata)
             VALUES ($1, $2, $3, $4, $5, $6::jsonb)`,
            [crypto.randomUUID(), sessionId, owner, role, content,
              JSON.stringify({ routedChatTurnId: turnId, mode: 'direct', provider: 'athena-router',
                failed: result.record.status !== 'ok' })]);
        }
        await client.query('UPDATE frost_chat_conversations SET updated_at = NOW() WHERE id = $1 AND owner = $2', [sessionId, owner]);
        await client.query('COMMIT');
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      } finally { client.release(); }
    },
    async read(owner, sessionId) {
      const result = await pool.query(
        `SELECT id, role, content, metadata, created_at FROM frost_chat_messages
         WHERE conversation_id = $1 AND owner = $2 AND metadata ? 'routedChatTurnId'
         ORDER BY created_at DESC, CASE role WHEN 'assistant' THEN 0 ELSE 1 END, id DESC LIMIT 300`,
        [sessionId, owner]);
      return result.rows.reverse();
    },
  };
}

module.exports = { createRoutedChatHistory };
