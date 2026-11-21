'use strict';

const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { enqueue } = require('../../lib/updateSpool');
const { withHostLock } = require('../../scripts/athena-host');

const script = path.join(__dirname, 'standalone-inventory.js');
const fakeSource = `#!/usr/bin/env node
'use strict';
const fs = require('node:fs'), path = require('node:path');
const dir = process.env.FAKE_ROOT, mode = process.env.FAKE_MODE;
const args = process.argv.slice(2);
const counter = path.join(dir, 'counter');
const n = fs.existsSync(counter) ? Number(fs.readFileSync(counter, 'utf8')) + 1 : 1;
fs.writeFileSync(counter, String(n));
fs.appendFileSync(path.join(dir, 'calls'), JSON.stringify(args) + '\\n');
const containerId = 'a'.repeat(64), otherId = 'b'.repeat(64);
function output() {
  if (mode === 'timeout') return setTimeout(() => {}, 60000);
  if (mode === 'overlarge') return process.stdout.write('x'.repeat(4 * 1024 * 1024 + 1));
  if (mode === 'error') { process.stderr.write('SECRET_STDERR'); process.exitCode = 1; return; }
  if (args[0] === 'ps') {
    if (JSON.stringify(args) !== JSON.stringify(['ps','--all','--quiet','--no-trunc'])) throw Error('bad ps');
    if (mode === 'empty') return;
    if (mode === 'duplicate') return process.stdout.write(containerId + '\\n' + containerId + '\\n');
    return process.stdout.write((mode === 'pschange' && n === 3 ? otherId : containerId) + '\\n');
  }
  if (JSON.stringify(args) !== JSON.stringify(['inspect','--type','container',containerId])) throw Error('bad inspect');
  if (mode === 'malformed') return process.stdout.write('not json SECRET');
  const icon = mode === 'badicon' ? 'https://user:SECRET@invalid/x?token=SECRET' : 'file:///icons/example.png';
  return process.stdout.write(JSON.stringify([{
    Id: containerId, Name: '/synthetic-one', Image: 'sha256:' + 'c'.repeat(64),
    State: { Running: !(mode === 'change' && n === 5), StartedAt: '2026-01-01T00:00:00Z',
      Health: { Status: 'healthy', Log: [{ Output: 'SECRET_HEALTH_LOG' }] } },
    Config: { Env: ['TOKEN=SECRET_ENV'], Cmd: ['SECRET_COMMAND'],
      Labels: { 'com.docker.compose.project': 'synthetic', 'com.docker.compose.service': 'test',
        'net.unraid.docker.icon': icon, 'private.label': 'SECRET_LABEL' } },
    NetworkSettings: { Networks: { synthetic_net: { Aliases: ['synthetic-one', 'service'],
      IPAddress: 'SECRET_IP' } } }, HostConfig: { Binds: ['SECRET_BIND'] }
  }]));
}
if (mode === 'hold' && n === 1) {
  fs.writeFileSync(path.join(dir, 'ready'), String(process.pid));
  const timer = setInterval(() => {
    if (fs.existsSync(path.join(dir, 'release'))) { clearInterval(timer); output(); }
  }, 10);
} else output();
`;

