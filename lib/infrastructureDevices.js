'use strict';

const crypto = require('node:crypto');
const { normalizeHttpUrl } = require('./widgetCatalog');

const TYPES = ['unraid', 'synology', 'dream-wall'];
const SOURCES = ['existing', 'unraid-api', 'synology-api', 'unifi-native', 'home-assistant', 'metrics-json'];
const METRICS = ['cpuPercent', 'memoryPercent', 'gpuPercent', 'gpuMemoryPercent', 'diskPercent', 'uptimeSeconds'];
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const text = (value, limit = 100) => typeof value === 'string' ? value.trim().slice(0, limit) : '';
const numeric = value => (typeof value === 'number' || typeof value === 'string' && value.trim())
  && Number.isFinite(Number(value)) && Number(value) >= 0 ? Number(value) : null;
const percentage = value => {
  const result = numeric(value);
  return result !== null && result <= 100 ? result : null;
};
const entity = value => typeof value === 'string' && /^(?:sensor|binary_sensor|update)\.[a-z0-9_]{1,200}$/.test(value);
const nativeDeviceId = value => typeof value === 'string' && value.length > 0 && value.length <= 160
  && value === value.trim() && !/[\x00-\x1f\x7f]/.test(value);

function url(value, httpsOnly = false) {
  if (!value) return '';
  const result = normalizeHttpUrl(value);
  if (!result || httpsOnly && !result.startsWith('https:')) throw new Error('Use a credential-free HTTPS API URL (HTTP is allowed for console links only)');
  return result;
}

function deviceSettings(input, previous = [], { encrypt } = {}) {
  if (!Array.isArray(input) || input.length > 12) throw new Error('Configure at most 12 infrastructure devices');
  const seen = new Set();
  return input.map(value => {
    if (!object(value) || Object.keys(value).some(key => ![
      'id', 'name', 'type', 'source', 'apiUrl', 'consoleUrl', 'username', 'token', 'password',
      'clearCredentials', 'deviceId', 'mapping', 'updateEntity',
    ].includes(key))) throw new Error('Invalid infrastructure device fields');
    const { id, name, type, source } = value;
    if (typeof id !== 'string' || !/^[a-zA-Z0-9_-]{1,64}$/.test(id) || seen.has(id)
        || typeof name !== 'string' || !name.trim() || name.length > 80 || /[\x00-\x1f]/.test(name)
        || !TYPES.includes(type) || !SOURCES.includes(source)) throw new Error('Each device needs a unique ID, name, type and source');
    seen.add(id);
    if (value.clearCredentials !== undefined && typeof value.clearCredentials !== 'boolean') throw new Error('Invalid clear credentials flag');
    if (source === 'unraid-api' && type !== 'unraid' || source === 'synology-api' && type !== 'synology'
        || source === 'unifi-native' && type !== 'dream-wall' || source === 'existing' && type === 'dream-wall') {
      throw new Error('The selected source does not match this device type');
    }
    const apiUrl = url(value.apiUrl, true);
    if (['unraid-api', 'synology-api', 'metrics-json'].includes(source) && !apiUrl) throw new Error('This source requires an HTTPS API URL');
    if (['unraid-api', 'synology-api'].includes(source) && new URL(apiUrl).pathname !== '/') throw new Error('Use the device HTTPS origin, without an API path');
    const mapping = value.mapping || {};
    if (!object(mapping) || Object.entries(mapping).some(([key, id]) => !METRICS.includes(key) || !entity(id) || !id.startsWith('sensor.'))) {
      throw new Error('Map resource fields to explicit Home Assistant sensor entities');
    }
    if (value.updateEntity && (!entity(value.updateEntity) || !/^(?:update|binary_sensor)\./.test(value.updateEntity))) {
      throw new Error('The OS update entity must be an update or binary_sensor entity');
    }
    if (source === 'home-assistant' && !Object.keys(mapping).length) throw new Error('Map at least one resource sensor for Home Assistant telemetry');
    if (source === 'unifi-native' && !nativeDeviceId(value.deviceId)) throw new Error('Select the exact native Dream Wall device ID');
    const old = previous.find(item => item.id === id);
    const sameConnection = old?.source === source && old.apiUrl === apiUrl && old.username === text(value.username);
    const result = { id, name: name.trim(), type, source, apiUrl,
      consoleUrl: url(value.consoleUrl),
      username: text(value.username), deviceId: source === 'unifi-native' ? value.deviceId : text(value.deviceId),
      mapping: { ...mapping }, updateEntity: value.updateEntity || '' };
    for (const key of ['token', 'password']) {
      if (value[key] !== undefined && (typeof value[key] !== 'string' || value[key].length > 4096 || /[\x00-\x1f]/.test(value[key]))) {
        throw new Error('Invalid device credential');
      }
      if (value[key] && typeof encrypt !== 'function') throw new Error('Credential encryption is unavailable');
      result[key + 'Encrypted'] = value[key] ? encrypt(value[key])
        : sameConnection && value.clearCredentials !== true ? old[key + 'Encrypted'] || '' : '';
    }
    return result;
  });
}

