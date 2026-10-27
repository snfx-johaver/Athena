'use strict';

const { spawnSync } = require('node:child_process');

async function readGatewayEnv({ pool, runtimeSettings, gatewayRuntimeEnv, crypto, env }) {
  const { rows } = await pool.query(
    `SELECT scope, setting_key, value FROM instance_settings
     WHERE (scope = 'system' AND setting_key = 'settings')
        OR (scope = 'secrets' AND setting_key = 'integrations')`,
  );
  const settings = rows.filter(row => row.scope === 'system' && row.setting_key === 'settings');
  const secrets = rows.filter(row => row.scope === 'secrets' && row.setting_key === 'integrations');
  if (settings.length !== 1 || secrets.length !== 1) {
    throw new Error('Authoritative instance settings are missing or ambiguous');
  }
  const storedSecrets = secrets[0].value;
  const settingsValue = settings[0].value;
  if (!settingsValue?.integrations || !storedSecrets || typeof storedSecrets !== 'object' || Array.isArray(storedSecrets)) {
    throw new Error('Authoritative integration settings are invalid');
  }
  const current = runtimeSettings(settingsValue, storedSecrets, crypto);
  if (storedSecrets.openclawPassword && !current.integrations.openclawPassword) {
    throw new Error('Authoritative Gateway credential could not be decrypted');
  }
  const resolved = gatewayRuntimeEnv(current.integrations, env);
  if (!resolved.OPENCLAW_GATEWAY_URL || !resolved.OPENCLAW_GATEWAY_PASSWORD) {
    throw new Error('Authoritative Gateway endpoint or credential is unavailable');
  }
  return { url: resolved.OPENCLAW_GATEWAY_URL, password: resolved.OPENCLAW_GATEWAY_PASSWORD };
}

const appRead = `
require('dotenv').config({ quiet: true });
const pool = require('./migrate/dal').getPool();
(${readGatewayEnv.toString()})({
  pool,
  runtimeSettings: require('./lib/instanceSettingsPersistence').runtimeSettings,
  gatewayRuntimeEnv: require('./lib/gatewayIntegrationSettings').gatewayRuntimeEnv,
  crypto: require('./social/crypto'),
  env: process.env,
}).then(value => process.stdout.write(JSON.stringify(value)))
  .catch(() => { process.stderr.write('Authoritative Gateway settings read failed\\n'); process.exitCode = 1; })
  .finally(() => pool.end());
`;

const nativeCall = `
let input = '';
process.stdin.on('data', chunk => { input += chunk; });
process.stdin.on('end', () => {
  const { url, password, args } = JSON.parse(input);
  const result = require('node:child_process').spawnSync(process.execPath,
    ['/app/openclaw.mjs', ...args, '--url', url, '--password', password],
    { env: { ...process.env, OPENCLAW_GATEWAY_URL: url, OPENCLAW_GATEWAY_PASSWORD: password }, stdio: 'inherit' });
  process.exitCode = result.status ?? 1;
});
`;

function main(args, execute = spawnSync, env = process.env) {
  if (!args.length) throw new Error('Native CLI arguments are required');
  const appContainer = env.SNFX_APP_CONTAINER;
  const nativeContainer = env.OPENCLAW_CONTAINER;
  if (![appContainer, nativeContainer].every(value =>
    typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/.test(value))) {
    throw new Error('Set explicit valid SNFX_APP_CONTAINER and OPENCLAW_CONTAINER deployment names');
  }
  const read = execute('docker', ['exec', '-w', '/app', appContainer, 'node', '-e', appRead], {
    encoding: 'utf8', timeout: 15000, maxBuffer: 1024 * 1024,
  });
  if (read.status !== 0) throw new Error('Authoritative Gateway settings read failed; no native call made');
  let connection;
  try {
    connection = JSON.parse(read.stdout);
  } catch {
    throw new Error('Authoritative Gateway settings response is invalid; no native call made');
  }
  if (!connection || typeof connection.url !== 'string' || !connection.url ||
      typeof connection.password !== 'string' || !connection.password) {
    throw new Error('Authoritative Gateway settings are incomplete; no native call made');
  }
  const result = execute('docker', ['exec', '-i', nativeContainer, 'node', '-e', nativeCall], {
    input: JSON.stringify({ ...connection, args }), stdio: ['pipe', 'inherit', 'inherit'],
  });
  return result.status ?? 1;
}

if (require.main === module || module.id === '[stdin]') {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}

module.exports = { readGatewayEnv, main };
