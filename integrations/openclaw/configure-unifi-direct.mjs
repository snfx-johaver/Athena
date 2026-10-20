#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createUnifiClient, loadCredentials, TOOLS, READ_TOOLS, WRITE_TOOLS } from './snfx-unifi/client.mjs';

const LEGACY = /^(?:network|protect|network_read|protect_read)__/;
const DIRECT = /^unifi_(?:network|protect)__/;
const RETIRED_TOOLS = ['network__*', 'protect__*', 'network_read__*', 'protect_read__*'];

function entries(config) {
  const agents = config.agents?.entries || config.agents?.list;
  if (Array.isArray(agents)) return agents.map(agent => [agent.id, agent]);
  if (agents && typeof agents === 'object') return Object.entries(agents);
  throw new Error('An explicit agent configuration is required');
}

function withoutUnifi(names) {
  if (!Array.isArray(names) || names.some(name => typeof name !== 'string')) {
    throw new Error('Expected an exact tool allowlist');
  }
  return names.filter(name => !LEGACY.test(name) && !DIRECT.test(name));
}

export function patchConfig(config, { pluginPath, origin, certificateSha256, site = 'default', credentialFiles,
  enableWrites = config.plugins?.entries?.['snfx-unifi']?.config?.enableWrites === true }) {
  if (typeof enableWrites !== 'boolean') throw new Error('enableWrites must be boolean');
  const granted = enableWrites ? TOOLS : READ_TOOLS;
  if (!path.isAbsolute(pluginPath) && !path.posix.isAbsolute(pluginPath)) {
    throw new Error('An absolute installed plugin path is required');
  }
  const url = new URL(origin);
  if (url.protocol !== 'https:' || url.username || url.password || url.pathname !== '/'
      || url.search || url.hash) throw new Error('An HTTPS console origin is required');
  if (certificateSha256 !== undefined && !/^(?:[a-fA-F0-9]{64}|(?:[a-fA-F0-9]{2}:){31}[a-fA-F0-9]{2})$/.test(certificateSha256)) {
    throw new Error('Invalid administrator-verified certificate pin');
  }
  if (!/^[a-zA-Z0-9_-]{1,80}$/.test(site)) throw new Error('Invalid UniFi site');
  if (credentialFiles && (typeof credentialFiles !== 'object' || Array.isArray(credentialFiles)
      || Object.entries(credentialFiles).some(([domain, file]) =>
        !['network', 'protect'].includes(domain) || typeof file !== 'string'
        || !path.isAbsolute(file) && !path.posix.isAbsolute(file)))) {
    throw new Error('Only absolute configured credential-file paths are allowed');
  }
  const result = structuredClone(config);
  const agents = entries(result);
  if (agents.filter(([id]) => String(id).toLowerCase() === 'grid').length !== 1) {
    throw new Error('Exactly one configured GRID agent is required');
  }
  for (const [id, agent] of agents) {
    const grid = String(id).toLowerCase() === 'grid';
    const main = String(id).toLowerCase() === 'main';
    const inherited = main ? [...(agent.tools?.allow || []), ...(agent.tools?.alsoAllow || [])]
      .filter(name => READ_TOOLS.includes(name)) : [];
    if (grid && !Array.isArray(agent.tools?.allow)) {
      throw new Error('GRID requires an explicit tool allowlist');
    }
    if (agent.tools?.allow) {
      agent.tools.allow = withoutUnifi(agent.tools.allow);
      if (grid) agent.tools.allow.push(...granted);
    }
    if (agent.tools?.alsoAllow) agent.tools.alsoAllow = withoutUnifi(agent.tools.alsoAllow);
    // MAIN may carry transport visibility for GRID children, never execution ownership.
    if (main && inherited.length) agent.tools.alsoAllow = [...new Set([
      ...(agent.tools.alsoAllow || []), ...inherited, ...(enableWrites ? WRITE_TOOLS : []),
    ])];
    agent.tools ||= {};
    if (grid) {
      if (agent.tools.deny) agent.tools.deny = agent.tools.deny.filter(name => !granted.includes(name));
      if (!enableWrites) agent.tools.deny = [...new Set([...(agent.tools.deny || []), ...WRITE_TOOLS])];
    } else if (main) {
      // Preserve explicit existing denials and frozen task/session restrictions.
      if (!inherited.length) agent.tools.deny = [...new Set([...(agent.tools.deny || []), ...TOOLS])];
    } else {
      agent.tools.deny = [...new Set([...(agent.tools.deny || []), ...TOOLS])];
    }
  }
  for (const key of ['network', 'protect', 'network_read', 'protect_read']) {
    if (result.mcp?.servers) delete result.mcp.servers[key];
  }
  result.tools ||= {};
  if (result.tools.allow) result.tools.allow = [...withoutUnifi(result.tools.allow), ...granted];
  if (result.tools.alsoAllow) result.tools.alsoAllow = withoutUnifi(result.tools.alsoAllow);
  result.tools.deny = [...new Set([...(result.tools.deny || []).filter(name => !granted.includes(name)),
    ...RETIRED_TOOLS, ...(!enableWrites ? WRITE_TOOLS : [])])];
  if (result.plugins?.$include !== undefined) {
    throw new Error('plugins is supplied by $include; its allowlist must be extended in the included file');
  }
  result.plugins ||= {};
  result.plugins.load ||= {};
  result.plugins.load.paths = [...new Set([...(result.plugins.load.paths || []), pluginPath])];
  if (result.plugins.allow !== undefined) {
    result.plugins.allow = [...new Set([...result.plugins.allow, 'snfx-unifi'])];
  }
  result.plugins.entries ||= {};
  result.plugins.entries['snfx-unifi'] = {
    enabled: true,
    config: { origin, site, enableWrites, ...(certificateSha256 ? { certificateSha256 } : {}),
      ...(credentialFiles ? { credentialFiles } : {}) },
  };
  return result;
}

