'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const {
  slotCandidate, prepareEdit, publishEdit, rollbackEdit, cleanupEdit,
  validateCandidate, checkpointBaseline, transaction,
} = require('../scripts/full-checkpoint-native-slots.cjs');
const host = require('../scripts/full-checkpoint-deploy.cjs');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'athena-native-slots-'));
const mind = 'local/mind', voice = 'local/voice';
const models = { 'frost-mind': mind, 'frost-voice': voice };
const original = Buffer.from(JSON.stringify({
  agents: {
    defaults: { model: { primary: mind }, models: { [mind]: {} } },
    entries: {
      'frost-mind': {
        model: { primary: mind }, modelPolicy: { allow: ['local/*'] },
        models: { [mind]: { params: { extraBody: { cache_prompt: true } } } },
      },
      'frost-voice': { model: { primary: voice }, tools: { allow: [] } },
      forge: { model: 'frontier/example', modelPolicy: { allow: ['frontier/*'] } },
    },
  },
  plugins: { entries: { example: { enabled: true } } },
}, null, 2) + '\n');
const sha = value => crypto.createHash('sha256').update(value).digest('hex');
const cfg = { containers: { app: 'app', gateway: 'gateway' }, openclawConfigDir: root };
const values = { positional: 'fixture', config: '/private/fixture', 'mind-model': mind, 'voice-model': voice };

function fresh() {
  const file = path.join(root, 'openclaw.json');
  fs.writeFileSync(file, original, { mode: 0o600 });
  return file;
}

function controls(failure) {
  const events = [];
  const state = {
    directory: 'fixture', writerStates: { app: true, gateway: true },
    auxiliaryWriterImages: {}, databaseFence: { fixture: true },
  };
  const stopped = { value: true };
  let published;
  const mark = name => {
    events.push(name);
    if (failure === name) throw new Error(`injected ${name}`);
  };
  const ops = {
    docker: () => '',
    checkpoint: (name, config, options) => {
      mark('checkpoint');
      assert.equal(name, 'fixture');
      assert.equal(config, cfg);
      assert.deepEqual(options, { leaveStopped: true, lockHeld: true });
      return state;
    },
    restoreDryRun: (_, held) => { mark('dry-run'); assert.equal(held, true); },
    checkpointBaseline: () => ({ hash: sha(original), gatewayImage: 'fixture-image' }),
    assertStoppedWindow: () => { mark('stopped'); assert(stopped.value); },
    verifyOriginal: (_, baseline) => {
      mark('original');
      assert.equal(sha(fs.readFileSync(path.join(root, 'openclaw.json'))), baseline.hash);
    },
    prepareEdit: (...args) => { mark('prepare'); return prepareEdit(...args); },
    gatewayImage: () => 'fixture-image',
    validateCandidate: (_, edit) => {
      mark('validate');
      assert.equal(sha(fs.readFileSync(edit.staged)), edit.candidateHash);
    },
    publishEdit: edit => {
      mark('publish');
      publishEdit(edit);
      published = edit;
      if (failure === 'publish-after') throw new Error('injected failure after rename');
    },
    rollbackEdit: edit => { mark('rollback'); rollbackEdit(edit); },
    cleanupEdit: edit => { mark('cleanup'); cleanupEdit(edit); },
    restoreDatabaseWriterFence: () => mark('unfence'),
    updateDatabaseWriterFence: () => mark('refence'),
    stopStack: () => { mark('stop'); stopped.value = true; },
    restoreWriterStates: () => { mark('restart'); stopped.value = false; },
    verifyStarted: (_, __, edit) => {
      if (failure === 'changed-after-start') {
        fs.writeFileSync(edit.target, '{"external":true}\n');
        throw new Error('injected external change');
      }
      mark('verify');
      assert.equal(sha(fs.readFileSync(edit.target)), edit.candidateHash);
    },
    verifyWriterStates: () => { mark('verify-writers'); assert.equal(stopped.value, false); },
  };
  return { ops, events, stopped, get published() { return published; } };
}

