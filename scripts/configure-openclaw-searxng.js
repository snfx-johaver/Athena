'use strict';

const { spawnSync } = require('child_process');
const path = require('path');

const MIN_HOST_VERSION = '2026.6.9';
const PLUGIN_ID = 'searxng';
const OFFICIAL_PACKAGE = '@openclaw/searxng-plugin';
const DEFAULT_MCP_SERVER_ID = 'searxng';
const PATCH_FILE = path.join(__dirname, '..', 'config', 'openclaw-searxng.patch.json5');
const SAFE_MCP_CATALOGUE = path.join(
  __dirname,
  '..',
  'integrations',
  'openclaw',
  'safe-mcp-catalogue.js'
);

function parseVersion(value) {
  const match = String(value || '').match(/\b(\d{4})\.(\d+)\.(\d+)\b/);
  return match ? match.slice(1).map(Number) : null;
}

function compareVersions(left, right) {
  const a = Array.isArray(left) ? left : parseVersion(left);
  const b = Array.isArray(right) ? right : parseVersion(right);
  if (!a || !b) throw new Error('Cannot compare an invalid OpenClaw version');
  for (let index = 0; index < 3; index += 1) {
    if (a[index] !== b[index]) return a[index] < b[index] ? -1 : 1;
  }
  return 0;
}

function validateBaseUrl(value) {
  let url;
  try {
    url = new URL(String(value || ''));
  } catch {
    throw new Error('SEARXNG_BASE_URL must be a valid http:// or https:// URL');
  }
  if (!['http:', 'https:'].includes(url.protocol)) {
    throw new Error('SEARXNG_BASE_URL must use http:// or https://');
  }
  if (url.username || url.password) {
    throw new Error('SEARXNG_BASE_URL must not embed credentials');
  }
  if (url.search || url.hash) {
    throw new Error('SEARXNG_BASE_URL must be a base URL without query or fragment');
  }
  return url.toString().replace(/\/$/, '');
}

function commandLabel(command, args) {
  return [command, ...args].map((part) => {
    const text = String(part);
    return /\s/.test(text) ? JSON.stringify(text) : text;
  }).join(' ');
}

function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    encoding: 'utf8',
    stdio: options.capture ? 'pipe' : 'inherit',
    env: options.env || process.env,
  });
  if (result.error) throw result.error;
  if (result.status !== 0 && !options.allowFailure) {
    const detail = options.capture ? String(result.stderr || result.stdout || '').trim() : '';
    throw new Error(
      `${commandLabel(command, args)} exited ${result.status}${detail ? `: ${detail}` : ''}`
    );
  }
  return result;
}

function configPathForMcpServer(serverId) {
  if (!/^[A-Za-z0-9_-]+$/.test(serverId)) {
    throw new Error('OPENCLAW_SEARXNG_MCP_SERVER_ID contains unsupported characters');
  }
  return `mcp.servers.${serverId}`;
}

function collectJsonStrings(value, output = []) {
  if (typeof value === 'string') {
    output.push(value);
    return output;
  }
  if (Array.isArray(value)) {
    for (const item of value) collectJsonStrings(item, output);
    return output;
  }
  if (value && typeof value === 'object') {
    for (const item of Object.values(value)) collectJsonStrings(item, output);
  }
  return output;
}

function jsonContainsOfficialPlugin(value) {
  const strings = collectJsonStrings(value);
  return strings.includes(PLUGIN_ID) && strings.includes(OFFICIAL_PACKAGE);
}

function parseJsonOutput(result, label) {
  try {
    return JSON.parse(String(result.stdout || ''));
  } catch {
    throw new Error(`${label} did not return valid JSON`);
  }
}

function searchAllowlistUpdates(agents) {
  if (!agents || typeof agents !== 'object' || Array.isArray(agents)) {
    throw new Error('Agent entries did not return an object');
  }
  const updates = [];
  for (const [id, agent] of Object.entries(agents)) {
    const allow = agent && agent.tools && agent.tools.allow;
    if (!Array.isArray(allow) || !allow.includes('searxng__search')) continue;
    if (!/^[A-Za-z0-9_-]+$/.test(id) || allow.some((name) => typeof name !== 'string')) {
      throw new Error('Search allowlist contains an invalid agent or tool name');
    }
    updates.push({
      path: `agents.entries.${id}.tools.allow`,
      value: [...new Set(allow.map((name) => name === 'searxng__search' ? 'web_search' : name))],
    });
  }
  return updates;
}

function searchProviderPolicyUpdate(agents, providers) {
  const searchModels = new Set();
  for (const agent of Object.values(agents)) {
    if (!agent?.tools?.allow?.some(name => ['searxng__search', 'web_search'].includes(name))) continue;
    const model = agent.model;
    for (const ref of [typeof model === 'string' ? model : model?.primary, ...(model?.fallbacks || [])]) {
      if (typeof ref === 'string') searchModels.add(ref);
    }
  }
  const updated = { ...providers };
  let changed = false;
  for (const model of searchModels) {
    const policy = providers[model];
    if (!Array.isArray(policy?.deny) || !policy.deny.includes('group:web')) continue;
    updated[model] = {
      ...policy,
      deny: [...new Set(policy.deny.flatMap(name =>
        name === 'group:web' ? ['web_fetch', 'x_search'] : [name]))],
    };
    changed = true;
  }
  return changed ? { path: 'tools.byProvider', value: updated } : null;
}

