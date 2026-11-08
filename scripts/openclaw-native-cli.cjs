'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { redactSecret } = require('./openclaw-native-cli-runner.cjs');
const { atomicJson } = require('../lib/updateSpool');

const MAX_TIMEOUT_MS = 30000;
const MAX_BUFFER_BYTES = 8 * 1024 * 1024;
const MAX_PARAM_BYTES = MAX_BUFFER_BYTES - 1024;
const MAX_CACHED_PARAM_BYTES = 64 * 1024;
const CONTAINER_NAME = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/;
const CONTAINER_ID = /^[a-f0-9]{64}$/;
const NATIVE_READ_METHODS = new Set(['sessions.list', 'status']);
const RUNNER_FAILURE_CODES = new Set([
  'RUNNER_INPUT_INVALID', 'RUNNER_DEPENDENCY_LOAD_FAILED', 'SETTINGS_RESOLUTION_FAILED',
  'GATEWAY_CONNECT_FAILED', 'GATEWAY_METHOD_UNAVAILABLE', 'GATEWAY_REQUEST_FAILED',
  'CACHE_SETTINGS_RESOLUTION_FAILED',
]);
const DIAGNOSTIC_CODES = new Set([
  ...[...RUNNER_FAILURE_CODES].map(code => `RUNNER_${code}`),
  'NATIVE_TEMP_CREATE_FAILED', 'NATIVE_RUNNER_COPY_FAILED', 'NATIVE_RUNNER_EXEC_FAILED',
  'NATIVE_TEMP_CLEANUP_FAILED', 'NATIVE_LOCAL_TEMP_CLEANUP_FAILED',
  'CACHE_TEMP_CREATE_FAILED', 'CACHE_RUNNER_COPY_FAILED',
  'CACHE_RUNNER_EXEC_FAILED', 'CACHE_CONNECTION_COPY_FAILED', 'CACHE_TEMP_CLEANUP_FAILED',
  'CACHE_LOCAL_CLEANUP_FAILED', 'CACHED_NATIVE_RPC_FAILED',
]);

function parseGatewayCall(args) {
  if (!Array.isArray(args) || args.some(value => typeof value !== 'string')
      || args[0] !== 'gateway' || args[1] !== 'call'
      || typeof args[2] !== 'string' || !/^[a-zA-Z][a-zA-Z0-9._-]{0,127}$/.test(args[2])) {
    throw new Error('Only explicit OpenClaw gateway call requests are supported');
  }
  const call = { method: args[2], params: {}, timeoutMs: 15000 };
  let hasParams = false;
  let hasTimeout = false;
  let hasJson = false;
  for (let index = 3; index < args.length; index++) {
    if (args[index] === '--json' && !hasJson) {
      hasJson = true;
      continue;
    }
    if (args[index] === '--params' && !hasParams && args[index + 1]) {
      if (Buffer.byteLength(args[index + 1], 'utf8') > MAX_PARAM_BYTES) {
        throw new Error('Gateway call parameters exceed the input limit');
      }
      let params;
      try {
        params = JSON.parse(args[++index]);
      } catch {
        throw new Error('Gateway call parameters must be valid JSON');
      }
      if (!params || typeof params !== 'object' || Array.isArray(params)) {
        throw new Error('Gateway call parameters must be a JSON object');
      }
      call.params = params;
      hasParams = true;
    } else if (args[index] === '--timeout' && !hasTimeout && /^\d+$/.test(args[index + 1] || '')) {
      call.timeoutMs = Number(args[++index]);
      if (call.timeoutMs < 1 || call.timeoutMs > MAX_TIMEOUT_MS) {
        throw new Error('Gateway call timeout is outside the supported bound');
      }
      hasTimeout = true;
    } else {
      throw new Error('Unsupported or duplicate gateway call option');
    }
  }
  return call;
}

function successful(result) {
  return Boolean(result && !result.error && result.status === 0);
}

