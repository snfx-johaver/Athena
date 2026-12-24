'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { packageBoardPublisher } = require('../integrations/openclaw/package-board-publisher');
const { PLUGIN_FILES: KEEPER_PLUGIN_FILES, keeperNativeSources } = require('../integrations/openclaw/package-keeper-native');
const { buildNativeCandidate } = require('../integrations/openclaw/build-native-candidate.cjs');

const ROOT = path.resolve(__dirname, '..');
const NATIVE_IMAGE = 'ghcr.io/openclaw/openclaw:2026.12.5-browser@sha256:5cdcda49254f75780549e2f5e93323a926190ec44e3a181e55c278bad7fc58c0';
const GUIDANCE = ['AGENTS.md', 'SOUL.md', 'IDENTITY.md', 'USER.md', 'FROST.md',
  'frost-writing.md', 'frost-toolsuse.md', 'frost-memory-strategy.md', 'frost-calls.md'];
const PLUGINS = {
  'snfx-media': ['index.mjs', 'openclaw.plugin.json', 'client.cjs', 'cast.py', 'cast-requirements.txt'],
  'snfx-todo': ['index.mjs', 'openclaw.plugin.json', 'client.cjs', 'effects.cjs'],
  'snfx-calendar': ['index.mjs', 'openclaw.plugin.json', 'package.json', 'client.cjs'],
  'snfx-communication': ['index.mjs', 'openclaw.plugin.json', 'package.json'],
  'snfx-navigator': ['index.mjs', 'openclaw.plugin.json', 'package.json', 'provider.cjs', 'journey.cjs', 'store.cjs', 'settings.cjs'],
  'snfx-calls': ['index.mjs', 'openclaw.plugin.json', 'package.json', 'request.cjs', 'engine.cjs',
    'effect-key.cjs', 'twilioReconciliation.cjs'],
  'snfx-unifi': ['index.mjs', 'openclaw.plugin.json', 'client.mjs', 'controls.mjs', 'camera-widget.mjs', 'native-settings.mjs'],
  'snfx-portainer': ['index.mjs', 'openclaw.plugin.json', 'client.mjs'],
  'snfx-keeper-native': KEEPER_PLUGIN_FILES,
  'snfx-market-data': ['index.mjs', 'openclaw.plugin.json', 'package.json'],
};

function sourceBytes(root, relative) {
  const file = path.resolve(root, relative);
  if (!file.startsWith(`${path.resolve(root)}${path.sep}`)
      || fs.realpathSync(file) !== file || !fs.lstatSync(file).isFile()) {
    throw new Error(`Expected regular repository source: ${relative}`);
  }
  return fs.readFileSync(file);
}

function runtimeSources(root = ROOT) {
  const prefix = 'integrations/openclaw/';
  const files = new Map();
  for (const name of GUIDANCE) {
    files.set(`guidance/${name}`, sourceBytes(root, `${prefix}native-guidance/${name}`));
  }
  for (const [plugin, names] of Object.entries(PLUGINS)) {
    const inputs = new Map(names.map(name => [name, sourceBytes(root, `${prefix}${plugin}/${name}`)]));
    const sources = plugin === 'snfx-keeper-native' ? keeperNativeSources(inputs) : inputs;
    for (const [name, content] of sources) {
      files.set(`extensions/${plugin}/${name}`, content);
    }
  }
  files.set('tools/qualify-browser-runtime.mjs', sourceBytes(root, `${prefix}qualify-browser-runtime.mjs`));
  return files;
}

function prepareFrost(root, { model, password }) {
  if (typeof model !== 'string' || !/^[a-zA-Z0-9._-]+\/[a-zA-Z0-9._:/-]+$/.test(model)) {
    throw new Error('FROST_MODEL must name an explicit native provider/model; configure its credentials privately with OpenClaw');
  }
  const files = runtimeSources();
  fs.mkdirSync(path.join(root, 'native'), { mode: 0o700 });
  const bundleRoot = path.join(root, 'native', 'bundle');
  fs.mkdirSync(bundleRoot, { mode: 0o755 });
  for (const [name, content] of files) {
    if (name.startsWith('guidance/')) continue;
    const target = path.join(bundleRoot, ...name.split('/'));
    fs.mkdirSync(path.dirname(target), { recursive: true, mode: 0o755 });
    fs.writeFileSync(target, content, { flag: 'wx', mode: 0o644 });
  }
  packageBoardPublisher(path.join(bundleRoot, 'extensions', 'snfx-board-publisher'));
  const nativeRoot = path.join(root, 'native', 'state');
  const workspace = path.join(nativeRoot, 'workspace');
  fs.mkdirSync(workspace, { recursive: true, mode: 0o700 });
  for (const name of GUIDANCE) {
    fs.writeFileSync(path.join(workspace, name), files.get(`guidance/${name}`), { flag: 'wx', mode: 0o600 });
  }
  const config = buildNativeCandidate({
    meta: { migrations: { skillWorkshopPlugin: true } },
    gateway: { mode: 'local', bind: 'lan', port: 18789, auth: { mode: 'password', password } },
    agents: {
      defaults: { workspace: '/home/node/.openclaw/workspace', model: { primary: model } },
      entries: { main: { identity: { name: 'Frost' } } },
    },
    tools: { alsoAllow: ['browser', 'pulse_boards_refresh'] },
    plugins: {
      allow: ['browser', 'snfx-board-publisher', 'skill-workshop'],
      load: { paths: ['/app/athena-plugins/snfx-board-publisher'] },
      entries: {
        browser: { enabled: true },
        'skill-workshop': { enabled: true, config: { autonomous: { mode: 'off' } } },
        'snfx-board-publisher': {
          enabled: true,
          config: { nativePrimary: true, endpoint: 'http://app:3000/api/frost/boards' },
        },
      },
    },
  });
  fs.writeFileSync(path.join(nativeRoot, 'openclaw.json'), JSON.stringify(config, null, 2) + '\n',
    { flag: 'wx', mode: 0o600 });
  const inventory = [];
  function inventoryFiles(directory, relative = '') {
    fs.chmodSync(directory, 0o755);
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      const name = relative + entry.name;
      if (entry.isDirectory()) inventoryFiles(path.join(directory, entry.name), `${name}/`);
      else {
        const bytes = fs.readFileSync(path.join(directory, entry.name));
        inventory.push({ path: name, bytes: bytes.length,
          sha256: crypto.createHash('sha256').update(bytes).digest('hex') });
      }
    }
  }
  inventoryFiles(bundleRoot);
  fs.writeFileSync(path.join(root, 'native', 'bundle-manifest.json'),
    JSON.stringify({ image: NATIVE_IMAGE, files: inventory }, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  return {
    image: NATIVE_IMAGE,
    restart: 'unless-stopped', init: true, stop_grace_period: '60s',
    command: ['node', 'openclaw.mjs', 'gateway', '--port', '18789'],
    environment: { OPENCLAW_STATE_DIR: '/home/node/.openclaw' },
    env_file: ['./state/secrets/native.env'],
    volumes: ['./native/state:/home/node/.openclaw',
      './native/bundle/extensions:/app/athena-plugins:ro',
      './native/bundle/tools:/app/athena-tools:ro'],
    networks: ['application'],
    healthcheck: {
      test: ['CMD', 'node', '/app/openclaw.mjs', 'health', '--json'],
      interval: '30s', timeout: '15s', start_period: '60s', retries: 5,
    },
  };
}

module.exports = { prepareFrost, runtimeSources, NATIVE_IMAGE, GUIDANCE, PLUGINS };
