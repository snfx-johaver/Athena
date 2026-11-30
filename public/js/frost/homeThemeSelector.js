import { createThemeSelectorWidget } from './themeSelectorWidget.js?v=5';
import { initializeVisualMode } from './visualMode.js?v=1';

export function mountHomeThemeSelector({ button, popover, content, createWidget = createThemeSelectorWidget }) {
  let widget;
  function position() {
    const controls = button.closest('.nav-controls') || button;
    const bounds = controls.getBoundingClientRect();
    popover.style.setProperty('--home-theme-bottom', `${window.innerHeight - bounds.top + 12}px`);
    popover.style.setProperty('--home-theme-max-height', `${Math.max(0, bounds.top - 24)}px`);
  }
  popover.addEventListener('beforetoggle', event => {
    if (event.newState !== 'open') return;
    position();
    if (!widget) {
      widget = createWidget();
      widget.element.classList.add('frost-cc-widget');
      content.appendChild(widget.element);
    } else {
      void widget.load();
    }
  });
  popover.addEventListener('toggle', event => {
    const open = event.newState === 'open';
    button.setAttribute('aria-expanded', String(open));
    if (open) content.querySelector('.frost-theme-dial')?.focus();
  });
  window.addEventListener('resize', () => {
    if (button.getAttribute('aria-expanded') === 'true') position();
  });
}

const button = document.getElementById('themeSelectorToggle');
if (button) {
  initializeVisualMode();
  window.addEventListener('snfx:instance-presentation', () => {
    window.requestAnimationFrame(() => window.ScrollTrigger?.refresh());
  });
  mountHomeThemeSelector({
    button,
    popover: document.getElementById('homeThemeSelector'),
    content: document.getElementById('homeThemeSelectorContent'),
  });
}
