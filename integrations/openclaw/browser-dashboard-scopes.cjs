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

function patchBrowserDashboardScopes(source, input = BROWSER_SCOPE_INPUTS[0]) {
  if (source.split(input.before).length !== 2) {
    throw new Error('Expected one unmodified native Browser dashboard scope selector');
  }
  return source.replace(input.before, input.after);
}

function prepareBrowserDashboardScopePatch(root) {
  return new Map(BROWSER_SCOPE_INPUTS.map(input => {
    const file = path.join(root, ...input.file.split('/'));
    const source = fs.readFileSync(file, 'utf8');
    if (createHash('sha256').update(source).digest('hex') !== input.sha256) {
      throw new Error(`Native Browser does not match the qualified 2026.10.6 input: ${input.file}`);
    }
    return [file, patchBrowserDashboardScopes(source, input)];
  }));
}

module.exports = { prepareBrowserDashboardScopePatch, patchBrowserDashboardScopes,
  ORIGINAL_DASHBOARD_SCOPES, SESSION_DASHBOARD_SCOPES, BROWSER_SOURCE_SHA256, BROWSER_SCOPE_INPUTS };
