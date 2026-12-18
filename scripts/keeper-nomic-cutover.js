'use strict';

const { readFile } = require('node:fs/promises');
const { createHash } = require('node:crypto');
const { generateEmbedding, assertEmbedding, MAX_INPUT_CHARS } = require('../social/embeddings');
const { keeperEmbeddingTarget } = require('../lib/keeperEmbeddingTarget');
const { main: stageMain } = require('./keeper-embedding-stage');

const PARITY_SAMPLE_COUNT = 50;
const MINIMUM_COSINE = 0.9999;

function parityError(code) {
  return Object.assign(new Error(code), { code });
}

function unitVector(vector, dimensions) {
  assertEmbedding(vector, dimensions);
  const scale = Math.max(...vector.map(Math.abs));
  if (!scale) throw parityError('NOMIC_PARITY_ZERO_VECTOR');
  const scaled = vector.map(value => value / scale);
  const norm = Math.hypot(...scaled);
  return scaled.map(value => value / norm);
}

async function verifyParity(samples, config, embed = generateEmbedding) {
  if (!Array.isArray(samples) || samples.length !== PARITY_SAMPLE_COUNT
      || new Set(samples.map(sample => sample?.input)).size !== PARITY_SAMPLE_COUNT) {
    throw parityError('NOMIC_PARITY_SAMPLES_INVALID');
  }
  // Reject the whole artifact before making any provider request.
  const baseline = samples.map(sample => {
    if (typeof sample?.input !== 'string' || !sample.input.trim()
        || sample.input !== sample.input.trim() || sample.input.length > MAX_INPUT_CHARS) {
      throw parityError('NOMIC_PARITY_SAMPLES_INVALID');
    }
    return unitVector(sample.embedding, config.dimensions);
  });
  let minimumCosine = 1;
  for (let index = 0; index < samples.length; index++) {
    const actual = unitVector(await embed(samples[index].input, config), config.dimensions);
    const cosine = actual.reduce((sum, value, dimension) => sum + value * baseline[index][dimension], 0);
    minimumCosine = Math.min(minimumCosine, cosine);
  }
  const parity = {
    samples: PARITY_SAMPLE_COUNT, minimumCosine, threshold: MINIMUM_COSINE,
    passed: minimumCosine >= MINIMUM_COSINE,
    generation: config.indexIdentity, dimensions: config.dimensions,
    sampleSha256: createHash('sha256').update(JSON.stringify(samples)).digest('hex'),
  };
  if (!parity.passed) throw Object.assign(parityError('NOMIC_PARITY_BELOW_THRESHOLD'), { parity });
  return parity;
}

async function main({ stage = stageMain, embed = generateEmbedding } = {}) {
  const config = keeperEmbeddingTarget();
  if (!config) {
    throw Object.assign(new Error('Explicit Nomic target configuration required'), { code: 'NOMIC_CUTOVER_TARGET_REQUIRED' });
  }
  if (!/nomic/i.test(config.model)) {
    throw Object.assign(new Error('Nomic cutover requires a Nomic provider model'), { code: 'NOMIC_CUTOVER_MODEL_REQUIRED' });
  }
  if (process.env.KEEPER_NOMIC_CUTOVER_CONFIRM !== 'stage-all-keepers') {
    throw Object.assign(new Error('Explicit Nomic cutover confirmation required'), { code: 'NOMIC_CUTOVER_CONFIRM_REQUIRED' });
  }
  if (process.env.KEEPER_NOMIC_CUTOVER_QUIESCED !== 'true') {
    throw Object.assign(new Error('Explicit quiescence confirmation required for Nomic cutover staging'), {
      code: 'NOMIC_CUTOVER_NOT_QUIESCED',
    });
  }
  if (process.env.KEEPER_NOMIC_CUTOVER_CHECKPOINT_VERIFIED !== 'true'
      || !/^[a-zA-Z0-9._:-]{1,200}$/.test(process.env.KEEPER_NOMIC_CUTOVER_CHECKPOINT_RECEIPT || '')) {
    throw Object.assign(new Error('Verified checkpoint receipt required before Nomic cutover staging'), {
      code: 'NOMIC_CUTOVER_CHECKPOINT_REQUIRED',
    });
  }
  const samplesFile = process.env.KEEPER_NOMIC_PARITY_SAMPLES_FILE;
  if (!samplesFile) throw parityError('NOMIC_PARITY_SAMPLES_REQUIRED');
  const artifact = JSON.parse(await readFile(samplesFile, 'utf8'));
  const parity = await verifyParity(artifact.samples, config, embed);
  console.log(JSON.stringify({ parity }));
  const previousConfirm = process.env.KEEPER_EMBEDDING_STAGE_CONFIRM;
  try {
    process.env.KEEPER_EMBEDDING_STAGE_CONFIRM = 'stage-all-owners';
    await stage();
  } finally {
    if (previousConfirm === undefined) delete process.env.KEEPER_EMBEDDING_STAGE_CONFIRM;
    else process.env.KEEPER_EMBEDDING_STAGE_CONFIRM = previousConfirm;
  }
}

if (require.main === module) main().catch(error => {
  const code = typeof error.code === 'string' && /^[A-Z0-9_]{1,32}$/.test(error.code)
    ? error.code : 'NOMIC_CUTOVER_FAILED';
  if (error.parity) console.error(JSON.stringify({ parity: error.parity }));
  console.error(`Keeper Nomic cutover staging failed: ${code}`);
  process.exitCode = 1;
});

module.exports = { main, verifyParity };
