'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { parseJsonRpcBody, extractContentText, MAX_BODY_BYTES, PROTOCOL_VERSION } = require('./mcpClient');
const { resolveServiceConfig, normalizeBaseUrl } = require('./curatorServices');
const { readSabTelemetry } = require('./curatorMediaProviders');

const token = value => String(value ?? 'unknown').replace(/[^A-Za-z0-9_.:-]+/g, '_').slice(0, 120) || 'unknown';
const numeric = value => {
  const text = String(value ?? '').replace(/,/g, '');
  return /^\d+(?:\.\d+)?$/.test(text) && Number.isFinite(Number(text)) ? Number(text) : 'unknown';
};
const object = value => value && typeof value === 'object' && !Array.isArray(value);
const PROBE_REASONS = new Set(['invalid_config', 'dns_not_found', 'dns_temporary', 'connection_refused',
  'timeout', 'cancelled', 'transport_failed', 'bad_body', 'too_large', 'rpc_error', 'invalid_evidence',
  'invalid_catalogue', 'status_tool_unavailable', 'status_tool_schema', 'tool_error', 'status_marker_missing',
  'stale_evidence', 'group_identity', 'upstream_state']);

function probeFailure(reason) {
  return Object.assign(new Error('Service monitoring probe failed'), { probeReason: reason });
}

function probeReason(error) {
  if (PROBE_REASONS.has(error?.probeReason)) return error.probeReason;
  const code = error?.cause?.code || error?.code;
  if (code === 'ENOTFOUND') return 'dns_not_found';
  if (code === 'EAI_AGAIN') return 'dns_temporary';
  if (code === 'ECONNREFUSED') return 'connection_refused';
  if (error?.name === 'TimeoutError' || code === 'ETIMEDOUT' || code === 'UND_ERR_CONNECT_TIMEOUT') return 'timeout';
  if (error?.name === 'AbortError') return 'cancelled';
  return 'transport_failed';
}

async function probeStage(stage, operation) {
  try { return await operation(); }
  catch (error) {
    const reason = Number.isInteger(error?.probeHttpStatus) && error.probeHttpStatus >= 100
      && error.probeHttpStatus <= 599 ? `http_${error.probeHttpStatus}` : probeReason(error);
    throw Object.assign(new Error('Service monitoring probe failed'), { code: `${stage}_${reason}` });
  }
}

function requireHttpSuccess(response) {
  if (!response.ok) {
    throw Object.assign(new Error('Provider returned an unsuccessful HTTP status'), { probeHttpStatus: response.status });
  }
}

function line(emit, kind, fields) {
  emit(`${new Date().toISOString()} ${kind} ${Object.entries(fields)
    .map(([key, value]) => `${key}=${token(value)}`).join(' ')}`);
}

function createCollector({ enabled, readConfig, collect, emit, logError, errorKind, defaultInterval }) {
  let active = false, timer = null, pending = null, controller = null;
  const report = error => {
    const code = token(error.code || 'probe_failed');
    logError({ collector: errorKind, code });
    line(emit, errorKind, { state: 'unknown', detail: code });
  };
  async function poll() {
    if (pending) return pending;
    if (!enabled()) return;
    controller = new AbortController();
    const signal = controller.signal;
    pending = Promise.resolve().then(async () => {
      if (!enabled() || signal.aborted) return;
      await collect(readConfig(), signal, () => enabled() && !signal.aborted);
    });
    try { await pending; }
    finally { pending = null; controller = null; }
  }
  async function turn() {
    try { await poll(); }
    catch (error) { if (active && enabled()) report(error); }
    if (active) {
      let interval = defaultInterval;
      try {
        if (enabled()) {
          const value = readConfig().intervalMs ?? defaultInterval;
          if (!Number.isFinite(value) || value < 15000 || value > 604800000) {
            throw new Error('Invalid collector interval');
          }
          interval = value;
        }
      } catch (error) { if (active && enabled()) report(error); }
      timer = setTimeout(turn, interval);
      timer.unref?.();
    }
  }
  return {
    poll,
    start() {
      if (active) return;
      active = true;
      void turn();
    },
    async stop() {
      active = false;
      clearTimeout(timer);
      const stopped = controller;
      stopped?.abort();
      if (pending) {
        try { await pending; }
        catch (error) { if (stopped?.signal.aborted !== true) report(error); }
      }
    },
  };
}

