'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { packageBoardPublisher } = require('./package-board-publisher');

const PLUGIN_FILES = ['index.mjs', 'board-facts.mjs', 'board-tools.mjs', 'openclaw.plugin.json', 'package.json'];
const PRESENTATION_FILES = [
  'presentation.mjs', 'pulse-refresh.mjs', 'widget-coordinator.cjs', 'widget-catalog.cjs',
  'frost-executive-metadata.cjs', 'envoy-draft-contract.cjs', 'envoy-preview-result.cjs',
  'board-automations.cjs', 'board-products.cjs', 'personas.cjs',
];

function keeperNativeSources(inputFiles) {
  const source = path.join(__dirname, 'snfx-keeper-native');
  const files = inputFiles === undefined
    ? new Map(PLUGIN_FILES.map(name => [name, fs.readFileSync(path.join(source, name))]))
    : new Map(inputFiles);
  if (files.size !== PLUGIN_FILES.length || PLUGIN_FILES.some(name => !Buffer.isBuffer(files.get(name)))) {
    throw new Error('Keeper packaging requires the complete source file set');
  }
  const original = files.get('board-tools.mjs').toString('utf8');
  const dependency = "'../snfx-board-publisher/presentation.mjs'";
  if (original.split(dependency).length !== 2) {
    throw new Error('Keeper presentation dependency anchor must occur exactly once');
  }
  files.set('board-tools.mjs', Buffer.from(original.replace(dependency, "'./presentation/presentation.mjs'")));
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'athena-keeper-presentation-'));
  try {
    const publisher = path.join(scratch, 'canonical');
    packageBoardPublisher(publisher);
    for (const name of PRESENTATION_FILES) {
      files.set(`presentation/${name}`, fs.readFileSync(path.join(publisher, name)));
    }
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
  return files;
}

function packageKeeperNative(destination) {
  if (typeof destination !== 'string' || !destination.trim()) throw new Error('A new output directory is required');
  const output = path.resolve(destination);
  if (fs.existsSync(output)) throw new Error('Output directory already exists; refusing to overwrite it');
  const files = keeperNativeSources();
  fs.mkdirSync(output);
  const manifest = [];
  for (const [name, content] of files) {
    const target = path.join(output, ...name.split('/'));
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, content, { flag: 'wx', mode: 0o644 });
    manifest.push({ path: name, bytes: content.length,
      sha256: crypto.createHash('sha256').update(content).digest('hex') });
  }
  return { output, files: manifest };
}

if (require.main === module) {
  try {
    if (process.argv.length !== 3) throw new Error('Usage: node package-keeper-native.js NEW_OUTPUT_DIRECTORY');
    console.log(JSON.stringify(packageKeeperNative(process.argv[2]), null, 2));
  } catch (error) {
    console.error(`OpenClaw Keeper packaging failed: ${error.message}`);
    process.exitCode = 1;
  }
}

module.exports = { PLUGIN_FILES, PRESENTATION_FILES, keeperNativeSources, packageKeeperNative };
