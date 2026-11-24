'use strict';

const fs = require('node:fs');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const { createInterface } = require('node:readline');

const digest = value => crypto.createHash('sha256').update(value).digest('hex');
const read = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const clone = value => JSON.parse(JSON.stringify(value));
const seal = value => digest(JSON.stringify(value));
const imageId = value => /^sha256:[a-f0-9]{64}$/.test(value);

function replacementReview(host, runtime, before, after, pid) {
  const next = clone(host);
  const review = next.existing;
  assert.equal(runtime.reviewHash, seal(review));
  if (review.schemaVersion === 2) {
    const { independentInvariant } = require('./athena-existing-driver');
    const service = review.independentServices.find(value => value.key === review.nativeGate.serviceKey);
    assert(service && before.Id !== after.Id && after.Name === '/' + service.selector.name);
    assert.equal(seal(independentInvariant(after)), service.configurationSha256,
      'Native replacement changed reviewed data/security/configuration');
    assert(Number.isInteger(pid) && pid > 0);
    return { host: next, runtime: clone(runtime) };
  }
  const position = review.preservedContainers.indexOf(before.Id);
  assert(position >= 0 && !review.preservedContainers.includes(after.Id));
  assert.equal(review.nativeGate.containerId, before.Id);
  assert(Number.isInteger(pid) && pid > 0);
  review.preservedContainers[position] = after.Id;
  delete review.preservedStartedAt[before.Id];
  review.preservedStartedAt[after.Id] = after.State.StartedAt;
  review.nativeGate = { ...review.nativeGate, containerId: after.Id, pid };
  return { host: next, runtime: { ...runtime, reviewHash: seal(review) } };
}

function imageOverride(original, service, expected, target) {
  assert(imageId(target));
  const next = clone(original);
  assert.equal(next.services[service].image, expected);
  next.services[service].image = target;
  return next;
}

function onlyImageChanged(original, candidate, service, target) {
  assert.equal(candidate.services[service].image, target);
  const masked = clone(candidate);
  masked.services[service].image = original.services[service].image;
  assert.deepEqual(masked, original, 'Compose changes more than the approved native image');
}

function nativeInvariant(info, applicationInvariant, networkId) {
  const invariant = applicationInvariant(info);
  if (!info.State.Running) {
    for (const network of invariant.networks) {
      if (!network.id) network.id = networkId(network.name);
    }
  }
  return seal(invariant);
}

async function waitNativeHealthy(inspect, id) {
  const { setTimeout: sleep } = require('node:timers/promises');
  const deadline = Date.now() + 90000;
  do {
    const info = inspect(id);
    assert(info.State.Running && info.State.Health, 'Native exited or has no qualified health probe');
    if (info.State.Health.Status === 'healthy') return;
    await sleep(1000);
  } while (Date.now() < deadline);
  throw new Error('Native foreground activation did not become healthy');
}

