'use strict';

// Run only on a fresh GitHub-hosted runner. Its disposal removes every fixture resource.
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { command, createHostUpdater } = require('../scripts/athena-host');
const { applicationInvariant, createExistingDriver } = require('../scripts/athena-existing-driver');
const { atomicJson, readJson } = require('../lib/updateSpool');

if (process.platform !== 'linux' || process.getuid() !== 0
    || process.env.GITHUB_ACTIONS !== 'true' || process.env.RUNNER_ENVIRONMENT !== 'github-hosted'
    || process.env.ATHENA_DISPOSABLE_EXISTING_V2 !== 'yes' || !process.env.RUNNER_TEMP) {
  throw new Error('Requires the explicitly opted-in, fresh GitHub-hosted Linux runner');
}

const hash = value => crypto.createHash('sha256').update(value).digest('hex');
const digest = file => hash(fs.readFileSync(file));
const root = fs.mkdtempSync(path.join(fs.realpathSync(process.env.RUNNER_TEMP), 'athena-existing-v2-'));
const project = `athenacontrol${crypto.randomBytes(6).toString('hex')}`;
const lifecycle = path.join(root, 'lifecycle');
const composeFile = path.join(root, 'compose.yaml');
const id = role => `${project}-${role}`;
for (const dir of ['requests', 'status', 'recovery']) {
  fs.mkdirSync(path.join(lifecycle, dir), { recursive: true, mode: 0o700 });
}
for (const dir of ['data', 'uploads', 'operator-state']) fs.mkdirSync(path.join(root, dir));
fs.writeFileSync(path.join(root, 'data', 'canary'), 'checkpoint data');
fs.writeFileSync(path.join(root, 'uploads', 'canary'), 'checkpoint upload');
fs.writeFileSync(path.join(root, 'operator-state', 'recovery'), 'never delete');

function docker(...args) { return command('docker', args, { timeout: 180000 }); }
function compose(...args) {
  return docker('compose', '--project-name', project, '--project-directory', root, '-f', composeFile, ...args);
}
function inspect(name) { return JSON.parse(docker('inspect', name))[0]; }
function sql(database, statement) {
  return docker('exec', id('database'), 'psql', '-X', '-U', 'postgres', '-d', database,
    '-v', 'ON_ERROR_STOP=1', '-Atc', statement);
}
function identity() {
  return JSON.parse(sql('postgres', `SELECT json_build_object('systemIdentifier',
    (SELECT system_identifier::text FROM pg_control_system()), 'oid',oid::text,'name',datname,
    'owner',pg_get_userbyid(datdba)) FROM pg_database WHERE datname='athena_fixture'`));
}
function composeText(operatorImage) {
  return JSON.stringify({ services: {
    app: { image: 'node:24-alpine', container_name: id('app'),
      command: ['node', '-e', 'setInterval(() => {}, 60000)'],
      environment: { PG_DATABASE: 'athena_fixture', PG_USER: 'postgres' },
      volumes: [`${root}/data:/app/data`, `${root}/uploads:/app/public/uploads`] },
    database: { image: 'postgres:16', container_name: id('database'),
      environment: { POSTGRES_PASSWORD: 'synthetic-only' } },
    native: { image: 'node:24-alpine', container_name: id('native'),
      command: ['node', '-e', 'setInterval(() => {}, 60000)'] },
    operator: { image: operatorImage, container_name: id('operator'),
      command: ['node', '-e', 'setInterval(() => {}, 60000)'],
      volumes: [`${root}/operator-state:/fixture`] },
  } }, null, 2);
}
function saveCompose(text) { fs.writeFileSync(composeFile, text); }
const originalCompose = composeText('node:24-alpine');
saveCompose(originalCompose);
compose('up', '-d');

let ready = false;
for (let i = 0; i < 120 && !ready; i++) {
  try { ready = sql('postgres', 'SELECT 1') === '1'; } catch {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 500);
  }
}
assert(ready, 'synthetic PostgreSQL must become ready');
sql('postgres', 'CREATE DATABASE athena_fixture');
sql('postgres', 'CREATE DATABASE unrelated_fixture');
sql('unrelated_fixture', "CREATE TABLE sentinel (value text); INSERT INTO sentinel VALUES ('preserve')");
sql('athena_fixture', `
  CREATE TABLE sentinel (value text); INSERT INTO sentinel VALUES ('checkpoint');
  CREATE TABLE frost_agent_tasks (id uuid PRIMARY KEY, agent_id text, updated_at timestamptz, runtime_id text,
    repository_context jsonb, status text, parent_task_id uuid, sensitivity text);
  CREATE TABLE frost_agent_events (task_id uuid, created_at timestamptz);
  CREATE TABLE frost_agent_runs (id uuid, task_id uuid, runtime_id text, status text, completed_at timestamptz);
  CREATE TABLE frost_agent_approvals (id uuid, task_id uuid, status text);
  CREATE TABLE frost_board_actions (status text);
`);

