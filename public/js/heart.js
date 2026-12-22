import { createHomeAssistantWidget } from './frost/homeAssistantWidget.js?v=6';
import { createHomeAutomationHeart } from './frost/homeAutomationHeart.js?v=23';

export function createHeartSection() {
  const element = document.createElement('div');
  element.className = 'heart-workspace';
  const heading = document.createElement('h2');
  heading.textContent = 'Home';
  const description = document.createElement('p');
  description.textContent = 'Your household, from configured Home Assistant readings.';
  let domains;
  const widget = createHomeAssistantWidget({ onNavigate: id => domains.open(id) });
  domains = createHomeAutomationHeart({ homeWidget: widget });
  const signalsHeading = document.createElement('h3');
  signalsHeading.textContent = 'Household signals';
  const signals = document.createElement('dl');
  signals.className = 'heart-signals';
  const scope = document.createElement('p');
  scope.className = 'heart-scope';
  scope.textContent = 'Read-only, explicitly mapped sources. Missing readings are not an all-clear. A state read does not prove a new physical measurement.';
  widget.onSnapshot = home => {
    signals.replaceChildren();
    const add = (label, value) => {
      const row = document.createElement('div');
      const name = document.createElement('dt');
      name.textContent = label;
      const reading = document.createElement('dd');
      reading.textContent = value;
      row.append(name, reading);
      signals.append(row);
    };
    add('Security', home.connected && home.security ? home.security : 'Unavailable or not mapped');
    for (const alert of home.connected && Array.isArray(home.alertSignals) ? home.alertSignals : []) {
      add(alert.label || alert.id, alert.state === 'on' ? 'Active' : alert.state === 'off' ? 'Inactive' : 'Unavailable');
    }
    for (const reading of home.connected && Array.isArray(home.measurements) ? home.measurements : []) {
      if (Number.isFinite(reading.value) && typeof reading.unit === 'string') {
        add(reading.label, `${reading.value} ${reading.unit}`);
      }
    }
  };
  widget.onSnapshot({ connected: false });
  element.append(heading, description, widget.element, domains.element, signalsHeading, signals, scope);
  return { element, start() { widget.start(); domains.start(); }, stop() { widget.stop(); domains.stop(); } };
}

