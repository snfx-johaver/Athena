'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawnSync } = require('node:child_process');
const { generateInstall } = require('../scripts/athena-install');
const { generateModuleCompose, selection, iconBytes, ICON_SHA256 } = require('../scripts/athena-compose.cjs');
const { request, candidateSelection, reconcile, tick, dispatch } = require('../scripts/athena-module-deployment.cjs');
const { normalizeSelection } = require('../lib/productModules');

const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'athena-module-deployment-'));
const image = `sha256:${'a'.repeat(64)}`;
const modules = { version: 1, modules: { media: { installed: true, enabled: true } } };
const json = file => JSON.parse(fs.readFileSync(file, 'utf8'));
try {
  const root = path.join(temporary, 'core');
  generateInstall({ root, source: true, instance: 'fixture' });
  const base = json(path.join(root, 'compose.yaml'));
  assert.equal(base.name, 'athena-fixture');
  assert.deepEqual(Object.keys(base.services), ['app', 'db', 'redis']);
  assert.equal(fs.existsSync(path.join(root, 'dependencies')), false);
  assert.equal(fs.existsSync(path.join(root, 'native')), false);
  assert.deepEqual(json(path.join(root, 'state', 'config', 'module-selection.json')), { version: 1, modules: {} });
  const icon = iconBytes();
  assert.equal(require('node:crypto').createHash('sha256').update(icon).digest('hex'), ICON_SHA256);
  assert.deepEqual(fs.readFileSync(path.join(root, 'branding', 'athena-fox.png')), icon);
  for (const [role, service] of Object.entries(base.services)) {
    assert.equal(service.container_name, undefined);
    assert.equal(service.labels['org.athena.component'], role);
    assert.equal(service.labels['org.athena.instance'], 'fixture');
    assert.equal(service.labels['net.unraid.docker.icon'], `file://${path.join(root, 'branding', 'athena-fox.png').replace(/\\/g, '/')}`);
  }
  assert.doesNotMatch(JSON.stringify(base), /docker\.sock|\/library|\/models|nvidia|media-processor/i);
  assert.throws(() => selection({ version: 1, modules: { media: { installed: false, enabled: true } } }), /module state/);
  assert.throws(() => selection({ version: 1, modules: { invented: { installed: true, enabled: true } } }), /module IDs/);
  assert.throws(() => request({ id: 'b'.repeat(32), kind: 'module-compose', moduleId: 'media', action: 'install', command: 'anything' }), /bounded/);
  assert.throws(() => candidateSelection({ version: 1, modules: {} }, { moduleId: 'media', action: 'enable' }), /Install/);

  const common = { project: 'athena-fixture', iconPath: path.join(root, 'branding', 'athena-fox.png') };
  assert.deepEqual(generateModuleCompose({ ...common, modules }).compose.services, {}, 'Library-only Media does not deploy a worker');
  const selected = generateModuleCompose({ ...common, modules,
    media: { provision: ['radarr'] }, images: { radarr: `lscr.io/linuxserver/radarr@sha256:${'b'.repeat(64)}` } });
  assert.deepEqual(Object.keys(selected.compose.services), ['radarr']);
  assert.equal(selected.compose.services.radarr.ports, undefined);
  assert.equal(selected.compose.services.sonarr, undefined);
  assert.throws(() => generateModuleCompose({ ...common, modules,
    media: { provision: ['radarr'] }, images: { radarr: image } }), /immutable lscr/);
  assert.deepEqual(generateModuleCompose({ ...common, modules: { version: 1, modules: {} },
    media: { processing: true } }).compose.services, {}, 'Uninstall preserves configuration without provisioning dependencies');
  assert.throws(() => generateModuleCompose({ ...common, modules, media: { processing: true } }), /bounded operator/);

  const workerFile = path.join(root, 'worker.json');
  const library = path.join(temporary, 'library');
  const worker = { image, profile: 'cpu', roots: [{ provider: '/provider/movies', local: '/library/movies', host: library }],
    state: path.join(root, 'media-state'), scratch: '/scratch', hostScratch: path.join(root, 'scratch'),
    models: '/models', hostModels: path.join(root, 'models') };
  fs.writeFileSync(workerFile, JSON.stringify(worker));
  const operator = { config: { schemaVersion: 1,
    capabilities: { updates: false, events: true, hoststats: false, imageReports: false,
      media: true, kometa: false, moduleDeployment: true },
    provisioning: { config: path.join(root, 'module-deployment.json') },
    media: { config: workerFile, token: 'c'.repeat(64) } } };
  const deployment = { media: { processing: true, roots: [{ host: library, target: '/library/movies' }] },
    operator, images: { operator: image, 'media-processor': image } };
  const processing = generateModuleCompose({ ...common, modules, ...deployment });
  assert.deepEqual(Object.keys(processing.compose.services), ['operator']);
  assert.equal(processing.compose.services['media-processor'], undefined, 'Processor is ephemeral, never an idle Compose service');
  assert.equal(processing.compose.services.operator.pids_limit, 256);
  assert.equal(generateModuleCompose({ ...common, modules, ...deployment,
    operator: { ...operator, pidsLimit: 384 } }).compose.services.operator.pids_limit, 384);
  for (const pidsLimit of [64, 513, 256.5, '256', null]) {
    assert.throws(() => generateModuleCompose({ ...common, modules, ...deployment,
      operator: { ...operator, pidsLimit } }), /pidsLimit/);
  }
  assert.doesNotMatch(JSON.stringify(processing), /nvidia|reservations|NVIDIA/i);
  assert(processing.compose.services.operator.volumes.some(mount => mount.target === '/library/movies'));
  assert(!processing.compose.services.operator.volumes.some(mount => mount.target === '/library/series'));
  const disabledModules = { version: 1, modules: { media: { installed: true, enabled: false } } };
  const inactive = generateModuleCompose({ ...common, modules: disabledModules, ...deployment });
  assert.equal(inactive.operatorConfig.capabilities.media, true, 'Disabled installed Media retains inspection/cancellation');
  assert.deepEqual(inactive.operatorConfig.media, operator.config.media);
  assert(inactive.compose.services.operator.volumes.some(mount => mount.target === '/library/movies'));
  assert.equal(operator.config.capabilities.media, true, 'Generation cannot mutate trusted private inputs');
  const mediaOnlyOperator = structuredClone(operator);
  mediaOnlyOperator.config.capabilities = { media: true };
  assert.deepEqual(generateModuleCompose({ ...common, modules: { version: 1, modules: {} },
    ...deployment, operator: mediaOnlyOperator }).compose.services, {}, 'Uninstall removes an operator without other consumers');
  fs.writeFileSync(workerFile, JSON.stringify({ ...worker, profile: 'nvenc-1080-sdr' }));
  const gpu = generateModuleCompose({ ...common, modules, ...deployment });
  assert.equal(gpu.compose.services.operator.deploy.resources.reservations.devices[0].driver, 'nvidia');
  fs.writeFileSync(workerFile, JSON.stringify(worker));

  const browserRoot = path.join(temporary, 'browser');
  generateInstall({ root: browserRoot, source: true, deployment: {
    browserWorker: { baseUrl: 'http://model.fixture:8080/v1', model: 'fixture', token: 'f'.repeat(64) },
  } });
  const browser = json(path.join(browserRoot, 'compose.yaml'));
  assert.deepEqual(Object.keys(browser.services), ['app', 'db', 'redis', 'browser-worker']);
  assert.equal(browser.services['browser-worker'].ports, undefined);
  assert.equal(browser.services['browser-worker'].volumes, undefined);
  assert.deepEqual(browser.services['browser-worker'].cap_add, ['NET_ADMIN', 'SETPCAP', 'SETGID', 'SETUID']);
  assert.match(fs.readFileSync(path.join(browserRoot, 'state', 'secrets', 'runtime.env'), 'utf8'), /FROST_BROWSER_WORKER_CUTOVER_ENABLED=true/);
  assert(!JSON.stringify(browser).includes('model.fixture'), 'Private model endpoints stay outside Compose/image inputs');
  const processingRoot = path.join(temporary, 'processing');
  const privateDeployment = structuredClone(deployment);
  privateDeployment.operator.config.provisioning.config = path.join(processingRoot, 'module-deployment.json');
  privateDeployment.operator.workerConfig = { ...worker,
    state: path.join(processingRoot, 'media-state'), hostScratch: path.join(processingRoot, 'media-scratch'),
    hostModels: path.join(processingRoot, 'media-models') };
  generateInstall({ root: processingRoot, source: true, modules, deployment: privateDeployment, instance: 'processing' });
  const staged = json(path.join(processingRoot, 'deployment', 'worker.json'));
  assert.equal(staged.project, 'athena-processing');
  assert.equal(staged.icon, path.join(processingRoot, 'branding', 'athena-fox.png'));
  assert.equal(json(path.join(processingRoot, 'deployment', 'operator.json')).media.config, path.join(processingRoot, 'deployment', 'worker.json'));
  assert.deepEqual(json(workerFile), worker, 'Fresh staging never replaces the original private worker file');
  assert.equal(json(path.join(processingRoot, 'module-deployment.json')).operator.workerConfig, undefined);

  const calls = [];
  const config = { schemaVersion: 1, root, ...common, media: { provision: ['radarr'] },
    images: { radarr: `lscr.io/linuxserver/radarr@sha256:${'b'.repeat(64)}`, operator: image },
    database: { user: 'retained_user', name: 'retained_database' } };
  fs.writeFileSync(path.join(root, 'module-deployment.json'), JSON.stringify(config));
  const reviewed = json(path.join(root, 'compose-base.json'));
  reviewed.services.db.image = `registry.fixture/keeper@sha256:${'c'.repeat(64)}`;
  reviewed.services.redis.volumes = ['./redis-data:/data'];
  for (const file of ['compose-base.json', 'compose.yaml']) fs.writeFileSync(path.join(root, file), JSON.stringify(reviewed));
  const host = json(path.join(root, 'host.json'));
  const digest = file => require('node:crypto').createHash('sha256').update(fs.readFileSync(path.join(root, file))).digest('hex');
  fs.writeFileSync(path.join(root, 'host.json'), JSON.stringify({
    ...host, composeSha256: digest('compose.yaml'), moduleBaseSha256: digest('compose-base.json'),
  }));
  let current = normalizeSelection({ version: 1, modules: {
    media: { installed: true, enabled: false }, communication: { installed: true, enabled: true },
  } });
  const enabledSelection = candidateSelection(current, { moduleId: 'media', action: 'enable' });
  assert.equal(enabledSelection.modules.media.enabled, true);
  assert.deepEqual(enabledSelection.modules.communication, current.modules.communication,
    'Media activation accepts the complete saved selection without changing Communication');
  assert.deepEqual(enabledSelection.modules['home-automation'], current.modules['home-automation']);
  const run = args => {
    calls.push(args);
    if (args.includes('psql')) return JSON.stringify(current);
    return '';
  };
  const intent = { id: 'd'.repeat(32), kind: 'module-compose', moduleId: 'media', action: 'enable' };
  reconcile(config, intent, run);
  assert(json(path.join(root, 'compose.yaml')).services.radarr);
  assert.equal(json(path.join(root, 'compose.yaml')).services.db.image, reviewed.services.db.image, 'Existing database image/extensions are never replaced by the fresh recipe');
  assert.deepEqual(json(path.join(root, 'compose.yaml')).services.redis.volumes, ['./redis-data:/data']);
  assert(calls.some(args => args.includes('psql') && args.includes('retained_user') && args.includes('retained_database')));
  assert(calls.some(args => args.includes('up') && args.includes('radarr')));
  assert(!calls.some(args => args.includes('up') && args.includes('app')), 'Module provisioning never replaces core app/native services');
  current = modules;
  const retainedFile = path.join(root, 'dependencies', 'radarr', 'retained.json');
  fs.writeFileSync(retainedFile, 'preserved provider state');
  reconcile(config, { ...intent, action: 'uninstall' }, run);
  assert.equal(json(path.join(root, 'compose.yaml')).services.radarr, undefined);
  assert.equal(fs.readFileSync(retainedFile, 'utf8'), 'preserved provider state');
  assert(calls.some(args => args.includes('rm') && args.includes('radarr') && !args.includes('-v')));
  current = disabledModules;
  const previousCompose = fs.readFileSync(path.join(root, 'compose.yaml'));
  assert.throws(() => reconcile(config, intent, args => {
    if (args.includes('up')) throw new Error('Planted startup failure');
    return run(args);
  }), /Planted startup failure/);
  assert.deepEqual(fs.readFileSync(path.join(root, 'compose.yaml')), previousCompose, 'A startup failure restores the reviewed composition');
  assert(calls.some(args => args.includes('rm') && args.includes('radarr') && !args.includes('-v')), 'Rollback removes only introduced service containers');
  assert.equal(fs.readFileSync(retainedFile, 'utf8'), 'preserved provider state');

  const requestDir = path.join(root, 'requests', 'modules');
  const statusDir = path.join(root, 'status', 'modules');
  assert(fs.existsSync(requestDir) && fs.existsSync(statusDir));
  const record = path.join(requestDir, `${intent.id}.json`);
  fs.writeFileSync(record, JSON.stringify(intent));
  current = disabledModules;
  tick(path.join(root, 'module-deployment.json'), run);
  assert.equal(json(path.join(statusDir, `${intent.id}.json`)).status, 'succeeded');
  assert.equal(fs.existsSync(record), false);
  const before = calls.length;
  fs.writeFileSync(record, JSON.stringify(intent));
  tick(path.join(root, 'module-deployment.json'), run);
  assert.equal(calls.length, before, 'A duplicate receipt cannot execute twice');
  const uncertain = { ...intent, id: 'e'.repeat(32) };
  fs.writeFileSync(path.join(requestDir, `${uncertain.id}.json`), JSON.stringify(uncertain));
  fs.writeFileSync(path.join(statusDir, `${uncertain.id}.json`), JSON.stringify({ ...uncertain, status: 'running' }));
  tick(path.join(root, 'module-deployment.json'), run);
  assert.equal(calls.length, before);
  assert.match(json(path.join(statusDir, `${uncertain.id}.json`)).error, /UNKNOWN/);

  fs.writeFileSync(record, JSON.stringify(intent));
  const dispatchCalls = [];
  dispatch(path.join(root, 'module-deployment.json'), args => {
    dispatchCalls.push(args);
    if (args[0] === 'image') return image;
    if (args[0] === 'run') return 'f'.repeat(64);
    return '';
  });
  const launch = dispatchCalls.find(args => args[0] === 'run');
  assert(launch.includes('athena-fixture-module-deployment-1'));
  assert(launch.includes('none') && launch.includes('--read-only'));
  assert(launch.includes('type=bind,src=/var/run/docker.sock,dst=/var/run/docker.sock'));
  assert(launch.includes(`type=bind,src=${root},dst=${root}`));
  assert(!launch.some(arg => arg.includes('/library')));
  assert(launch.includes(image));
  assert(launch.includes('tick'));

  const cliModules = path.join(temporary, 'selection.json');
  fs.writeFileSync(cliModules, JSON.stringify({ version: 1, modules: { tubeqr: { installed: true, enabled: false } } }));
  const cliRoot = path.join(temporary, 'cli');
  const cli = spawnSync(process.execPath, [path.resolve(__dirname, '..', 'scripts', 'athena-install.js'),
    '--modules-file', cliModules, '--local', cliRoot, '19000', '--generate-only', '--instance', 'cli'], { encoding: 'utf8' });
  assert.equal(cli.status, 0, cli.stderr);
  assert.equal(json(path.join(cliRoot, 'state', 'config', 'module-selection.json')).modules.tubeqr.enabled, false);
  assert.deepEqual(Object.keys(json(path.join(cliRoot, 'compose.yaml')).services), ['app', 'db', 'redis']);
  console.log('Module deployment: selected-only recipes, inactive mounts, CPU isolation, exact icon, bounded provisioning, durable receipts and CLI passed.');
} finally {
  fs.rmSync(temporary, { recursive: true, force: true });
}
