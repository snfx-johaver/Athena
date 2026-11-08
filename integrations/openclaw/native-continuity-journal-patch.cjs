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

const CANDIDATE_2026_11_1 = Object.freeze({
  files: Object.freeze([
    ['subagent-registry.store.sqlite-B-QGYvEq.mjs',
      '40c20e15ee51e732573a02153fe5cb3bcfadc612184941a091b9e7c86c4cca8d',
      '37b0f0b29b8d5e0bbf5ae413d28fa768498f63e2b159de3d3a5b1ec5fb537cee'],
    ['state/openclaw-state-read.worker.js',
      '872521666f7158bc4aeab9381b1f64b7de0a819fdebee427060448fd13fd45a7',
      '39c709b999fb119aba84be25b8b411e68d7bff3b3ee90b5562aca7cf183f8405'],
    ['github-personal-publication-lifecycle-Bi5exQPW.mjs',
      '0429ce641c4f0340061ab8606c042d21df99b241b2fa3ee4308b4e5a1bfd03d2',
      'ae3e116a721a46bcaabb3360778249aaeefdf491486d12e9d70e1f7c3fa6affe'],
  ].map(entry => Object.freeze(entry))),
  support: Object.freeze([
    ['incognito-session-key-BWpn88lo.mjs',
      '2541c7ae2c877cee57e2142d01fa74ea638fa47881b584eb55cf6b17d1dc13ec'],
  ].map(entry => Object.freeze(entry))),
  helper: Object.freeze([
    'snfx-native-continuity-sql.mjs',
    'b5a110dff50fb70eb2a7e5cfe28b9ebb300f9cebffbee98426117d3d158b739d',
  ]),
});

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

function patchReadWorker2026111(source) {
  const route = `\t\t\tif (command.type === "subagents.continuity") {
\t\t\t\tif (!isNativeContinuityCommand(command)) throw new Error("Invalid native continuity read binding");
\t\t\t\tconst result = readOpenClawStateReadOnlyLocation(({ db }) => {
\t\t\t\t\tsourceAdmitted = true;
\t\t\t\t\treturn readNativeContinuity(db, command);
\t\t\t\t}, ...locationArgs);
\t\t\t\tif (result.status !== "available") throw result.error;
\t\t\t\treturn { ...result.value, sourceAdmitted: true };
\t\t\t}
`;
  const result = replaceOnce(source,
    '\t\t\tconst metadataRead = command.type === "acpSessions.metadata" ? handlers.prepareAcpSessionMetadataRead(command) : void 0;',
    route + '\t\t\tconst metadataRead = command.type === "acpSessions.metadata" ? handlers.prepareAcpSessionMetadataRead(command) : void 0;');
  return "import { isNativeContinuityCommand, readNativeContinuity } from '../snfx-native-continuity-sql.mjs';\n" + result;
}

function patchCandidateLifecycleOwner(source) {
  return patchLifecycleOwner(source);
}

function prepareNativeContinuityJournalPatch2026111(root) {
  const packageInfo = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  if (packageInfo.version !== '2026.11.1') {
    throw new Error('Only qualified OpenClaw 2026.11.1 native continuity journals are supported');
  }
  const dist = path.join(root, 'dist');
  for (const [name, expected] of CANDIDATE_2026_11_1.support) {
    const bytes = fs.readFileSync(path.join(dist, name));
    if (createHash('sha256').update(bytes).digest('hex') !== expected) {
      throw new Error(`Unqualified OpenClaw 2026.11.1 continuity support: ${name}`);
    }
  }
  const transforms = new Map([
    ['subagent-registry.store.sqlite-B-QGYvEq.mjs', patchRegistrySql],
    ['state/openclaw-state-read.worker.js', patchReadWorker2026111],
    ['github-personal-publication-lifecycle-Bi5exQPW.mjs', patchCandidateLifecycleOwner],
  ]);
  const outputs = [];
  for (const [name, before, after] of CANDIDATE_2026_11_1.files) {
    const file = path.join(dist, name);
    const bytes = fs.readFileSync(file);
    if (createHash('sha256').update(bytes).digest('hex') !== before) {
      throw new Error(`Unqualified OpenClaw 2026.11.1 continuity owner: ${name}`);
    }
    const content = transforms.get(name)(bytes.toString('utf8'));
    if (createHash('sha256').update(content).digest('hex') !== after) {
      throw new Error(`OpenClaw 2026.11.1 continuity output mismatch: ${name}`);
    }
    outputs.push([file, content]);
  }
  const [helperName, helperHash] = CANDIDATE_2026_11_1.helper;
  const helperFile = path.join(dist, helperName);
  if (fs.existsSync(helperFile)) throw new Error(`OpenClaw 2026.11.1 continuity helper already exists: ${helperName}`);
  const helper = "import { i as isIncognitoSessionKey } from './incognito-session-key-BWpn88lo.mjs';\n"
    + fs.readFileSync(path.join(__dirname, 'native-continuity-journal.mjs'), 'utf8')
    + '\nexport const { archiveNativeContinuity, invalidateNativeContinuity, isNativeContinuityCommand,'
    + ' readNativeContinuity } = createNativeContinuityJournal(isIncognitoSessionKey);\n';
  if (createHash('sha256').update(helper).digest('hex') !== helperHash) {
    throw new Error('OpenClaw 2026.11.1 continuity helper output mismatch');
  }
  outputs.push([helperFile, helper]);
  return outputs;
}

module.exports = { INPUTS, patchRegistrySql, patchReadCapture, patchReadWorker,
  patchLifecycleOwner, prepareNativeContinuityJournalPatch, CANDIDATE_2026_11_1,
  patchReadWorker2026111, prepareNativeContinuityJournalPatch2026111 };
