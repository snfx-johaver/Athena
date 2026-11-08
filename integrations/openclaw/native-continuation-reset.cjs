'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');

const FILES = {
  'session-accessor.sqlite-deletion-Db73CZM2.mjs': 'd630edaad33cae0b5a1f5b16d1162666b21365af214c7164c27c3404050175e5',
  'openclaw-state-worker-runtime-C2bD2ltd.mjs': '38d17a346fb4be399346a75b9dfed64707696e1ccb36c5e656d43019e4ad862b',
};

const CANDIDATE_2026_11_1 = Object.freeze({
  files: Object.freeze([
    ['session-accessor.sqlite-entry-store-FOLWd5Yh.mjs',
      'babec1abced50bd338671e5d4ef1625b79f0c3524e6028ea99afaffd731cf446',
      'f315dee21a6aa19276e205d66ee9782e06d9cc395b003ef859856ef2405e8e00'],
    ['openclaw-state-worker-runtime-CUe5JRSS.mjs',
      '250fb8b5ec157c5e6d8d12aa8052fa52abb6018d6c4ff1b3efdceaf49fe50a6a',
      'f228c319af8b4fa3f7d93e559b80f617322c59bc60986776f63b0fad68b31966'],
  ].map(entry => Object.freeze(entry))),
  support: Object.freeze([
    ['openclaw-state-db-BcH0Z5jk.mjs', '5a6a37e3dd7979f06ac0700f1023ae98a0cdb582e033a4f09582292b5e25d75b'],
    ['openclaw-state-db-readonly-DsH78RDc.mjs', 'e79d52a7ef3d52ebe611f61d6e9c57f06093e60b463aec5b034205c1ff828470'],
    ['openclaw-state-worker-context-C00wP8pQ.mjs', 'a99081058e00bba1f47f816ba73b10c60825e956644959faf245e1ac061be410'],
    ['openclaw-state-worker-store-CBTpkpcc.mjs', '66c5b88e4679c8aab1973eeaee66a0586ca5f7f6929f3edcb7cc76833a45a6cf'],
    ['session-entry-current-admission-DvCCyjlG.mjs', 'aef223bf7f644dd75fe963efa3fcb8140c73fb85de2758a8230ddd55fb1fd303'],
    ['session-entry-current-admission.worker-C7o3gSbO.mjs', 'e34145ebc1668c38b534f697a474e8f6a89c3f489ed5a174a94caa6670eb4065'],
    ['session-entry-current-runtime-BPI8C8Zk.mjs', '09818db8887cbef8556aaa4733087af61d3b9bd37fb2c76a72a241faf6b89797'],
    ['session-entry-read-runtime-WhcqcGMD.mjs', '1aeed6140a590c603f01b47524b75d84643f40c3715ef6dc9a0773e29b13e298'],
    ['sqlite-worker-store-kAeuPdZD.mjs', 'cb9df3eb72351fa5184678ed68b3cf86de5e7ddec769999c401ce52cd8cd4d87'],
  ].map(entry => Object.freeze(entry))),
  helper: Object.freeze(['snfx-native-continuation-reset.mjs',
    '7f7b7096f523a83fe6d8c25c981e5a2769830e909fd2553bb3b294359deb397d']),
});

const CANDIDATE_HELPER_IMPORTS = Object.freeze([
  ["import { l as runOpenClawStateWriteTransaction } from './openclaw-state-db-C4vt0QCr.mjs';",
    "import { u as runOpenClawStateWriteTransaction } from './openclaw-state-db-BcH0Z5jk.mjs';"],
  ["import { i as requestSessionEntryCurrentAdmission } from './session-entry-current-admission.worker-DfG-pekq.mjs';",
    "import { r as requestSessionEntryCurrentAdmission } from './session-entry-current-admission.worker-C7o3gSbO.mjs';"],
  ["./openclaw-state-worker-context-QG0Q-biU.mjs", "./openclaw-state-worker-context-C00wP8pQ.mjs"],
  ["./openclaw-state-worker-store-CZqyEJAl.mjs", "./openclaw-state-worker-store-CBTpkpcc.mjs"],
  ["./sqlite-worker-store-DjUYjRAp.mjs", "./sqlite-worker-store-kAeuPdZD.mjs"],
  ["./session-entry-current-admission-D6fbI5HG.mjs", "./session-entry-current-admission-DvCCyjlG.mjs"],
  ["./session-entry-current-runtime-BLyUu4rN.mjs", "./session-entry-current-runtime-BPI8C8Zk.mjs"],
  ["./session-entry-read-runtime-Bm3zFuW_.mjs", "./session-entry-read-runtime-WhcqcGMD.mjs"],
  ["./openclaw-state-db-readonly-BIkj_Itn.mjs", "./openclaw-state-db-readonly-DsH78RDc.mjs"],
]);

