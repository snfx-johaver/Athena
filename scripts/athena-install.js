#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { fetchRelease, trustFromEnv } = require('../lib/platformRelease');
const { atomicJson } = require('../lib/updateSpool');
const { initialSiteContent } = require('../lib/initialSiteContent');
const { command } = require('./athena-host');
const { selection, projectName, generateModuleCompose, labels, containerArgs, iconBytes, installIcon,
  browserRecipe, immutableImage, privatePath } = require('./athena-compose.cjs');

function generateInstall({ root, trust, release, port = 9900, source = false,
  initialAdminPassword = process.env.INITIAL_ADMIN_PASSWORD, withFrost = false, haassistSettings,
  frostModel = process.env.FROST_MODEL, modules, deployment = {}, instance,
  iconPath = path.join(root, 'branding', 'athena-fox.png') }) {
  if (initialAdminPassword !== undefined && (typeof initialAdminPassword !== 'string'
    || initialAdminPassword.length < 8 || Buffer.byteLength(initialAdminPassword, 'utf8') > 72
    || /[\r\n\0]/.test(initialAdminPassword))) throw new Error('Initial admin password must be 8-72 UTF-8 bytes without line breaks or NUL');
  if (!path.isAbsolute(root) || !Number.isInteger(port) || port < 1024 || port > 65535) {
    throw new Error('Absolute install root and unprivileged TCP port required');
  }
  if (source ? (trust || release) : (!trust || !release)) {
    throw new Error('Choose a local source build OR a trusted signed release');
  }
  let parent = path.resolve(root);
  while (!fs.existsSync(parent)) parent = path.dirname(parent);
  const resolved = path.join(fs.realpathSync(parent), path.relative(parent, path.resolve(root)));
  const relative = path.relative(fs.realpathSync(path.resolve(__dirname, '..')), resolved);
  if (!relative || (!path.isAbsolute(relative) && relative !== '..' && !relative.startsWith(`..${path.sep}`))) {
    throw new Error('Install root must be outside the source checkout to keep private state out of Git/build contexts');
  }
  if (withFrost) {
    if (!source) throw new Error('Frost packaging requires --local source installation; signed releases manage only the app');
    const frostInstaller = require('./frost-install.cjs');
    frostInstaller.validateFrostModel(frostModel);
    frostInstaller.validateHaassistSettings(haassistSettings);
    frostInstaller.runtimeSources();
  } else if (haassistSettings !== undefined) {
    throw new Error('HA Assist settings require --with-frost');
  }
  const selected = selection(modules);
  const project = projectName(instance || crypto.createHash('sha256').update(path.resolve(root)).digest('hex').slice(0, 12));
  labels(project, 'app', iconPath);
  if (!deployment || typeof deployment !== 'object' || Array.isArray(deployment)
      || Object.keys(deployment).some(key => !['media', 'operator', 'images', 'browserWorker'].includes(key))) throw new Error('Invalid private deployment recipes');
  deployment = structuredClone(deployment);
  const browser = deployment.browserWorker ? browserRecipe(deployment.browserWorker,
    source ? `athena-browser:${require('../package.json').version}` : immutableImage(deployment.images?.['browser-worker']), source) : undefined;
  delete deployment.browserWorker;
  let workerConfig;
  if (deployment.operator?.config?.media) {
    workerConfig = deployment.operator.workerConfig
      || JSON.parse(fs.readFileSync(deployment.operator.config.media.config, 'utf8'));
    workerConfig = { ...workerConfig, project, icon: iconPath };
    for (const key of ['state', 'hostScratch', 'hostModels']) privatePath(workerConfig[key], `Media ${key}`);
    deployment.operator.config.media.config = path.join(root, 'deployment', 'worker.json');
    deployment.operator.workerConfig = workerConfig;
  }
  const generated = generateModuleCompose({ project, modules: selected, ...deployment, iconPath });
  iconBytes();
  if (fs.existsSync(root) && fs.readdirSync(root).length) throw new Error('Install target must be empty; existing deployments are never overwritten');
  fs.mkdirSync(root, { recursive: true, mode: 0o700 });
  for (const dir of ['state', 'state/data', 'state/uploads', 'state/config', 'state/custom', 'state/secrets',
    'database', 'requests', 'requests/modules', 'status', 'status/modules', 'recovery', 'deployment']) {
    fs.mkdirSync(path.join(root, dir), { mode: dir.startsWith('status') ? 0o755 : 0o700 });
  }
  // The non-root app reads this host-owned bind mount even when the installer uses umask 077.
  fs.chmodSync(path.join(root, 'status'), 0o755);
  const secret = () => crypto.randomBytes(32).toString('hex');
  const password = secret();
  const frostPassword = withFrost ? secret() : undefined;
  const presentationToken = withFrost ? secret() : undefined;
  const adminPassword = initialAdminPassword
    ? JSON.stringify(initialAdminPassword).replace(/\$/g, '$$$$') : secret();
  const runtimeEnv = [
    'NODE_ENV=production', 'PORT=3000', 'PG_HOST=db', 'PG_PORT=5432',
    'PG_DATABASE=athena', 'PG_USER=athena', `PG_PASSWORD=${password}`,
    `SESSION_SECRET=${secret()}`, 'SESSION_COOKIE_SECURE=false', 'INITIAL_ADMIN_USERNAME=admin', `INITIAL_ADMIN_PASSWORD=${adminPassword}`,
    'REDIS_HOST=redis', 'REDIS_PORT=6379', 'ATHENA_INSTANCE_MODE=clean',
    ...(!source ? [
      `ATHENA_RELEASE_URL=${trust.url}`, `ATHENA_RELEASE_REPOSITORY=${trust.repository}`,
      'ATHENA_RELEASE_PUBLIC_KEY_FILE=/etc/athena/release-public.pem',
      ...(trust.githubTokenFile ? ['ATHENA_RELEASE_GITHUB_TOKEN_FILE=/etc/athena/release-github-token'] : []),
    ] : []),
    'ATHENA_UPDATE_REQUEST_DIR=/run/athena/requests', 'ATHENA_UPDATE_STATUS_DIR=/run/athena/status',
    ...(withFrost ? ['OPENCLAW_GATEWAY_URL=ws://gateway:18789/', `OPENCLAW_GATEWAY_PASSWORD=${frostPassword}`,
      'SNFX_NATIVE_AGENT_MODE_ENABLED=true', `FROST_INGEST_TOKEN=${presentationToken}`] : []),
    ...(browser ? ['BROWSER_WORKER_URL=http://browser-worker:3210',
      `BROWSER_WORKER_TOKEN=${/^BROWSER_WORKER_TOKEN=(.+)$/m.exec(browser.env)[1]}`,
      'FROST_BROWSER_WORKER_CUTOVER_ENABLED=true'] : []),
    `ALLOWED_ORIGINS=http://localhost:${port}`, '',
  ].join('\n');
  fs.writeFileSync(path.join(root, 'state', 'secrets', 'runtime.env'), runtimeEnv, { flag: 'wx', mode: 0o600 });
  fs.writeFileSync(path.join(root, 'state', 'secrets', 'database.env'),
    `POSTGRES_DB=athena\nPOSTGRES_USER=athena\nPOSTGRES_PASSWORD=${password}\n`, { flag: 'wx', mode: 0o600 });
  atomicJson(path.join(root, 'state', 'data', 'content.json'), initialSiteContent());
  // The checked-in default is the single topology for source and managed release installations.
  const compose = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'docker-compose.yml'), 'utf8'));
  compose.name = project;
  compose.services.app.ports = [`127.0.0.1:${port}:3000`];
  if (source) {
    compose.services.app.build = path.join(__dirname, '..');
    compose.services.app.image = `athena-local:${require('../package.json').version}`;
  } else {
    delete compose.services.app.build;
    compose.services.app.image = release.image;
    fs.writeFileSync(path.join(root, 'release-public.pem'), trust.publicKey, { flag: 'wx', mode: 0o644 });
    fs.chmodSync(path.join(root, 'release-public.pem'), 0o644);
    compose.services.app.volumes.push('./release-public.pem:/etc/athena/release-public.pem:ro');
    if (trust.githubTokenFile) {
      const tokenFile = path.join(root, 'state', 'secrets', 'release-github-token');
      fs.copyFileSync(trust.githubTokenFile, tokenFile, fs.constants.COPYFILE_EXCL);
      fs.chmodSync(tokenFile, 0o444);
      compose.services.app.volumes.push('./state/secrets/release-github-token:/etc/athena/release-github-token:ro');
    }
  }
  if (withFrost) {
    fs.writeFileSync(path.join(root, 'state', 'secrets', 'native.env'),
      `SNFX_FROST_INGEST_TOKEN=${presentationToken}\n`, { flag: 'wx', mode: 0o600 });
    compose.services.gateway = require('./frost-install.cjs').prepareFrost(root, {
      model: frostModel, password: frostPassword, haassistSettings,
    });
    compose.services.gateway.container_name = `${project}-openclaw-1`;
    compose.services.app.depends_on.gateway = { condition: 'service_healthy' };
  }
  if (browser) {
    fs.writeFileSync(path.join(root, 'state', 'secrets', 'browser.env'), browser.env, { flag: 'wx', mode: 0o600 });
    compose.services['browser-worker'] = browser.service;
    compose.services.app.depends_on['browser-worker'] = { condition: 'service_healthy' };
  }
  for (const [role, service] of Object.entries(compose.services)) service.labels = labels(project, role, iconPath);
  atomicJson(path.join(root, 'compose-base.json'), compose);
  Object.assign(compose.services, generated.compose.services);
  for (const id of Object.keys(generated.compose.services)) {
    if (['radarr', 'sonarr', 'bazarr', 'sabnzbd'].includes(id)) {
      fs.mkdirSync(path.join(root, 'dependencies', id), { recursive: true, mode: 0o700 });
    }
  }
  installIcon(iconPath);
  if (workerConfig) {
    atomicJson(path.join(root, 'deployment', 'worker.json'), workerConfig);
    delete deployment.operator.workerConfig;
    for (const directory of selected.modules.media?.installed && deployment.media?.processing
      ? [workerConfig.state, workerConfig.hostScratch, workerConfig.hostModels] : []) {
      const relativeDirectory = path.relative(root, directory);
      if (relativeDirectory && !relativeDirectory.startsWith('..') && !path.isAbsolute(relativeDirectory)) {
        fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
      }
    }
  }
  atomicJson(path.join(root, 'state', 'config', 'module-selection.json'), selected);
  if (generated.operatorConfig) atomicJson(path.join(root, 'deployment', 'operator.json'), generated.operatorConfig);
  atomicJson(path.join(root, 'module-deployment.json'), { schemaVersion: 1, root, project, iconPath, ...deployment });
  atomicJson(path.join(root, 'deployment', 'manifest.json'), {
    schemaVersion: 1, modules: selected, project,
    services: Object.fromEntries(Object.entries(compose.services).map(([role, service]) => [role, { image: service.image, lifecycle: role === 'app' ? 'managed-app' : 'operator-owned' }])),
    ...(deployment.images?.['media-processor'] && selected.modules.media?.installed && deployment.media?.processing
      ? { processor: { image: deployment.images['media-processor'], lifecycle: 'ephemeral' } } : {}),
  });
  const composeText = JSON.stringify(compose, null, 2) + '\n';
  fs.writeFileSync(path.join(root, 'compose.yaml'), composeText, { flag: 'wx', mode: 0o600 });
  atomicJson(path.join(root, 'active-image.json'), { services: { app: { image: compose.services.app.image } } });
  atomicJson(path.join(root, 'host.json'), {
    root, project, port, ...(!source ? { manifestUrl: trust.url, repository: trust.repository,
      ...(trust.githubTokenFile ? { githubTokenFile: path.join(root, 'state', 'secrets', 'release-github-token') } : {}) } : {}),
    composeSha256: crypto.createHash('sha256').update(composeText).digest('hex'),
    moduleBaseSha256: crypto.createHash('sha256').update(fs.readFileSync(path.join(root, 'compose-base.json'))).digest('hex'),
  });
}

