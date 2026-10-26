import path from 'node:path';
import os from 'node:os';
import { randomUUID } from 'node:crypto';

const object = value => value && typeof value === 'object' && !Array.isArray(value);
const fail = code => { const error = new Error(code); error.code = code; throw error; };
const KEYS = {
  unifi: ['origin', 'site', 'certificateSha256', 'username', 'password'],
  portainer: ['origin', 'certificateSha256', 'apiKey'],
};

export function validateSettings(provider, value) {
  if (!object(value) || Object.keys(value).some(key => !KEYS[provider]?.includes(key))) fail('invalid-settings');
  const next = { ...value };
  let url;
  try { url = new URL(next.origin); } catch { fail('invalid-origin'); }
  if (url.protocol !== 'https:' || url.username || url.password || url.pathname !== '/'
      || url.search || url.hash || next.origin.length > 300) fail('invalid-origin');
  next.origin = url.origin;
  if (next.certificateSha256 && !/^[a-fA-F0-9]{64}$/.test(next.certificateSha256)) fail('invalid-certificate-pin');
  for (const key of provider === 'unifi' ? ['username', 'password'] : ['apiKey']) {
    if (typeof next[key] !== 'string' || next[key].length > 2048 || /[\x00-\x1f\x7f]/.test(next[key])) {
      fail('invalid-credential');
    }
  }
  if (provider === 'unifi' && !/^[a-zA-Z0-9_-]{1,80}$/.test(next.site)) fail('invalid-site');
  return next;
}

// Only the native process reads/writes this store. The deployment source is
// never edited or copied to the application, and reset is an explicit choice.
export function createSettingsStore({ provider, fallback, readFile, writeFile,
  rootDir = path.join(process.env.OPENCLAW_STATE_DIR || path.join(os.homedir(), '.openclaw'),
    'credentials', 'snfx-inventory') }) {
  if (!Object.hasOwn(KEYS, provider)) fail('invalid-provider');
  const filePath = path.join(rootDir, provider + '.json');
  let queue = Promise.resolve();
  function persisted() {
    let raw;
    try { raw = readFile(filePath, 'Native inventory settings', { maxBytes: 16384 }); }
    catch (error) { if (error.code === 'not-found' || error.code === 'ENOENT') return null; throw error; }
    const value = JSON.parse(raw);
    if (!object(value) || value.version !== 1 || typeof value.revision !== 'string'
        || !['override', 'deployment'].includes(value.mode)) fail('stored-settings-invalid');
    if (value.mode === 'override') validateSettings(provider, value.values);
    return value;
  }
  function effective() {
    const stored = persisted();
    return stored?.mode === 'override' ? validateSettings(provider, stored.values) : fallback();
  }
  function status() {
    const stored = persisted();
    let values;
    let configured = false;
    let reason = 'credentials-missing';
    try {
      values = validateSettings(provider, effective());
      configured = !!(values?.origin && (provider === 'unifi'
        ? values.username && values.password : values.apiKey));
      reason = configured ? 'configured-not-tested' : 'credentials-missing';
    } catch { reason = 'deployment-credentials-unavailable'; }
    return { provider, revision: stored?.revision || 'deployment', mode: stored?.mode || 'deployment',
      configured, reason, origin: values?.origin || '', certificateSha256: values?.certificateSha256 || '',
      ...(provider === 'unifi' ? { site: values?.site || 'default', username: values?.username || '' } : {}),
      secretConfigured: configured, owner: 'openclaw-native' };
  }
  async function update(input, assertCurrent) {
    const operation = queue.then(async () => {
      assertCurrent();
      if (!object(input) || Object.keys(input).some(key =>
        !['expectedRevision', 'values', 'clearCredentials', 'resetToDeployment'].includes(key))
          || typeof input.expectedRevision !== 'string'
          || input.clearCredentials !== undefined && typeof input.clearCredentials !== 'boolean'
          || input.resetToDeployment !== undefined && typeof input.resetToDeployment !== 'boolean') fail('invalid-settings-update');
      const previous = persisted();
      if (input.expectedRevision !== (previous?.revision || 'deployment')) fail('settings-conflict');
      let next;
      if (input.resetToDeployment === true) {
        if (input.values !== undefined || input.clearCredentials) fail('invalid-settings-update');
        next = { version: 1, revision: randomUUID(), mode: 'deployment' };
      } else {
        if (!object(input.values)) fail('invalid-settings-update');
        const secret = provider === 'unifi' ? 'password' : 'apiKey';
        let prior;
        try { prior = effective(); } catch { prior = {}; }
        const values = { ...prior, ...input.values };
        if (input.values[secret] === undefined || input.values[secret] === '') values[secret] = prior[secret] || '';
        if (input.clearCredentials === true) {
          if (input.values[secret]) fail('invalid-settings-update');
          values[secret] = '';
        } else if ((prior.origin && values.origin !== prior.origin
            || provider === 'unifi' && prior.username && values.username !== prior.username)
            && !input.values[secret]) fail('new-target-requires-new-credential');
        next = { version: 1, revision: randomUUID(), mode: 'override',
          values: validateSettings(provider, values) };
      }
      assertCurrent();
      await writeFile({ rootDir, filePath, content: JSON.stringify(next) + '\n', durable: true });
      assertCurrent();
      if (persisted()?.revision !== next.revision) fail('settings-readback-failed');
      return status();
    });
    queue = operation.catch(() => {});
    return operation;
  }
  return { effective, status, update, revision: () => persisted()?.revision || 'deployment' };
}

export function registerSettingsMethods(api, provider, store, testRead) {
  const prefix = 'snfx.inventory.' + provider + '.';
  for (const action of ['get', 'update', 'test']) {
    api.registerGatewayMethod(prefix + action, async options => {
      const { params, client, signal, hasCurrentClientAuthority, respond } = options;
      const assertCurrent = () => {
        signal?.throwIfAborted();
        if (client?.connect?.role !== 'operator' || !client.connect.scopes?.includes('operator.admin')
            || typeof hasCurrentClientAuthority !== 'function' || hasCurrentClientAuthority() !== true) {
          fail('native-admin-authority-required');
        }
      };
      try {
        assertCurrent();
        if (action !== 'update' && (!object(params) || Object.keys(params).length)) fail('invalid-settings-request');
        const result = action === 'update' ? await store.update(params, assertCurrent)
          : action === 'get' ? store.status() : await testRead(assertCurrent, signal);
        assertCurrent();
        respond(true, result);
      } catch (error) {
        const codes = ['invalid-settings', 'invalid-origin', 'invalid-site', 'invalid-certificate-pin',
          'invalid-credential', 'invalid-settings-request', 'invalid-settings-update', 'settings-conflict',
          'new-target-requires-new-credential', 'native-admin-authority-required'];
        const code = codes.includes(error.code) ? error.code : 'native-inventory-unavailable';
        api.logger.warn('Native inventory ' + provider + ' ' + action + ' failed: ' + code);
        respond(false, undefined, { code: 'INVALID_REQUEST', message: code });
      }
    }, { scope: 'operator.admin' });
  }
}
