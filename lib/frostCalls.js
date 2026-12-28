'use strict';

const { randomUUID } = require('node:crypto');
const { displayText: assistantText } = require('../public/js/frost/persona');
const { nativeConversationBinding } = require('./nativeAgentMode');
const { validateRequest, toBrief, UUID, fail } = require('../integrations/openclaw/snfx-calls/request.cjs');
const { projectReport, HISTORY_SCOPE } = require('../integrations/openclaw/snfx-calls/engine.cjs');
const { effectKey, argsHash } = require('../integrations/openclaw/snfx-calls/effect-key.cjs');

function projectCallReceipt(operation, result) {
  const reject = () => fail('invalid-call-receipt', 'Native call data could not be confirmed.', 502);
  const keys = (value, allowed) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)
        || Object.keys(value).some(key => !allowed.includes(key))) reject();
  };
  if (result?.source !== 'frost-calls' || Buffer.byteLength(JSON.stringify(result)) > 1024 * 1024) reject();
  if (operation === 'readiness') {
    keys(result, ['source', 'ready', 'checks', 'ownerTestTarget', 'outboundNumber', 'capabilities', 'note']);
    if (typeof result.ready !== 'boolean' || !Array.isArray(result.checks) || result.checks.length > 30) reject();
    for (const check of result.checks) {
      keys(check, ['id', 'ok', 'message']);
      if (typeof check.id !== 'string' || typeof check.ok !== 'boolean'
          || typeof check.message !== 'string' || check.message.length > 1000) reject();
    }
    keys(result.capabilities, ['steer', 'transcript', 'mute', 'monitor']);
    if (Object.values(result.capabilities).some(value => typeof value !== 'boolean')
        || result.ownerTestTarget !== null && result.ownerTestTarget !== '***049'
        || result.outboundNumber !== null && !/^\+[0-9]{2}\*+[0-9]{2}$/.test(result.outboundNumber)
        || typeof result.note !== 'string' || result.note.length > 1000) reject();
    return result;
  }
  const fields = ['source', 'operation', 'id', 'revision', 'request', 'approvalBoundaries', 'createdAt',
    'phase', 'callId', 'state', 'startedAt', 'endedAt', 'durationSeconds', 'terminal', 'report',
    'reportStatus', 'reportReason', 'ownerTest', 'cancelledByUser', 'ledger', 'transcript', 'transcriptComplete',
    'transcriptNotice', 'error', 'fallbackOutcome'];
  const call = value => {
    keys(value, fields);
    if (!UUID.test(value.id || '') || !/^[a-f0-9]{64}$/.test(value.revision || '')
        || typeof value.state !== 'string' || typeof value.terminal !== 'boolean'
        || typeof value.ownerTest !== 'boolean'
        || value.reportReason !== null && (typeof value.reportReason !== 'string' || value.reportReason.length > 1000)) reject();
    validateRequest(value.request);
    if (value.ledger !== null && value.ledger !== undefined) {
      const ledger = value.ledger;
      keys(ledger, ['actionId', 'idempotencyKey', 'state', 'externalRef', 'manualResolution']);
      if (ledger.actionId !== value.id || typeof ledger.idempotencyKey !== 'string'
          || !/^[a-f0-9]{64}$/.test(ledger.idempotencyKey)
          || !['intended', 'attempting', 'succeeded', 'failed', 'unknown'].includes(ledger.state)
          || ledger.externalRef !== null && (typeof ledger.externalRef !== 'string'
            || !/^CA[0-9a-f]{32}$/i.test(ledger.externalRef))
          || ledger.manualResolution !== null && ledger.manualResolution !== ledger.state) reject();
    }
    if (value.report) projectReport(value.report);
    if (value.transcript !== undefined && (!Array.isArray(value.transcript)
        || value.transcript.some(line => typeof line !== 'string'))) reject();
    return value;
  };
  if (operation === 'remove-local') {
    keys(result, ['source', 'operation', 'removed', 'providerDeleted']);
    if (result.operation !== operation || result.providerDeleted !== false || !Array.isArray(result.removed)
        || !result.removed.length || result.removed.length > 20 || result.removed.some(id => !UUID.test(id))
        || new Set(result.removed).size !== result.removed.length) reject();
  } else if (operation === 'snapshot') {
    keys(result, ['source', 'operation', 'calls']);
    if (!Array.isArray(result.calls) || result.calls.length > 20) reject();
    result.calls.forEach(call);
  } else if (operation === 'steer') {
    keys(result, ['source', 'operation', 'accepted']);
    if (result.accepted !== true) reject();
  } else call(result);
  return result;
}