function main(env = process.env, runImpl = run) {
  validateBaseUrl(env.SEARXNG_BASE_URL);

  const versionResult = runImpl('openclaw', ['--version'], { capture: true, env });
  const hostVersion = parseVersion(versionResult.stdout || versionResult.stderr);
  if (!hostVersion) throw new Error('Could not read the OpenClaw host version');
  if (compareVersions(hostVersion, MIN_HOST_VERSION) < 0) {
    throw new Error(`OpenClaw ${MIN_HOST_VERSION} or later is required`);
  }

  const coldInspect = runImpl('openclaw', ['plugins', 'inspect', PLUGIN_ID, '--json'], {
    allowFailure: true,
    capture: true,
    env,
  });
  if (coldInspect.status !== 0) {
    // Deliberately unpinned. OpenClaw selects the newest stable official
    // release compatible with this host's plugin API.
    runImpl('openclaw', ['plugins', 'install', OFFICIAL_PACKAGE], { env });
  } else if (!jsonContainsOfficialPlugin(parseJsonOutput(coldInspect, 'Plugin inspection'))) {
    throw new Error('Plugin id searxng is owned by an unexpected package');
  }

  runImpl('openclaw', ['config', 'patch', '--file', PATCH_FILE, '--dry-run'], { env });
  runImpl('openclaw', ['config', 'patch', '--file', PATCH_FILE], { env });
  runImpl('openclaw', ['config', 'validate', '--json'], { env });

  const runtimeInspect = runImpl(
    'openclaw',
    ['plugins', 'inspect', PLUGIN_ID, '--runtime', '--json'],
    { capture: true, env }
  );
  if (!jsonContainsOfficialPlugin(parseJsonOutput(runtimeInspect, 'Runtime plugin inspection'))) {
    throw new Error('Runtime inspection did not confirm the official SearXNG plugin');
  }

  const agents = parseJsonOutput(
    runImpl('openclaw', ['config', 'get', 'agents.entries', '--json'], { capture: true, env }),
    'Agent entries'
  );
  const updates = searchAllowlistUpdates(agents);
  const tools = parseJsonOutput(
    runImpl('openclaw', ['config', 'get', 'tools', '--json'], { capture: true, env }),
    'Tool policies'
  );
  const providerUpdate = searchProviderPolicyUpdate(agents, tools.byProvider || {});
  if (providerUpdate) updates.push(providerUpdate);
  if (updates.length) {
    const args = ['config', 'set', '--batch-json', JSON.stringify(updates)];
    runImpl('openclaw', [...args, '--dry-run'], { env });
    runImpl('openclaw', args, { env });
    runImpl('openclaw', ['config', 'validate', '--json'], { env });
    const actual = parseJsonOutput(
      runImpl('openclaw', ['config', 'get', 'agents.entries', '--json'], { capture: true, env }),
      'Updated agent entries'
    );
    for (const update of updates) {
      if (update.path === 'tools.byProvider') {
        const savedTools = parseJsonOutput(
          runImpl('openclaw', ['config', 'get', 'tools', '--json'], { capture: true, env }),
          'Updated tool policies'
        );
        if (JSON.stringify(savedTools.byProvider) !== JSON.stringify(update.value)) {
          throw new Error('Search model policy update was not persisted');
        }
        continue;
      }
      const id = update.path.split('.')[2];
      if (JSON.stringify(actual[id]?.tools?.allow) !== JSON.stringify(update.value)) {
        throw new Error(`Search allowlist update was not persisted for ${id}`);
      }
    }
  }
  runImpl('openclaw', ['gateway', 'status', '--deep', '--require-rpc'], { env });

  const mcpServerId =
    String(env.OPENCLAW_SEARXNG_MCP_SERVER_ID || DEFAULT_MCP_SERVER_ID).trim();
  const mcpPath = configPathForMcpServer(mcpServerId);
  const oldMcpRoute = runImpl('openclaw', ['config', 'get', mcpPath, '--json'], {
    allowFailure: true,
    capture: true,
    env,
  });
  if (oldMcpRoute.status === 0) {
    parseJsonOutput(oldMcpRoute, `Existing ${mcpPath}`);
    runImpl('openclaw', ['config', 'unset', mcpPath], { env });
    runImpl('openclaw', ['config', 'validate', '--json'], { env });
  }

  runImpl(process.execPath, [SAFE_MCP_CATALOGUE], { env });

  console.log(
    'Configured the official OpenClaw SearXNG provider. ' +
    'Run an agent web-search turn and confirm SearXNG receives the query before declaring live activation complete.'
  );
}

if (require.main === module) {
  try {
    main();
  } catch (error) {
    console.error(`OpenClaw SearXNG configuration failed: ${error.message}`);
    process.exitCode = 1;
  }
}

module.exports = {
  DEFAULT_MCP_SERVER_ID,
  MIN_HOST_VERSION,
  OFFICIAL_PACKAGE,
  PATCH_FILE,
  PLUGIN_ID,
  SAFE_MCP_CATALOGUE,
  commandLabel,
  compareVersions,
  configPathForMcpServer,
  jsonContainsOfficialPlugin,
  main,
  parseVersion,
  searchAllowlistUpdates,
  searchProviderPolicyUpdate,
  validateBaseUrl,
};
