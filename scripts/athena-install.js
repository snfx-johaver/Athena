#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { fetchRelease, trustFromEnv } = require('../lib/platformRelease');
const { atomicJson } = require('../lib/updateSpool');
const { command } = require('./athena-host');

function generateInstall({ root, trust, release, port = 9900 }) {
  if (!path.isAbsolute(root) || !Number.isInteger(port) || port < 1024 || port > 65535) {
    throw new Error('Absolute install root and unprivileged TCP port required');
  }
  if (fs.existsSync(root) && fs.readdirSync(root).length) throw new Error('Install target must be empty; existing deployments are never overwritten');
  fs.mkdirSync(root, { recursive: true, mode: 0o700 });
  for (const dir of ['state', 'state/data', 'state/uploads', 'state/config', 'state/custom', 'state/secrets',
    'database', 'requests', 'status', 'recovery']) {
    fs.mkdirSync(path.join(root, dir), { mode: dir === 'status' ? 0o755 : 0o700 });
  }
  const secret = () => crypto.randomBytes(32).toString('hex');
  const password = secret();
  const runtimeEnv = [
    'NODE_ENV=production', 'PORT=3000', 'PG_HOST=db', 'PG_PORT=5432',
    'PG_DATABASE=athena', 'PG_USER=athena', `PG_PASSWORD=${password}`,
    `SESSION_SECRET=${secret()}`, 'SESSION_COOKIE_SECURE=false', 'INITIAL_ADMIN_USERNAME=admin', `INITIAL_ADMIN_PASSWORD=${secret()}`,
    'REDIS_HOST=redis', 'REDIS_PORT=6379', 'ATHENA_INSTANCE_MODE=clean',
    `ATHENA_RELEASE_URL=${trust.url}`, `ATHENA_RELEASE_REPOSITORY=${trust.repository}`,
    'ATHENA_RELEASE_PUBLIC_KEY_FILE=/etc/athena/release-public.pem',
    'ATHENA_UPDATE_REQUEST_DIR=/run/athena/requests', 'ATHENA_UPDATE_STATUS_DIR=/run/athena/status',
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
  atomicJson(path.join(root, 'state', 'data', 'settings.json'), {
    siteName: 'ATHENA OS', siteTagline: 'AI Tool-enabled Human-centric Network Architecture OS',
    infraLinks: [], integrations: {}, theme: 'dark', mainModel: '', spineModel: '',
  });
  fs.writeFileSync(path.join(root, 'release-public.pem'), trust.publicKey, { flag: 'wx', mode: 0o644 });
  // Compose accepts JSON. Relative persistent mounts survive moving the whole installation.
  const compose = {
    services: {
      app: {
        image: release.image, restart: 'unless-stopped',
        env_file: ['./state/secrets/runtime.env'],
        ports: [`127.0.0.1:${port}:3000`],
        volumes: [
          './state/data:/app/data', './state/uploads:/app/public/uploads',
          './state/config:/app/persistent/config', './state/custom:/app/persistent/custom',
          './release-public.pem:/etc/athena/release-public.pem:ro',
          './requests:/run/athena/requests', './status:/run/athena/status:ro',
        ],
        depends_on: { db: { condition: 'service_healthy' }, redis: { condition: 'service_started' } },
      },
      db: {
        image: 'postgres:16.6-alpine', restart: 'unless-stopped',
        env_file: ['./state/secrets/database.env'], volumes: ['./database:/var/lib/postgresql/data'],
        healthcheck: { test: ['CMD-SHELL', 'pg_isready -U athena -d athena'], interval: '5s', timeout: '5s', retries: 20 },
      },
      redis: { image: 'redis:7.4.2-alpine', restart: 'unless-stopped', command: ['redis-server', '--save', '', '--appendonly', 'no'] },
    },
  };
  const composeText = JSON.stringify(compose, null, 2) + '\n';
  fs.writeFileSync(path.join(root, 'compose.yaml'), composeText, { flag: 'wx', mode: 0o600 });
  atomicJson(path.join(root, 'active-image.json'), { services: { app: { image: release.image } } });
  atomicJson(path.join(root, 'host.json'), {
    root, project: 'athena', port, manifestUrl: trust.url, repository: trust.repository,
    composeSha256: crypto.createHash('sha256').update(composeText).digest('hex'),
  });
}

async function main() {
  const [root, url, repository, keyFile, portArg, mode] = process.argv.slice(2);
  if (!root || !url || !repository || !keyFile || !['--generate-only', '--start'].includes(mode)) {
    throw new Error('Usage: athena-install.js ABSOLUTE_EMPTY_ROOT HTTPS_MANIFEST_URL IMAGE_REPOSITORY PUBLIC_KEY_FILE PORT --generate-only|--start');
  }
  if (mode === '--start' && process.platform !== 'linux') throw new Error('Starting installations requires Linux Docker Compose');
  const trust = trustFromEnv({ ATHENA_RELEASE_URL: url, ATHENA_RELEASE_REPOSITORY: repository, ATHENA_RELEASE_PUBLIC_KEY_FILE: keyFile });
  const release = await fetchRelease(trust);
  generateInstall({ root, trust, release, port: Number(portArg) });
  if (mode === '--generate-only') {
    console.log('Installation artifacts generated; nothing started. Secrets are in state/secrets (not printed).');
    return;
  }
  command('docker', ['pull', release.image]);
  const imageVersion = command('docker', ['run', '--rm', '--network', 'none', '--entrypoint', 'node',
    release.image, '-p', "require('/app/package.json').version"]);
  if (imageVersion !== release.version) throw new Error('Image version does not match signed release');
  const uid = Number(command('docker', ['run', '--rm', '--network', 'none', '--entrypoint', 'id', release.image, '-u']));
  const gid = Number(command('docker', ['run', '--rm', '--network', 'none', '--entrypoint', 'id', release.image, '-g']));
  if (!Number.isInteger(uid) || uid <= 0 || !Number.isInteger(gid) || gid <= 0) throw new Error('Image must have a non-root runtime user');
  for (const relative of ['state/data', 'state/uploads', 'state/config', 'state/custom', 'requests',
    'state/data/content.json', 'state/data/settings.json']) fs.chownSync(path.join(root, relative), uid, gid);
  const compose = (...args) => command('docker', ['compose', '--project-name', 'athena', '--project-directory', root,
    '-f', path.join(root, 'compose.yaml'), '-f', path.join(root, 'active-image.json'), ...args]);
  compose('up', '-d', '--wait', 'db', 'redis');
  compose('run', '--rm', '--no-deps', '--entrypoint', 'node', 'app', 'migrate/platform.js');
  compose('up', '-d', '--wait', 'app');
  const { createDockerDriver, loadConfig } = require('./athena-host');
  const driver = createDockerDriver(loadConfig(path.join(root, 'host.json')));
  driver.preflight();
  await driver.health(release.version);
  console.log('Installation running and verified. Read the generated admin credential locally in state/secrets/runtime.env; change it after sign-in.');
}
if (require.main === module) main().catch(e => {
  console.error(`Installation failed: ${e.message}`);
  process.exitCode = 1;
});
module.exports = { generateInstall };
