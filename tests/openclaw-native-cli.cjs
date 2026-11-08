'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  findRunnerPath, main, mainCached, parseGatewayCall, refreshCachedConnection,
} = require('../scripts/openclaw-native-cli.cjs');
const {
  readBoundedInput, runGatewayCall, runCli,
} = require('../scripts/openclaw-native-cli-runner.cjs');
const { runtimeSettings } = require('../lib/instanceSettingsPersistence');
const { gatewayRuntimeEnv } = require('../lib/gatewayIntegrationSettings');

async function test() {
  const secret = 'fixture-current-password';
  const cipher = `enc:${'1'.repeat(24)}:${'2'.repeat(32)}:abcd`;
  const settings = { integrations: { openclawUrl: 'ws://fixture-gateway:18789' } };
  const rows = [
    { scope: 'system', setting_key: 'settings', value: settings },
    { scope: 'secrets', setting_key: 'integrations', value: { openclawPassword: cipher } },
  ];
  const args = ['gateway', 'call', 'cron.get', '--params', '{"id":"fixture"}', '--json', '--timeout', '12000'];
  const call = parseGatewayCall(args);
  assert.deepEqual(call, { method: 'cron.get', params: { id: 'fixture' }, timeoutMs: 12000 });
  const encodedCall = Buffer.from(JSON.stringify(call));
  const makeReader = source => {
    let offset = 0;
    return (_fd, target, targetOffset, length) => {
      const count = Math.min(length, source.length - offset);
      source.copy(target, targetOffset, offset, offset + count);
      offset += count;
      return count;
    };
  };
  assert.equal(readBoundedInput(makeReader(encodedCall), 0, encodedCall.length), encodedCall.toString());
  assert.throws(() => readBoundedInput(makeReader(encodedCall), 0, encodedCall.length - 1), /input limit/);
  for (const invalid of [
    [], ['skills', 'check'], ['gateway', 'call', 'bad method'],
    ['gateway', 'call', 'cron.get', '--params', '[1]'],
    ['gateway', 'call', 'cron.get', '--params', 'not-json'],
    ['gateway', 'call', 'cron.get', '--timeout', '30001'],
    ['gateway', 'call', 'cron.get', '--password', secret],
    ['gateway', 'call', 'cron.get', '--params', '{}', '--params', '{}'],
    ['gateway', 'call', 'cron.get', '--unknown'],
  ]) {
    assert.throws(() => parseGatewayCall(invalid));
  }

  function dependencies(overrides = {}) {
    let queries = 0;
    let ended = 0;
    let stopped = 0;
    const observed = {};
    return {
      observed,
      get queries() { return queries; },
      get ended() { return ended; },
      get stopped() { return stopped; },
      pool: {
        query: async sql => {
          queries++;
          assert.match(sql, /^\s*SELECT /);
          assert.doesNotMatch(sql, /INSERT|UPDATE|CREATE|DELETE/);
          return { rows };
        },
        end: async () => { ended++; },
      },
      runtimeSettings,
      gatewayRuntimeEnv,
      crypto: {
        isEncrypted: value => value.startsWith('enc:'),
        decrypt: value => {
          assert.equal(value, cipher);
          return secret;
        },
      },
      env: {
        OPENCLAW_GATEWAY_URL: 'ws://fixture-old',
        OPENCLAW_GATEWAY_PASSWORD: 'fixture-old-password',
      },
      connectGateway: async options => {
        observed.gatewayOptions = options;
        return {
          methods: ['cron.get'],
          request: async (method, params, timeoutMs) => {
            observed.request = { method, params, timeoutMs };
            return { status: 'ok', diagnostic: `credential=${secret}` };
          },
          stop: () => { stopped++; },
        };
      },
      ...overrides,
    };
  }

  const deps = dependencies();
  const response = await runGatewayCall(call, deps);
  assert.equal(deps.queries, 1);
  assert.equal(deps.ended, 1);
  assert.equal(deps.stopped, 1);
  assert.deepEqual(deps.observed.request, { method: 'cron.get', params: { id: 'fixture' }, timeoutMs: 12000 });
  assert.equal(deps.observed.gatewayOptions.env.OPENCLAW_GATEWAY_PASSWORD, secret);
  assert.deepEqual(deps.observed.gatewayOptions.scopes, ['operator.read']);
  assert.equal(deps.observed.gatewayOptions.dataDir, '/app/data');
  assert(!JSON.stringify(response).includes(secret), 'Gateway credential must be redacted from responses');
  assert.deepEqual(settings, { integrations: { openclawUrl: 'ws://fixture-gateway:18789' } });

  const successCliDeps = dependencies();
  const successOut = { value: '', write(value) { this.value += value; } };
  const successErr = { value: '', write(value) { this.value += value; } };
  assert.equal(await runCli(JSON.stringify(call), successCliDeps, { stdout: successOut, stderr: successErr }), 0);
  assert.deepEqual(JSON.parse(successOut.value), { status: 'ok', diagnostic: 'credential=[REDACTED]' });
  assert(!successOut.value.includes(secret));
  assert(!successErr.value.includes(secret));

  const failedCliDeps = dependencies({
    connectGateway: async () => ({
      methods: ['cron.get'],
      request: async () => { throw new Error(secret); },
      stop() {},
    }),
  });
  const failedOut = { value: '', write(value) { this.value += value; } };
  const failedErr = { value: '', write(value) { this.value += value; } };
  assert.equal(await runCli(JSON.stringify(call), failedCliDeps, { stdout: failedOut, stderr: failedErr }), 1);
  assert(!failedOut.value.includes(secret));
  assert(!failedErr.value.includes(secret));
  assert.equal(failedErr.value, 'Native Gateway runner failure [GATEWAY_REQUEST_FAILED]\n');

  const failedSettingsDeps = dependencies({
    pool: {
      query: async () => { throw new Error(secret); },
      end: async () => {},
    },
  });
  const failedSettingsErr = { value: '', write(value) { this.value += value; } };
  assert.equal(await runCli(JSON.stringify(call), failedSettingsDeps,
    { stdout: failedOut, stderr: failedSettingsErr }), 1);
  assert.equal(failedSettingsErr.value, 'Native Gateway runner failure [SETTINGS_RESOLUTION_FAILED]\n');
  assert(!failedSettingsErr.value.includes(secret));

  const failedConnectDeps = dependencies({ connectGateway: async () => { throw new Error(secret); } });
  const failedConnectErr = { value: '', write(value) { this.value += value; } };
  assert.equal(await runCli(JSON.stringify(call), failedConnectDeps,
    { stdout: failedOut, stderr: failedConnectErr }), 1);
  assert.equal(failedConnectErr.value, 'Native Gateway runner failure [GATEWAY_CONNECT_FAILED]\n');
  assert(!failedConnectErr.value.includes(secret));

  let writtenConnection;
  const cacheFs = {
    lstatSync: file => {
      assert.equal(file, '/app/.athena-native-cli-123e4567-e89b-12d3-a456-426614174000');
      return { isDirectory: () => true, isSymbolicLink: () => false, mode: 0o40700 };
    },
    openSync: (file, flags, mode) => {
      assert.equal(file, '/app/.athena-native-cli-123e4567-e89b-12d3-a456-426614174000/connection.json');
      assert.equal(flags, 'wx');
      assert.equal(mode, 0o600);
      return 42;
    },
    fchmodSync: (fd, mode) => { assert.equal(fd, 42); assert.equal(mode, 0o600); },
    writeFileSync: (fd, data) => {
      assert.equal(fd, 42);
      writtenConnection = JSON.parse(data);
    },
    fsyncSync: fd => assert.equal(fd, 42),
    closeSync: fd => assert.equal(fd, 42),
  };
  const cacheDeps = dependencies({ fs: cacheFs });
  const cacheOut = { value: '', write(value) { this.value += value; } };
  const cacheErr = { value: '', write(value) { this.value += value; } };
  const cacheRequest = {
    operation: 'cacheConnection',
    file: '/app/.athena-native-cli-123e4567-e89b-12d3-a456-426614174000/connection.json',
  };
  assert.equal(await runCli(JSON.stringify(cacheRequest), cacheDeps, { stdout: cacheOut, stderr: cacheErr }), 0);
  assert.deepEqual(writtenConnection, { url: 'ws://fixture-gateway:18789', password: secret });
  assert.deepEqual(JSON.parse(cacheOut.value), { cached: true });
  assert(!cacheOut.value.includes(secret));
  assert(!cacheErr.value.includes(secret));
  assert.equal(cacheDeps.ended, 1);
  const invalidCacheDeps = dependencies({ fs: cacheFs });
  const invalidCacheErr = { value: '', write(value) { this.value += value; } };
  assert.equal(await runCli(JSON.stringify({ ...cacheRequest, extra: true }), invalidCacheDeps,
    { stdout: cacheOut, stderr: invalidCacheErr }), 1);
  assert.equal(invalidCacheDeps.ended, 1);
  assert(!invalidCacheErr.value.includes(secret));

  for (const invalidRows of [[], [rows[0]], [rows[1]], [rows[0], ...rows]]) {
    const bad = dependencies({
      pool: { query: async () => ({ rows: invalidRows }), end: async () => {} },
    });
    const err = { value: '', write(value) { this.value += value; } };
    assert.equal(await runCli(JSON.stringify(call), bad, { stdout: failedOut, stderr: err }), 1);
    assert(!err.value.includes(secret));
  }

  const env = {
    ...process.env,
    SNFX_APP_CONTAINER: 'fixture-app',
    OPENCLAW_GATEWAY_URL: 'ws://fixture-old-gateway',
    OPENCLAW_GATEWAY_PASSWORD: secret,
  };
  const commandCalls = [];
  const io = {
    stdout: { value: '', write(value) { this.value += value; } },
    stderr: { value: '', write(value) { this.value += value; } },
  };
  const execute = (command, argv, options) => {
    assert.equal(command, 'docker');
    commandCalls.push({ argv, options });
    if (argv[0] === 'exec' && argv.includes('node')) {
      assert.deepEqual(JSON.parse(options.input), call);
      return { status: 0, stdout: '{"status":"ok"}\n', stderr: '' };
    }
    if (argv[0] === 'cp') {
      assert.equal(fs.readFileSync(argv[1], 'utf8'),
        fs.readFileSync(path.join(__dirname, '..', 'scripts', 'openclaw-native-cli-runner.cjs'), 'utf8'));
      assert.match(argv[2], /^fixture-app:\/app\/\.athena-native-cli-[a-f0-9-]{36}\/runner\.cjs$/);
      assert.equal(options.env.OPENCLAW_GATEWAY_URL, undefined);
      assert.equal(options.env.OPENCLAW_GATEWAY_PASSWORD, undefined);
      const localDirectory = path.dirname(argv[1]);
      if (process.platform === 'linux') {
        assert.equal(fs.statSync(localDirectory).mode & 0o777, 0o700);
        assert.equal(fs.statSync(argv[1]).mode & 0o777, 0o644);
      }
      const pathKey = Object.keys(process.env).find(key => key.toLowerCase() === 'path');
      if (pathKey) assert.equal(options.env[pathKey], process.env[pathKey]);
    }
    return { status: 0, stdout: '', stderr: '' };
  };
  assert.equal(main(args, execute, env, io), 0);
  assert.equal(commandCalls.length, 5);
  assert.equal(commandCalls[0].argv[0], 'exec');
  assert.equal(commandCalls[0].argv[2], 'mkdir');
  assert.equal(commandCalls[1].argv[0], 'cp');
  assert.deepEqual(commandCalls[2].argv.slice(0, 4), ['exec', '-i', 'fixture-app', 'node']);
  assert.equal(commandCalls[3].argv[2], 'rm');
  assert.equal(commandCalls[4].argv[2], 'rmdir');
  assert.equal(fs.existsSync(commandCalls[1].argv[1]), false);
  assert.equal(fs.existsSync(path.dirname(commandCalls[1].argv[1])), false);
  const allArguments = commandCalls.flatMap(entry => entry.argv).join(' ');
  const allInput = commandCalls.map(entry => entry.options.input || '').join('\n');
  assert(!allArguments.includes(secret));
  assert(!allInput.includes(secret));
  assert(!JSON.stringify(commandCalls.map(entry => entry.options.env)).includes(secret));
  assert(!io.stdout.value.includes(secret));
  assert(!io.stderr.value.includes(secret));
  assert.equal(io.stdout.value, '{"status":"ok"}\n');

  assert.throws(() => main(args, () => ({ status: 1, stderr: secret }), env, io),
    error => error.code === 'NATIVE_TEMP_CREATE_FAILED' && !error.message.includes(secret));
  const failedCopyCalls = [];
  assert.throws(() => main(args, (_command, argv) => {
    failedCopyCalls.push(argv);
    return argv[0] === 'cp' ? { status: 1, stderr: secret } : { status: 0, stdout: '', stderr: '' };
  }, env, io), error => error.code === 'NATIVE_RUNNER_COPY_FAILED' && !error.message.includes(secret));
  assert.equal(failedCopyCalls.length, 4);
  assert.equal(fs.existsSync(failedCopyCalls[1][1]), false);
  assert.equal(fs.existsSync(path.dirname(failedCopyCalls[1][1])), false);
  const failedRunnerOut = { value: '', write(value) { this.value += value; } };
  const failedRunnerErr = { value: '', write(value) { this.value += value; } };
  assert.throws(() => main(args, (_command, argv) => argv[0] === 'exec' && argv.includes('node')
    ? { status: 1, stderr: 'Native Gateway runner failure [GATEWAY_CONNECT_FAILED]\n' }
    : { status: 0, stdout: '', stderr: '' }, env, { stdout: failedRunnerOut, stderr: failedRunnerErr }),
  error => error.code === 'RUNNER_GATEWAY_CONNECT_FAILED' && !error.message.includes(secret));

  const cacheRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'openclaw-native-cli-'));
  try {
    const reviewHash = 'a'.repeat(64);
    const credentialFile = path.join(cacheRoot, 'native-gate-secret.json');
    const missingRunnerDirectory = path.join(cacheRoot, 'missing-runner');
    fs.mkdirSync(missingRunnerDirectory);
    assert.throws(() => findRunnerPath(missingRunnerDirectory), /runner is missing or ambiguous/);
    fs.writeFileSync(credentialFile, JSON.stringify({
      reviewHash, connection: { url: 'ws://fixture-gateway:18789', password: secret },
    }), { mode: 0o600 });
    const cachedCalls = [];
    const cachedOut = { value: '', write(value) { this.value += value; } };
    const cachedErr = { value: '', write(value) { this.value += value; } };
    const cachedArgs = ['gateway', 'call', 'sessions.list', '--params', '{"limit":1,"offset":0}', '--json', '--timeout', '12000'];
    assert.equal(mainCached(cachedArgs, (_command, argv, options) => {
      cachedCalls.push({ argv, options });
      return { status: 0, stdout: JSON.stringify({
        diagnostic: `credential=${secret} endpoint=ws://fixture-gateway:18789`,
      }), stderr: '' };
    }, { OPENCLAW_CONTAINER: '3'.repeat(64) }, credentialFile, reviewHash,
    { stdout: cachedOut, stderr: cachedErr }), 0);
    assert.deepEqual(JSON.parse(cachedOut.value), {
      diagnostic: 'credential=[REDACTED] endpoint=[REDACTED]',
    });
    assert(!cachedOut.value.includes(secret));
    assert(!cachedErr.value.includes(secret));
    assert.deepEqual(cachedCalls[0].argv.slice(0, 7), [
      'exec', '-i', '-e', 'OPENCLAW_GATEWAY_URL', '-e', 'OPENCLAW_GATEWAY_PASSWORD', '3'.repeat(64),
    ]);
    assert(cachedCalls[0].argv.includes('/app/openclaw.mjs'));
    assert(!cachedCalls[0].argv.includes('--url'));
    assert(!cachedCalls[0].argv.includes('--password'));
    assert(!cachedCalls[0].argv.join(' ').includes(secret));
    assert.equal(cachedCalls[0].options.env.OPENCLAW_GATEWAY_PASSWORD, secret);
    assert.equal(cachedCalls[0].options.env.OPENCLAW_GATEWAY_URL, 'ws://fixture-gateway:18789');
    const pathKey = Object.keys(process.env).find(key => key.toLowerCase() === 'path');
    if (pathKey) assert.equal(cachedCalls[0].options.env[pathKey], process.env[pathKey]);
    assert.throws(() => mainCached(['gateway', 'call', 'sessions.list', '--params', '{"limit":1}'],
      () => assert.fail('cached read-only runner must reject incomplete pagination'),
      { OPENCLAW_CONTAINER: '3'.repeat(64) }, credentialFile, reviewHash,
      { stdout: cachedOut, stderr: cachedErr }), /unsupported read parameters/);
    assert.throws(() => mainCached(['gateway', 'call', 'status', '--params', '{"includeSecrets":true}'],
      () => assert.fail('cached status runner must reject parameters'),
      { OPENCLAW_CONTAINER: '3'.repeat(64) }, credentialFile, reviewHash,
      { stdout: cachedOut, stderr: cachedErr }), /unsupported read parameters/);
    assert.throws(() => mainCached(['gateway', 'call', 'cron.get', '--params', '{}'],
      () => assert.fail('cached read-only runner must reject other methods'),
      { OPENCLAW_CONTAINER: '3'.repeat(64) }, credentialFile, reviewHash,
      { stdout: cachedOut, stderr: cachedErr }), /only sessions\.list and status/);

    const failedCachedOut = { value: '', write(value) { this.value += value; } };
    const failedCachedErr = { value: '', write(value) { this.value += value; } };
    assert.throws(() => mainCached(cachedArgs, () => ({
      status: 1, stdout: secret, stderr: secret,
    }), { OPENCLAW_CONTAINER: '3'.repeat(64) }, credentialFile, reviewHash,
    { stdout: failedCachedOut, stderr: failedCachedErr }), error => !error.message.includes(secret));
    assert.equal(failedCachedOut.value, '');
    assert.equal(failedCachedErr.value, '');
  } finally {
    fs.rmSync(cacheRoot, { recursive: true, force: true });
  }

  const refreshRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'openclaw-native-refresh-'));
  try {
    const recoveryRoot = path.join(refreshRoot, 'recovery');
    fs.mkdirSync(recoveryRoot);
    const credentialFile = path.join(refreshRoot, 'native-gate-secret.json');
    const reviewHash = 'b'.repeat(64);
    fs.writeFileSync(credentialFile, JSON.stringify({
      reviewHash: 'c'.repeat(64), connection: { url: 'ws://old-gateway:18789', password: 'old-password' },
    }), { mode: 0o600 });
    const appContainer = '4'.repeat(64);
    const refreshCalls = [];
    let remoteConnection;
    const refreshExecute = (command, argv, options) => {
      assert.equal(command, 'docker');
      refreshCalls.push({ argv, options });
      if (argv[0] === 'exec' && argv.includes('node') && argv.some(arg => arg.endsWith('/runner.cjs'))) {
        const request = JSON.parse(options.input);
        assert.deepEqual(Object.keys(request).sort(), ['file', 'operation']);
        assert.equal(request.operation, 'cacheConnection');
        remoteConnection = request.file;
        assert.match(remoteConnection, /^\/app\/\.athena-native-cli-[a-f0-9-]{36}\/connection\.json$/);
        assert(!options.input.includes(secret));
        return { status: 0, stdout: '{"cached":true}\n', stderr: '' };
      }
      if (argv[0] === 'cp' && argv[1] !== `${appContainer}:${remoteConnection}`) {
        assert.equal(fs.readFileSync(argv[1], 'utf8'),
          fs.readFileSync(path.join(__dirname, '..', 'scripts', 'openclaw-native-cli-runner.cjs'), 'utf8'));
        if (process.platform === 'linux') {
          assert.equal(fs.statSync(path.dirname(argv[1])).mode & 0o777, 0o700);
          assert.equal(fs.statSync(argv[1]).mode & 0o777, 0o644);
        }
        assert.equal(options.env.OPENCLAW_GATEWAY_PASSWORD, undefined);
      }
      if (argv[0] === 'cp' && argv[1] === `${appContainer}:${remoteConnection}`) {
        assert.equal(options.env.OPENCLAW_GATEWAY_PASSWORD, undefined);
        fs.writeFileSync(argv[2], JSON.stringify({
          url: 'ws://fixture-gateway:18789', password: secret,
        }), { mode: 0o600 });
      }
      return { status: 0, stdout: '', stderr: '' };
    };
    assert.equal(refreshCachedConnection(appContainer, credentialFile, reviewHash, refreshExecute), 0);
    assert.deepEqual(JSON.parse(fs.readFileSync(credentialFile, 'utf8')), {
      reviewHash, connection: { url: 'ws://fixture-gateway:18789', password: secret },
    });
    assert.equal(refreshCalls.length, 6);
    assert.deepEqual(refreshCalls.map(call => call.argv[0]), ['exec', 'cp', 'exec', 'cp', 'exec', 'exec']);
    assert.equal(fs.existsSync(refreshCalls[1].argv[1]), false);
    assert(!refreshCalls.flatMap(call => call.argv).join(' ').includes(secret));
    assert(!refreshCalls.map(call => call.options.input || '').join('\n').includes(secret));
    assert.deepEqual(fs.readdirSync(refreshRoot).sort(), ['native-gate-secret.json', 'recovery']);
    assert.throws(() => refreshCachedConnection('app-name', credentialFile, reviewHash,
      () => assert.fail('refresh must require the exact reviewed app ID')), /reviewed app/);
  } finally {
    fs.rmSync(refreshRoot, { recursive: true, force: true });
  }

  const failedCalls = [];
  const failedHostIo = {
    stdout: { value: '', write(value) { this.value += value; } },
    stderr: { value: '', write(value) { this.value += value; } },
  };
  assert.throws(() => main(args, (command, argv, options) => {
    failedCalls.push({ argv, options });
    if (argv[0] === 'exec' && argv.includes('node')) {
      return { status: 1, stdout: secret, stderr: secret };
    }
    return { status: 0, stdout: '', stderr: '' };
  }, env, failedHostIo), /Docker operation failed/);
  assert(!JSON.stringify(failedCalls).includes(secret));
  assert(!failedHostIo.stdout.value.includes(secret));
  assert(!failedHostIo.stderr.value.includes(secret));

  const cliSource = fs.readFileSync(path.join(__dirname, '..', 'scripts', 'openclaw-native-cli.cjs'), 'utf8');
  const runnerSource = fs.readFileSync(path.join(__dirname, '..', 'scripts', 'openclaw-native-cli-runner.cjs'), 'utf8');
  assert.doesNotMatch(cliSource, /node['"]?,\s*['"]-e['"]|--password|eval\s*\(|Function\s*\(/);
  assert.doesNotMatch(runnerSource, /child_process|node['"]?,\s*['"]-e['"]|--password|eval\s*\(|Function\s*\(/);

  console.log('Native CLI: fixed runner, private cache refresh, read-only calls and credential redaction passed');
}

test().catch(error => { console.error(error.message); process.exitCode = 1; });
