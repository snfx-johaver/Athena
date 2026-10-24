'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { readGatewayEnv, main } = require('../scripts/openclaw-native-cli.cjs');
const { runtimeSettings } = require('../lib/instanceSettingsPersistence');
const { gatewayRuntimeEnv } = require('../lib/gatewayIntegrationSettings');

async function test() {
  let queries = 0;
  const cipher = `enc:${'1'.repeat(24)}:${'2'.repeat(32)}:abcd`;
  const settings = { integrations: { openclawUrl: 'ws://fixture-gateway:18789' } };
  const rows = [
    { scope: 'system', setting_key: 'settings', value: settings },
    { scope: 'secrets', setting_key: 'integrations', value: { openclawPassword: cipher } },
  ];
  const options = {
    pool: { query: async sql => {
      queries++;
      assert.match(sql, /^\s*SELECT /);
      assert.doesNotMatch(sql, /INSERT|UPDATE|CREATE|DELETE/);
      return { rows };
    } },
    runtimeSettings, gatewayRuntimeEnv,
    crypto: { isEncrypted: value => value.startsWith('enc:'), decrypt: value => {
      assert.equal(value, cipher); return 'fixture-current-password';
    } },
    env: { OPENCLAW_GATEWAY_URL: 'ws://fixture-old', OPENCLAW_GATEWAY_PASSWORD: 'fixture-old-password' },
  };
  const expected = { url: 'ws://fixture-gateway:18789', password: 'fixture-current-password' };
  assert.deepEqual(await readGatewayEnv(options), expected);
  assert.equal(queries, 1);
  assert.deepEqual(settings, { integrations: { openclawUrl: 'ws://fixture-gateway:18789' } });
  await assert.rejects(readGatewayEnv({ ...options, crypto: { ...options.crypto, decrypt: () => '' } }), /could not be decrypted/);
  for (const invalid of [[], [rows[0]], [rows[1]], [rows[0], ...rows]]) {
    await assert.rejects(readGatewayEnv({ ...options, pool: { query: async () => ({ rows: invalid }) } }), /missing or ambiguous/);
  }
  await assert.rejects(readGatewayEnv({ ...options, pool: { query: async () => { throw Error('fixture offline'); } } }), /fixture offline/);
  await assert.rejects(readGatewayEnv({ ...options, pool: { query: async () => ({ rows: [
    rows[0], { ...rows[1], value: { openclawPassword: 'plaintext-not-allowed' } },
  ] }) } }), /not encrypted/);
  assert.deepEqual(await readGatewayEnv({ ...options, pool: { query: async () => ({ rows: [
    rows[0], { ...rows[1], value: {} },
  ] }) } }), { url: expected.url, password: 'fixture-old-password' });

  const args = ['gateway', 'call', 'cron.get', '--params', '{"id":"fixture"}', '--json'];
  const env = { SNFX_APP_CONTAINER: 'fixture-app', OPENCLAW_CONTAINER: 'fixture-native' };
  const calls = [];
  const execute = (command, argv, opts) => {
    assert.equal(command, 'docker');
    calls.push({ argv, opts });
    return calls.length === 1 ? { status: 0, stdout: JSON.stringify(expected) } : { status: 0 };
  };
  assert.equal(main(args, execute, env), 0);
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[0].argv.slice(0, 6), ['exec', '-w', '/app', 'fixture-app', 'node', '-e']);
  assert(!calls[0].argv[6].includes('settings.json'));
  assert(calls[0].argv[6].includes('runtimeSettings'));
  assert(calls[0].argv[6].includes('gatewayRuntimeEnv'));
  assert(calls[0].argv[6].includes('pool.end()'));
  assert.deepEqual(calls[1].argv.slice(0, 5), ['exec', '-i', 'fixture-native', 'node', '-e']);
  assert.deepEqual(JSON.parse(calls[1].opts.input), { ...expected, args });
  assert(!calls.flatMap(call => call.argv).join(' ').includes(expected.password));

  const callbacks = {};
  let native;
  const processStub = { execPath: '/native/node', env: { EXISTING_DEVICE_SETTING: 'untouched' },
    stdin: { on: (event, fn) => { callbacks[event] = fn; } } };
  vm.runInNewContext(calls[1].argv[5], { process: processStub, require: name => {
    assert.equal(name, 'node:child_process');
    return { spawnSync: (command, argv, opts) => { native = { command, argv, opts }; return { status: 17 }; } };
  } });
  callbacks.data(calls[1].opts.input);
  callbacks.end();
  assert.equal(processStub.exitCode, 17);
  assert.deepEqual(Array.from(native.argv), ['/app/openclaw.mjs', ...args, '--url', expected.url, '--password', expected.password]);
  assert.equal(native.opts.env.EXISTING_DEVICE_SETTING, 'untouched');
  assert.equal(native.opts.env.OPENCLAW_GATEWAY_PASSWORD, expected.password);
  assert.equal(native.opts.stdio, 'inherit');
  for (const response of [{ status: 1, stdout: expected.password }, { status: null }, { status: 0, stdout: 'bad' },
    { status: 0, stdout: '{}' }, { status: 0, stdout: 'null' }]) {
    let invoked = 0;
    assert.throws(() => main(args, () => { invoked++; return response; }, env), /settings/);
    assert.equal(invoked, 1, 'Failed authoritative settings must prevent the native call');
  }
  assert.throws(() => main([], execute), /arguments/);
  for (const invalid of [{}, { ...env, SNFX_APP_CONTAINER: '' }, { ...env, OPENCLAW_CONTAINER: '--all' }]) {
    assert.throws(() => main(args, () => { throw Error('Must not invoke Docker without explicit deployment names'); }, invalid), /deployment names/);
  }
  let streamedCalls = 0;
  const streamedProcess = { argv: ['node', '-', ...args], env };
  const cliSource = fs.readFileSync(path.join(__dirname, '..', 'scripts', 'openclaw-native-cli.cjs'), 'utf8');
  vm.runInNewContext(cliSource, {
    module: { id: '[stdin]', exports: {} }, console, process: streamedProcess,
    require: name => {
      assert.equal(name, 'node:child_process');
      return { spawnSync: () => {
        streamedCalls++;
        return streamedCalls === 1 ? { status: 0, stdout: JSON.stringify(expected) } : { status: 0 };
      } };
    },
  });
  assert.equal(streamedCalls, 2, 'Streamed CLI must actually execute, not exit successfully without output');
  assert.equal(streamedProcess.exitCode, 0);
  vm.runInNewContext(cliSource, {
    module: { id: 'fixture-imported-module', exports: {} }, console, process: streamedProcess,
    require: () => ({ spawnSync: () => { throw Error('An import must not invoke Docker, even from node -'); } }),
  });
  console.log('Native CLI: PG source precedence, fail-closed reads and unchanged native argument/device transport passed');
}
test().catch(error => { console.error(error); process.exitCode = 1; });
