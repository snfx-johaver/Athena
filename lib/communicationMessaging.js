'use strict';

const { nativeConversationBinding } = require('./nativeAgentMode');
const { fail, UUID } = require('../integrations/openclaw/snfx-calls/request.cjs');
const TOOLS = { dashboard: 'messaging_dashboard', 'signal-history': 'signal_history_read', draft: 'messaging_draft' };
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const exact = (value, fields) => object(value) && Object.keys(value).every(key => fields.includes(key));
const text = (value, max) => typeof value === 'string' && value.length > 0 && value.length <= max;

function projectMessagingReceipt(operation, receipt) {
  const reject = () => fail('invalid-messaging-receipt', 'Native messaging data could not be verified.', 502);
  if (receipt?.ok !== true || receipt.toolName !== TOOLS[operation] || receipt.source !== 'plugin'
      || receipt.output?.isError === true) reject();
  const result = receipt.output?.structuredContent;
  if (!object(result) || Buffer.byteLength(JSON.stringify(result)) > 96 * 1024) reject();
  const draft = row => exact(row, ['draftId', 'channel', 'recipientLabel', 'message', 'expiresAt'])
    && UUID.test(row.draftId || '') && ['signal', 'whatsapp'].includes(row.channel)
    && text(row.recipientLabel, 80) && text(row.message, 2000) && Number.isFinite(Date.parse(row.expiresAt));
  if (operation === 'dashboard') {
    if (!exact(result, ['source', 'channels', 'drafts', 'notice']) || result.source !== 'communications-dashboard'
        || !exact(result.channels, ['signal', 'whatsapp']) || !text(result.notice, 2000)
        || !Array.isArray(result.drafts) || result.drafts.length > 32 || !result.drafts.every(draft)) reject();
    for (const channel of ['signal', 'whatsapp']) {
      const value = result.channels[channel];
      if (!exact(value, ['history', 'draft']) || typeof value.history !== 'boolean' || typeof value.draft !== 'boolean') reject();
    }
    if (result.channels.whatsapp.history !== false) reject();
  } else if (operation === 'signal-history') {
    if (!exact(result, ['source', 'coverage', 'count', 'messages']) || result.source !== 'signal-ingested-personal-transcripts'
        || !Array.isArray(result.messages) || result.messages.length > 20 || result.count !== result.messages.length
        || !exact(result.coverage, ['scope', 'missingHistory', 'groupsExcluded', 'earlierOrUnreceivedMessagesExcluded',
          'after', 'before', 'sourceCount', 'scannedItems', 'scanLimited', 'resultLimited', 'textTruncated'])
        || result.coverage.missingHistory !== true || result.coverage.groupsExcluded !== true
        || result.coverage.earlierOrUnreceivedMessagesExcluded !== true || !text(result.coverage.scope, 1000)
        || !Number.isInteger(result.coverage.sourceCount) || result.coverage.sourceCount < 0 || result.coverage.sourceCount > 8
        || !Number.isInteger(result.coverage.scannedItems) || result.coverage.scannedItems < 0 || result.coverage.scannedItems > 100
        || ['scanLimited', 'resultLimited', 'textTruncated'].some(key => typeof result.coverage[key] !== 'boolean')
        || !Number.isFinite(Date.parse(result.coverage.after)) || !Number.isFinite(Date.parse(result.coverage.before))
        || result.messages.some(row => !exact(row, ['source', 'direction', 'timestamp', 'text', 'truncated'])
          || !Number.isInteger(row.source) || row.source < 1 || row.source > result.coverage.sourceCount
          || !['received', 'assistant'].includes(row.direction) || !Number.isFinite(Date.parse(row.timestamp))
          || !text(row.text, 2000) || typeof row.truncated !== 'boolean')) reject();
  } else if (operation === 'draft') {
    if (!exact(result, ['status', 'draftId', 'channel', 'recipientLabel', 'message', 'fingerprint', 'expiresAt', 'approvalRequired'])
        || result.status !== 'draft-only' || !draft(Object.fromEntries(['draftId', 'channel', 'recipientLabel', 'message', 'expiresAt']
          .map(key => [key, result[key]]))) || !/^[a-f0-9]{64}$/.test(result.fingerprint || '')
        || !text(result.approvalRequired, 1000)) reject();
  } else reject();
  return result;
}

