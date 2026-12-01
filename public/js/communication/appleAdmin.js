export async function mountAppleAuthAdmin(host, options = {}) {
  const document = host.ownerDocument;
  const endpoint = options.endpoint || '/api/admin/communication/apple-auth';
  const request = options.fetch || globalThis.fetch.bind(globalThis);
  const root = document.createElement('section');
  const heading = document.createElement('h4');
  heading.textContent = 'Sign in with Apple (Athena website only)';
  const note = document.createElement('p');
  note.textContent = 'Separate from iCloud service access. Requires an Apple Developer Services ID linked to a Sign in with Apple-enabled primary App ID, registered website domain and exact HTTPS return URL, Team ID, Key ID and P-256 .p8 private key. Account links use the verified Apple subject, never email or private relay matching.';
  const status = document.createElement('p');
  status.setAttribute('role', 'status');
  root.append(heading, note, status);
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
    const form = document.createElement('form');
    form.addEventListener('submit', event => event.preventDefault());
    root.append(form);
    function field(label, value, type = 'text') {
      const wrapper = document.createElement('label');
      wrapper.textContent = label;
      const input = document.createElement('input');
      input.type = type;
      input.value = value || '';
      input.autocomplete = type === 'password' ? 'new-password' : 'off';
      wrapper.append(input);
      form.append(wrapper);
      return input;
    }
    const enabled = field('Enable Apple website sign-in', '', 'checkbox');
    enabled.checked = settings.enabled;
    const clientId = field('Apple Services ID', settings.clientId);
    const teamId = field('Apple Developer Team ID', settings.teamId);
    const keyId = field('Apple signing Key ID', settings.keyId);
    const redirectUri = field('Exact HTTPS return URL ending /api/auth/apple/callback', settings.redirectUri, 'url');
    const keyWrapper = document.createElement('label');
    keyWrapper.textContent = settings.privateKeyConfigured
      ? 'New .p8 private key (saved encrypted; blank keeps it)' : '.p8 private key (saved encrypted)';
    const privateKey = document.createElement('textarea');
    privateKey.autocomplete = 'off';
    privateKey.spellcheck = false;
    keyWrapper.append(privateKey);
    form.append(keyWrapper);
    const save = document.createElement('button');
    save.type = 'button';
    save.textContent = 'Save Apple sign-in settings';
    save.addEventListener('click', async () => {
      save.disabled = true;
      const secret = privateKey.value;
      privateKey.value = '';
      try {
        await api('PUT', { appleEnabled: enabled.checked, appleClientId: clientId.value,
          appleTeamId: teamId.value, appleKeyId: keyId.value, appleRedirectUri: redirectUri.value,
          applePrivateKey: secret });
        status.textContent = 'Apple website sign-in settings saved.';
      } catch (error) { status.textContent = error.message; }
      finally { save.disabled = false; }
    });
    form.append(save);
    const password = field('Current local Athena password to link your Apple identity', '', 'password');
    const factor = field('Authenticator code or recovery key, if required', '');
    const link = document.createElement('button');
    link.type = 'button';
    link.textContent = 'Link Apple to this local Athena account';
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
    form.append(link);
    const links = document.createElement('p');
    links.textContent = settings.accountLinks.length
      ? 'Linked Athena accounts: ' + settings.accountLinks.map(item => item.username).join(', ')
      : 'No Apple identities linked yet. Save settings, then link your local Athena account.';
    form.append(links);
    for (const binding of settings.accountLinks) {
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.textContent = 'Unlink Apple from ' + binding.username;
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
      form.append(remove);
    }
  } catch (error) { status.textContent = error.message; }
  return { stop() { root.remove(); } };
}
