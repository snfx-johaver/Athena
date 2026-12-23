'use strict';
const { validateRequest, validateConfig, projectTask, MAX_ITEMS, id, text } =
  require('../integrations/openclaw/snfx-todo/client.cjs');
const SETUP_ERRORS = {
  'microsoft-todo-tenant-required': 'Microsoft could not identify this app with the selected account type. Copy its Directory (tenant) ID from Entra > App registrations > your app > Overview into Tenant ID, or use an app registered for your intended account types.',
  'microsoft-todo-tenant-not-found': 'Microsoft could not find this directory. Copy Directory (tenant) ID from the app registration Overview, not a client secret or Secret ID.',
  'microsoft-todo-application-not-found': 'Microsoft could not find this app in the selected directory or account type. Check Application (client) ID and Directory (tenant) ID on the app registration Overview, and its supported account types.',
  'microsoft-todo-public-client-required': 'Enable Allow public client flows in the app registration Authentication settings. This device sign-in uses no client secret.',
  'microsoft-todo-permissions-required': 'Check the app registration Microsoft Graph delegated Tasks.ReadWrite permission. This connection also requests offline_access.',
  'microsoft-sign-in-denied': 'Microsoft sign-in was declined. Start Connect Microsoft account again if you want to grant access.',
  'microsoft-sign-in-expired': 'The Microsoft sign-in code expired. Start Connect Microsoft account again.',
};