function invoke(execute, args, options, failureCode) {
  let result;
  try {
    result = execute('docker', args, options);
  } catch {
    const error = new Error('Docker operation failed');
    error.code = failureCode;
    throw error;
  }
  if (!successful(result)) {
    let code = failureCode;
    const runnerFailure = typeof result?.stderr === 'string'
      && result.stderr.trim().match(/^Native Gateway runner failure \[([A-Z_]{1,48})\]$/);
    if (failureCode?.endsWith('_RUNNER_EXEC_FAILED') && runnerFailure
        && RUNNER_FAILURE_CODES.has(runnerFailure[1])) {
      code = `RUNNER_${runnerFailure[1]}`;
    }
    const error = new Error('Docker operation failed');
    error.code = code;
    throw error;
  }
  return result;
}

function diagnosticMessage(error) {
  const suffix = DIAGNOSTIC_CODES.has(error?.code) ? ` [${error.code}]` : '';
  return `${error?.message || 'Native Gateway operation failed'}${suffix}`;
}

function findRunnerPath(moduleDirectory = __dirname) {
  const candidates = [
    path.join(moduleDirectory, 'openclaw-native-cli-runner.cjs'),
    path.join(moduleDirectory, 'scripts', 'openclaw-native-cli-runner.cjs'),
  ];
  const matches = candidates.filter(candidate => {
    try {
      const stat = fs.lstatSync(candidate);
      return stat.isFile() && !stat.isSymbolicLink();
    }
    catch { return false; }
  });
  if (matches.length !== 1) throw new Error('The reviewed native Gateway runner is missing or ambiguous');
  const resolvedRunnerPath = fs.realpathSync(matches[0]);
  if (resolvedRunnerPath !== path.resolve(matches[0])) {
    throw new Error('The native Gateway runner path is not canonical');
  }
  return resolvedRunnerPath;
}

function stageRunnerFile(sourcePath, directory) {
  const stagedPath = path.join(directory, 'runner.cjs');
  fs.copyFileSync(sourcePath, stagedPath, fs.constants.COPYFILE_EXCL);
  fs.chmodSync(stagedPath, 0o644);
  return stagedPath;
}

function runnerDockerEnvironment(source = process.env) {
  const env = { ...source };
  delete env.OPENCLAW_GATEWAY_URL;
  delete env.OPENCLAW_GATEWAY_PASSWORD;
  return env;
}

function cleanupRunnerStage(directory, file) {
  let failed = false;
  if (file) {
    try { fs.unlinkSync(file); } catch (error) { if (error.code !== 'ENOENT') failed = true; }
  }
  if (directory) {
    try { fs.rmdirSync(directory); } catch (error) { if (error.code !== 'ENOENT') failed = true; }
  }
  return !failed;
}

