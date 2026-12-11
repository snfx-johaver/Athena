'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { PLUGIN_FILES, keeperNativeSources, packageKeeperNative } = require('../integrations/openclaw/package-keeper-native');

const root = path.resolve(__dirname, '..');
const source = path.join(root, 'integrations', 'openclaw', 'snfx-keeper-native');
const expectedVersion = JSON.parse(fs.readFileSync(path.join(source, 'package.json'), 'utf8')).version;
const expectedPluginVersion = JSON.parse(fs.readFileSync(path.join(source, 'openclaw.plugin.json'), 'utf8')).version;
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'keeper-isolated-package-'));
const sha256 = value => crypto.createHash('sha256').update(value).digest('hex');
function load(directory) {
  return spawnSync(process.execPath, ['--input-type=module', '-e', `
    import assert from 'node:assert/strict';
    import fs from 'node:fs';
    import path from 'node:path';
    import { pathToFileURL } from 'node:url';
    globalThis.fetch = () => { throw new Error('Isolated import must not access the network'); };
    const directory = process.argv[1];
    const { default: plugin } = await import(pathToFileURL(path.join(directory, 'index.mjs')));
    const names = [], definitions = [];
    plugin.register({ pluginConfig: { endpoint: 'https://fixture.invalid/api/frost/keeper-native' },
      on() {}, registerTool(definition, options) {
        assert.equal(definition.contextVersion, 2);
        assert.equal(options.optional, true);
        assert.equal(typeof definition.create, 'function');
        names.push(...options.names); definitions.push(definition);
      } });
    const manifest = JSON.parse(fs.readFileSync(path.join(directory, 'openclaw.plugin.json')));
    assert.equal(names.length, 18);
    assert.deepEqual(names, manifest.contracts.tools);
    const context = { agentId: 'main', sessionKey: 'agent:main:isolated-fixture',
      assertInvocationCurrent() {} };
    assert.deepEqual(definitions.map(entry => entry.create(context).name), names);
    console.log(JSON.stringify({ version: manifest.version, names }));
  `, directory], { encoding: 'utf8', timeout: 15000 });
}
try {
  assert.ok(typeof expectedVersion === 'string' && expectedVersion.trim(),
    'Keeper package version must be present');
  assert.equal(expectedPluginVersion, expectedVersion, 'Keeper package and plugin manifest versions must match');
  const sdk = path.join(scratch, 'node_modules', 'openclaw');
  fs.mkdirSync(sdk, { recursive: true });
  fs.writeFileSync(path.join(sdk, 'package.json'), JSON.stringify({ type: 'module',
    exports: { './plugin-sdk/plugin-entry': './entry.mjs' } }));
  fs.writeFileSync(path.join(sdk, 'entry.mjs'), 'export const definePluginEntry = entry => entry;\n');
  const old = path.join(scratch, 'old-five-files');
  fs.mkdirSync(old);
  for (const name of PLUGIN_FILES) fs.copyFileSync(path.join(source, name), path.join(old, name));
  const negative = load(old);
  assert.ifError(negative.error);
  assert.equal(negative.signal, null);
  assert.equal(negative.status, 1, 'Raw old package must fail without its undeclared Publisher sibling');
  assert.match(negative.stderr, /ERR_MODULE_NOT_FOUND/);
  assert.match(negative.stderr, /snfx-board-publisher/);

  const output = path.join(scratch, 'complete-keeper');
  const packaged = packageKeeperNative(output);
  assert.equal(packaged.files.length, 13);
  const expected = keeperNativeSources();
  assert.deepEqual(packaged.files.map(entry => entry.path), [...expected.keys()]);
  for (const entry of packaged.files) {
    const bytes = fs.readFileSync(path.join(output, ...entry.path.split('/')));
    assert.deepEqual(bytes, expected.get(entry.path));
    assert.equal(entry.bytes, bytes.length);
    assert.equal(entry.sha256, sha256(bytes));
  }
  assert(!fs.existsSync(path.join(scratch, 'snfx-board-publisher')));
  assert(!fs.existsSync(path.join(output, 'presentation', 'openclaw.plugin.json')));
  assert(!fs.existsSync(path.join(output, 'node_modules')));
  assert.throws(() => packageKeeperNative(output), /refusing to overwrite/);
  const positive = load(output);
  assert.ifError(positive.error);
  assert.equal(positive.signal, null);
  assert.equal(positive.status, 0, `Complete Keeper package must import without repository/sibling access:\n${positive.stderr}`);
  assert.equal(JSON.parse(positive.stdout).version, expectedPluginVersion);
  const packageVersion = JSON.parse(fs.readFileSync(path.join(output, 'package.json'))).version;
  assert.equal(packageVersion, expectedVersion);
  console.log('Keeper package: isolated 13-file import and all 18 registrations passed; raw old five-file import rejected without Publisher. Host SDK is a registration-only fixture, not native execution acceptance.');
} finally {
  fs.rmSync(scratch, { recursive: true, force: true });
}
