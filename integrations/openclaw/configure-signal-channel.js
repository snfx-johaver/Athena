#!/usr/bin/env node
'use strict';

const fs = require('fs');
const path = require('path');

const HEARTH_OUTLOOK_TOOLS = ['outlook_mail_read', 'outlook_mail_write'];

function fail(message) {
  throw new Error(message);
}

function validateAccount(value) {
  const account = String(value || '').trim();
  if (!/^\+[1-9][0-9]{6,14}$/.test(account)) {
    fail('Signal account must be an E.164 number');
  }
  return account;
}

function validateEndpoint(value) {
  let url;
  try {
    url = new URL(String(value || ''));
  } catch {
    fail('Signal endpoint must be a valid http:// or https:// URL');
  }
  if (!['http:', 'https:'].includes(url.protocol)) {
    fail('Signal endpoint must use http:// or https://');
  }
  if (url.username || url.password) fail('Signal endpoint must not embed credentials');
  if (url.search || url.hash) fail('Signal endpoint must not include query or fragment');
  if (!['', '/'].includes(url.pathname)) fail('Signal endpoint must be an origin/base URL');
  return url.toString().replace(/\/$/, '');
}

function parseArgs(argv) {
  const options = { write: false, frostAgent: 'main', hearthAgent: 'hearth' };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--config') options.config = argv[++index];
    else if (arg === '--account') options.account = validateAccount(argv[++index]);
    else if (arg === '--url') options.url = validateEndpoint(argv[++index]);
    else if (arg === '--frost-agent') options.frostAgent = argv[++index];
    else if (arg === '--hearth-agent') options.hearthAgent = argv[++index];
    else if (arg === '--write') options.write = true;
    else fail(`unknown argument: ${arg}`);
  }
  if (!options.config) fail('--config is required');
  if (!options.account) fail('--account is required');
  if (!options.url) fail('--url is required');
  return options;
}

function agentIndex(entries) {
  if (Array.isArray(entries)) {
    return new Map(entries.map((entry, index) => {
      if (!entry || typeof entry !== 'object' || typeof entry.id !== 'string') {
        fail(`agents.entries[${index}] must be an object with an id`);
      }
      return [entry.id, entry];
    }));
  }
  if (entries && typeof entries === 'object') return new Map(Object.entries(entries));
  fail('agents.entries must be an object or array');
}

function grantHearthOutlookTools(agent) {
  agent.tools = agent.tools && typeof agent.tools === 'object' && !Array.isArray(agent.tools)
    ? agent.tools
    : {};
  if (agent.tools.allow !== undefined && !Array.isArray(agent.tools.allow)) {
    fail('HEARTH tools.allow must be an array');
  }
  const allow = agent.tools.allow || [];
  const unexpectedGraphTools = allow.filter((tool) =>
    typeof tool === 'string'
    && /(?:graph|outlook_)/i.test(tool)
    && !HEARTH_OUTLOOK_TOOLS.includes(tool));
  if (unexpectedGraphTools.length) {
    fail(`HEARTH has unverified Graph tools: ${unexpectedGraphTools.join(', ')}`);
  }
  for (const tool of HEARTH_OUTLOOK_TOOLS) {
    if (!allow.includes(tool)) allow.push(tool);
  }
  agent.tools.allow = allow;
}

function sameBinding(binding, frostAgent) {
  return binding && binding.agentId === frostAgent
    && binding.match && binding.match.channel === 'signal'
    && !binding.match.peer && !binding.match.accountId;
}

function patchConfig(config, options) {
  if (!config || typeof config !== 'object' || Array.isArray(config)) fail('config root must be an object');
  const agents = agentIndex(config.agents && config.agents.entries);
  if (!agents.has(options.frostAgent)) fail(`configured Frost agent not found: ${options.frostAgent}`);
  if (!agents.has(options.hearthAgent)) fail(`configured HEARTH agent not found: ${options.hearthAgent}`);
  grantHearthOutlookTools(agents.get(options.hearthAgent));

  config.channels = config.channels && typeof config.channels === 'object' ? config.channels : {};
  const current = config.channels.signal;
  if (current && typeof current !== 'object') fail('channels.signal must be an object');
  if (current && current.account && current.account !== options.account) {
    fail('existing Signal channel uses a different account; refusing takeover');
  }
  if (current && current.transport) {
    if (current.transport.kind !== 'container' || current.transport.url !== options.url) {
      fail('existing Signal channel uses a different transport; refusing takeover');
    }
  }
  config.channels.signal = {
    ...(current || {}),
    enabled: true,
    account: options.account,
    transport: { kind: 'container', url: options.url },
    dmPolicy: (current && current.dmPolicy) || 'pairing',
    groupPolicy: (current && current.groupPolicy) || 'disabled',
    configWrites: false,
  };

  const bindings = Array.isArray(config.bindings) ? config.bindings : [];
  const conflicting = bindings.find((binding) =>
    binding && binding.match && binding.match.channel === 'signal'
    && !binding.match.peer && !binding.match.accountId
    && binding.agentId !== options.frostAgent);
  if (conflicting) fail('an existing channel-wide Signal binding targets another agent');
  if (!bindings.some((binding) => sameBinding(binding, options.frostAgent))) {
    bindings.push({ agentId: options.frostAgent, match: { channel: 'signal' } });
  }
  config.bindings = bindings;
  return config;
}

function main() {
  const options = parseArgs(process.argv.slice(2));
  const configPath = path.resolve(options.config);
  const source = fs.readFileSync(configPath, 'utf8');
  const config = JSON.parse(source);
  const patched = `${JSON.stringify(patchConfig(config, options), null, 2)}\n`;
  if (!options.write) {
    process.stdout.write(patched);
    return;
  }
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const backupPath = `${configPath}.pre-signal-${stamp}.bak`;
  fs.copyFileSync(configPath, backupPath, fs.constants.COPYFILE_EXCL);
  const tempPath = `${configPath}.signal-${process.pid}.tmp`;
  fs.writeFileSync(tempPath, patched, { mode: fs.statSync(configPath).mode });
  fs.renameSync(tempPath, configPath);
  console.log(JSON.stringify({
    changed: source !== patched,
    configPath,
    backupPath,
    channel: 'signal',
    transport: 'container',
    ingressAgent: options.frostAgent,
    householdAgent: options.hearthAgent,
  }));
}

if (require.main === module) {
  try {
    main();
  } catch (error) {
    console.error(`configure-signal-channel: ${error.message}`);
    process.exit(1);
  }
}

module.exports = {
  HEARTH_OUTLOOK_TOOLS,
  patchConfig,
  validateAccount,
  validateEndpoint,
};
