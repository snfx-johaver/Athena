'use strict';

const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_WINDOW_MS = 3650 * DAY_MS;

function autoArchiveEnabled(env, storedSetting = null) {
  if (typeof storedSetting === 'boolean') return storedSetting;
  return env.ATHENA_SESSION_AUTO_ARCHIVE_ENABLED === 'true';
}

function nativeArchiveCleanupSafe(config) {
  const maintenance = config?.session?.maintenance;
  const coldStorage = maintenance?.coldStorage;
  return maintenance?.mode === 'warn'
    && maintenance.maxDiskBytes === false
    && maintenance.resetArchiveRetention === false
    && maintenance.archiveDashboardAfter === false
    && config?.cron?.sessionRetention === false
    && coldStorage?.enabled === false;
}

function durationMs(value) {
  if (typeof value !== 'string') return null;
  const match = value.trim().match(/^(\d+(?:\.\d+)?)(ms|s|m|h|d|w)$/i);
  if (!match) return null;
  const amount = Number(match[1]);
  const unit = match[2].toLowerCase();
  const multiplier = { ms: 1, s: 1000, m: 60000, h: 3600000, d: DAY_MS, w: 7 * DAY_MS }[unit];
  const result = amount * multiplier;
  return Number.isSafeInteger(result) && result > 0 && result <= MAX_WINDOW_MS ? result : null;
}

function sessionArchivePolicy(config) {
  const subagentMinutes = config?.agents?.defaults?.subagents?.archiveAfterMinutes ?? 60;
  const completedTaskAfterMs = Number.isSafeInteger(subagentMinutes) && subagentMinutes > 0
    && subagentMinutes <= 525600 ? subagentMinutes * 60000 : null;
  const conversationAfterMs = durationMs(config?.session?.maintenance?.pruneAfter);
  const archivedRetentionDays = config?.session?.maintenance?.coldStorage?.detachArchivedAfterDays;
  const archivedRetentionMs = Number.isSafeInteger(archivedRetentionDays)
    && archivedRetentionDays > 0 && archivedRetentionDays <= 3650
    ? archivedRetentionDays * DAY_MS : null;

  if (!completedTaskAfterMs || !conversationAfterMs || !archivedRetentionMs) {
    throw Object.assign(new Error('OpenClaw session archive policy is incomplete or invalid.'), {
      code: 'SESSION_ARCHIVE_POLICY_INVALID',
    });
  }

  return { completedTaskAfterMs, conversationAfterMs, archivedRetentionMs };
}

module.exports = { autoArchiveEnabled, durationMs, nativeArchiveCleanupSafe, sessionArchivePolicy };
