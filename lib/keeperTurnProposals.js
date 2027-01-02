'use strict';

const { randomUUID } = require('node:crypto');
const { KeeperError, text, uuid, fingerprint } = require('./keeperKnowledge');
const { verifyOwnerAccount } = require('./ownerAccount');
const { getMicrosoftAuthConfig } = require('./microsoftAuth');

const SECRET = /\b(?:api[_ -]?key|access[_ -]?token|refresh[_ -]?token|password|client[_ -]?secret|secret)\s*[:=]\s*["']?[^\s"',;]{6,}|\bBearer\s+[A-Za-z0-9._~+/-]{16,}|\b(?:sk-[A-Za-z0-9_-]{20,}|gh[pousr]_[A-Za-z0-9_]{20,}|xox[baprs]-[A-Za-z0-9-]{20,})\b/i;
const MAX_PENDING = 100;
const LEGACY_FROST_AGENT_ID = 'frost-mind';

// A Microsoft-signed-in owner has no admin_users row named like the task owner: the task owner is the
// sign-in email, held either by a linked administrator (allowed_emails) or by the configured global owner.
async function microsoftOwnerTurn(client, sessionKey, runId, agentId) {
  const tables = await client.query(`SELECT to_regclass('instance_settings') IS NOT NULL AS settings,
    EXISTS (SELECT 1 FROM information_schema.columns
      WHERE table_name='admin_users' AND column_name='allowed_emails') AS linked`);
  if (!tables.rows[0].settings) return false;
  const task = await client.query(`SELECT lower(btrim(t.owner)) AS owner FROM frost_agent_tasks t
    WHERE t.runtime_id='openclaw' AND t.status='running' AND t.agent_id=$3 AND t.sensitivity='private'
      AND t.repository_context->'nativeAgent'->>'origin'='openclaw-native-v1'
      AND t.repository_context->'nativeAgent'->>'agentId'=$3
      AND t.repository_context->'nativeAgent'->>'sessionKey'=$1
      AND t.repository_context->'nativeAgent'->>'runId'=$2
    FOR SHARE OF t`, [sessionKey, runId, agentId]);
  const owner = task.rows.length === 1 ? task.rows[0].owner : '';
  if (!owner.includes('@')) return false;
  if (tables.rows[0].linked) {
    const linked = await client.query(`SELECT 1 FROM admin_users
      WHERE role='admin' AND NOT must_change_credentials
        AND EXISTS (SELECT 1 FROM jsonb_array_elements(allowed_emails) AS entry
          WHERE lower(btrim(entry->>'email'))=$1) FOR SHARE`, [owner]);
    if (linked.rows.length) return true;
  }
  const { rows } = await client.query(`SELECT value FROM instance_settings
    WHERE scope='system' AND setting_key='settings' FOR SHARE`);
  const config = getMicrosoftAuthConfig(rows[0]?.value);
  return Boolean(rows[0]) && Boolean(config.clientId) && config.allowedEmail === owner;
}

function createKeeperTurnProposals({ pool }) {
  if (!pool || typeof pool.connect !== 'function') throw new Error('Keeper turn proposals require a database pool');

  async function propose(owner, identity, input) {
    const agentId = identity?.agentId;
    if (!['frost', LEGACY_FROST_AGENT_ID].includes(agentId) || identity.kind !== undefined
        || typeof identity.sessionKey !== 'string'
        || !identity.sessionKey.startsWith(`agent:${agentId}:`)
        || !/^agent:(?:frost|frost-mind):[^\s\u0000-\u001f\u007f]{1,238}$/.test(identity.sessionKey)) {
      throw new KeeperError('Memory proposals require a native Frost turn', 403);
    }
    const turn = uuid(identity.runId, 'run_id');
    if (!input || typeof input !== 'object' || Array.isArray(input)
        || Object.keys(input).some(key => !['claim', 'confidence'].includes(key))) {
      throw new KeeperError('Invalid proposal fields');
    }
    const claim = text(input.claim, 'claim', 500);
    if (SECRET.test(claim)) throw new KeeperError('Potential credential content cannot be stored as a memory proposal');
    if (typeof input.confidence !== 'number' || !Number.isFinite(input.confidence)
        || input.confidence < 0 || input.confidence > 1) {
      throw new KeeperError('confidence must be a number between 0 and 1');
    }
    const key = fingerprint([identity.agentId, identity.sessionKey, turn, claim, input.confidence]);
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const admitted = await client.query(`SELECT t.id FROM frost_agent_tasks t
        JOIN admin_users u ON u.username=t.owner
        WHERE u.role='admin' AND NOT u.must_change_credentials
          AND t.runtime_id='openclaw' AND t.status='running' AND t.agent_id=$3
          AND t.sensitivity='private'
          AND t.repository_context->'nativeAgent'->>'origin'='openclaw-native-v1'
          AND t.repository_context->'nativeAgent'->>'agentId'=$3
          AND t.repository_context->'nativeAgent'->>'sessionKey'=$1
          AND t.repository_context->'nativeAgent'->>'runId'=$2
        FOR SHARE OF t,u`, [identity.sessionKey, turn, agentId]);
      if (admitted.rows.length !== 1 && !(await microsoftOwnerTurn(client, identity.sessionKey, turn, agentId))) {
        throw new KeeperError('Current owner Frost turn is not admitted', 403);
      }
      await client.query('INSERT INTO keeper.owners(owner) VALUES($1) ON CONFLICT DO NOTHING', [owner]);
      await client.query('SELECT owner FROM keeper.owners WHERE owner=$1 FOR UPDATE', [owner]);
      const existing = await client.query('SELECT id FROM keeper.turn_proposals WHERE owner=$1 AND proposal_key=$2',
        [owner, key]);
      if (existing.rows.length) {
        await client.query('COMMIT');
        return { id: existing.rows[0].id, created: false };
      }
      const count = await client.query("SELECT count(*)::int AS n FROM keeper.turn_proposals WHERE owner=$1 AND status='pending'", [owner]);
      if (count.rows[0].n >= MAX_PENDING) throw new KeeperError('Memory proposal queue is full', 503);
      // The earlier table read holds an ACCESS SHARE lock until commit, excluding the identity migration.
      const sourceConstraint = await client.query(`SELECT pg_get_constraintdef(oid) AS definition
        FROM pg_constraint WHERE conrelid='keeper.turn_proposals'::regclass
          AND conname='turn_proposals_source_agent_check' AND contype='c' AND convalidated`);
      const definition = sourceConstraint.rows[0]?.definition;
      let sourceAgent;
      if (definition === "CHECK ((source_agent = 'frost-mind'::text))") sourceAgent = LEGACY_FROST_AGENT_ID;
      else if (definition === "CHECK ((source_agent = 'frost'::text))") sourceAgent = 'frost';
      else throw new KeeperError('Memory proposal identity schema is unsupported', 503);
      const id = randomUUID();
      await client.query(`INSERT INTO keeper.turn_proposals
        (owner,id,source_agent,source_session,source_turn,claim,confidence,proposal_key)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8)`,
      [owner, id, sourceAgent, identity.sessionKey, turn, claim, input.confidence, key]);
      await client.query('COMMIT');
      return { id, created: true };
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally { client.release(); }
  }

  async function checkReviewer(client, actor) {
    try { await verifyOwnerAccount(client, { session: actor?.session, sessionId: actor?.sessionId }); }
    catch (error) {
      if (error.code !== 'owner-account-required') throw error;
      throw new KeeperError('Memory review requires a current administrator session', 403);
    }
    if (actor.userId !== actor.session.userId) throw new KeeperError('Memory review owner account required', 403);
  }

  async function inTransaction(action) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const result = await action(client);
      await client.query('COMMIT');
      return result;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally { client.release(); }
  }

  async function listPending(owner, actor) {
    return inTransaction(async client => {
      await checkReviewer(client, actor);
      const result = await client.query(`SELECT id,claim,source_agent,source_session,source_turn,confidence,created_at
        FROM keeper.turn_proposals WHERE owner=$1 AND status='pending' ORDER BY created_at,id LIMIT 100`, [owner]);
      return result.rows;
    });
  }

  async function review(owner, actor, candidateId, decision, editedClaim) {
    const id = uuid(candidateId, 'candidate_id');
    if (!['approved', 'rejected'].includes(decision)) throw new KeeperError('Invalid review decision');
    if (decision === 'rejected' && editedClaim !== undefined) throw new KeeperError('Rejected proposals cannot be edited');
    const edited = editedClaim === undefined ? undefined : text(editedClaim, 'claim', 500);
    if (edited !== undefined && SECRET.test(edited)) throw new KeeperError('Potential credential content cannot be stored as a memory proposal');
    return inTransaction(async client => {
      await checkReviewer(client, actor);
      await client.query('SELECT owner FROM keeper.owners WHERE owner=$1 FOR UPDATE', [owner]);
      const candidate = (await client.query(
        'SELECT * FROM keeper.turn_proposals WHERE owner=$1 AND id=$2 FOR UPDATE', [owner, id])).rows[0];
      if (!candidate) throw new KeeperError('Proposal not found', 404);
      if (candidate.status !== 'pending') {
        if (candidate.status === decision && (decision === 'rejected'
            || edited === undefined || candidate.approved_claim === edited)) {
          return { id, status: decision, observation_id: decision === 'approved' ? id : null };
        }
        throw new KeeperError('Proposal has already been reviewed', 409);
      }
      if (decision === 'approved') {
        const claim = edited === undefined ? candidate.claim : edited;
        await client.query("INSERT INTO keeper.entities(owner,id,kind,name) VALUES($1,$2,'concept','Owner-approved memory')", [owner, id]);
        await client.query(`INSERT INTO keeper.observations(owner,id,entity_id,predicate,kind,revision)
          VALUES($1,$2,$2,'memory','fact',1)`, [owner, id]);
        await client.query(`INSERT INTO keeper.revisions
          (owner,observation_id,revision,value,status,source_system,source_key,observed_at,valid_from)
          VALUES($1,$2,1,$3::jsonb,'asserted','owner-approved',$4,now(),now())`,
        [owner, id, JSON.stringify(claim), id]);
        await client.query(`UPDATE keeper.turn_proposals SET status=$3,reviewed_at=now(),reviewed_by=$4,approved_claim=$5
          WHERE owner=$1 AND id=$2`, [owner, id, decision, actor.userId, claim]);
      } else {
        await client.query(`UPDATE keeper.turn_proposals SET status=$3,reviewed_at=now(),reviewed_by=$4
          WHERE owner=$1 AND id=$2`, [owner, id, decision, actor.userId]);
      }
      return { id, status: decision, observation_id: decision === 'approved' ? id : null };
    });
  }

  async function purgeRejected(owner) {
    owner = text(owner, 'owner');
    const result = await pool.query(`DELETE FROM keeper.turn_proposals
      WHERE owner=$1 AND status='rejected' AND reviewed_at <= now() - interval '30 days'`, [owner]);
    return result.rowCount;
  }

  return { propose, listPending, review, purgeRejected };
}

module.exports = { createKeeperTurnProposals };
