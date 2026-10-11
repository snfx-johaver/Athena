#!/usr/bin/env node
'use strict';

const fs = require('fs');
const path = require('path');
const { createRequire } = require('module');
const { pathToFileURL } = require('url');

const READ_TOOLS = Object.freeze([
  'network_read__read_health', 'network_read__read_system_health',
  'protect_read__read_health', 'protect_read__read_system_health',
]);

function verifyFacadeSchemas(tools) {
  if (!tools || !Array.isArray(tools.tools) || tools.tools.length !== 2
      || new Set(tools.tools.map(tool => tool && tool.name)).size !== 2
      || tools.tools.some(tool =>
        !tool || !['read_health', 'read_system_health'].includes(tool.name)
        || !tool.annotations || tool.annotations.destructiveHint === true
        || tool.annotations.readOnlyHint !== true
        || !tool.inputSchema || tool.inputSchema.type !== 'object'
        || tool.inputSchema.additionalProperties !== false
        || !tool.inputSchema.properties || typeof tool.inputSchema.properties !== 'object'
        || Array.isArray(tool.inputSchema.properties) || Object.keys(tool.inputSchema.properties).length
        || tool.inputSchema.required && (!Array.isArray(tool.inputSchema.required) || tool.inputSchema.required.length)
        || Object.keys(tool.inputSchema).some(key => !['type', 'properties', 'required', 'additionalProperties', 'title', 'description'].includes(key)))) {
    throw new Error('Facade schema verification failed');
  }
}

function patchConfig(config, { facade, sdkRoot }) {
  if (!path.isAbsolute(facade) && !path.posix.isAbsolute(facade)
      || !path.isAbsolute(sdkRoot) && !path.posix.isAbsolute(sdkRoot)) {
    throw new Error('Facade and SDK root must be absolute paths');
  }
  const result = structuredClone(config);
  const servers = result.mcp && result.mcp.servers;
  if (!servers || typeof servers !== 'object' || Array.isArray(servers)) {
    throw new Error('Existing MCP server configuration is required');
  }
  for (const domain of ['network', 'protect']) {
    const upstream = servers[domain];
    if (!upstream || upstream.enabled === false || upstream.transport !== 'streamable-http'
        || typeof upstream.url !== 'string'
        || Object.keys(upstream).some(key => !['url', 'transport', 'enabled', 'requestTimeoutMs', 'connectionTimeoutMs'].includes(key))) {
      throw new Error(`Verified existing ${domain} streamable-http upstream is required`);
    }
    let url;
    try { url = new URL(upstream.url); } catch { throw new Error(`Invalid ${domain} upstream`); }
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
      throw new Error(`Invalid ${domain} upstream`);
    }
    const name = `${domain}_read`;
    const expected = {
      enabled: true,
      transport: 'stdio',
      command: 'node',
      args: [facade, '--domain', domain, '--sdk-root', sdkRoot],
      env: { SNFX_MCP_UPSTREAM_URL: upstream.url },
      requestTimeoutMs: 25000,
      connectionTimeoutMs: 10000,
    };
    if (servers[name] && JSON.stringify(servers[name]) !== JSON.stringify(expected)) {
      throw new Error(`Existing ${name} configuration is not the managed read-only facade`);
    }
    servers[name] = expected;
  }
  const entries = result.agents && (result.agents.entries || result.agents.list);
  const agents = Array.isArray(entries) ? entries : entries && typeof entries === 'object'
    ? Object.entries(entries).map(([id, agent]) => ({ ...agent, id, original: agent })) : [];
  for (const id of ['grid', 'sentinel']) {
    const matches = agents.filter(agent => String(agent.id || '').toLowerCase() === id);
    if (matches.length !== 1) throw new Error(`Expected one configured ${id} agent`);
    const agent = matches[0].original || matches[0];
    if (!agent.tools || !Array.isArray(agent.tools.allow)) {
      throw new Error(`An explicit ${id} tool allowlist is required`);
    }
    agent.tools.allow = [...new Set([...agent.tools.allow, ...READ_TOOLS])];
  }
  return result;
}

