'use strict';

const { createHash } = require('node:crypto');
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const failure = (status, message) => Object.assign(new Error(message), { status });

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])]));
  }
  return value;
}

async function withReaderReceipt({ pool, userId, req }, mutation) {
  const operation = req.get('X-Reader-Operation');
  if (operation !== undefined && !uuid.test(operation)) throw failure(400, 'Invalid Reader operation ID.');
  const fingerprint = operation && createHash('sha256').update(JSON.stringify([
    req.method, req.originalUrl, canonical(req.body ?? null),
  ])).digest('hex');
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const owner = await client.query('SELECT id FROM social_users WHERE id = $1 FOR UPDATE', [userId]);
    if (!owner.rows.length) throw failure(401, 'Reader account is unavailable.');
    if (operation) {
      const reserved = await client.query(`INSERT INTO reader_operation_receipts (user_id, operation_id, fingerprint)
        VALUES ($1, $2, $3) ON CONFLICT (user_id, operation_id) DO NOTHING RETURNING operation_id`,
      [userId, operation, fingerprint]);
      if (!reserved.rows.length) {
        const found = await client.query(`SELECT fingerprint, status, response FROM reader_operation_receipts
          WHERE user_id = $1 AND operation_id = $2`, [userId, operation]);
        const receipt = found.rows[0];
        if (!receipt || receipt.fingerprint !== fingerprint) throw failure(409, 'Reader operation ID is already in use.');
        if (!Number.isInteger(receipt.status) || receipt.response === null) throw failure(500, 'Reader operation receipt is incomplete.');
        await client.query('COMMIT');
        return { status: receipt.status, body: receipt.response };
      }
    }
    const result = await mutation(client);
    if (!result || !Number.isInteger(result.status) || result.status < 200 || result.status >= 300
        || result.body === undefined || result.body === null) throw failure(500, 'Invalid Reader operation receipt.');
    if (operation) {
      await client.query(`UPDATE reader_operation_receipts SET status = $3, response = $4::jsonb
        WHERE user_id = $1 AND operation_id = $2`, [userId, operation, result.status, JSON.stringify(result.body)]);
    }
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

module.exports = { withReaderReceipt };
