'use strict';

const IMPORT_ANCHOR = 'import { O as sanitizeCompactionReplayMessages, h as attachPromptCompactionRequestBudget, k as stripStaleAssistantUsageBeforeLatestCompaction, p as agentSessionQueuePromptContext, t as SettingsManager } from "./settings-manager-DWiWya_3.mjs";';
const PRESSURE_ANCHOR = '\t\t\t\t\treserveTokens: params.midTurnPrecheck.reserveTokens(),';
const OWNER_ANCHOR = '\t\treserveTokens: () => settingsManager.getCompactionReserveTokens(),';

function patchMidturnSchemaBudget(source) {
  if (typeof source !== 'string' || source.includes('getToolSchemaTokens')
      || source.split(IMPORT_ANCHOR).length !== 2
      || source.split(PRESSURE_ANCHOR).length !== 2
      || source.split(OWNER_ANCHOR).length !== 3
      || !source.includes('function installEmbeddedAttemptContextGuards(input) {')
      || !source.includes('const { activeContextEngine, activeSession, attempt, settingsManager } = input;')
      || !source.includes('const midTurnPrecheckOptions = attempt.config?.agents?.defaults?.compaction?.midTurnPrecheck?.enabled === true')) {
    throw new Error('Expected unmodified OpenClaw 2026.10.6 mid-turn context guards');
  }
  // Read the live schema surface each time; native discovery/approvals may change it.
  return source.replace(IMPORT_ANCHOR, IMPORT_ANCHOR.replace('{ O as', '{ F as estimateToolSchemaTokens, O as'))
    .replace(PRESSURE_ANCHOR, `${PRESSURE_ANCHOR}\n\t\t\t\t\ttoolSchemaTokens: params.midTurnPrecheck.getToolSchemaTokens(),`)
    .replace(OWNER_ANCHOR, `${OWNER_ANCHOR}\n\t\tgetToolSchemaTokens: () => estimateToolSchemaTokens(activeSession.agent.state.tools),`);
}

module.exports = { patchMidturnSchemaBudget, IMPORT_ANCHOR, PRESSURE_ANCHOR, OWNER_ANCHOR };
