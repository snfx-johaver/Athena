'use strict';
const { createHash, randomUUID } = require('node:crypto');
const path = require('node:path');
const os = require('node:os');

const GRAPH = 'https://graph.microsoft.com/v1.0/me/todo/lists';
const SCOPE = 'https://graph.microsoft.com/Tasks.ReadWrite offline_access';
const OPERATIONS = ['lists', 'snapshot', 'create', 'update', 'delete', 'checklist-create', 'checklist-update', 'checklist-delete'];
const MAX_ITEMS = 1000;
const object = value => value && typeof value === 'object' && !Array.isArray(value);
const fail = (code, cause) => { const error = new Error(code, cause ? { cause } : undefined); error.code = code; throw error; };
const text = (value, max, empty = false) => typeof value === 'string' && value.length <= max
  && (empty || value.trim().length > 0) && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(value);
const id = value => text(value, 2048) && !/[\s/\\?#%]/.test(value) && !['.', '..'].includes(value);
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
function validDate(value) {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)
    && Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;
}
function validateRequest(input) {
  if (!object(input) || !OPERATIONS.includes(input.operation)) fail('invalid-todo-request');
  const mutation = !['lists', 'snapshot'].includes(input.operation);
  const keys = input.operation === 'lists' ? ['operation']
    : input.operation === 'snapshot' ? ['operation', 'listId']
      : input.operation === 'create' ? ['operation', 'listId', 'changes', 'requestId']
        : ['operation', 'listId', 'taskId', 'expectedRevision',
          ...(input.operation.startsWith('checklist-') && input.operation !== 'checklist-create' ? ['checklistId'] : []),
          ...(!['delete', 'checklist-delete'].includes(input.operation) ? ['changes'] : []), 'requestId'];
  if (Object.keys(input).some(key => !keys.includes(key))) fail('invalid-todo-request');
  if (mutation && input.requestId !== undefined
      && !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(input.requestId)) fail('invalid-todo-request-id');
  if (input.operation !== 'lists' && input.listId !== undefined && !id(input.listId)) fail('invalid-list-id');
  if (!['lists', 'snapshot'].includes(input.operation) && !id(input.listId)) fail('explicit-list-required');
  if (!['lists', 'snapshot', 'create'].includes(input.operation)
      && (!id(input.taskId) || !/^[a-f0-9]{64}$/.test(input.expectedRevision || ''))) fail('task-revision-required');
  if (keys.includes('checklistId') && !id(input.checklistId)) fail('invalid-checklist-id');
  if (keys.includes('changes')) {
    const changes = input.changes;
    const checklist = input.operation.startsWith('checklist-');
    const allowed = checklist ? ['title', 'completed'] : ['title', 'description', 'dueDate', 'dueInstant', 'completed', 'important'];
    if (!object(changes) || !Object.keys(changes).length
        || Object.keys(changes).some(key => !allowed.includes(key))) fail('invalid-todo-changes');
    if ((input.operation === 'create' || input.operation === 'checklist-create' || changes.title !== undefined)
        && !text(changes.title, 500)) fail('invalid-task-title');
    if (changes.description !== undefined && !text(changes.description, 32000, true)) fail('invalid-task-description');
    for (const key of ['completed', 'important']) {
      if (changes[key] !== undefined && typeof changes[key] !== 'boolean') fail('invalid-task-flag');
    }
    if (changes.dueDate !== undefined && changes.dueDate !== null && !validDate(changes.dueDate)) fail('invalid-due-date');
    if (changes.dueInstant !== undefined && changes.dueInstant !== null
        && (typeof changes.dueInstant !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,7})?Z$/.test(changes.dueInstant)
          || !Number.isFinite(Date.parse(changes.dueInstant)))) fail('invalid-due-instant');
    if (Object.hasOwn(changes, 'dueDate') && Object.hasOwn(changes, 'dueInstant')) fail('ambiguous-due-date');
  }
  return input;
}
function validateConfig(values) {
  if (!object(values) || Object.keys(values).some(key => !['clientId', 'tenant', 'defaultListId'].includes(key))
      || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(values.clientId || '')
      || !/^(?:common|consumers|organizations|[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})$/i.test(values.tenant || '')
      || values.defaultListId !== undefined && values.defaultListId !== '' && !id(values.defaultListId)) fail('invalid-todo-settings');
  return { clientId: values.clientId, tenant: values.tenant, defaultListId: values.defaultListId || '' };
}
function projectList(raw) {
  if (!object(raw) || !id(raw.id) || !text(raw.displayName, 500)
      || typeof raw.isOwner !== 'boolean') fail('invalid-graph-list');
  return { id: raw.id, title: raw.displayName, shared: raw.isShared === true, owner: raw.isOwner };
}
function projectChecklistItem(step) {
  if (!object(step) || !id(step.id) || !text(step.displayName, 500, true)
      || typeof step.isChecked !== 'boolean') fail('invalid-graph-checklist');
  return { id: step.id, title: step.displayName, completed: step.isChecked };
}
function projectTask(raw) {
  if (!object(raw) || !id(raw.id) || !text(raw.title, 500, true)
      || !['notStarted', 'inProgress', 'completed', 'waitingOnOthers', 'deferred'].includes(raw.status)
      || !['low', 'normal', 'high'].includes(raw.importance)
      || !Number.isFinite(Date.parse(raw.lastModifiedDateTime))
      || raw.body != null && (!object(raw.body) || !text(raw.body.content, 32000, true)
        || !['text', 'html'].includes(raw.body.contentType?.toLowerCase()))
      || !Array.isArray(raw.checklistItems) || raw.checklistItems.length > MAX_ITEMS
      || raw['checklistItems@odata.nextLink']) fail('invalid-graph-task');
  const checklist = raw.checklistItems.map(projectChecklistItem);
  if (new Set(checklist.map(step => step.id)).size !== checklist.length) fail('duplicate-checklist-id');
  const due = raw.dueDateTime;
  if (due != null && (!object(due) || !text(due.dateTime, 60) || !text(due.timeZone, 100)
      || !validDate(due.dateTime.slice(0, 10)))) fail('invalid-graph-due-date');
  const task = { id: raw.id, title: raw.title, completed: raw.status === 'completed',
    important: raw.importance === 'high', description: raw.body?.content || '',
    descriptionFormat: raw.body?.contentType?.toLowerCase() || 'text',
    due: due ? { dateTime: due.dateTime, timeZone: due.timeZone } : null,
    modifiedAt: raw.lastModifiedDateTime, checklist };
  return { ...task, revision: digest(task) };
}
const escapeHtml = value => value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;').replace(/'/g, '&#39;').replace(/\n/g, '<br>');
function graphChanges(changes, checklist = false) {
  const output = {};
  if (changes.title !== undefined) output[checklist ? 'displayName' : 'title'] = changes.title.trim();
  if (changes.completed !== undefined) output[checklist ? 'isChecked' : 'status'] = checklist
    ? changes.completed : changes.completed ? 'completed' : 'notStarted';
  if (changes.important !== undefined) output.importance = changes.important ? 'high' : 'normal';
  if (changes.description !== undefined) output.body = { contentType: 'html', content: escapeHtml(changes.description) };
  if (Object.hasOwn(changes, 'dueDate')) output.dueDateTime = changes.dueDate === null ? null
    : { dateTime: changes.dueDate + 'T00:00:00', timeZone: 'UTC' };
  if (Object.hasOwn(changes, 'dueInstant')) output.dueDateTime = changes.dueInstant === null ? null
    : { dateTime: changes.dueInstant.replace(/Z$/, ''), timeZone: 'UTC' };
  return output;
}
async function readJson(response) {
  if (Number(response.headers.get('content-length')) > 2 * 1024 * 1024) fail('provider-response-too-large');
  const reader = response.body?.getReader();
  if (!reader) fail('invalid-provider-response');
  const chunks = [];
  let bytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > 2 * 1024 * 1024) fail('provider-response-too-large');
      chunks.push(Buffer.from(value));
    }
    try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); }
    catch { fail('invalid-provider-json'); }
  } finally { await reader.cancel(); }
}
function signInFailure(data) {
  const codes = Array.isArray(data?.error_codes) ? data.error_codes : [];
  if (codes.includes(50059) || codes.includes(50194)) return 'microsoft-todo-tenant-required';
  if (codes.includes(90002)) return 'microsoft-todo-tenant-not-found';
  if (codes.includes(700016)) return 'microsoft-todo-application-not-found';
  if (codes.includes(7000218)) return 'microsoft-todo-public-client-required';
  if (data?.error === 'invalid_scope') return 'microsoft-todo-permissions-required';
  if (data?.error === 'authorization_declined' || data?.error === 'access_denied') return 'microsoft-sign-in-denied';
  if (data?.error === 'expired_token') return 'microsoft-sign-in-expired';
  return 'microsoft-sign-in-failed';
}
function createTodoClient({ readFile, writeFile, fetchImpl = fetch, now = Date.now, effects = null, requireEffects = false,
  rootDir = path.join(process.env.OPENCLAW_STATE_DIR || path.join(os.homedir(), '.openclaw'), 'credentials', 'snfx-todo') }) {
  const TODO_EFFECT_TOOL = 'microsoft.todo.native';
  const effectEvidenceByAction = new Map();
  if (effects && ['begin', 'attempting', 'reconcile'].some(method => typeof effects[method] !== 'function')) {
    throw new TypeError('Microsoft To Do effects client is incomplete');
  }
  const filePath = path.join(rootDir, 'microsoft.json');
  let queue = Promise.resolve();
  let pending = null;
  function read() {
    let raw;
    try { raw = readFile(filePath, 'Microsoft To Do credentials', { maxBytes: 65536 }); }
    catch (error) {
      if (error.code === 'not-found' || error.code === 'ENOENT') return { version: 1, revision: 'unconfigured', values: null };
      throw error;
    }
    const state = JSON.parse(raw);
    if (!object(state) || state.version !== 1 || typeof state.revision !== 'string') fail('invalid-todo-store');
    if (state.values !== null) validateConfig(state.values);
    return state;
  }
  async function save(state, assertCurrent) {
    assertCurrent();
    await writeFile({ rootDir, filePath, content: JSON.stringify(state) + '\n', durable: true });
    assertCurrent();
    if (digest(read()) !== digest(state)) fail('todo-settings-readback-failed');
  }
  function serial(work, assertCurrent) {
    const result = queue.then(() => { assertCurrent(); return work(); });
    queue = result.catch(() => {});
    return result;
  }
  function rememberEffectEvidence(actionId, evidence) {
    if (effectEvidenceByAction.size >= 100) effectEvidenceByAction.delete(effectEvidenceByAction.keys().next().value);
    effectEvidenceByAction.set(actionId, { ...evidence, expiresAt: now() + 10 * 60 * 1000 });
  }
  function effectEvidence(input) {
    if (!object(input) || Object.keys(input).some(key => !['actionId', 'idempotencyKey'].includes(key))
        || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(input.actionId || '')
        || input.idempotencyKey !== input.actionId) return null;
    const evidence = effectEvidenceByAction.get(input.actionId);
    if (!evidence || evidence.expiresAt <= now()) {
      effectEvidenceByAction.delete(input.actionId);
      return null;
    }
    if (evidence.idempotencyKey !== input.idempotencyKey) return null;
    const { state, externalRef, taskId } = evidence;
    return { source: 'microsoft-todo', actionId: input.actionId,
      idempotencyKey: input.idempotencyKey, state, externalRef, taskId, confirmed: true };
  }
  function status(state = read()) {
    return { source: 'microsoft-todo', revision: state.revision, configured: !!state.values,
      connected: !!state.refreshToken, values: state.values || { clientId: '', tenant: 'common', defaultListId: '' } };
  }
  async function oauth(state, endpoint, body, signal, assertCurrent) {
    assertCurrent();
    const response = await fetchImpl(`https://login.microsoftonline.com/${state.values.tenant}/oauth2/v2.0/${endpoint}`, {
      method: 'POST', redirect: 'error', signal: AbortSignal.any([AbortSignal.timeout(15000), ...(signal ? [signal] : [])]),
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(body).toString(),
    });
    const data = await readJson(response);
    assertCurrent();
    if (read().revision !== state.revision) fail('todo-settings-conflict');
    return { response, data };
  }
  async function tokens(state, data, assertCurrent) {
    if (!text(data.access_token, 30000) || data.token_type?.toLowerCase() !== 'bearer'
        || !Number.isInteger(data.expires_in) || data.expires_in < 1
        || !text(data.refresh_token || state.refreshToken, 30000)
        || !data.scope?.split(' ').some(scope => scope === 'Tasks.ReadWrite' || scope === 'https://graph.microsoft.com/Tasks.ReadWrite')) {
      fail('invalid-microsoft-token-response');
    }
    state.accessToken = data.access_token;
    state.refreshToken = data.refresh_token || state.refreshToken;
    state.expiresAt = now() + data.expires_in * 1000;
    await save(state, assertCurrent);
  }
  async function settings(action, input, signal, assertCurrent) {
    return serial(async () => {
      const state = read();
      if (!object(input)) fail('invalid-todo-settings-request');
      if (action === 'get') {
        if (Object.keys(input).length) fail('invalid-todo-settings-request');
        return status(state);
      }
      if (input.expectedRevision !== state.revision) fail('todo-settings-conflict');
      if (action === 'update') {
        if (Object.keys(input).some(key => !['expectedRevision', 'values', 'disconnect'].includes(key))
            || input.disconnect !== undefined && typeof input.disconnect !== 'boolean') fail('invalid-todo-settings-request');
        const values = validateConfig(input.values);
        const clear = input.disconnect === true || values.clientId !== state.values?.clientId || values.tenant !== state.values?.tenant;
        const next = { version: 1, revision: randomUUID(), values,
          ...(!clear && state.refreshToken ? { refreshToken: state.refreshToken, accessToken: state.accessToken,
            expiresAt: state.expiresAt } : {}) };
        pending = null;
        await save(next, assertCurrent);
        return status(next);
      }
      if (Object.keys(input).some(key => key !== 'expectedRevision') || !state.values) fail('invalid-todo-settings-request');
      if (action === 'connect') {
        const { response, data } = await oauth(state, 'devicecode', {
          client_id: state.values.clientId, scope: SCOPE,
        }, signal, assertCurrent);
        if (!response.ok) fail(signInFailure(data));
        if (!text(data.device_code, 10000) || !/^[A-Z0-9-]{4,30}$/.test(data.user_code || '')
            || !Number.isInteger(data.expires_in) || data.expires_in < 1 || data.expires_in > 1800
            || !Number.isInteger(data.interval ?? 5) || (data.interval ?? 5) < 1 || (data.interval ?? 5) > 60) fail('microsoft-sign-in-failed');
        const uri = new URL(data.verification_uri);
        if (uri.protocol !== 'https:' || !['microsoft.com', 'www.microsoft.com', 'login.microsoftonline.com'].includes(uri.hostname)
            || uri.port || uri.username || uri.password || uri.hash) fail('invalid-microsoft-sign-in-url');
        pending = { code: data.device_code, revision: state.revision, expires: now() + data.expires_in * 1000,
          interval: (data.interval ?? 5) * 1000, next: now() + (data.interval ?? 5) * 1000 };
        return { ...status(state), verificationUri: uri.href, userCode: data.user_code,
          expiresAt: pending.expires, interval: pending.interval };
      }
      if (action !== 'poll' || !pending || pending.revision !== state.revision || now() >= pending.expires) {
        pending = null;
        fail('microsoft-sign-in-expired');
      }
      if (now() < pending.next) return { ...status(state), pending: true, interval: pending.next - now() };
      const { response, data } = await oauth(state, 'token', { client_id: state.values.clientId,
        grant_type: 'urn:ietf:params:oauth:grant-type:device_code', device_code: pending.code }, signal, assertCurrent);
      if (['authorization_pending', 'slow_down'].includes(data.error)) {
        if (data.error === 'slow_down') pending.interval += 5000;
        pending.next = now() + pending.interval;
        return { ...status(state), pending: true, interval: pending.interval };
      }
      pending = null;
      if (!response.ok) fail(signInFailure(data));
      await tokens(state, data, assertCurrent);
      return status(state);
    }, assertCurrent);
  }
  async function execute(input, signal, assertCurrent) {
    validateRequest(input);
    const mutation = !['lists', 'snapshot'].includes(input.operation);
    if (mutation && requireEffects && !effects) fail('effects-bridge-unconfigured');
    if (mutation && !input.requestId) input = { ...input, requestId: randomUUID() };
    return serial(async () => {
      const state = read();
      if (!state.values || !state.refreshToken) fail('microsoft-todo-not-connected');
      if (!state.accessToken || !(state.expiresAt > now() + 60000)) {
        const { response, data } = await oauth(state, 'token', { client_id: state.values.clientId,
          grant_type: 'refresh_token', refresh_token: state.refreshToken, scope: SCOPE }, signal, assertCurrent);
        if (!response.ok) fail('microsoft-todo-reconnect-required');
        await tokens(state, data, assertCurrent);
      }
      let actionId = null;
      let ledgerTaskId = null;
      let verifiedEvidence = null;
      const assertWriteRow = (row, expectedState) => {
        if (!row || row.action_id !== actionId || row.idempotency_key !== actionId
            || row.tool !== TODO_EFFECT_TOOL || row.task_id !== ledgerTaskId
            || expectedState && row.state !== expectedState) fail('todo-write-sent-refresh-required');
        return row;
      };
      let result;
      try {
        result = await executeTodoOperation(input, { accessToken: state.accessToken,
          defaultListId: state.values.defaultListId, fetchImpl, now, signal, assertCurrent: () => {
          assertCurrent();
          if (read().revision !== state.revision) fail('todo-settings-conflict');
          }, beforeWrite: async () => {
            if (!effects) {
              if (requireEffects) fail('effects-bridge-unconfigured');
              return;
            }
            actionId = input.requestId;
            const resourceId = input.taskId || 'collection';
            ledgerTaskId = `todo-native:${input.listId}:${resourceId}`;
            const begun = await effects.begin({
              actionId, idempotencyKey: actionId, taskId: ledgerTaskId, tool: TODO_EFFECT_TOOL,
              args: input, guardArgs: { listId: input.listId, resourceId: input.taskId || null },
            });
            assertWriteRow(begun, 'intended');
            assertWriteRow(await effects.attempting(actionId), 'attempting');
          }, onVerifiedWrite: ({ externalRef }) => {
            if (!actionId) return;
            verifiedEvidence = { state: 'succeeded', externalRef, taskId: ledgerTaskId };
            rememberEffectEvidence(actionId, { ...verifiedEvidence, idempotencyKey: actionId });
          }, onDefinitiveWriteFailure: ({ externalRef }) => {
            if (!actionId) return;
            verifiedEvidence = { state: 'failed', externalRef, taskId: ledgerTaskId };
            rememberEffectEvidence(actionId, { ...verifiedEvidence, idempotencyKey: actionId });
          } });
      } catch (error) {
        if (actionId && verifiedEvidence?.state === 'failed') {
          let settled;
          try { settled = await effects.reconcile(actionId); }
          catch (settleError) { fail('todo-write-sent-refresh-required', settleError); }
          assertWriteRow(settled, 'failed');
          effectEvidenceByAction.delete(actionId);
        }
        throw error;
      }
      if (actionId) {
        let settled;
        try { settled = await effects.reconcile(actionId); }
        catch (error) { fail('todo-write-sent-refresh-required', error); }
        assertWriteRow(settled, 'succeeded');
        effectEvidenceByAction.delete(actionId);
      }
      return result;
    }, assertCurrent);
  }
  return { settings, execute, effectEvidence };
}
async function executeTodoOperation(input, { accessToken, defaultListId = '', fetchImpl = fetch,
  now = Date.now, signal, assertCurrent = () => {}, beforeWrite = async () => {},
  onVerifiedWrite = async () => {}, onDefinitiveWriteFailure = async () => {} }) {
      validateRequest(input);
      const deadline = AbortSignal.any([AbortSignal.timeout(35000), ...(signal ? [signal] : [])]);
      let writeAttempted = false;
      async function graph(url, method = 'GET', body, allowMissing = false) {
        assertCurrent();
        deadline.throwIfAborted();
        if (method !== 'GET') {
          await beforeWrite();
          writeAttempted = true;
        }
        const response = await fetchImpl(url, { method, redirect: 'error', signal: deadline,
          headers: { Authorization: 'Bearer ' + accessToken, 'Content-Type': 'application/json',
            Prefer: 'outlook.body-content-type="text"' }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
        assertCurrent();
        if (allowMissing && response.status === 404) return null;
        if (!response.ok) {
          const code = response.status === 412 ? 'todo-conflict'
            : response.status === 429 ? 'microsoft-todo-throttled' : 'microsoft-todo-request-failed';
          if (method !== 'GET' && response.status >= 400 && response.status < 500
              && ![408, 425].includes(response.status)) {
            await onDefinitiveWriteFailure({ externalRef: input.taskId || input.listId, code });
            const error = new Error(code);
            error.code = code;
            error.todoWriteNotSent = true;
            throw error;
          }
          fail(code);
        }
        if (method === 'DELETE') {
          if (response.status !== 204) fail('unconfirmed-todo-delete');
          return null;
        }
        const result = await readJson(response);
        assertCurrent();
        return result;
      }
      async function collection(url, project) {
        const initial = new URL(url);
        const segments = pathname => {
          try { return pathname.split('/').map(decodeURIComponent); }
          catch (error) {
            if (error instanceof URIError) fail('invalid-graph-pagination');
            throw error;
          }
        };
        const initialPath = segments(initial.pathname);
        const items = [];
        const seenPages = new Set();
        while (url) {
          const parsed = new URL(url);
          const currentPath = segments(parsed.pathname);
          if (parsed.origin !== initial.origin || currentPath.length !== initialPath.length
              || currentPath.some((part, index) => part !== initialPath[index]) || parsed.username || parsed.password
              || parsed.hash || seenPages.has(url) || seenPages.size >= 100) fail('invalid-graph-pagination');
          seenPages.add(url);
          const raw = await graph(url);
          if (!object(raw) || !Array.isArray(raw.value)) fail('invalid-graph-collection');
          if (items.length + raw.value.length > MAX_ITEMS) fail('todo-list-too-large');
          items.push(...raw.value.map(project));
          url = raw['@odata.nextLink'];
          if (url !== undefined && typeof url !== 'string') fail('invalid-graph-pagination');
        }
        if (new Set(items.map(item => item.id)).size !== items.length) fail('duplicate-graph-id');
        return items;
      }
      const lists = await collection(GRAPH, projectList);
      const listId = input.listId || defaultListId || lists[0]?.id || '';
      const base = { source: 'microsoft-todo', operation: input.operation, checkedAt: new Date(now()).toISOString() };
      if (input.operation === 'lists') return { ...base, lists };
      if (!listId && input.operation === 'snapshot') return { ...base, lists, listId: '', tasks: [] };
      const selected = lists.find(list => list.id === listId);
      if (!selected) fail('todo-list-unavailable');
      const tasksUrl = GRAPH + '/' + encodeURIComponent(listId) + '/tasks';
      async function completeTask(raw) {
        if (!object(raw) || !id(raw.id)) fail('invalid-graph-task');
        if (raw.checklistItems === undefined || raw['checklistItems@odata.nextLink'] !== undefined) {
          // Personal-account Graph responses can omit this relationship despite $expand.
          const checklist = await collection(tasksUrl + '/' + encodeURIComponent(raw.id) + '/checklistItems', step => {
            projectChecklistItem(step);
            return step;
          });
          raw = { ...raw, checklistItems: checklist };
          delete raw['checklistItems@odata.nextLink'];
        }
        return projectTask(raw);
      }
      if (input.operation === 'snapshot') {
        const rawTasks = await collection(tasksUrl + '?$expand=checklistItems', raw => {
          if (!object(raw) || !id(raw.id)) fail('invalid-graph-task');
          return raw;
        });
        const tasks = [];
        for (let offset = 0; offset < rawTasks.length; offset += 4) {
          tasks.push(...await Promise.all(rawTasks.slice(offset, offset + 4).map(completeTask)));
        }
        const result = { ...base, lists, listId, tasks };
        if (Buffer.byteLength(JSON.stringify(result)) > 2 * 1024 * 1024) fail('todo-list-too-large');
        return result;
      }
      const taskUrl = tasksUrl + '/' + encodeURIComponent(input.taskId || '');
      let before;
      if (input.operation !== 'create') {
        before = await completeTask(await graph(taskUrl + '?$expand=checklistItems'));
        if (before.revision !== input.expectedRevision) fail('todo-conflict');
        if (input.checklistId && !before.checklist.some(step => step.id === input.checklistId)) fail('todo-checklist-unavailable');
      }
      const checklist = input.operation.startsWith('checklist-');
      const create = input.operation === 'create' || input.operation === 'checklist-create';
      const remove = input.operation === 'delete' || input.operation === 'checklist-delete';
      const url = input.operation === 'create' ? tasksUrl : checklist
        ? taskUrl + '/checklistItems' + (input.checklistId ? '/' + encodeURIComponent(input.checklistId) : '') : taskUrl;
      // No automatic write retry: an interrupted response can follow a committed remote change.
      let written;
      try {
        written = await graph(url, create ? 'POST' : remove ? 'DELETE' : 'PATCH',
          remove ? undefined : graphChanges(input.changes, checklist));
      } catch (error) {
        if (writeAttempted && !error.todoWriteNotSent && !['todo-conflict', 'microsoft-todo-throttled'].includes(error.code)) {
          fail('todo-write-sent-refresh-required', error);
        }
        throw error;
      }
      const writtenId = remove ? input.checklistId || input.taskId : written?.id;
      if (!id(writtenId) || !create && writtenId !== (input.checklistId || input.taskId)) fail('todo-write-sent-refresh-required');
      try {
        const freshRaw = await graph((input.operation === 'create' ? tasksUrl + '/' + encodeURIComponent(writtenId) : taskUrl)
          + '?$expand=checklistItems', 'GET', undefined, input.operation === 'delete');
        if (input.operation === 'delete') {
          if (freshRaw !== null) fail('unconfirmed-todo-delete');
        } else {
          const fresh = await completeTask(freshRaw);
          const target = checklist ? fresh.checklist.find(step => step.id === writtenId) : fresh;
          if (remove) {
            if (target) fail('unconfirmed-todo-delete');
          } else {
            if (!target) fail('unconfirmed-todo-write');
            for (const key of ['title', 'completed', 'important']) {
              if (Object.hasOwn(input.changes, key)
                  && target[key] !== (key === 'title' ? input.changes[key].trim() : input.changes[key])) fail('unconfirmed-todo-write');
            }
            if (Object.hasOwn(input.changes, 'description')) {
              const expected = fresh.descriptionFormat === 'html' ? escapeHtml(input.changes.description) : input.changes.description;
              if (fresh.description !== expected) fail('unconfirmed-todo-description');
            }
            if (Object.hasOwn(input.changes, 'dueDate')
                && (input.changes.dueDate === null ? fresh.due !== null
                  : fresh.due?.dateTime.slice(0, 10) !== input.changes.dueDate)) fail('unconfirmed-todo-date');
            if (Object.hasOwn(input.changes, 'dueInstant')
                && (input.changes.dueInstant === null ? fresh.due !== null
                  : fresh.due?.timeZone !== 'UTC'
                    || Date.parse(fresh.due.dateTime.replace(/Z$/, '') + 'Z') !== Date.parse(input.changes.dueInstant))) fail('unconfirmed-todo-date');
          }
        }
      } catch (error) { fail('todo-write-sent-refresh-required', error); }
      await onVerifiedWrite({ externalRef: writtenId });
      return { ...base, listId, taskId: input.taskId || writtenId, ...(checklist ? { checklistId: writtenId } : {}),
        accepted: true, deleted: remove };
}
module.exports = { createTodoClient, validateRequest, validateConfig, projectTask, projectList, graphChanges,
  executeTodoOperation, OPERATIONS, MAX_ITEMS, id, text };