function createCommunicationMessagingRouter({ connect, readConversation, enabled, onError = () => {} }) {
  const router = require('express').Router();
  router.use((_req, res, next) => { res.set({ 'Cache-Control': 'no-store, private', Vary: 'Cookie' }); next(); });
  router.post('/', async (req, res) => {
    let gateway;
    try {
      const input = req.body;
      if (!exact(input, ['operation', 'conversationId', 'channel', 'recipient', 'message', 'after', 'before', 'limit'])
          || !Object.hasOwn(TOOLS, input.operation)) fail('invalid-messaging-operation', 'Choose a supported messaging operation.');
      if (!enabled()) fail('native-messaging-required', 'Enable the native Frost runtime for messaging.', 409);
      const allowed = input.operation === 'dashboard' ? ['operation', 'conversationId']
        : input.operation === 'draft' ? ['operation', 'conversationId', 'channel', 'recipient', 'message']
          : ['operation', 'conversationId', 'after', 'before', 'limit'];
      if (!exact(input, allowed)) fail('invalid-messaging-operation', 'Unexpected messaging input.');
      const binding = await nativeConversationBinding(input.conversationId, String(req.session.username || ''), readConversation);
      if (binding.error) fail('messaging-conversation-unavailable', binding.error, binding.status);
      if (binding.conversation.provider !== 'openclaw') fail('native-messaging-required', 'Choose an existing native Frost conversation.', 409);
      gateway = await connect();
      if (!gateway.methods.includes('tools.invoke')) fail('native-messaging-unavailable', 'This stock Gateway does not expose authenticated native tool invocation.', 503);
      const describe = async () => {
        const value = (await gateway.request('sessions.describe', { key: binding.sessionKey,
          agentId: binding.agentId || 'frost' }, 15000))?.session;
        if (value?.key !== binding.sessionKey || !value.sessionId || value.archived
            || binding.sessionId && value.sessionId !== binding.sessionId) fail('messaging-session-retired', 'Reopen the current native conversation.', 409);
        return value.sessionId;
      };
      const sessionId = await describe();
      const args = Object.fromEntries(Object.entries(input).filter(([key]) => !['operation', 'conversationId'].includes(key)));
      const receipt = await gateway.request('tools.invoke', { name: TOOLS[input.operation], args,
        agentId: binding.agentId || 'frost', sessionKey: binding.sessionKey, conversationReadOrigin: 'direct-operator' }, 30000);
      if (await describe() !== sessionId) fail('messaging-session-retired', 'The native session changed. Refresh before continuing.', 409);
      if (receipt?.ok !== true) {
        const detail = typeof receipt?.error === 'string' ? receipt.error : receipt?.error?.message;
        const code = typeof detail === 'string' && /^[a-z][a-z-]{1,80}$/.test(detail) ? detail : 'native-messaging-denied';
        fail(code, `Native messaging did not complete (${code}). No message was sent; draft staging may need a refresh.`, 409);
      }
      const result = projectMessagingReceipt(input.operation, receipt);
      if (input.operation === 'draft' && (result.channel !== input.channel || result.message !== input.message
          || result.recipientLabel !== (input.channel === 'whatsapp' ? '+' + input.recipient?.split('@')[0] : input.recipient))) {
        fail('invalid-messaging-receipt', 'The exact native draft could not be confirmed. Refresh drafts before continuing.', 502);
      }
      res.json(result);
    } catch (error) {
      onError({ code: error.code || 'native-messaging-unavailable', operation: req.body?.operation });
      res.status(error.status || 502).json({ code: error.code || 'native-messaging-unavailable',
        message: error.status ? error.message : 'Native messaging is unavailable. Check current native grants and tool availability. No message was sent.' });
    } finally { await gateway?.stop(); }
  });
  return router;
}
function projectMessagingSettings(result) {
  const fields = ['revision', 'configured', 'signalRead', 'whatsappRead', 'signalSend', 'whatsappSend',
    'personalChats', 'callerCount', 'signalSourceCount', 'signalRecipientCount', 'workerRootCount', 'draftCount', 'attemptCount'];
  const bounds = { callerCount: 32, signalSourceCount: 8, signalRecipientCount: 16, workerRootCount: 16,
    draftCount: 32, attemptCount: 4096 };
  if (!exact(result, fields) || !text(result.revision, 160)
      || ['configured', 'signalRead', 'whatsappRead', 'signalSend', 'whatsappSend'].some(key => typeof result[key] !== 'boolean')
      || result.personalChats !== undefined && typeof result.personalChats !== 'boolean'
      || Object.entries(bounds).some(([key, max]) => !Number.isInteger(result[key]) || result[key] < 0 || result[key] > max)) {
    fail('invalid-communications-settings', 'Native messaging settings could not be verified.', 502);
  }
  return { source: 'communications-settings', ...result, personalChats: result.personalChats === true };
}

