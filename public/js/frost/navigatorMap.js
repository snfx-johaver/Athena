let loader = null;
let loadedKey = '';
export async function createNavigatorMap(host, configuration, { onSelect, onView } = {}) {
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
  const map = new maps.Map(host, {
    center: { lat: 0, lng: 0 }, zoom: 2, mapTypeControl: false, streetViewControl: false,
    fullscreenControl: false, gestureHandling: 'cooperative', keyboardShortcuts: true,
    styles: [
      { elementType: 'geometry', stylers: [{ color: '#101821' }] },
      { elementType: 'labels.text.fill', stylers: [{ color: '#9eafbd' }] },
      { elementType: 'labels.text.stroke', stylers: [{ color: '#101821' }] },
      { featureType: 'water', stylers: [{ color: '#07111d' }] },
      { featureType: 'road', elementType: 'geometry', stylers: [{ color: '#273846' }] },
      { featureType: 'poi', elementType: 'labels', stylers: [{ visibility: 'off' }] },
    ],
  });
  let overlays = [];
  let disposed = false;
  let viewTimer = null;
  let fittedJourney = '';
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
        const marker = new maps.Marker({ map, position, title: place.name });
        marker.addListener('click', () => onSelect?.({ kind: 'place', id: place.id }));
        overlays.push(marker); bounds.extend(position);
      }
      const signature = journey?.id + ':' + (journey?.routeOptions[0]?.id || places.map(place => place.id).join(','));
      if (!bounds.isEmpty() && signature !== fittedJourney) { map.fitBounds(bounds, 30); fittedJourney = signature; }
    },
    zoom(delta) { if (!disposed) map.setZoom(Math.max(2, Math.min(20, map.getZoom() + delta))); },
    destroy() {
      disposed = true; clearTimeout(viewTimer); clear(); viewListener.remove();
      maps.event.clearInstanceListeners(map); host.replaceChildren();
    },
  };
}
