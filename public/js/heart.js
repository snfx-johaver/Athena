import { createHomeAssistantWidget } from './frost/homeAssistantWidget.js?v=6';
import { createHomeAutomationHeart } from './frost/homeAutomationHeart.js?v=12';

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
        view = create();
        host.replaceChildren(view.element);
        mounted.set(host, view);
      }
      if (doc.hidden || win.navigator.onLine === false) view.stop();
      else view.start();
    }
  }
  function open() {
    if (win.SNFXAuthenticated !== true) return { ok: false, error: 'Sign in to open Home.' };
    if (win.SNFXProductModules?.['home-automation']?.enabled === false) {
      return { ok: false, error: 'Home Automation is disabled. Enable it in Admin Modules to open Home.' };
    }
    const selected = hosts();
    if (selected.length !== 1) {
      return { ok: false, error: 'Home section is unavailable or ambiguous. Add one visible Home template in Site Content > Pages & Order.' };
    }
    sync();
    doc.querySelector('[data-heart-navigation-notice]')?.remove();
    const section = selected[0].closest('section[id]');
    section.scrollIntoView({ block: 'start' });
    const heading = selected[0].querySelector('h2');
    if (heading) { heading.tabIndex = -1; heading.focus({ preventScroll: true }); }
    const url = new URL(win.location.href);
    for (const key of ['heartView', 'frostTab', 'frostBoard', 'frostView', 'frostPerson']) url.searchParams.delete(key);
    url.hash = section.id;
    win.history.replaceState(null, '', url.href);
    return { ok: true };
  }
  function load() {
    sync();
    const params = new URLSearchParams(win.location.search);
    if (win.SNFXAuthenticated === true && (params.has('heartView')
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
    }
  }
  return { load, reset, sync, open };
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
heart.load();
