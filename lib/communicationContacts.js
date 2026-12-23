'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { capabilities, validateRequest, validateData, transferIssues, transferData, digest, id, fail, populated } = require('./communicationContactsModel.cjs');
const { createProvider, discoverAppleCollection } = require('./communicationContactsProviders.cjs');
const { beginFrostEffectAttempt, effectKey } = require('./frostEffects');
const GOOGLE_DELETE_WARNING = 'Google cannot condition source deletion on a revision. Stop all concurrent edits to this Google contact before proceeding. The final source comparison and delete are separate requests; an edit between them can be lost even when destination verification and source 404 readback succeed.';
const ACTION_ID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;

function createContactsJournal(root = path.join(__dirname, '..', 'data', 'communication-contacts')) {
  const file = key => { if (!id(key)) fail('contacts-invalid-journal-id'); return path.join(root, key + '.jsonl'); };
  let cleanupOffset = 0;
  return {
    async cleanup({ now = Date.now(), retentionDays = 30 } = {}) {
      if (!Number.isInteger(retentionDays) || retentionDays < 1) fail('contacts-invalid-retention');
      let entries;
      try { entries = await fs.readdir(root); } catch (error) { if (error.code === 'ENOENT') return 0; throw error; }
      const candidates = entries.filter(n => /^(plan|write)-[a-f0-9-]{36}\.jsonl$/.test(n)).sort();
      if (cleanupOffset >= candidates.length) cleanupOffset = 0;
      const batch = candidates.slice(cleanupOffset, cleanupOffset + 100);
      cleanupOffset += batch.length;
      let changed = 0;
      for (const name of batch) {
        const key = name.slice(0, -6), target = file(key), stat = await fs.lstat(target);
        if (!stat.isFile() || now - stat.mtimeMs < retentionDays * 86400000) continue;
        const record = await this.read(key);
        if (key.startsWith('plan-')) {
          const write = await this.read('write-' + key.slice(5));
          if (record.expiresAt < now && (!write || write.status === 'complete' || write.status === 'conflict')) {
            await fs.unlink(target); changed++;
          }
        } else if (['complete','conflict'].includes(record.status) && !record.compacted) {
          const retained = Object.fromEntries(['requestId','accountId','destinationId','contactId','destinationContactId',
            'intent','status','checkedAt'].filter(k => record[k] !== undefined).map(k => [k, record[k]]));
          const temporary = target + '.' + randomUUID() + '.tmp';
          try {
            await fs.writeFile(temporary, JSON.stringify({ ...retained, compacted: true }) + '\n', { flag: 'wx', mode: 0o600 });
            await fs.rename(temporary, target);
          } finally {
            try { await fs.unlink(temporary); } catch (error) { if (error.code !== 'ENOENT') throw error; }
          }
          changed++;
        }
      }
      return changed;
    },
    async read(key) {
      try {
        const content = await fs.readFile(file(key), 'utf8');
        if (Buffer.byteLength(content) > 2 * 1024 * 1024) fail('contacts-invalid-journal');
        const lines = content.trimEnd().split('\n').map(line => JSON.parse(line));
        return Object.assign({}, ...lines);
      } catch (error) { if (error.code === 'ENOENT') return null; throw error; }
    },
    async create(key, value) {
      await fs.mkdir(root, { recursive: true, mode: 0o700 });
      let handle;
      try {
        handle = await fs.open(file(key), 'wx', 0o600);
        await handle.writeFile(JSON.stringify(value) + '\n');
        await handle.sync();
      } finally { await handle?.close(); }
    },
    async append(key, value) {
      const handle = await fs.open(file(key), 'a', 0o600);
      try { await handle.writeFile(JSON.stringify(value) + '\n'); await handle.sync(); }
      finally { await handle.close(); }
    },
  };
}
function sameData(expected, actual) {
  return Object.entries(expected).every(([key, value]) => {
    if (!populated(value) && !populated(actual[key])) return true;
    return digest(value) === digest(actual[key]);
  });
}
function createContactsService({ accounts, fetchImpl = globalThis.fetch, journal = createContactsJournal(), now = Date.now,
  providerFactory = createProvider, effects = null } = {}) {
  if (!accounts?.list || !accounts?.withAccount) throw new TypeError('Contacts requires the shared communication accounts service');
  const queues = new Map(), discovered = new Map();
  function serial(key, action) {
    const previous = queues.get(key) || Promise.resolve();
    const result = previous.catch(() => {}).then(action);
    queues.set(key, result);
    return result.finally(() => { if (queues.get(key) === result) queues.delete(key); });
  }
  async function publicAccounts() {
    return (await accounts.list()).filter(account => account.capabilities?.includes('contacts')
      && ['google', 'microsoft', 'apple'].includes(account.provider)).map(account => ({
      id: account.id, provider: account.provider, label: account.label,
      capabilities: capabilities(account.provider, true),
    }));
  }
  async function execute(input, context = {}) {
    validateRequest(input);
    if (typeof context.assertCurrent !== 'function') fail('contacts-authority-required');
    const assertCurrent = (effect = input) => { context.signal?.throwIfAborted(); context.assertCurrent(effect); };
    assertCurrent();
    const writeOperation = ['create', 'update', 'delete', 'transfer-commit'].includes(input.operation);
    if (effects && writeOperation && !ACTION_ID.test(
      input.operation === 'transfer-commit' ? input.planId || '' : input.requestId || '')) fail('contacts-action-required');
    const withProvider = (accountId, work, effect = input) => accounts.withAccount(accountId, 'contacts', async account => {
      const assertProviderCurrent = () => assertCurrent({ ...effect, accountId, capability: 'contacts' });
      assertProviderCurrent();
      if (!['google', 'microsoft', 'apple'].includes(account.provider)) fail('contacts-provider-unsupported');
      const credential = account.provider === 'apple' ? {
        username: account.apple?.username, appSpecificPassword: account.apple?.password,
      } : { accessToken: account.accessToken };
      if (account.provider === 'apple' && (!credential.username || !credential.appSpecificPassword)
        || account.provider !== 'apple' && !credential.accessToken) fail('contacts-account-not-connected');
      let addressBookUrl = account.apple?.addressBookUrl;
      if (account.provider === 'apple' && !addressBookUrl) {
        const key = accountId + ':' + digest(credential);
        addressBookUrl = discovered.get(key);
        if (!addressBookUrl) {
          addressBookUrl = await discoverAppleCollection({ credential, fetchImpl, assertCurrent: assertProviderCurrent, signal: context.signal });
          discovered.set(key, addressBookUrl);
        }
      }
      const provider = providerFactory({ account: { id: accountId, provider: account.provider, writable: true, addressBookUrl },
        credential, fetchImpl, assertCurrent: assertProviderCurrent, signal: context.signal });
      const result = await work(provider);
      assertProviderCurrent();
      return result;
    });
    const checkedAt = () => new Date(now()).toISOString();
    if (input.operation === 'accounts') {
      const result = { accounts: await publicAccounts(), checkedAt: checkedAt() };
      assertCurrent(); return result;
    }
    if (input.operation === 'list') return withProvider(input.accountId, async provider => ({
      ...await provider.list(input.continuation), accountId: input.accountId, checkedAt: checkedAt(),
    }));
    if (input.operation === 'get') return withProvider(input.accountId, async provider => ({
      contact: (await provider.get(input.contactId)).contact, accountId: input.accountId, checkedAt: checkedAt(),
    }));
    if (input.operation === 'receipt') {
      const stored = await journal.read('write-' + input.requestId);
      if (!stored) fail('contacts-receipt-not-found');
      await withProvider(stored.accountId, async () => {});
      if (stored.destinationId) await withProvider(stored.destinationId, async () => {});
      return receipt(stored);
    }
    if (input.operation === 'transfer-plan') {
      if (input.accountId === input.destinationId) fail('contacts-distinct-destination-required');
      let nonAtomicSourceDeletion = false;
      const source = await withProvider(input.accountId, async provider => {
        if (!provider.capabilities.moveSource) fail('contacts-safe-delete-unsupported');
        nonAtomicSourceDeletion = provider.capabilities.nonAtomicSourceDeletion === true;
        const found = (await provider.get(input.contactId)).contact;
        if (provider.capabilities.requiresStrongEtag && found.revision.startsWith('W/')) fail('contacts-strong-etag-required');
        return found;
      });
      if (source.revision !== input.expectedRevision) fail('contacts-conflict');
      const destinationCaps = await withProvider(input.destinationId, async provider => provider.capabilities);
      if (!destinationCaps.create) fail('contacts-write-not-authorized');
      const issues = transferIssues(source, destinationCaps), planId = randomUUID();
      const plan = { planId, accountId: input.accountId, destinationId: input.destinationId, source, issues,
        capabilities: destinationCaps, nonAtomicSourceDeletion,
        ...(nonAtomicSourceDeletion ? { sourceDeletionWarning: GOOGLE_DELETE_WARNING } : {}),
        expiresAt: now() + 15 * 60 * 1000 };
      assertCurrent();
      await journal.create('plan-' + planId, plan);
      return { planId, issues, capabilities: destinationCaps, expiresAt: plan.expiresAt, source, destinationId: input.destinationId,
        nonAtomicSourceDeletion, ...(nonAtomicSourceDeletion ? { sourceDeletionWarning: GOOGLE_DELETE_WARNING } : {}) };
    }
    if (input.operation === 'transfer-commit') {
      const plan = await journal.read('plan-' + input.planId);
      if (!plan || plan.expiresAt < now()) fail('contacts-transfer-plan-expired');
      if (plan.nonAtomicSourceDeletion && input.acknowledgeNonAtomicSourceDeletion !== true) fail('contacts-non-atomic-review-required');
      const intent = digest({ ...input, decisions: Object.entries(input.decisions).sort() });
      return serial('write-' + input.planId, async () => {
        const key = 'write-' + input.planId, existing = await journal.read(key);
        if (existing) {
          if (existing.intent !== intent) fail('contacts-request-id-reused');
          await withProvider(plan.accountId, async () => {});
          await withProvider(plan.destinationId, async () => {});
          if (effects) {
            const effectKeyValue = effectKey({ taskId: input.planId, step: 'contacts.mutate', args: {
              planId: input.planId, accountId: plan.accountId, destinationId: plan.destinationId,
              sourceId: plan.source.id, expectedRevision: plan.source.revision, intent,
            } });
            const effect = await effects.get(effectKeyValue);
            if (effect?.state !== 'succeeded') return { ...receipt(existing), confirmed: false, status: 'uncertain',
              message: 'The provider result is retained, but ledger settlement is not confirmed. Do not retry; reconcile the existing effect.' };
          }
          return receipt(existing);
        }
        await withProvider(plan.accountId, async provider => {
          const current = (await provider.get(plan.source.id)).contact;
          if (!provider.capabilities.moveSource || current.revision !== plan.source.revision
            || (provider.capabilities.nonAtomicSourceDeletion === true) !== plan.nonAtomicSourceDeletion
            || plan.nonAtomicSourceDeletion && current.sourceFingerprint !== plan.source.sourceFingerprint) fail('contacts-conflict');
        });
        const data = await withProvider(plan.destinationId, async provider => {
          const output = transferData(plan.source, provider.capabilities, input.decisions);
          if (digest(provider.capabilities) !== digest(plan.capabilities)) fail('contacts-capabilities-changed');
          return output;
        });
        const record = { requestId: input.planId, accountId: plan.accountId, destinationId: plan.destinationId,
          sourceId: plan.source.id, expectedRevision: plan.source.revision, intent, status: 'pending', checkedAt: checkedAt(),
          nonAtomicSourceDeletion: plan.nonAtomicSourceDeletion,
          ...(plan.nonAtomicSourceDeletion ? { sourceDeletionWarning: GOOGLE_DELETE_WARNING,
            acknowledgeNonAtomicSourceDeletion: true } : {}) };
        assertCurrent();
        let effectKeyValue = null;
        if (effects) effectKeyValue = await beginFrostEffectAttempt(effects, {
          actionId: input.planId, taskId: `contacts:${plan.destinationId}:collection`,
          tool: 'contacts.mutate',
          args: { planId: input.planId, accountId: plan.accountId, destinationId: plan.destinationId,
            sourceId: plan.source.id, expectedRevision: plan.source.revision, intent },
          guardArgs: { accountId: plan.destinationId, contactId: null },
        });
        await journal.create(key, record);
        let stage = 'create';
        try {
          const destinationContactId = await withProvider(plan.destinationId, provider => provider.create(data),
            { operation: 'create', requestId: plan.planId, transferPlanId: plan.planId, data });
          assertCurrent();
          await journal.append(key, { destinationContactId, status: 'destination-created' });
          const destination = await withProvider(plan.destinationId, async provider => (await provider.get(destinationContactId)).contact);
          if (!sameData(data, destination.data)) fail('contacts-destination-readback-mismatch');
          await journal.append(key, { destinationContact: destination, status: 'destination-verified-source-retained' });
          stage = 'source';
          // Recheck the destination immediately before deletion. Never delete on just a POST receipt.
          const freshDestination = await withProvider(plan.destinationId, async provider => (await provider.get(destinationContactId)).contact);
          if (freshDestination.revision !== destination.revision || !sameData(data, freshDestination.data)) fail('contacts-destination-changed');
          await withProvider(plan.accountId, async provider => {
            assertCurrent();
            await journal.append(key, { status: 'source-delete-pending' });
            await provider.remove(plan.source.id, plan.source.revision, plan.nonAtomicSourceDeletion ? {
              acknowledgeNonAtomicSourceDeletion: true, expectedSourceFingerprint: plan.source.sourceFingerprint,
            } : {});
            await provider.verifyDeleted(plan.source.id);
          }, { operation: 'delete', requestId: plan.planId, transferPlanId: plan.planId,
            contactId: plan.source.id, expectedRevision: plan.source.revision,
            ...(plan.nonAtomicSourceDeletion ? { acknowledgeNonAtomicSourceDeletion: true,
              expectedSourceFingerprint: plan.source.sourceFingerprint } : {}) });
          await journal.append(key, { status: 'complete', checkedAt: checkedAt() });
        } catch (error) {
          const status = stage === 'source' && error.code === 'contacts-conflict'
            ? 'destination-verified-source-retained' : 'uncertain';
          await journal.append(key, { status, error: safeCode(error), checkedAt: checkedAt() });
        }
        const finalRecord = await journal.read(key);
        if (effectKeyValue) await effects.settle(effectKeyValue,
          finalRecord.status === 'complete' ? 'succeeded' : 'unknown', {
            externalRef: finalRecord.destinationContactId || null,
            ...(finalRecord.status === 'complete' ? {} : { lastError: 'Contact transfer outcome was not confirmed' }),
          });
        return receipt(finalRecord);
      });
    }
    return serial(input.accountId, async () => {
      const key = 'write-' + input.requestId, intent = digest(input), existing = await journal.read(key);
      if (existing) {
        if (existing.intent !== intent) fail('contacts-request-id-reused');
        await withProvider(input.accountId, async () => {});
        if (effects) {
          const effectKeyValue = effectKey({ taskId: input.requestId, step: 'contacts.mutate', args: input });
          const effect = await effects.get(effectKeyValue);
          if (effect?.state !== 'succeeded') return { ...receipt(existing), confirmed: false, status: 'uncertain',
            message: 'The provider result is retained, but ledger settlement is not confirmed. Do not retry; reconcile the existing effect.' };
        }
        return receipt(existing);
      }
      await withProvider(input.accountId, async provider => {
        if (!provider.capabilities[input.operation]) fail('contacts-write-not-authorized');
        if (input.data) validateData(input.data, provider.capabilities, input.operation === 'update');
        if (input.operation !== 'create') {
          const current = (await provider.get(input.contactId)).contact;
          if (current.revision !== input.expectedRevision) fail('contacts-conflict');
          if (provider.capabilities.requiresStrongEtag && current.revision.startsWith('W/')) fail('contacts-strong-etag-required');
        }
      });
      const record = { requestId: input.requestId, accountId: input.accountId, contactId: input.contactId,
        intent, status: 'pending', checkedAt: checkedAt() };
      assertCurrent();
      await journal.create(key, record);
      let effectKeyValue = null;
      if (effects) effectKeyValue = await beginFrostEffectAttempt(effects, {
        actionId: input.requestId, taskId: `contacts:${input.accountId}:${input.contactId || 'collection'}`,
        tool: 'contacts.mutate', args: input,
        guardArgs: { accountId: input.accountId, contactId: input.contactId || null },
      });
      try {
        const result = await withProvider(input.accountId, async provider => {
          if (input.operation === 'delete') {
            await provider.remove(input.contactId, input.expectedRevision);
            await provider.verifyDeleted(input.contactId);
            return { deleted: true };
          }
          const contactId = input.operation === 'create' ? await provider.create(input.data)
            : (await provider.update(input.contactId, input.expectedRevision, input.data), input.contactId);
          assertCurrent();
          await journal.append(key, { contactId, status: 'write-sent' });
          const current = (await provider.get(contactId)).contact;
          if (!sameData(input.data, current.data)) fail('contacts-readback-mismatch');
          return { contact: current, contactId };
        });
        await journal.append(key, { ...result, status: 'complete', checkedAt: checkedAt() });
      } catch (error) {
        await journal.append(key, { status: error.code === 'contacts-conflict' ? 'conflict' : 'uncertain',
          error: safeCode(error), checkedAt: checkedAt() });
      }
      const finalRecord = await journal.read(key);
      if (effectKeyValue) await effects.settle(effectKeyValue,
        finalRecord.status === 'complete' ? 'succeeded' : 'unknown', {
          externalRef: finalRecord.contactId || input.contactId || null,
          ...(finalRecord.status === 'complete' ? {} : { lastError: 'Contact mutation outcome was not confirmed' }),
        });
      return receipt(finalRecord);
    });
  }
  return { execute, accounts: publicAccounts };
}
function safeCode(error) {
  return /^contacts-[a-z-]+$/.test(error?.code || '') ? error.code : 'contacts-operation-unconfirmed';
}
function receipt(record) {
  const { intent, source, data, decisions, ...output } = record;
  return { ...output, confirmed: record.status === 'complete',
    ...(record.status !== 'complete' ? { message: 'Not completed. Do not retry this write. Read the source and destination and reconcile the existing request ID.' } : {}) };
}
function createContactsRouter({ accounts, onError = () => {}, authorize, resolveAuthority, service, ...options } = {}) {
  const router = require('express').Router();
  const { requireAuth, evaluateSession } = require('./sessionGuard');
  const contacts = service || createContactsService({ accounts, ...options });
  if (!resolveAuthority) router.use(requireAuth);
  router.post('/', async (req, res) => {
    res.set({ 'Cache-Control': 'no-store, private', Vary: 'Cookie' });
    const controller = new AbortController();
    const close = () => { if (!res.writableEnded) controller.abort(); };
    res.on('close', close);
    try {
      const authority = resolveAuthority ? await resolveAuthority(req) : null;
      if (resolveAuthority && (!authority || typeof authority.ownerId !== 'string' || !authority.ownerId.trim()
        || authority.ownerId.length > 256 || /[\x00-\x1f\x7f]/.test(authority.ownerId)
        || typeof authority.assertCurrent !== 'function')) fail('contacts-authority-required');
      validateRequest(req.body);
      const assertCurrent = (effect = req.body) => {
        controller.signal.throwIfAborted();
        if (resolveAuthority) {
          if (authority.assertCurrent(effect) !== true
            || authorize && authorize(req, effect, authority.ownerId) !== true) fail('contacts-authority-required');
        } else if (evaluateSession(req) !== 'ok' || typeof authorize !== 'function'
          || authorize(req, effect) !== true) fail('contacts-authority-required');
      };
      assertCurrent();
      const result = await contacts.execute(req.body, { signal: controller.signal, assertCurrent, ownerId: authority?.ownerId });
      assertCurrent();
      res.json(result);
    } catch (error) {
      const code = safeCode(error);
      onError({ operation: req.body?.operation, code });
      if (!controller.signal.aborted) res.status(code === 'contacts-authority-required' ? 403
        : code.includes('conflict') || code.includes('reused') ? 409
          : /invalid|unsupported|not-authorized|required|expired/.test(code) ? 400 : 502).json({
        code, message: code === 'contacts-conflict' ? 'The contact changed. Refresh before editing; your draft is retained.'
          : 'Contacts request was not confirmed. Inspect the existing request before retrying any write.',
      });
    } finally { res.off('close', close); }
  });
  router.contactsService = contacts;
  return router;
}
module.exports = { createContactsRouter, createContactsService, createContactsJournal, sameData };
