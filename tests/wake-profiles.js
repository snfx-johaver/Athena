'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const express = require('express');
const profiles = require('../public/js/frost/wakeProfiles');
const { inspectWakeModel, MAX_WAKE_MODEL_BYTES } = require('../lib/wakeModel');
const { createWakeProfilesRouter } = require('../lib/wakeProfilesRouter');
const { sanitiseWakeWordReport } = require('../lib/wakeWordReport');

function integer(value) {
  const bytes = [];
  do {
    let byte = value % 128;
    value = Math.floor(value / 128);
    if (value) byte |= 128;
    bytes.push(byte);
  } while (value);
  return Buffer.from(bytes);
}
function scalar(number, value) { return Buffer.concat([integer(number * 8), integer(value)]); }
function field(number, value) {
  const buffer = Buffer.isBuffer(value) ? value : Buffer.from(value);
  return Buffer.concat([integer(number * 8 + 2), integer(buffer.length), buffer]);
}
const message = (...values) => Buffer.concat(values);
function tensorInfo(name, dimensions) {
  return message(field(1, name), field(2, field(1, message(scalar(1, 1),
    field(2, message(...dimensions.map(dimension => field(1, scalar(1, dimension)))))))));
}
function modelFixture({ context = 16, external = false, operation = 'ReduceMean' } = {}) {
  const mean = message(field(1, 'features'), field(2, 'mean'), field(4, operation),
    field(5, message(field(1, 'keepdims'), scalar(3, 0), scalar(20, 2))));
  const sigmoid = message(field(1, 'mean'), field(2, 'probability'), field(4, 'Sigmoid'));
  const graph = message(field(1, mean), field(1, sigmoid), field(2, 'wake-fixture'),
    field(11, tensorInfo('features', [1, context, 96])), field(12, tensorInfo('probability', [])),
    ...(external ? [field(5, message(field(8, 'weights'),
      field(13, message(field(1, 'location'), field(2, 'weights.data'))), scalar(14, 1)))] : []));
  return message(scalar(1, 9), field(2, 'Athena fixture'), field(7, graph), field(8, scalar(2, 13)));
}

test('wake cards preserve literal identity substitutions, phrase specificity and independent variants', () => {
  const config = profiles.normalize(profiles.defaults());
  assert.equal(profiles.matchProfile('Hey Nova, what is new?', config.profiles, 'Nova').profileId, 'briefing');
  assert.equal(profiles.matchProfile('hello NOVA!', config.profiles, 'Nova').profileId, 'ready');
  assert.equal(profiles.matchProfile('noval', config.profiles, 'Nova'), null);
  config.profiles = config.profiles.filter(profile => profile.id !== 'welcome');
  assert.equal(profiles.matchProfile('Hey Nova', config.profiles, 'Nova'), null);
  const profile = config.profiles[1];
  assert.notEqual(profiles.selectResponse(profile, 10, {}, () => 0).text,
    profiles.selectResponse(profile, 10, {}, () => 0.99).text);
  assert.equal(profiles.render('Hello {name}, I am {assistant}', { name: '$& <b>', assistant: '$`' }),
    'Hello $& <b>, I am $`');
});

test('time and verified important updates select replies without fabricating a zero count', () => {
  const profile = { responses: [
    { text: 'fallback', period: 'any', condition: 'always' },
    { text: 'morning', period: 'morning', condition: 'always' },
    { text: 'issues', period: 'any', condition: 'github-issues' },
  ] };
  assert.equal(profiles.selectResponse(profile, 8).text, 'morning');
  assert.equal(profiles.selectResponse(profile, 18).text, 'fallback');
  assert.equal(profiles.selectResponse(profile, 8, { github: { available: false, issueCount: 5 } }).text, 'morning');
  assert.equal(profiles.selectResponse(profile, 8, { github: { available: true, issueCount: 0 } }).text, 'morning');
  assert.equal(profiles.selectResponse(profile, 8, { github: { available: true, issueCount: 5 } }).text, 'issues');
  assert.equal(profiles.selectResponse({ responses: [] }, 8), null);
  assert.deepEqual([4, 5, 11, 12, 16, 17, 21, 22].map(profiles.period),
    ['night', 'morning', 'morning', 'afternoon', 'afternoon', 'evening', 'evening', 'night']);
});

