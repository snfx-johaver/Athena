'use strict';

/**
 * pgvector Embeddings Layer
 * 
 * Stores and retrieves vector embeddings for:
 * - Blog posts
 * - Social posts (optional)
 * 
 * Uses LocalAI for embedding generation.
 */

const { getPool } = require('./db');

/**
 * Generate embedding vector from text using LocalAI
 */
async function generateEmbedding(text, config) {
  const baseUrl = config?.localaiUrl || process.env.LOCALAI_BASE_URL || 'http://192.168.1.5:10000';
  const apiKey = config?.localaiKey || process.env.LOCALAI_API_KEY || '';
  const model = config?.embeddingModel || 'text-embedding-ada-002';

  const headers = { 'Content-Type': 'application/json' };
  if (apiKey) headers['Authorization'] = `Bearer ${apiKey}`;

  const resp = await fetch(`${baseUrl}/v1/embeddings`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ input: text, model }),
  });

  if (!resp.ok) {
    const err = await resp.text();
    throw new Error(`Embedding generation failed: ${err}`);
  }

  const data = await resp.json();
  if (!data.data || !data.data[0] || !data.data[0].embedding) {
    throw new Error('Invalid embedding response');
  }

  return data.data[0].embedding;
}

/**
 * Store an embedding for a source document
 */
async function storeEmbedding(sourceType, sourceId, text, config, chunkIndex = 0) {
  const db = getPool();
  const embedding = await generateEmbedding(text, config);

  // Truncate preview to 500 chars
  const preview = text.slice(0, 500);

  await db.query(
    `INSERT INTO embeddings (source_type, source_id, chunk_index, content_preview, embedding, metadata)
     VALUES ($1, $2, $3, $4, $5::vector, $6)
     ON CONFLICT (id) DO NOTHING`,
    [sourceType, sourceId, chunkIndex, preview, `[${embedding.join(',')}]`, JSON.stringify({ model: config?.embeddingModel || 'text-embedding-ada-002' })]
  );
}

/**
 * Delete embeddings for a source
 */
async function deleteEmbeddings(sourceType, sourceId) {
  const db = getPool();
  await db.query(
    `DELETE FROM embeddings WHERE source_type = $1 AND source_id = $2`,
    [sourceType, sourceId]
  );
}

/**
 * Semantic search: find most similar documents
 */
async function search(queryText, config, opts = {}) {
  const db = getPool();
  const embedding = await generateEmbedding(queryText, config);
  const limit = opts.limit || 10;
  const sourceType = opts.sourceType || null;

  let sql = `
    SELECT id, source_type, source_id, chunk_index, content_preview, metadata,
           1 - (embedding <=> $1::vector) AS similarity
    FROM embeddings
  `;
  const params = [`[${embedding.join(',')}]`];

  if (sourceType) {
    sql += ` WHERE source_type = $2`;
    params.push(sourceType);
  }

  sql += ` ORDER BY embedding <=> $1::vector LIMIT ${parseInt(limit, 10)}`;

  const result = await db.query(sql, params);
  return result.rows;
}

/**
 * Re-embed a blog post (split into chunks if long)
 */
async function embedBlogPost(postId, title, content, config) {
  const db = getPool();

  // Remove old embeddings
  await deleteEmbeddings('blog_post', postId);

  // Strip HTML tags for embedding
  const plainText = (content || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
  const fullText = `${title}\n\n${plainText}`;

  // Simple chunking: split at ~1000 chars
  const CHUNK_SIZE = 1000;
  const chunks = [];
  for (let i = 0; i < fullText.length; i += CHUNK_SIZE) {
    chunks.push(fullText.slice(i, i + CHUNK_SIZE));
  }

  for (let i = 0; i < chunks.length; i++) {
    try {
      await storeEmbedding('blog_post', postId, chunks[i], config, i);
    } catch (err) {
      console.warn(`[Embeddings] Failed to embed chunk ${i} for blog ${postId}:`, err.message);
    }
  }
}

module.exports = {
  generateEmbedding,
  storeEmbedding,
  deleteEmbeddings,
  search,
  embedBlogPost,
};