export async function verifyReads(config, env = process.env) {
  const settings = config.plugins.entries['snfx-unifi'].config;
  const verified = [];
  for (const domain of ['network', 'protect']) {
    const client = createUnifiClient({
      ...settings, fingerprint: settings.certificateSha256, domain,
      ...loadCredentials(domain, settings.credentialFiles?.[domain], env),
    });
    const result = await client.read('health');
    if (result.source !== 'unifi-direct' || result.domain !== domain || !result.data) {
      throw new Error(`Direct ${domain} read verification failed`);
    }
    verified.push({ domain, source: result.source, observedAt: result.observedAt });
  }
  return verified;
}

async function main(argv) {
  const options = {};
  for (let index = 0; index < argv.length; index++) {
    if (argv[index] === '--write') options.write = true;
    else if (argv[index] === '--enable-writes') options.enableWrites = true;
    else if (argv[index] === '--verify-reads') options.verify = true;
    else if (['--config', '--plugin-path', '--origin', '--certificate-sha256', '--site',
      '--network-credentials-file', '--protect-credentials-file'].includes(argv[index])) {
      options[argv[index].slice(2)] = argv[++index];
    } else throw new Error('Unknown direct UniFi configuration argument');
  }
  if (!options.config || !options['plugin-path'] || !options.origin) {
    throw new Error('--config, --plugin-path and --origin are required');
  }
  const configPath = path.resolve(options.config);
  const source = fs.readFileSync(configPath, 'utf8');
  const updated = patchConfig(JSON.parse(source), {
    pluginPath: options['plugin-path'], origin: options.origin,
    certificateSha256: options['certificate-sha256'], site: options.site,
    ...(options.enableWrites ? { enableWrites: true } : {}),
    ...(options['network-credentials-file'] || options['protect-credentials-file'] ? {
      credentialFiles: Object.fromEntries(['network', 'protect']
        .filter(domain => options[`${domain}-credentials-file`])
        .map(domain => [domain, options[`${domain}-credentials-file`]])),
    } : {}),
  });
  const verified = options.verify || options.write ? await verifyReads(updated) : [];
  const changed = JSON.stringify(JSON.parse(source)) !== JSON.stringify(updated);
  let backupPath;
  if (options.write && changed) {
    if (!fs.statSync(path.join(options['plugin-path'], 'openclaw.plugin.json')).isFile()) {
      throw new Error('Install the complete plugin before cutover');
    }
    backupPath = `${configPath}.pre-unifi-direct-${new Date().toISOString().replace(/[:.]/g, '-')}.bak`;
    fs.copyFileSync(configPath, backupPath, fs.constants.COPYFILE_EXCL);
    const temp = `${configPath}.unifi-direct-${process.pid}.tmp`;
    fs.writeFileSync(temp, JSON.stringify(updated, null, 2) + '\n', { mode: fs.statSync(configPath).mode });
    fs.renameSync(temp, configPath);
  }
  console.log(JSON.stringify({ changed, written: Boolean(options.write && changed),
    ...(backupPath ? { backupPath } : {}), verified, tools: TOOLS, owner: 'grid' }));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).catch(error => {
    console.error(`configure-unifi-direct: ${error.message}`);
    process.exitCode = 1;
  });
}
