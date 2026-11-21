'use strict';

const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { enqueue } = require('../../lib/updateSpool');
const { withHostLock } = require('../../scripts/athena-host');

if (process.version !== 'v24.20.0') throw new Error('Node v24.20.0 is required for this qualification');
const shell = path.join(__dirname, 'visible-inventory-transfer.sh');
const entrypoint = fs.readFileSync(shell, 'utf8');
const boot = fs.readFileSync(path.join(__dirname, 'visible-inventory-bootstrap.js'));
const runner = fs.readFileSync(path.join(__dirname, 'visible-inventory-runner.js'));
const fakeSource = `#!/usr/bin/env node
'use strict';
const fs = require('node:fs'), path = require('node:path');
const root = process.env.FAKE_ROOT, args = process.argv.slice(2);
const runnerPid = process.ppid;
const status = fs.readFileSync('/proc/' + runnerPid + '/status', 'utf8');
const bootstrapPid = Number(/^PPid:\\s+(\\d+)/m.exec(status)[1]);
const bootStatus = fs.readFileSync('/proc/' + bootstrapPid + '/status', 'utf8');
const transferPid = Number(/^PPid:\\s+(\\d+)/m.exec(bootStatus)[1]);
const runnerArgs = fs.readFileSync('/proc/' + runnerPid + '/cmdline', 'utf8').split('\\0');
const bootArgs = fs.readFileSync('/proc/' + bootstrapPid + '/cmdline', 'utf8').split('\\0');
if (process.version !== 'v24.20.0') throw Error('fake runtime mismatch');
for (const pid of [runnerPid, bootstrapPid, transferPid]) {
  if (fs.realpathSync('/proc/' + pid + '/exe') !== fs.realpathSync(process.execPath)) throw Error('runtime mismatch');
}
if (!runnerArgs[1].endsWith('/runner.js') || runnerArgs.includes('-e')) throw Error('runner is not a file');
if (!bootArgs[1].endsWith('/bootstrap.js') || bootArgs.includes('-e')) throw Error('bootstrap is not a file');
if (!/^[1-9][0-9]*$/.test(fs.readFileSync(path.join(root, 'recovery/host.lock'), 'utf8'))) throw Error('lock');
if (!fs.statSync(path.join(root, 'requests/pending.lock/owner.json')).isFile()) throw Error('mutex');
if (!fs.statSync(path.join(root, 'recovery/native-inventory.json')).isFile()) throw Error('marker');
fs.appendFileSync(path.join(root, 'calls'), JSON.stringify(args) + '\\n');
const id = 'a'.repeat(64), calls = fs.readFileSync(path.join(root, 'calls'), 'utf8').trim().split('\\n').length;
function output() {
  if (['error', 'hold-error'].includes(process.env.FAKE_MODE)) { process.stderr.write('SECRET_ERROR'); process.exitCode = 1; return; }
  if (process.env.FAKE_MODE === 'overlarge') return process.stdout.write('x'.repeat(4 * 1024 * 1024 + 1));
  if (process.env.FAKE_MODE === 'timeout') return setTimeout(() => {}, 60000);
  if (process.env.FAKE_MODE === 'signal') return process.kill(process.pid, 'SIGKILL');
  if (args[0] === 'ps') {
    if (JSON.stringify(args) !== JSON.stringify(['ps','--all','--quiet','--no-trunc'])) throw Error('ps');
    if (process.env.FAKE_MODE === 'empty') return;
    if (process.env.FAKE_MODE === 'duplicate') return process.stdout.write(id + '\\n' + id + '\\n');
    if (process.env.FAKE_MODE === 'mixed') return process.stdout.write(id + '\\n' + 'd'.repeat(64) + '\\n');
    return process.stdout.write((process.env.FAKE_MODE === 'pschange' && calls === 3 ? 'c'.repeat(64) : id) + '\\n');
  }
  const expected = ['inspect','--type','container',id];
  if (process.env.FAKE_MODE === 'mixed') expected.push('d'.repeat(64));
  if (JSON.stringify(args) !== JSON.stringify(expected)) throw Error('inspect');
  if (process.env.FAKE_MODE === 'malformed') return process.stdout.write('SECRET_MALFORMED');
  const icons = {
    'icon-http': 'http://example.invalid/icon.png',
    'icon-https': 'https://example.invalid/icons/icon.png',
    'icon-credentials': 'https://user:SECRET@example.invalid/icon.png?token=SECRET',
    'icon-unsafe-local': 'file:///icons/../SECRET.png',
    'icon-nonstring': 123,
    'icon-change': calls === 5 ? 'https://example.invalid/other.png' : 'https://example.invalid/first.png',
  };
  const icon = Object.hasOwn(icons, process.env.FAKE_MODE) ? icons[process.env.FAKE_MODE] : 'file:///icons/example.png';
  const first = {
    Id: id, Name: '/synthetic-one', Image: 'sha256:' + 'b'.repeat(64),
    State: { Running: !(process.env.FAKE_MODE === 'change' && calls === 5),
      StartedAt: '2026-01-01T00:00:00Z', Health: { Status: 'healthy', Log: [{ Output: 'SECRET_HEALTH' }] } },
    Config: { Env: ['SECRET_ENV'], Cmd: ['SECRET_COMMAND'], Labels: { private: 'SECRET_LABEL',
      'com.docker.compose.project': 'synthetic', 'com.docker.compose.service': 'test', 'net.unraid.docker.icon': icon } },
    NetworkSettings: { Networks: { synthetic_net: { Aliases: ['synthetic-one', 'service'], IPAddress: 'SECRET_IP' } } }
  };
  const items = [first];
  if (process.env.FAKE_MODE === 'mixed') {
    const second = JSON.parse(JSON.stringify(first));
    second.Id = 'd'.repeat(64);
    second.Name = '/synthetic-two';
    second.Config.Labels['net.unraid.docker.icon'] = 'https://user:SECRET@example.invalid/icon.png?token=SECRET';
    items.push(second);
  }
  process.stdout.write(JSON.stringify(items));
}
if (['hold', 'hold-error'].includes(process.env.FAKE_MODE) && !fs.existsSync(path.join(root, 'ready'))) {
  fs.writeFileSync(path.join(root, 'ready'), String(process.pid));
  const timer = setInterval(() => {
    if (fs.existsSync(path.join(root, 'release'))) { clearInterval(timer); output(); }
  }, 10);
} else output();
`;
const siteSource = `'use strict';
const fs = require('node:fs');
const open = fs.openSync, sync = fs.fsyncSync, kind = process.env.TRAP_KIND;
delete process.env.NODE_OPTIONS;
let stageFd;
fs.openSync = function(file, ...args) {
  if (typeof file === 'string' && file.endsWith('/bootstrap.js')) {
    if (kind === 'symlink') fs.symlinkSync(process.env.TRAP_FOREIGN, file);
    if (kind === 'name') {
      const foreign = open(file, fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_WRONLY, 0o600);
      fs.writeSync(foreign, 'FOREIGN'); fs.closeSync(foreign);
    }
    stageFd = open(file, ...args);
    return stageFd;
  }
  return open(file, ...args);
};
fs.fsyncSync = function(fd) {
  sync(fd);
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
  fs.mkdirSync(temp, { mode: 0o777 });
  fs.chmodSync(temp, 0o1777);
  return { dir, root, temp };
}
function run(item, fake, site, options = {}) {
  const env = { ...process.env, PATH: `${path.dirname(process.execPath)}:${process.env.PATH}`,
    FAKE_ROOT: item.root, FAKE_MODE: options.fakeMode || '' };
  if (options.trap) {
    env.NODE_OPTIONS = `--require=${site}`;
    env.TRAP_KIND = options.trap;
    env.TRAP_FOREIGN = options.foreign;
    env.TRAP_READY = path.join(item.dir, 'trap-ready');
  }
  const child = spawn('sh', ['-c', entrypoint], { stdio: ['pipe', 'pipe', 'pipe'], env });
  let stdout = '', stderr = '';
  child.stdout.on('data', chunk => { stdout += chunk; });
  child.stderr.on('data', chunk => { stderr += chunk; });
  const done = new Promise((resolve, reject) => {
    child.on('error', reject);
    child.on('close', (code, signal) => resolve({ code, signal, stdout, stderr }));
  });
  child.stdin.end(JSON.stringify({ tempParent: item.temp, root: item.root, docker: options.docker || fake,
    bootstrapBase64: (options.boot || boot).toString('base64'),
    runnerBase64: (options.runner || runner).toString('base64') }));
  return { child, done };
}
function refused(result) {
  assert.notEqual(result.code, 0);
  assert.equal(result.stdout, '');
  assert.equal(result.stderr, 'transfer refused; inspect temporary and custody state\n');
}
async function waitFor(file) {
  const end = Date.now() + 5000;
  while (!fs.existsSync(file)) {
    if (Date.now() > end) throw new Error('fixture readiness timeout');
    await new Promise(resolve => setTimeout(resolve, 10));
  }
}
async function main() {
  const base = fs.mkdtempSync(path.join(__dirname, 'visible-check-'));
  const fake = path.join(base, 'fake-docker'), site = path.join(base, 'hook.cjs');
  fs.writeFileSync(fake, fakeSource, { mode: 0o700 });
  fs.writeFileSync(site, siteSource);
  let count = 0;
  const pass = message => { count++; console.log(`PASS ${message}`); };
  try {
    let item = fixture(base), result = await run(item, fake, site).done;
    assert.equal(fs.statSync(item.temp).mode & 0o7777, 0o1777);
    assert.equal(result.code, 0, result.stderr);
    const output = JSON.parse(result.stdout);
    assert.deepEqual(output, { containers: [{
      id: 'a'.repeat(64), name: 'synthetic-one', imageId: 'sha256:' + 'b'.repeat(64),
      running: true, health: 'healthy', startedAt: '2026-01-01T00:00:00Z',
      composeProject: 'synthetic', composeService: 'test', icon: { kind: 'local-file', path: '/icons/example.png' },
      networks: [{ name: 'synthetic_net', aliases: ['service', 'synthetic-one'] }],
    }] });
    assert.doesNotMatch(result.stdout + result.stderr, /SECRET/);
    assert.equal(fs.readFileSync(path.join(item.root, 'calls'), 'utf8').trim().split('\n').length, 6);
    assert.deepEqual(fs.readdirSync(item.temp), []);
    assert.deepEqual(fs.readdirSync(path.join(item.root, 'recovery')), []);
    assert.deepEqual(fs.readdirSync(path.join(item.root, 'requests')), []);
    pass('JSON stdin executes both pinned visible files; both locks held during six fake reads; clean release');

    for (const mode of ['icon-http', 'icon-https', 'icon-credentials', 'icon-unsafe-local']) {
      item = fixture(base);
      result = await run(item, fake, site, { fakeMode: mode }).done;
      assert.equal(result.code, 0, result.stderr);
      assert.deepEqual(JSON.parse(result.stdout).containers[0].icon, { kind: 'other' });
      assert.doesNotMatch(result.stdout + result.stderr, /SECRET|https?:\/\/|example\.invalid/);
      assert.deepEqual(fs.readdirSync(path.join(item.root, 'recovery')), []);
      assert.deepEqual(fs.readdirSync(path.join(item.root, 'requests')), []);
      pass(`${mode} produces only opaque classification and clean release`);
    }

    item = fixture(base);
    result = await run(item, fake, site, { fakeMode: 'mixed' }).done;
    assert.equal(result.code, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout).containers.map(container => container.icon),
      [{ kind: 'local-file', path: '/icons/example.png' }, { kind: 'other' }]);
    assert.doesNotMatch(result.stdout + result.stderr, /SECRET|https?:\/\/|example\.invalid/);
    assert.deepEqual(fs.readdirSync(path.join(item.root, 'recovery')), []);
    assert.deepEqual(fs.readdirSync(path.join(item.root, 'requests')), []);
    pass('mixed local and credential-bearing remote icons remain usable without URL or secret output');

    item = fixture(base);
    const other = fixture(base);
    other.temp = item.temp;
    const first = run(item, fake, site, { fakeMode: 'hold' });
    const second = run(other, fake, site, { fakeMode: 'hold' });
    await Promise.all([waitFor(path.join(item.root, 'ready')), waitFor(path.join(other.root, 'ready'))]);
    const dirs = fs.readdirSync(item.temp);
    assert.equal(dirs.length, 2);
    assert.notEqual(fs.statSync(path.join(item.temp, dirs[0])).ino, fs.statSync(path.join(item.temp, dirs[1])).ino);
    fs.writeFileSync(path.join(item.root, 'release'), '');
    fs.writeFileSync(path.join(other.root, 'release'), '');
    const both = await Promise.all([first.done, second.done]);
    for (const outcome of both) assert.equal(outcome.code, 0, outcome.stderr);
    assert.deepEqual(fs.readdirSync(item.temp), []);
    pass('concurrent transfers use separate owner-only stages and clean their own');

    for (const bad of [{ boot: Buffer.from('bad') }, { runner: Buffer.from('bad') }]) {
      item = fixture(base);
      refused(await run(item, fake, site, bad).done);
      assert.deepEqual(fs.readdirSync(item.temp), []);
      assert.deepEqual(fs.readdirSync(path.join(item.root, 'recovery')), []);
      assert.equal(fs.existsSync(path.join(item.root, 'calls')), false);
    }
    pass('wrong bootstrap or runner hash refuses before stage and guard');

    item = fixture(base);
    fs.chmodSync(item.temp, 0o777);
    refused(await run(item, fake, site).done);
    assert.deepEqual(fs.readdirSync(item.temp), []);
    pass('non-sticky world-writable temporary parent refuses before staging');

    item = fixture(base);
    const actualTemp = item.temp;
    const tempLink = path.join(item.dir, 'temp-link');
    fs.symlinkSync(actualTemp, tempLink, 'dir');
    item.temp = tempLink;
    refused(await run(item, fake, site).done);
    assert.deepEqual(fs.readdirSync(actualTemp), []);
    assert.deepEqual(fs.readdirSync(path.join(item.root, 'recovery')), []);
    pass('symlinked temporary parent refuses before staging and guard');

    for (const trap of ['symlink', 'name']) {
      item = fixture(base);
      const foreign = path.join(item.dir, 'foreign');
      fs.writeFileSync(foreign, 'FOREIGN');
      refused(await run(item, fake, site, { trap, foreign }).done);
      assert.equal(fs.readFileSync(foreign, 'utf8'), 'FOREIGN');
      const stagedDir = path.join(item.temp, fs.readdirSync(item.temp)[0]);
      assert.ok(fs.existsSync(path.join(stagedDir, 'bootstrap.js')));
      assert.deepEqual(fs.readdirSync(path.join(item.root, 'recovery')), []);
      pass(`stage ${trap} insertion refuses and preserves foreign object and temporary evidence`);
    }

    item = fixture(base);
    await withHostLock(item.root, async () => {
      refused(await run(item, fake, site).done);
      assert.equal(fs.existsSync(path.join(item.root, 'calls')), false);
      assert.ok(fs.existsSync(path.join(item.root, 'recovery/host.lock')));
      assert.ok(fs.readdirSync(item.temp).length > 0);
    });
    pass('existing real updater lock refuses before Docker and retains private stage');

    for (const relative of ['recovery/native-inventory.json', 'recovery/native-maintenance.json',
      'requests/pending.json', 'requests/pending.lock', 'recovery/native-inventory-runner.js']) {
      item = fixture(base);
      const marker = path.join(item.root, relative);
      if (relative.endsWith('pending.lock')) fs.mkdirSync(marker);
      else fs.writeFileSync(marker, 'FOREIGN');
      refused(await run(item, fake, site).done);
      assert.equal(fs.existsSync(marker), true);
      if (!relative.endsWith('pending.lock')) assert.equal(fs.readFileSync(marker, 'utf8'), 'FOREIGN');
      assert.equal(fs.existsSync(path.join(item.root, 'calls')), false);
      assert.ok(fs.readdirSync(item.temp).length > 0);
    }
    pass('all five foreign marker types refuse before Docker and remain intact');

    for (const mode of ['error', 'change', 'pschange', 'empty', 'duplicate', 'malformed',
      'icon-nonstring', 'icon-change']) {
      item = fixture(base);
      result = await run(item, fake, site, { fakeMode: mode }).done;
      refused(result);
      assert.ok(fs.readdirSync(item.temp).length > 0);
      assert.deepEqual(fs.readdirSync(path.join(item.root, 'recovery')), []);
      assert.deepEqual(fs.readdirSync(path.join(item.root, 'requests')), []);
      assert.doesNotMatch(result.stderr, /SECRET/);
      if (mode === 'error') {
        await withHostLock(item.root, async () => {});
        assert.ok(enqueue({ ATHENA_UPDATE_REQUEST_DIR: path.join(item.root, 'requests') },
          { version: '0.0.0', image: 'synthetic' }).id);
      }
      pass(`${mode} refuses without output and releases verified-owned guard custody`);
    }

    for (const mode of ['overlarge', 'timeout', 'signal', 'spawn']) {
      item = fixture(base);
      result = await run(item, fake, site, mode === 'spawn'
        ? { docker: path.join(item.dir, 'missing-executable') } : { fakeMode: mode }).done;
      refused(result);
      assert.ok(fs.readdirSync(item.temp).length > 0);
      assert.ok(fs.existsSync(path.join(item.root, 'recovery/host.lock')));
      assert.ok(fs.existsSync(path.join(item.root, 'requests/pending.lock/owner.json')));
      assert.doesNotMatch(result.stderr, /SECRET/);
      pass(`${mode} refuses without output and retains uncertain guard custody`);
    }

    for (const disruption of ['pending-request', 'host-lock', 'pending-lock', 'inventory-marker', 'runner-file']) {
      item = fixture(base);
      const active = run(item, fake, site, { fakeMode: 'hold-error' });
      await waitFor(path.join(item.root, 'ready'));
      const host = path.join(item.root, 'recovery/host.lock');
      const pending = path.join(item.root, 'requests/pending.lock');
      const marker = path.join(item.root, 'recovery/native-inventory.json');
      let foreign;
      if (disruption === 'pending-request') {
        foreign = path.join(item.root, 'requests/pending.json');
        fs.writeFileSync(foreign, 'FOREIGN');
      } else if (disruption === 'host-lock') {
        fs.renameSync(host, `${host}.displaced`);
        foreign = host;
        fs.writeFileSync(foreign, 'FOREIGN');
      } else if (disruption === 'pending-lock') {
        fs.renameSync(pending, `${pending}.displaced`);
        fs.mkdirSync(pending);
        foreign = path.join(pending, 'FOREIGN');
        fs.writeFileSync(foreign, 'FOREIGN');
      } else if (disruption === 'inventory-marker') {
        foreign = marker;
        fs.writeFileSync(foreign, 'FOREIGN');
      } else {
        foreign = path.join(item.temp, fs.readdirSync(item.temp)[0], 'runner.js');
        fs.writeFileSync(foreign, 'FOREIGN');
      }
      fs.writeFileSync(path.join(item.root, 'release'), '');
      result = await active.done;
      refused(result);
      assert.equal(fs.readFileSync(foreign, 'utf8'), 'FOREIGN');
      assert.ok(fs.existsSync(host));
      assert.ok(fs.existsSync(pending));
      pass(`routine error with ${disruption} retains uncertain or foreign custody`);
    }

    item = fixture(base);
    let holder = run(item, fake, site, { fakeMode: 'hold' });
    await waitFor(path.join(item.root, 'ready'));
    assert.throws(() => enqueue({ ATHENA_UPDATE_REQUEST_DIR: path.join(item.root, 'requests') },
      { version: '0.0.0', image: 'synthetic' }), /already queued/);
    assert.throws(() => withHostLock(item.root, () => {}), /EEXIST/);
    const staged = path.join(item.temp, fs.readdirSync(item.temp)[0]);
    assert.equal(fs.statSync(staged).mode & 0o777, 0o700);
    assert.equal(fs.statSync(path.join(staged, 'bootstrap.js')).mode & 0o777, 0o600);
    assert.equal(fs.statSync(path.join(staged, 'runner.js')).mode & 0o777, 0o600);
    fs.writeFileSync(path.join(item.root, 'release'), '');
    result = await holder.done;
    assert.equal(result.code, 0, result.stderr);
    assert.ok(enqueue({ ATHENA_UPDATE_REQUEST_DIR: path.join(item.root, 'requests') },
      { version: '0.0.0', image: 'synthetic' }).id);
    pass('real enqueue and updater contend while file runner executes; enqueue succeeds on release');

    for (const name of ['bootstrap.js', 'runner.js']) {
      item = fixture(base);
      holder = run(item, fake, site, { fakeMode: 'hold' });
      await waitFor(path.join(item.root, 'ready'));
      const stage = path.join(item.temp, fs.readdirSync(item.temp)[0], name);
      fs.writeFileSync(stage, 'FOREIGN');
      fs.writeFileSync(path.join(item.root, 'release'), '');
      result = await holder.done;
      refused(result);
      assert.equal(fs.readFileSync(stage, 'utf8'), 'FOREIGN');
      assert.ok(fs.readdirSync(item.temp).length > 0);
      pass(`${name} tampering during runner is detected and retained`);
    }

    item = fixture(base);
    holder = run(item, fake, site, { fakeMode: 'hold' });
    await waitFor(path.join(item.root, 'ready'));
    const stagedDir = path.join(item.temp, fs.readdirSync(item.temp)[0]);
    fs.renameSync(stagedDir, `${stagedDir}.displaced`);
    fs.mkdirSync(stagedDir, { mode: 0o700 });
    fs.writeFileSync(path.join(stagedDir, 'FOREIGN'), 'preserve');
    fs.writeFileSync(path.join(item.root, 'release'), '');
    result = await holder.done;
    refused(result);
    assert.equal(fs.readFileSync(path.join(stagedDir, 'FOREIGN'), 'utf8'), 'preserve');
    assert.ok(fs.existsSync(path.join(`${stagedDir}.displaced`, 'bootstrap.js')));
    pass('directory replacement before cleanup preserves foreign directory and original stage');

    item = fixture(base);
    holder = run(item, fake, site, { fakeMode: 'hold' });
    await waitFor(path.join(item.root, 'ready'));
    const retainedDir = path.join(item.temp, fs.readdirSync(item.temp)[0]);
    fs.chmodSync(item.temp, 0o777);
    fs.writeFileSync(path.join(item.root, 'release'), '');
    result = await holder.done;
    refused(result);
    assert.ok(fs.existsSync(path.join(retainedDir, 'bootstrap.js')));
    assert.ok(fs.existsSync(path.join(retainedDir, 'runner.js')));
    pass('temporary parent mode change prevents cleanup and retains staged files');

    item = fixture(base);
    holder = run(item, fake, site, { trap: 'crash', foreign: '' });
    await waitFor(path.join(item.dir, 'trap-ready'));
    holder.child.kill('SIGKILL');
    result = await holder.done;
    assert.equal(result.signal, 'SIGKILL');
    assert.deepEqual(fs.readdirSync(path.join(item.root, 'recovery')), []);
    assert.equal(fs.existsSync(path.join(item.root, 'calls')), false);
    assert.ok(fs.readdirSync(item.temp).length > 0);
    pass('pre-guard SIGKILL preserves stage and performs no fake Docker reads');

    item = fixture(base);
    holder = run(item, fake, site, { fakeMode: 'hold' });
    await waitFor(path.join(item.root, 'ready'));
    holder.child.kill('SIGKILL');
    result = await holder.done;
    assert.equal(result.signal, 'SIGKILL');
    assert.ok(fs.existsSync(path.join(item.root, 'recovery/host.lock')));
    assert.ok(fs.existsSync(path.join(item.root, 'requests/pending.lock/owner.json')));
    assert.ok(fs.readdirSync(item.temp).length > 0);
    const fakePid = Number(fs.readFileSync(path.join(item.root, 'ready'), 'utf8'));
    fs.writeFileSync(path.join(item.root, 'release'), '');
    const deadline = Date.now() + 5000;
    for (;;) {
      try { process.kill(fakePid, 0); }
      catch (error) {
        if (error.code === 'ESRCH') break;
        throw error;
      }
      if (Date.now() > deadline) throw new Error('fake read worker did not settle');
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    await new Promise(resolve => setTimeout(resolve, 150));
    assert.ok(fs.existsSync(path.join(item.root, 'recovery/host.lock')));
    assert.ok(fs.existsSync(path.join(item.root, 'requests/pending.lock/owner.json')));
    pass('transfer SIGKILL retains stage and guard locks; orphan read worker can continue');

    console.log(`RESULT ${count} controls passed; synthetic fixture only`);
  } finally { fs.rmSync(base, { recursive: true }); }
}
main().catch(error => { console.error(error.stack); process.exitCode = 1; });
