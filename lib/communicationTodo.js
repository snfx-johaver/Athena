'use strict';

const { validateRequest, executeTodoOperation } = require('../integrations/openclaw/snfx-todo/client.cjs');
const { projectTodoReceipt } = require('./microsoftTodo');
const { communicationRequestGate } = require('./communicationRequestGate');
const ACCOUNT_ID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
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
function createCommunicationTodoService({ accounts, fetchImpl = fetch, now = Date.now }) {
  const queues = new Map();
  const gate = communicationRequestGate(accounts);
  async function execute(input, signal, assertCurrent = () => {}) {
    const { accountId, operation } = todoInput(input);
    const check = () => { signal?.throwIfAborted(); assertCurrent(); };
    const validateAccount = account => {
      if (account?.id !== accountId || account.provider !== 'microsoft' || account.accountType !== 'personal'
          || !account.capabilities?.includes('todo') || typeof account.accessToken !== 'string' || !account.accessToken) {
        fail('todo-provider-unavailable', 409);
      }
    };
    check();
    const previous = queues.get(accountId) || Promise.resolve();
    const work = previous.catch(() => {}).then(async () => {
      check();
      return accounts.withAccount(accountId, 'todo', async account => {
        validateAccount(account);
        check();
        const result = await executeTodoOperation(operation, { accessToken: account.accessToken, now,
          signal, assertCurrent: check, fetchImpl: async (url, init) => {
            // Revalidate the shared connection before every request, including write readback.
            let sent = false;
            try {
              return await gate.run(accountId, () => accounts.withAccount(accountId, 'todo', async current => {
                validateAccount(current);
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
        check();
        return { ...projectTodoReceipt(result, operation), accountId };
      });
    });
    queues.set(accountId, work);
    try { return await work; }
    finally { if (queues.get(accountId) === work) queues.delete(accountId); }
  }
  return { execute };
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
      const conflict = /\b(?:todo-conflict|todo-settings-conflict)\b/.test(code);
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
          : conflict ? 'This task changed. Refresh before editing again; your draft has been retained.'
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
