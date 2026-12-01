import { communicationAdminUi } from './adminUi.js?v=2';

export async function mountAppleAuthAdmin(host, options = {}) {
  const document = host.ownerDocument;
  const ui = communicationAdminUi(document, options);
  const endpoint = options.endpoint || '/api/admin/communication/apple-auth';
  const request = options.fetch || globalThis.fetch.bind(globalThis);
  const root = document.createElement('section');
  root.className = 'communication-admin-card';
  const heading = ui.title(root, 'Apple website sign-in', 'lock');
  const developerSetup = document.createElement('a');
  developerSetup.textContent = 'Apple Developer setup';
  developerSetup.href = 'https://developer.apple.com/account/resources/identifiers/list/serviceId';
  ui.help(heading, 'Apple website sign-in', 'Website login only, not iCloud access. Requires an Apple Developer membership, Services ID linked to an enabled primary App ID, registered domain, exact HTTPS return URL, Team ID, Key ID and P-256 .p8 key. Identities are explicitly linked, never matched by email.',
    [developerSetup]);
  const status = document.createElement('p');
  status.setAttribute('role', 'status');
  status.className = 'communication-admin-status';
  root.append(status);
  host.replaceChildren(root);
  async function api(method, body) {
    const response = await request(endpoint, { method, credentials: 'same-origin', cache: 'no-store',
      headers: { ...(await options.headers?.()), ...(body ? { 'Content-Type': 'application/json' } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}) });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || 'Apple auth settings request failed');
    return data;
  }
  try {
    const settings = await api('GET');
    ui.node('span', settings.enabled ? 'Enabled' : 'Not enabled', heading, 'communication-state');
    const setup = ui.disclosure(root, 'Configure sign-in');
    const form = document.createElement('form');
    form.addEventListener('submit', event => event.preventDefault());
    setup.append(form);
    function field(label, value, type = 'text') {
      const wrapper = document.createElement('label');
      wrapper.className = type === 'checkbox' ? 'communication-toggle' : 'form-group';
      wrapper.textContent = label;
      const input = document.createElement('input');
      input.type = type;
      if (type !== 'checkbox') input.className = 'input';
      input.value = value || '';
      input.autocomplete = type === 'password' ? 'new-password' : 'off';
      wrapper.append(input);
      form.append(wrapper);
      return input;
    }
    const enabled = field('Website sign-in', '', 'checkbox');
    enabled.checked = settings.enabled;
    const clientId = field('Apple Services ID', settings.clientId);
    const teamId = field('Team ID', settings.teamId);
    const keyId = field('Key ID', settings.keyId);
    const redirectUri = field('Return URL', settings.redirectUri, 'url');
    const keyWrapper = document.createElement('label');
    keyWrapper.textContent = settings.privateKeyConfigured
      ? 'Private key (saved)' : 'Private key (.p8)';
    keyWrapper.className = 'form-group';
    const privateKey = document.createElement('textarea');
    privateKey.autocomplete = 'off';
    privateKey.className = 'input';
    privateKey.rows = 4;
    privateKey.spellcheck = false;
    keyWrapper.append(privateKey);
    form.append(keyWrapper);
    const save = document.createElement('button');
    save.type = 'button';
    ui.action(save, 'Save sign-in', 'save', 'primary');
    save.addEventListener('click', async () => {
      save.disabled = true;
      const secret = privateKey.value;
      privateKey.value = '';
      try {
        await api('PUT', { appleEnabled: enabled.checked, appleClientId: clientId.value,
          appleTeamId: teamId.value, appleKeyId: keyId.value, appleRedirectUri: redirectUri.value,
          applePrivateKey: secret });
        heading.querySelector('.communication-state').textContent = enabled.checked ? 'Enabled' : 'Not enabled';
        status.textContent = 'Apple sign-in settings saved.';
      } catch (error) { status.textContent = error.message; }
      finally { save.disabled = false; }
    });
    form.append(save);
    const linking = ui.disclosure(root, 'Link your account');
    const linkingHeading = ui.title(linking, 'Verify local sign-in', 'lock', 'span');
    ui.help(linkingHeading, 'Link Apple identity', 'Enter your current local Athena password and MFA code or recovery key, if required. Apple opens for consent. Linking does not create an iCloud connection. A blank saved private key keeps the existing key.');
    const password = field('Current Athena password', '', 'password');
    const factor = field('MFA code or recovery key', '');
    linking.append(password.parentElement, factor.parentElement);
    const link = document.createElement('button');
    link.type = 'button';
    ui.action(link, 'Link Apple', 'connect');
    link.addEventListener('click', async () => {
      link.disabled = true;
      const currentPassword = password.value;
      const proof = factor.value.trim();
      password.value = ''; factor.value = '';
      try {
        const headers = await options.headers?.();
        const response = await request('/api/auth/apple/start', { method: 'POST', credentials: 'same-origin',
          cache: 'no-store', headers: { ...headers, 'Content-Type': 'application/json' },
          body: JSON.stringify({ link: true, currentPassword,
            ...(proof.startsWith('athena-recovery_') ? { recoveryKey: proof } : { code: proof }) }) });
        const result = await response.json();
        if (!response.ok) throw new Error(result.error || 'Apple account linking failed');
        const url = new URL(result.url);
        if (url.origin !== 'https://appleid.apple.com' || url.pathname !== '/auth/authorize') throw new Error('Invalid Apple authorization URL');
        (options.window || globalThis.window).location.assign(url.href);
      } catch (error) { status.textContent = error.message; link.disabled = false; }
    });
    linking.append(link);
    const links = document.createElement('p');
    links.textContent = settings.accountLinks.length
      ? 'Linked Athena accounts: ' + settings.accountLinks.map(item => item.username).join(', ')
      : 'No linked identities.';
    linking.append(links);
    for (const binding of settings.accountLinks) {
      const remove = document.createElement('button');
      remove.type = 'button';
      ui.action(remove, 'Unlink ' + binding.username, 'trash', 'danger');
      remove.addEventListener('click', async () => {
        const confirm = options.confirm || (message => (options.window || globalThis.window).confirm(message));
        if (!await confirm('Unlink this Apple identity? Its Apple-authenticated sessions will require sign-in again.')) return;
        remove.disabled = true;
        try {
          await api('PUT', { appleAccountLinks: settings.accountLinks.filter(item => item.subject !== binding.subject) });
          settings.accountLinks = settings.accountLinks.filter(item => item.subject !== binding.subject);
          remove.remove();
          status.textContent = 'Apple identity unlinked.';
        } catch (error) { status.textContent = error.message; remove.disabled = false; }
      });
      linking.append(remove);
    }
  } catch (error) { status.textContent = error.message; }
  ui.enhance(root);
  return { stop() { root.remove(); } };
}
