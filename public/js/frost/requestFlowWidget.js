const ICONS = Object.freeze({
  user: '\u25ce',
  frost: '\u2726',
  search: '\u2315',
  searxng: '\u2315',
  mcp: '\u2699',
  browser: '\u25c9',
  openclaw: '\u2727',
  agent: '\u25c7',
  homeassistant: '\u2302',
  local: '\u25c8',
  ollama: '\u25c8',
  response: '\u2713',
});

function iconFor(id) {
  const value = String(id || '').toLowerCase();
  for (const [key, icon] of Object.entries(ICONS)) {
    if (value.includes(key)) return icon;
  }
  return '\u2022';
}

function statusLabel(detail) {
  const status = String(detail?.status || 'ready').replace(/[_-]+/g, ' ');
  return status.charAt(0).toUpperCase() + status.slice(1);
}

function durationLabel(value) {
  const milliseconds = Number(value);
  if (!Number.isFinite(milliseconds) || milliseconds < 0) return '';
  if (milliseconds < 1000) return `${Math.round(milliseconds)} ms`;
  return `${(milliseconds / 1000).toFixed(milliseconds >= 10000 ? 1 : 2)} s`;
}

export function mountFrostRequestFlowWidget(host, signal, { native = false } = {}) {
  const root = document.createElement('section');
  root.className = 'frost-request-flow';
  root.setAttribute('aria-label', native ? 'Conversation request' : 'AI request flow');

  const head = document.createElement('div');
  head.className = 'frost-request-flow-head';
  const route = document.createElement('strong');
  route.textContent = 'Waiting for a request';
  const status = document.createElement('span');
  status.className = 'frost-request-flow-status';
  status.textContent = 'Ready';
  head.append(route, status);

  const track = document.createElement('div');
  track.className = 'frost-request-flow-track';
  track.setAttribute('role', 'list');
  track.setAttribute('aria-live', 'polite');

  const request = document.createElement('p');
  request.className = 'frost-request-flow-request';
  request.textContent = native ? 'Native work appears when reported by OpenClaw.' : 'Send a request to see its live route.';
  root.append(head, track, request);
  host.replaceChildren(root);
  let dismissedRequestId = null;

  const render = event => {
    const detail = event?.detail;
    if (!detail || !Array.isArray(detail.path) || !detail.path.length) return;
    if (detail.id && detail.id === dismissedRequestId) return;
    if (native && (!detail.id || !window.SNFXLastRequestPath)) return;
    if (window.SNFXLastRequestPath && detail.id !== window.SNFXLastRequestPath.id) return;
    const state = String(detail.status || 'routing').toLowerCase();
    root.dataset.status = state;
    route.textContent = native ? 'Conversation request' : String(detail.route || 'AI request').replace(/[-_]+/g, ' ');
    const total = durationLabel(detail.totalMs);
    status.textContent = statusLabel(detail) + (total ? ` · ${total}` : '');
    request.textContent = detail.request ? '\u201c' + detail.request + '\u201d' : 'Request text unavailable.';
    track.replaceChildren();
    track.hidden = native;
    if (native) return;

    detail.path.forEach((step, index) => {
      if (index) {
        const connector = document.createElement('span');
        connector.className = 'frost-request-flow-connector';
        connector.style.setProperty('--flow-step', String(index));
        connector.setAttribute('aria-hidden', 'true');
        track.appendChild(connector);
      }
      const node = document.createElement('span');
      node.className = 'frost-request-flow-node';
      node.style.setProperty('--flow-step', String(index));
      node.setAttribute('role', 'listitem');
      const icon = document.createElement('span');
      icon.className = 'frost-request-flow-icon';
      icon.setAttribute('aria-hidden', 'true');
      icon.textContent = iconFor(step.id);
      const label = document.createElement('span');
      label.className = 'frost-request-flow-label';
      label.textContent = String(step.label || step.id || 'Route step');
      const copy = document.createElement('span');
      copy.className = 'frost-request-flow-copy';
      const timing = document.createElement('span');
      timing.className = 'frost-request-flow-time';
      const measured = durationLabel(detail.timings && detail.timings[step.id]);
      timing.textContent = measured || '\u2014';
      timing.title = measured ? `Measured hop time: ${measured}` : 'Hop timing is not available.';
      copy.append(label, timing);
      node.append(icon, copy);
      track.appendChild(node);
    });
  };

  window.addEventListener('frost:request-path', render, { signal });
  window.addEventListener('frost:lifecycle', event => {
    if (native) return;
    const lifecycle = event?.detail;
    const current = window.SNFXLastRequestPath;
    if (!lifecycle || lifecycle.type !== 'frost.lifecycle' || lifecycle.version !== 1
        || lifecycle.projection?.requestFlow !== true || !current) return;
    if (lifecycle.correlation?.requestId !== current.id) return;
    render({
      detail: {
        ...current,
        status: lifecycle.state,
      },
    });
  }, { signal });
  if (window.SNFXLastRequestPath) render({ detail: window.SNFXLastRequestPath });
  return {
    reset() {
      dismissedRequestId = window.SNFXLastRequestPath?.id || null;
      root.dataset.status = 'ready';
      route.textContent = 'Waiting for a request';
      status.textContent = 'Ready';
      request.textContent = native ? 'Native work appears when reported by OpenClaw.' : 'Send a request to see its live route.';
      track.replaceChildren();
    },
    destroy() { root.remove(); },
  };
}
