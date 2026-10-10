'use strict';

const { parseFlag } = require('./ttsProvider');

const BROWSER_WORKER_CUTOVER_ENV = 'FROST_BROWSER_WORKER_CUTOVER_ENABLED';

function resolveDefaultOffFlag(value) {
  const parsed = parseFlag(value);
  return parsed === undefined ? false : parsed;
}

function isBrowserWorkerCutoverEnabled(env = process.env) {
  return resolveDefaultOffFlag(env && env[BROWSER_WORKER_CUTOVER_ENV]);
}

module.exports = {
  BROWSER_WORKER_CUTOVER_ENV,
  resolveDefaultOffFlag,
  isBrowserWorkerCutoverEnabled,
};
