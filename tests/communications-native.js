'use strict';
const assert = require('node:assert/strict');
const { test } = require('node:test');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const fs = require('node:fs');
const { MESSAGING_DISCOVERY_POINTER, MESSAGING_TOOL_GUIDANCE } = require('../integrations/openclaw/snfx-communications/guidance.cjs');
const { MESSAGING_CORE_DENY, MESSAGING_MCP_INCLUDE, hasCoreMessagingDenials } = require('../integrations/openclaw/snfx-communications/boundary.cjs');
const { argsHash } = require('../integrations/openclaw/snfx-calls/effect-key.cjs');
const root = path.join(__dirname, '..', 'integrations', 'openclaw', 'snfx-communications');
const load = name => import(pathToFileURL(path.join(root, name)).href);
const stamp = '2026-11-11T10:00:00.000Z', now = Date.parse(stamp);
const caller = { sessionKey: 'agent:main:personal', sessionId: '00000000-0000-4000-8000-000000000001', lifecycleRevision: 'caller-v1' };
const source = { sessionKey: 'agent:main:signal:direct:fixture', sessionId: '00000000-0000-4000-8000-000000000002',
  lifecycleRevision: 'signal-v1' };
async function fixture() {
  const { createAccessStore } = await load('access.mjs');
  const { createSignalReader } = await load('history.mjs');
  const { createMessagingSender } = await load('send-policy.mjs');
  let state, saves = 0, current = true, clock = now, sent = 0, sourceHash = 'fixture-source-v1';
  const entries = new Map([
    [caller.sessionKey, { ...caller, chatType: 'direct' }],
    [source.sessionKey, { ...source, chatType: 'direct', channel: 'signal',
      origin: { provider: 'signal', chatType: 'direct', accountId: 'default' } }],
  ]);
  const getEntry = (agentId, key) => agentId === 'main' ? entries.get(key) : undefined;
  const store = createAccessStore({ rootDir: path.join(root, 'synthetic-private-state-never-created'),
    withLock: async (_filePath, work) => work(),
    readFile() { if (state === undefined) throw Object.assign(new Error('missing fixture'), { code: 'ENOENT' }); return state; },
    async writeFile({ content, durable }) { assert.equal(durable, true); state = content; saves++; },
  });
  const grant = { agentId: 'main', callers: [caller], signalSources: [source], signalRead: true, whatsappRead: true,
    signalSend: true, whatsappSend: true, signalRecipients: ['+15555550123'] };
  await store.update({ expectedRevision: 'unconfigured', grant }, () => {}, () => {});
  const config = { plugins: { entries: { 'snfx-communications': { enabled: true } } }, tools: { deny: [...MESSAGING_CORE_DENY] },
    mcp: { servers: { whatsapp: { enabled: true, transport: 'streamable-http', url: 'https://fixture.invalid/mcp',
      toolFilter: { include: [...MESSAGING_MCP_INCLUDE.whatsapp] } } } },
    channels: { signal: { enabled: true, dmPolicy: 'pairing', groupPolicy: 'disabled', transport: { kind: 'container' } } } };
  const context = { agentId: 'main', sessionKey: caller.sessionKey, sessionId: caller.sessionId,
    runId: '00000000-0000-4000-8000-000000000003',
    toolCallId: 'fixture-call', senderIsOwner: true,
    getRuntimeConfig: () => config,
    assertInvocationCurrent() { if (!current) throw new Error('stale-native-invocation'); },
  };
  const pages = [];
  let readPage = async () => ({ items: [
    { type: 'userMessage', text: 'synthetic received text', timestamp: '2026-11-11T09:00:00.000Z',
      sender: { private: 'must not escape' }, internal: 'must not escape' },
    { type: 'agentMessage', text: 'synthetic assistant text', timestamp: '2026-11-11T08:00:00.000Z' },
    { type: 'toolCall', text: 'private tool output', timestamp: '2026-11-11T07:00:00.000Z' },
    { type: 'userMessage', text: 'old fixture', timestamp: '2026-11-01T07:00:00.000Z' },
  ] });
  const reader = createSignalReader({ store, getEntry, channel: entry => entry.channel, origin: entry => entry.origin,
    readPage: async input => { pages.push(input); return readPage(input); }, now: () => clock });
  const sources = { describe: () => ({ hash: sourceHash }),
    prepare: async () => ({ async dispatch(check) { check(); sent++; return { messageId: 'synthetic-message' }; },
      async close() {} }) };
  const effects = { async begin() {}, async attempting() {}, async settle() {} };
  let approvalClaims = 0;
  const approvals = { async claim({ action, context, check, beforeClaim }) {
    check();
    await beforeClaim?.();
    check();
    approvalClaims++;
    return { idempotencyKey: `${approvalClaims}`.padStart(64, '0'), tool: 'messaging.send',
      argsHash: argsHash(action), taskId: context.runId, toolCallId: context.toolCallId, state: 'attempting' };
  } };
  return { entries, getEntry, store, grant, context, reader, pages, sources, config,
    setPage(value) { readPage = value; }, invalidate() { current = false; },
    advance(ms) { clock += ms; }, corrupt(value) { state = value; }, saves: () => saves,
    sent: () => sent, changeSource() { sourceHash = 'fixture-source-v2'; },
    sender: options => createMessagingSender({ store, getEntry, sources, effects, approvals,
      now: () => clock, ...options }),
    approvals, approvalClaims: () => approvalClaims,
  };
}
test('owner approval refuses a spawned-worker origin before contacting the bridge', async () => {
  const { createOwnerApprovalClient } = await import(pathToFileURL(path.join(__dirname,
    '../integrations/openclaw/owner-approval.mjs')).href);
  let requests = 0;
  const client = createOwnerApprovalClient({ baseUrl: 'http://fixture.invalid', bearer: 'synthetic',
    tool: 'messaging.send', getEntry: () => ({ sessionId: caller.sessionId,
      lifecycleRevision: caller.lifecycleRevision, parentSessionKey: 'agent:frost:owner' }),
    fetchImpl: async () => { requests++; throw new Error('must not contact the approval bridge'); } });
  await assert.rejects(client.claim({ action: { channel: 'signal', recipient: '+15555550123', message: 'fixture' },
    context: { agentId: 'nexus', sessionKey: 'agent:nexus:child', sessionId: caller.sessionId,
      runId: '00000000-0000-4000-8000-000000000003', toolCallId: 'child-tool-call' },
    check() {} }), { code: 'approval-origin-unverified' });
  assert.equal(requests, 0);
});
test('bounded Signal reader returns only authorized projected text and honest missing coverage', async () => {
  const f = await fixture();
  const result = await f.reader(f.context, { limit: 1 });
  assert.equal(result.count, 1);
  assert.deepEqual(result.messages[0], { source: 1, direction: 'received', timestamp: '2026-11-11T09:00:00.000Z',
    text: 'synthetic received text', truncated: false });
  assert.equal(result.coverage.missingHistory, true);
  assert.equal(result.coverage.groupsExcluded, true);
  assert.equal(result.coverage.resultLimited, true);
  assert.equal(f.pages[0].sessionKey, source.sessionKey);
  assert.equal(f.pages[0].limit, 20);
  const metadata = await f.reader(f.context, { metadataOnly: true });
  assert.equal(metadata.count, 2);
  assert.equal(Object.hasOwn(metadata, 'messages'), false);
  assert.doesNotMatch(JSON.stringify(metadata), /synthetic received|private tool/);
});
test('Signal reader rejects missing owner, foreign/worker/stale caller and changed or group sources before reading', async () => {
  for (const change of [
    f => { f.context.senderIsOwner = false; },
    f => { f.context.agentId = 'hearth'; },
    f => { f.context.sessionKey = 'agent:main:subagent:fixture'; },
    f => { f.context.sessionId = '00000000-0000-4000-8000-000000000009'; },
    f => { f.entries.get(caller.sessionKey).lifecycleRevision = 'new'; },
    f => { f.entries.get(caller.sessionKey).spawnedBy = 'agent:main:parent'; },
    f => { f.entries.get(caller.sessionKey).delivery = { origin: { chatType: 'group' } }; },
    f => { f.entries.get(source.sessionKey).origin.chatType = 'group'; },
    f => { f.entries.get(source.sessionKey).channel = 'whatsapp'; },
    f => { f.entries.get(source.sessionKey).sessionId = caller.sessionId; },
    f => { f.context.getRuntimeConfig = () => ({ plugins: { entries: {} } }); },
    f => f.invalidate(),
  ]) {
    const f = await fixture(); change(f);
    await assert.rejects(f.reader(f.context, {}));
    assert.equal(f.pages.length, 0);
  }
});
test('operator UI callers require their own grant and an explicitly authorized current personal root', async () => {
  const ui = { sessionKey: 'agent:main:snfx-web-fixture', sessionId: '00000000-0000-4000-8000-000000000004',
    lifecycleRevision: 'operator-ui-v1' };
  async function uiFixture() {
    const f = await fixture();
    f.entries.set(ui.sessionKey, { ...ui, parentSessionKey: caller.sessionKey, createdVia: 'operator',
      spawnDepth: 0, chatType: 'direct' });
    const grant = { ...f.grant, callers: [caller, ui] };
    await f.store.update({ expectedRevision: f.store.status().revision, grant }, () => {}, () => {});
    Object.assign(f.context, { sessionKey: ui.sessionKey, sessionId: ui.sessionId });
    return f;
  }
  const f = await uiFixture();
  assert.equal((await f.reader(f.context, { metadataOnly: true })).count, 2);
  const draft = await f.sender().draft(f.context, draftInput());
  assert.equal(draft.status, 'draft-only');
  assert.equal(f.sent(), 0);
  const { createMessagingPromptHook } = await load('prompt.mjs');
  const hook = createMessagingPromptHook({ store: f.store, getEntry: f.getEntry, logger: { warn() {} } });
  assert.deepEqual(hook({}, f.context), { appendSystemContext: MESSAGING_DISCOVERY_POINTER });
  const { isSignalSource } = await load('history.mjs');
  assert.equal(isSignalSource({ ...f.entries.get(ui.sessionKey), channel: 'signal',
    origin: { provider: 'signal', chatType: 'direct' } }, entry => entry.channel, entry => entry.origin), false);
  for (const change of [
    x => { x.entries.get(ui.sessionKey).createdVia = 'run'; },
    x => { delete x.entries.get(ui.sessionKey).createdVia; },
    x => { x.entries.get(ui.sessionKey).spawnDepth = 1; },
    x => { delete x.entries.get(ui.sessionKey).spawnDepth; },
    x => { x.entries.get(ui.sessionKey).spawnedBy = caller.sessionKey; },
    x => { x.entries.get(ui.sessionKey).parentSessionKey = source.sessionKey; },
    x => { x.entries.get(ui.sessionKey).lifecycleRevision = 'new-child'; },
    x => { x.entries.get(ui.sessionKey).sessionId = source.sessionId; },
    x => { x.entries.get(ui.sessionKey).chatType = 'group'; },
    x => { x.entries.get(ui.sessionKey).delivery = { origin: { chatType: 'group' } }; },
    x => { x.entries.get(ui.sessionKey).delivery = { context: { chatType: 'group' } }; },
    x => { x.entries.get(ui.sessionKey).archivedAt = now; },
    x => { x.entries.get(ui.sessionKey).incognito = true; },
    x => { x.entries.get(caller.sessionKey).lifecycleRevision = 'new-parent'; },
    x => { x.entries.get(caller.sessionKey).sessionId = source.sessionId; },
    x => { x.entries.get(caller.sessionKey).spawnedBy = source.sessionKey; },
    x => { x.context.senderIsOwner = false; },
    x => x.store.update({ expectedRevision: x.store.status().revision,
      grant: { ...x.store.read().grant, callers: [ui] } }, () => {}, () => {}),
    x => x.store.update({ expectedRevision: x.store.status().revision, grant: x.grant }, () => {}, () => {}),
  ]) {
    const rejected = await uiFixture();
    await change(rejected);
    await assert.rejects(rejected.reader(rejected.context, { metadataOnly: true }));
    await assert.rejects(rejected.sender().draft(rejected.context, draftInput()));
    assert.equal(rejected.pages.length, 0);
    assert.equal(rejected.store.status().draftCount, 0);
    assert.equal(rejected.sent(), 0);
  }
});
test('Signal reader fails closed on revoked authorization, lifecycle changes and abort during native read', async () => {
  for (const mutate of [
    async f => f.store.update({ expectedRevision: f.store.status().revision, grant: null }, () => {}, () => {}),
    async f => { f.entries.get(source.sessionKey).lifecycleRevision = 'replacement'; },
    async f => f.invalidate(),
  ]) {
    const f = await fixture();
    f.setPage(async () => { await mutate(f); return { items: [] }; });
    await assert.rejects(f.reader(f.context, {}));
  }
  const f = await fixture(), controller = new AbortController();
  controller.abort(new Error('fixture aborted'));
  await assert.rejects(f.reader(f.context, {}, controller.signal), /fixture aborted/);
  assert.equal(f.pages.length, 0);
});
async function personalChatFixture() {
  const f = await fixture();
  const ui = { sessionKey: 'agent:main:snfx-web-new-chat', sessionId: '00000000-0000-4000-8000-000000000004',
    lifecycleRevision: 'new-chat-v1', parentSessionKey: caller.sessionKey, createdVia: 'operator',
    spawnDepth: 0, chatType: 'direct' };
  f.entries.set(ui.sessionKey, ui);
  await f.store.update({ expectedRevision: f.store.status().revision,
    grant: { ...f.grant, personalChats: true } }, () => {}, () => {});
  Object.assign(f.context, { sessionKey: ui.sessionKey, sessionId: ui.sessionId });
  return f;
}
test('standalone native read policies resolve missing IDs only from current trusted session metadata', async () => {
  for (const create of [fixture, personalChatFixture]) {
    const f = await create(), sender = f.sender();
    const context = { agentId: f.context.agentId, sessionKey: f.context.sessionKey };
    for (const name of ['whatsapp__search_messages', 'signal__get_contacts']) {
      assert.equal(sender.evaluate({ toolName: name, params: {} }, context), undefined);
      for (const sessionId of [null, '', source.sessionId]) {
        assert.equal(sender.evaluate({ toolName: name, params: {} }, { ...context, sessionId }).block, true);
      }
    }
    for (const name of ['whatsapp__delete_message', 'signal__delete_message', 'whatsapp__send_message', 'signal__reply']) {
      assert.equal(sender.evaluate({ toolName: name, params: {} }, context).block, true);
    }
    await assert.rejects(f.reader({ ...f.context, sessionId: undefined }, {}));
    await assert.rejects(sender.draft({ ...f.context, sessionId: undefined }, draftInput()));
    assert.equal(f.sent(), 0);
  }
});
test('metadata-resolved read policies retain caller lifecycle, root, consent and channel denials', async () => {
  for (const change of [
    f => { f.entries.delete(f.context.sessionKey); },
    f => { f.entries.get(f.context.sessionKey).sessionId = 'invalid'; },
    f => { f.entries.get(f.context.sessionKey).spawnedBy = caller.sessionKey; },
    f => { f.entries.get(f.context.sessionKey).chatType = 'group'; },
    f => { f.entries.get(caller.sessionKey).lifecycleRevision = 'replaced-root'; },
    f => { f.context.agentId = 'foreign'; },
    f => f.store.update({ expectedRevision: f.store.status().revision, grant: f.grant }, () => {}, () => {}),
    f => f.store.update({ expectedRevision: f.store.status().revision,
      grant: { ...f.store.read().grant, whatsappRead: false } }, () => {}, () => {}),
    f => f.store.update({ expectedRevision: f.store.status().revision, grant: null }, () => {}, () => {}),
  ]) {
    const f = await personalChatFixture();
    await change(f);
    const context = { agentId: f.context.agentId, sessionKey: f.context.sessionKey };
    assert.equal(f.sender().evaluate({ toolName: 'whatsapp__search_messages', params: {} }, context).block, true);
  }
});
test('explicit personal-chat consent admits new WhatsApp and Signal callers without weakening send or delete controls', async () => {
  const f = await personalChatFixture(), sender = f.sender();
  assert.equal(f.store.read().grant.callers.some(row => row.sessionKey === f.context.sessionKey), false);
  assert.equal((await f.reader(f.context, { metadataOnly: true })).count, 2);
  for (const name of ['whatsapp__list_chats', 'whatsapp__search_messages', 'whatsapp__list_messages',
    'whatsapp__search_contacts', 'signal__get_contacts', 'signal__fetch_messages']) {
    assert.equal(sender.evaluate({ toolName: name, params: {} }, f.context), undefined, name);
  }
  for (const name of ['whatsapp__delete_message', 'signal__delete_message', 'whatsapp__send_message', 'signal__reply']) {
    assert.equal(sender.evaluate({ toolName: name, params: {} }, f.context).block, true, name);
  }
  for (const input of [draftInput(), { channel: 'signal', recipient: '+15555550123', message: 'Synthetic Signal draft' }]) {
    const { event } = await staged(f, sender, input);
    assert.equal(sender.evaluate(event, f.context), undefined);
    assert.equal((await sender.send(f.context, event.params, f.context.toolCallId)).status, 'submitted');
  }
  assert.equal(f.sent(), 2);
  const next = { ...f.entries.get(f.context.sessionKey), sessionId: '00000000-0000-4000-8000-000000000005' };
  f.entries.set('agent:main:snfx-web-future-chat', next);
  Object.assign(f.context, { sessionKey: 'agent:main:snfx-web-future-chat', sessionId: next.sessionId });
  assert.equal((await f.reader(f.context, { metadataOnly: true })).count, 2);
  await assert.rejects(sender.draft(f.context, { channel: 'signal', recipient: '+15555550124', message: 'Not granted' }),
    /exact-authorized-direct-recipient-required/);
});
test('personal-chat consent retains root, channel, source, caller and revocation boundaries', async () => {
  for (const change of [
    f => { f.entries.get(f.context.sessionKey).createdVia = 'run'; },
    f => { delete f.entries.get(f.context.sessionKey).createdVia; },
    f => { f.entries.get(f.context.sessionKey).spawnDepth = 1; },
    f => { f.entries.get(f.context.sessionKey).spawnedBy = caller.sessionKey; },
    f => { f.entries.get(f.context.sessionKey).parentSessionKey = source.sessionKey; },
    f => { delete f.entries.get(f.context.sessionKey).parentSessionKey; },
    f => { f.entries.get(f.context.sessionKey).chatType = 'group'; },
    f => { f.entries.get(f.context.sessionKey).delivery = { origin: { chatType: 'group' } }; },
    f => { f.entries.get(f.context.sessionKey).archivedAt = now; },
    f => { f.entries.get(f.context.sessionKey).incognito = true; },
    f => { f.entries.get(caller.sessionKey).lifecycleRevision = 'replaced'; },
    f => { f.entries.get(caller.sessionKey).sessionId = source.sessionId; },
    f => { f.entries.get(caller.sessionKey).spawnedBy = 'worker'; },
    f => { f.context.sessionId = source.sessionId; },
    f => { f.context.agentId = 'hearth'; },
    f => f.store.update({ expectedRevision: f.store.status().revision,
      grant: { ...f.grant, personalChats: false } }, () => {}, () => {}),
    f => f.store.update({ expectedRevision: f.store.status().revision, grant: null }, () => {}, () => {}),
    f => f.store.update({ expectedRevision: f.store.status().revision,
      grant: { ...f.grant, personalChats: true, callers: [...f.grant.callers,
        { sessionKey: f.context.sessionKey, sessionId: f.context.sessionId, lifecycleRevision: 'stale-explicit' }] } },
    () => {}, () => {}),
  ]) {
    const f = await personalChatFixture();
    await change(f);
    assert.equal(f.sender().evaluate({ toolName: 'whatsapp__search_messages', params: {} }, f.context).block, true);
    await assert.rejects(f.reader(f.context, {}));
    await assert.rejects(f.sender().draft(f.context, draftInput()));
    assert.equal(f.pages.length, 0);
    assert.equal(f.sent(), 0);
  }
  const f = await personalChatFixture();
  await f.store.update({ expectedRevision: f.store.status().revision,
    grant: { ...f.grant, personalChats: true, whatsappRead: false, signalRead: false, whatsappSend: false, signalSend: false } },
  () => {}, () => {});
  for (const toolName of ['whatsapp__search_messages', 'signal__get_contacts']) {
    assert.equal(f.sender().evaluate({ toolName, params: {} }, f.context).block, true);
  }
  await assert.rejects(f.reader(f.context, {}));
  await assert.rejects(f.sender().draft(f.context, draftInput()), /message-send-not-authorized/);
  await assert.rejects(f.store.update({ expectedRevision: f.store.status().revision,
    grant: { ...f.grant, personalChats: 'true' } }, () => {}, () => {}), /invalid-communications-grant/);
});
test('personal-chat reads and drafts lose authority when their granted root changes during I/O', async () => {
  const f = await personalChatFixture();
  f.setPage(async () => {
    f.entries.get(caller.sessionKey).lifecycleRevision = 'replaced-root';
    return { items: [] };
  });
  await assert.rejects(f.reader(f.context, {}), /communications-caller-not-authorized/);
  const g = await personalChatFixture(), sender = g.sender(), { event } = await staged(g, sender);
  assert.equal(sender.evaluate(event, g.context), undefined);
  g.entries.get(caller.sessionKey).lifecycleRevision = 'replaced-root';
  await assert.rejects(sender.send(g.context, event.params, g.context.toolCallId), /communications-caller-not-authorized/);
  assert.equal(g.sent(), 0);
});
test('Signal reader enforces windows, result bounds, source scope, scan ceilings and text truncation', async () => {
  for (const input of [{ limit: 21 }, { limit: 0 }, { limit: '2' }, { metadataOnly: 'true' },
    { after: '2026-10-01T00:00:00Z' }, { before: '2099-01-01T00:00:00Z' }, { after: 'not a date' },
    { sessionKey: 'agent:main:anything' }, { owner: 'forged' }]) {
    const f = await fixture();
    await assert.rejects(f.reader(f.context, input));
    assert.equal(f.pages.length, 0);
  }
  const f = await fixture();
  f.setPage(async () => ({ items: [{ type: 'userMessage', timestamp: stamp.replace('10:00', '09:00'),
    text: 'x'.repeat(1500) }], nextCursor: 'fixture-cursor' }));
  const result = await f.reader(f.context, {});
  assert.equal(f.pages.length, 5);
  assert.equal(result.coverage.scanLimited, true);
  assert.equal(result.messages[0].text.length, 1000);
  assert.equal(result.messages[0].truncated, true);
});
test('private grants require revisioned persistent readback and cannot be self-granted by reader inputs', async () => {
  const f = await fixture();
  await assert.rejects(f.store.update({ expectedRevision: 'wrong', grant: f.grant }, () => {}, () => {}), /conflict/);
  await assert.rejects(f.store.update({ expectedRevision: f.store.status().revision, grant: { ...f.grant, approved: true } },
    () => {}, () => {}), /invalid/);
  await assert.rejects(f.store.update({ expectedRevision: f.store.status().revision, grant: f.grant },
    () => { throw new Error('not admin'); }, () => {}), /not admin/);
  const revision = f.store.status().revision;
  await f.store.update({ expectedRevision: revision, grant: null }, () => {}, () => {});
  await assert.rejects(f.reader(f.context, {}), /owner-required/);
  f.corrupt('not json');
  assert.throws(() => f.store.read(), /store-invalid/);
});
const draftInput = () => ({ channel: 'whatsapp', recipient: '15555550123@s.whatsapp.net', message: 'A complete synthetic draft.' });
async function staged(f, sender, input = draftInput()) {
  const draft = await sender.draft(f.context, input);
  return { draft, event: { toolName: 'messaging_send', params: { draftId: draft.draftId } } };
}
test('persisted draft is side-effect-free and send admission preserves the exact channel/recipient/body', async () => {
  const f = await fixture(), sender = f.sender(), { draft, event } = await staged(f, sender);
  assert.equal(draft.status, 'draft-only');
  assert.equal(draft.notice, 'Draft only; it has not been sent.');
  assert.equal(f.store.read().drafts[draft.draftId].message, draftInput().message);
  assert.equal(f.sent(), 0);
  assert.equal(sender.evaluate(event, f.context), undefined);
  assert.equal(draft.recipientLabel, '+15555550123');
  const forged = { ...event, params: { ...event.params, approved: true } };
  assert.equal(sender.evaluate(forged, { ...f.context, toolCallId: 'forged' }).block, true);
  assert.equal((await sender.send(f.context, event.params, f.context.toolCallId)).status, 'submitted');
  assert.equal(f.store.status().attemptCount, 1);
  assert.equal(f.sent(), 1);
  await assert.rejects(sender.send(f.context, event.params, f.context.toolCallId));
  await assert.rejects(sender.draft(f.context, { ...draftInput(), message: 'x'.repeat(600) }), /complete-preview-limit/);
});
test('message dispatch is refused without a one-use owner receipt', async () => {
  const f = await fixture(), sender = f.sender({ approvals: null }), { draft, event } = await staged(f, sender);
  await assert.rejects(sender.send(f.context, event.params, f.context.toolCallId), { code: 'message-owner-approval-required' });
  assert.equal(f.sent(), 0);
  assert.equal(f.store.status().attemptCount, 0);
  assert.ok(f.store.read().drafts[draft.draftId]);
});
test('message dispatch requires and consumes a matching owner receipt before source I/O', async () => {
  const f = await fixture(), calls = [];
  const effects = {
    async settle(key, state, options) { calls.push(['settle', key, state, options]); },
  };
  const sender = f.sender({ effects }), { draft, event } = await staged(f, sender);
  assert.equal(sender.evaluate(event, f.context), undefined);
  f.sources.prepare = async () => ({ async dispatch(check) {
    check();
    assert.equal(f.approvalClaims(), 1);
    return { messageId: 'provider-message-1' };
  }, async close() {} });
  const receipt = await sender.send(f.context, event.params, f.context.toolCallId);
  assert.equal(receipt.status, 'submitted');
  assert.match(receipt.notice, /Recipient delivery is not independently confirmed/);
  assert.equal(calls[0][0], 'settle');
  assert.equal(calls[0][2], 'succeeded');
  assert.equal(calls[0][3].auditOutcome, 'submitted');
  assert.equal(calls[0][3].externalRef, 'provider-message-1');
  assert.equal(draft.status, 'draft-only');
});
test('messaging without a ledger fails before consuming the draft or sending', async () => {
  const f = await fixture(), sender = f.sender({ effects: null }), { draft, event } = await staged(f, sender);
  assert.equal(sender.evaluate(event, f.context), undefined);
  await assert.rejects(sender.send(f.context, event.params, f.context.toolCallId), /message-effects-ledger-required/);
  assert.equal(f.store.status().attemptCount, 0);
  assert.ok(f.store.read().drafts[draft.draftId]);
  assert.equal(f.sent(), 0);
});
test('an absent receipt bridge cannot reach message transport', async () => {
  const f = await fixture(), sender = f.sender({ approvals: null }), { event } = await staged(f, f.sender());
  await assert.rejects(sender.send(f.context, event.params, f.context.toolCallId), { code: 'message-owner-approval-required' });
  assert.equal(f.sent(), 0);
});
test('messaging tool binds the stock per-call turn and rejects changed or replayed invocations', async () => {
  const { bindMessagingSendTool } = await load('send-policy.mjs');
  const f = await fixture(), base = { ...f.context };
  delete base.runId; delete base.toolCallId;
  const id = '00000000-0000-4000-8000-000000000010', callId = 'fixture-tool-1';
  let executions = 0;
  const tool = bindMessagingSendTool({ async execute(id, input, signal, bound) {
    executions++; return { id, input, runId: bound.runId };
  } }, base);
  const hookContext = { agentId: base.agentId, sessionKey: base.sessionKey, sessionId: base.sessionId, runId: f.context.runId };
  assert.throws(() => tool.prepareBeforeToolCallParams({ draftId: id }, { toolCallId: callId }), /current-message-invocation/);
  assert.throws(() => tool.prepareBeforeToolCallParams({ draftId: id }, {
    toolCallId: callId, hookContext: { ...hookContext, sessionId: source.sessionId },
  }), /current-message-invocation/);
  const prepared = tool.prepareBeforeToolCallParams({ draftId: id }, { toolCallId: callId, hookContext });
  assert.throws(() => tool.finalizeBeforeToolCallParams({ draftId: caller.sessionId }, prepared), /current-message-invocation/);
  const original = tool.prepareBeforeToolCallParams({ draftId: id }, { toolCallId: callId, hookContext });
  const input = tool.finalizeBeforeToolCallParams(original, original);
  const result = await tool.execute(callId, input);
  assert.equal(result.runId, hookContext.runId);
  assert.equal(executions, 1);
  await assert.rejects(tool.execute(callId, input), /current-message-invocation/);
  const next = tool.prepareBeforeToolCallParams({ draftId: id }, { toolCallId: callId, hookContext });
  const bound = tool.finalizeBeforeToolCallParams(next, next);
  await assert.rejects(tool.execute('different', bound), /current-message-invocation/);
  assert.equal(executions, 1);
});
test('a lost settlement after source acceptance reports unknown without retrying the send or settlement', async () => {
  const f = await fixture();
  let settlements = 0, dispatches = 0;
  const effects = { async begin() {}, async attempting() {}, async settle() {
    settlements++; throw new Error('ledger response unavailable');
  } };
  const sender = f.sender({ effects }), { event } = await staged(f, sender);
  assert.equal(sender.evaluate(event, f.context), undefined);
  f.sources.prepare = async () => ({ async dispatch(check) {
    check(); dispatches++; return { messageId: 'source-only' };
  }, async close() {} });
  await assert.rejects(sender.send(f.context, event.params, f.context.toolCallId), /ledger settlement is unconfirmed/);
  await assert.rejects(sender.send(f.context, event.params, f.context.toolCallId));
  assert.equal(dispatches, 1);
  assert.equal(settlements, 1);
});
test('messaging uses the real effects HTTP route and blocks lost or unavailable writes', async () => {
  const { PGlite } = require('@electric-sql/pglite');
  const express = require('express');
  const { createHash } = require('node:crypto');
  const { createCommunicationBridge } = require('../lib/communicationBridge');
  const { createFrostEffectsHttpRouter } = require('../lib/frostEffectsHttp');
  const { createFrostEffectsStore } = require('../lib/frostEffects');
  const { createFrostApprovalReceipts, createFrostApprovalEffectsRouter } = require('../lib/frostApprovalReceipts');
  const { createOwnerApprovalClient } = await import(pathToFileURL(path.join(__dirname,
    '../integrations/openclaw/owner-approval.mjs')).href);
  const { createMessagingEffects } = await load('send-policy.mjs');
  const db = new PGlite();
  await db.exec(fs.readFileSync(path.join(__dirname, '../migrate/015_frost_effects.sql'), 'utf8'));
  await db.exec(fs.readFileSync(path.join(__dirname, '../migrate/021_frost_effect_audit.sql'), 'utf8'));
  await db.exec(fs.readFileSync(path.join(__dirname, '../migrate/017_frost_effect_approval_receipts.sql'), 'utf8'));
  await db.exec(fs.readFileSync(path.join(__dirname, '../migrate/019_frost_approval_receipts.sql'), 'utf8'));
  await db.exec(`CREATE TABLE admin_users (id uuid PRIMARY KEY, username text, credential_version integer, must_change_credentials boolean);
    CREATE TABLE audit_log (username text, action text, details jsonb, ip text);
    INSERT INTO admin_users VALUES ('00000000-0000-4000-8000-000000000101','owner',3,false);`);
  let unavailable = false, sends = 0;
  const query = (...args) => {
    if (unavailable) throw new Error('isolated store unavailable');
    return db.query(...args);
  };
  const pool = { query, connect: async () => ({ query, release() {} }) };
  const store = createFrostEffectsStore(() => pool);
  const bearer = 'b'.repeat(43), tokenHash = createHash('sha256').update(bearer).digest('hex');
  const approvalBearer = 'a'.repeat(43);
  const ownerSession = { userId: 'admin:00000000-0000-4000-8000-000000000101',
    username: 'owner', credentialVersion: 3 };
  const approvalStore = createFrostApprovalReceipts({ getPool: () => pool,
    ownerPrincipal: () => ownerSession.userId, verifyOrigin: async () => true,
    verifySessionGeneration: async ({ role, generation, origin }) => {
      const actual = fFixture.getEntry(origin.root.agentId, origin.root.sessionKey);
      return role === 'root' && generation.sessionId === actual?.sessionId
        && generation.lifecycleRevision === actual?.lifecycleRevision
        && generation.runId === fFixture.context.runId;
    } });
  let fFixture;
  const bridge = createCommunicationBridge({ repository: { get: async (_scope, key) =>
    key === 'nativeEffects-messaging' ? { tokenHash } : null } });
  const app = express(); app.use(express.json());
  app.use('/api/communication/native/frost-effects', bridge.authorizeEffects, createFrostEffectsHttpRouter({ store }));
  app.use('/api/communication/native/frost-approval-receipts', async (req, res, next) => {
    req.effectsTool = 'messaging.send';
    req.communicationAuthority = () => req.get('authorization') === 'Bearer ' + approvalBearer;
    if (!req.communicationAuthority()) return res.status(401).json({ code: 'approval-tool-scope-mismatch' });
    next();
  }, createFrostApprovalEffectsRouter({ store: approvalStore, resolveToolOrigin: async origin => origin }));
  const server = await new Promise(resolve => { const listening = app.listen(0, '127.0.0.1', () => resolve(listening)); });
  try {
    const effects = createMessagingEffects({ baseUrl: `http://127.0.0.1:${server.address().port}`, bearer });
    const f = fFixture = await fixture();
    const approvals = createOwnerApprovalClient({ baseUrl: `http://127.0.0.1:${server.address().port}`,
      bearer: approvalBearer, tool: 'messaging.send', getEntry: f.getEntry, pollIntervalMs: 1,
      fetchImpl: async (url, options) => {
        const response = await fetch(url, options);
        const request = JSON.parse(options.body);
        if (response.ok && request.operation === 'stage') {
          const { intent } = await response.clone().json();
          await approvalStore.decide(ownerSession, { id: intent.id, briefHash: intent.brief_hash, decision: 'approve' });
        }
        return response;
      } });
    const sender = f.sender({ effects, approvals }), { event } = await staged(f, sender);
    const missingAudit = await fetch(`http://127.0.0.1:${server.address().port}/api/communication/native/frost-effects`, {
      method: 'POST', headers: { Authorization: 'Bearer ' + bearer, 'Content-Type': 'application/json' },
      body: JSON.stringify({ operation: 'begin', actionId: '00000000-0000-4000-8000-000000000099',
        idempotencyKey: 'missing-audit-metadata', taskId: f.context.runId, toolCallId: 'missing-audit-call',
        tool: 'messaging.send', argsHash: 'a'.repeat(64), args: {} }),
    });
    assert.equal(missingAudit.status, 400, 'The effects bridge requires audit metadata for every outbound message');
    assert.equal((await missingAudit.json()).code, 'message-attempt-audit-required');
    assert.equal((await db.query('SELECT count(*)::int AS count FROM frost_effects')).rows[0].count, 0);
    const direct = await fetch(`http://127.0.0.1:${server.address().port}/api/communication/native/frost-effects`, {
      method: 'POST', headers: { Authorization: 'Bearer ' + bearer, 'Content-Type': 'application/json' },
      body: JSON.stringify({ operation: 'begin', actionId: '00000000-0000-4000-8000-000000000098',
        idempotencyKey: 'nexus-direct-no-receipt', taskId: f.context.runId, toolCallId: 'nexus-direct-call',
        tool: 'messaging.send', argsHash: 'b'.repeat(64), args: { channel: 'whatsapp', to: '15555550123@s.whatsapp.net' },
        audit: { workerAgentId: 'nexus', maskedRecipient: '+*******0123', channel: 'whatsapp' } }),
    });
    assert.equal(direct.status, 200, 'An intended audit row may be recorded before approval');
    const directEffect = (await direct.json()).effect;
    assert.equal(directEffect.state, 'intended');
    const unapprovedAttempt = await fetch(`http://127.0.0.1:${server.address().port}/api/communication/native/frost-effects`, {
      method: 'POST', headers: { Authorization: 'Bearer ' + bearer, 'Content-Type': 'application/json' },
      body: JSON.stringify({ operation: 'attempting', idempotencyKey: 'nexus-direct-no-receipt' }),
    });
    const unapprovedBody = await unapprovedAttempt.json();
    assert.equal(unapprovedAttempt.status, 409, JSON.stringify(unapprovedBody));
    assert.equal(unapprovedBody.code, 'frost-effect-owner-receipt-required');
    assert.equal(directEffect.worker_agent_id, 'nexus');
    assert.equal(directEffect.masked_recipient, '+*******0123');
    assert.equal(directEffect.channel, 'whatsapp');
    assert.equal(sender.evaluate(event, f.context), undefined);
    f.sources.prepare = async () => ({ async dispatch(check) {
      check();
      assert.equal((await db.query('SELECT state FROM frost_effects WHERE tool_call_id=$1',
        [f.context.toolCallId])).rows[0].state, 'attempting');
      sends++;
      throw new Error('provider receipt lost');
    }, async close() {} });
    await assert.rejects(sender.send(f.context, event.params, f.context.toolCallId), /outcome is unknown/);
    assert.equal((await db.query('SELECT state FROM frost_effects WHERE tool_call_id=$1',
      [f.context.toolCallId])).rows[0].state, 'unknown');
    await assert.rejects(sender.send(f.context, event.params, f.context.toolCallId));
    const replay = await fixture(), replaySender = replay.sender({ effects, approvals }), replayDraft = await staged(replay, replaySender);
    assert.equal(replaySender.evaluate(replayDraft.event, replay.context), undefined);
    replay.sources.prepare = async () => ({ async dispatch() { sends++; }, async close() {} });
    await assert.rejects(replaySender.send(replay.context, replayDraft.event.params, replay.context.toolCallId));
    assert.equal(sends, 1, 'The same turn and tool call cannot dispatch a second draft');
    const accepted = await fixture();
    accepted.context.toolCallId = 'accepted-call';
    const acceptedSender = accepted.sender({ effects, approvals }), acceptedDraft = await staged(accepted, acceptedSender);
    assert.equal(acceptedSender.evaluate(acceptedDraft.event, accepted.context), undefined);
    accepted.sources.prepare = async () => ({ async dispatch(check) {
      check(); sends++; return { messageId: 'source-only-receipt' };
    }, async close() {} });
    const acceptedResult = await acceptedSender.send(accepted.context, acceptedDraft.event.params, accepted.context.toolCallId);
    assert.equal(acceptedResult.status, 'submitted');
    const effect = (await db.query("SELECT action_id, idempotency_key, task_id, tool_call_id, args_hash FROM frost_effects WHERE external_ref='source-only-receipt'")).rows[0];
    const acceptedRow = await store.get(effect.idempotency_key);
    assert.equal(acceptedRow.state, 'succeeded');
    assert.equal(acceptedRow.task_id, accepted.context.runId);
    assert.equal(acceptedRow.tool_call_id, accepted.context.toolCallId);
    assert.equal((await db.query(`SELECT count(*)::int AS count FROM frost_approval_receipts
      WHERE intent_id=$1 AND consumed_at IS NOT NULL`, [effect.action_id])).rows[0].count, 1,
    'A successful send consumes its one-use owner approval receipt');
    await assert.rejects(acceptedSender.send(accepted.context, acceptedDraft.event.params, accepted.context.toolCallId));
    const next = await fixture();
    next.context.toolCallId = 'unavailable-call';
    const nextSender = next.sender({ effects, approvals }), stagedNext = await staged(next, nextSender);
    assert.equal(nextSender.evaluate(stagedNext.event, next.context), undefined);
    next.sources.prepare = async () => ({ async dispatch() { sends++; }, async close() {} });
    unavailable = true;
    await assert.rejects(nextSender.send(next.context, stagedNext.event.params, next.context.toolCallId));
    assert.equal(sends, 2, 'Unknown outcomes and database errors never trigger another dispatch');
  } finally { await new Promise(resolve => server.close(resolve)); await db.close(); }
});
test('a draft is durably consumed inside send execution and cannot replay across restarts', async () => {
  const f = await fixture(), sender = f.sender(), { draft, event } = await staged(f, sender);
  assert.equal(sender.evaluate(event, f.context), undefined);
  f.sources.prepare = async () => ({ async dispatch(check) {
    check();
    assert.equal(f.store.status().attemptCount, 1);
    assert.equal(f.store.read().drafts[draft.draftId], undefined);
    return { messageId: 'fixture-submitted' };
  }, async close() {} });
  assert.equal((await sender.send(f.context, event.params, f.context.toolCallId)).status, 'submitted');
  assert.equal(f.store.status().attemptCount, 1);
  assert.equal(sender.evaluate(event, f.context).block, true);
  assert.equal(f.sender().evaluate(event, f.context).block, true);
  await assert.rejects(sender.send(f.context, event.params, f.context.toolCallId));
  assert.doesNotMatch(JSON.stringify(f.store.read().attempts), /synthetic|15555550123/);
});
test('edits, wrong call/session, timeouts, source changes and revocation invalidate send at execute', async () => {
  for (const change of [
    async (_f, event) => { event.params.message = 'edited'; },
    async (f, event) => {
      const state = f.store.read(); state.drafts[event.params.draftId].message = 'tampered';
      f.corrupt(JSON.stringify(state));
    },
    async f => { f.context.toolCallId = ''; },
    async f => { f.context.senderIsOwner = false; },
    async f => { f.context.sessionId = source.sessionId; },
    async f => f.advance(120001),
    async f => f.changeSource(),
    async f => { f.entries.get(caller.sessionKey).lifecycleRevision = 'new'; },
    async f => f.invalidate(),
    async f => f.store.update({ expectedRevision: f.store.status().revision, grant: null }, () => {}, () => {}),
  ]) {
    const f = await fixture(), sender = f.sender(), { event } = await staged(f, sender);
    assert.equal(sender.evaluate(event, f.context), undefined);
    await change(f, event);
    await assert.rejects(sender.send(f.context, event.params, f.context.toolCallId));
    assert.equal(f.store.status().attemptCount, 0);
    assert.equal(f.sent(), 0);
  }
});
test('alternate native/MCP mutations, groups, implicit targets and attachments cannot bypass dedicated send', async () => {
  const f = await fixture(), sender = f.sender();
  for (const event of [
    { toolName: 'signal__reply', params: { message: 'fixture' } },
    { toolName: 'signal__send_attachment', params: { file_path: '/fixture' } },
    { toolName: 'signal__react', params: {} },
    { toolName: 'whatsapp__send_file', params: {} },
    { toolName: 'whatsapp__delete_message', params: {} },
    { toolName: 'whatsapp__new_future_write', params: {} },
    { toolName: 'whatsapp_login', params: {} },
    { toolName: 'whatsapp_call', params: {} },
    { toolName: 'message', params: { action: 'send', to: '+15555550123', message: 'fixture' } },
    { toolName: 'message', params: { action: 'send', channel: 'SIGNAL', message: 'fixture' } },
    { toolName: 'message', params: { action: 'broadcast', channel: ' all ', message: 'fixture' } },
    { toolName: 'message', params: { action: 'send', channel: 'signal', target: 'group.fixture', message: 'fixture' } },
    { toolName: 'message', params: { action: 'send', channel: 'signal', target: '+15555550123', message: 'fixture', media: '/file' } },
    { toolName: 'whatsapp__send_message', params: { to: '15555550123@g.us', message: 'fixture' } },
    { toolName: 'whatsapp__send_message', params: { to: 'Contact name', message: 'fixture' } },
    { toolName: 'whatsapp__send_message', params: { to: draftInput().recipient, message: 'fixture' } },
  ]) {
    assert.equal(sender.evaluate(event, f.context).block, true, event.toolName);
  }
  for (const name of ['signal__fetch_messages', 'whatsapp__list_chats', 'whatsapp__list_messages', 'whatsapp__search_messages']) {
    assert.equal(sender.evaluate({ toolName: name, params: {} }, f.context), undefined);
    assert.equal(sender.evaluate({ toolName: name, params: {} }, { ...f.context, sessionId: source.sessionId }).block, true);
  }
  for (const input of [
    { ...draftInput(), recipient: '15555550123@g.us' }, { ...draftInput(), recipient: '15555550123@lid' },
    { ...draftInput(), recipient: 'Contact name' },
    { ...draftInput(), attachment: 'synthetic://fixture' },
    { channel: 'signal', recipient: '+15555550124', message: 'fixture' },
  ]) await assert.rejects(sender.draft(f.context, input));
  const { event } = await staged(f, sender, { channel: 'signal', recipient: '+15555550123', message: 'Signal fixture' });
  assert.equal(sender.evaluate(event, f.context), undefined);
  assert.equal((await sender.send(f.context, event.params, f.context.toolCallId)).status, 'submitted');
  assert.equal(f.sent(), 1);
  const canonical = f.sender({ normalizeChannel: value => ({ wa: 'whatsapp', discord: 'discord' })[value] });
  for (const channel of ['wa', 'current', 'last', 'unknown']) {
    assert.equal(canonical.evaluate({ toolName: 'message', params: { channel } }, f.context).block, true);
  }
  assert.equal(canonical.evaluate({ toolName: 'message', params: { channel: 'discord' } }, f.context), undefined);
});
test('receipt-free canonical messaging contract preserves source and recipient controls', () => {
  assert.match(MESSAGING_TOOL_GUIDANCE, /whatsapp__list_chats.*whatsapp__list_messages.*whatsapp__search_messages/);
  assert.match(MESSAGING_TOOL_GUIDANCE, /unlinked native WhatsApp channel.*does not establish/);
  assert.match(MESSAGING_TOOL_GUIDANCE, /signal__fetch_messages.*does not fetch history/);
  assert.match(MESSAGING_TOOL_GUIDANCE, /messaging_draft.*messaging_send/);
  assert.match(MESSAGING_TOOL_GUIDANCE, /one-use owner receipt/);
  assert.match(MESSAGING_TOOL_GUIDANCE, /edits require a new draft/);
});
test('actual messaging prompt hook loads the sole contract only for currently authorized personal callers', async () => {
  const { createMessagingPromptHook } = await load('prompt.mjs');
  const f = await fixture(), warnings = [];
  const hook = createMessagingPromptHook({ store: f.store, getEntry: f.getEntry, logger: { warn: value => warnings.push(value) } });
  assert.deepEqual(hook({}, f.context), { appendSystemContext: MESSAGING_DISCOVERY_POINTER });
  assert.ok(Buffer.byteLength(MESSAGING_DISCOVERY_POINTER, 'utf8') <= 180);
  assert.ok(!MESSAGING_DISCOVERY_POINTER.includes(MESSAGING_TOOL_GUIDANCE));
  for (const context of [{ ...f.context, runId: undefined }, { ...f.context, agentId: 'hearth' },
    { ...f.context, sessionId: '00000000-0000-4000-8000-000000000099' }]) {
    assert.equal(hook({}, context), undefined);
  }
  f.entries.get(caller.sessionKey).chatType = 'group';
  assert.equal(hook({}, f.context), undefined);
  assert.equal(warnings.length, 0);
  f.corrupt('bad fixture json');
  assert.equal(hook({}, f.context), undefined);
  assert.equal(warnings.length, 1);
  assert.doesNotMatch(warnings[0], /bad fixture json/);
});
test('failed or stalled durable consumption, abort and competing sends cannot dispatch twice', async () => {
  for (const consumeDraft of [async () => { throw new Error('disk failed'); }, () => new Promise(() => {})]) {
    const f = await fixture(), sender = f.sender({ store: { ...f.store, consumeDraft }, consumeTimeoutMs: 20 });
    const { event } = await staged(f, sender);
    assert.equal(sender.evaluate(event, f.context), undefined);
    await assert.rejects(sender.send(f.context, event.params, f.context.toolCallId));
    assert.equal(f.store.status().attemptCount, 0);
    assert.equal(f.sent(), 0);
  }
  const f = await fixture(), sender = f.sender(), { event } = await staged(f, sender);
  const other = { ...f.context, toolCallId: 'second-send-call' };
  assert.equal(sender.evaluate(event, f.context), undefined);
  assert.equal(sender.evaluate(event, other), undefined);
  const outcomes = await Promise.allSettled([
    sender.send(f.context, event.params, f.context.toolCallId), sender.send(other, event.params, other.toolCallId),
  ]);
  assert.equal(outcomes.filter(value => value.status === 'fulfilled').length, 1);
  assert.equal(outcomes.filter(value => value.status === 'rejected').length, 1);
  assert.equal(f.store.status().attemptCount, 1);
  assert.equal(f.sent(), 1);
  const g = await fixture(), one = g.sender(), stagedDraft = await staged(g, one), controller = new AbortController();
  assert.equal(one.evaluate(stagedDraft.event, g.context), undefined);
  controller.abort();
  await assert.rejects(one.send(g.context, stagedDraft.event.params, g.context.toolCallId, controller.signal));
  assert.equal(g.sent(), 0);
  assert.equal(g.store.status().attemptCount, 0);
});
test('direct model MCP profiles cannot expose alternative communications mutations', () => {
  const { DIRECT_TOOL_SELECTABLE, filterMcpCatalogue } = require('../lib/capabilityProfiles');
  const names = ['signal__reply', 'signal__send_attachment', 'signal__react', 'whatsapp__send_message',
    'whatsapp__send_file', 'whatsapp__delete_message', 'whatsapp__edit_message', 'whatsapp__create_group',
    'whatsapp__list_chats', 'whatsapp__list_messages', 'whatsapp__get_connection_status'];
  const catalogue = { ok: true, tools: names.map(name => ({ name })), routes: {} };
  for (const profiles of [DIRECT_TOOL_SELECTABLE, ['communications'], ['communications', ...DIRECT_TOOL_SELECTABLE]]) {
    const projected = filterMcpCatalogue(catalogue, profiles);
    for (const name of names.slice(0, 8)) assert.equal(projected.tools.some(tool => tool.name === name), false, name);
  }
});
test('supported Signal adapter retains exact source account/direct target and final pre-I/O authority checks', async () => {
  const { createMessagingSources } = await load('sources.mjs'), { isSignalSource } = await load('history.mjs');
  for (const mode of ['success', 'stale-at-handoff', 'second-handoff', 'unknown', 'private-error']) {
    const f = await fixture();
    let io = 0;
    const sources = createMessagingSources({
      api: { runtime: { version: '2026.10.6', channel: { outbound: { async loadAdapter(name) {
        assert.equal(name, 'signal');
        return { async sendFormattedText(params) {
          assert.equal(params.to, '+15555550123');
          assert.equal(params.text, 'Synthetic Signal draft');
          assert.equal(params.accountId, 'default');
          assert.equal(Object.hasOwn(params, 'replyToId'), false);
          assert.equal(Object.hasOwn(params, 'mediaUrl'), false);
          if (params.deps?.signal) {
            return [await params.deps.signal(params.to, params.text, { textMode: 'plain', textStyles: [] })];
          }
          if (mode === 'stale-at-handoff') f.invalidate();
          params.assertDirectAdapterHandoff();
          io++;
          if (mode === 'second-handoff') { params.assertDirectAdapterHandoff(); io++; }
          if (mode === 'private-error') throw new Error('private contact/source details must not escape');
          return [{ messageId: mode === 'unknown' ? 'unknown' : 'synthetic-receipt' }];
        } };
      } } } } }, getEntry: f.getEntry, origin: entry => entry.origin,
      channel: entry => entry.channel, isSignalSource, getConfig: () => f.config, resolveSendPolicy: () => 'allow',
    });
    const sender = f.sender({ sources });
    const { event } = await staged(f, sender, { channel: 'signal', recipient: '+15555550123', message: 'Synthetic Signal draft' });
    assert.equal(sender.evaluate(event, f.context), undefined);
    if (mode === 'success') assert.equal((await sender.send(f.context, event.params, f.context.toolCallId)).status, 'submitted');
    else await assert.rejects(sender.send(f.context, event.params, f.context.toolCallId), error =>
      error.code === 'message-outcome-unknown-do-not-retry');
    assert.equal(io, mode === 'stale-at-handoff' ? 0 : 1);
    assert.equal(f.store.status().attemptCount, 1);
    assert.equal(sender.evaluate(event, f.context).block, true);
  }
});
test('official MCP transport permits one exact source call, blocks retries and redacts private failures', async () => {
  const { createMessagingSources } = await load('sources.mjs');
  for (const mode of ['success', 'replay', 'stale-at-network', 'rejected', 'unknown']) {
    const f = await fixture();
    let transport, posts = 0;
    const sources = createMessagingSources({ api: {}, getConfig: () => f.config, getEntry: f.getEntry,
      resolveSendPolicy: () => 'allow',
      fetchImpl: async (_url, init) => { assert.equal(init.redirect, 'error'); posts++; },
      loadMcp: async () => ({
        StreamableHTTPClientTransport: class { constructor(_url, options) { this.options = options; } },
        Client: class {
          async connect(value) { transport = value; }
          async listTools() { return { tools: [{ name: 'send_message' }] }; }
          async callTool(params) {
            assert.deepEqual(params, { name: 'send_message', arguments: {
              to: draftInput().recipient, message: draftInput().message } });
            if (mode === 'stale-at-network') f.invalidate();
            const init = { body: JSON.stringify({ method: 'tools/call', params }) };
            await transport.options.fetch('https://fixture.invalid/mcp', init);
            if (mode === 'replay') await transport.options.fetch('https://fixture.invalid/mcp', init);
            return { isError: mode === 'rejected', content: [{ type: 'text', text: mode === 'unknown'
              ? 'private source outcome must not escape' : `Message sent to Fixture (${draftInput().recipient}).\nMessage ID: synthetic-receipt` }] };
          }
          async close() {}
        },
      }),
    });
    const sender = f.sender({ sources }), { event } = await staged(f, sender);
    assert.equal(posts, 0);
    assert.equal(sender.evaluate(event, f.context), undefined);
    if (mode === 'success') assert.equal((await sender.send(f.context, event.params, f.context.toolCallId)).status, 'submitted');
    else await assert.rejects(sender.send(f.context, event.params, f.context.toolCallId), error =>
      !/private source|fixture\.invalid|15555550123/.test(error.message));
    assert.equal(posts, mode === 'stale-at-network' ? 0 : 1);
    assert.equal(f.store.status().attemptCount, 1);
    assert.equal(sender.evaluate(event, f.context).block, true);
  }
});
test('native caller and source send policies are retained and policy changes invalidate pending drafts', async () => {
  const { createMessagingSources } = await load('sources.mjs'), { isSignalSource } = await load('history.mjs');
  for (const deniedBinding of [caller, source]) {
    const f = await fixture(), denied = new Set();
    const sources = createMessagingSources({ api: { runtime: { version: '2026.10.6', channel: { outbound: {
      loadAdapter: async () => ({ sendFormattedText: async params => [
        await params.deps.signal(params.to, params.text, { textMode: 'plain', textStyles: [] }),
      ] }),
    } } } }, getEntry: f.getEntry,
      getConfig: () => f.config, origin: entry => entry.origin, channel: entry => entry.channel, isSignalSource,
      resolveSendPolicy: params => {
        assert.equal(params.cfg, f.config);
        assert.equal(params.channel, 'signal');
        assert.equal(params.chatType, 'direct');
        return denied.has(params.entry.sessionId) ? 'deny' : 'allow';
      } });
    const sender = f.sender({ sources });
    const { event } = await staged(f, sender, { channel: 'signal', recipient: '+15555550123', message: 'Synthetic policy draft' });
    assert.equal(sender.evaluate(event, f.context), undefined);
    denied.add(deniedBinding.sessionId);
    await assert.rejects(sender.send(f.context, event.params, f.context.toolCallId), /native-source-send-policy-denied/);
    assert.equal(f.store.status().attemptCount, 0);
    assert.equal(f.sent(), 0);
  }
});
test('dedicated sends require independent core raw-tool denies and exact read-only MCP filters', async () => {
  const { createMessagingSources } = await load('sources.mjs');
  for (const loosen of [
    cfg => { cfg.tools.deny.pop(); },
    cfg => { delete cfg.mcp.servers.whatsapp.toolFilter; },
    cfg => { cfg.mcp.servers.whatsapp.toolFilter.include = []; },
    cfg => { cfg.mcp.servers.whatsapp.toolFilter.include.push('send_message'); },
    cfg => { cfg.mcp.servers.whatsapp.toolFilter.include.push('*'); },
    cfg => { cfg.mcp.servers.signal = { enabled: true }; },
  ]) {
    const f = await fixture();
    assert.equal(hasCoreMessagingDenials(f.config), true);
    const sources = createMessagingSources({ getEntry: f.getEntry, getConfig: () => f.config,
      resolveSendPolicy: () => 'allow' });
    const sender = f.sender({ sources });
    loosen(f.config);
    assert.equal(hasCoreMessagingDenials(f.config), false);
    await assert.rejects(sender.draft(f.context, draftInput()), /native-core-messaging-denials-required/);
    assert.equal(f.store.status().draftCount, 0);
    assert.equal(f.sent(), 0);
  }
});
test('independent store instances cannot both consume the same draft across delayed durable writes', async () => {
  const f = await fixture(), { createAccessStore } = await load('access.mjs');
  let raw = JSON.stringify(f.store.read());
  const makeStore = () => createAccessStore({ rootDir: path.join(root, 'synthetic-independent-stores-never-created'),
    readFile: () => raw, withLock: async (_path, work) => work(),
    async writeFile({ content }) { await new Promise(resolve => setImmediate(resolve)); raw = content; } });
  const a = makeStore(), b = makeStore(), first = f.sender({ store: a }), second = f.sender({ store: b });
  const { event } = await staged(f, first);
  const other = { ...f.context, toolCallId: 'independent-send' };
  assert.equal(first.evaluate(event, f.context), undefined);
  assert.equal(second.evaluate(event, other), undefined);
  const outcomes = await Promise.allSettled([
    first.send(f.context, event.params, f.context.toolCallId),
    second.send(other, event.params, other.toolCallId),
  ]);
  assert.equal(outcomes.filter(result => result.status === 'fulfilled').length, 1);
  assert.equal(f.sent(), 1);
  assert.equal(a.status().attemptCount, 1);
});
async function readinessFixture(options = {}) {
  const f = await fixture(), { createMessagingReadiness } = await load('readiness.mjs');
  const cron = { sessionKey: 'agent:main:cron:synthetic', sessionId: '00000000-0000-4000-8000-000000000008',
    sessionStartedAt: now - 60000, createdAt: now - 120000 };
  f.entries.set(cron.sessionKey, { ...cron, delivery: {} });
  Object.assign(f.context, cron, { senderIsOwner: false });
  const requests = [];
  let closed = 0, transport;
  const readiness = createMessagingReadiness({ getEntry: f.getEntry, getConfig: () => f.config, now: () => now,
    fetchImpl: async (target, init) => {
      assert.equal(target, f.config.mcp.servers.whatsapp.url);
      assert.equal(init.redirect, 'error');
      assert.equal(init.signal.aborted, false);
      requests.push(JSON.parse(init.body));
    },
    loadMcp: async () => ({
      StreamableHTTPClientTransport: class { constructor(_url, config) { this.config = config; } },
      Client: class {
        async connect(value) {
          transport = value;
          await options.connect?.(f);
          await transport.config.fetch(f.config.mcp.servers.whatsapp.url,
            { method: 'POST', body: JSON.stringify({ method: 'initialize' }) });
        }
        async callTool(params) {
          assert.deepEqual(params, { name: 'get_connection_status', arguments: {} });
          await options.beforeCall?.(f);
          const request = options.request || { method: 'tools/call', params };
          await transport.config.fetch(f.config.mcp.servers.whatsapp.url,
            { method: 'POST', body: JSON.stringify(request) });
          if (options.replay) await transport.config.fetch(f.config.mcp.servers.whatsapp.url,
            { method: 'POST', body: JSON.stringify(request) });
          await options.afterCall?.(f);
          return options.result ?? { content: [{ type: 'text',
            text: 'WhatsApp status\nConnected: Yes\nAccount: +15555550199\nPending Approvals: 9\nPrivate: synthetic' }] };
        }
        async close() { closed++; await options.close?.(f); }
      },
    }),
  });
  return { ...f, readiness, requests, closed: () => closed };
}
test('readiness accepts the public SDK session projection without a private lifecycle revision', async () => {
  for (const fields of [
    { sessionStartedAt: now - 60000, createdAt: now - 120000 },
    { sessionStartedAt: now - 60000 },
    { createdAt: now - 120000 },
    {},
  ]) {
    const f = await readinessFixture();
    const entry = { sessionId: f.context.sessionId, delivery: {}, ...fields };
    f.entries.set(f.context.sessionKey, entry);
    assert.equal(Object.hasOwn(entry, 'lifecycleRevision'), false);
    assert.equal(Object.hasOwn(entry, 'chatType'), false);
    assert.deepEqual(await f.readiness(f.context, {}),
      { schemaVersion: 1, channel: 'whatsapp', connected: true, observedAt: stamp, scope: 'connection-only' });
  }
});
test('admitted cron readiness projects only connection evidence without gaining personal-message authority', async () => {
  for (const connected of [true, false]) {
    const f = await readinessFixture({ result: { content: [{ type: 'text',
      text: `Connected: ${connected ? 'Yes' : 'No'}\nPhone: +15555550199\nPending Approvals: 9` }] } });
    const before = f.store.read(), result = await f.readiness(f.context, {});
    assert.deepEqual(result, { schemaVersion: 1, channel: 'whatsapp', connected, observedAt: stamp, scope: 'connection-only' });
    assert.deepEqual(f.store.read(), before);
    assert.equal(f.closed(), 1);
    assert.equal(f.requests.length, 2);
    assert.equal(f.requests[1].params.name, 'get_connection_status');
    const sender = f.sender();
    assert.equal(sender.evaluate({ toolName: 'messaging_readiness', params: {} }, f.context), undefined);
    for (const toolName of ['whatsapp__get_connection_status', 'whatsapp__list_chats', 'whatsapp__list_messages',
      'whatsapp__search_messages', 'signal_history_read', 'signal__get_contacts',
      'whatsapp__authenticate', 'whatsapp_login', 'whatsapp__send_message', 'signal__reply']) {
      if (toolName === 'signal_history_read') await assert.rejects(f.reader(f.context, {}));
      else assert.equal(sender.evaluate({ toolName, params: {} }, f.context).block, true, toolName);
    }
    assert.equal(f.pages.length, 0);
    assert.equal(f.sent(), 0);
    await f.store.update({ expectedRevision: f.store.status().revision, grant: null }, () => {}, () => {});
    assert.equal((await f.readiness(f.context, {})).connected, connected);
  }
});
test('readiness rejects untrusted input, stale/group callers and unsupported or denied sources before I/O', async () => {
  for (const input of [undefined, null, [], 'status', { channel: 'signal' }, { approved: true },
    { recipient: '+15555550199' }, { tool: 'list_messages' }]) {
    const f = await readinessFixture();
    await assert.rejects(f.readiness(f.context, input), /invalid-messaging-readiness-request/);
    assert.equal(f.requests.length, 0);
  }
  for (const mutate of [
    f => { delete f.context.assertInvocationCurrent; },
    f => f.invalidate(),
    f => { f.context.sessionId = caller.sessionId; },
    f => { f.context.agentId = 'foreign'; },
    f => { f.entries.get(f.context.sessionKey).chatType = 'group'; },
    f => { f.entries.get(f.context.sessionKey).origin = { chatType: 'group' }; },
    f => { f.entries.get(f.context.sessionKey).delivery = { origin: { chatType: 'group' } }; },
    f => { f.entries.get(f.context.sessionKey).delivery = { context: { chatType: 'channel' } }; },
    f => { f.entries.get(f.context.sessionKey).incognito = true; },
    f => { f.entries.get(f.context.sessionKey).archivedAt = now; },
    f => { f.config.plugins.entries['snfx-communications'].enabled = false; },
    f => { f.config.tools.deny.pop(); },
    f => { f.config.mcp.servers.whatsapp.enabled = false; },
    f => { f.config.mcp.servers.whatsapp.url = 'file:///private'; },
    f => { f.config.mcp.servers.whatsapp.url = 'https://secret:private@fixture.invalid'; },
    f => { f.config.mcp.servers.whatsapp.headers = { authorization: 'private' }; },
    f => { f.config.mcp.servers.whatsapp.toolFilter.include = ['list_messages']; },
    f => { f.config.mcp.servers.whatsapp.toolFilter.exclude = ['get_*']; },
    f => { f.config.mcp.servers.whatsapp.toolFilter.include.push('send_message'); },
  ]) {
    const f = await readinessFixture(); mutate(f);
    await assert.rejects(f.readiness(f.context, {}));
    assert.equal(f.requests.length, 0);
  }
});
test('readiness projects only the complete known display status and drops private multiline fields', async () => {
  for (const [line, connected] of [
    ['Connected: Yes', true], ['Connected: No', false],
    ['  Connected: Yes', true], ['\tConnected: No \t', false],
    ['  \u2705 Connected: Yes', true], ['  \u274c Connected: No', false],
  ]) {
    const text = ['WhatsApp Connection Status', line, 'Account: +15555550199',
      'Database: private-fixture.sqlite', 'Contacts: 321', 'Messages: 456', 'Pending Approvals: 9',
      'Authenticated: Yes', 'Health: healthy'].join('\r\n');
    const f = await readinessFixture({ result: { content: [{ type: 'text', text }] } });
    const result = await f.readiness(f.context, {});
    assert.deepEqual(result, { schemaVersion: 1, channel: 'whatsapp', connected, observedAt: stamp, scope: 'connection-only' });
    assert.doesNotMatch(JSON.stringify(result), /15555550199|private-fixture|321|456|Approvals|Authenticated|healthy/);
    assert.equal(f.closed(), 1);
  }
});
test('readiness rejects ambiguous markers, malformed display lines and mismatched or unknown decorations', async () => {
  for (const text of [
    'Connected: Yes\n  \u274c Connected: No',
    '  \u2705 Connected: Yes\n  \u2705 Connected: Yes',
    'Connected: Yes\nquoted Connected: No',
    'Connected: Yes\nConnected : No',
    'Connected: Yes\nprefix Connected: unknown suffix',
    'Connected: Yes Connected: No',
    '  \u2705 Connected: No', '  \u274c Connected: Yes',
    '  \u{1f7e2} Connected: Yes', '  \u2705\u2705 Connected: Yes',
    '  \u2705\uFE0F Connected: Yes',
    'prefix Connected: Yes', 'Connected: Yes suffix',
    '> Connected: Yes', '- Connected: Yes', '\u001b[32mConnected: Yes\u001b[0m',
    'Connected: Yes\r', 'Connected: Yes\u2028', 'Connected: Yes\u2029',
    'Connected : Yes', 'Connected: unknown',
    'Authenticated: Yes\nHealth: connected\nDatabase: healthy',
  ]) {
    const f = await readinessFixture({ result: { content: [{ type: 'text', text }] } });
    await assert.rejects(f.readiness(f.context, {}), /messaging-readiness-evidence-invalid/);
    assert.equal(f.closed(), 1);
  }
});
test('readiness fails closed on malformed/error evidence, unexpected protocol calls and source replay', async () => {
  const prefix = 'Connected: Yes\n';
  const atLimit = prefix + 'x'.repeat(16384 - Buffer.byteLength(prefix, 'utf8'));
  const bounded = await readinessFixture({ result: { content: [{ type: 'text', text: atLimit }] } });
  assert.equal((await bounded.readiness(bounded.context, {})).connected, true);
  for (const result of [
    {}, { isError: true, content: [{ type: 'text', text: 'Connected: Yes\nprivate error' }] },
    { content: [{ type: 'text', text: 'quoted Connected: Yes' }] },
    { content: [{ type: 'text', text: 'Connected: Yes\nConnected: No' }] },
    { content: [{ type: 'text', text: 'Connected: unknown' }] },
    { content: [{ type: 'text', text: atLimit + 'x' }] },
    { content: [{ type: 'text', text: prefix + '\u{1f600}'.repeat(4093) }] },
    { content: [{ type: 'text', text: 'Connected: Yes' }, { type: 'image', data: 'private' }] },
    { structuredContent: { connected: true, account: 'private' } },
  ]) {
    const f = await readinessFixture({ result });
    await assert.rejects(f.readiness(f.context, {}), /messaging-readiness-evidence-invalid/);
    assert.equal(f.closed(), 1);
  }
  for (const options of [{ replay: true },
    { request: { method: 'tools/call', params: { name: 'get_connection_status', arguments: { account: 'private' } } } },
    { request: { method: 'tools/call', params: { name: 'list_messages', arguments: {} } } },
    { request: { method: 'resources/read', params: {} } },
    { request: { method: 'tools/call', params: { name: 'authenticate', arguments: {} } } },
  ]) {
    const f = await readinessFixture(options);
    await assert.rejects(f.readiness(f.context, {}), /messaging-readiness-protocol-rejected/);
    assert.equal(f.requests.length, options.replay ? 2 : 1);
    assert.equal(f.closed(), 1);
  }
});
test('readiness rechecks public binding, config and native invocation across source I/O and cleanup; errors stay redacted', async () => {
  for (const phase of ['beforeCall', 'afterCall', 'close']) {
    for (const mutate of [
      f => { f.entries.get(f.context.sessionKey).sessionId = caller.sessionId; },
      f => { f.entries.get(f.context.sessionKey).sessionStartedAt++; },
      f => { f.entries.get(f.context.sessionKey).createdAt++; },
      f => { delete f.entries.get(f.context.sessionKey).sessionStartedAt; },
      f => { delete f.entries.get(f.context.sessionKey).createdAt; },
      f => { f.entries.get(f.context.sessionKey).chatType = 'group'; },
      f => { f.config.mcp.servers.whatsapp.url = 'https://changed.invalid/mcp'; },
      f => { f.config.plugins.entries['snfx-communications'].enabled = false; },
      f => f.invalidate(),
      f => { f.context.getRuntimeConfig = () => { throw new Error('private account source details'); }; },
      () => { throw new Error('private account source details'); },
      () => { throw Object.assign(new Error('private error'), { code: 'messaging-readiness-private-account-name' }); },
    ]) {
      const f = await readinessFixture({ [phase]: mutate });
      await assert.rejects(f.readiness(f.context, {}), error => !/private|fixture\.invalid|changed\.invalid/.test(error.message));
      assert.equal(f.closed(), 1);
    }
  }
  const controller = new AbortController();
  const f = await readinessFixture({ afterCall: () => controller.abort(new Error('private abort reason')) });
  await assert.rejects(f.readiness(f.context, {}, controller.signal), /^Error: messaging-readiness-aborted$/);
  assert.equal(f.closed(), 1);
  const g = await readinessFixture({ close: () => { throw new Error('private cleanup details'); } });
  await assert.rejects(g.readiness(g.context, {}), /^Error: messaging-readiness-cleanup-failed$/);
  const h = await readinessFixture();
  const aborted = new AbortController();
  aborted.abort(new Error('private reason'));
  await assert.rejects(h.readiness(h.context, {}, aborted.signal), /^Error: messaging-readiness-aborted$/);
  assert.equal(h.requests.length, 0);
  const stalled = await readinessFixture({ connect: () => new Promise(() => {}) });
  await assert.rejects(stalled.readiness(stalled.context, {}), /^Error: messaging-readiness-source-timeout$/);
  assert.equal(stalled.requests.length, 0);
  assert.equal(stalled.closed(), 1);
});
test('readiness rejects start metadata appearing after capture instead of silently rebinding', async () => {
  for (const key of ['sessionStartedAt', 'createdAt']) {
    const f = await readinessFixture({ afterCall: fixture => { fixture.entries.get(fixture.context.sessionKey)[key] = now; } });
    delete f.entries.get(f.context.sessionKey)[key];
    await assert.rejects(f.readiness(f.context, {}), /messaging-readiness-caller-not-authorized/);
    assert.equal(f.closed(), 1);
  }
});
test('plugin registers its real tools, scoped hook, trusted contract and native Admin grant methods', async () => {
  const f = await fixture(), hooks = new Map(), methods = new Map(), tools = new Map(), policies = [];
  let state, writes = 0, reads = 0;
  const secretKey = '__communicationsTestSdk';
  globalThis[secretKey] = {
    withFileLock: async (_filePath, options, work) => {
      assert.equal(options.staleRecovery, 'remove-if-definitely-stale');
      return work();
    },
    readSecretFileSync() {
      reads++;
      if (state === undefined) throw Object.assign(new Error('missing fixture'), { code: 'ENOENT' });
      return state;
    },
    async writePrivateSecretFileAtomic({ content }) { state = content; writes++; },
    getSessionEntry: ({ agentId, sessionKey }) => f.getEntry(agentId, sessionKey),
    sessionDeliveryChannel: entry => entry.channel, sessionDeliveryOrigin: entry => entry.origin,
    readSessionTranscriptCatalogPage: async () => ({ items: [] }),
    getRuntimeConfig: () => f.config,
    normalizeChannelId: value => value.trim().toLowerCase(),
    resolveSendPolicy: () => 'allow',
  };
  let sourceText = fs.readFileSync(path.join(root, 'index.mjs'), 'utf8')
    .replace("import { definePluginEntry } from 'openclaw/plugin-sdk/plugin-entry';", 'const definePluginEntry = value => value;')
    .replace("import { createOwnerApprovalClient } from '../owner-approval.mjs';",
      `import { createOwnerApprovalClient } from '${pathToFileURL(path.join(root, '..', 'owner-approval.mjs')).href}';`)
    .replace(/import \{([^}]+)\} from 'openclaw\/plugin-sdk\/[^']+';/g, (_line, names) =>
      `const {${names}} = globalThis.${secretKey};`)
    .replace(/from '\.\/([^']+)'/g, (_line, file) => `from '${pathToFileURL(path.join(root, file)).href}'`);
  try {
    const plugin = (await import('data:text/javascript;base64,' + Buffer.from(sourceText).toString('base64'))).default;
    const manifest = JSON.parse(fs.readFileSync(path.join(root, 'openclaw.plugin.json'), 'utf8'));
    const api = { config: { plugins: { entries: { 'snfx-communications': { enabled: true,
      hooks: { allowConversationAccess: true } } } } }, logger: { warn() {} },
    registerTrustedToolPolicy(policy) {
      assert.ok(policy.description);
      assert.ok(manifest.contracts.trustedToolPolicies.includes(policy.id));
      policies.push(policy);
    }, on: (name, handler) => hooks.set(name, handler),
    registerTool: factory => { const tool = factory.create(f.context); tools.set(tool.name, tool); },
    registerGatewayMethod: (name, handler, options) => { assert.equal(options.scope, 'operator.admin'); methods.set(name, handler); } };
    plugin.register(api);
    assert.equal(reads, 0, 'Registration must not read private grants');
    assert.equal(writes, 0, 'Registration must not initialize or migrate private state');
    assert.equal(policies.length, 1);
    assert.equal(hooks.size, 1);
    assert.equal(hooks.has('message_sending'), false);
    assert.equal(hooks.has('before_tool_call'), false);
    assert.equal(tools.size, 7);
    assert.deepEqual([...tools.keys()].sort(), [...manifest.contracts.tools].sort());
    const sendTool = tools.get('messaging_send');
    assert.equal(typeof sendTool.prepareBeforeToolCallParams, 'function');
    assert.equal(typeof sendTool.finalizeBeforeToolCallParams, 'function');
    await assert.rejects(sendTool.execute('fixture-call', { draftId: caller.sessionId }), /current-message-invocation/);
    const hookContext = { agentId: f.context.agentId, sessionKey: f.context.sessionKey,
      sessionId: f.context.sessionId, runId: f.context.runId };
    const input = { draftId: caller.sessionId };
    assert.deepEqual(policies[0].evaluate({ toolName: 'messaging_send', params: input }, f.context),
      { block: true, blockReason: 'communications-owner-required' });
    const prepared = sendTool.prepareBeforeToolCallParams(input, { toolCallId: 'fixture-call', hookContext });
    const finalized = sendTool.finalizeBeforeToolCallParams(prepared, prepared);
    await assert.rejects(sendTool.execute('fixture-call', finalized), /communications-owner-required/);
    assert.equal(writes, 0, 'An unavailable draft cannot mutate state or send');
    assert.deepEqual(tools.get('messaging_readiness').parameters,
      { type: 'object', additionalProperties: false, properties: {} });
    await assert.rejects(tools.get('messaging_readiness').execute('readiness', { channel: 'signal' }),
      /invalid-messaging-readiness-request/);
    for (const role of ['operator', 'node']) {
      let outcome;
      await methods.get('snfx.communications.update')({ params: { expectedRevision: 'unconfigured', grant: f.grant },
        client: { connect: { role, scopes: ['operator.read'] } }, hasCurrentClientAuthority: () => true,
        respond: (...args) => { outcome = args; } });
      assert.equal(outcome[0], false);
      assert.equal(writes, 0);
    }
    let updated;
    await methods.get('snfx.communications.update')({ params: { expectedRevision: 'unconfigured', grant: f.grant },
      client: { connect: { role: 'operator', scopes: ['operator.admin'] } }, hasCurrentClientAuthority: () => true,
      respond: (...args) => { updated = args; } });
    assert.equal(updated[0], true);
    assert.equal(updated[1].signalRead, true);
    assert.equal(writes, 1);
    const stagedDraft = await tools.get('messaging_draft').execute('draft', draftInput());
    const sendInput = { draftId: stagedDraft.structuredContent.draftId };
    assert.equal(policies[0].evaluate({ toolName: 'messaging_send', params: sendInput }, f.context), undefined,
      'A permitted draft passes preflight; execution still requires the owner receipt');
    assert.match(sendTool.description, /one-use owner receipt/i);
    assert.equal(writes, 2);
    const ui = { sessionKey: 'agent:main:snfx-web-plugin-fixture', sessionId: '00000000-0000-4000-8000-000000000004',
      lifecycleRevision: 'plugin-ui-v1' };
    f.entries.set(ui.sessionKey, { ...ui, parentSessionKey: caller.sessionKey, createdVia: 'operator',
      spawnDepth: 0, chatType: 'direct' });
    const uiGrant = { ...f.grant, callers: [caller, ui] };
    await methods.get('snfx.communications.update')({ params: { expectedRevision: updated[1].revision, grant: uiGrant },
      client: { connect: { role: 'operator', scopes: ['operator.admin'] } }, hasCurrentClientAuthority: () => true,
      respond: (...args) => { updated = args; } });
    assert.equal(updated[0], true);
    assert.equal(updated[1].callerCount, 2);
    assert.equal(writes, 3);
    let refused;
    f.entries.get(ui.sessionKey).createdVia = 'run';
    await methods.get('snfx.communications.update')({ params: { expectedRevision: updated[1].revision, grant: uiGrant },
      client: { connect: { role: 'operator', scopes: ['operator.admin'] } }, hasCurrentClientAuthority: () => true,
      respond: (...args) => { refused = args; } });
    assert.equal(refused[0], false);
    assert.equal(refused[2].message, 'invalid-personal-caller');
    assert.equal(writes, 3);
    f.entries.get(ui.sessionKey).createdVia = 'operator';
    Object.assign(f.context, { sessionKey: ui.sessionKey, sessionId: ui.sessionId });
    assert.equal(hooks.get('before_prompt_build')({}, f.context).appendSystemContext, MESSAGING_DISCOVERY_POINTER);
    const help = await tools.get('messaging_help').execute('help', {});
    assert.equal(help.content[0].text, MESSAGING_TOOL_GUIDANCE);
    const read = await tools.get('signal_history_read').execute('read', { metadataOnly: true });
    assert.equal(read.structuredContent.count, 0);
    assert.equal(read.structuredContent.coverage.missingHistory, true);
    Object.assign(f.context, { senderIsOwner: false, conversationReadOrigin: 'direct-operator' });
    const dashboard = await tools.get('messaging_dashboard').execute('dashboard', {});
    assert.deepEqual(dashboard.structuredContent.channels, { signal: { history: true, draft: true },
      whatsapp: { history: false, draft: true } });
    assert.deepEqual(dashboard.structuredContent.drafts, []);
    assert.equal(writes, 3, 'Dashboard reads must not stage, send or modify authorization');
    await assert.rejects(tools.get('messaging_dashboard').execute('dashboard', { channel: 'signal' }),
      /invalid-communications-request/);
    f.invalidate();
    await assert.rejects(tools.get('messaging_dashboard').execute('dashboard', {}), /stale-native-invocation/);
    assert.equal(policies[0].evaluate({ toolName: 'signal__reply', params: {} }, f.context).block, true);
  } finally { delete globalThis[secretKey]; }
});

