'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { unifiInventoryBatches, unifiTopologyBatches } = require('../lib/keeperInventorySources');
const { fingerprint } = require('../lib/keeperKnowledge');
const { write, verify } = require('./keeper-native-import');

const FORMAT = 'keeper-native-inventory-v1';
const TOPOLOGY_FORMAT = 'keeper-native-topology-v2';
const MAX_PENDING_BYTES = 2 * 1024 * 1024;
const MAX_AUDIT_ROWS = 30;
const NATIVE_TOOLS = new Set([
  'unifi_network__read',
  'keeper_capabilities',
  'keeper_inventory_reconcile',
  'keeper_entities_search',
  'keeper_observations_search',
  'keeper_state_list',
  'keeper_graph_traverse',
  'keeper_semantic_index',
]);
const FAILURE_CODES = Object.freeze({
  gateway_auth: 'GATEWAY_AUTH_SETUP_FAILED',
  state_directory: 'PRIVATE_STATE_DIRECTORY_INVALID',
  run_lock: 'REFRESH_LOCK_UNAVAILABLE',
  source_read: 'NATIVE_SOURCE_READ_FAILED',
  source_validation: 'SOURCE_RECEIPT_INVALID',
  keeper_write: 'KEEPER_WRITE_UNCONFIRMED',
  keeper_readback: 'KEEPER_READBACK_UNCONFIRMED',
  semantic_index: 'KEEPER_INDEX_UNCONFIRMED',
  audit_write: 'PRIVATE_AUDIT_WRITE_FAILED',
});

class KeeperRefreshFailure extends Error {
  constructor(stage, code, cause) {
    super('Keeper refresh failed', { cause });
    this.name = 'KeeperRefreshFailure';
    this.stage = stage;
    this.code = code;
  }
}

function failureCode(error, fallback) {
  return typeof error?.code === 'string' && /^[A-Z][A-Z0-9_]{0,63}$/.test(error.code)
    ? error.code
    : fallback;
}

function atFailureStage(stage, error, fallback = FAILURE_CODES[stage] || 'KEEPER_REFRESH_FAILED') {
  if (error instanceof KeeperRefreshFailure) return error;
  return new KeeperRefreshFailure(stage, failureCode(error, fallback), error);
}

function failureSummary(error) {
  const failure = error instanceof KeeperRefreshFailure
    ? error
    : atFailureStage('startup', error, 'KEEPER_REFRESH_FAILED');
  const result = { stage: failure.stage, code: failure.code };
  let cause = failure;
  for (let depth = 0; cause && depth < 8; depth++, cause = cause.cause) {
    if (NATIVE_TOOLS.has(cause.nativeTool)) {
      result.native_tool = cause.nativeTool;
      break;
    }
  }
  return result;
}

async function atFailureStageAsync(stage, fallback, action) {
  try {
    return await action();
  } catch (error) {
    throw atFailureStage(stage, error, fallback);
  }
}

function codedError(code, message, cause) {
  const error = new Error(message, cause ? { cause } : undefined);
  error.code = code;
  return error;
}

function gatewayPasswordFile(argv) {
  const indexes = [];
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--password-file') indexes.push(i);
    else if (argv[i].startsWith('--password-file=')) indexes.push(i);
  }
  if (indexes.length === 0) {
    throw codedError('GATEWAY_PASSWORD_FILE_MISSING', 'Gateway password-file source is missing');
  }
  if (indexes.length > 1) {
    throw codedError('GATEWAY_PASSWORD_FILE_AMBIGUOUS', 'Gateway password-file source is ambiguous');
  }
  const index = indexes[0];
  const value = argv[index] === '--password-file' ? argv[index + 1] : argv[index].slice('--password-file='.length);
  if (typeof value !== 'string' || !path.isAbsolute(value)) {
    throw codedError('GATEWAY_PASSWORD_FILE_INVALID', 'Gateway password-file path must be absolute');
  }
  return value;
}

function parentPid(procRoot, pid) {
  const status = fs.readFileSync(path.join(procRoot, String(pid), 'status'), 'utf8');
  const match = /^PPid:\s+(\d+)$/m.exec(status);
  if (!match) throw new Error('Unable to resolve Gateway process ancestry');
  return Number(match[1]);
}

