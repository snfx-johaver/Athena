#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { fetchRelease, trustFromEnv } = require('../lib/platformRelease');
const { atomicJson } = require('../lib/updateSpool');
const { command } = require('./athena-host');

function generateInstall({ root, trust, release, port = 9900, source = false,
  initialAdminPassword = process.env.INITIAL_ADMIN_PASSWORD, withFrost = false,
  frostModel = process.env.FROST_MODEL }) {
  if (initialAdminPassword !== undefined && (typeof initialAdminPassword !== 'string'
    || initialAdminPassword.length < 8 || Buffer.byteLength(initialAdminPassword, 'utf8') > 72
    || /[\r\n\0]/.test(initialAdminPassword))) throw new Error('Initial admin password must be 8-72 UTF-8 bytes without line breaks or NUL');
  if (!path.isAbsolute(root) || !Number.isInteger(port) || port < 1024 || port > 65535) {
    throw new Error('Absolute install root and unprivileged TCP port required');
  }
  if (source ? (trust || release) : (!trust || !release)) {
    throw new Error('Choose a local source build OR a trusted signed release');
  }
  if (withFrost) {
    if (!source) throw new Error('Frost packaging requires --local source installation; signed releases manage only the app');
    let parent = path.resolve(root);
    while (!fs.existsSync(parent)) parent = path.dirname(parent);
    const resolved = path.join(fs.realpathSync(parent), path.relative(parent, path.resolve(root)));
    const relative = path.relative(fs.realpathSync(path.resolve(__dirname, '..')), resolved);
    if (!relative || (!path.isAbsolute(relative) && relative !== '..' && !relative.startsWith(`..${path.sep}`))) {
      throw new Error('Frost install root must be outside the source checkout to keep private state out of Git/build contexts');
    }
    if (typeof frostModel !== 'string' || !/^[a-zA-Z0-9._-]+\/[a-zA-Z0-9._:/-]+$/.test(frostModel)) {
      throw new Error('Set FROST_MODEL to an explicit native provider/model before installing Frost');
    }
    require('./frost-install.cjs').runtimeSources();
  }
  if (fs.existsSync(root) && fs.readdirSync(root).length) throw new Error('Install target must be empty; existing deployments are never overwritten');
  fs.mkdirSync(root, { recursive: true, mode: 0o700 });
  for (const dir of ['state', 'state/data', 'state/uploads', 'state/config', 'state/custom', 'state/secrets',
    'database', 'requests', 'status', 'recovery']) {
    fs.mkdirSync(path.join(root, dir), { mode: dir === 'status' ? 0o755 : 0o700 });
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
    ] : []),
    'ATHENA_UPDATE_REQUEST_DIR=/run/athena/requests', 'ATHENA_UPDATE_STATUS_DIR=/run/athena/status',
    ...(withFrost ? ['OPENCLAW_GATEWAY_URL=ws://frost:18789/', `OPENCLAW_GATEWAY_PASSWORD=${frostPassword}`,
      'SNFX_NATIVE_AGENT_MODE_ENABLED=true', `FROST_INGEST_TOKEN=${presentationToken}`] : []),
    `ALLOWED_ORIGINS=http://localhost:${port}`, '',
  ].join('\n');
  fs.writeFileSync(path.join(root, 'state', 'secrets', 'runtime.env'), runtimeEnv, { flag: 'wx', mode: 0o600 });
  fs.writeFileSync(path.join(root, 'state', 'secrets', 'database.env'),
    `POSTGRES_DB=athena\nPOSTGRES_USER=athena\nPOSTGRES_PASSWORD=${password}\n`, { flag: 'wx', mode: 0o600 });
  atomicJson(path.join(root, 'state', 'data', 'content.json'), {
    heroTitle: 'ATHENA OS', heroSubtitle: 'AI Tool-enabled Human-centric Network Architecture OS',
    about: { title: 'Welcome', bio: '<p>Configure your own instance in Administration.</p>' },
    contact: { title: 'Contact', email: '', socials: [] }, sections: [],
  });
  // The checked-in default is the single topology for source and managed release installations.
  const compose = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'docker-compose.yml'), 'utf8'));
  const project = `athena-${crypto.createHash('sha256').update(path.resolve(root)).digest('hex').slice(0, 12)}`;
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
  }
  if (withFrost) {
    fs.writeFileSync(path.join(root, 'state', 'secrets', 'native.env'),
      `SNFX_FROST_INGEST_TOKEN=${presentationToken}\n`, { flag: 'wx', mode: 0o600 });
    compose.services.frost = require('./frost-install.cjs').prepareFrost(root, { model: frostModel, password: frostPassword });
    compose.services.app.depends_on.frost = { condition: 'service_healthy' };
  }
  const composeText = JSON.stringify(compose, null, 2) + '\n';
  fs.writeFileSync(path.join(root, 'compose.yaml'), composeText, { flag: 'wx', mode: 0o600 });
  atomicJson(path.join(root, 'active-image.json'), { services: { app: { image: compose.services.app.image } } });
  atomicJson(path.join(root, 'host.json'), {
    root, project, port, ...(!source ? { manifestUrl: trust.url, repository: trust.repository } : {}),
    composeSha256: crypto.createHash('sha256').update(composeText).digest('hex'),
  });
}