function createSabCollector({ readConfig, enabled, stateFile, emit = console.log,
  logError = meta => console.error('SAB collector failed', meta), fetchImpl = globalThis.fetch }) {
  if (!path.isAbsolute(stateFile)) throw new Error('SAB collector requires an absolute private state path');
  return createCollector({
    enabled, readConfig, emit, logError, errorKind: 'SABERROR', defaultInterval: 60000,
    async collect(settings, signal, current) {
      let ids = [];
      try {
        const stat = await fs.stat(stateFile);
        if (stat.size > MAX_BODY_BYTES) throw new Error('SAB deduplication state exceeds limit');
        ids = JSON.parse(await fs.readFile(stateFile, 'utf8'));
        if (!Array.isArray(ids) || ids.length > 2000 || ids.some(id => typeof id !== 'string')) {
          throw new Error('Invalid SAB deduplication state');
        }
      } catch (error) { if (error.code !== 'ENOENT') throw error; }
      const seen = new Set(ids);
      const service = resolveServiceConfig('sabnzbd', settings.integrations, settings.env || {});
      const { queue, history } = await readSabTelemetry(service, {
        historyLimit: settings.historyLimit ?? 80, signal, fetchImpl,
      });
      if (!current()) return;
      const host = settings.host || 'configured';
      line(emit, 'SABSTAT', {
        status: queue.status, queue_slots: numeric(queue.noofslots),
        speed_kbps: numeric(queue.kbpersec), mb_left: numeric(queue.mbleft),
        mb_total: numeric(queue.mb), disk_free_gb: numeric(queue.diskspace1), host,
      });
      for (const slot of queue.slots) {
        if (!object(slot)) throw new Error('Invalid SAB queue slot');
        line(emit, 'SABQUEUE', {
          status: slot.status, category: slot.cat || slot.category || 'none',
          percentage: numeric(slot.percentage), mb_left: numeric(slot.mbleft),
          host, nzo_id: slot.nzo_id || slot.nzf_id,
        });
      }
      let changed = false;
      for (const slot of history.slots) {
        if (!object(slot) || typeof slot.status !== 'string') throw new Error('Invalid SAB history slot');
        const id = slot.nzo_id || (typeof slot.name === 'string' && (slot.completed || slot.time_added)
          ? `${slot.name}:${slot.completed || slot.time_added}` : '');
        if (!id) throw new Error('SAB history slot has no stable identity');
        if (seen.has(id)) continue;
        const stages = slot.stage_log ?? [];
        if (!Array.isArray(stages) || stages.some(stage => !object(stage)
            || stage.actions !== undefined && !Array.isArray(stage.actions))) {
          throw new Error('Invalid SAB repair evidence');
        }
        const repairs = stages.filter(stage => /repair/i.test(String(stage.name || '')))
          .reduce((count, stage) => count + (stage.actions?.length || 0), 0);
        line(emit, 'SABHISTORY', {
          status: slot.status, category: slot.category || 'none',
          bytes: numeric(slot.bytes ?? slot.downloaded), downloaded: numeric(slot.downloaded),
          download_time_s: numeric(slot.download_time), postproc_time_s: numeric(slot.postproc_time),
          repair_actions: repairs, par2: repairs > 0 ? 1 : 0,
          failed: /fail/i.test(slot.status) || Boolean(slot.fail_message) ? 1 : 0,
          completed_epoch: numeric(slot.completed), added_epoch: numeric(slot.time_added), host, nzo_id: id,
        });
        seen.add(id);
        changed = true;
      }
      if (changed && current()) {
        await fs.mkdir(path.dirname(stateFile), { recursive: true });
        const temporary = `${stateFile}.${randomUUID()}.tmp`;
        try {
          await fs.writeFile(temporary, JSON.stringify([...seen].slice(-2000)), { mode: 0o600, flag: 'wx' });
          await fs.rename(temporary, stateFile);
        } finally {
          await fs.unlink(temporary).catch(error => { if (error.code !== 'ENOENT') throw error; });
        }
      }
    },
  });
}

function abortable(promise, signal) {
  if (!signal) return promise;
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason);
    if (signal.aborted) abort();
    else signal.addEventListener('abort', abort, { once: true });
    Promise.resolve(promise).then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
  });
}

