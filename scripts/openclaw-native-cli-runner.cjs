'use strict';

const fs = require('node:fs');
const path = require('node:path');

const SETTINGS_QUERY = `SELECT scope, setting_key, value FROM instance_settings
  WHERE (scope = 'system' AND setting_key = 'settings')
     OR (scope = 'secrets' AND setting_key = 'integrations')`;
const REQUIRED_SCOPES = ['operator.read'];
const MAX_INPUT_BYTES = 8 * 1024 * 1024;

function validateCall(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)
      || typeof value.method !== 'string' || !/^[a-zA-Z][a-zA-Z0-9._-]{0,127}$/.test(value.method)
      || !value.params || typeof value.params !== 'object' || Array.isArray(value.params)
      || !Number.isInteger(value.timeoutMs) || value.timeoutMs < 1 || value.timeoutMs > 30000) {
    throw new Error('Invalid Gateway request');
  }
  return value;
}

function readBoundedInput(read = fs.readSync, fd = 0, maxBytes = MAX_INPUT_BYTES) {
  const chunks = [];
  const buffer = Buffer.alloc(Math.min(64 * 1024, maxBytes + 1));
  let total = 0;
  while (true) {
    const bytesRead = read(fd, buffer, 0, Math.min(buffer.length, maxBytes + 1 - total), null);
    if (bytesRead === 0) break;
    total += bytesRead;
    if (total > maxBytes) throw new Error('Gateway request exceeds the input limit');
    chunks.push(Buffer.from(buffer.subarray(0, bytesRead)));
  }
  return Buffer.concat(chunks).toString('utf8');
}

async function resolveGatewayEnv({ pool, runtimeSettings, gatewayRuntimeEnv, crypto, env }) {
  const { rows } = await pool.query(SETTINGS_QUERY);
  if (!Array.isArray(rows)) throw new Error('Authoritative Gateway settings are invalid');
  const settingsRows = rows.filter(row => row.scope === 'system' && row.setting_key === 'settings');
  const secretRows = rows.filter(row => row.scope === 'secrets' && row.setting_key === 'integrations');
  if (settingsRows.length !== 1 || secretRows.length !== 1) {
    throw new Error('Authoritative Gateway settings are missing or ambiguous');
  }
  const settings = settingsRows[0].value;
  const storedSecrets = secretRows[0].value;
  if (!settings?.integrations || !storedSecrets || typeof storedSecrets !== 'object' || Array.isArray(storedSecrets)) {
    throw new Error('Authoritative Gateway settings are invalid');
  }
  const current = runtimeSettings(settings, storedSecrets, crypto);
  if (storedSecrets.openclawPassword && !current.integrations.openclawPassword) {
    throw new Error('Authoritative Gateway credential could not be decrypted');
  }
  const resolved = gatewayRuntimeEnv(current.integrations, env);
  if (!resolved.OPENCLAW_GATEWAY_URL || !resolved.OPENCLAW_GATEWAY_PASSWORD) {
    throw new Error('Authoritative Gateway endpoint or credential is unavailable');
  }
  return resolved;
}

function redactSecret(value, secret) {
  if (typeof value === 'string') return secret ? value.split(secret).join('[REDACTED]') : value;
  if (Array.isArray(value)) return value.map(item => redactSecret(item, secret));
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [
      secret && key.includes(secret) ? '[REDACTED]' : key,
      redactSecret(item, secret),
    ]));
  }
  return value;
}

async function runGatewayCall(value, dependencies) {
  let gateway;
  try {
    const call = validateCall(value);
    const env = await resolveGatewayEnv(dependencies);
    gateway = await dependencies.connectGateway({
      env,
      dataDir: '/app/data',
      scopes: REQUIRED_SCOPES,
    });
    if (!Array.isArray(gateway.methods) || !gateway.methods.includes(call.method)) {
      throw new Error('Gateway method is not advertised');
    }
    const response = await gateway.request(call.method, call.params, call.timeoutMs);
    return redactSecret(response, env.OPENCLAW_GATEWAY_PASSWORD);
  } finally {
    try {
      gateway?.stop();
    } finally {
      await dependencies.pool.end();
    }
  }
}

