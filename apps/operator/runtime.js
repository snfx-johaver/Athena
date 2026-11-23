'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');

const ROOT = path.resolve(__dirname, '../..');
const NAME = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/;
function configuration(value) {
  if (!value || value.schemaVersion !== 1 || !value.capabilities
      || Object.keys(value).some(key => !['schemaVersion', 'capabilities', 'updates', 'telemetry', 'kometa', 'media', 'provisioning'].includes(key))
      || Object.keys(value.capabilities).some(key => !['updates', 'events', 'hoststats', 'imageReports', 'kometa', 'media', 'moduleDeployment'].includes(key))
      || Object.values(value.capabilities).some(flag => typeof flag !== 'boolean')) {
    throw new Error('Invalid private operator configuration');
  }
  const absolute = file => typeof file === 'string' && path.isAbsolute(file);
  const selected = value.capabilities;
  if (selected.updates && !absolute(value.updates?.hostConfig)) throw new Error('Updates need a private hostConfig');
  if (selected.moduleDeployment && !absolute(value.provisioning?.config)) throw new Error('Module deployment needs a private config');
  if (selected.kometa && (!absolute(value.kometa?.state) || !NAME.test(value.kometa?.container || '')
      || !/^[A-Za-z0-9][A-Za-z0-9 _.-]{0,127}$/.test(value.kometa?.libraries || ''))) {
    throw new Error('Kometa needs private state, container and libraries');
  }
  if (selected.media && (!absolute(value.media?.config) || !/^[a-f0-9]{64}$/.test(value.media?.token || ''))) {
    throw new Error('Media needs private config and token');
  }
  if (selected.hoststats && !absolute(value.telemetry?.meminfo)) throw new Error('Hoststats need a host meminfo file');
  if (value.telemetry?.host !== undefined && !NAME.test(value.telemetry.host)) throw new Error('Invalid telemetry host label');
  if (selected.imageReports && (!Array.isArray(value.telemetry?.containers) || !value.telemetry.containers.length
      || value.telemetry.containers.length > 128 || !value.telemetry.containers.every(name => NAME.test(name)))) {
    throw new Error('Image reports need explicitly selected container names');
  }
  return value;
}

function lanes(config, configFile) {
  const selected = config.capabilities, result = [];
  if (selected.updates) result.push({ id: 'updates', entry: path.join(__dirname, 'updates.js'), args: [config.updates.hostConfig] });
  if (selected.moduleDeployment) result.push({ id: 'moduleDeployment', entry: path.join(__dirname, 'provisioning.js'), args: [config.provisioning.config] });
  if (selected.events || selected.hoststats || selected.imageReports) {
    result.push({ id: 'telemetry', entry: path.join(__dirname, 'telemetry.js'), args: [configFile] });
  }
  if (selected.kometa) result.push({ id: 'kometa', entry: path.join(ROOT, 'apps/kometa-runner/runner.js'), args: [],
    env: { KOMETA_JOB_DIR: config.kometa.state, KOMETA_CONTAINER: config.kometa.container,
      KOMETA_LIBRARIES: config.kometa.libraries } });
  if (selected.kometa) result[result.length - 1].env.KOMETA_REMOTE_CONTROL = 'true';
  if (selected.media) result.push({ id: 'media', entry: path.join(ROOT, 'apps/media-worker/runner.js'), args: [],
    env: { MEDIA_WORKER_CONFIG: config.media.config, MEDIA_WORKER_TOKEN: config.media.token, MEDIA_REQUIRE_ENABLE: 'true' } });
  return result;
}

function supervise(config, configFile, { launch = spawn, retryMs = 5000, graceMs = 25000, log = console.error } = {}) {
  const children = new Map(), retries = new Set();
  let stopping = false;
  function start(lane) {
    const child = launch(process.execPath, [lane.entry, ...lane.args], {
      shell: false, stdio: 'inherit', env: { ...process.env, ...lane.env },
    });
    children.set(lane.id, child);
    child.on('error', error => log(`Operator ${lane.id} launch failed: ${error.message}`));
    child.once('close', (code, signal) => {
      children.delete(lane.id);
      if (stopping) return;
      log(`Operator ${lane.id} exited (${code ?? signal}); restarting selected lane`);
      const timer = setTimeout(() => { retries.delete(timer); if (!stopping) start(lane); }, retryMs);
      retries.add(timer);
    });
  }
  for (const lane of lanes(configuration(config), configFile)) start(lane);
  let shutdown;
  return {
    children,
    stop() {
      if (shutdown) return shutdown;
      stopping = true;
      for (const timer of retries) clearTimeout(timer);
      retries.clear();
      shutdown = Promise.all([...children.values()].map(child => new Promise(resolve => {
        const timer = setTimeout(() => child.kill('SIGKILL'), graceMs);
        child.once('close', () => { clearTimeout(timer); resolve(); });
        child.kill('SIGTERM');
      })));
      return shutdown;
    },
  };
}

if (require.main === module) {
  try {
    const file = process.env.ATHENA_OPERATOR_CONFIG || '/config/operator.json';
    const controller = supervise(JSON.parse(fs.readFileSync(file, 'utf8')), file);
    for (const signal of ['SIGTERM', 'SIGINT']) process.once(signal, () => {
      controller.stop().catch(error => { console.error(error.message); process.exitCode = 1; });
    });
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
module.exports = { configuration, lanes, supervise };
