import https from 'node:https';
import tls from 'node:tls';
import { timingSafeEqual } from 'node:crypto';
import fs from 'node:fs';

const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const finite = value => typeof value === 'number' && Number.isFinite(value) && value >= 0;
const LIMIT = 4 * 1024 * 1024;
export const TOOLS = Object.freeze(['unifi_network__read', 'unifi_protect__read']);
export const OPERATIONS = Object.freeze({
  network: Object.freeze(['health', 'devices', 'clients', 'networks']),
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
    return { subsystems: subsystems.map(item => pick(item, [
      'subsystem', 'status', 'num_user', 'num_guest', 'num_iot', 'num_gw', 'num_sw', 'num_ap', 'num_sta',
    ])) };
  }
  if (operation === 'devices') return list(response.data,
    ['_id', 'name', 'model', 'type', 'state', 'uptime', 'version', 'adopted', 'disabled'], '_id');
  if (operation === 'clients') return list(response.data,
    ['_id', 'hostname', 'name', 'is_wired', 'is_guest', 'uptime', 'signal', 'satisfaction'], '_id');
  if (operation === 'networks') return list(response.data,
    ['_id', 'name', 'purpose', 'enabled', 'vlan_enabled', 'vlan', 'dhcpd_enabled'], '_id');
  throw failure('unsupported_operation');
}

export function projectProtect(operation, response, now = Date.now()) {
  if (!record(response) || !record(response.nvr) || typeof response.nvr.id !== 'string'
      || !Array.isArray(response.cameras)) throw failure('invalid_protect_response');
  if (operation === 'cameras') return list(response.cameras,
    ['id', 'name', 'type', 'state', 'isConnected', 'isAdopted', 'isUpdating', 'isRecording'], 'id');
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

export function createJsonTransport({ origin, fingerprint, timeoutMs = 10000 }) {
  const url = new URL(origin);
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash
      || url.pathname !== '/') throw failure('invalid_console_origin');
  const agent = fingerprint ? createPinnedAgent(fingerprint) : new https.Agent({ keepAlive: false });
  return async function request(method, pathname, { headers = {}, body } = {}) {
    if (!['GET', 'POST'].includes(method) || !pathname.startsWith('/')) {
      throw failure('invalid_request');
    }
    return new Promise((resolve, reject) => {
      const payload = body === undefined ? undefined : JSON.stringify(body);
      const req = https.request(new URL(pathname, url), {
        agent, method, headers: { accept: 'application/json', ...headers,
          ...(payload ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(payload) } : {}) },
      }, res => {
        const chunks = [];
        let size = 0;
        res.on('data', chunk => {
          size += chunk.length;
          if (size > LIMIT) res.destroy(failure('response_too_large'));
          else chunks.push(chunk);
        });
        res.on('error', reject);
        res.on('end', () => {
          if (res.statusCode < 200 || res.statusCode >= 300) {
            reject(failure(`http_${res.statusCode}`));
            return;
          }
          if (!/^application\/json(?:;|$)/i.test(res.headers['content-type'] || '')) {
            reject(failure('non_json_response'));
            return;
          }
          try {
            resolve({ data: JSON.parse(Buffer.concat(chunks).toString('utf8')),
              cookies: res.headers['set-cookie'] || [] });
          } catch { reject(failure('invalid_json_response')); }
        });
      });
      const timer = setTimeout(() => req.destroy(failure('request_timeout')), timeoutMs);
      req.once('close', () => clearTimeout(timer));
      req.once('error', () => reject(failure('transport_failed')));
      req.end(payload);
    });
  };
}

export function createUnifiClient({ domain, origin, username, password, fingerprint,
  site = 'default', request = createJsonTransport({ origin, fingerprint }), now = Date.now }) {
  if (!Object.hasOwn(OPERATIONS, domain) || !username || !password
      || !/^[a-zA-Z0-9_-]{1,80}$/.test(site)) throw failure('invalid_configuration');
  let session = null;
  let authenticating = null;
  async function authenticate() {
    if (session && session.expiresAt > now()) return session.cookie;
    if (!authenticating) {
      authenticating = (async () => {
        const result = await request('POST', '/api/auth/login', {
          body: { username, password, rememberMe: false },
        });
        const cookies = result.cookies.filter(value => typeof value === 'string')
          .map(value => value.split(';')[0]).filter(value => /^(?:TOKEN|unifises)=.+/.test(value));
        if (!record(result.data) || typeof result.data.id !== 'string' || !cookies.length) {
          throw failure('authentication_failed');
        }
        session = { cookie: cookies.join('; '), expiresAt: now() + 5 * 60 * 1000 };
        return session.cookie;
      })().finally(() => { authenticating = null; });
    }
    return authenticating;
  }
  return {
    async read(operation) {
      if (!OPERATIONS[domain].includes(operation)) throw failure('unsupported_operation');
      const cookie = await authenticate();
      const paths = { health: 'stat/health', devices: 'stat/device', clients: 'stat/sta', networks: 'rest/networkconf' };
      const pathname = domain === 'network'
        ? `/proxy/network/api/s/${site}/${paths[operation]}` : '/proxy/protect/api/bootstrap';
      let response;
      try { response = await request('GET', pathname, { headers: { cookie } }); }
      catch (error) {
        session = null;
        throw error;
      }
      const data = domain === 'network'
        ? projectNetwork(operation, response.data) : projectProtect(operation, response.data, now());
      return { source: 'unifi-direct', domain, operation, observedAt: new Date(now()).toISOString(), data };
    },
  };
}
