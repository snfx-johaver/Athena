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

function createNativeModelAdmissions({ supervisor, repository, resolveNativeContext }) {
  const leases = new Map();
  const acquiring = new Set();

  async function handle(body, signal) {
    if (!repository) throw failure(503, 'native_model_authority_unavailable');
    if (!body || Object.keys(body).some(key =>
      !['operation', 'requestId', 'source', 'admissionId', 'request'].includes(key))
        || !['acquire', 'release'].includes(body.operation)
        || !UUID.test(body.requestId || '')) throw failure(400, 'invalid_native_model_admission');
    const source = nativeSource(body.source);
    const identity = JSON.stringify(source);
    if (body.operation === 'acquire') {
      if (body.admissionId !== undefined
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
      const timer = setTimeout(() => controller.abort(failure(408, 'native_model_admission_timeout')), 300000);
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
          signal: controller.signal,
          requestKey: context?.request_key || `native:${source.sessionKey}:${source.runId}`,
          revision: context?.revision || source.runId,
          nativeSource: { requestId: body.requestId, source },
        });
        const record = { lease, requestId: body.requestId };
        leases.set(lease.id, record);
        return { admissionId: lease.id, request: body.request, priority };
      } catch (error) {
        if (lease) await lease.end();
        throw error;
      } finally {
        clearTimeout(timer);
        signal?.removeEventListener('abort', abort);
        acquiring.delete(body.requestId);
      }
    }

    if (!UUID.test(body.admissionId || '') || body.request !== undefined) {
      throw failure(400, 'invalid_native_model_receipt');
    }
    const row = await repository.getAdmission(body.admissionId);
    if (!row?.native_source || row.native_source.requestId !== body.requestId
        || JSON.stringify(nativeSource(row.native_source.source)) !== identity) {
      throw failure(403, 'native_model_admission_binding_mismatch');
    }
    const record = leases.get(body.admissionId);
    if (record) {
      await record.lease.end();
      leases.delete(body.admissionId);
    } else {
      await repository.finish(body.admissionId);
    }
    return { admissionId: body.admissionId, released: true };
  }

  return { handle };
}

module.exports = { createNativeModelAdmissions };
