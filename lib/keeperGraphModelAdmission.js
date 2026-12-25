'use strict';

const { isDeepStrictEqual } = require('node:util');
const { KeeperError } = require('./keeperKnowledge');
const { MODEL, EMBEDDING_MODEL, EXTRACTION_SCHEMA } = require('./keeperGraphRebuild');
const { connectionBase, admitEndpoint, fetchLocalInference } = require('./llamaConnection');
const { readAvailability } = require('./llamaRuntime');
const { modelsPayload } = require('./llamaExplorer');
const { boundedBody } = require('./architectureStatus');

function createGraphModelAdmission({ modelProvider, modelBaseUrl, embeddingBaseUrl },
  { fetchImpl = globalThis.fetch, lookupImpl } = {}) {
  if (modelProvider !== 'llama') {
    throw new KeeperError('Graph inference requires the local llama provider; frontier fallback is forbidden', 503);
  }
  const targets = new Map([
    [MODEL, { base: connectionBase(modelBaseUrl), route: '/chat/completions' }],
    [EMBEDDING_MODEL, { base: connectionBase(embeddingBaseUrl), route: '/embeddings' }],
  ]);
  let active = false;
  return async function runModelCall({ priority, signal, request, url }, execute) {
    if (active) throw new KeeperError('Graph model call already running', 409);
    if (priority !== 'graph' || typeof execute !== 'function' || !signal
        || typeof signal.throwIfAborted !== 'function') {
      throw new KeeperError('Bounded graph model admission is required');
    }
    const admitted = structuredClone(request);
    const target = targets.get(admitted?.model);
    if (!target || String(url) !== target.base + target.route) {
      throw new KeeperError('Graph model or endpoint differs from the pinned local provider', 503);
    }
    const keys = admitted.model === MODEL
      ? ['model', 'stream', 'temperature', 'max_tokens', 'id_slot', 'reasoning_effort', 'metadata', 'response_format', 'messages']
      : ['model', 'input', 'encoding_format'];
    if (Object.keys(admitted).length !== keys.length || keys.some(key => !Object.hasOwn(admitted, key))
        || Buffer.byteLength(JSON.stringify(admitted)) > 30000) {
      throw new KeeperError('Graph request exceeds the bounded extraction contract');
    }
    if (admitted.model === MODEL) {
      if (admitted.stream !== false || admitted.temperature !== 0 || admitted.max_tokens !== 1024
          || admitted.id_slot !== 1
          || admitted.reasoning_effort !== 'xhigh' || !isDeepStrictEqual(admitted.metadata, { task_class: 'graph' })
          || !isDeepStrictEqual(admitted.response_format, { type: 'json_schema',
            json_schema: { name: 'graph_extraction', strict: true, schema: EXTRACTION_SCHEMA } })
          || !Array.isArray(admitted.messages) || admitted.messages.length !== 2
          || admitted.messages.some((message, index) => !message
            || Object.keys(message).length !== 2 || message.role !== ['system', 'user'][index]
            || typeof message.content !== 'string')) {
        throw new KeeperError('Graph extraction requires the fixed tool-free request contract');
      }
    } else if (admitted.encoding_format !== 'float' || typeof admitted.input !== 'string'
        || !admitted.input.trim() || admitted.input.length > 300) {
      throw new KeeperError('Graph embedding requires a bounded entity name');
    }
    active = true;
    try {
      const deadline = AbortSignal.any([signal, AbortSignal.timeout(admitted.model === MODEL ? 180000 : 15000)]);
      deadline.throwIfAborted();
      await admitEndpoint(target.base, { lookupImpl });
      const availability = await readAvailability(target.base, { fetchImpl, lookupImpl, signal: deadline });
      if (availability.health.state !== 'observed' || availability.slots.state !== 'observed') {
        throw new KeeperError('Local graph model availability is unknown', 503);
      }
      const slot = admitted.model === MODEL
        ? availability.slots.entries.find(row => row.id === admitted.id_slot) : undefined;
      if (admitted.model === MODEL && !slot) {
        throw new KeeperError('Required local graph model slot is unavailable', 503);
      }
      if (availability.slots.available < 1 || slot?.available === false) {
        const error = new KeeperError('Local graph model slots are busy', 409);
        error.code = 'GRAPH_REBUILD_PAUSED';
        error.reason = 'local_model_busy';
        throw error;
      }
      const response = await fetchLocalInference(target.base, '/models', { signal: deadline }, { fetchImpl, lookupImpl });
      if (!response.ok) {
        await response.body?.cancel();
        throw new KeeperError('Local graph model inventory is unavailable', 503);
      }
      if (!modelsPayload(await boundedBody(response, true)).some(row => row.name === admitted.model)) {
        throw new KeeperError('Required graph model is not served by the pinned local provider', 503);
      }
      deadline.throwIfAborted();
      return await execute({ signal: deadline, request: admitted });
    } finally { active = false; }
  };
}

module.exports = { createGraphModelAdmission };
