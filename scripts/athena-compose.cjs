'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const SOURCE = path.resolve(__dirname, '..');
const ICON_SOURCE = 'public/images/athena-fox.png';
const ICON_SHA256 = '291cf84c1ab32a0625af9c9da61e524dedad0e4f5058101781382908e4326e89';
const MODULES = ['tubeqr', 'social', 'media', 'architecture', 'home-automation', 'communication'];
// Only upstream products with an existing Athena integration are provisionable.
const PROVIDERS = Object.freeze({
  radarr: { repository: 'lscr.io/linuxserver/radarr', port: 7878 },
  sonarr: { repository: 'lscr.io/linuxserver/sonarr', port: 8989 },
  bazarr: { repository: 'lscr.io/linuxserver/bazarr', port: 6767 },
  sabnzbd: { repository: 'lscr.io/linuxserver/sabnzbd', port: 8080 },
});

function object(value, keys, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value)
      || Object.keys(value).some(key => !keys.includes(key))) throw new Error(`Invalid ${label}`);
}

function selection(value = { version: 1, modules: {} }) {
  object(value, ['version', 'modules'], 'module selection');
  if (value.version !== 1) throw new Error('Unsupported module selection version');
  object(value.modules, MODULES, 'module IDs');
  for (const entry of Object.values(value.modules)) {
    object(entry, ['installed', 'enabled'], 'module state');
    if (typeof entry.installed !== 'boolean' || typeof entry.enabled !== 'boolean'
        || (entry.enabled && !entry.installed)) throw new Error('Invalid installed/enabled module state');
  }
  return structuredClone(value);
}

function projectName(instance) {
  if (typeof instance !== 'string' || !/^[a-z0-9][a-z0-9-]{0,32}$/.test(instance)) {
    throw new Error('Instance must be a lowercase name of at most 33 letters, digits or hyphens');
  }
  return `athena-${instance}`;
}

function labels(project, role, iconPath) {
  if (!/^athena-[a-z0-9][a-z0-9-]{0,32}$/.test(project) || !/^[a-z][a-z0-9-]*$/.test(role)) {
    throw new Error('Invalid Athena project/service role');
  }
  if (typeof iconPath !== 'string' || !path.isAbsolute(iconPath) || !iconPath.endsWith('.png')
      || /[\r\n\0$]/.test(iconPath)) throw new Error('Icon must be an absolute local PNG path');
  return {
    'org.athena.product': 'athena',
    'org.athena.instance': project.slice(7),
    'org.athena.component': role,
    'org.athena.icon.source': ICON_SOURCE,
    'org.athena.icon.sha256': ICON_SHA256,
    'net.unraid.docker.icon': `file://${iconPath.replace(/\\/g, '/')}`,
  };
}

function containerArgs(project, role, iconPath) {
  return ['--name', `${project}-${role}-1`,
    '--label', `com.docker.compose.project=${project}`,
    '--label', `com.docker.compose.service=${role}`,
    ...Object.entries(labels(project, role, iconPath)).flatMap(([key, value]) => ['--label', `${key}=${value}`])];
}

function iconBytes(source = SOURCE) {
  const file = path.join(source, ...ICON_SOURCE.split('/'));
  const bytes = fs.readFileSync(file);
  if (!fs.lstatSync(file).isFile() || fs.realpathSync(file) !== file
      || crypto.createHash('sha256').update(bytes).digest('hex') !== ICON_SHA256
      || !bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))
      || bytes.readUInt32BE(16) !== 256 || bytes.readUInt32BE(20) !== 256
      || bytes[24] !== 8 || bytes[25] !== 6) throw new Error('Expected the verified 256x256 RGBA Athena fox PNG');
  return bytes;
}