function run(root, fake, mode) {
  const proc = spawn(process.execPath, [script], { stdio: ['pipe', 'pipe', 'pipe'],
    env: { ...process.env, FAKE_ROOT: root, FAKE_MODE: mode } });
  let stdout = '', stderr = '';
  proc.stdout.on('data', chunk => { stdout += chunk; });
  proc.stderr.on('data', chunk => { stderr += chunk; });
  const done = new Promise((resolve, reject) => {
    proc.on('error', reject);
    proc.on('close', (code, signal) => resolve({ code, signal, stdout, stderr }));
  });
  proc.stdin.end(JSON.stringify({ root, docker: fake }));
  return { proc, done };
}
function fixture(base) {
  const root = fs.mkdtempSync(path.join(base, 'root-'));
  fs.mkdirSync(path.join(root, 'recovery'));
  fs.mkdirSync(path.join(root, 'requests'));
  return root;
}
function held(root) {
  assert.ok(fs.existsSync(path.join(root, 'recovery/host.lock')));
  assert.ok(fs.existsSync(path.join(root, 'recovery/native-inventory.json')));
  assert.ok(fs.existsSync(path.join(root, 'recovery/native-inventory-runner.js')));
  assert.ok(fs.existsSync(path.join(root, 'requests/pending.lock/owner.json')));
}
function refused(result) {
  assert.notEqual(result.code, 0);
  assert.equal(result.stdout, '');
  assert.equal(result.stderr, 'inventory refused; inspect custody\n');
}
async function waitFor(file) {
  const until = Date.now() + 5000;
  while (!fs.existsSync(file)) {
    if (Date.now() > until) throw new Error('fixture readiness timeout');
    await new Promise(resolve => setTimeout(resolve, 10));
  }
}
async function main() {
  const base = fs.mkdtempSync(path.join(__dirname, 'standalone-check-'));
  const fake = path.join(base, 'fake-docker');
  fs.writeFileSync(fake, fakeSource, { mode: 0o700 });
  let count = 0;
  const pass = message => { count++; console.log(`PASS ${message}`); };
  try {
    let root = fixture(base), result = await run(root, fake, 'stable').done;
    assert.equal(result.code, 0, result.stderr);
    const output = JSON.parse(result.stdout);
    assert.deepEqual(Object.keys(output), ['containers']);
    assert.deepEqual(output.containers, [{
      id: 'a'.repeat(64), name: 'synthetic-one', imageId: 'sha256:' + 'c'.repeat(64),
      running: true, health: 'healthy', startedAt: '2026-01-01T00:00:00Z',
      composeProject: 'synthetic', composeService: 'test', icon: 'file:///icons/example.png',
      networks: [{ name: 'synthetic_net', aliases: ['service', 'synthetic-one'] }],
    }]);
    assert.doesNotMatch(result.stdout + result.stderr, /SECRET/);
    const calls = fs.readFileSync(path.join(root, 'calls'), 'utf8').trim().split('\n').map(JSON.parse);
    assert.equal(calls.length, 6);
    assert.deepEqual(fs.readdirSync(path.join(root, 'recovery')), []);
    assert.deepEqual(fs.readdirSync(path.join(root, 'requests')), []);
    pass('two matching allowlisted snapshots; no private fields; six fixed Docker reads; clean release');

    for (const mode of ['change', 'pschange', 'empty', 'duplicate', 'malformed',
      'badicon', 'error', 'overlarge', 'timeout']) {
      root = fixture(base);
      result = await run(root, fake, mode).done;
      refused(result);
      held(root);
      assert.doesNotMatch(result.stderr, /SECRET/);
      pass(`${mode} refused without output and both mutexes retained`);
    }

    for (const relative of ['recovery/host.lock', 'recovery/native-inventory.json',
      'recovery/native-maintenance.json', 'requests/pending.json', 'requests/pending.lock',
      'recovery/native-inventory-runner.js']) {
      root = fixture(base);
      const file = path.join(root, relative);
      if (relative.endsWith('pending.lock')) fs.mkdirSync(file);
      else fs.writeFileSync(file, 'FOREIGN');
      result = await run(root, fake, 'stable').done;
      refused(result);
      assert.equal(fs.existsSync(file), true);
      if (!relative.endsWith('pending.lock')) assert.equal(fs.readFileSync(file, 'utf8'), 'FOREIGN');
      assert.equal(fs.existsSync(path.join(root, 'calls')), false);
    }
    pass('six preexisting foreign files/directories block before invoking fake Docker and remain intact');

    root = fixture(base);
    let holder = run(root, fake, 'hold');
    await waitFor(path.join(root, 'ready'));
    held(root);
    assert.throws(() => enqueue({ ATHENA_UPDATE_REQUEST_DIR: path.join(root, 'requests') },
      { version: '0.0.0', image: 'synthetic' }), /already queued/);
    assert.throws(() => withHostLock(root, () => {}), /EEXIST/);
    fs.writeFileSync(path.join(root, 'release'), '');
    result = await holder.done;
    assert.equal(result.code, 0, result.stderr);
    assert.ok(enqueue({ ATHENA_UPDATE_REQUEST_DIR: path.join(root, 'requests') },
      { version: '0.0.0', image: 'synthetic' }).id);
    pass('actual enqueue and updater both contend during runner; enqueue succeeds after release');

    root = fixture(base);
    await withHostLock(root, async () => {
      result = await run(root, fake, 'stable').done;
      refused(result);
      assert.equal(fs.existsSync(path.join(root, 'calls')), false);
      assert.ok(fs.existsSync(path.join(root, 'recovery/host.lock')));
    });
    pass('actual updater host lock prevents inventory before fake Docker is invoked');

    root = fixture(base);
    holder = run(root, fake, 'hold');
    await waitFor(path.join(root, 'ready'));
    const pending = path.join(root, 'requests/pending.lock');
    fs.renameSync(pending, `${pending}.displaced`);
    fs.mkdirSync(pending);
    fs.writeFileSync(path.join(pending, 'foreign'), 'FOREIGN');
    fs.writeFileSync(path.join(root, 'release'), '');
    result = await holder.done;
    refused(result);
    assert.equal(fs.readFileSync(path.join(pending, 'foreign'), 'utf8'), 'FOREIGN');
    assert.ok(fs.existsSync(path.join(root, 'recovery/host.lock')));
    assert.ok(fs.existsSync(path.join(root, 'recovery/native-inventory-runner.js')));
    pass('mutex replacement while runner active refuses and retains foreign directory');

    root = fixture(base);
    holder = run(root, fake, 'hold');
    await waitFor(path.join(root, 'ready'));
    const stage = path.join(root, 'recovery/native-inventory-runner.js');
    fs.writeFileSync(stage, 'FOREIGN');
    fs.writeFileSync(path.join(root, 'release'), '');
    result = await holder.done;
    refused(result);
    assert.equal(fs.readFileSync(stage, 'utf8'), 'FOREIGN');
    assert.ok(fs.existsSync(path.join(root, 'recovery/host.lock')));
    assert.ok(fs.existsSync(path.join(root, 'requests/pending.lock/owner.json')));
    pass('staged runner tampering during execution refuses and retains custody');

    root = fixture(base);
    holder = run(root, fake, 'hold');
    await waitFor(path.join(root, 'ready'));
    holder.proc.kill('SIGKILL');
    fs.writeFileSync(path.join(root, 'release'), '');
    result = await holder.done;
    assert.equal(result.signal, 'SIGKILL');
    held(root);
    result = await run(root, fake, 'stable').done;
    refused(result);
    held(root);
    pass('SIGKILL leaves both mutexes and evidence; next run refuses');
    console.log(`RESULT ${count} controls passed; synthetic executable only`);
  } finally { fs.rmSync(base, { recursive: true }); }
}
main().catch(error => { console.error(error.stack); process.exitCode = 1; });