test('configuration rejects duplicate phrases, unsafe model locations, invalid times and unsupported tokens', () => {
  const change = mutate => { const config = profiles.defaults(); mutate(config); return config; };
  for (const config of [
    change(value => { value.modelId = 'https://example.invalid/model.onnx'; }),
    change(value => { value.profiles[1].phrases.push('HEY {assistant}'); }),
    change(value => { value.profiles[0].responses[0].text = '{password}'; }),
    change(value => { value.profiles[0].responses[0].text = 'There are {issueCount} issues'; }),
    change(value => { value.profiles[0].responses[0].period = 'tomorrow'; }),
    change(value => { value.github.repositories = ['owner/repo is:private']; }),
    change(value => { value.github.hours = 0; }),
    change(value => { value.modelProfileId = 'missing'; }),
  ]) assert.throws(() => profiles.normalize(config));
  assert.deepEqual(profiles.normalize({ ...profiles.defaults(), profiles: [], modelProfileId: '' }).profiles, []);
  assert.equal(profiles.invitation(profiles.defaults(), 'wake-word-model', 'Nova'), 'Hey Frost');
  assert.equal(profiles.invitation({ ...profiles.defaults(), modelId: 'custom', modelPhrase: 'Hello computer' },
    'wake-word-model', 'Nova'), 'Hello computer');
  assert.equal(profiles.invitation(profiles.defaults(), 'off', 'Nova'), '');
  const modelId = '00000000-0000-0000-0000-000000000000.onnx';
  assert.equal(sanitiseWakeWordReport({ chunks: 0, modelId }).modelId, modelId);
  assert.equal(sanitiseWakeWordReport({ chunks: 0 }).modelId, null);
});

test('model validation accepts the supported self-contained classifier and rejects incompatible or unsafe containers', () => {
  assert.deepEqual(inspectWakeModel(modelFixture()), { inputName: 'features', outputName: 'probability' });
  for (const buffer of [
    Buffer.from('<html>not an ONNX model</html>'), modelFixture({ context: 8 }),
    modelFixture({ external: true }), modelFixture({ operation: 'Loop' }),
    message(modelFixture(), field(25, Buffer.alloc(0))),
    modelFixture().subarray(0, 40), Buffer.alloc(MAX_WAKE_MODEL_BYTES + 1),
  ]) assert.throws(() => inspectWakeModel(buffer));
});

async function fixture(t, options = {}) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'athena-wake-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const values = new Map([
    ['identity', { userDisplayName: 'Reader', assistantName: 'Nova' }],
    ['settings', { retained: 'preserve', integrations: { retained: 'preserve' } }],
  ]);
  const repository = {
    async get(_scope, key) { return values.has(key) ? structuredClone(values.get(key)) : null; },
    async set(_scope, key, value) {
      if (key === 'wakeModels' && options.failModelWrite) throw new Error('Model catalogue write rejected');
      values.set(key, structuredClone(value));
      return value;
    },
    async setMany(entries) {
      if (options.failSave) throw new Error('Atomic fixture write rejected');
      entries.forEach(entry => values.set(entry.key, structuredClone(entry.value)));
    },
  };
  const app = express();
  app.use(express.json());
  app.use('/voice', createWakeProfilesRouter({
    repository, uploadsDir: directory, uploadMountCheck: () => ({ ok: true }),
    requireAuth(req, res, next) {
      if (req.headers.authorization !== 'fixture') return res.status(401).json({ error: 'Sign in' });
      req.session = { username: 'fixture' };
      next();
    },
    verifyCsrf(req, res, next) {
      if (req.headers['x-csrf-token'] !== 'fixture') return res.status(403).json({ error: 'CSRF rejected' });
      next();
    },
    readGithubCredentials: options.readGithubCredentials || (() => ({ token: 'fixture', repository: 'owner/repo' })),
    fetchImpl: options.fetchImpl || (async () => { throw new Error('Unexpected external request'); }),
  }));
  const server = await new Promise(resolve => {
    const listening = app.listen(0, '127.0.0.1', () => resolve(listening));
  });
  t.after(() => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }));
  const origin = `http://127.0.0.1:${server.address().port}/voice`;
  async function request(url, init = {}) {
    const response = await fetch(origin + url, {
      ...init, headers: { Authorization: 'fixture', 'X-CSRF-Token': 'fixture', ...init.headers },
    });
    return { status: response.status, data: await response.json() };
  }
  async function save(config, extra = {}) {
    return request('/admin/config', { method: 'PUT', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ config, triggerMode: 'speech-then-confirm', preListenerSilenceMs: '', ...extra }) });
  }
  return { request, save, values, directory, app, origin };
}

