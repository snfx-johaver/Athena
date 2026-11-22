'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const YAML = require('yaml');
const { packageRecord, descriptor, stepOutput, requirePinnedBytes, provisionBubblewrap } =
  require('../scripts/synthetic-control-image.cjs');
const {
  SCRIPTS, runnerGate, localDaemonGate, daemonGate, runGatedImageBuild, imageAbsenceGate, containerAbsenceGate, imageGate,
  containerGate, outcomeGate,
  runContainerControls,
} = require('../scripts/qualify-disposable-container-controls.cjs');

const env = { ATHENA_DISPOSABLE_VM_ACK: 'fresh-github-hosted-ubuntu-24.04',
  RUNNER_ENVIRONMENT: 'github-hosted', RUNNER_OS: 'Linux', GITHUB_EVENT_NAME: 'workflow_dispatch',
  GITHUB_RUN_ID: '123', GITHUB_RUN_ATTEMPT: '1' };
const release = { ID: 'ubuntu', VERSION_ID: '24.04' };
const socket = { isSocket: () => true, uid: 0 };
if (process.platform === 'linux') {
  assert.doesNotThrow(() => runnerGate(env, release, 'microsoft', socket, 0));
}
for (const mutation of [
  { ATHENA_DISPOSABLE_VM_ACK: '' }, { RUNNER_ENVIRONMENT: 'self-hosted' },
  { RUNNER_OS: 'Windows' }, { GITHUB_EVENT_NAME: 'push' }, { GITHUB_RUN_ID: 'invalid' },
]) {
  assert.throws(() => runnerGate({ ...env, ...mutation }, release, 'microsoft', socket, 0), /gates not satisfied/);
}
assert.throws(() => runnerGate(env, release, 'none', socket, 0), /gates not satisfied/);
assert.throws(() => runnerGate(env, release, 'microsoft', { ...socket, uid: 1 }, 0), /gates not satisfied/);
assert.throws(() => runnerGate(env, release, 'microsoft', socket, 1000), /gates not satisfied/);
const unix = 'Num RefCount Protocol Flags Type St Inode Path\n000: 00000002 00000000 00010000 0001 01 123 /run/docker.sock\n';
assert.doesNotThrow(() => localDaemonGate('321', '/usr/bin/dockerd', 'Uid:\t0\t0\t0\t0', unix, ['socket:[123]']));
assert.throws(() => localDaemonGate('321', '/usr/bin/dockerd', 'Uid:\t0\t0\t0\t0', unix, ['socket:[456]']),
  /identity not established/);
assert.throws(() => localDaemonGate('321', '/tmp/dockerd', 'Uid:\t0\t0\t0\t0', unix, ['socket:[123]']),
  /identity not established/);

const imageId = `sha256:${'a'.repeat(64)}`, imageLabel = 'c'.repeat(32);
const image = { Id: imageId, Os: 'linux', Architecture: 'amd64',
  Config: { Volumes: null, Labels: { 'org.athena.synthetic-image': imageLabel } },
  RepoTags: null, RepoDigests: null };
const info = { ID: 'synthetic-daemon', DockerRootDir: '/var/lib/docker', CgroupVersion: '2',
  DefaultRuntime: 'runc', SecurityOptions: ['name=seccomp,profile=default'] };
assert.doesNotThrow(() => daemonGate(info, ''));
for (const bad of [
  { ...info, CgroupVersion: '1' }, { ...info, SecurityOptions: [] },
  { ...info, DefaultRuntime: 'other' }, { ...info, DockerRootDir: '/other' },
]) assert.throws(() => daemonGate(bad, ''), /not suitable/);
assert.throws(() => daemonGate(info, 'foreign-container'), /not suitable/);
const events = [];
const build = () => runGatedImageBuild(() => events.push('gate'), () => {
  events.push('provision'); return 'pinned-executable';
}, executable => { events.push(executable); return 'image'; });
assert.equal(build(), 'image');
assert.deepEqual(events, ['gate', 'provision', 'gate', 'pinned-executable']);
assert.throws(() => runGatedImageBuild(() => { throw new Error('gate rejected'); },
  () => { throw new Error('unexpected provision'); }, () => {}), /gate rejected/);
