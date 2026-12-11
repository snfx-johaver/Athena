import https from 'node:https';
import tls from 'node:tls';
import { timingSafeEqual } from 'node:crypto';
import fs from 'node:fs';

const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const finite = value => typeof value === 'number' && Number.isFinite(value) && value >= 0;
const LIMIT = 4 * 1024 * 1024;
export const WRITE_TOOLS = Object.freeze(['unifi_network__manage', 'unifi_protect__configure']);
export const READ_TOOLS = Object.freeze(['unifi_network__read', 'unifi_protect__read']);
export const TOOLS = Object.freeze([...READ_TOOLS, ...WRITE_TOOLS]);
export const OPERATIONS = Object.freeze({
  network: Object.freeze(['health', 'devices', 'clients', 'networks', 'known-clients', 'wifi']),
  protect: Object.freeze(['health', 'cameras']),
});

export function loadCredentials(domain, filename, env = process.env) {
  if (!Object.hasOwn(OPERATIONS, domain)) throw failure('invalid_configuration');
  const prefix = `UNIFI_${domain.toUpperCase()}_`;
  let source = env;
  if (filename) {
    let config;
    try {
      if (fs.statSync(filename).size > 64 * 1024) throw failure('credential_source_too_large');
      config = JSON.parse(fs.readFileSync(filename, 'utf8'));
    }
    catch { throw failure('credential_source_unavailable'); }
    if (!record(config)) throw failure('credential_source_unavailable');
    const servers = config.mcpServers || config.servers || config;
    if (!record(servers) || Object.keys(servers).length !== 1 || !record(servers[domain])) {
      throw failure('credential_source_not_scoped');
    }
    source = servers[domain].env;
  }
  if (!record(source) || typeof source[`${prefix}USERNAME`] !== 'string'
      || !source[`${prefix}USERNAME`] || typeof source[`${prefix}PASSWORD`] !== 'string'
      || !source[`${prefix}PASSWORD`]) throw failure('credentials_unavailable');
  return { username: source[`${prefix}USERNAME`], password: source[`${prefix}PASSWORD`] };
}

function failure(code) {
  const error = new Error(`UniFi direct integration unavailable: ${code}`);
  error.code = code;
  return error;
}

function pick(value, fields) {
  return Object.fromEntries(fields.filter(field => {
    const item = value[field];
    return typeof item === 'boolean' || typeof item === 'number' && Number.isFinite(item)
      || typeof item === 'string' && item.length <= 160;
  }).map(field => [field, value[field]]));
}

function list(value, fields, identity) {
  if (!Array.isArray(value) || value.length > 4096
      || value.some(item => !record(item) || typeof item[identity] !== 'string' || !item[identity])) {
    throw failure('invalid_device_response');
  }
  return { count: value.length, items: value.slice(0, 200).map(item => pick(item, fields)),
    truncated: value.length > 200 };
}

function topology(value, fields) {
  const result = {};
  for (const field of fields) {
    const item = value[field];
    if (item === undefined || item === null || item === '') continue;
    if (field === 'vlan') {
      if (!Number.isInteger(item) || item < 0 || item > 4094) throw failure('invalid_topology_field');
    } else if (typeof item !== 'string' || item.length > 160
      || (field.endsWith('_mac') && !/^(?:[0-9a-f]{2}:){5}[0-9a-f]{2}$/i.test(item))) {
      throw failure('invalid_topology_field');
    }
    result[field] = item;
  }
  return result;
}