function publicSettings(devices) {
  return devices.map(({ tokenEncrypted, passwordEncrypted, ...value }) => ({
    ...value, tokenConfigured: Boolean(tokenEncrypted), passwordConfigured: Boolean(passwordEncrypted),
  }));
}

async function requestJson(fetchImpl, target, options = {}) {
  const response = await fetchImpl(target, { ...options, redirect: 'error', signal: AbortSignal.timeout(6000) });
  if (!response.ok) throw new Error('Device API request failed');
  const reader = response.body?.getReader();
  if (!reader) throw new Error('Device API response body is unavailable');
  let bytes = 0;
  const chunks = [];
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > 256 * 1024) throw new Error('Device API response exceeds limit');
      chunks.push(Buffer.from(value));
    }
  } finally { await reader.cancel(); }
  const result = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  if (!object(result)) throw new Error('Device API returned an invalid object');
  return result;
}

function readings(value = {}) {
  return Object.fromEntries(METRICS.map(key => [key, key === 'uptimeSeconds' ? numeric(value[key]) : percentage(value[key])]));
}

function updateReading(value, now) {
  const observed = Date.parse(value?.checkedAt);
  if (value?.scope !== 'os' || typeof value.available !== 'boolean'
      || !Number.isFinite(observed) || observed > now + 60000 || now - observed > 300000) {
    return { state: 'unknown', installed: '', latest: '', checkedAt: null };
  }
  return { state: value.inProgress === true ? 'installing' : value.available ? 'available' : 'current',
    installed: text(value.installed), latest: text(value.latest), checkedAt: new Date(observed).toISOString() };
}

async function unraidRead(device, request) {
  if (!device.token) throw new Error('Configure an Unraid API key');
  const result = await request(new URL('/graphql', device.apiUrl), {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'x-api-key': device.token },
    body: JSON.stringify({ query: '{ metrics { cpu { percentTotal } memory { percentTotal } } array { capacity { kilobytes { used total } } } }' }),
  });
  if (result.errors?.length || !object(result.data?.metrics)) throw new Error('Unraid telemetry schema or API permissions unavailable');
  const total = numeric(result.data.array?.capacity?.kilobytes?.total);
  const used = numeric(result.data.array?.capacity?.kilobytes?.used);
  return { cpuPercent: result.data.metrics.cpu?.percentTotal, memoryPercent: result.data.metrics.memory?.percentTotal,
    diskPercent: total > 0 && used !== null ? used / total * 100 : null };
}

async function synologyRead(device, request, onError) {
  if (!device.username || !device.password) throw new Error('Configure DSM credentials');
  const invoke = async (api, method, params = {}) => {
    const result = await request(new URL('/webapi/entry.cgi', device.apiUrl), {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ api, method, version: '1', ...params }).toString(),
    });
    if (result.success !== true || method !== 'logout' && !object(result.data)) throw new Error('DSM API denied the read; check account permissions and API support');
    return result.data || {};
  };
  const auth = await invoke('SYNO.API.Auth', 'login', {
    version: '6', account: device.username, passwd: device.password, session: 'AthenaInfrastructure', format: 'sid',
  });
  if (typeof auth.sid !== 'string' || !auth.sid) throw new Error('DSM session was not established');
  try {
    const data = await invoke('SYNO.Core.System.Utilization', 'get', { _sid: auth.sid });
    const user = percentage(data.cpu?.user_load), system = percentage(data.cpu?.system_load);
    return { cpuPercent: user !== null && system !== null ? user + system : null,
      memoryPercent: data.memory?.real_usage };
  } finally {
    try { await invoke('SYNO.API.Auth', 'logout', { version: '6', _sid: auth.sid, session: 'AthenaInfrastructure' }); }
    catch { onError({ device: device.id, reason: 'DSM telemetry session logout failed' }); }
  }
}

