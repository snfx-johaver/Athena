'use strict';
const { nativeConversationBinding } = require('./nativeAgentMode');
const { validateInput, DISPLAY_STATES } = require('../integrations/openclaw/snfx-navigator/journey.cjs');
const { NavigatorError, fail, coordinates, queryText } = require('../integrations/openclaw/snfx-navigator/provider.cjs');
const { validateSettingsInput, validateSavedPlaces } = require('../integrations/openclaw/snfx-navigator/settings.cjs');

function projectReceipt(result, identity, operation) {
  if (result?.source !== 'navigator' || result.capability !== operation || result.status !== 'complete'
      || result.sessionId !== identity.sessionId || result.state?.sessionId !== identity.sessionId
      || result.state.sessionKey !== identity.sessionKey || result.state.schemaVersion !== 1
      || typeof result.state.revision !== 'string' || !DISPLAY_STATES.includes(result.state.displayState)
      || !Array.isArray(result.state.places) || result.state.places.length > 10
      || !Array.isArray(result.state.dayPath) || result.state.dayPath.length > 20
      || !Number.isFinite(Date.parse(result.completedAt)) || Date.parse(result.completedAt) > Date.now() + 60000
      || Date.now() - Date.parse(result.completedAt) > 60000
      || Buffer.byteLength(JSON.stringify(result)) > 1024 * 1024
      || result.state.journey && (!Array.isArray(result.state.journey.routeOptions)
        || result.state.journey.routeOptions.length > 9)
      || result.mapConfiguration?.provider !== 'google'
      || typeof result.mapConfiguration.browserKey !== 'string'
      || result.mapConfiguration.vectorMapId !== undefined && result.mapConfiguration.vectorMapId !== ''
        && (typeof result.mapConfiguration.vectorMapId !== 'string' || !/^[A-Za-z0-9_-]{1,80}$/.test(result.mapConfiguration.vectorMapId))) {
    fail('invalid-navigator-receipt', 'OpenClaw did not return a current journey receipt.', 502);
  }
  return result;
}
function projectNavigatorVehicle(snapshot, route, now = Date.now()) {
  const observedAt = Date.parse(snapshot?.freshness?.observedAt);
  const base = { sourceRef: 'existing-audi-widget-home-assistant', readinessConfirmed: false };
  if (!Number.isFinite(observedAt) || observedAt > now + 60000 || snapshot?.freshness?.state !== 'current'
      || now - observedAt >= 900000) {
    return { ...base, status: 'unavailable', reason: 'Current Audi readings are unavailable. No preparation has been confirmed.' };
  }
  const range = snapshot.estimatedRangeKm;
  const battery = snapshot.batterySoc;
  const routeFresh = route && Number.isFinite(Date.parse(route.dataFreshness?.validUntil))
    && now < Date.parse(route.dataFreshness.validUntil);
  const rangeKnown = Number.isFinite(range) && range >= 0;
  const insufficient = rangeKnown && routeFresh && range * 1000 < route.distanceMeters;
  return { ...base, status: insufficient ? 'insufficient-range' : 'observed',
    batterySoc: Number.isFinite(battery) && battery >= 0 && battery <= 100 ? battery : null,
    estimatedRangeKm: rangeKnown ? range : null, dataFreshness: { checkedAt: new Date(observedAt).toISOString() },
    reason: insufficient ? 'Home Assistant range estimate is below this route distance. Vehicle preparation is not confirmed.'
      : rangeKnown ? `Home Assistant range estimate: ${range} km. Range does not confirm vehicle or cabin readiness.`
        : 'Audi observations are available, but range and vehicle preparation are unconfirmed.' };
}
function createNavigator({ connect, readConversation, readWeather, readVehicle, enabled = () => true }) {
  async function execute(owner, conversationId, input, signal) {
    validateInput(input);
    if (!enabled()) fail('native-navigator-required', 'Select a native OpenClaw conversation to use Navigator.', 409);
    const binding = await nativeConversationBinding(conversationId, owner, readConversation);
    if (binding.error) fail('navigator-conversation-unavailable', binding.error, binding.status);
    if (binding.conversation.provider !== 'openclaw') fail('native-navigator-required', 'Select an OpenClaw conversation.', 409);
    async function assertOwned() {
      signal?.throwIfAborted();
      const current = await nativeConversationBinding(conversationId, owner, readConversation);
      if (current.error || current.conversation.provider !== 'openclaw' || current.agentId !== binding.agentId
          || current.sessionKey !== binding.sessionKey || current.sessionId !== binding.sessionId) {
        fail('navigator-conversation-retired', 'This conversation changed. Reopen its current journey.', 409);
      }
      signal?.throwIfAborted();
    }
    let connection;
    try {
      signal?.throwIfAborted();
      connection = await connect();
      if (!['sessions.describe', 'snfx.navigator.execute'].every(method => connection.methods.includes(method))) {
        fail('navigator-plugin-unavailable', 'Install and enable snfx-navigator in the existing OpenClaw runtime.', 503);
      }
      const agentId = binding.agentId || 'main';
      async function request(method, params, timeout = 15000) {
        await assertOwned();
        const result = await connection.request(method, params, timeout);
        await assertOwned();
        return result;
      }
      let session = (await request('sessions.describe', { key: binding.sessionKey, agentId }))?.session;
      if (session === null && !binding.binding) {
        if (!connection.methods.includes('sessions.create')) {
          fail('navigator-session-unavailable', 'Native session creation is unavailable. Check the OpenClaw runtime.', 503);
        }
        const created = await request('sessions.create', { key: binding.sessionKey, agentId });
        if (created?.ok !== true || created.key !== binding.sessionKey || created.runStarted !== false
            || typeof created.sessionId !== 'string' || !created.sessionId) {
          fail('navigator-session-unavailable', 'Native session creation was not confirmed.', 502);
        }
        session = (await request('sessions.describe', { key: binding.sessionKey, agentId }))?.session;
        if (session?.sessionId !== created.sessionId) {
          fail('navigator-session-unavailable', 'Native session changed during creation.', 409);
        }
      }
      if (session?.key !== binding.sessionKey || typeof session.sessionId !== 'string' || !session.sessionId || session.archived
          || binding.sessionId && session.sessionId !== binding.sessionId) {
        fail('navigator-session-unavailable', 'The native session is unavailable or was removed. Reopen a conversation.', 409);
      }
      const identity = { agentId, sessionKey: binding.sessionKey, sessionId: session.sessionId };
      signal?.throwIfAborted();
      const result = projectReceipt(await request('snfx.navigator.execute', { ...identity, input }, 45000), identity, input.operation);
      signal?.throwIfAborted();
      // Consume the current Weather capability, never a second forecast source.
      if (readWeather && result.state.journey) {
        const selected = result.state.journey.routeOptions.find(row => row.id === result.state.journey.selectedRouteId);
        const weather = await readWeather(result.state.journey.destination, signal, {
          arrivalTime: result.state.journey.leaveBy?.expectedArrival || selected?.arrivalTime,
          dataFreshness: selected?.dataFreshness,
        });
        result.journeyWeather = weather;
      }
      if (readVehicle && result.state.journey?.mode === 'driving') {
        const snapshot = await readVehicle(owner, signal);
        const route = result.state.journey.routeOptions.find(row => row.id === result.state.journey.selectedRouteId);
        result.journeyVehicle = projectNavigatorVehicle(snapshot, route);
      }
      signal?.throwIfAborted();
      const current = await nativeConversationBinding(conversationId, owner, readConversation);
      if (current.error || current.conversation.provider !== 'openclaw' || current.agentId !== binding.agentId
          || current.sessionKey !== binding.sessionKey || current.sessionId && current.sessionId !== identity.sessionId) {
        fail('navigator-conversation-retired', 'This conversation changed. Reopen its current journey.', 409);
      }
      return { ...result, conversationId };
    } finally { await connection?.stop(); }
  }
  return { execute };
}
function projectMapConfiguration(result) {
  if (result?.provider !== 'google' || typeof result.browserKey !== 'string'
      || result.browserKey && !/^[A-Za-z0-9_-]{20,250}$/.test(result.browserKey)
      || typeof result.vectorMapId !== 'string'
      || result.vectorMapId && !/^[A-Za-z0-9_-]{1,80}$/.test(result.vectorMapId)
      || typeof result.configured !== 'boolean' || result.configured !== !!result.browserKey
      || result.attribution !== 'Google Maps') {
    fail('invalid-map-configuration', 'Native map configuration could not be confirmed.', 502);
  }
  return { provider: result.provider, browserKey: result.browserKey, vectorMapId: result.vectorMapId,
    configured: result.configured, attribution: result.attribution };
}
function createNavigatorRouter({ navigator, connectMap, mapEnabled = () => true, onError }) {
  const router = require('express').Router();
  router.post('/map-configuration', async (req, res) => {
    res.set({ 'Cache-Control': 'no-store, private', Vary: 'Cookie' });
    if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body) || Object.keys(req.body).length
        || Object.keys(req.query).length) {
      return res.status(400).json({ code: 'invalid-map-configuration-request', message: 'Map configuration requires an empty request.' });
    }
    if (!mapEnabled()) return res.status(403).json({ code: 'home-automation-disabled', message: 'Home Automation is disabled.' });
    let gateway;
    const controller = new AbortController();
    const close = () => { if (!res.writableEnded) controller.abort(); };
    res.on('close', close);
    try {
      gateway = await connectMap();
      controller.signal.throwIfAborted();
      if (!gateway.methods.includes('snfx.navigator.mapConfiguration')) {
        return res.status(503).json({ code: 'navigator-map-plugin-unavailable',
          message: 'Update and activate the snfx-navigator plugin in the existing OpenClaw runtime to use the car map.' });
      }
      const result = projectMapConfiguration(await gateway.request('snfx.navigator.mapConfiguration', {}, 15000));
      controller.signal.throwIfAborted();
      if (!mapEnabled()) return res.status(403).json({ code: 'home-automation-disabled', message: 'Home Automation is disabled.' });
      res.json(result);
    } catch (error) {
      onError({ code: error instanceof NavigatorError ? error.code : 'native-navigator-map-unavailable' });
      if (!controller.signal.aborted) res.status(502).json({ code: 'native-navigator-map-unavailable',
        message: 'Map configuration could not be read. Check the native Navigator plugin and its private configuration.' });
    } finally { await gateway?.stop(); res.off('close', close); }
  });
  router.post('/conversations/:conversationId', async (req, res) => {
    res.set({ 'Cache-Control': 'no-store, private', Vary: 'Cookie' });
    const controller = new AbortController();
    const closed = () => { if (!res.writableEnded) controller.abort(); };
    res.on('close', closed);
    try {
      const result = await navigator.execute(String(req.session?.username || ''), req.params.conversationId, req.body, controller.signal);
      if (!controller.signal.aborted) res.json(result);
    } catch (error) {
      const known = error instanceof NavigatorError;
      const match = String(error.message || '').match(/\b(provider-unconfigured|journey-conflict|route-unavailable|provider-rate-limited|current-location-required)\b/);
      onError({ code: known ? error.code : match?.[1] || 'native-navigator-failed' });
      const messages = {
        'provider-unconfigured': 'Configure the Navigator server key in the existing native runtime.',
        'journey-conflict': 'The journey changed. Refresh before updating it.',
        'route-unavailable': 'No route is available for this travel mode.',
        'provider-rate-limited': 'The mapping quota was exceeded. Try again later.',
        'current-location-required': 'Use my location or enter an origin before checking routes.',
      };
      if (!controller.signal.aborted) res.status(known ? error.status
        : ['journey-conflict', 'current-location-required'].includes(match?.[1]) ? 409 : 502)
        .json({ code: known ? error.code : match?.[1] || 'native-navigator-failed',
          message: known ? error.message : messages[match?.[1]] || 'Navigator could not confirm this request. Refresh before retrying; check the native runtime.' });
    } finally { res.off('close', closed); }
  });
  return router;
}
function projectNavigatorSettings(result) {
  if (result?.source !== 'navigator-settings' || !/^[a-f0-9]{64}$/.test(result.revision || '')
      || typeof result.serverKeyConfigured !== 'boolean' || typeof result.browserKeyConfigured !== 'boolean'
      || result.configured !== (result.serverKeyConfigured && result.browserKeyConfigured)
      || typeof result.vectorMapId !== 'string' || result.vectorMapId && !/^[A-Za-z0-9_-]{1,80}$/.test(result.vectorMapId)
      || result.storage !== 'private-native-runtime') {
    fail('invalid-navigator-settings-receipt', 'Native Navigator setup could not be confirmed.', 502);
  }
  const savedPlaces = validateSavedPlaces(result.savedPlaces === undefined ? [] : result.savedPlaces);
  return { source: result.source, revision: result.revision, configured: result.configured,
    serverKeyConfigured: result.serverKeyConfigured, browserKeyConfigured: result.browserKeyConfigured,
    vectorMapId: result.vectorMapId, savedPlaces, storage: result.storage };
}
function createNavigatorAdminRouter({ connect, onError }) {
  const router = require('express').Router();
  router.post('/:action', async (req, res) => {
    res.set({ 'Cache-Control': 'no-store, private', Vary: 'Cookie' });
    const { action } = req.params;
    try { validateSettingsInput(action, req.body); }
    catch (error) { return res.status(400).json({ message: error.message }); }
    let gateway;
    const controller = new AbortController();
    const close = () => { if (!res.writableEnded) controller.abort(); };
    res.on('close', close);
    try {
      gateway = await connect(); controller.signal.throwIfAborted();
      const method = 'snfx.navigator.settings.' + action;
      if (!gateway.methods.includes(method)) return res.status(503).json({
        message: 'Install and enable snfx-navigator in the existing OpenClaw runtime first. No setup was saved.',
      });
      const result = await gateway.request(method, req.body, 15000);
      controller.signal.throwIfAborted();
      res.json(action === 'lookup' ? projectNavigatorLookup(result, req.body) : projectNavigatorSettings(result));
    } catch (error) {
      const conflict = /\bnavigator-settings-conflict\b/.test(error.message || '');
      onError({ code: conflict ? 'navigator-settings-conflict' : 'navigator-settings-unavailable' });
      const lookupError = action === 'lookup' && [
        ['provider-unconfigured', 'Save the server-restricted Google Maps key before looking up locations.'],
        ['provider-rate-limited', 'Google Maps lookup quota exceeded. Try again later.'],
        ['provider-unavailable', 'Google Maps could not complete the lookup. Check the key and Places API access.'],
      ].find(([code]) => (error.message || '').includes(code));
      if (!controller.signal.aborted) res.status(conflict ? 409 : 502).json({
        message: conflict ? 'Navigator setup changed. Reload before saving; your draft is retained.'
          : lookupError ? lookupError[1]
          : action === 'lookup' ? 'Location lookup was not confirmed. Try again; check native runtime and Google Maps availability.'
          : 'Navigator setup was not confirmed. Reload status before retrying; check native runtime availability.',
      });
    } finally { await gateway?.stop(); res.off('close', close); }
  });
  return router;
}
function projectNavigatorLookup(result, input) {
  if (result?.source !== 'navigator-place-lookup' || result.revision !== input.expectedRevision
      || result.query !== queryText(input.query) || !Array.isArray(result.places) || result.places.length > 5) {
    fail('invalid-navigator-lookup-receipt', 'Location lookup could not be confirmed.', 502);
  }
  return { source: result.source, revision: result.revision, query: result.query, places: result.places.map(place => {
    if (!place || typeof place.placeId !== 'string' || !place.placeId || place.placeId.length > 200
        || typeof place.name !== 'string' || !place.name || place.name.length > 250
        || typeof place.address !== 'string' || !place.address || place.address.length > 500) {
      fail('invalid-navigator-lookup-receipt', 'Location lookup returned an invalid place.', 502);
    }
    return { placeId: place.placeId, name: place.name, address: place.address, coordinates: coordinates(place.coordinates) };
  }) };
}
module.exports = { createNavigator, createNavigatorRouter, projectReceipt, createNavigatorAdminRouter, projectNavigatorSettings,
  projectNavigatorLookup, projectNavigatorVehicle, projectMapConfiguration };
