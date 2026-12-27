import './homeAutomationConfig.js?v=2';
import './homeSecurityModel.js?v=3';
import './homeAutomationWidgets.js?v=19';
import { mountControlWidget } from './controlWidgets.js?v=19';
import { widgetIcon } from './widgetIcons.js?v=7';
import { enhanceFrostDialog } from './dialogWindow.js?v=4';

export function createHomeAutomationSource({ fetcher = (...args) => fetch(...args) } = {}) {
  const listeners = new Set();
  let timer;
  let controller;
  let generation = 0;
  let snapshot = null;
  let error = '';
  let code = '';
  let pendingRead;
  let queuedRead;
  function refresh({ afterCurrent = false } = {}) {
    if (!listeners.size) return Promise.resolve();
    if (controller) {
      if (!afterCurrent) return pendingRead;
      if (!queuedRead) {
        const current = generation;
        queuedRead = pendingRead.then(() => {
          if (current !== generation) return;
          queuedRead = null;
          return refresh();
        });
      }
      return queuedRead;
    }
    pendingRead = read();
    return pendingRead;
  }
  async function read() {
    clearTimeout(timer);
    const current = generation;
    controller = new AbortController();
    const request = controller;
    const deadline = setTimeout(() => request.abort(), 20000);
    try {
      const response = await fetcher('/api/frost/home-automation/snapshot', { cache: 'no-store', signal: request.signal });
      const data = await response.json();
      if (!response.ok) throw Object.assign(new Error(data.message || data.error || 'Home Automation data unavailable.'), { code: data.error });
      if (data.version !== 1 || !Array.isArray(data.capabilities) || !data.groups) throw new Error('Invalid Home Automation snapshot.');
      if (current !== generation) return;
      snapshot = data;
      error = '';
      code = '';
    } catch (failure) {
      if (current !== generation) return;
      snapshot = null;
      error = failure.message || 'Home Automation refresh failed.';
      code = failure.code || '';
    } finally {
      clearTimeout(deadline);
      if (controller === request) controller = null;
      if (current === generation && listeners.size) {
        for (const listener of listeners) listener(snapshot, error, code);
        timer = setTimeout(() => void refresh(), error ? 10000 : 30000);
      }
    }
  }
  return {
    subscribe(listener) {
      listeners.add(listener);
      listener(snapshot, error, code);
      void refresh();
      return () => {
        listeners.delete(listener);
        if (!listeners.size) {
          generation++;
          clearTimeout(timer);
          controller?.abort();
          controller = null;
          snapshot = null;
          error = '';
          code = '';
          pendingRead = null;
          queuedRead = null;
        }
      };
    },
    refresh,
    snapshot: () => snapshot,
    async history(capabilityId, revision) {
      const request = new AbortController();
      const deadline = setTimeout(() => request.abort(), 20000);
      try {
        const response = await fetcher('/api/frost/home-automation/vehicle-history/' + encodeURIComponent(capabilityId)
          + '?revision=' + encodeURIComponent(revision), { cache: 'no-store', signal: request.signal });
        const result = await response.json();
        if (!response.ok) throw new Error(result.message || result.error || 'Vehicle location history unavailable.');
        return result;
      } finally { clearTimeout(deadline); }
    },
    async action(input) {
      const request = new AbortController();
      const deadline = setTimeout(() => request.abort(), 20000);
      try {
        const response = await window.snfxCsrfFetch('/api/frost/home-automation/actions', {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input), signal: request.signal,
        });
        const result = await response.json();
        if (!response.ok || result.success !== true) throw new Error(result.error || result.message || 'Device action was not accepted.');
        await refresh({ afterCurrent: true });
        return result;
      } finally { clearTimeout(deadline); }
    },
  };
}