async function main() {
  const args = process.argv.slice(2);
  const options = {};
  for (let i = 0; i < args.length;) {
    if (['--with-frost', '--modules-file', '--deployment-file', '--haassist-settings-file',
      '--instance', '--icon-path'].includes(args[i])) {
      const flag = args.splice(i, 1)[0];
      if (Object.hasOwn(options, flag)) throw new Error(`Duplicate installer option ${flag}`);
      options[flag] = flag === '--with-frost' ? true : args.splice(i, 1)[0];
      if (!options[flag] || (typeof options[flag] === 'string' && options[flag].startsWith('--'))) throw new Error(`Missing value for ${flag}`);
    } else i++;
  }
  const withFrost = options['--with-frost'] === true;
  const source = args[0] === '--local';
  if (withFrost && !source) throw new Error('Frost packaging requires --local source installation; signed releases manage only the app');
  const [root, url, repository, keyFile, portArg, mode] = source
    ? [args[1], null, null, null, args[2], args[3]] : args;
  if (!root || (!source && (!url || !repository || !keyFile)) || !['--generate-only', '--start'].includes(mode)) {
    throw new Error('Usage: athena-install.js --local ABSOLUTE_EMPTY_ROOT PORT --generate-only|--start [--with-frost --haassist-settings-file PRIVATE_JSON] [--instance NAME] [--modules-file PRIVATE_JSON] [--deployment-file PRIVATE_JSON] [--icon-path ABSOLUTE_PNG]; or ABSOLUTE_EMPTY_ROOT HTTPS_MANIFEST_URL IMAGE_REPOSITORY PUBLIC_KEY_FILE PORT --generate-only|--start');
  }
  if (mode === '--start' && process.platform !== 'linux') throw new Error('Starting installations requires Linux Docker Compose');
  const trust = source ? undefined : trustFromEnv({ ATHENA_RELEASE_URL: url, ATHENA_RELEASE_REPOSITORY: repository,
    ATHENA_RELEASE_PUBLIC_KEY_FILE: keyFile, ATHENA_RELEASE_GITHUB_TOKEN_FILE: process.env.ATHENA_RELEASE_GITHUB_TOKEN_FILE });
  const release = source ? undefined : await fetchRelease(trust);
  const readOption = flag => options[flag] ? JSON.parse(fs.readFileSync(options[flag], 'utf8')) : undefined;
  generateInstall({ root, trust, release, source, port: Number(portArg), withFrost,
    modules: readOption('--modules-file'), deployment: readOption('--deployment-file'),
    haassistSettings: readOption('--haassist-settings-file'),
    instance: options['--instance'], ...(options['--icon-path'] ? { iconPath: options['--icon-path'] } : {}) });
  if (mode === '--generate-only') {
    console.log('Installation artifacts generated; nothing started. Secrets are in state/secrets (not printed).');
    return;
  }
  const { readJson } = require('../lib/updateSpool');
  const config = readJson(path.join(root, 'host.json'));
  const composeArgs = ['compose', '--project-name', config.project, '--project-directory', root,
    '-f', path.join(root, 'compose.yaml'), '-f', path.join(root, 'active-image.json')];
  const compose = (...params) => command('docker', [...composeArgs, ...params]);
  let image = source ? `athena-local:${require('../package.json').version}` : release.image;
  const expectedVersion = source ? require('../package.json').version : release.version;
  if (source) command('docker', [...composeArgs, 'build', '--quiet', 'app'], { timeout: 1200000, capture: false });
  else if (release.schemaVersion === 2) {
    const archive = require('../lib/platformReleaseArchive');
    await archive.prepareReleaseImage({ ...trust, root }, release, command);
    image = archive.releaseImageId(release, command);
    atomicJson(path.join(root, 'active-image.json'), { services: { app: { image } } });
  }
  else command('docker', ['pull', image]);
  if (withFrost) {
    const nativeImage = require('./frost-install.cjs').NATIVE_IMAGE;
    command('docker', ['pull', nativeImage], { timeout: 1200000, capture: false });
    const probe = containerArgs(config.project, 'gateway-probe', options['--icon-path'] || path.join(root, 'branding', 'athena-fox.png'));
    const nativeUid = Number(command('docker', ['run', '--rm', ...probe, '--network', 'none', '--entrypoint', 'id', nativeImage, '-u']));
    const nativeGid = Number(command('docker', ['run', '--rm', ...probe, '--network', 'none', '--entrypoint', 'id', nativeImage, '-g']));
    if (!Number.isInteger(nativeUid) || nativeUid <= 0 || !Number.isInteger(nativeGid) || nativeGid <= 0) {
      throw new Error('Frost image must have a non-root runtime user');
    }
    const nativeRoot = path.join(root, 'native', 'state');
    for (const relative of ['', 'workspace', 'openclaw.json',
      ...require('./frost-install.cjs').GUIDANCE.map(name => path.join('workspace', name))]) {
      fs.chownSync(path.join(nativeRoot, relative), nativeUid, nativeGid);
    }
    compose('run', '--rm', '--name', `${config.project}-gateway-config-1`, '--no-deps', 'gateway', 'config', 'validate');
  }
  const probe = containerArgs(config.project, 'app-probe', options['--icon-path'] || path.join(root, 'branding', 'athena-fox.png'));
  const imageVersion = command('docker', ['run', '--rm', '--network', 'none', '--entrypoint', 'node',
    ...probe, image, '-p', "require('/app/package.json').version"]);
  if (imageVersion !== expectedVersion) throw new Error('Image version does not match selected source/release');
  const uid = Number(command('docker', ['run', '--rm', ...probe, '--network', 'none', '--entrypoint', 'id', image, '-u']));
  const gid = Number(command('docker', ['run', '--rm', ...probe, '--network', 'none', '--entrypoint', 'id', image, '-g']));
  if (!Number.isInteger(uid) || uid <= 0 || !Number.isInteger(gid) || gid <= 0) throw new Error('Image must have a non-root runtime user');
  for (const relative of ['state/data', 'state/uploads', 'state/config', 'state/custom', 'requests', 'requests/modules',
    'state/data/content.json', 'state/config/module-selection.json']) fs.chownSync(path.join(root, relative), uid, gid);
  compose('up', '-d', '--wait', 'db', 'redis');
  compose('run', '--rm', '--name', `${config.project}-schema-1`, '--no-deps', '--entrypoint', 'node', 'app', 'migrate/platform.js');
  compose('run', '--rm', '--name', `${config.project}-modules-seed-1`, '--no-deps', '--entrypoint', 'node', 'app', 'scripts/athena-module-seed.cjs');
  const topology = readJson(path.join(root, 'compose.yaml'));
  const ensureImage = selectedImage => command('docker', selectedImage.startsWith('sha256:')
    ? ['image', 'inspect', selectedImage] : ['pull', selectedImage]);
  for (const [role, service] of Object.entries(topology.services)) {
    if (!['app', 'db', 'redis', 'gateway'].includes(role)) {
      if (source && service.build) command('docker', [...composeArgs, 'build', '--quiet', role], { timeout: 1200000, capture: false });
      else ensureImage(service.image);
    }
  }
  if (topology.services.operator) {
    const privateRecipes = readJson(path.join(root, 'module-deployment.json'));
    if (privateRecipes.media?.processing && privateRecipes.images?.['media-processor']) ensureImage(privateRecipes.images['media-processor']);
  }
  compose('up', '-d', '--wait');
  const { createDockerDriver, loadConfig } = require('./athena-host');
  const driver = createDockerDriver(source ? config : loadConfig(path.join(root, 'host.json')));
  driver.preflight();
  await driver.health(expectedVersion);
  console.log('Installation running and verified. Read the generated admin credential locally in state/secrets/runtime.env; change it after sign-in.');
  if (withFrost) console.log('Frost Gateway health verified; private presentation wiring generated, not provider/browser admission. Complete provider authentication and device pairing, run scripts/frost-onboarding.cjs browser, and select OpenClaw in Administration. Board jobs require explicit selection and activation.');
}
if (require.main === module) main().catch(e => {
  console.error(`Installation failed: ${e.message}`);
  process.exitCode = 1;
});
module.exports = { generateInstall };
