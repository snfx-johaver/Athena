'use strict';

const { createHash, randomUUID } = require('node:crypto');
const express = require('express');
const { requireAuth } = require('./sessionGuard');
const { createMailProviders } = require('./communicationMailProviders');
const { beginFrostEffectAttempt, effectKey } = require('./frostEffects');

const MAX_ATTACHMENT = 2 * 1024 * 1024;
const MAX_BODY = 256 * 1024;
const fail = (code, status = 400) => { throw Object.assign(new Error(code), { code, status }); };
const text = (value, max, empty = false) => typeof value === 'string' && value.length <= max
  && (empty || value.length > 0) && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value);
const identifier = value => text(value, 2048) && !/[\r\n]/.test(value);
const address = value => text(value, 254) && /^[^\s<>(),;:"\\]+@[a-z0-9.-]+\.[a-z]{2,63}$/i.test(value);
const READS = new Set(['accounts', 'folders', 'list', 'read', 'attachment', 'invitation']);
const MUTATIONS = new Set(['saveDraft', 'mark', 'move', 'flag', 'folderCreate', 'folderRename',
  'folderMove', 'folderDelete', 'rsvp', 'send']);
const OPERATIONS = [...READS, 'saveDraft', 'mark', 'move', 'flag', 'folderCreate', 'folderRename',
  'folderMove', 'folderDelete', 'rsvp', 'review', 'send'];

function validateDraft(draft) {
  if (!draft || typeof draft !== 'object' || Array.isArray(draft)
      || Object.keys(draft).some(key => !['to', 'cc', 'bcc', 'subject', 'text', 'attachments', 'draftId',
        'mode', 'messageId', 'folderId', 'inReplyTo'].includes(key))) fail('invalid-mail-draft');
  for (const key of ['to', 'cc', 'bcc']) {
    if (!Array.isArray(draft[key]) || draft[key].length > 50 || draft[key].some(value => !address(value))) fail('invalid-mail-recipient');
  }
  if (draft.to.length + draft.cc.length + draft.bcc.length > 50
      || !text(draft.subject, 998, true) || /[\r\n]/.test(draft.subject)
      || !text(draft.text, MAX_BODY, true) || Buffer.byteLength(draft.text) > MAX_BODY) fail('invalid-mail-draft');
  if (!['new', 'reply', 'replyAll', 'forward'].includes(draft.mode)) fail('invalid-mail-draft-mode');
  if (draft.mode !== 'new' && !identifier(draft.messageId)) fail('mail-original-required');
  for (const key of ['draftId', 'folderId']) if (draft[key] !== undefined && !identifier(draft[key])) fail('invalid-mail-id');
  if (draft.inReplyTo !== undefined && (!text(draft.inReplyTo, 998)
      || !/^<[^<>\s]+@[^<>\s]+>$/.test(draft.inReplyTo))) fail('invalid-mail-reply-header');
  if (!Array.isArray(draft.attachments) || draft.attachments.length > 5) fail('invalid-mail-attachments');
  let total = 0;
  for (const file of draft.attachments) {
    if (!file || Object.keys(file).some(key => !['name', 'contentType', 'content'].includes(key))
        || !text(file.name, 200) || /[\r\n/\\]/.test(file.name)
        || !/^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+$/i.test(file.contentType || '')
        || typeof file.content !== 'string' || file.content.length > Math.ceil(MAX_ATTACHMENT / 3) * 4
        || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(file.content)) {
      fail('invalid-mail-attachment');
    }
    total += Buffer.from(file.content, 'base64').length;
  }
  if (total > MAX_ATTACHMENT) fail('mail-attachments-too-large', 413);
  return draft;
}

function validateMailRequest(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input) || !OPERATIONS.includes(input.operation)) fail('invalid-mail-operation');
  const allowed = {
    accounts: [], folders: ['folderId', 'cursor'], list: ['folderId', 'cursor', 'query', 'unread', 'sort'],
    read: ['messageId', 'folderId', 'draftId'], attachment: ['messageId', 'folderId', 'attachmentId'],
    saveDraft: ['draft', 'actionId'], review: ['draft'], send: ['reviewId'],
    mark: ['messageId', 'folderId', 'unread', 'actionId'], move: ['messageId', 'folderId', 'destination', 'actionId'],
    flag: ['messageId', 'folderId', 'flagged', 'actionId'],
    folderCreate: ['folderId', 'name', 'actionId'], folderRename: ['folderId', 'name', 'actionId'],
    folderMove: ['folderId', 'destination', 'actionId'], folderDelete: ['folderId', 'actionId'],
    invitation: ['messageId'], rsvp: ['messageId', 'response', 'revision', 'confirmed', 'actionId'],
  }[input.operation];
  if (Object.keys(input).some(key => !['operation', ...(input.operation === 'accounts' ? [] : ['accountId']), ...allowed].includes(key))) fail('invalid-mail-request');
  if (input.operation !== 'accounts' && !identifier(input.accountId)) fail('invalid-mail-account');
  for (const key of ['folderId', 'messageId', 'draftId', 'attachmentId', 'destination']) {
    if (input[key] !== undefined && !identifier(input[key])) fail('invalid-mail-id');
  }
  if (['read', 'attachment', 'mark', 'move', 'flag', 'invitation', 'rsvp'].includes(input.operation) && !identifier(input.messageId)) fail('invalid-mail-id');
  if (['folderRename', 'folderMove', 'folderDelete'].includes(input.operation) && !identifier(input.folderId)) fail('invalid-mail-id');
  if (['folderCreate', 'folderRename'].includes(input.operation)
      && (!text(input.name, 200) || !input.name.trim() || /[\r\n/\\]/.test(input.name))) fail('invalid-mail-folder-name');
  if (input.operation === 'folderMove' && (!identifier(input.destination) || input.destination === input.folderId)) fail('invalid-mail-destination');
  if (input.operation === 'flag' && typeof input.flagged !== 'boolean') fail('invalid-mail-flag');
  if (input.operation === 'rsvp' && (!['accept', 'tentativelyAccept', 'decline'].includes(input.response)
      || input.confirmed !== true || !text(input.revision, 2048) || !/^(?:W\/)?"[^"\r\n]+"$/.test(input.revision))) fail('invalid-mail-rsvp');
  if (input.actionId !== undefined && !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(input.actionId)) fail('invalid-mail-action');
  if (['saveDraft', 'mark', 'move', 'flag', 'folderCreate', 'folderRename', 'folderMove', 'folderDelete']
      .includes(input.operation) && !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(input.actionId || '')) {
    fail('mail-action-required');
  }
  if (input.operation === 'attachment' && !identifier(input.attachmentId)) fail('invalid-mail-id');
  if (input.operation === 'move' && !identifier(input.destination)) fail('invalid-mail-destination');
  if (input.operation === 'mark' && typeof input.unread !== 'boolean'
      || input.unread !== undefined && typeof input.unread !== 'boolean') fail('invalid-mail-filter');
  if (input.query !== undefined && (!text(input.query, 500, true) || /[\r\n]/.test(input.query))) fail('invalid-mail-search');
  if (input.cursor !== undefined && (!text(input.cursor, 16000) || /[\r\n]/.test(input.cursor))) fail('invalid-mail-cursor');
  if (input.sort !== undefined && !['newest', 'oldest'].includes(input.sort)) fail('invalid-mail-sort');
  if (['review', 'saveDraft'].includes(input.operation)) validateDraft(input.draft);
  if (input.operation === 'send' && !/^[a-f0-9-]{36}$/.test(input.reviewId || '')) fail('invalid-mail-review');
  return input;
}