async function body(response, parser = JSON.parse, signal) {
  if (!response.ok) await abortable(response.body?.cancel(), signal);
  requireHttpSuccess(response);
  const reader = response.body?.getReader();
  if (!reader) throw probeFailure('bad_body');
  const chunks = [];
  let bytes = 0;
  try {
    while (true) {
      const next = await abortable(reader.read(), signal);
      if (next.done) break;
      bytes += next.value.byteLength;
      if (bytes > MAX_BODY_BYTES) throw probeFailure('too_large');
      chunks.push(Buffer.from(next.value));
    }
  } finally { await abortable(reader.cancel(), signal); }
  try { return parser(Buffer.concat(chunks).toString('utf8')); }
  catch { throw probeFailure('bad_body'); }
}

async function probeHubGroup(group, { signal, fetchImpl }) {
  return probeStage('hub_health', async () => {
    let endpoint;
    try { endpoint = new URL(group.url); } catch { throw probeFailure('invalid_config'); }
    if (!group.bearerToken || !['http:', 'https:'].includes(endpoint.protocol)
        || endpoint.username || endpoint.password || endpoint.pathname !== '/mcp'
        || endpoint.search || endpoint.hash) throw probeFailure('invalid_config');
    const requestSignal = signal ? AbortSignal.any([signal, AbortSignal.timeout(10000)]) : AbortSignal.timeout(10000);
    const response = await abortable(fetchImpl(new URL('/healthz', endpoint).href, {
      redirect: 'error', cache: 'no-store',
      headers: { Accept: 'application/json', Authorization: `Bearer ${group.bearerToken}`,
        'Cache-Control': 'no-cache, no-store' }, signal: requestSignal,
    }), requestSignal);
    const health = await body(response, JSON.parse, requestSignal);
    const observedAt = Date.now();
    const dateText = response.headers.get('date'), date = Date.parse(dateText);
    const age = response.headers.get('age');
    // HTTP Date dates this observation; lastConnectedAt dates establishment, not a poll.
    if (!Number.isFinite(date) || new Date(date).toUTCString() !== dateText
        || date > observedAt || observedAt - date > 30000
        || age !== null && age !== '0') throw probeFailure('stale_evidence');
    if (!object(health) || !['ok', 'degraded', 'down'].includes(health.status)
        || !Array.isArray(health.upstreams) || health.upstreams.length > 1000
        || health.upstreams.some(upstream => !object(upstream) || typeof upstream.name !== 'string')) {
      throw probeFailure('invalid_evidence');
    }
    const matches = health.upstreams.filter(upstream => upstream.name === group.id);
    if (matches.length !== 1) throw probeFailure('group_identity');
    const upstream = matches[0];
    if (!['ready', 'connecting', 'failed'].includes(upstream.state)) throw probeFailure('upstream_state');
    const ready = health.upstreams.filter(upstream => upstream.state === 'ready').length;
    if (health.status !== (ready === health.upstreams.length ? 'ok' : ready === 0 ? 'down' : 'degraded')) {
      throw probeFailure('invalid_evidence');
    }
    if (!Number.isSafeInteger(upstream.tools) || upstream.tools < 0 || upstream.tools > 1000) {
      throw probeFailure('invalid_evidence');
    }
    let connectedAt;
    if (upstream.lastConnectedAt !== undefined && upstream.lastConnectedAt !== null) {
      const value = upstream.lastConnectedAt;
      const timestamp = typeof value === 'string' ? Date.parse(value) : NaN;
      if (!Number.isFinite(timestamp) || new Date(timestamp).toISOString() !== value || timestamp > observedAt) {
        throw probeFailure('invalid_evidence');
      }
      connectedAt = value;
    } else if (upstream.state === 'ready') throw probeFailure('invalid_evidence');
    return { routes: upstream.state === 'ready' ? upstream.tools : 'unknown',
      state: upstream.state === 'ready' ? 'available' : upstream.state === 'failed' ? 'unavailable' : 'unknown',
      detail: `hub_${upstream.state}`, observed_at: new Date(observedAt).toISOString(),
      ...(connectedAt ? { connected_at: connectedAt } : {}) };
  });
}