function installIcon(target, source = SOURCE) {
  const bytes = iconBytes(source);
  fs.mkdirSync(path.dirname(target), { recursive: true, mode: 0o755 });
  if (fs.existsSync(target)) {
    if (!fs.lstatSync(target).isFile() || fs.lstatSync(target).isSymbolicLink()
        || !fs.readFileSync(target).equals(bytes)) throw new Error('Existing icon differs; explicit operator replacement required');
  } else fs.writeFileSync(target, bytes, { flag: 'wx', mode: 0o644 });
  fs.chmodSync(target, 0o644);
  if (!fs.readFileSync(target).equals(bytes)) throw new Error('Installed icon readback failed');
}

function immutableImage(value, repository) {
  if (typeof value !== 'string' || !(repository
    ? new RegExp(`^${repository.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}@sha256:[a-f0-9]{64}$`)
    : /^(?:sha256:[a-f0-9]{64}|[a-z0-9][a-z0-9./:_-]*@sha256:[a-f0-9]{64})$/).test(value)) {
    throw new Error(`Select a qualified immutable ${repository || 'repository-owned'} image`);
  }
  return value;
}

function privatePath(value, label) {
  if (typeof value !== 'string' || !path.isAbsolute(value) || /[\r\n\0$,]/.test(value)) {
    throw new Error(`${label} must be an explicit absolute private path`);
  }
  return value;
}

function bind(source, target, readOnly = false) {
  return { type: 'bind', source, target, read_only: readOnly, bind: { create_host_path: false } };
}

function browserRecipe(config, image, source) {
  object(config, ['baseUrl', 'model', 'token', 'apiKey'], 'isolated Browser configuration');
  const endpoint = new URL(config.baseUrl);
  if (!['http:', 'https:'].includes(endpoint.protocol) || endpoint.username || endpoint.password
      || endpoint.search || endpoint.hash) throw new Error('Select an explicit existing Browser model endpoint');
  if (!/^[a-f0-9]{64}$/.test(config.token) || typeof config.model !== 'string' || !config.model
      || [config.model, config.apiKey || '', config.baseUrl].some(value => typeof value !== 'string' || /[\r\n\0]/.test(value))) {
    throw new Error('Select a Browser model and dedicated private token');
  }
  const env = Object.entries({
    BROWSER_LLM_BASE_URL: config.baseUrl, BROWSER_LLM_MODEL: config.model,
    BROWSER_WORKER_TOKEN: config.token, BROWSER_LLM_API_KEY: config.apiKey || '',
  }).map(([key, value]) => `${key}=${JSON.stringify(value).replace(/\$/g, '$$$$')}`).join('\n') + '\n';
  return {
    env,
    service: {
      image, ...(source ? { build: { context: SOURCE, dockerfile: 'browser-worker/Dockerfile' } } : {}),
      restart: 'unless-stopped', env_file: ['./state/secrets/browser.env'],
      environment: { NODE_ENV: 'production', PORT: '3210' }, networks: ['application'],
      read_only: true, tmpfs: ['/tmp:size=512m,mode=1777', '/home/pwuser/.cache:size=64m,mode=0700,uid=1000,gid=1000'],
      shm_size: '1gb', pids_limit: 256, mem_limit: '2g', stop_grace_period: '30s',
      cap_drop: ['ALL'], cap_add: ['NET_ADMIN', 'SETPCAP', 'SETGID', 'SETUID'],
      security_opt: ['no-new-privileges:true'],
      healthcheck: { test: ['CMD', 'node', '-e',
        "fetch('http://127.0.0.1:3210/health').then(r=>{if(!r.ok)process.exit(1)}).catch(()=>process.exit(1))"],
      interval: '20s', timeout: '5s', retries: 3 },
    },
  };
}

