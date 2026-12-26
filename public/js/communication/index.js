import { createCalendarWidget } from '../frost/calendarWidget.js?v=24';
import { createWidgetLayoutStore } from '../frost/widgetLayoutStore.js?v=24';
import { draftNavigatorRequest } from '../frost/navigatorWidget.js?v=35';

const mounted = new Map();
const navigation = new Map();
let generation = 0;
const factories = {
  history: async options => (await import('./history.js?v=5')).createHistoryView(options),
  contacts: async options => (await import('./contacts.js?v=11')).createContactsView(options),
  todo: async options => (await import('../frost/microsoftTodoWidget.js?v=12')).createMicrosoftTodoWidget(options),
  calls: async options => (await import('./calls.js?v=10')).createCallsView(options),
  messaging: async options => (await import('./messaging.js?v=4')).createMessagingView(options),
  email: async options => (await import('./mail.js?v=13')).createMailView(options),
};

function propose(text) {
  const input = document.querySelector('.frost-input');
  if (!draftNavigatorRequest(input, text)) return false;
  document.querySelector('.frost-panel')?.classList.add('open');
  input.dispatchEvent(new Event('input', { bubbles: true }));
  input.scrollIntoView({ block: 'center' });
  return true;
}

async function configuredView(options, state, widgetId, field, create) {
  const wrapper = document.createElement('section');
  const notice = document.createElement('p');
  notice.setAttribute('role', 'status');
  const store = createWidgetLayoutStore({
    fetchImpl: options.fetch,
    csrfToken: () => window.snfxCsrfToken?.() || window.snfxRefreshCsrfToken?.(),
    onStatus: status => {
      notice.textContent = ['error', 'conflict'].includes(status.state) ? status.message : '';
    },
  });
  let saveQueue = Promise.resolve();
  const view = await create({ ...options,
    onConfig: config => {
      const savedConfig = JSON.parse(JSON.stringify(config));
      const save = saveQueue.then(async () => {
        if (state.cancelled) return false;
        try {
          const current = await store.load();
          if (state.cancelled || current.cancelled || current.signedOut) return false;
          if (current.conflict || current.needsSave || current.unavailable || current.offline) {
            notice.textContent = 'Settings have not been synchronized. Resolve the saved widget layout before saving these changes.';
            return false;
          }
          const layout = current.layout || { columns: { left: 1, right: 1 }, widgets: {} };
          if (widgetId === 'contacts') layout.contacts = savedConfig;
          else layout.widgets[widgetId] = { rail: 'right', column: 0, order: 0, minimized: false, removed: false,
            ...layout.widgets[widgetId], [field]: savedConfig };
          if (await store.save(layout) && !state.cancelled) {
            window.dispatchEvent(new CustomEvent('snfx:communication-config', { detail: { widgetId, source: view } }));
            return true;
          }
        } catch (error) {
          if (!state.cancelled) notice.textContent = 'Settings were not synchronized: ' + error.message;
        }
        return false;
      });
      saveQueue = save.catch(() => false);
      return save;
    },
  });
  wrapper.append(notice, view.element);
  const saved = await store.load();
  if (state.cancelled) { view.destroy?.(); store.reset(); return null; }
  const savedConfig = widgetId === 'contacts' ? saved.layout?.contacts : saved.layout?.widgets?.[widgetId]?.[field];
  if (savedConfig) view.configure(savedConfig);
  const reconcile = async event => {
    if (event.detail?.widgetId !== widgetId || event.detail.source === view) return;
    const current = await store.load();
    if (state.cancelled || current.cancelled || current.conflict || current.needsSave || current.offline || current.unavailable) return;
    const config = widgetId === 'contacts' ? current.layout?.contacts : current.layout?.widgets?.[widgetId]?.[field];
    if (config && view.configure(config) === false) {
      notice.textContent = 'Another surface changed these settings. Finish your current draft, then reload to apply them.';
    }
  };
  window.addEventListener('snfx:communication-config', reconcile);
  return { ...view, element: wrapper, clear() {
    window.removeEventListener('snfx:communication-config', reconcile);
    store.reset(); view.clear(); view.destroy?.();
  } };
}

function calendarView(options, state) {
  return configuredView({ ...options, endpoint: '/api/communication/calendar',
    conversation: () => options.conversation()?.id || '' }, state, 'calendar', 'calendar', createCalendarWidget);
}

function taskView(options, state) {
  return configuredView({ ...options, endpoint: '/api/communication/todo' },
    state, 'microsoft-todo', 'todo', factories.todo);
}
function contactsView(options, state) {
  return configuredView(options, state, 'contacts', 'contacts', factories.contacts);
}

