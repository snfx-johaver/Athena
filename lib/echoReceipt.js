'use strict';

const { createHash } = require('node:crypto');
const products = require('../public/js/frost/boardProducts');
const TARGETS = Object.freeze([['grid', 'frost-health'], ['atlas', 'research-learning']]
  .map(([persona, id]) => Object.freeze({ persona, slug: products.slug(persona, id, 'private') })));
const MAX_AGE = 36 * 60 * 60 * 1000;
const PUBLICATION_WINDOW = 2 * 60 * 60 * 1000;
const MARKER = '\n<!-- athena:echo-receipt:v1\n';
const identifier = value => typeof value === 'string' && /^[a-zA-Z0-9_-]{1,120}$/.test(value);
const digest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const date = value => typeof value === 'string' && value.length <= 40 && Number.isFinite(Date.parse(value));
const canonical = value => Array.isArray(value) ? value.map(canonical)
  : value && typeof value === 'object'
    ? Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])])) : value;

function boardContentHash(board) {
  return createHash('sha256').update(JSON.stringify(canonical({
    slug: board.slug, persona: board.agent_key ?? board.agentKey,
    title: board.title, summary: board.summary, body_md: board.body_md ?? board.bodyMd,
    executive: board.metadata?.executive,
  }))).digest('hex');
}

function cronIdentity(jobId, sessionKey, agentId) {
  const prefix = `agent:${agentId}:cron:${jobId}:run:`;
  return identifier(jobId) && ['grid', 'main'].includes(agentId) && typeof sessionKey === 'string'
    && sessionKey.startsWith(prefix) && identifier(sessionKey.slice(prefix.length));
}

function exact(value, keys) {
  return value && typeof value === 'object' && !Array.isArray(value)
    && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
}
function invalid(message) {
  const error = new Error(message);
  error.status = 409;
  throw error;
}
const revision = value => value instanceof Date ? value.toISOString() : value;