export function projectNetwork(operation, response) {
  if (!record(response) || response.meta?.rc !== 'ok' || !Array.isArray(response.data)) {
    throw failure('invalid_network_response');
  }
  if (operation === 'health') {
    const subsystems = response.data;
    if (!subsystems.length || subsystems.length > 16 || subsystems.some(item =>
      !record(item) || !['wan', 'lan', 'wlan', 'vpn', 'www'].includes(item.subsystem)
      || !['ok', 'warning', 'error', 'unknown'].includes(item.status))
      || new Set(subsystems.map(item => item.subsystem)).size !== subsystems.length) {
      throw failure('invalid_network_health');
    }
    return { subsystems: subsystems.map(item => ({ ...pick(item, [
      'subsystem', 'status', 'num_user', 'num_guest', 'num_iot', 'num_gw', 'num_sw', 'num_ap', 'num_sta',
    ]), ...Object.fromEntries(['latency', 'rx_bytes-r', 'tx_bytes-r']
      .filter(field => finite(item[field])).map(field => [field, item[field]])) })) };
  }
  if (operation === 'devices') {
    const data = list(response.data,
      ['_id', 'mac', 'name', 'model', 'type', 'state', 'uptime', 'version', 'adopted', 'disabled',
        'network', 'network_name'], '_id');
    data.items = data.items.map((item, index) => {
      const original = response.data[index];
      const stats = original['system-stats'];
      const links = topology(original, ['network_id', 'site_id', 'vlan', 'uplink_mac']);
      const nestedUplink = topology(record(original.uplink) ? original.uplink : {}, ['uplink_mac']).uplink_mac;
      if (links.uplink_mac && nestedUplink && links.uplink_mac.toLowerCase() !== nestedUplink.toLowerCase()) {
        throw failure('ambiguous_device_uplink');
      }
      const percent = value => (typeof value === 'number' || typeof value === 'string' && value.trim())
        && Number.isFinite(Number(value)) && Number(value) >= 0 && Number(value) <= 100;
      return { ...item, ...links, ...(nestedUplink ? { uplink_mac: nestedUplink } : {}),
        ...Object.fromEntries([['cpuPercent', stats?.cpu], ['memoryPercent', stats?.mem]]
        .filter(([, value]) => percent(value)).map(([key, value]) => [key, Number(value)])) };
    });
    return data;
  }
  if (operation === 'clients') {
    const data = list(response.data,
      ['_id', 'mac', 'hostname', 'name', 'is_wired', 'is_guest', 'uptime', 'signal', 'satisfaction'], '_id');
    data.items = data.items.map((item, index) => ({ ...item,
      ...topology(response.data[index], ['ap_mac', 'sw_mac', 'network_id', 'site_id', 'vlan']) }));
    return data;
  }
  if (operation === 'known-clients') return list(response.data,
    ['_id', 'mac', 'hostname', 'name', 'blocked'], '_id');
  if (operation === 'wifi') return list(response.data, ['_id', 'name', 'enabled'], '_id');
  if (operation === 'networks') {
    const data = list(response.data,
      ['_id', 'name', 'purpose', 'enabled', 'vlan_enabled', 'vlan', 'dhcpd_enabled'], '_id');
    data.items = data.items.map((item, index) => ({ ...item, ...topology(response.data[index], ['site_id']) }));
    return data;
  }
  throw failure('unsupported_operation');
}

export function projectProtect(operation, response, now = Date.now()) {
  if (!record(response) || !record(response.nvr) || typeof response.nvr.id !== 'string'
      || !Array.isArray(response.cameras)) throw failure('invalid_protect_response');
  if (operation === 'cameras') {
    const data = list(response.cameras,
      ['id', 'name', 'type', 'state', 'isConnected', 'isAdopted', 'isUpdating', 'isRecording', 'useGlobal'], 'id');
    data.items = data.items.map((item, index) => ({ ...item,
      ...(CAMERA_VALUES['recording-mode'].includes(response.cameras[index].recordingSettings?.mode)
        ? { recordingMode: response.cameras[index].recordingSettings.mode } : {}),
      ...(CAMERA_VALUES['ir-mode'].includes(response.cameras[index].ispSettings?.irLedMode)
        ? { irMode: response.cameras[index].ispSettings.irLedMode } : {}),
    }));
    return data;
  }
  if (operation !== 'health') throw failure('unsupported_operation');
  const cameras = response.cameras;
  if (cameras.length > 4096 || cameras.some(camera => !record(camera)
      || typeof camera.isConnected !== 'boolean')) throw failure('invalid_camera_health');
  const nvr = response.nvr;
  if (typeof nvr.isUpdating !== 'boolean' || !finite(nvr.upSince)
      || nvr.upSince < Date.UTC(2000, 0, 1) || nvr.upSince > now) {
    throw failure('invalid_protect_health');
  }
  return { recorder: { ...pick(nvr, ['name', 'version', 'isUpdating']),
    startedAt: new Date(nvr.upSince).toISOString(), uptimeSeconds: Math.floor((now - nvr.upSince) / 1000) },
    cameras: { total: cameras.length, connected: cameras.filter(camera => camera.isConnected).length,
      disconnected: cameras.filter(camera => !camera.isConnected).length } };
}

