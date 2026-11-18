'use strict';
const path = require('node:path');
const { createHash } = require('node:crypto');
const { fail } = require('./provider.cjs');

const object = value => value && typeof value === 'object' && !Array.isArray(value);
function validateSettingsInput(action, input) {
  if (!object(input) || !['get', 'update'].includes(action)
      || Object.keys(input).some(key => !(action === 'get' ? [] : ['expectedRevision', 'values', 'clearKeys']).includes(key))
      || action === 'update' && (!/^[a-f0-9]{64}$/.test(input.expectedRevision || '') || !object(input.values)
        || Object.keys(input.values).some(key => !['serverKey', 'browserKey', 'vectorMapId'].includes(key))
        || input.clearKeys !== undefined && typeof input.clearKeys !== 'boolean')) {
    fail('invalid-navigator-settings', 'Invalid Navigator setup request.');
  }
  for (const [name, value] of Object.entries(input.values || {})) {
    if (typeof value !== 'string' || (name === 'vectorMapId' ? value && !/^[A-Za-z0-9_-]{1,80}$/.test(value)
      : value && !/^[A-Za-z0-9_-]{20,250}$/.test(value))) {
      fail('invalid-navigator-settings', 'Use Google API keys and a valid vector map ID, not a URL or credential file content.');
    }
  }
}
function createNavigatorSettings({ rootDir, config = {}, readFile, writeFile }) {
  const filePath = path.join(rootDir, 'google-maps.json');
  const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
  let queue = Promise.resolve();
  function read() {
    let state;
    try { state = JSON.parse(readFile(filePath, { maxBytes: 4096, requireRegularFile: true })); }
    catch (error) {
      if (!['ENOENT', 'not-found'].includes(error.code)) throw error;
    }
    if (state) {
      if (state.version !== 1 || !object(state.values) || Object.keys(state.values).sort().join(',') !== 'browserKey,serverKey,vectorMapId') {
        fail('invalid-navigator-settings-store', 'Private Navigator setup is invalid.', 502);
      }
      validateSettingsInput('update', { expectedRevision: digest(state), values: state.values });
      return state.values;
    }
    const serverKey = config.serverKeyFile
      ? readFile(config.serverKeyFile, { maxBytes: 4096, requireRegularFile: true }).trim() : '';
    const values = { serverKey, browserKey: config.browserKey || '', vectorMapId: config.vectorMapId || '' };
    validateSettingsInput('update', { expectedRevision: digest(values), values });
    return values;
  }
  function status(values = read()) {
    return { source: 'navigator-settings', revision: digest(values),
      configured: !!values.serverKey && !!values.browserKey, serverKeyConfigured: !!values.serverKey,
      browserKeyConfigured: !!values.browserKey, vectorMapId: values.vectorMapId,
      storage: 'private-native-runtime' };
  }
  async function settings(action, input, assertCurrent) {
    validateSettingsInput(action, input);
    const work = queue.then(async () => {
      assertCurrent();
      const values = read();
      if (action === 'get') return status(values);
      if (digest(values) !== input.expectedRevision) fail('navigator-settings-conflict', 'Navigator setup changed. Reload before saving.', 409);
      const next = { ...values, ...input.values };
      for (const key of ['serverKey', 'browserKey']) {
        next[key] = input.clearKeys ? '' : input.values[key] || values[key];
      }
      assertCurrent();
      await writeFile({ rootDir, filePath, content: JSON.stringify({ version: 1, values: next }) + '\n', durable: true });
      assertCurrent();
      if (digest(read()) !== digest(next)) fail('navigator-settings-save-unconfirmed', 'Navigator setup readback did not match. Reload before retrying.', 502);
      return status(next);
    });
    queue = work.catch(() => {});
    return work;
  }
  return { read, status, settings };
}
module.exports = { createNavigatorSettings, validateSettingsInput };
