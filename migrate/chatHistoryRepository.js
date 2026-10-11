'use strict';

const crypto = require('crypto');

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const MODES = new Set(['direct', 'agent']);
const ROLES = new Set(['user', 'assistant']);

function text(value, max) {
  return String(value || '').trim().slice(0, max);
}

function createChatHistoryRepository(pool) {
  async function create(owner, input = {}) {
    const id = crypto.randomUUID();
    const title = text(input.title, 120) || 'New conversation';
    const mode = MODES.has(input.mode) ? input.mode : 'direct';
    const provider = text(input.provider, 80);
    const { rows } = await pool.query(
      `INSERT INTO frost_chat_conversations (id, owner, title, mode, provider)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING id, title, mode, provider, created_at, updated_at`,
      [id, owner, title, mode, provider],
    );
    return rows[0];
  }

  async function list(owner, limit = 30) {
    const bounded = Math.max(1, Math.min(Number(limit) || 30, 50));
    const { rows } = await pool.query(
      `SELECT id, title, mode, provider, created_at, updated_at
       FROM frost_chat_conversations
       WHERE owner = $1
       ORDER BY updated_at DESC
       LIMIT $2`,
      [owner, bounded],
    );
    return rows;
  }

  async function clear(owner) {
    const result = await pool.query(
      'DELETE FROM frost_chat_conversations WHERE owner = $1',
      [owner],
    );
    return { deleted: result.rowCount };
  }

  async function get(owner, id) {
    if (!UUID_RE.test(id)) return null;
    const conversation = await pool.query(
      `SELECT id, title, mode, provider, created_at, updated_at
       FROM frost_chat_conversations
       WHERE id = $1 AND owner = $2`,
      [id, owner],
    );
    if (!conversation.rows[0]) return null;
    const messages = await pool.query(
      `SELECT id, role, content, metadata, created_at
       FROM frost_chat_messages
       WHERE conversation_id = $1 AND owner = $2
       ORDER BY created_at ASC, id ASC
       LIMIT 300`,
      [id, owner],
    );
    return { ...conversation.rows[0], messages: messages.rows };
  }

  async function update(owner, id, input = {}) {
    if (!UUID_RE.test(id)) return null;
    const mode = MODES.has(input.mode) ? input.mode : 'direct';
    const { rows } = await pool.query(
      `UPDATE frost_chat_conversations
       SET title = $3, mode = $4, provider = $5, updated_at = NOW()
       WHERE id = $1 AND owner = $2
       RETURNING id, title, mode, provider, created_at, updated_at`,
      [id, owner, text(input.title, 120) || 'New conversation', mode, text(input.provider, 80)],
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
        'SELECT id FROM frost_chat_conversations WHERE id = $1 AND owner = $2 FOR UPDATE',
        [conversationId, owner],
      );
      if (!owned.rows[0]) {
        await client.query('ROLLBACK');
        return null;
      }
      const { rows } = await client.query(
        `INSERT INTO frost_chat_messages
           (id, conversation_id, owner, role, content, metadata)
         VALUES ($1, $2, $3, $4, $5, $6::jsonb)
         RETURNING id, role, content, metadata, created_at`,
        [id, conversationId, owner, input.role, content, boundedMetadata],
      );
      await client.query(
        'UPDATE frost_chat_conversations SET updated_at = NOW() WHERE id = $1 AND owner = $2',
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

  return { append, clear, create, get, list, update };
}

module.exports = { createChatHistoryRepository, UUID_RE };