export function createPinnedAgent(fingerprint) {
  const normalized = String(fingerprint || '').replace(/:/g, '').toLowerCase();
  if (!/^[a-f0-9]{64}$/.test(normalized)) throw failure('certificate_pin_required');
  const agent = new https.Agent({ keepAlive: false });
  // Check the explicitly provisioned console pin before HTTPS can send credentials.
  agent.createConnection = (options, callback) => {
    let completed = false;
    const finish = (error, socket) => {
      if (completed) return;
      completed = true;
      callback(error, socket);
    };
    const socket = tls.connect({ ...options, rejectUnauthorized: false }, () => {
      const certificate = socket.getPeerCertificate();
      const actual = String(certificate.fingerprint256 || '')
        .replace(/:/g, '').toLowerCase();
      if (!/^[a-f0-9]{64}$/.test(actual)
          || !timingSafeEqual(Buffer.from(normalized, 'hex'), Buffer.from(actual, 'hex'))
          || !(Date.parse(certificate.valid_from) <= Date.now()
            && Date.now() <= Date.parse(certificate.valid_to))) {
        socket.destroy(failure('certificate_pin_mismatch'));
        return;
      }
      socket.setTimeout(0);
      finish(null, socket);
    });
    socket.setTimeout(10000, () => socket.destroy(failure('tls_timeout')));
    socket.once('error', error => finish(error));
    return undefined;
  };
  return agent;
}

export function createJsonTransport({ origin, fingerprint, timeoutMs = 10000, allowQuery = false }) {
  const url = new URL(origin);
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash
      || url.pathname !== '/') throw failure('invalid_console_origin');
  const agent = fingerprint ? createPinnedAgent(fingerprint) : new https.Agent({ keepAlive: false });
  return async function request(method, pathname, { headers = {}, body, signal, beforeSend, withSend, responseType = 'json' } = {}) {
    if (!['GET', 'POST', 'PUT', 'PATCH'].includes(method) || !pathname.startsWith('/')
        || pathname.startsWith('//') || (allowQuery ? /[\\#]/ : /[\\?#]/).test(pathname)
        || new URL(pathname, url).origin !== url.origin) {
      throw failure('invalid_request');
    }
    signal?.throwIfAborted();
    await beforeSend?.();
    signal?.throwIfAborted();
    return new Promise((resolve, reject) => {
      const payload = body === undefined ? undefined : JSON.stringify(body);
      if (!['json', 'jpeg'].includes(responseType) || responseType === 'jpeg' && method !== 'GET') throw failure('invalid_response_type');
      const req = https.request(new URL(pathname, url), {
        agent, method, headers: { accept: responseType === 'jpeg' ? 'image/jpeg' : 'application/json', ...headers,
          ...(payload ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(payload) } : {}) },
      }, res => {
        const chunks = [];
        let size = 0;
        res.on('data', chunk => {
          size += chunk.length;
          if (size > (responseType === 'jpeg' ? 512 * 1024 : LIMIT)) res.destroy(failure('response_too_large'));
          else chunks.push(chunk);
        });
        res.on('error', reject);
        res.on('end', () => {
          if (res.statusCode < 200 || res.statusCode >= 300) {
            reject(failure(`http_${res.statusCode}`));
            return;
          }
          if (responseType === 'jpeg') {
            const bytes = Buffer.concat(chunks);
            if (!/^image\/jpeg(?:;|$)/i.test(res.headers['content-type'] || '')
                || bytes.length < 4 || bytes[0] !== 255 || bytes[1] !== 216 || bytes[2] !== 255
                || bytes[bytes.length - 2] !== 255 || bytes[bytes.length - 1] !== 217) {
              reject(failure('invalid_camera_image'));
              return;
            }
            resolve({ data: bytes });
            return;
          }
          if (!/^application\/json(?:;|$)/i.test(res.headers['content-type'] || '')) {
            reject(failure('non_json_response'));
            return;
          }
          try {
            resolve({ data: JSON.parse(Buffer.concat(chunks).toString('utf8')),
              cookies: res.headers['set-cookie'] || [], csrfToken: res.headers['x-csrf-token'],
              totalCount: res.headers['x-total-count'] });
          } catch { reject(failure('invalid_json_response')); }
        });
      });
      const timer = setTimeout(() => req.destroy(failure('request_timeout')), timeoutMs);
      const abort = () => req.destroy(failure('request_cancelled'));
      signal?.addEventListener('abort', abort, { once: true });
      req.once('close', () => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', abort);
      });
      req.once('error', () => reject(failure('transport_failed')));
      if (signal?.aborted) { abort(); return; }
      req.once('socket', socket => {
        const send = async () => {
          try {
            signal?.throwIfAborted();
            if (withSend) {
              let sent = false;
              await withSend(() => {
                if (sent) throw failure('effect_authority_revoked');
                sent = true;
                signal?.throwIfAborted();
                req.end(payload);
              });
              if (!sent) throw failure('effect_authority_revoked');
            } else {
              await beforeSend?.();
              signal?.throwIfAborted();
              req.end(payload);
            }
          } catch { req.destroy(failure('effect_authority_revoked')); }
        };
        if (socket.secureConnecting) socket.once('secureConnect', send);
        else send();
      });
    });
  };
}

