'use strict';

const { randomUUID, createHash } = require('node:crypto');
const { UUID, validateRequest, toBrief, allowDestination, ownerTestNumber, APPROVALS, fail } = require('./request.cjs');
const { effectKey, argsHash } = require('./effect-key.cjs');
const TERMINAL = new Set(['completed', 'hangup-user', 'hangup-bot', 'timeout', 'error', 'failed', 'no-answer', 'busy', 'voicemail']);
const STATES = new Set(['initiated', 'ringing', 'answered', 'active', 'speaking', 'listening', ...TERMINAL]);
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const HISTORY_SCOPE = 'configured-agent-retained-local';
const PROVIDER_HISTORY = Object.freeze({ available: false, providerWide: false,
  reason: 'Provider-wide Twilio logs are unavailable through the qualified official Voice Call interface. These are local Athena records only; use the Twilio console for carrier-wide reports.' });
const NEXUS_REPORT_NOT_RUN = 'NEXUS owner-test report not run: requester delivery is suppressed to avoid mutable session routing.';
function transcriptLines(messages, callId) {
  const full = messages.findLast(text => text.startsWith(`Voice call ${callId}\n`) && text.includes('\nTranscript:\n'));
  return full ? full.split('\nTranscript:\n')[1].split('\n').filter(line => /^(Assistant|Callee): /.test(line))
    : messages.filter(text => text.startsWith(`Voice call ${callId}, live transcript:\n`))
      .flatMap(text => text.slice(text.indexOf('\n') + 1).split('\n').filter(line => /^(Assistant|Callee): /.test(line)));
}
function messageText(message) {
  return typeof message.content === 'string' ? message.content
    : (message.content || []).filter(part => part.type === 'text').map(part => part.text).join('\n');
}
function deliveredMessages(history, callId) {
  if (!history || !Array.isArray(history.messages) || typeof history.hasMore !== 'boolean') {
    fail('call-history-unavailable', 'Native call history could not be read.', 502);
  }
  return history.messages.filter(message => message.role === 'assistant'
    && message.provider === 'openclaw' && message.model === 'voice-call'
    && messageText(message).startsWith(`Voice call ${callId}`)).map(messageText);
}
function projectReport(raw) {
  const fields = ['summary', 'confirmedDate', 'confirmedTime', 'confirmationNumber', 'address',
    'practicalDetails', 'price', 'deposit', 'cancellationPolicy', 'calendarStart', 'calendarEnd'];
  if (!raw || !['completed', 'unavailable', 'follow-up-needed', 'failed', 'cancelled'].includes(raw.outcome)
      || typeof raw.summary !== 'string' || !raw.summary.trim() || raw.summary.length > 1500
      || Object.keys(raw).some(key => ![...fields, 'outcome', 'partySize'].includes(key))) {
    fail('call-result-unavailable', 'The structured call result could not be verified.', 502);
  }
  const result = { outcome: raw.outcome };
  for (const field of fields) {
    if (raw[field] === null || raw[field] === undefined || raw[field] === '') continue;
    if (typeof raw[field] !== 'string' || raw[field].length > 1500) {
      fail('call-result-unavailable', 'Invalid call result field.', 502);
    }
    result[field] = raw[field];
  }
  if (raw.partySize !== undefined && raw.partySize !== null) {
    if (!Number.isInteger(raw.partySize) || raw.partySize < 1 || raw.partySize > 100) fail('call-result-unavailable', 'Invalid confirmed party size.', 502);
    result.partySize = raw.partySize;
  }
  // Calendar actions require complete timezone-aware, ordered confirmed instants.
  if (result.calendarStart || result.calendarEnd) {
    const instant = value => typeof value === 'string' && /(?:Z|[+-]\d\d:\d\d)$/.test(value)
      && Number.isFinite(Date.parse(value));
    if (result.outcome !== 'completed' || !instant(result.calendarStart) || !instant(result.calendarEnd)
        || Date.parse(result.calendarEnd) <= Date.parse(result.calendarStart)) {
      delete result.calendarStart; delete result.calendarEnd;
    }
  }
  return result;
}
function createCallEngine({ store, rpc, readiness, config, summarize, effects = null, reconcileCall = null, readProviderEvidence = null, consulting = () => false, now = Date.now,
  historyAgentId, authorizeHistory, assertCallCurrent = async () => {}, assertHistoryCurrent = () => {} }) {
  const ttlMs = config.retentionDays * 86400000;
  async function change(id, observation, value) {
    const result = await store.compareAndApply(id, observation.comparison,
      { operation: 'update', action: 'set', value,
        ...(['prepared', 'reconciled', 'removed'].includes(value.phase) || value.terminalCall ? { ttlMs } : {}) });
    if (!['applied', 'unchanged'].includes(result.status)) fail('call-review-conflict', 'The call changed. Refresh before acting.', 409);
  }
  const matches = (row, identity) => row && row.sessionKey === identity.sessionKey && row.sessionId === identity.sessionId
    && row.agentId === identity.agentId
    && (!row.lifecycleRevision || row.lifecycleRevision === identity.lifecycleRevision);
  async function markUnknown(key, lastError) {
    const effect = await effects.get(key);
    if (['succeeded', 'failed'].includes(effect?.state) && effect.manual_resolution === effect.state) return true;
    if (effect?.state === 'unknown') return false;
    if (effect?.state !== 'attempting') fail('call-ledger-conflict', 'Call ledger state could not be confirmed.', 409);
    await effects.settle(key, 'unknown', { lastError });
    return false;
  }
  async function settleEvidence(key, evidence) {
    const effect = await effects.get(key);
    if (effect?.state === evidence.state && effect.external_ref === evidence.externalRef) return;
    if (!['attempting', 'unknown'].includes(effect?.state)) fail('call-ledger-conflict', 'Call ledger state could not be confirmed.', 409);
    const verified = await effects.reconcile(key);
    if (verified?.state !== evidence.state || verified.external_ref !== evidence.externalRef) {
      fail('call-ledger-conflict', 'Provider reconciliation could not be independently confirmed.', 409);
    }
  }
  async function owned(id, identity) {
    if (!UUID.test(id || '')) fail('invalid-call-id', 'Choose a call from this conversation.');
    const observation = await store.observe(id);
    if (!matches(observation.value, identity) || observation.value.phase === 'removed') fail('call-not-found', 'Call not found in this conversation.', 404);
    return observation;
  }
  async function releaseManuallyResolvedLock() {
    if (!effects) return;
    const id = await store.lookup('dial-lock');
    if (!id) return;
    const observation = await store.observe(id);
    const row = observation.value;
    if (!row || row.id !== id || !['prepared', 'dispatching', 'started', 'reconciled'].includes(row.phase)) return;
    const args = { to: row.request.telephoneNumber, mode: 'conversation',
      message: row.request.openingMessage, brief: toBrief(row.request) };
    const key = effectKey({ taskId: id, step: 'voicecall.initiate', args });
    const effect = await effects.get(key);
    if (effect?.action_id !== id || !['succeeded', 'failed'].includes(effect.state)
        || effect.manual_resolution !== effect.state) return;
    if (row.phase !== 'reconciled') await change(id, observation, { ...row, phase: 'reconciled', reconciledAt: now() });
    if (!await store.deleteIfEqual('dial-lock', id) && await store.lookup('dial-lock') === id) {
      fail('call-review-conflict', 'The manually resolved call lock could not be released.', 409);
    }
  }
  async function prepare(input, identity, { ownerTest = false } = {}) {
    const request = validateRequest(input);
    allowDestination(request.telephoneNumber, config);
    if (ownerTest && (historyAgentId !== 'nexus' || ownerTestNumber(config) !== request.telephoneNumber)) {
      fail('owner-test-target-unavailable', 'The configured owner-test target is unavailable.', 409);
    }
    const id = randomUUID();
    const row = { id, ...identity, request, revision: hash(request), createdAt: now(), phase: 'prepared',
      ...(ownerTest ? { ownerTest: true, reportStatus: 'not-run', reportReason: NEXUS_REPORT_NOT_RUN } : {}) };
    if (!await store.registerIfAbsent(id, row, { ttlMs })) fail('call-review-conflict', 'Call preparation conflicted.', 409);
    return view(row);
  }
  async function prepareOwnerTest(identity) {
    const telephoneNumber = ownerTestNumber(config);
    if (historyAgentId !== 'nexus' || identity?.agentId !== 'frost' || !telephoneNumber) {
      fail('owner-test-target-unavailable', 'The configured NEXUS owner-test target is unavailable for this conversation.', 409);
    }
    return prepare({
      objective: 'Verify the owner-approved NEXUS call lane; end after the connection check.',
      destinationName: 'Owner test number',
      telephoneNumber,
      category: 'other',
      openingMessage: 'Hello, I am Frost, an AI assistant. This is a brief owner-approved test call to verify the phone connection; please acknowledge and the owner will end the call.',
    }, identity, { ownerTest: true });
  }
  function view(row, call, report = row.report) {
    const terminal = call && TERMINAL.has(call.state);
    return { id: row.id, revision: row.revision, request: row.request, approvalBoundaries: APPROVALS,
      createdAt: row.createdAt, phase: row.phase, callId: row.callId || null,
      state: terminal ? call.state : row.phase === 'dispatching' ? 'unknown'
        : call ? consulting(row.callSessionKey) ? 'consulting' : call.state : row.phase,
      startedAt: call?.startedAt || null, endedAt: call?.endedAt || null,
      durationSeconds: call && (!terminal || Number.isFinite(call.endedAt))
        ? Math.max(0, Math.floor(((call.endedAt || now()) - call.startedAt) / 1000)) : null,
      terminal: Boolean(terminal), report: report || null,
      reportStatus: row.reportStatus || 'pending', reportReason: row.reportReason || null,
      ownerTest: row.ownerTest === true, cancelledByUser: row.cancelledByUser === true, ledger: null };
  }
  async function withLedger(row, receipt) {
    const key = row.effectIdempotencyKey;
    if (!key) return receipt;
    if (!effects || typeof key !== 'string' || !/^[a-f0-9]{64}$/.test(key)) {
      fail('call-ledger-conflict', 'Call ledger identity could not be verified.', 409);
    }
    const effect = await effects.get(key);
    if (!effect || effect.action_id !== row.id || effect.idempotency_key !== key || effect.tool !== 'twilio.call'
        || !['intended', 'attempting', 'succeeded', 'failed', 'unknown'].includes(effect.state)
        || effect.external_ref != null && (typeof effect.external_ref !== 'string'
          || !/^CA[0-9a-f]{32}$/i.test(effect.external_ref))
        || effect.manual_resolution != null && effect.manual_resolution !== effect.state) {
      fail('call-ledger-conflict', 'Call ledger receipt could not be verified.', 409);
    }
    const result = { ...receipt, ledger: { actionId: effect.action_id, idempotencyKey: key, state: effect.state,
      externalRef: effect.external_ref || null, manualResolution: effect.manual_resolution || null } };
    if (row.phase === 'prepared' && ['attempting', 'unknown'].includes(effect.state)) {
      return { ...result, state: 'unknown', error: 'This call action may already have been attempted. Do not retry it.' };
    }
    if (row.phase === 'prepared' && ['succeeded', 'failed'].includes(effect.state)) {
      return { ...result, state: 'reconciled', error: 'This call action is already resolved in the ledger. Prepare a new brief instead.' };
    }
    return result;
  }
  function approvalOriginMatches(origin, identity, id, revision) {
    if (!origin || typeof origin !== 'object' || Array.isArray(origin)
        || origin.kind !== 'calls-widget'
        || !UUID.test(origin.conversationId || '') || !identity.lifecycleRevision) return false;
    const sameRoot = root => root?.agentId === identity.agentId && root.sessionKey === identity.sessionKey
      && root.sessionId === identity.sessionId && root.lifecycleRevision === identity.lifecycleRevision;
    return Object.keys(origin).sort().join(',') === 'callId,callRevision,conversationId,kind,requestId,root'
      && Object.keys(origin.root || {}).sort().join(',') === 'agentId,lifecycleRevision,sessionId,sessionKey'
      && origin.callId === id && origin.callRevision === revision && UUID.test(origin.requestId || '')
      && sameRoot(origin.root);
  }
  async function start(id, revision, identity, approvalClaim = null) {
    await assertCallCurrent(identity);
    let observation = await owned(id, identity);
    let row = observation.value;
    if (row.revision !== revision) fail('call-review-conflict', 'The reviewed brief changed. Refresh before starting.', 409);
    if (row.phase !== 'prepared') return snapshotOne(row, identity);
    if (historyAgentId === 'nexus'
        && (!row.ownerTest || ownerTestNumber(config) !== row.request.telephoneNumber)) {
      fail('call-report-binding-unavailable', 'NEXUS calls are restricted to the configured owner-test target until report routing is qualified.', 409);
    }
    const ready = await readiness();
    if (!ready.ready) fail('calls-not-ready', 'Calling is not ready. Resolve the connection checks first.', 503);
    allowDestination(row.request.telephoneNumber, config);
    await releaseManuallyResolvedLock();
    const effectArgs = { to: row.request.telephoneNumber, mode: 'conversation',
      message: row.request.openingMessage, brief: toBrief(row.request) };
    const effectKeyValue = effects ? effectKey({
      taskId: id,
      step: 'voicecall.initiate',
      args: effectArgs,
    }) : null;
    if (effects) {
      if (approvalClaim) {
        if (Object.keys(approvalClaim).some(key => !['actionId', 'idempotencyKey', 'state', 'tool',
          'argsHash', 'taskId', 'toolCallId', 'intentId', 'origin'].includes(key))
            || approvalClaim.actionId !== id || approvalClaim.idempotencyKey !== effectKeyValue
            || approvalClaim.state !== 'attempting' || approvalClaim.tool !== 'twilio.call'
            || approvalClaim.argsHash !== argsHash(effectArgs) || !UUID.test(approvalClaim.intentId || '')
            || typeof approvalClaim.toolCallId !== 'string' || !approvalClaim.toolCallId
            || !approvalOriginMatches(approvalClaim.origin, identity, id, revision)
            || approvalClaim.taskId !== id || approvalClaim.toolCallId !== approvalClaim.origin.requestId) {
          fail('call-approval-receipt-required', 'The owner-approved call receipt could not be verified.', 409);
        }
        const effect = await effects.get(effectKeyValue);
        if (!effect || effect.action_id !== id || effect.idempotency_key !== effectKeyValue
            || effect.tool !== 'twilio.call' || effect.args_hash !== argsHash(effectArgs)
            || effect.task_id !== approvalClaim.taskId || effect.tool_call_id !== approvalClaim.toolCallId
            || effect.state !== 'attempting') {
          fail('call-approval-receipt-required', 'The owner-approved call receipt could not be verified.', 409);
        }
      } else {
        await effects.begin({
          actionId: id,
          idempotencyKey: effectKeyValue,
          taskId: id,
          tool: 'twilio.call',
          argsHash: argsHash(effectArgs),
        });
      }
      await change(id, observation, { ...row, effectIdempotencyKey: effectKeyValue });
      observation = await owned(id, identity);
      row = observation.value;
      if (!approvalClaim) await effects.attempting(effectKeyValue);
    }
    // Atomic global admission is retained across restarts and uncertain RPC receipts.
    // Never expire/replay an unknown dial; an operator must reconcile it explicitly.
    if (!await store.registerIfAbsent('dial-lock', id)) {
      if (effects) await effects.settle(effectKeyValue, 'unknown', { lastError: 'Call admission was not acquired' });
      fail('call-dispatch-unknown', 'Another call initiation is reserved or unresolved. Refresh or inspect native status.', 409);
    }
    const dispatched = { ...row, phase: 'dispatching', dispatchedAt: now(),
      ...(effectKeyValue ? { effectIdempotencyKey: effectKeyValue } : {}),
      callSessionKey: `agent:${historyAgentId || identity.agentId}:voice:athena:${id}` };
    try {
      const entries = (await store.entries()).map(entry => entry.value);
      if (entries.some(entry => entry.id !== id && entry.phase === 'dispatching')) {
        fail('call-dispatch-unknown', 'A previous call initiation is unresolved. Inspect native call status before retrying.', 409);
      }
      if (entries.filter(entry => entry.dispatchedAt && entry.dispatchedAt > now() - 3600000).length >= config.maxCallsPerHour) {
        fail('call-rate-limited', 'The outbound hourly call limit has been reached.', 429);
      }
      const active = await rpc('voicecall.status', {});
      if (!Array.isArray(active?.calls)) fail('call-status-unavailable', 'Native active calls could not be confirmed.', 502);
      if (active.calls.length) fail('call-already-active', 'End the active phone call before starting another.', 409);
      await change(id, observation, dispatched);
    }
    catch (error) {
      if (!await store.deleteIfEqual('dial-lock', id)) {
        fail('call-dispatch-unknown', 'Call preparation failed and its admission lock could not be released.', 502);
      }
      if (effects) await effects.settle(effectKeyValue, 'unknown', { lastError: 'Call admission failed before dispatch' });
      throw error;
    }
    let result;
    try {
      await assertCallCurrent(identity);
      result = await rpc('voicecall.initiate', {
        to: row.request.telephoneNumber, mode: 'conversation', message: row.request.openingMessage,
        brief: toBrief(row.request), sessionKey: dispatched.callSessionKey,
        ...(row.ownerTest ? {} : { requesterSessionKey: identity.sessionKey }),
      });
    } catch (error) {
      if (effects) await effects.settle(effectKeyValue, 'unknown', {
        lastError: 'Call initiation RPC disconnected before a Call SID was confirmed',
      });
      throw error;
    }
    if (result?.initiated !== true || !UUID.test(result.callId || '')) {
      if (effects) await effects.settle(effectKeyValue, 'unknown', {
        lastError: 'Call initiation returned without a confirmed Call SID',
      });
      fail('call-dispatch-unknown', 'Call initiation was not confirmed. Do not redial; inspect native call status.', 502);
    }
    const current = await store.observe(id);
    await change(id, current, { ...dispatched, phase: 'started', callId: result.callId });
    if (!effects && !await store.deleteIfEqual('dial-lock', id)) fail('call-dispatch-unknown', 'The call started but its admission lock could not be released. Inspect native status.', 502);
    return snapshotOne({ ...dispatched, phase: 'started', callId: result.callId }, identity);
  }
  async function history(row, assertAllowed = () => {}) {
    const messages = [];
    let offset = 0;
    for (let page = 0; page < 10; page++) {
      assertAllowed();
      const result = await rpc('chat.history', { sessionKey: row.sessionKey, agentId: row.agentId,
        limit: 100, maxBytes: 524288, toolResultMaxChars: 2000, offset });
      assertAllowed();
      if (result?.sessionKey !== row.sessionKey || result.sessionId !== row.sessionId) {
        fail('call-session-retired', 'The call report belongs to a different native session generation.', 409);
      }
      messages.push(...deliveredMessages(result, row.callId));
      if (!result.hasMore) return { messages, complete: true };
      if (!Number.isInteger(result.nextOffset) || result.nextOffset <= offset) break;
      offset = result.nextOffset;
    }
    return { messages, complete: false };
  }
  async function snapshotOne(row, identity, includeTranscript = false) {
    if (!row.callId) return withLedger(row, { ...view(row), transcript: [], transcriptComplete: true });
    const raw = await rpc('voicecall.status', { callId: row.callId });
    const call = raw?.found === false && row.terminalCall ? row.terminalCall : raw?.call;
    if ((!row.terminalCall && raw?.found !== true) || call?.callId !== row.callId || !STATES.has(call.state)
        || !Number.isFinite(call.startedAt)) {
      let manuallyResolved = false;
      if (effects) {
        const effectArgs = { to: row.request.telephoneNumber, mode: 'conversation',
          message: row.request.openingMessage, brief: toBrief(row.request) };
        const key = effectKey({ taskId: row.id, step: 'voicecall.initiate', args: effectArgs });
        manuallyResolved = await markUnknown(key, 'Native call status could not confirm the Twilio call outcome');
      }
      return withLedger(row, { ...view(row), state: manuallyResolved ? 'reconciled' : 'unknown',
        error: manuallyResolved ? 'The owner resolved this effect; native call status is unavailable.'
          : 'Native call status is unavailable. No redial is authorized.',
        transcript: [], transcriptComplete: false });
    }
    if (TERMINAL.has(call.state) && !row.terminalCall) {
      const observation = await owned(row.id, identity);
      const terminalCall = { callId: row.callId, state: call.state, startedAt: call.startedAt,
        ...(Number.isFinite(call.endedAt) ? { endedAt: call.endedAt } : {}) };
      if (effects) {
        const effectArgs = { to: row.request.telephoneNumber, mode: 'conversation',
          message: row.request.openingMessage, brief: toBrief(row.request) };
        const key = effectKey({ taskId: row.id, step: 'voicecall.initiate', args: effectArgs });
        const evidence = await reconcileCall?.(row);
        if (!evidence?.confirmed || !/^CA[0-9a-f]{32}$/i.test(evidence.externalRef || '')
            || !['succeeded', 'failed'].includes(evidence.state)) {
          const manuallyResolved = await markUnknown(key, 'Twilio call outcome could not be confirmed');
          return withLedger(row, { ...view(row, call), state: manuallyResolved ? 'reconciled' : 'unknown',
            error: manuallyResolved ? 'The owner resolved this effect; Twilio outcome was not independently confirmed.'
              : 'Twilio outcome is unconfirmed. No redial is authorized.', transcript: [], transcriptComplete: false });
        }
        await settleEvidence(key, evidence);
      }
      await change(row.id, observation, { ...observation.value, terminalCall });
      if (effects && await store.lookup('dial-lock') === row.id && !await store.deleteIfEqual('dial-lock', row.id)) {
        fail('call-dispatch-unknown', 'The verified call lock could not be released.', 502);
      }
      row = (await owned(row.id, identity)).value;
    }
    if (!effects && row.phase === 'started' && await store.lookup('dial-lock') === row.id
        && !await store.deleteIfEqual('dial-lock', row.id) && await store.lookup('dial-lock') === row.id) {
      fail('call-dispatch-unknown', 'The confirmed call still holds an admission lock. Refresh native status.', 502);
    }
    let messages = [];
    let complete = true;
    if (row.reportStatus !== 'not-run' && (includeTranscript || TERMINAL.has(call.state) && !row.reportStatus)) {
      const delivered = await history(row);
      messages = delivered.messages; complete = delivered.complete;
      const reportText = messages.findLast(text => text.startsWith(`Voice call ${row.callId}\n`));
      if (TERMINAL.has(call.state) && reportText && !row.reportStatus) {
        const observation = await owned(row.id, identity);
        if (!observation.value.reportStatus) {
          await change(row.id, observation, { ...observation.value, reportStatus: 'processing' });
          try {
            const report = projectReport(await summarize(reportText, identity.agentId));
            // Transport completion alone does not establish task success.
            const latest = await owned(row.id, identity);
            await change(row.id, latest, { ...latest.value, report, reportStatus: 'complete' });
          } catch (error) {
            const latest = await owned(row.id, identity);
            await change(row.id, latest, { ...latest.value, reportStatus: 'unavailable' });
            throw error;
          }
        }
        row = (await owned(row.id, identity)).value;
      }
    }
    return withLedger(row, { ...view(row, call), transcript: includeTranscript ? transcriptLines(messages, row.callId) : [], transcriptComplete: complete,
      ...(TERMINAL.has(call.state) && !row.report ? {
        fallbackOutcome: row.cancelledByUser ? 'cancelled' : ['error', 'failed'].includes(call.state) ? 'failed'
          : ['no-answer', 'busy', 'voicemail'].includes(call.state) ? 'unavailable' : 'follow-up-needed',
      } : {}),
      transcriptNotice: row.reportStatus === 'not-run' ? row.reportReason
        : 'Final speech arrives in native batches, not word by word. Missing delivery is not silence.' });
  }
  async function snapshot(identity) {
    const rows = (await store.entries()).map(entry => entry.value).filter(row => matches(row, identity) && row.phase !== 'removed')
      .sort((a, b) => b.createdAt - a.createdAt).slice(0, 20);
    const calls = [];
    for (const row of rows) calls.push(await snapshotOne(row, identity, row.phase === 'started' && !row.terminalCall));
    return { source: 'frost-calls', calls };
  }
  async function end(id, identity) {
    const observation = await owned(id, identity);
    const row = observation.value;
    if (!row.callId) fail('call-not-active', 'No confirmed active call is attached to this brief.', 409);
    const before = await snapshotOne(row, identity);
    if (!before.terminal) {
      const result = await rpc('voicecall.end', { callId: row.callId });
      if (result?.success !== true) fail('call-end-unconfirmed', 'Hang-up was not confirmed. Refresh native call status.', 502);
      const current = await owned(id, identity);
      await change(id, current, { ...current.value, cancelledByUser: true });
    }
    return snapshotOne((await owned(id, identity)).value, identity, true);
  }
  async function steer(id, message, identity) {
    const row = (await owned(id, identity)).value;
    if (!row.callId || typeof message !== 'string' || !message.trim() || message.length > 500) {
      fail('invalid-call-guidance', 'Choose an active call and provide concise guidance.');
    }
    const result = await rpc('voicecall.steer', { callId: row.callId, message: message.trim(), mode: 'guidance' });
    if (result?.success !== true) fail('call-guidance-unconfirmed', 'Call guidance was not confirmed.', 502);
    return { accepted: true };
  }
  async function reconcile(id, revision, identity) {
    const observation = await owned(id, identity);
    const row = observation.value;
    if (!['dispatching', 'started'].includes(row.phase) || row.revision !== revision) fail('call-review-conflict', 'Only an unresolved initiation can be reconciled.', 409);
    let evidence = null;
    if (typeof reconcileCall === 'function') {
      try { evidence = await reconcileCall(row); } catch { evidence = null; }
    }
    if (!evidence?.confirmed || !/^CA[0-9a-f]{32}$/i.test(evidence.externalRef || '')
        || !['succeeded', 'failed'].includes(evidence.state)) {
      if (effects) {
        const effectArgs = { to: row.request.telephoneNumber, mode: 'conversation',
          message: row.request.openingMessage, brief: toBrief(row.request) };
        const key = effectKey({ taskId: id, step: 'voicecall.initiate', args: effectArgs });
        await markUnknown(key, 'Twilio reconciliation lacked a unique confirmed Call SID');
      }
      fail('call-reconciliation-unconfirmed', 'Twilio reconciliation lacked a unique confirmed Call SID. No redial is authorized.', 502);
    }
    if (effects) {
      const effectArgs = { to: row.request.telephoneNumber, mode: 'conversation',
        message: row.request.openingMessage, brief: toBrief(row.request) };
      const key = effectKey({ taskId: id, step: 'voicecall.initiate', args: effectArgs });
      await settleEvidence(key, evidence);
    }
    const lock = await store.lookup('dial-lock');
    if (lock === id && !await store.deleteIfEqual('dial-lock', id)) {
      fail('call-dispatch-unknown', 'Call reconciliation could not release its admission lock.', 502);
    }
    await change(id, observation, { ...row, phase: 'reconciled', reconciledAt: now() });
    return withLedger(row, view({ ...row, phase: 'reconciled' }));
  }
  function retainedScope() {
    if (!/^[a-z0-9_-]{1,80}$/i.test(historyAgentId || '')) fail('call-owner-unavailable', 'Configure the owning Frost agent before reading deployment call history.', 409);
    return { kind: HISTORY_SCOPE, agentId: historyAgentId, currentState: 'cached-only', providerWide: false };
  }
  const retainedAgent = id => id === historyAgentId
    || historyAgentId === 'frost' && id === 'frost-mind'
    || historyAgentId === 'nexus' && (id === 'frost' || id === 'frost-mind');
  const origin = row => ({ agentId: row.agentId, sessionKey: row.sessionKey, sessionId: row.sessionId });
  function retainedView(row) {
    return { ...view(row, row.terminalCall), origin: origin(row),
      ...(row.phase === 'started' && !row.terminalCall ? { state: 'unknown',
        error: 'This retained record has no confirmed terminal state. Open detail for current native status; no redial is authorized.' } : {}),
      transcript: [], transcriptComplete: false,
      transcriptNotice: row.reportStatus === 'not-run' ? row.reportReason
        : 'Retained local metadata only. Open this record for an exact-bound native transcript; missing delivery is not silence.' };
  }
  async function retainedRow(id, readOnly = true) {
    retainedScope();
    if (!UUID.test(id || '')) fail('invalid-call-id', 'Choose a retained local call.');
    const observation = await store.observe(id);
    if (!observation.value || !(readOnly ? retainedAgent(observation.value.agentId)
      : observation.value.agentId === historyAgentId) || observation.value.phase === 'removed') {
      fail('call-not-found', 'Retained call not found in the configured owning agent scope.', 404);
    }
    return observation;
  }
  async function retainedHistory(input = {}) {
    assertHistoryCurrent();
    const scope = retainedScope();
    const allowed = ['search', 'state', 'outcome', 'after', 'before', 'limit', 'cursor'];
    const invalid = () => fail('invalid-call-history-query', 'Use a bounded history page and valid local-record filters.');
    if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).some(key => !allowed.includes(key))) invalid();
    const limit = input.limit ?? 25;
    if (!Number.isInteger(limit) || limit < 1 || limit > 50
        || input.search !== undefined && (typeof input.search !== 'string' || input.search.length > 120)
        || input.state !== undefined && !['prepared', 'unknown', 'reconciled', ...TERMINAL].includes(input.state)
        || input.outcome !== undefined && !['completed', 'unavailable', 'follow-up-needed', 'failed', 'cancelled', 'pending'].includes(input.outcome)) invalid();
    const instant = value => typeof value === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?Z$/.test(value) && Number.isFinite(Date.parse(value));
    if (['after', 'before'].some(key => input[key] !== undefined && !instant(input[key]))
        || input.after && input.before && Date.parse(input.after) >= Date.parse(input.before)) invalid();
    const filters = { search: (input.search || '').trim().toLowerCase(), state: input.state || '',
      outcome: input.outcome || '', after: input.after || '', before: input.before || '' };
    const filterHash = hash([historyAgentId, filters]);
    let cursor = null;
    if (input.cursor !== undefined) {
      if (typeof input.cursor !== 'string' || input.cursor.length > 600 || !/^[A-Za-z0-9_-]+$/.test(input.cursor)) invalid();
      try { cursor = JSON.parse(Buffer.from(input.cursor, 'base64url').toString('utf8')); } catch { invalid(); }
      if (!cursor || Object.keys(cursor).some(key => !['id', 'createdAt', 'filterHash'].includes(key))
          || !UUID.test(cursor.id || '') || !Number.isSafeInteger(cursor.createdAt) || cursor.filterHash !== filterHash) invalid();
    }
    const entries = await store.entries();
    assertHistoryCurrent();
    if (!Array.isArray(entries) || entries.length > 500) fail('call-history-unavailable', 'The retained-call store exceeds its qualified scan bound.', 502);
    const rows = [];
    for (const entry of entries) {
      const row = entry.value;
      if (!row || !retainedAgent(row.agentId) || row.phase === 'removed') continue;
      const call = retainedView(row);
      if ((!filters.search
        || [call.request.destinationName, call.request.telephoneNumber, call.request.objective, call.report?.summary]
          .filter(Boolean).join('\n').toLowerCase().includes(filters.search))
        && (!filters.state || call.state === filters.state)
        && (!filters.outcome || (call.report?.outcome || 'pending') === filters.outcome)
        && (!filters.after || call.createdAt >= Date.parse(filters.after))
        && (!filters.before || call.createdAt < Date.parse(filters.before))) rows.push({ row, call });
    }
    rows.sort((a, b) => b.call.createdAt - a.call.createdAt || b.call.id.localeCompare(a.call.id));
    const afterCursor = rows.filter(({ call }) => !cursor || call.createdAt < cursor.createdAt
      || call.createdAt === cursor.createdAt && call.id.localeCompare(cursor.id) < 0);
    const selected = afterCursor.slice(0, limit), last = selected.at(-1);
    const calls = [];
    for (const item of selected) calls.push(await withLedger(item.row, item.call));
    const nextCursor = afterCursor.length > limit ? Buffer.from(JSON.stringify({
      id: last.call.id, createdAt: last.call.createdAt, filterHash,
    })).toString('base64url') : null;
    return { source: 'frost-calls-history', operation: 'list', scope, provider: PROVIDER_HISTORY, calls,
      page: { limit, returned: calls.length, matching: rows.length, nextCursor } };
  }
  async function retainedDetail(id) {
    assertHistoryCurrent();
    const scope = retainedScope(), row = (await retainedRow(id)).value;
    let call = retainedView(row);
    if (row.callId) {
      const raw = await rpc('voicecall.status', { callId: row.callId });
      assertHistoryCurrent();
      const status = raw?.found === false ? row.terminalCall : raw?.found === true ? raw.call : null;
      if (status?.callId === row.callId && STATES.has(status.state) && Number.isFinite(status.startedAt)) {
        call = await withLedger(row, { ...call, ...view(row, status) });
      } else call = { ...call, state: 'unknown', terminal: false, error: 'Current native call status is unavailable. No action or redial is authorized.' };
      let authorized = false;
      try {
        if (typeof authorizeHistory !== 'function') fail('call-history-unavailable', 'Exact source-session authority is unavailable.', 409);
        await authorizeHistory(origin(row));
        authorized = true;
      } catch {
        call.transcriptNotice = 'The original native session is retired, archived or unavailable. No transcript was read from another session generation.';
      }
      if (authorized) {
        const delivered = await history(row, assertHistoryCurrent);
        await authorizeHistory(origin(row));
        assertHistoryCurrent();
        const lines = transcriptLines(delivered.messages, row.callId);
        let bytes = 0;
        call.transcript = [];
        for (const line of lines) {
          const length = Buffer.byteLength(line, 'utf8');
          if (call.transcript.length >= 500 || bytes + length > 128 * 1024) break;
          call.transcript.push(line); bytes += length;
        }
        call.transcriptComplete = delivered.complete && call.transcript.length === lines.length;
        call.transcriptNotice = 'Delivered native transcript for this exact stored source session, bounded to 500 complete speech lines / 128 KiB. Missing delivery is not silence.'
          + (call.transcript.length !== lines.length ? ' Transcript output bound reached.' : '');
      }
    } else { call.transcriptComplete = true; call.transcriptNotice = 'No carrier call or transcript is attached to this local record.'; }
    if (!call.ledger) call = await withLedger(row, call);
    await retainedRow(id);
    assertHistoryCurrent();
    return { source: 'frost-calls-history', operation: 'detail', scope, provider: PROVIDER_HISTORY, call };
  }
  async function retainedProviderEvidence(id) {
    const unavailable = () => fail('call-provider-evidence-unavailable', 'Exact provider evidence could not be verified.', 502);
    assertHistoryCurrent();
    const row = (await retainedRow(id)).value;
    if (row.id !== id || !['dispatching', 'started'].includes(row.phase) || !UUID.test(row.callId || '')
        || typeof readProviderEvidence !== 'function') unavailable();
    const ledger = (await withLedger(row, view(row))).ledger;
    assertHistoryCurrent();
    if (!ledger || !ledger.externalRef) unavailable();
    const response = await rpc('voicecall.status', { callId: row.callId });
    assertHistoryCurrent();
    const call = response?.call;
    if (response?.found !== true || call?.callId !== row.callId || call.provider !== 'twilio'
        || call.direction !== 'outbound' || call.providerCallId !== ledger.externalRef) unavailable();
    const evidence = await readProviderEvidence(ledger.externalRef);
    assertHistoryCurrent();
    const current = (await retainedRow(id)).value;
    if (current.phase !== row.phase || current.callId !== row.callId || current.effectIdempotencyKey !== row.effectIdempotencyKey
        || current.revision !== row.revision || evidence?.sid !== ledger.externalRef) unavailable();
    const currentLedger = (await withLedger(current, view(current))).ledger;
    assertHistoryCurrent();
    if (currentLedger?.externalRef !== ledger.externalRef) unavailable();
    return { source: 'frost-calls-provider-evidence', id, ...evidence };
  }
  async function redactRecords(records, resolve, terminalOnly = false) {
    if (!Array.isArray(records) || !records.length || records.length > 20
        || new Set(records.map(row => row?.id)).size !== records.length) {
      fail('invalid-call-removal', 'Select up to twenty reviewed local records.');
    }
    const observations = [];
    for (const record of records) {
      if (!record || Object.keys(record).some(key => !['id', 'revision'].includes(key))) fail('invalid-call-removal', 'Invalid local record selection.');
      const observation = await resolve(record.id);
      const row = observation.value;
      const ledgerReceipt = await withLedger(row, view(row, row.terminalCall));
      if (['attempting', 'unknown'].includes(ledgerReceipt.ledger?.state)) {
        fail('call-removal-blocked', 'An unresolved ledger effect is locked. Resolve it before removing this local record.', 409);
      }
      if (row.revision !== record.revision || await store.lookup('dial-lock') === row.id
          || !(!terminalOnly && row.phase === 'prepared' && !row.callId && !row.effectIdempotencyKey || row.phase === 'started'
            && UUID.test(row.callId || '') && row.terminalCall?.callId === row.callId
            && Number.isFinite(row.terminalCall.startedAt) && TERMINAL.has(row.terminalCall.state))) {
        fail('call-removal-blocked', 'Only reviewed unused briefs or confirmed ended calls can be removed. Active and uncertain calls are retained.', 409);
      }
      if (row.callId) {
        const status = await rpc('voicecall.status', { callId: row.callId });
        if (!(status?.found === false || status?.found === true && status.call?.callId === row.callId
            && TERMINAL.has(status.call.state))) {
          fail('call-removal-blocked', 'Native call status is active or uncertain. The local record was retained.', 409);
        }
      }
      observations.push(observation);
    }
    for (const observation of observations) {
      const row = observation.value;
      // Redact personal history, retaining only admission accounting until its normal expiry.
      // Deleting that ledger would let clearing history bypass the hourly dial limit.
      await change(row.id, observation, { id: row.id, ...origin(row), phase: 'removed',
        ...(row.dispatchedAt ? { dispatchedAt: row.dispatchedAt } : {}), removedAt: now(), terminalCall: null });
    }
    return { removed: observations.map(item => item.value.id), providerDeleted: false };
  }
  async function removeLocal(records, identity) { return redactRecords(records, id => owned(id, identity)); }
  async function removeHistory(records) {
    const scope = retainedScope();
    return { source: 'frost-calls-history', operation: 'remove-local', scope,
      ...await redactRecords(records, id => retainedRow(id, false), true) };
  }
  return { prepare, prepareOwnerTest, start, snapshot, end, steer, reconcile, removeLocal, retainedHistory, retainedDetail, retainedProviderEvidence, removeHistory, detail: async (id, identity) =>
    snapshotOne((await owned(id, identity)).value, identity, true) };
}
module.exports = { createCallEngine, deliveredMessages, projectReport, TERMINAL, HISTORY_SCOPE };