function generateModuleCompose({ project, modules, media = {}, operator, images = {}, iconPath }) {
  const selected = selection(modules);
  object(media, ['processing', 'kometa', 'provision', 'roots', 'downloads'], 'Media deployment configuration');
  for (const key of ['processing', 'kometa']) {
    if (media[key] !== undefined && typeof media[key] !== 'boolean') throw new Error(`Invalid Media ${key} selection`);
  }
  const provision = media.provision || [];
  if (!Array.isArray(provision) || new Set(provision).size !== provision.length
      || provision.some(id => !Object.hasOwn(PROVIDERS, id))) throw new Error('Select supported Media provider recipes');
  const installed = selected.modules.media?.installed === true;
  const roots = media.roots || [];
  if (!Array.isArray(roots) || roots.length > 16) throw new Error('Select at most 16 explicit Media roots');
  for (const root of roots) {
    object(root, ['host', 'target'], 'Media root');
    privatePath(root.host, 'Media root');
    if (typeof root.target !== 'string' || !/^\/library\/[a-z][a-z0-9-]{0,40}$/.test(root.target)) {
      throw new Error('Media mount targets must be named /library/<role>');
    }
  }
  if (new Set(roots.map(root => root.target)).size !== roots.length) throw new Error('Duplicate Media mount target');
  const services = {};
  let operatorConfig;
  let gpuSelected = false;
  const enabled = installed && selected.modules.media.enabled;
  const needsOperator = (installed && media.processing) || (enabled && media.kometa);
  if (needsOperator && !operator) throw new Error('Selected processing/Kometa requires the shared bounded operator');
  if (operator) {
    object(operator, ['config', 'workerConfig', 'pidsLimit'], 'operator recipe');
    object(operator.config, ['schemaVersion', 'capabilities', 'updates', 'telemetry', 'kometa', 'media', 'provisioning'], 'operator configuration');
    operatorConfig = structuredClone(operator.config);
    if (operatorConfig.schemaVersion !== 1) throw new Error('Unsupported operator configuration version');
    object(operatorConfig.capabilities, ['updates', 'events', 'hoststats', 'imageReports', 'kometa', 'media', 'moduleDeployment'], 'operator capabilities');
    if (Object.values(operatorConfig.capabilities).some(value => typeof value !== 'boolean')) throw new Error('Invalid operator capabilities');
    operatorConfig.capabilities.media = Boolean(installed && media.processing);
    operatorConfig.capabilities.kometa = Boolean(enabled && media.kometa);
    const mounts = [];
    const caps = operatorConfig.capabilities;
    if (caps.updates || caps.moduleDeployment) {
      const configFile = caps.updates ? operatorConfig.updates?.hostConfig : operatorConfig.provisioning?.config;
      privatePath(configFile, 'Host configuration');
      // The trusted executor uses host paths in Compose and Docker bind mounts.
      const hostRoot = path.dirname(configFile);
      mounts.push(bind(hostRoot, hostRoot));
    }
    if (caps.hoststats) {
      if (operatorConfig.telemetry?.meminfo !== '/host/proc/meminfo') throw new Error('Use the read-only host meminfo contract');
      mounts.push(bind('/proc/meminfo', '/host/proc/meminfo', true));
    }
    if (caps.kometa) {
      mounts.push(bind(privatePath(operatorConfig.kometa?.state, 'Kometa state'), operatorConfig.kometa.state));
      if (!operatorConfig.kometa.container || !operatorConfig.kometa.libraries) throw new Error('Kometa requires an explicit runtime target and libraries');
    } else delete operatorConfig.kometa;
    if (caps.media) {
      privatePath(operatorConfig.media?.config, 'Media worker configuration');
      if (!/^[a-f0-9]{64}$/.test(operatorConfig.media?.token)) throw new Error('Media requires its own private token');
      const worker = operator.workerConfig || JSON.parse(fs.readFileSync(operatorConfig.media.config, 'utf8'));
      if (!['cpu', 'nvenc-1080-sdr'].includes(worker.profile)) throw new Error('Select the CPU or explicit qualified NVIDIA worker profile');
      gpuSelected = worker.profile === 'nvenc-1080-sdr';
      if (worker.image !== immutableImage(images['media-processor'])) throw new Error('Media worker image must match the selected processor');
      if (!Array.isArray(worker.roots) || worker.roots.length !== roots.length
          || worker.roots.some(root => !roots.some(selectedRoot => selectedRoot.host === root.host && selectedRoot.target === root.local))) {
        throw new Error('Media worker roots must match the selected deployment roots');
      }
      for (const key of ['state', 'scratch', 'models', 'hostScratch', 'hostModels']) privatePath(worker[key], `Media ${key}`);
      mounts.push(bind(operatorConfig.media.config, operatorConfig.media.config, true),
        bind(worker.state, worker.state), bind(worker.hostScratch, worker.scratch),
        bind(worker.hostModels, worker.models, true));
    } else delete operatorConfig.media;
    const pidsLimit = operator.pidsLimit === undefined ? (caps.media ? 256 : 128) : operator.pidsLimit;
    if (!Number.isInteger(pidsLimit) || pidsLimit < 128 || pidsLimit > 512) {
      throw new Error('Operator pidsLimit must be an integer from 128 to 512');
    }
    if (Object.values(caps).some(Boolean)) services.operator = {
      image: immutableImage(images.operator),
      restart: 'unless-stopped', init: true, stop_grace_period: '30s',
      environment: { ATHENA_OPERATOR_CONFIG: '/config/operator.json' },
      volumes: ['./deployment/operator.json:/config/operator.json:ro',
        bind('/var/run/docker.sock', '/var/run/docker.sock'), ...mounts],
      networks: ['application'], read_only: true, tmpfs: ['/tmp:size=64m,noexec,nosuid'],
      cap_drop: ['ALL'], cap_add: [
        ...((needsOperator && media.processing) || caps.moduleDeployment ? ['CHOWN'] : []),
        ...(caps.updates || caps.moduleDeployment || caps.kometa || caps.media ? ['DAC_OVERRIDE'] : []),
      ],
      security_opt: ['no-new-privileges:true'], pids_limit: pidsLimit, mem_limit: '512m',
    };
    else operatorConfig = undefined;
    if (gpuSelected) {
      services.operator.environment.NVIDIA_DRIVER_CAPABILITIES = 'utility';
      services.operator.deploy = { resources: { reservations: { devices: [
        { driver: 'nvidia', count: 1, capabilities: ['utility'] },
      ] } } };
    }
    if (installed && media.processing) {
      immutableImage(images['media-processor']);
      if (!roots.length) throw new Error('Processing requires explicit library roots');
      // The trusted worker config owns host/container path identity and scratch.
      // Only selected roots are granted; the app/Gateway receive none.
      services.operator.volumes.push(...roots.map(root => bind(root.host, root.target)));
    }
  }
  if (enabled) {
    for (const id of provision) {
      const recipe = PROVIDERS[id];
      services[id] = {
        image: immutableImage(images[id], recipe.repository),
        restart: 'unless-stopped', networks: ['application'],
        volumes: [`./dependencies/${id}:/config`,
          ...(id === 'sabnzbd' ? [] : roots.map(root => bind(root.host, root.target)))],
        security_opt: ['no-new-privileges:true'],
      };
      if (media.downloads && ['radarr', 'sonarr', 'sabnzbd'].includes(id)) {
        services[id].volumes.push(bind(privatePath(media.downloads, 'Downloads'), '/downloads'));
      }
    }
  }
  for (const [role, service] of Object.entries(services)) {
    service.labels = labels(project, role, iconPath);
    service.logging = { driver: 'json-file', options: { 'max-size': '5m', 'max-file': '2' } };
  }
  return { compose: { name: project, services }, operatorConfig };
}

module.exports = { SOURCE, ICON_SOURCE, ICON_SHA256, MODULES, PROVIDERS, selection, projectName,
  labels, containerArgs, iconBytes, installIcon, immutableImage, privatePath, bind, browserRecipe, generateModuleCompose };
