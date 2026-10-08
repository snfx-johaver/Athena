#!/usr/bin/env node
'use strict';

const fs = require('fs');
const path = require('path');

function parseArgs(argv) {
  const options = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--target') options.target = argv[++i];
    else if (arg === '--contract') options.contract = argv[++i];
    else if (arg === '--agent') options.agent = argv[++i];
    else throw new Error(`unknown argument: ${arg}`);
  }
  for (const required of ['target', 'contract', 'agent']) {
    if (!options[required]) throw new Error(`--${required} is required`);
  }
  if (!/^[A-Za-z0-9_-]+$/.test(options.agent)) throw new Error('agent id contains invalid characters');
  return options;
}

function mergeContract(source, contract, agent) {
  const start = `<!-- BEGIN SNFX COPILOT RUNTIME: ${agent} -->`;
  const end = `<!-- END SNFX COPILOT RUNTIME: ${agent} -->`;
  const block = `${start}\n${contract.trim()}\n${end}`;
  const startIndex = source.indexOf(start);
  const endIndex = source.indexOf(end);

  if ((startIndex === -1) !== (endIndex === -1)) {
    throw new Error(`partial managed contract block in ${agent} AGENTS.md`);
  }
  if (startIndex === -1) return `${source.trimEnd()}\n\n${block}\n`;
  if (endIndex < startIndex) throw new Error(`managed contract markers are reversed for ${agent}`);
  return `${source.slice(0, startIndex)}${block}${source.slice(endIndex + end.length)}`;
}

function main() {
  const options = parseArgs(process.argv.slice(2));
  const target = path.resolve(options.target);
  const source = fs.readFileSync(target, 'utf8');
  const contract = fs.readFileSync(path.resolve(options.contract), 'utf8');
  const merged = mergeContract(source, contract, options.agent);
  if (merged === source) {
    console.log(JSON.stringify({ changed: false, target, agent: options.agent }));
    return;
  }

  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const backupPath = `${target}.pre-copilot-${stamp}.bak`;
  fs.copyFileSync(target, backupPath, fs.constants.COPYFILE_EXCL);
  const tempPath = `${target}.copilot-${process.pid}.tmp`;
  fs.writeFileSync(tempPath, merged, { mode: fs.statSync(target).mode });
  fs.renameSync(tempPath, target);
  console.log(JSON.stringify({ changed: true, target, backupPath, agent: options.agent }));
}

if (require.main === module) {
  try {
    main();
  } catch (error) {
    console.error(`configure-agent-contract: ${error.message}`);
    process.exit(1);
  }
}

module.exports = { mergeContract };