function main(args, execute = spawnSync, env = process.env, io = process) {
  const call = parseGatewayCall(args);
  if (Buffer.byteLength(JSON.stringify(call), 'utf8') > MAX_BUFFER_BYTES) {
    throw new Error('Gateway request exceeds the input limit');
  }
  const appContainer = env.SNFX_APP_CONTAINER;
  if (typeof appContainer !== 'string' || !CONTAINER_NAME.test(appContainer)) {
    throw new Error('Set an explicit valid SNFX_APP_CONTAINER name');
  }

  const resolvedRunnerPath = findRunnerPath();

  const remoteDirectory = `/app/.athena-native-cli-${crypto.randomUUID()}`;
  const remoteRunner = `${remoteDirectory}/runner.cjs`;
  const dockerOptions = {
    encoding: 'utf8', timeout: 15000, maxBuffer: MAX_BUFFER_BYTES, env: runnerDockerEnvironment(env),
  };
  let directoryCreated = false;
  let localDirectory;
  let stagedRunner;
  let output;
  let failure;

  try {
    localDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'athena-native-cli-'));
    fs.chmodSync(localDirectory, 0o700);
    stagedRunner = stageRunnerFile(resolvedRunnerPath, localDirectory);
    invoke(execute, ['exec', appContainer, 'mkdir', '-m', '700', remoteDirectory],
      dockerOptions, 'NATIVE_TEMP_CREATE_FAILED');
    directoryCreated = true;
    invoke(execute, ['cp', stagedRunner, `${appContainer}:${remoteRunner}`],
      dockerOptions, 'NATIVE_RUNNER_COPY_FAILED');
    const result = invoke(execute, ['exec', '-i', appContainer, 'node', remoteRunner], {
      ...dockerOptions,
      input: JSON.stringify(call),
      timeout: call.timeoutMs + 15000,
    }, 'NATIVE_RUNNER_EXEC_FAILED');
    output = result.stdout || '';
  } catch (error) {
    failure = error;
  } finally {
    if (directoryCreated) {
      let cleanupFailed = false;
      for (const command of [
        ['exec', appContainer, 'rm', '-f', remoteRunner],
        ['exec', appContainer, 'rmdir', remoteDirectory],
      ]) {
        try {
          invoke(execute, command, dockerOptions, 'NATIVE_TEMP_CLEANUP_FAILED');
        } catch {
          cleanupFailed = true;
        }
      }
      if (cleanupFailed) {
        failure = new Error(`Temporary native runner cleanup failed in ${appContainer}:${remoteDirectory}`);
      }
    }
    if (!cleanupRunnerStage(localDirectory, stagedRunner)) {
      failure = new Error('Temporary local runner cleanup failed');
      failure.code = 'NATIVE_LOCAL_TEMP_CLEANUP_FAILED';
    }
  }

  if (failure) throw failure;
  io.stdout.write(output);
  return 0;
}

function readPrivateJson(file) {
  if (typeof file !== 'string' || !path.isAbsolute(file)) {
    throw new Error('Native recovery credential unavailable or permissions invalid');
  }
  let fd;
  let contents;
  try {
    fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
    const stat = fs.fstatSync(fd);
    if (stat.isSymbolicLink() || !stat.isFile()
        || fs.realpathSync(file) !== file || stat.size > 65536
        || (process.platform === 'linux' && (stat.mode & 0o777) !== 0o600)
        || (typeof process.getuid === 'function' && stat.uid !== process.getuid())) {
      throw new Error('Invalid recovery credential');
    }
    contents = fs.readFileSync(fd);
    if (contents.length > 65536) throw new Error('Invalid recovery credential');
  } catch {
    throw new Error('Native recovery credential unavailable or permissions invalid');
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
  try {
    return JSON.parse(contents.toString('utf8'));
  } catch {
    throw new Error('Native recovery credential unavailable or permissions invalid');
  }
}

function validateConnection(connection) {
  let parsedUrl;
  try {
    if (typeof connection?.url !== 'string' || /[\u0000-\u0020\u007f]/.test(connection.url)) {
      throw new Error('Invalid URL');
    }
    parsedUrl = new URL(connection?.url);
  } catch {
    throw new Error('Native recovery connection invalid');
  }
  const connectionKeys = Object.keys(connection || {}).sort();
  if (!['ws:', 'wss:'].includes(parsedUrl.protocol) || parsedUrl.username || parsedUrl.password
      || connectionKeys.join(',') !== 'password,url'
      || connection.url.length > 4096
      || typeof connection.password !== 'string' || !connection.password || connection.password.length > 4096
      || /[\u0000-\u001f\u007f]/.test(connection.password)) {
    throw new Error('Native recovery connection invalid');
  }
  return connection;
}

function readCachedConnection(file, expectedReviewHash) {
  if (typeof file !== 'string' || path.basename(file) !== 'native-gate-secret.json') {
    throw new Error('Native recovery credential unavailable or permissions invalid');
  }
  const saved = readPrivateJson(file);
  if (saved.reviewHash !== expectedReviewHash) {
    throw new Error('Native recovery credential unavailable or permissions invalid');
  }
  return validateConnection(saved.connection);
}

function validateCacheTarget(file) {
  const parent = path.dirname(file);
  let parentStat;
  try {
    parentStat = fs.lstatSync(parent);
    if (!parentStat.isDirectory() || parentStat.isSymbolicLink() || fs.realpathSync(parent) !== parent) {
      throw new Error('Invalid private recovery directory');
    }
  } catch {
    throw new Error('Native recovery credential location is invalid');
  }
  try {
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.isSymbolicLink() || fs.realpathSync(file) !== file
        || (process.platform === 'linux' && (stat.mode & 0o777) !== 0o600)
        || (typeof process.getuid === 'function' && stat.uid !== process.getuid())) {
      throw new Error('Invalid existing recovery cache');
    }
  } catch (error) {
    if (error.code !== 'ENOENT') throw new Error('Native recovery credential location is invalid');
  }
}

