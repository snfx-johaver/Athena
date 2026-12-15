'use strict';

const { randomUUID } = require('node:crypto');
const { setTimeout: delay } = require('node:timers/promises');
const PRIORITIES = Object.freeze({ live: 0, task: 1, board: 2, graph: 3 });
const CONTEXT_TOKENS = 32768;
const BACKGROUND_TOKENS = 1024;
const LIVE_WAIT_MS = 2000;
const personaResultSchema = Object.freeze({
  type: 'object',
  additionalProperties: false,
  required: ['status', 'answer', 'facts', 'proposed_action', 'needs_approval'],
  properties: {
    status: { type: 'string', minLength: 1 },
    answer: { type: 'string' },
    facts: { type: 'array', items: {
      type: 'object', additionalProperties: false, required: ['fact', 'source'],
      properties: { fact: { type: 'string' }, source: { type: 'string' } },
    } },
    proposed_action: { anyOf: [{ type: 'object' }, { type: 'string' }, { type: 'null' }] },
    needs_approval: { type: 'boolean' },
  },
});

function assertPriority(priority) {
  if (!Object.hasOwn(PRIORITIES, priority)) throw new TypeError('Unknown task priority');
}

function modelRequestFor(priority, request = {}) {
  assertPriority(priority);
  const embedding = request.input !== undefined && request.messages === undefined && request.prompt === undefined;
  const maximum = priority === 'live' ? CONTEXT_TOKENS - 1 : BACKGROUND_TOKENS;
  for (const key of ['max_tokens', 'max_completion_tokens']) {
    if (request[key] !== undefined && (!Number.isInteger(request[key]) || request[key] < 1)) {
      throw new RangeError(`${key} must be a positive integer`);
    }
  }
  const defaultTokens = priority === 'live' ? 4096 : BACKGROUND_TOKENS;
  const maxTokens = Math.min(request.max_tokens ?? request.max_completion_tokens ?? defaultTokens,
    request.max_completion_tokens ?? maximum, maximum);
  // UTF-8 bytes conservatively bound text tokens when no model tokenizer is available.
  const input = JSON.stringify({ messages: request.messages, prompt: request.prompt,
    input: request.input, tools: request.tools, response_format: request.response_format,
    extraSystemPrompt: request.extraSystemPrompt, conversationDialogue: request.conversationDialogue });
  const inputBudget = Buffer.byteLength(input, 'utf8') + 32 * (request.messages?.length || 1);
  if (inputBudget + (embedding ? 0 : maxTokens) > CONTEXT_TOKENS) {
    throw new RangeError('Model request exceeds the 32768-token context budget');
  }
  if (request.n !== undefined && request.n !== 1) throw new RangeError('Only one completion is allowed');
  if (embedding) return { ...request };
  const bounded = { ...request, max_tokens: maxTokens,
    reasoning_effort: priority === 'live' ? 'low' : 'xhigh' };
  if (request.max_completion_tokens !== undefined) bounded.max_completion_tokens = maxTokens;
  return bounded;
}

function validatePersonaResult(result) {
  const keys = personaResultSchema.required;
  if (!result || typeof result !== 'object' || Array.isArray(result)
      || Object.keys(result).length !== keys.length || keys.some(key => !Object.hasOwn(result, key))
      || typeof result.status !== 'string' || !result.status.trim()
      || typeof result.answer !== 'string' || typeof result.needs_approval !== 'boolean'
      || !Array.isArray(result.facts)
      || result.facts.some(item => !item || typeof item !== 'object' || Array.isArray(item)
        || Object.keys(item).length !== 2 || typeof item.fact !== 'string' || typeof item.source !== 'string')
      || !(result.proposed_action === null || typeof result.proposed_action === 'string'
        || typeof result.proposed_action === 'object' && !Array.isArray(result.proposed_action))) {
    throw new TypeError('Invalid persona result');
  }
  return result;
}

