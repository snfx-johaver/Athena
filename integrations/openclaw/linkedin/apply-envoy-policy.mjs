import fs from 'node:fs';
import path from 'node:path';

const START = '<!-- SNFX MANAGED: ENVOY AGNTDATA START -->';
const END = '<!-- SNFX MANAGED: ENVOY AGNTDATA END -->';
const LEGACY_START = '<!-- SNFX MANAGED: ENVOY LINKEDIN START -->';
const LEGACY_END = '<!-- SNFX MANAGED: ENVOY LINKEDIN END -->';

const [policyPath, agentsPath] = process.argv.slice(2);
if (!policyPath || !agentsPath) {
  console.error('Usage: node apply-envoy-policy.mjs <policy.md> <envoy-AGENTS.md>');
  process.exit(2);
}

if (!fs.existsSync(policyPath) || !fs.statSync(policyPath).isFile()) {
  console.error(`agntdata policy is not a readable file: ${policyPath}`);
  process.exit(2);
}
if (!fs.existsSync(agentsPath) || !fs.statSync(agentsPath).isFile()) {
  console.error(`ENVOY contract is not a readable file: ${agentsPath}`);
  process.exit(2);
}

const policy = fs.readFileSync(policyPath, 'utf8').trim();
if (!policy.startsWith(START) || !policy.endsWith(END)) {
  console.error('agntdata policy is missing its managed-block markers');
  process.exit(2);
}

const current = fs.readFileSync(agentsPath, 'utf8');
const currentStart = current.includes(START) ? START : LEGACY_START;
const currentEnd = current.includes(END) ? END : LEGACY_END;
const startIndex = current.indexOf(currentStart);
const endIndex = current.indexOf(currentEnd);
let next;

if (startIndex === -1 && endIndex === -1) {
  next = `${current.trimEnd()}\n\n${policy}\n`;
} else if (
  startIndex !== -1 &&
  endIndex !== -1 &&
  endIndex > startIndex &&
  current.indexOf(currentStart, startIndex + currentStart.length) === -1 &&
  current.indexOf(currentEnd, endIndex + currentEnd.length) === -1
) {
  next = `${current.slice(0, startIndex)}${policy}${current.slice(endIndex + currentEnd.length)}`;
  if (!next.endsWith('\n')) next += '\n';
} else {
  console.error('ENVOY contract has malformed or duplicate agntdata policy markers');
  process.exit(2);
}

const temporary = path.join(
  path.dirname(agentsPath),
  `.${path.basename(agentsPath)}.${process.pid}.tmp`,
);
fs.writeFileSync(temporary, next, { mode: 0o600 });
fs.renameSync(temporary, agentsPath);
