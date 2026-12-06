'use strict';

const { object, fail, companionUrl, createHomeAutomationConfig } = require('./homeAutomationConfig');
const { identifier, projectSnapshot, validateAction, createCompanionClient } = require('./homeAutomationCompanion');

function createHomeAutomationService({ repository, crypto, enabled, fetchImpl, now = Date.now, cameraStatus = async () => ({
  status: 'unverified', description: 'Uses the shared native UniFi Protect connection; open Cameras to verify viewing.',
}), legacyStatus = () => ({ configured: false }), onError = () => {} }) {
  const config = createHomeAutomationConfig({ repository, crypto });
  const client = createCompanionClient({ fetchImpl });
  let latest = null;
  let lastError = null;
  let latestCamera = null;
  const assertEnabled = () => { if (!enabled()) fail(404, 'home-automation-disabled'); };
  const actor = user => typeof user === 'string' ? user : null;
  async function snapshot() {
    assertEnabled();
    const current = await config.load();
    if (current.provider !== 'companion' || !current.url || !current.token) fail(503, 'companion-not-paired');
    try {
      const result = projectSnapshot(await client.request(current, 'snapshot'), now());
      assertEnabled();
      const after = await config.load();
      if (after.connectionId !== current.connectionId || after.token !== current.token || after.provider !== 'companion') {
        fail(409, 'companion-connection-changed');
      }
      latest = { snapshot: result, connectionId: current.connectionId, checkedAt: new Date(now()).toISOString() };
      lastError = null;
      return { ...result, homeUrl: current.url };
    } catch (error) {
      lastError = error.code || 'companion-refresh-failed';
      onError({ operation: 'snapshot', code: lastError });
      throw error;
    }
  }
  async function status({ refresh = false } = {}) {
    const current = await config.load();
    const active = enabled();
    if (refresh && active && current.provider === 'companion' && current.token) {
      try { await snapshot(); } catch (error) {
        if (!error.status) throw error;
      }
    }
    const matching = latest?.connectionId === current.connectionId && current.provider === 'companion' ? latest : null;
    const fresh = matching && !matching.snapshot.stale && now() - Date.parse(matching.checkedAt) <= 120000;
    const legacy = legacyStatus();
    const readiness = {};
    for (const [widget, group] of Object.entries({
      home: 'home', lights: 'lights', energy: 'energy', car: 'vehicles', security: 'security',
    })) {
      const coverage = matching?.snapshot.coverage?.[group];
      readiness[widget] = !active ? 'disabled' : current.provider === 'legacy'
        ? ['home', 'car', 'security'].includes(widget) && legacy.configured ? 'legacy' : 'not-configured'
        : !fresh || lastError ? 'unavailable' : !matching.snapshot.groups[group].length ? 'not-configured'
          : coverage?.complete !== true || matching.snapshot.groups[group].some(id => {
            const item = matching.snapshot.capabilities.find(capability => capability.id === id);
            return !item.available || item.attributes.stale === true;
          }) ? 'partial' : 'ready';
    }
    if (refresh && active) {
      try { latestCamera = { ...await cameraStatus(), checkedAt: new Date(now()).toISOString() }; }
      catch {
        onError({ operation: 'camera-status', code: 'protect-unavailable' });
        latestCamera = { status: 'unavailable', checkedAt: new Date(now()).toISOString(),
          description: 'Native Protect status unavailable. Check Tools & Network.' };
      }
    }
    if (active) assertEnabled();
    const cameras = !active ? { status: 'disabled', description: 'Module disabled; provider not read.' }
      : latestCamera && now() - Date.parse(latestCamera.checkedAt) <= 120000 ? latestCamera
        : { status: 'unverified', description: 'Native UniFi Protect status not yet checked or stale. Refresh status; no stream will start.' };
    readiness.cameras = cameras.status;
    return {
      version: 1, enabled: active, provider: current.provider,
      connection: { configured: Boolean(current.url && current.token), connected: Boolean(active && fresh && !lastError),
        companionVersion: matching?.snapshot.companionVersion || null,
        lastSuccessfulUpdate: matching?.checkedAt || null,
        generatedAt: matching?.snapshot.generatedAt || null,
        groups: matching ? Object.fromEntries(Object.entries(matching.snapshot.groups).map(([key, ids]) => [key, ids.length])) : {},
        coverage: matching?.snapshot.coverage || {}, error: lastError,
        reconfigureUrl: current.url ? current.url + '/config/integrations/integration/athena_companion' : null },
      cameras, readiness, legacy: { retained: true, configured: Boolean(legacy.configured),
        description: 'Legacy MCP settings and mappings are retained unchanged for rollback. OpenClaw access is independent.' },
    };
  }
  async function pair(input, user) {
    assertEnabled();
    if (!object(input) || Object.keys(input).some(key => !['url', 'code'].includes(key))
        || typeof input.code !== 'string' || !/^[A-Za-z0-9_-]{32,128}$/.test(input.code)) fail(400, 'invalid-companion-pairing');
    const url = companionUrl(input.url);
    return config.update(async current => {
      if (current.token) fail(409, 'disconnect-companion-before-repairing');
      const receipt = await client.request({ url }, 'pair', {
        method: 'POST', pairing: true, body: { code: input.code, client_name: 'ATHENA' },
      });
      if (receipt?.version !== 1 || typeof receipt.token !== 'string' || receipt.token.length < 32
          || receipt.token.length > 4096 || /[\x00-\x20\x7f]/.test(receipt.token)
          || !identifier(receipt.connection_id)) fail(502, 'companion-invalid-pairing-receipt');
      assertEnabled();
      latest = null;
      lastError = null;
      return { version: 1, provider: 'companion', url, token: receipt.token,
        connectionId: receipt.connection_id, pairedAt: new Date(now()).toISOString() };
    }, actor(user)).then(() => status({ refresh: true }));
  }
  async function disconnect(user) {
    assertEnabled();
    await config.update(async current => {
      if (current.token) {
        try {
          const receipt = await client.request(current, 'pair', { method: 'DELETE' });
          if (receipt?.version !== 1 || receipt.success !== true) fail(502, 'companion-invalid-revocation-receipt');
        } catch (error) {
          if (error.code !== 'companion-pairing-revoked' || error.status !== 401) throw error;
          onError({ operation: 'disconnect', code: 'companion-pairing-already-revoked' });
        }
        assertEnabled();
      }
      latest = null;
      lastError = null;
      return { version: 1, provider: 'legacy' };
    }, actor(user));
    return status();
  }
  async function selectProvider(input, user) {
    assertEnabled();
    if (!object(input) || Object.keys(input).some(key => key !== 'provider')
        || !['companion', 'legacy'].includes(input.provider)) fail(400, 'invalid-home-automation-provider');
    await config.update(current => {
      if (input.provider === 'companion' && !current.token) fail(409, 'companion-not-paired');
      return { ...current, provider: input.provider };
    }, actor(user));
    latest = null;
    return status();
  }
  async function action(input) {
    assertEnabled();
    const before = await config.load();
    const current = await snapshot();
    const request = validateAction(input, current, now());
    const after = await config.load();
    if (after.connectionId !== before.connectionId || after.token !== before.token || after.provider !== 'companion') {
      fail(409, 'companion-connection-changed');
    }
    assertEnabled();
    const receipt = await client.request(after, 'actions', { method: 'POST', body: request });
    assertEnabled();
    if (receipt?.version !== 1 || receipt.success !== true || receipt.capabilityId !== request.capabilityId
        || receipt.action !== request.action || receipt.revision !== request.expectedRevision) {
      fail(502, 'companion-invalid-action-receipt');
    }
    latest = null;
    return { version: 1, success: true, capabilityId: receipt.capabilityId, action: receipt.action, revision: receipt.revision };
  }
  async function vehicleImage(id, revision) {
    assertEnabled();
    if (!identifier(id) || !identifier(revision)) fail(400, 'home-automation-invalid-image-request');
    const before = await config.load();
    const current = await snapshot();
    if (current.revision !== revision) fail(409, 'companion-exposure-changed');
    const capability = current.capabilities.find(item => item.id === id);
    if (!capability || capability.kind !== 'vehicle.image' || !capability.available
        || current.stale || capability.attributes.stale === true || !current.groups.vehicles.includes(id)) fail(403, 'companion-capability-denied');
    const paired = await config.load();
    if (paired.connectionId !== before.connectionId || paired.token !== before.token || paired.provider !== 'companion') {
      fail(409, 'companion-connection-changed');
    }
    assertEnabled();
    const image = await client.request(before, 'vehicle-images/' + id + '?revision=' + encodeURIComponent(revision), { image: true });
    assertEnabled();
    const after = await config.load();
    if (after.connectionId !== before.connectionId || after.token !== before.token || after.provider !== 'companion') {
      fail(409, 'companion-connection-changed');
    }
    return image;
  }
  async function vehicleHistory(id, revision) {
    assertEnabled();
    if (!identifier(id) || !identifier(revision)) fail(400, 'home-automation-invalid-history-request');
    const before = await config.load();
    const current = await snapshot();
    if (current.revision !== revision) fail(409, 'companion-exposure-changed');
    const capability = current.capabilities.find(item => item.id === id);
    if (!capability || capability.kind !== 'vehicle.location' || !capability.available
        || capability.attributes.cardProfile !== 'vehicle_card_v1' || capability.attributes.cardSlot !== 'location'
        || capability.attributes.historyEnabled !== true
        || current.stale || capability.attributes.stale === true || !current.groups.vehicles.includes(id)) {
      fail(403, 'companion-capability-denied');
    }
    const paired = await config.load();
    if (paired.connectionId !== before.connectionId || paired.token !== before.token || paired.provider !== 'companion') {
      fail(409, 'companion-connection-changed');
    }
    const result = await client.request(before, 'vehicle-history/' + id + '?revision=' + encodeURIComponent(revision));
    const after = await config.load();
    assertEnabled();
    if (after.connectionId !== before.connectionId || after.token !== before.token || after.provider !== 'companion') {
      fail(409, 'companion-connection-changed');
    }
    const utc = value => typeof value === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,9})?(?:Z|\+00:00)$/.test(value)
      && Number.isFinite(Date.parse(value));
    const from = Date.parse(result?.from), to = Date.parse(result?.to), currentTime = now();
    if (result?.version !== 1 || result.capabilityId !== id || result.revision !== revision
        || !utc(result.from) || !utc(result.to) || from > to || to > currentTime + 60000
        || Math.abs(to - from - 12 * 3600000) > 60000 || currentTime - to > 120000
        || !(result.zone === null || typeof result.zone === 'string' && result.zone.length <= 250
          && !/[\x00-\x1f\x7f]/.test(result.zone) && !/^(?:https?:|data:|file:|javascript:)/i.test(result.zone))
        || !Array.isArray(result.samples) || result.samples.length > 300) fail(502, 'companion-invalid-history');
    let previous = from;
    const samples = result.samples.map(sample => {
      const observedAt = Date.parse(sample?.observedAt);
      if (!object(sample) || !utc(sample.observedAt) || observedAt < previous || observedAt > to
          || !Number.isFinite(sample.latitude) || Math.abs(sample.latitude) > 90
          || !Number.isFinite(sample.longitude) || Math.abs(sample.longitude) > 180) fail(502, 'companion-invalid-history');
      previous = observedAt;
      return { observedAt: sample.observedAt, latitude: sample.latitude, longitude: sample.longitude };
    });
    return { version: 1, capabilityId: id, revision, from: result.from, to: result.to, samples, zone: result.zone };
  }
  return { snapshot, status, pair, disconnect, selectProvider, action, vehicleImage, vehicleHistory,
    provider: async () => (await config.load()).provider };
}