async function verifyReadback(config, sdkRoot) {
  const runtimeRequire = createRequire(sdkRoot);
  const { Client } = await import(pathToFileURL(runtimeRequire.resolve('@modelcontextprotocol/sdk/client/index.js')).href);
  const { StdioClientTransport } = await import(pathToFileURL(runtimeRequire.resolve('@modelcontextprotocol/sdk/client/stdio.js')).href);
  for (const domain of ['network', 'protect']) {
    const server = config.mcp.servers[`${domain}_read`];
    const client = new Client({ name: 'snfx-health-facade-readback', version: '1.0.0' });
    let stage = 'connection';
    try {
      await client.connect(new StdioClientTransport({
        command: server.command, args: server.args, env: { ...process.env, ...server.env }, stderr: 'pipe',
      }));
      stage = 'schema';
      const tools = await client.listTools();
      verifyFacadeSchemas(tools);
      for (const tool of tools.tools) {
        stage = tool.name;
        const result = await client.callTool({ name: tool.name, arguments: {} }, undefined, { timeout: 25000 });
        if (result.isError === true || !result.structuredContent
            || result.structuredContent.domain !== domain) {
          throw new Error(`${domain} ${tool.name} readback unavailable`);
        }
        console.log(JSON.stringify({ tool: `${domain}_read__${tool.name}`, verified: true }));
      }
    } catch {
      throw new Error(`${domain} facade ${stage} readback failed`);
    } finally {
      try { await client.close(); } catch { throw new Error(`${domain} facade transport closure failed`); }
    }
  }
}

async function main() {
  const options = { write: false };
  const argv = process.argv.slice(2);
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index];
    if (arg === '--config') options.config = argv[++index];
    else if (arg === '--facade') options.facade = argv[++index];
    else if (arg === '--sdk-root') options.sdkRoot = argv[++index];
    else if (arg === '--write') options.write = true;
    else if (arg === '--verify-reads') options.verify = true;
    else throw new Error('Unknown configuration argument');
  }
  if (!options.config || !options.facade || !options.sdkRoot) {
    throw new Error('--config, --facade and --sdk-root are required');
  }
  if (!fs.statSync(options.facade).isFile()) throw new Error('Installed facade must exist');
  const configPath = path.resolve(options.config);
  const source = fs.readFileSync(configPath, 'utf8');
  let config;
  try { config = JSON.parse(source); } catch { throw new Error('Existing configuration contains invalid JSON'); }
  const updated = patchConfig(config, options);
  const patched = JSON.stringify(updated, null, 2) + '\n';
  const changed = JSON.stringify(JSON.parse(source)) !== JSON.stringify(JSON.parse(patched));
  if (options.verify) {
    if (options.write || changed) throw new Error('Readback requires the managed configuration to be installed already, without --write');
    await verifyReadback(config, options.sdkRoot);
    return;
  }
  let backupPath;
  if (options.write && changed) {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    backupPath = `${configPath}.pre-readonly-health-${stamp}.bak`;
    fs.copyFileSync(configPath, backupPath, fs.constants.COPYFILE_EXCL);
    const temporary = `${configPath}.readonly-health-${process.pid}.tmp`;
    fs.writeFileSync(temporary, patched, { mode: fs.statSync(configPath).mode });
    fs.renameSync(temporary, configPath);
  }
  console.log(JSON.stringify({
    changed, written: options.write && changed, ...(backupPath ? { backupPath } : {}),
    addedServers: ['network_read', 'protect_read'], agents: ['grid', 'sentinel'], allowedTools: READ_TOOLS,
  }));
}

if (require.main === module) {
  main().catch(error => {
    console.error(`configure-readonly-health: ${error.message}`);
    process.exitCode = 1;
  });
}

module.exports = { patchConfig, verifyFacadeSchemas, READ_TOOLS };
