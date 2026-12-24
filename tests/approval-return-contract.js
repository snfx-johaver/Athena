'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const CONTRACT_SOURCE = process.env.APPROVAL_CONTRACT_SRC
  || path.join(ROOT, 'lib', 'approvalContracts.js');
const FABRIC_SOURCE = process.env.APPROVAL_FABRIC_SRC
  || path.join(ROOT, 'lib', 'agentFabric.js');
delete require.cache[require.resolve(CONTRACT_SOURCE)];
const {
  actionFingerprint,
  approvalPolicyFor,
  approvalRequestMetadata,
  publicApprovalEnvelope,
} = require(CONTRACT_SOURCE);
const { normalizeOpenclawApprovalEvent } = require('../lib/openclawAgent');
const { PROFILES, filterMcpCatalogue } = require('../lib/capabilityProfiles');

let passed = 0;
function check(name, fn) {
  fn();
  passed += 1;
  console.log(`  ok  ${name}`);
}

console.log('\napproval return contract\n');

check('external effects require approval while read-only and draft actions do not', () => {
  for (const action of [
    'signal.send', 'whatsapp.reply', 'email.send', 'linkedin.publish',
    'post.schedule', 'store.purchase', 'file.delete',
  ]) {
    assert.strictEqual(approvalPolicyFor({ tool: action }).required, true, action);
  }
  for (const action of [
    'service.status', 'public.search', 'home.inspect', 'email.compose',
    'message.draft', 'preview.render',
    'credential.update', 'service.restart', 'home.control',
  ]) {
    assert.strictEqual(approvalPolicyFor({ tool: action }).required, false, action);
  }
});

check('reversible policy never downgrades a send, payment or deletion', () => {
  for (const tool of ['message.send', 'invoice.pay', 'file.delete']) {
    for (const effectClass of ['device_control', 'infrastructure_mutation', 'credential_security', 'read']) {
      assert.strictEqual(approvalPolicyFor({ tool, effectClass }).required, true);
    }
  }
  assert.strictEqual(approvalPolicyFor({ tool: 'service.restart' }).classification, 'reversible');
  assert.strictEqual(approvalPolicyFor({ tool: 'exec', effectClass: 'device_control' }).required, true,
    'an opaque shell command is not evidence of a reversible typed effect');
  for (const parameters of [{ action: 'delete' }, { operation: 'pay' }, { method: 'DELETE' }]) {
    const result = approvalRequestMetadata({
      tool: 'infrastructure.update', effectClass: 'infrastructure_mutation', parameters,
    });
    assert.strictEqual(result.policy.required, true,
      'typed parameter operations cannot be hidden behind a reversible outer tool name');
  }
});

check('payment aliases remain approval-required and are not reversible', () => {
  for (const effectClass of ['payment', 'checkout', 'invoice', 'refund', 'subscription']) {
    const result = approvalPolicyFor({ tool: 'provider.operation', effectClass });
    assert.strictEqual(result.required, true, effectClass);
    assert.strictEqual(result.classification, 'approval_required', effectClass);
    assert.strictEqual(result.effectClass, 'purchase', effectClass);
  }
});

check('generic MCP payment names cannot enter a route or dispatch without a dedicated adapter', () => {
  const catalogue = { ok: true,
    tools: [{ name: 'payment__checkout' }, { name: 'checkout__capture' }], routes: {} };
  for (const profileIds of [[], Object.keys(PROFILES), ['communications'], ['admin-sensitive']]) {
    const projected = filterMcpCatalogue(catalogue, profileIds);
    assert.equal(projected.tools.length, 0,
      'No generic profile admits a payment namespace');
  }
  const loopSource = fs.readFileSync(path.join(ROOT, 'lib', 'mcpToolLoop.js'), 'utf8');
  assert.match(loopSource, /else if \(!server\)[\s\S]{0,220}Only the configured MCP tools may be used/);
  assert.doesNotMatch(loopSource, /payment.*callTool|callTool.*payment/i);
});

