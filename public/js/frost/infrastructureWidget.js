import { enhanceFrostDialog } from './dialogWindow.js?v=4';

const NS = 'http://www.w3.org/2000/svg';
const METRICS = [['cpuPercent', 'CPU'], ['memoryPercent', 'Memory'], ['gpuPercent', 'GPU'],
  ['gpuMemoryPercent', 'VRAM'], ['diskPercent', 'Storage']];
const TYPES = { unraid: 'Unraid', synology: 'Synology', 'dream-wall': 'UniFi Dream Wall' };

function node(tag, className, text) {
  const result = document.createElement(tag);
  if (className) result.className = className;
  if (text !== undefined) result.textContent = text;
  return result;
}

function svg(tag, attributes) {
  const result = document.createElementNS(NS, tag);
  for (const [name, value] of Object.entries(attributes)) result.setAttribute(name, String(value));
  return result;
}

export function updateWarning(device) {
  const effect = device.type === 'dream-wall'
    ? 'Network, internet, Wi-Fi and remote access may disconnect. Athena may become unreachable.'
    : 'Storage shares, apps, containers, VMs and active transfers may stop. The NAS may reboot; Athena may become unreachable if it runs there.';
  return `${effect} Check backups, finish active work and review the vendor release notes first. `
    + 'This opens the device console. Nothing is installed by Athena; find and start the OS/firmware update there.';
}

export function safeConsoleUrl(value) {
  try {
    const url = new URL(value);
    return ['https:', 'http:'].includes(url.protocol) && !url.username && !url.password ? url.href : '';
  } catch { return ''; }
}

function openUpdateWarning(device, trigger) {
  const target = safeConsoleUrl(device.consoleUrl);
  if (!target) return;
  const dialog = node('dialog', 'frost-infra-confirm');
  const body = node('div');
  const message = node('p', '', updateWarning(device));
  message.id = 'frost-infrastructure-update-warning';
  dialog.setAttribute('aria-describedby', message.id);
  const actions = node('div', 'frost-infra-confirm-actions');
  const cancel = node('button', '', 'Cancel');
  cancel.type = 'button';
  const proceed = node('a', '', 'Open device page');
  proceed.href = target;
  proceed.target = '_blank';
  proceed.rel = 'noopener noreferrer';
  proceed.addEventListener('click', () => dialog.close());
  cancel.addEventListener('click', () => dialog.close());
  dialog.addEventListener('close', () => { dialog.remove(); trigger.focus(); }, { once: true });
  actions.append(cancel, proceed);
  body.append(message);
  const popup = enhanceFrostDialog(dialog, { title: `Update ${device.name}?`, content: body,
    footer: actions, close: () => dialog.close(), document });
  document.body.append(dialog);
  popup.show();
  cancel.focus();
}

function resource(label) {
  const root = node('div', 'frost-infra-resource');
  const graph = svg('svg', { viewBox: '0 0 64 64', 'aria-hidden': 'true' });
  const track = svg('circle', { cx: 32, cy: 32, r: 27, class: 'frost-infra-track' });
  const arc = svg('circle', { cx: 32, cy: 32, r: 27, pathLength: 100, class: 'frost-infra-arc' });
  const value = node('span', 'frost-infra-value');
  const dial = node('div', 'frost-infra-dial');
  graph.append(track, arc);
  dial.append(graph, value);
  root.append(dial, node('span', 'frost-infra-label', label));
  return { root, update(raw, at) {
    const measured = typeof raw === 'number' && Number.isFinite(raw) && raw >= 0 && raw <= 100 && Boolean(at);
    root.dataset.available = String(measured);
    root.setAttribute('aria-label', measured ? `${label}: ${Math.round(raw)}%` : `${label}: unavailable`);
    value.textContent = measured ? `${Math.round(raw)}` : '\u2014';
    arc.style.strokeDashoffset = String(measured ? 100 - raw : 100);
  } };
}

