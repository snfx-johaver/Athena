'use strict';

const { randomUUID } = require('node:crypto');
const { readAgentConfig, createDeviceStore } = require('./openclawAgent');

const PROVIDER = 'github-copilot';
const DOCUMENTATION = 'https://docs.openclaw.ai/providers/github-copilot';
const STATUS = new Set(['ok', 'static', 'missing', 'expired', 'expiring']);

class CopilotAuthError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function invalid(message = 'OpenClaw returned an invalid account-management response.') {
  throw new CopilotAuthError(502, 'invalid_gateway_response', message);
}

function text(value, maximum = 500) {
  if (value === undefined) return '';
  if (typeof value !== 'string' || value.length > maximum
    || /(?:gh[pousr]_|github_pat_|Bearer\s|access_token|refresh_token|tokenRef)/i.test(value)) invalid();
  return value.replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '');
}

function verificationUrl(value) {
  if (value === undefined) return undefined;
  let url;
  try { url = new URL(value); } catch { invalid('OpenClaw returned an invalid GitHub verification URL.'); }
  if (url.protocol !== 'https:' || url.hostname !== 'github.com' || url.port
    || url.username || url.password || url.search || url.hash
    || !['/login/device', '/login/device/'].includes(url.pathname)) {
    invalid('OpenClaw returned an unsupported verification URL. Use the native OpenClaw UI.');
  }
  return url.href;
}

function controlUiUrl(value) {
  if (!value) return '';
  let url;
  try { url = new URL(value); } catch { return ''; }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password
    || url.search || url.hash) return '';
  return url.href;
}

function projectStatus(raw, methods = []) {
  if (!raw || !Array.isArray(raw.providers) || !Number.isFinite(raw.ts) || raw.ts <= 0) invalid();
  if (raw.unavailable) {
    throw new CopilotAuthError(503, 'auth_status_unavailable', 'OpenClaw authentication status is not prepared. Refresh after setup completes.');
  }
  const provider = raw.providers.find(row => row.provider === PROVIDER);
  if (provider && (!STATUS.has(provider.status) || !Array.isArray(provider.profiles))) invalid();
  if (raw.providerCapabilities !== undefined && !Array.isArray(raw.providerCapabilities)) invalid();
  const capabilities = raw.providerCapabilities?.find(row => row.provider === PROVIDER);
  if (capabilities?.loginOptions !== undefined && !Array.isArray(capabilities.loginOptions)) invalid();
  const choices = (capabilities?.loginOptions || [])
    .filter(choice => choice.kind === 'device-code' && choice.brandId === PROVIDER)
    .map(choice => {
      const id = text(choice.id, 200);
      const label = text(choice.label, 150);
      if (!id || !label) invalid();
      return { id, label };
    });
  const profiles = (provider?.profiles || []).map(profile => {
    if (!STATUS.has(profile.status) || !['oauth', 'token', 'api_key'].includes(profile.type)) invalid();
    if (!profile.profileId) invalid();
    return {
      id: text(profile.profileId, 200),
      displayName: text(profile.displayName, 150) || text(profile.profileId, 200),
      status: profile.status,
      logoutSupported: profile.logoutSupported === true,
    };
  });
  const inlineLogin = ['models.authLogin', 'wizard.next', 'wizard.cancel'].every(method => methods.includes(method));
  return {
    provider: PROVIDER,
    status: provider?.status || 'missing',
    checkedAt: raw.ts,
    profiles,
    loginOptions: inlineLogin ? choices : [],
    loginSupported: inlineLogin && choices.length > 0,
    logoutSupported: methods.includes('models.authLogout') && profiles.some(profile => profile.logoutSupported),
    guidance: inlineLogin && choices.length
      ? 'Sign in or change the GitHub account using the native OpenClaw device flow.'
      : 'Inline device login is not advertised by this Gateway. Open the OpenClaw Models settings or run openclaw models auth login-github-copilot in its terminal.',
    documentationUrl: DOCUMENTATION,
  };
}

