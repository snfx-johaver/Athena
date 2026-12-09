'use strict';

const { parseFlag } = require('./ttsProvider');

const FLAG_ENV = 'FROST_BACKGROUND_TASKS_ENABLED';
const DEFAULT_ENABLED = true;

function isBackgroundTasksEnabled(settings, env = process.env) {
  const source = settings && typeof settings === 'object' && !Array.isArray(settings)
    ? settings : {};
  const candidates = [
    source.frost && typeof source.frost === 'object' ? source.frost.backgroundTasks : undefined,
    env && typeof env === 'object' ? env[FLAG_ENV] : undefined,
  ];
  for (const candidate of candidates) {
    const parsed = parseFlag(candidate);
    if (parsed !== undefined) return parsed;
  }
  return DEFAULT_ENABLED;
}

function normaliseBackgroundTasksSetting(value) {
  return parseFlag(value);
}

module.exports = {
  FLAG_ENV,
  DEFAULT_ENABLED,
  isBackgroundTasksEnabled,
  normaliseBackgroundTasksSetting,
};
