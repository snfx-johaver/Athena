// Keep the opaque frame's CORS response separate from a previously cached page response.
import { widgetIcon } from './widgetIcons.js?v=7&context=calendar';

// The third-party renderer's cache is private to this frame, never browser storage.
const cache = new Map();
Object.defineProperty(window, 'localStorage', { value: {
  getItem: key => cache.get(key) ?? null, setItem: (key, value) => cache.set(String(key), String(value)),
  removeItem: key => cache.delete(key), clear: () => cache.clear(),
  key: index => [...cache.keys()][index] ?? null, get length() { return cache.size; },
} });
const iconNames = { 'chevron-left': 'previous', 'chevron-right': 'next', 'chevron-down': 'down',
  pencil: 'edit', 'calendar-plus': 'plus', 'calendar-today': 'calendar', 'calendar-month': 'calendar',
  'calendar-week': 'calendar', 'calendar-clock': 'clock', 'format-list-bulleted': 'todo',
  'view-column': 'grid', 'view-grid': 'grid', 'fullscreen': 'expand', 'magnify': 'search',
  'map-marker': 'pin', 'map-marker-outline': 'pin', 'clock-outline': 'clock', 'text': 'info',
  'content-copy': 'info', 'dots-vertical': 'grip', 'close': 'close', 'refresh': 'refresh' };
class CalendarIcon extends HTMLElement {
  static get observedAttributes() { return ['icon']; }
  set icon(value) {
    this._icon = value;
    const name = String(value).replace(/^mdi:/, '');
    const svg = widgetIcon(iconNames[name] || name.replace(/-outline$/, ''), document);
    svg.setAttribute('width', '20'); svg.setAttribute('height', '20');
    this.style.display = 'inline-flex'; this.style.width = '20px'; this.style.height = '20px';
    this.replaceChildren(svg);
  }
  get icon() { return this._icon; }
  attributeChangedCallback(_key, _old, value) { this.icon = value; }
}
customElements.define('ha-icon', CalendarIcon);
customElements.define('ha-ripple', class extends HTMLElement {});
customElements.define('ha-card', class extends HTMLElement {});
await import('/vendor/calendar-card-pro/calendar-card-pro.js?v=10');

