'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { KeeperError, text, uuid } = require('./keeperKnowledge');
const { createGraphMessageSources } = require('./keeperGraphMessageSources');

function validateGraphConfig(config) {
  const keys = ['owner', 'communicationOwner', 'runId', 'liveGraph', 'expectedLegacyCount',
    'timeZone', 'modelBaseUrl', 'embeddingBaseUrl', 'socketPath'];
  if (!config || typeof config !== 'object' || Array.isArray(config)
      || Object.keys(config).length !== keys.length || keys.some(key => !Object.hasOwn(config, key))) {
    throw new KeeperError('Graph runtime requires the exact private configuration fields');
  }
  text(config.owner, 'owner'); text(config.communicationOwner, 'communicationOwner');
  uuid(config.runId, 'runId');
  if (!/^k_[a-f0-9]{60}$/.test(config.liveGraph) || !Number.isSafeInteger(config.expectedLegacyCount)
      || config.expectedLegacyCount < 1 || config.expectedLegacyCount > 10000
      || typeof config.socketPath !== 'string' || !path.isAbsolute(config.socketPath)) {
    throw new KeeperError('Explicit graph census and absolute private activity socket are required');
  }
  text(config.timeZone, 'timeZone', 120);
  new Intl.DateTimeFormat('en', { timeZone: config.timeZone }).format();
  for (const endpoint of [config.modelBaseUrl, config.embeddingBaseUrl]) {
    const model = new URL(endpoint);
    if (!['http:', 'https:'].includes(model.protocol) || model.username || model.password || model.search || model.hash) {
      throw new KeeperError('Private model endpoints without embedded credentials are required');
    }
  }
  return config;
}

async function readGraphConfig(filename) {
  const stat = await fs.lstat(filename);
  if (!stat.isFile() || stat.size > 16384 || typeof process.getuid !== 'function'
      || stat.uid !== process.getuid() || (stat.mode & 0o777) !== 0o600) {
    throw new KeeperError('Graph configuration must be a private regular mode-0600 file owned by the worker UID');
  }
  return validateGraphConfig(JSON.parse(await fs.readFile(filename, 'utf8')));
}

function createGraphRuntime(config, env = process.env) {
  validateGraphConfig(config);
  for (const key of ['PG_HOST', 'PG_PORT', 'PG_DATABASE', 'PG_USER', 'PG_PASSWORD']) {
    if (typeof env[key] !== 'string' || !env[key]) throw new KeeperError(`Existing ${key} configuration is required`);
  }
  if (!/^\d+$/.test(env.PG_PORT) || Number(env.PG_PORT) < 1 || Number(env.PG_PORT) > 65535) {
    throw new KeeperError('Existing PG_PORT configuration is invalid');
  }
  const { Pool } = require('pg');
  const pool = new Pool({ host: env.PG_HOST, port: Number(env.PG_PORT), database: env.PG_DATABASE,
    user: env.PG_USER, password: env.PG_PASSWORD, max: 2, connectionTimeoutMillis: 5000,
    statement_timeout: 5000, query_timeout: 6000, application_name: 'athena-graph-rebuild' });
  const { taskSupervisor } = require('./taskSupervisor');
  const { createTaskSupervisorRepository } = require('../migrate/taskSupervisorRepository');
  taskSupervisor.configure({ repository: createTaskSupervisorRepository(pool) });
  return { ...config, mode: 'night', pool, activityHttp: { socketPath: config.socketPath },
    runModelCall: (options, execute) => taskSupervisor.runModelCall(options, execute),
    ...createGraphMessageSources({ ...config, pool }) };
}

module.exports = { validateGraphConfig, readGraphConfig, createGraphRuntime };