export function createHomeSecurityWidget({ source, document: doc = document } = {}) {
  const element = doc.createElement('section');
  element.className = 'frost-cc-panel frost-native-widget frost-home-security';
  const heading = doc.createElement('h2');
  heading.className = 'frost-cc-title';
  heading.textContent = 'Home Security';
  const body = doc.createElement('div');
  body.className = 'frost-ha-security-body';
  body.setAttribute('aria-live', 'polite');
  element.append(heading, body);
  let config = globalThis.FrostHomeAutomationConfig.normalizePresentation('security');
  let unsubscribe;
  let latest;
  let failure = '';
  let generation = 0;
  const pendingActions = new Set();
  function render(target = body, presentation = config) {
    const expanded = new Set([...target.querySelectorAll('details')]
      .filter(item => item.open).map(item => item.dataset.section));
    target.replaceChildren();
    const model = globalThis.FrostHomeSecurity.securityModel(latest || {});
    const showActions = presentation.sections.some(item => item.id === 'actions' && item.visible);
    for (const section of presentation.sections.filter(item => item.visible)) {
      if (section.id === 'actions') continue;
      const group = doc.createElement('section');
      group.className = 'frost-ha-security-section';
      group.dataset.section = section.id;
      const title = doc.createElement('h3');
      title.textContent = section.label;
      group.append(title);
      const paragraph = text => {
        const node = doc.createElement('p');
        node.textContent = text;
        group.append(node);
      };
      if (section.id === 'overview') {
        title.className = 'frost-ha-sr-only';
        const counts = doc.createElement('div');
        counts.className = 'frost-ha-opening-counts';
        for (const [label, classes, icon] of [['Doors', ['door', 'garage_door', 'gate'], 'home'], ['Windows', ['window'], 'grid']]) {
          const sources = model.sections.openings.items.filter(item => classes.includes(item.attributes?.deviceClass));
          const items = model.sections.openings.readings.filter(item => classes.includes(item.attributes?.deviceClass));
          const active = items.filter(item => globalThis.FrostHomeSecurity.securityAvailable(item)
            && ['on', 'open', 'opening'].includes(item.state)).length;
          const complete = items.length && sources.every(item => globalThis.FrostHomeSecurity.securityAvailable(item)
            && globalThis.FrostHomeSecurity.completeCoverage(item)
            && (item.attributes?.memberIds || []).every(id => model.sections.openings.items.some(member => member.id === id)));
          const chip = doc.createElement('span');
          chip.className = 'frost-ha-opening-chip';
          const count = complete ? String(active) : active ? active + '+' : 'Unknown';
          chip.setAttribute('aria-label', label + ' open: ' + count + (complete ? ' among mapped readings' : ' (coverage incomplete)'));
          chip.title = label + ': ' + model.openingsText;
          chip.dataset.state = complete && !active ? 'clear' : active ? 'attention' : 'unavailable';
          const number = doc.createElement('span');
          number.textContent = label + ': ' + count;
          chip.append(widgetIcon(icon, doc), number);
          counts.append(chip);
        }
        group.append(counts);
        if (model.partial || model.headline !== 'No alerts in mapped readings') paragraph(model.headline);
        const coverage = doc.createElement('details');
        coverage.dataset.section = section.id;
        coverage.open = expanded.has(section.id);
        const summary = doc.createElement('summary');
        summary.textContent = 'Coverage & privacy';
        const scope = doc.createElement('p');
        scope.textContent = model.openingsText + '. ' + model.scope
          + ' Disarmed does not mean the home is secure. ATHENA viewing privacy does not necessarily stop recording in UniFi Protect.';
        coverage.append(summary, scope);
        group.append(coverage);
      } else {
        const data = model.sections[section.id];
        if (section.id === 'openings') {
          if (data?.configured) {
            const details = doc.createElement('details');
            details.dataset.section = section.id;
            details.open = expanded.has(section.id);
            const summary = doc.createElement('summary');
            summary.textContent = section.label;
            details.append(summary);
            for (const item of data.items) {
              const reading = doc.createElement('p');
              reading.textContent = item.label + ': ' + (globalThis.FrostHomeSecurity.securityAvailable(item)
                ? String(item.state).replace(/_/g, ' ') : 'Unavailable');
              details.append(reading);
            }
            group.replaceChildren(details);
            target.append(group);
          }
          if (failure) {
            const feedback = doc.createElement('p');
            feedback.className = 'frost-native-message';
            feedback.setAttribute('role', 'status');
            feedback.textContent = failure;
            target.append(feedback);
          }
          continue;
        }
        if (['alarm', 'locks'].includes(section.id)) title.className = 'frost-ha-sr-only';
        const tiles = doc.createElement('div');
        tiles.className = 'frost-ha-security-tiles';
        if (!data?.configured) {
          if (presentation.unavailable === 'hide') continue;
          paragraph('Not mapped. Coverage is unknown.');
        } else {
          for (const item of data.items) {
            const available = globalThis.FrostHomeSecurity.securityAvailable(item);
            if (!available && presentation.unavailable === 'hide') continue;
            const row = doc.createElement('div');
            row.className = 'frost-ha-security-reading';
            const icon = widgetIcon(item.attributes?.icon || { alarm: 'mdi:shield-lock', locks: 'mdi:lock',
              motion: 'walking', smoke: 'weather', water: 'weather', 'camera-privacy': 'eye' }[section.id], doc);
            if (item.attributes?.iconPath) {
              const path = icon.querySelector('path');
              path.setAttribute('d', item.attributes.iconPath);
              icon.setAttribute('fill', 'currentColor');
              icon.setAttribute('stroke', 'none');
            }
            const iconShape = doc.createElement('span');
            iconShape.className = 'frost-ha-security-icon';
            iconShape.append(icon);
            const name = doc.createElement('span');
            name.textContent = item.label;
            const state = doc.createElement('strong');
            const labels = ['motion', 'smoke', 'water'].includes(section.id)
              ? { on: section.label + ' detected', detected: section.label + ' detected', off: 'Clear', clear: 'Clear' }
              : section.id === 'camera-privacy' ? { on: 'Privacy enabled', enabled: 'Privacy enabled', off: 'Privacy disabled', disabled: 'Privacy disabled' } : {};
            state.textContent = available ? labels[item.state] || String(item.state).replace(/_/g, ' ').replace(/^\w/, value => value.toUpperCase()) : 'Unavailable';
            row.dataset.state = available ? String(item.state) : 'unavailable';
            row.append(iconShape, name, state);
            const at = Date.parse(item.observedAt);
            if (available && Number.isFinite(at)) {
              const timestamp = doc.createElement('time');
              timestamp.dateTime = item.observedAt;
              const minutes = Math.max(0, Math.floor((Date.now() - at) / 60000));
              timestamp.textContent = minutes < 1 ? 'Changed now' : 'Changed ' + (minutes < 60 ? minutes + 'm' : Math.floor(minutes / 60) + 'h') + ' ago';
              row.append(timestamp);
            }
            if (showActions && item.controls?.length) {
              const controls = doc.createElement('div');
              controls.className = 'frost-ha-security-controls';
              for (const control of item.controls) {
                const label = control.action.replace(/_/g, ' ').replace(/^\w/, value => value.toUpperCase());
                const symbol = { arm_home: 'mdi:shield-home', arm_away: 'mdi:shield-lock',
                  arm_night: 'mdi:shield-moon', arm_vacation: 'mdi:shield-airplane', disarm: 'mdi:shield-off',
                  lock: 'mdi:lock', unlock: 'mdi:lock-open-variant' }[control.action]
                  || (section.id === 'camera-privacy' ? 'eye' : 'mdi:shield-lock');
                const button = doc.createElement('button');
                button.type = 'button';
                button.disabled = target !== body || !available || pendingActions.has(item.id);
                button.setAttribute('aria-label', label + ': ' + item.label);
                button.title = label;
                const actionIcon = widgetIcon(symbol, doc);
                if (control.iconPath) {
                  actionIcon.querySelector('path').setAttribute('d', control.iconPath);
                  actionIcon.setAttribute('fill', 'currentColor');
                  actionIcon.setAttribute('stroke', 'none');
                }
                button.append(actionIcon);
                button.addEventListener('click', async () => {
                  if (pendingActions.has(item.id) || !button.isConnected) return;
                  const current = generation;
                  const revision = latest.revision;
                  pendingActions.add(item.id);
                  failure = 'Applying ' + label.toLowerCase() + '...';
                  render();
                  try {
                    const result = await source.action({ capabilityId: item.id, action: control.action,
                      parameters: {}, expectedRevision: revision });
                    if (result?.success !== true) throw new Error('Device action was not accepted.');
                    if (current !== generation) return;
                    failure = 'Device action accepted. Waiting for confirmed device state.';
                  } catch (error) { if (current === generation) failure = error.message || 'Device action failed.'; }
                  finally { if (current === generation) { pendingActions.delete(item.id); render(); } }
                });
                controls.append(button);
              }
              row.append(controls);
            }
            tiles.append(row);
          }
        }
        group.append(tiles);
        if (['motion', 'smoke', 'water', 'camera-privacy'].includes(section.id)) {
          const details = doc.createElement('details');
          details.dataset.section = section.id;
          details.open = expanded.has(section.id);
          const summary = doc.createElement('summary');
          summary.textContent = section.label;
          title.remove();
          details.append(summary, ...group.children);
          group.replaceChildren(details);
        }
      }
      target.append(group);
    }
    const updated = doc.createElement('p');
    updated.className = 'frost-cc-data-checked';
    const at = Date.parse(latest?.generatedAt);
    updated.textContent = Number.isFinite(at) ? 'Received ' + new Date(at).toLocaleTimeString() : 'No current Companion reading';
    target.append(updated);
  }
  render();
  return { element,
    configure(value) { config = globalThis.FrostHomeAutomationConfig.normalizePresentation('security', value || {}); globalThis.FrostHomeAutomationConfig.applyPresentation(element, config); render(); },
    preview: (target, value) => render(target, value),
    start() { if (!unsubscribe) unsubscribe = source.subscribe((snapshot, error) => { latest = snapshot; failure = error; render(); }); },
    stop() { generation++; pendingActions.clear(); unsubscribe?.(); unsubscribe = null; latest = null; failure = 'Security updates are paused.'; render(); },
    clear() { this.stop(); },
  };
}

