'use strict';

const assert = require('node:assert/strict');
const { resolveOpenclawWarmupTarget, loadOpenclawWarmupTarget, createModelWarmer,
  clampInterval, MIN_INTERVAL_MS, MAX_INTERVAL_MS, DEFAULT_INTERVAL_MS } = require('../lib/modelWarmer');

async function main() {
  const config = { valid: true, config: {
    models: { providers: { llama: { baseUrl: 'http://127.0.0.1:8080/v1',
      api: 'openai-completions', models: [{ id: 'served' }], apiKey: '__OPENCLAW_REDACTED__' } } },
    agents: { defaults: { model: 'cloud/default' }, entries: { main: { model: 'llama/served' } } },
  } };
  const credential = { baseUrl: 'http://127.0.0.1:8080', apiKey: 'fixture-private-key' };
  const target = resolveOpenclawWarmupTarget(config, credential);
  assert.equal(target.modelRef, 'llama/served');
  assert.equal(target.apiKey, credential.apiKey);
  assert.throws(() => resolveOpenclawWarmupTarget(config), /credential_unavailable/);
  assert.throws(() => resolveOpenclawWarmupTarget(config, { ...credential, baseUrl: 'http://127.0.0.2' }),
    /credential_unavailable/);
  let closed = 0;
  assert.deepEqual(await loadOpenclawWarmupTarget(async options => {
    assert.deepEqual(options.scopes, ['operator.admin']);
    assert.equal(options.requireExistingScopes, true);
    return { request: async method => { assert.equal(method, 'config.get'); return config; },
      stop: async () => { closed++; } };
  }, credential), target);
  assert.equal(closed, 1);
  await assert.rejects(loadOpenclawWarmupTarget(async () => ({
    request: async () => { throw new Error('fixture-private-failure'); },
    stop: async () => { closed++; },
  })), /fixture-private-failure/);
  assert.equal(closed, 2);
  assert.equal(clampInterval(0), MIN_INTERVAL_MS);
  assert.equal(clampInterval(MAX_INTERVAL_MS + 1), MAX_INTERVAL_MS);
  assert.equal(clampInterval('invalid'), DEFAULT_INTERVAL_MS);

  const slottedConfig = structuredClone(config);
  slottedConfig.config.agents.entries = { frost: { model: 'llama/frost-live' } };
  slottedConfig.config.agents.defaults.models = {
    'llama/frost-bg': { params: { extraBody: { id_slot: 1 } } },
  };
  slottedConfig.config.models.providers.llama.models = [{ id: 'frost-live' }, { id: 'frost-bg' }];
  const background = resolveOpenclawWarmupTarget(slottedConfig, credential);
  assert.equal(background.modelRef, 'llama/frost-bg');
  assert.equal(background.slot, 1);
  const invalidSlot = structuredClone(slottedConfig);
  invalidSlot.config.agents.defaults.models['llama/frost-bg'].params.extraBody.id_slot = 0;
  assert.throws(() => resolveOpenclawWarmupTarget(invalidSlot, credential), /background_slot_not_configured/);
  const missingBackground = structuredClone(slottedConfig);
  missingBackground.config.models.providers.llama.models.pop();
  assert.throws(() => resolveOpenclawWarmupTarget(missingBackground, credential), /primary_model_not_unique/);
  for (const kind of ['background-busy', 'background-missing', 'background-unserved', 'live-busy']) {
    let inferenceCalls = 0;
    const warmer = createModelWarmer({
      resolveTarget: async () => background,
      fetchImpl: async (url, init) => {
        if (url.endsWith('/health')) return Response.json({ status: 'ok' });
        if (url.endsWith('/slots')) return Response.json([
          { id: 0, is_processing: kind === 'live-busy' },
          ...(kind === 'background-missing' ? [] : [{ id: 1, is_processing: kind === 'background-busy' }]),
        ].reverse());
        if (url.endsWith('/models')) return Response.json({
          data: [{ id: kind === 'background-unserved' ? 'frost-live' : 'frost-bg' }],
        });
        inferenceCalls++;
        const request = JSON.parse(init.body);
        assert.equal(request.model, 'frost-bg');
        assert.equal(request.id_slot, 1);
        return Response.json({ model: 'frost-bg', choices: [{ finish_reason: 'length',
          message: { role: 'assistant', content: '' } }] });
      },
    });
    const result = await warmer.warmOnce();
    assert.equal(result.ok, kind === 'live-busy');
    assert.equal(inferenceCalls, kind === 'live-busy' ? 1 : 0);
    if (kind !== 'live-busy') assert.equal(result.failureReason, {
      'background-busy': 'llama_slots_busy',
      'background-missing': 'llama_background_slot_unavailable',
      'background-unserved': 'model_not_served',
    }[kind]);
  }

  for (const kind of ['unavailable', 'busy', 'missing', 'invalid', 'valid']) {
    const calls = [];
    const warmer = createModelWarmer({
      resolveTarget: async () => target,
      fetchImpl: async (url, init) => {
        calls.push(url);
        assert.equal(init.redirect, 'error');
        assert.equal(init.headers.Authorization, 'Bearer fixture-private-key');
        if (url.endsWith('/health')) return Response.json({ status: 'ok' });
        if (url.endsWith('/slots')) return kind === 'unavailable' ? new Response('', { status: 501 })
          : Response.json([{ id: 0, is_processing: kind === 'busy' }]);
        if (url.endsWith('/models')) return Response.json({ data: kind === 'missing' ? [] : [{ id: 'served' }] });
        if (kind === 'invalid') return Response.json({ model: 'other', choices: [] });
        return Response.json({ model: 'served', choices: [{ finish_reason: 'length',
          message: { role: 'assistant', content: '' } }] });
      },
    });
    const result = await warmer.warmOnce('startup');
    assert.equal(result.ok, kind === 'valid');
    assert.equal(warmer.getStatus().lastObservedResidentAt, null);
    assert.equal(calls.some(url => url.endsWith('/chat/completions')), ['invalid', 'valid'].includes(kind));
    assert.doesNotMatch(JSON.stringify(result), /fixture-private-key|127\.0\.0\.1/);
  }
  const blocked = createModelWarmer({
    resolveTarget: async () => { throw new Error('fixture-private-failure'); },
    fetchImpl: () => assert.fail('Failed native disclosure must not contact a provider'),
  });
  assert.equal((await blocked.warmOnce()).failureReason, 'warmup_failed');
  assert.doesNotMatch(JSON.stringify(blocked.getStatus()), /fixture-private-failure/);
  console.log('model warmer: cached admin disclosure, endpoint-bound credential, bounded compatible warm-up, busy/missing/failure controls and unknown residency passed');
}
main().catch(error => { console.error(error); process.exitCode = 1; });