function findGatewayPasswordFile({ procRoot = '/proc', startPid = process.ppid } = {}) {
  let pid = startPid;
  const seen = new Set();
  while (pid > 0 && !seen.has(pid)) {
    seen.add(pid);
    const argv = fs.readFileSync(path.join(procRoot, String(pid), 'cmdline'), 'utf8')
      .split('\0').filter(Boolean);
    try {
      return gatewayPasswordFile(argv);
    } catch (error) {
      if (error.code !== 'GATEWAY_PASSWORD_FILE_MISSING') throw error;
    }
    if (pid === 1) break;
    pid = parentPid(procRoot, pid);
  }
  throw codedError('GATEWAY_PASSWORD_FILE_NOT_FOUND', 'No Gateway password-file was found in the command process ancestry');
}

async function loadNativeGatewayApi({ distDirectory = '/app/dist' } = {}) {
  const files = fs.readdirSync(distDirectory);
  const authFiles = files.filter(file => /^gateway-secret-options-[^/]+\.mjs$/.test(file));
  const rpcFiles = files.filter(file => /^gateway-rpc\.runtime-[^/]+\.mjs$/.test(file));
  if (authFiles.length !== 1 || rpcFiles.length === 0) {
    throw new Error('Installed Gateway CLI runtime modules are missing or ambiguous');
  }
  const auth = await import(pathToFileURL(path.join(distDirectory, authFiles[0]).replace(/\\/g, '/')).href);
  if (typeof auth.t !== 'function') throw new Error('Installed Gateway password-file loader is unsupported');
  // Stock builds may ship both a named-export facade and a minified implementation.
  const rpcModules = await Promise.all(rpcFiles.map(file =>
    import(pathToFileURL(path.join(distDirectory, file).replace(/\\/g, '/')).href)));
  const candidates = rpcModules.filter(module => typeof module.callGatewayFromCliRuntime === 'function');
  if (candidates.length !== 1) {
    throw new Error('Installed Gateway CLI RPC runtime is unsupported or ambiguous');
  }
  return { readPasswordFile: auth.t, callGateway: candidates[0].callGatewayFromCliRuntime };
}

async function createNativeInvoker({
  procRoot = '/proc',
  startPid = process.ppid,
  distDirectory = '/app/dist',
  configPath = process.env.OPENCLAW_CONFIG_PATH
    || path.join(process.env.OPENCLAW_STATE_DIR || '/home/node/.openclaw', 'openclaw.json'),
} = {}) {
  const passwordFile = findGatewayPasswordFile({ procRoot, startPid });
  const { readPasswordFile, callGateway } = await loadNativeGatewayApi({ distDirectory });
  const { gatewayPassword } = readPasswordFile({ passwordFile });
  if (typeof gatewayPassword !== 'string' || !gatewayPassword) {
    throw codedError('GATEWAY_PASSWORD_FILE_EMPTY', 'Gateway password-file did not produce a password');
  }
  const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
  if (config.gateway?.mode === 'remote' || config.gateway?.auth?.mode !== 'password') {
    throw codedError('GATEWAY_AUTH_MODE_UNSUPPORTED', 'Keeper refresh requires the current local password-authenticated Gateway');
  }
  return async (name, args) => {
    if (!NATIVE_TOOLS.has(name)) {
      throw codedError('NATIVE_TOOL_NOT_ALLOWLISTED', 'Keeper refresh attempted an unapproved native tool');
    }
    return atFailureStageAsync('native_tool', 'NATIVE_TOOL_CALL_FAILED', async () => {
      try {
        const response = await callGateway('tools.invoke', {
          config,
          password: gatewayPassword,
          json: true,
          timeout: '25000',
        }, {
          name,
          args,
          agentId: 'main',
          conversationReadOrigin: 'direct-operator',
        });
        return unwrapNativeInvokeResponse(name, response);
      } catch (error) {
        if (error instanceof Error) error.nativeTool = name;
        throw error;
      }
    });
  };
}

function unwrapNativeInvokeResponse(name, response) {
  if (!response || typeof response !== 'object' || Array.isArray(response)
      || typeof response.ok !== 'boolean' || response.toolName !== name) {
    throw codedError('TOOLS_INVOKE_ENVELOPE_INVALID', 'Native tools.invoke returned an unexpected result envelope');
  }
  if (response.ok !== true) {
    throw codedError('NATIVE_TOOL_REJECTED', 'Native tools.invoke did not confirm tool success');
  }
  const output = response.output;
  if (!output || typeof output !== 'object' || Array.isArray(output) || output.isError === true) {
    throw codedError('NATIVE_TOOL_OUTPUT_INVALID', 'Native tools.invoke returned no successful tool output');
  }
  if (name === 'unifi_network__read') return response;
  if (output.structuredContent && typeof output.structuredContent === 'object'
      && !Array.isArray(output.structuredContent)) return output.structuredContent;
  const content = output.content;
  if (!Array.isArray(content) || content.length !== 1 || typeof content[0]?.text !== 'string') {
    throw codedError('NATIVE_TOOL_RESULT_UNSTRUCTURED', 'Native tool returned no structured result');
  }
  try {
    const parsed = JSON.parse(content[0].text);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new SyntaxError();
    return parsed;
  } catch {
    throw codedError('NATIVE_TOOL_RESULT_INVALID', 'Native tool returned invalid structured JSON');
  }
}

