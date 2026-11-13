'use strict';

function createAccountSecurityStore(getPool) {
  const query = (...args) => getPool().query(...args);
  return {
    async state(userId, db = getPool()) {
      const { rows } = await db.query('SELECT * FROM admin_account_security WHERE user_id=$1', [userId]);
      return rows[0] || { totp_secret: null, recovery_hash: null, last_totp_step: -1 };
    },
    async passkeys(userId, db = getPool()) {
      const { rows } = await db.query('SELECT * FROM admin_passkeys WHERE user_id=$1 ORDER BY created_at', [userId]);
      return rows;
    },
    async locked(user, fn) {
      const db = await getPool().connect();
      try {
        await db.query('BEGIN');
        const { rows } = await db.query('SELECT * FROM admin_users WHERE id=$1 FOR UPDATE', [user.id]);
        if (!rows[0] || rows[0].credential_version !== user.credential_version) {
          const error = new Error('Credentials changed; sign in again');
          error.status = 401;
          throw error;
        }
        await db.query('INSERT INTO admin_account_security(user_id) VALUES ($1) ON CONFLICT DO NOTHING', [user.id]);
        const result = await fn(db);
        await db.query('COMMIT');
        return result;
      } catch (error) {
        await db.query('ROLLBACK');
        throw error;
      } finally { db.release(); }
    },
    async challenge({ id, sessionId, user, purpose, challenge }) {
      await query('DELETE FROM admin_auth_challenges WHERE expires_at < NOW() OR (session_id=$1 AND purpose=$2)',
        [sessionId, purpose]);
      await query(`INSERT INTO admin_auth_challenges
        (id,session_id,user_id,purpose,challenge,credential_version,expires_at)
        VALUES ($1,$2,$3,$4,$5,$6,NOW()+INTERVAL '5 minutes')`,
      [id, sessionId, user.id, purpose, challenge, user.credential_version]);
    },
    async consumeChallenge(id, sessionId, purpose) {
      const { rows } = await query(`DELETE FROM admin_auth_challenges
        WHERE id=$1 AND session_id=$2 AND purpose=$3 AND expires_at>NOW() RETURNING *`, [id, sessionId, purpose]);
      return rows[0];
    },
    async tokens(userId) {
      const { rows } = await query(`SELECT t.id,t.label,t.prefix,t.scopes,t.created_at,t.expires_at,t.last_used_at,t.revoked_at,
        (t.credential_version<>u.credential_version) AS invalidated
        FROM admin_access_tokens t JOIN admin_users u ON u.id=t.user_id
        WHERE t.user_id=$1
        ORDER BY (t.revoked_at IS NULL AND t.expires_at>NOW() AND t.credential_version=u.credential_version) DESC,
          t.created_at DESC LIMIT 100`, [userId]);
      return rows;
    },
    async createToken(user, { label, hash, prefix, scopes, expiresAt }, db) {
      const active = await db.query(`SELECT COUNT(*) AS count FROM admin_access_tokens
        WHERE user_id=$1 AND revoked_at IS NULL AND expires_at>NOW() AND credential_version=$2`,
      [user.id, user.credential_version]);
      if (Number(active.rows[0].count) >= 50) {
        const error = new Error('Revoke an access token before creating another (maximum 50 active)');
        error.status = 400;
        throw error;
      }
      const { rows } = await db.query(`INSERT INTO admin_access_tokens
        (user_id,label,token_hash,prefix,scopes,credential_version,expires_at)
        VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id,label,prefix,scopes,expires_at`,
      [user.id, label, hash, prefix, JSON.stringify(scopes), user.credential_version, expiresAt]);
      return rows[0];
    },
    async authenticateToken(hash) {
      const { rows } = await query(`UPDATE admin_access_tokens t SET last_used_at=NOW()
        FROM admin_users u WHERE t.token_hash=$1 AND t.user_id=u.id AND t.revoked_at IS NULL
        AND t.expires_at>NOW() AND t.credential_version=u.credential_version
        AND u.must_change_credentials=FALSE
        RETURNING t.id,t.user_id,t.scopes,u.username`, [hash]);
      return rows[0] || null;
    },
    async revokeToken(userId, id) {
      const { rows } = await query(`UPDATE admin_access_tokens SET revoked_at=NOW()
        WHERE id::text=$1 AND user_id=$2 AND revoked_at IS NULL RETURNING id`, [id, userId]);
      return !!rows[0];
    },
  };
}

module.exports = { createAccountSecurityStore };