let rechecks = 0;
assert.throws(() => runGatedImageBuild(() => { if (++rechecks === 2) throw new Error('changed'); },
  () => 'pinned-executable', () => { throw new Error('unexpected build'); }), /changed/);
assert.throws(() => runGatedImageBuild(() => {}, () => { throw new Error('provision refused'); },
  () => { throw new Error('unexpected build'); }), /provision refused/);
assert.doesNotThrow(() => imageAbsenceGate(`sha256:${'d'.repeat(64)}\n`, imageId));
assert.throws(() => imageAbsenceGate(`${imageId}\n`, imageId), /present or image inventory/);
assert.throws(() => imageAbsenceGate('invalid', imageId), /present or image inventory/);
assert.doesNotThrow(() => containerAbsenceGate('d'.repeat(64), 'b'.repeat(64)));
assert.throws(() => containerAbsenceGate('b'.repeat(64), 'b'.repeat(64)), /removal was not verified/);
assert.throws(() => containerAbsenceGate('bad', 'b'.repeat(64)), /removal was not verified/);
assert.doesNotThrow(() => imageGate(image, imageId, imageLabel));
assert.throws(() => imageGate(image, imageId, 'foreign'), /ownership or isolation changed/);
assert.throws(() => imageGate({ ...image, RepoTags: ['other:latest'] }, imageId, imageLabel),
  /ownership or isolation changed/);
assert.throws(() => imageGate({ ...image, Config: { ...image.Config, Volumes: { '/data': {} } } },
  imageId, imageLabel), /ownership or isolation changed/);

const bytes = Buffer.from('synthetic-package-file');
const pin = { size: bytes.length, sha256: crypto.createHash('sha256').update(bytes).digest('hex') };
assert.doesNotThrow(() => requirePinnedBytes(bytes, pin, 'fixture'));
assert.throws(() => requirePinnedBytes(Buffer.from('foreign'), pin, 'fixture'), /size or SHA-256 mismatch/);
assert.throws(() => requirePinnedBytes(Buffer.alloc(bytes.length), pin, 'fixture'), /size or SHA-256 mismatch/);
assert.throws(() => requirePinnedBytes('synthetic-package-file', pin, 'fixture'), /size or SHA-256 mismatch/);
const stepResult = { error: null, signal: null, status: 0, stdout: 'SYNTHETIC_RUNTIME_OK\n', stderr: '' };
assert.equal(stepOutput('/usr/bin/bwrap', stepResult), 'SYNTHETIC_RUNTIME_OK');
for (const code of ['ENOENT', 'EACCES', 'ETIMEDOUT', 'ENOBUFS']) {
  assert.throws(() => stepOutput('/usr/bin/bwrap', { ...stepResult, error: { code } }),
    new RegExp(`spawn error ${code}`));
}
assert.throws(() => stepOutput('/usr/bin/bwrap', { ...stepResult, error: { code: 'private-value' } }),
  /spawn error unknown/);
assert.throws(() => stepOutput('/usr/bin/bwrap', { ...stepResult, signal: 'SIGKILL', status: null }),
  /signal SIGKILL/);
assert.throws(() => stepOutput('/usr/bin/bwrap', { ...stepResult, status: 1,
  stderr: 'private-value: Operation not permitted' }), error =>
  /exit 1; stderr contains Operation not permitted/.test(error.message) && !error.message.includes('private-value'));
assert.throws(() => stepOutput('/usr/bin/bwrap', { ...stepResult, status: null, stderr: 'private-value' }),
  error => /exit unknown/.test(error.message) && !error.message.includes('private-value'));
