import { validFloatingWidget } from './floatingWidgets.js?v=8';
import './calendarConfig.js?v=5';
import './todoConfig.js?v=1';
import './homeAutomationConfig.js?v=1';
import '../communication/contactsConfig.js?v=2';
const endpoint = '/api/frost/widgets/layout';
const cachePrefix = 'frost-widget-account-v1:';
const clone = value => JSON.parse(JSON.stringify(value));
const same = (a, b) => {
  if (!a || !b) return a === b;
  const ids = Object.keys(a.widgets);
  return a.columns.left === b.columns.left && a.columns.right === b.columns.right
    && ids.length === Object.keys(b.widgets).length && ids.every(id => b.widgets[id]
      && ['rail', 'column', 'order', 'minimized', 'removed', 'span', 'height'].every(key => a.widgets[id][key] === b.widgets[id][key])
      && JSON.stringify(a.widgets[id].floating) === JSON.stringify(b.widgets[id].floating)
      && JSON.stringify(a.widgets[id].homeAutomation) === JSON.stringify(b.widgets[id].homeAutomation))
    && JSON.stringify(a.widgets.calendar?.calendar) === JSON.stringify(b.widgets.calendar?.calendar)
    && JSON.stringify(a.widgets['microsoft-todo']?.todo) === JSON.stringify(b.widgets['microsoft-todo']?.todo)
    && JSON.stringify(a.contacts) === JSON.stringify(b.contacts)
    && JSON.stringify(a.savedLayouts || []) === JSON.stringify(b.savedLayouts || [])
    && (a.activeLayoutId || 'preset:balanced') === (b.activeLayoutId || 'preset:balanced');
};
const scopeValid = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);

export function pulseWidgetLayout(widgets) {
  const result = {};
  for (const [storedId, entry] of Object.entries(widgets)) {
    const id = ['site', 'service'].includes(storedId) ? 'pulse' : storedId;
    if (storedId !== id && Object.hasOwn(widgets, id)) continue;
    if (!Object.hasOwn(result, id)) result[id] = entry;
  }
  return result;
}

export function validWidgetLayout(layout) {
  if (!layout || !layout.columns || !layout.widgets || Array.isArray(layout.widgets)) return false;
  if (!['left', 'right'].every(side => Number.isInteger(layout.columns[side])
      && layout.columns[side] >= 1 && layout.columns[side] <= 6)) return false;
  return typeof layout.widgets === 'object' && Object.entries(layout.widgets).every(([id, entry]) =>
    entry && ['left', 'right'].includes(entry.rail)
    && Number.isInteger(entry.column) && entry.column >= 0 && entry.column <= 5
    && Number.isInteger(entry.order) && entry.order >= 0 && entry.order <= 1000
    && typeof entry.minimized === 'boolean' && typeof entry.removed === 'boolean'
    && (entry.floating === undefined || validFloatingWidget(entry.floating))
    && (entry.span === undefined || [1, 2, 3, 4, 5, 6, 'full'].includes(entry.span))
    && (entry.height === undefined || Number.isInteger(entry.height) && entry.height >= 120 && entry.height <= 1200)
    && (entry.calendar === undefined || id === 'calendar' && validCalendarSettings(entry.calendar))
    && (entry.todo === undefined || id === 'microsoft-todo' && validTodoSettings(entry.todo))
    && (entry.homeAutomation === undefined || validHomeAutomationSettings(id, entry.homeAutomation)))
    && (layout.contacts === undefined || validContactsSettings(layout.contacts))
    && (layout.savedLayouts === undefined || Array.isArray(layout.savedLayouts)
      && layout.savedLayouts.length <= 20 && layout.savedLayouts.every(saved =>
        saved && typeof saved.id === 'string' && /^saved-[a-f0-9-]{36}$/.test(saved.id)
        && typeof saved.name === 'string' && saved.name.trim().length > 0 && saved.name.length <= 48
        && typeof saved.subtitle === 'string' && saved.subtitle.length <= 120
        && validWidgetLayout({ columns: saved.columns, widgets: saved.widgets })))
    && (layout.activeLayoutId === undefined || typeof layout.activeLayoutId === 'string'
      && (['custom', 'preset:balanced', 'preset:focus', 'preset:wide'].includes(layout.activeLayoutId)
        || layout.savedLayouts?.some(saved => saved.id === layout.activeLayoutId)));
}

