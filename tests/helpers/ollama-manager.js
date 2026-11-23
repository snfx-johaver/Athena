'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { createOllamaExplorer } = require('../../lib/ollamaExplorer');
const { createOllamaModelManager } = require('../../lib/ollamaModelManager');

module.exports = async function ollamaManagerContracts() {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'athena-ollama-manager-'));
  let count = 0;
  const managers = [];
  async function check(name, run) {
    await run();
    count++;
    console.log('  ok  model manager: ' + name);
  }
  function fixture({ stream, assigned = [], resident = [], after, copyError = false, deleteError = false,
    retainDeleted = false, ...options } = {}) {
    const calls = [];
    let installed = [{ name: 'active:latest', digest: 'original', size: 1024 }];
    let signal;
    const fetchImpl = async (url, init = {}) => {
      init.signal?.throwIfAborted();
      calls.push({ path: new URL(url).pathname, method: init.method || 'GET', body: init.body });
      assert.equal(init.redirect, 'error');
      assert.equal(init.headers.Authorization, 'Bearer fixture-private-key');
      if (url.endsWith('/api/version')) return Response.json({ version: '0.40.15' });
      if (url.endsWith('/api/tags')) return Response.json({ models: installed });
      if (url.endsWith('/api/ps')) return Response.json({ models: resident.map(name => ({ name })) });
      if (url.endsWith('/api/pull')) {
        signal = init.signal;
        const model = JSON.parse(init.body).model;
        if (stream) return stream(init.signal, () => { installed = [...installed, { name: model, digest: 'downloaded' }]; });
        installed = after || [...installed, { name: model, digest: 'downloaded' }];
        const lines = [
          '{"status":"pulling manifest"}\n{"status":"pulling layer","total":1024,"completed":512}\n',
          '{"status":"success"}\n',
        ];
        return new Response(new ReadableStream({
          start(controller) {
            for (const line of lines) {
              const bytes = new TextEncoder().encode(line);
              controller.enqueue(bytes.slice(0, 7));
              controller.enqueue(bytes.slice(7));
            }
            controller.close();
          },
        }));
      }
      if (url.endsWith('/api/copy')) {
        if (copyError) return Response.json({ error: 'private upstream error' });
        installed = [...installed, { name: JSON.parse(init.body).destination, digest: 'original' }];
        return new Response('');
      }
      if (url.endsWith('/api/delete')) {
        assert.equal(init.method, 'DELETE');
        if (deleteError) return Response.json({ error: 'private upstream error' });
        const model = JSON.parse(init.body).model;
        if (!retainDeleted) installed = after || installed.filter(row => row.name !== model);
        return new Response('');
      }
      throw new Error('Forbidden model endpoint: ' + url);
    };
    const explorer = createOllamaExplorer({ fetchImpl,
      resolveConnection: async () => ({ baseUrl: 'http://fixture.invalid', apiKey: 'fixture-private-key',
        assignments: assigned.map(model => ({ owner: 'Runtime', model })) }) });
    const stateFile = path.join(directory, 'job-' + managers.length + '.json');
    const manager = createOllamaModelManager({ explorer, stateFile, fetchImpl, ...options });
    managers.push(manager);
    return { manager, explorer, calls, stateFile, signal: () => signal,
      getInstalled: () => installed, setInstalled: rows => { installed = rows; } };
  }
  async function finish(manager) {
    for (let i = 0; i < 500; i++) {
      const state = await manager.status();
      if (state && !['checking', 'running', 'cancel_requested'].includes(state.status)) return state;
      await new Promise(resolve => setTimeout(resolve, 2));
    }
    throw new Error('Fixture model operation failed to settle');
  }
  try {
    await check('real split NDJSON pull installs a new tag, verifies inventory and preserves original weights', async () => {
      const f = fixture();
      const accepted = await f.manager.start({ kind: 'pull', model: 'new-model:q4', confirmed: true });
      assert.ok(['checking', 'running'].includes(accepted.status));
      const done = await finish(f.manager);
      assert.equal(done.status, 'succeeded');
      assert.equal(done.digest, 'downloaded');
      assert.deepEqual(f.getInstalled().map(row => row.name), ['active:latest', 'new-model:q4']);
      assert.deepEqual(f.calls.filter(call => call.method === 'POST').map(call => call.path), ['/api/pull']);
      assert.deepEqual(JSON.parse(f.calls.find(call => call.path === '/api/pull').body), { model: 'new-model:q4', stream: true });
      assert.doesNotMatch(JSON.stringify(done), /fixture-private-key|fixture\.invalid/);
      assert.equal(JSON.parse(await fs.readFile(f.stateFile, 'utf8')).status, 'succeeded');
      assert.equal((await f.explorer.getOverview()).inventory.models.length, 2);
    });
    await check('fresh admission rejects existing, implicit-latest, resident and configured tags before mutation', async () => {
      for (const [model, extra, reason] of [
        ['active', {}, /target_already_exists/],
        ['library/active:latest', {}, /target_already_exists/],
        ['new:latest', { assigned: ['new'] }, /target_is_assigned/],
        ['new:latest', { resident: ['new:latest'] }, /target_is_resident/],
      ]) {
        const f = fixture(extra);
        await assert.rejects(f.manager.start({ kind: 'pull', model, confirmed: true }), reason);
        assert.ok(f.calls.every(call => call.method === 'GET'));
      }
      const f = fixture();
      for (const model of ['https://bad/model', 'server.invalid/model:x', 'localhost/model:x', '../model', 'a/b/c:latest']) {
        await assert.rejects(f.manager.start({ kind: 'pull', model, confirmed: true }));
      }
      await assert.rejects(f.manager.start({ kind: 'load', model: 'active', confirmed: true }), /coordinated_maintenance/);
      await assert.rejects(f.manager.start({ kind: 'pull', model: 'new' }), /explicit_confirmation/);
      assert.equal(f.calls.length, 0);
      const stale = fixture();
      await stale.explorer.getOverview();
      stale.setInstalled([...stale.getInstalled(), { name: 'new:latest', digest: 'externally-added' }]);
      await assert.rejects(stale.manager.start({ kind: 'pull', model: 'new', confirmed: true }), /already_exists/);
      assert.ok(stale.calls.every(call => call.method === 'GET'), 'Admission must bypass the inspection cache');
    });
    await check('aliases create only a new verified tag, never overwrite a configured or installed name', async () => {
      const f = fixture();
      await f.manager.start({ kind: 'copy', source: 'active:latest', model: 'new-alias', confirmed: true });
      assert.equal((await finish(f.manager)).status, 'succeeded');
      assert.equal(f.getInstalled().at(-1).digest, 'original');
      await assert.rejects(f.manager.start({ kind: 'copy', source: 'active:latest',
        model: 'new-alias:latest', confirmed: true }), /already_exists/);
      const rejected = fixture({ copyError: true });
      await rejected.manager.start({ kind: 'copy', source: 'active:latest', model: 'other', confirmed: true });
      assert.equal((await finish(rejected.manager)).reason, 'ollama_copy_error');
    });
    await check('confirmed deletion removes only the selected tag, preserves shared weights and persists a verified receipt', async () => {
      const f = fixture();
      f.setInstalled([...f.getInstalled(), { name: 'retained:latest', digest: 'original' }]);
      await f.explorer.getOverview();
      await f.manager.start({ kind: 'delete', model: 'active', confirmed: true });
      const done = await finish(f.manager);
      assert.equal(done.status, 'succeeded');
      assert.equal(done.phase, 'Deleted');
      assert.equal(done.digest, 'original');
      assert.deepEqual(f.getInstalled(), [{ name: 'retained:latest', digest: 'original' }]);
      assert.deepEqual(f.calls.filter(call => call.method !== 'GET').map(call => [call.path, call.method,
        JSON.parse(call.body)]), [['/api/delete', 'DELETE', { model: 'active:latest' }]]);
      assert.equal(JSON.parse(await fs.readFile(f.stateFile, 'utf8')).phase, 'Deleted');
      assert.deepEqual((await f.explorer.getOverview()).inventory.models.map(row => row.name), ['retained:latest']);
      const custom = fixture();
      custom.setInstalled([{ name: 'CustomModel:latest', digest: 'custom' }]);
      await custom.manager.start({ kind: 'delete', model: 'library/CustomModel', confirmed: true });
      assert.equal((await finish(custom.manager)).status, 'succeeded');
      assert.deepEqual(JSON.parse(custom.calls.find(call => call.method === 'DELETE').body), { model: 'CustomModel:latest' });
    });
    await check('deletion requires fresh unassigned, nonresident inventory and explicit confirmation', async () => {
      for (const [extra, reason] of [
        [{ assigned: ['library/active'] }, /target_is_assigned/],
        [{ resident: ['registry.ollama.ai/library/active:latest'] }, /target_is_resident/],
      ]) {
        const f = fixture(extra);
        await assert.rejects(f.manager.start({ kind: 'delete', model: 'active', confirmed: true }), reason);
        assert.ok(f.calls.every(call => call.method === 'GET'));
      }
      const f = fixture();
      await assert.rejects(f.manager.start({ kind: 'delete', model: 'active' }), /explicit_confirmation/);
      assert.equal(f.calls.length, 0);
      await f.explorer.getOverview();
      f.setInstalled([]);
      await assert.rejects(f.manager.start({ kind: 'delete', model: 'active', confirmed: true }), /model_not_installed/);
      f.explorer.managementSnapshot = async () => { throw new Error('unavailable'); };
      await assert.rejects(f.manager.start({ kind: 'delete', model: 'active', confirmed: true }), /model_admission_unavailable/);
      assert.ok(f.calls.every(call => call.method === 'GET'));
    });
    await check('deletion cannot report success on a 200 error, retained target or changed unrelated digest', async () => {
      for (const [extra, reason] of [
        [{ deleteError: true }, 'ollama_delete_error'],
        [{ retainDeleted: true }, 'deletion_not_observed_in_inventory'],
        [{ after: [{ name: 'other:latest', digest: 'changed' }] }, 'catalogue_changed_during_operation'],
      ]) {
        const f = fixture(extra);
        f.setInstalled([...f.getInstalled(), { name: 'other:latest', digest: 'unchanged' }]);
        await f.manager.start({ kind: 'delete', model: 'active', confirmed: true });
        const done = await finish(f.manager);
        assert.equal(done.status, 'failed');
        assert.equal(done.reason, reason);
        assert.doesNotMatch(JSON.stringify(done), /private upstream error/);
      }
    });
    await check('a 200 error, truncated stream and malformed progress cannot report success', async () => {
      for (const output of ['{"error":"private error"}\n', '{"status":"pulling manifest"}\n',
        '{"status":"pulling","total":1,"completed":2}\n', 'x'.repeat(65537)]) {
        const f = fixture({ stream: () => new Response(output) });
        await f.manager.start({ kind: 'pull', model: 'new', confirmed: true });
        const done = await finish(f.manager);
        assert.equal(done.status, 'failed');
        assert.doesNotMatch(JSON.stringify(done), /private error/);
      }
      const f = fixture({ after: [{ name: 'active:latest', digest: 'changed' }, { name: 'new:latest', digest: 'new' }] });
      await f.manager.start({ kind: 'pull', model: 'new', confirmed: true });
      assert.equal((await finish(f.manager)).reason, 'catalogue_changed_during_operation');
    });
    await check('single-flight transfer is cancelable and cancellation never claims server rollback', async () => {
      const f = fixture({ stream: signal => new Response(new ReadableStream({
        start(controller) {
          signal.addEventListener('abort', () => controller.error(new Error('aborted')), { once: true });
          controller.enqueue(new TextEncoder().encode('{"status":"pulling"}\n'));
        },
      })) });
      const job = await f.manager.start({ kind: 'pull', model: 'new', confirmed: true });
      await assert.rejects(f.manager.start({ kind: 'pull', model: 'other', confirmed: true }), /another_model_operation/);
      await assert.rejects(f.manager.cancel('not-the-current-job'), /no_matching/);
      await f.manager.cancel(job.id);
      assert.equal(f.signal().aborted, true);
      const stopped = await finish(f.manager);
      assert.equal(stopped.status, 'interrupted');
      assert.equal(stopped.reason, 'request_stopped_outcome_unconfirmed');
      await f.manager.stop();
      await assert.rejects(f.manager.start({ kind: 'pull', model: 'other', confirmed: true }), /shutting_down/);
    });
    await check('restarts mark an unfinished receipt interrupted without retrying any model request', async () => {
      const f = fixture();
      await f.manager.start({ kind: 'pull', model: 'new', confirmed: true });
      await finish(f.manager);
      const value = JSON.parse(await fs.readFile(f.stateFile, 'utf8'));
      value.status = 'running';
      await fs.writeFile(f.stateFile, JSON.stringify(value));
      const manager = createOllamaModelManager({ explorer: f.explorer, stateFile: f.stateFile,
        fetchImpl: () => { throw new Error('Restart must never replay a request'); } });
      assert.equal((await manager.status()).reason, 'app_restarted_outcome_unknown');
      assert.equal((await manager.status()).status, 'interrupted');
    });
    await check('a stalled transfer reaches its deadline without publishing an installation', async () => {
      const f = fixture({ timeoutMs: 20, stream: signal => new Response(new ReadableStream({
        start(controller) {
          signal.addEventListener('abort', () => controller.error(new Error('deadline')), { once: true });
        },
      })) });
      await f.manager.start({ kind: 'pull', model: 'new', confirmed: true });
      const done = await finish(f.manager);
      assert.equal(done.status, 'interrupted');
      assert.equal(done.digest, undefined);
      assert.equal(f.getInstalled().length, 1);
    });
    await check('unavailable residency blocks mutation even if installed inventory is readable', async () => {
      const f = fixture();
      f.explorer.managementSnapshot = async () => { throw new Error('PRIVATE_TARGET_SENTINEL'); };
      await assert.rejects(f.manager.start({ kind: 'pull', model: 'new', confirmed: true }),
        error => error.message === 'model_admission_unavailable');
      assert.equal(f.calls.length, 0);
    });
  } finally {
    for (const manager of managers) {
      const state = await manager.status();
      if (state && ['checking', 'running', 'cancel_requested'].includes(state.status)) {
        await manager.cancel(state.id);
        await finish(manager);
      }
    }
    await fs.rm(directory, { recursive: true, force: true });
  }
  console.log('  ' + count + ' offline model manager contracts passed');
};
