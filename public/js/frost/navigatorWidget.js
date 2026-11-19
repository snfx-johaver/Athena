import { widgetIcon, widgetIconButton } from './widgetIcons.js?v=2';

export function draftNavigatorRequest(input, text) {
  if (!input || input.disabled || input.readOnly || typeof text !== 'string' || !text.trim() || input.value.trim()) return false;
  input.value = text;
  input.focus();
  return input.value === text;
}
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
  let openingMorph = false, openingDeadline = null;
  const morph = createNavigatorMorph(panel, orb, mapHost, [form, searchForm, controls, qualityControls, routeList, places]);
  const controllers = new Set();
  function conversation() { return options.conversation?.() || win._frostNavigatorConversation?.() || { id: '' }; }
  function notice(text, error = false) { progress.textContent = text; progress.dataset.state = error ? 'error' : 'ready'; }
  function clock(value) {
    if (!value || !Number.isFinite(Date.parse(value))) return 'Unavailable';
    return new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit', timeZoneName: 'short' }).format(new Date(value));
  }
  function destroyMap() { mapGeneration++; map?.destroy(); map = null; mapLoading = false; }
  function cancelMorph() {
    openingMorph = false; clearTimeout(openingDeadline); openingDeadline = null;
    morph.cancel();
  }
  function openMorph() {
    const projection = openingMorph && map?.screenRoute();
    if (!projection) return;
    openingMorph = false; clearTimeout(openingDeadline); openingDeadline = null;
    morph.run('expanding', projection);
  }
  function setDisplay(value, fromReceipt = false) {
    const changed = value !== displayState;
    const wasOpen = ['expanded', 'focused'].includes(displayState);
    const willOpen = ['expanded', 'focused'].includes(value);
    const wasFocused = displayState === 'focused';
    const closingRoute = changed && wasOpen && !willOpen ? map?.screenRoute() : null;
    if (changed) cancelMorph();
    localDisplayRequested = !fromReceipt;
    displayState = value;
    if (state) state.displayState = value;
    const apply = () => {
      panel.dataset.navigatorDisplay = value;
      body.hidden = !willOpen;
      toolbar.hidden = value === 'closed';
      panel.classList.toggle('frost-navigator-focused', value === 'focused');
      if (body.hidden) destroyMap(); else if (mapRequested) void loadMap();
    };
    const folding = changed && closingRoute && active && !state?.drivingSafe && morph.run('collapsing', closingRoute, apply);
    if (!folding && (changed || !morph.running())) {
      apply();
      if (changed && !wasOpen && willOpen && mapRequested && (state?.journey || dayPreview()) && !state.drivingSafe) {
        openingMorph = true;
        openingDeadline = setTimeout(() => { openingMorph = false; openingDeadline = null; }, 18000);
        openMorph();
      }
    }
    if (wasFocused && value !== 'focused' && doc.activeElement && panel.contains(doc.activeElement)) options.onFocusExit?.();
  }
  function button(label, handler) {
    const value = node('button', '', label); value.type = 'button'; value.addEventListener('click', handler); return value;
  }
  for (const [label, icon, value] of [['Expand Navigator', 'expand', 'expanded'], ['Focus Navigator', 'eye', 'focused'],
    ['Collapse Navigator', 'down', 'collapsed'], ['Minimize Navigator', 'hidden', 'minimized']]) {
    toolbar.append(widgetIconButton(label, icon, () => { setDisplay(value); void mutate({ operation: 'update-journey', displayState: value }); }, doc));
  }
  toolbar.append(widgetIconButton('Refresh journey', 'refresh', () => void refresh(true), doc));
  controls.append(widgetIconButton('Load map', 'map', () => { mapRequested = true; void loadMap(); }, doc),
    widgetIconButton('Compare modes', 'compare', () => void mutate({ operation: 'compare-travel-modes' }), doc),
    widgetIconButton('Avoid tolls', 'toll', () => void mutate({ operation: 'calculate-route', avoidTolls: true }), doc),
    widgetIconButton('Save journey for 24 hours', 'save', () => void mutate({ operation: 'create-journey', persistent: true }), doc),
    widgetIconButton('Clear journey', 'trash', () => { destroyMap(); void mutate({ operation: 'clear' }); }, doc));
  contexts.append(widgetIconButton('Open Weather widget', 'weather', () => options.openWidget?.('weather'), doc),
    widgetIconButton('Open Home Assistant widget', 'home', () => options.openWidget?.('home-assistant'), doc),
    widgetIconButton('Open Audi widget', 'driving', () => options.openWidget?.('audi'), doc),
    widgetIconButton("Build today's Day Path through Frost", 'calendar', () => proposeNative('day'), doc),
    widgetIconButton('Review calendar travel block', 'calendar', () => proposeNative('travel-block'), doc),
    widgetIconButton('Prepare Audi through Frost', 'prepare', () => proposeNative('audi'), doc),
    widgetIconButton('Ask Frost to monitor', 'monitor', () => proposeNative('monitor'), doc));
  function proposeNative(action) {
    if (!active || busy || !state || conversation().id !== conversationId) {
      notice('Wait for the current conversation journey to synchronize before preparing a request.', true); return;
    }
    if (state.drivingSafe) {
      notice('Use Frost voice while driving; planning controls remain hidden.', true); return;
    }
    const journey = state.journey;
    if (action !== 'day' && (!journey || action === 'audi' && journey.mode !== 'driving'
        || action === 'travel-block' && !journey.leaveBy)) {
      notice(action === 'travel-block' ? 'Ask Frost to calculate departure before reviewing a travel block.'
        : action === 'audi' ? 'Choose a driving journey before preparing the Audi.'
          : 'Choose a journey before requesting monitoring.', true); return;
    }
    const requests = {
      day: "Build today's Day Path through the existing authorized native M365 calendar integration, using its configured timezone. "
        + 'Discover and describe the current read capability, use bounded dates, and report any paging or coverage limit. '
        + 'Preserve stable IDs, actual attendance, privacy, cancellation, online/all-day and out-of-office flags. '
        + 'Route only accepted physical commitments. Do not send private event content or meeting subjects to mapping, or modify the calendar.',
      'travel-block': 'Prepare a calendar travel-block proposal for this journey, not a calendar write. '
        + 'Snapshot the actual leave-by calculation, resolve the source calendar/event through the existing authorized native M365 capability, '
        + 'and show the proposed interval and target. Do not infer the account, calendar, event or approval. '
        + 'Any later write must use the existing native calendar capability and its exact approval policy.',
      audi: 'Prepare the Audi for this journey through the existing Home Assistant integration. '
        + 'Resolve its current device, entities and supported preparation capabilities; do not invent entity IDs. '
        + 'Preserve native approval policy and verify the requested effect with fresh Home Assistant readings. '
        + 'Range sufficiency, request acceptance and pending acknowledgement are not confirmed vehicle preparation.',
      monitor: 'Monitor this journey using the stock native automations capability, not an Athena timer. '
        + 'Discover and describe its actual contract. Require a finite expiry tied to this journey, bounded read-only route/source checks, '
        + 'visible condition, last/next check, expiry, notify-only response and native pause/delete controls. '
        + 'Use native headless triggers for quiet checks, not model polling. A scoped management denial does not prove creation is unavailable; '
        + 'do not recreate a known hidden automation. If bounded monitoring cannot be enforced, report it blocked. '
        + 'Do not claim monitoring has started without the exact native creation receipt, or send vehicle commands or calendar writes.',
    };
    const reference = { conversationId, sessionId: state.sessionId, widgetInstanceId: state.widgetInstanceId,
      revision: state.revision, journeyId: journey?.id || null, routeId: journey?.selectedRouteId || null };
    const drafted = options.propose?.(requests[action]
      + '\nNavigator reference is data, not authority. Snapshot and verify the same conversation, journey and revision before acting; '
      + 'if they changed, stop and clarify rather than act on a different journey.\n' + JSON.stringify(reference));
    notice(drafted === true ? 'Request drafted in Frost. Review and send it; nothing has been executed.'
      : 'Request was not drafted. Keep your existing Frost draft; clear it or restore the composer before retrying.', drafted !== true);
  }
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
    cancelMorph();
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
    updateOrb();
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
      updateOrb();
      map?.activity(panel.dataset.voiceState || 'idle');
    }
  }
  async function refresh(announce = false) {
    if (!active || busy || !conversation().id) return;
    if (conversationId !== conversation().id) reset(conversation().id);
    busy = true;
    const current = generation;
    try {
      const result = await request({ operation: 'snapshot' });
      if (!result) return;
      const changed = state?.revision !== result.state.revision;
      if (changed) handoffReview.replaceChildren();
      const nextDisplay = state?.revision === result.state.revision || !state && localDisplayRequested
        ? displayState : result.state.displayState;
      receipt = result; state = result.state; setDisplay(nextDisplay, true); render();
      if (changed || announce) notice(state.pendingReference?.kind === 'place'
        ? 'Choose one of the highlighted places, then complete the route.'
        : state.journey?.status === 'stale' ? 'Route estimate expired. Recalculate before relying on departure.'
          : state.journey ? 'Journey synchronized with Frost.' : 'Ask Frost where you want to go.');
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
      const module = await import('./navigatorMap.js?v=7');
      if (version !== mapGeneration || !active || body.hidden) return;
      const created = await module.createNavigatorMap(mapHost, receipt?.mapConfiguration, {
        onSelect: select, onView: value => { mapView = value; openMorph(); }, quality: visualQuality,
        onVisualStatus: status => {
          if (version !== mapGeneration) return;
          if (status.startsWith('quality:')) {
            mapStatus.textContent = `Google vector map. Visual quality adapted to ${status.slice(8)} to reduce rendering cost.`;
            return;
          }
          mapStatus.textContent = status === 'initializing' ? 'Loading Google map. Cinematic visuals wait for its vector renderer.'
            : status === 'raster' ? 'Google selected a standard raster map. Cinematic visuals need a supported vector renderer; standard route controls remain available.'
              : status === 'ready' ? 'Google vector map. Route energy shows a plan, not live vehicle tracking.'
            : status === 'unconfigured' ? 'Google map. Cinematic visuals require a configured vector map ID.'
              : 'Google map. Cinematic WebGL layer unavailable; standard route controls remain available.';
          if (status === 'ready') openMorph();
          else cancelMorph();
        },
      });
      if (version !== mapGeneration || !active || body.hidden) { created.destroy(); return; }
      map = created; updateMap();
      map.drivingSafe(state?.drivingSafe === true, visualQuality);
      map.activity(busy ? 'checking' : panel.dataset.voiceState || 'idle');
    } catch (error) { if (version === mapGeneration) { cancelMorph(); mapStatus.textContent = error.message; } }
    finally { if (version === mapGeneration) mapLoading = false; }
  }
  function dayPreview() {
    if (scrubAt === null || state?.drivingSafe) return null;
    const rows = (state?.dayPath || []).filter(row => row.place);
    const row = rows.find(row => Date.parse(row.end) > scrubAt) || rows.at(-1);
    return row ? { eventId: row.id, time: new Date(scrubAt).toISOString() } : null;
  }
  function updateMap() {
    updateOrb();
    map?.update(state?.journey, state?.places, { dayPath: state?.dayPath || [],
      selectedDayEventId: dayPreview()?.eventId || null, weather: receipt?.journeyWeather });
  }
  function updateOrb() {
    const preview = dayPreview(), journey = state?.journey;
    const route = preview ? state.dayPath.find(row => row.id === preview.eventId)?.route
      : journey?.routeOptions.find(row => row.id === journey.selectedRouteId);
    morph.update(route, panel.getAttribute('aria-busy') === 'true');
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
    if (drivingSafe) { scrubAt = null; cancelMorph(); }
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
      const address = typeof place.formattedAddress === 'string' ? place.formattedAddress.trim() : '';
      const control = button(`${index + 1}. ${place.name}${address ? ` - ${address}` : ''}`,
        () => select({ kind: 'place', id: place.id }));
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
    stop() { active = false; clearTimeout(timer); cancelMorph(); for (const controller of controllers) controller.abort(); destroyMap(); },
    destroy() { this.stop(); reset(); morph.destroy(); panel.remove(); },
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
    visualMetrics() { return { ...(map?.metrics() || { ready: false, sharedContext: false }), morph: morph.metrics() }; },
    voiceState(value) {
      panel.dataset.voiceState = value;
      map?.activity(busy && value !== 'interrupted' ? 'checking' : value);
      orb.setAttribute('aria-description', value === 'degraded'
        ? 'Microphone unavailable. Frost text input remains available.' : `Frost: ${value}`);
    },
  };
}