function mountNavigation(host, sections) {
  const reports = host.querySelector('[data-communication-reports]') || document.createElement('div');
  reports.setAttribute('data-communication-reports', '');
  const console = document.createElement('div');
  console.className = 'kmt-console communication-console';
  const strip = document.createElement('div');
  strip.className = 'kmt-tabstrip';
  strip.setAttribute('role', 'tablist');
  strip.setAttribute('aria-label', 'Communication sections');
  console.append(strip);
  const entries = [{ template: 'communication-reports', label: 'Daily Brief & Tasks' }, ...sections];
  const panels = new Map(), buttons = new Map(), abort = new AbortController();
  for (const entry of entries) {
    const key = entry.template.replace('communication-', '');
    const button = document.createElement('button');
    button.className = 'kmt-tab'; button.type = 'button'; button.textContent = entry.label;
    button.id = host.id + '-tab-' + key;
    button.setAttribute('role', 'tab');
    button.setAttribute('aria-controls', host.id + '-panel-' + key);
    const panel = document.createElement('div');
    panel.id = host.id + '-panel-' + key;
    panel.className = 'communication-panel';
    panel.setAttribute('role', 'tabpanel');
    panel.setAttribute('aria-labelledby', button.id);
    panel.setAttribute('data-communication-panel', key);
    if (key === 'reports') panel.append(reports);
    else {
      const body = document.createElement('div');
      body.className = 'custom-body--' + entry.template;
      panel.append(body);
    }
    strip.append(button); console.append(panel);
    panels.set(key, panel); buttons.set(key, button);
  }
  const select = key => {
    if (!panels.has(key)) return false;
    host.dataset.communicationView = key;
    for (const [name, panel] of panels) {
      const active = name === key, button = buttons.get(name);
      panel.hidden = !active;
      button.setAttribute('aria-selected', String(active));
      button.classList.toggle('is-active', active);
      button.tabIndex = active ? 0 : -1;
      for (const [body, state] of mounted) {
        if (active && panel.contains(body)) state.view?.start();
      }
    }
    window.ScrollTrigger?.refresh();
    return true;
  };
  const keys = [...buttons.keys()];
  keys.forEach((key, index) => {
    const button = buttons.get(key);
    button.addEventListener('click', () => select(key), { signal: abort.signal });
    button.addEventListener('keydown', event => {
      if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
      event.preventDefault();
      const next = event.key === 'Home' ? 0 : event.key === 'End' ? keys.length - 1
        : (index + (event.key === 'ArrowRight' ? 1 : -1) + keys.length) % keys.length;
      select(keys[next]); buttons.get(keys[next]).focus();
    }, { signal: abort.signal });
  });
  host.replaceChildren(console);
  navigation.set(host, { select, abort });
  select(panels.has(host.dataset.communicationView) ? host.dataset.communicationView : 'reports');
}

export function showCommunicationView(host, key) {
  return navigation.get(host)?.select(key) || false;
}

function prepareTaskDraft(draft) {
  for (const [host, state] of mounted) {
    if (state.type !== 'todo' || !state.view || state.cancelled) continue;
    for (const root of navigation.keys()) {
      if (root.contains(host)) showCommunicationView(root, 'todo');
    }
    if (!host.closest('[data-communication-panel]')) state.view.start();
    const result = state.view.prepareTaskDraft(draft);
    if (result.ok) host.scrollIntoView({ behavior: 'smooth', block: 'center' });
    else throw new Error(result.error || 'Finish the existing To Do draft before opening another.');
    return result;
  }
  throw new Error('The To Do section is unavailable. Enable it in the Site Editor to review this task.');
}

export function clearCommunicationSections() {
  generation++;
  for (const entry of navigation.values()) entry.abort.abort();
  navigation.clear();
  for (const [host, state] of mounted) {
    state.cancelled = true; state.abort.abort(); state.observer?.disconnect();
    state.view?.stop(); state.view?.clear(); state.view?.destroy?.();
    host.replaceChildren();
  }
  mounted.clear();
}

export function mountCommunicationSections({ authenticated, enabled, fetch: fetchImpl } = {}) {
  if (!authenticated || !enabled) { clearCommunicationSections(); return; }
  for (const host of document.querySelectorAll('.custom-body--communication')) {
    if (navigation.has(host)) continue;
    const page = window._snfxSections?.find(section => section.id + '-body' === host.id);
    mountNavigation(host, page?.communicationSections || window.SNFXCommunication.sections.slice(1));
  }
  const token = generation;
  for (const section of window.SNFXCommunication.sections) {
    if (section.template === 'communication') continue;
    for (const host of document.querySelectorAll('.custom-body--' + section.template)) {
      if (mounted.has(host)) continue;
      const state = { cancelled: false, abort: new AbortController(), view: null };
      mounted.set(host, state);
      host.classList.add('communication-surface');
      const status = document.createElement('p');
      status.textContent = `Loading ${section.label}...`; status.setAttribute('role', 'status');
      host.replaceChildren(status);
      const type = section.template.replace('communication-', '');
      state.type = type;
      const options = { surface: 'page', fetch: fetchImpl, propose,
        ...(type === 'calls' ? { historyEndpoint: '/api/communication/calls/history' } : {}),
        ...(document.querySelector('.custom-body--communication-todo') ? { onCreateTodo: prepareTaskDraft } : {}),
        conversation: () => window._frostNavigatorConversation?.() || { id: '' } };
      const create = type === 'calendar' ? calendarView : type === 'todo' ? taskView : type === 'contacts' ? contactsView : factories[type];
      Promise.resolve().then(() => create(options, state)).then(view => {
        if (!view) return;
        if (state.cancelled || token !== generation || !host.isConnected) { view.clear(); view.destroy?.(); return; }
        state.view = view; host.replaceChildren(view.element);
        window.addEventListener('snfx:native-conversation-changed', () => view.conversationChanged?.(),
          { signal: state.abort.signal });
        const panel = host.closest('[data-communication-panel]');
        if (panel) {
          if (!panel.hidden) view.start();
        } else if (typeof IntersectionObserver === 'function') {
          state.observer = new IntersectionObserver(entries => {
            if (entries.some(entry => entry.isIntersecting)) {
              view.start();
              state.observer.disconnect();
            }
          }, { rootMargin: '200px' });
          state.observer.observe(host);
        } else view.start();
      }).catch(error => {
        if (!state.cancelled && token === generation) {
          console.warn('[Communication] Section unavailable:', type, error);
          status.textContent = section.label + ' could not be loaded: ' + error.message;
        }
      });
    }
  }
}
