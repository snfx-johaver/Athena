import { getVisualMode, setVisualMode } from './visualMode.js?v=1';
import { widgetIcon, widgetIconButton } from './widgetIcons.js?v=4';

const QUALITY_MODES = [
  ['eco', 'Eco', 'leaf'],
  ['balanced', 'Balanced', 'map'],
  ['cinematic', 'Cinematic', 'sparkles'],
];
const COLOR_MODES = [
  ['dark', 'Dark', 'moon'],
  ['light', 'Light', 'sun'],
  ['auto', 'Auto', 'auto'],
];

export function createThemeSelectorWidget({ document: doc = document, fetch: fetcher = (...args) => fetch(...args) } = {}) {
  const node = (tag, className = '', text = '') => {
    const element = doc.createElement(tag);
    element.className = className;
    element.textContent = text;
    return element;
  };
  const panel = node('section', 'frost-cc-panel frost-native-widget frost-theme-selector');
  const title = node('h2', 'frost-cc-title', 'Theme & Visuals');
  panel.appendChild(title);

  const dial = node('div', 'frost-theme-dial');
  dial.tabIndex = 0;
  dial.setAttribute('role', 'slider');
  dial.setAttribute('aria-label', 'Visual theme');
  dial.setAttribute('aria-valuemin', '0');
  const orbit = node('div', 'frost-theme-orbit');
  const activeTheme = node('strong', 'frost-theme-active');
  const activeDescription = node('span', 'frost-theme-active-description', 'Choose a visual theme');
  dial.append(orbit, activeTheme, activeDescription);
  panel.appendChild(dial);

  const colorHeading = node('p', 'frost-theme-section-title', 'Color mode');
  const colorModes = node('div', 'frost-theme-options');
  colorModes.setAttribute('role', 'group');
  colorModes.setAttribute('aria-label', 'Site color mode');
  const colorButtons = new Map();
  for (const [mode, label, icon] of COLOR_MODES) {
    const button = widgetIconButton(label, icon, () => {
      if (!window.snfxTheme?.set) {
        status.textContent = 'Color mode is not ready. Refresh the page and try again.';
        return;
      }
      window.snfxTheme.set(mode);
      updateColorButtons();
      status.textContent = `Color mode set to ${label}.`;
    }, doc);
    button.classList.add('frost-theme-option');
    button.appendChild(node('span', '', label));
    colorButtons.set(mode, button);
    colorModes.appendChild(button);
  }
  panel.append(colorHeading, colorModes);

  const qualityHeading = node('p', 'frost-theme-section-title', 'Site-wide visuals');
  const qualityModes = node('div', 'frost-theme-options frost-theme-quality');
  qualityModes.setAttribute('role', 'group');
  qualityModes.setAttribute('aria-label', 'Site-wide visual quality');
  const qualityButtons = new Map();
  for (const [mode, label, icon] of QUALITY_MODES) {
    const button = widgetIconButton(`${label} site-wide visuals`, icon, () => {
      try {
        setVisualMode(mode);
        status.textContent = `${label} visuals applied across the site.`;
      } catch (error) {
        status.textContent = `Visual mode could not be saved: ${error.message}`;
      }
      updateQualityButtons();
    }, doc);
    button.classList.add('frost-theme-option');
    button.appendChild(node('span', '', label));
    qualityButtons.set(mode, button);
    qualityModes.appendChild(button);
  }
  panel.append(qualityHeading, qualityModes);

  const status = node('p', 'frost-theme-status');
  status.setAttribute('role', 'status');
  status.setAttribute('aria-live', 'polite');
  panel.appendChild(status);

  let themes = [];
  let selectedTheme = '';
  let applying = false;
  let drag = null;
  let suppressClick = false;
  let lastTick = 0;
  async function tick(event) {
    if (!event.isTrusted) return;
    try {
      if (localStorage.getItem('frost:audio-muted') === 'true') return;
      const now = Date.now();
      if (now - lastTick < 60) return;
      lastTick = now;
      const Audio = window.AudioContext || window.webkitAudioContext;
      if (!Audio) throw new Error('Browser audio is unavailable.');
      const context = new Audio();
      try {
        await context.resume();
        const oscillator = context.createOscillator();
        const gain = context.createGain();
        oscillator.type = 'triangle';
        oscillator.frequency.setValueAtTime(1400, context.currentTime);
        oscillator.frequency.exponentialRampToValueAtTime(700, context.currentTime + .025);
        gain.gain.setValueAtTime(.035, context.currentTime);
        gain.gain.exponentialRampToValueAtTime(.001, context.currentTime + .03);
        oscillator.connect(gain);
        gain.connect(context.destination);
        oscillator.onended = () => { void context.close().catch(error => console.warn('[Frost] Theme tick cleanup failed:', error)); };
        oscillator.start();
        oscillator.stop(context.currentTime + .035);
      } catch (error) {
        await context.close();
        throw error;
      }
    } catch (error) {
      console.warn('[Frost] Theme tick unavailable:', error);
      status.textContent = `Theme sound unavailable: ${error.message}`;
    }
  }
  const angleAt = event => {
    const bounds = dial.getBoundingClientRect();
    return Math.atan2(event.clientY - bounds.top - bounds.height / 2,
      event.clientX - bounds.left - bounds.width / 2) * 180 / Math.PI;
  };
  function turn(rotation) {
    const step = 360 / themes.length;
    [...orbit.children].forEach((button, index) => {
      const angle = index * step + rotation;
      button.style.setProperty('--theme-angle', `${angle}deg`);
      button.style.setProperty('--theme-counter-angle', `${-angle}deg`);
    });
  }
  dial.addEventListener('pointerdown', event => {
    if (event.button !== 0 || applying || themes.length < 2 || drag) return;
    suppressClick = false;
    drag = { id: event.pointerId, lastAngle: angleAt(event), delta: 0,
      rotation: -themes.findIndex(theme => theme.id === selectedTheme) * 360 / themes.length, detent: 0 };
  });
  dial.addEventListener('pointermove', event => {
    if (!drag || drag.id !== event.pointerId) return;
    const angle = angleAt(event);
    drag.delta += ((angle - drag.lastAngle + 540) % 360) - 180;
    drag.lastAngle = angle;
    if (Math.abs(drag.delta) > 3) {
      if (!dial.hasPointerCapture(event.pointerId)) dial.setPointerCapture(event.pointerId);
      suppressClick = true;
      dial.classList.add('is-rotating');
      turn(drag.rotation + drag.delta);
      const detent = Math.round(drag.delta * themes.length / 360);
      if (detent !== drag.detent) { drag.detent = detent; void tick(event); }
    }
    event.preventDefault();
  });
  function finishRotation(event) {
    if (!drag || drag.id !== event.pointerId) return;
    if (event.type === 'lostpointercapture' && event.target !== dial) return;
    const current = drag;
    drag = null;
    if (dial.hasPointerCapture(event.pointerId)) dial.releasePointerCapture(event.pointerId);
    dial.classList.remove('is-rotating');
    if (event.type === 'pointerup' && suppressClick) {
      const index = ((Math.round(-(current.rotation + current.delta) * themes.length / 360) % themes.length) + themes.length) % themes.length;
      void selectTheme(themes[index].id);
    }
    if (suppressClick) renderDial();
  }
  for (const name of ['pointerup', 'pointercancel', 'lostpointercapture']) dial.addEventListener(name, finishRotation);
  window.addEventListener('pointerup', finishRotation);
  window.addEventListener('blur', () => {
    if (drag) finishRotation({ pointerId: drag.id, type: 'pointercancel' });
  });
  dial.addEventListener('click', event => {
    if (suppressClick) {
      suppressClick = false;
      event.preventDefault();
      event.stopPropagation();
    }
  }, true);
  dial.addEventListener('keydown', event => {
    if (applying || themes.length < 2 || !['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return;
    const selected = themes.findIndex(theme => theme.id === selectedTheme);
    const index = event.key === 'Home' ? 0 : event.key === 'End' ? themes.length - 1
      : (selected + (['ArrowRight', 'ArrowDown'].includes(event.key) ? 1 : -1) + themes.length) % themes.length;
    event.preventDefault();
    void tick(event);
    void selectTheme(themes[index].id);
  });
  function updateColorButtons() {
    const selected = window.snfxTheme?.get?.() || localStorage.getItem('snfx-theme') || 'dark';
    for (const [mode, button] of colorButtons) {
      button.setAttribute('aria-pressed', String(mode === selected));
    }
  }

  function updateQualityButtons() {
    const selected = getVisualMode();
    for (const [mode, button] of qualityButtons) {
      button.setAttribute('aria-pressed', String(mode === selected));
    }
  }

  function renderDial() {
    orbit.replaceChildren();
    const step = themes.length ? 360 / themes.length : 0;
    const selectedIndex = Math.max(0, themes.findIndex(theme => theme.id === selectedTheme));
    const rotation = -selectedIndex * step;
    orbit.style.setProperty('--theme-dial-turn', `${rotation}deg`);
    themes.forEach((theme, index) => {
      const angle = index * step + rotation;
      const button = doc.createElement('button');
      button.type = 'button';
      button.className = 'frost-theme-choice';
      button.style.setProperty('--theme-angle', `${angle}deg`);
      button.style.setProperty('--theme-counter-angle', `${-angle}deg`);
      button.title = theme.name;
      button.setAttribute('aria-label', `Use ${theme.name} theme`);
      button.setAttribute('aria-pressed', String(theme.id === selectedTheme));
      if (theme.id === selectedTheme) button.classList.add('is-selected');
      button.appendChild(widgetIcon(theme.icons?.site || 'sparkles', doc));
      button.addEventListener('click', event => { void tick(event); void selectTheme(theme.id); });
      orbit.appendChild(button);
    });
    const selected = themes.find(theme => theme.id === selectedTheme);
    dial.setAttribute('aria-valuemax', String(Math.max(0, themes.length - 1)));
    dial.setAttribute('aria-valuenow', String(selectedIndex));
    dial.setAttribute('aria-valuetext', selected?.name || 'Themes unavailable');
    activeTheme.textContent = selected?.name || 'Themes unavailable';
    activeDescription.textContent = selected?.description || 'Unable to load installed themes';
  }

  async function load() {
    try {
      const [themesResponse, presentationResponse] = await Promise.all([
        fetcher('/api/instance/themes', { cache: 'no-store', credentials: 'same-origin' }),
        fetcher('/api/instance/presentation', { cache: 'no-store', credentials: 'same-origin' }),
      ]);
      if (!themesResponse.ok) throw new Error(`Theme list HTTP ${themesResponse.status}`);
      if (!presentationResponse.ok) throw new Error(`Current theme HTTP ${presentationResponse.status}`);
      const loadedThemes = await themesResponse.json();
      const presentation = await presentationResponse.json();
      if (!Array.isArray(loadedThemes) || !loadedThemes.length
          || loadedThemes.some(theme => !theme || typeof theme.id !== 'string' || typeof theme.name !== 'string')) {
        throw new Error('The theme list response is invalid.');
      }
      themes = loadedThemes;
      selectedTheme = themes.some(theme => theme.id === presentation?.design?.themeId)
        ? presentation.design.themeId : themes[0].id;
      renderDial();
      updateColorButtons();
      updateQualityButtons();
      status.textContent = '';
    } catch (error) {
      status.textContent = `Themes could not be loaded: ${error.message}`;
    }
  }

  async function csrfToken() {
    if (typeof window.snfxRefreshCsrfToken === 'function') {
      const refreshed = await window.snfxRefreshCsrfToken();
      if (refreshed) return refreshed;
    }
    const current = window.snfxCsrfToken?.() || '';
    if (current) return current;
    const response = await fetcher('/api/csrf', { cache: 'no-store', credentials: 'same-origin' });
    if (!response.ok) throw new Error(`Security token HTTP ${response.status}`);
    const body = await response.json();
    if (typeof body.token !== 'string' || !body.token) throw new Error('Security token is unavailable.');
    return body.token;
  }

  async function selectTheme(themeId) {
    const target = themes.find(theme => theme.id === themeId);
    if (!target || themeId === selectedTheme || applying) return;
    applying = true;
    dial.setAttribute('aria-busy', 'true');
    const previous = selectedTheme;
    selectedTheme = themeId;
    renderDial();
    status.textContent = `Applying ${target.name} theme…`;
    try {
      const token = await csrfToken();
      const response = await fetcher('/api/instance/admin/design', {
        method: 'PUT',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': token },
        body: JSON.stringify({ themeId }),
      });
      const result = await response.json();
      if (response.status === 401) throw new Error('Sign in to change the site-wide theme.');
      if (!response.ok) throw new Error(result.error || `Theme update HTTP ${response.status}`);
      const presentationResponse = await fetcher('/api/instance/presentation', {
        cache: 'no-store', credentials: 'same-origin',
      });
      if (!presentationResponse.ok) throw new Error(`Theme confirmation HTTP ${presentationResponse.status}`);
      const presentation = await presentationResponse.json();
      if (presentation?.design?.themeId !== themeId) throw new Error('The saved theme did not match the selection.');
      window.dispatchEvent(new CustomEvent('snfx:instance-presentation', { detail: presentation }));
      status.textContent = `${target.name} theme applied site-wide.`;
    } catch (error) {
      selectedTheme = previous;
      renderDial();
      status.textContent = `Theme could not be changed: ${error.message}`;
    } finally {
      applying = false;
      dial.setAttribute('aria-busy', 'false');
    }
  }

  window.addEventListener('snfx-theme-change', updateColorButtons);
  window.addEventListener('snfx-visual-mode-change', updateQualityButtons);
  window.addEventListener('snfx:instance-presentation', event => {
    const themeId = event.detail?.design?.themeId;
    if (applying || !themes.some(theme => theme.id === themeId)) return;
    selectedTheme = themeId;
    renderDial();
    status.textContent = '';
  });
  updateColorButtons();
  updateQualityButtons();
  void load();

  return { element: panel, load };
}
