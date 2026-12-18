'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { main, verifyParity } = require('../scripts/keeper-nomic-cutover');

async function keeperNomicCutoverControls() {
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

  const config = { ...target, dimensions: 3 };
  const samples = Array.from({ length: 50 }, (_, index) => ({
    input: `Keeper parity fixture ${index}`, embedding: [1, 0, 0],
  }));
  let calls = 0;
  const matching = async (_input, resolved) => {
    calls++;
    assert.equal(resolved, config);
    return [2, 0, 0];
  };
  const passed = await verifyParity(samples, config, matching);
  assert.equal(passed.samples, 50);
  assert.equal(passed.minimumCosine, 1);
  assert.equal(passed.passed, true);
  assert.equal(calls, 50);
  assert.match(passed.sampleSha256, /^[a-f0-9]{64}$/);
  assert(!JSON.stringify(passed).includes(samples[0].input), 'receipts must not disclose sample content');
  for (const cosine of [0.99989, 0.9999, 0.99991]) {
    const embed = async () => [cosine, Math.sqrt(1 - cosine * cosine), 0];
    if (cosine < 0.9999) {
      await assert.rejects(verifyParity(samples, config, embed), error =>
        error.code === 'NOMIC_PARITY_BELOW_THRESHOLD' && error.parity.minimumCosine < 0.9999);
    } else {
      assert((await verifyParity(samples, config, embed)).minimumCosine >= 0.9999);
    }
  }
  await assert.rejects(verifyParity(samples, config, async input =>
    input === samples[49].input ? [0, 1, 0] : [1, 0, 0]), error =>
    error.code === 'NOMIC_PARITY_BELOW_THRESHOLD' && error.parity.minimumCosine === 0,
  'one failed sample cannot hide behind an average');
  for (const invalid of [
    samples.slice(1), [...samples, samples[0]], samples.map(() => samples[0]),
    samples.map((sample, index) => index === 49 ? { ...sample, input: ' ' } : sample),
    samples.map((sample, index) => index === 49 ? { ...sample, input: 'x'.repeat(8001) } : sample),
    samples.map((sample, index) => index === 49 ? { ...sample, embedding: [0, 0, 0] } : sample),
    samples.map((sample, index) => index === 49 ? { ...sample, embedding: [1, 0] } : sample),
    samples.map((sample, index) => index === 49 ? { ...sample, embedding: [NaN, 0, 0] } : sample),
  ]) {
    await assert.rejects(verifyParity(invalid, config, () => assert.fail('invalid artifact contacted provider')));
  }
  for (const invalid of [[0, 0, 0], [1, 0], [Infinity, 0, 0]]) {
    await assert.rejects(verifyParity(samples, config, async () => invalid));
  }
  await assert.rejects(verifyParity(samples, config, async () => { throw new Error('provider failed'); }), /provider failed/);
  const extreme = samples.map(sample => ({ ...sample, embedding: [1e300, 1e300, 0] }));
  assert((await verifyParity(extreme, config, async () => [1e-300, 1e-300, 0])).minimumCosine > 0.9999);
  console.log('  ok exact 50-sample minimum-cosine gate, invalid vectors and failing controls');

  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'keeper-parity-'));
  const file = path.join(directory, 'samples.json');
  const environment = {
    KEEPER_EMBEDDING_TARGET_ENABLED: 'true', KEEPER_EMBEDDING_TARGET_URL: 'http://127.0.0.1:8083',
    KEEPER_EMBEDDING_TARGET_MODEL: 'nomic-embed', KEEPER_EMBEDDING_TARGET_DIMENSIONS: '3',
    KEEPER_EMBEDDING_TARGET_GENERATION: 'parity-fixture',
    KEEPER_NOMIC_CUTOVER_CONFIRM: 'stage-all-keepers', KEEPER_NOMIC_CUTOVER_QUIESCED: 'true',
    KEEPER_NOMIC_CUTOVER_CHECKPOINT_VERIFIED: 'true', KEEPER_NOMIC_CUTOVER_CHECKPOINT_RECEIPT: 'fixture',
    KEEPER_NOMIC_PARITY_SAMPLES_FILE: file, KEEPER_EMBEDDING_STAGE_CONFIRM: 'previous-confirmation',
  };
  const previous = Object.fromEntries(Object.keys(environment).map(key => [key, process.env[key]]));
  const log = console.log;
  let stages = 0;
  const stage = async () => {
    stages++;
    assert.equal(process.env.KEEPER_EMBEDDING_STAGE_CONFIRM, 'stage-all-owners');
  };
  try {
    Object.assign(process.env, environment);
    delete process.env.KEEPER_NOMIC_PARITY_SAMPLES_FILE;
    await assert.rejects(main({ stage }), error => error.code === 'NOMIC_PARITY_SAMPLES_REQUIRED');
    process.env.KEEPER_NOMIC_PARITY_SAMPLES_FILE = file;
    await fs.writeFile(file, JSON.stringify({ samples }));
    await assert.rejects(main({ stage, embed: async () => [0, 1, 0] }),
      error => error.code === 'NOMIC_PARITY_BELOW_THRESHOLD');
    assert.equal(stages, 0, 'parity failure must prevent any staging/database call');
    console.log = () => {};
    await main({ stage, embed: async () => [1, 0, 0] });
    assert.equal(stages, 1);
    assert.equal(process.env.KEEPER_EMBEDDING_STAGE_CONFIRM, 'previous-confirmation');
    await assert.rejects(main({ stage: async () => { throw new Error('staging failed'); },
      embed: async () => [1, 0, 0] }), /staging failed/);
    assert.equal(process.env.KEEPER_EMBEDDING_STAGE_CONFIRM, 'previous-confirmation');
  } finally {
    console.log = log;
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await fs.rm(file, { force: true });
    await fs.rmdir(directory);
  }
  console.log('  ok missing/failed parity prevents full staging; passing gate restores command environment');
}

keeperNomicCutoverControls().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
