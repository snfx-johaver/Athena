// Drives the real SNFX adapter (lib/agentRuntimeAdapters.js + lib/openclawAgent.js)
// against the isolated Gateway: startNativeTurn plus reconcileNativeTurn snapshot/resolve.
// Env: CASE (name), DECISION (allow-once|deny|none), RESOLVE_DELAY_MS, APPROVAL_EVENTS.
import { createRequire } from 'node:module';
import fs from 'node:fs';
import crypto from 'node:crypto';

const require = createRequire('/adapter/lib/x.js');
const { createOpenClawRuntimeAdapter, createNativeAgentAdmission } = require('/adapter/lib/agentRuntimeAdapters.js');

const name = process.env.CASE || 'case';
const decision = process.env.DECISION || 'none';
const dataDir = `/tmp/snfx-data-${process.env.DATA_DIR_SUFFIX || 'main'}`;
const env = {
  ...process.env,
  OPENCLAW_GATEWAY_URL: 'ws://127.0.0.1:18789',
  OPENCLAW_GATEWAY_PASSWORD: 'acceptance-token-0123456789abcdef0123456789',
  OPENCLAW_AGENT_TIMEOUT_MS: '90000',
  OPENCLAW_ALLOW_INSECURE_PRIVATE_WS: '1',
  ...(process.env.APPROVAL_EVENTS ? { OPENCLAW_AGENT_APPROVAL_EVENTS: process.env.APPROVAL_EVENTS } : {}),
};
const runId = crypto.randomUUID();
const task = {
  id: `task-${name}`, status: 'running', objective: 'record the value',
  repository_context: { chatModel: 'mock/mock', nativeAgent: { sessionSeed: `seed-${name}-${runId}`, runId } },
};
const adapter = createOpenClawRuntimeAdapter({ env, dataDir,
  nativeAgentAdmission: createNativeAgentAdmission({ env, dataDir }) });
const out = (label, value) => console.log(`[${name}] ${label}: ${JSON.stringify(value)}`);
const t0 = Date.now();
const sec = () => Math.round((Date.now() - t0) / 100) / 10;

const lifecycle = [];
const turn = adapter.startNativeTurn(task, { env, dataDir,
  onLifecycleEvent: (e) => { lifecycle.push(`${sec()}s ${e.type}${e.stage ? `/${e.stage}` : ''}`); },
  onLifecycleError: () => {} });
let turnDone = null;
turn.then((r) => { turnDone = r; });

let resolved = false;
for (let i = 0; i < 30 && turnDone === null; i += 1) {
  await new Promise((r) => setTimeout(r, 1000));
  let snap;
  try { snap = await adapter.reconcileNativeTurn(task, { env, dataDir }, { kind: 'snapshot' }); }
  catch (error) { out('snapshot-threw', error.message); continue; }
  const approvals = snap?.nativeProjection?.approvals;
  out(`snapshot@${sec()}s`, { ok: snap?.ok, reason: snap?.reason, approvals: approvals && {
    status: approvals.status, reason: approvals.reason,
    items: (approvals.items || []).map((a) => ({ id: a.id, kind: a.kind, title: a.title, description: a.description, detail: a.detail, toolName: a.toolName, allowed: a.allowedDecisions })) },
  turn: snap?.nativeProjection?.turn?.status });
  const pending = approvals?.items?.[0];
  if (pending && !resolved && decision !== 'none') {
    resolved = true;
    await new Promise((r) => setTimeout(r, Number(process.env.RESOLVE_DELAY_MS || 0)));
    const res = await adapter.reconcileNativeTurn(task, { env, dataDir }, { kind: 'resolve', decision,
      binding: { id: pending.id, sourceSessionKey: pending.sourceSessionKey, kind: pending.kind } });
    out('resolve', { ok: res?.ok, reason: res?.reason, submitted: res?.decisionSubmitted, denyConfirmed: res?.denyConfirmed, code: res?.code });
    if (process.env.REPLAY === '1') {
      const again = await adapter.reconcileNativeTurn(task, { env, dataDir }, { kind: 'resolve', decision,
        binding: { id: pending.id, sourceSessionKey: pending.sourceSessionKey, kind: pending.kind } });
      out('resolve-replay', { ok: again?.ok, reason: again?.reason });
    }
  }
}
const result = await Promise.race([turn, new Promise((r) => setTimeout(() => r({ timeout: true }), 60000))]);
out('turn-result', { ok: result.ok, reason: result.reason, code: result.code, stage: result.stage,
  summary: String(result.summary || result.text || '').slice(0, 200), submission: result.nativeSubmission });
out('lifecycle', lifecycle.slice(0, 12));
try {
  const final = await adapter.reconcileNativeTurn(task, { env, dataDir }, { kind: 'snapshot' });
  out('post-turn-snapshot', { ok: final?.ok, pending: final?.nativeProjection?.approvals?.items?.length, status: final?.nativeProjection?.approvals?.status });
} catch (error) { out('post-turn-snapshot-threw', error.message); }
let effects = '';
try { effects = fs.readFileSync('/tmp/inert-effects.log', 'utf8'); } catch {}
out('inert-effects-log', effects.trim().split('\n'));
let mcpEffects = '';
try { mcpEffects = fs.readFileSync('/tmp/inert-mcp-effects.log', 'utf8'); } catch {}
out('inert-mcp-effects-log', mcpEffects.trim().split('\n'));
process.exit(0);