function projectWizard(raw) {
  if (!raw || typeof raw.done !== 'boolean') invalid();
  const status = raw.status || (raw.done ? 'done' : 'running');
  if (!['running', 'done', 'cancelled', 'error'].includes(status)) invalid();
  if (raw.done === (status === 'running')) invalid();
  const result = { done: raw.done, status };
  if (raw.error) {
    result.status = 'error';
    result.error = 'OpenClaw could not finish sign-in. Check its native Models settings; credentials may have been saved without activation.';
  }
  if (!raw.step || raw.done) return result;
  const step = raw.step;
  if (!['note', 'select', 'text', 'confirm', 'multiselect', 'progress', 'action'].includes(step.type)
    || step.sensitive === true || step.type === 'text' || step.type === 'multiselect') {
    throw new CopilotAuthError(422, 'native_ui_required', 'This sign-in step requires the native OpenClaw Models settings. No secret input is accepted here.');
  }
  result.step = {
    id: text(step.id, 200),
    type: step.type,
    title: text(step.title, 200),
    message: text(step.message, 4000),
    requiresAnswer: ['note', 'select', 'confirm'].includes(step.type)
      || (step.type === 'action' && step.executor === 'client'),
    ...(step.externalUrl ? { verificationUrl: verificationUrl(step.externalUrl) } : {}),
  };
  if (!result.step.id) invalid();
  if (step.deviceCode) {
    if (typeof step.deviceCode.code !== 'string' || !/^[A-Z0-9-]{4,30}$/.test(step.deviceCode.code)) invalid();
    result.step.deviceCode = step.deviceCode.code;
    if (Number.isInteger(step.deviceCode.expiresInMinutes)) result.step.expiresInMinutes = step.deviceCode.expiresInMinutes;
  }
  if (step.options) {
    if (!Array.isArray(step.options) || step.options.length > 30) invalid();
    result.step.options = step.options.map(option => {
      if (!['string', 'boolean', 'number'].includes(typeof option.value)
        || (typeof option.value === 'string' && text(option.value, 200) !== option.value)
        || (typeof option.value === 'number' && !Number.isFinite(option.value))) invalid();
      return { value: option.value, label: text(option.label, 200) };
    });
  }
  return result;
}

async function loadGatewayPackages() {
  const [client, protocol] = await Promise.all([
    import('@openclaw/gateway-client'), import('@openclaw/gateway-protocol/version'),
  ]);
  return { GatewayClient: client.GatewayClient, PROTOCOL_VERSION: protocol.PROTOCOL_VERSION };
}