function createCommunicationMessagingAdminRouter({ connect, enabled, onError = () => {} }) {
  const router = require('express').Router();
  router.use((_req, res, next) => { res.set({ 'Cache-Control': 'no-store, private', Vary: 'Cookie' }); next(); });
  router.post('/:action', async (req, res) => {
    let gateway;
    try {
      const { action } = req.params, input = req.body;
      if (!['get', 'update'].includes(action)) fail('invalid-communications-settings', 'Choose an existing native messaging settings operation.');
      if (!enabled()) fail('native-messaging-required', 'Enable Communication and the native runtime before configuring private-message authorization.', 409);
      let params = {};
      if (action === 'get') {
        if (!exact(input, []) || Object.keys(input).length) fail('invalid-communications-settings', 'Settings read accepts no account or credential input.');
      } else {
        if (!exact(input, ['expectedRevision', 'grant', 'confirmation']) || !text(input.expectedRevision, 160)
            || !Object.hasOwn(input, 'grant') || input.confirmation !== (input.grant === null
              ? 'REVOKE PRIVATE MESSAGING GRANT' : 'REPLACE PRIVATE MESSAGING GRANT')) {
          fail('communications-confirmation-required', 'Explicitly confirm replacement or revocation of the native private-message grant.');
        }
        const { validateGrant } = await import('../integrations/openclaw/snfx-communications/access.mjs');
        let grant = null;
        if (input.grant !== null) {
          try { grant = validateGrant(input.grant); }
          catch { fail('invalid-communications-grant', 'Supply complete, bounded personal caller/source bindings and explicit read/send permissions. No authorization change was attempted.'); }
        }
        params = { expectedRevision: input.expectedRevision, grant };
      }
      gateway = await connect();
      const method = 'snfx.communications.' + action;
      if (!gateway.methods.includes(method)) fail('communications-settings-unavailable', 'Install/enable the existing native private communications companion.', 503);
      const result = projectMessagingSettings(await gateway.request(method, params, 15000));
      if (!enabled()) fail('native-messaging-required', 'Communication was disabled during the settings operation.', 409);
      if (action === 'update' && (result.revision === input.expectedRevision || result.configured !== (params.grant !== null)
          || ['signalRead', 'whatsappRead', 'signalSend', 'whatsappSend', 'personalChats']
            .some(key => result[key] !== (params.grant?.[key] === true))
          || result.callerCount !== (params.grant?.callers.length || 0)
          || result.signalSourceCount !== (params.grant?.signalSources.length || 0)
          || result.signalRecipientCount !== (params.grant?.signalRecipients.length || 0)
          || result.workerRootCount !== (params.grant?.workerRoots?.length || 0) || result.draftCount !== 0)) {
        fail('invalid-communications-settings', 'The exact native authorization change was not confirmed. Reload before continuing.', 502);
      }
      res.json(result);
    } catch (error) {
      onError({ code: error.code || 'communications-settings-unavailable', operation: req.params?.action });
      const nativeCode = ['communications-settings-conflict', 'native-admin-authority-required',
        'invalid-personal-caller', 'invalid-personal-signal-source'].find(code => String(error.message || '').includes(code));
      res.status(error.status || (nativeCode ? 409 : 502)).json({ code: error.status ? error.code : nativeCode || 'communications-settings-unavailable',
        message: error.status ? error.message : nativeCode ? `Native authorization was not changed (${nativeCode}). Reload and review exact current bindings.`
          : 'Native authorization settings were not confirmed. Existing provider credentials and runtime configuration were not changed; reload before retrying.' });
    } finally { await gateway?.stop(); }
  });
  return router;
}
module.exports = { createCommunicationMessagingRouter, projectMessagingReceipt, createCommunicationMessagingAdminRouter, projectMessagingSettings };
