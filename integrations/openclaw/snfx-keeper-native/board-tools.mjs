import { open } from 'node:fs/promises';
import { isUtf8 } from 'node:buffer';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { registerPresentationTools } from '../snfx-board-publisher/presentation.mjs';
import { buildKeeperBoardFacts, projectRuntimeControls } from './board-facts.mjs';

const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const result = value => ({ content: [{ type: 'text', text: JSON.stringify(value) }] });
const empty = { type: 'object', additionalProperties: false, properties: {} };
async function readGuidance(file, signal) {
  const handle = await open(file, 'r');
  try {
    if (!(await handle.stat()).isFile()) throw new Error('Current FROST guidance is not a regular file');
    const bytes = Buffer.alloc(64001);
    let length = 0;
    while (length < bytes.length) {
      signal?.throwIfAborted();
      const { bytesRead } = await handle.read(bytes, length, bytes.length - length, length);
      if (!bytesRead) break;
      length += bytesRead;
    }
    if (length > 64000) throw new Error('Current FROST guidance exceeds the bounded read');
    const complete = bytes.subarray(0, length);
    if (!isUtf8(complete)) throw new Error('Current FROST guidance is not valid UTF-8');
    return complete.toString('utf8');
  } finally {
    await handle.close();
  }
}
const publishSchema = {
  type: 'object', additionalProperties: false,
  properties: {
    snapshot_id: { type: 'string', pattern: '^[a-f0-9]{64}$' },
    interpretation: { type: 'string', maxLength: 2000,
      description: 'Optional AI interpretation and proposed next steps, not factual source data. Never claim estate effects.' },
  },
  required: ['snapshot_id'],
};

function input(value, publish = false) {
  if (!value || typeof value !== 'object' || Array.isArray(value)
      || Object.keys(value).some(key => !(publish ? ['snapshot_id', 'interpretation'] : []).includes(key))
      || publish && (typeof value.snapshot_id !== 'string' || !/^[a-f0-9]{64}$/.test(value.snapshot_id)
        || value.interpretation !== undefined
          && (typeof value.interpretation !== 'string' || value.interpretation.length > 2000))) {
    throw new Error('Invalid source-backed Keeper board input');
  }
  return JSON.parse(JSON.stringify(value));
}

export function createKeeperBoardStore() {
  return { snapshots: new Map(), collecting: new Map() };
}