function priorityForTask(task) {
  const context = task?.repository_context || {};
  const native = context.nativeAgent;
  if (native && native.executionMode !== 'background') return 'live';
  if (context.taskSupervisor?.priority === 'graph') return 'graph';
  if (context.boardId || context.board_id || context.board || context.taskSupervisor?.priority === 'board') return 'board';
  return 'task';
}

function isLiveProgress(event) {
  return event?.type === 'runtime.answer_delta'
    || event?.type === 'runtime.progress' && (
      ['first_tool', 'first_text_delta'].includes(event.milestone)
      || event.stage === 'tool' && (!event.code || event.code === 'tool_started'));
}

function abortError(code) {
  const error = new Error(code);
  error.name = 'AbortError';
  error.code = code;
  return error;
}

// Every process must use the same PostgreSQL authority. Leases do not expire:
// unknown transport custody requires reconciliation before repository.finish().
function createTaskSupervisor(options = {}) {
  const live = new Set();
  const requests = new Set();
  const nativeContexts = new Map();
  const listeners = new Set();
  let repository = options.repository;
  let verifyNativeAdmission = options.verifyNativeAdmission;
  let queued = 0;
  let background = 0;

  function snapshot() {
    return { live: live.size, background, queued };
  }

  function changed() {
    for (const listener of listeners) listener(snapshot());
  }

  function register({ requestKey, revision, signal } = {}) {
    const controller = new AbortController();
    const entry = { controller, requestKey, revision };
    const abort = () => controller.abort(signal.reason);
    if (signal?.aborted) abort();
    else signal?.addEventListener('abort', abort, { once: true });
    if (requestKey && revision !== undefined) {
      for (const previous of requests) {
        if (previous.requestKey === requestKey && previous.revision !== revision) {
          previous.controller.abort(abortError('request_superseded'));
        }
      }
    }
    requests.add(entry);
    entry.release = () => {
      signal?.removeEventListener('abort', abort);
      requests.delete(entry);
    };
    return entry;
  }

  async function acquire(input) {
    if (!repository) throw new Error('Task Supervisor PostgreSQL admission is not configured');
    const authority = repository;
    const priority = input.priority || 'live';
    assertPriority(priority);
    const entry = register(input);
    const id = randomUUID();
    const monitorStop = new AbortController();
    let monitor;
    let started = false;
    let created = false;
    let custodyUnknown = false;
    let readyPromise;
    let ending;
    const end = (unknown = false) => {
      if (ending) return ending;
      ending = (async () => {
        monitorStop.abort();
        await monitor;
        try {
          if (created) await authority.finish(id, unknown || custodyUnknown);
        } finally {
          if (started && priority === 'live') live.delete(entry);
          else if (started) background -= 1;
          entry.release();
          changed();
        }
      })();
      return ending;
    };
    queued += 1;
    try {
      entry.controller.signal.throwIfAborted();
      await authority.create({ id, priority: PRIORITIES[priority],
        requestKey: input.requestKey, revision: input.revision,
        waitMarker: input.waitMarker, nativeSource: input.nativeSource });
      created = true;
      for (;;) {
        entry.controller.signal.throwIfAborted();
        const state = await authority.admit(id);
        if (state === 'running') break;
        if (state !== 'queued') throw abortError('request_superseded');
        await delay(options.pollMs || 50, undefined, { signal: entry.controller.signal });
      }
      started = true;
      if (priority === 'live') live.add(entry);
      else background += 1;
      monitor = (async () => {
        while (!monitorStop.signal.aborted) {
          try {
            await delay(options.pollMs || 50, undefined, { signal: monitorStop.signal });
            const state = await authority.inspect(id);
            if (state.state !== 'running') {
              entry.controller.abort(abortError(state.reason || 'admission_lost'));
              return;
            }
          } catch (error) {
            if (!monitorStop.signal.aborted) {
              custodyUnknown = true;
              entry.controller.abort(error);
            }
            return;
          }
        }
      })();
      return { id, signal: entry.controller.signal, end,
        ready() {
          if (priority !== 'live') return;
          readyPromise ||= authority.ready(id).catch(error => {
            entry.controller.abort(error);
            throw error;
          });
          return readyPromise;
        } };
    } catch (error) {
      await end();
      entry.controller.signal.throwIfAborted();
      throw error;
    } finally { queued -= 1; changed(); }
  }

  const beginLiveTurn = input => acquire({ ...input, priority: 'live' });

  async function registerNativeRun(input) {
    if (!repository) throw new Error('Task Supervisor PostgreSQL admission is not configured');
    if (typeof verifyNativeAdmission !== 'function') throw new Error('Native model admission readiness is not configured');
    const priority = input.priority || 'task';
    assertPriority(priority);
    if (!input.sessionKey || !input.runId) throw new TypeError('Native session and run identity are required');
    const key = JSON.stringify([input.sessionKey, input.runId]);
    if (nativeContexts.has(key)) throw new Error('Native run context already registered');
    const liveLease = priority === 'live' ? await beginLiveTurn(input) : null;
    const entry = liveLease ? null : register(input);
    const runSignal = liveLease?.signal || entry.controller.signal;
    let ending;
    const binding = { priority: PRIORITIES[priority], request_key: input.requestKey, revision: input.revision,
      session_key: input.sessionKey, run_id: input.runId };
    const end = () => {
      ending ||= (async () => {
        if (nativeContexts.get(key) === binding) nativeContexts.delete(key);
        try {
          if (liveLease) await liveLease.end();
        } finally { entry?.release(); }
      })();
      return ending;
    };
    try {
      await verifyNativeAdmission();
      runSignal.throwIfAborted();
      // Transport context only. OpenClaw retains the authoritative queue and task ledger.
      nativeContexts.set(key, binding);
      return { id: liveLease?.id || randomUUID(), signal: runSignal,
        ready: liveLease?.ready || (async () => {}), end };
    } catch (error) {
      await end();
      throw error;
    }
  }

  async function acquireModelCall(input = {}) {
    const priority = input.priority || 'task';
    const request = modelRequestFor(priority, input.request);
    const lease = await acquire({ ...input, priority });
    return { ...lease, request };
  }

  async function runModelCall(input, execute) {
    if (typeof execute !== 'function') throw new TypeError('Model callback is required');
    const lease = await acquireModelCall(input);
    let unknown = false;
    try {
      lease.signal.throwIfAborted();
      const result = await execute({ request: lease.request, signal: lease.signal,
        ready: lease.ready, admissionId: lease.id });
      unknown = result?.cancellationState === 'unconfirmed'
        || result?.nativeOutcome === 'unknown' || result?.nativeOutcome?.status === 'unknown';
      lease.signal.throwIfAborted();
      return result;
    } finally { await lease.end(unknown); }
  }

  return { runModelCall, acquireModelCall, registerNativeRun, beginLiveTurn, snapshot,
    nativeContextFor(sessionKey, runId) {
      return nativeContexts.get(JSON.stringify([sessionKey, runId])) || null;
    },
    sharedSnapshot() {
      if (!repository) throw new Error('Task Supervisor PostgreSQL admission is not configured');
      return repository.snapshot();
    },
    configure(configuration) {
      if (requests.size) throw new Error('Cannot replace active Task Supervisor authority');
      repository = configuration.repository;
      if (Object.hasOwn(configuration, 'verifyNativeAdmission')) {
        verifyNativeAdmission = configuration.verifyNativeAdmission;
      }
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    } };
}

const taskSupervisor = createTaskSupervisor();

module.exports = { createTaskSupervisor, taskSupervisor, modelRequestFor, priorityForTask,
  personaResultSchema, validatePersonaResult, isLiveProgress,
  PRIORITIES, CONTEXT_TOKENS, BACKGROUND_TOKENS, LIVE_WAIT_MS };