if (process.platform === 'linux') {
  const missing = spawnSync('/nonexistent-athena-fixture/bwrap', [], { encoding: 'utf8' });
  assert.throws(() => stepOutput('/usr/bin/bwrap', missing), /spawn error ENOENT/);
  const denied = spawnSync('/bin/sh', ['-c', "printf 'private-value: Permission denied\\n' >&2; exit 7"],
    { encoding: 'utf8' });
  assert.throws(() => stepOutput('/usr/bin/bwrap', denied), error =>
    /exit 7; stderr contains Permission denied/.test(error.message) && !error.message.includes('private-value'));
}
const stat = { isFile: () => true, uid: 0, mode: 0o755, size: bytes.length };
const source = '/usr/lib/synthetic-fixture', owner = `fixture-package: ${source}`;
const sums = `${crypto.createHash('md5').update(bytes).digest('hex')}  ${source.slice(1)}\n`;
assert.doesNotThrow(() => packageRecord(source, stat, bytes, owner, sums));
assert.throws(() => packageRecord(source, { ...stat, uid: 1 }, bytes, owner, sums), /not a trusted/);
assert.throws(() => packageRecord(source, { ...stat, mode: 0o777 }, bytes, owner, sums), /not a trusted/);
assert.throws(() => packageRecord(source, stat, bytes, `${owner}\n${owner}`, sums), /owner is ambiguous/);
assert.throws(() => packageRecord(source, stat, bytes, owner,
  sums.replace(/^./, char => char === '0' ? '1' : '0')), /checksum mismatch/);
assert.throws(() => packageRecord(source, stat, bytes, owner, `${sums}${sums}`), /checksum mismatch/);
const layer = Buffer.from('synthetic-layer'), built = descriptor(layer, imageLabel);
assert.equal(built.id, `sha256:${crypto.createHash('sha256').update(built.bytes).digest('hex')}`);
assert.deepEqual(JSON.parse(built.manifest), [{ Config: built.configName, RepoTags: null, Layers: ['layer.tar'] }]);
assert.deepEqual(JSON.parse(built.bytes).rootfs.diff_ids,
  [`sha256:${crypto.createHash('sha256').update(layer).digest('hex')}`]);
assert.notEqual(descriptor(layer, 'e'.repeat(32)).id, built.id);
assert.throws(() => descriptor(layer, 'invalid'), /Invalid synthetic image owner/);

const id = 'b'.repeat(64), label = 'c'.repeat(32), name = 'synthetic';
const container = {
  Id: id, Name: `/${name}`, Image: image.Id, Path: '/usr/local/bin/python3',
  Args: ['-I', '-S', '-u', '-c', SCRIPTS.pids], State: { Running: false }, Mounts: [],
  NetworkSettings: { Networks: { none: {} } },
  Config: { Image: image.Id, User: '65534:65534', Labels: { 'org.athena.synthetic-control': label } },
  HostConfig: { NetworkMode: 'none', ReadonlyRootfs: true, Privileged: false, PidsLimit: 20,
    Memory: 100663296, MemorySwap: 100663296, ShmSize: 16777216, CgroupnsMode: 'private',
    NanoCpus: 1000000000, IpcMode: 'private', Runtime: 'runc', RestartPolicy: { Name: 'no' },
    LogConfig: { Type: 'none' }, CapDrop: ['ALL'],
    SecurityOpt: ['no-new-privileges'], Tmpfs: { '/scratch': 'rw,noexec,nosuid,nodev,size=8m,mode=1777' } },
};
const check = value => containerGate(value, id, label, name, image.Id, SCRIPTS.pids);
assert.doesNotThrow(() => check(container));
for (const [field, value] of [
  ['NetworkMode', 'host'], ['ReadonlyRootfs', false], ['PidsLimit', 0], ['Memory', 0],
  ['MemorySwap', -1], ['CgroupnsMode', 'host'], ['Privileged', true],
  ['CapAdd', ['SYS_ADMIN']], ['Binds', ['/run/docker.sock:/run/docker.sock']],
  ['SecurityOpt', ['no-new-privileges', 'seccomp=unconfined']],
  ['IpcMode', 'host'], ['Runtime', 'other'], ['RestartPolicy', { Name: 'always' }],
  ['CapDrop', ['ALL', 'NET_RAW']],
  ['Tmpfs', { '/scratch': 'rw,noexec,nosuid,nodev,size=8m,mode=1777', '/extra': 'rw' }],
]) {
  const bad = structuredClone(container);
  bad.HostConfig[field] = value;
  assert.throws(() => check(bad), /confinement contract/);
}
const foreign = structuredClone(container);
foreign.Config.Labels['org.athena.synthetic-control'] = 'foreign';
assert.throws(() => check(foreign), /confinement contract/);
const volume = structuredClone(container);
volume.Mounts.push({ Destination: '/data' });
assert.throws(() => check(volume), /confinement contract/);
const wrongImage = structuredClone(container);
wrongImage.Image = `sha256:${'d'.repeat(64)}`;
assert.throws(() => check(wrongImage), /confinement contract/);
const extraNetwork = structuredClone(container);
extraNetwork.NetworkSettings.Networks.bridge = {};
assert.throws(() => check(extraNetwork), /confinement contract/);

