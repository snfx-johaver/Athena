'use strict';

const { keeperEmbeddingTarget } = require('../lib/keeperEmbeddingTarget');
const { main: stageMain } = require('./keeper-embedding-stage');

async function main() {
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
  process.env.KEEPER_EMBEDDING_STAGE_CONFIRM = 'stage-all-owners';
  await stageMain();
}

if (require.main === module) main().catch(error => {
  const code = typeof error.code === 'string' && /^[A-Z0-9_]{1,32}$/.test(error.code)
    ? error.code : 'NOMIC_CUTOVER_FAILED';
  console.error(`Keeper Nomic cutover staging failed: ${code}`);
  process.exitCode = 1;
});

module.exports = { main };
