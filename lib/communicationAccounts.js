'use strict';

const crypto = require('node:crypto');
const express = require('express');
const { createOidcVerifier, fetchJson, digest } = require('./providerOidc');
const APPLICATION_REVISION = Symbol('communication-application-revision');

const CONSUMER_TENANT = '9188040d-6c67-4c5b-b112-36a304b66dad';
const SCOPE = 'secrets';
const KEY = 'communicationAccounts';
const CAPABILITIES = {
  google: {
    calendar: ['https://www.googleapis.com/auth/calendar'],
    contacts: ['https://www.googleapis.com/auth/contacts'],
    mail: ['https://www.googleapis.com/auth/gmail.modify', 'https://www.googleapis.com/auth/gmail.send'],
  },
  microsoft: {
    calendar: ['Calendars.ReadWrite'], contacts: ['Contacts.ReadWrite'],
    mail: ['Mail.ReadWrite', 'Mail.Send'], todo: ['Tasks.ReadWrite'],
  },
  apple: { calendar: [], contacts: [], mail: [] },
};
const OAUTH = {
  google: { authorize: 'https://accounts.google.com/o/oauth2/v2/auth', token: 'https://oauth2.googleapis.com/token',
    issuer: 'https://accounts.google.com', jwks: 'https://www.googleapis.com/oauth2/v3/certs',
    baseScopes: ['openid', 'email', 'profile'] },
  microsoft: { authorize: 'https://login.microsoftonline.com/consumers/oauth2/v2.0/authorize',
    device: 'https://login.microsoftonline.com/consumers/oauth2/v2.0/devicecode',
    token: 'https://login.microsoftonline.com/consumers/oauth2/v2.0/token',
    issuer: `https://login.microsoftonline.com/${CONSUMER_TENANT}/v2.0`,
    jwks: 'https://login.microsoftonline.com/consumers/discovery/v2.0/keys',
    baseScopes: ['openid', 'email', 'profile', 'offline_access', 'User.Read'] },
};
const fail = (status, code) => { throw Object.assign(new Error(code), { status, code }); };
const object = value => value && typeof value === 'object' && !Array.isArray(value);
const uuid = value => typeof value === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value);
const safeText = (value, max = 254) => typeof value === 'string' && value.trim().length > 0
  && value.length <= max && !/[\x00-\x1f\x7f]/.test(value);
const supported = provider => Object.hasOwn(CAPABILITIES, provider);
const project = account => ({ id: account.id, provider: account.provider, label: account.label,
  capabilities: [...account.capabilities] });

function capabilitiesFor(provider, values) {
  if (!supported(provider) || !Array.isArray(values) || !values.length
      || values.some(value => typeof value !== 'string' || !Object.hasOwn(CAPABILITIES[provider], value))
      || new Set(values).size !== values.length) fail(400, 'invalid-provider-capabilities');
  return [...values].sort();
}

function validateAppleCredentials(input) {
  if (!object(input) || Object.keys(input).some(key => !['username', 'password', 'addressBookUrl'].includes(key))
      || !safeText(input.username) || !/^[^\s@:]+@[^\s@:]+\.[^\s@:]+$/.test(input.username)
      || typeof input.password !== 'string' || !/^[a-z]{4}(?:-[a-z]{4}){3}$/.test(input.password)) {
    fail(400, 'invalid-apple-credentials');
  }
  const result = { username: input.username.trim().toLowerCase(), password: input.password };
  if (input.addressBookUrl) {
    let url;
    try { url = new URL(input.addressBookUrl); } catch { fail(400, 'invalid-apple-addressbook'); }
    if (url.protocol !== 'https:' || !/(^|\.)icloud\.com$/.test(url.hostname) || url.port
        || url.username || url.password || url.search || url.hash || url.href.length > 2048) fail(400, 'invalid-apple-addressbook');
    result.addressBookUrl = url.href;
  }
  return result;
}

