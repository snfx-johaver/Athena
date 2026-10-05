'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { patchConfig } = require('../integrations/openclaw/configure-copilot-runtime');
const { mergeContract } = require('../integrations/openclaw/configure-agent-contract');

const ROOT = path.join(__dirname, '..');
const README = fs.readFileSync(path.join(ROOT, 'integrations/openclaw/README.md'), 'utf8');
const INSTALLER = fs.readFileSync(path.join(ROOT, 'integrations/openclaw/install-copilot-runtime.sh'), 'utf8');
const FORGE = fs.readFileSync(path.join(ROOT, 'integrations/openclaw/contracts/FORGE.md'), 'utf8');

let pass = 0;
function test(name, fn) {
  fn();
  pass++;
  console.log(`  \u2713 ${name}`);
}

console.log('\nOpenClaw Copilot runtime integration\n' + '\u2500'.repeat(52));

test('patches only the explicitly named object-map agent', () => {
  const source = {
    agents: {
      defaults: { model: 'local/default' },
      entries: { FORGE: {}, GRID: {}, KEEPER: {} },
    },
    plugins: { allow: ['existing'], deny: ['copilot', 'blocked'] },
  };
  const result = patchConfig(source, { agents: ['FORGE'], model: 'github-copilot/auto' });
  assert.deepStrictEqual(result.agents.entries.FORGE.models['github-copilot/auto'].agentRuntime, { id: 'copilot' });
  assert.strictEqual(result.agents.entries.GRID.models, undefined);
  assert.strictEqual(result.agents.entries.KEEPER.models, undefined);
  assert.deepStrictEqual(result.agents.defaults, { model: 'local/default' });
  assert.deepStrictEqual(result.plugins.allow, ['existing', 'copilot']);
  assert.deepStrictEqual(result.plugins.deny, ['blocked']);
});

test('supports array-form agents without changing their model defaults', () => {
  const source = {
    agents: {
      entries: [
        { id: 'FORGE', model: { primary: 'openclaw/default' } },
        { id: 'GRID' },
      ],
    },
  };
  const result = patchConfig(source, {
    agents: ['FORGE', 'GRID'],
    model: 'github-copilot/auto',
  });
  assert.strictEqual(result.agents.entries[0].model.primary, 'openclaw/default');
  assert.strictEqual(result.agents.entries[0].models['github-copilot/auto'].agentRuntime.id, 'copilot');
  assert.strictEqual(result.agents.entries[1].models['github-copilot/auto'].agentRuntime.id, 'copilot');
});

test('preserves a supported top-level plugins include for the official installer', () => {
  const source = {
    agents: { entries: [{ id: 'forge' }] },
    plugins: { $include: './plugins.json5' },
  };
  const result = patchConfig(source, {
    agents: ['forge'],
    model: 'github-copilot/auto',
  });
  assert.deepStrictEqual(result.plugins, { $include: './plugins.json5' });
  assert.strictEqual(result.agents.entries[0].models['github-copilot/auto'].agentRuntime.id, 'copilot');
});

test('fails instead of creating a misspelled or absent agent', () => {
  assert.throws(
    () => patchConfig({ agents: { entries: { FORGE: {} } } }, {
      agents: ['FORGEE'],
      model: 'github-copilot/auto',
    }),
    /configured agent not found: FORGEE/,
  );
});

test('agent contract merge is bounded, replaceable and rejects partial markers', () => {
  const first = mergeContract('# Existing policy\n', '# FORGE contract\n', 'FORGE');
  assert.match(first, /# Existing policy/);
  assert.match(first, /BEGIN SNFX COPILOT RUNTIME: FORGE/);
  const second = mergeContract(first, '# Updated contract\n', 'FORGE');
  assert.match(second, /# Updated contract/);
  assert.doesNotMatch(second, /# FORGE contract/);
  assert.throws(
    () => mergeContract('<!-- BEGIN SNFX COPILOT RUNTIME: FORGE -->', 'x', 'FORGE'),
    /partial managed contract block/,
  );
});

test('installer pins official package and validates before and after restart', () => {
  assert.match(INSTALLER, /@openclaw\/copilot@2026\.9\.8/);
  assert.match(INSTALLER, /could not parse OpenClaw version/);
  assert.match(INSTALLER, /openclaw doctor/);
  assert.match(INSTALLER, /docker restart/);
  assert.match(INSTALLER, /plugins inspect copilot --runtime --json/);
  assert.match(INSTALLER, /configure-agent-contract\.js/);
  assert.match(INSTALLER, /tr '\[:lower:\]' '\[:upper:\]'/);
  assert.match(INSTALLER, /copilot_auth action_required/);
});

test('documentation preserves embedded default and explicit routing', () => {
  assert.match(README, /`auto`\s+never selects it/);
  assert.match(README, /never writes\s+`agents\.defaults/);
  assert.match(README, /Other agents \| no route/);
  assert.match(README, /not proof that the harness executed/);
});

test('FORGE contract carries bounded execution and receipt requirements', () => {
  for (const required of [
    'allowed path scope',
    'timeout',
    'at most one retry',
    'KEEPER approval',
    'validation command, exit code',
    'runtime/model',
    'Log task id',
  ]) {
    assert.ok(FORGE.includes(required), `missing contract phrase: ${required}`);
  }
});

console.log(`\npassed ${pass}   failed 0\n`);