function createEchoReceiptService({ getBoard, repository, now = Date.now }) {
  async function verify(input) {
    if (!exact(input, ['job_id', 'session_key', 'agent_id', 'boards'])
        || input.agent_id !== 'grid' || !cronIdentity(input.job_id, input.session_key, input.agent_id)
        || !Array.isArray(input.boards) || input.boards.length !== TARGETS.length) {
      invalid('An attributed isolated GRID job and both exact publication receipts are required');
    }
    const checkedAt = now();
    const boards = [];
    for (const target of TARGETS) {
      const expected = input.boards.filter(board => board?.slug === target.slug);
      if (expected.length !== 1 || !exact(expected[0], ['slug', 'revision', 'content_hash'])
          || !digest(expected[0].content_hash)) invalid('Missing or invalid exact publication receipt');
      const proof = expected[0];
      const timestamp = Date.parse(proof.revision);
      if (!date(proof.revision) || timestamp > checkedAt || checkedAt - timestamp > PUBLICATION_WINDOW) {
        invalid('Publication revision is stale or invalid; no receipt was written');
      }
      const saved = await getBoard(target.slug);
      const metadata = saved?.metadata;
      const executive = metadata?.executive;
      if (!saved || saved.slug !== target.slug || saved.agent_key !== target.persona
          || saved.visibility !== 'private' || metadata?.producer !== 'openclaw'
          || metadata.action_runtime !== 'openclaw' || metadata.trust_domain !== 'private'
          || metadata.acting_agent_id !== input.agent_id || metadata.sessionKey !== input.session_key
          || revision(saved.updated_at) !== proof.revision || boardContentHash(saved) !== proof.content_hash) {
        invalid('Saved board content, revision or current job attribution did not match; no receipt was written');
      }
      if (executive?.schema_version !== 1 || !Array.isArray(executive.source_sections)
          || executive.source_sections.length > 30 || !Array.isArray(executive.items) || executive.items.length > 100
          || !date(executive.as_of) || Date.parse(executive.as_of) > checkedAt
          || !date(executive.stale_after) || !(Date.parse(executive.stale_after) > Date.parse(executive.as_of))) {
        invalid('Saved board has no valid bounded executive assessment');
      }
      const available = executive.source_sections.filter(source => source.state === 'available').length;
      boards.push({
        ...proof, persona: target.persona, as_of: executive.as_of, stale_after: executive.stale_after,
        sources: { available, total: executive.source_sections.length },
        open_items: executive.items.filter(item => !['done', 'dismissed'].includes(item.status)).length,
        gaps: executive.source_sections.filter(source => source.state !== 'available')
          .map(source => ({ id: source.id, state: source.state })),
      });
    }
    return {
      schema_version: 1, job_id: input.job_id, session_key: input.session_key,
      recorded_at: new Date(now()).toISOString(),
      verification: 'saved-content-readback', boards,
    };
  }

  async function prepare(publication) {
    const body = publication.bodyMd;
    if (typeof body !== 'string' || !body.includes('athena:echo-receipt:')) return null;
    const start = body.indexOf(MARKER);
    if (publication.slug !== TARGETS[0].slug || start < 0 || !body.endsWith('\n-->')
        || body.indexOf('athena:echo-receipt:', start + MARKER.length) !== -1) {
      invalid('Receipt transport must be one trailing GRID receipt block');
    }
    const encoded = body.slice(start + MARKER.length, -4);
    if (Buffer.byteLength(encoded) > 4096) invalid('Receipt transport exceeds its bounded schema');
    let transport;
    try { transport = JSON.parse(encoded); }
    catch { invalid('Receipt transport is not valid JSON'); }
    if (!exact(transport, ['schema_version', 'readback_at', 'boards']) || transport.schema_version !== 1
        || !date(transport.readback_at) || Date.parse(transport.readback_at) > now()
        || now() - Date.parse(transport.readback_at) > 10 * 60 * 1000) {
      invalid('Receipt requires a recent server readback time and exact schema');
    }
    const metadata = publication.metadata;
    const session = metadata?.sessionKey;
    const jobId = typeof session === 'string' ? session.split(':')[3] : '';
    const input = {
      job_id: jobId, session_key: session, agent_id: metadata?.acting_agent_id,
      boards: transport.boards,
    };
    const verified = await verify(input);
    const echo = verified.boards.find(board => board.slug === TARGETS[0].slug);
    if (boardContentHash({ ...publication, bodyMd: body.slice(0, start) }) !== echo.content_hash) {
      invalid('Receipt publication must preserve the read-back GRID content and executive assessment');
    }
    return { input, contentHash: boardContentHash(publication), readbackAt: transport.readback_at };
  }

  async function finish(plan, saved) {
    const input = { ...plan.input, boards: plan.input.boards.map(proof => proof.slug === TARGETS[0].slug
      ? { slug: proof.slug, revision: revision(saved.updated_at), content_hash: plan.contentHash } : proof) };
    const receipt = { ...await verify(input), prior_readback_at: plan.readbackAt };
    await repository.set('evidence', 'echo_receipt', receipt, 'openclaw:echo-receipt');
    return { status: 'recorded', receipt };
  }

  async function read() {
    const receipt = await repository.get('evidence', 'echo_receipt');
    const checkedAt = now();
    if (receipt === null) return { schema_version: 1, state: 'missing', receipt: null };
    if (receipt?.schema_version !== 1 || receipt.verification !== 'saved-content-readback'
        || !(cronIdentity(receipt.job_id, receipt.session_key, 'grid')
          || cronIdentity(receipt.job_id, receipt.session_key, 'main'))
        || !date(receipt.recorded_at) || Date.parse(receipt.recorded_at) > checkedAt
        || !Array.isArray(receipt.boards) || receipt.boards.length !== TARGETS.length) {
      throw new Error('Stored GRID receipt is invalid; no verification inferred');
    }
    const legacy = cronIdentity(receipt.job_id, receipt.session_key, 'main');
    let stale = legacy || checkedAt - Date.parse(receipt.recorded_at) >= MAX_AGE;
    for (const target of TARGETS) {
      const proofs = receipt.boards.filter(board => board?.slug === target.slug);
      if (proofs.length !== 1) throw new Error('Stored GRID board proof is invalid');
      const proof = proofs[0];
      const expectedPersona = legacy && target.persona === 'grid' ? 'echo' : target.persona;
      if (!digest(proof.content_hash) || proof.persona !== expectedPersona || !date(proof.revision)
          || !date(proof.as_of) || !date(proof.stale_after) || Date.parse(proof.as_of) > checkedAt
          || !(Date.parse(proof.stale_after) > Date.parse(proof.as_of))
          || !Number.isSafeInteger(proof.sources?.available) || !Number.isSafeInteger(proof.sources?.total)
          || proof.sources.available < 0 || proof.sources.total < proof.sources.available || proof.sources.total > 30
          || !Number.isSafeInteger(proof.open_items) || proof.open_items < 0 || proof.open_items > 100
          || !Array.isArray(proof.gaps) || proof.gaps.length !== proof.sources.total - proof.sources.available
          || proof.gaps.some(gap => typeof gap?.id !== 'string' || gap.id.length > 120
            || typeof gap.state !== 'string' || gap.state.length > 40)) {
        throw new Error('Stored GRID board proof is invalid');
      }
      const saved = await getBoard(target.slug);
      if (!saved || revision(saved.updated_at) !== proof.revision || boardContentHash(saved) !== proof.content_hash
          || saved.slug !== target.slug || saved.agent_key !== target.persona || saved.visibility !== 'private'
          || saved.metadata?.sessionKey !== receipt.session_key
          || saved.metadata.acting_agent_id !== (legacy ? 'main' : 'grid')
          || saved.metadata.producer !== 'openclaw' || saved.metadata.action_runtime !== 'openclaw'
          || saved.metadata.trust_domain !== 'private'
          || Date.parse(proof.stale_after) <= checkedAt) stale = true;
    }
    const partial = receipt.boards.some(board => !board.sources.total
      || board.sources.available !== board.sources.total || board.gaps.length);
    return { schema_version: 1, state: stale ? 'stale' : partial ? 'partial' : 'current', receipt };
  }
  return { prepare, finish, read };
}

module.exports = { TARGETS, MARKER, boardContentHash, cronIdentity, createEchoReceiptService };