function validCalendarSettings(value) {
  try { window.FrostCalendarConfig.validateCalendarConfig(value); return true; } catch { return false; }
}
function validTodoSettings(value) {
  try { window.FrostTodoConfig.validateTodoConfig(value); return true; } catch { return false; }
}
function validContactsSettings(value) {
  try { globalThis.CommunicationContactsConfig.validateContactsConfig(value); return true; } catch { return false; }
}
function validHomeAutomationSettings(id, value) {
  const config = globalThis.FrostHomeAutomationConfig;
  try { return Boolean(config.KINDS[id] && config.validatePresentation(value)); } catch { return false; }
}

export function createWidgetLayoutStore({
  fetchImpl = (...args) => fetch(...args),
  storage,
  csrfToken = () => '',
  onStatus = () => {},
  timeoutMs = 8000,
} = {}) {
  let accountScope = null;
  let revision = null;
  let pending = null;
  let flight = null;
  let conflict = false;
  let generation = 0;
  const requests = new Set();

  function notify(state, message) {
    onStatus({ state, message });
  }

  function readCache(scope) {
    try {
      const value = JSON.parse(storage?.getItem(cachePrefix + scope) || 'null');
      if (value === null) return null;
      if (!Number.isInteger(value.revision) || value.revision < 0 || !validWidgetLayout(value.layout)
          || typeof value.pending !== 'boolean') throw new Error('Invalid widget recovery copy');
      return value;
    } catch (error) {
      console.warn('[Frost] Widget recovery copy could not be read:', error);
      return null;
    }
  }

  function cache(layout, unsaved) {
    if (!accountScope || revision === null) return;
    try {
      storage?.setItem(cachePrefix + accountScope, JSON.stringify({ revision, layout, pending: unsaved }));
    } catch (error) {
      console.warn('[Frost] Local widget recovery copy could not be saved:', error);
    }
  }

  async function request(url, options = {}) {
    const controller = new AbortController();
    requests.add(controller);
    let timer;
    try {
      return await Promise.race([
        (async () => {
          const response = await fetchImpl(url, {
            cache: 'no-store', credentials: 'same-origin', ...options, signal: controller.signal,
          });
          const data = await response.json();
          if (!response.ok) {
            const error = new Error(data.error || `Widget settings HTTP ${response.status}`);
            error.status = response.status;
            error.code = data.code;
            error.revision = data.revision;
            throw error;
          }
          return data;
        })(),
        new Promise((_, reject) => {
          timer = setTimeout(() => {
            controller.abort();
            reject(new Error('Widget settings request timed out; saving was not confirmed.'));
          }, timeoutMs);
        }),
      ]);
    } finally {
      clearTimeout(timer);
      requests.delete(controller);
    }
  }

  function reset() {
    generation += 1;
    for (const controller of requests) controller.abort();
    accountScope = null;
    revision = null;
    pending = null;
    flight = null;
    conflict = false;
  }

  async function load({ discardRecovery = false } = {}) {
    let token = generation;
    const memoryRecovery = pending && accountScope
      ? { accountScope, revision, layout: clone(pending), pending: true } : null;
    notify('loading', 'Loading widget settings from your account...');
    let scope;
    try {
      const auth = await request('/api/auth/check');
      if (token !== generation) return { cancelled: true };
      if (!auth.authenticated) {
        reset();
        notify('signed-out', 'Sign in to load and save widget settings.');
        return { signedOut: true };
      }
      scope = scopeValid(auth.accountScope) ? auth.accountScope : null;
      if (accountScope && scope && accountScope !== scope) {
        reset();
        token = generation;
        notify('account-changed', 'Loading the newly signed-in account.');
      }
      const data = await request(endpoint);
      if (token !== generation) return { cancelled: true };
      if (!scopeValid(data.accountScope) || !Number.isInteger(data.revision) || data.revision < 0
          || (data.layout === null) !== (data.revision === 0)
          || (data.layout !== null && !validWidgetLayout(data.layout))) throw new Error('Invalid account widget settings response');
      if ((accountScope && accountScope !== data.accountScope) || (scope && scope !== data.accountScope)) {
        reset();
        token = generation;
        notify('account-changed', 'Loading the newly signed-in account.');
      }
      accountScope = data.accountScope;
      revision = data.revision;
      conflict = false;
      pending = null;
      const recovery = memoryRecovery?.accountScope === accountScope ? memoryRecovery : readCache(accountScope);
      if (discardRecovery && recovery?.pending) {
        try {
          storage?.setItem(cachePrefix + accountScope + ':conflict', JSON.stringify(recovery));
          if (data.layout) cache(data.layout, false);
        } catch (error) {
          console.warn('[Frost] Rejected widget recovery copy could not be archived:', error);
        }
      }
      if (!discardRecovery && recovery?.pending && !same(recovery.layout, data.layout)) {
        if (recovery.revision !== revision) {
          conflict = true;
          pending = clone(recovery.layout);
          notify('conflict', 'A newer account layout exists. Your unsaved recovery copy is retained; reload the saved layout to continue.');
          return { layout: recovery.layout, conflict: true };
        }
        notify('loaded', 'Restored your unsaved recovery copy. Saving it to your account...');
        return { layout: recovery.layout, needsSave: true };
      }
      if (data.layout && (!recovery?.pending || same(recovery.layout, data.layout))) cache(data.layout, false);
      notify('loaded', 'Widget settings restored from your account.');
      return { layout: data.layout };
    } catch (error) {
      if (token !== generation) return { cancelled: true };
      console.warn('[Frost] Account widget settings could not be loaded:', error);
      if (error.status === 401) {
        reset();
        notify('signed-out', error.message);
        return { signedOut: true };
      }
      const recovery = scope && (memoryRecovery?.accountScope === scope ? memoryRecovery : readCache(scope));
      if (recovery && error.status !== 401 && error.status !== 403) {
        accountScope = scope;
        revision = recovery.revision;
        pending = recovery.pending ? clone(recovery.layout) : null;
        notify('error', 'Using your local recovery copy. Account settings are unavailable; changes are not confirmed saved.');
        return { layout: recovery.layout, offline: true };
      }
      notify('error', error.message + ' Your existing browser layout has been kept. Retry to enable account saving.');
      return { unavailable: true };
    }
  }

  function save(layout) {
    if (!validWidgetLayout(layout)) throw new Error('Invalid widget layout');
    pending = clone(layout);
    cache(pending, true);
    if (conflict || revision === null || !accountScope) {
      notify(conflict ? 'conflict' : 'error', 'Widget settings are not saved. Load your account layout before saving.');
      return Promise.resolve(false);
    }
    if (flight) return flight;
    const token = generation;
    const task = Promise.resolve().then(async () => {
      while (pending && token === generation) {
        const layoutToSave = pending;
        pending = null;
        notify('saving', 'Saving widget settings to your account...');
        try {
          const csrf = await Promise.resolve(csrfToken());
          if (!csrf) throw new Error('The session security token is unavailable. Refresh or sign in again before saving.');
          const result = await request(endpoint, {
            method: 'PUT', keepalive: true,
            headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf },
            body: JSON.stringify({ expectedAccountScope: accountScope, revision, layout: layoutToSave }),
          });
          if (token !== generation) return false;
          if (result.accountScope !== accountScope || result.revision !== revision + 1) {
            throw new Error('The widget save acknowledgement did not match this account and revision.');
          }
          revision = result.revision;
          cache(pending || layoutToSave, Boolean(pending));
        } catch (error) {
          if (token !== generation) return false;
          console.warn('[Frost] Widget settings were not confirmed saved:', error);
          if (error.code === 'WIDGET_ACCOUNT_CHANGED' || error.status === 401) {
            reset();
            notify('signed-out', 'The signed-in account changed or expired. Reload its widget settings.');
            return false;
          }
          pending = pending || layoutToSave;
          conflict = error.status === 409;
          cache(pending, true);
          notify(conflict ? 'conflict' : 'error', error.message);
          return false;
        }
      }
      if (token === generation) notify('saved', 'Widget settings saved to your account.');
      return token === generation;
    });
    flight = task;
    task.finally(() => { if (flight === task) flight = null; });
    return task;
  }

  return {
    load, save, reset,
    get accountScope() { return accountScope; },
    get dirty() { return Boolean(pending || flight); },
  };
}
