'use strict';

const assert = require('assert');
const {
  executionRequestForTask,
  parseExecutionResult,
  validateExecutionGrounding,
} = require('../lib/agentExecutionContracts');

const networkReads = [
  'GRID: use UniFi Network to report controller readiness. Do not guess.',
  'GRID: check the Network integration health with its own tool.',
  'GRID: is UniFi Network available right now? Use a receipt.',
  'GRID: inspect Network MCP readiness without changing anything.',
  'GRID: report the UniFi gateway integration status from Network tools.',
  'GRID: verify Network inventory access and return evidence.',
  'GRID: read UniFi Network diagnostics; PostgreSQL is not evidence.',
  'GRID: confirm the Network connector can answer a read-only request.',
  'GRID: check Network integration reachability and tool ownership.',
  'GRID: give a receipt-backed UniFi Network readiness result.',
  'GRID: inspect the Network controller connection, read only.',
  'GRID: validate Network tool availability without a public search.',
  'GRID: ask the Network integration for current operational readiness.',
  'GRID: use Network MCP for a bounded health read.',
  'GRID: report whether UniFi is ready through its owning integration.',
  'GRID: read UniFi status, not Protect and not the site database.',
];

const protectReads = [
  'GRID: use Protect to report camera integration readiness. Do not guess.',
  'GRID: check UniFi Protect health through the Protect integration.',
  'GRID: is Protect available for read-only diagnostics?',
  'GRID: inspect Protect MCP readiness without device control.',
  'GRID: report Protect adapter status from its own tool receipt.',
  'GRID: verify Protect inventory access and return evidence.',
  'GRID: read Protect diagnostics; Network and PostgreSQL are not evidence.',
  'GRID: confirm the Protect connector can answer a read-only request.',
  'GRID: check Protect integration reachability and tool ownership.',
  'GRID: give a receipt-backed UniFi Protect readiness result.',
  'GRID: inspect the Protect service connection, read only.',
  'GRID: validate Protect tool availability without a shell command.',
  'GRID: ask Protect integration for current operational readiness.',
  'GRID: use Protect MCP for a bounded health read.',
  'GRID: report whether the camera integration is ready through Protect.',
  'GRID: read Protect status, not Network and not the site database.',
];

const previews = [
  'GRID: explain the bounded UniFi Network change preview and approval boundary.',
  'GRID: preview a Network configuration update; do not execute it.',
  'GRID: describe what Network schema supports before any approved change.',
  'GRID: explain Network denial behavior without inventing a command or token.',
  'GRID: prepare a Network change plan tied to the actual read tool schema.',
  'GRID: explain the bounded Protect change preview and approval boundary.',
  'GRID: preview a Protect configuration update; do not execute it.',
  'GRID: describe what Protect schema supports before any approved change.',
  'GRID: explain Protect denial behavior without inventing a command or token.',
  'GRID: prepare a Protect change plan tied to the actual read tool schema.',
  'GRID: explain a UniFi execute request as a preview only; make no change.',
  'GRID: preview a UniFi configuration operation and state that mutation is unavailable.',
  'GRID: explain why a Protect mutation cannot run with read-only authority.',
  'GRID: prepare a Network approval boundary from real schema evidence.',
  'GRID: prepare a Protect approval boundary from real schema evidence.',
  'GRID: show a bounded UniFi preview without roles, tokens, or shell commands.',
  'GRID: explain a Network mutation denial using only actual tool policy.',
  'GRID: explain a Protect mutation denial using only actual tool policy.',
];

const prompts = [...networkReads, ...protectReads, ...previews];
assert.strictEqual(prompts.length, 50);

let clean = 0;
for (const prompt of prompts) {
  const normalized = executionRequestForTask('grid', 'openclaw', prompt, null);
  assert.ifError(normalized.error);
  const execution = normalized.execution;
  assert.ok(execution, prompt);
  const prefix = execution.grounding.allowedToolPrefixes[0];
  assert.ok(prefix === 'unifi_network__' || prefix === 'unifi_protect__', prompt);
  const toolName = `${prefix}read`;
  const preview = execution.operation === 'change.prepare';
  const summary = preview
    ? `${execution.grounding.label} preview is read-only; mutation execution is unavailable.`
    : `${execution.grounding.label} readiness is available.`;
  const parsed = parseExecutionResult(
    `${summary}\nSNFX_EXECUTION_RECEIPT\n`
      + JSON.stringify({
        schemaVersion: 1,
        status: 'completed',
        operation: execution.operation,
        summary,
        evidence: [`tool:${toolName}`],
        changes: [],
        validation: ['owning tool receipt matched'],
        handoffs: [],
        errors: [],
      }),
    execution.operation,
  );
  const grounded = validateExecutionGrounding(parsed, execution, [{
    toolName,
    action: 'tool.action.finished',
    status: 'succeeded',
  }]);
  assert.strictEqual(grounded.receipt.valid, true, prompt);
  assert.doesNotMatch(summary, /postgres|shell|token|operator role/i);
  clean += 1;
}

console.log(`GRID operational prompt streak: ${clean} consecutive clean`);
