'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { packageBoardPublisher } = require('../integrations/openclaw/package-board-publisher');
const { buildNativeCandidate } = require('../integrations/openclaw/build-native-candidate.cjs');

const ROOT = path.resolve(__dirname, '..');
const GUIDANCE = ['AGENTS.md', 'SOUL.md', 'IDENTITY.md', 'USER.md', 'FROST.md',
  'frost-writing.md', 'frost-toolsuse.md', 'frost-memory-strategy.md'];
const PLUGINS = {
  'snfx-media': ['index.mjs', 'openclaw.plugin.json', 'client.cjs', 'cast.py', 'cast-requirements.txt'],
  'snfx-todo': ['index.mjs', 'openclaw.plugin.json', 'client.cjs'],
  'snfx-navigator': ['index.mjs', 'openclaw.plugin.json', 'package.json', 'provider.cjs', 'journey.cjs', 'store.cjs', 'settings.cjs'],
  'snfx-unifi': ['index.mjs', 'openclaw.plugin.json', 'client.mjs', 'controls.mjs', 'camera-widget.mjs', 'native-settings.mjs'],
  'snfx-portainer': ['index.mjs', 'openclaw.plugin.json', 'client.mjs'],
  'snfx-keeper-native': ['index.mjs', 'board-facts.mjs', 'board-tools.mjs', 'openclaw.plugin.json', 'package.json'],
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
  const recipe = sourceBytes(root, `${prefix}upgrade-runtime.Dockerfile`).toString('utf8');
  const files = new Map();
  const copies = [...recipe.matchAll(/^COPY (.+) \/tmp\/snfx-upgrade\/$/gm)];
  if (copies.length < 2) throw new Error('Native runtime recipe COPY contract changed; review packaging');
  for (const match of copies) {
    for (const name of match[1].split(' ')) {
      if (!/^[a-z0-9][a-z0-9.-]*\.(?:cjs|mjs)$/.test(name) && name !== 'install-pinned-browser.sh') {
        throw new Error('Unsupported native recipe source');
      }
      files.set(name, sourceBytes(root, prefix + name));
    }
  }
  if ((recipe.match(/^COPY /gm) || []).length !== copies.length) {
    throw new Error('Unpackaged native runtime COPY; review packaging');
  }
  for (const name of GUIDANCE) {
    files.set(`bundle/guidance/${name}`, sourceBytes(root, `${prefix}native-guidance/${name}`));
  }
  for (const [plugin, names] of Object.entries(PLUGINS)) {
    for (const name of names) {
      files.set(`bundle/extensions/${plugin}/${name}`, sourceBytes(root, `${prefix}${plugin}/${name}`));
    }
  }
  files.set('Dockerfile', Buffer.from(`${recipe.trimEnd()}\nUSER root\n`
    + 'COPY --chown=node:node bundle/ /opt/athena/\n'
    + 'RUN ln -s /app/node_modules /opt/athena/node_modules\nUSER node\n'));
  return files;
}

function buildIgnore(names) {
  const files = [...new Set([...names, '.dockerignore'])].sort();
  const directories = new Set(['.']);
  for (const file of files) {
    for (let dir = path.posix.dirname(file); dir !== '.'; dir = path.posix.dirname(dir)) directories.add(dir);
  }
  const rules = ['**'];
  for (const dir of [...directories].sort((a, b) => a.split('/').length - b.split('/').length || a.localeCompare(b))) {
    if (dir !== '.') rules.push(`!${dir}/`, `${dir}/*`);
    rules.push(...files.filter(file => path.posix.dirname(file) === dir).map(file => `!${file}`));
  }
  return rules.join('\n') + '\n';
}

function prepareFrost(root, { model, password }) {
  if (typeof model !== 'string' || !/^[a-zA-Z0-9._-]+\/[a-zA-Z0-9._:/-]+$/.test(model)) {
    throw new Error('FROST_MODEL must name an explicit native provider/model; configure its credentials privately with OpenClaw');
  }
  const files = runtimeSources();
  fs.mkdirSync(path.join(root, 'native'), { mode: 0o700 });
  const buildRoot = path.join(root, 'native', 'build');
  fs.mkdirSync(buildRoot, { mode: 0o700 });
  for (const [name, content] of files) {
    const target = path.join(buildRoot, ...name.split('/'));
    fs.mkdirSync(path.dirname(target), { recursive: true, mode: 0o700 });
    fs.writeFileSync(target, content, { flag: 'wx', mode: 0o600 });
  }
  packageBoardPublisher(path.join(buildRoot, 'bundle', 'extensions', 'snfx-board-publisher'));
  const nativeRoot = path.join(root, 'native', 'state');
  const workspace = path.join(nativeRoot, 'workspace');
  fs.mkdirSync(workspace, { recursive: true, mode: 0o700 });
  for (const name of GUIDANCE) {
    fs.writeFileSync(path.join(workspace, name), files.get(`bundle/guidance/${name}`), { flag: 'wx', mode: 0o600 });
  }
  const config = buildNativeCandidate({
    gateway: { mode: 'local', bind: 'lan', port: 18789, auth: { mode: 'password', password } },
    agents: {
      defaults: { workspace: '/home/node/.openclaw/workspace', model: { primary: model } },
      entries: { main: { identity: { name: 'Frost' } } },
    },
    tools: { alsoAllow: ['browser', 'pulse_boards_refresh'] },
    plugins: {
      allow: ['browser', 'snfx-board-publisher'],
      load: { paths: ['/opt/athena/extensions/snfx-board-publisher'] },
      entries: {
        browser: { enabled: true },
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
  inventoryFiles(buildRoot);
  const ignore = Buffer.from(buildIgnore(inventory.map(entry => entry.path)));
  fs.writeFileSync(path.join(buildRoot, '.dockerignore'), ignore, { flag: 'wx', mode: 0o600 });
  inventory.push({ path: '.dockerignore', bytes: ignore.length,
    sha256: crypto.createHash('sha256').update(ignore).digest('hex') });
  fs.writeFileSync(path.join(root, 'native', 'build-manifest.json'),
    JSON.stringify({ files: inventory }, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  return {
    build: { context: './native/build' },
    image: `athena-frost:${require('../package.json').version}`,
    restart: 'unless-stopped', init: true, stop_grace_period: '60s',
    entrypoint: ['node', '/app/openclaw.mjs'],
    command: ['gateway', '--port', '18789'],
    environment: { OPENCLAW_STATE_DIR: '/home/node/.openclaw' },
    env_file: ['./state/secrets/native.env'],
    volumes: ['./native/state:/home/node/.openclaw'],
    networks: ['application'],
    healthcheck: {
      test: ['CMD', 'node', '/app/openclaw.mjs', 'health', '--json'],
      interval: '30s', timeout: '15s', start_period: '60s', retries: 5,
    },
  };
}

module.exports = { prepareFrost, runtimeSources, buildIgnore, GUIDANCE, PLUGINS };
