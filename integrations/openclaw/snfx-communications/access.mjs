import { createHash, randomUUID } from 'node:crypto';
import path from 'node:path';
import os from 'node:os';

export const fail = code => { const error = new Error(code); error.code = code; throw error; };
export const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
export const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
export const effectHash = value => digest(canonical(value));
function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (object(value)) return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])]));
  return value;
}
export async function within(work, milliseconds, code) {
  let timer;
  try {
    return await Promise.race([work, new Promise((_, reject) => {
      timer = setTimeout(() => reject(Object.assign(new Error(code), { code })), milliseconds);
    })]);
  } finally { clearTimeout(timer); }
}
const uuid = value => typeof value === 'string'
  && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value);
const text = (value, max) => typeof value === 'string' && value.trim() === value && value.length > 0
  && value.length <= max && !/[\u0000-\u001f\u007f]/.test(value);
const keys = (value, allowed) => object(value) && Object.keys(value).every(key => allowed.includes(key));
const queueKey = Symbol.for('snfx.communications.private-store-queues.v1');
const queues = globalThis[queueKey] ??= new Map();

export function validateBinding(value, agentId) {
  if (!keys(value, ['sessionKey', 'sessionId', 'lifecycleRevision'])
      || !text(value.sessionKey, 255) || !value.sessionKey.startsWith(`agent:${agentId}:`)
      || !uuid(value.sessionId) || !text(value.lifecycleRevision, 160)) fail('invalid-session-binding');
  return { sessionKey: value.sessionKey, sessionId: value.sessionId, lifecycleRevision: value.lifecycleRevision };
}

export function validateWorkerRootBinding(value) {
  if (!keys(value, ['agentId', 'sessionKey', 'sessionId', 'lifecycleRevision'])
      || !/^[a-z0-9][a-z0-9_-]{0,63}$/.test(value.agentId || '')) fail('invalid-worker-root-binding');
  return { agentId: value.agentId, ...validateBinding({
    sessionKey: value.sessionKey, sessionId: value.sessionId, lifecycleRevision: value.lifecycleRevision,
  }, value.agentId) };
}

export function validateGrant(value) {
  if (!keys(value, ['agentId', 'callers', 'signalSources', 'signalRead', 'whatsappRead', 'signalSend', 'whatsappSend',
    'signalRecipients', 'personalChats', 'workerRoots'])
      || !/^[a-z0-9][a-z0-9_-]{0,63}$/.test(value.agentId || '')
      || ['signalRead', 'whatsappRead', 'signalSend', 'whatsappSend'].some(key => typeof value[key] !== 'boolean')
      || value.personalChats !== undefined && typeof value.personalChats !== 'boolean'
      || !Array.isArray(value.callers) || value.callers.length < 1 || value.callers.length > 32
      || !Array.isArray(value.signalSources) || value.signalSources.length > 8
      || value.workerRoots !== undefined && (!Array.isArray(value.workerRoots) || value.workerRoots.length > 16)
      || !Array.isArray(value.signalRecipients) || value.signalRecipients.length > 16
      || value.signalRecipients.some(recipient => !/^\+[1-9][0-9]{6,14}$/.test(recipient))
      || value.signalSend && !value.signalRecipients.length
      || (value.signalRead || value.signalSend) && !value.signalSources.length) fail('invalid-communications-grant');
  const callers = value.callers.map(binding => validateBinding(binding, value.agentId));
  const signalSources = value.signalSources.map(binding => validateBinding(binding, value.agentId));
  const workerRoots = (value.workerRoots || []).map(validateWorkerRootBinding);
  for (const bindings of [callers, signalSources]) {
    if (new Set(bindings.map(binding => binding.sessionKey)).size !== bindings.length) fail('duplicate-session-binding');
  }
  if (new Set(workerRoots.map(binding => `${binding.agentId}:${binding.sessionKey}`)).size !== workerRoots.length) {
    fail('duplicate-worker-root-binding');
  }
  return { ...value, callers, signalSources,
    ...(value.workerRoots === undefined ? {} : { workerRoots }),
    signalRecipients: [...new Set(value.signalRecipients)] };
}

