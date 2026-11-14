'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');

const BROWSER_SOURCE_SHA256 = 'c31cb49c6f5e3b9ae7650161b2cdc590d28edf174834641d77a01211e4a878ee';
const ORIGINAL_DASHBOARD_SCOPES = `        const sessionScoped =
          operatorScopes !== undefined && !operatorScopes.includes("operator.admin");
        const dashboardScopes = sessionScoped
          ? operatorScopes.includes("operator.write")
            ? ["operator.write" as const]
            : ["operator.sessions.write" as const]
          : ["operator.admin" as const];`;
const SESSION_DASHBOARD_SCOPES = `        const sessionScoped = Boolean(opts?.agentSessionKey);
        const dashboardScopes = sessionScoped
          ? operatorScopes?.includes("operator.sessions.write") && !operatorScopes.includes("operator.write")
            ? ["operator.sessions.write" as const]
            : ["operator.write" as const]
          : ["operator.admin" as const];`;

const BROWSER_SCOPE_INPUTS = [
  { file: 'extensions/browser/src/browser-tool.ts', sha256: BROWSER_SOURCE_SHA256,
    before: ORIGINAL_DASHBOARD_SCOPES, after: SESSION_DASHBOARD_SCOPES },
  { file: 'dist/browser-request-CciyTZMi.mjs',
    sha256: '474266b53b66722ffb5c2ad7fde999ea5ccdcd83c092b74d67ab0bb5fec2ebd5',
    before: '\t\t\t\tconst sessionScoped = operatorScopes !== void 0 && !operatorScopes.includes("operator.admin");\n'
      + '\t\t\t\tconst dashboardScopes = sessionScoped ? operatorScopes.includes("operator.write") ? ["operator.write"] : ["operator.sessions.write"] : ["operator.admin"];',
    after: '\t\t\t\tconst sessionScoped = Boolean(opts?.agentSessionKey);\n'
      + '\t\t\t\tconst dashboardScopes = sessionScoped ? operatorScopes?.includes("operator.sessions.write") && !operatorScopes.includes("operator.write") ? ["operator.sessions.write"] : ["operator.write"] : ["operator.admin"];' },
  { file: 'dist/worker/worker-chunk-ukILg0lf.mjs',
    sha256: '0dc982e44c7e23fa37eb6d6a1bb735e37880208124aeb98d34aeb859d24b7eb6',
    before: 'let r=Qt(),i=r!==void 0&&!r.includes(`operator.admin`),u=i?r.includes(`operator.write`)?[`operator.write`]:[`operator.sessions.write`]:[`operator.admin`];',
    after: 'let r=Qt(),i=!!e?.agentSessionKey,u=i?r?.includes(`operator.sessions.write`)&&!r.includes(`operator.write`)?[`operator.sessions.write`]:[`operator.write`]:[`operator.admin`];' },
];

const BROWSER_SCOPE_INPUTS_2026_11_3 = [
  { ...BROWSER_SCOPE_INPUTS[0], sha256: '4fcdb704cbfdc7eb934f9cd7fdce0c4179076ef02d60cab33e40a836072b0218',
    outputSha256: 'c81701963394dadc136d8c778e73af96885c61744f4697a00ddfbcc79f31bb5b' },
  { ...BROWSER_SCOPE_INPUTS[1], file: 'dist/browser-request-pV9oDwPw.mjs',
    sha256: 'c126783c9b2db2a7c0f5edd15681368346b792ecd9401ef6ec246ed1e7960e4e',
    outputSha256: 'e26d31de15076cc30f55169b4775b59c1a0abf3793fa6fb8642f1eb1f88fc2da' },
  { ...BROWSER_SCOPE_INPUTS[2], file: 'dist/worker/worker-chunk-CPYssXnC.mjs',
    sha256: 'be0372c10597ad6a022a25703af675b34b487a51b6dd4002bd8b27104cdb5cc8',
    outputSha256: 'ed8a477b8b858fe253a86b1d62815ce301711de3b371633c8fd785640b7cb9eb',
    before: BROWSER_SCOPE_INPUTS[2].before.replace('Qt()', 'Kt()'),
    after: BROWSER_SCOPE_INPUTS[2].after.replace('Qt()', 'Kt()') },
];

function patchBrowserDashboardScopes(source, input = BROWSER_SCOPE_INPUTS[0]) {
  if (source.split(input.before).length !== 2) {
    throw new Error('Expected one unmodified native Browser dashboard scope selector');
  }
  return source.replace(input.before, input.after);
}

function prepareBrowserDashboardScopePatch(root, inputs = BROWSER_SCOPE_INPUTS) {
  return new Map(inputs.map(input => {
    const file = path.join(root, ...input.file.split('/'));
    const source = fs.readFileSync(file, 'utf8');
    if (createHash('sha256').update(source).digest('hex') !== input.sha256) {
      throw new Error(`Unqualified native Browser scope input: ${input.file}`);
    }
    const output = patchBrowserDashboardScopes(source, input);
    if (input.outputSha256 && createHash('sha256').update(output).digest('hex') !== input.outputSha256) {
      throw new Error(`Native Browser scope output drift: ${input.file}`);
    }
    return [file, output];
  }));
}

function prepareBrowserDashboardScopePatch2026113(root) {
  const packageInfo = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  if (packageInfo.version !== '2026.11.3') throw new Error('Only OpenClaw 2026.11.3 is supported');
  return prepareBrowserDashboardScopePatch(root, BROWSER_SCOPE_INPUTS_2026_11_3);
}

module.exports = { prepareBrowserDashboardScopePatch, patchBrowserDashboardScopes,
  prepareBrowserDashboardScopePatch2026113, ORIGINAL_DASHBOARD_SCOPES, SESSION_DASHBOARD_SCOPES,
  BROWSER_SOURCE_SHA256, BROWSER_SCOPE_INPUTS, BROWSER_SCOPE_INPUTS_2026_11_3 };
