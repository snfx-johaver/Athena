import { widgetIcon, widgetIconButton } from './widgetIcons.js?v=6';
import { createCameraLivePlayer } from './cameraLivePlayer.js?v=2';

export function defaultCameraFloatingGeometry(width, height) {
  return { x: Math.max(0, Math.round((width - 900) / 2)), y: 40,
    width: Math.max(240, Math.min(900, width - 24)), height: Math.max(120, Math.min(720, height - 80)) };
}
export function createUnifiCameraWidget(options = {}) {
  const doc = options.document || document;
  const fetcher = options.fetch || ((url, init) => window.snfxCsrfFetch(url, init));
  const node = (tag, className = '', text = '') => {
    const element = doc.createElement(tag);
    element.className = className;
    element.textContent = text;
    return element;
  };
  const panel = node('section', 'frost-cc-panel frost-native-widget frost-camera-widget');
  const title = node('h2', 'frost-cc-title', 'Cameras');
  const content = node('div', 'frost-camera-content');
  const toolbar = node('div', 'frost-native-toolbar');
  const select = node('select');
  select.setAttribute('aria-label', 'Select camera');
  const previous = widgetIconButton('Previous camera', 'previous', () => void switchCamera(-1), doc);
  const next = widgetIconButton('Next camera', 'next', () => void switchCamera(1), doc);
  const grid = widgetIconButton('Show all cameras in a grid', 'grid', () => void action({
    operation: 'view', mode: state?.mode === 'grid' ? 'single' : 'grid',
    ...(selectedId ? { cameraId: selectedId } : {}),
  }), doc);
  const privacy = widgetIconButton('Show camera previews: turn display privacy off', 'eye', () => void togglePrivacy(), doc);
  const refresh = widgetIconButton('Refresh cameras', 'refresh', () => void cycle(), doc);
  const fullscreen = widgetIconButton('Full-screen camera view', 'expand', async () => {
    try {
      if (doc.fullscreenElement === gallery) await doc.exitFullscreen();
      else if (typeof gallery.requestFullscreen === 'function') await gallery.requestFullscreen();
      else throw new Error('Full-screen camera view is not supported by this browser.');
    } catch (error) { notice(error.message, true); }
  }, doc);
  toolbar.append(previous, select, next, grid, privacy, refresh, fullscreen);
  const message = node('p', 'frost-native-message', 'Display privacy is on. No camera images are requested.');
  message.setAttribute('role', 'status');
  message.setAttribute('aria-live', 'polite');
  const gallery = node('div', 'frost-camera-gallery');
  gallery.setAttribute('aria-label', 'UniFi Protect camera previews');
  const shield = node('div', 'frost-camera-private');
  shield.append(widgetIcon('hidden', doc), node('strong', '', 'Camera previews hidden'));
  const privacyScope = node('p', 'frost-camera-privacy-scope',
    'ATHENA privacy limits viewing here. It does not necessarily stop recording in UniFi Protect.');
  const viewer = node('div', 'frost-camera-viewer');
  viewer.append(toolbar, message, shield, gallery);
  content.append(viewer, privacyScope);
  panel.append(title, content);
  let active = false;
  let generation = 0;
  let timer = null;
  let expiryTimer = null;
  let pending = false;
  let changing = false;
  let localPrivate = true;
  let state = null;
  let cameras = [];
  let selectedId = '';
  let presentation = { sections: [], selectedCameras: [], cameraOrder: [], unavailable: 'show', layout: 'auto', density: 'comfortable' };
  let inventory = [];
  const tiles = new Map();
  const controllers = new Set();
  function notice(text, error = false) {
    message.textContent = text;
    message.hidden = !text;
    message.dataset.state = error ? 'error' : 'ready';
  }
  function clearImages() {
    for (const tile of tiles.values()) { tile.player.stop(); tile.updated.textContent = ''; }
  }
  function privateNow() { return localPrivate || !state || state.privacy || Date.now() >= state.expiresAt
    || presentation.sections?.some(section => section.id === 'viewer' && section.visible === false); }
  function applyPrivacy() {
    clearTimeout(expiryTimer);
    const hidden = privateNow();
    panel.dataset.privacy = String(hidden);
    gallery.hidden = hidden;
    shield.hidden = !hidden;
    privacy.replaceChildren(widgetIcon(hidden ? 'eye' : 'hidden', doc));
    const label = hidden ? 'Show camera previews: turn display privacy off' : 'Hide camera previews: turn display privacy on';
    privacy.setAttribute('aria-label', label);
    privacy.setAttribute('aria-pressed', String(hidden));
    privacy.title = label + '. ATHENA viewing privacy does not necessarily stop Protect recording.';
    if (hidden) clearImages();
    else expiryTimer = setTimeout(() => {
      localPrivate = true;
      clearImages();
      applyPrivacy();
      notice('Display privacy restored: the viewing session expired.');
    }, Math.max(0, state.expiresAt - Date.now()));
  }
  function controls() {
    select.disabled = changing || !cameras.length;
    previous.disabled = next.disabled = changing || cameras.length < 2;
    grid.disabled = changing || !cameras.length;
    privacy.disabled = changing || !active;
    refresh.disabled = pending || changing || !active;
    grid.setAttribute('aria-pressed', String(state?.mode === 'grid'));
    fullscreen.disabled = privateNow() || !cameras.length;
    panel.setAttribute('aria-busy', String(pending || changing));
  }
  async function request(input) {
    const controller = new AbortController();
    controllers.add(controller);
    const deadline = setTimeout(() => controller.abort(), 30000);
    try {
      const response = await fetcher('/api/frost/cameras', { method: 'POST', cache: 'no-store',
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input), signal: controller.signal });
      const result = await response.json();
      if (!response.ok) throw new Error(result.message || 'Camera request failed.');
      if (result.source !== 'unifi-protect-widget' || result.operation !== input.operation || !result.state) {
        throw new Error('Invalid camera viewer response.');
      }
      return result;
    } finally { clearTimeout(deadline); controllers.delete(controller); }
  }
  function render() {
    const sectionOrder = presentation.sections || [];
    viewer.hidden = sectionOrder.some(section => section.id === 'viewer' && !section.visible);
    privacyScope.hidden = sectionOrder.some(section => section.id === 'privacy' && !section.visible);
    if (sectionOrder.length) {
      for (const section of sectionOrder) {
        if (section.id === 'viewer') content.append(viewer);
        if (section.id === 'privacy') content.append(privacyScope);
      }
    }
    const items = presentation.cameraItems || [];
    const selected = items.length ? items.filter(item => item.visible !== false).map(item => item.id) : presentation.selectedCameras || [];
    const order = new Map((items.length ? items.map(item => item.id) : presentation.cameraOrder || []).map((id, index) => [id, index]));
    cameras = inventory.filter(camera => (!(items.length || selected.length) || selected.includes(camera.id))
      && (presentation.unavailable !== 'hide' || camera.connected && camera.adopted))
      .sort((a, b) => (order.get(a.id) ?? 1000) - (order.get(b.id) ?? 1000));
    selectedId = state?.cameraId && cameras.some(camera => camera.id === state.cameraId) ? state.cameraId : cameras[0]?.id || '';
    const selection = select.value;
    select.replaceChildren();
    for (const camera of cameras) {
      const option = node('option', '', camera.name + (camera.connected ? '' : ' (offline)'));
      option.value = camera.id;
      select.appendChild(option);
    }
    select.value = selectedId || selection;
    const mode = ['single', 'grid'].includes(presentation.layout) ? presentation.layout : state?.mode || 'single';
    const visible = mode === 'grid' ? cameras : cameras.filter(camera => camera.id === selectedId);
    gallery.dataset.mode = mode;
    gallery.dataset.density = presentation.density;
    privacyScope.textContent = presentation.privacyPresentation === 'compact'
      ? 'Viewing privacy only; Protect may still record.'
      : 'ATHENA privacy limits viewing here. It does not necessarily stop recording in UniFi Protect.';
    const ids = new Set(visible.map(camera => camera.id));
    for (const [id, tile] of tiles) if (!ids.has(id)) { tile.player.stop(); tile.figure.remove(); tiles.delete(id); }
    for (const camera of visible) {
      let tile = tiles.get(camera.id);
      if (!tile) {
        const figure = node('figure', 'frost-camera-tile');
        const caption = node('figcaption');
        const name = node('strong', '', camera.name);
        const zoom = widgetIconButton('Select ' + camera.name, 'camera', () => void action({
          operation: 'view', mode: 'single', cameraId: camera.id,
        }), doc);
        caption.append(name, zoom);
        const image = node('video');
        image.setAttribute('aria-label', camera.name + ' live camera');
        image.hidden = true;
        image.decoding = 'async';
        image.referrerPolicy = 'no-referrer';
        const updated = node('span', 'frost-camera-time', 'Waiting for preview');
        figure.append(image, caption, updated);
        const player = (options.createPlayer || createCameraLivePlayer)({ video: image, document: doc, fetcher,
          onError: error => { updated.textContent = error.message; },
          onPlaying: () => { updated.textContent = 'Live'; } });
        tile = { figure, image, updated, name, player };
        tiles.set(camera.id, tile);
      }
      tile.name.textContent = items.find(item => item.id === camera.id)?.label || camera.name;
      if (!camera.connected || !camera.adopted) {
        tile.player.stop();
        tile.updated.textContent = camera.connected ? 'Camera is not adopted' : 'Camera offline';
      }
      gallery.appendChild(tile.figure);
    }
    applyPrivacy();
    controls();
  }
  function accept(result, permit = false) {
    const changed = state ? state.revision !== result.state.revision : !result.state.privacy;
    if (changed) clearImages();
    if (result.state.privacy) localPrivate = true;
    else if (permit || changed) localPrivate = false;
    state = result.state;
    if (Array.isArray(result.cameras)) inventory = result.cameras;
    render();
  }
  async function previews(current) {
    if (privateNow()) return;
    const revision = state.revision;
    const visible = cameras.filter(camera => tiles.has(camera.id) && camera.connected && camera.adopted);
    await Promise.all(visible.map(async camera => {
      if (!active || current !== generation || privateNow() || state.revision !== revision) return;
      const tile = tiles.get(camera.id);
      await tile.player.start(camera.id, revision);
    }));
  }
  async function cycle(open = false) {
    if (!active || pending || changing) return;
    clearTimeout(timer);
    pending = true;
    const current = generation;
    controls();
    try {
      const result = await request({ operation: open ? 'open' : 'status' });
      if (!active || current !== generation) return;
      accept(result, open);
      notice(privateNow() ? `Display privacy is on. ${cameras.length} cameras available.` : '');
      await previews(current);
    } catch (error) {
      if (active && current === generation) { clearImages(); notice(error.message, true); }
    } finally {
      if (current === generation) {
        pending = false;
        controls();
        if (active) timer = setTimeout(() => void cycle(), 5000);
      }
    }
  }
  async function action(input, permit = false) {
    if (!active || changing) return;
    changing = true;
    generation++;
    const current = generation;
    clearTimeout(timer);
    for (const controller of controllers) controller.abort();
    pending = false;
    if (input.operation === 'privacy') { localPrivate = true; applyPrivacy(); }
    else clearImages();
    controls();
    try {
      const result = await request(input);
      if (!active || current !== generation) return;
      if (result.accepted !== true) throw new Error('Camera viewer change was not confirmed.');
      if (input.operation === 'view' && input.mode) {
        presentation = { ...presentation, layout: input.mode };
        options.onConfig?.(presentation);
      }
      accept(result, permit);
      notice(privateNow() ? 'Display privacy is on. No camera images are requested.' : '');
    } catch (error) {
      if (active && current === generation) { clearImages(); notice(error.message, true); }
    } finally {
      if (current === generation) { changing = false; controls(); timer = setTimeout(() => void cycle(), 0); }
    }
  }
  async function togglePrivacy() {
    await action({ operation: 'privacy', enabled: !privateNow() }, privateNow());
  }
  async function switchCamera(offset) {
    if (!cameras.length) return;
    const index = Math.max(0, cameras.findIndex(camera => camera.id === selectedId));
    await action({ operation: 'view', mode: 'single', cameraId: cameras[(index + offset + cameras.length) % cameras.length].id });
  }
  select.addEventListener('change', () => void action({ operation: 'view', mode: 'single', cameraId: select.value }));
  controls();
  return {
    element: panel,
    cameraChoices: () => inventory.map(camera => ({ value: camera.id, label: camera.name })),
    preview(target, value) {
      const group = node('div', 'frost-camera-gallery');
      group.dataset.mode = value.layout === 'grid' ? 'grid' : 'single';
      group.dataset.density = value.density;
      const items = value.cameraItems?.length ? value.cameraItems : inventory.map(camera => ({ id: camera.id, visible: true }));
      const selected = value.sections?.some(section => section.id === 'viewer' && !section.visible) ? []
        : items.filter(item => item.visible !== false && inventory.some(camera => camera.id === item.id));
      for (const item of value.layout === 'single' ? selected.slice(0, 1) : selected) {
        group.append(node('div', 'frost-camera-private', item.label || inventory.find(camera => camera.id === item.id).name));
      }
      target.append(group, node('p', 'frost-camera-privacy-scope', 'Preview only. No camera media requested. Viewing privacy does not stop Protect recording.'));
    },
    configure(value = {}) {
      presentation = value;
      panel.dataset.density = value.density || 'comfortable';
      panel.dataset.layout = value.layout || 'auto';
      panel.dataset.appearance = value.appearance || 'default';
      render();
      if (active) void previews(generation);
    },
    start() { if (active) return; active = true; generation++; applyPrivacy(); void cycle(true); },
    stop() {
      active = false;
      generation++;
      clearTimeout(timer);
      clearTimeout(expiryTimer);
      for (const controller of controllers) controller.abort();
      pending = changing = false;
      localPrivate = true;
      clearImages();
      applyPrivacy();
      controls();
    },
    clear() {
      this.stop();
      state = null;
      cameras = [];
      inventory = [];
      selectedId = '';
      select.replaceChildren();
      gallery.replaceChildren();
      tiles.clear();
      notice('Sign in to load camera status. Display privacy is on.');
    },
  };
}