test('model files use the real session guard before public static admission without a startup forward reference', async t => {
  const f = await fixture(t);
  const uploaded = await f.request('/admin/models', { method: 'POST',
    headers: { 'Content-Type': 'application/octet-stream', 'X-Upload-Name': 'private.onnx' },
    body: modelFixture() });
  const source = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  const admission = source.match(/^app\.use\('\/uploads\/wake',[^\n]+$/m);
  assert.ok(admission);
  assert.ok(admission.index < source.indexOf('app.use(express.static('));
  f.app.use('/uploads/wake', (req, _res, next) => {
    if (req.headers.authorization === 'fixture') req.session = { authenticated: true, createdAt: Date.now() };
    next();
  });
  require('node:vm').runInNewContext(admission[0], {
    app: f.app, sessionGuard: require('../lib/sessionGuard'),
  });
  f.app.use('/uploads', express.static(f.directory));
  const url = new URL(uploaded.data.model.url, f.origin);
  assert.equal((await fetch(url)).status, 401);
  const authenticated = await fetch(url, { headers: { Authorization: 'fixture' } });
  assert.equal(authenticated.status, 200);
  assert.equal(Buffer.from(await authenticated.arrayBuffer()).compare(modelFixture()), 0);
});

test('authenticated settings save/readback is atomic and preserves unrelated identity/integration state', async t => {
  const f = await fixture(t);
  assert.equal((await f.request('/config', { headers: { Authorization: '' } })).status, 401);
  assert.equal((await f.request('/admin/config', { method: 'PUT', headers: { 'X-CSRF-Token': '' } })).status, 403);
  const config = profiles.defaults();
  config.profiles.pop();
  const saved = await f.save(config, { triggerMode: 'off', preListenerSilenceMs: '700' });
  assert.equal(saved.status, 200);
  assert.deepEqual(saved.data.config, config);
  const loaded = await f.request('/config');
  assert.equal(loaded.data.triggerMode, 'off');
  assert.equal(loaded.data.preListenerSilenceMs, '700');
  assert.equal(f.values.get('settings').integrations.retained, 'preserve');
  assert.equal(f.values.get('identity').assistantName, 'Nova');
  assert.equal((await f.save(config, { preListenerSilenceMs: '199' })).status, 400);
  assert.equal((await f.save(config, { triggerMode: 'invalid' })).status, 400);
  const rejected = await fixture(t, { failSave: true });
  assert.equal((await rejected.save(config)).status, 500);
  assert.equal(rejected.values.has('wakeProfiles'), false);
});

test('models upload durably, cannot be forged or deleted while active, and can be removed after switching back', async t => {
  const f = await fixture(t);
  assert.equal((await f.request('/admin/models', { method: 'POST',
    headers: { 'Content-Type': 'application/octet-stream', 'X-Upload-Name': 'wrong.onnx' },
    body: Buffer.from('not a model') })).status, 400);
  const uploaded = await f.request('/admin/models', { method: 'POST',
    headers: { 'Content-Type': 'application/octet-stream', 'X-Upload-Name': 'custom.onnx' },
    body: modelFixture() });
  assert.equal(uploaded.status, 201);
  const model = uploaded.data.model;
  const modelPath = path.join(f.directory, 'wake', model.id);
  assert.equal(fs.readFileSync(modelPath).compare(modelFixture()), 0);
  const config = { ...profiles.defaults(), modelId: model.id, modelPhrase: 'Hello computer' };
  const changed = Buffer.from(modelFixture());
  changed[changed.length - 1] ^= 1;
  fs.writeFileSync(modelPath, changed);
  assert.equal((await f.save(config)).status, 409);
  assert.equal(f.values.has('wakeProfiles'), false, 'A changed file must not be activated');
  fs.unlinkSync(modelPath);
  assert.equal((await f.save(config)).status, 409);
  fs.writeFileSync(modelPath, modelFixture());
  assert.equal((await f.save(config, { triggerMode: 'wake-word-model' })).status, 200);
  assert.equal((await f.request('/config')).data.model.id, model.id);
  assert.equal((await f.request('/admin/models/' + model.id, { method: 'DELETE' })).status, 409);
  assert.equal((await f.save({ ...config, modelId: '00000000-0000-0000-0000-000000000000.onnx' })).status, 400);
  assert.equal((await f.save(profiles.defaults())).status, 200);
  assert.equal((await f.request('/admin/models/' + model.id, { method: 'DELETE' })).status, 200);
  assert.equal(fs.existsSync(path.join(f.directory, 'wake', model.id)), false);
});

test('failed file or catalogue deletion retains a discoverable, retryable model entry', async t => {
  const options = {};
  const f = await fixture(t, options);
  const uploaded = await f.request('/admin/models', { method: 'POST',
    headers: { 'Content-Type': 'application/octet-stream', 'X-Upload-Name': 'retry.onnx' },
    body: modelFixture() });
  const id = uploaded.data.model.id, file = path.join(f.directory, 'wake', id);
  fs.unlinkSync(file);
  fs.mkdirSync(file);
  assert.equal((await f.request('/admin/models/' + id, { method: 'DELETE' })).status, 500);
  assert.equal(f.values.get('wakeModels').length, 1, 'A retained file must not disappear from the catalogue');
  fs.rmdirSync(file);
  fs.writeFileSync(file, modelFixture());
  options.failModelWrite = true;
  assert.equal((await f.request('/admin/models/' + id, { method: 'DELETE' })).status, 500);
  assert.equal(fs.existsSync(file), false);
  assert.equal(f.values.get('wakeModels').length, 1);
  options.failModelWrite = false;
  assert.equal((await f.request('/admin/models/' + id, { method: 'DELETE' })).status, 200);
  assert.equal(f.values.get('wakeModels').length, 0);
});

test('GitHub greetings are opt-in, read-only, scoped, bounded and do not count pull requests as new issues', async t => {
  let calls = 0, credentialReads = 0;
  const f = await fixture(t, {
    readGithubCredentials: () => { credentialReads++; return { token: 'fixture', repository: 'owner/repo' }; },
    fetchImpl: async (url, options) => {
    calls++;
    const parsed = new URL(url);
    assert.equal(parsed.origin, 'https://api.github.com');
    const query = parsed.searchParams.get('q');
    assert.match(query, /repo:owner\/first repo:owner\/second is:issue is:open created:>=/);
    assert.equal(options.method, undefined);
    assert.equal(options.body, undefined);
    assert.ok(options.signal instanceof AbortSignal);
    return { ok: true, json: async () => ({ total_count: 7, incomplete_results: false }) };
  } });
  const config = profiles.defaults();
  assert.equal((await f.request('/greeting?profile=briefing&hour=9')).status, 200);
  assert.equal(calls, 0);
  config.github = { enabled: true, repositories: ['owner/first', 'owner/second'], hours: 12 };
  assert.equal((await f.save(config)).status, 200);
  const result = await f.request('/greeting?profile=briefing&hour=9');
  assert.equal(result.status, 200);
  assert.match(result.data.text, /last 12 hours: 7/);
  assert.deepEqual(result.data.github.repositories, ['owner/first', 'owner/second']);
  await f.request('/greeting?profile=briefing&hour=10');
  assert.equal(calls, 1, 'Concurrent/repeated wakes reuse the short bounded cache');
  const welcome = await f.request('/greeting?profile=welcome&hour=9');
  assert.match(welcome.data.text, /last 12 hours: 7/, 'Enabling briefings must also work with the default wake card');
  const before = credentialReads;
  await f.request('/greeting?profile=ready&hour=9');
  assert.equal(credentialReads, before, 'Unconditional cards must not enter the briefing path, even with cached data');
  assert.equal(calls, 1, 'Unconditional cards do not make contextual requests');
  assert.equal((await f.request('/greeting?profile=welcome&hour=24')).status, 400);
});

test('a failed or incomplete important-update check is spoken as unavailable, never as zero', async t => {
  for (const fetchImpl of [
    async () => { throw new Error('Fixture unavailable'); },
    async () => ({ ok: true, json: async () => ({ total_count: 0, incomplete_results: true }) }),
  ]) {
    const f = await fixture(t, { fetchImpl });
    const config = profiles.defaults();
    config.github.enabled = true;
    await f.save(config);
    const response = await f.request('/greeting?profile=briefing&hour=14');
    assert.equal(response.status, 200);
    assert.match(response.data.text, /briefing is currently unavailable/);
    assert.equal(response.data.github, null);
    assert.doesNotMatch(response.data.text, /issues.*: 0/);
  }
});

test('wake acknowledgement pauses capture before lookup and suppresses late replies after close', async () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'frost', 'VoiceController.js'), 'utf8');
  const start = source.indexOf('  async greet(resolveGreeting) {');
  const end = source.indexOf('\n  /**', start);
  assert.ok(start > 0 && end > start);
  const greet = new Function(`return ({${source.slice(start, end)}}).greet;`)();
  function controller() {
    const calls = [];
    return { calls, _speechGeneration: 0,
      beginConversation() { this.conversationActive = true; },
      _pauseTriggerSources() { calls.push('pause'); },
      _setState(key, value) { calls.push([key, value]); },
      async speak(text, options) { calls.push(['speak', text, options]); },
      _afterSpeaking() { calls.push('resume'); },
    };
  }
  let resolve;
  const c = controller();
  const operation = greet.call(c, () => new Promise(done => { resolve = done; }));
  assert.equal(c.calls[0], 'pause');
  c.conversationActive = false;
  c._speechGeneration++;
  resolve('Too late');
  await operation;
  assert.equal(c.calls.some(call => call[0] === 'speak'), false);
  assert.equal(c.calls.includes('resume'), false);
  const active = controller();
  await greet.call(active, async () => 'Good morning');
  assert.deepEqual(active.calls.find(call => call[0] === 'speak'), ['speak', 'Good morning', { allowBargeIn: false }]);
  const silent = controller();
  await greet.call(silent, async () => '');
  assert.equal(silent.calls.includes('resume'), true);
  const failed = controller();
  await assert.rejects(greet.call(failed, async () => { throw new Error('Fixture failure'); }), /Fixture failure/);
  assert.equal(failed.calls.includes('resume'), true);
});

