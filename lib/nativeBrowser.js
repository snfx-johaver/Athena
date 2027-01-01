'use strict';

const { nativeConversationBinding } = require('./nativeAgentMode');
const crypto = require('node:crypto');

class NativeBrowserError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}
const fail = (status, code, message) => { throw new NativeBrowserError(status, code, message); };
const invalid = message => fail(502, 'native_browser_invalid_response', message);
function object(value, keys) {
  if (!value || typeof value !== 'object' || Array.isArray(value)
      || Object.keys(value).some(key => !keys.includes(key))) {
    fail(400, 'native_browser_invalid_request', 'Unsupported native browser request.');
  }
}
function httpUrl(value) {
  let url;
  if (typeof value === 'string') {
    try { url = new URL(value); } catch { /* Report invalid input below. */ }
  }
  if (!url || !['http:', 'https:'].includes(url.protocol) || url.username || url.password
      || url.href.length > 4096) fail(400, 'native_browser_invalid_url', 'Enter an HTTP(S) address without embedded credentials.');
  return url.href;
}
function requestAction(input) {
  object(input, ['kind', 'x', 'y', 'text', 'key']);
  if (input.kind === 'clickCoords' && Object.keys(input).every(key => ['kind', 'x', 'y'].includes(key))
      && [input.x, input.y].every(value => Number.isFinite(value) && value >= 0 && value <= 20000)) {
    return { kind: 'clickCoords', x: input.x, y: input.y };
  }
  if (input.kind === 'insertText' && Object.keys(input).every(key => ['kind', 'text'].includes(key))
      && typeof input.text === 'string' && input.text.length > 0 && input.text.length <= 8000) {
    return { kind: 'insertText', text: input.text };
  }
  if (input.kind === 'press' && Object.keys(input).every(key => ['kind', 'key'].includes(key))
      && typeof input.key === 'string' && input.key.length > 0 && input.key.length <= 80
      && !/[\u0000-\u001f]/.test(input.key)) return { kind: 'press', key: input.key };
  fail(400, 'native_browser_invalid_action', 'Use a click, text insertion or key control.');
}
function browserWidgets(board, sessionKey) {
  if (board?.sessionKey !== sessionKey || !Array.isArray(board.widgets)) invalid('Native board session did not match.');
  return board.widgets.filter(widget => widget?.contentKind === 'plugin' && widget.pluginKind === 'browser:dashboard')
    .map(widget => {
      if (typeof widget.name !== 'string' || !/^[a-z0-9][a-z0-9._-]{0,63}$/.test(widget.name)
          || typeof widget.instanceId !== 'string' || !widget.instanceId
          || typeof widget.props?.url !== 'string') invalid('Native browser widget identity is unavailable.');
      return { name: widget.name, instanceId: widget.instanceId, title: widget.title || widget.name, url: widget.props.url };
    });
}

