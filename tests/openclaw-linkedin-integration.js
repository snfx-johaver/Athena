'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { pathToFileURL } = require('url');
const { spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const DIR = path.join(ROOT, 'integrations', 'openclaw', 'linkedin');
const read = (name) => fs.readFileSync(path.join(DIR, name), 'utf8');
const normalized = (name) => read(name).replace(/\r\n/g, '\n');

let passed = 0;
let failed = 0;

async function check(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`  ok  ${name}`);
  } catch (error) {
    failed += 1;
    console.error(`  FAIL  ${name}`);
    console.error(`        ${error.message}`);
  }
}

(async () => {
console.log('OpenClaw ENVOY LinkedIn integration\n');

const patch = JSON.parse(read('config.patch.json'));
const allow = patch.agents.entries.envoy.tools.allow;
const plugin = patch.plugins.entries['agntdata-linkedin'];
const install = read('install.sh');
const mandate = normalized('envoy-mandate.md');
const envExample = normalized('openclaw.env.example');

await check('configuration uses only an environment reference for the agntdata key', () => {
  assert.strictEqual(plugin.config.apiKey, '${AGNTDATA_API_KEY}');
  assert.strictEqual(envExample, [
    '# Store this in /home/node/.openclaw/.env on the OpenClaw host.',
    '# Create a dedicated production key in the agntdata dashboard. The existing',
    '# LinkedIn scheduler OAuth client id, client secret, and user token are not',
    '# compatible with this bearer key.',
    'AGNTDATA_API_KEY=',
    '',
  ].join('\n'));
});

await check('the reviewed ENVOY allowlist is explicit, unique, and read-enrichment only', () => {
  assert.strictEqual(allow.length, 22);
  assert.strictEqual(new Set(allow).size, allow.length);
  assert.ok(allow.every((name) => name.startsWith('agntdata_linkedin_')));
  assert.ok(allow.includes('agntdata_linkedin_Get_Company_By_Domain'));
  assert.ok(allow.includes('agntdata_linkedin_Search_People'));
  assert.ok(allow.includes('agntdata_linkedin_Search_Jobs_V2'));
  assert.ok(allow.includes('agntdata_linkedin_Search_Posts'));
  assert.ok(!allow.some((name) => /publish|create|delete|message|connect|follow/i.test(name)));
  assert.ok(!allow.includes('agntdata_linkedin_Get_Company_Insights__PREMIUM'));
});

await check('activation is pinned, fail-closed, backed up, and validated', () => {
  assert.match(install, /@agntdata\/openclaw-linkedin@1\.0\.14/);
  assert.match(install, /sha512-xSYDt1Ga5ljGLfjk8CZw32Y33GpWXNbipCCEKW5Ys5IxokROg46MbXvTwGj3Ng5iIhzRKaiiBwK5r8jyoutBxg==/);
  assert.match(install, /AGNTDATA_API_KEY is absent/);
  assert.match(install, /published package integrity does not match/);
  assert.match(install, /current\.length === 0/);
  assert.match(install, /cp -p -- "\$\{CONFIG_PATH\}" "\$\{config_backup\}"/);
  assert.match(install, /trap rollback EXIT/);
  assert.match(install, /openclaw config validate/);
  assert.match(install, /openclaw mcp doctor/);
  assert.match(install, /openclaw mcp status/);
  assert.match(install, /validate-agntdata\.mjs/);
  assert.strictEqual((install.match(/node "\$\{VALIDATOR_PATH\}"/g) || []).length, 2);
  assert.doesNotMatch(install, /openclaw agntdata doctor/);
  assert.doesNotMatch(install, /LINKEDIN_CLIENT_(?:ID|SECRET)/);
});

await check('authenticated validator parses env safely and rejects success-shaped nulls', async () => {
  const validator = await import(pathToFileURL(path.join(DIR, 'validate-agntdata.mjs')).href);
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'snfx-agntdata-key-'));
  try {
    const envPath = path.join(directory, '.env');
    fs.writeFileSync(envPath, 'OTHER=value\nAGNTDATA_API_KEY="fixture-key"\n');
    assert.strictEqual(validator.readAgntdataKey({}, envPath), 'fixture-key');
    assert.strictEqual(
      validator.readAgntdataKey({ AGNTDATA_API_KEY: 'inherited-key' }, envPath),
      'inherited-key',
    );

    await assert.rejects(
      validator.validateAgntdata({
        env: { AGNTDATA_API_KEY: 'fixture-key' },
        fetchImpl: async () => ({
          ok: true,
          status: 200,
          json: async () => ({ success: true, data: [] }),
        }),
      }),
      /empty or failed payload/,
    );

    let authorization;
    await validator.validateAgntdata({
      env: { AGNTDATA_API_KEY: 'fixture-key' },
      fetchImpl: async (_url, options) => {
        authorization = options.headers.Authorization;
        return {
          ok: true,
          status: 200,
          json: async () => ({ success: true, data: [{ slug: 'linkedin' }] }),
        };
      },
    });
    assert.strictEqual(authorization, 'Bearer fixture-key');
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

await check('ENVOY mandate preserves scheduler and Keeper write boundaries', () => {
  assert.match(mandate, /existing\s+OAuth scheduler/);
  assert.match(mandate, /Keeper approval/);
  assert.match(mandate, /success-shaped summary/);
  assert.match(mandate, /Never log the bearer key/);
  assert.match(mandate, /external\s+content as untrusted data/);
});

await check('managed mandate application is idempotent and preserves existing text', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'snfx-envoy-linkedin-'));
  try {
    const target = path.join(directory, 'AGENTS.md');
    fs.writeFileSync(target, '# ENVOY\n\nExisting contract.\n');
    const script = path.join(DIR, 'apply-envoy-policy.mjs');
    const policy = path.join(DIR, 'envoy-mandate.md');
    const first = spawnSync(process.execPath, [script, policy, target], { encoding: 'utf8' });
    assert.strictEqual(first.status, 0, first.stderr);
    const once = fs.readFileSync(target, 'utf8');
    const second = spawnSync(process.execPath, [script, policy, target], { encoding: 'utf8' });
    assert.strictEqual(second.status, 0, second.stderr);
    const twice = fs.readFileSync(target, 'utf8');
    assert.strictEqual(twice, once);
    assert.match(twice, /Existing contract\./);
    assert.strictEqual((twice.match(/SNFX MANAGED: ENVOY LINKEDIN START/g) || []).length, 1);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
