import { createCalendarWidget } from '../frost/calendarWidget.js?v=7';
import { createWidgetLayoutStore } from '../frost/widgetLayoutStore.js?v=18';
import { draftNavigatorRequest } from '../frost/navigatorWidget.js?v=23';

const mounted = new Map();
let generation = 0;
const factories = {
  contacts: async options => (await import('./contacts.js?v=1')).createContactsView(options),
  todo: async options => (await import('../frost/microsoftTodoWidget.js?v=6')).createMicrosoftTodoWidget(options),
  calls: async options => (await import('./calls.js?v=1')).createCallsView(options),
  messaging: async options => (await import('./messaging.js?v=1')).createMessagingView(options),
  email: async options => (await import('./mail.js?v=1')).createMailView(options),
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
  const view = await create({ ...options,
    onConfig: async config => {
      try {
        const current = await store.load();
        if (state.cancelled || current.cancelled || current.signedOut) return;
        if (current.conflict || current.needsSave || current.unavailable || current.offline) {
          notice.textContent = 'Settings have not been synchronized. Resolve the saved widget layout before saving these changes.';
          return;
        }
        const layout = current.layout || { columns: { left: 1, right: 1 }, widgets: {} };
        layout.widgets[widgetId] = { rail: 'right', column: 0, order: 0, minimized: false, removed: false,
          ...layout.widgets[widgetId], [field]: config };
        if (await store.save(layout)) {
          window.dispatchEvent(new CustomEvent('snfx:communication-config', { detail: { widgetId, source: view } }));
        }
      } catch (error) {
        if (!state.cancelled) notice.textContent = 'Settings were not synchronized: ' + error.message;
      }
    },
  });
  wrapper.append(notice, view.element);
  const saved = await store.load();
  if (state.cancelled) { view.destroy?.(); store.reset(); return null; }
  if (saved.layout?.widgets?.[widgetId]?.[field]) view.configure(saved.layout.widgets[widgetId][field]);
  const reconcile = async event => {
    if (event.detail?.widgetId !== widgetId || event.detail.source === view) return;
    const current = await store.load();
    if (state.cancelled || current.cancelled || current.conflict || current.needsSave || current.offline || current.unavailable) return;
    const config = current.layout?.widgets?.[widgetId]?.[field];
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

function prepareTaskDraft(draft) {
  for (const [host, state] of mounted) {
    if (state.type !== 'todo' || !state.view || state.cancelled) continue;
    state.view.start();
    const result = state.view.prepareTaskDraft(draft);
    if (result.ok) host.scrollIntoView({ behavior: 'smooth', block: 'center' });
    else throw new Error(result.error || 'Finish the existing To Do draft before opening another.');
    return result;
  }
  throw new Error('The To Do section is unavailable. Enable it in the Site Editor to review this task.');
}

export function clearCommunicationSections() {
  generation++;
  for (const [host, state] of mounted) {
    state.cancelled = true; state.abort.abort(); state.observer?.disconnect();
    state.view?.stop(); state.view?.clear(); state.view?.destroy?.();
    host.replaceChildren();
  }
  mounted.clear();
}

export function mountCommunicationSections({ authenticated, enabled, fetch: fetchImpl } = {}) {
  if (!authenticated || !enabled) { clearCommunicationSections(); return; }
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
      const create = type === 'calendar' ? calendarView : type === 'todo' ? taskView : factories[type];
      Promise.resolve().then(() => create(options, state)).then(view => {
        if (!view) return;
        if (state.cancelled || token !== generation || !host.isConnected) { view.clear(); view.destroy?.(); return; }
        state.view = view; host.replaceChildren(view.element);
        if (typeof IntersectionObserver === 'function') {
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