function maskOwnerTestTarget(call) {
  return call?.ownerTest === true && call.request
    ? { ...call, request: { ...call.request, telephoneNumber: '***049' } } : call;
}

function createFrostCallsRouter({ connect, readConversation, approvalReceipts, enabled, onError }) {
  const router = require('express').Router();
  router.use((_req, res, next) => { res.set({ 'Cache-Control': 'no-store, private', Vary: 'Cookie' }); next(); });
  router.post('/', async (req, res) => {
    let gateway;
    try {
      const input = req.body;
      if (!input || Object.keys(input).some(key => !['operation', 'conversationId', 'request', 'id', 'revision', 'message', 'carrierVerifiedEnded', 'records', 'confirmLocalRemoval'].includes(key))
          || !['readiness', 'prepare', 'prepare-owner-test', 'snapshot', 'detail', 'start', 'end', 'steer', 'reconcile', 'remove-local'].includes(input.operation)
          || input.operation === 'prepare-owner-test' && Object.hasOwn(input, 'request')) {
        fail('invalid-call-operation', 'Choose a supported call operation.');
      }
      if (!enabled()) fail('native-calls-required', assistantText('Enable the native Frost runtime before configuring calls.'), 409);
      if (input.operation === 'prepare') validateRequest(input.request);
      if (input.operation === 'remove-local' && (input.confirmLocalRemoval !== true || !Array.isArray(input.records)
          || !input.records.length || input.records.length > 20 || new Set(input.records.map(row => row?.id)).size !== input.records.length || input.records.some(row => !row
            || Object.keys(row).some(key => !['id', 'revision'].includes(key))
            || !UUID.test(row.id || '') || !/^[a-f0-9]{64}$/.test(row.revision || '')))) {
        fail('invalid-call-removal', 'Confirm the exact local Athena records to remove.');
      }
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
          key: binding.sessionKey, agentId: binding.agentId || 'frost',
        }, 15000))?.session;
        if (described?.key !== binding.sessionKey || !described.sessionId || described.archived
            || binding.sessionId && binding.sessionId !== described.sessionId) {
          fail('call-conversation-unavailable', assistantText('Start the native Frost conversation before preparing a call.'), 409);
        }
        identity = { agentId: binding.agentId || 'frost', sessionKey: binding.sessionKey,
          sessionId: described.sessionId, lifecycleRevision: described.lifecycleRevision };
      }
      if (input.operation === 'prepare-owner-test' && identity.agentId !== 'frost') {
        fail('owner-test-target-unavailable', 'The owner-test control is available only in the originating Frost conversation.', 409);
      }
      let approvalClaim;
      if (input.operation === 'start') {
        if (!approvalReceipts || typeof approvalReceipts.stage !== 'function'
            || typeof approvalReceipts.decide !== 'function' || typeof approvalReceipts.claim !== 'function'
            || !identity.lifecycleRevision) fail('call-approval-receipt-required', 'The owner-approved call receipt is unavailable.', 503);
        if (!gateway.methods.includes('snfx.calls.readiness')) fail('calls-plugin-unavailable',
          'The native Calls readiness check is unavailable.', 503);
        const readiness = projectCallReceipt('readiness', await gateway.request('snfx.calls.readiness', {}, 60000));
        if (!readiness.ready) fail('calls-not-ready', 'Resolve the Calls connection checks before starting.', 503);
        const reviewed = projectCallReceipt('detail', await gateway.request(method, {
          identity, operation: 'detail', id: input.id,
        }, 90000));
        if (reviewed.operation !== 'detail' || reviewed.id !== input.id || reviewed.revision !== input.revision
            || reviewed.phase !== 'prepared') {
          fail('call-review-conflict', 'The call changed. Refresh and review it before starting.', 409);
        }
        const effectArgs = { to: reviewed.request.telephoneNumber, mode: 'conversation',
          message: reviewed.request.openingMessage, brief: toBrief(reviewed.request) };
        const action = { callId: reviewed.id, revision: reviewed.revision, effectArgs };
        const origin = { kind: 'calls-widget', conversationId: input.conversationId,
          callId: reviewed.id, callRevision: reviewed.revision, requestId: randomUUID(),
          root: { agentId: identity.agentId, sessionKey: identity.sessionKey,
            sessionId: identity.sessionId, lifecycleRevision: identity.lifecycleRevision } };
        const intent = await approvalReceipts.stage({ session: req.session, tool: 'twilio.call', action, origin });
        if (!intent || !UUID.test(intent.id || '') || !/^[a-f0-9]{64}$/.test(intent.brief_hash || '')) {
          fail('call-approval-receipt-required', 'The owner-approved call receipt could not be staged.', 503);
        }
        const decision = await approvalReceipts.decide(req.session, {
          id: intent.id, briefHash: intent.brief_hash, decision: 'approve',
        }, req.ip);
        if (decision?.id !== intent.id || decision.decision !== 'approve') {
          fail('call-approval-receipt-required', 'The owner-approved call receipt was not confirmed.', 503);
        }
        approvalClaim = await approvalReceipts.claim({
          session: req.session, id: intent.id, tool: 'twilio.call', action, origin,
        });
        const expectedKey = effectKey({ taskId: reviewed.id, step: 'voicecall.initiate', args: effectArgs });
        if (approvalClaim?.intentId !== intent.id || approvalClaim.actionId !== reviewed.id
            || approvalClaim.tool !== 'twilio.call'
            || approvalClaim.state !== 'attempting' || approvalClaim.idempotencyKey !== expectedKey
            || approvalClaim.argsHash !== argsHash(effectArgs) || approvalClaim.taskId !== reviewed.id
            || approvalClaim.toolCallId !== origin.requestId
            || JSON.stringify(approvalClaim.origin) !== JSON.stringify(origin)) {
          fail('call-approval-receipt-required', 'The owner-approved call receipt could not be verified.', 503);
        }
      }
      const result = await gateway.request(method, input.operation === 'readiness' ? {} : {
        identity, operation: input.operation,
        ...(input.request ? { request: input.request } : {}),
        ...(input.id ? { id: input.id } : {}),
        ...(input.revision ? { revision: input.revision } : {}),
        ...(input.message ? { message: input.message } : {}),
        ...(input.carrierVerifiedEnded === true ? { carrierVerifiedEnded: true } : {}),
        ...(input.operation === 'remove-local' ? { records: input.records, confirmLocalRemoval: true } : {}),
        ...(approvalClaim ? { approvalClaim } : {}),
      }, 90000);
      const receipt = projectCallReceipt(input.operation, result);
      if (input.operation === 'snapshot') receipt.calls = receipt.calls.map(maskOwnerTestTarget);
      else if (input.operation === 'prepare-owner-test' || receipt.ownerTest === true) {
        Object.assign(receipt, maskOwnerTestTarget(receipt));
      }
      if (input.operation === 'remove-local' && (receipt.removed.length !== input.records.length
          || receipt.removed.some(id => !input.records.some(row => row.id === id)))) {
        fail('invalid-call-receipt', 'Local removal could not be confirmed. Refresh before acting again.', 502);
      }
      res.json(receipt);
    } catch (error) {
      const known = error.status && error.code;
      const codes = ['calls-readiness-unavailable', 'call-rate-limited', 'destination-not-approved', 'call-dispatch-unknown', 'call-already-active',
        'calls-not-ready', 'call-review-conflict', 'call-owner-unavailable', 'call-session-retired', 'twilio-compliance-required', 'call-removal-blocked',
        'call-report-binding-unavailable', 'call-approval-receipt-required', 'owner-test-target-unavailable'];
      const remote = codes.find(code => String(error.message || '').includes(code));
      const messages = {
        'calls-readiness-unavailable': 'Calls readiness could not be checked in the OpenClaw Gateway. Check the Voice Call and Frost Calls plugin configuration and Gateway logs.',
        'call-rate-limited': 'The hourly call limit has been reached.',
        'destination-not-approved': 'The destination is outside the operator-approved allowlist.',
        'call-dispatch-unknown': 'A call initiation is unresolved. Do not redial; inspect OpenClaw and Twilio.',
        'call-already-active': 'End the active call before starting another.',
        'calls-not-ready': 'Resolve the Calls connection checks before starting.',
        'call-review-conflict': 'The call changed. Refresh and review it before acting.',
        'call-owner-unavailable': assistantText('This conversation does not belong to the agent configured in OpenClaw Voice Call. Select a conversation for that agent or update the Voice Call agent configuration.'),
        'call-session-retired': 'This native conversation changed. Reopen its current calls.',
        'call-report-binding-unavailable': 'NEXUS calling is held until reports can be bound to the original native session generation.',
        'owner-test-target-unavailable': 'The configured owner-test target is unavailable or this is not the originating Frost conversation.',
        'call-approval-receipt-required': 'The owner-approved call receipt could not be verified. Refresh before trying again.',
        'call-removal-blocked': 'Local removal was refused. Active, uncertain, reconciled, locked or changed records must be retained.',
        'twilio-compliance-required': 'Twilio requires approval of the account primary compliance profile in Trust Hub. '
          + 'Complete its KYC verification before another call. Verify the failed initiation before releasing it; never automatically redial.',
      };
      onError({ code: known ? error.code : remote || 'native-call-unavailable', operation: req.body?.operation });
      res.status(known ? error.status : remote === 'call-rate-limited' ? 429
        : remote === 'call-owner-unavailable' || remote === 'call-session-retired' || remote === 'call-report-binding-unavailable'
          || remote === 'owner-test-target-unavailable' ? 409
          : remote === 'calls-readiness-unavailable' ? 503 : 502).json({
        code: known ? error.code : remote || 'native-call-unavailable',
        message: known ? error.message : messages[remote] || 'The native call operation was not confirmed. Refresh before retrying; never automatically redial.',
      });
    } finally { await gateway?.stop(); }
  });
  return router;
}
function projectCallHistoryReceipt(operation, result) {
  const reject = () => fail('invalid-call-history-receipt', 'Administrator call history could not be verified.', 502);
  const exact = (value, fields) => value && typeof value === 'object' && !Array.isArray(value)
    && Object.keys(value).every(key => fields.includes(key));
  if (!result || Buffer.byteLength(JSON.stringify(result)) > 2 * 1024 * 1024
      || result.source !== 'frost-calls-history' || result.operation !== operation
      || !exact(result.scope, ['kind', 'agentId', 'currentState', 'providerWide'])
      || result.scope.kind !== HISTORY_SCOPE || !/^[a-z0-9_-]{1,80}$/i.test(result.scope.agentId || '')
      || result.scope.currentState !== 'cached-only' || result.scope.providerWide !== false) reject();
  const call = value => {
    if (!Number.isSafeInteger(value?.createdAt) || value.createdAt < 0
        || !exact(value?.origin, ['agentId', 'sessionKey', 'sessionId'])
        || !(value.origin.agentId === result.scope.agentId
          || result.scope.agentId === 'frost' && value.origin.agentId === 'frost-mind'
          || result.scope.agentId === 'nexus' && ['frost', 'frost-mind'].includes(value.origin.agentId))
        || typeof value.origin.sessionKey !== 'string'
        || !value.origin.sessionKey.startsWith(`agent:${value.origin.agentId}:`) || value.origin.sessionKey.length > 1024
        || /[\u0000-\u001f]/.test(value.origin.sessionKey) || typeof value.origin.sessionId !== 'string'
        || !value.origin.sessionId || value.origin.sessionId.length > 160) reject();
    const { origin, ...record } = value;
    projectCallReceipt('detail', { source: 'frost-calls', ...record });
  };
  if (operation === 'remove-local') {
    if (!exact(result, ['source', 'operation', 'scope', 'removed', 'providerDeleted'])) reject();
    projectCallReceipt(operation, { source: 'frost-calls', operation, removed: result.removed, providerDeleted: result.providerDeleted });
  } else {
    if (!exact(result.provider, ['available', 'providerWide', 'reason']) || result.provider.available !== false
        || result.provider.providerWide !== false || typeof result.provider.reason !== 'string' || result.provider.reason.length > 1500) reject();
    if (operation === 'list') {
      if (!exact(result, ['source', 'operation', 'scope', 'provider', 'calls', 'page']) || !Array.isArray(result.calls)
          || result.calls.length > 50 || !exact(result.page, ['limit', 'returned', 'matching', 'nextCursor'])
          || !Number.isInteger(result.page.limit) || result.page.limit < 1 || result.page.limit > 50
          || result.page.returned !== result.calls.length || result.page.returned > result.page.limit
          || !Number.isInteger(result.page.matching) || result.page.matching < result.page.returned || result.page.matching > 500
          || result.page.nextCursor !== null && (typeof result.page.nextCursor !== 'string'
            || result.page.nextCursor.length > 600 || !/^[A-Za-z0-9_-]+$/.test(result.page.nextCursor))) reject();
      result.calls.forEach(call);
    } else if (operation === 'detail') {
      if (!exact(result, ['source', 'operation', 'scope', 'provider', 'call'])) reject();
      call(result.call);
    } else reject();
  }
  return result;
}