function ensurePrivateDirectory(directory) {
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  const stat = fs.lstatSync(directory);
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('Keeper receipt path must be a real directory');
  if ((stat.mode & 0o077) !== 0) fs.chmodSync(directory, 0o700);
}

function writeJsonAtomic(file, value, { exclusive = false } = {}) {
  const temporary = `${file}.${process.pid}.${crypto.randomUUID()}.tmp`;
  const serialized = JSON.stringify(value);
  if (Buffer.byteLength(serialized, 'utf8') > MAX_PENDING_BYTES) {
    throw new Error('Private pending payload exceeds its 2 MiB safety limit');
  }
  try {
    fs.writeFileSync(temporary, serialized, { flag: 'wx', mode: 0o600 });
    if (exclusive && fs.existsSync(file)) throw new Error('An incomplete private Keeper refresh already exists');
    fs.renameSync(temporary, file);
    fs.chmodSync(file, 0o600);
  } finally {
    try { fs.unlinkSync(temporary); } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }
}

function readPrivateJson(file) {
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > MAX_PENDING_BYTES) {
    throw new Error('Private pending receipt is invalid or oversized');
  }
  if ((stat.mode & 0o077) !== 0) fs.chmodSync(file, 0o600);
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function createPending(source, now, topology) {
  const prepared = topology ? unifiTopologyBatches(source, now) : unifiInventoryBatches(source, now);
  return {
    format: topology ? TOPOLOGY_FORMAT : FORMAT,
    source_receipt_sha256: fingerprint(source),
    prepared_at: new Date(now).toISOString(),
    ...prepared,
    source_receipt: source,
    receipts: [],
  };
}

function validatePending(pending, now) {
  if (![FORMAT, TOPOLOGY_FORMAT].includes(pending?.format) || !pending.source_receipt
      || fingerprint(pending.source_receipt) !== pending.source_receipt_sha256) {
    throw new Error('Private pending source receipt hash does not match');
  }
  const preparedAt = Date.parse(pending.prepared_at);
  if (!Number.isFinite(preparedAt) || now - preparedAt > 3600000 || preparedAt > now + 60000) {
    throw new Error('Pending source evidence is stale; preserve it for operator review');
  }
  const expected = pending.format === TOPOLOGY_FORMAT
    ? unifiTopologyBatches(pending.source_receipt, preparedAt)
    : unifiInventoryBatches(pending.source_receipt, preparedAt);
  if (fingerprint(pending.batches) !== fingerprint(expected.batches)
      || pending.record_count !== expected.record_count
      || pending.observed_at !== expected.observed_at) {
    throw new Error('Private pending payload no longer matches its source evidence');
  }
}

function acquireLock(directory, now) {
  const lock = path.join(directory, 'unifi-refresh.lock');
  let fd;
  try {
    fd = fs.openSync(lock, 'wx', 0o600);
  } catch (error) {
    if (error.code === 'EEXIST') {
      throw codedError('REFRESH_LOCK_HELD', 'Keeper UniFi refresh is already running or has a stale lock', error);
    }
    throw error;
  }
  try {
    fs.writeFileSync(fd, JSON.stringify({ pid: process.pid, started_at: new Date(now).toISOString() }));
    fs.fsyncSync(fd);
  } catch (error) {
    fs.closeSync(fd);
    try { fs.unlinkSync(lock); } catch {}
    throw error;
  }
  fs.closeSync(fd);
  return () => fs.unlinkSync(lock);
}

