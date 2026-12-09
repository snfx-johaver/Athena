import { assistantText } from './identity.js?v=4';
import { createNavigatorVisuals } from './navigatorVisuals.js?v=8';

let loader = null;
let loadedKey = '';
const documents = new WeakMap();
function mapPosition(value) {
  if (value == null) return null;
  if (!Number.isFinite(value.latitude) || Math.abs(value.latitude) > 90
      || !Number.isFinite(value.longitude) || Math.abs(value.longitude) > 180) throw new Error('Invalid map center.');
  return { lat: value.latitude, lng: value.longitude };
}
function mapDocument(doc) {
  if (documents.has(doc)) return documents.get(doc);
  const state = { slots: new Map(), quota: false, listeners: new Set() };
  documents.set(doc, state);
  const original = console.error;
  const observe = (...args) => {
    original.apply(console, args);
    if (!state.quota && args.some(value => typeof value === 'string'
        && /^Google Maps JavaScript API error: OverQuotaMapError(?:\s|$)/.test(value))) {
      state.quota = true;
      for (const listener of state.listeners) listener();
    }
  };
  console.error = observe;
  doc.defaultView.addEventListener('pagehide', event => {
    if (event.persisted) return;
    if (console.error === observe) console.error = original;
  });
  return state;
}
export async function createNavigatorMap(host, configuration, options = {}) {
  if (options.shouldMount && !options.shouldMount()) return null;
  if (loadedKey && loadedKey !== configuration?.browserKey) throw new Error(assistantText('Mapping configuration changed. Reload Frost.'));
  const state = mapDocument(host.ownerDocument);
  if (state.quota) throw new Error('Map quota reached');
  const name = options.enhanced === false ? 'Car' : 'Navigator';
  if (!state.slots.has(name)) {
    state.slots.set(name, constructNavigatorMap(host, configuration, options, state, name));
  }
  const pending = state.slots.get(name);
  const api = await pending;
  // A cancelled, not-yet-constructed map does not consume a map load.
  if (!api && state.slots.get(name) === pending) state.slots.delete(name);
  if (state.quota) throw new Error('Map quota reached');
  if (options.shouldMount && !options.shouldMount()) return null;
  // Only an active waiter may take over a cancelled owner, never an SDK error.
  if (!api) return createNavigatorMap(host, configuration, options);
  return api.attach(host, options);
}
function waitForMapViewport(viewport, shouldMount, signal) {
  return new Promise((resolve, reject) => {
    let resize, intersection, poll, deadline, finished = false;
    const cleanup = () => {
      finished = true;
      resize?.disconnect(); intersection?.disconnect();
      clearTimeout(poll); clearTimeout(deadline);
      signal.removeEventListener('abort', check);
    };
    const check = () => {
      if (finished) return;
      if (signal.aborted || !shouldMount()) { cleanup(); resolve(false); return; }
      const bounds = viewport.getBoundingClientRect();
      if (viewport.isConnected && bounds.width > 0 && bounds.height > 0
          && viewport.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) {
        cleanup(); resolve(true);
      }
    };
    const tick = () => { check(); if (!finished) poll = setTimeout(tick, 100); };
    const win = viewport.ownerDocument.defaultView;
    resize = new win.ResizeObserver(check);
    intersection = new win.IntersectionObserver(check);
    resize.observe(viewport); intersection.observe(viewport);
    signal.addEventListener('abort', check, { once: true });
    deadline = setTimeout(() => { cleanup(); reject(new Error('Map viewport did not become visible with a usable size. Reload the page when the widget is visible.')); }, 10000);
    poll = setTimeout(tick, 100);
    check();
  });
}
async function constructNavigatorMap(host, configuration, {
  onSelect, onView, onVisualStatus = () => {}, quality = 2, enhanced = true, shouldMount = () => true, initialCenter = null,
} = {}, documentState, mapName) {
  if (!configuration?.configured || !configuration.browserKey) throw new Error('Restricted browser mapping key is not configured.');
  if (loadedKey && loadedKey !== configuration.browserKey) throw new Error(assistantText('Mapping configuration changed. Reload Frost.'));
  if (!loader) {
    loadedKey = configuration.browserKey;
    loader = new Promise((resolve, reject) => {
      const script = host.ownerDocument.createElement('script');
      const callback = '__frostNavigatorMapReady_' + Math.random().toString(36).slice(2);
      const cleanup = () => { clearTimeout(deadline); delete globalThis[callback]; };
      const deadline = setTimeout(() => { cleanup(); script.remove(); reject(new Error('Map loading timed out.')); }, 15000);
      globalThis[callback] = () => { cleanup(); resolve(); };
      script.src = 'https://maps.googleapis.com/maps/api/js?' + new URLSearchParams({
        key: configuration.browserKey, v: 'quarterly', loading: 'async', callback,
      });
      script.referrerPolicy = 'strict-origin-when-cross-origin';
      script.onerror = () => { cleanup(); script.remove(); reject(new Error('Map loading failed. Check browser-key restrictions and CSP.')); };
      host.ownerDocument.head.appendChild(script);
    }).catch(error => { loader = null; loadedKey = ''; throw error; });
  }
  await loader;
  const maps = globalThis.google?.maps;
  if (!maps?.importLibrary) throw new Error('Mapping library did not become ready.');
  const { ColorScheme } = await maps.importLibrary('core');
  const { RenderingType } = await maps.importLibrary('maps');
  const { AdvancedMarkerElement } = configuration.vectorMapId ? await maps.importLibrary('marker') : {};
  if (!shouldMount()) return null;
  const vectorRequested = enhanced && !!configuration.vectorMapId;
  const lifetime = new AbortController();
  const createViewport = () => {
    const element = host.ownerDocument.createElement('div');
    element.className = 'frost-navigator-map-viewport';
    host.appendChild(element);
    return element;
  };
  let viewport = createViewport(), map = null;
  const startingPosition = mapPosition(initialCenter);
  const mapOptions = {
    center: startingPosition || { lat: 0, lng: 0 }, zoom: startingPosition ? 13 : 2, mapTypeControl: false, streetViewControl: false,
    fullscreenControl: false, gestureHandling: 'cooperative', keyboardShortcuts: true,
    colorScheme: ColorScheme.DARK,
    renderingType: vectorRequested ? RenderingType.VECTOR : RenderingType.RASTER,
    ...(vectorRequested ? { tiltInteractionEnabled: true, headingInteractionEnabled: true } : {}),
    ...(configuration.vectorMapId ? { mapId: configuration.vectorMapId } : {}),
  };
  try {
    if (!await waitForMapViewport(viewport, shouldMount, lifetime.signal) || !shouldMount()) {
      viewport.remove(); return null;
    }
    if (documentState.quota) throw new Error('Map quota reached');
    map = new maps.Map(viewport, mapOptions);
  } catch (error) {
    lifetime.abort(); viewport.remove();
    if (error?.code === 'OverQuotaMapError' || /\bOverQuotaMapError\b/.test(error?.message || '')) {
      documentState.quota = true;
      for (const listener of documentState.listeners) listener();
      throw new Error('Map quota reached');
    }
    throw error;
  }
  let overlays = [];
  let disposed = false;
  let viewTimer = null;
  let fittedJourney = '';
  let manualUntil = 0, cameraTimer = null, pendingBounds = null, pendingCenter = null, visuals = null;
  let gpuReady = false, drivingSafe = false;
  let visualGeneration = 0, visualAttempted = false, firstIdle = false, selectedQuality = quality, activity = 'idle';
  let lease = 0, attached = true, lastStatus = 'initializing', lastRendering;
  let latestUpdate = null, replay = () => {};
  let viewListener, capabilityListener, renderingListener;
  function visualStatus(status) {
    lastStatus = status;
    if (status.startsWith('quality:')) { onVisualStatus(status); return; }
    gpuReady = status === 'ready';
    for (const overlay of overlays) if (overlay.cinematicNode) overlay.element.style.opacity = gpuReady ? '.15' : '1';
    onVisualStatus(status);
  }
  function dropVisuals() {
    const layer = visuals; visuals = null;
    try { layer?.destroy(); }
    catch (error) { console.warn('[Frost] Navigator visual layer cleanup failed.', error?.message || String(error), error?.stack); }
  }
  function visualCall(method, ...args) {
    try { return visuals?.[method]?.(...args); }
    catch (error) {
      console.warn('[Frost] Navigator visual layer unavailable.', error?.message || String(error), error?.stack);
      dropVisuals(); visualStatus('unavailable');
    }
  }
  const manual = (event = {}) => {
    if (event.type === 'pointermove' && !event.buttons) return;
    manualUntil = performance.now() + 6000;
    clearTimeout(cameraTimer); cameraTimer = null;
    visualCall('interaction');
    if (pendingBounds || pendingCenter) cameraTimer = setTimeout(fit, 6100);
  };
  for (const name of ['pointerdown', 'pointermove', 'wheel', 'keydown']) {
    host.addEventListener(name, manual, { passive: true });
  }
  function fit() {
    clearTimeout(cameraTimer); cameraTimer = null;
    if (disposed || !map || (!pendingBounds && !pendingCenter) || drivingSafe) return;
    if (performance.now() < manualUntil) { cameraTimer = setTimeout(fit, manualUntil - performance.now() + 100); return; }
    if (pendingBounds) map.fitBounds(pendingBounds, 36);
    else { map.setCenter(pendingCenter); map.setZoom(13); }
    pendingBounds = null; pendingCenter = null;
  }
  function clear() {
    for (const overlay of overlays) overlay.remove();
    overlays = [];
  }
  function retainLine(line) {
    overlays.push({ remove() { maps.event.clearInstanceListeners(line); line.setMap(null); } });
  }
  function addMarker(position, title, select, cinematicNode) {
    const element = host.ownerDocument.createElement('span');
    Object.assign(element.style, {
      display: 'block', width: '16px', height: '16px', boxSizing: 'border-box', borderRadius: '50%',
      border: '2px solid #50d8ff', background: 'rgba(16, 24, 33, .8)', opacity: gpuReady && cinematicNode ? '.15' : '1',
    });
    let remove;
    if (availableMarkers) {
      const marker = new AdvancedMarkerElement({ map, position, title, anchorTop: '-50%', gmpClickable: true });
      marker.append(element);
      marker.addEventListener('gmp-click', select);
      remove = () => { marker.removeEventListener('gmp-click', select); marker.map = null; };
    } else {
      const button = host.ownerDocument.createElement('button');
      button.type = 'button'; button.title = title; button.setAttribute('aria-label', title);
      Object.assign(button.style, { position: 'absolute', transform: 'translate(-50%, -50%)',
        padding: '0', border: '0', background: 'none', cursor: 'pointer' });
      button.append(element);
      button.addEventListener('click', select);
      const marker = new maps.OverlayView();
      const coordinates = new maps.LatLng(position);
      marker.onAdd = () => marker.getPanes().overlayMouseTarget.append(button);
      marker.draw = () => {
        const point = marker.getProjection().fromLatLngToDivPixel(coordinates);
        button.hidden = !point;
        if (point) { button.style.left = `${point.x}px`; button.style.top = `${point.y}px`; }
      };
      marker.onRemove = () => button.remove();
      maps.OverlayView.preventMapHitsAndGesturesFrom(button);
      marker.setMap(map);
      remove = () => { button.removeEventListener('click', select); marker.setMap(null); };
    }
    overlays.push({ remove, cinematicNode, element });
  }
  const canUseAdvancedMarkers = () => !!map && !!AdvancedMarkerElement && map.getMapCapabilities()?.isAdvancedMarkersAvailable === true;
  const canUseVisuals = () => !!map && map.getRenderingType() === RenderingType.VECTOR
    && map.getMapCapabilities()?.isWebGLOverlayViewAvailable === true;
  let availableMarkers = canUseAdvancedMarkers();
  async function initializeVisuals() {
    if (disposed || documentState.quota || !attached || !firstIdle || visualAttempted || !canUseVisuals()) return;
    const version = ++visualGeneration;
    visualAttempted = true;
    visualStatus('initializing');
    try {
      const created = await createNavigatorVisuals(map, maps, { document: host.ownerDocument,
        quality: drivingSafe ? 0 : selectedQuality,
        shouldMount: () => attached && !disposed && !documentState.quota && version === visualGeneration && canUseVisuals(),
        onStatus: status => {
          if (!disposed && version === visualGeneration && canUseVisuals()) visualStatus(status);
        } });
      if (!created) { if (version === visualGeneration) visualAttempted = false; return; }
      if (disposed || version !== visualGeneration || !canUseVisuals()) {
        created.destroy(); return;
      }
      visuals = created;
      visuals.visible?.(attached);
      visuals.quality(drivingSafe ? 0 : selectedQuality);
      visuals.activity(activity);
      replay();
    } catch (error) {
      if (disposed || version !== visualGeneration) return;
      console.warn('[Frost] Navigator vector-map layer could not initialize.', error?.message || String(error), error?.stack);
      dropVisuals();
      visualStatus('unavailable');
    }
  }
  function renderingChanged() {
    if (disposed) return;
    const rendering = map.getRenderingType();
    if (rendering && rendering !== lastRendering) {
      lastRendering = rendering;
      console.log(`[Frost] map ${mapName} ${rendering}`);
    }
    if (documentState.quota) { visualStatus('quota'); return; }
    if (canUseVisuals()) { void initializeVisuals(); return; }
    firstIdle = false; visualGeneration++;
    dropVisuals();
    visualStatus(rendering === RenderingType.RASTER ? 'raster'
      : rendering === RenderingType.VECTOR ? 'unavailable' : 'initializing');
  }
  function quotaReached() {
    visualGeneration++;
    clearTimeout(viewTimer); clearTimeout(cameraTimer);
    dropVisuals();
    pendingBounds = null;
    visualStatus('quota');
  }
  documentState.listeners.add(quotaReached);
  host.ownerDocument.defaultView.addEventListener('pagehide', event => {
    if (event.persisted) return;
    disposed = true; visualGeneration++; lifetime.abort();
    clearTimeout(viewTimer); clearTimeout(cameraTimer);
    dropVisuals(); clear();
    maps.event.clearInstanceListeners(map); map.unbindAll();
    documentState.listeners.delete(quotaReached);
    for (const name of ['pointerdown', 'pointermove', 'wheel', 'keydown']) host.removeEventListener(name, manual);
  });
  function listen() {
    const current = map;
    viewListener = map.addListener('idle', () => {
      if (disposed || documentState.quota || current !== map) return;
      firstIdle = map.getRenderingType() === RenderingType.VECTOR;
      if (vectorRequested) void initializeVisuals();
      clearTimeout(viewTimer);
      viewTimer = setTimeout(() => {
        if (disposed || current !== map) return;
        const bounds = map.getBounds();
        onView?.({ zoom: map.getZoom(), mapBounds: bounds?.toJSON() || null });
      }, 250);
    });
    capabilityListener = configuration.vectorMapId ? map.addListener('mapcapabilities_changed', () => {
      if (disposed || current !== map) return;
      const next = canUseAdvancedMarkers();
      if (next !== availableMarkers) { availableMarkers = next; replay(); }
      if (vectorRequested) renderingChanged();
    }) : null;
    renderingListener = map.addListener('renderingtype_changed', () => {
      if (current === map) renderingChanged();
    });
  }
  const api = {
    update(journey, places = [], { dayPath = [], selectedDayEventId = null, weather, history = [], center = initialCenter } = {}) {
      if (disposed || documentState.quota) return;
      const centerPosition = mapPosition(center);
      if (!Array.isArray(history) || history.length > 300 || history.some(point =>
        !Number.isFinite(point.latitude) || Math.abs(point.latitude) > 90
        || !Number.isFinite(point.longitude) || Math.abs(point.longitude) > 180)) throw new Error('Invalid vehicle location history.');
      latestUpdate = [journey, places, { dayPath, selectedDayEventId, weather, history, center }];
      if (!map) return;
      clear();
      const bounds = new maps.LatLngBounds();
      if (history.length > 1) {
        const path = history.map(point => ({ lat: point.latitude, lng: point.longitude }));
        const line = new maps.Polyline({ map, path, strokeColor: '#50d8ff', strokeWeight: 3, strokeOpacity: .7 });
        retainLine(line);
      }
      const selectedDay = dayPath.find(row => row.id === selectedDayEventId);
      const dayColors = { impossible: '#ff8b89', tight: '#ffd27d', feasible: '#50d8ff' };
      const displayed = [
        ...dayPath.filter(row => row.route).map(row => ({ route: row.route, event: row })),
        ...(!selectedDay ? journey?.routeOptions || [] : []).map(route => ({ route })),
      ];
      for (const { route, event } of displayed) {
        if (!Array.isArray(route.geometry) || route.geometry.length > 1500) throw new Error('Invalid route display geometry.');
        const path = route.geometry.map(point => ({ lat: point.latitude, lng: point.longitude }));
        const selected = event ? event.id === selectedDayEventId : route.id === journey?.selectedRouteId;
        const fresh = Date.parse(route.dataFreshness?.checkedAt) <= Date.now() + 60000
          && Date.now() < Math.min(Date.parse(route.dataFreshness?.validUntil), Date.parse(route.dataFreshness?.checkedAt) + 300000);
        const line = new maps.Polyline({ map, path,
          strokeColor: !fresh ? '#8396a5' : event ? dayColors[event.status] || '#ad8dff' : selected ? '#50d8ff' : '#ad8dff',
          strokeWeight: selected ? 5 : 3, strokeOpacity: !fresh ? .3 : selected ? 1 : .5, zIndex: selected ? 2 : 1 });
        const target = event ? { kind: 'day-event', id: event.id } : { kind: 'route', id: route.id };
        line.addListener('click', () => onSelect?.(target));
        line.addListener('mouseover', () => onSelect?.({ ...target, hover: true }));
        retainLine(line);
        if (!selectedDay || event?.id === selectedDayEventId) for (const point of path) bounds.extend(point);
      }
      const markers = [...dayPath.filter(row => row.place).map(row => ({
        place: row.place, target: { kind: 'day-event', id: row.id }, title: `${row.place.name}: ${row.status}` })),
      ...(!selectedDay && journey ? [journey.origin, ...journey.waypoints, journey.destination] : []),
      ...places].slice(0, 40);
      const markerPoints = [];
      for (const entry of markers) {
        const place = entry.place || entry;
        if (!place.coordinates) continue;
        const position = { lat: place.coordinates.latitude, lng: place.coordinates.longitude };
        let title = entry.title || place.name;
        if (!selectedDay && place === journey?.destination && weather?.status === 'available'
            && Date.parse(weather.dataFreshness?.checkedAt) <= Date.now() + 60000
            && Date.now() < Date.parse(weather.dataFreshness.validUntil)) {
          title += ` - Arrival forecast: ${weather.condition}, ${weather.temperatureC} C, ${weather.precipitationProbability}% rain probability`
            + ` (${weather.sourceRef}; checked ${weather.dataFreshness.checkedAt})`;
        }
        addMarker(position, title, () => onSelect?.(entry.target || { kind: 'place', id: place.id }), markerPoints.length < 20);
        if (!selectedDay || entry.target?.id === selectedDayEventId) bounds.extend(position);
        markerPoints.push(place.coordinates);
      }
      const selected = selectedDay ? selectedDay.route : journey?.routeOptions.find(route => route.id === journey.selectedRouteId);
      visualCall('update', selected, markerPoints);
      const defaultCenter = bounds.isEmpty() || !journey && !dayPath.length && places.length <= 1 ? centerPosition : null;
      const signature = JSON.stringify([journey?.id, selected?.id, selectedDayEventId,
        places.map(place => [place.id, place.coordinates]), dayPath.map(row => [row.id, row.route?.id, row.place?.coordinates]),
        defaultCenter]);
      if (defaultCenter && signature !== fittedJourney) {
        pendingBounds = null; pendingCenter = defaultCenter; fittedJourney = signature; fit();
      } else if (!bounds.isEmpty() && signature !== fittedJourney) {
        pendingBounds = bounds; pendingCenter = null; fittedJourney = signature; fit();
      } else if (bounds.isEmpty()) {
        if (!defaultCenter) {
          pendingBounds = pendingCenter = null; fittedJourney = ''; clearTimeout(cameraTimer); cameraTimer = null;
        }
      }
    },
    zoom(delta) { if (!disposed && map) map.setZoom(Math.max(2, Math.min(20, map.getZoom() + delta))); },
    recenter() { fittedJourney = ''; replay(); },
    quality(value) { selectedQuality = value; visualCall('quality', drivingSafe ? 0 : value); },
    drivingSafe(value, quality = 2) {
      selectedQuality = quality;
      if (value === drivingSafe) return;
      drivingSafe = value;
      map?.setOptions({ gestureHandling: value ? 'none' : 'cooperative', keyboardShortcuts: !value,
        draggable: !value, scrollwheel: !value,
        ...(vectorRequested ? { tiltInteractionEnabled: !value, headingInteractionEnabled: !value } : {}) });
      if (value) { clearTimeout(cameraTimer); cameraTimer = null; visualCall('quality', 0); }
      else { visualCall('quality', quality); fit(); }
    },
    activity(value) { activity = value; visualCall('activity', value); },
    screenRoute() { return visualCall('screenRoute') || null; },
    metrics() { return visualCall('metrics') || { ready: false, sharedContext: false }; },
    attach(nextHost, options) {
      const currentLease = ++lease;
      for (const name of ['pointerdown', 'pointermove', 'wheel', 'keydown']) {
        host.removeEventListener(name, manual);
        nextHost.addEventListener(name, manual, { passive: true });
      }
      host = nextHost;
      host.appendChild(viewport);
      onSelect = options.onSelect; onView = options.onView; onVisualStatus = options.onVisualStatus || (() => {});
      attached = true; selectedQuality = options.quality ?? quality;
      visualCall('visible', true);
      visualStatus(lastStatus);
      if (vectorRequested) void initializeVisuals();
      const current = () => currentLease === lease && attached;
      return Object.fromEntries([...Object.entries(api).filter(([name]) => name !== 'attach')
        .map(([name, method]) => [name, (...args) => current() && !documentState.quota ? method(...args) : undefined]),
      ['destroy', () => {
        if (!current()) return;
        attached = false; latestUpdate = null; clear();
        pendingBounds = null; fittedJourney = '';
        clearTimeout(viewTimer); clearTimeout(cameraTimer);
        visualCall('update', null, []);
        visualCall('visible', false);
        onSelect = onView = undefined; onVisualStatus = () => {};
        for (const name of ['pointerdown', 'pointermove', 'wheel', 'keydown']) host.removeEventListener(name, manual);
        viewport.remove();
      }]]);
    },
  };
  replay = () => { if (latestUpdate) api.update(...latestUpdate); };
  listen();
  renderingChanged();
  if (!vectorRequested) visualStatus(enhanced ? 'unconfigured' : 'standard');
  return api;
}
