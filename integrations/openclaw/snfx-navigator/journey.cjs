'use strict';

const { randomUUID } = require('node:crypto');
const { fail, coordinates, instant, seconds, MODES, queryText } = require('./provider.cjs');
const OPERATIONS = Object.freeze(['snapshot', 'resolve-place', 'search-places', 'calculate-route',
  'compare-route-options', 'compare-travel-modes', 'calculate-leave-by', 'select-route', 'select-place',
  'update-journey', 'create-journey', 'clear', 'evaluate-calendar-transition', 'build-day-path',
  'handoff-navigation', 'summarize-journey-change']);
const DISPLAY_STATES = Object.freeze(['collapsed', 'expanded', 'focused', 'minimized', 'closed']);
const KEYS = ['operation', 'expectedRevision', 'origin', 'destination', 'waypoints', 'mode', 'departureTime',
  'avoidTolls', 'avoidHighways', 'avoidArea', 'query', 'routeId', 'placeId', 'displayState',
  'appointmentStart', 'buffers', 'events', 'persistent', 'drivingSafe', 'currentLocation'];
const ROUTE_KEYS = ['origin', 'destination', 'waypoints', 'mode', 'departureTime',
  'avoidTolls', 'avoidHighways', 'avoidArea', 'appointmentStart', 'buffers'];
