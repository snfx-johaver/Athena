const STORAGE_KEY = 'snfx-visual-mode';
const MODES = Object.freeze(['eco', 'balanced', 'cinematic']);
let initialized = false;

export function getVisualMode() {
  const saved = localStorage.getItem(STORAGE_KEY);
  return MODES.includes(saved) ? saved : 'cinematic';
}

function applyVisualMode(mode) {
  document.documentElement.dataset.visualMode = mode;
  window.dispatchEvent(new CustomEvent('snfx-visual-mode-change', { detail: mode }));
}

export function initializeVisualMode() {
  if (initialized) return;
  initialized = true;
  applyVisualMode(getVisualMode());
  window.addEventListener('storage', event => {
    if (event.key === STORAGE_KEY) applyVisualMode(getVisualMode());
  });
}

export function setVisualMode(mode) {
  if (!MODES.includes(mode)) throw new RangeError('Visual mode must be eco, balanced, or cinematic');
  localStorage.setItem(STORAGE_KEY, mode);
  applyVisualMode(mode);
  return mode;
}

export const VISUAL_MODES = MODES;