async function probeMcpGroup(group, { signal, fetchImpl = globalThis.fetch } = {}) {
  if (!/^[a-z][a-z0-9_-]{0,63}$/.test(group.id || '') || !normalizeBaseUrl(group.url)) {
    throw Object.assign(probeFailure('invalid_config'), { code: 'configured_invalid_config' });
  }
  if (group.sourceKind !== undefined && !['hub', 'direct'].includes(group.sourceKind)) {
    throw Object.assign(probeFailure('invalid_config'), { code: 'configured_invalid_config' });
  }
  const hub = group.sourceKind === 'hub'
    ? await probeHubGroup(group, { signal, fetchImpl }) : null;
  if (hub && (group.id !== 'whatsapp' || hub.state !== 'available')) return hub;
  if (!hub && group.id === 'whatsapp' && group.multiplexed !== true) {
    throw new Error('WhatsApp monitoring requires its multiplexing proxy');
  }
  const headers = { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream',
    ...(group.bearerToken ? { Authorization: `Bearer ${group.bearerToken}` } : {}) };
  let sessionId = '', failure;
  async function post(method, params, notification = false) {
    return probeStage(method === 'notifications/initialized' ? 'initialized' : method.replace('/', '_'), async () => {
      const id = notification ? undefined : randomUUID();
      const requestSignal = signal ? AbortSignal.any([signal, AbortSignal.timeout(10000)]) : AbortSignal.timeout(10000);
      const response = await abortable(fetchImpl(group.url, {
        method: 'POST', redirect: 'error', headers: { ...headers,
          ...(sessionId ? { 'Mcp-Session-Id': sessionId } : {}) },
        body: JSON.stringify({ jsonrpc: '2.0', ...(!notification ? { id } : {}), method, params }),
        signal: requestSignal,
      }), requestSignal);
      if (method === 'initialize') sessionId = response.headers.get('mcp-session-id') || '';
      if (notification) {
        await abortable(response.body?.cancel(), requestSignal);
        requireHttpSuccess(response);
        return;
      }
      const result = await body(response, parseJsonRpcBody, requestSignal);
      if (result.jsonrpc !== '2.0' || result.id !== id) throw probeFailure('invalid_evidence');
      if (result.error) throw probeFailure('rpc_error');
      if (!object(result.result)) throw probeFailure('invalid_evidence');
      return result.result;
    });
  }
  try {
    await post('initialize', { protocolVersion: PROTOCOL_VERSION, capabilities: {},
      clientInfo: { name: 'athena-monitoring', version: '1' } });
    await post('notifications/initialized', {}, true);
    const result = await post('tools/list', {});
    if (!Array.isArray(result.tools) || result.tools.length > 1000
        || result.tools.some(tool => typeof tool?.name !== 'string' || !object(tool.inputSchema))) {
      throw Object.assign(probeFailure('invalid_catalogue'), { code: 'tools_list_invalid_catalogue' });
    }
    let connection;
    if (group.id === 'whatsapp') {
      const statusName = hub ? 'whatsapp__get_connection_status' : 'get_connection_status';
      const matches = result.tools.filter(tool => tool.name === statusName);
      if (matches.length !== 1) {
        throw Object.assign(probeFailure('status_tool_unavailable'), { code: 'connection_status_status_tool_unavailable' });
      }
      const tool = matches[0], schema = tool.inputSchema;
      if (schema.type !== 'object' || !object(schema.properties) || Object.keys(schema.properties).length
          || schema.required !== undefined && (!Array.isArray(schema.required) || schema.required.length)
          || tool.annotations?.readOnlyHint !== true
          || tool.annotations?.destructiveHint === true
          || ['allOf', 'anyOf', 'oneOf', 'not', '$ref', 'if', 'dependentRequired', 'dependencies']
            .some(key => Object.hasOwn(schema, key))) {
        throw Object.assign(probeFailure('status_tool_schema'), { code: 'connection_status_status_tool_schema' });
      }
      if (hub && (result.nextCursor !== undefined || Object.keys(schema).some(key =>
        !['type', 'properties', 'required', 'additionalProperties', 'title', 'description', '$schema'].includes(key)))) {
        throw Object.assign(probeFailure('status_tool_schema'), { code: 'connection_status_status_tool_schema' });
      }
      const status = await post('tools/call', { name: statusName, arguments: {} });
      if (status.isError) throw Object.assign(probeFailure('tool_error'), { code: 'connection_status_tool_error' });
      const text = extractContentText(status);
      const markers = [...text.matchAll(/(?:^|\n)[ \t]*(?:[\u2705\u274c][ \t]+)?Connected:[ \t]*(Yes|No)(?=[ \t]*(?:\r?\n|$))/gi)];
      if (markers.length !== 1) {
        throw Object.assign(probeFailure('status_marker_missing'), { code: 'connection_status_status_marker_missing' });
      }
      connection = { connected: markers[0][1].toLowerCase() === 'yes' ? 'yes' : 'no',
        detail: markers[0][1].toLowerCase() === 'yes' ? 'linked' : 'not_linked' };
    }
    if (hub && Date.now() - Date.parse(hub.observed_at) > 30000) {
      throw Object.assign(probeFailure('stale_evidence'), { code: 'hub_health_stale_evidence' });
    }
    return { ...(hub || { routes: result.tools.length }), connection };
  } catch (error) {
    failure = error;
    throw error;
  } finally {
    if (sessionId) {
      try {
        await probeStage('cleanup', async () => {
          const cleanupSignal = AbortSignal.timeout(3000);
          const response = await abortable(fetchImpl(group.url, { method: 'DELETE', redirect: 'error',
            headers: { ...headers, 'Mcp-Session-Id': sessionId }, signal: cleanupSignal }), cleanupSignal);
          await abortable(response.body?.cancel(), cleanupSignal);
          requireHttpSuccess(response);
        });
      } catch (error) {
        if (!failure) throw error;
        failure.cleanupCode = error.code;
      }
    }
  }
}

