'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { patchDeferredResultProjection, patchDeferredSearchExactOperation,
  patchUnknownDirectToolRecovery, patchDeferredSearchExactOperation2026111,
  patchUnknownDirectToolRecovery2026111 } = require('./deferred-result-projection.cjs');
const { patchCompactionThinkingOverride, patchCompactionThinkingOverride2026111 } =
  require('./compaction-thinking-override.cjs');
const { prepareDurableTerminalPatch, prepareDurableTerminalPatch2026111 } =
  require('./durable-terminal-receipts.cjs');
const { prepareAgentRunAuthorityPatch, prepareAgentRunAuthorityPatch2026111 } =
  require('./agent-run-authority.cjs');
const { prepareNativeContinuationProducerPatch, prepareNativeContinuationProducerPatch2026111 } =
  require('./native-continuation-producer.cjs');
const { prepareNativeContinuityJournalPatch, prepareNativeContinuityJournalPatch2026111 } =
  require('./native-continuity-journal-patch.cjs');
const { prepareNativeContinuityResetPatch, prepareNativeContinuityResetPatch2026111 } =
  require('./native-continuation-reset.cjs');
const { prepareMaintenanceConfigPatch, prepareMaintenanceConfigPatch2026111 } =
  require('./maintenance-config.cjs');
const { VERSION: OPENCLAW_2026_11_3, prepareOpenClaw2026113Patch } =
  require('./openclaw-2026.11.3.cjs');
const { VERSION: OPENCLAW_2026_11_2, prepareOpenClaw2026112Patch } =
  require('./openclaw-2026.11.2.cjs');
const { prepareBrowserDashboardScopePatch, prepareBrowserDashboardScopePatch2026113 } =
  require('./browser-dashboard-scopes.cjs');
const { prepareContextPressurePatch } = require('./context-pressure-boundary.cjs');

function prepareCandidateRelease(root) {
  const packageInfo = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  if (packageInfo.version === OPENCLAW_2026_11_3) {
    return new Map([...prepareOpenClaw2026113Patch(root), ...prepareBrowserDashboardScopePatch2026113(root)]);
  }
  if (packageInfo.version === OPENCLAW_2026_11_2) return prepareOpenClaw2026112Patch(root);
  if (packageInfo.version !== '2026.11.1') {
    throw new Error('Only qualified OpenClaw 2026.11.1, 2026.11.2 or 2026.11.3 is supported');
  }
  const dist = path.join(root, 'dist');
  const deferredFile = path.join(dist, 'tool-search-cwdyTmlH.mjs');
  const deferredPatched = patchDeferredSearchExactOperation2026111(fs.readFileSync(deferredFile, 'utf8'));
  const compactionFile = path.join(dist, 'compact-DJ_TIhTs.mjs');
  const compactionPatched = patchCompactionThinkingOverride2026111(fs.readFileSync(compactionFile, 'utf8'));
  const admissionFile = path.join(dist, 'agent-core-hFCJ9N8k.mjs');
  const admissionPatched = patchUnknownDirectToolRecovery2026111(fs.readFileSync(admissionFile, 'utf8'));
  const terminalOutputs = prepareDurableTerminalPatch2026111(root);
  const authorityOutputs = prepareAgentRunAuthorityPatch2026111(root);
  const nativeOutputs = new Map([...terminalOutputs, ...authorityOutputs,
    ...prepareNativeContinuationProducerPatch2026111(root, authorityOutputs),
    ...prepareNativeContinuityJournalPatch2026111(root),
    ...prepareNativeContinuityResetPatch2026111(root),
    ...prepareMaintenanceConfigPatch2026111(root)]);
  return new Map([[deferredFile, deferredPatched], [compactionFile, compactionPatched],
    [admissionFile, admissionPatched], ...nativeOutputs]);
}

function writePreparedOutputs(outputs) {
  const staged = [...outputs].map(([file, content]) => {
    const owner = fs.existsSync(file) ? fs.statSync(file)
      : { ...fs.statSync(path.dirname(file)), mode: 0o644 };
    return [`${file}.${process.pid}.tmp`, file, content, owner];
  });
  try {
    for (const [temporary, , content, owner] of staged) {
      fs.writeFileSync(temporary, content, { flag: 'wx' });
      fs.chmodSync(temporary, owner.mode & 0o777);
      if (process.platform !== 'win32') fs.chownSync(temporary, owner.uid, owner.gid);
    }
    for (const [temporary, file] of staged) fs.renameSync(temporary, file);
  } catch (error) {
    for (const [temporary] of staged) fs.rmSync(temporary, { force: true });
    throw error;
  }
}

function patchRelease(root) {
  const packageInfo = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  if (packageInfo.version === OPENCLAW_2026_11_3) {
    writePreparedOutputs(prepareCandidateRelease(root));
    return;
  }
  if (packageInfo.version === OPENCLAW_2026_11_2) {
    writePreparedOutputs(prepareOpenClaw2026112Patch(root));
    return;
  }
  if (packageInfo.version === '2026.11.1') {
    writePreparedOutputs(prepareCandidateRelease(root));
    return;
  }
  if (packageInfo.version !== '2026.10.6') {
    throw new Error('Only qualified OpenClaw 2026.10.6, 2026.11.1, 2026.11.2 or 2026.11.3 is supported');
  }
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
    ...prepareMaintenanceConfigPatch(root), ...prepareBrowserDashboardScopePatch(root),
    ...prepareContextPressurePatch(root)]);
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
module.exports = { patchRelease, prepareCandidateRelease, prepareOpenClaw2026112Patch, prepareOpenClaw2026113Patch };
