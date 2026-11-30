'use strict';

const { displayText: assistantText } = require('../public/js/frost/persona');
const { nativeConversationBinding } = require('./nativeAgentMode');
const { validateRequest, UUID, fail } = require('../integrations/openclaw/snfx-calls/request.cjs');
const { projectReport } = require('../integrations/openclaw/snfx-calls/engine.cjs');

function projectCallReceipt(operation, result) {
  const reject = () => fail('invalid-call-receipt', 'Native call data could not be confirmed.', 502);
  const keys = (value, allowed) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)
        || Object.keys(value).some(key => !allowed.includes(key))) reject();
  };
  if (result?.source !== 'frost-calls' || Buffer.byteLength(JSON.stringify(result)) > 1024 * 1024) reject();
  if (operation === 'readiness') {
    keys(result, ['source', 'ready', 'checks', 'outboundNumber', 'capabilities', 'note']);
    if (typeof result.ready !== 'boolean' || !Array.isArray(result.checks) || result.checks.length > 30) reject();
    for (const check of result.checks) {
      keys(check, ['id', 'ok', 'message']);
      if (typeof check.id !== 'string' || typeof check.ok !== 'boolean'
          || typeof check.message !== 'string' || check.message.length > 1000) reject();
    }
    keys(result.capabilities, ['steer', 'transcript', 'mute', 'monitor']);
    if (Object.values(result.capabilities).some(value => typeof value !== 'boolean')
        || result.outboundNumber !== null && !/^\+[0-9]{2}\*+[0-9]{2}$/.test(result.outboundNumber)
        || typeof result.note !== 'string' || result.note.length > 1000) reject();
    return result;
  }
  const fields = ['source', 'operation', 'id', 'revision', 'request', 'approvalBoundaries', 'createdAt',
    'phase', 'callId', 'state', 'startedAt', 'endedAt', 'durationSeconds', 'terminal', 'report',
    'reportStatus', 'cancelledByUser', 'transcript', 'transcriptComplete', 'transcriptNotice', 'error', 'fallbackOutcome'];
  const call = value => {
    keys(value, fields);
    if (!UUID.test(value.id || '') || !/^[a-f0-9]{64}$/.test(value.revision || '')
        || typeof value.state !== 'string' || typeof value.terminal !== 'boolean') reject();
    validateRequest(value.request);
    if (value.report) projectReport(value.report);
    if (value.transcript !== undefined && (!Array.isArray(value.transcript)
        || value.transcript.some(line => typeof line !== 'string'))) reject();
    return value;
  };
  if (operation === 'snapshot') {
    keys(result, ['source', 'operation', 'calls']);
    if (!Array.isArray(result.calls) || result.calls.length > 20) reject();
    result.calls.forEach(call);
  } else if (operation === 'steer') {
    keys(result, ['source', 'operation', 'accepted']);
    if (result.accepted !== true) reject();
  } else call(result);
  return result;
}

