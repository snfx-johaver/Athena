'use strict';

const assert = require('node:assert/strict');
const {
  SCRIPTS, runnerGate, localDaemonGate, daemonGate, containerGate, outcomeGate,
} = require('../scripts/qualify-disposable-container-controls.cjs');

const env = { ATHENA_DISPOSABLE_VM_ACK: 'fresh-github-hosted-ubuntu-24.04',
  GITHUB_ACTIONS: 'true', RUNNER_ENVIRONMENT: 'github-hosted', ImageOS: 'ubuntu24',
  GITHUB_RUN_ID: '123', GITHUB_RUN_ATTEMPT: '1', ATHENA_PROBE_IMAGE_ID: `sha256:${'a'.repeat(64)}` };
const release = { ID: 'ubuntu', VERSION_ID: '24.04' };
const socket = { isSocket: () => true, uid: 0 };
if (process.platform === 'linux') {
  assert.doesNotThrow(() => runnerGate(env, release, 'microsoft', socket, 0));
}
for (const mutation of [
  { ATHENA_DISPOSABLE_VM_ACK: '' }, { RUNNER_ENVIRONMENT: 'self-hosted' },
  { ImageOS: 'ubuntu22' }, { GITHUB_RUN_ID: 'invalid' }, { ATHENA_PROBE_IMAGE_ID: 'python:latest' },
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

const image = { Id: env.ATHENA_PROBE_IMAGE_ID, Os: 'linux', Config: { Volumes: null } };
const info = { ID: 'synthetic-daemon', DockerRootDir: '/var/lib/docker', CgroupVersion: '2',
  DefaultRuntime: 'runc', SecurityOptions: ['name=seccomp,profile=default'] };
assert.doesNotThrow(() => daemonGate(info, '', image));
for (const bad of [
  { ...info, CgroupVersion: '1' }, { ...info, SecurityOptions: [] },
  { ...info, DefaultRuntime: 'other' }, { ...info, DockerRootDir: '/other' },
]) assert.throws(() => daemonGate(bad, '', image), /not suitable/);
assert.throws(() => daemonGate(info, 'foreign-container', image), /not suitable/);
assert.throws(() => daemonGate(info, '', { ...image, Config: { Volumes: { '/data': {} } } }), /not suitable/);

const id = 'b'.repeat(64), label = 'c'.repeat(32), name = 'synthetic';
const container = {
  Id: id, Name: `/${name}`, Path: '/usr/local/bin/python3',
  Args: ['-u', '-c', SCRIPTS.pids], State: { Running: false }, Mounts: [],
  Config: { Image: image.Id, User: '65534:65534', Labels: { 'org.athena.synthetic-control': label } },
  HostConfig: { NetworkMode: 'none', ReadonlyRootfs: true, Privileged: false, PidsLimit: 20,
    Memory: 100663296, MemorySwap: 100663296, ShmSize: 16777216, CgroupnsMode: 'private',
    NanoCpus: 1000000000, LogConfig: { Type: 'none' }, CapDrop: ['ALL'],
    SecurityOpt: ['no-new-privileges'], Tmpfs: { '/scratch': 'rw,noexec,nosuid,nodev,size=8m,mode=1777' } },
};
const check = value => containerGate(value, id, label, name, image.Id, SCRIPTS.pids);
assert.doesNotThrow(() => check(container));
for (const [field, value] of [
  ['NetworkMode', 'host'], ['ReadonlyRootfs', false], ['PidsLimit', 0], ['Memory', 0],
  ['MemorySwap', -1], ['CgroupnsMode', 'host'], ['Privileged', true],
  ['CapAdd', ['SYS_ADMIN']], ['Binds', ['/run/docker.sock:/run/docker.sock']],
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
console.log('PASS disposable container control gates and rejecting outcomes');