export function navigatorMorphPaths(projection, orb, panel) {
  const rect = projection?.rect, source = projection?.points;
  if ([rect, orb, panel].some(value => !value || ![value.left, value.top, value.width, value.height].every(Number.isFinite)
        || value.width <= 0 || value.height <= 0)
      || orb.top < panel.top || orb.left < panel.left || orb.top + orb.height > panel.top + panel.height
      || !Array.isArray(source) || source.length < 2 || source.length > 1500
      || source.some(point => !Number.isFinite(point.x) || !Number.isFinite(point.y)
        || point.x < 0 || point.x > rect.width || point.y < 0 || point.y > rect.height)) return null;
  const points = [], divisions = Math.max(1, Math.ceil(24 / (source.length - 1)));
  for (let index = 0; index < source.length - 1; index++) {
    for (let part = 0; part < divisions; part++) {
      const fraction = part / divisions, a = source[index], b = source[index + 1];
      points.push({ x: a.x + (b.x - a.x) * fraction, y: a.y + (b.y - a.y) * fraction });
    }
  }
  points.push(source.at(-1));
  const compact = points.map((_, index) => {
    const angle = -.78 * Math.PI + index / (points.length - 1) * Math.PI * 1.56;
    const radius = Math.min(orb.width, orb.height) * .36;
    return { x: orb.left - panel.left + orb.width / 2 + Math.cos(angle) * radius,
      y: orb.top - panel.top + orb.height / 2 + Math.sin(angle) * radius };
  });
  const expanded = points.map(point => ({ x: rect.left - panel.left + point.x, y: rect.top - panel.top + point.y }));
  const path = values => values.map((point, index) => `${index ? 'L' : 'M'}${point.x.toFixed(2)},${point.y.toFixed(2)}`).join(' ');
  return { compact: path(compact), expanded: path(expanded), compactEnd: compact.at(-1), expandedEnd: expanded.at(-1),
    points: points.length };
}