function createConnectionCollector({ readConfig, enabled, mediaEnabled = () => false,
  emit = console.log, logError = meta => console.error('Connection collector failed', meta),
  fetchImpl = globalThis.fetch }) {
  return createCollector({
    enabled, readConfig, emit, logError, errorKind: 'LINKERROR', defaultInterval: 300000,
    async collect(settings, signal, current) {
      if (!Array.isArray(settings.groups) || settings.groups.length > 16) {
        throw new Error('Invalid configured monitoring groups');
      }
      await Promise.all(settings.groups.filter(group => group.id !== 'media' || mediaEnabled()).map(async group => {
        try {
          const result = await probeMcpGroup(group, { signal, fetchImpl });
          if (!current() || group.id === 'media' && !mediaEnabled()) return;
          const { connection, ...evidence } = result;
          line(emit, 'MCPOSTAT', { group: group.id, ...evidence, state: result.state || 'available' });
          if (connection) line(emit, 'LINKSTAT', { service: group.id, ...connection });
          else if (group.sourceKind === 'hub' && ['whatsapp', 'signal'].includes(group.id)
              && (group.id !== 'signal' || !settings.signal?.url)) {
            line(emit, 'LINKSTAT', { service: group.id, connected: 'unknown',
              detail: result.state === 'available' ? 'account_not_observed' : result.detail });
          }
        } catch (error) {
          if (!current() || group.id === 'media' && !mediaEnabled()) return;
          const code = error.code || 'configured_invalid_config';
          logError({ collector: 'mcp', group: token(group.id), code,
            ...(error.cleanupCode ? { cleanupCode: error.cleanupCode } : {}) });
          line(emit, 'MCPOSTAT', { group: group.id, routes: 'unknown', state: 'unknown', detail: code });
          if (group.id === 'whatsapp' || group.id === 'signal' && group.sourceKind === 'hub' && !settings.signal?.url) {
            line(emit, 'LINKSTAT', { service: group.id, connected: 'unknown', detail: code });
          }
        }
      }));
      if (!settings.signal?.url || !current()) return;
      try {
        await probeStage('signal_accounts', async () => {
          const base = normalizeBaseUrl(settings.signal.url);
          if (!base) throw probeFailure('invalid_config');
          const requestSignal = AbortSignal.any([signal, AbortSignal.timeout(10000)]);
          const response = await abortable(fetchImpl(`${base}/v1/accounts`, { redirect: 'error',
            headers: settings.signal.bearerToken ? { Authorization: `Bearer ${settings.signal.bearerToken}` } : {},
            signal: requestSignal }), requestSignal);
          const accounts = await body(response, JSON.parse, requestSignal);
          if (!Array.isArray(accounts) || accounts.some(account =>
            !/^\+[1-9]\d{1,14}$/.test(typeof account === 'string' ? account : account?.number))) {
            throw probeFailure('invalid_evidence');
          }
          if (current()) line(emit, 'LINKSTAT', { service: 'signal',
            connected: accounts.length ? 'yes' : 'no', detail: accounts.length ? 'registered' : 'no_account' });
        });
      } catch (error) {
        if (!current()) return;
        logError({ collector: 'signal', code: error.code });
        line(emit, 'LINKSTAT', { service: 'signal', connected: 'unknown', detail: error.code });
      }
    },
  });
}

module.exports = { createSabCollector, createConnectionCollector, probeMcpGroup };