function createCommunicationAccounts({ repository, crypto: cipher, fetchImpl = global.fetch,
  canonicalOrigin, now = Date.now, getSettings, getReusableApplications = async () => [], onDisconnect = async () => {} }) {
  if (!repository?.get || !repository?.set || !cipher?.encrypt || !cipher?.decrypt || !cipher?.isEncrypted) {
    throw new TypeError('Communication accounts require instance_settings repository and shared encryption');
  }
  let origin;
  try { origin = new URL(canonicalOrigin); } catch { origin = null; }
  const oauthOriginConfigured = Boolean(origin && origin.origin === canonicalOrigin && !origin.username && !origin.password
    && (origin.protocol === 'https:' || origin.protocol === 'http:' && origin.hostname === 'localhost'));
  const oauthOriginError = oauthOriginConfigured ? ''
    : 'Browser OAuth requires AUTH_ORIGIN or CANONICAL_ORIGIN set to an exact HTTPS origin (HTTP localhost is allowed for development). Device consent and iCloud app-specific passwords do not require a redirect origin.';
  let writes = Promise.resolve();
  const refreshes = new Map();
  const verify = createOidcVerifier({ fetchImpl, now });
  async function load() {
    const stored = await repository.get(SCOPE, KEY);
    if (stored === null) return { version: 1, providers: {}, accounts: [] };
    if (!object(stored) || stored.version !== 1 || typeof stored.ciphertext !== 'string'
        || !cipher.isEncrypted(stored.ciphertext)
        || !/^enc:[a-f0-9]{24}:[a-f0-9]{32}:[a-f0-9]+$/i.test(stored.ciphertext)) fail(503, 'provider-store-invalid');
    let data;
    try { data = JSON.parse(cipher.decrypt(stored.ciphertext)); } catch { fail(503, 'provider-store-unreadable'); }
    if (!object(data) || data.version !== 1 || !object(data.providers) || !Array.isArray(data.accounts)
        || data.accounts.length > 40 || data.accounts.some(account => !uuid(account.id) || !supported(account.provider)
          || !safeText(account.label, 150) || typeof account.enabled !== 'boolean'
          || !Array.isArray(account.capabilities) || account.capabilities.some(cap => !Object.hasOwn(CAPABILITIES[account.provider], cap))
          || typeof account.revision !== 'string' || typeof account.authorityRevision !== 'string')
        || new Set(data.accounts.map(account => account.id)).size !== data.accounts.length) fail(503, 'provider-store-invalid');
    return data;
  }
  function mutate(fn, actor) {
    const operation = writes.then(async () => {
      const state = await load();
      const result = await fn(state);
      const ciphertext = cipher.encrypt(JSON.stringify(state));
      if (!cipher.isEncrypted(ciphertext) || !/^enc:[a-f0-9]{24}:[a-f0-9]{32}:[a-f0-9]+$/i.test(ciphertext)) {
        fail(503, 'provider-encryption-unavailable');
      }
      await repository.set(SCOPE, KEY, { version: 1, ciphertext }, actor);
      return result;
    });
    writes = operation.catch(() => {});
    return operation;
  }
  const redirectUri = provider => {
    if (!oauthOriginConfigured) fail(503, 'provider-oauth-origin-not-configured');
    return origin.origin + '/api/admin/communication/accounts/oauth/' + provider + '/callback';
  };
  async function reusableApplications(provider) {
    const records = [];
    if (provider === 'microsoft' && typeof getSettings === 'function') {
      const clientId = getSettings()?.integrations?.msClientId;
      if (uuid(clientId)) records.push({ sourceId: 'athena-microsoft-signin',
        label: 'Existing Athena Microsoft sign-in application', clientId, flow: 'device-code',
        prerequisites: ['Use the same registration; enable personal Microsoft accounts and public-client/device-code flow if not already enabled.'],
        source: 'Athena encrypted instance settings: integrations.msClientId' });
    }
    let external;
    try { external = await getReusableApplications(provider); }
    catch { records.discoveryUnavailable = true; return records; }
    if (!Array.isArray(external) || external.length > 20) fail(503, 'invalid-reusable-application-source');
    for (const record of external) {
      if (!object(record) || typeof record.sourceId !== 'string' || !/^[a-z][a-z0-9._-]{0,79}$/.test(record.sourceId)
          || record.sourceId === 'athena-microsoft-signin' || !safeText(record.label, 150)
          || !safeText(record.source, 300) || !safeText(record.clientId)
          || provider === 'microsoft' && !uuid(record.clientId)
          || !['authorization-code', 'device-code'].includes(record.flow)
          || record.flow === 'device-code' && provider !== 'microsoft'
          || record.clientSecret !== undefined && !safeText(record.clientSecret, 8192)
          || record.prerequisites !== undefined && (!Array.isArray(record.prerequisites)
            || record.prerequisites.length > 10 || record.prerequisites.some(value => !safeText(value, 500)))) {
        fail(503, 'invalid-reusable-application-source');
      }
      records.push(record);
    }
    if (new Set(records.map(record => record.sourceId)).size !== records.length) fail(503, 'duplicate-reusable-application-source');
    return records;
  }
  async function providerSettings(state, provider) {
    if (!Object.hasOwn(OAUTH, provider)) fail(400, 'invalid-oauth-provider');
    const configured = state.providers[provider];
    if (!configured) fail(503, 'provider-oauth-not-configured');
    let settings = { ...configured, flow: configured.flow || 'authorization-code' };
    if (configured.sourceId && settings.flow === 'authorization-code') {
      const source = (await reusableApplications(provider)).find(record => record.sourceId === configured.sourceId);
      if (!source) fail(503, 'existing-oauth-application-source-unavailable');
      settings = { ...settings, clientId: source.clientId,
        clientSecret: source.flow === 'authorization-code' ? source.clientSecret : undefined, flow: source.flow,
        revision: digest(JSON.stringify([configured.revision, source.clientId,
          source.flow === 'authorization-code' ? source.clientSecret || '' : '', source.flow])) };
    }
    if (!settings.clientId || settings.flow === 'authorization-code' && !settings.clientSecret) {
      fail(503, 'existing-oauth-application-prerequisites-missing');
    }
    return settings;
  }
  async function identity(provider, token, settings, nonce) {
    return verify(token, { audience: settings.clientId, issuer: OAUTH[provider].issuer,
      jwksUri: OAUTH[provider].jwks, ...(nonce === undefined ? {} : { nonce }),
      validate(claims) {
        if (provider === 'microsoft' && claims.tid !== CONSUMER_TENANT) fail(403, 'personal-microsoft-account-required');
        if (provider === 'google' && claims.hd !== undefined) fail(403, 'personal-google-account-required');
      } });
  }
  function tokenValues(provider, token, requested) {
    if (!safeText(token.access_token, 20000) || typeof token.expires_in !== 'number'
        || !Number.isFinite(token.expires_in) || token.expires_in <= 0 || token.expires_in > 86400
        || String(token.token_type).toLowerCase() !== 'bearer') fail(502, 'invalid-provider-token');
    // Both configured OAuth providers return scope; absence cannot prove service consent.
    if (typeof token.scope !== 'string' || token.scope.length > 10000) fail(403, 'provider-consent-unverified');
    const granted = new Set(token.scope.split(/\s+/).filter(Boolean).map(scope => scope.replace(/^https:\/\/graph\.microsoft\.com\//, '')));
    const capabilities = requested.filter(capability => CAPABILITIES[provider][capability]
      .every(scope => granted.has(scope)));
    if (!capabilities.length) fail(403, 'provider-service-consent-required');
    return { accessToken: token.access_token, expiresAt: now() + token.expires_in * 1000,
      scope: token.scope, capabilities,
      ...(safeText(token.refresh_token, 20000) ? { refreshToken: token.refresh_token } : {}) };
  }
  async function fresh(id, capability) {
    let state = await load();
    let account = state.accounts.find(item => item.id === id);
    if (!account?.enabled || !account.capabilities.includes(capability)) fail(403, 'provider-account-capability-unavailable');
    if (account.provider === 'apple') {
      validateAppleCredentials(account.apple);
      return account;
    }
    const settings = await providerSettings(state, account.provider);
    if (settings.clientId !== account.clientId) fail(401, 'provider-reconnect-required');
    if (account.expiresAt > now() + 60000) return { ...account, [APPLICATION_REVISION]: settings.revision };
    if (!refreshes.has(id)) {
      const snapshot = account;
      const pending = (async () => {
        if (!snapshot.refreshToken) fail(401, 'provider-reconnect-required');
        const token = await fetchJson(fetchImpl, OAUTH[snapshot.provider].token, { method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: snapshot.refreshToken,
            client_id: settings.clientId, ...(settings.clientSecret ? { client_secret: settings.clientSecret } : {}),
            ...(snapshot.provider === 'microsoft' ? { scope: [...OAUTH.microsoft.baseScopes,
              ...snapshot.capabilities.flatMap(cap => CAPABILITIES.microsoft[cap])].join(' ') } : {}) }) });
        const values = tokenValues(snapshot.provider, token, snapshot.capabilities);
        if (token.id_token) {
          const claims = await identity(snapshot.provider, token.id_token, settings);
          if (claims.sub !== snapshot.subject) fail(401, 'provider-identity-changed');
        }
        await mutate(async current => {
          const latest = current.accounts.find(item => item.id === id);
          if (!latest?.enabled || latest.revision !== snapshot.revision
              || (await providerSettings(current, snapshot.provider)).revision !== settings.revision) fail(409, 'provider-account-changed');
          Object.assign(latest, values, { revision: crypto.randomUUID() });
        });
      })();
      refreshes.set(id, pending);
    }
    const pending = refreshes.get(id);
    try { await pending; } finally { if (refreshes.get(id) === pending) refreshes.delete(id); }
    state = await load();
    account = state.accounts.find(item => item.id === id);
    if (!account?.enabled || !account.capabilities.includes(capability)) fail(403, 'provider-account-capability-unavailable');
    return { ...account, [APPLICATION_REVISION]: settings.revision };
  }
  async function saveTokenAccount(provider, token, claims, settings, pending, actor) {
    const values = tokenValues(provider, token, pending.capabilities);
    if (!values.refreshToken) fail(401, 'provider-offline-consent-required');
    const label = String(claims.email || claims.preferred_username || claims.name || provider)
      .replace(/[\x00-\x1f\x7f]/g, '').trim().slice(0, 150) || provider;
    await mutate(async state => {
      if ((await providerSettings(state, provider)).revision !== settings.revision) fail(409, 'provider-settings-changed');
      const existing = state.accounts.find(account => pending.accountId
        ? account.id === pending.accountId : account.provider === provider && account.subject === claims.sub);
      if (pending.accountId && (!existing || existing.subject !== claims.sub
          || existing.revision !== pending.accountRevision)) fail(403, 'provider-reconnect-identity-mismatch');
      if (!existing && state.accounts.length >= 40) fail(400, 'provider-account-limit');
      const account = { id: existing?.id || crypto.randomUUID(), provider, label, enabled: true,
        subject: claims.sub, accountType: 'personal', clientId: settings.clientId, ...values,
        revision: crypto.randomUUID(), authorityRevision: crypto.randomUUID(),
        ...(provider === 'microsoft' ? { tenantId: CONSUMER_TENANT } : {}) };
      state.accounts = [...state.accounts.filter(item => item.id !== account.id), account];
    }, actor);
  }
  return {
    async list() { return (await load()).accounts.filter(account => account.enabled).map(project); },
    async status() {
      const state = await load();
      const providers = {};
      for (const provider of Object.keys(OAUTH)) {
        let sources = [], discovery = 'available';
        try {
          sources = await reusableApplications(provider);
          if (sources.discoveryUnavailable) discovery = sources.length ? 'partial' : 'unavailable';
        } catch { discovery = 'unavailable'; }
        let settings;
        try { settings = await providerSettings(state, provider); } catch { settings = state.providers[provider] || {}; }
        providers[provider] = {
          clientId: settings.clientId || '', clientSecretConfigured: Boolean(settings.clientSecret),
          flow: settings.flow || (provider === 'microsoft' && !state.providers[provider] ? 'device-code' : 'authorization-code'),
          sourceId: settings.sourceId || '',
          redirectUri: oauthOriginConfigured ? redirectUri(provider) : '', oauthOriginConfigured, oauthOriginError,
          capabilities: Object.keys(CAPABILITIES[provider]),
          reuseDiscovery: discovery,
          reusableApplications: sources.map(source => ({
            sourceId: source.sourceId, label: source.label, source: source.source, clientId: source.clientId,
            flow: source.flow, clientSecretConfigured: Boolean(source.clientSecret),
            status: source.flow === 'device-code' ? 'application-id-found-settings-unverified'
              : source.clientSecret ? 'application-configuration-found-not-tested' : 'client-secret-not-accessible',
            usable: source.flow === 'device-code' || Boolean(source.clientSecret),
            prerequisites: source.prerequisites || [],
          })),
          reuseNote: sources.length ? 'Reuse the existing registration; reconnect only to grant selected service consent. Existing native tokens remain untouched.'
            : 'No supported reusable application configuration was found. Use an existing web OAuth client ID/secret if available; a new registration is not required by Athena.',
        };
      }
      return { owner: 'athena', migration: 'explicit-reconnect-only',
        providers,
        accounts: state.accounts.map(account => ({ ...project(account), enabled: account.enabled,
          credentialConfigured: account.provider === 'apple' ? Boolean(account.apple?.password) : Boolean(account.refreshToken),
          ...(account.provider === 'apple' ? { username: account.apple.username,
            addressBookUrl: account.apple.addressBookUrl || '' } : {}) })),
      };
    },
    async withAccount(id, capability, callback) {
      if (!uuid(id) || typeof callback !== 'function') fail(400, 'invalid-provider-account');
      if (!['calendar', 'contacts', 'mail', 'todo'].includes(capability)) fail(400, 'invalid-provider-capability');
      const account = await fresh(id, capability);
      const value = { ...project(account),
        ...(account.provider === 'apple' ? { apple: { ...account.apple } }
          : { accessToken: account.accessToken, accountType: 'personal',
            ...(account.provider === 'microsoft' ? { tenantId: CONSUMER_TENANT } : {}) }) };
      const result = await callback(value);
      const current = await load();
      const latest = current.accounts.find(item => item.id === id);
      if (!latest?.enabled || !latest.capabilities.includes(capability)
          || latest.authorityRevision !== account.authorityRevision) fail(409, 'provider-account-changed');
      if (account.provider !== 'apple'
          && (await providerSettings(current, account.provider)).revision !== account[APPLICATION_REVISION]) {
        fail(409, 'provider-account-changed');
      }
      return result;
    },
    async configure(provider, input, actor) {
      if (!Object.hasOwn(OAUTH, provider) || !object(input)
          || Object.keys(input).some(key => !['clientId', 'clientSecret', 'sourceId', 'flow'].includes(key))
          || input.clientSecret !== undefined && typeof input.clientSecret !== 'string'
          || typeof input.clientSecret === 'string' && input.clientSecret.length > 8192) fail(400, 'invalid-provider-settings');
      let reference;
      if (input.sourceId !== undefined) {
        if (typeof input.sourceId !== 'string' || Object.keys(input).length !== 1) fail(400, 'invalid-reuse-application-request');
        reference = (await reusableApplications(provider)).find(source => source.sourceId === input.sourceId);
        if (!reference || reference.flow === 'authorization-code' && !reference.clientSecret) {
          fail(400, 'existing-oauth-application-prerequisites-missing');
        }
      } else {
        if (!safeText(input.clientId)) fail(400, 'invalid-provider-settings');
        if (provider === 'microsoft' && !uuid(input.clientId)) fail(400, 'invalid-microsoft-client-id');
        if (input.flow !== undefined && (!['authorization-code', 'device-code'].includes(input.flow)
            || input.flow === 'device-code' && provider !== 'microsoft')) fail(400, 'invalid-provider-oauth-flow');
      }
      await mutate(state => {
        const prior = state.providers[provider];
        const flow = reference?.flow || input.flow || 'authorization-code';
        const clientId = reference?.clientId || input.clientId.trim();
        const clientSecret = reference ? undefined : input.clientSecret?.trim() || (prior?.sourceId ? undefined : prior?.clientSecret);
        if (flow === 'authorization-code' && (!clientSecret && !reference
            || !reference && prior && prior.clientId !== clientId && !input.clientSecret?.trim())) {
          fail(400, 'new-target-requires-new-credential');
        }
        state.providers[provider] = { clientId, flow, revision: crypto.randomUUID(),
          ...(reference ? { sourceId: reference.sourceId } : flow === 'authorization-code' ? { clientSecret } : {}) };
        // Public and confidential clients may have different refresh-token authentication requirements.
        if (prior && (prior.clientId !== clientId || (prior.flow || 'authorization-code') !== flow)) {
          for (const account of state.accounts.filter(item => item.provider === provider)) {
            account.enabled = false;
            account.revision = crypto.randomUUID();
            account.authorityRevision = crypto.randomUUID();
          }
        }
      }, actor);
      return this.status();
    },
    async saveApple(input, actor) {
      if (!object(input) || Object.keys(input).some(key => !['id', 'label', 'enabled', 'capabilities', 'apple'].includes(key))
          || input.id !== undefined && !uuid(input.id) || !safeText(input.label, 150)
          || input.enabled !== undefined && typeof input.enabled !== 'boolean' || !object(input.apple)) fail(400, 'invalid-apple-account');
      const capabilities = capabilitiesFor('apple', input.capabilities);
      const id = input.id || crypto.randomUUID();
      await mutate(state => {
        const prior = state.accounts.find(account => account.id === id);
        if (prior && prior.provider !== 'apple') fail(400, 'invalid-apple-account');
        const apple = { ...prior?.apple, ...input.apple };
        if (!input.apple.password) apple.password = prior?.apple?.password || '';
        if (prior && apple.username !== prior.apple.username && !input.apple.password) fail(400, 'new-target-requires-new-credential');
        const account = { id, provider: 'apple', label: input.label.trim(), enabled: input.enabled !== false,
          capabilities, apple: validateAppleCredentials(apple), revision: crypto.randomUUID(), authorityRevision: crypto.randomUUID() };
        if (!prior && state.accounts.length >= 40) fail(400, 'provider-account-limit');
        state.accounts = [...state.accounts.filter(item => item.id !== id), account];
      }, actor);
      return this.status();
    },
    async setEnabled(id, enabled, actor) {
      if (!uuid(id) || typeof enabled !== 'boolean') fail(400, 'invalid-provider-account');
      await mutate(async state => {
        const account = state.accounts.find(item => item.id === id);
        if (!account) fail(404, 'provider-account-not-found');
        if (enabled && account.provider !== 'apple'
            && (await providerSettings(state, account.provider)).clientId !== account.clientId) fail(401, 'provider-reconnect-required');
        account.enabled = enabled;
        account.revision = crypto.randomUUID();
        account.authorityRevision = crypto.randomUUID();
      }, actor);
      return this.status();
    },
    async remove(id, actor) {
      if (!uuid(id)) fail(400, 'invalid-provider-account');
      await onDisconnect(id);
      await mutate(state => {
        if (!state.accounts.some(account => account.id === id)) fail(404, 'provider-account-not-found');
        state.accounts = state.accounts.filter(account => account.id !== id);
      }, actor);
      return this.status();
    },
    async beginOAuth(provider, input) {
      const state = await load();
      const settings = await providerSettings(state, provider);
      if (!object(input) || Object.keys(input).some(key => !['capabilities', 'accountId'].includes(key))
          || input.accountId !== undefined && !uuid(input.accountId)) fail(400, 'invalid-provider-oauth-request');
      const capabilities = capabilitiesFor(provider, input.capabilities);
      const reconnect = input.accountId ? state.accounts.find(account => account.id === input.accountId && account.provider === provider) : null;
      if (input.accountId && !reconnect) {
        fail(404, 'provider-account-not-found');
      }
      if (settings.flow !== 'device-code') redirectUri(provider);
      const verifier = crypto.randomBytes(32).toString('base64url');
      const pending = { provider, state: crypto.randomBytes(32).toString('base64url'),
        nonce: crypto.randomBytes(32).toString('base64url'), verifier, createdAt: now(), capabilities,
        settingsRevision: settings.revision,
        ...(reconnect ? { accountId: reconnect.id, accountRevision: reconnect.revision } : {}) };
      const scopes = [...new Set([...OAUTH[provider].baseScopes, ...capabilities.flatMap(cap => CAPABILITIES[provider][cap])])];
      if (settings.flow === 'device-code') {
        const device = await fetchJson(fetchImpl, OAUTH.microsoft.device, { method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({ client_id: settings.clientId, scope: scopes.join(' ') }) });
        if (!safeText(device.device_code, 4096) || !safeText(device.user_code, 100)
            || !Number.isSafeInteger(device.expires_in) || device.expires_in < 60 || device.expires_in > 1800
            || !Number.isSafeInteger(device.interval) || device.interval < 1 || device.interval > 60) fail(502, 'invalid-microsoft-device-authorization');
        let verification;
        try { verification = new URL(device.verification_uri); } catch { fail(502, 'invalid-microsoft-device-authorization'); }
        if (verification.protocol !== 'https:' || !['microsoft.com', 'www.microsoft.com', 'login.microsoftonline.com'].includes(verification.hostname)
            || verification.username || verification.password || verification.port) fail(502, 'invalid-microsoft-device-authorization');
        return { pending: { ...pending, deviceCode: device.device_code, expiresAt: now() + device.expires_in * 1000,
          interval: device.interval, nextPollAt: now() + device.interval * 1000 },
        device: { userCode: device.user_code, verificationUri: verification.href, expiresAt: now() + device.expires_in * 1000, interval: device.interval } };
      }
      const url = new URL(OAUTH[provider].authorize);
      url.search = new URLSearchParams({ client_id: settings.clientId, redirect_uri: redirectUri(provider),
        response_type: 'code', response_mode: 'query', scope: scopes.join(' '),
        state: pending.state, nonce: pending.nonce, code_challenge: digest(verifier), code_challenge_method: 'S256',
        ...(provider === 'google' ? { access_type: 'offline', prompt: 'consent', include_granted_scopes: 'true' }
          : { prompt: 'select_account' }) }).toString();
      return { url: url.href, pending };
    },
    async completeOAuth(provider, pending, query, actor) {
      if (!Object.hasOwn(OAUTH, provider) || !pending || pending.provider !== provider || pending.state !== query.state
          || now() - pending.createdAt > 300000 || now() < pending.createdAt || query.error !== undefined
          || pending.deviceCode || !safeText(query.code, 4096)) fail(401, 'provider-oauth-expired');
      const initial = await load();
      const settings = await providerSettings(initial, provider);
      if (settings.revision !== pending.settingsRevision) fail(409, 'provider-settings-changed');
      const token = await fetchJson(fetchImpl, OAUTH[provider].token, { method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ grant_type: 'authorization_code', client_id: settings.clientId,
          client_secret: settings.clientSecret, redirect_uri: redirectUri(provider),
          code: query.code, code_verifier: pending.verifier }) });
      const claims = await identity(provider, token.id_token, settings, pending.nonce);
      await saveTokenAccount(provider, token, claims, settings, pending, actor);
      return this.status();
    },
    async pollOAuth(provider, pending, actor) {
      if (provider !== 'microsoft' || pending?.provider !== provider || !safeText(pending.deviceCode, 4096)
          || !Number.isSafeInteger(pending.expiresAt) || pending.expiresAt <= now()
          || !Number.isSafeInteger(pending.createdAt) || pending.createdAt > now()
          || !Number.isSafeInteger(pending.nextPollAt) || !Number.isSafeInteger(pending.interval)
          || pending.interval < 1 || pending.interval > 60) fail(401, 'provider-device-authorization-expired');
      if (now() < pending.nextPollAt) return { status: 'pending', retryAfter: Math.ceil((pending.nextPollAt - now()) / 1000) };
      const settings = await providerSettings(await load(), provider);
      if (settings.flow !== 'device-code' || settings.revision !== pending.settingsRevision) fail(409, 'provider-settings-changed');
      pending.nextPollAt = now() + pending.interval * 1000;
      const token = await fetchJson(fetchImpl, OAUTH.microsoft.token, { method: 'POST', allowedStatuses: [400],
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
          client_id: settings.clientId, device_code: pending.deviceCode }) });
      if (['authorization_pending', 'slow_down'].includes(token.error)) {
        if (token.error === 'slow_down') { pending.interval = Math.min(60, pending.interval + 5); pending.nextPollAt = now() + pending.interval * 1000; }
        return { status: 'pending', retryAfter: pending.interval };
      }
      if (token.error) fail(401, 'existing-microsoft-application-device-consent-rejected');
      const claims = await identity(provider, token.id_token, settings);
      await saveTokenAccount(provider, token, claims, settings, pending, actor);
      return { status: 'complete' };
    },
  };
}