function createMailService({ accounts, providers = createMailProviders(), effects = null, now = Date.now } = {}) {
  if (!accounts?.list || !accounts?.withAccount) throw new Error('mail-accounts-service-required');
  const reviews = new Map();
  const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
  async function execute(input, context = {}) {
    validateMailRequest(input);
    const assertCurrent = context.assertCurrent || (() => context.signal?.throwIfAborted());
    assertCurrent();
    const base = { source: 'communication-mail', operation: input.operation };
    if (input.operation === 'accounts') {
      const available = await accounts.list();
      const entries = Array.isArray(available) ? available : available.accounts;
      if (!Array.isArray(entries)) fail('invalid-mail-accounts', 502);
      const eligible = entries.filter(item => item.capabilities?.mail === true
        || item.capabilities?.mail?.read === true || Array.isArray(item.capabilities) && item.capabilities.includes('mail'))
        .filter(item => providers[item.provider]);
      const connected = [];
      for (const item of eligible) {
        try {
          const identity = await accounts.withAccount(item.id, 'mail', account =>
            providers[item.provider].execute({ operation: 'identity' }, account, { ...context, assertCurrent }));
          assertCurrent();
          const calendar = item.capabilities?.calendar === true || item.capabilities?.calendar?.read === true
            || Array.isArray(item.capabilities) && item.capabilities.includes('calendar');
          const capabilities = { ...providers[item.provider].capabilities };
          if (capabilities.invitation && !calendar) { capabilities.invitation = false; capabilities.rsvp = false; }
          connected.push({ id: item.id, provider: item.provider, label: item.label,
            address: identity.address, capabilities });
        } catch {
          connected.push({ id: item.id, provider: item.provider, label: item.label, capabilities: {},
            notice: 'Account identity could not be verified. Reconnect or check the provider.' });
        }
      }
      assertCurrent();
      return { ...base, accounts: connected };
    }
    return accounts.withAccount(input.accountId, 'mail', async account => {
      const provider = providers[account.provider];
      if (!provider) fail('mail-provider-unavailable', 409);
      assertCurrent();
      const capability = { review: 'send', saveDraft: 'draft', mark: 'readState', attachment: 'attachments',
        folderCreate: 'folderEdit', folderRename: 'folderEdit', folderDelete: 'folderEdit' }[input.operation] || input.operation;
      if (provider.capabilities[capability] !== true) fail('mail-capability-unavailable', 409);
      const call = (operation, request) => provider.execute({ ...request, operation }, account, { ...context, assertCurrent });
      if (['invitation', 'rsvp'].includes(input.operation)) {
        if (input.operation === 'rsvp' && effects && !input.actionId) fail('mail-action-required');
        return accounts.withAccount(input.accountId, 'calendar', async calendarAccount => {
          assertCurrent();
          const args = { accountId: input.accountId, messageId: input.messageId, response: input.response,
            revision: input.revision };
          const guardArgs = { accountId: input.accountId, messageId: input.messageId, response: input.response };
          const key = input.operation === 'rsvp' && effects
            ? effectKey({ taskId: input.actionId, step: 'mail.rsvp', args }) : null;
          if (key) {
            await beginFrostEffectAttempt(effects, { actionId: input.actionId, taskId: input.messageId,
              tool: 'mail.rsvp', args, guardArgs });
          }
          let result;
          try {
            result = await provider.execute(input, calendarAccount, { ...context, assertCurrent });
            assertCurrent();
          } catch (error) {
            if (key) await effects.settle(key, 'unknown', { lastError: 'Invitation response was not confirmed' });
            if (input.operation === 'rsvp') fail('mail-write-unconfirmed-do-not-retry', 502);
            throw error;
          }
          if (key && result?.accepted !== true) {
            await effects.settle(key, 'unknown', { lastError: 'Invitation response readback was not confirmed' });
            fail('mail-write-unconfirmed-do-not-retry', 502);
          }
          if (key) await effects.settle(key, 'succeeded', { externalRef: input.messageId });
          return { ...base, ...result };
        });
      }
      if (input.operation === 'review') {
        if (!context.owner) fail('mail-review-owner-required', 403);
        if (!input.draft.to.length && !input.draft.cc.length && !input.draft.bcc.length) fail('mail-recipient-required');
        for (const [key, value] of reviews) if (value.expiresAt <= now()) reviews.delete(key);
        if (reviews.size >= 100) fail('mail-review-limit', 429);
        const draft = structuredClone(input.draft);
        const identity = await call('identity', {});
        if (!address(identity.address)) fail('mail-sender-unavailable', 409);
        const reviewId = randomUUID();
        const revision = digest(account);
        reviews.set(reviewId, { draft, accountId: input.accountId, revision, owner: context.owner, expiresAt: now() + 300000 });
        return { ...base, reviewId, draft, from: identity.address, expiresAt: new Date(now() + 300000).toISOString() };
      }
      if (input.operation === 'send') {
        const review = reviews.get(input.reviewId);
        if (!review || review.owner !== context.owner || review.accountId !== input.accountId
            || review.expiresAt <= now() || review.revision !== digest(account)) fail('mail-review-expired', 409);
        assertCurrent();
        // Consume before dispatch. A timeout, disconnect or process restart can never replay this approval.
        reviews.delete(input.reviewId);
        const effectArgs = { accountId: input.accountId, draft: review.draft };
        const key = effects ? effectKey({
          taskId: input.reviewId,
          step: 'mail.send',
          args: effectArgs,
        }) : null;
        let attempted = false;
        try {
          if (effects) {
            await beginFrostEffectAttempt(effects, { actionId: input.reviewId,
              taskId: context.owner || 'mail', tool: 'mail.send', args: effectArgs, guardArgs: effectArgs });
            attempted = true;
          }
          const result = await call('send', { draft: review.draft });
          assertCurrent();
          if (effects) await effects.settle(key, 'succeeded', {
            externalRef: result.messageId || result.id || result.internetMessageId || null,
          });
          return { ...base, ...result, accepted: true };
        } catch (error) {
          if (error.code?.startsWith('frost-effect-')) throw error;
          if (effects && attempted) {
            await effects.settle(key, 'unknown', {
              lastError: 'Mail dispatch outcome was not confirmed',
            });
          }
          fail('mail-write-unconfirmed-do-not-retry', 502);
        }
      }
      if (effects && MUTATIONS.has(input.operation)) {
        if (input.operation !== 'send' && input.operation !== 'rsvp'
            && !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(input.actionId || '')) fail('mail-action-required');
        const resourceId = input.messageId || input.folderId || input.draft?.draftId
          || input.draft?.messageId || (input.operation.startsWith('folder') ? 'folder-collection' : 'draft-collection');
        const args = { accountId: input.accountId, ...input };
        const key = await beginFrostEffectAttempt(effects, {
          actionId: input.actionId,
          taskId: `mail:${input.accountId}:${resourceId}`,
          tool: 'mail.mutate',
          args,
          guardArgs: { accountId: input.accountId, resourceId },
        });
        let result;
        try {
          result = await call(input.operation, input);
          assertCurrent();
        } catch (error) {
          await effects.settle(key, 'unknown', { lastError: 'Mail mutation outcome was not confirmed' });
          fail('mail-write-unconfirmed-do-not-retry', 502);
        }
        await effects.settle(key, 'succeeded', {
          externalRef: result?.messageId || result?.draftId || result?.folderId || result?.id || null,
        });
        return { ...base, ...result };
      }
      try {
        const result = await call(input.operation, input);
        assertCurrent();
        return { ...base, ...result };
      } catch (error) {
        if (!READS.has(input.operation)) fail('mail-write-unconfirmed-do-not-retry', 502);
        throw error;
      }
    });
  }
  return { execute };
}

