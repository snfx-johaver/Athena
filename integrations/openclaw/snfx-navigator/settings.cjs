'use strict';
const path = require('node:path');
const { createHash } = require('node:crypto');
const { fail, coordinates, queryText, createGoogleProvider } = require('./provider.cjs');

const object = value => value && typeof value === 'object' && !Array.isArray(value);
function validateSavedPlaces(places) {
  if (!Array.isArray(places) || places.length > 20) {
    fail('invalid-saved-places', 'Use at most 20 named locations.');
  }
  const names = new Set();
  for (const place of places) {
    if (!object(place) || !['address,name', 'address,coordinates,name,placeId'].includes(Object.keys(place).sort().join(','))
        || typeof place.name !== 'string' || !/^[A-Za-z][A-Za-z0-9 _-]{0,39}$/.test(place.name)
        || place.name !== place.name.trim() || /^(current location|current_location)$/i.test(place.name)
        || typeof place.address !== 'string' || !place.address.trim() || place.address.length > 250
        || /[\u0000-\u001f\u007f]/.test(place.address) || names.has(place.name.toUpperCase())) {
      fail('invalid-saved-places', 'Use unique location names and complete addresses. Current location is reserved for browser consent.');
    }
    if (Object.hasOwn(place, 'coordinates')) {
      coordinates(place.coordinates);
      if (typeof place.placeId !== 'string' || !place.placeId || place.placeId.length > 200
          || /[\u0000-\u001f\u007f]/.test(place.placeId)) {
        fail('invalid-saved-places', 'Choose a lookup result with a valid place ID and coordinates.');
      }
    }
    names.add(place.name.toUpperCase());
  }
  return places;
}
function validateSettingsInput(action, input) {
  if (action === 'lookup') {
    if (!object(input) || Object.keys(input).sort().join(',') !== 'expectedRevision,query'
        || !/^[a-f0-9]{64}$/.test(input.expectedRevision || '')) {
      fail('invalid-navigator-settings', 'Load current Navigator setup before searching for a location.');
    }
    queryText(input.query);
    return;
  }
  if (!object(input) || !['get', 'update'].includes(action)
      || Object.keys(input).some(key => !(action === 'get' ? [] : ['expectedRevision', 'values', 'clearKeys']).includes(key))
      || action === 'update' && (!/^[a-f0-9]{64}$/.test(input.expectedRevision || '') || !object(input.values)
        || Object.keys(input.values).some(key => !['serverKey', 'browserKey', 'vectorMapId', 'savedPlaces'].includes(key))
        || input.clearKeys !== undefined && typeof input.clearKeys !== 'boolean')) {
    fail('invalid-navigator-settings', 'Invalid Navigator setup request.');
  }
  for (const [name, value] of Object.entries(input.values || {})) {
    if (name === 'savedPlaces') { validateSavedPlaces(value); continue; }
    if (typeof value !== 'string' || (name === 'vectorMapId' ? value && !/^[A-Za-z0-9_-]{1,80}$/.test(value)
      : value && !/^[A-Za-z0-9_-]{20,250}$/.test(value))) {
      fail('invalid-navigator-settings', 'Use Google API keys and a valid vector map ID, not a URL or credential file content.');
    }
  }
}
function createNavigatorSettings({ rootDir, config = {}, readFile, writeFile, createProvider = createGoogleProvider }) {
  const filePath = path.join(rootDir, 'google-maps.json');
  const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
  let queue = Promise.resolve();
  function read() {
    let state;
    try { state = JSON.parse(readFile(filePath, { maxBytes: 32768, requireRegularFile: true })); }
    catch (error) {
      if (!['ENOENT', 'not-found'].includes(error.code)) throw error;
    }
    if (state) {
      if (state.version !== 1 || !object(state.values)
          || !['browserKey,serverKey,vectorMapId', 'browserKey,savedPlaces,serverKey,vectorMapId'].includes(Object.keys(state.values).sort().join(','))) {
        fail('invalid-navigator-settings-store', 'Private Navigator setup is invalid.', 502);
      }
      validateSettingsInput('update', { expectedRevision: digest(state), values: state.values });
      return { ...state.values, savedPlaces: state.values.savedPlaces || [] };
    }
    const serverKey = config.serverKeyFile
      ? readFile(config.serverKeyFile, { maxBytes: 4096, requireRegularFile: true }).trim() : '';
    const values = { serverKey, browserKey: config.browserKey || '', vectorMapId: config.vectorMapId || '', savedPlaces: [] };
    validateSettingsInput('update', { expectedRevision: digest(values), values });
    return values;
  }
  function status(values = read()) {
    return { source: 'navigator-settings', revision: digest(values),
      configured: !!values.serverKey && !!values.browserKey, serverKeyConfigured: !!values.serverKey,
      browserKeyConfigured: !!values.browserKey, vectorMapId: values.vectorMapId,
      savedPlaces: values.savedPlaces,
      storage: 'private-native-runtime' };
  }
  async function settings(action, input, assertCurrent, signal) {
    validateSettingsInput(action, input);
    if (action === 'lookup') {
      const current = () => {
        signal?.throwIfAborted(); assertCurrent();
        if (digest(read()) !== input.expectedRevision) fail('navigator-settings-conflict', 'Navigator setup changed. Reload before searching.', 409);
      };
      current();
      const provider = createProvider({ readKey: () => { current(); return read().serverKey; } });
      const places = await provider.searchPlaces(input.query, null, {}, signal, current);
      current();
      return { source: 'navigator-place-lookup', revision: input.expectedRevision, query: queryText(input.query),
        places: places.slice(0, 5).map(place => ({ placeId: place.id, name: place.name,
          address: place.formattedAddress || place.name, coordinates: place.coordinates })) };
    }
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
module.exports = { createNavigatorSettings, validateSettingsInput, validateSavedPlaces };
