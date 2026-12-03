import { createHomeAutomationSource, createHomeAutomationDomainWidget, createHomeSecurityWidget } from './homeAutomationRuntime.js?v=3';
import { createUnifiCameraWidget } from './unifiCameraWidget.js?v=10';
import { attachHomeAutomationEditor } from './homeAutomationEditor.js?v=1';
import { createWidgetLayoutStore } from './widgetLayoutStore.js?v=21';

export function createHomeAutomationHeart({ homeWidget }) {
  const element = document.createElement('div');
  element.className = 'heart-domain-experience';
  const navigation = document.createElement('nav');
  navigation.className = 'heart-domain-navigation';
  navigation.setAttribute('aria-label', 'Home Automation views');
  const view = document.createElement('div');
  view.className = 'heart-domain-view';
  const status = document.createElement('p');
  status.setAttribute('role', 'status');
  const source = createHomeAutomationSource();
  const widgets = new Map([
    ...['lights', 'energy', 'car'].map(kind => [kind === 'car' ? 'audi' : kind,
      createHomeAutomationDomainWidget(kind, { source, onNavigate: id => open(id) })]),
    ['system-security', createHomeSecurityWidget({ source })],
    ['unifi-cameras', createUnifiCameraWidget()],
  ]);
  let active = false;
  let selected = 'home-assistant';
  let layout = null;
  let loading = null;
  let catalogIds = new Set();
  let generation = 0;
  let catalogRequest;
  const editors = [];
  let listening = false;
  const store = createWidgetLayoutStore({
    storage: localStorage,
    csrfToken: async () => await window.snfxRefreshCsrfToken?.() || window.snfxCsrfToken?.() || '',
    onStatus: info => { status.textContent = info.message; },
  });
  const entries = [
    { id: 'home-assistant', kind: 'home', widget: homeWidget, sections: () => homeWidget.sections() },
    ...[...widgets].map(([id, widget]) => ({
      id, kind: { audi: 'car', 'system-security': 'security', 'unifi-cameras': 'cameras' }[id] || id, widget,
      sections: widget.sections,
      fields: id === 'unifi-cameras' ? () => [
        { key: 'cameraItems', label: 'Selected cameras and order', type: 'items', options: widget.cameraChoices() },
        { key: 'privacyPresentation', label: 'Privacy explanation', type: 'select', options: ['full', 'compact'] },
      ] : widget.fields,
    })),
  ];
  function apply() {
    if (!layout) return;
    for (const entry of entries) {
      const presentation = layout.widgets[entry.id]?.homeAutomation || {};
      entry.widget.configure(presentation);
      entry.widget.element.hidden = presentation.visible === false;
      if (presentation.visible === false) entry.widget.stop();
    }
  }
  async function load(force = false) {
    if (layout && !force) return;
    if (loading) return loading;
    const current = generation;
    const controller = new AbortController();
    catalogRequest = controller;
    loading = (async () => {
      try {
        const response = await fetch('/api/frost/widgets', { cache: 'no-store', signal: controller.signal });
        const catalog = await response.json();
        if (current !== generation || !active) return;
        if (!response.ok || !Array.isArray(catalog.catalog) || !Array.isArray(catalog.enabled)) throw new Error(catalog.error || 'Widget catalog is unavailable.');
        catalogIds = new Set(catalog.enabled);
        const result = await store.load();
        if (current !== generation || !active) return;
        if (result.cancelled || result.unavailable || result.signedOut || result.conflict) return;
        layout = result.layout || { columns: { left: 6, right: 6 }, widgets: {} };
        apply();
        for (const button of navigation.querySelectorAll('button')) {
          button.hidden = button.dataset.homeWidget !== 'home-assistant' && !catalogIds.has(button.dataset.homeWidget);
        }
      } catch (error) { if (current === generation) status.textContent = error.message; }
      finally { if (current === generation) { loading = null; catalogRequest = null; } }
    })();
    return loading;
  }
  function open(id) {
    if (id !== 'home-assistant' && !catalogIds.has(id)) {
      status.textContent = 'This Home Automation widget is disabled or not available.';
      return;
    }
    function externalPresentation(event) {
      if (!active || event.detail?.source === 'home') return;
      if (store.dirty) { status.textContent = 'Presentation changed in another view. Finish saving, then reopen Home to reconcile.'; return; }
      void load(true);
    }
    for (const widget of widgets.values()) widget.stop();
    view.replaceChildren();
    selected = id;
    if (id === 'home-assistant') {
      homeWidget.element.hidden = false;
      if (active) homeWidget.start();
    }
    const widget = widgets.get(id);
    if (widget) { widget.element.hidden = false; view.append(widget.element); if (active) widget.start(); }
    for (const button of navigation.querySelectorAll('button')) button.setAttribute('aria-current',
      String(button.dataset.homeWidget === selected));
  }
  for (const entry of entries) {
    const button = document.createElement('button');
    button.type = 'button';
    button.dataset.homeWidget = entry.id;
    button.textContent = { home: 'Home', car: 'Car', security: 'Security', cameras: 'Cameras', lights: 'Lights', energy: 'Energy' }[entry.kind];
    button.hidden = entry.kind !== 'home';
    button.addEventListener('click', () => open(entry.id));
    navigation.append(button);
    editors.push(attachHomeAutomationEditor({
      element: entry.widget.element, kind: entry.kind, sections: entry.sections, fields: entry.fields,
      getConfig: () => ({ ...entry.widget.config?.(), ...layout?.widgets[entry.id]?.homeAutomation,
        visible: !entry.widget.element.hidden }),
      onPreview: entry.widget.preview,
      onSave: async config => {
        await load(true);
        if (!active || !layout || !catalogIds.has(entry.id)) throw new Error('This widget or its account settings are unavailable.');
        config = entry.widget.normalize?.(config) || config;
        const previous = layout.widgets[entry.id] || { rail: 'left', column: 0, order: 20, minimized: false, removed: false };
        layout = { ...layout, widgets: { ...layout.widgets,
          [entry.id]: { ...previous, removed: !config.visible, homeAutomation: config } } };
        if (!await store.save(layout)) throw new Error('Presentation was not confirmed saved. Your recovery copy is retained.');
        entry.widget.configure(config);
        entry.widget.element.hidden = !config.visible;
        if (!config.visible) entry.widget.stop();
        if (!config.visible && selected === entry.id && entry.id !== 'home-assistant') open('home-assistant');
        window.dispatchEvent(new CustomEvent('snfx:home-automation-config', { detail: { source: 'home' } }));
      },
    }));
  }
  element.append(navigation, view, status);
  return { element, open,
    start() {
      active = true;
      if (!listening) { window.addEventListener('snfx:home-automation-config', externalPresentation); listening = true; }
      void load();
      widgets.get(selected)?.start();
    },
    stop() {
      active = false;
      if (listening) { window.removeEventListener('snfx:home-automation-config', externalPresentation); listening = false; }
      generation++;
      catalogRequest?.abort();
      catalogRequest = null;
      loading = null;
      store.reset();
      layout = null;
      for (const editor of editors) editor.close();
      homeWidget.clear();
      for (const widget of widgets.values()) widget.clear();
      view.replaceChildren();
      selected = 'home-assistant';
    },
  };
}
