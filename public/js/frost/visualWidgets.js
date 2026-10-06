const factories = {
  'routing-flow': 'mountFrostRoutingWidget',
  'curator-galaxy': 'mountFrostGalaxyWidget',
};

export function createVisualWidgets({ register, visible }) {
  const cards = new Map();
  let active = false;

  function stopCard(card) {
    card.controller?.abort();
    card.controller = null;
    card.view?.destroy();
    card.view = null;
    card.panel.classList.remove('is-visual-loaded');
    card.body.replaceChildren();
    card.status.hidden = false;
    card.refresh.hidden = false;
  }

  async function load(card) {
    stopCard(card);
    if (!active || document.hidden || !visible(card.panel)
        || (card.dialog && !card.dialog.open)) return;
    const controller = new AbortController();
    card.controller = controller;
    card.status.textContent = 'Loading visualization...';
    const timer = setTimeout(() => controller.abort(new Error('Visualization request timed out.')), 20000);
    try {
      const factory = window[factories[card.id]];
      if (typeof factory !== 'function') throw new Error('Visualization renderer is unavailable.');
      const host = document.createElement('div');
      card.body.appendChild(host);
      const view = await factory(host, controller.signal, () => load(card));
      if (card.controller !== controller || controller.signal.aborted) {
        view.destroy();
        controller.signal.throwIfAborted();
        return;
      }
      card.view = view;
      card.panel.classList.add('is-visual-loaded');
      card.status.hidden = true;
      card.refresh.hidden = true;
      card.status.textContent = 'Snapshot loaded. Refresh for current readings.';
    } catch (error) {
      if (card.controller !== controller) return;
      card.body.replaceChildren();
      card.status.textContent = 'Visualization unavailable: ' + (error.message || 'request failed') + ' Use Refresh to retry.';
      console.warn('[Frost] ' + card.id + ' visualization:', error);
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    add(item) {
      if (!factories[item.id] || cards.has(item.id)) return;
      const panel = document.createElement('section');
      panel.className = 'frost-cc-panel frost-cc-visual-widget';
      panel.dataset.widgetResizable = 'true';
      const title = document.createElement('h2');
      title.className = 'frost-cc-title';
      title.textContent = item.title;
      const body = document.createElement('div');
      body.className = 'frost-cc-visual-body';
      const status = document.createElement('p');
      status.className = 'frost-cc-empty-state';
      status.setAttribute('role', 'status');
      const refresh = document.createElement('button');
      refresh.type = 'button';
      refresh.className = 'frost-cc-visual-refresh';
      refresh.textContent = 'Refresh';
      refresh.setAttribute('aria-label', 'Refresh ' + item.title);
      const card = { id: item.id, panel, body, status, refresh, view: null, controller: null };
      refresh.addEventListener('click', () => load(card));
      if (item.id === 'routing-flow') {
        const summary = document.createElement('p');
        summary.className = 'frost-cc-routing-summary';
        summary.textContent = 'No active request. Open the flow for the full routing graph.';
        const open = document.createElement('button');
        open.type = 'button';
        open.className = 'frost-cc-visual-open';
        open.textContent = 'Open routing flow';
        const dialog = document.createElement('dialog');
        dialog.className = 'frost-cc-visual-dialog';
        dialog.setAttribute('aria-label', item.title);
        const dialogHead = document.createElement('header');
        const dialogTitle = document.createElement('h2');
        dialogTitle.textContent = item.title;
        const close = document.createElement('button');
        close.type = 'button';
        close.textContent = 'Close';
        close.setAttribute('aria-label', 'Close ' + item.title);
        dialogHead.append(dialogTitle, close);
        body.classList.add('frost-cc-visual-dialog-body');
        dialog.append(dialogHead, body, status, refresh);
        card.dialog = dialog;
        card.summary = summary;
        open.addEventListener('click', () => {
          if (!dialog.open) dialog.showModal();
          load(card);
        });
        close.addEventListener('click', () => dialog.close());
        dialog.addEventListener('close', () => stopCard(card));
        window.addEventListener('frost:request-path', event => {
          const detail = event.detail || {};
          const labels = Array.isArray(detail.path)
            ? detail.path.map(step => step.label || step.id).filter(Boolean)
            : [];
          summary.textContent = (detail.status ? detail.status.replace(/_/g, ' ') + ': ' : '')
            + (labels.length ? labels.join(' → ') : 'Routing request received.');
          open.textContent = detail.status === 'responding' ? 'Open live routing flow' : 'Open routing flow';
        });
        panel.append(title, summary, open, dialog);
      } else {
        panel.append(title, body, status, refresh);
      }
      cards.set(item.id, card);
      register(panel, item.id, item.defaultRail);
    },
    sync() {
      for (const card of cards.values()) {
        if (!active || document.hidden || !visible(card.panel)
            || (card.dialog && !card.dialog.open)) stopCard(card);
        else if (!card.controller) load(card);
      }
    },
    start() { active = true; this.sync(); },
    stop() {
      active = false;
      for (const card of cards.values()) {
        stopCard(card);
        if (card.dialog?.open) card.dialog.close();
      }
    },
  };
}
