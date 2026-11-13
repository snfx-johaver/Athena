import { createHash } from 'node:crypto';

const empty = { type: 'object', additionalProperties: false, properties: {} };
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const targets = ['wellbeing-trends', 'quiet-weekly-review'];
const result = details => ({ content: [{ type: 'text', text: JSON.stringify(details) }], details });
function input(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).length) {
    throw new Error('PULSE source-backed refresh accepts no model-authored facts or target overrides');
  }
}

export function createPulseRefreshTool({ context, store, readFacts, publisher, now = Date.now }) {
  const prepared = new WeakMap(), finalized = new WeakMap();
  return {
    name: 'pulse_boards_refresh',
    description: 'Read one explicitly configured environment source and publish BOTH canonical private PULSE boards from code-generated source facts. No model-authored readings, clinical claims, history inference or external actions. Missing health/history/goals remain explicit. Requires current native final-effect authority; uncertain writes are never retried.',
    parameters: empty,
    prepareBeforeToolCallParams(value, { toolCallId, hookContext, signal } = {}) {
      input(value);
      if (!context?.sessionId || !UUID.test(context.sessionId) || !toolCallId
          || typeof context.agentId !== 'string' || !context.agentId
          || typeof context.sessionKey !== 'string' || !context.sessionKey
          || hookContext?.agentId !== context.agentId || hookContext.sessionId !== context.sessionId
          || hookContext.sessionKey !== context.sessionKey || !UUID.test(hookContext.runId || '')
          || context.runId !== undefined && context.runId !== hookContext.runId
          || typeof context.assertInvocationCurrent !== 'function'
          || typeof hookContext.getPermissionMode !== 'function') {
        throw new Error('PULSE publication requires a matching native run and physical session');
      }
      const acting = { ...context, runId: hookContext.runId };
      const assertCurrent = () => {
        signal?.throwIfAborted();
        acting.assertInvocationCurrent();
        const mode = hookContext.getPermissionMode();
        if (mode !== undefined && !['guarded', 'workspace', 'full'].includes(mode)) {
          throw new Error('PULSE publication requires native final-effect authority');
        }
      };
      assertCurrent();
      const params = Object.freeze({});
      prepared.set(params, { acting, toolCallId, signal, assertCurrent });
      return params;
    },
    finalizeBeforeToolCallParams(value, original) {
      input(value);
      const binding = prepared.get(original);
      prepared.delete(original);
      if (!binding) throw new Error('PULSE publication requires its unchanged native invocation binding');
      binding.assertCurrent();
      const params = Object.freeze({});
      finalized.set(params, binding);
      return params;
    },
    async execute(callId, params, signal) {
      input(params);
      const binding = finalized.get(params);
      finalized.delete(params);
      if (!binding || binding.toolCallId !== callId) throw new Error('PULSE publication requires its unchanged native invocation binding');
      const combined = signal && binding.signal ? AbortSignal.any([signal, binding.signal]) : signal || binding.signal;
      const current = () => { combined?.throwIfAborted(); binding.assertCurrent(); };
      current();
      const owner = JSON.stringify([binding.acting.agentId, binding.acting.sessionKey, binding.acting.sessionId]);
      for (const [key, state] of store) {
        if (state.status === 'persisted' && state.at + 86400000 <= now()) store.delete(key);
      }
      let state = store.get(owner);
      if (state?.status === 'uncertain') throw new Error('PULSE write outcome is uncertain; inspect exact boards and receipts before any further publication');
      if (state && ['collecting', 'publishing'].includes(state.status)) throw new Error('PULSE refresh is already in progress for this native session');
      if (state?.runId === binding.acting.runId && state.status === 'persisted') {
        return result({ ...state.result, replayed: false });
      }
      if (store.size >= 32 && !state) throw new Error('PULSE refresh capacity reached; no existing receipt was replaced');
      state = { runId: binding.acting.runId, at: now(), status: 'collecting', receipts: [] };
      store.set(owner, state);
      let facts;
      try {
        facts = await readFacts(current, combined);
        current();
        if (facts?.schema_version !== 1 || !['partial', 'blocked'].includes(facts.source_status)
            || typeof facts.scope !== 'string' || !facts.scope.trim() || facts.scope.length > 1000
            || !Number.isFinite(Date.parse(facts.checkedAt)) || Date.parse(facts.checkedAt) > now()
            || now() - Date.parse(facts.checkedAt) > 300000
            || !Array.isArray(facts.boards) || facts.boards.length !== 2
            || facts.boards.some((board, index) => board.persona !== 'pulse' || board.boardId !== targets[index])
            || hash(facts.boards) !== facts.facts_sha256) {
          throw new Error('PULSE source facts do not match both current canonical targets');
        }
      } catch (error) {
        store.delete(owner);
        throw error;
      }
      state.status = 'publishing';
      for (const payload of facts.boards) {
        try {
          current();
          if (hash(facts.boards) !== facts.facts_sha256) throw new Error('PULSE source facts changed during publication');
          const receipt = await publisher({ ...binding.acting, assertInvocationCurrent: current,
            pulseSourceFacts: { sha256: facts.facts_sha256, checked_at: facts.checkedAt, scope: facts.scope } }).execute(callId, payload);
          if (receipt.details?.status !== 'persisted'
              || receipt.details.slug !== `openclaw-pulse-presentation-${payload.boardId}`
              || receipt.details.agent_key !== 'pulse' || receipt.details.visibility !== 'private') {
            throw new Error('PULSE did not receive the exact canonical persistence receipt');
          }
          state.receipts.push(receipt.details);
          current();
        } catch (error) {
          state.status = 'uncertain';
          throw new Error(`PULSE publication interrupted; confirmed ${state.receipts.length}/2: ${state.receipts.map(receipt => receipt.slug).join(', ') || 'none'}. Unconfirmed: openclaw-pulse-presentation-${payload.boardId}. Write outcome may be uncertain; do not retry. ${error.message}`, { cause: error });
        }
      }
      state.status = 'persisted';
      state.result = { status: facts.source_status, publication: 'persisted', facts_sha256: facts.facts_sha256,
        source_scope: facts.scope, receipts: state.receipts,
        instruction: 'Both board receipts are confirmed. Report the explicit partial/blocked source coverage, not a completed health review. Do not invent extra readings or prior persona work.' };
      return result(state.result);
    },
  };
}
