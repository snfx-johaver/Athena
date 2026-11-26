export function createDockedResize({ surface, geometry, resize, persist, enabled, window: win = window }) {
  let drag = null;
  const clamp = (value, min, max) => Math.max(min, Math.min(max, Math.round(value)));
  surface.addEventListener('scroll', event => {
    const panel = event.target;
    if (!panel.classList.contains('frost-cc-widget')) return;
    const handle = panel.querySelector('[data-widget-action="resize"]');
    if (handle) handle.style.transform = `translate(${panel.scrollLeft}px, ${panel.scrollTop}px)`;
  }, true);
  function target(event) {
    const handle = event.target.closest('[data-widget-action="resize"]');
    const panel = handle?.closest('.frost-cc-widget');
    return handle && panel && enabled() && !panel.classList.contains('is-minimized')
      && !panel.classList.contains('frost-media-float') ? { handle, panel } : null;
  }
  surface.addEventListener('pointerdown', event => {
    const selected = event.button === 0 && target(event);
    if (!selected || drag) return;
    const initial = geometry(selected.panel);
    drag = { ...selected, initial, pointerId: event.pointerId,
      x: event.clientX, y: event.clientY, changed: false };
    selected.handle.setPointerCapture(event.pointerId);
    event.preventDefault();
  });
  surface.addEventListener('pointermove', event => {
    if (!drag || drag.pointerId !== event.pointerId) return;
    const dx = (event.clientX - drag.x) / drag.initial.scale;
    const dy = (event.clientY - drag.y) / drag.initial.scale;
    if (!drag.changed && Math.abs(dx) + Math.abs(dy) < 4) return;
    drag.changed = true;
    resize(drag.panel, {
      span: clamp((drag.initial.width + dx + drag.initial.gap) / drag.initial.columnWidth, 1, drag.initial.columns),
      height: clamp(drag.initial.height + dy, 120, 1200),
    });
    event.preventDefault();
  });
  function finish(event) {
    if (!drag || event && event.pointerId !== drag.pointerId) return;
    const current = drag;
    drag = null;
    if (current.handle.hasPointerCapture(current.pointerId)) current.handle.releasePointerCapture(current.pointerId);
    if (current.changed) {
      if (event?.type === 'pointerup') persist();
      else resize(current.panel, current.initial.saved);
    }
  }
  for (const name of ['pointerup', 'pointercancel', 'lostpointercapture']) surface.addEventListener(name, finish);
  win.addEventListener('blur', () => finish());
  surface.addEventListener('keydown', event => {
    const selected = target(event);
    if (!selected || !['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) return;
    const current = geometry(selected.panel);
    resize(selected.panel, {
      span: clamp(current.span + (event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0), 1, current.columns),
      height: clamp(current.height + (event.key === 'ArrowDown' ? 20 : event.key === 'ArrowUp' ? -20 : 0), 120, 1200),
    });
    persist();
    event.preventDefault();
  });
}
