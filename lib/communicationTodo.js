'use strict';

const { validateRequest, executeTodoOperation, id } = require('../integrations/openclaw/snfx-todo/client.cjs');
const { projectTodoReceipt } = require('./microsoftTodo');
const { communicationRequestGate } = require('./communicationRequestGate');
const { beginFrostEffectAttempt } = require('./frostEffects');
const { fetchJson } = require('./providerOidc');
const ACCOUNT_ID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const ACTION_ID = ACCOUNT_ID;
function fail(code, status = 400) {
  const error = new Error(code);
  error.code = code;
  error.status = status;
  throw error;
}
function todoInput(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input) || !ACCOUNT_ID.test(input.accountId || '')) {
    fail('todo-account-required');
  }
  const { accountId, ...operation } = input;
  validateRequest(operation);
  return { accountId, operation };
}
function createCommunicationTodoService({ accounts, fetchImpl = fetch, now = Date.now, effects = null }) {
  const queues = new Map();
  const gate = communicationRequestGate(accounts);
  const validateAccount = (account, accountId) => {
    if (account?.id !== accountId || account.provider !== 'microsoft' || account.accountType !== 'personal'
        || !account.capabilities?.includes('todo') || typeof account.accessToken !== 'string' || !account.accessToken) {
      fail('todo-provider-unavailable', 409);
    }
  };
  async function execute(input, signal, assertCurrent = () => {}) {
    const { accountId, operation } = todoInput(input);
    const check = () => { signal?.throwIfAborted(); assertCurrent(); };
    check();
    const previous = queues.get(accountId) || Promise.resolve();
    const work = previous.catch(() => {}).then(async () => {
      check();
      return accounts.withAccount(accountId, 'todo', async account => {
        validateAccount(account, accountId);
        check();
        const mutating = !['lists', 'snapshot'].includes(operation.operation);
        if (mutating && effects && !ACTION_ID.test(operation.requestId || '')) fail('todo-action-required');
        let effectKey = null;
        const execute = () => executeTodoOperation(operation, { accessToken: account.accessToken, now,
          signal, assertCurrent: check, beforeWrite: async () => {
            if (!effects || effectKey) return;
            const args = { accountId, ...operation };
            delete args.requestId;
            effectKey = await beginFrostEffectAttempt(effects, {
              actionId: operation.requestId,
              taskId: `todo:${accountId}:${operation.listId}`,
              tool: 'todo.mutate',
              args,
              guardArgs: { accountId, listId: operation.listId, resourceId: operation.taskId || null },
            });
          }, fetchImpl: async (url, init) => {
            // Revalidate the shared connection before every request, including write readback.
            let sent = false;
            try {
              return await gate.run(accountId, () => accounts.withAccount(accountId, 'todo', async current => {
                validateAccount(current, accountId);
                check();
                sent = true;
                const response = await fetchImpl(url, { ...init,
                  headers: { ...init.headers, Authorization: 'Bearer ' + current.accessToken } });
                check();
                return response;
              }));
            } catch (error) {
              if (!sent) error.todoWriteNotSent = true;
              throw error;
            }
          } });
        let result;
        try {
          result = await execute();
        } catch (error) {
          if (effectKey) await effects.settle(effectKey, 'unknown', { lastError: 'To Do outcome was not confirmed' });
          throw error;
        }
        if (effectKey) await effects.settle(effectKey, 'succeeded', {
          externalRef: result.taskId || result.checklistId || null,
        });
        check();
        return { ...projectTodoReceipt(result, operation), accountId };
      });
    });
    queues.set(accountId, work);
    try { return await work; }
    finally { if (queues.get(accountId) === work) queues.delete(accountId); }
  }
  async function countIncomplete(accountId, signal) {
    const { lists } = await execute({ operation: 'lists', accountId }, signal);
    return accounts.withAccount(accountId, 'todo', async account => {
      validateAccount(account, accountId);
      let count = 0;
      for (const list of lists) {
        const initial = new URL('https://graph.microsoft.com/v1.0/me/todo/lists/'
          + encodeURIComponent(list.id) + '/tasks');
        initial.search = new URLSearchParams({ $select: 'id,status', $top: '100' });
        let next = initial.href;
        const pages = new Set(), tasks = new Set();
        while (next) {
          signal?.throwIfAborted();
          const url = new URL(next);
          if (url.origin !== initial.origin || url.username || url.password || url.hash
              || decodeURIComponent(url.pathname) !== decodeURIComponent(initial.pathname)
              || pages.has(url.href) || pages.size >= 100) fail('invalid-graph-pagination', 502);
          pages.add(url.href);
          const page = await fetchJson((target, init) => gate.run(accountId,
            () => accounts.withAccount(accountId, 'todo', current => {
              validateAccount(current, accountId);
              signal?.throwIfAborted();
              return fetchImpl(target, { ...init, headers: { Authorization: 'Bearer ' + current.accessToken } });
            })), url, { method: 'GET', signal: signal
              ? AbortSignal.any([signal, AbortSignal.timeout(30000)]) : AbortSignal.timeout(30000) });
          signal?.throwIfAborted();
          if (!Array.isArray(page.value) || page.value.length > 100) fail('invalid-graph-collection', 502);
          for (const task of page.value) {
            if (!id(task?.id) || tasks.has(task.id)
                || !['notStarted', 'inProgress', 'completed', 'waitingOnOthers', 'deferred'].includes(task.status)) {
              fail('invalid-graph-task', 502);
            }
            tasks.add(task.id);
            if (task.status !== 'completed') count++;
          }
          next = page['@odata.nextLink'];
          if (next !== undefined && typeof next !== 'string') fail('invalid-graph-pagination', 502);
        }
      }
      return { complete: true, checkedAt: new Date(now()).toISOString(), count, listCount: lists.length };
    });
  }
  return { execute, countIncomplete };
}
function createCommunicationTodoRouter({ service, onError = () => {} }) {
  const router = require('express').Router();
  router.post('/', async (req, res) => {
    res.set({ 'Cache-Control': 'no-store, private', Vary: 'Cookie' });
    try { todoInput(req.body); }
    catch { return res.status(400).json({ code: 'invalid-todo-request', message: 'Choose a connected task account and a valid To Do action.' }); }
    const controller = new AbortController();
    const closed = () => { if (!res.writableEnded) controller.abort(); };
    res.on('close', closed);
    try {
      res.json(await service.execute(req.body, controller.signal));
    } catch (error) {
      const code = String(error.code || error.message || '');
      const uncertain = /todo-write-sent-refresh-required/.test(code);
      const conflict = /\b(?:todo-conflict|todo-settings-conflict|frost-effect-(?:unresolved|unknown|already-attempted|in-progress|conflict))\b/.test(code);
      const throttled = /throttled/.test(code);
      const unavailable = !throttled && /account|provider|capability|connect|disabled|scope/i.test(code);
      const retryAfter = error.retryAfter || error.cause?.retryAfter;
      if (Number.isSafeInteger(retryAfter) && retryAfter > 0) res.set('Retry-After', String(retryAfter));
      onError({ operation: req.body.operation,
        code: uncertain ? 'todo-write-sent-refresh-required' : conflict ? 'todo-conflict'
          : throttled ? 'todo-throttled' : 'todo-request-unconfirmed' });
      if (!controller.signal.aborted) res.status(conflict ? 409 : throttled ? 429 : unavailable ? 409 : 502).json({
        code: uncertain ? 'todo-write-sent-refresh-required' : conflict ? 'todo-conflict'
          : throttled ? 'todo-throttled' : unavailable ? 'todo-account-unavailable' : 'todo-request-unconfirmed',
        ...(Number.isSafeInteger(retryAfter) && retryAfter > 0 ? { retryAfter } : {}),
        message: uncertain ? 'The change was sent to Microsoft, but readback was not confirmed. Refresh before retrying; do not create it again.'
          : conflict ? 'This action is blocked by a changed or unresolved record. Inspect the provider and effects ledger; do not retry.'
            : unavailable ? 'Reconnect a personal Microsoft account with To Do enabled in Communication settings.'
              : throttled ? error.code === 'microsoft-provider-throttled' ? error.message
                : 'Microsoft is limiting task requests. Wait, then refresh before retrying.'
                : 'The To Do action was not confirmed. Refresh before retrying; your draft has been retained.',
      });
    } finally { res.off('close', closed); }
  });
  return router;
}
module.exports = { createCommunicationTodoService, createCommunicationTodoRouter };
