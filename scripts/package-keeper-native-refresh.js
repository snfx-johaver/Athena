'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const FILES = [
  'lib/keeperInventory.js',
  'lib/keeperInventorySources.js',
  'lib/keeperKnowledge.js',
  'lib/keeperKnowledgeProjection.js',
  'scripts/keeper-native-import.js',
  'scripts/keeper-native-unifi-refresh.js',
  'scripts/keeper-native-knowledge-sync.js',
];

function packageKeeperNativeRefresh(outputDirectory) {
  const output = path.resolve(outputDirectory);
  if (fs.existsSync(output)) throw new Error('Keeper refresh package output must not already exist');
  fs.mkdirSync(output, { recursive: false, mode: 0o700 });
  const entries = {};
  try {
    for (const relative of FILES) {
      const source = path.join(__dirname, '..', relative);
      const destination = path.join(output, relative);
      fs.mkdirSync(path.dirname(destination), { recursive: true, mode: 0o700 });
      const content = fs.readFileSync(source);
      fs.writeFileSync(destination, content, { flag: 'wx', mode: 0o600 });
      entries[relative] = crypto.createHash('sha256').update(content).digest('hex');
    }
    fs.writeFileSync(path.join(output, 'manifest.json'), JSON.stringify({
      format: 'keeper-native-refresh-package-v1',
      includesSecrets: false,
      includesDependencies: false,
      files: entries,
    }, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
    return { output_directory: output, files: Object.keys(entries).length, includes_secrets: false };
  } catch (error) {
    throw new Error(`Keeper refresh package creation failed; inspect the partial private output (${error.message})`);
  }
}

if (require.main === module) {
  const args = process.argv.slice(2);
  if (args.length !== 1) throw new Error('Usage: node scripts/package-keeper-native-refresh.js <new-output-directory>');
  try {
    console.log(JSON.stringify(packageKeeperNativeRefresh(args[0])));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}

module.exports = { FILES, packageKeeperNativeRefresh };
