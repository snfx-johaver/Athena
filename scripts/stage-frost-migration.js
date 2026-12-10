#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { createInventory, createVocabularyCopy, createLensesPlan, createMemoryReview,
  restoreVocabularyCopy } = require('../lib/frostMigration');
const { fingerprint } = require('../lib/keeperKnowledge');

const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const PHASES = { inventory: createInventory, vocabulary: createVocabularyCopy,
  lenses: createLensesPlan, memory: createMemoryReview };

function main(argv) {
  const args = {};
  for (let index = 0; index < argv.length; index += 2) {
    const key = argv[index];
    if (!['--phase', '--source', '--output', '--checkpoint', '--decisions', '--definitions'].includes(key)
        || !argv[index + 1] || Object.hasOwn(args, key)) throw new Error('Invalid or duplicate staging argument');
    args[key] = argv[index + 1];
  }
  const phase = args['--phase'];
  if (!Object.hasOwn(PHASES, phase) || !args['--source'] || !args['--output']
      || (phase === 'inventory') !== Boolean(args['--checkpoint'] || args['--definitions'])
      || args['--checkpoint'] && args['--definitions']
      || args['--decisions'] && phase !== 'vocabulary') {
    throw new Error('Usage: --phase inventory|vocabulary|lenses|memory --source <private-json> --output <new-private-directory> [--checkpoint <backup-for-inventory> | --definitions <scoped-definition-export>] [--decisions <vocabulary-review-json>]');
  }
  const sourcePath = fs.realpathSync(args['--source']);
  const bytes = fs.readFileSync(sourcePath);
  let input = JSON.parse(bytes.toString('utf8'));
  const definitionsPath = args['--definitions'] && fs.realpathSync(args['--definitions']);
  const definitionsBytes = definitionsPath && fs.readFileSync(definitionsPath);
  if (definitionsBytes) input = { scope: 'private', inventoryScope: 'structural-and-definitions',
    structuralInventory: input, definitionVocabulary: JSON.parse(definitionsBytes.toString('utf8')),
    structuralSha256: digest(bytes), definitionsSha256: digest(definitionsBytes) };
  const checkpointPath = args['--checkpoint'] && fs.realpathSync(args['--checkpoint']);
  const checkpoint = checkpointPath && fs.readFileSync(checkpointPath);
  if (checkpoint && digest(checkpoint) !== input.checkpoint?.sha256) throw new Error('Checkpoint bytes do not match inventory');
  const decisionsPath = args['--decisions'] && fs.realpathSync(args['--decisions']);
  const decisionsBytes = decisionsPath && fs.readFileSync(decisionsPath);
  const bundle = PHASES[phase](input, decisionsBytes ? JSON.parse(decisionsBytes.toString('utf8')) : []);
  const output = path.resolve(args['--output']);
  const parent = fs.realpathSync(path.dirname(output));
  if (parent !== path.dirname(output)) throw new Error('Staging parent must not traverse a symlink');
  const repository = fs.realpathSync(path.join(__dirname, '..'));
  const relative = path.relative(repository, parent);
  if (!relative || !relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative)) {
    throw new Error('Private migration output must be outside the repository');
  }
  if (fs.existsSync(output)) throw new Error('Staging output must be a new directory');
  fs.mkdirSync(output, { mode: 0o700 });
  const write = (name, content) => {
    const file = path.join(output, name);
    fs.writeFileSync(file, content, { mode: 0o600, flag: 'wx' });
    if (digest(fs.readFileSync(file)) !== digest(content)) throw new Error('Private staging output readback mismatch');
  };
  write('source.private.json', bytes);
  if (definitionsBytes) write('definitions.private.json', definitionsBytes);
  if (checkpoint) write('checkpoint.private.bin', checkpoint);
  if (decisionsBytes) write('decisions.private.json', decisionsBytes);
  if (phase === 'vocabulary') {
    const restored = restoreVocabularyCopy(bundle);
    if (fingerprint(restored) !== fingerprint(input.source.knowledge || input.source.definitionVocabulary)) {
      throw new Error('Vocabulary rollback comparison failed');
    }
    write('vocabulary-copy.private.json', JSON.stringify(bundle.stages[1].data.copy, null, 2) + '\n');
    write('rollback.private.json', JSON.stringify(restored, null, 2) + '\n');
  }
  write('bundle.private.json', JSON.stringify(bundle, null, 2) + '\n');
  for (const [file, original] of [[sourcePath, bytes], [checkpointPath, checkpoint], [decisionsPath, decisionsBytes],
    [definitionsPath, definitionsBytes]]) {
    if (file && digest(fs.readFileSync(file)) !== digest(original)) throw new Error('Input changed during staging; discard incomplete output');
  }
  const files = fs.readdirSync(output);
  const receipt = { schemaVersion: 1, phase, productionCutover: false,
    stageSha256: bundle.stages.at(-1).sha256, sourceSha256: digest(bytes),
    ...(definitionsBytes ? { definitionsSha256: digest(definitionsBytes) } : {}),
    files: Object.fromEntries(files.map(name => [name, digest(fs.readFileSync(path.join(output, name)))])) };
  write('receipt.json', JSON.stringify(receipt, null, 2) + '\n');
  console.log(JSON.stringify({ phase, productionCutover: false, stageSha256: receipt.stageSha256,
    ...(phase === 'vocabulary' ? { records: bundle.stages[1].data.copy.records?.length ?? null,
      unresolved: bundle.stages[1].data.unresolved.length } : {}) }));
  return receipt;
}

if (require.main === module) {
  try { main(process.argv.slice(2)); }
  catch (error) {
    console.error(`stage-frost-migration: ${error.message}`);
    process.exitCode = 1;
  }
}

module.exports = { main };
