'use strict';

const { randomUUID, createHash } = require('node:crypto');
const { UUID, validateRequest, toBrief, allowDestination, APPROVALS, fail } = require('./request.cjs');
const TERMINAL = new Set(['completed', 'hangup-user', 'hangup-bot', 'timeout', 'error', 'failed', 'no-answer', 'busy', 'voicemail']);
const STATES = new Set(['initiated', 'ringing', 'answered', 'active', 'speaking', 'listening', ...TERMINAL]);
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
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
function createCallEngine({ store, rpc, readiness, config, summarize, consulting = () => false, now = Date.now }) {
  const ttlMs = config.retentionDays * 86400000;
  async function change(id, observation, value) {
    const result = await store.compareAndApply(id, observation.comparison,
      { operation: 'update', action: 'set', value,
        ...(['prepared', 'reconciled'].includes(value.phase) || value.terminalCall ? { ttlMs } : {}) });
    if (!['applied', 'unchanged'].includes(result.status)) fail('call-review-conflict', 'The call changed. Refresh before acting.', 409);
  }
  const matches = (row, identity) => row && row.sessionKey === identity.sessionKey && row.sessionId === identity.sessionId
    && row.agentId === identity.agentId;
  async function owned(id, identity) {
    if (!UUID.test(id || '')) fail('invalid-call-id', 'Choose a call from this conversation.');
    const observation = await store.observe(id);
    if (!matches(observation.value, identity)) fail('call-not-found', 'Call not found in this conversation.', 404);
    return observation;
  }
  async function prepare(input, identity) {
    const request = validateRequest(input);
    allowDestination(request.telephoneNumber, config);
    const id = randomUUID();
    const row = { id, ...identity, request, revision: hash(request), createdAt: now(), phase: 'prepared' };
    if (!await store.registerIfAbsent(id, row, { ttlMs })) fail('call-review-conflict', 'Call preparation conflicted.', 409);
    return view(row);
  }
  function view(row, call, report = row.report) {
    const terminal = call && TERMINAL.has(call.state);
    return { id: row.id, revision: row.revision, request: row.request, approvalBoundaries: APPROVALS,
      createdAt: row.createdAt, phase: row.phase, callId: row.callId || null,
      state: terminal ? call.state : row.phase === 'dispatching' ? 'unknown'
        : call ? consulting(row.callSessionKey) ? 'consulting' : call.state : row.phase,
      startedAt: call?.startedAt || null, endedAt: call?.endedAt || null,
      durationSeconds: call ? Math.max(0, Math.floor(((call.endedAt || now()) - call.startedAt) / 1000)) : null,
      terminal: Boolean(terminal), report: report || null,
      reportStatus: row.reportStatus || 'pending', cancelledByUser: row.cancelledByUser === true };
  }
  async function start(id, revision, identity) {
    const observation = await owned(id, identity);
    const row = observation.value;
    if (row.revision !== revision) fail('call-review-conflict', 'The reviewed brief changed. Refresh before starting.', 409);
    if (row.phase !== 'prepared') return snapshotOne(row, identity);
    const ready = await readiness();
    if (!ready.ready) fail('calls-not-ready', 'Calling is not ready. Resolve the connection checks first.', 503);
    allowDestination(row.request.telephoneNumber, config);
    // Atomic global admission is retained across restarts and uncertain RPC receipts.
    // Never expire/replay an unknown dial; an operator must reconcile it explicitly.
    if (!await store.registerIfAbsent('dial-lock', id)) fail('call-dispatch-unknown', 'Another call initiation is reserved or unresolved. Refresh or inspect native status.', 409);
    const dispatched = { ...row, phase: 'dispatching', dispatchedAt: now(),
      callSessionKey: `agent:${identity.agentId}:voice:athena:${id}` };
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
      throw error;
    }
    const result = await rpc('voicecall.initiate', {
      to: row.request.telephoneNumber, mode: 'conversation', message: row.request.openingMessage,
      brief: toBrief(row.request), sessionKey: dispatched.callSessionKey, requesterSessionKey: identity.sessionKey,
    });
    if (result?.initiated !== true || !UUID.test(result.callId || '')) {
      fail('call-dispatch-unknown', 'Call initiation was not confirmed. Do not redial; inspect native call status.', 502);
    }
    const current = await store.observe(id);
    await change(id, current, { ...dispatched, phase: 'started', callId: result.callId });
    if (!await store.deleteIfEqual('dial-lock', id)) fail('call-dispatch-unknown', 'The call started but its admission lock could not be released. Inspect native status.', 502);
    return snapshotOne({ ...dispatched, phase: 'started', callId: result.callId }, identity);
  }
  async function history(row) {
    const messages = [];
    let offset = 0;
    for (let page = 0; page < 10; page++) {
      const result = await rpc('chat.history', { sessionKey: row.sessionKey, agentId: row.agentId,
        sessionId: row.sessionId, limit: 100, maxBytes: 524288, toolResultMaxChars: 2000, offset });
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
    if (!row.callId) return { ...view(row), transcript: [], transcriptComplete: true };
    const raw = await rpc('voicecall.status', { callId: row.callId });
    const call = raw?.found === false && row.terminalCall ? row.terminalCall : raw?.call;
    if ((!row.terminalCall && raw?.found !== true) || call?.callId !== row.callId || !STATES.has(call.state)
        || !Number.isFinite(call.startedAt)) {
      return { ...view(row), state: 'unknown', error: 'Native call status is unavailable. No redial is authorized.',
        transcript: [], transcriptComplete: false };
    }
    if (TERMINAL.has(call.state) && !row.terminalCall) {
      const observation = await owned(row.id, identity);
      const terminalCall = { callId: row.callId, state: call.state, startedAt: call.startedAt,
        ...(Number.isFinite(call.endedAt) ? { endedAt: call.endedAt } : {}) };
      await change(row.id, observation, { ...observation.value, terminalCall });
      row = (await owned(row.id, identity)).value;
    }
    if (row.phase === 'started' && await store.lookup('dial-lock') === row.id
        && !await store.deleteIfEqual('dial-lock', row.id) && await store.lookup('dial-lock') === row.id) {
      fail('call-dispatch-unknown', 'The confirmed call still holds an admission lock. Refresh native status.', 502);
    }
    let messages = [];
    let complete = true;
    if (includeTranscript || TERMINAL.has(call.state) && !row.reportStatus) {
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
    const transcript = includeTranscript ? messages.filter(text =>
      text.startsWith(`Voice call ${row.callId}, live transcript:\n`)).flatMap(text =>
      text.slice(text.indexOf('\n') + 1).split('\n').filter(line => /^(Assistant|Callee): /.test(line))) : [];
    // Full report supersedes the live batches; do not display both copies.
    const full = includeTranscript && messages.findLast(text => text.includes('\nTranscript:\n'));
    return { ...view(row, call), transcript: full ? full.split('\nTranscript:\n')[1].split('\n')
      .filter(line => /^(Assistant|Callee): /.test(line)) : transcript, transcriptComplete: complete,
      ...(TERMINAL.has(call.state) && !row.report ? {
        fallbackOutcome: row.cancelledByUser ? 'cancelled' : ['error', 'failed'].includes(call.state) ? 'failed'
          : ['no-answer', 'busy', 'voicemail'].includes(call.state) ? 'unavailable' : 'follow-up-needed',
      } : {}),
      transcriptNotice: 'Final speech arrives in native batches, not word by word. Missing delivery is not silence.' };
  }
  async function snapshot(identity) {
    const rows = (await store.entries()).map(entry => entry.value).filter(row => matches(row, identity))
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
    if (!['dispatching', 'reconciled'].includes(row.phase) || row.revision !== revision) fail('call-review-conflict', 'Only an unresolved initiation can be reconciled.', 409);
    const active = await rpc('voicecall.status', {});
    if (!Array.isArray(active?.calls) || active.calls.length) {
      fail('call-already-active', 'End and verify all native and carrier calls before releasing an unresolved initiation.', 409);
    }
    // This operation is UI-only: the operator has explicitly verified Twilio as well.
    await change(id, observation, { ...row, phase: 'reconciled', reconciledAt: now() });
    const lock = await store.lookup('dial-lock');
    if (lock === id && !await store.deleteIfEqual('dial-lock', id)) {
      fail('call-dispatch-unknown', 'Call reconciliation could not release its admission lock.', 502);
    }
    return view({ ...row, phase: 'reconciled' });
  }
  return { prepare, start, snapshot, end, steer, reconcile, detail: async (id, identity) =>
    snapshotOne((await owned(id, identity)).value, identity, true) };
}
module.exports = { createCallEngine, deliveredMessages, projectReport, TERMINAL };