export function createNavigatorMorph(panel, orb, map, controls) {
  const doc = panel.ownerDocument, win = doc.defaultView || window;
  const motion = win.matchMedia?.('(prefers-reduced-motion: reduce)');
  const svg = (tag, attributes = {}) => {
    const element = doc.createElementNS('http://www.w3.org/2000/svg', tag);
    for (const [name, value] of Object.entries(attributes)) element.setAttribute(name, value);
    return element;
  };
  const compact = svg('svg', { viewBox: '0 0 40 40', 'aria-hidden': 'true', class: 'frost-navigator-orb-scene' });
  const arc = svg('path', { d: 'M9.21,11.08 A14,14 0 1,1 9.21,28.92', class: 'frost-navigator-orb-arc' });
  compact.append(svg('circle', { cx: 20, cy: 20, r: 18, class: 'frost-navigator-orb-ring' }),
    svg('circle', { cx: 20, cy: 20, r: 9, class: 'frost-navigator-orb-ring' }),
    arc, svg('circle', { cx: 20, cy: 20, r: 3, class: 'frost-navigator-orb-core' }));
  orb.replaceChildren(compact);
  const layer = svg('svg', { 'aria-hidden': 'true', class: 'frost-navigator-morph' });
  const route = svg('path', { class: 'frost-navigator-morph-route' });
  const destination = svg('circle', { cx: 0, cy: 0, r: 5, class: 'frost-navigator-morph-destination' });
  layer.append(route, destination); layer.setAttribute('hidden', ''); panel.append(layer);
  let animations = [], deadline = null, complete = null, routeId = null, disposed = false;
  let inertControls = [];
  let metrics = { state: 'idle', reason: null, points: 0, durationMilliseconds: 780 };
  function cancel() {
    clearTimeout(deadline); deadline = null;
    const finish = complete; complete = null;
    const previous = animations; animations = [];
    for (const animation of previous) { animation.onfinish = animation.oncancel = null; animation.cancel(); }
    for (const [control, wasInert] of inertControls) control.inert = wasInert;
    inertControls = [];
    layer.setAttribute('hidden', ''); delete panel.dataset.navigatorMorph;
    metrics.state = 'idle';
    finish?.();
  }
  const interrupt = () => cancel();
  doc.addEventListener?.('visibilitychange', interrupt);
  motion?.addEventListener?.('change', interrupt);
  for (const name of ['pointerdown', 'wheel', 'keydown']) map.addEventListener(name, interrupt, { passive: true });
  return {
    running: () => animations.length > 0,
    cancel,
    update(selected, checking) {
      if (routeId && routeId !== selected?.id) cancel();
      routeId = selected?.id || null;
      const fresh = Date.parse(selected?.dataFreshness?.checkedAt) <= Date.now() + 60000
        && Date.now() < Math.min(Date.parse(selected?.dataFreshness?.validUntil), Date.parse(selected?.dataFreshness?.checkedAt) + 300000);
      orb.dataset.journeyState = checking ? 'checking' : !selected ? 'empty' : fresh ? 'route' : 'stale';
    },
    run(direction, projection, onFinish) {
      cancel();
      metrics.reason = disposed ? 'disposed' : motion?.matches ? 'reduced-motion' : doc.hidden ? 'hidden'
        : !route.animate || !win.CSS?.supports?.('d', 'path("M0,0 L1,1")') ? 'path-animation-unavailable' : null;
      if (metrics.reason) return false;
      layer.removeAttribute('hidden');
      const bounds = layer.getBoundingClientRect();
      const paths = navigatorMorphPaths(projection, compact.getBoundingClientRect(), bounds);
      if (!paths) { layer.setAttribute('hidden', ''); metrics.reason = 'projection-unavailable'; return false; }
      const expanding = direction === 'expanding';
      layer.setAttribute('viewBox', `0 0 ${bounds.width} ${bounds.height}`);
      panel.dataset.navigatorMorph = direction; routeId = projection.id;
      layer.dataset.fresh = String(projection.fresh === true);
      const from = expanding ? paths.compact : paths.expanded, to = expanding ? paths.expanded : paths.compact;
      const a = expanding ? paths.compactEnd : paths.expandedEnd, b = expanding ? paths.expandedEnd : paths.compactEnd;
      const settings = { duration: 780, easing: 'linear', fill: 'both' };
      complete = onFinish || null;
      metrics = { state: direction, reason: null, points: paths.points, durationMilliseconds: 780 };
      inertControls = controls.map(control => [control, control.inert === true]);
      for (const control of controls) control.inert = true;
      const primary = route.animate([
        { d: `path("${from}")`, opacity: 1, offset: 0 },
        { d: `path("${from}")`, opacity: 1, offset: .16, easing: 'cubic-bezier(.22,.7,.2,1)' },
        { d: `path("${to}")`, opacity: 1, offset: .86 },
        { d: `path("${to}")`, opacity: 0, offset: 1 },
      ], settings);
      animations = [primary, destination.animate([
        { transform: `translate(${a.x}px,${a.y}px)`, opacity: 1, offset: 0 },
        { transform: `translate(${a.x}px,${a.y}px)`, opacity: 1, offset: .16, easing: 'cubic-bezier(.22,.7,.2,1)' },
        { transform: `translate(${b.x}px,${b.y}px)`, opacity: 1, offset: .86 },
        { transform: `translate(${b.x}px,${b.y}px)`, opacity: 0, offset: 1 },
      ], settings), orb.animate([{ transform: 'scale(1)' }, { transform: 'scale(1.12)', offset: expanding ? .16 : .86 },
        { transform: 'scale(1)' }], settings),
      map.animate(expanding ? [{ opacity: 0 }, { opacity: 0, offset: .3 }, { opacity: 1, offset: .86 }, { opacity: 1 }]
        : [{ opacity: 1 }, { opacity: 0, offset: .7 }, { opacity: 0 }], settings),
      ...controls.map(control => control.animate(expanding
        ? [{ opacity: 0, transform: 'translateY(6px)' }, { opacity: 0, offset: .7 }, { opacity: 1, transform: 'translateY(0)' }]
        : [{ opacity: 1 }, { opacity: 0, offset: .25 }, { opacity: 0 }], settings))];
      primary.onfinish = primary.oncancel = cancel;
      deadline = setTimeout(cancel, 900);
      return true;
    },
    metrics: () => ({ ...metrics }),
    destroy() {
      disposed = true; cancel(); layer.remove();
      doc.removeEventListener?.('visibilitychange', interrupt); motion?.removeEventListener?.('change', interrupt);
      for (const name of ['pointerdown', 'wheel', 'keydown']) map.removeEventListener?.(name, interrupt);
    },
  };
}