export async function homeAutomationMapConfiguration() {
  const request = new AbortController();
  const deadline = setTimeout(() => request.abort(), 20000);
  try {
    const response = await window.snfxCsrfFetch('/api/frost/navigator/map-configuration', {
      method: 'POST', cache: 'no-store', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}), signal: request.signal,
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.message || 'Configured map is unavailable.');
    return result;
  } finally { clearTimeout(deadline); }
}

export function createHomeAutomationDomainWidget(kind, { source, onNavigate = () => {}, document: doc = document } = {}) {
  const element = doc.createElement('section');
  element.className = 'frost-cc-panel frost-native-widget frost-home-automation-domain';
  element.dataset.widgetResizable = 'true';
  const heading = doc.createElement('h2');
  heading.className = 'frost-cc-title';
  heading.textContent = { lights: 'Lights', energy: 'Energy', car: 'Car' }[kind];
  const status = doc.createElement('p');
  status.className = 'frost-native-message';
  status.setAttribute('role', 'status');
  const refresh = doc.createElement('button');
  refresh.type = 'button';
  refresh.textContent = 'Refresh';
  refresh.addEventListener('click', () => void source.refresh());
  const body = doc.createElement('div');
  const detail = doc.createElement('dialog');
  detail.className = 'frost-ha-capability-detail';
  const detailBody = doc.createElement('div');
  const detailWindow = enhanceFrostDialog(detail, { title: 'Vehicle details', content: detailBody,
    close: () => detail.close(), document: doc });
  detail.addEventListener('close', () => { unbindDetail?.(); unbindDetail = null; detail.remove(); });
  element.append(heading, refresh, status, body);
  let config = {};
  let unsubscribe;
  let unbind;
  let unbindDetail;
  let legacy;
  let legacyController;
  let latest;
  let active = false;
  let detailTarget;
  let error = '';
  let errorCode = '';
  const api = () => globalThis.FrostHomeAutomationWidgets;
  function stopLegacy() {
    legacyController?.abort();
    legacyController = null;
    legacy?.destroy();
    legacy = null;
  }
  function showDetails(target, open = true) {
    const capability = latest?.capabilities.find(item => item.id === target?.capabilityId
      && latest.groups.vehicles.includes(item.id));
    if (!capability) {
      if (detail.open) detail.close();
      unbindDetail?.(); unbindDetail = null; detailBody.replaceChildren();
      detailTarget = null;
      if (open) status.textContent = 'Capability details are unavailable.';
      return;
    }
    detailTarget = target;
    const vehicle = api().vehicleModels(latest).find(item => item.capabilities.some(source => source.id === capability.id));
    const sources = api().vehicleCapabilities(vehicle);
    const selected = sources.find(item => item.id === capability.id);
    detailWindow.setTitle(target.map ? 'Location' : selected.label);
    if (selected.attributes?.cardProfile === 'vehicle_card_v1') {
      const html = target.map ? api().cardMapDetails({ ...vehicle, capabilities: sources }, latest.revision)
        : api().cardMoreInfo(selected, latest.revision);
      if (open && !detail.open) { doc.body.append(detail); detailWindow.show(); }
      if (unbindDetail?.render) unbindDetail.render(html);
      else {
        detailBody.innerHTML = html;
        unbindDetail = api().bind(detailBody, {
          onAction: async input => {
            status.textContent = 'Applying device action...';
            try {
              const result = await source.action(input);
              status.textContent = 'Device action accepted. Waiting for confirmed device state.';
              return result;
            } catch (failure) { status.textContent = failure.message; throw failure; }
          },
          getMapConfiguration: homeAutomationMapConfiguration,
          getVehicleHistory: (id, revision) => source.history(id, revision),
          onError: failure => { status.textContent = failure.message || String(failure); },
        });
      }
      return;
    }
    unbindDetail?.(); unbindDetail = null;
    detailBody.replaceChildren();
    const related = target.section ? sources.filter(item => !['vehicle.image', 'vehicle.button'].includes(item.kind)
      && api().vehicleDetailSection(item) === target.section) : sources.filter(item => item.id === capability.id);
    for (const item of related) {
      const title = doc.createElement('h3');
      title.textContent = item.label;
      const reading = doc.createElement('p');
      reading.textContent = item.available && !item.attributes?.stale && !latest.stale
        ? String(item.state ?? 'Unavailable') + (item.unit ? ' ' + item.unit : '') : 'Unavailable';
      const at = Date.parse(item.observedAt);
      const updated = doc.createElement('p');
      updated.textContent = Number.isFinite(at) ? 'Source updated ' + new Date(at).toLocaleString() : 'Source time unavailable';
      detailBody.append(title, reading, updated);
    }
    if (open && !detail.open) { doc.body.append(detail); detailWindow.show(); }
  }
  function render(target = body, value = config, preview = false, preserveState = false) {
    const retainBinding = !preview && preserveState && ['lights', 'car'].includes(kind) && typeof unbind?.render === 'function';
    if (!preview && !retainBinding) { unbind?.(); unbind = null; stopLegacy(); }
    if (!retainBinding) target.replaceChildren();
    const ids = latest?.groups?.[kind === 'car' ? 'vehicles' : kind] || [];
    if (!latest || !ids.length) {
      if (retainBinding) { unbind(); unbind = null; target.replaceChildren(); }
      const message = doc.createElement('p');
      message.textContent = error || 'No capabilities exposed. Configure ATHENA Companion in Home Assistant.';
      target.append(message);
      if (kind === 'car' && !preview && active && errorCode === 'companion-not-paired') {
        const host = doc.createElement('div');
        target.append(host);
        const controller = new AbortController();
        legacyController = controller;
        mountControlWidget(host, controller.signal, 'audi').then(view => {
          if (controller.signal.aborted) view.destroy();
          else legacy = view;
        }).catch(failure => {
          if (!controller.signal.aborted) message.textContent = 'Legacy vehicle unavailable: ' + failure.message;
        });
      }
      return;
    }
    const renderer = api()?.[{ lights: 'renderLights', energy: 'renderEnergy', car: 'renderCar' }[kind]];
    if (!renderer) { status.textContent = 'Home Automation renderer unavailable. Reload the page.'; return; }
    const html = renderer(latest, value);
    if (retainBinding) { unbind.render(html); return; }
    target.innerHTML = html;
    if (!preview) unbind = api().bind(target, {
      onAction: async input => {
        status.textContent = 'Applying device action...';
        try {
          const result = await source.action(input);
          status.textContent = 'Device action accepted. Waiting for confirmed device state.';
          return result;
        } catch (failure) { status.textContent = failure.message; throw failure; }
      },
      onNavigate: target => {
        if (typeof target === 'string') { onNavigate(target); return; }
        showDetails(target);
      },
      getMapConfiguration: homeAutomationMapConfiguration,
      getVehicleHistory: (id, revision) => source.history(id, revision),
      onError: failure => { status.textContent = failure.message || String(failure); },
    });
  }
  return { element,
    kind, sections: () => api()?.sectionsFor(kind),
    fields: () => api()?.fieldsFor(kind, latest) || [],
    config: () => config,
    normalize: value => api().normalizeConfig(kind, value),
    configure(value) {
      config = api()?.normalizeConfig(kind, value || {}) || value || {};
      globalThis.FrostHomeAutomationConfig.applyPresentation(element,
        globalThis.FrostHomeAutomationConfig.normalizePresentation(kind, config, api()?.sectionsFor(kind)));
      render();
    },
    preview: (target, value) => render(target, value, true),
    start() {
      if (unsubscribe) return;
      active = true;
      unsubscribe = source.subscribe((snapshot, failure, code) => {
        latest = snapshot; error = failure; errorCode = code;
        if (detail.open && detailTarget) showDetails(detailTarget, false);
        status.textContent = snapshot ? '' : failure || 'Loading Companion readings...';
        render(body, config, false, true);
      });
    },
    stop() { active = false; unsubscribe?.(); unsubscribe = null; unbind?.(); unbind = null; stopLegacy();
      if (detail.open) detail.close(); unbindDetail?.(); unbindDetail = null; detail.remove(); detailBody.replaceChildren(); detailTarget = null; },
    clear() { this.stop(); latest = null; error = ''; body.replaceChildren(); },
  };
}
