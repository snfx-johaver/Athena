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

async function body(response, parser = JSON.parse) {
  if (!response.ok) throw new Error(`Provider returned HTTP ${response.status}`);
  const reader = response.body?.getReader();
  if (!reader) throw new Error('Provider returned no response body');
  const chunks = [];
  let bytes = 0;
  try {
    while (true) {
      const next = await reader.read();
      if (next.done) break;
      bytes += next.value.byteLength;
      if (bytes > MAX_BODY_BYTES) throw new Error('Collector response exceeds limit');
      chunks.push(Buffer.from(next.value));
    }
  } finally { await reader.cancel(); }
  return parser(Buffer.concat(chunks).toString('utf8'));
}

async function probeMcpGroup(group, { signal, fetchImpl = globalThis.fetch } = {}) {
  if (!/^[a-z][a-z0-9_-]{0,63}$/.test(group.id || '') || !normalizeBaseUrl(group.url)) {
    throw new Error('Invalid configured MCP group');
  }
  if (group.id === 'whatsapp' && group.multiplexed !== true) {
    throw new Error('WhatsApp monitoring requires its multiplexing proxy');
  }
  const headers = { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream',
    ...(group.bearerToken ? { Authorization: `Bearer ${group.bearerToken}` } : {}) };
  let sessionId = '';
  async function post(method, params, notification = false) {
    const id = notification ? undefined : randomUUID();
    const response = await fetchImpl(group.url, {
      method: 'POST', redirect: 'error', headers: { ...headers,
        ...(sessionId ? { 'Mcp-Session-Id': sessionId } : {}) },
      body: JSON.stringify({ jsonrpc: '2.0', ...(!notification ? { id } : {}), method, params }),
      signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(10000)]) : AbortSignal.timeout(10000),
    });
    if (method === 'initialize') sessionId = response.headers.get('mcp-session-id') || '';
    if (notification) {
      await response.body?.cancel();
      if (!response.ok) throw new Error('MCP initialization notification failed');
      return;
    }
    const result = await body(response, parseJsonRpcBody);
    if (result.jsonrpc !== '2.0' || result.id !== id || result.error || !object(result.result)) {
      throw new Error('MCP probe returned invalid evidence');
    }
    return result.result;
  }
  try {
    await post('initialize', { protocolVersion: PROTOCOL_VERSION, capabilities: {},
      clientInfo: { name: 'athena-monitoring', version: '1' } });
    await post('notifications/initialized', {}, true);
    const result = await post('tools/list', {});
    if (!Array.isArray(result.tools) || result.tools.length > 1000
        || result.tools.some(tool => typeof tool?.name !== 'string' || !object(tool.inputSchema))) {
      throw new Error('MCP tool catalogue returned invalid evidence');
    }
    let connection;
    if (group.id === 'whatsapp') {
      const status = await post('tools/call', { name: 'get_connection_status', arguments: {} });
      if (status.isError) throw new Error('WhatsApp connection probe failed');
      const text = extractContentText(status);
      const marker = /(?:^|\n)Connected:\s*(Yes|No)(?:\s|$)/i.exec(text);
      connection = marker ? { connected: marker[1].toLowerCase() === 'yes' ? 'yes' : 'no',
        detail: marker[1].toLowerCase() === 'yes' ? 'linked' : 'not_linked' }
        : { connected: 'unknown', detail: 'probe_failed_no_marker' };
    }
    return { routes: result.tools.length, connection };
  } finally {
    if (sessionId) {
      const response = await fetchImpl(group.url, { method: 'DELETE', redirect: 'error',
        headers: { ...headers, 'Mcp-Session-Id': sessionId }, signal: AbortSignal.timeout(3000) });
      await response.body?.cancel();
      if (!response.ok) throw new Error('MCP monitoring session cleanup failed');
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
          line(emit, 'MCPOSTAT', { group: group.id, routes: result.routes, state: 'available' });
          if (result.connection) line(emit, 'LINKSTAT', { service: group.id, ...result.connection });
        } catch (error) {
          if (!current() || group.id === 'media' && !mediaEnabled()) return;
          logError({ collector: 'mcp', group: token(group.id), code: 'probe_failed' });
          line(emit, 'MCPOSTAT', { group: group.id, routes: 'unknown', state: 'unknown', detail: 'probe_failed' });
          if (group.id === 'whatsapp') {
            line(emit, 'LINKSTAT', { service: 'whatsapp', connected: 'unknown', detail: 'probe_failed' });
          }
        }
      }));
      if (!settings.signal?.url || !current()) return;
      try {
        const base = normalizeBaseUrl(settings.signal.url);
        if (!base) throw new Error('Invalid configured Signal URL');
        const response = await fetchImpl(`${base}/v1/accounts`, { redirect: 'error',
          headers: settings.signal.bearerToken ? { Authorization: `Bearer ${settings.signal.bearerToken}` } : {},
          signal: AbortSignal.any([signal, AbortSignal.timeout(10000)]) });
        const accounts = await body(response);
        if (!Array.isArray(accounts) || accounts.some(account =>
          !/^\+[1-9]\d{1,14}$/.test(typeof account === 'string' ? account : account?.number))) {
          throw new Error('Signal returned invalid account evidence');
        }
        if (current()) line(emit, 'LINKSTAT', { service: 'signal',
          connected: accounts.length ? 'yes' : 'no', detail: accounts.length ? 'registered' : 'no_account' });
      } catch (error) {
        if (!current()) return;
        logError({ collector: 'signal', code: 'probe_failed' });
        line(emit, 'LINKSTAT', { service: 'signal', connected: 'unknown', detail: 'probe_failed' });
      }
    },
  });
}

module.exports = { createSabCollector, createConnectionCollector, probeMcpGroup };
