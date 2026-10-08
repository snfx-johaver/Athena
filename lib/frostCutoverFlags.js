'use strict';

const { parseFlag } = require('./ttsProvider');

const HOME_ASSISTANT_OPENCLAW_CUTOVER_ENV = 'FROST_HOME_ASSISTANT_OPENCLAW_CUTOVER_ENABLED';
const BROWSER_WORKER_CUTOVER_ENV = 'FROST_BROWSER_WORKER_CUTOVER_ENABLED';

function resolveDefaultOffFlag(value) {
  const parsed = parseFlag(value);
  return parsed === undefined ? false : parsed;
}

function isHomeAssistantOpenclawCutoverEnabled(env = process.env) {
  return resolveDefaultOffFlag(env && env[HOME_ASSISTANT_OPENCLAW_CUTOVER_ENV]);
}

function isBrowserWorkerCutoverEnabled(env = process.env) {
  return resolveDefaultOffFlag(env && env[BROWSER_WORKER_CUTOVER_ENV]);
}

module.exports = {
  HOME_ASSISTANT_OPENCLAW_CUTOVER_ENV,
  BROWSER_WORKER_CUTOVER_ENV,
  resolveDefaultOffFlag,
  isHomeAssistantOpenclawCutoverEnabled,
  isBrowserWorkerCutoverEnabled,
};
