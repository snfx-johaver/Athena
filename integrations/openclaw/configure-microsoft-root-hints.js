#!/usr/bin/env node
'use strict';

const fs = require('fs');
const path = require('path');
const { mergeContract } = require('./configure-agent-contract');

function rootHints(policy, agent) {
  if (!/^[a-z0-9][a-z0-9_-]*$/.test(agent)) throw new Error('Invalid agent id');
  const roots = policy && policy.services && policy.services.onedrive
    && policy.services.onedrive.allowed_roots;
  if (!Array.isArray(roots)) throw new Error('OneDrive allowed_roots must be an array');
  const labels = [];
  for (const root of roots) {
    if (!root || !/^[a-z0-9][a-z0-9_-]*$/.test(root.label)) {
      throw new Error('Invalid OneDrive root label');
    }
    if (root.permissions?.read === true
        && root.agents?.[agent]?.permissions?.read === true) labels.push(root.label);
  }
  if (new Set(labels).size !== labels.length) throw new Error('Duplicate authorized root label');
  return [
    '# Microsoft OneDrive read routing',
    labels.length
      ? `Already-authorized read rootLabel values for this agent: ${labels.sort().map(label => `"${label}"`).join(', ')}.`
      : 'This agent has no authorized OneDrive read rootLabel.',
    'These labels are routing hints, not permission grants. The connector policy remains authoritative.',
    'Use only these exact rootLabel values. Never guess labels such as root, default, or me.',
    'If the user has not selected a root and exactly one is listed, use that root. If several are listed, ask which one.',
    'For a connectivity check use relativePath="" and limit=1. Do not expose item names, paths, IDs or contents.',
    'A local access_denied does not establish a Graph authentication failure or network outage. Report the exact code and stop; never expand permissions.',
    'For complete counts, follow returned continuation metadata within the task budget; never report a truncated page count as the total.',
  ].join('\n');
}

function applyHints({ policyPath, targetPath, agent, write = false }) {
  const policy = JSON.parse(fs.readFileSync(policyPath, 'utf8'));
  const source = fs.readFileSync(targetPath, 'utf8');
  const contract = rootHints(policy, agent);
  const merged = mergeContract(source, contract, `microsoft-roots-${agent}`);
  if (!write) return { changed: merged !== source, written: false, hints: contract };
  if (merged === source) return { changed: false, written: false };
  const backup = `${targetPath}.pre-microsoft-roots-${Date.now()}.bak`;
  fs.copyFileSync(targetPath, backup, fs.constants.COPYFILE_EXCL);
  const temporary = `${targetPath}.microsoft-roots-${process.pid}.tmp`;
  fs.writeFileSync(temporary, merged, { mode: fs.statSync(targetPath).mode });
  try {
    fs.renameSync(temporary, targetPath);
  } finally {
    if (fs.existsSync(temporary)) fs.unlinkSync(temporary);
  }
  if (fs.readFileSync(targetPath, 'utf8') !== merged) throw new Error('Root hint readback mismatch');
  return { changed: true, written: true, backup };
}

if (require.main === module) {
  try {
    const options = {};
    const args = process.argv.slice(2);
    for (let i = 0; i < args.length; i++) {
      if (args[i] === '--write') options.write = true;
      else if (args[i] === '--policy') options.policyPath = path.resolve(args[++i]);
      else if (args[i] === '--target') options.targetPath = path.resolve(args[++i]);
      else if (args[i] === '--agent') options.agent = args[++i];
      else throw new Error(`Unknown argument: ${args[i]}`);
    }
    if (!options.policyPath || !options.targetPath || !options.agent) {
      throw new Error('--policy, --target and --agent are required');
    }
    console.log(JSON.stringify(applyHints(options)));
  } catch (error) {
    console.error(`configure-microsoft-root-hints: ${error.message}`);
    process.exitCode = 1;
  }
}

module.exports = { rootHints, applyHints };
