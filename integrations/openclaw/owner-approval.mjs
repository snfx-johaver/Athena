import effectKeys from './snfx-calls/effect-key.cjs';

const { argsHash } = effectKeys;
const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const text = value => typeof value === 'string' && value.length > 0 && value.length <= 1024
  && !/[\u0000-\u001f\u007f]/.test(value);
const fail = code => { throw Object.assign(new Error(code), { code }); };
const stable = value => Array.isArray(value) ? value.map(stable)
  : value && typeof value === 'object'
    ? Object.fromEntries(Object.keys(value).sort().map(key => [key, stable(value[key])])) : value;

function sessionGeneration(agentId, sessionKey, entry, runId) {
  if (!entry || entry.sessionId === undefined || !text(entry.lifecycleRevision)
      || !text(agentId) || !text(sessionKey) || !UUID.test(entry.sessionId || '')
      || !UUID.test(runId || '')) fail('approval-origin-unverified');
  return { agentId, sessionKey, sessionId: entry.sessionId,
    lifecycleRevision: entry.lifecycleRevision, runId };
}

function sessionRef(agentId, sessionKey, entry) {
  if (!entry || !UUID.test(entry.sessionId || '') || !text(entry.lifecycleRevision)
      || !text(agentId) || !text(sessionKey)) fail('approval-origin-unverified');
  return { agentId, sessionKey, sessionId: entry.sessionId };
}

function originInput(context, getEntry) {
  const toolCallId = context?.toolCallId;
  if (!text(toolCallId) || !UUID.test(context?.runId || '')
      || !text(context?.agentId) || !text(context?.sessionKey)) fail('approval-origin-unverified');
  const childEntry = getEntry(context.agentId, context.sessionKey);
  if (childEntry?.sessionId !== context.sessionId) fail('approval-origin-unverified');
  if (!childEntry.parentSessionKey) {
    const root = sessionGeneration(context.agentId, context.sessionKey, childEntry, context.runId);
    return { kind: 'owner-turn', conversationId: root.sessionId, root, toolCallId };
  }
  const match = /^agent:([^:]+):/.exec(childEntry.parentSessionKey);
  if (!match || context.agentId !== 'nexus') fail('approval-origin-unverified');
  const rootEntry = getEntry(match[1], childEntry.parentSessionKey);
  const root = sessionRef(match[1], childEntry.parentSessionKey, rootEntry);
  return { conversationId: root.sessionId, root,
    child: sessionGeneration(context.agentId, context.sessionKey, childEntry, context.runId), toolCallId };
}

export function createOwnerApprovalClient({ baseUrl, bearer, tool, getEntry, fetchImpl = globalThis.fetch,
  pollIntervalMs = 250, now = Date.now, sleep = (ms, signal) => new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener('abort', () => { clearTimeout(timer); reject(signal.reason); }, { once: true });
  }) }) {
  async function request(operation, input, signal, check) {
    check();
    if (!/^https?:\/\//.test(baseUrl || '') || typeof bearer !== 'string' || !bearer) {
      fail('approval-bridge-unconfigured');
    }
    const response = await fetchImpl(baseUrl.replace(/\/$/, '') + '/api/communication/native/frost-approval-receipts', {
      method: 'POST', redirect: 'error',
      headers: { Authorization: 'Bearer ' + bearer, 'Content-Type': 'application/json' },
      body: JSON.stringify({ operation, ...input }),
      signal: AbortSignal.any([signal, AbortSignal.timeout(10000)].filter(Boolean)),
    });
    let body;
    try { body = await response.json(); }
    catch { fail('approval-bridge-invalid-response'); }
    check();
    if (!response.ok || body?.source !== 'frost-approval-receipts') {
      throw Object.assign(new Error(body?.code || 'approval-bridge-unavailable'), {
        code: body?.code || 'approval-bridge-unavailable',
      });
    }
    return body;
  }

  async function claim({ action, context, signal, check, beforeClaim }) {
    const input = originInput(context, getEntry);
    const staged = await request('stage', { tool, action, origin: input }, signal, check);
    const intent = staged.intent;
    if (!intent || !UUID.test(intent.id || '') || intent.tool !== tool
        || JSON.stringify(stable(intent.action)) !== JSON.stringify(stable(action))
        || !intent.origin || !Number.isFinite(Date.parse(intent.expires_at))) {
      fail('approval-bridge-invalid-response');
    }
    while (now() < Date.parse(intent.expires_at)) {
      check();
      const current = await request('status', {
        id: intent.id, tool, action, origin: intent.origin,
      }, signal, check);
      if (current.state === 'approved') {
        await beforeClaim?.();
        check();
        const claimed = await request('claim', {
          id: intent.id, tool, action, origin: intent.origin,
        }, signal, check);
        const receipt = claimed.claim;
        if (!receipt || receipt.intentId !== intent.id || receipt.tool !== tool
            || receipt.state !== 'attempting' || !/^[a-f0-9]{64}$/.test(receipt.idempotencyKey || '')
            || receipt.argsHash !== argsHash(action)
            || receipt.taskId !== (intent.origin.child?.runId || intent.origin.root.runId)
            || receipt.toolCallId !== context.toolCallId) {
          fail('approval-bridge-invalid-response');
        }
        return receipt;
      }
      if (current.state === 'denied') fail('owner-approval-denied');
      if (current.state === 'expired') fail('owner-approval-expired');
      if (current.state !== 'pending') fail('owner-approval-unavailable');
      await sleep(Math.min(pollIntervalMs, Math.max(0, Date.parse(intent.expires_at) - now())), signal);
    }
    fail('owner-approval-expired');
  }

  return { claim };
}