function nativeInventory(receipt, now) {
  const source = receipt?.output?.structuredContent;
  const observed = Date.parse(source?.observedAt);
  if (receipt?.ok !== true || receipt.toolName !== 'unifi_network__read' || source?.source !== 'unifi-direct'
      || source.domain !== 'network' || source.operation !== 'devices' || source.data?.truncated !== false
      || !Array.isArray(source.data.items) || source.data.items.length > 200 || source.data.count !== source.data.items.length
      || source.data.items.some(item => !object(item) || typeof item._id !== 'string')
      || new Set(source.data.items.map(item => item._id)).size !== source.data.items.length
      || !Number.isFinite(observed) || observed > now + 60000 || now - observed > 60000) {
    throw new Error('Native UniFi device evidence unavailable or incomplete');
  }
  return source.data.items;
}

function nativeDreamWalls(receipt, now) {
  return nativeInventory(receipt, now).filter(item => item.model === 'UDW'
    && nativeDeviceId(item._id) && typeof item.name === 'string')
    .map(item => ({ id: item._id, name: item.name }));
}

function nativeDevice(receipt, id, now) {
  const matches = nativeInventory(receipt, now).filter(item => item._id === id && item.model === 'UDW');
  if (matches.length !== 1 || matches[0].adopted !== true || matches[0].state !== 1) throw new Error('The selected Dream Wall is not connected');
  const item = matches[0];
  return { cpuPercent: item.cpuPercent, memoryPercent: item.memoryPercent, uptimeSeconds: item.uptime,
    checkedAt: receipt.output.structuredContent.observedAt };
}