async function nativeClient(passwordFile, assertIdle) {
  const fs = require('node:fs');
  const crypto = require('node:crypto');
  const { createInterface } = require('node:readline');
  const assert = require('node:assert/strict');
  const sha = x => crypto.createHash('sha256').update(x).digest('hex');
  const stable = x => {
    if (Array.isArray(x)) return x.map(stable);
    if (x && typeof x === 'object') return Object.fromEntries(Object.keys(x).sort().map(k => [k, stable(x[k])]));
    return x;
  };
  const hash = x => sha(JSON.stringify(stable(x)));
  function invariant(config) {
    const value = structuredClone(config);
    delete value.skills?.workshop?.autonomous?.mode;
    if (value.meta) {
      delete value.meta.lastTouchedVersion;
      if (value.meta.migrations) {
        delete value.meta.migrations.modelPolicyAllowlist;
        delete value.meta.migrations.utilityModelSeparation;
        if (!Object.keys(value.meta.migrations).length) delete value.meta.migrations;
      }
      if (!Object.keys(value.meta).length) delete value.meta;
    }
    return hash(value);
  }
  let client, lease, timer, committed, stage = 'trusted-file-source';
  let failedRenewal = false, renewal = Promise.resolve();
  const emit = value => process.stdout.write('SNFX_NATIVE_MAINTENANCE\t' +
    JSON.stringify({ protocol: 'native-maintenance-v1', ...value }) + '\n');
  try {
    assert(passwordFile.startsWith('/home/node/.openclaw/') ||
      (process.env.NATIVE_MAINTENANCE_DISPOSABLE === '1' && passwordFile.startsWith('/tmp/')));
    const stat = fs.lstatSync(passwordFile);
    assert(stat.isFile() && !stat.isSymbolicLink() && !(stat.mode & 0o077));
    const password = fs.readFileSync(passwordFile, 'utf8').trim();
    assert(password);
    stage = 'native-config-snapshot';
    const { c: readSnapshot } = await import('/app/dist/io.runtime-U68pYEhG.mjs');
    const { t: GatewayClient } = await import('/app/dist/client-CEQLDSRp.mjs');
    const initial = await readSnapshot();
    assert(initial.valid && !initial.config.gateway?.tls?.enabled);
    stage = 'authenticated-readiness';
    await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('Native authenticated readiness timeout')), 45000);
      client = new GatewayClient({
        url: `ws://127.0.0.1:${initial.config.gateway?.port ?? 18789}`,
        password, role: 'operator', scopes: ['operator.admin', 'operator.read', 'operator.write'],
        clientName: 'cli', mode: 'cli', deviceIdentity: null,
        onHelloOk: () => { clearTimeout(timeout); resolve(); },
        onConnectError: () => {},
      });
      client.start();
    });
    const call = (method, params = {}) => client.request(method, params, { timeoutMs: 20000 });
    async function inventory(requireIdle) {
      const cfg = await call('config.get');
      assert(cfg.valid && !cfg.writeError && cfg.configRevisionHash === cfg.appliedConfigHash);
      const pages = [];
      for (let offset = 0, n = 0; n < 50; n++) {
        const page = await call('sessions.list', { offset, limit: 100 });
        pages.push(page);
        if (page.hasMore === false) break;
        assert(Number.isInteger(page.nextOffset) && page.nextOffset > offset);
        offset = page.nextOffset;
      }
      const status = await call('status');
      if (requireIdle) {
        try { assertIdle(pages, status, status.pid); }
        catch (error) {
          if (process.env.NATIVE_MAINTENANCE_DISPOSABLE === '1') {
            error.message += ' ' + JSON.stringify({ activeWork: status.shutdownBudget?.activeWork,
              writeCustody: status.shutdownBudget?.writeCustody?.length,
              degradedPlugins: status.degradedPlugins?.length,
              activeSessions: pages.flatMap(p => p.sessions || []).filter(s => s.hasActiveRun !== false).length });
          }
          throw error;
        }
      }
      assert(Array.isArray(status.degradedPlugins) && !status.degradedPlugins.length);
      if (status.degradedSecretOwners !== undefined) {
        assert(Array.isArray(status.degradedSecretOwners) && !status.degradedSecretOwners.length);
      }
      const cron = await call('cron.list', { includeDisabled: true });
      assert(Array.isArray(cron.jobs) && cron.hasMore !== true);
      const raw = await readSnapshot();
      assert(raw.valid);
      return {
        pid: status.pid, sessionCount: pages[0].totalCount,
        observedAt: new Date().toISOString(), pages: pages.length,
        collectedSessions: pages.reduce((count, page) => count + page.sessions.length, 0),
        activeSessions: pages.flatMap(page => page.sessions).filter(session => session.hasActiveRun === true).length,
        activeWork: status.shutdownBudget?.activeWork,
        writeCustodyCount: status.shutdownBudget?.writeCustody?.length,
        degradedPlugins: status.degradedPlugins.length,
        degradedSecretOwners: status.degradedSecretOwners?.length,
        configPath: raw.path, configHash: cfg.hash, rawHash: sha(fs.readFileSync(raw.path)),
        invariant: invariant(raw.sourceConfig), value: raw.sourceConfig.skills?.workshop?.autonomous?.mode,
        applied: true, cronCount: cron.jobs.length,
        cronDefinitions: hash(cron.jobs.map(({ state, ...job }) => job)),
        imminent: cron.jobs.filter(job => job.enabled !== false && Number.isFinite(job.state?.nextRunAtMs)
          && job.state.nextRunAtMs - Date.now() < 180000).length,
      };
    }
    const scoped = rest => {
      assert(lease && !failedRenewal, 'Current maintenance lease unavailable');
      return call('gateway.suspend.config', { suspensionId: lease.suspensionId,
        path: 'skills.workshop.autonomous.mode', ...rest });
    };
    emit({ ready: true });
    const lines = createInterface({ input: process.stdin });
    for await (const line of lines) {
      const { id, action, expected } = JSON.parse(line);
      try {
        let result;
        if (action === 'inventory' || action === 'readback') result = await inventory(action === 'inventory');
        else if (action === 'prepare') {
          assert(!lease);
          const requestId = crypto.randomUUID();
          lease = await call('gateway.suspend.prepare', { requestId });
          if (lease.status !== 'ready') {
            lease = undefined;
            throw new Error('Native owner is busy; no drain is authorized');
          }
          timer = setInterval(() => {
            renewal = renewal.then(() => call('gateway.suspend.prepare', { requestId })).then(value => {
              if (value.status !== 'ready') failedRenewal = true;
            }, () => { failedRenewal = true; });
          }, 30000);
          result = { ready: true, expiresAtMs: lease.expiresAtMs };
        } else if (action === 'lease-status') {
          assert(lease && !failedRenewal);
          const status = await call('gateway.suspend.status', { suspensionId: lease.suspensionId });
          assert.equal(status.status, 'ready');
          result = { ready: true, expiresAtMs: status.expiresAtMs };
        } else if (action === 'patch') {
          clearInterval(timer);
          await renewal;
          const before = await scoped({ operation: 'read' });
          assert.equal(before.value, 'off');
          assert.equal(before.hash, expected.configHash);
          const resultOfWrite = await scoped({ operation: 'patch', baseHash: before.hash, expectedValue: 'off', value: 'auto' });
          assert.equal(resultOfWrite.verified, true);
          committed = resultOfWrite;
          const after = await scoped({ operation: 'read' });
          assert.equal(after.hash, committed.hash);
          assert.equal(after.value, 'auto');
          const raw = await readSnapshot();
          assert.equal(invariant(raw.sourceConfig), expected.invariant);
          result = { ...after, verified: true };
        } else if (action === 'reverse') {
          committed ??= expected;
          assert(committed, 'No exact known post-write hash for conditional rollback');
          const current = await scoped({ operation: 'read' });
          assert.equal(current.hash, committed.hash);
          assert.equal(current.value, 'auto');
          const reverse = await scoped({ operation: 'patch', baseHash: committed.hash, expectedValue: 'auto', value: 'off' });
          assert.equal(reverse.verified, true);
          result = reverse;
        } else if (action === 'resume') {
          clearInterval(timer);
          await renewal;
          assert(lease);
          result = await call('gateway.suspend.resume', { suspensionId: lease.suspensionId });
          assert.equal(result.ok, true);
          lease = undefined;
        } else if (action === 'close') {
          assert(!lease, 'Resume or stop the native owner before closing its control connection');
          emit({ id, result: { closed: true } });
          break;
        } else throw new Error('Unreviewed operator action');
        emit({ id, result });
      } catch (error) {
        emit({ id, error: { code: error.gatewayCode ?? error.code ?? 'GATE_FAILED',
          message: process.env.NATIVE_MAINTENANCE_DISPOSABLE === '1' ? error.message :
            action === 'patch' ? 'Workshop outcome must be reconciled before reopening' : 'Native operator gate failed' } });
      }
    }
  } catch (error) {
    emit({ error: { code: 'CLIENT_FAILED', message: process.env.NATIVE_MAINTENANCE_DISPOSABLE === '1'
      ? `${stage}: ${error.message}` : `Native control connection failed at ${stage}` } });
    process.exitCode = 1;
  } finally {
    clearInterval(timer);
    client?.stop();
  }
}

