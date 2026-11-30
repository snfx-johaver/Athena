const ENDPOINT = '/api/admin/communication/accounts';
const LABELS = { google: 'Google', microsoft: 'Microsoft personal', apple: 'Apple iCloud' };
const SERVICES = { calendar: 'Calendar', contacts: 'Contacts', mail: 'Email', todo: 'Microsoft To Do' };
const OPTIONS = { google: ['calendar', 'contacts', 'mail'], microsoft: ['calendar', 'contacts', 'mail', 'todo'],
  apple: ['calendar', 'contacts', 'mail'] };

export async function mountAccountsAdmin(host, options = {}) {
  const document = host.ownerDocument;
  const request = options.fetch || globalThis.fetch.bind(globalThis);
  const endpoint = options.endpoint || ENDPOINT;
  let stopped = false;
  let state;
  const root = document.createElement('section');
  root.className = 'communication-accounts-admin';
  const heading = document.createElement('h3');
  heading.textContent = 'Connected personal accounts';
  const note = document.createElement('p');
  note.textContent = assistantText('Reuse existing application registrations where supported; connect only to grant selected services. Athena stores its provider credentials encrypted in the Admin database. Frost tools/widgets use these same services through OpenClaw. Native tokens are never imported or changed.');
  const status = document.createElement('p');
  status.setAttribute('role', 'status');
  status.setAttribute('aria-live', 'polite');
  const content = document.createElement('div');
  root.append(heading, note, status, content);
  host.replaceChildren(root);
  async function api(path, method = 'GET', value) {
    const headers = { ...(await options.headers?.()), ...(value === undefined ? {} : { 'Content-Type': 'application/json' }) };
    if (method !== 'GET' && !headers['X-CSRF-Token'] && !headers['x-csrf-token'] && options.csrfToken) {
      headers['X-CSRF-Token'] = typeof options.csrfToken === 'function' ? await options.csrfToken() : options.csrfToken;
    }
    const response = await request(endpoint + path, { method, credentials: 'same-origin', cache: 'no-store',
      headers, ...(value === undefined ? {} : { body: JSON.stringify(value) }) });
    const body = await response.json();
    if (!response.ok) throw new Error(body.error || 'Account request failed');
    return body;
  }
  function node(tag, text, parent) {
    const element = document.createElement(tag);
    if (text) element.textContent = text;
    parent?.append(element);
    return element;
  }
  function field(form, label, name, value = '', type = 'text') {
    const wrapper = node('label', label, form);
    const input = node('input', '', wrapper);
    input.name = name;
    input.type = type;
    input.value = value;
    input.autocomplete = type === 'password' ? 'new-password' : 'off';
    input.maxLength = type === 'password' ? 8192 : 254;
    return input;
  }
  function button(parent, label, action) {
    const element = node('button', label, parent);
    element.type = 'button';
    element.addEventListener('click', async () => {
      element.disabled = true;
      status.textContent = '';
      try { await action(); }
      catch (error) { status.textContent = error.message || 'Account operation failed'; }
      finally { if (element.isConnected) element.disabled = false; }
    });
    return element;
  }
  function capabilityInputs(form, provider, selected = OPTIONS[provider]) {
    const group = node('fieldset', '', form);
    node('legend', provider === 'apple' ? 'Enable supported iCloud services'
      : 'Enable supported services (read/write consent)', group);
    const fields = OPTIONS[provider].map(capability => {
      const wrapper = node('label', '', group);
      const input = node('input', '', wrapper);
      input.type = 'checkbox';
      input.value = capability;
      input.checked = selected.includes(capability);
      wrapper.append(document.createTextNode(SERVICES[capability]));
      return input;
    });
    return () => fields.filter(input => input.checked).map(input => input.value);
  }
  async function refresh() {
    state = await api('');
    if (!stopped) render();
  }
  async function begin(provider, capabilities, accountId) {
    const result = await api('/oauth/' + provider + '/start', 'POST', { capabilities, ...(accountId ? { accountId } : {}) });
    if (result.device) {
      const device = result.device;
      const verification = new URL(device.verificationUri);
      if (verification.protocol !== 'https:' || !['microsoft.com', 'www.microsoft.com', 'login.microsoftonline.com'].includes(verification.hostname)) {
        throw new Error('Invalid Microsoft device verification URL');
      }
      const panel = node('section', '', content);
      node('h4', 'Authorize the existing Microsoft application', panel);
      node('p', 'Sign in with your personal Microsoft account. Enter only the code shown here, for this connection you just requested. This grants selected services to the existing registration; it does not change the native connection.', panel);
      const code = node('strong', device.userCode, panel);
      code.setAttribute('aria-label', 'Microsoft verification code');
      const link = node('a', 'Open Microsoft verification', panel);
      link.href = verification.href; link.target = '_blank'; link.rel = 'noopener noreferrer';
      node('p', 'After completing Microsoft consent, return here and check the connection. No new application key is required when the existing registration supports this flow.', panel);
      button(panel, 'Check completed Microsoft consent', async () => {
        const checked = await api('/oauth/' + provider + '/poll', 'POST', {});
        if (checked.status === 'complete') {
          panel.remove();
          await refresh();
          status.textContent = 'Personal Microsoft account connected with the existing application registration.';
        } else status.textContent = 'Microsoft consent is pending. Complete sign-in, then check again after '
          + String(checked.retryAfter || device.interval) + ' seconds.';
      });
      panel.scrollIntoView?.({ block: 'nearest' });
      return;
    }
    const url = new URL(result.url);
    const expected = provider === 'google' ? 'https://accounts.google.com' : 'https://login.microsoftonline.com';
    if (url.origin !== expected) throw new Error('Invalid provider authorization URL');
    (options.window || globalThis.window).location.assign(url.href);
  }
  function appleForm(parent, account) {
    const details = node('details', '', parent);
    node('summary', account ? 'Edit Apple account' : 'Connect an iCloud account', details);
    const form = node('form', '', details);
    form.addEventListener('submit', event => event.preventDefault());
    const label = field(form, 'Account label', 'label', account?.label || '');
    const username = field(form, 'Apple Account email', 'username', account?.username || '', 'email');
    const password = field(form, account ? 'New app-specific password (blank keeps saved password)' : 'App-specific password',
      'password', '', 'password');
    password.placeholder = 'xxxx-xxxx-xxxx-xxxx';
    const addressBook = field(form, 'CardDAV address book URL (optional; otherwise discover)', 'addressBookUrl', account?.addressBookUrl || '', 'url');
    addressBook.maxLength = 2048;
    const capabilities = capabilityInputs(form, 'apple', account?.capabilities);
    node('p', 'Requires Apple Account two-factor authentication and an app-specific password from account.apple.com. Never enter your main Apple Account password. Sign in with Apple does not grant iCloud access. Modern Reminders, calls and messaging are not available through this connection.', form);
    button(form, account ? 'Save Apple account' : 'Save iCloud connection', async () => {
      const secret = password.value;
      password.value = '';
      await api('/apple', 'PUT', {
        ...(account ? { id: account.id, enabled: account.enabled } : {}),
        label: label.value, capabilities: capabilities(),
        apple: { username: username.value, password: secret, addressBookUrl: addressBook.value },
      });
      status.textContent = 'Apple settings saved. Service availability is verified when used.';
      await refresh();
    });
  }
  function render() {
    content.replaceChildren();
    for (const provider of ['google', 'microsoft']) {
      const section = node('section', '', content);
      node('h4', LABELS[provider], section);
      const settings = state.providers[provider];
      node('p', settings.reuseNote || 'Reuse an existing application registration where available; reconnect only to grant service consent.', section);
      if (settings.reuseDiscovery && settings.reuseDiscovery !== 'available') {
        node('p', 'Some supported application sources could not be inspected. Existing connections are unchanged; no secret extraction or fallback registration was attempted.', section);
      }
      for (const source of settings.reusableApplications || []) {
        const reuse = node('div', '', section);
        node('strong', source.label, reuse);
        node('p', 'Source: ' + source.source + ' · Client ID: ' + source.clientId + ' · ' + source.status, reuse);
        for (const prerequisite of source.prerequisites || []) node('p', prerequisite, reuse);
        const use = button(reuse, 'Reuse this existing application', async () => {
          await api('/providers/' + provider, 'PUT', { sourceId: source.sourceId });
          await refresh();
          status.textContent = source.flow === 'device-code'
            ? 'Existing public application selected. Its client ID is pinned in Athena; native discovery is not required for provider operations. Connect to grant selected services.'
            : 'Existing application secret reference selected. Connect to grant selected services; no native tokens were copied or changed.';
        });
        use.disabled = source.usable !== true;
        if (!source.usable) node('p', 'The source does not expose a supported application-secret reference. Supply the existing web client secret below if available; Athena will not extract native secrets.', reuse);
      }
      const form = node('form', '', section);
      form.addEventListener('submit', event => event.preventDefault());
      if (settings.sourceId) node('p', settings.flow === 'device-code'
        ? 'Selected public application: ' + settings.sourceId + '. Client ID is pinned locally; native outages or registration changes do not switch Athena to another application.'
        : 'Selected reference: ' + settings.sourceId
          + '. Use its reuse button to retain the reference. Manual configuration below never copies a referenced secret.', form);
      const clientId = field(form, 'OAuth client ID', 'clientId', settings.clientId);
      const clientSecret = field(form, settings.clientSecretConfigured && !settings.sourceId
        ? 'Client secret (saved; blank keeps it)' : 'Client secret', 'clientSecret', '', 'password');
      let flow;
      if (provider === 'microsoft') {
        const wrapper = node('label', 'Authorization for this existing registration', form);
        flow = node('select', '', wrapper);
        for (const [value, label] of [['device-code', 'Public-client/device-code (no client secret)'],
          ['authorization-code', 'Existing confidential web client (client secret required)']]) {
          const option = node('option', label, flow);
          option.value = value;
        }
        flow.value = settings.flow;
        const showSecret = () => { clientSecret.parentElement.hidden = flow.value === 'device-code'; };
        flow.addEventListener('change', showSecret);
        showSecret();
      }
      node('p', settings.redirectUri ? 'Register this exact redirect URI: ' + settings.redirectUri
        : settings.oauthOriginError, form);
      node('p', provider === 'microsoft'
        ? 'Prefer the existing registration. Device-code needs personal-account support and public-client flows enabled, but no client secret or new redirect. Confidential web flow needs the displayed redirect URI and the existing app secret. Organization accounts are rejected.'
        : 'Prefer an existing Google web OAuth client and secret. Add the displayed redirect URI and enable Calendar, People and Gmail APIs for selected services if missing. Workspace accounts are not accepted; sensitive/restricted scopes may require Google verification.', form);
      button(form, 'Save ' + LABELS[provider] + ' application', async () => {
        const secret = clientSecret.value;
        clientSecret.value = '';
        await api('/providers/' + provider, 'PUT', { clientId: clientId.value, clientSecret: secret,
          ...(flow ? { flow: flow.value } : {}) });
        await refresh();
        status.textContent = 'Application settings saved. Connect or reconnect to grant service consent.';
      });
      const capabilities = capabilityInputs(form, provider);
      const connect = button(form, 'Connect ' + LABELS[provider], () => begin(provider, capabilities()));
      connect.disabled = settings.flow !== 'device-code' && !settings.redirectUri;
    }
    const appleSection = node('section', '', content);
    node('h4', LABELS.apple, appleSection);
    appleForm(appleSection);
    const list = node('section', '', content);
    node('h4', 'Configured connections', list);
    if (!state.accounts.length) node('p', 'No Athena provider accounts are configured. Legacy OpenClaw connections remain unchanged.', list);
    for (const account of state.accounts) {
      const row = node('article', '', list);
      node('h5', account.label + ' — ' + LABELS[account.provider], row);
      node('p', (account.enabled ? 'Enabled' : 'Disabled') + ' · '
        + account.capabilities.map(value => SERVICES[value]).join(', ') + ' · Saved configuration, not a live health check', row);
      if (account.provider === 'apple') appleForm(row, account);
      else {
        const settings = state.providers[account.provider];
        const reconnect = button(row, 'Reconnect (same account)', () => begin(account.provider, account.capabilities, account.id));
        reconnect.disabled = settings.flow !== 'device-code' && !settings.redirectUri;
      }
      button(row, account.enabled ? 'Disable' : 'Enable', async () => {
        await api('/' + encodeURIComponent(account.id), 'PATCH', { enabled: !account.enabled });
        await refresh();
      });
      button(row, 'Disconnect from Athena', async () => {
        const confirm = options.confirm || (message => (options.window || globalThis.window).confirm(message));
        if (!await confirm('Disconnect ' + account.label + ' from Athena? This removes its saved credentials, not provider data.')) return;
        await api('/' + encodeURIComponent(account.id), 'DELETE');
        await refresh();
      });
    }
  }
  try { await refresh(); } catch (error) { status.textContent = error.message; }
  const appleAuthHost = document.createElement('div');
  root.append(appleAuthHost);
  const { mountAppleAuthAdmin } = await import('./appleAdmin.js?v=1');
  const appleAuth = await mountAppleAuthAdmin(appleAuthHost, { ...options,
    endpoint: options.appleAuthEndpoint || '/api/admin/communication/apple-auth' });
  return { refresh, stop() { stopped = true; appleAuth.stop(); root.remove(); } };
}
import { assistantText } from '../frost/identity.js?v=4';

