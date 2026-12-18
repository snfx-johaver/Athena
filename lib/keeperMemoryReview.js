'use strict';

const { randomUUID } = require('node:crypto');
const { KeeperError, text, uuid, fingerprint } = require('./keeperKnowledge');

const MAX_PROPOSALS = 6;
const MAX_EVIDENCE_PER_PROPOSAL = 1;
const MAX_REQUEST_BYTES = 12 * 1024;
const DAILY_MEMORY_PATH = /^memory\/(\d{4}-\d{2}-\d{2})(?:[A-Za-z0-9._-]{0,80})\.md$/;
const SECRET_PATTERNS = [
  /\b(?:api[_ -]?key|access[_ -]?token|refresh[_ -]?token|password|client[_ -]?secret|secret)\s*[:=]\s*["']?[^\s"',;]{6,}/i,
  /\bBearer\s+[A-Za-z0-9._~+/-]{16,}/i,
  /\b(?:sk-[A-Za-z0-9_-]{20,}|gh[pousr]_[A-Za-z0-9_]{20,}|xox[baprs]-[A-Za-z0-9-]{20,})\b/,
];
const PROPOSAL_TYPES = new Set(['fact', 'decision', 'preference', 'goal', 'commitment', 'event']);

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function safeText(value, name, max) {
  return text(value, name, max).replace(/\s+/g, ' ');
}

function exactQuote(value, name, max) {
  if (typeof value !== 'string' || !value.trim() || value.length > max) {
    throw new KeeperError(`${name} must be a nonempty exact excerpt of at most ${max} characters`);
  }
  return value;
}

function validateDailyMemoryPath(value) {
  const file = text(value, 'evidence.path', 120);
  const match = DAILY_MEMORY_PATH.exec(file);
  if (!match) throw new KeeperError('Evidence must reference an OpenClaw daily memory note');
  const date = new Date(`${match[1]}T00:00:00.000Z`);
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== match[1]) {
    throw new KeeperError('Evidence path must contain a valid daily memory date');
  }
  return file;
}

function normalizeEvidence(input, index) {
  if (!isObject(input) || Object.keys(input).some(key =>
    !['path', 'start_line', 'end_line', 'quote'].includes(key))) {
    throw new KeeperError(`evidence[${index}] has invalid fields`);
  }
  const startLine = input.start_line;
  const endLine = input.end_line;
  if (!Number.isSafeInteger(startLine) || startLine < 1
      || !Number.isSafeInteger(endLine) || endLine < startLine || endLine - startLine > 40) {
    throw new KeeperError(`evidence[${index}] must have a bounded positive line range`);
  }
  const evidence = {
    path: validateDailyMemoryPath(input.path),
    start_line: startLine,
    end_line: endLine,
    quote: exactQuote(input.quote, `evidence[${index}].quote`, 500),
  };
  if (evidence.quote.length < 8) throw new KeeperError(`evidence[${index}].quote is too short`);
  return evidence;
}

function normalizeProposals(input) {
  if (!isObject(input) || Object.keys(input).some(key => key !== 'proposals')
      || !Array.isArray(input.proposals) || input.proposals.length > MAX_PROPOSALS) {
    throw new KeeperError(`proposals must contain at most ${MAX_PROPOSALS} candidates`);
  }
  let encoded;
  try {
    encoded = JSON.stringify(input);
  } catch {
    throw new KeeperError('proposals must be JSON');
  }
  if (Buffer.byteLength(encoded, 'utf8') > MAX_REQUEST_BYTES) {
    throw new KeeperError(`proposals exceed ${MAX_REQUEST_BYTES} bytes`);
  }
  const proposals = input.proposals.map((candidate, index) => {
    if (!isObject(candidate) || Object.keys(candidate).some(key =>
      !['kind', 'claim', 'rationale', 'evidence'].includes(key))) {
      throw new KeeperError(`proposals[${index}] has invalid fields`);
    }
    if (!PROPOSAL_TYPES.has(candidate.kind)) throw new KeeperError(`proposals[${index}].kind is invalid`);
    if (!Array.isArray(candidate.evidence) || candidate.evidence.length < 1
        || candidate.evidence.length > MAX_EVIDENCE_PER_PROPOSAL) {
      throw new KeeperError(`proposals[${index}] must cite 1 to ${MAX_EVIDENCE_PER_PROPOSAL} evidence excerpts`);
    }
    const proposal = {
      kind: candidate.kind,
      claim: safeText(candidate.claim, `proposals[${index}].claim`, 500),
      rationale: candidate.rationale == null ? '' : safeText(candidate.rationale, `proposals[${index}].rationale`, 300),
      evidence: candidate.evidence.map(normalizeEvidence),
    };
    const storedText = [proposal.claim, proposal.rationale, ...proposal.evidence.map(item => item.quote)];
    if (storedText.some(value => SECRET_PATTERNS.some(pattern => pattern.test(value)))) {
      throw new KeeperError('Potential credential content cannot be stored as a memory proposal');
    }
    return proposal;
  });
  const keys = proposals.map(proposal => fingerprint(proposal));
  if (new Set(keys).size !== keys.length) throw new KeeperError('Duplicate proposals are not accepted');
  return proposals;
}

