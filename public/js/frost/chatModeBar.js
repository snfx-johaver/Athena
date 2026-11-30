import { assistantText } from './identity.js?v=3';
const mounted = new WeakMap();

export function mountChatModeBar(panel) {
  if (mounted.has(panel)) return mounted.get(panel);
  const select = panel.querySelector('.frost-mode-select');
  if (!select) return null;
  const doc = panel.ownerDocument;
  const win = doc.defaultView;
  const originallyHidden = select.hidden;
  const historyButton = panel.querySelector('.frost-history-toggle');
  const closeButton = panel.querySelector('.frost-close-btn');
  const toolbar = doc.createElement('div');
  toolbar.className = 'frost-chat-toolbar';
  toolbar.setAttribute('role', 'toolbar');
  toolbar.setAttribute('aria-label', assistantText('Frost conversation controls'));
  const toolbarStart = doc.createElement('div');
  toolbarStart.className = 'frost-chat-toolbar-start';
  const bar = doc.createElement('div');
  bar.className = 'frost-chat-modes';
  bar.setAttribute('role', 'radiogroup');
  bar.setAttribute('aria-label', 'Conversation mode');
  const indicator = doc.createElement('span');
  indicator.className = 'frost-chat-mode-indicator';
  indicator.setAttribute('aria-hidden', 'true');
  bar.appendChild(indicator);
  const particles = doc.createElement('span');
  particles.className = 'frost-chat-mode-particles';
  particles.setAttribute('aria-hidden', 'true');
  for (let index = 0; index < 6; index++) {
    const particle = doc.createElement('i');
    particle.style.setProperty('--particle-index', String(index));
    particles.appendChild(particle);
  }
  const buttons = ['direct', 'agent'].map((mode, index) => {
    const button = doc.createElement('button');
    button.type = 'button';
    button.className = 'frost-chat-mode';
    button.dataset.mode = mode;
    button.setAttribute('role', 'radio');
    const icon = doc.createElement('span');
    icon.className = 'frost-chat-mode-icon';
    icon.setAttribute('aria-hidden', 'true');
    icon.textContent = index ? '\u2726' : '\u25cc';
    const label = doc.createElement('span');
    label.textContent = index ? 'Agent' : 'Chat';
    button.append(icon, label);
    button.addEventListener('click', () => choose(index));
    button.addEventListener('keydown', event => {
      const direction = ['ArrowRight', 'ArrowDown'].includes(event.key) ? 1
        : ['ArrowLeft', 'ArrowUp'].includes(event.key) ? -1 : 0;
      if (!direction && !['Home', 'End'].includes(event.key)) return;
      event.preventDefault();
      const next = event.key === 'Home' ? 0 : event.key === 'End' ? 1 : (index + direction + 2) % 2;
      if (buttons[next].disabled) return;
      buttons[next].focus();
      choose(next);
    });
    bar.appendChild(button);
    return button;
  });
  bar.appendChild(particles);
  const motion = win.matchMedia('(prefers-reduced-motion: reduce)');
  let animations = [];
  function stopParticles() {
    animations.forEach(animation => animation.cancel());
    animations = [];
  }
  const motionChanged = () => { if (motion.matches) stopParticles(); };
  motion.addEventListener('change', motionChanged);
  let previous = null;
  function sync() {
    const native = win.SNFXNativeAgentModeEnabled !== false;
    bar.hidden = native;
    const mode = select.value === 'agent' ? 'agent' : 'direct';
    bar.dataset.mode = mode;
    buttons.forEach(button => {
      const checked = button.dataset.mode === mode;
      const option = Array.from(select.options).find(item => item.value === button.dataset.mode);
      button.disabled = native || select.disabled || !option || option.disabled;
      button.setAttribute('aria-checked', String(checked));
      button.tabIndex = checked ? 0 : -1;
    });
    if (previous !== null && previous !== mode) {
      stopParticles();
      if (!motion.matches) {
        Array.from(particles.children).forEach((particle, index) => {
          if (!particle.animate) return;
          animations.push(particle.animate([
            { transform: 'translate(0, 6px) scale(.5)', opacity: 0 },
            { opacity: .8, offset: .25 },
            { transform: 'translate(7px, -25px) scale(.2)', opacity: 0 },
          ], { duration: 600, delay: index * 12, easing: 'ease-out' }));
        });
      }
    }
    previous = mode;
  }
  function choose(index) {
    if (buttons[index].disabled || select.value === buttons[index].dataset.mode) return;
    select.value = buttons[index].dataset.mode;
    select.dispatchEvent(new win.Event('change', { bubbles: true }));
    sync();
  }
  const observer = new win.MutationObserver(sync);
  observer.observe(select, { attributes: true, attributeFilter: ['disabled'], childList: true, subtree: true });
  select.addEventListener('change', sync);
  win.addEventListener('snfx-frost-route', sync);
  if (historyButton) toolbarStart.appendChild(historyButton);
  toolbar.append(toolbarStart, bar);
  if (closeButton) toolbar.appendChild(closeButton);
  panel.insertBefore(toolbar, panel.firstChild);
  panel.classList.add('frost-has-mode-bar');
  select.hidden = true;
  sync();
  const controller = {
    sync,
    destroy() {
      stopParticles();
      motion.removeEventListener('change', motionChanged);
      observer.disconnect();
      win.removeEventListener('snfx-frost-route', sync);
      select.removeEventListener('change', sync);
      select.hidden = originallyHidden;
      panel.classList.remove('frost-has-mode-bar');
      if (closeButton) panel.insertBefore(closeButton, panel.firstChild);
      const historyBackdrop = panel.querySelector('.frost-history-backdrop');
      if (historyButton) panel.insertBefore(historyButton, historyBackdrop);
      toolbar.remove();
      mounted.delete(panel);
    },
  };
  mounted.set(panel, controller);
  return controller;
}

if (typeof window !== 'undefined' && typeof document !== 'undefined') {
  const install = () => {
    const panel = document.querySelector('.frost-panel');
    if (panel) mountChatModeBar(panel);
  };
  window.addEventListener('snfx-frost-route', install);
  install();
}