async function connectGateway({ env, dataDir, clientVersion = '1', admin = true,
  scopes, requireExistingScopes = false, clientDisplayName = 'Athena Copilot account admin' }, {
  loadPackages = loadGatewayPackages, createStore = createDeviceStore,
} = {}) {
  const config = readAgentConfig(env);
  if (!config.configured || !config.password) {
    throw new CopilotAuthError(503, 'gateway_not_configured', 'Configure and pair the OpenClaw Gateway before managing Copilot accounts.');
  }
  const { GatewayClient, PROTOCOL_VERSION } = await loadPackages();
  const store = createStore(dataDir, { allowCreate: false });
  const identity = await store.loadOrCreateDeviceIdentity();
  const requestedScopes = scopes || (admin ? ['operator.read', 'operator.admin'] : ['operator.read']);
  if (requireExistingScopes) {
    const grant = await store.loadDeviceAuthToken({ deviceId: identity.deviceId, role: 'operator' });
    if (!grant?.token || !Array.isArray(grant.scopes)
        || requestedScopes.some(scope => !grant.scopes.includes(scope))) {
      throw new CopilotAuthError(403, 'gateway_scope_required', 'The existing paired OpenClaw device must already grant the requested scopes.');
    }
  }
  let client;
  let timer;
  try {
    const hello = await new Promise((resolve, reject) => {
      timer = setTimeout(() => reject(new CopilotAuthError(504, 'gateway_timeout', 'OpenClaw account connection timed out.')), 10000);
      client = new GatewayClient({
        url: config.url, password: config.password,
        role: 'operator', scopes: requestedScopes,
        minProtocol: PROTOCOL_VERSION, maxProtocol: PROTOCOL_VERSION,
        clientDisplayName, clientVersion,
        platform: 'linux', deviceFamily: 'server', mode: 'backend',
        deviceIdentity: identity, hostDeps: store,
        env: { ...env, OPENCLAW_ALLOW_INSECURE_PRIVATE_WS: env.OPENCLAW_ALLOW_INSECURE_PRIVATE_WS || '1' },
        requestTimeoutMs: 10000,
        onHelloOk: resolve, onConnectError: reject,
      });
      client.start();
    });
    if (!Array.isArray(hello?.auth?.scopes)
      || !hello.auth.scopes.some(scope => ['operator.read', 'operator.admin'].includes(scope))) {
      throw new CopilotAuthError(403, 'gateway_read_scope_required', 'The paired Athena Gateway device requires operator.read for account status.');
    }
    if (!Array.isArray(hello.features?.methods)) invalid();
    if (scopes && scopes.some(scope => !hello.auth.scopes.includes(scope))) {
      throw new CopilotAuthError(403, 'gateway_scope_required', 'The paired OpenClaw device did not grant the requested native UI scopes.');
    }
    return {
      methods: hello.features.methods,
      scopes: hello.auth.scopes,
      request: (method, params, timeoutMs = 10000) => client.request(method, params, { timeoutMs }),
      stop: () => client.stop(),
    };
  } catch (error) {
    client?.stop();
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

function createCopilotAuthManager({
  connect, agentId, timeoutMs = 10 * 60 * 1000,
  onError = () => {}, uiUrl = '',
}) {
  const agent = typeof agentId === 'string' && agentId.trim() ? { agentId: agentId.trim() } : {};
  let active = null;
  let mutation = false;
  let stopped = false;
  const sessions = new Map();
  async function close(flow) {
    clearTimeout(flow.timer);
    if (active === flow) active = null;
    try { await flow.connection.stop(); } catch { onError({ code: 'gateway_disconnect_failed' }); }
  }
  async function exclusive(fn) {
    if (stopped) throw new CopilotAuthError(503, 'auth_manager_stopped', 'Account management is shutting down.');
    if (mutation || active) throw new CopilotAuthError(409, 'auth_flow_busy', 'Finish or cancel the active Copilot sign-in before changing accounts.');
    mutation = true;
    try { return await fn(); } finally { mutation = false; }
  }
  function find(id, owner) {
    const flow = sessions.get(id);
    if (!flow || flow.owner !== owner) throw new CopilotAuthError(404, 'auth_flow_not_found', 'Sign-in request not found for this Admin session.');
    return flow;
  }
  function view(flow) { return { requestId: flow.id, ...flow.result }; }
  async function cancel(flow, status = 'cancelled') {
    if (flow.result.done) return view(flow);
    flow.result = { done: true, status };
    try {
      const raw = await flow.connection.request('wizard.cancel', { sessionId: flow.id, closeInput: true });
      if (raw?.status === 'done') {
        flow.result = { done: true, status: 'done' };
      } else if (raw?.status === 'error') {
        flow.result = { done: true, status: 'error', error: 'OpenClaw closed the login with an error; check Models settings for any saved changes.' };
      } else if (raw?.status !== 'cancelled') {
        flow.result = { done: true, status: 'error', error: 'OpenClaw did not confirm cancellation. Check its Models settings.' };
      }
    } catch {
      onError({ code: 'gateway_auth_cancel_failed' });
      flow.result = { done: true, status: 'error', error: 'Could not confirm cancellation. Check OpenClaw Models settings.' };
    }
    await close(flow);
    return view(flow);
  }
  async function statusOn(connection) {
    if (!connection.methods.includes('models.authStatus')) {
      throw new CopilotAuthError(503, 'auth_api_unavailable', 'This Gateway does not advertise model account status. Use its native Models settings.');
    }
    const status = projectStatus(await connection.request('models.authStatus', { ...agent, refresh: true }), connection.methods);
    const admin = connection.scopes?.includes('operator.admin');
    return {
      ...status,
      loginSupported: Boolean(admin && status.loginSupported),
      logoutSupported: Boolean(admin && status.logoutSupported),
      guidance: admin ? status.guidance : 'Account status is read-only. Grant the paired Athena device operator.admin to connect or disconnect accounts.',
      controlUiUrl: controlUiUrl(uiUrl),
    };
  }
  function requireAdmin(connection) {
    if (!connection.scopes?.includes('operator.admin')) {
      throw new CopilotAuthError(403, 'gateway_admin_scope_required', 'The paired Athena Gateway device requires operator.admin for account changes.');
    }
  }
  return {
    async status() {
      const connection = await connect({ admin: true });
      try { return await statusOn(connection); } finally { await connection.stop(); }
    },
    async login(owner, choiceId) {
      return exclusive(async () => {
        if (!owner) throw new CopilotAuthError(401, 'admin_session_required', 'An authenticated Admin session is required.');
        const connection = await connect({ admin: true });
        let flow;
        try {
          requireAdmin(connection);
          const status = await statusOn(connection);
          if (stopped) throw new CopilotAuthError(503, 'auth_manager_stopped', 'Account management is shutting down.');
          if (!status.loginOptions.some(choice => choice.id === choiceId)) {
            throw new CopilotAuthError(422, 'login_choice_unavailable', 'Choose a currently advertised Copilot device-login option.');
          }
          // Retain only a small bounded history of terminal outcomes, never credential payloads.
          if (sessions.size >= 20) sessions.delete(sessions.keys().next().value);
          flow = { id: randomUUID(), owner, connection, result: { done: false, status: 'running' }, busy: false };
          sessions.set(flow.id, flow);
          active = flow;
          flow.timer = setTimeout(() => { void cancel(flow, 'expired'); }, timeoutMs);
          flow.timer.unref?.();
          const result = await connection.request('models.authLogin', { ...agent, sessionId: flow.id, authChoice: choiceId });
          if (flow.result.done) return view(flow);
          if (result?.sessionId !== flow.id) invalid();
          flow.result = projectWizard(result);
          if (flow.result.done) await close(flow);
          return view(flow);
        } catch (error) {
          if (flow) await cancel(flow, 'error');
          else await connection.stop();
          throw error;
        }
      });
    },
    async advance(owner, id, answer) {
      const flow = find(id, owner);
      if (flow.result.done) return view(flow);
      if (flow.busy) {
        if (answer !== undefined) throw new CopilotAuthError(409, 'auth_step_busy', 'A sign-in step is already pending.');
        return { ...view(flow), pending: true };
      }
      if (answer !== undefined) {
        const step = flow.result.step;
        const valid = step && answer && answer.stepId === step.id
          && (step.type === 'confirm' ? typeof answer.value === 'boolean'
            : step.type === 'select' ? step.options?.some(option => option.value === answer.value)
              : step.requiresAnswer && ['note', 'action'].includes(step.type) && answer.value === undefined);
        if (!valid || Object.keys(answer).some(key => !['stepId', 'value'].includes(key))) {
          throw new CopilotAuthError(400, 'invalid_wizard_answer', 'Answer the current visible sign-in step only.');
        }
      }
      flow.busy = true;
      const next = (async () => {
        try {
          const raw = await flow.connection.request('wizard.next', {
            sessionId: flow.id, ...(answer !== undefined ? { answer } : {}),
          }, timeoutMs);
          if (flow.result.done) return view(flow);
          flow.result = projectWizard(raw);
          if (flow.result.done) await close(flow);
          return view(flow);
        } catch (error) {
          await cancel(flow, 'error');
          throw error;
        } finally { flow.busy = false; }
      })();
      // Device authorization can take minutes. Keep the single outstanding RPC
      // alive, but return a bounded HTTP poll rather than replaying wizard.next.
      let timer;
      try {
        return await Promise.race([next, new Promise(resolve => {
          timer = setTimeout(() => resolve({ ...view(flow), pending: true }), 20000);
        })]);
      } finally { clearTimeout(timer); }
    },
    async cancel(owner, id) { return cancel(find(id, owner)); },
    async logout(profileIds) {
      return exclusive(async () => {
        if (!Array.isArray(profileIds) || !profileIds.length || profileIds.length > 20
          || profileIds.some(id => typeof id !== 'string')) {
          throw new CopilotAuthError(400, 'invalid_profile_selection', 'Choose saved Copilot profiles to disconnect.');
        }
        const connection = await connect();
        try {
          requireAdmin(connection);
          const status = await statusOn(connection);
          if (stopped) throw new CopilotAuthError(503, 'auth_manager_stopped', 'Account management is shutting down.');
          if (!status.logoutSupported || profileIds.some(id => !status.profiles.some(profile => profile.id === id && profile.logoutSupported))) {
            throw new CopilotAuthError(422, 'logout_unavailable', 'The selected profiles cannot be removed by this Gateway.');
          }
          const raw = await connection.request('models.authLogout', { ...agent, provider: PROVIDER, profileIds });
          if (raw?.provider !== PROVIDER || !Array.isArray(raw.removedProfiles)
            || raw.removedProfiles.some(id => !profileIds.includes(id))
            || profileIds.some(id => !raw.removedProfiles.includes(id))) invalid('OpenClaw did not confirm removal of every selected profile.');
          return { removedProfiles: raw.removedProfiles, warning: raw.warning
            ? 'OpenClaw saved the account change but could not confirm runtime refresh. Check its native Models settings.'
            : '' };
        } finally { await connection.stop(); }
      });
    },
    async cancelOwner(owner) { if (active?.owner === owner) return cancel(active); },
    async stop() { stopped = true; if (active) await cancel(active); sessions.clear(); },
  };
}

function createCopilotAuthRouter({ manager, requireAuth, verifyCsrfUnsafe, onError = () => {} }) {
  if (typeof requireAuth !== 'function' || typeof verifyCsrfUnsafe !== 'function') {
    throw new Error('Copilot account router requires Admin auth and CSRF middleware.');
  }
  const router = require('express').Router();
  router.use(requireAuth, verifyCsrfUnsafe);
  const handle = fn => async (req, res) => {
    res.set('Cache-Control', 'no-store');
    try {
      const owner = req.sessionID;
      if (!owner) throw new CopilotAuthError(401, 'admin_session_required', 'An authenticated Admin session is required.');
      res.json(await fn(req, owner));
    } catch (error) {
      const code = error instanceof CopilotAuthError ? error.code : 'gateway_auth_unavailable';
      onError({ code });
      res.status(error instanceof CopilotAuthError ? error.status : 502).json({
        error: code,
        message: error instanceof CopilotAuthError ? error.message : 'OpenClaw account management failed. Check Gateway pairing, permissions, and native Models settings.',
      });
    }
  };
  const body = (req, keys) => {
    if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)
      || Object.keys(req.body).some(key => !keys.includes(key))) {
      throw new CopilotAuthError(400, 'invalid_auth_request', 'Unsupported account-management request.');
    }
    return req.body;
  };
  router.get('/status', handle(() => manager.status()));
  router.post('/login', handle((req, owner) => manager.login(owner, body(req, ['choiceId']).choiceId)));
  // Polling wizard.next changes wizard state, so it deliberately uses POST + CSRF.
  router.post('/login/:id/next', handle((req, owner) => manager.advance(owner, req.params.id, body(req, ['answer']).answer)));
  router.post('/login/:id/cancel', handle((req, owner) => {
    body(req, []);
    return manager.cancel(owner, req.params.id);
  }));
  router.post('/logout', handle(req => manager.logout(body(req, ['profileIds']).profileIds)));
  return router;
}

module.exports = {
  CopilotAuthError, connectGateway, controlUiUrl, createCopilotAuthManager,
  createCopilotAuthRouter, projectStatus, projectWizard, verificationUrl,
};
