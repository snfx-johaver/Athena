'use strict';

const { createHash, randomUUID } = require('node:crypto');
const express = require('express');
const { validateEvent } = require('./communicationCalendar');
const { resolveConversationResponseLanguage } = require('./responseLanguage');
const { argsHash, effectKey } = require('../integrations/openclaw/snfx-calls/effect-key.cjs');

const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const OWNER_TEST_CALENDAR_NAME = 'Haverkort - Family Calendar';
const OWNER_TEST_EVENT_FIELDS = new Set(['summary', 'description', 'location', 'start', 'end']);
const identifier = value => typeof value === 'string' && value.length > 0 && value.length <= 2048
  && !/[\u0000-\u001f]/.test(value);
const sessionHash = request => createHash('sha256').update(request.sessionID).digest('hex');
const fail = (code, status) => { throw Object.assign(new Error(code), { code, status }); };
const stale = () => {
  throw Object.assign(new Error('widget-owner-required'), { code: 'widget-owner-required', status: 403,
    ownerReason: 'session-stale' });
};

function ownerTestWritePlanEligible(input, reviewSource) {
  const write = reviewSource?.write;
  const update = input.operation === 'update';
  const headers = update ? { 'If-Match': input.revision } : {};
  const bodyFields = ['subject', 'body', 'location', 'isAllDay', 'start', 'end'];
  return reviewSource?.mutationScope === 'event' && write?.origin === 'https://graph.microsoft.com'
    && write.method === (update ? 'PATCH' : 'POST')
    && write.path === `/v1.0/me/calendars/${encodeURIComponent(input.calendarId)}/events`
      + (update ? `/${encodeURIComponent(input.eventId)}` : '')
    && JSON.stringify(write.headers) === JSON.stringify(headers)
    && write.body && typeof write.body === 'object' && !Array.isArray(write.body)
    && Object.keys(write.body).length === bodyFields.length
    && bodyFields.every(key => Object.hasOwn(write.body, key))
    && !Object.hasOwn(write.body, 'attendees') && !Object.hasOwn(write.body, 'recurrence')
    && write.body.subject === input.event.summary;
}

function ownerTestCalendarEligible(input, provider, calendar, reviewSource, target) {
  if (!target || !identifier(target.accountId) || !identifier(target.calendarId) || !identifier(target.name)
      || input.accountId !== target.accountId || input.calendarId !== target.calendarId
      || target.name !== OWNER_TEST_CALENDAR_NAME || provider !== 'microsoft'
      || calendar.id !== target.calendarId || calendar.name !== OWNER_TEST_CALENDAR_NAME
      || !['create', 'update'].includes(input.operation)
      || !input.event || typeof input.event !== 'object' || Array.isArray(input.event)
      || Object.keys(input.event).some(key => !OWNER_TEST_EVENT_FIELDS.has(key))
      || input.event.summary !== 'FROST TEST - delete me'
      || !ownerTestWritePlanEligible(input, reviewSource)) return false;
  if (input.operation === 'create') return reviewSource?.format === 'microsoft-create-v1';
  const event = reviewSource?.event;
  return reviewSource?.format === 'microsoft-event-v1' && reviewSource.mutationScope === 'event'
    && event?.id === input.eventId && event.subject === 'FROST TEST - delete me'
    && (event['@odata.etag'] || event.etag) === input.revision
    && event.type === 'singleInstance' && event.seriesMasterId === null && event.recurrence === null
    && event.isOrganizer === true && event.hideAttendees === false && event.isOnlineMeeting === false
    && event.hasAttachments === false && Array.isArray(event.locations)
    && identifier(event.organizer?.emailAddress?.address)
    && Array.isArray(event.attendees) && event.attendees.length === 0;
}