export function createInfrastructureRenderer(container, formatUptime) {
  const cards = new Map();
  function makeCard() {
    const root = node('section', 'frost-cc-system frost-infra-device');
    const header = node('div', 'frost-cc-system-heading');
    const identity = node('div', 'frost-infra-identity');
    const name = node('h3');
    const consoleLink = node('a', 'frost-infra-console');
    consoleLink.target = '_blank';
    consoleLink.rel = 'noopener noreferrer';
    const kind = node('span', 'frost-infra-kind');
    const glyph = node('span', 'frost-infra-device-icon');
    glyph.setAttribute('aria-hidden', 'true');
    const copy = node('div');
    copy.append(name, kind);
    identity.append(glyph, copy);
    const update = node('button', 'frost-infra-update');
    update.type = 'button';
    const icon = svg('svg', { viewBox: '0 0 24 24', 'aria-hidden': 'true' });
    const path = svg('path', {});
    icon.append(path);
    update.append(icon);
    header.append(identity, update);
    const metrics = node('div', 'frost-infra-metrics');
    const fields = new Map(METRICS.map(([key, label]) => {
      const field = resource(label);
      metrics.append(field.root);
      return [key, field];
    }));
    const status = node('div', 'frost-infra-status');
    const uptime = node('span');
    const error = node('span');
    error.setAttribute('role', 'status');
    status.append(uptime, error);
    const details = node('p', 'frost-infra-details');
    root.append(header, metrics, status, details);
    let device;
    update.addEventListener('click', () => openUpdateWarning(device, update));
    return { root, render(value) {
      device = value;
      const target = safeConsoleUrl(value.consoleUrl);
      if (target) {
        consoleLink.textContent = value.name;
        consoleLink.href = target;
        consoleLink.title = `Open ${value.name} console`;
        name.replaceChildren(consoleLink);
      } else {
        name.textContent = value.name;
      }
      kind.textContent = TYPES[value.type] || 'Device';
      glyph.textContent = value.type === 'dream-wall' ? '\u25a5' : '\u25a4';
      const now = Date.now();
      const observed = Date.parse(value.checkedAt);
      const fresh = Number.isFinite(observed) && observed <= now + 60000 && now - observed <= 120000;
      const updateAt = Date.parse(value.update?.checkedAt);
      const updateFresh = Number.isFinite(updateAt) && updateAt <= now + 60000 && now - updateAt <= 300000;
      const state = updateFresh ? value.update?.state || 'unknown' : 'unknown';
      update.dataset.state = state;
      path.setAttribute('d', state === 'current' ? 'm5 12 4 4L19 6'
        : state === 'unknown' ? 'M9 8a3 3 0 1 1 4 3c-1 .5-1 1-1 3m0 3v1'
          : 'M12 3v12m-5-5 5 5 5-5M4 17v4h16v-4');
      const label = `${value.name}: ${state === 'available' ? 'OS/firmware update available'
        : state === 'current' ? 'OS/firmware is current' : state === 'installing' ? 'Update in progress'
          : 'OS/firmware update status unknown'}${value.update?.latest ? ' (' + value.update.latest + ')' : ''}. `
        + (target ? 'Open device page with warning.' : 'Configure the console URL in Admin.');
      update.title = label;
      update.setAttribute('aria-label', label);
      update.disabled = !target || state === 'installing';
      const missing = [];
      for (const [key, field] of fields) {
        field.root.hidden = ['gpuPercent', 'gpuMemoryPercent'].includes(key) && value.type !== 'unraid';
        field.update(fresh ? value[key] : null, fresh ? value.checkedAt : null);
        if (!field.root.hidden && field.root.dataset.available === 'false') {
          missing.push(METRICS.find(([metric]) => metric === key)[1]);
        }
      }
      uptime.textContent = fresh && typeof value.uptimeSeconds === 'number'
        ? formatUptime(value.uptimeSeconds) || '' : '';
      uptime.title = uptime.textContent ? 'Uptime' : '';
      error.textContent = [value.error || (!fresh ? 'Readings unavailable' : ''), value.updateError].filter(Boolean).join(' ');
      details.textContent = [
        missing.length ? `Unavailable: ${missing.join(', ')}.` : '',
        state === 'unknown' ? 'OS update status unknown.' : state === 'available' ? 'OS update available.'
          : state === 'installing' ? 'OS update in progress.' : '',
        state !== 'current' && updateFresh && value.update?.installed ? `Installed: ${value.update.installed}.` : '',
        state !== 'current' && updateFresh && value.update?.latest ? `Latest: ${value.update.latest}.` : '',
        target ? '' : 'Console link not configured. Set it in Admin > Widgets > Infrastructure.',
      ].filter(Boolean).join(' ');
      details.hidden = !details.textContent;
      root.title = value.checkedAt ? `Read ${new Date(value.checkedAt).toLocaleTimeString()}` : 'No current readings';
    } };
  }
  return infrastructure => {
    if (!Array.isArray(infrastructure?.devices)) {
      cards.clear();
      container.replaceChildren(node('p', 'frost-cc-empty-state', 'Infrastructure unavailable. Refresh to retry.'));
      return;
    }
    const devices = infrastructure.devices;
    const ids = new Set(devices.map(device => device.id));
    for (const [id, card] of cards) if (!ids.has(id)) { card.root.remove(); cards.delete(id); }
    if (!devices.length) {
      container.replaceChildren(node('p', 'frost-cc-empty-state', 'Add devices in Admin > Widgets > Infrastructure.'));
      return;
    }
    container.querySelector('.frost-cc-empty-state')?.remove();
    for (const [index, device] of devices.entries()) {
      if (!cards.has(device.id)) cards.set(device.id, makeCard());
      const card = cards.get(device.id);
      if (container.children[index] !== card.root) {
        const next = container.children[index];
        if (next) container.insertBefore(card.root, next);
        else container.append(card.root);
      }
      card.render(device);
    }
  };
}
