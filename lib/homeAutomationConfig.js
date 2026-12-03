'use strict';

const object = value => Boolean(value && typeof value === 'object' && !Array.isArray(value));
const fail = (status, code) => { throw Object.assign(new Error(code), { status, code }); };
const HOME_WIDGET_FIELDS = [
  'homeAssistantMapping', 'homeAssistantUrl', 'homeAssistantMcpUrl', 'homeAssistantMcpToken',
  'clearHomeAssistantMcpUrl', 'clearHomeAssistantMcpToken',
  'homeAssistantMcpUrlEncrypted', 'homeAssistantMcpTokenEncrypted', 'homeAssistantMcpDisabled', 'homeAssistantMcpTokenDisabled',
];

function homeWidgetUpdate(input, current, modules, normalizeIds) {
  const scope = input.scope;
  if (scope !== undefined && !['widgets', 'home-automation'].includes(scope)) fail(400, 'Unknown widget settings scope');
  const isHome = id => modules.widgetModule(id) === 'home-automation';
  const inScope = id => scope === undefined || (scope === 'home-automation') === isHome(id);
  const requested = normalizeIds(input.enabled);
  if (requested.some(id => !inScope(id))) fail(400, 'Widget does not belong to this settings group');
  const hasHomeFields = HOME_WIDGET_FIELDS.some(key => Object.hasOwn(input, key))
    || object(input.controlWidgets) && Object.hasOwn(input.controlWidgets, 'vehicleMapping');
  if (scope === 'widgets' && hasHomeFields) fail(400, 'Home Automation settings require their own settings group');
  if (scope === 'home-automation' && object(input.controlWidgets)
      && Object.keys(input.controlWidgets).some(key => key !== 'vehicleMapping')) {
    fail(400, 'Non-home control settings do not belong to Home Automation');
  }
  const active = modules.isEnabled('home-automation');
  const previous = normalizeIds(current.enabled);
  const enabled = normalizeIds([...requested,
    ...previous.filter(id => !inScope(id) || !modules.widgetInstalled(id))]);
  const sameHomeSelection = previous.filter(isHome).every(id => enabled.includes(id))
    && enabled.filter(isHome).every(id => previous.includes(id));
  if (!active && (scope === 'home-automation' || hasHomeFields || !sameHomeSelection)) {
    fail(409, 'Enable Home Automation before changing its configuration');
  }
  return { enabled, writeHome: active && scope !== 'widgets' && (scope === 'home-automation' || hasHomeFields) };
}

function preserveHomeWidgetSettings(next, current) {
  for (const key of HOME_WIDGET_FIELDS) {
    if (Object.hasOwn(current, key)) next[key] = current[key];
    else delete next[key];
  }
  if (Object.hasOwn(current.controlWidgets || {}, 'vehicleMapping')) {
    next.controlWidgets.vehicleMapping = current.controlWidgets.vehicleMapping;
  } else delete next.controlWidgets.vehicleMapping;
}

function companionUrl(value) {
  let url;
  try { url = new URL(value); } catch { fail(400, 'invalid-companion-url'); }
  if (typeof value !== 'string' || value.length > 2000 || !['https:', 'http:'].includes(url.protocol)
      || url.username || url.password || url.search || url.hash
      || !['', '/'].includes(url.pathname)) fail(400, 'invalid-companion-url');
  if (url.protocol === 'http:' && !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
      && !/^10\.\d+\.\d+\.\d+$/.test(url.hostname)
      && !/^192\.168\.\d+\.\d+$/.test(url.hostname)
      && !/^172\.(1[6-9]|2\d|3[01])\.\d+\.\d+$/.test(url.hostname)
      && !url.hostname.endsWith('.local')) fail(400, 'companion-requires-https-or-private-network');
  return url.origin;
}

function createHomeAutomationConfig({ repository, crypto: cipher }) {
  let writes = Promise.resolve();
  async function load() {
    const stored = await repository.get('secrets', 'homeAutomation');
    if (stored === null) return { version: 1, provider: 'legacy' };
    if (!object(stored) || stored.version !== 1 || typeof stored.ciphertext !== 'string'
        || !cipher.isEncrypted(stored.ciphertext)) fail(503, 'home-automation-store-invalid');
    let value;
    try { value = JSON.parse(cipher.decrypt(stored.ciphertext)); }
    catch { fail(503, 'home-automation-store-unreadable'); }
    if (!object(value) || value.version !== 1 || !['legacy', 'companion'].includes(value.provider)) {
      fail(503, 'home-automation-store-invalid');
    }
    return value;
  }
  function update(change, actor) {
    const run = writes.then(async () => {
      const current = await load();
      const next = await change(current);
      await repository.set('secrets', 'homeAutomation', {
        version: 1, ciphertext: cipher.encrypt(JSON.stringify(next)),
      }, actor);
      return next;
    });
    writes = run.then(() => undefined, () => undefined);
    return run;
  }
  return { load, update };
}

module.exports = { object, fail, companionUrl, createHomeAutomationConfig, homeWidgetUpdate, preserveHomeWidgetSettings };