export function createHeartSections({ doc = document, win = window, create = createHeartSection } = {}) {
  const mounted = new Map();
  const entries = [
    ['overview', 'Home'], ['ai-spend', 'AI Spend'], ['wealth-risk', 'Wealth & Risk'], ['wellbeing', 'Wellbeing'],
  ];
  const hosts = () => [...doc.querySelectorAll('.custom-body--heart')].filter(host => {
    const section = host.closest('section[id]');
    return section && !section.hidden && section.style.display !== 'none';
  });
  function reset() {
    for (const [host, view] of mounted) {
      view.stop();
      host.replaceChildren();
    }
    mounted.clear();
  }
  function sync() {
    if (win.SNFXAuthenticated !== true || win.SNFXProductModules?.['home-automation']?.enabled === false) { reset(); return; }
    const selected = hosts();
    for (const [host, view] of mounted) {
      if (!selected.includes(host)) {
        view.stop();
        host.replaceChildren();
        mounted.delete(host);
      }
    }
    for (const host of selected) {
      let view = mounted.get(host);
      if (!view) {
        const home = create();
        const console = doc.createElement('div');
        console.className = 'kmt-console';
        const strip = doc.createElement('div');
        strip.className = 'kmt-tabstrip';
        strip.setAttribute('role', 'tablist');
        strip.setAttribute('aria-label', 'Home sections');
        console.append(strip);
        const panels = new Map(), buttons = new Map();
        for (const [id, label] of entries) {
          const button = doc.createElement('button');
          button.type = 'button'; button.className = 'kmt-tab'; button.textContent = label;
          button.id = host.id + '-tab-' + id;
          button.setAttribute('role', 'tab');
          button.setAttribute('aria-controls', host.id + '-panel-' + id);
          const panel = doc.createElement('div');
          panel.id = host.id + '-panel-' + id;
          panel.setAttribute('role', 'tabpanel');
          panel.setAttribute('aria-labelledby', button.id);
          if (id === 'overview') panel.append(home.element);
          else panel.dataset.relocatedBoard = id;
          button.addEventListener('click', () => select(host, id, true));
          button.addEventListener('keydown', event => {
            if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
            event.preventDefault();
            const index = entries.findIndex(entry => entry[0] === id);
            const next = event.key === 'Home' ? 0 : event.key === 'End' ? entries.length - 1
              : (index + (event.key === 'ArrowRight' ? 1 : -1) + entries.length) % entries.length;
            select(host, entries[next][0], true);
            buttons.get(entries[next][0]).focus();
          });
          strip.append(button); console.append(panel);
          panels.set(id, panel); buttons.set(id, button);
        }
        view = { home, panels, buttons, stop() { home.stop(); }, start() { home.start(); } };
        host.replaceChildren(console);
        mounted.set(host, view);
        select(host, new URL(win.location.href).searchParams.get('heartView') || 'overview', false);
      }
      if (doc.hidden || win.navigator.onLine === false || view.selected !== 'overview') view.stop();
      else view.start();
    }
  }
  function select(host, requested, updateUrl) {
    const view = mounted.get(host);
    if (!view) return;
    const id = view.panels.has(requested) ? requested : 'overview';
    view.selected = id;
    for (const [key, panel] of view.panels) {
      const active = key === id, button = view.buttons.get(key);
      panel.hidden = !active;
      button.setAttribute('aria-selected', String(active));
      button.classList.toggle('is-active', active);
      button.tabIndex = active ? 0 : -1;
    }
    if (id === 'overview') {
      if (!doc.hidden && win.navigator.onLine !== false) view.start();
    } else {
      view.stop();
      void win.mountRelocatedBoard(view.panels.get(id), id);
    }
    if (updateUrl) {
      const url = new URL(win.location.href);
      for (const key of ['frostTab', 'frostBoard', 'frostView', 'frostPerson', 'heartBoardView']) url.searchParams.delete(key);
      url.searchParams.set('heartView', id);
      url.hash = host.closest('section[id]').id;
      win.history.pushState(null, '', url.href);
    }
    win.ScrollTrigger?.refresh();
  }
  function navigate() {
    const id = new URL(win.location.href).searchParams.get('heartView') || 'overview';
    for (const host of mounted.keys()) select(host, id, false);
  }
  function open(id = 'overview', boardView = 'executive') {
    if (win.SNFXAuthenticated !== true) return { ok: false, error: 'Sign in to open Home.' };
    if (win.SNFXProductModules?.['home-automation']?.enabled === false) {
      return { ok: false, error: 'Home Automation is disabled. Enable it in Admin Modules to open Home.' };
    }
    const selected = hosts();
    if (selected.length !== 1) {
      return { ok: false, error: 'Home section is unavailable or ambiguous. Add one visible Home template in Site Content > Pages & Order.' };
    }
    sync();
    if (!mounted.get(selected[0]).panels.has(id)) return { ok: false, error: 'Home view is unavailable.' };
    doc.querySelector('[data-heart-navigation-notice]')?.remove();
    const section = selected[0].closest('section[id]');
    section.scrollIntoView({ block: 'start' });
    const heading = selected[0].querySelector('h2');
    if (heading) { heading.tabIndex = -1; heading.focus({ preventScroll: true }); }
    const url = new URL(win.location.href);
    for (const key of ['heartView', 'heartBoardView', 'frostTab', 'frostBoard', 'frostView', 'frostPerson']) url.searchParams.delete(key);
    if (id !== 'overview') {
      url.searchParams.set('heartView', id);
      url.searchParams.set('heartBoardView', ['executive', 'markdown', 'history'].includes(boardView) ? boardView : 'executive');
    }
    url.hash = section.id;
    win.history.replaceState(null, '', url.href);
    select(selected[0], id, false);
    return { ok: true };
  }
  function load() {
    sync();
    const params = new URLSearchParams(win.location.search);
    if (win.SNFXAuthenticated === true && (params.get('heartView') === 'overview'
        || params.get('frostBoard') === 'openclaw-hearth-presentation-household-pulse')) {
      const result = open();
      if (!result.ok) {
        let notice = doc.querySelector('[data-heart-navigation-notice]');
        if (!notice) {
          notice = doc.createElement('p');
          notice.dataset.heartNavigationNotice = '';
          notice.setAttribute('role', 'status');
          (doc.getElementById('scroll-container') || doc.body).prepend(notice);
        }
        notice.textContent = result.error;
      }
    } else if (win.SNFXAuthenticated === true && entries.some(([id]) => id === params.get('heartView'))) {
      hosts()[0]?.closest('section[id]')?.scrollIntoView({ block: 'start' });
    }
  }
  return { load, reset, sync, open, navigate };
}

const heart = createHeartSections();
window.loadHeart = heart.load;
window.resetHeart = heart.reset;
window.openHeartSection = heart.open;
document.addEventListener('visibilitychange', heart.sync);
document.addEventListener('snfx-auth', () => {
  if (window.SNFXAuthenticated !== true) heart.reset();
});
window.addEventListener('online', heart.sync);
window.addEventListener('offline', heart.sync);
window.addEventListener('popstate', heart.navigate);
heart.load();
