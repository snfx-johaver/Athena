import { widgetIcon, widgetIconButton } from './widgetIcons.js?v=2';

export function navigatorPresentationIntent(text) {
  if (typeof text !== 'string') return false;
  const value = text.replace(/"[^"]*"|`[^`]*`/g, ' ').slice(0, 10000);
  if (/\b(?:do not|don't|never)\s+(?:open|show)\b/i.test(value)) return false;
  return /\b(?:open navigator|show (?:me )?(?:the |this )?(?:route|map)|when should I leave|how do I get there|compare (?:driving|travel modes)|take me home|prepare my route|watch traffic|can I make both meetings)\b/i.test(value);
}
export function spatialReference(state, pointerTarget, view, dayPreview = null) {
  const journey = state?.journey;
  return { sessionId: state?.sessionId || null, widgetInstanceId: state?.widgetInstanceId || null,
    displayState: state?.displayState || 'collapsed', activeJourneyId: journey?.id || null,
    drivingSafe: state?.drivingSafe === true,
    origin: journey?.origin?.symbolicName || journey?.origin?.name || null,
    destination: journey?.destination?.symbolicName || journey?.destination?.name || null,
    waypoints: journey?.waypoints?.map(place => ({ id: place.id, name: place.symbolicName || place.name })) || [],
    selectedRouteId: journey?.selectedRouteId || null,
    visibleRouteIds: journey?.routeOptions?.map(route => route.id) || [],
    selectedPlaceId: state?.selectedPlaceId || null,
    visiblePlaceIds: state?.places?.map(place => place.id) || [],
    highlightedEntityId: pointerTarget?.id || null, travelMode: journey?.mode || null,
    departureTime: journey?.leaveBy?.recommendedDeparture || null,
    arrivalTime: journey?.leaveBy?.expectedArrival || null,
    mapBounds: view?.mapBounds || null, zoom: view?.zoom || null,
    pointerTarget: pointerTarget || null,
    selectedDayEventId: dayPreview?.eventId || null,
    previewTime: dayPreview?.time || null,
    visibleDayEventIds: (state?.dayPath || []).filter(row => row.place).map(row => row.id),
    voiceReferenceCandidates: state?.pendingReference?.candidates || [],
    activeWatcherIds: journey?.watchers?.map(watcher => watcher.id) || [],
    lastUpdated: state?.lastUpdated || null };
}
export function createNavigatorWidget(options = {}) {
  const doc = options.document || document;
  const win = doc.defaultView || window;
  const fetcher = options.fetch || ((url, init) => win.snfxCsrfFetch(url, init));
  const node = (tag, className = '', text = '') => {
    const element = doc.createElement(tag); element.className = className; element.textContent = text; return element;
  };
  const panel = node('section', 'frost-cc-panel frost-native-widget frost-navigator-widget');
  panel.setAttribute('aria-label', 'Navigator journey');
  const title = node('h2', 'frost-cc-title', 'Navigator');
  const orb = widgetIconButton('Expand Navigator journey orb', 'navigation', () => {
    setDisplay('expanded'); void mutate({ operation: 'update-journey', displayState: 'expanded' });
  }, doc);
  orb.classList.add('frost-navigator-orb');
  const heading = node('div', 'frost-navigator-heading');
  heading.append(orb, title);
  const summary = node('div', 'frost-navigator-summary', 'No active journey');
  const progress = node('p', 'frost-native-message', 'Ask Frost where you want to go.');
  progress.setAttribute('role', 'status'); progress.setAttribute('aria-live', 'polite');
  const toolbar = node('div', 'frost-native-toolbar');
  const body = node('div', 'frost-navigator-content');
  const controls = node('div', 'frost-native-toolbar');
  const mapStatus = node('p', 'frost-native-message', 'Map loads only when requested.');
  const mapHost = node('div', 'frost-navigator-map');
  mapHost.setAttribute('aria-label', 'Journey map');
  const qualityControls = node('div', 'frost-navigator-quality');
  qualityControls.setAttribute('role', 'group'); qualityControls.setAttribute('aria-label', 'Map visual quality');
  let visualQuality = win.matchMedia?.('(max-width: 700px)').matches ? 0 : 1;
  const qualityButtons = [];
  for (const [index, [label, icon]] of [['Eco', 'leaf'], ['Balanced', 'map'], ['Cinematic', 'sparkles']].entries()) {
    const control = widgetIconButton(`${label} map visuals`, icon, () => {
      visualQuality = index; updateQuality(); map?.quality(index);
    }, doc);
    qualityButtons.push(control); qualityControls.append(control);
  }
  function updateQuality() {
    for (const [index, control] of qualityButtons.entries()) control.setAttribute('aria-pressed', String(index === visualQuality));
  }
  updateQuality();
  const routeList = node('div', 'frost-navigator-routes');
  routeList.setAttribute('role', 'group'); routeList.setAttribute('aria-label', 'Visible route alternatives');
  const places = node('div', 'frost-navigator-places');
  const path = node('ol', 'frost-navigator-path');
  path.setAttribute('aria-label', 'Journey stages');
  const calculation = node('details', 'frost-navigator-calculation');
  const calculationTitle = node('summary', '', 'Departure calculation');
  const components = node('dl');
  const bufferNote = node('small');
  calculation.append(calculationTitle, components, bufferNote);
  const contexts = node('div', 'frost-navigator-contexts');
  const vehicleContext = node('p', 'frost-native-message');
  const weatherContext = node('p', 'frost-native-message');
  contexts.append(vehicleContext, weatherContext);
  const day = node('ol', 'frost-navigator-day');
  day.setAttribute('aria-label', 'Day path');
  const timeline = node('div', 'frost-navigator-timeline');
  const scrubber = node('input');
  scrubber.type = 'range'; scrubber.step = '60';
  scrubber.setAttribute('aria-label', 'Preview day plan time');
  const previewLabel = node('output');
  previewLabel.setAttribute('aria-live', 'polite');
  const returnToJourney = widgetIconButton('Return to journey', 'route', () => {
    scrubAt = null;
    if (pointerTarget?.kind === 'day-event') pointerTarget = null;
    updateDaySelection(); updateMap();
  }, doc);
  timeline.append(scrubber, previewLabel, returnToJourney);
  const form = node('form', 'frost-navigator-plan');
  const origin = node('input'); origin.placeholder = 'Origin or HOME'; origin.maxLength = 250; origin.setAttribute('aria-label', 'Journey origin');
  const destination = node('input'); destination.placeholder = 'Destination'; destination.maxLength = 250; destination.setAttribute('aria-label', 'Journey destination');
  const mode = node('div', 'frost-navigator-mode-icons');
  mode.setAttribute('role', 'group'); mode.setAttribute('aria-label', 'Travel mode');
  const modeButtons = new Map();
  let selectedMode = 'driving';
  function selectMode(value) {
    selectedMode = value;
    for (const [name, button] of modeButtons) button.setAttribute('aria-pressed', String(name === value));
  }
  for (const value of ['driving', 'transit', 'walking', 'cycling']) {
    const button = widgetIconButton(`Travel mode: ${value}`, value, () => selectMode(value), doc);
    modeButtons.set(value, button); mode.append(button);
  }
  selectMode('driving');
  const routeButton = widgetIconButton('Check route', 'route', () => {}, doc); routeButton.type = 'submit';
  form.append(origin, destination, mode, routeButton);
  const searchForm = node('form', 'frost-navigator-plan');
  const search = node('input'); search.placeholder = 'Search places'; search.maxLength = 250; search.setAttribute('aria-label', 'Search places');
  const searchButton = widgetIconButton('Search places', 'search', () => {}, doc); searchButton.type = 'submit';
  searchForm.append(search, searchButton);
  const locationButton = widgetIconButton('Use my location', 'location', () => {
    if (!win.navigator.geolocation) { notice('Location is unavailable. Enter an origin manually.', true); return; }
    notice('Waiting for your explicit location permission...');
    const id = conversation().id;
    win.navigator.geolocation.getCurrentPosition(position => {
      if (id !== conversation().id) return;
      explicitOrigin = { name: 'Current location', coordinates: { latitude: position.coords.latitude, longitude: position.coords.longitude } };
      origin.value = 'Current location'; notice('Location selected for this journey only.');
    }, error => notice(error.code === 1 ? 'Location permission denied. Enter an origin manually.' : 'Location could not be determined.', true),
    { enableHighAccuracy: false, timeout: 10000, maximumAge: 0 });
  }, doc);
  controls.append(locationButton);
  body.append(form, searchForm, controls, qualityControls, mapStatus, mapHost, routeList, places, path, calculation, contexts, timeline, day);
  panel.append(heading, summary, toolbar, progress, body);
  let active = false, busy = false, generation = 0, timer = null;
  let state = null, receipt = null, conversationId = '', pointerTarget = null, mapView = null, explicitOrigin = null;
  let displayState = 'collapsed', map = null, mapLoading = false, mapGeneration = 0;
  let mapRequested = false, localDisplayRequested = false;
  let scrubAt = null;
  const controllers = new Set();
  function conversation() { return options.conversation?.() || win._frostNavigatorConversation?.() || { id: '' }; }
  function notice(text, error = false) { progress.textContent = text; progress.dataset.state = error ? 'error' : 'ready'; }
  function clock(value) {
    if (!value || !Number.isFinite(Date.parse(value))) return 'Unavailable';
    return new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit', timeZoneName: 'short' }).format(new Date(value));
  }
  function destroyMap() { mapGeneration++; map?.destroy(); map = null; mapLoading = false; }
  function setDisplay(value, fromReceipt = false) {
    const wasFocused = displayState === 'focused';
    localDisplayRequested = !fromReceipt;
    displayState = value;
    if (state) state.displayState = value;
    panel.dataset.navigatorDisplay = value;
    body.hidden = ['collapsed', 'minimized', 'closed'].includes(value);
    toolbar.hidden = value === 'closed';
    panel.classList.toggle('frost-navigator-focused', value === 'focused');
    if (body.hidden) destroyMap(); else if (mapRequested) void loadMap();
    if (wasFocused && value !== 'focused' && doc.activeElement && panel.contains(doc.activeElement)) options.onFocusExit?.();
  }
  function button(label, handler) {
    const value = node('button', '', label); value.type = 'button'; value.addEventListener('click', handler); return value;
  }
  for (const [label, icon, value] of [['Expand Navigator', 'expand', 'expanded'], ['Focus Navigator', 'eye', 'focused'],
    ['Collapse Navigator', 'down', 'collapsed'], ['Minimize Navigator', 'hidden', 'minimized']]) {
    toolbar.append(widgetIconButton(label, icon, () => { setDisplay(value); void mutate({ operation: 'update-journey', displayState: value }); }, doc));
  }
  toolbar.append(widgetIconButton('Refresh journey', 'refresh', () => void refresh(), doc));
  controls.append(widgetIconButton('Load map', 'map', () => { mapRequested = true; void loadMap(); }, doc),
    widgetIconButton('Compare modes', 'compare', () => void mutate({ operation: 'compare-travel-modes' }), doc),
    widgetIconButton('Avoid tolls', 'toll', () => void mutate({ operation: 'calculate-route', avoidTolls: true }), doc),
    widgetIconButton('Save journey for 24 hours', 'save', () => void mutate({ operation: 'create-journey', persistent: true }), doc),
    widgetIconButton('Clear journey', 'trash', () => { destroyMap(); void mutate({ operation: 'clear' }); }, doc));
  contexts.append(widgetIconButton('Open Weather widget', 'weather', () => options.openWidget?.('weather'), doc),
    widgetIconButton('Open Home Assistant widget', 'home', () => options.openWidget?.('home-assistant'), doc),
    widgetIconButton('Open Audi widget', 'driving', () => options.openWidget?.('audi'), doc),
    widgetIconButton('Prepare Audi through Frost', 'prepare', () => options.propose?.('Prepare the Audi for this journey through the existing Home Assistant integration. Resolve its current device, entities and supported preparation capabilities; do not invent entity IDs. Preserve native approval policy and verify the requested effect with fresh Home Assistant readings.'), doc),
    widgetIconButton('Ask Frost to monitor', 'monitor', () => options.propose?.('Monitor this journey through the authorized native travel capability. If no governed watcher is available, say so; do not claim monitoring has started.'), doc));
  const handoff = widgetIconButton('Review navigation handoff', 'navigation', () => void reviewHandoff(), doc);
  const handoffReview = node('div', 'frost-navigator-handoff');
  controls.append(handoff, handoffReview);
  const safeMode = widgetIconButton('Driving-safe presentation', 'driving', () => {
    void mutate({ operation: 'update-journey', drivingSafe: !state?.drivingSafe });
  }, doc);
  safeMode.classList.add('frost-navigator-safe-control');
  toolbar.append(safeMode);
  const safeNotice = node('p', 'frost-native-message', 'Use Frost voice or reviewed navigation. Do not interact with the screen while driving.');
  safeNotice.hidden = true;
  body.append(safeNotice);
  panel.addEventListener('keydown', event => {
    if (event.key === 'Escape' && displayState === 'focused') { event.preventDefault(); setDisplay('expanded'); void mutate({ operation: 'update-journey', displayState: 'expanded' }); }
  });
  form.addEventListener('submit', event => {
    event.preventDefault();
    void mutate({ operation: 'calculate-route', origin: explicitOrigin && origin.value === 'Current location' ? explicitOrigin : origin.value,
      destination: destination.value, mode: selectedMode });
  });
  searchForm.addEventListener('submit', event => { event.preventDefault(); void mutate({ operation: 'search-places', query: search.value }); });
  async function request(input) {
    const identity = conversation();
    if (!identity.id) throw new Error('Start an OpenClaw conversation with Frost before planning a journey.');
    if (conversationId !== identity.id) reset(identity.id);
    const current = generation;
    const controller = new AbortController(); controllers.add(controller);
    const timeout = setTimeout(() => controller.abort(), 50000);
    try {
      const response = await fetcher('/api/frost/navigator/conversations/' + encodeURIComponent(identity.id), {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, cache: 'no-store',
        body: JSON.stringify(input), signal: controller.signal,
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.message || 'Navigator request failed.');
      if (current !== generation || identity.id !== conversation().id || !active) return null;
      if (result.source !== 'navigator' || result.capability !== input.operation || result.conversationId !== identity.id
          || !result.state || result.state.schemaVersion !== 1) throw new Error('Invalid Navigator receipt.');
      return result;
    } finally { clearTimeout(timeout); controllers.delete(controller); }
  }
  function reset(id = '') {
    generation++; mapRequested = false;
    for (const controller of controllers) controller.abort();
    controllers.clear(); destroyMap(); state = null; receipt = null; conversationId = id;
    pointerTarget = null; mapView = null; explicitOrigin = null; origin.value = ''; destination.value = '';
    scrubAt = null;
    selectMode('driving');
    handoffReview.replaceChildren();
    setDisplay('collapsed', true); render();
  }
  async function mutate(input) {
    if (busy || !active) return;
    if (conversationId !== conversation().id) reset(conversation().id);
    busy = true; panel.setAttribute('aria-busy', 'true');
    map?.activity('checking');
    notice(['calculate-route', 'compare-travel-modes'].includes(input.operation) ? 'Checking routes...' : 'Updating journey...');
    const current = generation;
    try {
      const result = await request({ ...input, ...(state ? { expectedRevision: state.revision } : {}) });
      if (!result) return;
      handoffReview.replaceChildren();
      receipt = result; state = result.state; setDisplay(state.displayState, true); render();
      notice(result.result?.clarificationRequired ? 'Choose one of the highlighted places, then complete the route.' : 'Journey updated. Provider times are estimates.');
    } catch (error) {
      if (current === generation) notice(error.name === 'AbortError' ? 'Navigator request timed out or was cancelled. Refresh before retrying.' : error.message, true);
    } finally {
      busy = false; panel.setAttribute('aria-busy', 'false');
      map?.activity(panel.dataset.voiceState || 'idle');
    }
  }
  async function refresh() {
    if (!active || busy || !conversation().id) return;
    if (conversationId !== conversation().id) reset(conversation().id);
    busy = true;
    const current = generation;
    try {
      const result = await request({ operation: 'snapshot' });
      if (!result) return;
      if (state?.revision !== result.state.revision) handoffReview.replaceChildren();
      const nextDisplay = state?.revision === result.state.revision || !state && localDisplayRequested
        ? displayState : result.state.displayState;
      receipt = result; state = result.state; setDisplay(nextDisplay, true); render();
      notice(state.journey?.status === 'stale' ? 'Route estimate expired. Recalculate before relying on departure.' : state.journey ? 'Journey synchronized with Frost.' : 'Ask Frost where you want to go.');
    } catch (error) { if (current === generation) notice(error.message, true); }
    finally { busy = false; }
  }
  function select(target) {
    pointerTarget = target;
    if (target.hover) return;
    if (target.kind === 'day-event') {
      const row = state?.dayPath.find(row => row.id === target.id && row.place);
      if (row && !state.drivingSafe) { scrubAt = Date.parse(row.start); updateDaySelection(); updateMap(); }
    } else if (target.kind === 'route') { scrubAt = null; void mutate({ operation: 'select-route', routeId: target.id }); }
    else if (state?.places.some(place => place.id === target.id)) void mutate({ operation: 'select-place', placeId: target.id });
  }
  async function loadMap() {
    if (map || mapLoading || !active || body.hidden) return;
    mapLoading = true;
    const version = ++mapGeneration;
    mapStatus.textContent = 'Loading map...';
    try {
      const module = await import('./navigatorMap.js?v=5');
      if (version !== mapGeneration || !active || body.hidden) return;
      const created = await module.createNavigatorMap(mapHost, receipt?.mapConfiguration, {
        onSelect: select, onView: value => { mapView = value; }, quality: visualQuality,
        onVisualStatus: status => {
          if (version !== mapGeneration) return;
          if (status.startsWith('quality:')) {
            mapStatus.textContent = `Google vector map. Visual quality adapted to ${status.slice(8)} to reduce rendering cost.`;
            return;
          }
          mapStatus.textContent = status === 'ready' ? 'Google vector map. Route energy shows a plan, not live vehicle tracking.'
            : status === 'unconfigured' ? 'Google map. Cinematic visuals require a configured vector map ID.'
              : 'Google map. Cinematic WebGL layer unavailable; standard route controls remain available.';
        },
      });
      if (version !== mapGeneration || !active || body.hidden) { created.destroy(); return; }
      map = created; updateMap();
      map.drivingSafe(state?.drivingSafe === true, visualQuality);
      map.activity(busy ? 'checking' : panel.dataset.voiceState || 'idle');
    } catch (error) { if (version === mapGeneration) mapStatus.textContent = error.message; }
    finally { if (version === mapGeneration) mapLoading = false; }
  }
  function dayPreview() {
    if (scrubAt === null || state?.drivingSafe) return null;
    const rows = (state?.dayPath || []).filter(row => row.place);
    const row = rows.find(row => Date.parse(row.end) > scrubAt) || rows.at(-1);
    return row ? { eventId: row.id, time: new Date(scrubAt).toISOString() } : null;
  }
  function updateMap() {
    map?.update(state?.journey, state?.places, { dayPath: state?.dayPath || [],
      selectedDayEventId: dayPreview()?.eventId || null, weather: receipt?.journeyWeather });
  }
  function updateDaySelection() {
    const preview = dayPreview();
    previewLabel.textContent = preview ? `${clock(preview.time)} - plan preview, not live travel` : 'Day plan - select a time to preview';
    scrubber.setAttribute('aria-valuetext', preview ? clock(preview.time) : 'No preview selected');
    returnToJourney.hidden = !preview;
    for (const control of day.querySelectorAll('button')) {
      control.setAttribute('aria-pressed', String(control.dataset.eventId === preview?.eventId));
    }
  }
  scrubber.addEventListener('input', () => {
    const value = Number(scrubber.value) * 1000;
    if (!Number.isFinite(value) || state?.drivingSafe || timeline.hidden) return;
    const previousEvent = dayPreview()?.eventId;
    scrubAt = Math.max(Number(scrubber.min) * 1000, Math.min(Number(scrubber.max) * 1000, value));
    updateDaySelection();
    if (previousEvent !== dayPreview()?.eventId) updateMap();
  });
  function render() {
    routeList.replaceChildren(); places.replaceChildren(); path.replaceChildren(); components.replaceChildren(); day.replaceChildren();
    const journey = state?.journey;
    const drivingSafe = state?.drivingSafe === true;
    if (drivingSafe) scrubAt = null;
    panel.dataset.drivingSafe = String(drivingSafe);
    safeMode.setAttribute('aria-pressed', String(drivingSafe));
    safeNotice.hidden = !drivingSafe;
    for (const element of [form, searchForm, qualityControls, routeList, places, path, calculation, day, timeline]) element.hidden = drivingSafe;
    for (const element of controls.children) element.hidden = drivingSafe && element !== handoff && element !== handoffReview;
    for (const element of contexts.children) if (element.matches('button')) element.hidden = drivingSafe;
    updateQuality();
    map?.drivingSafe(drivingSafe, visualQuality);
    const route = journey?.routeOptions.find(row => row.id === journey.selectedRouteId);
    summary.textContent = journey ? `${journey.origin.symbolicName || journey.origin.name} -> ${journey.destination.symbolicName || journey.destination.name}`
      + (journey.leaveBy ? ` | Leave by ${clock(journey.leaveBy.recommendedDeparture)}` : '') : 'No active journey';
    if (journey) {
      if (doc.activeElement !== origin) origin.value = journey.origin.symbolicName || journey.origin.name;
      if (doc.activeElement !== destination) destination.value = journey.destination.symbolicName || journey.destination.name;
      selectMode(journey.mode);
    }
    for (const [index, option] of (journey?.routeOptions || []).entries()) {
      const selected = option.id === journey.selectedRouteId;
      const control = button(`${index + 1}. ${option.mode}: ${Math.ceil(option.expectedDurationSeconds / 60)} min | ${(option.distanceMeters / 1000).toFixed(1)} km`, () => select({ kind: 'route', id: option.id }));
      control.setAttribute('aria-label', control.textContent);
      control.classList.add('frost-navigator-route-option');
      control.textContent = '';
      control.append(widgetIcon(option.mode, doc), node('span', 'frost-navigator-route-number', String(index + 1)),
        node('strong', '', `${Math.ceil(option.expectedDurationSeconds / 60)} min`),
        node('span', '', `${(option.distanceMeters / 1000).toFixed(1)} km`));
      if (selected) control.append(widgetIcon('check', doc));
      control.setAttribute('aria-pressed', String(selected)); control.dataset.routeId = option.id;
      control.addEventListener('focus', () => { pointerTarget = { kind: 'route', id: option.id }; });
      control.addEventListener('pointerenter', () => { pointerTarget = { kind: 'route', id: option.id, hover: true }; });
      routeList.append(control, node('small', '', `${option.trafficKind}; checked ${clock(option.dataFreshness.checkedAt)}. ${option.name}`));
    }
    for (const [index, place] of (state?.places || []).entries()) {
      const control = button(`${index + 1}. ${place.name}`, () => select({ kind: 'place', id: place.id }));
      control.classList.add('frost-navigator-place-option');
      const label = control.textContent;
      control.textContent = '';
      control.append(widgetIcon('pin', doc), node('span', '', label));
      control.setAttribute('aria-pressed', String(state.selectedPlaceId === place.id));
      control.addEventListener('focus', () => { pointerTarget = { kind: 'place', id: place.id }; });
      places.append(control);
    }
    calculation.hidden = drivingSafe || !journey?.leaveBy;
    if (journey?.leaveBy) {
      for (const [name, value] of Object.entries(journey.leaveBy.components)) components.append(node('dt', '', name), node('dd', '', `${Math.ceil(value / 60)} min`));
      components.append(node('dt', '', 'Appointment'), node('dd', '', clock(journey.leaveBy.appointmentStart)),
        node('dt', '', 'Leave by'), node('dd', '', clock(journey.leaveBy.recommendedDeparture)));
      bufferNote.textContent = journey.leaveBy.bufferSource;
      const travelArrival = route ? new Date(Date.parse(journey.leaveBy.recommendedDeparture)
        + (journey.leaveBy.components.preparation + route.expectedDurationSeconds) * 1000).toISOString() : null;
      for (const [label, icon, time] of [['Leave', 'clock', journey.leaveBy.recommendedDeparture],
        [route?.mode || 'Travel', route?.mode || 'route', travelArrival],
        ['Access', 'walking', journey.leaveBy.expectedArrival], ['Appointment', 'calendar', journey.leaveBy.appointmentStart]]) {
        const stage = node('li');
        stage.append(widgetIcon(icon, doc), node('small', '', label), node('strong', '', clock(time)));
        path.append(stage);
      }
    }
    vehicleContext.textContent = receipt?.journeyVehicle?.reason || journey?.vehicleReadiness?.reason
      || 'Audi has not been checked through Home Assistant. No vehicle action has been sent.';
    weatherContext.textContent = receipt?.journeyWeather?.journeyImpact || journey?.weatherContext?.journeyImpact || 'Journey weather unavailable.';
    if (receipt?.journeyWeather?.status === 'available') {
      const weather = receipt.journeyWeather;
      weatherContext.textContent += ` ${weather.condition}, ${weather.temperatureC} C; ${weather.precipitationProbability}% rain probability.`
        + ` Arrival ${clock(weather.arrivalTime)}; Weather service checked ${clock(weather.dataFreshness?.checkedAt)}.`;
    }
    const located = (state?.dayPath || []).filter(row => row.place);
    timeline.hidden = drivingSafe || !located.length;
    if (located.length) {
      scrubber.min = String(Math.floor(Date.parse(located[0].start) / 1000));
      scrubber.max = String(Math.ceil(Math.max(...located.map(row => Date.parse(row.end))) / 1000));
      if (scrubAt !== null && (scrubAt < Number(scrubber.min) * 1000 || scrubAt > Number(scrubber.max) * 1000)) scrubAt = null;
      scrubber.value = String(scrubAt === null ? Number(scrubber.min) : scrubAt / 1000);
    } else scrubAt = null;
    for (const row of state?.dayPath || []) {
      const item = node('li');
      const label = `${clock(row.start)}: ${row.place?.name ? row.place.name + ' - ' : ''}${row.status}`
        + (row.slackSeconds !== undefined ? ` (${Math.round(row.slackSeconds / 60)} min buffer)` : '');
      if (row.place) {
        const control = button(label, () => select({ kind: 'day-event', id: row.id }));
        control.dataset.eventId = row.id;
        item.append(control);
      } else item.textContent = label;
      day.append(item);
    }
    updateDaySelection(); updateMap();
  }
  async function reviewHandoff() {
    if (busy || !active) return;
    try {
      const result = await request({ operation: 'handoff-navigation', expectedRevision: state?.revision });
      if (!result) return;
      const url = new URL(result.result?.url);
      if (url.origin !== 'https://www.google.com' || url.pathname !== '/maps/dir/' || url.username || url.password) throw new Error('Navigation handoff was invalid.');
      const review = node('p', 'frost-native-message', 'Continuing shares the journey coordinates with Google Maps. ');
      const link = node('a', '', 'Open navigation'); link.href = url.href; link.target = '_blank'; link.rel = 'noopener noreferrer';
      review.append(link); handoffReview.replaceChildren(review); notice('Review the handoff before opening navigation.');
    } catch (error) { notice(error.message, true); }
  }
  function tick() {
    clearTimeout(timer);
    if (!active) return;
    if (conversationId !== conversation().id) reset(conversation().id);
    void refresh().finally(() => { if (active) timer = setTimeout(tick, 10000); });
  }
  setDisplay('collapsed', true);
  return {
    element: panel,
    start() { if (!active) { active = true; tick(); } },
    stop() { active = false; clearTimeout(timer); for (const controller of controllers) controller.abort(); destroyMap(); },
    destroy() { this.stop(); reset(); panel.remove(); },
    refresh,
    setDisplay,
    clear() { reset(); },
    conversationChanged() { reset(conversation().id); if (active) void refresh(); },
    context(id) {
      if (!state || id !== conversationId || id !== conversation().id) return null;
      const context = spatialReference(state, pointerTarget, mapView, dayPreview());
      // Bounds and exact coordinates never enter normal prompts or logs.
      delete context.mapBounds;
      return { ...context, conversationId, visibleRoutes: state.journey?.routeOptions.map(route =>
        ({ id: route.id, mode: route.mode, minutes: Math.ceil(route.expectedDurationSeconds / 60), name: route.name })) || [],
        visibleDayEvents: state.dayPath.filter(row => row.place).map(row =>
          ({ id: row.id, name: row.place.name, start: row.start, end: row.end, status: row.status, source: row.source })),
        visiblePlaces: state.places.map(place => ({ id: place.id, name: place.symbolicName || place.name })) };
    },
    visualMetrics() { return map?.metrics() || { ready: false, sharedContext: false }; },
    voiceState(value) {
      panel.dataset.voiceState = value;
      map?.activity(busy && value !== 'interrupted' ? 'checking' : value);
      if (!busy) notice(value === 'degraded' ? 'Microphone unavailable. Frost text input remains available.' : `Frost: ${value}`);
    },
  };
}