check('message requests expose the complete safe preview and redact credentials', () => {
  const result = approvalRequestMetadata({
    serverName: 'outlook',
    toolName: 'email.send',
    parameters: {
      accountLabel: 'Work email',
      recipients: ['person@example.com'],
      subject: 'Follow-up',
      body: 'Complete reviewed body.',
      attachments: [{ name: 'plan.pdf', type: 'application/pdf', size: 1234 }],
      threadContext: { subject: 'Earlier discussion', messageId: 'safe-thread-label' },
      scheduledFor: '2026-10-10T08:00:00Z',
      accessToken: 'must-not-leak',
      nested: { password: 'must-not-leak' },
    },
  }, {
    sourceKind: 'plugin',
    sourceId: 'gateway-action-1',
    actionType: 'openclaw.plugin',
    safeSummary: 'Send the reviewed email',
    agentId: 'envoy',
    runtimeId: 'openclaw',
  });
  assert.strictEqual(result.policy.required, true);
  assert.strictEqual(result.metadata.preview.channel, 'Email');
  assert.strictEqual(result.metadata.preview.accountLabel, 'Work email');
  assert.deepStrictEqual(result.metadata.preview.recipients, ['person@example.com']);
  assert.strictEqual(result.metadata.preview.subject, 'Follow-up');
  assert.strictEqual(result.metadata.preview.body, 'Complete reviewed body.');
  assert.deepStrictEqual(result.metadata.preview.attachments, [
    { name: 'plan.pdf', type: 'application/pdf', size: 1234 },
  ]);
  assert.deepStrictEqual(result.metadata.actions, ['edit', 'approve_send', 'cancel']);
  const serialized = JSON.stringify(result.metadata);
  assert.doesNotMatch(serialized, /must-not-leak/);
  assert.match(result.fingerprint, /^[a-f0-9]{64}$/);
  const destructive = approvalRequestMetadata({
    serverName: 'filesystem',
    toolName: 'file.delete',
    parameters: {
      path: 'bounded/path.txt',
      accessToken: 'must-not-leak',
      nested: { password: 'must-not-leak' },
    },
  }, {
    sourceKind: 'plugin',
    sourceId: 'gateway-action-2',
    actionType: 'openclaw.plugin',
    safeSummary: 'Delete one file',
  });
  assert.doesNotMatch(JSON.stringify(destructive.metadata.preview), /must-not-leak/);
  assert.match(JSON.stringify(destructive.metadata.preview), /redacted/);
});

check('message approval fails closed when the complete preview cannot be displayed', () => {
  for (const parameters of [
    { recipients: Array.from({ length: 51 }, (_, index) => `person-${index}`), body: 'Hello' },
    { recipients: ['person'], body: 'x'.repeat(20001) },
    {
      recipients: ['person'],
      body: 'Hello',
      attachments: Array.from({ length: 21 }, (_, index) => ({
        name: `file-${index}.txt`,
        type: 'text/plain',
        size: index,
      })),
    },
  ]) {
    const result = approvalRequestMetadata({
      serverName: 'signal',
      toolName: 'message.send',
      parameters,
    }, {
      sourceKind: 'plugin',
      sourceId: 'oversized-message',
      actionType: 'openclaw.plugin',
      safeSummary: 'Send a message',
    });
    assert.strictEqual(result.policy.required, false);
    assert.strictEqual(result.policy.classification, 'unavailable');
    assert.notDeepStrictEqual(result.metadata.actions, ['edit', 'approve_send', 'cancel']);
  }
});

check('parameter changes produce a different immutable action fingerprint', () => {
  const first = actionFingerprint({
    server: 'signal',
    tool: 'message.send',
    parameters: { recipients: ['a'], body: 'First' },
  });
  const second = actionFingerprint({
    server: 'signal',
    tool: 'message.send',
    parameters: { recipients: ['a'], body: 'Changed' },
  });
  assert.notStrictEqual(first, second);
  assert.strictEqual(first, actionFingerprint({
    parameters: { body: 'First', recipients: ['a'] },
    tool: 'message.send',
    server: 'signal',
  }));
});