function patchNativeContinuityReset(name, source, candidate = false) {
  const targets = candidate ? CANDIDATE_2026_11_1.files : Object.entries(FILES);
  const names = new Set(targets.map(entry => Array.isArray(entry) ? entry[0] : entry));
  const deletionOwner = candidate
    ? 'session-accessor.sqlite-entry-store-FOLWd5Yh.mjs'
    : 'session-accessor.sqlite-deletion-Db73CZM2.mjs';
  const before = name === deletionOwner
    ? '\t\t\tassertCurrent();\n\t\t\tif (execution && repositoryWorkspaces.length > 0) {'
    : '\tif (command.type === "githubPublication.prepareSessionReceiptDeletion")';
  if (!names.has(name) || source.split(before).length !== 2) {
    throw new Error('Native continuity reset owner anchor missing or ambiguous');
  }
  if (name === deletionOwner) {
    const resetGuard = candidate ? 'if (options.contextReset)' : 'if (options.contextReset && !actor)';
    return "import { revokeNativeContinuityBeforeReset } from './snfx-native-continuation-reset.mjs';\n"
      + source.replace(before, '\t\t\tassertCurrent();\n'
        + `\t\t\t${resetGuard} await revokeNativeContinuityBeforeReset(scope, targets, () => {\n`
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

function candidateResetHelper() {
  let helper = fs.readFileSync(path.join(__dirname, 'native-continuation-reset.mjs'), 'utf8');
  for (const [before, after] of CANDIDATE_HELPER_IMPORTS) {
    if (helper.split(before).length !== 2) throw new Error('Candidate native reset helper import missing or ambiguous');
    helper = helper.replace(before, after);
  }
  return helper;
}

function prepareNativeContinuityResetPatch2026111(root) {
  const packageInfo = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  if (packageInfo.version !== '2026.11.1') {
    throw new Error('Only qualified OpenClaw 2026.11.1 native continuity resets are supported');
  }
  const dist = path.join(root, 'dist');
  for (const [name, expected] of CANDIDATE_2026_11_1.support) {
    if (!expected) throw new Error(`Missing candidate native reset support pin: ${name}`);
    const bytes = fs.readFileSync(path.join(dist, name));
    if (createHash('sha256').update(bytes).digest('hex') !== expected) {
      throw new Error(`Unqualified OpenClaw 2026.11.1 native reset support: ${name}`);
    }
  }
  const outputs = [];
  for (const [name, before, after] of CANDIDATE_2026_11_1.files) {
    const file = path.join(dist, name);
    const bytes = fs.readFileSync(file);
    if (createHash('sha256').update(bytes).digest('hex') !== before) {
      throw new Error(`Unqualified OpenClaw 2026.11.1 native continuity reset owner: ${name}`);
    }
    const content = patchNativeContinuityReset(name, bytes.toString('utf8'), true);
    if (after && createHash('sha256').update(content).digest('hex') !== after) {
      throw new Error(`OpenClaw 2026.11.1 native reset output mismatch: ${name}`);
    }
    outputs.push([file, content]);
  }
  const [helperName, helperHash] = CANDIDATE_2026_11_1.helper;
  const helperFile = path.join(dist, helperName);
  if (fs.existsSync(helperFile)) throw new Error(`OpenClaw 2026.11.1 native reset helper already exists: ${helperName}`);
  const helper = candidateResetHelper();
  if (helperHash && createHash('sha256').update(helper).digest('hex') !== helperHash) {
    throw new Error('OpenClaw 2026.11.1 native reset helper output mismatch');
  }
  outputs.push([helperFile, helper]);
  return outputs;
}

module.exports = { FILES, CANDIDATE_2026_11_1, patchNativeContinuityReset,
  prepareNativeContinuityResetPatch, prepareNativeContinuityResetPatch2026111, candidateResetHelper };