function createNativeBrowser({ connect, readConversation, captureFrame, enabled = () => true }) {
  async function execute(owner, conversationId, operation, input, signal) {
    if (!enabled()) fail(409, 'native_browser_not_selected', 'Native OpenClaw mode is not selected.');
    if (!owner) fail(401, 'native_browser_auth_required', 'Sign in to use the native browser.');
    const allowed = operation === 'open' ? ['name', 'instanceId', 'url'] : operation === 'act'
      ? ['name', 'instanceId', 'action'] : operation === 'navigate' ? ['name', 'instanceId', 'url']
        : ['name', 'instanceId'];
    object(input, allowed);
    if (!['state', 'open', 'pause', 'frame', 'navigate', 'act'].includes(operation)) {
      fail(400, 'native_browser_invalid_operation', 'Unsupported native browser operation.');
    }
    for (const key of ['name', 'instanceId']) {
      if (input[key] !== undefined && (typeof input[key] !== 'string' || !input[key] || input[key].length > 200)) {
        fail(400, 'native_browser_invalid_request', 'Invalid native browser identity.');
      }
    }
    const url = input.url !== undefined ? httpUrl(input.url) : undefined;
    if (operation === 'navigate' && !url) fail(400, 'native_browser_invalid_url', 'Enter a browser address.');
    const action = operation === 'act' ? requestAction(input.action) : null;
    const initial = await nativeConversationBinding(conversationId, owner, readConversation);
    if (initial.error) fail(initial.status, 'native_browser_conversation_unavailable', initial.error);
    if (initial.conversation.provider !== 'openclaw') {
      fail(409, 'native_browser_conversation_unavailable', 'Choose an OpenClaw Agent conversation.');
    }
    const { sessionKey } = initial;
    const agentId = initial.agentId || 'frost';
    const assertOwned = async () => {
      signal?.throwIfAborted();
      const current = await nativeConversationBinding(conversationId, owner, readConversation);
      if (current.error || current.sessionKey !== sessionKey || current.sessionId !== initial.sessionId
          || current.conversation.provider !== 'openclaw') {
        fail(409, 'native_browser_conversation_retired', 'The native browser conversation is no longer available.');
      }
    };
    let connection;
    try {
      connection = await connect();
      const methods = ['sessions.describe', 'board.get', 'browser.dashboard.request'];
      if (operation === 'open') methods.push('sessions.create', 'board.widget.put');
      if (methods.some(method => !connection.methods.includes(method))) {
        fail(503, 'native_browser_unavailable', 'The native OpenClaw Browser plugin or its session APIs are unavailable.');
      }
      async function request(method, params) {
        await assertOwned();
        const result = await connection.request(method, params, 25000);
        await assertOwned();
        return result;
      }
      let session = (await request('sessions.describe', { key: sessionKey, agentId }))?.session;
      if (session === null && operation === 'open') {
        if (initial.binding) fail(409, 'native_browser_session_retired', 'The native session was removed. Reopen a conversation.');
        const created = await request('sessions.create', { key: sessionKey, agentId });
        if (created?.ok !== true || created.key !== sessionKey || created.runStarted !== false) {
          invalid('Native session creation was not confirmed.');
        }
        session = (await request('sessions.describe', { key: sessionKey, agentId }))?.session;
        if (session?.sessionId !== created.sessionId) invalid('Native session changed during creation.');
      }
      if (session === null && operation === 'state') return { available: true, dashboards: [], dashboard: null };
      if (session?.key !== sessionKey || typeof session.sessionId !== 'string' || !session.sessionId
          || initial.sessionId && initial.sessionId !== session.sessionId || session.archived) {
        fail(409, 'native_browser_session_unavailable', 'Open the native browser in this conversation first.');
      }
      async function assertSession() {
        const current = (await request('sessions.describe', { key: sessionKey, agentId }))?.session;
        if (current?.key !== sessionKey || current.sessionId !== session.sessionId
            || current.lifecycleRevision !== session.lifecycleRevision) {
          fail(409, 'native_browser_session_retired', 'The native browser session changed. Reopen its current view.');
        }
      }
      let widgets = browserWidgets(await request('board.get', { sessionKey, agentId }), sessionKey);
      let widget = input.name ? widgets.find(row => row.name === input.name)
        : widgets.find(row => row.name === 'snfx-browser') || (widgets.length === 1 ? widgets[0] : null);
      let createdWidget = false;
      if (!widget && operation === 'open' && !input.name && !widgets.length) {
        if (!url) fail(400, 'native_browser_invalid_url', 'Enter an address to open a native browser.');
        await assertSession();
        const name = `snfx-browser-${crypto.randomUUID()}`;
        widgets = browserWidgets(await request('board.widget.put', { sessionKey, agentId,
          name, title: 'Browser', content: {
            kind: 'plugin', pluginKind: 'browser:dashboard', props: { url },
          } }), sessionKey);
        widget = widgets.find(row => row.name === name);
        if (!widget) invalid('Native browser widget creation was not confirmed.');
        createdWidget = true;
      }
      if (!widget) {
        if (operation === 'state') return { available: true, dashboards: widgets, dashboard: null };
        fail(409, 'native_browser_widget_unavailable', 'Choose an existing browser view or open an address.');
      }
      if (input.instanceId !== undefined && input.instanceId !== widget.instanceId) {
        fail(409, 'native_browser_widget_retired', 'The native browser widget was replaced. Refresh its current view.');
      }
      if (!['state', 'open'].includes(operation) && !input.instanceId) {
        fail(400, 'native_browser_instance_required', 'The current native browser instance is required.');
      }
      const identity = { name: widget.name, instanceId: widget.instanceId };
      async function dashboardRequest(method, route, body) {
        await assertSession();
        try {
          return await request('browser.dashboard.request', { sessionKey, agentId, dashboard: identity,
            method, path: route, timeoutMs: 20000, ...(body ? { body } : {}) });
        } catch (error) {
          if (error?.code === 'FORBIDDEN' && error.details?.code === 'SESSION_RESOURCE_TOOL_POLICY') {
            fail(403, 'native_browser_session_policy_denied',
              'The current OpenClaw session policy does not allow browser access. An earlier action may have applied; check its state before retrying.');
          }
          throw error;
        }
      }
      let raw = await dashboardRequest(operation === 'open' ? 'POST' : operation === 'pause' ? 'DELETE' : 'GET',
        '/dashboard', operation === 'open' ? { resume: true } : undefined);
      if (raw?.sessionKey !== sessionKey || raw.name !== widget.name || raw.instanceId !== widget.instanceId
          || typeof raw.paused !== 'boolean' || typeof raw.url !== 'string') {
        invalid('Native browser response did not match its widget.');
      }
      const tab = raw.browserTab;
      if (tab !== undefined && (tab?.target !== 'host' || typeof tab.profile !== 'string' || !tab.profile
          || typeof tab.targetId !== 'string' || !tab.targetId)) {
        invalid('Native browser tab availability was not confirmed.');
      }
      let dashboard = { ...identity, title: raw.title || widget.title, url: raw.url, paused: raw.paused,
        running: !raw.paused && tab !== undefined };
      if (operation === 'open' && !dashboard.running) {
        invalid('OpenClaw did not start the native browser view.');
      }
      if (['frame', 'navigate', 'act'].includes(operation)) {
        if (raw.paused) fail(409, 'native_browser_paused', 'Resume the native browser first.');
        if (!dashboard.running) fail(409, 'native_browser_not_running', 'Open the native browser before using its controls.');
      }
      if (operation === 'navigate' || operation === 'act' || operation === 'open' && url && !createdWidget) {
        await dashboardRequest('POST', operation === 'act' ? '/act' : '/navigate',
          operation === 'act' ? action : { url });
        raw = await dashboardRequest('GET', '/dashboard');
        if (raw?.sessionKey !== sessionKey || raw.name !== widget.name || raw.instanceId !== widget.instanceId
            || typeof raw.paused !== 'boolean' || typeof raw.url !== 'string') {
          invalid('The native browser did not confirm the updated view.');
        }
        const refreshedTab = raw.browserTab;
        if (refreshedTab !== undefined && (refreshedTab?.target !== 'host'
            || typeof refreshedTab.profile !== 'string' || !refreshedTab.profile
            || typeof refreshedTab.targetId !== 'string' || !refreshedTab.targetId)) {
          invalid('Native browser tab availability was not confirmed after the update.');
        }
        dashboard = { ...identity, title: raw.title || widget.title, url: raw.url, paused: raw.paused,
          running: !raw.paused && refreshedTab !== undefined };
        if (operation === 'navigate' && !dashboard.running) {
          invalid('OpenClaw did not confirm the browser navigation.');
        }
      }
      let frame;
      if (['frame', 'navigate', 'act', 'open'].includes(operation) && !raw.paused) {
        const ticket = await dashboardRequest('POST', '/screencast', { maxWidth: 1280, maxHeight: 1280, quality: 75 });
        frame = await captureFrame(ticket, { signal });
        if (!frame || frame.mimeType !== 'image/jpeg' || typeof frame.image !== 'string' || !frame.image
            || ![frame.width, frame.height].every(value => Number.isFinite(value) && value > 0)) {
          invalid('OpenClaw did not return a native browser frame.');
        }
        await assertSession();
      }
      const latest = browserWidgets(await request('board.get', { sessionKey, agentId }), sessionKey)
        .find(row => row.name === widget.name);
      if (latest?.instanceId !== widget.instanceId) {
        fail(409, 'native_browser_widget_retired', 'The native browser widget changed while viewing it.');
      }
      await assertOwned();
      return { available: true, dashboards: widgets, dashboard, ...(frame ? { frame } : {}) };
    } finally {
      await connection?.stop();
    }
  }
  return { execute };
}

function createNativeBrowserRouter({ browser, onError = () => {} }) {
  const router = require('express').Router();
  router.post('/conversations/:conversationId/:operation', async (req, res) => {
    res.set({ 'Cache-Control': 'no-store, private', Vary: 'Cookie' });
    const controller = new AbortController();
    const close = () => { if (!res.writableEnded) controller.abort(new Error('Native browser viewer disconnected')); };
    res.on('close', close);
    try {
      const result = await browser.execute(String(req.session?.username || ''), req.params.conversationId,
        req.params.operation, req.body, controller.signal);
      if (!controller.signal.aborted) res.json(result);
    } catch (error) {
      const known = error instanceof NativeBrowserError;
      onError({ code: known ? error.code : 'native_browser_request_failed' });
      if (!controller.signal.aborted) res.status(known ? error.status : 502).json({
        error: known ? error.code : 'native_browser_request_failed',
        message: known ? error.message : 'OpenClaw Browser request failed. Refresh its state before retrying; an action may already have applied. Check native Browser availability and session access.',
      });
    } finally { res.off('close', close); }
  });
  return router;
}

module.exports = { NativeBrowserError, createNativeBrowser, createNativeBrowserRouter, requestAction, browserWidgets };