try {
  const expected = JSON.parse(original);
  expected.agents.entries['frost-mind'].models[mind].params.extraBody.id_slot = 0;
  expected.agents.entries['frost-voice'].models = { [voice]: { params: { extraBody: { id_slot: 0 } } } };
  assert.deepEqual(JSON.parse(slotCandidate(original, models)), expected,
    'only the two agent/model slots change; policy, tools and cache options are preserved');
  assert.throws(() => slotCandidate(original, { ...models, 'frost-mind': 'local/other' }), /primary model differs/);
  const conflicting = JSON.parse(original);
  conflicting.agents.entries['frost-mind'].models[mind].params.extraBody.id_slot = 1;
  assert.throws(() => slotCandidate(Buffer.from(JSON.stringify(conflicting)), models), /conflicting slot/);
  assert.throws(() => slotCandidate(Buffer.from('{}'), models), /missing/);
  assert.throws(() => slotCandidate(Buffer.from('not JSON'), models), /strict JSON/);
  assert.throws(() => slotCandidate(Buffer.from(JSON.stringify(expected)), models), /already present/);

  const savedDocker = host.docker;
  const savedLoadManifest = host.loadManifest;
  try {
    const archive = path.join(root, 'fixture.tar.gz');
    const archiveSource = path.join(root, 'archive-source');
    fs.mkdirSync(archiveSource);
    fs.writeFileSync(path.join(archiveSource, 'openclaw.json'), original);
    fs.writeFileSync(path.join(archiveSource, 'unrelated'), 'fixture');
    fresh();
    execFileSync('tar', ['-czf', archive, '-C', archiveSource, 'unrelated'], { stdio: 'pipe' });
    host.loadManifest = () => ({ openclawConfig: 'fixture.tar.gz', images: { gateway: 'fixture-image' } });
    assert.throws(() => checkpointBaseline({ directory: root }), /does not contain/,
      'a missing exact archive member is rejected');
    execFileSync('tar', ['-czf', archive, '-C', archiveSource, '.'], { stdio: 'pipe' });
    assert.deepEqual(checkpointBaseline({ directory: root }),
      { hash: sha(original), gatewayImage: 'fixture-image' });
    fs.unlinkSync(archive);
    fs.rmSync(archiveSource, { recursive: true });
    let calls = [];
    host.docker = args => { calls.push(args); return args[0] === 'image' ? 'null' : ''; };
    const staged = prepareEdit(root, models);
    validateCandidate(cfg, staged, 'sha256:fixture', { inspect: () => ({ exists: false }) });
    assert.equal(calls.length, 2);
    assert(calls[1].includes('--read-only'));
    assert.equal(calls[1][calls[1].indexOf('--network') + 1], 'none');
    assert.equal(calls[1][calls[1].indexOf('--pull') + 1], 'never');
    assert(calls[1].some(arg => arg.endsWith(',readonly')), 'candidate bind is read-only');
    calls = [];
    let inspections = 0, owner;
    host.docker = args => {
      calls.push(args);
      if (args[0] === 'image') return 'null';
      if (args[0] === 'run') {
        owner = args[args.indexOf('--label') + 1].split('=')[1];
        throw new Error('injected validator timeout');
      }
      assert.equal(args[0], 'rm');
      return '';
    };
    assert.throws(() => validateCandidate(cfg, staged, 'sha256:fixture', {
      inspect: () => ++inspections === 2 ? { exists: true, owner } : { exists: false },
    }), /injected validator timeout/);
    assert.deepEqual(calls.map(args => args[0]), ['image', 'run', 'rm'],
      'a timed-out owned validator is removed and absence is verified');
    calls = [];
    inspections = 0;
    assert.throws(() => validateCandidate(cfg, staged, 'sha256:fixture', {
      inspect: () => ++inspections === 2 ? { exists: true, owner: 'other-owner' } : { exists: false },
    }), /identity changed; refusing cleanup/);
    assert.deepEqual(calls.map(args => args[0]), ['image', 'run'],
      'validator cleanup never removes a differently owned container');
    host.docker = () => JSON.stringify({ '/declared-volume': {} });
    assert.throws(() => validateCandidate(cfg, staged, 'sha256:fixture',
      { inspect: () => ({ exists: false }) }), /declares volumes/);
    cleanupEdit(staged);
  } finally {
    host.docker = savedDocker;
    host.loadManifest = savedLoadManifest;
  }

  let file = fresh();
  let edit = prepareEdit(root, models);
  fs.writeFileSync(file, '{"external":true}\n');
  assert.throws(() => publishEdit(edit), /revision or prepared file changed/);
  assert.equal(fs.readFileSync(file, 'utf8'), '{"external":true}\n', 'stale guard preserves external change');
  cleanupEdit(edit);

  file = fresh();
  edit = prepareEdit(root, models);
  publishEdit(edit);
  assert.deepEqual(JSON.parse(fs.readFileSync(file)), expected);
  rollbackEdit(edit);
  assert.deepEqual(fs.readFileSync(file), original, 'rollback restores original bytes');
  cleanupEdit(edit);

  fresh();
  let test = controls();
  transaction(cfg, values, test.ops);
  assert.deepEqual(JSON.parse(fs.readFileSync(file)), expected);
  assert(test.events.indexOf('dry-run') < test.events.indexOf('publish'));
  assert(test.events.lastIndexOf('stopped') < test.events.indexOf('publish'));
  assert(test.events.indexOf('publish') < test.events.indexOf('restart'));
  assert(test.events.indexOf('verify') < test.events.indexOf('cleanup'));
  assert.deepEqual(fs.readdirSync(root), ['openclaw.json']);

  for (const phase of ['dry-run', 'prepare', 'validate', 'publish', 'publish-after', 'verify']) {
    fresh();
    test = controls(phase);
    assert.throws(() => transaction(cfg, values, test.ops),
      /original config and writer states restored/, `${phase} reports verified recovery`);
    assert.deepEqual(fs.readFileSync(file), original, `${phase} restores original bytes`);
    assert(test.events.includes('verify-writers'));
    if (phase === 'verify') {
      assert(test.events.indexOf('refence') < test.events.indexOf('stop'));
      assert(test.events.indexOf('stop') < test.events.indexOf('rollback'));
    }
    assert.deepEqual(fs.readdirSync(root), ['openclaw.json']);
  }

  fresh();
  test = controls('changed-after-start');
  assert.throws(() => transaction(cfg, values, test.ops),
    /automatic recovery was not verified.*refusing automatic recovery/);
  assert.equal(test.stopped.value, true, 'unexpected config change leaves writers stopped');
  assert.equal(fs.readFileSync(file, 'utf8'), '{"external":true}\n',
    'recovery does not overwrite an unexpected config change');
  assert(fs.existsSync(test.published.backup), 'original recovery copy is retained');
  cleanupEdit(test.published);

  fresh();
  test = controls('verify-writers');
  const normalVerify = test.ops.verifyStarted;
  test.ops.verifyStarted = (...args) => { normalVerify(...args); throw new Error('injected health failure'); };
  assert.throws(() => transaction(cfg, values, test.ops), /automatic recovery was not verified/);
  assert.equal(test.stopped.value, true, 'failed recovery verification re-fences and stops writers');
  assert.equal(test.events.filter(item => item === 'refence').length, 2);
  cleanupEdit(test.published);

  fresh();
  test = controls('checkpoint');
  assert.throws(() => transaction(cfg, values, test.ops), /injected checkpoint/);
  assert(!test.events.includes('publish'));
  console.log('full-checkpoint-native-slots: ok');
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
