'use strict';

const { createHash, randomUUID } = require('node:crypto');
const express = require('express');
const { validateEvent } = require('./communicationCalendar');
const { argsHash, effectKey } = require('../integrations/openclaw/snfx-calls/effect-key.cjs');

const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const identifier = value => typeof value === 'string' && value.length > 0 && value.length <= 2048
  && !/[\u0000-\u001f]/.test(value);
const sessionHash = request => createHash('sha256').update(request.sessionID).digest('hex');
const fail = (code, status) => { throw Object.assign(new Error(code), { code, status }); };

function createFrostWidgetCalendarApprovalRouter({ service, receipts, enabled, onError = () => {} }) {
  const router = express.Router();
  const reviews = new Map();
  router.use((_req, res, next) => { res.set({ 'Cache-Control': 'no-store, private', Vary: 'Cookie' }); next(); });

  async function current(input, actionId) {
    if (!enabled()) fail('widget-approval-unavailable', 503);
    const listing = await service.execute({ operation: 'calendars', accountId: input.accountId });
    if (listing?.source !== 'athena-communication-calendar' || listing.operation !== 'calendars'
        || listing.accountId !== input.accountId || listing.complete !== true
        || !['apple', 'google', 'microsoft'].includes(listing.provider) || !Array.isArray(listing.calendars)) {
      fail('widget-calendar-unavailable', 503);
    }
    const matches = listing.calendars.filter(item => item.id === input.calendarId);
    if (matches.length !== 1 || matches[0].canEdit !== true || typeof matches[0].name !== 'string') {
      fail('widget-calendar-conflict', 409);
    }
    let existing = null;
    if (input.operation !== 'create') {
      const read = await service.execute({ operation: 'event', accountId: input.accountId,
        calendarId: input.calendarId, eventId: input.eventId });
      if (read?.source !== listing.source || read.provider !== listing.provider
          || read.accountId !== input.accountId || read.operation !== 'event' || read.complete !== true
          || read.event?.id !== input.eventId || read.event.revision !== input.revision || read.event.canEdit !== true) {
        fail('widget-calendar-conflict', 409);
      }
      existing = read.event;
    }
    const guardArgs = { accountId: input.accountId, provider: listing.provider, calendarId: input.calendarId,
      operation: input.operation, eventId: input.eventId || null, event: input.event || null };
    const args = { ...guardArgs, revision: input.revision || null };
    const action = { actionId, idempotencyKey: effectKey({ taskId: actionId, step: `calendar.${input.operation}`, args }),
      taskId: input.eventId || input.calendarId, tool: `calendar.${input.operation}`, args, guardArgs };
    return { action, origin: { widget: 'calendar', conversationId: null },
      calendar: { id: input.calendarId, name: matches[0].name }, existing };
  }

  router.post('/review', async (req, res) => {
    try {
      const input = req.body;
      if (!input || typeof input !== 'object' || Array.isArray(input)
          || Object.keys(input).some(key => !['operation', 'accountId', 'calendarId', 'eventId', 'revision', 'event'].includes(key))
          || !['create', 'update', 'delete'].includes(input.operation)
          || !identifier(input.accountId) || !identifier(input.calendarId)
          || (input.operation === 'create' ? input.eventId !== undefined || input.revision !== undefined
            : !identifier(input.eventId) || !identifier(input.revision))
          || (input.operation === 'delete' ? input.event !== undefined : !input.event)) fail('invalid-widget-review', 400);
      if (input.operation !== 'delete') {
        try { validateEvent(input.event); } catch { fail('invalid-widget-review', 400); }
      }
      await receipts.authorize(req);
      const session = sessionHash(req), actionId = randomUUID();
      const safeInput = JSON.parse(JSON.stringify(input));
      const review = await current(safeInput, actionId);
      await receipts.authorize(req);
      if (session !== sessionHash(req) || !enabled()) fail('widget-owner-required', 403);
      const now = Date.now();
      for (const [id, row] of reviews) if (row.expiresAt <= now) reviews.delete(id);
      if (reviews.size >= 256) fail('widget-approval-unavailable', 503);
      const reviewId = randomUUID();
      reviews.set(reviewId, { session, input: safeInput, actionId, hash: argsHash(review), expiresAt: now + 120000 });
      res.json({ reviewId, ...review, language: null, receiptExecutionAvailable: false });
    } catch (error) {
      const code = error.status && error.code ? error.code
        : error.code === 'widget-owner-required' ? error.code : 'widget-review-unavailable';
      onError({ code });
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
      if (review.session !== sessionHash(req)) fail('widget-owner-required', 403);
      reviews.delete(req.body.reviewId);
      await receipts.authorize(req);
      const latest = await current(review.input, review.actionId);
      if (review.expiresAt <= Date.now() || argsHash(latest) !== review.hash || !enabled()) {
        fail('widget-review-conflict', 409);
      }
      const receipt = await receipts.issue(req, latest.action, latest.origin,
        { expectedSessionHash: review.session, notAfter: review.expiresAt });
      res.json({ receipt, receiptExecutionAvailable: false });
    } catch (error) {
      const code = error.status && error.code ? error.code
        : error.code === 'widget-owner-required' ? error.code : 'widget-decision-unavailable';
      onError({ code });
      res.status(error.status || (code === 'widget-owner-required' ? 403 : 503)).json({ code });
    }
  });
  return router;
}

module.exports = { createFrostWidgetCalendarApprovalRouter };