export function navigatorMorphPaths(projection, orb, panel) {
  const rect = projection?.rect, source = projection?.points;
  if ([rect, orb, panel].some(value => !value || ![value.left, value.top, value.width, value.height].every(Number.isFinite)
        || value.width <= 0 || value.height <= 0)
      || orb.top < panel.top || orb.left < panel.left || orb.top + orb.height > panel.top + panel.height
      || !Array.isArray(source) || source.length < 2 || source.length > 1500
      || source.some(point => !Number.isFinite(point.x) || !Number.isFinite(point.y)
        || point.x < 0 || point.x > rect.width || point.y < 0 || point.y > rect.height)) return null;
  const points = [], divisions = Math.max(1, Math.ceil(24 / (source.length - 1)));
  for (let index = 0; index < source.length - 1; index++) {
    for (let part = 0; part < divisions; part++) {
      const fraction = part / divisions, a = source[index], b = source[index + 1];
      points.push({ x: a.x + (b.x - a.x) * fraction, y: a.y + (b.y - a.y) * fraction });
    }
  }
  points.push(source.at(-1));
  const compact = points.map((_, index) => {
    const angle = -.78 * Math.PI + index / (points.length - 1) * Math.PI * 1.56;
    const radius = Math.min(orb.width, orb.height) * .36;
    return { x: orb.left - panel.left + orb.width / 2 + Math.cos(angle) * radius,
      y: orb.top - panel.top + orb.height / 2 + Math.sin(angle) * radius };
  });
  const expanded = points.map(point => ({ x: rect.left - panel.left + point.x, y: rect.top - panel.top + point.y }));
  const path = values => values.map((point, index) => `${index ? 'L' : 'M'}${point.x.toFixed(2)},${point.y.toFixed(2)}`).join(' ');
  return { compact: path(compact), expanded: path(expanded), compactEnd: compact.at(-1), expandedEnd: expanded.at(-1),
    points: points.length };
}

