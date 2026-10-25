'use strict';

function record(value, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`${label} must be an object`);
  }
  return value;
}

function publicUrl(value, label, { loopback = false } = {}) {
  if (typeof value !== 'string' || !value.trim() || value !== value.trim()) {
    throw new Error(`${label} must be an explicit URL`);
  }
  let url;
  try { url = new URL(value); }
  catch { throw new Error(`${label} must be a valid URL`); }
  const local = ['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname);
  if (url.protocol !== 'https:' && !(loopback && local && url.protocol === 'http:')) {
    throw new Error(`${label} requires HTTPS${loopback ? ' or an HTTP loopback callback' : ''}`);
  }
  if (url.username || url.password || value.includes('?') || value.includes('#')) {
    throw new Error(`${label} must not contain credentials, query or fragment`);
  }
  return url;
}

function buildHomeAssistantClientMetadata({ clientMetadataUrl, redirectUrl }) {
  const client = publicUrl(clientMetadataUrl, 'clientMetadataUrl');
  if (client.pathname === '/') throw new Error('clientMetadataUrl must have a document path');
  publicUrl(redirectUrl, 'redirectUrl', { loopback: true });
  return {
    client_id: clientMetadataUrl,
    client_name: 'OpenClaw Home Assistant',
    redirect_uris: [redirectUrl],
    grant_types: ['authorization_code', 'refresh_token'],
    response_types: ['code'],
    token_endpoint_auth_method: 'none',
  };
}

function configureHomeAssistantMcp(source, options) {
  record(source, 'config');
  record(options, 'options');
  const { serverName, url, clientMetadataUrl, redirectUrl } = options;
  if (typeof serverName !== 'string' || !/^[a-z][a-z0-9-]{0,63}$/.test(serverName)) {
    throw new Error('serverName must be an explicit native MCP server name');
  }
  const endpoint = publicUrl(url, 'Home Assistant URL');
  if (endpoint.pathname !== '/api/mcp/assist') {
    throw new Error('Home Assistant URL must select the native Assist /api/mcp/assist endpoint');
  }
  const clientMetadata = buildHomeAssistantClientMetadata({ clientMetadataUrl, redirectUrl });
  const config = structuredClone(source);
  config.mcp = record(config.mcp ?? {}, 'mcp');
  config.mcp.servers = record(config.mcp.servers ?? {}, 'mcp.servers');
  const current = Object.hasOwn(config.mcp.servers, serverName)
    ? record(config.mcp.servers[serverName], 'existing MCP server') : {};
  if (current.url !== undefined && current.url !== url) {
    throw new Error('Existing MCP server has a different endpoint; refusing account takeover');
  }
  if (current.command !== undefined || current.transport === 'stdio') {
    throw new Error('Existing MCP server is a process transport; refusing replacement');
  }
  if (current.auth !== undefined && current.auth !== 'oauth') {
    throw new Error('Existing MCP server has a different auth mode');
  }
  const oauth = record(current.oauth ?? {}, 'existing OAuth settings');
  if (oauth.authProfileId || oauth.identity === 'per-requester'
      || Object.keys(current.headers ?? {}).some(key => key.toLowerCase() === 'authorization')) {
    throw new Error('Existing account binding requires its native auth owner; refusing credential replacement');
  }
  if (current.sslVerify === false) throw new Error('Existing TLS verification is disabled; repair trust first');
  for (const [key, value] of Object.entries({ clientMetadataUrl, redirectUrl })) {
    if (oauth[key] !== undefined && oauth[key] !== value) {
      throw new Error(`Existing OAuth ${key} differs; review its native account binding first`);
    }
  }
  config.mcp.servers[serverName] = {
    ...current, enabled: current.enabled ?? true, url, transport: 'streamable-http', auth: 'oauth',
    oauth: { ...oauth, clientMetadataUrl, redirectUrl },
    sslVerify: true,
    connectionTimeoutMs: current.connectionTimeoutMs ?? 30000,
    requestTimeoutMs: current.requestTimeoutMs ?? 65000,
  };
  return { config, clientMetadata };
}

module.exports = { configureHomeAssistantMcp, buildHomeAssistantClientMetadata };

function nativeHomeAssistantSetupArgs(options) {
  configureHomeAssistantMcp({}, options);
  return [
    'mcp', 'add', options.serverName, '--url', options.url,
    '--transport', 'streamable-http', '--auth', 'oauth',
    '--oauth-client-metadata-url', options.clientMetadataUrl,
    '--oauth-redirect-url', options.redirectUrl,
    '--ssl-verify', 'true', '--connect-timeout', '30', '--timeout', '65', '--no-probe',
  ];
}

function applyNativeHomeAssistantSetup(options, run) {
  if (typeof run !== 'function') throw new Error('Native command runner is required');
  const args = nativeHomeAssistantSetupArgs(options);
  const result = run('openclaw', args);
  if (result?.error || result?.status !== 0) {
    const cause = result?.error ? `spawn:${result.error.code ?? 'unknown'}`
      : result?.signal ? `signal:${result.signal}` : `exit:${result?.status ?? 'missing-status'}`;
    throw new Error(`Native MCP setup failed (${cause}); existing auth/config must not be replaced`);
  }
  return { configured: true, authenticated: false, loginArgs: ['mcp', 'login', options.serverName] };
}

if (require.main === module) {
  try {
    const argv = process.argv.slice(2);
    if (argv.length < 2 || argv[0] !== '--settings'
        || argv.length > 3 || argv.length === 3 && argv[2] !== '--apply') {
      throw new Error('Usage: configure-homeassistant-mcp.cjs --settings <private-local-settings.json> [--apply]');
    }
    const fs = require('node:fs');
    const options = JSON.parse(fs.readFileSync(argv[1], 'utf8'));
    const args = nativeHomeAssistantSetupArgs(options);
    if (argv[2] === '--apply') {
      const { spawnSync } = require('node:child_process');
      applyNativeHomeAssistantSetup(options, (command, commandArgs) => spawnSync(command, commandArgs, {
        stdio: 'inherit', shell: false,
      }));
      console.log(`Saved with native create-only MCP settings. Authenticate through openclaw mcp login ${options.serverName}; no probe or action was run.`);
    } else {
      console.log(JSON.stringify({
        command: 'openclaw', args, clientMetadata: buildHomeAssistantClientMetadata(options),
        loginArgs: ['mcp', 'login', options.serverName], applied: false,
      }, null, 2));
    }
  } catch (error) {
    console.error(error instanceof SyntaxError ? 'Invalid setup settings JSON' : error.message);
    process.exitCode = 1;
  }
}

module.exports.nativeHomeAssistantSetupArgs = nativeHomeAssistantSetupArgs;
module.exports.applyNativeHomeAssistantSetup = applyNativeHomeAssistantSetup;
