'use strict';

const fs = require('node:fs');
const { createHash } = require('node:crypto');
const { StringDecoder } = require('node:string_decoder');
const { text, uuid } = require('./keeperKnowledge');

const FORMAT = 'keeper-embedding-seed-v1';
const MAX_ROWS = 50000;
const MAX_BYTES = 256 * 1024 * 1024;
const MAX_LINE = 1024 * 1024;
const SHA256 = /^[a-f0-9]{64}$/;

function seedError(code) {
  return Object.assign(new Error(code), { code });
}

function assertSeedHeader(header, config) {
  const proof = header?.provenance;
  const coverage = proof?.coverage;
  const parity = proof?.parity;
  if (header?.format !== FORMAT || !/^keeper-generation:[a-f0-9]{64}$/.test(header.generation || '')
      || header.generation !== config.indexIdentity || header.model !== config.model
      || header.dimensions !== config.dimensions
      || !SHA256.test(proof?.dumpSha256 || '') || !SHA256.test(proof?.completionReceiptSha256 || '')
      || !SHA256.test(proof?.parityReceiptSha256 || '')
      || coverage?.complete !== true || !SHA256.test(coverage.receipt || '')
      || !Number.isSafeInteger(coverage.sourceCount) || coverage.sourceCount < 1 || coverage.sourceCount > MAX_ROWS
      || !Number.isSafeInteger(coverage.ownerCount) || coverage.ownerCount < 1
      || coverage.targetCount !== coverage.sourceCount
      || ['missingCount', 'unexpectedCount', 'mismatchedCount', 'sourceFingerprintMismatch']
        .some(key => coverage[key] !== 0)
      || parity?.passed !== true || parity.samples !== 50 || parity.threshold !== 0.9999
      || !Number.isFinite(parity.minimumCosine) || parity.minimumCosine < 0.9999 || parity.minimumCosine > 1
      || parity.generation !== header.generation || parity.dimensions !== header.dimensions
      || !SHA256.test(parity.sampleSha256 || '')) {
    throw seedError('STAGE_SEED_BINDING_INVALID');
  }
}

function assertSeedVector(vector, dimensions) {
  if (!Array.isArray(vector) || vector.length !== dimensions
      || !vector.every(value => Number.isFinite(value) && Number.isFinite(Math.fround(value)))
      || !vector.some(value => Math.fround(value) !== 0)) {
    throw seedError('STAGE_SEED_VECTOR_INVALID');
  }
}

function assertSeedRow(row, dimensions) {
  if (row?.owner !== text(row?.owner, 'seed owner')
      || row.observation_id !== uuid(row.observation_id, 'seed observation')
      || !Number.isInteger(row.revision) || row.revision < 1 || row.revision >= 2147483647
      || !SHA256.test(row.content_sha256 || '')) throw seedError('STAGE_SEED_ROW_INVALID');
  assertSeedVector(row.embedding, dimensions);
}

function validateSeed(seed, config) {
  assertSeedHeader(seed?.header, config);
  if (!Array.isArray(seed.rows) || seed.rows.length !== seed.header.provenance.coverage.sourceCount) {
    throw seedError('STAGE_SEED_COUNT_INVALID');
  }
  const owners = new Map(), keys = new Set();
  for (const row of seed.rows) {
    assertSeedRow(row, config.dimensions);
    const key = JSON.stringify([row.owner, row.observation_id, row.revision]);
    if (keys.has(key)) throw seedError('STAGE_SEED_DUPLICATE');
    keys.add(key);
    if (!owners.has(row.owner)) owners.set(row.owner, []);
    owners.get(row.owner).push(row);
  }
  return owners;
}

async function hashFile(file) {
  const digest = createHash('sha256');
  for await (const chunk of fs.createReadStream(file)) digest.update(chunk);
  return digest.digest('hex');
}