function projectProviderEvidence(result) {
  const reject = () => fail('call-provider-evidence-unavailable', 'Exact provider evidence could not be verified.', 502);
  if (!result || typeof result !== 'object' || Array.isArray(result)
      || Object.keys(result).some(key => !['source', 'id', 'sid', 'status', 'durationSeconds'].includes(key))
      || result.source !== 'frost-calls-provider-evidence' || !UUID.test(result.id || '')
      || !/^CA[a-f0-9]{32}$/i.test(result.sid || '')
      || !['queued', 'initiated', 'ringing', 'in-progress', 'completed', 'busy', 'failed', 'no-answer', 'canceled'].includes(result.status)
      || result.durationSeconds !== null && (!Number.isSafeInteger(result.durationSeconds)
        || result.durationSeconds < 0 || result.durationSeconds > 99999999)) reject();
  return result;
}

function createCommunicationCallsHistoryRouter({ connect, enabled, onError = () => {} }) {
  const router = require('express').Router();
  router.use((_req, res, next) => { res.set({ 'Cache-Control': 'no-store, private', Vary: 'Cookie' }); next(); });
  router.post('/', async (req, res) => {
    let gateway;
    try {
      const input = req.body;
      const allowed = input?.operation === 'list' ? ['operation', 'search', 'state', 'outcome', 'after', 'before', 'limit', 'cursor']
        : ['detail', 'provider-evidence'].includes(input?.operation) ? ['operation', 'id']
          : input?.operation === 'remove-local' ? ['operation', 'records', 'confirmLocalRemoval']
            : [];
      if (!input || typeof input !== 'object' || Array.isArray(input) || !allowed.length
          || Object.keys(input).some(key => !allowed.includes(key))) fail('invalid-call-history-operation', 'Choose an explicit administrator history operation.');
      if (!enabled()) fail('native-calls-required', 'Enable Communication and native Calls before reading retained history.', 409);
      if (['detail', 'provider-evidence'].includes(input.operation) && !UUID.test(input.id || '')) fail('invalid-call-id', 'Choose a retained local call.');
      if (input.operation === 'remove-local' && (input.confirmLocalRemoval !== true || !Array.isArray(input.records)
          || !input.records.length || input.records.length > 20 || new Set(input.records.map(row => row?.id)).size !== input.records.length
          || input.records.some(row => !row || Object.keys(row).some(key => !['id', 'revision'].includes(key))
            || !UUID.test(row.id || '') || !/^[a-f0-9]{64}$/.test(row.revision || '')))) {
        fail('invalid-call-removal', 'Confirm up to twenty exact terminal local records.');
      }
      gateway = await connect();
      const method = input.operation === 'remove-local' ? 'snfx.calls.history.remove' : 'snfx.calls.history';
      if (!gateway.methods.includes(method)) fail('calls-history-unavailable', 'The native Calls companion does not expose administrator retained history.', 503);
      const receipt = await gateway.request(method, input, 90000);
      const result = input.operation === 'provider-evidence' ? projectProviderEvidence(receipt)
        : projectCallHistoryReceipt(input.operation, receipt);
      if (input.operation === 'list') result.calls = result.calls.map(maskOwnerTestTarget);
      else if (input.operation === 'detail') result.call = maskOwnerTestTarget(result.call);
      if (!enabled()) fail('native-calls-required', 'Communication was disabled while reading retained history.', 409);
      if (input.operation === 'detail' && result.call.id !== input.id
          || input.operation === 'provider-evidence' && result.id !== input.id
          || input.operation === 'remove-local' && (result.removed.length !== input.records.length
            || result.removed.some(id => !input.records.some(row => row.id === id)))) {
        fail('invalid-call-history-receipt', 'The exact history operation could not be confirmed. Refresh before continuing.', 502);
      }
      res.json(result);
    } catch (error) {
      const remoteMessages = {
        'calls-history-admin-required': [403, 'Current native administrator read/write scopes are required for deployment call history.'],
        'invalid-call-history-query': [400, 'The history filters or cursor are invalid. Apply the filters again to restart pagination.'],
        'call-not-found': [404, 'The local record is no longer retained in the configured owning agent scope.'],
        'call-removal-blocked': [409, 'Local removal was refused. Only confirmed terminal records can be removed; active, uncertain, reconciled or locked records are retained.'],
        'call-review-conflict': [409, 'The retained record changed. Refresh and review it before removing anything.'],
        'call-session-retired': [409, 'The original native source session changed. No replacement-session transcript was read.'],
      };
      const remote = Object.keys(remoteMessages).find(code => String(error.message || '').includes(code));
      const code = error.status ? error.code : remote || 'native-call-history-unavailable';
      onError({ code, operation: req.body?.operation });
      res.status(error.status || remoteMessages[remote]?.[0] || 502).json({ code,
        message: error.status ? error.message : remoteMessages[remote]?.[1]
          || 'Native administrator history failed. Check administrator scopes and native source access; local records are not provider-wide Twilio history.' });
    } finally { await gateway?.stop(); }
  });
  return router;
}
module.exports = { createFrostCallsRouter, projectCallReceipt, createCommunicationCallsHistoryRouter, projectCallHistoryReceipt };
