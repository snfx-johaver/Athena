'use strict';

const fs = require('node:fs');
const crypto = require('node:crypto');
const { atomicJson } = require('./kometaJobs');
const { canonicalModel, modelName, modelsPayload } = require('./ollamaExplorer');
const { boundedBody } = require('./architectureStatus');

class ManagerError extends Error {
  constructor(code, status = 409) {
    super(code);
    this.code = code;
    this.status = status;
  }
}

function destinationName(value) {
  modelName(value);
  // Management accepts only public Ollama names, never a user-selected registry/URL.
  if (!/^(?:[a-z0-9][a-z0-9_-]*\/)?[a-z0-9][a-z0-9._-]*(?::[a-zA-Z0-9][a-zA-Z0-9._-]*)?$/.test(value)
      || value.startsWith('localhost/')) {
    throw new ManagerError('use_public_model_name_and_tag', 400);
  }
  return value.includes(':') ? value : value + ':latest';
}

const ACTIVE = new Set(['checking', 'running', 'cancel_requested']);

function createOllamaModelManager({ explorer, stateFile, fetchImpl = globalThis.fetch,
  clock = Date.now, timeoutMs = 2 * 60 * 60 * 1000, idleMs = 120000,
  onEvent = () => {} }) {
  let current = null;
  let controller = null;
  let active = false;
  let closing = false;
  let execution = null;
  let initialized = false;
  let initialization = null;
  let saving = Promise.resolve();

  function publicState() {
    return current ? structuredClone(current) : null;
  }

  function save() {
    const value = publicState();
    saving = saving.then(() => atomicJson(stateFile, value));
    return saving;
  }

  async function initialize() {
    if (initialized) return;
    if (initialization) return initialization;
    initialization = (async () => {
      try {
        current = JSON.parse(await fs.promises.readFile(stateFile, 'utf8'));
        if (current && (!/^[a-f0-9-]{36}$/.test(current.id) || typeof current.status !== 'string')) {
          throw new ManagerError('model_operation_record_invalid', 503);
        }
        if (current && ACTIVE.has(current.status)) {
          current.status = 'interrupted';
          current.reason = 'app_restarted_outcome_unknown';
          current.finishedAt = clock();
          await save();
        }
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
      }
      initialized = true;
    })();
    try { await initialization; } finally { initialization = null; }
  }

  async function status() {
    await initialize();
    await saving;
    return publicState();
  }

  function assertTarget(snapshot, name, deleting = false) {
    const canonical = canonicalModel(name);
    if (snapshot.assignments.some(row => canonicalModel(row.model) === canonical)) {
      throw new ManagerError('target_is_assigned');
    }
    if (snapshot.residency.some(row => canonicalModel(row.name) === canonical)) {
      throw new ManagerError('target_is_resident');
    }
    const installed = snapshot.inventory.find(row => canonicalModel(row.name) === canonical);
    if (deleting && !installed) throw new ManagerError('model_not_installed', 404);
    if (!deleting && installed) {
      throw new ManagerError('target_already_exists_no_overwrite');
    }
    return installed;
  }

  function headers(target) {
    return { 'Content-Type': 'application/json',
      ...(target.apiKey ? { Authorization: 'Bearer ' + target.apiKey } : {}) };
  }

  async function verifyResult(target, job, before) {
    const response = await fetchImpl(target.baseUrl + '/api/tags', {
      redirect: 'error', signal: AbortSignal.any([controller.signal, AbortSignal.timeout(4000)]),
      headers: headers(target),
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new ManagerError('model_verification_failed', 502);
    }
    const after = modelsPayload(await boundedBody(response, true));
    const installed = after.find(row => canonicalModel(row.name) === canonicalModel(job.model));
    if (job.kind === 'delete') {
      if (installed) throw new ManagerError('deletion_not_observed_in_inventory', 502);
    } else if (!installed?.digest) throw new ManagerError('download_not_observed_in_inventory', 502);
    if (job.kind === 'copy') {
      const source = before.inventory.find(row => row.name === job.source);
      if (!source?.digest || installed.digest !== source.digest) {
        throw new ManagerError('alias_digest_verification_failed', 502);
      }
    }
    for (const old of before.inventory) {
      if (job.kind === 'delete' && canonicalModel(old.name) === canonicalModel(job.model)) continue;
      const retained = after.find(row => canonicalModel(row.name) === canonicalModel(old.name));
      if (!retained || !old.digest || retained.digest !== old.digest) {
        throw new ManagerError('catalogue_changed_during_operation', 502);
      }
    }
    return job.kind === 'delete'
      ? before.inventory.find(row => canonicalModel(row.name) === canonicalModel(job.model)).digest : installed.digest;
  }

  async function pull(target, job) {
    const response = await fetchImpl(target.baseUrl + '/api/pull', {
      method: 'POST', redirect: 'error', signal: controller.signal,
      headers: headers(target), body: JSON.stringify({ model: job.model, stream: true }),
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new ManagerError('ollama_http_' + response.status, 502);
    }
    if (!response.body?.getReader) throw new ManagerError('download_stream_unavailable', 502);
    const reader = response.body.getReader();
    const decoder = new TextDecoder('utf-8', { fatal: true });
    let buffer = '';
    let bytes = 0;
    let frames = 0;
    let success = false;
    let lastSaved = 0;
    function frame(line) {
      if (!line.trim()) return;
      if (++frames > 100000) throw new ManagerError('download_stream_limit', 502);
      const data = JSON.parse(line);
      if (data.error) throw new ManagerError('ollama_download_error', 502);
      if (typeof data.status !== 'string') throw new ManagerError('invalid_download_progress', 502);
      if (success) throw new ManagerError('unexpected_download_progress', 502);
      success = data.status === 'success';
      job.phase = data.status.slice(0, 120);
      for (const key of ['total', 'completed']) {
        if (data[key] !== undefined && (!Number.isSafeInteger(data[key]) || data[key] < 0)) {
          throw new ManagerError('invalid_download_progress', 502);
        }
      }
      if (data.completed !== undefined && data.total !== undefined && data.completed > data.total) {
        throw new ManagerError('invalid_download_progress', 502);
      }
      job.total = data.total ?? null;
      job.completed = data.completed ?? null;
      job.updatedAt = clock();
    }
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) {
          buffer += decoder.decode();
          if (buffer) frame(buffer);
          break;
        }
        bytes += value.byteLength;
        if (bytes > 16 * 1024 * 1024) throw new ManagerError('download_stream_limit', 502);
        buffer += decoder.decode(value, { stream: true });
        if (buffer.length > 65536 && !buffer.includes('\n')) throw new ManagerError('download_frame_limit', 502);
        let boundary;
        while ((boundary = buffer.indexOf('\n')) !== -1) {
          if (boundary > 65536) throw new ManagerError('download_frame_limit', 502);
          frame(buffer.slice(0, boundary));
          buffer = buffer.slice(boundary + 1);
        }
        if (buffer.length > 65536) throw new ManagerError('download_frame_limit', 502);
        if (clock() - lastSaved >= 1000) { await save(); lastSaved = clock(); }
      }
      if (!success) throw new ManagerError('download_ended_without_success', 502);
    } finally {
      await reader.cancel();
      reader.releaseLock();
    }
  }

  async function execute(snapshot, job) {
    let idleTimer;
    const deadline = setTimeout(() => controller.abort('deadline'), timeoutMs);
    const progressTimer = setInterval(() => {
      if (clock() - job.updatedAt >= idleMs) controller.abort('no_progress');
    }, Math.min(idleMs, 10000));
    try {
      job.status = 'running';
      job.startedAt = clock();
      job.updatedAt = clock();
      await save();
      if (job.kind === 'pull') await pull(snapshot.target, job);
      else {
        idleTimer = setTimeout(() => controller.abort('mutation_timeout'), idleMs);
        const deleting = job.kind === 'delete';
        const response = await fetchImpl(snapshot.target.baseUrl + (deleting ? '/api/delete' : '/api/copy'), {
          method: deleting ? 'DELETE' : 'POST', redirect: 'error', signal: controller.signal, headers: headers(snapshot.target),
          body: JSON.stringify(deleting ? { model: job.model } : { source: job.source, destination: job.model }),
        });
        if (!response.ok) {
          await response.body?.cancel();
          throw new ManagerError('ollama_http_' + response.status, 502);
        }
        // Some compatible servers return errors in a 200 response.
        const body = await boundedBody(response, false);
        if (body.trim() && JSON.parse(body).error) {
          throw new ManagerError(deleting ? 'ollama_delete_error' : 'ollama_copy_error', 502);
        }
      }
      job.updatedAt = clock();
      job.digest = await verifyResult(snapshot.target, job, snapshot);
      job.status = 'succeeded';
      job.phase = job.kind === 'delete' ? 'Deleted' : 'Installed';
    } catch (error) {
      job.status = controller.signal.aborted ? 'interrupted' : 'failed';
      job.reason = controller.signal.aborted ? 'request_stopped_outcome_unconfirmed'
        : error instanceof ManagerError ? error.code : 'model_operation_failed';
      onEvent({ operation: job.kind, status: job.status, reason: job.reason, id: job.id });
    } finally {
      clearTimeout(deadline);
      clearTimeout(idleTimer);
      clearInterval(progressTimer);
      job.finishedAt = clock();
      explorer.invalidate();
      try {
        await save();
      } catch (error) {
        job.status = 'failed';
        job.reason = 'operation_result_not_persisted';
        onEvent({ operation: job.kind, status: job.status, reason: job.reason, id: job.id,
          persistenceCode: error.code || 'write_failed' });
      } finally { active = false; controller = null; }
    }
  }

  async function start(input) {
    if (closing) throw new ManagerError('model_manager_shutting_down', 503);
    await initialize();
    if (active) throw new ManagerError('another_model_operation_is_running');
    if (input?.confirmed !== true) throw new ManagerError('explicit_confirmation_required', 400);
    if (!['pull', 'copy', 'delete'].includes(input.kind)) throw new ManagerError('operation_requires_coordinated_maintenance', 403);
    const model = input.kind === 'delete' ? modelName(input.model) : destinationName(input.model);
    const source = input.kind === 'copy' ? modelName(input.source) : null;
    active = true;
    try {
      const snapshot = await explorer.managementSnapshot();
      if (closing) throw new ManagerError('model_manager_shutting_down', 503);
      const installed = assertTarget(snapshot, model, input.kind === 'delete');
      if (snapshot.inventory.some(row => !row.digest)) throw new ManagerError('inventory_digests_unavailable', 503);
      if (source && !snapshot.inventory.some(row => row.name === source)) throw new ManagerError('source_not_installed', 404);
      current = { id: crypto.randomUUID(), kind: input.kind, model: input.kind === 'delete' ? installed.name : model,
        source, status: 'checking',
        phase: 'Preparing', createdAt: clock(), updatedAt: clock(), total: null, completed: null };
      controller = new AbortController();
      await save();
      onEvent({ operation: current.kind, status: 'accepted', id: current.id, model: current.model });
      execution = execute(snapshot, current);
      return publicState();
    } catch (error) {
      active = false;
      controller = null;
      if (error instanceof ManagerError) throw error;
      throw new ManagerError('model_admission_unavailable', 503);
    }
  }

  async function cancel(id) {
    await initialize();
    if (!active || !controller || current?.id !== id) throw new ManagerError('no_matching_active_operation');
    current.status = 'cancel_requested';
    await save();
    controller.abort('user_request');
    return publicState();
  }

  async function stop() {
    closing = true;
    controller?.abort('shutdown');
    await execution;
  }

  return { status, start, cancel, stop };
}

module.exports = { createOllamaModelManager, destinationName };
