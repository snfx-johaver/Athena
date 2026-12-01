const ENDPOINT = '/api/admin/communication/accounts';
const LABELS = { google: 'Google', microsoft: 'Microsoft personal', apple: 'Apple iCloud' };
const SERVICES = { calendar: 'Calendar', contacts: 'Contacts', mail: 'Email', todo: 'Microsoft To Do' };
const OPTIONS = { google: ['calendar', 'contacts', 'mail'], microsoft: ['calendar', 'contacts', 'mail', 'todo'],
  apple: ['calendar', 'contacts', 'mail'] };

export async function mountAccountsAdmin(host, options = {}) {
  const document = host.ownerDocument;
  const ui = communicationAdminUi(document, options);
  const request = options.fetch || globalThis.fetch.bind(globalThis);
  const endpoint = options.endpoint || ENDPOINT;
  let stopped = false;
  let state;
  const root = document.createElement('section');
  root.className = 'communication-accounts-admin';
  const heading = ui.title(root, 'Personal accounts', 'connect', 'h3');
  ui.help(heading, 'Personal accounts', assistantText('Connect once for Calendar, Contacts, Email and To Do. Credentials are encrypted in Athena; Frost uses the same services through OpenClaw. Existing native tokens stay unchanged. Only personal accounts are supported.'));
  const status = document.createElement('p');
  status.setAttribute('role', 'status');
  status.setAttribute('aria-live', 'polite');
  const content = document.createElement('div');
  status.className = 'communication-admin-status';
  content.className = 'communication-admin-grid';
  root.append(status, content);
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
    return ui.field(form, label, name, value, type);
  }
  function button(parent, label, action, icon = 'save', variant = '') {
    const element = node('button', label, parent);
    ui.action(element, label, icon, variant);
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
    group.className = 'communication-services';
    const legend = node('legend', 'Services', group);
    ui.help(legend, 'Service permissions', provider === 'apple'
      ? 'Select the iCloud services to enable. Modern Reminders, calls and messaging are not supported.'
      : 'Connect to approve read/write access for the selected services. Selecting a service is not proof of consent or connectivity.');
    const fields = OPTIONS[provider].map(capability => {
      const wrapper = node('label', '', group);
      const input = node('input', '', wrapper);
      input.type = 'checkbox';
      input.value = capability;
      input.checked = selected.includes(capability);
      const serviceIcon = { calendar: 'calendar', contacts: 'contacts', mail: 'mail', todo: 'todo' }[capability];
      const label = ui.title(wrapper, SERVICES[capability], serviceIcon, 'span');
      label.className = 'communication-service-label';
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
      panel.className = 'communication-admin-card communication-admin-wide';
      ui.title(panel, 'Microsoft consent', 'lock');
      node('p', 'Sign in with your personal account. Enter this code only for the connection you just requested.', panel);
      const code = node('strong', device.userCode, panel);
      code.setAttribute('aria-label', 'Microsoft verification code');
      const link = node('a', '', panel);
      ui.action(link, 'Sign in to Microsoft', 'connect', 'primary');
      link.href = verification.href; link.target = '_blank'; link.rel = 'noopener noreferrer';
      button(panel, 'Check connection', async () => {
        const checked = await api('/oauth/' + provider + '/poll', 'POST', {});
        if (checked.status === 'complete') {
          panel.remove();
          await refresh();
          status.textContent = 'Microsoft personal account connected.';
        } else status.textContent = 'Microsoft consent is pending. Complete sign-in, then check again after '
          + String(checked.retryAfter || device.interval) + ' seconds.';
      }, 'refresh');
      ui.enhance(panel);
      panel.scrollIntoView?.({ block: 'nearest' });
      return;
    }
    const url = new URL(result.url);
    const expected = provider === 'google' ? 'https://accounts.google.com' : 'https://login.microsoftonline.com';
    if (url.origin !== expected) throw new Error('Invalid provider authorization URL');
    (options.window || globalThis.window).location.assign(url.href);
  }
  function appleForm(parent, account) {
    const details = ui.disclosure(parent, account ? 'Edit connection' : 'Connect iCloud');
    const form = node('form', '', details);
    form.addEventListener('submit', event => event.preventDefault());
    const label = field(form, 'Account label', 'label', account?.label || '');
    const username = field(form, 'Apple Account email', 'username', account?.username || '', 'email');
    const password = field(form, account ? 'App password (saved)' : 'App-specific password',
      'password', '', 'password');
    password.placeholder = 'xxxx-xxxx-xxxx-xxxx';
    const advanced = ui.disclosure(form, 'Advanced');
    const addressBook = field(advanced, 'Address book URL (optional)', 'addressBookUrl', account?.addressBookUrl || '', 'url');
    addressBook.maxLength = 2048;
    const capabilities = capabilityInputs(form, 'apple', account?.capabilities);
    const assistance = ui.title(form, 'App password required', 'lock', 'span');
    const appleSetup = node('a', 'Apple account');
    appleSetup.href = 'https://account.apple.com/';
    ui.help(assistance, 'iCloud connection', 'Use an app-specific password with Apple two-factor authentication, never your main Apple password. A blank password keeps the saved one. Website sign-in is separate from iCloud access.',
      [appleSetup]);
    button(form, account ? 'Save connection' : 'Connect iCloud', async () => {
      const secret = password.value;
      password.value = '';
      await api('/apple', 'PUT', {
        ...(account ? { id: account.id, enabled: account.enabled } : {}),
        label: label.value, capabilities: capabilities(),
        apple: { username: username.value, password: secret, addressBookUrl: addressBook.value },
      });
      status.textContent = 'Apple settings saved. Service availability is verified when used.';
      await refresh();
    }, 'connect', 'primary');
  }
  function render() {
    content.replaceChildren();
    for (const provider of ['google', 'microsoft']) {
      const settings = state.providers[provider];
      const configured = !!settings.clientId || !!settings.sourceId;
      const { element: section, heading: providerHeading } = ui.card(content, LABELS[provider],
        provider === 'google' ? 'connect' : 'grid', configured ? 'Application saved' : 'Setup required');
      const applicationSetup = node('a', provider === 'google' ? 'Google Cloud setup' : 'Microsoft application setup');
      if (provider === 'google') applicationSetup.href = 'https://console.cloud.google.com/apis/credentials';
      else applicationSetup.href = 'https://entra.microsoft.com/';
      ui.help(providerHeading, LABELS[provider], provider === 'microsoft'
        ? 'Use an existing personal-account application. Device code needs public-client flows, but no secret or redirect. Web authorization needs the exact redirect and existing secret. Organization accounts are not supported.'
        : 'Use an existing web OAuth client and secret. Enable Calendar, People and Gmail APIs for selected services. Add the exact redirect below. Workspace accounts are not supported; Google verification may be required.',
      [applicationSetup]);
      const form = node('form', '', section);
      form.addEventListener('submit', event => event.preventDefault());
      const setup = ui.disclosure(form, 'Application setup');
      if (settings.reuseDiscovery && settings.reuseDiscovery !== 'available') {
        node('p', 'Application discovery incomplete. Existing connections are unchanged.', setup).className = 'form-hint';
      }
      if (settings.reuseNote) {
        const info = ui.title(setup, 'Existing application', 'info', 'span');
        ui.help(info, 'Application discovery', settings.reuseNote);
      }
      for (const source of settings.reusableApplications || []) {
        const reuse = node('div', '', setup);
        reuse.className = 'communication-reuse';
        node('strong', source.label, reuse);
        ui.help(reuse, 'Reuse ' + source.label, 'Source: ' + source.source + '. Client ID: ' + source.clientId
          + '. ' + source.status + '. ' + (source.prerequisites || []).join(' '));
        const use = button(reuse, 'Use application', async () => {
          await api('/providers/' + provider, 'PUT', { sourceId: source.sourceId });
          await refresh();
          status.textContent = 'Application selected. Connect to approve services.';
        }, 'connect');
        use.disabled = source.usable !== true;
        if (!source.usable) node('p', 'Existing client secret required. Native secrets are not imported.', reuse);
      }
      if (settings.sourceId) node('p', 'Selected application: ' + settings.sourceId, setup).className = 'form-hint';
      const clientId = field(setup, 'Client ID', 'clientId', settings.clientId);
      const clientSecret = field(form, settings.clientSecretConfigured && !settings.sourceId
        ? 'Client secret (saved)' : 'Client secret', 'clientSecret', '', 'password');
      setup.append(clientSecret.parentElement);
      let flow;
      if (provider === 'microsoft') {
        const wrapper = node('label', 'Sign-in method', setup);
        wrapper.className = 'form-group';
        flow = node('select', '', wrapper);
        flow.className = 'input';
        for (const [value, label] of [['device-code', 'Device code'],
          ['authorization-code', 'Web authorization']]) {
          const option = node('option', label, flow);
          option.value = value;
        }
        flow.value = settings.flow;
        const showSecret = () => { clientSecret.parentElement.hidden = flow.value === 'device-code'; };
        flow.addEventListener('change', showSecret);
        showSecret();
      }
      if (settings.redirectUri) {
        const redirect = field(setup, 'Redirect URI', 'redirectUri', settings.redirectUri, 'url');
        redirect.readOnly = true; redirect.maxLength = 2048;
      } else if (settings.oauthOriginError) node('p', settings.oauthOriginError, setup).setAttribute('role', 'status');
      button(setup, 'Save application', async () => {
        const secret = clientSecret.value;
        clientSecret.value = '';
        await api('/providers/' + provider, 'PUT', { clientId: clientId.value, clientSecret: secret,
          ...(flow ? { flow: flow.value } : {}) });
        await refresh();
        status.textContent = 'Application saved. Connect to approve services.';
      }, 'save', 'primary');
      const capabilities = capabilityInputs(form, provider);
      const connect = button(form, 'Connect ' + LABELS[provider], () => begin(provider, capabilities()), 'connect', 'primary');
      connect.disabled = !configured || settings.flow !== 'device-code' && !settings.redirectUri;
    }
    const { element: appleSection, heading: appleHeading } = ui.card(content, LABELS.apple, 'cloud',
      state.accounts.some(account => account.provider === 'apple') ? 'Connection saved' : 'Setup required');
    const appleSetup = node('a', 'Apple account');
    appleSetup.href = 'https://account.apple.com/';
    ui.help(appleHeading, 'Apple iCloud', 'One app-specific password for Calendar, Contacts and iCloud Mail. This does not enable website sign-in.',
      [appleSetup]);
    appleForm(appleSection);
    const list = node('section', '', content);
    list.className = 'communication-admin-wide';
    node('h4', 'Connections', list);
    if (!state.accounts.length) node('p', 'No connected accounts.', list).className = 'form-hint';
    for (const account of state.accounts) {
      const row = node('article', '', list);
      row.className = 'communication-account-row';
      node('h5', account.label + ' — ' + LABELS[account.provider], row);
      node('p', (account.enabled ? 'Enabled' : 'Disabled') + ' · '
        + account.capabilities.map(value => SERVICES[value]).join(', '), row);
      ui.help(row, 'Connection status', 'Saved settings only, not a live health check. Reconnect to change provider consent. Disconnect removes Athena credentials, not provider data or provider-side consent.');
      if (account.provider === 'apple') appleForm(row, account);
      else {
        const settings = state.providers[account.provider];
        const reconnect = button(row, 'Reconnect', () => begin(account.provider, account.capabilities, account.id), 'refresh');
        reconnect.disabled = settings.flow !== 'device-code' && !settings.redirectUri;
      }
      button(row, account.enabled ? 'Disable' : 'Enable', async () => {
        await api('/' + encodeURIComponent(account.id), 'PATCH', { enabled: !account.enabled });
        await refresh();
      });
      button(row, 'Disconnect', async () => {
        const confirm = options.confirm || (message => (options.window || globalThis.window).confirm(message));
        if (!await confirm('Disconnect ' + account.label + ' from Athena? This removes its saved credentials, not provider data.')) return;
        await api('/' + encodeURIComponent(account.id), 'DELETE');
        await refresh();
      }, 'trash', 'danger');
    }
    ui.enhance(root);
  }
  try { await refresh(); } catch (error) { status.textContent = error.message; }
  const appleAuthHost = document.createElement('div');
  root.append(appleAuthHost);
  const { mountAppleAuthAdmin } = await import('./appleAdmin.js?v=2');
  const appleAuth = await mountAppleAuthAdmin(appleAuthHost, { ...options,
    endpoint: options.appleAuthEndpoint || '/api/admin/communication/apple-auth' });
  ui.enhance(root);
  return { refresh, stop() { stopped = true; appleAuth.stop(); root.remove(); } };
}
import { assistantText } from '../frost/identity.js?v=4';

import { communicationAdminUi } from './adminUi.js?v=1';

