'use strict';

const { randomUUID } = require('node:crypto');
const MODES = Object.freeze(['driving', 'transit', 'walking', 'cycling']);
class NavigatorError extends Error {
  constructor(code, message, status = 400) {
    super(message);
    this.code = code;
    this.status = status;
  }
}
const fail = (code, message, status) => { throw new NavigatorError(code, message, status); };
function coordinates(value) {
  if (!value || !Number.isFinite(value.latitude) || !Number.isFinite(value.longitude)
      || Math.abs(value.latitude) > 90 || Math.abs(value.longitude) > 180
      || Object.keys(value).some(key => !['latitude', 'longitude'].includes(key))) {
    fail('invalid-location', 'A valid latitude and longitude are required.');
  }
  return { latitude: value.latitude, longitude: value.longitude };
}
function instant(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\dT.*(?:Z|[+-]\d\d:\d\d)$/.test(value)
      || !Number.isFinite(Date.parse(value))) fail('invalid-time', 'Use an ISO time with a timezone offset.');
  return new Date(value).toISOString();
}
function seconds(value, name = 'duration') {
  if (!Number.isFinite(value) || value < 0 || value > 7 * 86400) {
    fail('invalid-duration', `Invalid ${name}.`);
  }
  return value;
}
function duration(value) {
  if (typeof value !== 'string' || !/^\d+(?:\.\d+)?s$/.test(value)) {
    fail('invalid-provider-route', 'The provider did not return a valid duration.', 502);
  }
  return seconds(Number(value.slice(0, -1)));
}
function decodePolyline(encoded) {
  if (typeof encoded !== 'string' || !encoded || encoded.length > 100000) {
    fail('invalid-provider-geometry', 'Route geometry is unavailable.', 502);
  }
  let index = 0, lat = 0, lon = 0;
  const points = [];
  function component() {
    let result = 0, shift = 0, byte;
    do {
      if (index >= encoded.length || shift > 30) fail('invalid-provider-geometry', 'Invalid route geometry.', 502);
      byte = encoded.charCodeAt(index++) - 63;
      if (byte < 0 || byte > 63) fail('invalid-provider-geometry', 'Invalid route geometry.', 502);
      result |= (byte & 31) << shift;
      shift += 5;
    } while (byte >= 32);
    return result & 1 ? ~(result >> 1) : result >> 1;
  }
  while (index < encoded.length) {
    lat += component(); lon += component();
    points.push(coordinates({ latitude: lat / 1e5, longitude: lon / 1e5 }));
    if (points.length > 20000) fail('invalid-provider-geometry', 'Route geometry exceeds its limit.', 502);
  }
  if (points.length < 2) fail('invalid-provider-geometry', 'Route geometry is incomplete.', 502);
  // Google's overview polyline is already simplified. Bound display vertices further.
  return points.length <= 1500 ? points : Array.from({ length: 1500 },
    (_, index) => points[Math.round(index * (points.length - 1) / 1499)]);
}
function queryText(value) {
  if (typeof value !== 'string' || !value.trim() || value.length > 250 || /[\u0000-\u001f]/.test(value)) {
    fail('invalid-place-query', 'Enter a place or address of at most 250 characters.');
  }
  return value.trim();
}
function createGoogleProvider({ readKey, browserKey = '', vectorMapId = '', fetchImpl = fetch, now = Date.now }) {
  async function request(url, body, fields, signal, assertCurrent = () => {}) {
    assertCurrent();
    const key = readKey();
    if (typeof key !== 'string' || !key.trim()) fail('provider-unconfigured', 'Configure Navigator mapping credentials in the native plugin.', 503);
    const abort = signal ? AbortSignal.any([signal, AbortSignal.timeout(10000)]) : AbortSignal.timeout(10000);
    const response = await fetchImpl(url, {
      method: 'POST', redirect: 'error', signal: abort,
      headers: { 'Content-Type': 'application/json', 'X-Goog-Api-Key': key.trim(),
        'X-Goog-FieldMask': fields }, body: JSON.stringify(body),
    });
    if (!response.ok) fail(response.status === 429 ? 'provider-rate-limited' : 'provider-unavailable',
      response.status === 429 ? 'Mapping quota exceeded. Try again later.' : 'The mapping provider could not complete this request.',
      response.status === 429 ? 429 : 502);
    const reader = response.body.getReader();
    const chunks = [];
    let bytes = 0;
    try {
      while (true) {
        abort.throwIfAborted();
        const chunk = await reader.read();
        if (chunk.done) break;
        bytes += chunk.value.byteLength;
        if (bytes > 1024 * 1024) fail('provider-response-too-large', 'Mapping response exceeded its limit.', 502);
        chunks.push(Buffer.from(chunk.value));
      }
    } finally { await reader.cancel(); }
    assertCurrent();
    try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); }
    catch { fail('invalid-provider-response', 'Mapping provider returned invalid JSON.', 502); }
  }
  function place(raw) {
    if (!raw?.id || typeof raw.id !== 'string' || raw.id.length > 200
        || typeof raw.displayName?.text !== 'string') fail('invalid-provider-place', 'Place details are incomplete.', 502);
    return { id: raw.id, providerRef: raw.id, name: raw.displayName.text.slice(0, 250),
      coordinates: coordinates(raw.location), formattedAddress: String(raw.formattedAddress || '').slice(0, 500),
      privacyClassification: 'location', source: 'google', confidence: 'provider',
      attribution: 'Google Maps' };
  }
  async function searchPlaces(query, bounds, preferences, signal, assertCurrent) {
    const body = { textQuery: queryText(query), pageSize: 10 };
    if (bounds) body.locationRestriction = { rectangle: {
      low: coordinates(bounds.low), high: coordinates(bounds.high),
    } };
    if (preferences && Object.keys(preferences).length) {
      fail('unsupported-place-filter', 'This place filter is not supported by the configured provider.');
    }
    const raw = await request('https://places.googleapis.com/v1/places:searchText', body,
      'places.id,places.displayName,places.formattedAddress,places.location', signal, assertCurrent);
    if (!Array.isArray(raw.places) && raw.places !== undefined) fail('invalid-provider-places', 'Invalid place results.', 502);
    return (raw.places || []).slice(0, 10).map(place);
  }
  async function calculateRoutes(origin, destination, options = {}, signal, assertCurrent) {
    if (!MODES.includes(options.mode || 'driving')) fail('invalid-mode', 'Choose driving, transit, walking or cycling.');
    if (options.avoidArea) fail('unsupported-route-constraint', 'Avoiding an entire city is not supported. Choose a waypoint or an alternative route.');
    const mode = options.mode || 'driving';
    const body = {
      origin: { location: { latLng: coordinates(origin.coordinates) } },
      destination: { location: { latLng: coordinates(destination.coordinates) } },
      travelMode: { driving: 'DRIVE', transit: 'TRANSIT', walking: 'WALK', cycling: 'BICYCLE' }[mode],
      computeAlternativeRoutes: !(options.waypoints?.length),
      polylineQuality: 'OVERVIEW',
      ...(options.departureTime && !['walking', 'cycling'].includes(mode) ? { departureTime: instant(options.departureTime) } : {}),
    };
    if (mode === 'driving') {
      body.routingPreference = 'TRAFFIC_AWARE';
      body.routeModifiers = { avoidTolls: options.avoidTolls === true, avoidHighways: options.avoidHighways === true };
    } else if (options.avoidTolls || options.avoidHighways) {
      fail('unsupported-route-constraint', 'Road restrictions apply only to driving routes.');
    }
    if (options.waypoints?.length) {
      if (mode === 'transit') fail('unsupported-waypoints', 'Calculate each transit leg separately.');
      body.intermediates = options.waypoints.map(stop => ({ location: { latLng: coordinates(stop.coordinates) } }));
    }
    const raw = await request('https://routes.googleapis.com/directions/v2:computeRoutes', body,
      'routes.distanceMeters,routes.duration,routes.staticDuration,routes.polyline.encodedPolyline,routes.description,routes.warnings',
      signal, assertCurrent);
    if (!Array.isArray(raw.routes) || !raw.routes.length) fail('route-unavailable', 'No route was found for this mode and these constraints.', 422);
    const at = new Date(now()).toISOString();
    return raw.routes.slice(0, 3).map(row => {
      if (!Number.isFinite(row.distanceMeters) || row.distanceMeters < 0) fail('invalid-provider-route', 'Route distance is unavailable.', 502);
      const expected = duration(row.duration);
      const typical = row.staticDuration === undefined ? null : duration(row.staticDuration);
      return { id: randomUUID(), origin, destination, waypoints: options.waypoints || [],
        mode, distanceMeters: row.distanceMeters, expectedDurationSeconds: expected,
        typicalDurationSeconds: typical, liveTrafficAvailable: mode === 'driving' && typical !== null,
        trafficKind: mode === 'driving' ? options.departureTime ? 'traffic forecast' : 'traffic aware' : 'timetable or estimate',
        departureTime: options.departureTime || at,
        arrivalTime: new Date(Date.parse(options.departureTime || at) + expected * 1000).toISOString(),
        name: String(row.description || `${mode} route`).slice(0, 250),
        disruptions: Array.isArray(row.warnings) ? row.warnings.slice(0, 10).map(value => String(value).slice(0, 500)) : [],
        geometry: decodePolyline(row.polyline?.encodedPolyline),
        confidence: 'provider estimate', dataFreshness: { checkedAt: at, validUntil: new Date(now() + 300000).toISOString() },
        providerRef: 'google-routes', attribution: 'Google Maps' };
    });
  }
  return {
    searchPlaces,
    async geocode(query, context, signal, assertCurrent) { return searchPlaces(query, context?.bounds, {}, signal, assertCurrent); },
    async reverseGeocode() { fail('provider-capability-unavailable', 'Reverse geocoding is not configured.', 503); },
    async getPlaceDetails() { fail('provider-capability-unavailable', 'Use a current place search result.', 503); },
    calculateRoutes,
    async calculateRouteMatrix(origins, destinations, options, signal, assertCurrent) {
      if (origins.length * destinations.length > 9) fail('matrix-too-large', 'Compare at most nine journey pairs.');
      const matrix = [];
      for (const origin of origins) for (const destination of destinations) {
        matrix.push(await calculateRoutes(origin, destination, options, signal, assertCurrent));
      }
      return matrix;
    },
    getTrafficAwareRoute: (origin, destination, departureTime, signal, assertCurrent) =>
      calculateRoutes(origin, destination, { mode: 'driving', departureTime }, signal, assertCurrent),
    getTransitRoute: (origin, destination, departureTime, signal, assertCurrent) =>
      calculateRoutes(origin, destination, { mode: 'transit', departureTime }, signal, assertCurrent),
    getWalkingRoute: (origin, destination, signal, assertCurrent) =>
      calculateRoutes(origin, destination, { mode: 'walking' }, signal, assertCurrent),
    async getTravelTimeArea() { fail('provider-capability-unavailable', 'Travel-time areas are not supported.', 503); },
    getMapConfiguration: () => ({ provider: 'google', browserKey, vectorMapId,
      configured: !!browserKey, attribution: 'Google Maps' }),
  };
}
module.exports = { createGoogleProvider, NavigatorError, fail, coordinates, instant, seconds, MODES, decodePolyline, queryText };
