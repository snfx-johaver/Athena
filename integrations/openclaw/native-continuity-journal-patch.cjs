'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');

const INPUTS = {
  'subagent-registry.store.sqlite-2_jZFaYc.mjs': '31cddd04da3a9e95c5a2233a7e7584612d5a1943f695fe03a2b3222c0566c96b',
  'openclaw-state-read-worker-cK1CpIpd.mjs': 'cecbe2af931e2b82f26f1e79058fbb8667bd74ed6edefb09cce3b41985358c77',
  'state/openclaw-state-read.worker.js': 'b42d5382572c16810bd6b82b43af87c93eb2b347b366a065e4811b5b2f9b4236',
  'github-personal-publication-lifecycle-BSt1tezv.mjs': 'b661c79c2a0c5c41cd9e168a6011ca982076ca803360b155f5a91be2afcb24f7',
  'session-key-CmZ4o9-l.mjs': '639561689d10dcbe19e75ce8e3c4f013ba2ecbf74f0af40b879eed1063b43b7e',
};

function replaceOnce(source, before, after) {
  if (source.split(before).length !== 2) throw new Error('Native continuity SQL anchor missing or ambiguous');
  return source.replace(before, after);
}

function patchRegistrySql(source) {
  return "import { archiveNativeContinuity } from './snfx-native-continuity-sql.mjs';\n"
    + replaceOnce(source,
      'function writeSubagentRunValuesInDatabase(database, values, deleteRunIds) {',
      'function writeSubagentRunValuesInDatabase(database, values, deleteRunIds) {\n'
      + '\tarchiveNativeContinuity(database.db, values, deleteRunIds);');
}

function patchReadCapture(source) {
  let result = replaceOnce(source, 'function captureCommand(command) {',
    "function captureCommand(command) {\n\tif (command.type === 'subagents.continuity') {\n"
    + "\t\tif (!isNativeContinuityCommand(command)) throw new Error('Invalid native continuity read binding');\n"
    + '\t\treturn { type: command.type, runId: command.runId, requester: { ...command.requester } };\n\t}');
  result = replaceOnce(result, '\tif (command.type === "subagents.runs") return bytes +',
    "\tif (command.type === 'subagents.continuity') return bytes + Buffer.byteLength(JSON.stringify(command), 'utf8');\n"
    + '\tif (command.type === "subagents.runs") return bytes +');
  return result;
}

function patchReadWorker(source) {
  let result = patchReadCapture(source);
  result = replaceOnce(result, ' || input.command.type === "subagents.runs" &&',
    ' || isNativeContinuityCommand(input.command) || input.command.type === "subagents.runs" &&');
  result = replaceOnce(result,
    '\t\t\t\t\tif (command.type === "subagents.runs") return readSubagentRunsInWorker(db, command);',
    "\t\t\t\t\tif (command.type === 'subagents.continuity') return readNativeContinuity(db, command);\n"
    + '\t\t\t\t\tif (command.type === "subagents.runs") return readSubagentRunsInWorker(db, command);');
  return "import { isNativeContinuityCommand, readNativeContinuity } from '../snfx-native-continuity-sql.mjs';\n" + result;
}

function patchLifecycleOwner(source) {
  let result = replaceOnce(source, 'if (existing.length === 0 || params.sessionKeys.length === 0) return;',
    'if (params.sessionKeys.length === 0) return;');
  result = replaceOnce(result,
    '\t\tconst query = getNodeSqliteKysely(db);\n\t\tconst tombstones =',
    '\t\tinvalidateNativeContinuity(db, { agentId: params.agentId, generations: params.generations });\n'
    + '\t\tconst query = getNodeSqliteKysely(db);\n\t\tconst tombstones =');
  return "import { invalidateNativeContinuity } from './snfx-native-continuity-sql.mjs';\n" + result;
}

function prepareNativeContinuityJournalPatch(root) {
  const sources = new Map();
  for (const [name, expected] of Object.entries(INPUTS)) {
    const file = path.join(root, 'dist', name);
    const bytes = fs.readFileSync(file);
    if (createHash('sha256').update(bytes).digest('hex') !== expected) {
      throw new Error(`Expected pinned OpenClaw 2026.10.6 continuity SQL owner: ${name}`);
    }
    sources.set(name, bytes.toString('utf8'));
  }
  const outputs = [
    ['subagent-registry.store.sqlite-2_jZFaYc.mjs', patchRegistrySql],
    ['openclaw-state-read-worker-cK1CpIpd.mjs', source =>
      "import { isNativeContinuityCommand } from './snfx-native-continuity-sql.mjs';\n" + patchReadCapture(source)],
    ['state/openclaw-state-read.worker.js', patchReadWorker],
    ['github-personal-publication-lifecycle-BSt1tezv.mjs', patchLifecycleOwner],
  ].map(([name, patch]) => [path.join(root, 'dist', name), patch(sources.get(name))]);
  const helper = fs.readFileSync(path.join(__dirname, 'native-continuity-journal.mjs'), 'utf8');
  outputs.push([path.join(root, 'dist', 'snfx-native-continuity-sql.mjs'),
    "import { r as isIncognitoSessionKey } from './session-key-CmZ4o9-l.mjs';\n" + helper
    + '\nexport const { archiveNativeContinuity, invalidateNativeContinuity, isNativeContinuityCommand,'
    + ' readNativeContinuity } = createNativeContinuityJournal(isIncognitoSessionKey);\n']);
  return outputs;
}

module.exports = { INPUTS, patchRegistrySql, patchReadCapture, patchReadWorker,
  patchLifecycleOwner, prepareNativeContinuityJournalPatch };