async function main() {
  const args = process.argv.slice(2);
  const withFrost = args.at(-1) === '--with-frost';
  if (withFrost) args.pop();
  const source = args[0] === '--local';
  if (withFrost && !source) throw new Error('Frost packaging requires --local source installation; signed releases manage only the app');
  const [root, url, repository, keyFile, portArg, mode] = source
    ? [args[1], null, null, null, args[2], args[3]] : args;
  if (!root || (!source && (!url || !repository || !keyFile)) || !['--generate-only', '--start'].includes(mode)) {
    throw new Error('Usage: athena-install.js --local ABSOLUTE_EMPTY_ROOT PORT --generate-only|--start [--with-frost]; or ABSOLUTE_EMPTY_ROOT HTTPS_MANIFEST_URL IMAGE_REPOSITORY PUBLIC_KEY_FILE PORT --generate-only|--start');
  }
  if (mode === '--start' && process.platform !== 'linux') throw new Error('Starting installations requires Linux Docker Compose');
  const trust = source ? undefined : trustFromEnv({ ATHENA_RELEASE_URL: url, ATHENA_RELEASE_REPOSITORY: repository, ATHENA_RELEASE_PUBLIC_KEY_FILE: keyFile });
  const release = source ? undefined : await fetchRelease(trust);
  generateInstall({ root, trust, release, source, port: Number(portArg), withFrost });
  if (mode === '--generate-only') {
    console.log('Installation artifacts generated; nothing started. Secrets are in state/secrets (not printed).');
    return;
  }
  const { readJson } = require('../lib/updateSpool');
  const config = readJson(path.join(root, 'host.json'));
  const composeArgs = ['compose', '--project-name', config.project, '--project-directory', root,
    '-f', path.join(root, 'compose.yaml'), '-f', path.join(root, 'active-image.json')];
  const compose = (...params) => command('docker', [...composeArgs, ...params]);
  const image = source ? `athena-local:${require('../package.json').version}` : release.image;
  const expectedVersion = source ? require('../package.json').version : release.version;
  if (source) command('docker', [...composeArgs, 'build', '--quiet', 'app'], { timeout: 1200000, capture: false });
  else command('docker', ['pull', image]);
  if (withFrost) {
    command('docker', [...composeArgs, 'build', '--quiet', 'frost'], { timeout: 1200000, capture: false });
    const nativeImage = `athena-frost:${require('../package.json').version}`;
    const nativeUid = Number(command('docker', ['run', '--rm', '--network', 'none', '--entrypoint', 'id', nativeImage, '-u']));
    const nativeGid = Number(command('docker', ['run', '--rm', '--network', 'none', '--entrypoint', 'id', nativeImage, '-g']));
    if (!Number.isInteger(nativeUid) || nativeUid <= 0 || !Number.isInteger(nativeGid) || nativeGid <= 0) {
      throw new Error('Frost image must have a non-root runtime user');
    }
    const nativeRoot = path.join(root, 'native', 'state');
    for (const relative of ['', 'workspace', 'openclaw.json',
      ...require('./frost-install.cjs').GUIDANCE.map(name => path.join('workspace', name))]) {
      fs.chownSync(path.join(nativeRoot, relative), nativeUid, nativeGid);
    }
    compose('run', '--rm', '--no-deps', 'frost', 'config', 'validate');
  }
  const imageVersion = command('docker', ['run', '--rm', '--network', 'none', '--entrypoint', 'node',
    image, '-p', "require('/app/package.json').version"]);
  if (imageVersion !== expectedVersion) throw new Error('Image version does not match selected source/release');
  const uid = Number(command('docker', ['run', '--rm', '--network', 'none', '--entrypoint', 'id', image, '-u']));
  const gid = Number(command('docker', ['run', '--rm', '--network', 'none', '--entrypoint', 'id', image, '-g']));
  if (!Number.isInteger(uid) || uid <= 0 || !Number.isInteger(gid) || gid <= 0) throw new Error('Image must have a non-root runtime user');
  for (const relative of ['state/data', 'state/uploads', 'state/config', 'state/custom', 'requests',
    'state/data/content.json']) fs.chownSync(path.join(root, relative), uid, gid);
  compose('up', '-d', '--wait', 'db', 'redis');
  compose('run', '--rm', '--no-deps', '--entrypoint', 'node', 'app', 'migrate/platform.js');
  compose('up', '-d', '--wait', ...(withFrost ? ['frost', 'app'] : ['app']));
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
