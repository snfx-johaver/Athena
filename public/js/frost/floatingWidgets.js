export function validFloatingWidget(value) {
  return value && typeof value === 'object' && !Array.isArray(value)
    && Object.keys(value).length === 4
    && ['x', 'y'].every(key => Number.isInteger(value[key]) && value[key] >= 0 && value[key] <= 100000)
    && Number.isInteger(value.width) && value.width >= 240 && value.width <= 1400
    && Number.isInteger(value.height) && value.height >= 120 && value.height <= 1200;
}
export function createFloatingWidgets({ onChange, document: doc = document, window: win = window }) {
  const host = doc.createElement('div');
  host.className = 'frost-media-layer';
  host.hidden = true;
  doc.body.appendChild(host);
  const remembered = new WeakMap();
  let timer;
  let level = 0;
  const clamp = (value, min, max) => Math.max(min, Math.min(Math.max(min, max), value));
  function apply(panel, geometry) {
    const width = clamp(geometry.width, 240, Math.min(1400, win.innerWidth - 16));
    const height = clamp(geometry.height, 120, Math.min(1200, win.innerHeight - 16));
    const next = { width, height, x: clamp(geometry.x, 0, win.innerWidth - width),
      y: clamp(geometry.y, 0, win.innerHeight - Math.min(height, 64)) };
    for (const [key, property] of [['x', 'left'], ['y', 'top'], ['width', 'width'], ['height', 'height']]) {
      panel.style[property] = next[key] + 'px';
    }
    remembered.set(panel, next);
    return next;
  }
  const observer = new ResizeObserver(entries => {
    for (const { target: panel } of entries) {
      if (!host.contains(panel) || panel.classList.contains('is-minimized') || host.hidden) continue;
      const previous = remembered.get(panel);
      const width = Math.round(panel.getBoundingClientRect().width);
      const height = Math.round(panel.getBoundingClientRect().height);
      if (!previous || width === previous.width && height === previous.height) continue;
      apply(panel, { ...previous, width, height });
      clearTimeout(timer);
      timer = setTimeout(() => onChange(panel), 200);
    }
  });
  function label(panel, detached) {
    const button = panel.querySelector('[data-widget-action="detach"]');
    if (!button) return;
    button.textContent = detached ? '\u21a9' : '\u2197';
    button.title = detached ? 'Reattach widget' : 'Detach widget';
    button.setAttribute('aria-label', button.title);
    button.setAttribute('aria-pressed', String(detached));
  }
  function attach(panel, geometry) {
    panel.classList.add('frost-media-float');
    host.appendChild(panel);
    apply(panel, validFloatingWidget(geometry) ? geometry : {
      x: Math.round(win.innerWidth / 2 - 180 + host.children.length * 24), y: 80 + host.children.length * 24, width: 360, height: 560,
    });
    panel.style.zIndex = String(++level);
    label(panel, true);
    observer.observe(panel);
  }
  function release(panel) {
    observer.unobserve(panel);
    panel.classList.remove('frost-media-float');
    for (const property of ['left', 'top', 'width', 'height', 'zIndex']) panel.style[property] = '';
    label(panel, false);
  }
  let drag = null;
  host.addEventListener('pointerdown', event => {
    const selected = event.target.closest('.frost-media-float');
    if (selected) selected.style.zIndex = String(++level);
    if (event.button !== 0 || event.target.closest('button, a, input, select, textarea')) return;
    const heading = event.target.closest('.frost-cc-widget-heading');
    const panel = heading?.closest('.frost-media-float');
    if (!panel || panel.querySelector('[data-widget-action="detach"]')?.disabled) return;
    drag = { heading, panel, pointerId: event.pointerId, x: event.clientX, y: event.clientY,
      geometry: { ...remembered.get(panel) } };
    heading.setPointerCapture(event.pointerId);
    event.preventDefault();
  });
  host.addEventListener('pointermove', event => {
    if (!drag || drag.pointerId !== event.pointerId) return;
    apply(drag.panel, { ...drag.geometry, x: drag.geometry.x + event.clientX - drag.x,
      y: drag.geometry.y + event.clientY - drag.y });
    event.preventDefault();
  });
  function finish() {
    if (!drag) return;
    const current = drag;
    drag = null;
    if (current.heading.hasPointerCapture(current.pointerId)) current.heading.releasePointerCapture(current.pointerId);
    onChange(current.panel);
  }
  for (const name of ['pointerup', 'pointercancel', 'lostpointercapture']) host.addEventListener(name, finish);
  win.addEventListener('blur', finish);
  host.addEventListener('keydown', event => {
    const heading = event.target.closest('.frost-cc-widget-heading');
    const panel = heading?.closest('.frost-media-float');
    if (!panel || !event.altKey || !['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(event.key)
        || panel.querySelector('[data-widget-action="detach"]')?.disabled) return;
    const next = { ...remembered.get(panel) };
    const horizontal = ['ArrowLeft', 'ArrowRight'].includes(event.key);
    const delta = ['ArrowLeft', 'ArrowUp'].includes(event.key) ? -20 : 20;
    const key = event.shiftKey ? horizontal ? 'width' : 'height' : horizontal ? 'x' : 'y';
    next[key] += delta;
    apply(panel, next);
    onChange(panel);
    event.preventDefault();
    event.stopPropagation();
  });
  win.addEventListener('resize', () => {
    for (const panel of host.children) apply(panel, remembered.get(panel));
  });
  return { host, attach, release, geometry: panel => ({ ...remembered.get(panel) }),
    sync(active) { host.hidden = !active; },
    contains: panel => host.contains(panel) };
}