function createInfrastructureDevices({ settings, decrypt, readStates, callNative, homeEnabled,
  fetchImpl = fetch, onError, now = Date.now }) {
  const cache = new Map(), pending = new Map();
  const request = (target, options) => requestJson(fetchImpl, target, options);
  async function snapshot(legacy = {}) {
    const configured = settings();
    if (!Array.isArray(configured)) return null;
    let nativeRead;
    return Promise.all(configured.map(async stored => {
      const key = crypto.createHash('sha256').update(JSON.stringify([stored, homeEnabled()])).digest('hex');
      const cached = cache.get(key);
      if (cached?.until > now()) return structuredClone(cached.value);
      if (pending.has(key)) return structuredClone(await pending.get(key));
      const load = (async () => {
        const device = { ...stored, token: decrypt(stored.tokenEncrypted || ''), password: decrypt(stored.passwordEncrypted || '') };
        let metrics = readings(), error = '', updateError = '', update = updateReading(null, now()), observedAt = now();
        try {
          let data;
          if (device.source === 'existing') {
            data = { ...legacy[device.type] };
          } else if (device.source === 'unraid-api') data = await unraidRead(device, request);
          else if (device.source === 'synology-api') data = await synologyRead(device, request, onError);
          else if (device.source === 'unifi-native') data = nativeDevice(await (nativeRead ||= callNative()), device.deviceId, now());
          else if (device.source === 'metrics-json') {
            data = await request(device.apiUrl, { headers: device.token ? { Authorization: 'Bearer ' + device.token } : {} });
            const at = Date.parse(data.checkedAt);
            if (!Number.isFinite(at) || at > now() + 60000 || now() - at > 120000) throw new Error('Metrics adapter readings are stale or undated');
            observedAt = at;
            update = updateReading(data.update, now());
          } else data = {};
          if (device.source === 'unifi-native') observedAt = Date.parse(data.checkedAt);
          metrics = readings(data);
          if (device.source !== 'home-assistant'
              && !(device.source === 'existing' && Object.keys(device.mapping || {}).length)
              && Object.values(metrics).every(value => value === null)) {
            throw new Error('No measured resources returned by this source');
          }
        } catch {
          error = 'Telemetry unavailable. Check this device in Admin > Widgets > Infrastructure.';
          onError({ device: device.id, reason: 'Infrastructure telemetry read failed' });
        }
        const mappedSource = ['existing', 'home-assistant'].includes(device.source);
        const mapping = mappedSource ? device.mapping || {} : {};
        const ids = [...Object.values(mapping), device.updateEntity].filter(Boolean);
        if (ids.length) {
          try {
            if (!homeEnabled()) throw new Error('Home Automation is disabled');
            const states = await readStates(ids);
            if (Object.keys(mapping).length) {
              const mapped = {};
              for (const [field, id] of Object.entries(mapping)) {
                const state = states.get(id);
                const unit = state?.attributes?.unit_of_measurement;
                if (field === 'uptimeSeconds' && state?.attributes?.device_class === 'timestamp') {
                  const boot = Date.parse(state.state);
                  mapped[field] = Number.isFinite(boot) && boot >= 0 && boot <= now() ? (now() - boot) / 1000 : null;
                } else {
                  mapped[field] = field === 'uptimeSeconds' ? unit === 's' ? numeric(state?.state) : null
                    : unit === '%' ? percentage(state?.state) : null;
                }
              }
              metrics = readings({ ...metrics, ...mapped });
              if (Object.values(mapped).some(value => value === null)) {
                error = 'Mapped Home Assistant resources unavailable.';
                onError({ device: device.id, reason: 'Infrastructure mapped resource unavailable' });
              } else if (Object.values(metrics).some(value => value !== null)) error = '';
            }
            if (device.updateEntity) {
              const state = states.get(device.updateEntity);
              update = updateReading(['on', 'off'].includes(state?.state) ? {
                scope: 'os', available: state.state === 'on', checkedAt: new Date(now()).toISOString(),
                installed: state.attributes?.installed_version, latest: state.attributes?.latest_version,
                inProgress: state.attributes?.in_progress === true
                  || typeof state.attributes?.in_progress === 'number' && state.attributes.in_progress > 0,
              } : null, now());
              if (update.state === 'unknown') {
                updateError = 'OS update check unavailable. Check the mapped Home Assistant entity.';
                onError({ device: device.id, reason: 'Infrastructure OS update entity unavailable' });
              }
            }
            if (!homeEnabled()) {
              if (Object.keys(mapping).length) {
                for (const field of Object.keys(mapping)) metrics[field] = null;
                error = 'Home Automation is disabled.';
              }
              update = updateReading(null, now());
              if (device.updateEntity) updateError = 'OS update check unavailable while Home Automation is disabled.';
            }
          } catch {
            if (Object.keys(mapping).length) {
              for (const field of Object.keys(mapping)) metrics[field] = null;
              error = 'Mapped Home Assistant resources unavailable.';
            }
            update = updateReading(null, now());
            if (device.updateEntity) updateError = 'OS update check unavailable. Check the mapped Home Assistant entity.';
            onError({ device: device.id, reason: 'Infrastructure Home Assistant read failed' });
          }
        }
        const consoleUrl = device.consoleUrl || (['unraid-api', 'synology-api'].includes(device.source)
          ? new URL('/', device.apiUrl).toString() : '');
        const value = { id: device.id, name: device.name, type: device.type, ...metrics,
          checkedAt: Object.values(metrics).some(metric => metric !== null) ? new Date(observedAt).toISOString() : null,
          error, updateError, update,
          consoleUrl: url(consoleUrl), updateAction: 'open-console' };
        if (cache.size >= 24) cache.delete(cache.keys().next().value);
        cache.set(key, { value, until: now() + 45000 });
        return value;
      })().finally(() => pending.delete(key));
      pending.set(key, load);
      return structuredClone(await load);
    }));
  }
  return { snapshot };
}

module.exports = { deviceSettings, publicSettings, createInfrastructureDevices, requestJson, nativeInventory,
  nativeDreamWalls, nativeDevice, updateReading };
