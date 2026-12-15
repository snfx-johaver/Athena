'use strict';

const { PRIORITIES, BACKGROUND_TOKENS, CONTEXT_TOKENS } = require('./taskSupervisor');

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const AGENTS = new Set(['frost-voice', 'frost-mind', 'grid', 'hearth', 'atlas', 'nexus', 'forge', 'keeper']);
const SOURCE_KEYS = ['agentId', 'sessionId', 'sessionKey', 'runId', 'provider', 'model', 'trigger'];

function failure(status, code) {
  const error = new Error(code);
  error.status = status;
  error.code = code;
  return error;
}

function nativeSource(source) {
  if (!source || typeof source !== 'object' || Array.isArray(source)
      || Object.keys(source).some(key => ![...SOURCE_KEYS, 'callId'].includes(key))
      || !AGENTS.has(source.agentId)
      || ['sessionKey', 'runId', 'provider', 'model'].some(key => typeof source[key] !== 'string' || !source[key])
      || Object.values(source).some(value => typeof value !== 'string' || !value
        || value.length > 1024 || /[\u0000-\u001f\u007f]/.test(value))) {
    throw failure(400, 'invalid_native_model_source');
  }
  return Object.fromEntries(SOURCE_KEYS.filter(key => source[key] !== undefined).map(key => [key, source[key]]));
}

function createNativeModelAdmissions({ supervisor, repository, resolveNativeContext, abortNativeRun, logger = console }) {
  const leases = new Map();
  const acquiring = new Set();
  const aborts = new Map();

  function requestAbort(id, source) {
    if (!aborts.has(id)) {
      const receipt = { error: null };
      receipt.promise = Promise.resolve().then(() => abortNativeRun(source)).catch(error => {
        receipt.error = error.code || 'native_model_abort_failed';
        logger.error('[Task Supervisor] Native model abort unavailable:', receipt.error);
      });
      aborts.set(id, receipt);
    }
    return aborts.get(id);
  }

  async function handle(body, signal) {
    if (!repository) throw failure(503, 'native_model_authority_unavailable');
    if (!body || Object.keys(body).some(key =>
      !['operation', 'requestId', 'source', 'admissionId', 'request', 'unknown'].includes(key))
        || !['acquire', 'status', 'ready', 'release'].includes(body.operation)
        || !UUID.test(body.requestId || '')) throw failure(400, 'invalid_native_model_admission');
    const source = nativeSource(body.source);
    const identity = JSON.stringify(source);
    if (body.operation === 'acquire') {
      if (body.admissionId !== undefined || body.unknown !== undefined
          || !body.request || typeof body.request !== 'object' || Array.isArray(body.request)) {
        throw failure(400, 'invalid_native_model_acquire');
      }
      if (acquiring.has(body.requestId) || [...leases.values()].some(record => record.requestId === body.requestId)) {
        throw failure(409, 'native_model_admission_already_active');
      }
      acquiring.add(body.requestId);
      const controller = new AbortController();
      const abort = () => controller.abort(signal.reason);
      if (signal?.aborted) abort();
      else signal?.addEventListener('abort', abort, { once: true });
      const timer = setTimeout(() => controller.abort(failure(408, 'native_model_admission_timeout')), 8000);
      let lease;
      try {
        const context = supervisor.nativeContextFor(source.sessionKey, source.runId)
          || await resolveNativeContext?.(source);
        if (!context && source.agentId === 'frost-voice' && source.trigger !== 'cron') {
          throw failure(409, 'native_run_registration_required');
        }
        const priority = context ? Object.keys(PRIORITIES).find(key => PRIORITIES[key] === context.priority)
          : source.trigger === 'cron' ? 'board' : 'task';
        const outputFields = ['max_tokens', 'max_completion_tokens', 'max_output_tokens']
          .filter(key => Object.hasOwn(body.request, key));
        if (!outputFields.length) throw failure(409, 'native_model_output_cap_missing');
        if (outputFields.some(key => !Number.isInteger(body.request[key]) || body.request[key] < 1)) {
          throw failure(400, 'invalid_native_model_output_cap');
        }
        const maxTokens = Math.max(...outputFields.map(key => body.request[key]));
        if (maxTokens >= CONTEXT_TOKENS || priority !== 'live' && maxTokens > BACKGROUND_TOKENS) {
          throw failure(409, 'native_model_output_cap_exceeded');
        }
        // Stock OpenClaw owns provider formatting and reasoning. Validate, never rewrite its payload.
        lease = await supervisor.acquireModelCall({
          priority, request: { messages: [{ role: 'user', content: JSON.stringify(body.request) }], max_tokens: maxTokens },
          signal: controller.signal, waitMarker: false,
          requestKey: context?.request_key || `native:${source.sessionKey}:${source.runId}`,
          revision: context?.revision || source.runId,
          nativeSource: { requestId: body.requestId, source },
        });
        const record = { lease, requestId: body.requestId };
        leases.set(lease.id, record);
        const abortNative = () => requestAbort(lease.id, source);
        lease.signal.addEventListener('abort', abortNative, { once: true });
        if (lease.signal.aborted) abortNative();
        return { admissionId: lease.id, request: body.request, priority };
      } catch (error) {
        if (lease) await lease.end(true);
        throw error;
      } finally {
        clearTimeout(timer);
        signal?.removeEventListener('abort', abort);
        acquiring.delete(body.requestId);
      }
    }

    if (!UUID.test(body.admissionId || '') || body.request !== undefined
        || (body.operation !== 'release' && body.unknown !== undefined)
        || (body.operation === 'release' && typeof body.unknown !== 'boolean')) {
      throw failure(400, 'invalid_native_model_receipt');
    }
    const row = await repository.getAdmission(body.admissionId);
    if (!row?.native_source || row.native_source.requestId !== body.requestId
        || JSON.stringify(nativeSource(row.native_source.source)) !== identity) {
      throw failure(403, 'native_model_admission_binding_mismatch');
    }
    const record = leases.get(body.admissionId);
    if (body.operation === 'status') {
      const current = await repository.inspect(body.admissionId);
      const aborted = !!record?.lease.signal.aborted || aborts.has(body.admissionId) || current.state === 'cancel_requested';
      const receipt = aborted ? requestAbort(body.admissionId, source) : null;
      await receipt?.promise;
      return { admissionId: body.admissionId, aborted,
        finished: false, reason: record?.lease.signal.reason?.code || current.reason,
        ...(receipt?.error ? { abortError: receipt.error } : {}) };
    }
    if (body.operation === 'ready') {
      if (!record) throw failure(409, 'native_model_admission_owner_unavailable');
      await record.lease.ready();
      return { admissionId: body.admissionId, ready: true };
    }
    if (record) {
      await record.lease.end(body.unknown);
      leases.delete(body.admissionId);
    } else {
      // A verified native model_call_ended receipt can settle custody after an app restart.
      await repository.finish(body.admissionId, body.unknown);
    }
    if (!body.unknown) aborts.delete(body.admissionId);
    return { admissionId: body.admissionId, released: !body.unknown, unknown: body.unknown };
  }

  return { handle, async close() {
    await Promise.all([...leases.values()].map(record => record.lease.end(true)));
    leases.clear();
    aborts.clear();
  } };
}

module.exports = { createNativeModelAdmissions };