function createFrostCallsRouter({ connect, readConversation, enabled, onError }) {
  const router = require('express').Router();
  router.use((_req, res, next) => { res.set({ 'Cache-Control': 'no-store, private', Vary: 'Cookie' }); next(); });
  router.post('/', async (req, res) => {
    let gateway;
    try {
      const input = req.body;
      if (!input || Object.keys(input).some(key => !['operation', 'conversationId', 'request', 'id', 'revision', 'message', 'carrierVerifiedEnded'].includes(key))
          || !['readiness', 'prepare', 'snapshot', 'detail', 'start', 'end', 'steer', 'reconcile'].includes(input.operation)) {
        fail('invalid-call-operation', 'Choose a supported call operation.');
      }
      if (!enabled()) fail('native-calls-required', assistantText('Enable the native Frost runtime before configuring calls.'), 409);
      if (input.operation === 'prepare') validateRequest(input.request);
      if (['detail', 'start', 'end', 'steer', 'reconcile'].includes(input.operation) && !UUID.test(input.id || '')) {
        fail('invalid-call-id', 'Choose a call from this conversation.');
      }
      if (['start', 'reconcile'].includes(input.operation) && !/^[a-f0-9]{64}$/.test(input.revision || '')) {
        fail('call-review-conflict', 'Review the current call brief before starting.', 409);
      }
      let binding;
      if (input.operation !== 'readiness') {
        binding = await nativeConversationBinding(input.conversationId, String(req.session.username || ''), readConversation);
        if (binding.error) fail('call-conversation-unavailable', binding.error, binding.status);
        if (binding.conversation.provider !== 'openclaw') fail('native-calls-required', assistantText('Select a native Frost Agent conversation.'), 409);
      }
      gateway = await connect();
      const method = input.operation === 'readiness' ? 'snfx.calls.readiness' : 'snfx.calls.execute';
      if (!gateway.methods.includes(method)) fail('calls-plugin-unavailable',
        'Install the official Voice Call plugin and Frost Calls companion in a compatible stock OpenClaw Gateway.', 503);
      let identity;
      if (binding) {
        const described = (await gateway.request('sessions.describe', {
          key: binding.sessionKey, agentId: binding.agentId || 'main',
        }, 15000))?.session;
        if (described?.key !== binding.sessionKey || !described.sessionId || described.archived
            || binding.sessionId && binding.sessionId !== described.sessionId) {
          fail('call-conversation-unavailable', assistantText('Start the native Frost conversation before preparing a call.'), 409);
        }
        identity = { agentId: binding.agentId || 'main', sessionKey: binding.sessionKey, sessionId: described.sessionId };
      }
      const result = await gateway.request(method, input.operation === 'readiness' ? {} : {
        identity, operation: input.operation,
        ...(input.request ? { request: input.request } : {}),
        ...(input.id ? { id: input.id } : {}),
        ...(input.revision ? { revision: input.revision } : {}),
        ...(input.message ? { message: input.message } : {}),
        ...(input.carrierVerifiedEnded === true ? { carrierVerifiedEnded: true } : {}),
      }, 90000);
      res.json(projectCallReceipt(input.operation, result));
    } catch (error) {
      const known = error.status && error.code;
      const codes = ['call-rate-limited', 'destination-not-approved', 'call-dispatch-unknown', 'call-already-active',
        'calls-not-ready', 'call-review-conflict', 'call-owner-unavailable', 'call-session-retired', 'twilio-compliance-required'];
      const remote = codes.find(code => String(error.message || '').includes(code));
      const messages = {
        'call-rate-limited': 'The hourly call limit has been reached.',
        'destination-not-approved': 'The destination is outside the operator-approved allowlist.',
        'call-dispatch-unknown': 'A call initiation is unresolved. Do not redial; inspect OpenClaw and Twilio.',
        'call-already-active': 'End the active call before starting another.',
        'calls-not-ready': 'Resolve the Calls connection checks before starting.',
        'call-review-conflict': 'The call changed. Refresh and review it before acting.',
        'call-owner-unavailable': assistantText('Select the configured owning Frost Agent conversation.'),
        'call-session-retired': 'This native conversation changed. Reopen its current calls.',
        'twilio-compliance-required': 'Twilio requires approval of the account primary compliance profile in Trust Hub. '
          + 'Complete its KYC verification before another call. Verify the failed initiation before releasing it; never automatically redial.',
      };
      onError({ code: known ? error.code : remote || 'native-call-unavailable', operation: req.body?.operation });
      res.status(known ? error.status : remote === 'call-rate-limited' ? 429 : 502).json({
        code: known ? error.code : remote || 'native-call-unavailable',
        message: known ? error.message : messages[remote] || 'The native call operation was not confirmed. Refresh before retrying; never automatically redial.',
      });
    } finally { await gateway?.stop(); }
  });
  return router;
}
module.exports = { createFrostCallsRouter, projectCallReceipt };