check('public envelopes use persisted IDs and include action binding', () => {
  const envelope = publicApprovalEnvelope({
    id: '00000000-0000-4000-8000-000000000001',
    status: 'pending',
    revision: 3,
    action_fingerprint: 'b'.repeat(64),
    safe_summary: 'Switch off the kitchen light',
    expires_at: '2026-10-10T08:00:00.000Z',
    metadata: {
      owner: { agent: 'hearth', runtime: 'openclaw', server: 'homeassistant', tool: 'home.control' },
      preview: { entity: 'light.kitchen', state: 'off' },
      effectClass: 'device_control',
      riskClass: 'medium',
      scope: 'light.kitchen',
      actions: ['approve', 'deny'],
    },
  });
  assert.strictEqual(envelope.type, 'approval_required');
  assert.strictEqual(envelope.approvalId, '00000000-0000-4000-8000-000000000001');
  assert.strictEqual(envelope.actionId, envelope.approvalId);
  assert.strictEqual(envelope.revision, 3);
  assert.strictEqual(envelope.fingerprint, 'b'.repeat(64));
});

check('OpenClaw message, control, publish, and destructive events return actionable metadata', () => {
  const sessionKey = 'agent:main:test';
  const examples = [
    ['signal', 'message.send', 'external_message'],
    ['homeassistant', 'home.control', 'device_control'],
    ['social', 'post.publish', 'publish'],
    ['filesystem', 'file.delete', 'destructive_write'],
  ];
  for (const [serverName, toolName, effectClass] of examples) {
    const event = normalizeOpenclawApprovalEvent({
      event: 'plugin.approval.requested',
      payload: {
        id: `${serverName}-action`,
        createdAtMs: 100,
        expiresAtMs: 1000,
        request: {
          title: `${toolName} approval`,
          sessionKey,
          runId: 'run-1',
          serverName,
          toolName,
          parameters: toolName === 'message.send'
            ? { recipients: ['person'], body: 'Hello' }
            : { target: 'bounded-target' },
        },
      },
    }, sessionKey, 'run-1', { agentId: 'hearth', runtimeId: 'openclaw' });
    assert.strictEqual(event.approvalPolicy.required, effectClass !== 'device_control', toolName);
    assert.strictEqual(event.metadata.effectClass, effectClass, toolName);
    assert.ok(event.metadata.actions.includes('approve')
      || event.metadata.actions.includes('approve_send'));
  }
});

check('Frost receives the structured envelope instead of a generic denial', () => {
  const source = fs.readFileSync(FABRIC_SOURCE, 'utf8').replace(/\r\n/g, '\n');
  assert.match(source, /approvalRequired: envelope/);
  assert.match(source, /claimApproval[\s\S]+approvalResolver/);
  assert.match(source, /Approval action binding does not match/);
  assert.match(source, /Approval request has expired/);
  assert.doesNotMatch(source, /approvalRequired:\s*(?:null|false)/);
});

check('visible UI posts the immutable binding and offers message edit, send, and cancel', () => {
  const app = fs.readFileSync(path.join(ROOT, 'public', 'js', 'app.js'), 'utf8');
  const frost = fs.readFileSync(path.join(ROOT, 'public', 'js', 'frost', 'Frost.js'), 'utf8');
  for (const source of [app, frost]) {
    assert.match(source, /actionId:/);
    assert.match(source, /revision:/);
    assert.match(source, /fingerprint:/);
    assert.match(source, /Approve & Send/);
    assert.match(source, /Edit/);
    assert.match(source, /Cancel/);
  }
  assert.match(app, /window\.addEventListener\('frost:approval-edit'[\s\S]+inputEl\.value = body/);
  assert.doesNotMatch(app, /event\.detail\.taskId !== task\.id/);
});

console.log(`\n${passed} approval return checks passed`);