function createAccountsRouter({ accounts, requireAdmin, verifyCsrf, limiter, onError = () => {} }) {
  if (!accounts || typeof requireAdmin !== 'function' || typeof verifyCsrf !== 'function'
      || typeof limiter !== 'function') throw new TypeError('Accounts router requires administrator, limiter and CSRF guards');
  const router = express.Router();
  router.use(requireAdmin, (_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
  const handler = fn => async (req, res) => {
    try { res.json(await fn(req)); }
    catch (error) {
      onError(error);
      res.status(error.status || 503).json({ error: error.code || 'provider-account-unavailable' });
    }
  };
  const actor = req => req.session?.username || 'administrator';
  router.get('/', handler(() => accounts.status()));
  router.put('/providers/:provider', limiter, verifyCsrf, handler(req => accounts.configure(req.params.provider, req.body, actor(req))));
  router.put('/apple', limiter, verifyCsrf, handler(req => accounts.saveApple(req.body, actor(req))));
  router.patch('/:id', limiter, verifyCsrf, handler(req => accounts.setEnabled(req.params.id, req.body?.enabled, actor(req))));
  router.delete('/:id', limiter, verifyCsrf, handler(req => accounts.remove(req.params.id, actor(req))));
  router.post('/oauth/:provider/start', limiter, verifyCsrf, handler(async req => {
    const { url, device, pending } = await accounts.beginOAuth(req.params.provider, req.body);
    req.session.communicationOAuth = { ...pending, userId: req.session.userId };
    await new Promise((resolve, reject) => req.session.save(error => error ? reject(error) : resolve()));
    return device ? { device } : { url };
  }));
  router.post('/oauth/:provider/poll', limiter, verifyCsrf, handler(async req => {
    const pending = req.session.communicationOAuth;
    if (!pending || pending.userId !== req.session.userId) fail(401, 'provider-oauth-session-changed');
    let result;
    try { result = await accounts.pollOAuth(req.params.provider, pending, actor(req)); }
    catch (error) {
      if ([401, 403, 409].includes(error.status)) {
        delete req.session.communicationOAuth;
        await new Promise((resolve, reject) => req.session.save(saveError => saveError ? reject(saveError) : resolve()));
      }
      throw error;
    }
    if (result.status === 'complete') delete req.session.communicationOAuth;
    await new Promise((resolve, reject) => req.session.save(error => error ? reject(error) : resolve()));
    return result;
  }));
  router.get('/oauth/:provider/callback', limiter, async (req, res) => {
    try {
      const pending = req.session.communicationOAuth;
      delete req.session.communicationOAuth;
      await new Promise((resolve, reject) => req.session.save(error => error ? reject(error) : resolve()));
      if (!pending || pending.userId !== req.session.userId) fail(401, 'provider-oauth-session-changed');
      await accounts.completeOAuth(req.params.provider, pending, req.query, actor(req));
      res.redirect('/admin/#communication/accounts');
    } catch (error) {
      onError(error);
      res.status(error.status || 503).send('Provider connection failed. Return to Admin and reconnect.');
    }
  });
  return router;
}

module.exports = { createCommunicationAccounts, createAccountsRouter, validateAppleCredentials, capabilitiesFor, CONSUMER_TENANT };