function createKeeperMemoryReview({ pool }) {
  if (!pool || typeof pool.connect !== 'function') {
    throw new Error('Keeper memory review requires a database pool');
  }

  async function propose(owner, identity, input) {
    if (identity?.agentId !== 'main' || typeof identity.runId !== 'string') {
      throw new KeeperError('Memory proposals require a current native Frost main model run', 403);
    }
    const runId = uuid(identity.runId, 'run_id');
    const proposals = normalizeProposals(input);
    const requestFingerprint = fingerprint(proposals);
    const idempotencyKey = `memory-review:${runId}`;
    const client = await pool.connect();
    let inTransaction = false;
    try {
      await client.query('BEGIN');
      inTransaction = true;
      const ownerRow = await client.query('SELECT owner FROM keeper.owners WHERE owner=$1 FOR UPDATE', [owner]);
      if (!ownerRow.rows.length) throw new KeeperError('Keeper owner is unavailable', 503);
      const previous = await client.query(
        'SELECT fingerprint,result FROM keeper.operations WHERE owner=$1 AND idempotency_key=$2',
        [owner, idempotencyKey]);
      if (previous.rows.length) {
        if (previous.rows[0].fingerprint !== requestFingerprint) {
          throw new KeeperError('This native run already submitted a different memory-review payload', 409);
        }
        await client.query('COMMIT');
        inTransaction = false;
        return { ...previous.rows[0].result, replayed: true };
      }

      const candidateIds = [];
      let created = 0;
      for (const proposal of proposals) {
        const proposalKey = fingerprint(proposal);
        const inserted = await client.query(
          `INSERT INTO keeper.memory_review_candidates(owner,id,proposal_key,proposal,evidence)
           VALUES ($1,$2,$3,$4::jsonb,$5::jsonb)
           ON CONFLICT(owner,proposal_key) DO NOTHING RETURNING id`,
          [owner, randomUUID(), proposalKey, JSON.stringify({
            kind: proposal.kind, claim: proposal.claim, rationale: proposal.rationale,
          }), JSON.stringify(proposal.evidence)]);
        let candidateId = inserted.rows[0]?.id;
        if (candidateId) {
          created += 1;
        } else {
          const existing = await client.query(
            `UPDATE keeper.memory_review_candidates SET last_seen_at=clock_timestamp()
             WHERE owner=$1 AND proposal_key=$2 RETURNING id`,
            [owner, proposalKey]);
          candidateId = existing.rows[0]?.id;
        }
        if (!candidateId) throw new KeeperError('Memory proposal could not be recorded', 503);
        candidateIds.push(candidateId);
      }
      const receipt = {
        status: 'pending_review',
        candidates_received: proposals.length,
        candidates_created: created,
        candidates_existing: proposals.length - created,
        candidate_ids: candidateIds,
      };
      await client.query(
        'INSERT INTO keeper.operations(owner,idempotency_key,fingerprint,result) VALUES ($1,$2,$3,$4::jsonb)',
        [owner, idempotencyKey, requestFingerprint, JSON.stringify(receipt)]);
      await client.query('COMMIT');
      inTransaction = false;
      return receipt;
    } catch (error) {
      if (inTransaction) await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  async function listPending(owner) {
    const result = await pool.query(
      `SELECT id,proposal,evidence,status,created_at,last_seen_at
       FROM keeper.memory_review_candidates
       WHERE owner=$1 AND status='pending_review'
       ORDER BY created_at,id LIMIT 100`, [owner]);
    return result.rows;
  }

  async function review(owner, candidateId, decision, reviewer) {
    const id = uuid(candidateId, 'candidate_id');
    if (!['approved', 'rejected'].includes(decision)) {
      throw new KeeperError('decision must be approved or rejected');
    }
    const reviewedBy = text(reviewer, 'reviewer', 240);
    const result = await pool.query(
      `UPDATE keeper.memory_review_candidates
       SET status=$3,reviewed_by=$4,reviewed_at=clock_timestamp()
       WHERE owner=$1 AND id=$2 AND status='pending_review'
       RETURNING id,status,reviewed_by,reviewed_at`,
      [owner, id, decision, reviewedBy]);
    if (!result.rows.length) {
      const current = await pool.query(
        'SELECT status FROM keeper.memory_review_candidates WHERE owner=$1 AND id=$2', [owner, id]);
      if (!current.rows.length) throw new KeeperError('Memory proposal not found', 404);
      throw new KeeperError('Memory proposal was already reviewed', 409);
    }
    return result.rows[0];
  }

  return { propose, listPending, review };
}

module.exports = {
  createKeeperMemoryReview,
  normalizeProposals,
  MAX_PROPOSALS,
  MAX_EVIDENCE_PER_PROPOSAL,
  MAX_REQUEST_BYTES,
};
