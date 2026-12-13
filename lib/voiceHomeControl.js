'use strict';

const { classify } = require('../public/js/frost/voiceHomeControl');
const { nativeConversationBinding } = require('./nativeAgentMode');
const { fail, companionUrl } = require('./homeAutomationConfig');

function createVoiceHomeControl({ readConversation, resolveConnection, qualified, enabled,
  fetchImpl = globalThis.fetch, now = Date.now }) {
  const sessions = new Map();
  const ttl = 30 * 60 * 1000;

  async function execute(owner, input) {
    if (!input || Object.keys(input).some(key => !['conversationId', 'turnId', 'text'].includes(key))
        || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(input.turnId || '')) {
      fail(400, 'invalid-home-voice-request');
    }
    if (!enabled() || !qualified()) fail(503, 'home-voice-control-not-qualified');
    const binding = await nativeConversationBinding(input.conversationId, owner, readConversation);
    if (binding.error) fail(binding.status, 'home-voice-conversation-unavailable');
    if (binding.agentId !== 'hearth' || binding.conversation.provider !== 'openclaw') {
      fail(403, 'home-voice-hearth-required');
    }
    const parsed = classify(input.text);
    if (!parsed) fail(400, 'home-voice-control-not-recognized');
    const key = JSON.stringify([owner, input.conversationId]);
    for (const [id, session] of sessions) if (now() - session.updatedAt > ttl && !session.pending) sessions.delete(id);
    let session = sessions.get(key);
    if (!session) {
      if (sessions.size >= 1000) fail(503, 'home-voice-capacity-exceeded');
      session = { updatedAt: now(), target: null, turns: new Map(), pending: false };
      sessions.set(key, session);
    }
    session.updatedAt = now();
    const existing = session.turns.get(input.turnId);
    if (existing) {
      if (existing.text !== input.text) fail(409, 'home-voice-turn-conflict');
      return existing.promise;
    }
    if (session.pending) fail(409, 'home-voice-control-in-progress');
    if (session.turns.size >= 100) fail(429, 'home-voice-session-limit');
    if (parsed.kind === 'followup' && (!session.target || !['on', 'off', 'aan', 'uit'].includes(parsed.action))) {
      fail(409, 'home-voice-target-unavailable');
    }
    const request = { text: parsed.text,
      ...(parsed.kind === 'followup' ? { conversation_id: session.target } : {}) };
    session.pending = true;
    const promise = (async () => {
      const connection = await resolveConnection();
      let endpoint;
      try {
        const base = companionUrl(connection.homeUrl);
        const mcp = new URL(connection.servers?.[0]?.url);
        if (connection.servers.length !== 1 || mcp.origin !== base || mcp.pathname !== '/api/mcp/assist'
            || mcp.search || mcp.hash || mcp.username || mcp.password || !connection.mcpToken) throw new Error('unbound');
        endpoint = new URL('/api/conversation/process', base);
      } catch { fail(503, 'home-voice-connection-unavailable'); }
      if (!enabled() || !qualified()) fail(503, 'home-voice-control-not-qualified');
      let response, body;
      try {
        response = await fetchImpl(endpoint, {
          method: 'POST', redirect: 'error',
          headers: { authorization: `Bearer ${connection.mcpToken}`, 'content-type': 'application/json' },
          body: JSON.stringify(request), signal: AbortSignal.timeout(10000),
        });
        if (!response.ok) fail(502, 'home-voice-assist-failed');
        const content = await response.text();
        if (Buffer.byteLength(content) > 65536) fail(502, 'home-voice-assist-invalid');
        body = JSON.parse(content);
      } catch (error) {
        session.target = null;
        if (error.status) throw error;
        fail(502, 'home-voice-outcome-unknown');
      }
      const result = body?.response;
      const speech = result?.speech?.plain?.speech;
      const success = result?.data?.success;
      if (result?.response_type !== 'action_done' || typeof speech !== 'string' || !speech.trim()
          || speech.length > 2000 || !Array.isArray(success) || !success.length
          || !Array.isArray(result.data.failed) || result.data.failed.length
          || success.some(item => item?.type !== 'entity' || !/^(?:light|switch)\.[a-z0-9_]+$/.test(item.id || ''))) {
        session.target = null;
        fail(502, 'home-voice-assist-unverified');
      }
      session.target = success.length === 1 && typeof body.conversation_id === 'string'
        && /^[a-zA-Z0-9_-]{1,128}$/.test(body.conversation_id) ? body.conversation_id : null;
      return { status: 'completed', result_summary: speech.trim() };
    })().finally(() => { session.pending = false; });
    session.turns.set(input.turnId, { text: input.text, promise });
    return promise;
  }
  return { execute };
}

module.exports = { createVoiceHomeControl };