test('spawned NEXUS workers are refused messaging without the existing caller grant boundary', async () => {
  const { bindNexusMessageTool, createNexusMessageSender } = await load('nexus-send.mjs');
  const context = { agentId: 'nexus', sessionKey: 'agent:nexus:fixture',
    sessionId: '00000000-0000-4000-8000-000000000032', senderIsOwner: true, assertInvocationCurrent() {},
    runId: '00000000-0000-4000-8000-000000000035', toolCallId: 'native-tool-call' };
  const entry = { sessionId: context.sessionId, lifecycleRevision: 'worker-v1',
    parentSessionKey: 'agent:frost:parent', spawnedBy: 'agent:frost:parent',
    createdVia: 'run', spawnDepth: 1, chatType: 'direct' };
  const getEntry = (agentId, key) => agentId === 'nexus' && key === context.sessionKey ? entry : undefined;
  const grant = { agentId: 'nexus', signalSend: true, whatsappSend: true,
    signalRecipients: ['+15555550123'], callers: [{ sessionKey: context.sessionKey,
      sessionId: context.sessionId, lifecycleRevision: entry.lifecycleRevision }], personalChats: true };
  const store = { read: () => ({ revision: 'grant-v1', grant }) };
  const dispatches = [];
  const effects = {
    async settle() {},
  };
  const sources = {
    describe(channel, _context, current) {
      if (channel === 'signal' && current.signalSend !== true) throw new Error('signal send denied');
      return { channel, hash: `source:${channel}` };
    },
    async validateDraft() {},
    async prepare(source, draft) {
      return { async dispatch() {
        dispatches.push(draft);
        if (draft.message === 'uncertain') throw new Error('source receipt lost');
        return { messageId: `fixture-${dispatches.length}` };
      }, async close() {} };
    },
  };
  const sender = createNexusMessageSender({ store, getEntry, sources, effects,
    approvals: { async claim() { throw new Error('a spawned worker must not reach receipt staging'); } } });
  const input = { channel: 'signal', recipient: '+15555550123', message: 'Fixture message' };
  await assert.rejects(sender.send(context, input), { code: 'communications-caller-not-authorized' });
  assert.equal(dispatches.length, 0);
  const denied = createNexusMessageSender({ store: { read: () => ({ revision: 'grant-v2',
    grant: { ...grant, signalSend: false } }) }, getEntry, sources, effects });
  await assert.rejects(denied.send(context, input),
    { code: 'communications-caller-not-authorized' });
  const bound = bindNexusMessageTool({ execute: (params, boundContext) => sender.send(boundContext, params) }, context);
  const hookContext = { agentId: context.agentId, sessionKey: context.sessionKey,
    sessionId: context.sessionId, runId: '00000000-0000-4000-8000-000000000035' };
  const prepared = bound.prepareBeforeToolCallParams(input, { toolCallId: 'native-tool-call', hookContext });
  const finalized = bound.finalizeBeforeToolCallParams(prepared, prepared);
  await assert.rejects(bound.execute('native-tool-call', finalized), /communications-caller-not-authorized/,
    'A bound spawned-worker invocation still cannot send');
  await assert.rejects(bound.execute('native-tool-call', finalized), /invocation-required/);
  assert.throws(() => bound.prepareBeforeToolCallParams(input, {
    toolCallId: 'wrong-tool-call', hookContext: { ...hookContext, sessionId: 'retired' },
  }), /invocation-required/);
});