function control(container, passwordFile, assertIdle) {
  const source = `(${nativeClient.toString()})(${JSON.stringify(passwordFile)}, ${assertIdle.toString()})`;
  const child = spawn('docker', ['exec', '-i', container, 'node', '-e', source], { stdio: ['pipe', 'pipe', 'pipe'] });
  const pending = new Map();
  let counter = 0, startupResolve, startupReject, diagnostics = '';
  const ready = new Promise((resolve, reject) => { startupResolve = resolve; startupReject = reject; });
  const timer = setTimeout(() => startupReject(new Error('Native operator startup timeout')), 60000);
  const lines = createInterface({ input: child.stdout });
  lines.on('line', line => {
    if (!line.startsWith('SNFX_NATIVE_MAINTENANCE\t')) return;
    try {
      const message = JSON.parse(line.slice('SNFX_NATIVE_MAINTENANCE\t'.length));
      assert.equal(message.protocol, 'native-maintenance-v1');
      if (message.ready) { clearTimeout(timer); startupResolve(); return; }
      if (message.error && message.id === undefined) {
        startupReject(new Error(message.error.message));
        return;
      }
      const request = pending.get(message.id);
      assert(request, 'Unknown operator response');
      pending.delete(message.id);
      clearTimeout(request.timer);
      if (message.error) request.reject(new Error(message.error.message));
      else request.resolve(message.result);
    } catch {
      const error = new Error('Invalid native operator protocol');
      startupReject(error);
      for (const request of pending.values()) { clearTimeout(request.timer); request.reject(error); }
      pending.clear();
    }
  });
  child.stderr.on('data', data => {
    if (process.env.NATIVE_MAINTENANCE_DISPOSABLE === '1') diagnostics = (diagnostics + data).slice(-3000);
  });
  child.stdin.on('error', error => {
    for (const request of pending.values()) { clearTimeout(request.timer); request.reject(error); }
    pending.clear();
  });
  child.on('error', error => startupReject(error));
  child.on('exit', code => {
    clearTimeout(timer);
    const error = new Error(`Native control transport closed (${code})${diagnostics ? ': ' + diagnostics : ''}`);
    startupReject(error);
    for (const request of pending.values()) { clearTimeout(request.timer); request.reject(error); }
    pending.clear();
  });
  return {
    ready,
    async request(action, expected) {
      await ready;
      const id = ++counter;
      return await new Promise((resolve, reject) => {
        const timer = setTimeout(() => { pending.delete(id); reject(new Error('Native operator outcome uncertain')); }, 25000);
        pending.set(id, { resolve, reject, timer });
        child.stdin.write(JSON.stringify({ id, action, expected }) + '\n');
      });
    },
    detach() { child.stdin.end(); },
  };
}

module.exports = { digest, seal, read, replacementReview, imageOverride, onlyImageChanged,
  nativeInvariant, waitNativeHealthy, control, nativeClient };