function projectTodoReceipt(result, input) {
  const invalid = () => { throw new Error('invalid-native-todo-receipt'); };
  if (!result || result.source !== 'microsoft-todo' || result.operation !== input.operation
      || !Number.isFinite(Date.parse(result.checkedAt))
      || Buffer.byteLength(JSON.stringify(result)) > 2 * 1024 * 1024) invalid();
  const base = { source: result.source, operation: result.operation, checkedAt: result.checkedAt };
  if (['lists', 'snapshot'].includes(input.operation)) {
    if (!Array.isArray(result.lists) || result.lists.length > MAX_ITEMS) invalid();
    const lists = result.lists.map(list => {
      if (!id(list?.id) || !text(list.title, 500) || typeof list.shared !== 'boolean'
          || typeof list.owner !== 'boolean') invalid();
      return { id: list.id, title: list.title, shared: list.shared, owner: list.owner };
    });
    if (new Set(lists.map(list => list.id)).size !== lists.length) invalid();
    if (input.operation === 'lists') return { ...base, lists };
    if (typeof result.listId !== 'string' || input.listId && input.listId !== result.listId
        || result.listId && !lists.some(list => list.id === result.listId)
        || !Array.isArray(result.tasks) || result.tasks.length > MAX_ITEMS
        || !result.listId && (lists.length || result.tasks.length)) invalid();
    const tasks = result.tasks.map(task => {
      if (typeof task?.completed !== 'boolean' || typeof task.important !== 'boolean'
          || !Array.isArray(task.checklist)) invalid();
      const projected = projectTask({ id: task.id, title: task.title,
        status: task.completed ? 'completed' : 'notStarted', importance: task.important ? 'high' : 'normal',
        body: { content: task.description, contentType: task.descriptionFormat }, dueDateTime: task.due,
        lastModifiedDateTime: task.modifiedAt, checklistItems: task.checklist.map(step => ({
          id: step.id, displayName: step.title, isChecked: step.completed,
        })) });
      if (projected.revision !== task.revision) invalid();
      return projected;
    });
    if (new Set(tasks.map(task => task.id)).size !== tasks.length) invalid();
    return { ...base, lists, listId: result.listId, tasks };
  }
  if (result.accepted !== true || result.listId !== input.listId || !id(result.taskId)
      || input.taskId && result.taskId !== input.taskId
      || result.deleted !== ['delete', 'checklist-delete'].includes(input.operation)
      || input.operation.startsWith('checklist-') && (!id(result.checklistId)
        || input.checklistId && result.checklistId !== input.checklistId)) invalid();
  return { ...base, listId: result.listId, taskId: result.taskId, accepted: true, deleted: result.deleted,
    ...(input.operation.startsWith('checklist-') ? { checklistId: result.checklistId } : {}) };
}
function projectSettings(result, action) {
  if (!result || result.source !== 'microsoft-todo' || !text(result.revision, 100)
      || typeof result.configured !== 'boolean' || typeof result.connected !== 'boolean'
      || !result.configured && result.connected) throw new Error('invalid-native-todo-settings');
  const values = result.configured ? validateConfig(result.values) : { clientId: '', tenant: 'common', defaultListId: '' };
  const output = { source: result.source, revision: result.revision, configured: result.configured, connected: result.connected, values };
  if (action === 'connect') {
    const url = new URL(result.verificationUri);
    if (url.protocol !== 'https:' || !['microsoft.com', 'www.microsoft.com', 'login.microsoftonline.com'].includes(url.hostname)
        || url.username || url.password || url.port || url.hash
        || !/^[A-Z0-9-]{4,30}$/.test(result.userCode || '') || !Number.isFinite(result.expiresAt)
        || !Number.isInteger(result.interval) || result.interval < 1000 || result.interval > 60000) {
      throw new Error('invalid-native-todo-settings');
    }
    Object.assign(output, { verificationUri: url.href, userCode: result.userCode, expiresAt: result.expiresAt, interval: result.interval });
  }
  if (action === 'poll' && result.pending === true) {
    if (!Number.isInteger(result.interval) || result.interval < 1 || result.interval > 300000) {
      throw new Error('invalid-native-todo-settings');
    }
    Object.assign(output, { pending: true, interval: result.interval });
  }
  return output;
}
function createMicrosoftTodoRouter({ connect, onError, admin = false }) {
  const router = require('express').Router();
  router.post(admin ? '/:action' : '/', async (req, res) => {
    res.set({ 'Cache-Control': 'no-store, private', Vary: 'Cookie' });
    const action = admin ? req.params.action : 'execute';
    const input = req.body;
    try {
      if (admin) {
        if (!['get', 'update', 'connect', 'poll'].includes(action) || !input || typeof input !== 'object'
            || Array.isArray(input) || Object.keys(input).some(key => !(action === 'get' ? []
              : action === 'update' ? ['expectedRevision', 'values', 'disconnect'] : ['expectedRevision']).includes(key))
            || action !== 'get' && !text(input.expectedRevision, 100)
            || action === 'update' && input.disconnect !== undefined && typeof input.disconnect !== 'boolean') {
          throw new Error('invalid-todo-settings-request');
        }
        if (action === 'update') validateConfig(input.values);
      } else validateRequest(input);
    } catch (error) { return res.status(400).json({ message: 'Invalid Microsoft To Do request.' }); }
    let gateway;
    const controller = new AbortController();
    const close = () => { if (!res.writableEnded) controller.abort(); };
    res.on('close', close);
    try {
      gateway = await connect();
      controller.signal.throwIfAborted();
      const method = 'snfx.todo.' + action;
      if (!gateway.methods.includes(method)) return res.status(503).json({
        message: 'Install and enable the native snfx-todo plugin in OpenClaw to use Microsoft To Do.',
      });
      const result = await gateway.request(method, input, 45000);
      controller.signal.throwIfAborted();
      res.json(admin ? projectSettings(result, action) : projectTodoReceipt(result, input));
    } catch (error) {
      onError({ action, operation: admin ? undefined : input.operation });
      const code = String(error.message || '');
      const conflict = /\b(?:todo-conflict|todo-settings-conflict)\b/.test(code);
      const disconnected = /\b(?:microsoft-todo-not-connected|microsoft-todo-reconnect-required)\b/.test(code);
      const effectsUnconfigured = /\beffects-bridge-unconfigured\b/.test(code);
      const setupError = admin && Object.keys(SETUP_ERRORS).find(name => new RegExp('\\b' + name + '\\b').test(code));
      if (!controller.signal.aborted) res.status(conflict ? 409 : setupError ? 400 : disconnected || effectsUnconfigured ? 503 : 502).json({
        message: /todo-write-sent-refresh-required/.test(code) ? 'The change may have reached Microsoft, but its final outcome was not confirmed. Refresh before retrying; do not create it again.'
          : conflict ? 'This task or connection changed. Refresh before editing again; your draft has been retained.'
          : setupError ? SETUP_ERRORS[setupError]
          : effectsUnconfigured ? 'The To Do effects bridge is not configured. Configure its scoped credential in Admin > Communication before making changes.'
          : disconnected ? 'Connect To Do in Admin > Widgets before using this widget.'
            : 'Microsoft To Do request was not confirmed. Refresh before retrying; check OpenClaw and Microsoft authorization.',
      });
    } finally { gateway?.stop(); res.off('close', close); }
  });
  return router;
}
module.exports = { createMicrosoftTodoRouter, projectTodoReceipt, projectSettings };
