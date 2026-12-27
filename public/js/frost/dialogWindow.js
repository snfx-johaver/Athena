import { widgetIcon, widgetIconButton } from './widgetIcons.js?v=7';
import { resizeIcon } from './resizeIcon.js?v=2';

let dialogSequence = 0;

export function isFrostDialogBackdropClick(dialog, event) {
  if (event.target !== dialog) return false;
  const rect = dialog.getBoundingClientRect();
  return event.clientX < rect.left || event.clientX > rect.right
    || event.clientY < rect.top || event.clientY > rect.bottom;
}

export function enhanceFrostDialog(dialog, { title, content, footer, close, closeLabel = 'Close window', labels = {}, document: doc = document }) {
  const win = doc.defaultView || window;
  const text = { move: 'Move window. Use Alt and arrow keys.', moveHint: 'Drag to move. Use Alt and arrow keys.',
    minimize: 'Minimize window', restore: 'Restore window', resize: 'Resize window. Use arrow keys.',
    resizeHint: 'Drag or use arrow keys to resize.', ...labels };
  dialog.classList.add('frost-dialog');
  const header = doc.createElement('header');
  header.className = 'frost-dialog-heading';
  header.tabIndex = 0;
  header.setAttribute('aria-label', text.move);
  header.title = text.moveHint;
  header.append(widgetIcon('grip', doc));
  const heading = doc.createElement('h2');
  heading.id = 'frost-dialog-title-' + ++dialogSequence;
  heading.textContent = title;
  dialog.setAttribute('aria-labelledby', heading.id);
  header.append(heading);
  const controls = doc.createElement('div');
  controls.className = 'frost-dialog-controls';
  const minimize = widgetIconButton(text.minimize, 'down', () => {
    const minimized = dialog.classList.toggle('is-minimized');
    content.hidden = minimized;
    if (footer) footer.hidden = minimized;
    minimize.setAttribute('aria-label', minimized ? text.restore : text.minimize);
    minimize.title = minimized ? text.restore : text.minimize;
    minimize.setAttribute('aria-expanded', String(!minimized));
  }, doc);
  minimize.setAttribute('aria-expanded', 'true');
  const closeButton = widgetIconButton(closeLabel, 'close', close, doc);
  controls.append(minimize, closeButton);
  header.append(controls);
  content.classList.add('frost-dialog-body');
  const resize = widgetIconButton(text.resize, 'expand', () => {}, doc);
  resize.replaceChildren(resizeIcon(name => widgetIcon(name, doc)));
  resize.className = 'frost-dialog-resize';
  resize.title = text.resizeHint;
  resize.setAttribute('aria-keyshortcuts', 'ArrowUp ArrowDown ArrowLeft ArrowRight');
  if (footer) footer.classList.add('frost-dialog-footer');
  dialog.replaceChildren(header, content, ...(footer ? [footer] : []), resize);

  const clamp = (value, min, max) => Math.round(Math.max(min, Math.min(Math.max(min, max), value)));
  let appliedGeometry;
  function apply(rect) {
    const scale = dialog.offsetWidth ? dialog.getBoundingClientRect().width / dialog.offsetWidth : 1;
    const width = clamp(rect.width, Math.min(280 * scale, win.innerWidth - 16), win.innerWidth - 16);
    const height = clamp(rect.height, Math.min(160 * scale, win.innerHeight - 16), win.innerHeight - 16);
    dialog.style.margin = '0';
    dialog.style.right = dialog.style.bottom = 'auto';
    const left = clamp(rect.left, 0, win.innerWidth - width);
    const top = clamp(rect.top, 0, win.innerHeight - height);
    appliedGeometry = { left, top, width, height };
    dialog.style.left = left / scale + 'px';
    dialog.style.top = top / scale + 'px';
    dialog.style.width = width / scale + 'px';
    dialog.style.height = height / scale + 'px';
  }
  function geometry() {
    const rect = dialog.getBoundingClientRect();
    return { left: rect.left, top: rect.top, width: rect.width, height: rect.height };
  }
  let drag;
  function begin(event, resizing) {
    if (event.button !== 0 || !resizing && event.target.closest('button, input, select, textarea, a')) return;
    const target = resizing ? resize : header;
    drag = { target, resizing, pointerId: event.pointerId, x: event.clientX, y: event.clientY, rect: geometry() };
    target.setPointerCapture(event.pointerId);
    event.preventDefault();
  }
  header.addEventListener('pointerdown', event => begin(event, false));
  resize.addEventListener('pointerdown', event => begin(event, true));
  for (const target of [header, resize]) {
    target.addEventListener('pointermove', event => {
      if (!drag || drag.pointerId !== event.pointerId) return;
      const dx = event.clientX - drag.x, dy = event.clientY - drag.y;
      apply(drag.resizing ? { ...drag.rect, width: drag.rect.width + dx, height: drag.rect.height + dy }
        : { ...drag.rect, left: drag.rect.left + dx, top: drag.rect.top + dy });
      event.preventDefault();
    });
    const finish = event => {
      if (!drag || drag.pointerId !== event.pointerId) return;
      drag = null;
      if (target.hasPointerCapture(event.pointerId)) target.releasePointerCapture(event.pointerId);
    };
    target.addEventListener('pointerup', finish);
    target.addEventListener('pointercancel', finish);
    target.addEventListener('lostpointercapture', finish);
  }
  function keyboard(event, resizing) {
    if ((!resizing && !event.altKey) || !['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(event.key)) return;
    const rect = geometry(), horizontal = event.key === 'ArrowLeft' || event.key === 'ArrowRight';
    const key = resizing ? horizontal ? 'width' : 'height' : horizontal ? 'left' : 'top';
    rect[key] += event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -20 : 20;
    apply(rect); event.preventDefault(); event.stopPropagation();
  }
  header.addEventListener('keydown', event => { if (event.target === header) keyboard(event, false); });
  resize.addEventListener('keydown', event => keyboard(event, true));
  const fitViewport = () => { if (dialog.open && appliedGeometry) apply(appliedGeometry); };
  dialog.addEventListener('close', () => win.removeEventListener('resize', fitViewport));
  return { closeButton, setTitle(value) { heading.textContent = value; }, show() {
    dialog.classList.remove('is-minimized'); content.hidden = false;
    if (footer) footer.hidden = false;
    minimize.setAttribute('aria-label', text.minimize); minimize.title = text.minimize;
    minimize.setAttribute('aria-expanded', 'true');
    appliedGeometry = null;
    for (const key of ['margin', 'left', 'top', 'right', 'bottom', 'width', 'height']) dialog.style[key] = '';
    dialog.showModal();
    win.addEventListener('resize', fitViewport);
  } };
}
