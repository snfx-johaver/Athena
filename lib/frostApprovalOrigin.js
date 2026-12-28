'use strict';

const { readNativeGraph } = require('./nativeAgentProjection');

const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const text = value => typeof value === 'string' && value.length > 0 && value.length <= 1024
  && !/[\u0000-\u001f\u007f]/.test(value);
const fail = code => { throw Object.assign(new Error(code), { code, status: 503 }); };

function createFrostApprovalOriginVerifier({ connect, getPool, ownerPrincipal = () => process.env.KEEPER_REVIEW_OWNER_USER_ID }) {
  async function ownerConversation(conversationId, root) {
    if (!UUID.test(conversationId || '')) return false;
    const configured = ownerPrincipal();
    if (typeof configured !== 'string' || !/^admin:[0-9a-f-]{36}$/i.test(configured)) return false;
    const { rows } = await getPool().query(`SELECT c.id FROM admin_users u
      JOIN frost_chat_conversations c ON c.owner=u.username
      WHERE u.id=$1 AND NOT u.must_change_credentials AND c.id=$2 AND c.provider='openclaw'
        AND c.mode='agent' AND c.archived_at IS NULL AND c.native_agent_id=$3
        AND c.native_session_key=$4 AND c.native_session_id=$5`,
    [configured.slice(6), conversationId, root.agentId, root.sessionKey, root.sessionId]);
    return rows.length === 1;
  }

  async function withGateway(work) {
    const gateway = await connect();
    try {
      return await work((method, params) => gateway.request(method, params, 15000));
    } finally { await gateway.stop(); }
  }

  async function generationCurrent(generation) {
    if (!generation || !text(generation.agentId) || !text(generation.sessionKey)
        || !text(generation.sessionId) || !text(generation.lifecycleRevision)) return false;
    return withGateway(async request => {
      const current = (await request('sessions.describe', {
        key: generation.sessionKey, agentId: generation.agentId,
      }))?.session;
      return current?.key === generation.sessionKey && current.sessionId === generation.sessionId
        && current.lifecycleRevision === generation.lifecycleRevision && current.archived !== true;
    });
  }

  async function activeRunCurrent(generation) {
    if (!generation || !text(generation.runId)) return false;
    return withGateway(async request => {
      const current = (await request('sessions.describe', {
        key: generation.sessionKey, agentId: generation.agentId,
      }))?.session;
      return current?.key === generation.sessionKey && current.sessionId === generation.sessionId
        && current.lifecycleRevision === generation.lifecycleRevision && current.archived !== true
        && Array.isArray(current.activeRunIds) && current.activeRunIds.includes(generation.runId);
    });
  }

  async function verifyOrigin(origin) {
    if (!origin || typeof origin !== 'object') return false;
    const root = origin.root;
    if (!root || !await ownerConversation(origin.conversationId, root) || !await generationCurrent(root)) return false;
    if (origin.kind === 'owner-turn') {
      return Object.keys(origin).length === 4 && text(origin.toolCallId) && await activeRunCurrent(root);
    }
    if (origin.kind === 'calls-widget') {
      return Object.keys(origin).length === 6 && UUID.test(origin.callId || '')
        && /^[a-f0-9]{64}$/.test(origin.callRevision || '') && UUID.test(origin.requestId || '');
    }
    if (origin.kind !== undefined || Object.keys(origin).length !== 4) return false;
    const child = origin.child;
    if (!child || !text(origin.toolCallId) || !await generationCurrent(child)) return false;
    return withGateway(async request => {
      const graph = await readNativeGraph(request, root.sessionKey, root.agentId);
      if (graph.status !== 'available' || !graph.complete || graph.nodes[0]?.sessionId !== root.sessionId
          || graph.nodes[0]?.lifecycleRevision !== root.lifecycleRevision) return false;
      const node = graph.nodes.find(item => item.key === child.sessionKey);
      return node?.agentId === child.agentId && node.sessionId === child.sessionId
        && node.lifecycleRevision === child.lifecycleRevision
        && node.parentSessionKey === root.sessionKey && node.parentSessionId === root.sessionId
        && node.subagentRunId === child.runId && text(node.spawnParentRunId)
        && node.subagentExecutionStatus === 'running';
    });
  }

  async function verifySessionGeneration({ role, generation, origin }) {
    if (!['root', 'child'].includes(role)) return false;
    return generationCurrent(generation)
      && (origin?.kind === 'owner-turn' && role === 'root' ? await activeRunCurrent(generation) : true);
  }

  async function resolveToolOrigin(input) {
    const rootInput = input?.root, childInput = input?.child;
    if (!rootInput || !text(input?.toolCallId)
        || Object.keys(input || {}).some(key => !['root', 'child', 'toolCallId'].includes(key))
        || !text(rootInput.agentId) || !text(rootInput.sessionKey) || !text(rootInput.sessionId)
        || !rootInput.sessionKey.startsWith(`agent:${rootInput.agentId}:`)) {
      fail('approval-origin-unverified');
    }
    if (!childInput) {
      if (!text(rootInput.runId)) fail('approval-origin-unverified');
      const root = await withGateway(async request => {
        const current = (await request('sessions.describe', {
          key: rootInput.sessionKey, agentId: rootInput.agentId,
        }))?.session;
        if (current?.key !== rootInput.sessionKey || current.sessionId !== rootInput.sessionId
            || !text(current.lifecycleRevision) || current.archived === true
            || !Array.isArray(current.activeRunIds) || !current.activeRunIds.includes(rootInput.runId)) {
          fail('approval-origin-unverified');
        }
        return { agentId: rootInput.agentId, sessionKey: rootInput.sessionKey,
          sessionId: current.sessionId, lifecycleRevision: current.lifecycleRevision, runId: rootInput.runId };
      });
      const configured = ownerPrincipal();
      const { rows } = await getPool().query(`SELECT c.id FROM admin_users u
        JOIN frost_chat_conversations c ON c.owner=u.username
        WHERE u.id=$1 AND NOT u.must_change_credentials AND c.provider='openclaw'
          AND c.mode='agent' AND c.archived_at IS NULL AND c.native_agent_id=$2
          AND c.native_session_key=$3 AND c.native_session_id=$4`,
      [typeof configured === 'string' && configured.startsWith('admin:') ? configured.slice(6) : '',
        root.agentId, root.sessionKey, root.sessionId]);
      if (rows.length !== 1) fail('approval-origin-unverified');
      const canonical = { kind: 'owner-turn', conversationId: rows[0].id, root, toolCallId: input.toolCallId };
      if (!await verifyOrigin(canonical)) fail('approval-origin-unverified');
      return canonical;
    }
    if (!text(childInput.agentId) || !text(childInput.sessionKey) || !text(childInput.sessionId)
        || !text(childInput.runId) || childInput.agentId !== 'nexus'
        || !childInput.sessionKey.startsWith('agent:nexus:')) fail('approval-origin-unverified');

    const origin = await withGateway(async request => {
      const graph = await readNativeGraph(request, rootInput.sessionKey, rootInput.agentId);
      if (graph.status !== 'available' || !graph.complete || graph.nodes[0]?.sessionId !== rootInput.sessionId) {
        fail('approval-origin-unverified');
      }
      const node = graph.nodes.find(item => item.key === childInput.sessionKey);
      if (node?.agentId !== 'nexus' || node.sessionId !== childInput.sessionId
          || node.parentSessionKey !== rootInput.sessionKey || node.parentSessionId !== rootInput.sessionId
          || node.subagentRunId !== childInput.runId || !text(node.spawnParentRunId)
          || node.subagentExecutionStatus !== 'running'
          || !text(node.lifecycleRevision) || !text(graph.nodes[0]?.lifecycleRevision)) {
        fail('approval-origin-unverified');
      }
      return {
        root: { agentId: rootInput.agentId, sessionKey: rootInput.sessionKey,
          sessionId: rootInput.sessionId, lifecycleRevision: graph.nodes[0].lifecycleRevision,
          runId: node.spawnParentRunId },
        child: { agentId: node.agentId, sessionKey: node.key, sessionId: node.sessionId,
          lifecycleRevision: node.lifecycleRevision, runId: node.subagentRunId },
      };
    });
    const configured = ownerPrincipal();
    const { rows } = await getPool().query(`SELECT c.id FROM admin_users u
      JOIN frost_chat_conversations c ON c.owner=u.username
      WHERE u.id=$1 AND NOT u.must_change_credentials AND c.provider='openclaw'
        AND c.mode='agent' AND c.archived_at IS NULL AND c.native_agent_id=$2
        AND c.native_session_key=$3 AND c.native_session_id=$4`,
    [typeof configured === 'string' && configured.startsWith('admin:') ? configured.slice(6) : '',
      origin.root.agentId, origin.root.sessionKey, origin.root.sessionId]);
    if (rows.length !== 1) fail('approval-origin-unverified');
    const canonical = { conversationId: rows[0].id, ...origin, toolCallId: input.toolCallId };
    if (!await verifyOrigin(canonical)) fail('approval-origin-unverified');
    return canonical;
  }

  return { resolveToolOrigin, verifyOrigin, verifySessionGeneration };
}

module.exports = { createFrostApprovalOriginVerifier };
