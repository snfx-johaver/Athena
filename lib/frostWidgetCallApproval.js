'use strict';

const { createHash, randomUUID } = require('node:crypto');
const { nativeConversationBinding } = require('./nativeAgentMode');
const { projectCallReceipt } = require('./frostCalls');
const { UUID, validateRequest, toBrief } = require('../integrations/openclaw/snfx-calls/request.cjs');
const { argsHash, effectKey } = require('../integrations/openclaw/snfx-calls/effect-key.cjs');

const fail = (code, status) => { throw Object.assign(new Error(code), { code, status }); };
const sessionHash = request => createHash('sha256').update(request.sessionID).digest('hex');

function createFrostWidgetCallApprovalRouter({ connect, readConversation, enabled, receipts, resolveLanguage, onError = () => {} }) {
  const router = require('express').Router();
  const reviews = new Map();
  router.use((_req, res, next) => { res.set({ 'Cache-Control': 'no-store, private', Vary: 'Cookie' }); next(); });

  async function current(request, input) {
    if (!enabled()) fail('widget-approval-unavailable', 503);
    const binding = await nativeConversationBinding(input.conversationId, request.session.username, readConversation);
    if (binding.error || binding.conversation.provider !== 'openclaw') fail('widget-origin-unavailable', 409);
    const gateway = await connect();
    try {
      if (!gateway.methods.includes('snfx.calls.execute')) fail('widget-approval-unavailable', 503);
      const described = (await gateway.request('sessions.describe', {
        key: binding.sessionKey, agentId: binding.agentId || 'frost',
      }, 15000))?.session;
      if (described?.key !== binding.sessionKey || !described.sessionId || described.archived
          || binding.sessionId && binding.sessionId !== described.sessionId) fail('widget-origin-unavailable', 409);
      const nativeSession = { agentId: binding.agentId || 'frost', sessionKey: binding.sessionKey,
        sessionId: described.sessionId };
      const result = projectCallReceipt('detail', await gateway.request('snfx.calls.execute', {
        identity: nativeSession, operation: 'detail', id: input.id,
      }, 90000));
      if (result.operation !== 'detail' || result.id !== input.id || result.revision !== input.revision
          || result.phase !== 'prepared' || result.terminal || result.callId || result.ledger) {
        fail('widget-review-conflict', 409);
      }
      const ending = await nativeConversationBinding(input.conversationId, request.session.username, readConversation);
      if (ending.error || ending.conversation.provider !== 'openclaw' || ending.sessionKey !== binding.sessionKey
          || (ending.agentId || 'frost') !== nativeSession.agentId || ending.sessionId !== binding.sessionId) {
        fail('widget-origin-unavailable', 409);
      }
      const confirmed = (await gateway.request('sessions.describe', {
        key: nativeSession.sessionKey, agentId: nativeSession.agentId,
      }, 15000))?.session;
      if (confirmed?.key !== nativeSession.sessionKey || confirmed.sessionId !== nativeSession.sessionId || confirmed.archived) {
        fail('widget-origin-unavailable', 409);
      }
      const brief = validateRequest(result.request);
      const args = { to: brief.telephoneNumber, mode: 'conversation', message: brief.openingMessage, brief: toBrief(brief) };
      const action = { actionId: result.id, idempotencyKey: effectKey({ taskId: result.id, step: 'voicecall.initiate', args }),
        taskId: result.id, tool: 'twilio.call', args };
      return { action, origin: { widget: 'calls', conversationId: input.conversationId,
        revision: result.revision, nativeSession } };
    } finally { await gateway.stop(); }
  }

  router.post('/review', async (req, res) => {
    try {
      const input = req.body;
      if (!input || typeof input !== 'object' || Array.isArray(input)
          || Object.keys(input).some(key => !['conversationId', 'id', 'revision'].includes(key))
          || !UUID.test(input.conversationId || '') || !UUID.test(input.id || '')
          || !/^[a-f0-9]{64}$/.test(input.revision || '')) fail('invalid-widget-review', 400);
      await receipts.authorize(req);
      const session = sessionHash(req);
      const review = await current(req, input);
      const language = resolveLanguage ? await resolveLanguage(req.session.username, input.conversationId) : null;
      if (language !== null && language !== 'en' && language !== 'nl') fail('widget-language-unavailable', 503);
      await receipts.authorize(req);
      if (session !== sessionHash(req) || !enabled()) fail('widget-owner-required', 403);
      const now = Date.now();
      for (const [id, row] of reviews) if (row.expiresAt <= now) reviews.delete(id);
      if (reviews.size >= 256) fail('widget-approval-unavailable', 503);
      const reviewId = randomUUID();
      reviews.set(reviewId, { session, input: { conversationId: input.conversationId, id: input.id, revision: input.revision },
        hash: argsHash(review), expiresAt: now + 120000 });
      res.json({ reviewId, ...review, language, receiptExecutionAvailable: false });
    } catch (error) {
      const code = error.status ? error.code : error.code === 'widget-owner-required' ? error.code : 'widget-review-unavailable';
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
      const currentReview = await current(req, review.input);
      if (review.expiresAt <= Date.now() || argsHash(currentReview) !== review.hash || !enabled()) {
        fail('widget-review-conflict', 409);
      }
      const receipt = await receipts.issue(req, currentReview.action, currentReview.origin,
        { expectedSessionHash: review.session, notAfter: review.expiresAt });
      res.json({ receipt, receiptExecutionAvailable: false });
    } catch (error) {
      const code = error.status ? error.code : error.code === 'widget-owner-required' ? error.code : 'widget-decision-unavailable';
      onError({ code });
      res.status(error.status || (code === 'widget-owner-required' ? 403 : 503)).json({ code });
    }
  });
  return router;
}

module.exports = { createFrostWidgetCallApprovalRouter };