test('browser classifier validation runs the actual input shape, rejects invalid scores and releases sessions', async t => {
  const original = globalThis.ort;
  t.after(() => { if (original === undefined) delete globalThis.ort; else globalThis.ort = original; });
  let released = 0, score = 0.6;
  globalThis.ort = {
    env: { wasm: {} },
    Tensor: class { constructor(type, data, dims) { this.type = type; this.data = data; this.dims = dims; } },
    InferenceSession: { async create() {
      return { inputNames: ['features'], outputNames: ['probability'],
        async run(inputs) {
          assert.deepEqual(inputs.features.dims, [1, 16, 96]);
          assert.equal(inputs.features.type, 'float32');
          return { probability: { data: new Float32Array([score]) } };
        },
        async release() { released++; },
      };
    } },
  };
  const source = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'frost', 'WakeWordDetector.js'), 'utf8');
  const module = await import('data:text/javascript;base64,' + Buffer.from(source).toString('base64'));
  await module.validateCustomWakeModel(modelFixture());
  assert.equal(released, 1);
  score = NaN;
  await assert.rejects(module.validateCustomWakeModel(modelFixture()), /finite probability/);
  assert.equal(released, 2);
  assert.throws(() => new module.WakeWordDetector({ model: { url: 'https://example.invalid/model.onnx' } }), /same-origin/);
});

module.exports = { modelFixture };