function saveAudit(directory, summary) {
  const file = path.join(directory, 'unifi-refresh-receipts.json');
  let rows = [];
  try {
    const existing = readPrivateJson(file);
    if (Array.isArray(existing.rows)) rows = existing.rows;
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  rows.push(summary);
  writeJsonAtomic(file, { rows: rows.slice(-MAX_AUDIT_ROWS) });
}

async function indexObservations(invoke, observationIds) {
  if (!observationIds.length) return { indexed: 0, engine: null };
  const capability = await invoke('keeper_capabilities', {});
  if (capability.capabilities?.semantic?.available !== true) {
    throw new Error('Configured Keeper semantic indexing is unavailable');
  }
  let indexed = 0;
  let engine;
  // The native request deadline covers the whole call, not each provider request.
  for (let offset = 0; offset < observationIds.length; offset++) {
    const batch = observationIds.slice(offset, offset + 1);
    const result = await invoke('keeper_semantic_index', { observation_ids: batch });
    if (result.engine !== 'pgvector' || !Array.isArray(result.indexed)
        || result.indexed.length !== batch.length
        || result.indexed.map(row => row.observation_id).sort().join('\0') !== [...batch].sort().join('\0')) {
      throw new Error('Keeper semantic indexing readback did not match requested observations');
    }
    engine = result.engine;
    indexed += result.indexed.length;
  }
  return { indexed, engine };
}

async function runUnifiRefresh({ invoke, stateDirectory, now = Date.now, topology = true } = {}) {
  if (typeof invoke !== 'function' || typeof stateDirectory !== 'string') {
    throw new TypeError('Keeper refresh requires a native invoker and private state directory');
  }
  await atFailureStageAsync('state_directory', FAILURE_CODES.state_directory,
    () => ensurePrivateDirectory(stateDirectory));
  const startedAt = now();
  const releaseLock = await atFailureStageAsync('run_lock', FAILURE_CODES.run_lock,
    () => acquireLock(stateDirectory, startedAt));
  const pendingFile = path.join(stateDirectory, 'unifi-refresh.pending.json');
  let stage = 'source_read';
  try {
    let pending;
    if (fs.existsSync(pendingFile)) {
      stage = 'source_validation';
      pending = readPrivateJson(pendingFile);
      validatePending(pending, now());
    } else {
      let source;
      if (topology) {
        source = {};
        for (const operation of ['devices', 'clients', 'networks']) {
          source[operation] = await invoke('unifi_network__read', { operation });
        }
      } else {
        source = await invoke('unifi_network__read', { operation: 'devices' });
      }
      stage = 'source_validation';
      pending = createPending(source, now(), topology);
      if (pending.batches.length) writeJsonAtomic(pendingFile, pending, { exclusive: true });
    }
    const payload = {
      format: pending.format,
      source_receipt_sha256: pending.source_receipt_sha256,
      prepared_at: pending.prepared_at,
      source: pending.source,
      tool_name: pending.tool_name,
      observed_at: pending.observed_at,
      record_count: pending.record_count,
      complete: pending.complete,
      missing_records_deleted: pending.missing_records_deleted,
      batches: pending.batches,
    };
    if (payload.batches.length) {
      stage = 'keeper_write';
      await write(invoke, payload, receipt => {
        pending.receipts.push(receipt);
        writeJsonAtomic(pendingFile, pending);
      });
    }
    stage = 'keeper_readback';
    const readback = payload.batches.length
      ? await verify(invoke, payload)
      : { verified_entities: 0, observation_ids: [], graph_engine: null, graph_paths: 0 };
    stage = 'semantic_index';
    const semantic = await indexObservations(invoke, readback.observation_ids);
    const completedAt = new Date(now()).toISOString();
    const summary = {
      completed_at: completedAt,
      observed_at: pending.observed_at || null,
      source_receipt_sha256: pending.source_receipt_sha256,
      source_records: pending.record_count,
      batches: payload.batches.length,
      confirmed_write_receipts: pending.receipts.length,
      verified_entities: readback.verified_entities,
      graph_engine: readback.graph_engine,
      graph_paths: readback.graph_paths,
      indexed_observations: semantic.indexed,
      semantic_engine: semantic.engine,
      writes_performed: payload.batches.length > 0,
    };
    stage = 'audit_write';
    saveAudit(stateDirectory, summary);
    if (payload.batches.length) fs.unlinkSync(pendingFile);
    return summary;
  } catch (error) {
    throw atFailureStage(stage, error);
  } finally {
    releaseLock();
  }
}

async function main() {
  const stateDirectory = process.env.KEEPER_INVENTORY_STATE_DIRECTORY
    || '/home/node/.openclaw/keeper-inventory/state';
  const invoke = await atFailureStageAsync('gateway_auth', FAILURE_CODES.gateway_auth,
    () => createNativeInvoker());
  const result = await runUnifiRefresh({ invoke, stateDirectory });
  console.log(JSON.stringify(result));
}

if (require.main === module) {
  main().catch(error => {
    console.error(JSON.stringify({ event: 'keeper_refresh_failed', ...failureSummary(error) }));
    process.exitCode = 1;
  });
}

module.exports = {
  acquireLock,
  failureSummary,
  createNativeInvoker,
  findGatewayPasswordFile,
  gatewayPasswordFile,
  indexObservations,
  runUnifiRefresh,
  unwrapNativeInvokeResponse,
  validatePending,
};
