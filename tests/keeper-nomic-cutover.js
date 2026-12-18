'use strict';

const assert = require('node:assert/strict');

function keeperNomicCutoverControls() {
  const { keeperEmbeddingTarget } = require('../lib/keeperEmbeddingTarget');

  const target = keeperEmbeddingTarget({
    KEEPER_EMBEDDING_TARGET_ENABLED: 'true',
    KEEPER_EMBEDDING_TARGET_URL: 'http://127.0.0.1:8083',
    KEEPER_EMBEDDING_TARGET_MODEL: 'nomic-embed',
    KEEPER_EMBEDDING_TARGET_DIMENSIONS: '768',
    KEEPER_EMBEDDING_TARGET_GENERATION: 'nomic-v1',
  });
  assert(target);
  assert.match(target.indexIdentity, /^keeper-generation:[a-f0-9]{64}$/);
  assert.equal(keeperEmbeddingTarget({
    KEEPER_EMBEDDING_TARGET_ENABLED: 'true',
    KEEPER_EMBEDDING_TARGET_URL: 'http://127.0.0.1:8083',
    KEEPER_EMBEDDING_TARGET_MODEL: 'qwen-fixture',
    KEEPER_EMBEDDING_TARGET_DIMENSIONS: '768',
    KEEPER_EMBEDDING_TARGET_GENERATION: 'wrong-v1',
  }).model, 'qwen-fixture');

  const source = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'scripts', 'keeper-nomic-cutover.js'), 'utf8');
  const inventory = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'scripts', 'keeper-nomic-inventory.js'), 'utf8');
  assert(source.includes('stage-all-keepers'));
  assert(source.includes('KEEPER_NOMIC_CUTOVER_QUIESCED'));
  assert(source.includes('KEEPER_NOMIC_CUTOVER_CHECKPOINT_VERIFIED'));
  assert(source.includes('KEEPER_NOMIC_CUTOVER_CHECKPOINT_RECEIPT'));
  assert(source.includes('stage-all-owners'));
  assert(source.includes('/nomic/i'));
  assert(!source.includes('KEEPER_EMBEDDING_TARGET_ACTIVATE'));
  assert(inventory.includes('default_transaction_read_only=on'));
  assert(inventory.includes('read-only-counts'));
  assert(!inventory.includes('INSERT INTO'));
  console.log('  ok keeper Nomic cutover guard and stage-only contract');
}

keeperNomicCutoverControls();
