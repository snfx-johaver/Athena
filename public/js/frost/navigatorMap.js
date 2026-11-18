import { createNavigatorVisuals } from './navigatorVisuals.js?v=2';

let loader = null;
let loadedKey = '';
export async function createNavigatorMap(host, configuration, { onSelect, onView, onVisualStatus = () => {}, quality = 1 } = {}) {
  if (!configuration?.configured || !configuration.browserKey) throw new Error('Restricted browser mapping key is not configured.');
  if (loadedKey && loadedKey !== configuration.browserKey) throw new Error('Mapping configuration changed. Reload Frost.');
  if (!loader) {
    loadedKey = configuration.browserKey;
    loader = new Promise((resolve, reject) => {
      const script = host.ownerDocument.createElement('script');
      const deadline = setTimeout(() => { script.remove(); reject(new Error('Map loading timed out.')); }, 15000);
      script.src = 'https://maps.googleapis.com/maps/api/js?' + new URLSearchParams({
        key: configuration.browserKey, v: 'quarterly', loading: 'async',
      });
      script.referrerPolicy = 'strict-origin-when-cross-origin';
      script.onload = () => { clearTimeout(deadline); resolve(); };
      script.onerror = () => { clearTimeout(deadline); script.remove(); reject(new Error('Map loading failed. Check browser-key restrictions and CSP.')); };
      host.ownerDocument.head.appendChild(script);
    }).catch(error => { loader = null; loadedKey = ''; throw error; });
  }
  await loader;
  const maps = globalThis.google?.maps;
  if (!maps?.importLibrary) throw new Error('Mapping library did not become ready.');
  await maps.importLibrary('maps');
  await maps.importLibrary('marker');
  const viewport = host.ownerDocument.createElement('div');
  viewport.className = 'frost-navigator-map-viewport';
  host.appendChild(viewport);
  const map = new maps.Map(viewport, {
    center: { lat: 0, lng: 0 }, zoom: 2, mapTypeControl: false, streetViewControl: false,
    fullscreenControl: false, gestureHandling: 'cooperative', keyboardShortcuts: true,
    ...(configuration.vectorMapId ? { mapId: configuration.vectorMapId } : { styles: [
      { elementType: 'geometry', stylers: [{ color: '#101821' }] },
      { elementType: 'labels.text.fill', stylers: [{ color: '#9eafbd' }] },
      { elementType: 'labels.text.stroke', stylers: [{ color: '#101821' }] },
      { featureType: 'water', stylers: [{ color: '#07111d' }] },
      { featureType: 'road', elementType: 'geometry', stylers: [{ color: '#273846' }] },
      { featureType: 'poi', elementType: 'labels', stylers: [{ visibility: 'off' }] },
    ] }),
  });
  let overlays = [];
  let disposed = false;
  let viewTimer = null;
  let fittedJourney = '';
  let manualUntil = 0, cameraTimer = null, pendingBounds = null, visuals = null, visualDeadline = null;
  let gpuReady = false, drivingSafe = false;
  function visualStatus(status) {
    if (status.startsWith('quality:')) { onVisualStatus(status); return; }
    clearTimeout(visualDeadline); visualDeadline = null;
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
  if (configuration.vectorMapId) {
    try {
      visuals = await createNavigatorVisuals(map, maps, { document: host.ownerDocument, quality, onStatus: visualStatus });
      if (!gpuReady) visualDeadline = setTimeout(() => {
        if (!disposed && !gpuReady) { visuals?.destroy(); visuals = null; visualStatus('unavailable'); }
      }, 12000);
    } catch (error) {
      console.warn('[Frost] Navigator vector-map layer could not initialize.', error.name);
      visualStatus('unavailable');
    }
  } else visualStatus('unconfigured');
  return {
    update(journey, places = []) {
      if (disposed) return;
      clear();
      const bounds = new maps.LatLngBounds();
      for (const route of journey?.routeOptions || []) {
        if (!Array.isArray(route.geometry) || route.geometry.length > 1500) throw new Error('Invalid route display geometry.');
        const path = route.geometry.map(point => ({ lat: point.latitude, lng: point.longitude }));
        const selected = route.id === journey.selectedRouteId;
        const line = new maps.Polyline({ map, path, strokeColor: selected ? '#50d8ff' : '#ad8dff',
          strokeWeight: selected ? 5 : 3, strokeOpacity: selected ? 1 : .65, zIndex: selected ? 2 : 1 });
        line.addListener('click', () => onSelect?.({ kind: 'route', id: route.id }));
        line.addListener('mouseover', () => onSelect?.({ kind: 'route', id: route.id, hover: true }));
        overlays.push(line);
        for (const point of path) bounds.extend(point);
      }
      const markers = [...(journey ? [journey.origin, ...journey.waypoints, journey.destination] : []), ...places].slice(0, 20);
      for (const place of markers) {
        if (!place.coordinates) continue;
        const position = { lat: place.coordinates.latitude, lng: place.coordinates.longitude };
        const marker = new maps.Marker({ map, position, title: place.name, opacity: gpuReady ? .15 : 1,
          icon: { path: maps.SymbolPath.CIRCLE, scale: 8, strokeColor: '#50d8ff', strokeWeight: 2,
            fillColor: '#101821', fillOpacity: .8 } });
        marker.__navigatorNode = true;
        marker.addListener('click', () => onSelect?.({ kind: 'place', id: place.id }));
        overlays.push(marker); bounds.extend(position);
      }
      const selected = journey?.routeOptions.find(route => route.id === journey.selectedRouteId);
      visuals?.update(selected, markers.filter(place => place.coordinates).map(place => place.coordinates));
      const signature = journey?.id + ':' + (selected?.id || places.map(place => place.id).join(','));
      if (!bounds.isEmpty() && signature !== fittedJourney) {
        pendingBounds = bounds; fittedJourney = signature; fit();
      } else if (bounds.isEmpty()) {
        pendingBounds = null; fittedJourney = ''; clearTimeout(cameraTimer); cameraTimer = null;
      }
    },
    zoom(delta) { if (!disposed) map.setZoom(Math.max(2, Math.min(20, map.getZoom() + delta))); },
    quality(value) { visuals?.quality(value); },
    drivingSafe(value, quality = 1) {
      if (value === drivingSafe) return;
      drivingSafe = value;
      map.setOptions({ gestureHandling: value ? 'none' : 'cooperative', keyboardShortcuts: !value,
        draggable: !value, scrollwheel: !value });
      if (value) { clearTimeout(cameraTimer); cameraTimer = null; visuals?.quality(0); }
      else { visuals?.quality(quality); fit(); }
    },
    activity(value) { visuals?.activity(value); },
    metrics() { return visuals?.metrics() || { ready: false, sharedContext: false }; },
    destroy() {
      disposed = true; clearTimeout(viewTimer); clearTimeout(cameraTimer); clearTimeout(visualDeadline); visuals?.destroy(); visuals = null;
      for (const name of ['pointerdown', 'pointermove', 'wheel', 'keydown']) host.removeEventListener(name, manual);
      clear(); viewListener.remove();
      maps.event.clearInstanceListeners(map); viewport.remove();
    },
  };
}