function validateInput(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)
      || Object.keys(input).some(key => !['conversationId', 'operation', 'accountId', 'calendarId', 'eventId', 'revision', 'event'].includes(key))
      || !UUID.test(input.conversationId || '')
      || !['create', 'update', 'delete'].includes(input.operation)
      || !identifier(input.accountId) || !identifier(input.calendarId)
      || (input.operation === 'create' ? input.eventId !== undefined || input.revision !== undefined
        : !identifier(input.eventId) || !identifier(input.revision))
      || (input.operation === 'delete' ? input.event !== undefined : !input.event)) fail('invalid-widget-review', 400);
  if (input.operation !== 'delete') {
    try { validateEvent(input.event); } catch { fail('invalid-widget-review', 400); }
  }
}

function createFrostWidgetCalendarApprovalRouter({
  service, receipts, enabled, readConversation, dispatchEnabled = () => false,
  ownerTestTarget = () => null, onError = () => {},
}) {
  const router = express.Router();
  const reviews = new Map();
  router.use((_req, res, next) => { res.set({ 'Cache-Control': 'no-store, private', Vary: 'Cookie' }); next(); });
  const canExecute = (input, provider, calendar, reviewSource, language) => dispatchEnabled() === true
    && ['en', 'nl'].includes(language)
    && ownerTestCalendarEligible(input, provider, calendar, reviewSource, ownerTestTarget());

  async function conversationContext(request, conversationId) {
    if (typeof readConversation !== 'function') fail('widget-origin-unavailable', 503);
    const history = await readConversation(request.session.username, conversationId, { offset: 0 });
    if (history?.id !== conversationId || !Array.isArray(history.messages)) fail('widget-origin-unavailable', 409);
    const language = await resolveConversationResponseLanguage(request.session.username, conversationId, async () => history);
    const latest = history.messages.filter(message => message?.role === 'user').at(-1);
    const turnRef = identifier(latest?.id) && typeof latest.content === 'string'
      ? argsHash({ id: latest.id, content: latest.content }) : null;
    return { language, turnRef };
  }

  async function current(request, input, actionId, signal, claimedOrigin) {
    if (!enabled()) fail('widget-approval-unavailable', 503);
    const listing = await service.execute({ operation: 'calendars', accountId: input.accountId }, signal);
    if (listing?.source !== 'athena-communication-calendar' || listing.operation !== 'calendars'
        || listing.accountId !== input.accountId || listing.complete !== true
        || !['apple', 'google', 'microsoft'].includes(listing.provider) || !Array.isArray(listing.calendars)) {
      fail('widget-calendar-unavailable', 503);
    }
    const matches = listing.calendars.filter(item => item.id === input.calendarId);
    if (matches.length !== 1 || matches[0].canEdit !== true || typeof matches[0].name !== 'string') {
      fail('widget-calendar-conflict', 409);
    }
    let existing = null, reviewSource = null;
    if (input.operation !== 'create') {
      if (typeof service.reviewEvent !== 'function') fail('widget-review-source-unavailable', 503);
      const read = await service.reviewEvent({ operation: 'event', accountId: input.accountId,
        calendarId: input.calendarId, eventId: input.eventId }, signal);
      const expectedFormat = listing.provider === 'google' ? 'google-event-v1'
        : listing.provider === 'microsoft' && input.operation === 'update' ? 'microsoft-event-v1' : null;
      if (read?.source !== listing.source || read.provider !== listing.provider
          || read.accountId !== input.accountId || read.operation !== 'event' || read.complete !== true
          || read.event?.id !== input.eventId || read.event.revision !== input.revision || read.event.canEdit !== true
          || !expectedFormat || read.reviewSource?.format !== expectedFormat) {
        fail('widget-calendar-conflict', 409);
      }
      existing = read.event;
      reviewSource = read.reviewSource;
    }
    if (listing.provider === 'microsoft' && ['create', 'update'].includes(input.operation)) {
      if (typeof service.microsoftWritePlan !== 'function') fail('widget-review-source-unavailable', 503);
      const write = service.microsoftWritePlan(input);
      reviewSource = input.operation === 'create'
        ? { format: 'microsoft-create-v1', mutationScope: 'event', write }
        : { ...reviewSource, write };
    }
    const guardArgs = { accountId: input.accountId, provider: listing.provider, calendarId: input.calendarId,
      operation: input.operation, eventId: input.eventId || null, event: input.event || null };
    const args = { ...guardArgs, revision: input.revision || null };
    const action = { actionId, idempotencyKey: effectKey({ taskId: actionId, step: `calendar.${input.operation}`, args }),
      taskId: input.eventId || input.calendarId, tool: `calendar.${input.operation}`, args, guardArgs };
    const context = claimedOrigin
      ? { language: claimedOrigin.language, turnRef: claimedOrigin.turnRef }
      : await conversationContext(request, input.conversationId);
    if (!context.turnRef) fail('widget-origin-unavailable', 409);
    const calendar = { id: input.calendarId, name: matches[0].name };
    const reviewHash = argsHash({ calendar, existing, reviewSource });
    const execution = canExecute(input, listing.provider, calendar, reviewSource, context.language);
    return { action, origin: { widget: 'calendar', conversationId: input.conversationId, ...context, reviewHash, execution },
      calendar, existing, reviewSource };
  }

  router.post('/context', async (req, res) => {
    try {
      if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)
          || Object.keys(req.body).length !== 1 || !UUID.test(req.body.conversationId || '')) {
        fail('invalid-widget-context', 400);
      }
      await receipts.authorize(req);
      const session = sessionHash(req);
      if (!enabled()) fail('widget-approval-unavailable', 503);
      const context = await conversationContext(req, req.body.conversationId);
      await receipts.authorize(req);
      if (session !== sessionHash(req)) stale();
      if (!enabled()) fail('widget-owner-required', 403);
      res.json({ conversationId: req.body.conversationId, ...context });
    } catch (error) {
      const code = error.status && error.code ? error.code
        : error.code === 'widget-owner-required' ? error.code : 'widget-context-unavailable';
      onError({ code, reason: error.ownerReason }, req);
      res.status(error.status || (code === 'widget-owner-required' ? 403 : 503)).json({ code });
    }
  });

  router.post('/review', async (req, res) => {
    try {
      const input = req.body;
      validateInput(input);
      await receipts.authorize(req);
      const session = sessionHash(req), actionId = randomUUID();
      const safeInput = JSON.parse(JSON.stringify(input));
      const review = await current(req, safeInput, actionId);
      await receipts.authorize(req);
      if (session !== sessionHash(req)) stale();
      if (!enabled()) fail('widget-owner-required', 403);
      const now = Date.now();
      for (const [id, row] of reviews) if (row.expiresAt <= now) reviews.delete(id);
      if (reviews.size >= 256) fail('widget-approval-unavailable', 503);
      const reviewId = randomUUID();
      reviews.set(reviewId, { session, input: safeInput, actionId, hash: argsHash(review), expiresAt: now + 120000 });
      res.json({ reviewId, ...review, language: review.origin.language, receiptExecutionAvailable: review.origin.execution });
    } catch (error) {
      const code = error.status && error.code ? error.code
        : error.code === 'widget-owner-required' ? error.code : 'widget-review-unavailable';
      onError({ code, reason: error.ownerReason }, req);
      res.status(error.status || (code === 'widget-owner-required' ? 403 : 503)).json({ code });
    }
  });

  router.post('/decision', async (req, res) => {
    try {
      if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)
          || Object.keys(req.body).length !== 1 || !UUID.test(req.body.reviewId || '')) fail('invalid-widget-decision', 400);
      const review = reviews.get(req.body.reviewId);
      if (!review || review.expiresAt <= Date.now()) {
        reviews.delete(req.body.reviewId);
        fail('widget-review-unavailable', 409);
      }
      if (review.session !== sessionHash(req)) stale();
      reviews.delete(req.body.reviewId);
      await receipts.authorize(req);
      const latest = await current(req, review.input, review.actionId);
      if (review.expiresAt <= Date.now() || argsHash(latest) !== review.hash || !enabled() || !latest.origin.execution) {
        fail('widget-review-conflict', 409);
      }
      const receipt = await receipts.issue(req, latest.action, latest.origin,
        { expectedSessionHash: review.session, notAfter: review.expiresAt });
      if (!canExecute(review.input, latest.action.args.provider, latest.calendar, latest.reviewSource, latest.origin.language)) {
        fail('widget-review-conflict', 409);
      }
      res.json({ receipt, receiptExecutionAvailable: latest.origin.execution });
    } catch (error) {
      const code = error.status && error.code ? error.code
        : error.code === 'widget-owner-required' ? error.code : 'widget-decision-unavailable';
      onError({ code, reason: error.ownerReason }, req);
      res.status(error.status || (code === 'widget-owner-required' ? 403 : 503)).json({ code });
    }
  });

  router.post('/dispatch', async (req, res) => {
    const controller = new AbortController();
    const abort = () => controller.abort();
    const close = () => { if (!res.writableEnded) abort(); };
    req.once('aborted', abort);
    res.once('close', close);
    try {
      const body = req.body;
      if (!body || typeof body !== 'object' || Array.isArray(body)
          || !UUID.test(body.actionId || '') || !body.receipt) fail('invalid-widget-dispatch', 400);
      const { actionId, receipt, origin, ...input } = body;
      validateInput(input);
      if (!origin || typeof origin !== 'object' || Array.isArray(origin)
          || Object.keys(origin).length !== 6 || origin.widget !== 'calendar' || origin.execution !== true
          || origin.conversationId !== input.conversationId
          || !/^[a-f0-9]{64}$/.test(origin.turnRef || '')
          || !/^[a-f0-9]{64}$/.test(origin.reviewHash || '')
          || !['en', 'nl', null].includes(origin.language)) fail('invalid-widget-dispatch', 400);
      await receipts.authorize(req);
      if (!dispatchEnabled()) fail('widget-dispatch-unavailable', 503);
      // The effect-claim transaction authenticates this untrusted provenance against the receipt.
      const review = await current(req, input, actionId, controller.signal, origin);
      if (review.origin.reviewHash !== origin.reviewHash || !review.origin.execution) fail('widget-review-conflict', 409);
      controller.signal.throwIfAborted();
      if (!enabled() || !canExecute(input, review.action.args.provider, review.calendar, review.reviewSource, review.origin.language)) {
        fail('widget-approval-unavailable', 503);
      }
      const assertCurrent = () => {
        controller.signal.throwIfAborted();
        if (!enabled() || !canExecute(input, review.action.args.provider, review.calendar, review.reviewSource, review.origin.language)) {
          fail('widget-approval-unavailable', 503);
        }
      };
      const providerInput = { ...input };
      delete providerInput.conversationId;
      const result = await service.execute({ ...providerInput, actionId, confirmed: true }, controller.signal,
        { request: req, receipt, origin: review.origin, assertCurrent });
      if (result?.verified !== true) fail('widget-dispatch-unconfirmed', 502);
      res.json({ source: 'frost-widget-calendar', result });
    } catch (error) {
      const conflict = ['widget-receipt-unavailable', 'frost-effect-conflict', 'frost-effect-unresolved',
        'frost-effect-unknown', 'frost-effect-already-attempted', 'frost-effect-in-progress'].includes(error.code);
      const code = error.status && error.code ? error.code : error.code === 'widget-owner-required'
        ? error.code : conflict ? error.code : 'widget-dispatch-unconfirmed';
      onError({ code, reason: error.ownerReason }, req);
      if (!res.headersSent) res.status(error.status || (code === 'widget-owner-required' ? 403 : conflict ? 409 : 502)).json({ code });
    } finally {
      req.removeListener('aborted', abort);
      res.removeListener('close', close);
    }
  });
  return router;
}

module.exports = { createFrostWidgetCalendarApprovalRouter, ownerTestCalendarEligible };
