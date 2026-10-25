'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');

const FILES = {
  'session-accessor.sqlite-deletion-Db73CZM2.mjs': 'd630edaad33cae0b5a1f5b16d1162666b21365af214c7164c27c3404050175e5',
  'openclaw-state-worker-runtime-C2bD2ltd.mjs': '38d17a346fb4be399346a75b9dfed64707696e1ccb36c5e656d43019e4ad862b',
};

function patchNativeContinuityReset(name, source) {
  const before = name === 'session-accessor.sqlite-deletion-Db73CZM2.mjs'
    ? '\t\t\tassertCurrent();\n\t\t\tif (execution && repositoryWorkspaces.length > 0) {'
    : '\tif (command.type === "githubPublication.prepareSessionReceiptDeletion")';
  if (!Object.hasOwn(FILES, name) || source.split(before).length !== 2) {
    throw new Error('Native continuity reset owner anchor missing or ambiguous');
  }
  if (name === 'session-accessor.sqlite-deletion-Db73CZM2.mjs') {
    return "import { revokeNativeContinuityBeforeReset } from './snfx-native-continuation-reset.mjs';\n"
      + source.replace(before, '\t\t\tassertCurrent();\n'
        + '\t\t\tif (options.contextReset && !actor) await revokeNativeContinuityBeforeReset(scope, targets, () => {\n'
        + '\t\t\t\toptions.assertSourceCurrent?.();\n\t\t\t\tassertCurrent();\n\t\t\t});\n'
        + '\t\t\tif (execution && repositoryWorkspaces.length > 0) {');
  }
  return "import { revokeNativeContinuityInDatabase } from './snfx-native-continuation-reset.mjs';\n"
    + source.replace(before,
      '\tif (command.type === "subagents.revokeContinuity") return revokeNativeContinuityInDatabase(database, command.input);\n' + before);
}

function prepareNativeContinuityResetPatch(root) {
  const outputs = Object.entries(FILES).map(([name, hash]) => {
    const file = path.join(root, 'dist', name);
    const bytes = fs.readFileSync(file);
    if (createHash('sha256').update(bytes).digest('hex') !== hash) {
      throw new Error(`Unqualified native continuity reset owner: ${name}`);
    }
    return [file, patchNativeContinuityReset(name, bytes.toString('utf8'))];
  });
  outputs.push([path.join(root, 'dist', 'snfx-native-continuation-reset.mjs'),
    fs.readFileSync(path.join(__dirname, 'native-continuation-reset.mjs'), 'utf8')]);
  return outputs;
}

module.exports = { FILES, patchNativeContinuityReset, prepareNativeContinuityResetPatch };