export function createUnifiClient({ domain, origin, username, password, fingerprint,
  site = 'default', request = createJsonTransport({ origin, fingerprint }), now = Date.now }) {
  if (!Object.hasOwn(OPERATIONS, domain) || !username || !password
      || !/^[a-zA-Z0-9_-]{1,80}$/.test(site)) throw failure('invalid_configuration');
  let session = null;
  let authenticating = null;
  async function authenticate(signal, assertCurrent) {
    signal?.throwIfAborted();
    assertCurrent?.();
    if (session && session.expiresAt > now()) return session.cookie;
    if (!authenticating) {
      authenticating = (async () => {
        const result = await request('POST', '/api/auth/login', {
          body: { username, password, rememberMe: false }, signal, beforeSend: assertCurrent,
        });
        const cookies = result.cookies.filter(value => typeof value === 'string')
          .map(value => value.split(';')[0]).filter(value => /^(?:TOKEN|UOS_TOKEN|unifises)=.+/.test(value));
        if (!record(result.data) || typeof result.data.id !== 'string' || !cookies.length) {
          throw failure('authentication_failed');
        }
        let csrfToken = result.csrfToken;
        if (!csrfToken) {
          const token = cookies.find(cookie => /^(?:TOKEN|UOS_TOKEN)=/.test(cookie))?.split('=')[1];
          if (token?.split('.').length === 3) {
            try { csrfToken = JSON.parse(Buffer.from(token.split('.')[1], 'base64url')).csrfToken; }
            catch { throw failure('invalid_csrf_token'); }
          }
        }
        if (csrfToken !== undefined && (typeof csrfToken !== 'string'
            || !/^[a-zA-Z0-9_.~-]{1,2048}$/.test(csrfToken))) throw failure('invalid_csrf_token');
        session = { cookie: cookies.join('; '), csrfToken, expiresAt: now() + 5 * 60 * 1000 };
        return session.cookie;
      })().finally(() => { authenticating = null; });
    }
    return authenticating;
  }
  return {
    async streamSource(cameraId, { signal, assertCurrent, grid = false } = {}) {
      if (domain !== 'protect' || !/^[a-f0-9]{24}$/.test(cameraId || '')
          || typeof assertCurrent !== 'function') throw failure('invalid_camera_request');
      assertCurrent();
      const cookie = await authenticate(signal, assertCurrent);
      let result;
      try {
        result = await request('GET', '/proxy/protect/api/bootstrap', {
          headers: { cookie }, signal, beforeSend: assertCurrent,
        });
      } catch (error) { session = null; throw error; }
      assertCurrent();
      const cameras = result.data?.cameras;
      if (!Array.isArray(cameras) || cameras.length > 200) throw failure('invalid_camera_inventory');
      const matches = cameras.filter(camera => camera.id === cameraId);
      if (matches.length !== 1 || matches[0].isConnected !== true || matches[0].isAdopted !== true
          || matches[0].isUpdating === true) throw failure('camera_not_ready');
      const channels = matches[0].channels;
      if (!Array.isArray(channels)) throw failure('camera_stream_unavailable');
      const available = channels.filter(channel => Number.isInteger(channel.id) && channel.id >= 0 && channel.id <= 2
        && channel.isRtspEnabled === true && /^[A-Za-z0-9_-]{1,160}$/.test(channel.rtspAlias || ''))
        .sort((a, b) => a.id - b.id);
      const channel = grid ? available.at(-1) : available[0];
      const port = result.data.nvr?.ports?.rtsps;
      if (!channel || !Number.isInteger(port) || port < 1 || port > 65535
          || !/^[a-f0-9]{64}$/i.test((fingerprint || '').replace(/:/g, ''))) throw failure('camera_stream_unavailable');
      const url = new URL(origin);
      url.protocol = 'https:';
      url.port = String(port);
      return { url: 'rtsps://' + url.host + '/' + channel.rtspAlias,
        certificateSha256: fingerprint.replace(/:/g, '').toLowerCase(), grid };
    },
    async snapshot(cameraId, { signal, assertCurrent } = {}) {
      if (domain !== 'protect' || !/^[a-f0-9]{24}$/.test(cameraId || '')
          || typeof assertCurrent !== 'function') throw failure('invalid_camera_request');
      assertCurrent();
      const cookie = await authenticate(signal, assertCurrent);
      assertCurrent();
      let inventory;
      try {
        inventory = await request('GET', '/proxy/protect/api/bootstrap', {
          headers: { cookie }, signal, beforeSend: assertCurrent,
        });
      } catch (error) {
        session = null;
        throw error;
      }
      const cameras = inventory.data?.cameras;
      if (!Array.isArray(cameras) || cameras.length > 200) throw failure('invalid_camera_inventory');
      const matches = cameras.filter(camera => camera.id === cameraId);
      if (matches.length !== 1 || matches[0].isConnected !== true || matches[0].isAdopted !== true
          || matches[0].isUpdating === true) throw failure('camera_not_ready');
      assertCurrent();
      let result;
      try {
        result = await request('GET', `/proxy/protect/api/cameras/${cameraId}/snapshot?w=640&h=360&force=true&ts=${now()}`, {
          headers: { cookie }, signal, beforeSend: assertCurrent, responseType: 'jpeg',
        });
      } catch (error) {
        session = null;
        throw error;
      }
      assertCurrent();
      if (!Buffer.isBuffer(result.data) || result.data.length > 512 * 1024 || result.data.length < 4
          || result.data[0] !== 255 || result.data[1] !== 216 || result.data[2] !== 255
          || result.data[result.data.length - 2] !== 255 || result.data[result.data.length - 1] !== 217) {
        throw failure('invalid_camera_image');
      }
      return result.data;
    },
    async read(operation, { signal, assertCurrent } = {}) {
      if (!OPERATIONS[domain].includes(operation)) throw failure('unsupported_operation');
      assertCurrent?.();
      const cookie = await authenticate(signal, assertCurrent);
      assertCurrent?.();
      const paths = { health: 'stat/health', devices: 'stat/device', clients: 'stat/sta',
        networks: 'rest/networkconf', 'known-clients': 'rest/user', wifi: 'rest/wlanconf' };
      const pathname = domain === 'network'
        ? `/proxy/network/api/s/${site}/${paths[operation]}` : '/proxy/protect/api/bootstrap';
      let response;
      try { response = await request('GET', pathname, { headers: { cookie }, signal, beforeSend: assertCurrent }); }
      catch (error) {
        session = null;
        throw error;
      }
      assertCurrent?.();
      const data = domain === 'network'
        ? projectNetwork(operation, response.data) : projectProtect(operation, response.data, now());
      return { source: 'unifi-direct', domain, operation, ...(domain === 'network' ? { site } : {}),
        observedAt: new Date(now()).toISOString(), data };
    },
    async change(input, { signal, assertAllowed } = {}) {
      const effect = validateChange(domain, input);
      if (typeof assertAllowed !== 'function') throw failure('effect_authority_required');
      const guard = action => {
        signal?.throwIfAborted();
        return assertAllowed(() => { signal?.throwIfAborted(); action?.(); });
      };
      await guard();
      const cookie = await authenticate(signal);
      await guard();
      if (!session?.csrfToken) throw failure('csrf_token_required');
      const headers = { cookie, 'x-csrf-token': session.csrfToken };
      const base = `/proxy/network/api/s/${site}/`;
      const inventoryPath = domain === 'protect' ? '/proxy/protect/api/bootstrap'
        : base + (effect.operation.startsWith('client-') ? 'rest/user'
          : effect.operation.startsWith('wifi-') ? 'rest/wlanconf' : 'stat/device');
      async function target() {
        await guard();
        const response = await request('GET', inventoryPath, { headers, signal, beforeSend: guard });
        await guard();
        const rows = domain === 'protect' ? response.data?.cameras
          : response.data?.meta?.rc === 'ok' ? response.data.data : undefined;
        if (!Array.isArray(rows) || rows.length > 4096 || rows.some(row => !record(row))) {
          throw failure('invalid_target_inventory');
        }
        const matches = rows.filter(row => row[domain === 'protect' ? 'id' : '_id'] === effect.targetId);
        if (matches.length !== 1) throw failure('target_not_unique');
        return matches[0];
      }
      const before = await target();
      let method = 'POST', pathname, body, observe;
      if (effect.operation.startsWith('client-')) {
        if (!validMac(before.mac) || typeof before.blocked !== 'boolean') throw failure('invalid_client_target');
        const blocked = effect.operation === 'client-block';
        pathname = base + 'cmd/stamgr';
        body = { cmd: blocked ? 'block-sta' : 'unblock-sta', mac: before.mac };
        observe = row => row.mac === before.mac && row.blocked === blocked;
      } else if (effect.operation.startsWith('wifi-')) {
        if (typeof before.enabled !== 'boolean') throw failure('invalid_wifi_target');
        method = 'PUT';
        pathname = base + `rest/wlanconf/${effect.targetId}`;
        body = { enabled: effect.operation === 'wifi-enable' };
        observe = row => row.enabled === body.enabled;
      } else if (effect.operation === 'device-restart') {
        if (!validMac(before.mac) || before.adopted !== true || before.state !== 1
            || !finite(before.uptime)) throw failure('invalid_restart_target');
        pathname = base + 'cmd/devmgr';
        body = { cmd: 'restart', macs: [before.mac], reboot_type: 'soft' };
        // A single immediate state read cannot prove a completed restart lifecycle.
        observe = () => false;
      } else {
        if (before.isAdopted !== true || before.isConnected !== true || before.isUpdating !== false) {
          throw failure('camera_not_ready');
        }
        const recording = effect.operation === 'recording-mode';
        if (recording && before.useGlobal !== false) throw failure('camera_uses_global_settings');
        if (!recording && before.featureFlags?.hasLedIr !== true) throw failure('camera_ir_unsupported');
        const section = recording ? 'recordingSettings' : 'ispSettings';
        const field = recording ? 'mode' : 'irLedMode';
        if (!record(before[section]) || typeof before[section][field] !== 'string') {
          throw failure('camera_setting_unavailable');
        }
        method = 'PATCH';
        pathname = `/proxy/protect/api/cameras/${effect.targetId}`;
        body = { [section]: { [field]: effect.value } };
        observe = row => row[section]?.[field] === effect.value;
      }
      await guard();
      let accepted;
      try {
        accepted = await request(method, pathname, { headers, body, signal, beforeSend: guard, withSend: guard });
      } catch {
        session = null;
        throw failure('mutation_outcome_unknown_do_not_retry');
      }
      if (domain === 'network' && (accepted.data?.meta?.rc !== 'ok' || !Array.isArray(accepted.data.data))
          || domain === 'protect' && (!record(accepted.data) || accepted.data.id !== effect.targetId)) {
        throw failure('mutation_response_unverified_do_not_retry');
      }
      let after;
      try { after = await target(); }
      catch {
        return { source: 'unifi-direct', domain, ...effect, status: 'accepted-unverified',
          verification: 'independent_readback_unavailable', retrySafe: false };
      }
      return { source: 'unifi-direct', domain, ...effect,
        status: observe(after) ? 'verified' : 'accepted-unverified',
        verification: effect.operation === 'device-restart' ? 'restart_lifecycle_not_observed'
          : observe(after) ? 'independent_readback' : 'state_not_observed',
        observedAt: new Date(now()).toISOString(), retrySafe: false };
    },
  };
}

const validMac = value => typeof value === 'string' && /^(?:[0-9a-f]{2}:){5}[0-9a-f]{2}$/.test(value);
export const CHANGES = Object.freeze({
  network: Object.freeze(['client-block', 'client-unblock', 'wifi-enable', 'wifi-disable', 'device-restart']),
  protect: Object.freeze(['recording-mode', 'ir-mode']),
});
export const CAMERA_VALUES = Object.freeze({
  'recording-mode': Object.freeze(['always', 'detections', 'never']),
  'ir-mode': Object.freeze(['auto', 'on', 'off']),
});

export function validateChange(domain, value) {
  if (!record(value) || !Object.hasOwn(CHANGES, domain) || !CHANGES[domain].includes(value.operation)
      || typeof value.targetId !== 'string' || !/^[a-f0-9]{24}$/.test(value.targetId)
      || Object.keys(value).some(key => !['operation', 'targetId', ...(domain === 'protect' ? ['value'] : [])].includes(key))
      || domain === 'protect' && !CAMERA_VALUES[value.operation].includes(value.value)) {
    throw failure('invalid_change');
  }
  return { operation: value.operation, targetId: value.targetId,
    ...(domain === 'protect' ? { value: value.value } : {}) };
}
