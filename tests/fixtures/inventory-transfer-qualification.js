'use strict';

const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');

const bootstrap = path.join(__dirname, 'inventory-transfer-bootstrap.js');
const sourcePath = path.join(__dirname, 'standalone-inventory.js');
const source = fs.readFileSync(sourcePath);
const producerCode = 'const fs=require("node:fs");process.stdout.write(JSON.stringify({sourceBase64:fs.readFileSync(process.argv[1]).toString("base64"),tempBase:process.argv[2],root:process.argv[3],docker:process.argv[4]}))';
const fakeSource = `#!/usr/bin/env node
'use strict';
const fs = require('node:fs'), path = require('node:path');
const root = process.env.FAKE_ROOT;
const host = fs.readFileSync(path.join(root, 'recovery/host.lock'), 'utf8');
if (!/^[1-9][0-9]*$/.test(host)) throw Error('host lock missing');
if (!fs.statSync(path.join(root, 'requests/pending.lock/owner.json')).isFile()) throw Error('pending lock missing');
if (!fs.statSync(path.join(root, 'recovery/native-inventory.json')).isFile()) throw Error('marker missing');
fs.appendFileSync(path.join(root, 'calls'), JSON.stringify(process.argv.slice(2)) + '\\n');
const id = 'a'.repeat(64), args = process.argv.slice(2);
function output() {
  if (process.env.FAKE_MODE === 'error') { process.stderr.write('SECRET_ERROR'); process.exitCode = 1; return; }
  if (args[0] === 'ps') {
    if (JSON.stringify(args) !== JSON.stringify(['ps','--all','--quiet','--no-trunc'])) throw Error('bad ps');
    return process.stdout.write(id + '\\n');
  }
  if (JSON.stringify(args) !== JSON.stringify(['inspect','--type','container',id])) throw Error('bad inspect');
  process.stdout.write(JSON.stringify([{
    Id: id, Name: '/synthetic-one', Image: 'sha256:' + 'b'.repeat(64),
    State: { Running: true, StartedAt: '2026-01-01T00:00:00Z' },
    Config: { Env: ['SECRET_ENV'], Cmd: ['SECRET_COMMAND'],
      Labels: { 'private.label': 'SECRET_LABEL' } },
    NetworkSettings: { Networks: {} }
  }]));
}
if (process.env.FAKE_MODE === 'hold' && !fs.existsSync(path.join(root, 'ready'))) {
  fs.writeFileSync(path.join(root, 'ready'), String(process.pid));
  const timer = setInterval(() => {
    if (fs.existsSync(path.join(root, 'release'))) { clearInterval(timer); output(); }
  }, 10);
} else output();
`;
const hookSource = `'use strict';
const fs = require('node:fs'), path = require('node:path');
const open = fs.openSync, sync = fs.fsyncSync, kind = process.env.TRAP_KIND;
let stageFd;
fs.openSync = function(file, ...args) {
  if (typeof file === 'string' && file.endsWith('/inventory-runner.js')) {
    if (kind === 'symlink') fs.symlinkSync(process.env.TRAP_FOREIGN, file);
    if (kind === 'name') {
      const foreign = open(file, fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_WRONLY, 0o600);
      fs.writeSync(foreign, 'FOREIGN'); fs.closeSync(foreign);
    }
    if (kind === 'directory') {
      const real = fs.readlinkSync(path.dirname(file));
      fs.renameSync(real, real + '.displaced');
      fs.symlinkSync(process.env.TRAP_FOREIGN, real, 'dir');
    }
    stageFd = open(file, ...args);
    return stageFd;
  }
  return open(file, ...args);
};
fs.fsyncSync = function(fd) {
  sync(fd);
  if (fd === stageFd && kind === 'tamper') fs.writeSync(fd, Buffer.from('X'), 0, 1, 0);
  if (fd === stageFd && kind === 'crash') {
    fs.writeFileSync(process.env.TRAP_READY, 'ready');
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 30000);
  }
};
`;
function fixture(base) {
  const dir = fs.mkdtempSync(path.join(base, 'case-'));
  const root = path.join(dir, 'root'), temp = path.join(dir, 'private');
  fs.mkdirSync(root, { mode: 0o700 });
  fs.mkdirSync(path.join(root, 'recovery'));
  fs.mkdirSync(path.join(root, 'requests'));
  fs.mkdirSync(temp, { mode: 0o700 });
  return { dir, root, temp };
}
function run(fixture, fake, hook, options = {}) {
  const args = options.trap ? ['--require', hook, bootstrap] : [bootstrap];
  const env = { ...process.env, FAKE_ROOT: fixture.root, FAKE_MODE: options.fakeMode || '',
    TRAP_KIND: options.trap || '', TRAP_FOREIGN: options.foreign || '', TRAP_READY: path.join(fixture.dir, 'trap-ready') };
  const child = spawn(process.execPath, args, { stdio: ['pipe', 'pipe', 'pipe'], env });
  let stdout = '', stderr = '';
  child.stdout.on('data', chunk => { stdout += chunk; });
  child.stderr.on('data', chunk => { stderr += chunk; });
  const done = new Promise((resolve, reject) => {
    child.on('error', reject);
    child.on('close', (code, signal) => resolve({ code, signal, stdout, stderr }));
  });
  child.stdin.end(JSON.stringify({ root: fixture.root, tempBase: fixture.temp, docker: fake,
    sourceBase64: options.sourceBase64 === undefined ? source.toString('base64') : options.sourceBase64 }));
  return { child, done };
}
function refused(result) {
  assert.notEqual(result.code, 0);
  assert.equal(result.stdout, '');
  assert.equal(result.stderr, 'transfer refused; inspect temporary and custody state\n');
}
function runPipeline(fixture, fake) {
  const producer = spawn(process.execPath, ['-e', producerCode, sourcePath, fixture.temp, fixture.root, fake]);
  const consumer = spawn(process.execPath, [bootstrap], {
    env: { ...process.env, FAKE_ROOT: fixture.root, FAKE_MODE: '' },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let stdout = '', stderr = '', producerError = '';
  producer.stdout.pipe(consumer.stdin);
  producer.stderr.on('data', chunk => { producerError += chunk; });
  consumer.stdout.on('data', chunk => { stdout += chunk; });
  consumer.stderr.on('data', chunk => { stderr += chunk; });
  const producerDone = new Promise((resolve, reject) => {
    producer.on('error', reject);
    producer.on('close', code => resolve(code));
  });
  const consumerDone = new Promise((resolve, reject) => {
    consumer.on('error', reject);
    consumer.on('close', code => resolve(code));
  });
  return Promise.all([producerDone, consumerDone]).then(([producerCode, code]) =>
    ({ producerCode, code, stdout, stderr, producerError }));
}
function untouched(fixture) {
  assert.deepEqual(fs.readdirSync(path.join(fixture.root, 'recovery')), []);
  assert.deepEqual(fs.readdirSync(path.join(fixture.root, 'requests')), []);
  assert.equal(fs.existsSync(path.join(fixture.root, 'calls')), false);
}
async function waitFor(file) {
  const end = Date.now() + 5000;
  while (!fs.existsSync(file)) {
    if (Date.now() > end) throw new Error('fixture readiness timeout');
    await new Promise(resolve => setTimeout(resolve, 10));
  }
}
async function main() {
  const base = fs.mkdtempSync(path.join(__dirname, 'transfer-check-'));
  const fake = path.join(base, 'fake-docker'), hook = path.join(base, 'trap.cjs');
  fs.writeFileSync(fake, fakeSource, { mode: 0o700 });
  fs.writeFileSync(hook, hookSource, { mode: 0o600 });
  let count = 0;
  const pass = message => { count++; console.log(`PASS ${message}`); };
  try {
    let item = fixture(base), result = await run(item, fake, hook).done;
    assert.equal(result.code, 0, result.stderr);
    const output = JSON.parse(result.stdout);
    assert.equal(output.containers.length, 1);
    assert.equal(output.containers[0].name, 'synthetic-one');
    assert.doesNotMatch(result.stdout + result.stderr, /SECRET/);
    assert.equal(fs.readFileSync(path.join(item.root, 'calls'), 'utf8').trim().split('\n').length, 6);
    assert.deepEqual(fs.readdirSync(item.temp), []);
    assert.deepEqual(fs.readdirSync(path.join(item.root, 'recovery')), []);
    assert.deepEqual(fs.readdirSync(path.join(item.root, 'requests')), []);
    pass('exact source transfer, both locks held at each fake Docker read, normal exact-identity cleanup');

    item = fixture(base);
    result = await runPipeline(item, fake);
    assert.equal(result.producerCode, 0, result.producerError);
    assert.equal(result.code, 0, result.stderr);
    assert.equal(JSON.parse(result.stdout).containers[0].name, 'synthetic-one');
    assert.deepEqual(fs.readdirSync(item.temp), []);
    pass('exact Node JSON producer piped to bootstrap succeeds with fake Docker');

    item = fixture(base);
    const other = fixture(base);
    other.temp = item.temp;
    let first = run(item, fake, hook, { fakeMode: 'hold' });
    let second = run(other, fake, hook, { fakeMode: 'hold' });
    await Promise.all([waitFor(path.join(item.root, 'ready')), waitFor(path.join(other.root, 'ready'))]);
    const names = fs.readdirSync(item.temp);
    assert.equal(names.length, 2);
    assert.notEqual(fs.statSync(path.join(item.temp, names[0])).ino, fs.statSync(path.join(item.temp, names[1])).ino);
    fs.writeFileSync(path.join(item.root, 'release'), '');
    fs.writeFileSync(path.join(other.root, 'release'), '');
    const both = await Promise.all([first.done, second.done]);
    for (const outcome of both) assert.equal(outcome.code, 0, outcome.stderr);
    assert.deepEqual(fs.readdirSync(item.temp), []);
    pass('concurrent transfers use distinct owner-only directories and clean only their own');

    for (const bad of [Buffer.from('wrong').toString('base64'), source.toString('base64') + '!']) {
      item = fixture(base);
      refused(await run(item, fake, hook, { sourceBase64: bad }).done);
      untouched(item);
      assert.deepEqual(fs.readdirSync(item.temp), []);
    }
    pass('wrong source hash and noncanonical base64 fail before staging and locks');

    item = fixture(base);
    fs.chmodSync(item.temp, 0o755);
    refused(await run(item, fake, hook).done);
    untouched(item);
    assert.deepEqual(fs.readdirSync(item.temp), []);
    pass('non-private temporary parent fails before staging and locks');

    for (const trap of ['name', 'symlink', 'directory', 'tamper']) {
      item = fixture(base);
      const foreign = path.join(item.dir, 'foreign');
      if (trap === 'directory') fs.mkdirSync(foreign);
      else fs.writeFileSync(foreign, 'FOREIGN');
      result = await run(item, fake, hook, { trap, foreign }).done;
      refused(result);
      untouched(item);
      assert.ok(fs.readdirSync(item.temp).length > 0);
      if (trap === 'directory') assert.deepEqual(fs.readdirSync(foreign), []);
      else assert.equal(fs.readFileSync(foreign, 'utf8'), 'FOREIGN');
      pass(`pre-guard ${trap} injection refuses; foreign object untouched and artifacts retained`);
    }

    item = fixture(base);
    let holder = run(item, fake, hook, { fakeMode: 'hold' });
    await waitFor(path.join(item.root, 'ready'));
    const stagedDir = path.join(item.temp, fs.readdirSync(item.temp)[0]);
    const staged = path.join(stagedDir, 'inventory-runner.js');
    assert.equal(fs.statSync(stagedDir).mode & 0o777, 0o700);
    assert.equal(fs.statSync(staged).mode & 0o777, 0o600);
    assert.deepEqual(fs.readFileSync(staged), source);
    fs.writeFileSync(staged, 'FOREIGN');
    fs.writeFileSync(path.join(item.root, 'release'), '');
    result = await holder.done;
    refused(result);
    assert.equal(fs.readFileSync(staged, 'utf8'), 'FOREIGN');
    assert.ok(fs.existsSync(stagedDir));
    pass('owner-only staged source changed during runner is not removed or output');

    item = fixture(base);
    holder = run(item, fake, hook, { fakeMode: 'hold' });
    await waitFor(path.join(item.root, 'ready'));
    const original = path.join(item.temp, fs.readdirSync(item.temp)[0]);
    fs.renameSync(original, `${original}.displaced`);
    fs.mkdirSync(original, { mode: 0o700 });
    fs.writeFileSync(path.join(original, 'FOREIGN'), 'preserve');
    fs.writeFileSync(path.join(item.root, 'release'), '');
    result = await holder.done;
    refused(result);
    assert.equal(fs.readFileSync(path.join(original, 'FOREIGN'), 'utf8'), 'preserve');
    assert.deepEqual(fs.readFileSync(path.join(`${original}.displaced`, 'inventory-runner.js')), source);
    pass('directory replacement at cleanup preserves foreign directory and original staged bytes');

    item = fixture(base);
    result = await run(item, fake, hook, { fakeMode: 'error' }).done;
    refused(result);
    assert.ok(fs.readdirSync(item.temp).length > 0);
    assert.ok(fs.existsSync(path.join(item.root, 'recovery/host.lock')));
    assert.ok(fs.existsSync(path.join(item.root, 'requests/pending.lock/owner.json')));
    assert.doesNotMatch(result.stderr, /SECRET/);
    pass('runner failure retains staged source and guard custody without leaking stderr');

    item = fixture(base);
    holder = run(item, fake, hook, { trap: 'crash' });
    await waitFor(path.join(item.dir, 'trap-ready'));
    holder.child.kill('SIGKILL');
    result = await holder.done;
    assert.equal(result.signal, 'SIGKILL');
    untouched(item);
    const leftover = path.join(item.temp, fs.readdirSync(item.temp)[0], 'inventory-runner.js');
    assert.deepEqual(fs.readFileSync(leftover), source);
    pass('pre-guard SIGKILL leaves staged bytes for inspection and performs no fake Docker read');

    item = fixture(base);
    holder = run(item, fake, hook, { fakeMode: 'hold' });
    await waitFor(path.join(item.root, 'ready'));
    holder.child.kill('SIGKILL');
    result = await holder.done;
    assert.equal(result.signal, 'SIGKILL');
    assert.ok(fs.existsSync(path.join(item.root, 'recovery/host.lock')));
    assert.ok(fs.existsSync(path.join(item.root, 'requests/pending.lock/owner.json')));
    const activeLeftover = path.join(item.temp, fs.readdirSync(item.temp)[0], 'inventory-runner.js');
    assert.deepEqual(fs.readFileSync(activeLeftover), source);
    fs.writeFileSync(path.join(item.root, 'release'), '');
    const deadline = Date.now() + 5000;
    while (fs.readFileSync(path.join(item.root, 'calls'), 'utf8').trim().split('\n').length < 6) {
      if (Date.now() > deadline) throw new Error('orphan inventory worker did not settle');
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    await new Promise(resolve => setTimeout(resolve, 100));
    assert.deepEqual(fs.readFileSync(activeLeftover), source);
    assert.ok(fs.existsSync(path.join(item.root, 'recovery/host.lock')));
    assert.ok(fs.existsSync(path.join(item.root, 'requests/pending.lock/owner.json')));
    pass('bootstrap SIGKILL retains stage and guard locks; orphan read worker can still continue');

    console.log(`RESULT ${count} controls passed; synthetic fixture only`);
  } finally { fs.rmSync(base, { recursive: true }); }
}
main().catch(error => { console.error(error.stack); process.exitCode = 1; });