const app = inspect(id('app'));
const db = identity();
const config = { root: lifecycle, project, port: 18080, existing: {
  schemaVersion: 2, service: 'app', appContainerId: app.Id,
  applicationSha256: hash(JSON.stringify(applicationInvariant(app))),
  projectDirectory: root, composeFiles: [composeFile], files: [{ path: composeFile, sha256: digest(composeFile) }],
  database: { ...db, user: 'postgres', serviceKey: 'database', dedicatedApplicationDatabase: true },
  independentServices: ['database', 'native', 'operator'].map(key => ({ key, selector: { name: id(key) } })),
  nativeGate: { serviceKey: 'native' },
  mounts: ['data', 'uploads'].map((name, i) => ({ source: path.join(root, name),
    target: ['/app/data', '/app/public/uploads'][i], type: 'bind', writable: true, policy: 'checkpoint' })),
} };
atomicJson(path.join(lifecycle, 'active-image.json'), { services: { app: { image: app.Image } } });
const nativeStatus = { pid: 1, shutdownBudget: { activeWork: {
  rootRequests: 0, cronRuns: 0, sessionMutations: 0, terminalPersistence: 0, lifecycleWrites: 0,
}, writeCustody: [] }, degradedPlugins: [] };
const bridge = {
  refreshCachedConnection() { return 0; },
  mainCached(args, _execute, _env, _file, _review, io) {
    const method = args[2];
    assert(['status', 'sessions.list'].includes(method));
    io.stdout.write(JSON.stringify(method === 'status' ? nativeStatus
      : { sessions: [], count: 0, totalCount: 0, hasMore: false, nextOffset: null }));
    return 0;
  },
};
function run(program, args, options) {
  // Only application reconciliation, application DB connectivity and native RPCs are synthetic.
  if (program === 'docker' && args[0] === 'exec' && args.includes('-p')
      && args.at(-1) === "require('/app/package.json').version") return '1.0.0';
  if (program === 'docker' && args[0] === 'exec' && args.includes('-e')) {
    const script = args.at(-1);
    if (script.includes('/api/updates/reconcile-native')) return JSON.stringify({ closed: 0, unresolved: [] });
    if (script.includes("require('pg')")) return JSON.stringify(identity());
  }
  return command(program, args, options);
}
function driver(current = config) {
  return createExistingDriver(current, run, digest, {}, async (_config, _version, verify) => verify(), () => bridge);
}
function updateReviewRuntime() {
  const file = path.join(lifecycle, 'existing-runtime.json');
  atomicJson(file, { ...readJson(file), reviewHash: hash(JSON.stringify(config.existing)) });
}
function checkpointHashes() {
  const dir = path.join(lifecycle, 'recovery', 'original');
  return Object.fromEntries(['checkpoint.json', 'app-image.tar', 'database.dump', 'state.tar.gz']
    .map(file => [file, digest(path.join(dir, file))]));
}

async function main() {
  await createHostUpdater(config, driver()).backup('original');
  const savedReview = structuredClone(config.existing);
  const savedHashes = checkpointHashes();
  const originalOperatorImage = inspect(id('operator')).Image;
  const wrongDb = structuredClone(config);
  wrongDb.existing.database.oid = String(BigInt(db.oid) + 1n);
  const runtimeFile = path.join(lifecycle, 'existing-runtime.json');
  const originalRuntime = readJson(runtimeFile);
  atomicJson(runtimeFile, { ...originalRuntime, databaseOid: wrongDb.existing.database.oid,
    reviewHash: hash(JSON.stringify(wrongDb.existing)) });
  assert.throws(() => driver(wrongDb).validateConfig(), /OID drift/);
  atomicJson(runtimeFile, originalRuntime);
  assert.equal(sql('unrelated_fixture', 'SELECT value FROM sentinel'), 'preserve');

  saveCompose(composeText('node:24-bookworm-slim'));
  compose('up', '-d', '--no-deps', 'operator');
  assert.notEqual(inspect(id('operator')).Image, originalOperatorImage, 'replacement must be real');
  config.existing.files[0].sha256 = digest(composeFile);
  updateReviewRuntime();
  driver().validateConfig();
  const appBefore = inspect(id('app'));
  await assert.rejects(createHostUpdater(config, driver()).restore('original'), /different reviewed deployment/);
  assert.equal(inspect(id('app')).Id, appBefore.Id);
  assert.equal(inspect(id('app')).State.Running, true);
  assert.deepEqual(checkpointHashes(), savedHashes);

  fs.writeFileSync(path.join(root, 'data', 'canary'), 'displaced data');
  fs.writeFileSync(path.join(root, 'uploads', 'canary'), 'displaced upload');
  sql('athena_fixture', "UPDATE sentinel SET value='displaced'");
  saveCompose(originalCompose);
  compose('up', '-d', '--no-deps', 'operator');
  assert.equal(inspect(id('operator')).Image, originalOperatorImage);
  config.existing = savedReview;
  updateReviewRuntime();
  driver().validateConfig();
  await createHostUpdater(config, driver()).restore('original');
  assert.equal(readJson(path.join(lifecycle, 'status', 'operation.json')).phase, 'verified');
  assert.equal(fs.readFileSync(path.join(root, 'data', 'canary'), 'utf8'), 'checkpoint data');
  assert.equal(fs.readFileSync(path.join(root, 'uploads', 'canary'), 'utf8'), 'checkpoint upload');
  assert.equal(sql('athena_fixture', 'SELECT value FROM sentinel'), 'checkpoint');
  assert.equal(sql('unrelated_fixture', 'SELECT value FROM sentinel'), 'preserve');
  assert.equal(fs.readFileSync(path.join(root, 'operator-state', 'recovery'), 'utf8'), 'never delete');
  assert.deepEqual(checkpointHashes(), savedHashes);
  for (const [name, expected] of [['data', 'displaced data'], ['uploads', 'displaced upload']]) {
    const displaced = fs.readdirSync(root).filter(entry => entry.startsWith(`${name}.athena-displaced-`));
    assert.equal(displaced.length, 1);
    assert.equal(fs.readFileSync(path.join(root, displaced[0], 'canary'), 'utf8'), expected);
  }
  console.log('existing-v2 Docker/Compose reversion and checkpoint restore passed; native and app readiness are synthetic');
}
main().catch(error => { console.error(error); process.exitCode = 1; });