const OPERATION_KEYS = {
  snapshot: [], clear: [], 'summarize-journey-change': [], 'handoff-navigation': [],
  'calculate-route': ROUTE_KEYS, 'compare-route-options': ROUTE_KEYS, 'compare-travel-modes': ROUTE_KEYS,
  'resolve-place': ['query'], 'search-places': ['query'], 'select-route': ['routeId'], 'select-place': ['placeId'],
  'calculate-leave-by': ['appointmentStart', 'buffers'],
  'update-journey': ['displayState', 'drivingSafe', 'currentLocation'], 'create-journey': ['persistent'],
  'evaluate-calendar-transition': ['events', 'mode', 'buffers'], 'build-day-path': ['events', 'mode', 'buffers'],
};
function validateInput(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)
      || Object.keys(input).some(key => !KEYS.includes(key)) || !OPERATIONS.includes(input.operation)) {
    fail('invalid-navigator-request', 'Unsupported Navigator request.');
  }
  const allowed = OPERATION_KEYS[input.operation];
  if (allowed && Object.keys(input).some(key => !['operation', 'expectedRevision', ...allowed].includes(key))) {
    fail('invalid-navigator-request', 'Unsupported fields for this Navigator operation.');
  }
  if (Buffer.byteLength(JSON.stringify(input)) > 64000) fail('navigator-request-too-large', 'Navigator request exceeds its limit.');
  if (input.expectedRevision !== undefined && (typeof input.expectedRevision !== 'string' || input.expectedRevision.length > 80)) fail('invalid-revision', 'Invalid journey revision.');
  if (input.mode !== undefined && !MODES.includes(input.mode)) fail('invalid-mode', 'Unsupported travel mode.');
  if (input.displayState !== undefined && !DISPLAY_STATES.includes(input.displayState)) fail('invalid-display-state', 'Unsupported display state.');
  for (const field of ['avoidTolls', 'avoidHighways', 'persistent', 'drivingSafe']) {
    if (input[field] !== undefined && typeof input[field] !== 'boolean') fail('invalid-option', 'Invalid journey option.');
  }
  for (const field of ['departureTime', 'appointmentStart']) if (input[field] !== undefined) instant(input[field]);
  if (input.currentLocation !== undefined && input.currentLocation !== null) {
    if (typeof input.currentLocation !== 'object' || Array.isArray(input.currentLocation)
        || Object.keys(input.currentLocation).sort().join(',') !== 'coordinates,observedAt') {
      fail('invalid-location', 'Current location needs browser coordinates and their observation time.');
    }
    coordinates(input.currentLocation.coordinates); instant(input.currentLocation.observedAt);
  }
  if (input.query !== undefined) queryText(input.query);
  if (input.avoidArea !== undefined) queryText(input.avoidArea);
  if (input.waypoints !== undefined && (!Array.isArray(input.waypoints) || input.waypoints.length > 8)) fail('too-many-waypoints', 'Use at most eight waypoints.');
  if (input.events !== undefined && (!Array.isArray(input.events) || input.events.length > 20)) fail('too-many-events', 'Analyze at most twenty commitments.');
  return input;
}
function leaveBy(appointmentStart, route, buffers = {}) {
  if (!buffers || typeof buffers !== 'object' || Array.isArray(buffers)
      || Object.keys(buffers).some(key => !['arrival', 'walk', 'parking', 'transfer', 'uncertainty', 'preparation'].includes(key))) {
    fail('invalid-buffers', 'Use explicit arrival, walk, parking, transfer, uncertainty and preparation buffers.');
  }
  const components = Object.fromEntries(['arrival', 'walk', 'parking', 'transfer', 'uncertainty', 'preparation']
    .map(name => [name, seconds(buffers[name] ?? 0, name)]));
  const travel = seconds(route.expectedDurationSeconds);
  const total = travel + Object.values(components).reduce((sum, value) => sum + value, 0);
  const start = Date.parse(instant(appointmentStart));
  return { appointmentStart: new Date(start).toISOString(), components: { ...components, travel },
    recommendedDeparture: new Date(start - total * 1000).toISOString(),
    expectedArrival: new Date(start - components.arrival * 1000).toISOString(),
    confidence: route.confidence, travelSource: route.trafficKind,
    bufferSource: 'Explicit user-supplied estimates; omitted buffers are zero, not measured.',
    dataFreshness: route.dataFreshness };
}
function acceptedCommitments(events) {
  return events.map(event => {
    if (!event || typeof event !== 'object' || typeof event.id !== 'string' || !event.id || event.id.length > 512) {
      fail('invalid-calendar-event', 'Commitments need stable identifiers and timezone-aware times.');
    }
    if (!['accepted', 'tentative', 'declined', 'unknown'].includes(event.response)
        || ['private', 'cancelled', 'allDay', 'online', 'outOfOffice'].some(key =>
          event[key] !== undefined && typeof event[key] !== 'boolean')) {
      fail('invalid-calendar-event', 'Commitments need an explicit attendance response and boolean privacy/status flags.');
    }
    const start = instant(event.start), end = instant(event.end);
    if (Date.parse(end) < Date.parse(start)) fail('invalid-calendar-event', 'Commitment end precedes its start.');
    const skipped = event.private === true ? 'private event' : event.cancelled === true ? 'cancelled event'
      : event.response !== 'accepted' ? 'attendance not confirmed'
      : event.allDay === true ? 'all-day event' : event.online === true ? 'online event'
        : event.outOfOffice === true ? 'out of office' : !event.location ? 'missing location' : null;
    return { id: event.id, start, end, location: skipped ? null : event.location, skipped };
  }).sort((a, b) => Date.parse(a.start) - Date.parse(b.start));
}
function vehicleReadiness(snapshot, route, now = Date.now()) {
  if (!snapshot || snapshot.connectivity !== 'connected' || !Number.isFinite(Date.parse(snapshot.dataFreshness?.checkedAt))
      || Date.parse(snapshot.dataFreshness.checkedAt) > now + 60000) return { status: 'unavailable', reason: 'Audi state is unavailable.' };
  if (now - Date.parse(snapshot.dataFreshness.checkedAt) > 15 * 60000) return { status: 'stale', reason: 'Current Audi range cannot be confirmed.' };
  if (!Number.isFinite(snapshot.estimatedRangeKm)) return { status: 'partial', reason: 'Vehicle range is unavailable.' };
  return { status: snapshot.estimatedRangeKm * 1000 < route.distanceMeters ? 'insufficient-range' : 'range-sufficient',
    reason: 'Range estimate only; this does not confirm charging, climate or vehicle readiness.',
    batterySoc: snapshot.batterySoc, estimatedRangeKm: snapshot.estimatedRangeKm, dataFreshness: snapshot.dataFreshness };
}
function weatherContext(snapshot, arrival, locationMatches, now = Date.now()) {
  if (!snapshot?.enabled || !locationMatches) return { status: 'unavailable', journeyImpact: 'Destination weather has not been checked.' };
  const checkedAt = Date.parse(snapshot.fetchedAt);
  if (!Number.isFinite(checkedAt) || checkedAt > now + 60000
      || !Number.isFinite(snapshot.refreshMinutes) || snapshot.refreshMinutes < 5 || snapshot.refreshMinutes > 180) {
    return { status: 'unavailable', journeyImpact: 'Forecast freshness could not be confirmed.' };
  }
  if (snapshot.stale || now - checkedAt >= snapshot.refreshMinutes * 60000) {
    return { status: 'stale', journeyImpact: 'Forecast is stale; journey weather cannot be confirmed.',
      dataFreshness: { checkedAt: snapshot.fetchedAt } };
  }
  const dataFreshness = { checkedAt: snapshot.fetchedAt,
    validUntil: new Date(checkedAt + snapshot.refreshMinutes * 60000).toISOString() };
  const arrivalAt = typeof arrival === 'string' && /(?:Z|[+-]\d\d:\d\d)$/.test(arrival) ? Date.parse(arrival) : NaN;
  const hour = ['Etc/UTC', 'UTC'].includes(snapshot.timezone) && Number.isFinite(arrivalAt)
    ? snapshot.hours?.find(row => {
      const start = typeof row.time === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(row.time)
        ? Date.parse(row.time + 'Z') : NaN;
      return Number.isFinite(start) && start <= arrivalAt && arrivalAt < start + 3600000;
    }) : null;
  if (snapshot.timezone !== 'Etc/UTC' && snapshot.timezone !== 'UTC' || !hour) {
    return { status: 'partial', journeyImpact: 'Current destination weather only; arrival forecast is outside the verified hourly window.',
      currentConditions: snapshot.current, sourceRef: 'existing-weather-widget', dataFreshness };
  }
  if (!Number.isFinite(hour.precipitationPercent) || hour.precipitationPercent < 0 || hour.precipitationPercent > 100
      || !Number.isFinite(hour.temperatureC) || typeof hour.condition !== 'string' || !hour.condition) {
    return { status: 'unavailable', journeyImpact: 'Arrival forecast values could not be confirmed.' };
  }
  return { status: 'available', precipitationProbability: hour.precipitationPercent,
    temperatureC: hour.temperatureC, condition: hour.condition,
    arrivalTime: new Date(arrivalAt).toISOString(),
    forecastWindow: { start: hour.time + ':00Z', end: new Date(Date.parse(hour.time + 'Z') + 3600000).toISOString() },
    journeyImpact: hour.precipitationPercent >= 50 ? 'Rain possible near arrival' : 'No rain indicated; other weather risks not evaluated',
    sourceRef: 'existing-weather-widget', dataFreshness };
}
function createJourneyEngine({ provider, read, write, now = Date.now, symbolicPlaces = {}, savedPlaces = [] }) {
  async function execute(input, { sessionId, sessionKey, signal, assertCurrent, requireRevision = false }) {
    validateInput(input);
    assertCurrent();
    const stored = await read();
    if (stored && stored.sessionId !== sessionId) fail('journey-session-changed', 'The active journey belongs to a retired native session.', 409);
    const state = stored || { schemaVersion: 1, revision: randomUUID(), sessionId, sessionKey,
      widgetInstanceId: randomUUID(), displayState: 'expanded', persistent: false, drivingSafe: false,
      journey: null, places: [], dayPath: [], lastUpdated: new Date(now()).toISOString() };
    if (input.operation !== 'snapshot' && (input.expectedRevision !== undefined && input.expectedRevision !== state.revision
        || requireRevision && stored && input.expectedRevision === undefined)) {
      fail('journey-conflict', input.expectedRevision === undefined
        ? 'Missing expectedRevision. Call snapshot and copy state.revision into expectedRevision. No update was performed. Never guess a revision.'
        : 'The journey changed. Call snapshot and copy its new state.revision into expectedRevision. No update was performed. Never reuse session, journey, execution or place IDs as revisions.', 409);
    }
    const next = structuredClone(state);
    const oldDeparture = state.journey?.leaveBy?.recommendedDeparture;
    let result;
    async function resolve(value) {
      if (typeof value === 'string') {
        const exactName = value.trim().toUpperCase();
        const name = savedPlaces.some(place => place.name.toUpperCase() === exactName) || Object.hasOwn(symbolicPlaces, exactName)
          ? exactName : exactName.replace(/^MY\s+/, '');
        if (['CURRENT LOCATION', 'CURRENT_LOCATION'].includes(name)) {
          if (!currentLocationAvailable(state.currentLocation, now())) {
            fail('current-location-required', 'Ask the user to select Use my location in Navigator and allow browser access. Do not guess coordinates or use Home as current location.');
          }
          return { id: 'CURRENT_LOCATION', name: 'Current location', coordinates: state.currentLocation.coordinates,
            source: 'browser consent', privacyClassification: 'private' };
        }
        const savedPlace = savedPlaces.find(place => place.name.toUpperCase() === name);
        if (['HOME', 'WORK'].includes(name) && !savedPlace && !Object.hasOwn(symbolicPlaces, name)) {
          fail('saved-location-required', `${name} is not configured. Ask for the address or save it in Admin > Widgets > Navigator. Do not substitute a previous journey.`);
        }
        if (savedPlace) {
          if (savedPlace.coordinates) {
            return { id: savedPlace.placeId, providerRef: savedPlace.placeId, name: savedPlace.name,
              symbolicName: savedPlace.name, formattedAddress: savedPlace.address,
              coordinates: coordinates(savedPlace.coordinates), source: 'saved Google place', privacyClassification: 'private' };
          }
          const candidates = await provider.geocode(savedPlace.address, {}, signal, assertCurrent);
          if (!candidates.length) fail('place-not-found', 'The saved address was not found. Check it in Admin > Widgets > Navigator.');
          if (candidates.length !== 1) {
            next.places = candidates;
            next.pendingReference = { kind: 'place', candidates: candidates.slice(0, 3).map(row => row.id) };
            return null;
          }
          return { ...candidates[0], symbolicName: savedPlace.name, privacyClassification: 'private' };
        }
        if (Object.hasOwn(symbolicPlaces, name)) {
          return { id: name, name, symbolicName: name,
            coordinates: coordinates(symbolicPlaces[name]), source: 'private configuration', privacyClassification: 'private' };
        }
        const saved = next.places.find(row => row.id === value);
        if (saved) return saved;
        const candidates = await provider.geocode(queryText(value), {}, signal, assertCurrent);
        if (candidates.length !== 1) {
          next.places = candidates;
          next.pendingReference = { kind: 'place', candidates: candidates.slice(0, 3).map(row => row.id) };
          return null;
        }
        return candidates[0];
      }
      if (value && typeof value === 'object' && Object.keys(value).every(key => ['name', 'coordinates'].includes(key))) {
        return { id: randomUUID(), name: queryText(value.name), coordinates: coordinates(value.coordinates),
          source: 'explicit location', privacyClassification: 'private' };
      }
      fail('location-required', 'Choose an origin and destination. Current location requires browser permission.');
    }
    switch (input.operation) {
      case 'snapshot':
        if (!stored) await write(state, null, signal, assertCurrent);
        assertCurrent();
        return receipt(state, state);
      case 'resolve-place':
      case 'search-places':
        next.places = await provider.searchPlaces(input.query, null, {}, signal, assertCurrent);
        next.selectedPlaceId = null;
        next.pendingReference = null;
        result = next.places;
        break;
      case 'select-place':
        if (!next.places.some(row => row.id === input.placeId)) fail('place-not-visible', 'Choose a current visible place.');
        next.selectedPlaceId = input.placeId;
        if (next.pendingReference?.input) {
          const pending = next.pendingReference;
          const selected = next.places.find(row => row.id === input.placeId);
          const chosen = { name: selected.name, coordinates: selected.coordinates };
          const resumed = { ...pending.input, expectedRevision: next.revision };
          if (pending.field === 'waypoints') {
            resumed.waypoints = [...pending.input.waypoints];
            resumed.waypoints[pending.index] = chosen;
          } else resumed[pending.field] = chosen;
          next.pendingReference = null;
          next.revision = randomUUID();
          next.lastUpdated = new Date(now()).toISOString();
          await write(next, state.revision, signal, assertCurrent);
          assertCurrent();
          resumed.expectedRevision = next.revision;
          const completed = await execute(resumed, { sessionId, sessionKey, signal, assertCurrent, requireRevision });
          return { ...completed, capability: input.operation };
        }
        next.pendingReference = null;
        result = next.places.find(row => row.id === input.placeId);
        break;
      case 'calculate-route':
      case 'compare-route-options':
      case 'compare-travel-modes': {
        const origin = input.origin !== undefined ? await resolve(input.origin)
          : input.destination !== undefined || next.journey?.origin?.id === 'CURRENT_LOCATION'
            ? await resolve('CURRENT_LOCATION') : next.journey?.origin;
        if (!origin && next.pendingReference) next.pendingReference = { ...next.pendingReference, input, field: 'origin' };
        const destination = origin ? input.destination === undefined ? next.journey?.destination : await resolve(input.destination) : null;
        if (origin && !destination && next.pendingReference) next.pendingReference = { ...next.pendingReference, input, field: 'destination' };
        if (!origin || !destination) {
          if (next.pendingReference) { result = { clarificationRequired: true, candidates: next.places.slice(0, 3) }; break; }
          fail('location-required', 'Choose an origin and destination.');
        }
        const waypoints = [];
        for (const [index, value] of (input.waypoints || next.journey?.waypoints || []).entries()) {
          const resolved = input.waypoints === undefined ? value : await resolve(value);
          if (!resolved) {
            next.pendingReference = { ...next.pendingReference, input: { ...input,
              origin: { name: origin.name, coordinates: origin.coordinates },
              destination: { name: destination.name, coordinates: destination.coordinates } }, field: 'waypoints', index };
            break;
          }
          waypoints.push(resolved);
        }
        if (next.pendingReference?.field === 'waypoints') { result = { clarificationRequired: true, candidates: next.places.slice(0, 3) }; break; }
        const options = { ...(next.journey?.options || {}), mode: input.mode || next.journey?.mode || 'driving', waypoints };
        for (const key of ['departureTime', 'avoidTolls', 'avoidHighways', 'avoidArea']) {
          if (input[key] !== undefined) options[key] = input[key];
        }
        const routes = [];
        const modes = input.operation === 'compare-travel-modes' ? ['driving', 'transit', 'walking'] : [options.mode];
        const failures = [];
        for (const mode of modes) {
          try { routes.push(...await provider.calculateRoutes(origin, destination, { ...options, mode,
            ...(input.operation === 'compare-travel-modes' && mode !== 'driving' ? { avoidTolls: false, avoidHighways: false } : {}) }, signal, assertCurrent)); }
          catch (error) {
            if (input.operation !== 'compare-travel-modes' || error.code !== 'route-unavailable') throw error;
            failures.push({ mode, code: error.code, message: error.message });
          }
        }
        if (!routes.length) fail('route-unavailable', 'No supported travel mode returned a route.', 422);
        const selected = routes[0];
        next.journey = { id: next.journey?.id || randomUUID(), origin, destination, waypoints,
          mode: selected.mode, options, routeOptions: routes, selectedRouteId: selected.id,
          status: failures.length ? 'partial' : 'planned', failures, watchers: [], proposedActions: [],
          vehicleReadiness: { status: 'unavailable', reason: 'Audi state has not been checked through Home Assistant.' },
          weatherContext: { status: 'unavailable', journeyImpact: 'Journey weather has not been checked.' },
          lastUpdated: new Date(now()).toISOString() };
        if (input.appointmentStart || state.journey?.leaveBy) next.journey.leaveBy = leaveBy(
          input.appointmentStart || state.journey.leaveBy.appointmentStart, selected,
          input.buffers || state.journey?.leaveBy?.components && Object.fromEntries(
            Object.entries(state.journey.leaveBy.components).filter(([key]) => key !== 'travel')));
        next.pendingReference = null;
        if (['collapsed', 'closed', 'minimized'].includes(next.displayState)) next.displayState = 'expanded';
        result = next.journey;
        break;
      }
      case 'select-route': {
        const route = next.journey?.routeOptions.find(row => row.id === input.routeId);
        if (!route) fail('route-not-visible', 'Choose a current visible route.');
        next.journey.selectedRouteId = route.id;
        next.journey.mode = route.mode;
        if (next.journey.leaveBy) next.journey.leaveBy = leaveBy(next.journey.leaveBy.appointmentStart, route,
          Object.fromEntries(Object.entries(next.journey.leaveBy.components).filter(([key]) => key !== 'travel')));
        result = route;
        break;
      }
      case 'calculate-leave-by': {
        const route = next.journey?.routeOptions.find(row => row.id === next.journey.selectedRouteId);
        if (!route) fail('journey-required', 'Calculate a route before planning departure.');
        next.journey.leaveBy = leaveBy(input.appointmentStart, route, input.buffers);
        result = next.journey.leaveBy;
        break;
      }
      case 'update-journey':
      case 'create-journey':
        if (!next.journey && input.operation === 'create-journey') fail('journey-required', 'Calculate a journey before saving it.');
        if (input.operation === 'update-journey' && input.displayState === undefined && input.drivingSafe === undefined && input.currentLocation === undefined
            || input.operation === 'create-journey' && input.persistent === undefined) {
          fail('invalid-navigator-request', 'Specify display state, driving-safe presentation or explicit journey persistence.');
        }
        if (input.displayState) next.displayState = input.displayState;
        if (input.drivingSafe !== undefined) next.drivingSafe = input.drivingSafe;
        if (input.currentLocation !== undefined) {
          if (input.currentLocation && !currentLocationAvailable(input.currentLocation, now())) {
            fail('current-location-expired', 'Location expired. Select Use my location again.');
          }
          next.currentLocation = input.currentLocation;
        }
        if (input.persistent !== undefined) next.persistent = input.persistent;
        result = next;
        break;
      case 'clear':
        next.currentLocation = null;
        next.journey = null; next.places = []; next.dayPath = []; next.persistent = false;
        next.pendingReference = null; next.selectedPlaceId = null; next.displayState = 'closed'; next.drivingSafe = false;
        result = { cleared: true };
        break;
      case 'evaluate-calendar-transition':
      case 'build-day-path': {
        const events = acceptedCommitments(input.events || []);
        next.dayPath = [];
        let previous = null;
        for (const event of events) {
          const row = { id: event.id, start: event.start, end: event.end, status: event.skipped || 'first commitment',
            source: 'supplied commitments; calendar read authority remains with the calendar capability' };
          if (!event.skipped) {
            const place = await resolve(event.location);
            if (place) row.place = place;
            if (!place || previous && !previous.place) row.status = 'location ambiguous';
            else if (previous) {
              const routes = await provider.calculateRoutes(previous.place, place, {
                mode: input.mode || 'driving', departureTime: previous.end }, signal, assertCurrent);
              const plan = leaveBy(event.start, routes[0], input.buffers);
              const slackSeconds = (Date.parse(plan.recommendedDeparture) - Date.parse(previous.end)) / 1000;
              Object.assign(row, { status: slackSeconds < 0 ? 'impossible' : slackSeconds < 300 ? 'tight' : 'feasible',
                slackSeconds, route: routes[0], leaveBy: plan });
            }
            previous = { ...event, place };
          }
          next.dayPath.push(row);
        }
        result = next.dayPath;
        break;
      }
      case 'handoff-navigation': {
        const journey = next.journey;
        if (!journey) fail('journey-required', 'Choose a journey before handing off navigation.');
        result = { status: 'proposed', requiresUserGesture: true,
          message: 'Opening navigation shares the journey coordinates with Google Maps.',
          url: 'https://www.google.com/maps/dir/?' + new URLSearchParams({
            api: '1', origin: `${journey.origin.coordinates.latitude},${journey.origin.coordinates.longitude}`,
            destination: `${journey.destination.coordinates.latitude},${journey.destination.coordinates.longitude}`,
            travelmode: journey.mode === 'cycling' ? 'bicycling' : journey.mode,
            ...(journey.waypoints.length ? { waypoints: journey.waypoints.map(row =>
              `${row.coordinates.latitude},${row.coordinates.longitude}`).join('|') } : {}),
          }) };
        break;
      }
      case 'summarize-journey-change':
        result = { previousDeparture: state.previousDeparture || null,
          recommendedDeparture: oldDeparture || null, components: state.journey?.leaveBy?.components || null,
          dataFreshness: state.journey?.leaveBy?.dataFreshness || null };
        break;
    }
    assertCurrent();
    if (['handoff-navigation', 'summarize-journey-change'].includes(input.operation)) return receipt(state, result);
    next.revision = randomUUID();
    next.lastUpdated = new Date(now()).toISOString();
    if (oldDeparture && oldDeparture !== next.journey?.leaveBy?.recommendedDeparture) next.previousDeparture = oldDeparture;
    await write(next, state.revision, signal, assertCurrent);
    assertCurrent();
    return receipt(next, result);
    function receipt(current, value) {
      const savedHome = savedPlaces.find(place => place.name.toUpperCase() === 'HOME');
      const home = savedHome ? savedHome.coordinates : symbolicPlaces.HOME;
      return { source: 'navigator', executionId: randomUUID(), capability: input.operation,
        sessionId, status: 'complete', completedAt: new Date(now()).toISOString(), state: current,
        result: value, mapConfiguration: provider.getMapConfiguration(),
        savedPlaceNames: [...savedPlaces.map(place => place.name),
          ...Object.keys(symbolicPlaces).filter(name => !savedPlaces.some(place => place.name.toUpperCase() === name))],
        currentLocation: { available: currentLocationAvailable(current.currentLocation, now()),
          observedAt: current.currentLocation?.observedAt || null },
        homeCoordinates: home ? coordinates(home) : null,
        approvalRequired: input.operation === 'handoff-navigation', reversible: true };
    }
  }
  return { execute };
}
function currentLocationAvailable(value, now) {
  const at = Date.parse(value?.observedAt);
  return Number.isFinite(at) && at <= now + 60000 && now - at < 900000;
}
function projectToolReceipt(receipt) {
  const pick = (value, keys) => value == null ? null : Object.fromEntries(
    keys.filter(key => value[key] !== undefined).map(key => [key, value[key]]));
  const place = value => pick(value, ['id', 'name', 'symbolicName', 'formattedAddress', 'source']);
  const route = value => value == null ? null : {
    ...pick(value, ['id', 'name', 'mode', 'distanceMeters', 'expectedDurationSeconds',
      'typicalDurationSeconds', 'liveTrafficAvailable', 'trafficKind', 'departureTime',
      'arrivalTime', 'confidence', 'dataFreshness', 'attribution']),
    disruptions: (value.disruptions || []).slice(0, 3).map(text => text.slice(0, 160)),
    disruptionCount: value.disruptions?.length || 0,
    disruptionsTruncated: (value.disruptions || []).some(text => text.length > 160) || (value.disruptions?.length || 0) > 3,
  };
  const state = receipt.state;
  return {
    ...pick(receipt, ['source', 'executionId', 'capability', 'sessionId', 'status', 'completedAt',
      'approvalRequired', 'reversible']),
    savedPlaceNames: receipt.savedPlaceNames || [],
    currentLocation: receipt.currentLocation || { available: false, observedAt: null },
    state: {
      ...pick(state, ['schemaVersion', 'revision', 'sessionId', 'sessionKey', 'widgetInstanceId',
        'displayState', 'persistent', 'drivingSafe', 'selectedPlaceId', 'lastUpdated']),
      journey: state.journey ? {
        ...pick(state.journey, ['id', 'mode', 'selectedRouteId', 'status', 'failures', 'leaveBy',
          'vehicleReadiness', 'weatherContext', 'lastUpdated']),
        origin: place(state.journey.origin), destination: place(state.journey.destination),
        waypoints: state.journey.waypoints.map(place),
        routeOptions: state.journey.routeOptions.map(route),
      } : null,
      places: state.places.map(place),
      pendingReference: pick(state.pendingReference, ['kind', 'candidates', 'field', 'index']),
      dayPath: state.dayPath.map(row => ({
        ...pick(row, ['id', 'start', 'end', 'status', 'slackSeconds', 'source']),
        place: place(row.place), route: route(row.route),
        leaveBy: pick(row.leaveBy, ['recommendedDeparture', 'expectedArrival']),
      })),
    },
    result: ['handoff-navigation', 'summarize-journey-change'].includes(receipt.capability)
      ? receipt.result : receipt.result?.clarificationRequired ? { clarificationRequired: true }
        : receipt.result?.cleared ? { cleared: true } : null,
    mapConfiguration: { ...pick(receipt.mapConfiguration, ['provider', 'configured', 'attribution']),
      vectorMapConfigured: !!receipt.mapConfiguration?.vectorMapId },
  };
}
module.exports = { createJourneyEngine, projectToolReceipt, validateInput, OPERATIONS, DISPLAY_STATES, leaveBy, acceptedCommitments, vehicleReadiness, weatherContext };