const host = document.getElementById('calendar');
let card = null, hass = null, sequence = 0;
const pending = new Map();
const dialogs = new Set();
const bridge = new MessageChannel();
const send = (type, values = {}) => bridge.port1.postMessage({ type, ...values });
function cancelPending() {
  for (const { reject, timer } of pending.values()) {
    clearTimeout(timer);
    reject(new DOMException('Calendar view closed.', 'AbortError'));
  }
  pending.clear(); cache.clear();
}
function closeDialogs() { for (const dialog of dialogs) dialog.closeDialog?.(); dialogs.clear(); }
function reset() { closeDialogs(); card?.remove(); card = null; cancelPending(); host.replaceChildren(); }
function applyTheme(data) {
  const tokens = { '--accent': '--primary-color', '--text': '--primary-text-color',
    '--text-muted': '--secondary-text-color', '--border': '--divider-color',
    '--card-bg': '--ha-card-background', '--surface-control': '--secondary-background-color',
    '--font-mono': '--ha-font-family-body', '--focus-ring': '--calendar-focus' };
  for (const [source, target] of Object.entries(tokens)) {
    const value = data.colors?.[source];
    if (typeof value === 'string' && value.length < 500) document.documentElement.style.setProperty(target, value);
  }
  document.documentElement.style.colorScheme = data.dark ? 'dark' : 'light';
  if (hass) { hass = { ...hass, themes: { darkMode: data.dark, themes: {} } }; if (card) card.hass = hass; }
}
function configure(data) {
  reset();
  if (!data.config?.entities?.length) { host.textContent = 'Choose calendars in Settings.'; return; }
  const available = new Set(data.calendars.map(calendar => calendar.entityId));
  const selected = data.config.entities.filter(entry => available.has(typeof entry === 'string' ? entry : entry.entity));
  if (!selected.length) { host.textContent = 'Selected calendars are unavailable. Refresh to retry discovery.'; return; }
  const states = Object.fromEntries(data.calendars.map(calendar => [calendar.entityId, {
    entity_id: calendar.entityId, state: 'off', attributes: { friendly_name: calendar.name, supported_features: 0 },
    last_changed: new Date().toISOString(), last_updated: new Date().toISOString(),
  }]));
  hass = {
    states, language: data.language, locale: { language: data.language, time_format: data.clockFormat === '12' ? '12' : '24',
      date_format: 'language', number_format: 'language', first_weekday: 'monday' },
    config: { time_zone: data.timeZone, country: null, unit_system: { temperature: '°C', length: 'km' } },
    themes: { darkMode: document.documentElement.style.colorScheme === 'dark', themes: {} },
    user: { id: 'frost-frame', is_admin: false }, localize: () => undefined,
    callApi(method, path) {
      const url = new URL(path, 'https://calendar.invalid/');
      const id = /^\/calendars\/(calendar\.frost_[a-f0-9]{24})$/.exec(url.pathname)?.[1];
      if (method !== 'GET' || !id) return Promise.reject(new Error('Unsupported calendar read.'));
      return new Promise((resolve, reject) => {
        const requestId = ++sequence;
        const timer = setTimeout(() => { pending.delete(requestId); reject(new Error('Calendar read timed out.')); }, 30000);
        pending.set(requestId, { resolve, reject, timer });
        send('read', { requestId, entityId: id, start: url.searchParams.get('start'), end: url.searchParams.get('end') });
      });
    },
    async callWS(message) {
      if (message.type === 'config/entity_registry/list') return data.calendars.map(calendar => ({
        entity_id: calendar.entityId, options: { calendar: { color: calendar.color || 'var(--primary-color)' } },
      }));
      if (message.type === 'config/entity_registry/get') return { entity_id: message.entity_id, platform: 'frost-m365' };
      throw new Error('Use the assistant for calendar changes and native approvals.');
    },
    hassUrl: () => location.origin,
  };
  const { agentId, googleAgentId, googleAccount, sources, accountIds, ...config } = data.config;
  const colors = new Map(data.calendars.map(calendar => [calendar.entityId, calendar.color]));
  const entities = selected.map(value => {
    const entry = typeof value === 'string' ? { entity: value } : { ...value };
    delete entry.label;
    return { ...entry, accent_color: entry.color || colors.get(entry.entity) || entry.accent_color
      || config.accent_color || 'var(--primary-color)' };
  });
  card = document.createElement('calendar-card-pro');
  card.setConfig({ ...config, entities, type: 'custom:calendar-card-pro', title: '',
    allow_event_edit: false, allow_event_delete: false,
    event_tap_action: { action: 'details' }, event_hold_action: { action: 'details' },
    day_tap_action: { action: 'none' }, tap_action: { action: 'expand' }, hold_action: { action: 'none' },
  });
  card.hass = hass;
  host.append(card);
  const configuredCard = card;
  card.updateComplete.then(() => {
    if (card === configuredCard) send('configured', { configurationId: data.configurationId });
  });
}
document.addEventListener('show-dialog', async event => {
  const detail = event.detail;
  if (!detail || !/^calendar-card-pro-/.test(detail.dialogTag)) return;
  event.stopPropagation();
  try {
    await detail.dialogImport?.();
    const dialog = document.createElement(detail.dialogTag);
    dialog.hass = hass;
    dialog.addEventListener('dialog-closed', () => { dialogs.delete(dialog); dialog.remove(); }, { once: true });
    dialogs.add(dialog); document.body.append(dialog);
    dialog.showDialog(detail.dialogParams);
    const params = detail.dialogParams;
    if (params.mode === 'event' && params.entry?.uid) send('selected', {
      calendarId: params.calendarId, eventId: params.entry.uid,
    });
  } catch { send('error'); }
});
document.addEventListener('hass-action', event => {
  event.preventDefault(); event.stopPropagation(); send('draft');
});
document.addEventListener('click', event => {
  const link = event.composedPath().find(node => node instanceof HTMLAnchorElement);
  if (link) { event.preventDefault(); event.stopPropagation(); }
}, true);
bridge.port1.onmessage = ({ data }) => {
  try {
    if (data.type === 'configure') configure(data);
    else if (data.type === 'theme') applyTheme(data);
    else if (data.type === 'reset') reset();
    else if (data.type === 'result') {
      const request = pending.get(data.requestId);
      if (!request) return;
      pending.delete(data.requestId); clearTimeout(request.timer);
      if (data.error) request.reject(new Error(data.error)); else request.resolve(data.events);
    } else if (data.type === 'refresh') {
      cache.clear();
      card?.refreshEvents();
    } else if (data.type === 'command') {
      const direction = data.action === 'previous' ? -1 : data.action === 'next' ? 1 : 0;
      if (direction) {
        const buttons = [...(card?.shadowRoot?.querySelectorAll('.date-navigation-segment') || [])];
        const button = direction < 0 ? buttons[0] : buttons.at(-1);
        if (!button) throw new Error('Calendar paging unavailable.');
        button.click();
      }
    }
  } catch { send('error'); }
};
window.addEventListener('pagehide', () => { reset(); bridge.port1.close(); });
const nonce = location.hash.slice(1);
if (parent !== window && /^[a-f0-9]{32}$/.test(nonce)) {
  parent.postMessage({ channel: 'frost-calendar', nonce }, new URL(location.href).origin, [bridge.port2]);
}
