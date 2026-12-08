import { assistantText } from './identity.js?v=4';
import { createNavigatorVisuals } from './navigatorVisuals.js?v=6';

let loader = null;
let loadedKey = '';
export async function createNavigatorMap(host, configuration, { onSelect, onView, onVisualStatus = () => {}, quality = 2 } = {}) {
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
  await maps.importLibrary('marker');
  const viewport = host.ownerDocument.createElement('div');
  viewport.className = 'frost-navigator-map-viewport';
  host.appendChild(viewport);
  const map = new maps.Map(viewport, {
    center: { lat: 0, lng: 0 }, zoom: 2, mapTypeControl: false, streetViewControl: false,
    fullscreenControl: false, gestureHandling: 'cooperative', keyboardShortcuts: true,
    colorScheme: ColorScheme.DARK,
    ...(configuration.vectorMapId ? { mapId: configuration.vectorMapId, renderingType: RenderingType.VECTOR } : {}),
  });
  let overlays = [];
  let disposed = false;
  let viewTimer = null;
  let fittedJourney = '';
  let manualUntil = 0, cameraTimer = null, pendingBounds = null, visuals = null;
  let gpuReady = false, drivingSafe = false;
  let visualGeneration = 0, visualLoading = false, selectedQuality = quality, activity = 'idle';
  let latestUpdate = null, replay = () => {};
  function visualStatus(status) {
    if (status.startsWith('quality:')) { onVisualStatus(status); return; }
    gpuReady = status === 'ready';
    for (const overlay of overlays) if (overlay.__navigatorNode) overlay.setOpacity(gpuReady ? .15 : 1);
    onVisualStatus(status);
  }
  const manual = (event = {}) => {
    if (event.type === 'pointermove' && !event.buttons) return;
    manualUntil = performance.now() + 6000;
    clearTimeout(cameraTimer); cameraTimer = null;
    visuals?.interaction();
    if (pendingBounds) cameraTimer = setTimeout(fit, 6100);
  };
  for (const name of ['pointerdown', 'pointermove', 'wheel', 'keydown']) {
    host.addEventListener(name, manual, { passive: true });
  }
  function fit() {
    clearTimeout(cameraTimer); cameraTimer = null;
    if (disposed || !pendingBounds || drivingSafe) return;
    if (performance.now() < manualUntil) { cameraTimer = setTimeout(fit, manualUntil - performance.now() + 100); return; }
    map.fitBounds(pendingBounds, 36); pendingBounds = null;
  }
  const viewListener = map.addListener('idle', () => {
    clearTimeout(viewTimer);
    viewTimer = setTimeout(() => {
      if (disposed) return;
      const bounds = map.getBounds();
      onView?.({ zoom: map.getZoom(), mapBounds: bounds?.toJSON() || null });
    }, 250);
  });
  function clear() {
    for (const overlay of overlays) { maps.event.clearInstanceListeners(overlay); overlay.setMap(null); }
    overlays = [];
  }
  async function initializeVisuals() {
    if (disposed || visuals || visualLoading || !configuration.vectorMapId) return;
    if (map.getRenderingType() === RenderingType.RASTER) { visualStatus('raster'); return; }
    const version = ++visualGeneration;
    visualLoading = true;
    visualStatus('initializing');
    try {
      const created = await createNavigatorVisuals(map, maps, { document: host.ownerDocument,
        quality: drivingSafe ? 0 : selectedQuality,
        onStatus: status => {
          if (!disposed && version === visualGeneration && map.getRenderingType() !== RenderingType.RASTER) visualStatus(status);
        } });
      if (disposed || version !== visualGeneration || map.getRenderingType() === RenderingType.RASTER) {
        created.destroy(); return;
      }
      visuals = created;
      visuals.quality(drivingSafe ? 0 : selectedQuality);
      visuals.activity(activity);
      replay();
    } catch (error) {
      if (disposed || version !== visualGeneration) return;
      console.warn('[Frost] Navigator vector-map layer could not initialize.', error.name);
      if (map.getRenderingType() === RenderingType.RASTER) visualStatus('raster');
      else visualStatus('unavailable');
    } finally {
      if (version === visualGeneration) visualLoading = false;
    }
  }
  function renderingChanged() {
    if (disposed) return;
    if (map.getRenderingType() === RenderingType.RASTER) {
      visualGeneration++; visualLoading = false;
      visuals?.destroy(); visuals = null;
      visualStatus('raster');
    } else void initializeVisuals();
  }
  const renderingListener = configuration.vectorMapId
    ? map.addListener('renderingtype_changed', renderingChanged) : null;
  if (configuration.vectorMapId) await initializeVisuals();
  else visualStatus('unconfigured');
  const api = {
    update(journey, places = [], { dayPath = [], selectedDayEventId = null, weather, history = [] } = {}) {
      if (disposed) return;
      if (!Array.isArray(history) || history.length > 300 || history.some(point =>
        !Number.isFinite(point.latitude) || Math.abs(point.latitude) > 90
        || !Number.isFinite(point.longitude) || Math.abs(point.longitude) > 180)) throw new Error('Invalid vehicle location history.');
      latestUpdate = [journey, places, { dayPath, selectedDayEventId, weather, history }];
      clear();
      const bounds = new maps.LatLngBounds();
      if (history.length > 1) {
        const path = history.map(point => ({ lat: point.latitude, lng: point.longitude }));
        const line = new maps.Polyline({ map, path, strokeColor: '#50d8ff', strokeWeight: 3, strokeOpacity: .7 });
        overlays.push(line);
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
        overlays.push(line);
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
        const cinematicNode = markerPoints.length < 20;
        const marker = new maps.Marker({ map, position, title, opacity: gpuReady && cinematicNode ? .15 : 1,
          icon: { path: maps.SymbolPath.CIRCLE, scale: 8, strokeColor: '#50d8ff', strokeWeight: 2,
            fillColor: '#101821', fillOpacity: .8 } });
        marker.__navigatorNode = cinematicNode;
        marker.addListener('click', () => onSelect?.(entry.target || { kind: 'place', id: place.id }));
        overlays.push(marker);
        if (!selectedDay || entry.target?.id === selectedDayEventId) bounds.extend(position);
        markerPoints.push(place.coordinates);
      }
      const selected = selectedDay ? selectedDay.route : journey?.routeOptions.find(route => route.id === journey.selectedRouteId);
      visuals?.update(selected, markerPoints);
      const signature = JSON.stringify([journey?.id, selected?.id, selectedDayEventId,
        places.map(place => [place.id, place.coordinates]), dayPath.map(row => [row.id, row.route?.id, row.place?.coordinates])]);
      if (!bounds.isEmpty() && signature !== fittedJourney) {
        pendingBounds = bounds; fittedJourney = signature; fit();
      } else if (bounds.isEmpty()) {
        pendingBounds = null; fittedJourney = ''; clearTimeout(cameraTimer); cameraTimer = null;
      }
    },
    zoom(delta) { if (!disposed) map.setZoom(Math.max(2, Math.min(20, map.getZoom() + delta))); },
    quality(value) { selectedQuality = value; visuals?.quality(drivingSafe ? 0 : value); },
    drivingSafe(value, quality = 2) {
      selectedQuality = quality;
      if (value === drivingSafe) return;
      drivingSafe = value;
      map.setOptions({ gestureHandling: value ? 'none' : 'cooperative', keyboardShortcuts: !value,
        draggable: !value, scrollwheel: !value });
      if (value) { clearTimeout(cameraTimer); cameraTimer = null; visuals?.quality(0); }
      else { visuals?.quality(quality); fit(); }
    },
    activity(value) { activity = value; visuals?.activity(value); },
    screenRoute() { return visuals?.screenRoute() || null; },
    metrics() { return visuals?.metrics() || { ready: false, sharedContext: false }; },
    destroy() {
      disposed = true; visualGeneration++; latestUpdate = null;
      clearTimeout(viewTimer); clearTimeout(cameraTimer); visuals?.destroy(); visuals = null;
      for (const name of ['pointerdown', 'pointermove', 'wheel', 'keydown']) host.removeEventListener(name, manual);
      clear(); viewListener.remove(); renderingListener?.remove();
      maps.event.clearInstanceListeners(map); viewport.remove();
    },
  };
  replay = () => { if (latestUpdate) api.update(...latestUpdate); };
  return api;
}