const result = { status: 0, stdout: 'PIDS_REJECTED\n', signal: null, error: null };
const state = { Running: false, ExitCode: 0, OOMKilled: false };
assert.doesNotThrow(() => outcomeGate('pids', result, state));
assert.throws(() => outcomeGate('pids', { ...result, stdout: '' }, state), /rejecting control failed/);
assert.throws(() => outcomeGate('pids', { ...result, status: 1 }, state), /rejecting control failed/);
const oom = { ...result, status: 137, stdout: 'MEMORY_LIMIT_CONFIRMED\n' };
const oomState = { ...state, ExitCode: 137, OOMKilled: true };
assert.doesNotThrow(() => outcomeGate('memory', oom, oomState));
assert.throws(() => outcomeGate('memory', oom, { ...oomState, OOMKilled: false }), /rejecting control failed/);
assert.throws(() => outcomeGate('memory', { ...oom, stdout: '' }, oomState), /rejecting control failed/);
assert.throws(() => outcomeGate('network', { ...result, signal: 'SIGTERM' }, state), /did not terminate/);

const workflow = YAML.parse(fs.readFileSync(path.join(__dirname, '../.github/workflows/regression.yml'), 'utf8'));
assert.deepEqual(Object.keys(workflow.on), ['workflow_dispatch']);
assert.deepEqual(workflow.permissions, {});
const job = workflow.jobs['synthetic-controls'];
assert.equal(job['runs-on'], 'ubuntu-24.04');
assert.equal(job.services, undefined);
assert.equal(job.container, undefined);
assert.deepEqual(job.steps.map(step => step.id), ['stage-control', 'stage-image', 'run-controls', 'cleanup']);
assert.ok(job.steps.every(step => !step.uses));
assert.ok(job.steps.every(step => /^env -i /.test(step.shell)));
assert.ok(job.steps.every(step => step.run.length < 21000), 'every run block must fit the Actions expression limit');
const workflowRun = job.steps.map(step => step.run).join('\n');
for (const [marker, file] of [['ATHENA_CONTROL_SOURCE', 'qualify-disposable-container-controls.cjs'],
  ['ATHENA_IMAGE_SOURCE', 'synthetic-control-image.cjs']]) {
  const match = workflowRun.match(new RegExp(`<<'${marker}'\\n([\\s\\S]*?)\\n${marker}`));
  assert.ok(match, `${file} must be embedded`);
  const source = Buffer.from(`${match[1]}\n`);
  const expected = Buffer.from(fs.readFileSync(path.join(__dirname, '../scripts', file), 'utf8').replace(/\r\n/g, '\n'));
  assert.deepEqual(source, expected);
  assert.ok(workflowRun.includes(crypto.createHash('sha256').update(source).digest('hex')));
}
assert.doesNotMatch(workflowRun, /github\.token|GITHUB_TOKEN|git (clone|fetch)/);

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'athena-controls-unit-'));
try {
  if (process.platform === 'linux') {
    const selector = workflowRun.match(/select_cached_node\(\) \{\n[\s\S]*?\n\}/);
    assert.ok(selector, 'cached Node selector must be present');
    const cache = path.join(root, 'cache');
    function installNode(version, reported = version, complete = true) {
      const bin = path.join(cache, version, 'x64/bin');
      fs.mkdirSync(bin, { recursive: true });
      fs.writeFileSync(path.join(bin, 'node'), `#!/bin/sh\nprintf '%s\\n' '${reported}'\n`, { mode: 0o755 });
      if (complete) fs.writeFileSync(path.join(cache, version, 'x64.complete'), '');
    }
    const select = () => spawnSync('/bin/bash', ['-c', `${selector[0]}\nselect_cached_node "$1"`, 'selector', cache],
      { encoding: 'utf8' });
    assert.notEqual(select().status, 0, 'missing cache must be rejected');
    installNode('24.19.0');
    installNode('24.23.0', '24.23.0', false);
    assert.notEqual(select().status, 0, 'old and incomplete cached versions must be rejected');
    installNode('24.22.3');
    const selected = select();
    assert.equal(selected.status, 0, selected.stderr);
    assert.equal(selected.stdout.trim(), path.join(cache, '24.22.3/x64/bin/node'));
    installNode('24.22.3', '22.0.0');
    assert.notEqual(select().status, 0, 'version mismatch must be rejected');
    fs.unlinkSync(path.join(cache, '24.22.3/x64/bin/node'));
    assert.notEqual(select().status, 0, 'missing binary must be rejected');
    fs.unlinkSync(path.join(cache, '24.22.3/x64.complete'));
    installNode('25.0.0');
    assert.equal(select().stdout.trim(), path.join(cache, '25.0.0/x64/bin/node'));
    assert.equal(select().status, 0, 'newer major versions must be accepted');
    if (process.getuid() === 0) {
      const downloads = [];
      assert.throws(() => provisionBubblewrap(root, (file, args, options) => {
        downloads.push({ file, args, options });
        return { status: 0, stdout: Buffer.from('tampered'), stderr: Buffer.alloc(0) };
      }), /Bubblewrap package size or SHA-256 mismatch/);
      assert.equal(downloads.length, 1, 'tampered package must be rejected before extraction');
      assert.equal(downloads[0].file, '/usr/bin/curl');
      assert.deepEqual(downloads[0].options.env, { PATH: '/usr/bin:/bin', LANG: 'C' });
      assert.ok(downloads[0].args.includes('--disable') && downloads[0].args.includes('--noproxy'));
      assert.equal(fs.existsSync(path.join(root, 'bubblewrap.deb')), false);
      const custody = workflowRun.match(/check_custody\(\) \{\n[\s\S]*?\n\}/);
      assert.ok(custody, 'custody check must be present');
      const owned = path.join(root, 'owned');
      fs.mkdirSync(owned, { mode: 0o700 });
      const identity = fs.statSync(owned);
      const marker = `123:1:${identity.dev}:${identity.ino}:0:700:directory\n`;
      fs.writeFileSync(path.join(owned, '.owner'), marker, { mode: 0o600 });
      const check = () => spawnSync('/bin/bash', ['-c',
        `sudo() { shift; "$@"; }\nrun_id=123 run_attempt=1 source_dir="$1"\n${custody[0]}\ncheck_custody`,
        'custody', owned], { encoding: 'utf8' });
      assert.equal(check().status, 0, 'owned source directory must be accepted');
      fs.writeFileSync(path.join(owned, '.owner'), 'foreign\n');
      assert.notEqual(check().status, 0, 'changed owner marker must be rejected');
      fs.writeFileSync(path.join(owned, '.owner'), marker);
      fs.renameSync(owned, path.join(root, 'original-owned'));
      fs.mkdirSync(owned, { mode: 0o700 });
      fs.writeFileSync(path.join(owned, '.owner'), marker, { mode: 0o600 });
      assert.notEqual(check().status, 0, 'replacement directory inode must be rejected');

      const sourceDir = path.join(root, 'workflow-owned');
      const step = index => {
        const body = job.steps[index].run
          .replace('${{ github.run_id }}', '123')
          .replace('${{ github.run_attempt }}', '1')
          .replace('source_dir="/tmp/athena-probe-source-$run_id-$run_attempt"', 'source_dir="$1"');
        return spawnSync('/bin/bash', ['-c', `sudo() { shift; "$@"; }\n${body}`, 'step', sourceDir],
          { encoding: 'utf8' });
      };
      fs.mkdirSync(sourceDir, { mode: 0o700 });
      fs.writeFileSync(path.join(sourceDir, 'foreign'), 'retain');
      assert.notEqual(step(0).status, 0, 'existing directory must not be claimed');
      assert.equal(fs.readFileSync(path.join(sourceDir, 'foreign'), 'utf8'), 'retain');
      fs.unlinkSync(path.join(sourceDir, 'foreign'));
      fs.rmdirSync(sourceDir);
      for (const index of [0, 1]) {
        const result = step(index);
        assert.equal(result.status, 0, result.stderr);
      }
      fs.writeFileSync(path.join(sourceDir, 'foreign'), 'retain');
      assert.notEqual(step(3).status, 0, 'unexpected entry must block cleanup');
      assert.equal(fs.readFileSync(path.join(sourceDir, 'foreign'), 'utf8'), 'retain');
      assert.ok(fs.existsSync(path.join(sourceDir, 'qualify-disposable-container-controls.cjs')));
      fs.unlinkSync(path.join(sourceDir, 'foreign'));
      const cleaned = step(3);
      assert.equal(cleaned.status, 0, cleaned.stderr);
      assert.equal(fs.existsSync(sourceDir), false);
    }
  }
  const archive = path.join(root, 'synthetic.tar');
  fs.writeFileSync(archive, 'synthetic image archive');
  const archiveSha256 = crypto.createHash('sha256').update(fs.readFileSync(archive)).digest('hex');
  function exercise(options = {}) {
    const record = { image: null, containers: [], complete: false };
    const events = [], created = new Map();
    let imageInspections = 0, count = 0, removedImage = false, removedContainer;
    const ok = (stdout = '') => ({ status: 0, stdout, signal: null, error: null });
    const fail = () => ({ status: 1, stdout: '', signal: null, error: null });
    function docker(args) {
      events.push({ type: 'docker', args, record: structuredClone(record) });
      if (args[0] === 'container' && args[1] === 'ls') {
        return ok(options.foreignBeforeLoad ? 'foreign' : options.containerRmNoop && removedContainer || '');
      }
      if (args[0] === 'image' && args[1] === 'ls') {
        return ok(options.existingImage || (options.imageRmNoop && removedImage) ? `${imageId}\n` : '');
      }
      if (args[0] === 'image' && args[1] === 'load') return options.failLoad ? fail() : ok();
      if (args[0] === 'image' && args[1] === 'inspect') {
        imageInspections++;
        if (options.missingAfterLoad) return fail();
        const fixture = structuredClone(image);
        if (options.foreignImage && imageInspections > 1) fixture.Config.Labels['org.athena.synthetic-image'] = 'foreign';
        return ok(JSON.stringify([fixture]));
      }
      if (args[0] === 'image' && args[1] === 'rm') { removedImage = true; return ok(); }
      if (args[0] === 'create') {
        if (options.unknownCreate) return fail();
        const idValue = String(++count).repeat(64), fixture = structuredClone(container);
        fixture.Id = idValue;
        fixture.Name = `/${args[args.indexOf('--name') + 1]}`;
        fixture.Args = args.slice(-5);
        fixture.Config.Labels['org.athena.synthetic-control'] = imageLabel;
        created.set(idValue, fixture);
        return ok(idValue);
      }
      if (args[0] === 'container' && args[1] === 'inspect') {
        const fixture = structuredClone(created.get(args[2]));
        if (options.foreignContainer) fixture.Config.Labels['org.athena.synthetic-control'] = 'foreign';
        return ok(JSON.stringify([fixture]));
      }
      if (args[0] === 'start') {
        const fixture = created.get(args[2]), script = fixture.Args[4];
        const kind = Object.keys(SCRIPTS).find(key => SCRIPTS[key] === script);
        fixture.State = { Running: false, ExitCode: kind === 'memory' ? 137 : 0, OOMKilled: kind === 'memory' };
        if (options.failPids && kind === 'pids') return fail();
        return { ...ok(kind === 'memory' ? 'MEMORY_LIMIT_CONFIRMED\n' : `${kind.toUpperCase()}_REJECTED\n`),
          status: kind === 'memory' ? 137 : 0 };
      }
      if (args[0] === 'container' && args[1] === 'rm') { removedContainer = args.at(-1); return ok(); }
      throw new Error('Unexpected mocked Docker command');
    }
    let error;
    try {
      runContainerControls({ docker, daemonUnchanged: () => events.push({ type: 'identity' }),
        record, persist: () => {
          if (options.failJournal && record.image?.status === 'loading') throw new Error('synthetic journal failure');
          events.push({ type: 'journal', record: structuredClone(record) });
        },
        image: { id: imageId, archive, archiveSha256: options.badArchive ? '0'.repeat(64) : archiveSha256 },
        runToken: imageLabel, report: () => {} });
    } catch (caught) { error = caught; }
    return { record, events, error };
  }
  const successful = exercise();
  assert.ifError(successful.error);
  assert.equal(successful.record.complete, true);
  const mutations = successful.events.filter(event => event.type === 'docker'
    && (event.args[0] === 'create' || event.args[0] === 'start'
      || (['image', 'container'].includes(event.args[0]) && ['load', 'rm'].includes(event.args[1]))));
  assert.equal(mutations.filter(event => event.args[0] === 'create').length, 4);
  assert.equal(mutations.filter(event => event.args[0] === 'container' && event.args[1] === 'rm').length, 4);
  assert.deepEqual(mutations.at(-1).args, ['image', 'rm', imageId]);
  for (const event of mutations) {
    const journal = successful.events.slice(0, successful.events.indexOf(event))
      .findLast(value => value.type === 'journal').record;
    if (event.args[0] === 'image' && event.args[1] === 'load') assert.equal(journal.image.status, 'loading');
    if (event.args[0] === 'create') assert.equal(journal.containers.at(-1).status, 'creating');
    if (event.args[0] === 'start') assert.equal(journal.containers.at(-1).status, 'starting');
    if (event.args[0] === 'container' && event.args[1] === 'rm') {
      assert.equal(event.args.at(-1), event.record.containers.at(-1).id);
    }
  }
  for (const option of ['foreignBeforeLoad', 'existingImage', 'badArchive', 'failJournal', 'failLoad',
    'missingAfterLoad', 'unknownCreate',
    'foreignContainer', 'foreignImage', 'failPids', 'containerRmNoop', 'imageRmNoop']) {
    const test = exercise({ [option]: true });
    assert.ok(test.error, `${option} must fail`);
    const calls = test.events.filter(event => event.type === 'docker').map(event => event.args);
    if (['foreignBeforeLoad', 'existingImage', 'badArchive', 'failJournal'].includes(option)) {
      assert.equal(calls.some(args => args[0] === 'image' && args[1] === 'load'), false);
    }
    if (['failLoad', 'missingAfterLoad', 'unknownCreate', 'foreignContainer', 'foreignImage', 'containerRmNoop'].includes(option)) {
      assert.equal(calls.some(args => args[0] === 'image' && args[1] === 'rm'), false);
    }
    if (['unknownCreate', 'foreignContainer'].includes(option)) {
      assert.equal(calls.some(args => args[0] === 'container' && args[1] === 'rm'), false);
    }
    if (option === 'failPids') {
      assert.ok(calls.some(args => args[0] === 'container' && args[1] === 'rm'));
      assert.ok(calls.some(args => args[0] === 'image' && args[1] === 'rm'));
      assert.equal(test.record.complete, false);
    }
    if (option === 'imageRmNoop') assert.equal(test.record.image.status, 'removing');
  }
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
console.log('PASS disposable container control gates and rejecting outcomes');
