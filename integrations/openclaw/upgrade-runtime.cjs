'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { patchDeferredResultProjection, patchDeferredSearchExactOperation,
  patchUnknownDirectToolRecovery } = require('./deferred-result-projection.cjs');
const { patchCompactionThinkingOverride } = require('./compaction-thinking-override.cjs');
const { prepareDurableTerminalPatch } = require('./durable-terminal-receipts.cjs');
const { prepareAgentRunAuthorityPatch } = require('./agent-run-authority.cjs');
const { prepareNativeContinuationProducerPatch } = require('./native-continuation-producer.cjs');
const { prepareNativeContinuityJournalPatch } = require('./native-continuity-journal-patch.cjs');
const { prepareNativeContinuityResetPatch } = require('./native-continuation-reset.cjs');
const { prepareMaintenanceConfigPatch } = require('./maintenance-config.cjs');

function patchRelease(root) {
  const packageInfo = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  if (packageInfo.version !== '2026.10.6') throw new Error('Only qualified OpenClaw 2026.10.6 is supported');
  const deferredFile = path.join(root, 'dist', 'tool-search-D_s5U4af.mjs');
  const deferredPatched = patchDeferredSearchExactOperation(
    patchDeferredResultProjection(fs.readFileSync(deferredFile, 'utf8')));
  const compactionFile = path.join(root, 'dist', 'compact-CtMGhqaR.mjs');
  const compactionPatched = patchCompactionThinkingOverride(fs.readFileSync(compactionFile, 'utf8'));
  const admissionFile = path.join(root, 'dist', 'agent-core-CTKWI3oI.mjs');
  const admissionPatched = patchUnknownDirectToolRecovery(fs.readFileSync(admissionFile, 'utf8'));
  const terminalOutputs = prepareDurableTerminalPatch(root);
  const authorityOutputs = prepareAgentRunAuthorityPatch(root);
  const nativeOutputs = new Map([...terminalOutputs, ...authorityOutputs,
    ...prepareNativeContinuationProducerPatch(root, authorityOutputs),
    ...prepareNativeContinuityJournalPatch(root), ...prepareNativeContinuityResetPatch(root),
    ...prepareMaintenanceConfigPatch(root)]);
  const staged = [[`${deferredFile}.${process.pid}.tmp`, deferredFile, deferredPatched],
    [`${compactionFile}.${process.pid}.tmp`, compactionFile, compactionPatched],
    [`${admissionFile}.${process.pid}.tmp`, admissionFile, admissionPatched],
    ...[...nativeOutputs].map(([file, content]) => {
      const owner = fs.existsSync(file) ? fs.statSync(file)
        : { ...fs.statSync(path.dirname(file)), mode: 0o644 };
      return [`${file}.${process.pid}.tmp`, file, content, owner];
    })];
  try {
    for (const [temporary, , content, owner] of staged) {
      fs.writeFileSync(temporary, content, { flag: 'wx' });
      if (owner) {
        fs.chmodSync(temporary, owner.mode & 0o777);
        if (process.platform !== 'win32') fs.chownSync(temporary, owner.uid, owner.gid);
      }
    }
    for (const [temporary, file] of staged) fs.renameSync(temporary, file);
  } catch (error) {
    for (const [temporary] of staged) fs.rmSync(temporary, { force: true });
    throw error;
  }
}

if (require.main === module) patchRelease(process.argv[2] || '/app');
module.exports = { patchRelease };