export function createKeeperBoardTools({
  config, context, requestKeeper, bindReadTool, bindNativeRun, store,
  read = readGuidance, fetchImpl = fetch, now = Date.now, logger = console,
}) {
  const { snapshots, collecting } = store;
  function current(signal, acting = context) {
    signal?.throwIfAborted();
    if (!acting?.agentId || !acting.sessionKey || !acting.sessionId
        || typeof acting.assertInvocationCurrent !== 'function'
        || typeof acting.getRuntimeConfig !== 'function') {
      throw new Error('Keeper board refresh requires current native session context');
    }
    acting.assertInvocationCurrent();
  }
  const owner = acting => JSON.stringify([acting.agentId, acting.sessionKey, acting.sessionId]);
  function presentation(acting, signal, assertOwner = () => current(signal, acting),
    assertAllowed = action => { assertOwner(); action?.(); }) {
    const runtime = acting.getRuntimeConfig();
    const entry = runtime.plugins?.entries?.['snfx-board-publisher'];
    if (!entry || entry.enabled === false) throw new Error('Canonical board publisher is unavailable');
    const tools = {};
    registerPresentationTools({ registerTool(registration) {
      const tool = registration.create ? registration.create({
        ...acting, assertInvocationCurrent: assertOwner,
      }) : registration;
      tools[tool.name] = tool;
    } }, {
      endpoint: entry.config?.endpoint || process.env.SNFX_BOARD_INGEST_URL,
      token: String(process.env.SNFX_FROST_INGEST_TOKEN || ''),
      fetchImpl: async (url, options) => {
        let pending;
        await assertAllowed(() => {
          pending = fetchImpl(url, { ...options,
            signal: signal ? AbortSignal.any([signal, options.signal]) : options.signal });
        });
        return pending;
      },
    });
    return tools;
  }
  async function collect(name, source, scope, readSource, signal, acting) {
    current(signal, acting);
    try {
      const value = await readSource();
      current(signal, acting);
      return { source, scope, value, observed_at: new Date(now()).toISOString() };
    } catch (error) {
      current(signal, acting);
      logger.error?.(`Keeper board source ${name} failed: ${error.message}`);
      return { source, scope, error: String(error.message).slice(0, 240) };
    }
  }
  function report(snapshot) {
    return result({ snapshot_id: snapshot.id, facts_sha256: snapshot.facts.facts_sha256,
      as_of: snapshot.facts.as_of, ...snapshot.facts.review,
      publication: snapshot.status,
      confirmed_receipts: snapshot.receipts,
      instruction: 'Interpret only these source outcomes. keeper_board_publish constructs the factual source-coverage board and metadata from this snapshot; do not recreate or edit them.' });
  }
  const snapshotTool = bindReadTool({
    name: 'keeper_board_snapshot',
    description: 'Read current native configuration/guidance, Keeper capabilities and 12 latest observations, plus configured infrastructure evidence. Creates an immutable session-bound factual snapshot for the canonical Keeper source-coverage board. No estate changes, work/Scout reads or semantic ingestion. Returns compact review, not model-authored facts.',
    parameters: empty,
    async execute(callId, params, signal, acting) {
      input(params);
      current(signal, acting);
      for (const [id, snapshot] of snapshots) {
        if (snapshot.createdAt + 24 * 60 * 60 * 1000 <= now()) snapshots.delete(id);
      }
      const ownerKey = owner(acting);
      const existing = [...snapshots.values()].find(s => s.owner === ownerKey);
      if (existing) return report(existing);
      if (collecting.has(ownerKey)) {
        const snapshot = await collecting.get(ownerKey);
        current(signal, acting);
        return report(snapshot);
      }
      if (snapshots.size + collecting.size >= 32) {
        throw new Error('Keeper board snapshot capacity reached; no existing snapshot was replaced');
      }
      const pending = (async () => {
        const tools = presentation(acting, signal);
        const entries = await Promise.all([
          collect('configuration', 'Current native runtime configuration',
            'Allowlisted configuration declarations only; no secrets, accounts, effective-permission or live-health inference.',
            () => projectRuntimeControls(acting.getRuntimeConfig()), signal, acting),
          collect('guidance', 'Current native workspace FROST.md',
            'Complete current declared guidance, not independently verified enforcement or attributed user decisions.',
            async () => {
              if (typeof acting.workspaceDir !== 'string' || !path.isAbsolute(acting.workspaceDir)) {
                throw new Error('Current native workspace directory is unavailable');
              }
              const text = await read(path.join(acting.workspaceDir, 'FROST.md'), signal);
              return { text };
            }, signal, acting),
          collect('capabilities', 'Native Keeper capabilities',
            'Installed schema/extensions and configured semantic provider; not a provider health or performance probe.',
            () => requestKeeper({ config, context: acting, method: 'GET', path: '/capabilities',
              signal, fetchImpl, toolCallId: callId }), signal, acting),
          collect('observations', 'Native Keeper observations',
            'Latest 12 returned records in the authorized private/home store; ordering by recorded time. More records may exist.',
            () => requestKeeper({ config, context: acting, method: 'GET', path: '/observations',
              params: { limit: 12 }, signal, fetchImpl, toolCallId: callId }), signal, acting),
          collect('infrastructure', 'Configured Athena infrastructure evidence',
            'Configured source scopes only. Registry membership and running containers are not application health.',
            async () => (await tools.infrastructure_inspect.execute(callId, {})).details, signal, acting),
        ]);
        current(signal, acting);
        const facts = buildKeeperBoardFacts(Object.fromEntries(
          ['configuration', 'guidance', 'capabilities', 'observations', 'infrastructure']
            .map((name, i) => [name, entries[i]])), { now: now() });
        const id = hash([ownerKey, facts.facts_sha256]);
        const snapshot = { id, owner: ownerKey, facts, createdAt: now(), receipts: [],
          status: 'prepared', inputHash: null };
        snapshots.set(id, snapshot);
        return snapshot;
      })();
      collecting.set(ownerKey, pending);
      try {
        return report(await pending);
      } finally {
        collecting.delete(ownerKey);
      }
    },
  }, context);
  const prepared = new WeakMap(), finalized = new WeakMap();
  const publishTool = {
    name: 'keeper_board_publish',
    description: 'Publish the canonical private Keeper source-coverage board from the exact immutable keeper_board_snapshot. Code preserves factual rows, source identities and executive metadata; optional AI interpretation is clearly separate. Reuses confirmed receipts, never retries an uncertain write. No estate changes or new authority.',
    parameters: publishSchema,
    async prepareBeforeToolCallParams(value, { toolCallId, hookContext, signal } = {}) {
      const acting = bindNativeRun(context, toolCallId, hookContext);
      const params = Object.freeze(input(value, true));
      const assertOwner = () => current(signal, acting);
      const assertAllowed = action => { assertOwner(); action?.(); };
      await assertAllowed();
      prepared.set(params, { acting, toolCallId, signal, assertOwner, assertAllowed, inputHash: hash(params) });
      return params;
    },
    finalizeBeforeToolCallParams(value, original) {
      const binding = prepared.get(original);
      prepared.delete(original);
      const params = Object.freeze(input(value, true));
      if (!binding || hash(params) !== binding.inputHash) throw new Error('Keeper board publication input changed');
      binding.assertOwner();
      finalized.set(params, binding);
      return params;
    },
    async execute(callId, params, signal) {
      const binding = finalized.get(params);
      finalized.delete(params);
      if (!binding || binding.toolCallId !== callId || hash(params) !== binding.inputHash) {
        throw new Error('Keeper board publication requires its unchanged native invocation binding');
      }
      const combined = signal && binding.signal ? AbortSignal.any([signal, binding.signal]) : signal || binding.signal;
      const assertOwner = () => { combined?.throwIfAborted(); binding.assertOwner(); };
      const assertAllowed = action => {
        assertOwner();
        return binding.assertAllowed(() => { assertOwner(); action?.(); });
      };
      await assertAllowed();
      const snapshot = snapshots.get(params.snapshot_id);
      if (!snapshot || snapshot.owner !== owner(binding.acting)
          || snapshot.createdAt + 24 * 60 * 60 * 1000 <= now()) {
        throw new Error('Keeper board snapshot is unavailable, expired or belongs to another native session');
      }
      if (hash(snapshot.facts.boards) !== snapshot.facts.facts_sha256) {
        throw new Error('Keeper board facts changed after source collection');
      }
      const remaining = () => snapshot.facts.boards.filter(board =>
        !snapshot.receipts.some(receipt => receipt.slug === `openclaw-keeper-presentation-${board.boardId}`))
        .map(board => board.boardId).join(', ');
      if (snapshot.status === 'uncertain') {
        throw new Error(`A prior write is uncertain; unconfirmed targets: ${remaining() || 'none, receipts retained'}. Verify exact canonical rows; do not retry publication`);
      }
      if (snapshot.status === 'publishing') throw new Error('This snapshot publication is already in progress');
      if (snapshot.inputHash && snapshot.inputHash !== hash(params)) throw new Error('Snapshot interpretation changed after publication started');
      if (snapshot.status === 'persisted') return result({ status: 'persisted', facts_sha256: snapshot.facts.facts_sha256,
        receipts: snapshot.receipts, replayed: false, source_coverage: snapshot.facts.review });
      const payloads = snapshot.facts.boards.map(board => {
        const interpretation = params.interpretation?.trim();
        const payload = structuredClone(board);
        if (interpretation) {
          const fence = '`'.repeat(Math.max(3, ...[...interpretation.matchAll(/`+/g)].map(m => m[0].length + 1)));
          payload.body_md += `\n\n## AI interpretation / proposed next steps (not verified source facts)\n\n${fence}text\n${interpretation}\n${fence}`;
        }
        if (payload.body_md.length > 20000) {
          throw new Error('Shorten or omit the AI interpretation; factual rows were not changed and no publication was attempted');
        }
        return payload;
      });
      const publisher = presentation(binding.acting, combined, assertOwner, assertAllowed).presentation_publish_board;
      snapshot.inputHash = hash(params);
      snapshot.status = 'publishing';
      for (const payload of payloads) {
        try {
          await assertAllowed();
          const receipt = await publisher.execute(callId, payload);
          snapshot.receipts.push(receipt.details);
          await assertAllowed();
        } catch (error) {
          snapshot.status = 'uncertain';
          throw new Error(`Keeper publication interrupted; confirmed ${snapshot.receipts.length}/${payloads.length}; unconfirmed targets: ${remaining() || 'none, receipts retained'}. Write outcome may be uncertain; do not retry. ${error.message}`, { cause: error });
        }
        snapshot.status = 'publishing';
      }
      snapshot.status = 'persisted';
      return result({ status: 'persisted', facts_sha256: snapshot.facts.facts_sha256,
        receipts: snapshot.receipts, source_coverage: snapshot.facts.review });
    },
  };
  return [snapshotTool, publishTool];
}