async function readSeedProvenance({ dumpFile, completionFile, parityFile }, config) {
  if (![dumpFile, completionFile, parityFile].every(file => typeof file === 'string' && file)) {
    throw seedError('STAGE_SEED_PROOF_REQUIRED');
  }
  async function receipt(file) {
    const stat = await fs.promises.stat(file);
    if (!stat.isFile() || stat.size > MAX_LINE) throw seedError('STAGE_SEED_RECEIPT_INVALID');
    const bytes = await fs.promises.readFile(file);
    if (bytes.length > MAX_LINE) throw seedError('STAGE_SEED_RECEIPT_INVALID');
    return { value: JSON.parse(bytes.toString('utf8')), sha256: createHash('sha256').update(bytes).digest('hex') };
  }
  const completion = await receipt(completionFile);
  const parity = await receipt(parityFile);
  const originalStage = completion.value.kind === 'stageComplete';
  const dimensions = originalStage && completion.value.dimensions === undefined
    ? completion.value.parity?.dimensions : completion.value.dimensions;
  if (completion.value.generation !== config.indexIdentity || dimensions !== config.dimensions) {
    throw seedError('STAGE_SEED_BINDING_INVALID');
  }
  const pick = (record, keys) => Object.fromEntries(keys.map(key => [key, record?.[key]]));
  const parityKeys = ['passed', 'samples', 'threshold', 'minimumCosine',
    'generation', 'dimensions', 'sampleSha256'];
  const parityProof = pick(parity.value.parity || parity.value, parityKeys);
  if (originalStage && (completion.value.separateDatabase !== true
      || completion.value.unixSocket !== true || completion.value.productionWrites !== 0
      || completion.value.activated !== false || completion.value.legacyVectorsUnchanged !== true
      || completion.value.spotRecall?.queries !== 3 || completion.value.spotRecall.matches !== 3
      || JSON.stringify(pick(completion.value.parity, parityKeys)) !== JSON.stringify(parityProof))) {
    throw seedError('STAGE_SEED_COMPLETION_INVALID');
  }
  const header = {
    format: FORMAT, generation: config.indexIdentity, dimensions: config.dimensions, model: config.model,
    provenance: {
      dumpSha256: await hashFile(dumpFile), completionReceiptSha256: completion.sha256,
      parityReceiptSha256: parity.sha256,
      coverage: pick(completion.value.coverage, ['complete', 'receipt', 'ownerCount', 'sourceCount',
        'targetCount', 'missingCount', 'unexpectedCount', 'mismatchedCount', 'sourceFingerprintMismatch']),
      parity: parityProof,
    },
  };
  assertSeedHeader(header, config);
  return header;
}

async function readEmbeddingSeed(file, expectedSha256, config) {
  if (!SHA256.test(expectedSha256 || '')) throw seedError('STAGE_SEED_DIGEST_REQUIRED');
  const digest = createHash('sha256'), decoder = new StringDecoder('utf8');
  const seed = { header: null, rows: [] };
  let pending = '', bytes = 0;
  function line(value) {
    let record;
    try { record = JSON.parse(value); }
    catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
      throw seedError('STAGE_SEED_FORMAT_INVALID');
    }
    if (!seed.header) {
      assertSeedHeader(record, config);
      seed.header = record;
    } else {
      assertSeedRow(record, config.dimensions);
      seed.rows.push(record);
      if (seed.rows.length > MAX_ROWS) throw seedError('STAGE_SEED_COUNT_INVALID');
    }
  }
  for await (const chunk of fs.createReadStream(file, { highWaterMark: 65536 })) {
    bytes += chunk.length;
    if (bytes > MAX_BYTES) throw seedError('STAGE_SEED_SIZE_EXCEEDED');
    digest.update(chunk);
    pending += decoder.write(chunk);
    let end;
    while ((end = pending.indexOf('\n')) !== -1) {
      if (end > MAX_LINE) throw seedError('STAGE_SEED_SIZE_EXCEEDED');
      line(pending.slice(0, end));
      pending = pending.slice(end + 1);
    }
    if (pending.length > MAX_LINE) throw seedError('STAGE_SEED_SIZE_EXCEEDED');
  }
  pending += decoder.end();
  if (pending) line(pending);
  if (digest.digest('hex') !== expectedSha256) throw seedError('STAGE_SEED_DIGEST_MISMATCH');
  validateSeed(seed, config);
  return seed;
}

async function writeEmbeddingSeed(file, seed, config) {
  validateSeed(seed, config);
  const handle = await fs.promises.open(file, 'wx', 0o600);
  const digest = createHash('sha256');
  let bytes = 0;
  try {
    for (const record of [seed.header, ...seed.rows]) {
      const line = JSON.stringify(record) + '\n';
      bytes += Buffer.byteLength(line);
      if (bytes > MAX_BYTES || line.length > MAX_LINE) throw seedError('STAGE_SEED_SIZE_EXCEEDED');
      digest.update(line);
      await handle.writeFile(line, 'utf8');
    }
  } catch (error) {
    await handle.close();
    await fs.promises.unlink(file);
    throw error;
  }
  await handle.close();
  return { sha256: digest.digest('hex'), rows: seed.rows.length, bytes };
}

module.exports = {
  assertSeedHeader, assertSeedVector, validateSeed, seedError,
  readSeedProvenance, readEmbeddingSeed, writeEmbeddingSeed,
};
