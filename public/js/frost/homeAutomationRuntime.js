import './homeAutomationConfig.js?v=1';
import './homeSecurityModel.js?v=1';
import './homeAutomationWidgets.js?v=3';
import { mountControlWidget } from './controlWidgets.js?v=17';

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
  function render(target = body, presentation = config) {
    target.replaceChildren();
    const model = globalThis.FrostHomeSecurity.securityModel(latest || {});
    for (const section of presentation.sections.filter(item => item.visible)) {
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
        paragraph(failure || model.headline);
        paragraph(model.openingsText);
        paragraph(model.scope);
      } else if (section.id === 'actions') {
        paragraph('Sensitive actions are unavailable here. Use your existing authorized Home Assistant or Frost approval path.');
      } else {
        const data = model.sections[section.id];
        if (!data?.configured) {
          if (presentation.unavailable === 'hide') continue;
          paragraph('Not mapped. Coverage is unknown.');
        } else {
          for (const item of data.items) {
            const available = globalThis.FrostHomeSecurity.securityAvailable(item);
            if (!available && presentation.unavailable === 'hide') continue;
            const row = doc.createElement('div');
            row.className = 'frost-ha-security-reading';
            const name = doc.createElement('span');
            name.textContent = item.label;
            const state = doc.createElement('strong');
            state.textContent = available ? String(item.state).replace(/_/g, ' ') : 'Unavailable';
            row.dataset.state = available ? String(item.state) : 'unavailable';
            if (section.id === 'motion') name.textContent += item.attributes?.role ? ` (${item.attributes.role})` : ' (location not mapped)';
            row.append(name, state);
            group.append(row);
          }
          if (section.id === 'alarm') paragraph('Disarmed does not mean the home is secure.');
          if (section.id === 'openings') paragraph(model.openingsText);
        }
        if (section.id === 'camera-privacy') paragraph('ATHENA viewing privacy does not necessarily stop recording in UniFi Protect.');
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
    stop() { unsubscribe?.(); unsubscribe = null; latest = null; failure = 'Security updates are paused.'; render(); },
    clear() { this.stop(); },
  };
}

export async function homeAutomationMapConfiguration() {
  const identity = window._frostNavigatorConversation?.()?.id;
  if (!identity) throw new Error('Open an existing Frost conversation to use the configured Navigator map.');
  const request = new AbortController();
  const deadline = setTimeout(() => request.abort(), 20000);
  try {
    const response = await window.snfxCsrfFetch('/api/frost/navigator/conversations/' + encodeURIComponent(identity), {
      method: 'POST', cache: 'no-store', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ operation: 'snapshot' }), signal: request.signal,
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.message || 'Configured map is unavailable.');
    if (identity !== window._frostNavigatorConversation?.()?.id || result.source !== 'navigator'
        || result.capability !== 'snapshot' || result.conversationId !== identity) throw new Error('Map configuration is no longer current.');
    return result.mapConfiguration;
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
  const detail = doc.createElement('section');
  detail.className = 'frost-ha-capability-detail';
  detail.hidden = true;
  detail.setAttribute('aria-live', 'polite');
  element.append(heading, refresh, status, body, detail);
  let config = {};
  let unsubscribe;
  let unbind;
  let legacy;
  let legacyController;
  let latest;
  let active = false;
  let error = '';
  let errorCode = '';
  const api = () => globalThis.FrostHomeAutomationWidgets;
  function stopLegacy() {
    legacyController?.abort();
    legacyController = null;
    legacy?.destroy();
    legacy = null;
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
        const capability = latest?.capabilities.find(item => item.id === target?.capabilityId);
        if (!capability) { status.textContent = 'Capability details are unavailable.'; return; }
        detail.replaceChildren();
        detail.hidden = false;
        const title = doc.createElement('h3');
        title.textContent = capability.label;
        const reading = doc.createElement('p');
        reading.textContent = capability.available && !capability.attributes?.stale && !latest.stale
          ? String(capability.state ?? 'Unavailable') + (capability.unit ? ' ' + capability.unit : '') : 'Unavailable';
        const at = Date.parse(capability.observedAt);
        const updated = doc.createElement('p');
        updated.textContent = Number.isFinite(at) ? 'Source updated ' + new Date(at).toLocaleString() : 'Source time unavailable';
        detail.append(title, reading, updated);
      },
      getMapConfiguration: homeAutomationMapConfiguration,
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
        status.textContent = snapshot ? 'Companion connected. Readings refresh automatically.' : failure || 'Loading Companion readings...';
        render(body, config, false, true);
      });
    },
    stop() { active = false; unsubscribe?.(); unsubscribe = null; unbind?.(); unbind = null; stopLegacy(); },
    clear() { this.stop(); latest = null; error = ''; body.replaceChildren(); detail.replaceChildren(); detail.hidden = true; },
  };
}
