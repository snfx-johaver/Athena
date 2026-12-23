'use strict';

const { createHash } = require('node:crypto');

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])]));
  }
  return value;
}

function argsHash(args) {
  return createHash('sha256').update(JSON.stringify(canonical(args))).digest('hex');
}

function effectKey({ taskId = '', step = '', args = {} } = {}) {
  if (!taskId || !step) throw new Error('Frost effect taskId and step are required');
  return createHash('sha256').update(JSON.stringify({
    taskId: String(taskId),
    step: String(step),
    argsHash: argsHash(args),
  })).digest('hex');
}

module.exports = { canonical, argsHash, effectKey };