function createMailRouter({ accounts, service = createMailService({ accounts }), onError = () => {}, owner } = {}) {
  if (owner !== undefined && typeof owner !== 'function') throw new TypeError('mail-owner-resolver-required');
  const resolveOwner = owner || (req => req.session.username);
  const router = express.Router();
  if (owner === undefined) router.use(requireAuth);
  router.use((_req, res, next) => { res.set({ 'Cache-Control': 'no-store, private', Vary: 'Cookie' }); next(); });
  router.post('/', async (req, res) => {
    const controller = new AbortController();
    const disconnected = () => { if (!res.writableEnded) controller.abort(); };
    res.on('close', disconnected);
    try {
      const actor = await resolveOwner(req);
      if (!text(actor, 254) || !actor.trim() || /[\r\n]/.test(actor)) fail('mail-owner-required', 401);
      const result = await service.execute(req.body, { owner: actor, signal: controller.signal });
      res.json(result);
    } catch (error) {
      const code = /^[a-z][a-z-]{2,80}$/.test(error.code || '') ? error.code : 'mail-operation-unavailable';
      onError({ code, operation: req.body?.operation });
      const effectLocked = code.startsWith('frost-effect-');
      res.status(error.status || (effectLocked ? 409 : 502)).json({ code, message: effectLocked
        ? 'This effect is already attempted or unresolved. Do not retry; reconcile the existing action.'
        : code === 'mail-write-unconfirmed-do-not-retry'
        ? 'The write could not be confirmed. Check the provider before another attempt; do not resend.'
        : code === 'mail-review-expired' ? 'Review expired or account changed. Review the exact message again.'
          : 'Email operation unavailable. Check your connected account and permission settings.' });
    } finally { res.off('close', disconnected); }
  });
  return router;
}

module.exports = { createMailRouter, createMailService, validateMailRequest, validateDraft,
  MAX_ATTACHMENT, MAX_BODY, fail, text, identifier };
