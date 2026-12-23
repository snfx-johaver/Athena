'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { generateInstall } = require('../scripts/athena-install');
const { createDockerDriver } = require('../scripts/athena-host');
const { runtimeSources, NATIVE_IMAGE, GUIDANCE, PLUGINS } = require('../scripts/frost-install.cjs');
const { keeperNativeSources } = require('../integrations/openclaw/package-keeper-native');

const repository = path.resolve(__dirname, '..');
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'athena-frost-install-'));
const json = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const sha256 = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
try {
  const root = path.join(temp, 'fresh');
  generateInstall({ root, source: true, withFrost: true, frostModel: 'fixture/model' });
  const compose = json(path.join(root, 'compose.yaml'));
  const native = compose.services.gateway;
  assert.equal(native.container_name, `${compose.name}-openclaw-1`, 'Visible native container names identify OpenClaw');
  assert.deepEqual(Object.keys(compose.services).sort(), ['app', 'db', 'gateway', 'redis']);
  assert.equal(compose.services.db.image, 'postgres:16.16-alpine', 'patched PostgreSQL 16 without a database topology upgrade');
  assert.equal(compose.services.app.depends_on.gateway.condition, 'service_healthy');
  assert.equal(native.ports, undefined, 'Gateway is not exposed on the host');
  assert.deepEqual(native.volumes, ['./native/state:/home/node/.openclaw',
    './native/bundle/extensions:/app/athena-plugins:ro', './native/bundle/tools:/app/athena-tools:ro']);
  assert.deepEqual(native.networks, ['application']);
  assert.equal(native.entrypoint, undefined, 'preserve the official runtime entrypoint');
  assert.equal(native.build, undefined, 'never rebuild or patch the stock Gateway');
  assert.equal(native.image, NATIVE_IMAGE);
  assert.deepEqual(native.command, ['node', 'openclaw.mjs', 'gateway', '--port', '18789']);
  assert.deepEqual(native.healthcheck.test, ['CMD', 'node', '/app/openclaw.mjs', 'health', '--json']);
  assert.doesNotMatch(JSON.stringify(compose), /docker\.sock|privileged|noSandbox|cap_add|host\.docker/);
  const configPath = path.join(root, 'native', 'state', 'openclaw.json');
  const config = json(configPath);
  assert.equal(config.agents.defaults.model.primary, 'fixture/model');
  assert.deepEqual(Object.keys(config.agents.entries), ['main']);
  assert.equal(config.agents.defaults.workspace, '/home/node/.openclaw/workspace');
  assert.equal(config.agents.defaults.tools, undefined);
  assert.equal(config.agents.defaults.elevatedDefault, undefined);
  assert.equal(config.tools.profile, 'full');
  assert.deepEqual(config.tools.toolSearch, { enabled: true, mode: 'tools' });
  assert.equal(config.skills?.workshop, undefined, 'fresh installs do not use the retired Workshop key');
  assert.equal(config.meta.migrations.skillWorkshopPlugin, true, 'stock runtime must apply the plugin policy');
  assert.deepEqual(config.plugins.entries['skill-workshop'], {
    enabled: true, config: { autonomous: { mode: 'off' } },
  }, 'fresh installs do not authorize background learning');
  assert.deepEqual(config.plugins.allow, ['browser', 'snfx-board-publisher', 'skill-workshop']);
  assert.deepEqual(config.plugins.entries.browser, { enabled: true });
  assert.deepEqual(config.plugins.load.paths, ['/app/athena-plugins/snfx-board-publisher']);
  assert.deepEqual(config.plugins.entries['snfx-board-publisher'], {
    enabled: true, config: { nativePrimary: true, endpoint: 'http://app:3000/api/frost/boards' },
  });
  assert.deepEqual(config.tools.alsoAllow, ['browser', 'pulse_boards_refresh']);
  assert.equal(config.plugins.entries['snfx-keeper-native'], undefined, 'optional account/source plugins remain unconfigured');
  assert.equal(config.gateway.auth.mode, 'password');
  const runtime = fs.readFileSync(path.join(root, 'state', 'secrets', 'runtime.env'), 'utf8');
  assert(runtime.includes(`OPENCLAW_GATEWAY_PASSWORD=${config.gateway.auth.password}\n`));
  assert(runtime.includes('OPENCLAW_GATEWAY_URL=ws://gateway:18789/\n'));
  assert(runtime.includes('SNFX_NATIVE_AGENT_MODE_ENABLED=true\n'));
  const presentationToken = /^FROST_INGEST_TOKEN=([a-f0-9]{64})$/m.exec(runtime)?.[1];
  assert(presentationToken);
  assert.deepEqual(native.env_file, ['./state/secrets/native.env']);
  assert.equal(fs.readFileSync(path.join(root, 'state', 'secrets', 'native.env'), 'utf8'),
    `SNFX_FROST_INGEST_TOKEN=${presentationToken}\n`, 'native receives only its own publisher token, not database/admin/session secrets');
  assert.match(config.gateway.auth.password, /^[a-f0-9]{64}$/);

  const buildRoot = path.join(root, 'native', 'bundle');
  assert(!fs.existsSync(path.join(root, 'native', 'build')));
  assert(!fs.existsSync(path.join(buildRoot, 'Dockerfile')));
  assert(!fs.existsSync(path.join(buildRoot, 'upgrade-runtime.cjs')));
  assert.deepEqual(fs.readFileSync(path.join(buildRoot, 'tools', 'qualify-browser-runtime.mjs')),
    fs.readFileSync(path.join(repository, 'integrations', 'openclaw', 'qualify-browser-runtime.mjs')));
  for (const [plugin, files] of Object.entries(PLUGINS)) {
    if (plugin === 'snfx-keeper-native') continue;
    for (const name of files) assert.deepEqual(
      fs.readFileSync(path.join(buildRoot, 'extensions', plugin, name)),
      fs.readFileSync(path.join(repository, 'integrations', 'openclaw', plugin, name)));
  }
  const loadCallsEngine = spawnSync(process.execPath, ['-e',
    'if(typeof require(process.argv[1]).createCallEngine!=="function")throw Error("Missing packaged calls engine");',
    path.join(buildRoot, 'extensions', 'snfx-calls', 'engine.cjs')],
  { encoding: 'utf8', timeout: 10000 });
  assert.equal(loadCallsEngine.status, 0, `Calls engine must load from the installed bundle: ${loadCallsEngine.stderr}`);
  const keeper = path.join(buildRoot, 'extensions', 'snfx-keeper-native');
  for (const [name, bytes] of keeperNativeSources()) {
    assert.deepEqual(fs.readFileSync(path.join(keeper, ...name.split('/'))), bytes);
  }
  const publisher = path.join(buildRoot, 'extensions', 'snfx-board-publisher');
  assert.match(fs.readFileSync(path.join(publisher, 'index.mjs'), 'utf8'), /require\("\.\/safe-mcp-catalogue\.cjs"\)/);
  assert(fs.existsSync(path.join(publisher, 'safe-mcp-catalogue.cjs')));
  assert(fs.existsSync(path.join(publisher, 'agent-authorization.cjs')));
  const loadBoardTools = spawnSync(process.execPath, ['--input-type=module', '-e',
    'const {pathToFileURL}=await import("node:url");'
      + 'const tools=await import(pathToFileURL(process.argv[1]));'
      + 'if(typeof tools.createKeeperBoardTools!=="function")throw Error("Missing packaged Keeper board factory");',
    path.join(buildRoot, 'extensions', 'snfx-keeper-native', 'board-tools.mjs')],
  { encoding: 'utf8', timeout: 10000 });
  assert.equal(loadBoardTools.status, 0,
    `Keeper board tools must load from their complete package in the actual fresh bundle: ${loadBoardTools.stderr}`);
  const workspace = path.join(root, 'native', 'state', 'workspace');
  assert.deepEqual(fs.readdirSync(workspace).sort(), [...GUIDANCE].sort(), 'no legacy projections or automatic detail loading');
  for (const name of GUIDANCE) assert.deepEqual(fs.readFileSync(path.join(workspace, name)),
    fs.readFileSync(path.join(repository, 'integrations', 'openclaw', 'native-guidance', name)));
  const manifest = json(path.join(root, 'native', 'bundle-manifest.json'));
  assert.equal(manifest.image, NATIVE_IMAGE);
  assert(manifest.files.length > 50);
  for (const entry of manifest.files) {
    const bytes = fs.readFileSync(path.join(buildRoot, entry.path));
    assert.equal(entry.bytes, bytes.length);
    assert.equal(entry.sha256, sha256(bytes));
    assert(!bytes.includes(Buffer.from(config.gateway.auth.password)), 'generated credentials never enter the build');
    assert(!bytes.includes(Buffer.from(presentationToken)), 'publisher credentials never enter the build');
    assert(!bytes.includes(Buffer.from(config.agents.defaults.model.primary)), 'private model selection never enters the build');
  }
  if (process.platform !== 'win32') {
    assert.equal(fs.statSync(publisher).mode & 0o777, 0o755, 'public plugins are readable by the stock non-root runtime');
    for (const file of [configPath, path.join(workspace, 'USER.md'), path.join(root, 'state', 'secrets', 'native.env')]) {
      assert.equal(fs.statSync(file).mode & 0o777, 0o600);
    }
  }

  fs.writeFileSync(path.join(workspace, 'USER.md'), 'private local preference');
  fs.writeFileSync(configPath, 'private existing configuration');
  assert.throws(() => generateInstall({ root, source: true, withFrost: true, frostModel: 'fixture/other' }), /must be empty/);
  assert.equal(fs.readFileSync(path.join(workspace, 'USER.md'), 'utf8'), 'private local preference');
  assert.equal(fs.readFileSync(configPath, 'utf8'), 'private existing configuration');
  const lifecycleCalls = [];
  const driver = createDockerDriver({ root }, (program, args) => {
    lifecycleCalls.push({ program, args });
    if (args.includes('ps') && args.includes('db')) return 'a'.repeat(64);
    if (args.some(arg => arg.includes('SELECT EXISTS'))) return 'false';
    return '';
  });
  driver.snapshot(path.join(root, 'recovery'));
  driver.restore(path.join(root, 'recovery'), { image: `sha256:${'b'.repeat(64)}` });
  assert.equal(fs.readFileSync(configPath, 'utf8'), 'private existing configuration',
    'app lifecycle restore never replaces running native configuration');
  assert.equal(fs.readFileSync(path.join(workspace, 'USER.md'), 'utf8'), 'private local preference');
  assert(lifecycleCalls.some(call => call.program === 'tar' && call.args.at(-1) === 'state'));
  assert(lifecycleCalls.every(call => !call.args.some(arg => String(arg).includes('native'))));
  const missingModel = path.join(temp, 'missing-model');
  assert.throws(() => generateInstall({ root: missingModel, source: true, withFrost: true, frostModel: '' }), /FROST_MODEL/);
  assert(!fs.existsSync(missingModel), 'invalid prerequisites fail before creating deployment state');
  assert.throws(() => generateInstall({ root: path.join(repository, 'private-install-control'), source: true,
    withFrost: true, frostModel: 'fixture/model' }), /outside the source checkout/);
  assert(!fs.existsSync(path.join(repository, 'private-install-control')));
  const link = path.join(temp, 'source-link');
  fs.symlinkSync(repository, link, process.platform === 'win32' ? 'junction' : 'dir');
  assert.throws(() => generateInstall({ root: path.join(link, 'private-install-control'), source: true,
    withFrost: true, frostModel: 'fixture/model' }), /outside the source checkout/);
  fs.unlinkSync(link);
  assert.throws(() => generateInstall({ root: path.join(temp, 'release'), trust: {}, release: {},
    withFrost: true, frostModel: 'fixture/model' }), /source installation/);

  const defaultRoot = path.join(temp, 'default');
  generateInstall({ root: defaultRoot, source: true });
  assert.deepEqual(Object.keys(json(path.join(defaultRoot, 'compose.yaml')).services).sort(), ['app', 'db', 'redis']);
  assert(!fs.existsSync(path.join(defaultRoot, 'native')));
  assert(!fs.existsSync(path.join(defaultRoot, 'state', 'secrets', 'native.env')));
  assert(!fs.readFileSync(path.join(defaultRoot, 'state', 'secrets', 'runtime.env'), 'utf8').includes('OPENCLAW'));

  const cliRoot = path.join(temp, 'cli');
  const cli = spawnSync(process.execPath, [path.join(repository, 'scripts', 'athena-install.js'),
    '--local', cliRoot, '19998', '--generate-only', '--with-frost'],
  { encoding: 'utf8', env: { ...process.env, FROST_MODEL: 'fixture/model' } });
  assert.equal(cli.status, 0, cli.stderr);
  assert.match(cli.stdout, /nothing started/);
  const cliConfig = json(path.join(cliRoot, 'native', 'state', 'openclaw.json'));
  assert.notEqual(cliConfig.gateway.auth.password, config.gateway.auth.password);
  assert(!cli.stdout.includes(cliConfig.gateway.auth.password));
  assert(!cli.stderr.includes(cliConfig.gateway.auth.password));
  const unsupported = spawnSync(process.execPath, [path.join(repository, 'scripts', 'athena-install.js'),
    path.join(temp, 'unsupported-release'), 'https://release.invalid/manifest', 'registry.invalid/app',
    path.join(temp, 'nonexistent-key'), '19997', '--generate-only', '--with-frost'], { encoding: 'utf8' });
  assert.notEqual(unsupported.status, 0);
  assert.match(unsupported.stderr, /requires --local source installation/);

  const fixture = path.join(temp, 'source');
  const integration = path.join(fixture, 'integrations', 'openclaw');
  fs.cpSync(path.join(repository, 'integrations', 'openclaw'), integration, { recursive: true });
  for (const file of ['openclaw.json', '.env', 'auth-profiles.json', 'native-guidance/PRIVATE.md']) {
    fs.writeFileSync(path.join(integration, file), 'synthetic-private-canary');
  }
  const safe = runtimeSources(fixture);
  assert(safe.size > 40);
  for (const content of safe.values()) assert(!content.includes(Buffer.from('synthetic-private-canary')));
  fs.unlinkSync(path.join(integration, 'native-guidance', 'AGENTS.md'));
  assert.throws(() => runtimeSources(fixture), /ENOENT/, 'missing required bootstrap is an error, not empty success');
  fs.copyFileSync(path.join(repository, 'integrations', 'openclaw', 'native-guidance', 'AGENTS.md'),
    path.join(integration, 'native-guidance', 'AGENTS.md'));
  const keeperInput = path.join(integration, 'snfx-keeper-native', 'board-tools.mjs');
  const keeperBytes = fs.readFileSync(keeperInput);
  fs.unlinkSync(keeperInput);
  assert.throws(() => runtimeSources(fixture), /ENOENT/, 'Keeper inputs must come from the selected source root');
  fs.writeFileSync(keeperInput, keeperBytes);
  fs.appendFileSync(path.join(integration, 'upgrade-runtime.Dockerfile'), '\nCOPY private.json /app/\n');
  assert.deepEqual([...runtimeSources(fixture).keys()], [...safe.keys()],
    'legacy patch recipes cannot change the stock plugin bundle');
  console.log('Frost install: fresh/default/CLI/private-preservation, exact bundle hashes and rejecting source controls passed');
} finally {
  fs.rmSync(temp, { recursive: true, force: true });
}