async function cacheGatewayConnection(value, dependencies) {
  const fileSystem = dependencies.fs || fs;
  const file = value?.file;
  try {
    if (Object.keys(value || {}).sort().join(',') !== 'file,operation'
        || value.operation !== 'cacheConnection'
        || typeof file !== 'string'
        || !/^\/tmp\/athena-native-cli-[a-f0-9-]{36}\/connection\.json$/.test(file)) {
      throw new Error('Invalid private recovery-cache request');
    }
    const directory = path.posix.dirname(file);
    const stat = fileSystem.lstatSync(directory);
    if (!stat.isDirectory() || stat.isSymbolicLink() || (stat.mode & 0o777) !== 0o700) {
      throw new Error('Private recovery-cache directory is invalid');
    }
    const env = await resolveGatewayEnv(dependencies);
    const url = new URL(env.OPENCLAW_GATEWAY_URL);
    if (!['ws:', 'wss:'].includes(url.protocol) || url.username || url.password
        || env.OPENCLAW_GATEWAY_URL.length > 4096
        || /[\u0000-\u0020\u007f]/.test(env.OPENCLAW_GATEWAY_URL)
        || typeof env.OPENCLAW_GATEWAY_PASSWORD !== 'string'
        || !env.OPENCLAW_GATEWAY_PASSWORD || env.OPENCLAW_GATEWAY_PASSWORD.length > 4096
        || /[\u0000-\u001f\u007f]/.test(env.OPENCLAW_GATEWAY_PASSWORD)) {
      throw new Error('Authoritative Gateway connection is invalid');
    }
    const fd = fileSystem.openSync(file, 'wx', 0o600);
    try {
      fileSystem.fchmodSync(fd, 0o600);
      fileSystem.writeFileSync(fd, JSON.stringify({
        url: env.OPENCLAW_GATEWAY_URL,
        password: env.OPENCLAW_GATEWAY_PASSWORD,
      }) + '\n');
      fileSystem.fsyncSync(fd);
    } finally {
      fileSystem.closeSync(fd);
    }
  } finally {
    await dependencies.pool.end();
  }
  return true;
}

function loadDependencies() {
  const pool = require('/app/migrate/dal').getPool();
  return {
    pool,
    runtimeSettings: require('/app/lib/instanceSettingsPersistence').runtimeSettings,
    gatewayRuntimeEnv: require('/app/lib/gatewayIntegrationSettings').gatewayRuntimeEnv,
    crypto: require('/app/social/crypto'),
    connectGateway: require('/app/lib/openclawCopilotAuth').connectGateway,
    env: process.env,
  };
}

async function runCli(input, dependencies, io) {
  try {
    const bytes = Buffer.byteLength(input, 'utf8');
    if (bytes > MAX_INPUT_BYTES) throw new Error('Gateway request exceeds the input limit');
    const request = JSON.parse(input);
    const cached = request?.operation === 'cacheConnection';
    const result = cached
      ? { cached: await cacheGatewayConnection(request, dependencies) }
      : await runGatewayCall(request, dependencies);
    const output = JSON.stringify(result);
    if (output === undefined) throw new Error('Gateway returned a non-JSON result');
    io.stdout.write(`${output}\n`);
    return 0;
  } catch {
    io.stderr.write('Native Gateway request failed\n');
    return 1;
  }
}

async function main() {
  try {
    const input = readBoundedInput();
    const dependencies = loadDependencies();
    process.exitCode = await runCli(input, dependencies, process);
  } catch {
    process.stderr.write('Native Gateway runner could not start\n');
    process.exitCode = 1;
  }
}

if (require.main === module) {
  main();
}

module.exports = {
  cacheGatewayConnection, readBoundedInput, resolveGatewayEnv, redactSecret, runGatewayCall, runCli,
};