export function createAccessStore({ readFile, writeFile, withLock,
  rootDir = path.join(process.env.OPENCLAW_STATE_DIR || path.join(os.homedir(), '.openclaw'),
    'credentials', 'snfx-communications') }) {
  if (typeof withLock !== 'function') fail('communications-durable-lock-required');
  const filePath = path.resolve(rootDir, 'authorization.json');
  function read() {
    let raw;
    try { raw = readFile(filePath, 'Private communications authorization', { maxBytes: 1024 * 1024 }); }
    catch (error) {
      if (['not-found', 'ENOENT'].includes(error.code)) return {
        version: 1, revision: 'unconfigured', grant: null, drafts: {}, attempts: {},
      };
      throw error;
    }
    let state;
    try { state = JSON.parse(raw); } catch { fail('communications-store-invalid'); }
    if (!keys(state, ['version', 'revision', 'grant', 'drafts', 'attempts']) || state.version !== 1
        || !text(state.revision, 160) || !Object.hasOwn(state, 'grant')
        || !object(state.drafts) || Object.keys(state.drafts).length > 32
        || Object.entries(state.drafts).some(([id, draft]) => !uuid(id) || !object(draft)
          || !Number.isSafeInteger(draft.expiresAt) || !/^[a-f0-9]{64}$/.test(draft.fingerprint || ''))
        || !object(state.attempts) || Object.keys(state.attempts).length > 4096
        || Object.entries(state.attempts).some(([id, at]) => !uuid(id) || !Number.isSafeInteger(at))) {
      fail('communications-store-invalid');
    }
    if (state.grant !== null) state.grant = validateGrant(state.grant);
    return state;
  }
  const status = () => {
    const state = read(), grant = state.grant;
    return { revision: state.revision, configured: !!grant, signalRead: grant?.signalRead === true,
      whatsappRead: grant?.whatsappRead === true, signalSend: grant?.signalSend === true,
      whatsappSend: grant?.whatsappSend === true, personalChats: grant?.personalChats === true,
      callerCount: grant?.callers.length || 0,
      signalSourceCount: grant?.signalSources.length || 0, signalRecipientCount: grant?.signalRecipients.length || 0,
      workerRootCount: grant?.workerRoots?.length || 0,
      draftCount: Object.keys(state.drafts).length,
      attemptCount: Object.keys(state.attempts).length };
  };
  function serial(work) {
    const result = (queues.get(filePath) ?? Promise.resolve()).then(() => withLock(filePath, work));
    queues.set(filePath, result.catch(() => {}));
    return result;
  }
  async function save(state, assertCurrent) {
    assertCurrent();
    await writeFile({ rootDir, filePath, content: JSON.stringify(state) + '\n', durable: true });
    assertCurrent();
    if (digest(read()) !== digest(state)) fail('communications-save-readback-failed');
  }
  return {
    read, status,
    update(input, assertCurrent, validateSources) {
      return serial(async () => {
        assertCurrent();
        if (!keys(input, ['expectedRevision', 'grant']) || typeof input.expectedRevision !== 'string'
            || !Object.hasOwn(input, 'grant')) fail('invalid-communications-update');
        const state = read();
        if (state.revision !== input.expectedRevision) fail('communications-settings-conflict');
        const grant = input.grant === null ? null : validateGrant(input.grant);
        if (grant) validateSources(grant);
        await save({ ...state, revision: randomUUID(), grant, drafts: {} }, assertCurrent);
        return status();
      });
    },
    stage(draft, assertCurrent, now = Date.now()) {
      return serial(async () => {
        assertCurrent();
        const state = read();
        if (state.revision !== draft.grantRevision) fail('communications-grant-changed');
        const drafts = Object.fromEntries(Object.entries(state.drafts).filter(([, row]) => row.expiresAt > now));
        if (Object.keys(drafts).length >= 32 || Object.keys(state.attempts).length >= 4096) fail('message-draft-ledger-full');
        const id = randomUUID();
        if (Object.hasOwn(state.attempts, id) || Object.hasOwn(drafts, id)) fail('message-draft-id-conflict');
        await save({ ...state, drafts: { ...drafts, [id]: draft } }, assertCurrent);
        return id;
      });
    },
    consumeDraft(id, fingerprint, assertCurrent, now = Date.now()) {
      return serial(async () => {
        assertCurrent();
        const state = read(), draft = state.drafts[id];
        if (!uuid(id) || !draft || draft.fingerprint !== fingerprint || Object.hasOwn(state.attempts, id)) {
          fail('message-draft-already-consumed-or-changed');
        }
        if (Object.keys(state.attempts).length >= 4096) fail('message-draft-ledger-full');
        const drafts = { ...state.drafts };
        delete drafts[id];
        await save({ ...state, drafts, attempts: { ...state.attempts, [id]: now } }, assertCurrent);
      });
    },
  };
}

export function sameBinding(binding, entry) {
  return !!entry && entry.sessionId === binding.sessionId && entry.lifecycleRevision === binding.lifecycleRevision;
}

export function personal(entry) {
  return !!entry && !entry.parentSessionKey && !entry.spawnedBy && !entry.incognito
    && !entry.archivedAt && (!entry.chatType || entry.chatType === 'direct')
    && (!entry.delivery?.origin?.chatType || entry.delivery.origin.chatType === 'direct')
    && (!entry.delivery?.context?.chatType || entry.delivery.context.chatType === 'direct');
}

export function personalCaller(entry, grant, getEntry) {
  if (personal(entry)) return true;
  if (!entry?.parentSessionKey || entry.createdVia !== 'operator' || entry.spawnDepth !== 0
      || entry.chatType !== 'direct' || !personal({ ...entry, parentSessionKey: undefined })) return false;
  const parentBinding = grant.callers.find(row => row.sessionKey === entry.parentSessionKey);
  const parent = parentBinding && getEntry(grant.agentId, parentBinding.sessionKey);
  return sameBinding(parentBinding, parent) && personal(parent);
}

export function assertCaller(context, state, getEntry, { requireOwner = true } = {}) {
  context?.abortSignal?.throwIfAborted();
  const grant = state.grant;
  if (!grant || context?.agentId !== grant.agentId || !text(context.sessionKey, 255)
      || !uuid(context.sessionId) || requireOwner && context.senderIsOwner !== true
        && context.conversationReadOrigin !== 'direct-operator') fail('communications-owner-required');
  const binding = grant.callers.find(row => row.sessionKey === context.sessionKey);
  const entry = getEntry(grant.agentId, context.sessionKey);
  if (!entry || entry.sessionId !== context.sessionId
      || binding && !sameBinding(binding, entry)
      || !binding && !(grant.personalChats === true && entry.parentSessionKey)
      || !personalCaller(entry, grant, getEntry)) {
    fail('communications-caller-not-authorized');
  }
  return grant;
}
