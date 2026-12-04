const TYPES = [['unraid', 'Unraid'], ['synology', 'Synology'], ['dream-wall', 'UniFi Dream Wall']];
const SOURCES = [['existing', 'Existing NAS telemetry'], ['unraid-api', 'Direct Unraid GraphQL API'],
  ['synology-api', 'Direct Synology DSM API'], ['unifi-native', 'Existing native UniFi connection'],
  ['home-assistant', 'Existing Home Assistant entity mapping'], ['metrics-json', 'HTTPS metrics adapter']];
const METRICS = [['cpuPercent', 'CPU (%)'], ['memoryPercent', 'Memory (%)'], ['diskPercent', 'Storage (%)'],
  ['gpuPercent', 'GPU (%)'], ['gpuMemoryPercent', 'GPU memory (%)'], ['uptimeSeconds', 'Uptime (seconds or boot timestamp)']];

function element(tag, text, className) {
  const result = document.createElement(tag);
  if (text) result.textContent = text;
  if (className) result.className = className;
  return result;
}

export async function mountInfrastructureAdmin(root, headers) {
  if (!root) return;
  root.replaceChildren();
  const list = element('div');
  const status = element('p', '', 'status-msg');
  status.setAttribute('role', 'status');
  const add = element('button', 'Add device', 'btn');
  const save = element('button', 'Save devices', 'btn btn-primary');
  add.type = save.type = 'button';
  const rows = new Map();
  function row(device) {
    const section = element('details', '', 'widget-admin-setup');
    const title = element('summary', device.name || 'New device');
    const fields = element('div', '', 'widget-admin-settings');
    const controls = new Map();
    function field(key, label, initial = '', choices, type = 'text') {
      const wrapper = element('div', '', 'form-group');
      const caption = element('label', label);
      const input = element(choices ? 'select' : 'input', '', 'input');
      input.id = `infrastructure-${device.id}-${key.replace(/\./g, '-')}`;
      caption.htmlFor = input.id;
      if (choices) for (const [value, name] of choices) {
        const option = element('option', name);
        option.value = value;
        input.append(option);
      }
      else { input.type = type; input.autocomplete = type === 'password' ? 'new-password' : 'off'; }
      if (type === 'checkbox') input.className = '';
      input.value = initial || '';
      wrapper.append(caption, input);
      fields.append(wrapper);
      controls.set(key, input);
      return input;
    }
    const name = field('name', 'Device name', device.name);
    name.maxLength = 80;
    name.addEventListener('input', () => { title.textContent = name.value || 'New device'; });
    const type = field('type', 'Device type', device.type || 'unraid', TYPES);
    const source = field('source', 'Read connection', device.source || 'existing', SOURCES);
    const sourceHint = element('p', '', 'form-hint');
    fields.append(sourceHint);
    const consoleUrl = field('consoleUrl', 'Device console / OS update page URL (optional)', device.consoleUrl, null, 'url');
    consoleUrl.placeholder = 'Direct NAS connections use their device origin if blank';
    field('apiUrl', 'HTTPS device origin / metrics adapter URL', device.apiUrl, null, 'url');
    field('username', 'DSM username', device.username);
    field('password', 'DSM password (blank keeps saved)', '', null, 'password').placeholder = device.passwordConfigured ? 'Configured' : 'Not configured';
    field('token', 'Unraid API key / adapter bearer token (blank keeps saved)', '', null, 'password').placeholder = device.tokenConfigured ? 'Configured' : 'Not configured';
    field('deviceId', 'Native Dream Wall device ID', device.deviceId);
    const discover = element('button', 'Find Dream Wall', 'btn');
    let picker;
    discover.type = 'button';
    fields.append(discover);
    discover.addEventListener('click', async () => {
      discover.disabled = true;
      status.textContent = 'Reading native UniFi inventory...';
      try {
        const response = await fetch('/api/admin/frost/infrastructure/unifi', { credentials: 'same-origin' });
        const payload = await response.json();
        if (!response.ok) throw new Error(payload.error || 'Native UniFi inventory failed');
        const select = element('select', '', 'input');
        select.setAttribute('aria-label', 'Select a Dream Wall');
        const empty = element('option', 'Select a Dream Wall');
        empty.value = '';
        select.append(empty);
        for (const device of payload.devices) {
          const option = element('option', device.name);
          option.value = device.id;
          select.append(option);
        }
        select.addEventListener('change', () => { controls.get('deviceId').value = select.value; });
        picker?.remove();
        picker = select;
        select.hidden = source.value !== 'unifi-native';
        discover.after(select);
        status.textContent = payload.devices.length ? 'Select the console to monitor.' : 'No Dream Wall found in the complete native inventory.';
      } catch (error) { status.textContent = error.message; }
      finally { discover.disabled = false; }
    });
    field('updateEntity', 'OS/firmware update entity (Home Assistant, optional)', device.updateEntity);
    const hint = element('p', 'Optional Home Assistant sensors supplement or replace individual readings from any connection; leave unmapped fields blank. Only map an OS/firmware update entity, not an app/package. Reads reuse the configured Home Assistant connection. Direct NAS APIs do not expose OS update availability here; map an entity or use a metrics adapter. Unknown never means up to date.', 'form-hint');
    fields.append(hint);
    for (const [key, label] of METRICS) field('mapping.' + key, 'Home Assistant ' + label + ' entity', device.mapping?.[key]);
    const clear = field('clearCredentials', 'Clear saved credentials', '', null, 'checkbox');
    const remove = element('button', 'Remove device', 'btn');
    remove.type = 'button';
    remove.addEventListener('click', () => { rows.delete(device.id); section.remove(); });
    fields.append(remove);
    function visibility() {
      const selected = source.value;
      sourceHint.textContent = {
        existing: 'Uses the existing NAS telemetry. Optional explicit Home Assistant sensors supplement or replace individual readings; leave unmapped fields blank. No device credentials are needed here.',
        'unifi-native': 'Uses the UniFi connection already configured in Admin. Select the Dream Wall; its credentials stay there.',
        'home-assistant': 'Uses the existing Home Assistant telemetry connection. Map only the sensors for this device.',
      }[selected] || '';
      sourceHint.hidden = !sourceHint.textContent;
      for (const [key, input] of controls) {
        const show = key === 'apiUrl' ? ['unraid-api', 'synology-api', 'metrics-json'].includes(selected)
            : ['username', 'password'].includes(key) ? selected === 'synology-api'
              : key === 'token' ? ['unraid-api', 'metrics-json'].includes(selected)
                : key === 'clearCredentials' ? ['unraid-api', 'synology-api', 'metrics-json'].includes(selected)
                  : key === 'deviceId' ? selected === 'unifi-native' : true;
        input.parentElement.hidden = !show;
      }
      discover.hidden = selected !== 'unifi-native';
      if (picker) picker.hidden = selected !== 'unifi-native';
    }
    source.addEventListener('change', visibility);
    type.addEventListener('change', () => {
      source.value = type.value === 'dream-wall' ? 'unifi-native' : 'existing';
      visibility();
    });
    visibility();
    section.append(title, fields);
    list.append(section);
    rows.set(device.id, () => {
      const value = { id: device.id, mapping: {} };
      for (const [key, input] of controls) {
        if (key.startsWith('mapping.')) {
          if (input.value.trim()) value.mapping[key.slice(8)] = input.value.trim();
        } else value[key] = input === clear ? clear.checked : input.type === 'password' ? input.value : input.value.trim();
      }
      return value;
    });
    return section;
  }
  add.addEventListener('click', () => {
    if (rows.size >= 12) { status.textContent = 'A maximum of 12 devices is supported.'; return; }
    row({ id: crypto.randomUUID(), name: '', type: 'unraid', source: 'existing' }).open = true;
  });
  save.addEventListener('click', async () => {
    save.disabled = true;
    status.textContent = 'Saving devices...';
    try {
      const response = await fetch('/api/admin/frost/infrastructure', {
        method: 'PUT', credentials: 'same-origin', headers: { ...await headers(), 'Content-Type': 'application/json' },
        body: JSON.stringify({ devices: [...rows.values()].map(read => read()) }),
      });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.error || 'Device settings were not saved');
      list.replaceChildren(); rows.clear();
      payload.devices.forEach(row);
      status.textContent = 'Devices saved. Refresh Infrastructure to load the new configuration.';
    } catch (error) { status.textContent = error.message; }
    finally { save.disabled = false; }
  });
  root.append(element('p', 'Name and connect only the devices you have. Empty means no devices. Credentials stay encrypted on the server. Device updater links always show a warning; Athena does not install firmware.', 'form-hint'),
    list, add, save, status);
  add.disabled = save.disabled = true;
  try {
    const response = await fetch('/api/admin/frost/infrastructure', { credentials: 'same-origin' });
    const payload = await response.json();
    if (!response.ok) throw new Error(payload.error || 'Device settings could not be loaded');
    payload.devices.forEach(row);
    add.disabled = save.disabled = false;
  } catch (error) { status.textContent = error.message; }
}