function refreshCachedConnection(appContainer, credentialFile, expectedReviewHash, execute = spawnSync) {
  if (typeof appContainer !== 'string' || !CONTAINER_ID.test(appContainer)
      || typeof credentialFile !== 'string' || !path.isAbsolute(credentialFile)
      || path.basename(credentialFile) !== 'native-gate-secret.json'
      || typeof expectedReviewHash !== 'string' || !/^[a-f0-9]{64}$/.test(expectedReviewHash)) {
    throw new Error('Explicit reviewed app and recovery-cache identity are required');
  }
  validateCacheTarget(credentialFile);
  const resolvedRunnerPath = findRunnerPath();
  const remoteDirectory = `/app/.athena-native-cli-${crypto.randomUUID()}`;
  const remoteRunner = `${remoteDirectory}/runner.cjs`;
  const remoteConnection = `${remoteDirectory}/connection.json`;
  const dockerOptions = {
    encoding: 'utf8', timeout: 15000, maxBuffer: MAX_BUFFER_BYTES, env: runnerDockerEnvironment(),
  };
  let directoryCreated = false;
  let stagingDirectory;
  let stagedRunner;
  let stagedConnection;
  let failure;

  try {
    stagingDirectory = fs.mkdtempSync(path.join(path.dirname(credentialFile), '.native-gate-secret-'));
    fs.chmodSync(stagingDirectory, 0o700);
    stagedRunner = stageRunnerFile(resolvedRunnerPath, stagingDirectory);
    stagedConnection = path.join(stagingDirectory, 'connection.json');
    invoke(execute, ['exec', appContainer, 'mkdir', '-m', '700', remoteDirectory],
      dockerOptions, 'CACHE_TEMP_CREATE_FAILED');
    directoryCreated = true;
    invoke(execute, ['cp', stagedRunner, `${appContainer}:${remoteRunner}`],
      dockerOptions, 'CACHE_RUNNER_COPY_FAILED');
    const result = invoke(execute, ['exec', '-i', appContainer, 'node', remoteRunner], {
      ...dockerOptions,
      input: JSON.stringify({ operation: 'cacheConnection', file: remoteConnection }),
    }, 'CACHE_RUNNER_EXEC_FAILED');
    let acknowledgement;
    try { acknowledgement = JSON.parse((result.stdout || '').trim()); } catch {
      throw new Error('Native recovery-cache acknowledgement is invalid');
    }
    if (acknowledgement?.cached !== true || Object.keys(acknowledgement).join(',') !== 'cached') {
      throw new Error('Native recovery-cache acknowledgement is invalid');
    }
    invoke(execute, ['cp', `${appContainer}:${remoteConnection}`, stagedConnection],
      dockerOptions, 'CACHE_CONNECTION_COPY_FAILED');
    const stagedStat = fs.lstatSync(stagedConnection);
    if (!stagedStat.isFile() || stagedStat.isSymbolicLink()) {
      throw new Error('Native recovery-cache transfer is invalid');
    }
    fs.chmodSync(stagedConnection, 0o600);
    const connection = validateConnection(readPrivateJson(stagedConnection));
    atomicJson(credentialFile, { reviewHash: expectedReviewHash, connection }, 0o600);
    readCachedConnection(credentialFile, expectedReviewHash);
  } catch (error) {
    failure = error;
  } finally {
    if (directoryCreated) {
      let cleanupFailed = false;
      for (const command of [
        ['exec', appContainer, 'rm', '-f', remoteRunner, remoteConnection],
        ['exec', appContainer, 'rmdir', remoteDirectory],
      ]) {
        try {
          invoke(execute, command, dockerOptions, 'CACHE_TEMP_CLEANUP_FAILED');
        } catch {
          cleanupFailed = true;
        }
      }
      if (cleanupFailed) failure = new Error(`Temporary native runner cleanup failed in ${appContainer}:${remoteDirectory}`);
    }
    if (stagingDirectory) {
      let cleanupFailed = false;
      try {
        if (stagedConnection && fs.existsSync(stagedConnection)) fs.unlinkSync(stagedConnection);
      } catch {
        cleanupFailed = true;
      }
      try {
        if (stagedRunner && fs.existsSync(stagedRunner)) fs.unlinkSync(stagedRunner);
      } catch {
        cleanupFailed = true;
      }
      try {
        fs.rmdirSync(stagingDirectory);
      } catch {
        cleanupFailed = true;
      }
      if (cleanupFailed) {
        failure = new Error('Temporary native recovery-cache cleanup failed');
        failure.code = 'CACHE_LOCAL_CLEANUP_FAILED';
      }
    }
  }
  if (failure) throw failure;
  return 0;
}