export function createNavigatorMorph(panel, orb, map, controls) {
  const doc = panel.ownerDocument, win = doc.defaultView || window;
  const motion = win.matchMedia?.('(prefers-reduced-motion: reduce)');
  const svg = (tag, attributes = {}) => {
    const element = doc.createElementNS('http://www.w3.org/2000/svg', tag);
    for (const [name, value] of Object.entries(attributes)) element.setAttribute(name, value);
    return element;
  };
  const compact = svg('svg', { viewBox: '0 0 40 40', 'aria-hidden': 'true', class: 'frost-navigator-orb-scene' });
  const arc = svg('path', { d: 'M9.21,11.08 A14,14 0 1,1 9.21,28.92', class: 'frost-navigator-orb-arc' });
  compact.append(svg('circle', { cx: 20, cy: 20, r: 18, class: 'frost-navigator-orb-ring' }),
    svg('circle', { cx: 20, cy: 20, r: 9, class: 'frost-navigator-orb-ring' }),
    arc, svg('circle', { cx: 20, cy: 20, r: 3, class: 'frost-navigator-orb-core' }));
  orb.replaceChildren(compact);
  const layer = svg('svg', { 'aria-hidden': 'true', class: 'frost-navigator-morph' });
  const route = svg('path', { class: 'frost-navigator-morph-route' });
  const destination = svg('circle', { cx: 0, cy: 0, r: 5, class: 'frost-navigator-morph-destination' });
  layer.append(route, destination); layer.setAttribute('hidden', ''); panel.append(layer);
  let animations = [], deadline = null, complete = null, routeId = null, disposed = false;
  let inertControls = [];
  let metrics = { state: 'idle', reason: null, points: 0, durationMilliseconds: 780 };
  function cancel() {
    clearTimeout(deadline); deadline = null;
    const finish = complete; complete = null;
    const previous = animations; animations = [];
    for (const animation of previous) { animation.onfinish = animation.oncancel = null; animation.cancel(); }
    for (const [control, wasInert] of inertControls) control.inert = wasInert;
    inertControls = [];
    layer.setAttribute('hidden', ''); delete panel.dataset.navigatorMorph;
    metrics.state = 'idle';
    finish?.();
  }
  const interrupt = () => cancel();
  doc.addEventListener?.('visibilitychange', interrupt);
  motion?.addEventListener?.('change', interrupt);
  for (const name of ['pointerdown', 'wheel', 'keydown']) map.addEventListener(name, interrupt, { passive: true });
  return {
    running: () => animations.length > 0,
    cancel,
    update(selected, checking) {
      if (routeId && routeId !== selected?.id) cancel();
      routeId = selected?.id || null;
      const fresh = Date.parse(selected?.dataFreshness?.checkedAt) <= Date.now() + 60000
        && Date.now() < Math.min(Date.parse(selected?.dataFreshness?.validUntil), Date.parse(selected?.dataFreshness?.checkedAt) + 300000);
      orb.dataset.journeyState = checking ? 'checking' : !selected ? 'empty' : fresh ? 'route' : 'stale';
    },
    run(direction, projection, onFinish) {
      cancel();
      metrics.reason = disposed ? 'disposed' : motion?.matches ? 'reduced-motion' : doc.hidden ? 'hidden'
        : !route.animate || !win.CSS?.supports?.('d', 'path("M0,0 L1,1")') ? 'path-animation-unavailable' : null;
      if (metrics.reason) return false;
      layer.removeAttribute('hidden');
      const bounds = layer.getBoundingClientRect();
      const paths = navigatorMorphPaths(projection, compact.getBoundingClientRect(), bounds);
      if (!paths) { layer.setAttribute('hidden', ''); metrics.reason = 'projection-unavailable'; return false; }
      const expanding = direction === 'expanding';
      layer.setAttribute('viewBox', `0 0 ${bounds.width} ${bounds.height}`);
      panel.dataset.navigatorMorph = direction; routeId = projection.id;
      layer.dataset.fresh = String(projection.fresh === true);
      const from = expanding ? paths.compact : paths.expanded, to = expanding ? paths.expanded : paths.compact;
      const a = expanding ? paths.compactEnd : paths.expandedEnd, b = expanding ? paths.expandedEnd : paths.compactEnd;
      const settings = { duration: 780, easing: 'linear', fill: 'both' };
      complete = onFinish || null;
      metrics = { state: direction, reason: null, points: paths.points, durationMilliseconds: 780 };
      inertControls = controls.map(control => [control, control.inert === true]);
      for (const control of controls) control.inert = true;
      const primary = route.animate([
        { d: `path("${from}")`, opacity: 1, offset: 0 },
        { d: `path("${from}")`, opacity: 1, offset: .16, easing: 'cubic-bezier(.22,.7,.2,1)' },
        { d: `path("${to}")`, opacity: 1, offset: .86 },
        { d: `path("${to}")`, opacity: 0, offset: 1 },
      ], settings);
      animations = [primary, destination.animate([
        { transform: `translate(${a.x}px,${a.y}px)`, opacity: 1, offset: 0 },
        { transform: `translate(${a.x}px,${a.y}px)`, opacity: 1, offset: .16, easing: 'cubic-bezier(.22,.7,.2,1)' },
        { transform: `translate(${b.x}px,${b.y}px)`, opacity: 1, offset: .86 },
        { transform: `translate(${b.x}px,${b.y}px)`, opacity: 0, offset: 1 },
      ], settings), orb.animate([{ transform: 'scale(1)' }, { transform: 'scale(1.12)', offset: expanding ? .16 : .86 },
        { transform: 'scale(1)' }], settings),
      map.animate(expanding ? [{ opacity: 0 }, { opacity: 0, offset: .3 }, { opacity: 1, offset: .86 }, { opacity: 1 }]
        : [{ opacity: 1 }, { opacity: 0, offset: .7 }, { opacity: 0 }], settings),
      ...controls.map(control => control.animate(expanding
        ? [{ opacity: 0, transform: 'translateY(6px)' }, { opacity: 0, offset: .7 }, { opacity: 1, transform: 'translateY(0)' }]
        : [{ opacity: 1 }, { opacity: 0, offset: .25 }, { opacity: 0 }], settings))];
      primary.onfinish = primary.oncancel = cancel;
      deadline = setTimeout(cancel, 900);
      return true;
    },
    metrics: () => ({ ...metrics }),
    destroy() {
      disposed = true; cancel(); layer.remove();
      doc.removeEventListener?.('visibilitychange', interrupt); motion?.removeEventListener?.('change', interrupt);
      for (const name of ['pointerdown', 'wheel', 'keydown']) map.removeEventListener?.(name, interrupt);
    },
  };
}