function createHomeAutomationRouter({ service, admin = false, onError = () => {}, audit = () => {} }) {
  const router = require('express').Router();
  router.use((_req, res, next) => { res.set({ 'Cache-Control': 'no-store, private', Vary: 'Cookie' }); next(); });
  const handler = (operation, run, send = (res, result) => res.json(result)) => async (req, res) => {
    try {
      const result = await run(req);
      if (req.method !== 'GET') audit(req, operation);
      send(res, result);
    } catch (error) {
      onError({ operation, code: error.code || 'home-automation-failed' });
      res.status(error.status || 503).json({ version: 1, error: error.code || 'home-automation-unavailable' });
    }
  };
  if (admin) {
    router.get('/', handler('status', () => service.status()));
    router.post('/refresh', handler('refresh', () => service.status({ refresh: true })));
    router.post('/pair', handler('pair', req => service.pair(req.body, req.session.username)));
    router.delete('/pair', handler('disconnect', req => service.disconnect(req.session.username)));
    router.put('/provider', handler('provider', req => service.selectProvider(req.body, req.session.username)));
  } else {
    router.get('/snapshot', handler('snapshot', () => service.snapshot()));
    router.post('/actions', handler('action', req => service.action(req.body)));
    router.get('/vehicle-images/:id', handler('vehicle-image', req => service.vehicleImage(req.params.id, req.query.revision),
      (res, image) => res.set({ 'Content-Type': image.type, 'X-Content-Type-Options': 'nosniff' }).send(image.buffer)));
    router.get('/vehicle-history/:id', handler('vehicle-history', req => service.vehicleHistory(req.params.id, req.query.revision)));
  }
  return router;
}

module.exports = { createHomeAutomationService, createHomeAutomationRouter };