function mainCached(args, execute = spawnSync, env = process.env, credentialFile, expectedReviewHash, io = process) {
  const call = parseGatewayCall(args);
  if (!NATIVE_READ_METHODS.has(call.method)) {
    throw new Error('Cached native helper supports only sessions.list and status');
  }
  if ((call.method === 'status' && Object.keys(call.params).length !== 0)
      || (call.method === 'sessions.list'
        && (Object.keys(call.params).sort().join(',') !== 'limit,offset'
          || !Number.isInteger(call.params.limit) || call.params.limit < 1 || call.params.limit > 100
          || !Number.isInteger(call.params.offset) || call.params.offset < 0))) {
    throw new Error('Cached native helper received unsupported read parameters');
  }
  const nativeContainer = env.OPENCLAW_CONTAINER;
  if (typeof nativeContainer !== 'string' || !CONTAINER_ID.test(nativeContainer)
      || typeof expectedReviewHash !== 'string' || !/^[a-f0-9]{64}$/.test(expectedReviewHash)) {
    throw new Error('Explicit reviewed native container and owner hash are required');
  }
  if (Buffer.byteLength(JSON.stringify(call.params), 'utf8') > MAX_CACHED_PARAM_BYTES) {
    throw new Error('Cached native request parameters exceed the input limit');
  }
  const connection = readCachedConnection(credentialFile, expectedReviewHash);
  const result = invoke(execute, [
    'exec', '-i',
    '-e', 'OPENCLAW_GATEWAY_URL',
    '-e', 'OPENCLAW_GATEWAY_PASSWORD',
    nativeContainer, 'node', '/app/openclaw.mjs', 'gateway', 'call', call.method,
    '--params', JSON.stringify(call.params), '--json', '--timeout', String(call.timeoutMs),
  ], {
    encoding: 'utf8',
    timeout: call.timeoutMs + 15000,
    maxBuffer: MAX_BUFFER_BYTES,
    env: {
      ...process.env,
      OPENCLAW_GATEWAY_URL: connection.url,
      OPENCLAW_GATEWAY_PASSWORD: connection.password,
    },
  }, 'CACHED_NATIVE_RPC_FAILED');
  let response;
  try {
    response = JSON.parse((result.stdout || '').trim());
  } catch {
    throw new Error('Native Gateway response is invalid');
  }
  io.stdout.write(`${JSON.stringify(redactSecret(redactSecret(response, connection.password), connection.url))}\n`);
  return 0;
}

if (require.main === module || module.id === '[stdin]') {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (error) {
    console.error(diagnosticMessage(error));
    process.exitCode = 1;
  }
}

module.exports = {
  findRunnerPath, main, mainCached, parseGatewayCall, readCachedConnection, refreshCachedConnection,
};
