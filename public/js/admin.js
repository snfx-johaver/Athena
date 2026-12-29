// ============================================
// Athena Admin — My Space JavaScript
// ============================================

(function() {
  const assistantText = text => window.FrostPersona?.displayText(text) ?? text;
  let csrfToken = '';
  let aboutEditor = null;
  let postEditor = null;
  let heroMainTitleEditor = null;
  let heroTitleEditor = null;
  let heroSubtitleEditor = null;
  const customEditors = {};  // { pageId: { title: QuillInstance, body: QuillInstance } }
  let msClientId = '';
  let productModuleStates = {};
  let productModuleDefinitions = [];

  function moduleInstalled(id) { return productModuleStates[id]?.installed === true; }

  function moduleHealthPresentation(module) {
    const health = module.health || {};
    if (health.error) return { state: 'degraded', label: 'Needs attention',
      description: 'A module operation failed. See the error below.' };
    if (!module.installed) return { state: 'standby', label: 'Not installed',
      description: 'Install this module before configuring its services.' };
    if (!module.enabled) return { state: 'disabled', label: 'Disabled',
      description: 'This module is switched off; its features and widgets are unavailable.' };
    const states = {
      ready: { state: 'live', label: 'Ready', description: 'The module readiness check passed.' },
      healthy: { state: 'live', label: 'Healthy', description: 'The module health check passed.' },
      degraded: { state: 'degraded', label: 'Needs attention',
        description: 'Review the configuration or service errors below.' },
      down: { state: 'down', label: 'Unavailable', description: 'Inspect the service connection and error details.' },
      unavailable: { state: 'down', label: 'Unavailable', description: 'Inspect the service connection and error details.' },
      stale: { state: 'stale', label: 'Stale', description: 'The last result is too old to confirm current health.' },
      configured: { state: 'configured', label: 'Configured only',
        description: 'Saved settings do not confirm connectivity or service health.' },
      unverified: { state: 'unknown', label: 'Not verified',
        description: 'Enabled, but no verified service-health result is available.' },
    };
    const presentation = Object.hasOwn(states, health.status) ? states[health.status]
      : { state: 'unknown', label: 'Unknown', description: 'No recognized health result was reported. Inspect the module settings.' };
    return { ...presentation, description: health.description || presentation.description };
  }

  function moduleControlIcon(element, action, label) {
    const paths = {
      install: 'M12 3v12m-5-5 5 5 5-5M4 16v4h16v-4',
      enable: 'm8 5 11 7-11 7Z',
      disable: 'M9 5v14m6-14v14',
      uninstall: 'M4 7h16M9 7V4h6v3M6 7l1 14h10l1-14M10 11v6m4-6v6',
      configure: 'M4 7h10m4 0h2M4 17h2m4 0h10M14 4v6M10 14v6',
      retry: 'M20 7v5h-5M4 17v-5h5M6 6a8 8 0 0 1 13 3M5 15a8 8 0 0 0 13 3',
      details: 'M12 11v6m0-10v.01M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0',
    };
    element.setAttribute('aria-label', label);
    element.setAttribute('title', label);
    element.dataset.tooltip = label;
    const icon = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    for (const [name, value] of Object.entries({ viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor',
      'stroke-width': '1.8', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' })) {
      icon.setAttribute(name, value);
    }
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('d', paths[action]);
    icon.appendChild(path);
    element.appendChild(icon);
  }

  async function loadProductModules() {
    const response = await fetch('/api/admin/modules', { headers: headers(), cache: 'no-store' });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || 'Module status unavailable');
    productModuleStates = result.selection.modules;
    productModuleDefinitions = result.modules;
    const list = document.getElementById('modules-list');
    list.replaceChildren();
    for (const module of result.modules) {
      const card = document.createElement('article');
      card.className = 'module-card';
      card.dataset.module = module.id;
      card.setAttribute('aria-labelledby', `module-title-${module.id}`);
      const top = document.createElement('div');
      top.className = 'module-card-top';
      const version = document.createElement('span');
      version.className = 'module-version';
      version.textContent = `v${module.version}`;
      const state = document.createElement('span');
      state.className = 'module-state';
      state.dataset.enabled = String(module.enabled);
      state.textContent = !module.installed ? 'Not installed' : module.enabled ? 'Enabled' : 'Disabled';
      top.append(version, state);
      const artwork = document.createElement('div');
      artwork.className = 'module-artwork';
      artwork.setAttribute('aria-hidden', 'true');
      const image = document.createElement('img');
      image.className = 'module-artwork-image';
      image.alt = '';
      image.width = 160;
      image.height = 160;
      image.src = '/images/modules/' + (['tubeqr', 'social', 'media', 'architecture', 'home-automation', 'communication'].includes(module.id) ? module.id : 'architecture') + '.svg';
      artwork.appendChild(image);
      const title = document.createElement('h3');
      title.id = `module-title-${module.id}`;
      title.className = 'module-card-title';
      title.textContent = module.name;
      const description = document.createElement('p');
      description.className = 'module-card-description';
      description.textContent = module.description;
      const health = moduleHealthPresentation(module);
      const healthBadge = document.createElement('div');
      healthBadge.className = 'module-health';
      const healthIcon = document.createElement('span');
      healthIcon.className = 'snfx-status-indicator module-health-icon';
      healthIcon.dataset.statusState = health.state;
      healthIcon.dataset.statusAnimated = String(health.state === 'live');
      healthIcon.setAttribute('aria-hidden', 'true');
      const healthText = document.createElement('div');
      const healthLabel = document.createElement('span');
      healthLabel.className = 'module-health-label';
      healthLabel.textContent = 'Health';
      const healthValue = document.createElement('span');
      healthValue.className = 'module-health-value';
      healthValue.textContent = health.label;
      const healthDescription = document.createElement('span');
      healthDescription.className = 'module-health-description';
      healthDescription.textContent = health.description;
      healthText.append(healthLabel, healthValue, healthDescription);
      healthBadge.append(healthIcon, healthText);
      card.append(top, artwork, title, description, healthBadge);
      const healthNote = [module.health.error, ...(module.health.missing || []).map(item => `Missing: ${item}`)].filter(Boolean);
      if (healthNote.length) {
        const note = document.createElement('p');
        note.className = 'module-health-note';
        note.textContent = healthNote.join('. ');
        card.appendChild(note);
      }
      const details = document.createElement('details');
      details.className = 'module-card-details';
      const summary = document.createElement('summary');
      moduleControlIcon(summary, 'details', `${module.name} requirements and preserved data`);
      const summaryLabel = document.createElement('span');
      summaryLabel.textContent = 'Details';
      summary.appendChild(summaryLabel);
      const facts = document.createElement('dl');
      for (const [label, value] of [
        ['Requires', module.dependencies.join(', ')],
        ['Setup', module.prerequisites.join(' ')],
        ['Preserved on uninstall', module.persistentState.join(', ')],
      ]) {
        const term = document.createElement('dt'), definition = document.createElement('dd');
        term.textContent = label;
        definition.textContent = value;
        facts.append(term, definition);
      }
      details.append(summary, facts);
      if (module.id === 'home-automation') {
        const readiness = document.createElement('dl');
        for (const [label, value] of Object.entries(module.health.widgets || {})) {
          const term = document.createElement('dt'), definition = document.createElement('dd');
          term.textContent = label;
          definition.textContent = value;
          readiness.append(term, definition);
        }
        for (const [label, value] of Object.entries(module.health.providers || {})) {
          const term = document.createElement('dt'), definition = document.createElement('dd');
          term.textContent = label === 'homeAssistant' ? 'Home Assistant' : 'UniFi Protect';
          definition.textContent = value.connected === true ? 'Connected' : value.error || value.status || 'Not connected';
          readiness.append(term, definition);
        }
        details.append(readiness);
      }
      card.appendChild(details);
      const controls = document.createElement('div');
      controls.className = 'module-card-actions';
      const actions = !module.installed ? ['install'] : [module.enabled ? 'disable' : 'enable', 'uninstall'];
      if (module.enabled && module.health.status === 'degraded') actions.unshift('enable');
      for (const action of actions) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'btn module-icon-button' + (['install', 'enable'].includes(action) ? ' btn-primary' : '')
          + (action === 'uninstall' ? ' module-action-remove btn-danger' : '');
        const retry = action === 'enable' && module.enabled;
        const label = retry ? `Retry ${module.name} activation` : `${action[0].toUpperCase() + action.slice(1)} ${module.name}`;
        moduleControlIcon(button, retry ? 'retry' : action, label);
        button.addEventListener('click', async () => {
          if (action === 'uninstall' && !window.confirm(`Uninstall ${module.name}? Data and history are preserved.`)) return;
          button.disabled = true;
          const status = document.getElementById('modules-status');
          status.textContent = `${action} in progress; waiting for confirmed lifecycle/deployment...`;
          try {
            if (!csrfToken) await fetchCsrf();
            const res = await fetch(`/api/admin/modules/${module.id}/${action}`, { method: 'POST', headers: headers(), body: '{}' });
            const value = await res.json();
            if (!res.ok) throw new Error(value.error || 'Module action not confirmed');
            await loadProductModules();
            await loadContent();
            await loadWidgets();
            status.textContent = `${module.name}: ${action} confirmed; data preserved.`;
          } catch (error) {
            status.textContent = error.message;
            try { await loadProductModules(); } catch (refreshError) { status.textContent += '. ' + refreshError.message; }
          } finally { button.disabled = false; }
        });
        controls.appendChild(button);
      }
      if (module.installed) {
        const configure = document.createElement('a');
        configure.className = 'btn module-icon-button';
        configure.href = module.id === 'tubeqr' ? '#layout'
          : module.id === 'architecture' ? '#integrations/tools' : '#integrations/' + module.configuration;
        moduleControlIcon(configure, 'configure', `Configure ${module.name}`);
        controls.prepend(configure);
      }
      card.appendChild(controls);
      list.appendChild(card);
    }
    document.querySelectorAll('.integration-section-nav [data-integration-group]').forEach(link => {
      if (['social', 'media', 'home-automation', 'communication'].includes(link.dataset.integrationGroup)) {
        link.hidden = link.dataset.integrationGroup === 'home-automation'
          ? !productModuleStates['home-automation']?.enabled : !moduleInstalled(link.dataset.integrationGroup);
      }
    });
    document.querySelectorAll('.template-card').forEach(card => {
      const owner = productModuleDefinitions.find(module => module.siteTemplates.includes(card.dataset.template));
      card.classList.toggle('hidden', !!owner && !moduleInstalled(owner.id));
    });
    document.getElementById('int-arch-refresh').disabled = !productModuleStates.architecture?.enabled;
    document.getElementById('int-arch-save-overlays').disabled = !moduleInstalled('architecture');
    for (const id of ['pe-share-linkedin', 'pe-share-instagram']) {
      const input = document.getElementById(id);
      input.disabled = !productModuleStates.social?.enabled;
      if (input.disabled) input.checked = false;
    }
  }

  document.getElementById('modules-refresh').addEventListener('click', () => {
    void loadProductModules().catch(error => { document.getElementById('modules-status').textContent = error.message; });
  });
  const publicSettingsReady = window.SNFXTime.ready
    .then(settings => {
      msClientId = settings.msClientId || '';
    })
    .catch(() => {});

  // ---- CSRF ----
  async function fetchCsrf() {
    try {
      csrfToken = await window.snfxAuthSession.csrf();
      window.snfxAdminCsrfToken = csrfToken;
    } catch {
      csrfToken = '';
      window.snfxAdminCsrfToken = '';
    }
  }

  function headers() {
    return { 'Content-Type': 'application/json', 'X-CSRF-Token': csrfToken };
  }

  const copilotAccountBase = '/api/admin/openclaw/copilot';
  let copilotAccountProfiles = [];
  let copilotAccountFlow = null;
  let copilotAccountTimer = null;
  let copilotAccountBusy = false;
  let copilotAccountCancelling = false;
  const copilotElement = name => document.getElementById('int-openclaw-copilot-' + name);

  async function copilotAccountRequest(path, body) {
    if (body !== undefined && !csrfToken) await fetchCsrf();
    const response = await fetch(copilotAccountBase + path, {
      method: body === undefined ? 'GET' : 'POST',
      credentials: 'same-origin', cache: 'no-store',
      headers: headers(),
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.message || 'OpenClaw account request failed.');
    return data;
  }

  async function refreshCopilotAccount() {
    const status = copilotElement('status');
    status.textContent = 'Checking OpenClaw GitHub account...';
    copilotElement('connect').disabled = true;
    copilotElement('disconnect').disabled = true;
    try {
      const data = await copilotAccountRequest('/status');
      copilotAccountProfiles = data.profiles.filter(profile => profile.logoutSupported);
      const profiles = copilotElement('profile');
      profiles.replaceChildren();
      copilotAccountProfiles.forEach(profile => {
        const option = document.createElement('option');
        option.value = profile.id;
        option.textContent = profile.displayName + ' (' + profile.status + ')';
        profiles.appendChild(option);
      });
      profiles.disabled = !copilotAccountProfiles.length || Boolean(copilotAccountFlow);
      const names = data.profiles.map(profile => profile.displayName + ' (' + profile.status + ')').join(', ');
      status.textContent = 'Copilot credential status: ' + data.status + (names ? '. ' + names : '') + '. ' + data.guidance;
      const choices = copilotElement('login-choice');
      choices.replaceChildren();
      data.loginOptions.forEach(choice => {
        const option = document.createElement('option');
        option.value = choice.id;
        option.textContent = choice.label;
        choices.appendChild(option);
      });
      choices.disabled = !data.loginSupported || Boolean(copilotAccountFlow);
      copilotElement('connect').disabled = !data.loginSupported || Boolean(copilotAccountFlow);
      copilotElement('disconnect').disabled = !data.logoutSupported || Boolean(copilotAccountFlow);
      const link = copilotElement('ui');
      link.hidden = !data.controlUiUrl;
      if (data.controlUiUrl) link.href = data.controlUiUrl;
      else link.removeAttribute('href');
    } catch (error) {
      status.textContent = 'Account status unavailable: ' + error.message;
      copilotElement('ui').hidden = true;
    }
  }

  function renderCopilotAccountStep(data) {
    const previous = copilotAccountFlow;
    copilotAccountFlow = data;
    copilotElement('wizard').hidden = false;
    copilotElement('answers').replaceChildren();
    copilotElement('code').textContent = '';
    const link = copilotElement('verify');
    link.hidden = true;
    link.removeAttribute('href');
    if (data.done) {
      clearTimeout(copilotAccountTimer);
      copilotAccountFlow = null;
      copilotElement('cancel').hidden = true;
      copilotElement('step').textContent = data.status === 'done'
        ? 'OpenClaw finished sign-in. Refreshing credential status; model access still needs a successful chat.'
        : data.error || 'Sign-in ended: ' + data.status + '.';
      void refreshCopilotAccount();
      return;
    }
    copilotElement('cancel').hidden = false;
    const step = data.step;
    copilotElement('step').textContent = step ? [step.title, step.message].filter(Boolean).join('\n') : 'Waiting for OpenClaw sign-in...';
    if (step?.deviceCode) copilotElement('code').textContent = 'One-time GitHub code: ' + step.deviceCode;
    if (step?.verificationUrl) {
      const url = new URL(step.verificationUrl);
      if (url.protocol === 'https:' && url.hostname === 'github.com'
        && ['/login/device', '/login/device/'].includes(url.pathname) && !url.search && !url.hash) {
        link.href = url.href;
        link.hidden = false;
      }
    }
    const answer = value => void advanceCopilotAccount({ stepId: step.id, ...(value === undefined ? {} : { value }) });
    const button = (label, value) => {
      const element = document.createElement('button');
      element.type = 'button';
      element.className = 'btn';
      element.textContent = label;
      element.disabled = Boolean(data.pending);
      element.addEventListener('click', () => answer(value));
      copilotElement('answers').appendChild(element);
    };
    if (step?.type === 'confirm') {
      button('Yes', true);
      button('No', false);
    } else if (step?.type === 'select') {
      (step.options || []).forEach(option => button(option.label, option.value));
    } else if (step && ['note', 'action'].includes(step.type) && step.requiresAnswer && !data.pending) {
      button('Continue', undefined);
    } else {
      clearTimeout(copilotAccountTimer);
      copilotAccountTimer = setTimeout(() => void advanceCopilotAccount(), 2000);
    }
    // Do not re-enable a submitted prompt while its single Gateway next call waits.
    if (data.pending && previous?.step?.id === step?.id) {
      clearTimeout(copilotAccountTimer);
      copilotAccountTimer = setTimeout(() => void advanceCopilotAccount(), 2000);
    }
  }

  async function advanceCopilotAccount(answer) {
    if (!copilotAccountFlow || copilotAccountBusy || copilotAccountCancelling) return;
    const requestId = copilotAccountFlow.requestId;
    copilotAccountBusy = true;
    try {
      const data = await copilotAccountRequest('/login/' + encodeURIComponent(requestId) + '/next',
        answer === undefined ? {} : { answer });
      if (!copilotAccountCancelling && copilotAccountFlow?.requestId === requestId) renderCopilotAccountStep(data);
    } catch (error) {
      if (!copilotAccountCancelling && copilotAccountFlow?.requestId === requestId) {
        copilotElement('step').textContent = 'Sign-in could not continue: ' + error.message + ' Cancel and check OpenClaw Models settings.';
      }
      clearTimeout(copilotAccountTimer);
    } finally { copilotAccountBusy = false; }
  }

  copilotElement('refresh').addEventListener('click', () => void refreshCopilotAccount());
  copilotElement('connect').addEventListener('click', async () => {
    if (copilotAccountFlow || copilotAccountBusy) return;
    copilotAccountBusy = true;
    copilotElement('connect').disabled = true;
    copilotElement('disconnect').disabled = true;
    try {
      renderCopilotAccountStep(await copilotAccountRequest('/login', { choiceId: copilotElement('login-choice').value }));
    } catch (error) {
      copilotElement('status').textContent = 'Cannot start GitHub sign-in: ' + error.message;
      copilotElement('connect').disabled = false;
    } finally { copilotAccountBusy = false; }
  });
  async function cancelCopilotAccount() {
    if (!copilotAccountFlow || copilotAccountCancelling) return;
    copilotAccountCancelling = true;
    copilotElement('cancel').disabled = true;
    clearTimeout(copilotAccountTimer);
    try {
      renderCopilotAccountStep(await copilotAccountRequest('/login/' + encodeURIComponent(copilotAccountFlow.requestId) + '/cancel', {}));
    } catch (error) { copilotElement('step').textContent = 'Cancellation could not be confirmed: ' + error.message; }
    finally { copilotAccountCancelling = false; copilotElement('cancel').disabled = false; }
  }
  copilotElement('cancel').addEventListener('click', cancelCopilotAccount);
  copilotElement('disconnect').addEventListener('click', async () => {
    if (copilotAccountFlow || !copilotAccountProfiles.length || copilotAccountBusy) return;
    if (!window.confirm('Disconnect the saved OpenClaw GitHub Copilot account? This removes the selected agent account credentials, not your GitHub subscription.')) return;
    copilotAccountBusy = true;
    try {
      const data = await copilotAccountRequest('/logout', { profileIds: [copilotElement('profile').value] });
      await refreshCopilotAccount();
      if (data.warning) copilotElement('status').textContent += ' ' + data.warning;
    } catch (error) { copilotElement('status').textContent = 'Disconnect failed: ' + error.message; }
    finally { copilotAccountBusy = false; }
  });

  // ---- AUTH CHECK ----
  async function checkAuth() {
    try {
      const res = await fetch('/api/auth/check', { cache: 'no-store', credentials: 'same-origin' });
      const data = await res.json();
      if (data.authenticated) {
        if (data.mustChangeCredentials) showCredentialSetup();
        else showDashboard();
        return true;
      }
    } catch {}
    return false;
  }

  async function showDashboard() {
    document.getElementById('credential-setup-screen').classList.add('hidden');
    document.dispatchEvent(new CustomEvent('snfx-auth', { detail: { authenticated: true } }));
    document.getElementById('login-screen').classList.add('hidden');
    document.getElementById('admin-dashboard').classList.remove('hidden');
    try { await window.SNFXTime.ready; }
    catch (error) {
      document.getElementById('settings-status').textContent = error.message;
      document.getElementById('settings-status').className = 'status-msg error';
      return;
    }
    try { await loadProductModules(); }
    catch (error) { document.getElementById('modules-status').textContent = error.message; }
    loadDashboard();
    loadContent();
    loadPosts();
    loadSettings();
    loadIntegrations();
    loadDatabaseSettings();
    void refreshCopilotAccount();
    loadWidgets();
    loadUsers();
    void window.SNFXAccountSecurity.load();
    if (window.SNFXInstanceAdmin) void window.SNFXInstanceAdmin.load();
    window.setTimeout(() => {
      navigateAdminHash();
    }, 0);
  }

  function showCredentialSetup() {
    document.getElementById('login-screen').classList.add('hidden');
    document.getElementById('admin-dashboard').classList.add('hidden');
    document.getElementById('credential-setup-screen').classList.remove('hidden');
    document.getElementById('setup-current').focus();
  }

  document.getElementById('credential-setup-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const status = document.getElementById('setup-status');
    try {
      await fetchCsrf();
      const res = await fetch('/api/admin/credentials', {
        method: 'PUT', headers: headers(), body: JSON.stringify({
          currentPassword: document.getElementById('setup-current').value,
          newUsername: document.getElementById('setup-username').value.trim(),
          newPassword: document.getElementById('setup-password').value,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Could not change credentials');
      event.target.reset();
      await fetchCsrf();
      showDashboard();
    } catch (error) { status.textContent = error.message; }
  });
  document.getElementById('setup-logout').addEventListener('click', async () => {
    await fetch('/api/logout', { method: 'POST', credentials: 'same-origin' });
    window.location.reload();
  });

  let authBootStarted = false;
  function bootAuth() {
    if (authBootStarted) return;
    authBootStarted = true;
    checkAuth().finally(fetchCsrf);
  }
  setTimeout(bootAuth, 0);

  // ---- LOGIN ----
  document.getElementById('login-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const errorEl = document.getElementById('login-error');
    errorEl.textContent = '';

    const username = document.getElementById('username').value.trim();
    const password = document.getElementById('password').value;

    try {
      const res = await window.snfxAuthSession.signIn('/api/login', { username, password,
        ...window.snfxAuthSession.factor(document.getElementById('login-factor').value) });
      const data = await res.json();
      if (res.ok) {
        await fetchCsrf(); // refresh token after session regeneration
        document.getElementById('password').value = '';
        document.getElementById('login-factor').value = '';
        if (data.mustChangeCredentials) showCredentialSetup();
        else showDashboard();
      } else {
        errorEl.textContent = data.error || 'Login failed';
      }
    } catch (error) {
      errorEl.textContent = error.message || 'Connection error';
    }
  });

  document.getElementById('login-passkey-btn').addEventListener('click', async () => {
    const errorEl = document.getElementById('login-error');
    errorEl.textContent = '';
    try {
      const response = await window.snfxAuthSession.passkeySignIn(document.getElementById('username').value.trim());
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'Passkey sign-in failed');
      document.getElementById('password').value = '';
      document.getElementById('login-factor').value = '';
      await fetchCsrf();
      showDashboard();
    } catch (error) { errorEl.textContent = error.message; }
  });

  // ---- MICROSOFT LOGIN (OAuth2 PKCE) ----
  const msBtn = document.getElementById('login-ms-btn');
  if (msBtn) {
    const MS_REDIRECT_URI = window.location.origin + '/auth-redirect.html';
    const MS_AUTH_URL = 'https://login.microsoftonline.com/consumers/oauth2/v2.0/authorize';

    function generateRandomString(len) {
      const arr = new Uint8Array(len);
      crypto.getRandomValues(arr);
      return Array.from(arr, b => 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~'[b % 66]).join('');
    }

    async function generatePKCE() {
      const verifier = generateRandomString(64);
      const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
      const challenge = btoa(String.fromCharCode(...new Uint8Array(digest)))
        .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
      return { verifier, challenge };
    }

    async function signInMicrosoft(reauthenticate = false) {
      const errorEl = document.getElementById(reauthenticate ? 'security-status' : 'login-error');
      errorEl.textContent = '';
      try {
        await publicSettingsReady;
        if (!msClientId) {
          errorEl.textContent = 'Microsoft login is not configured';
          return;
        }
        await window.snfxAuthSession.prepareSignIn();
        const { verifier, challenge } = await generatePKCE();
        const state = generateRandomString(32);

        sessionStorage.setItem('ms_pkce_verifier', verifier);
        sessionStorage.setItem('ms_pkce_state', state);

        const params = new URLSearchParams({
          client_id: msClientId,
          response_type: 'code',
          redirect_uri: MS_REDIRECT_URI,
          response_mode: 'fragment',
          scope: 'openid profile email',
          state: state,
          code_challenge: challenge,
          code_challenge_method: 'S256',
          ...(reauthenticate ? { prompt: 'login', max_age: '0',
            claims: JSON.stringify({ id_token: { auth_time: { essential: true } } }) } : {}),
        });

        const popup = window.open(
          MS_AUTH_URL + '?' + params.toString(),
          'msLogin',
          'width=500,height=700,left=200,top=100'
        );
        if (!popup) throw new Error('Allow popups to sign in with Microsoft.');

        const handleResult = async (result) => {
          localStorage.removeItem('ms_auth_result');
          const { code, state: returnedState, error } = result;
          if (error) {
            errorEl.textContent = error === 'access_denied' ? 'Login cancelled' : 'Microsoft login failed';
            return;
          }

          const savedState = sessionStorage.getItem('ms_pkce_state');
          const savedVerifier = sessionStorage.getItem('ms_pkce_verifier');
          sessionStorage.removeItem('ms_pkce_verifier');
          sessionStorage.removeItem('ms_pkce_state');

          if (returnedState !== savedState) {
            errorEl.textContent = 'Security check failed';
            return;
          }

          const tokenRes = await fetch('https://login.microsoftonline.com/consumers/oauth2/v2.0/token', {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: new URLSearchParams({
              client_id: msClientId,
              grant_type: 'authorization_code',
              code,
              redirect_uri: MS_REDIRECT_URI,
              code_verifier: savedVerifier,
            }).toString(),
          });
          const tokenData = await tokenRes.json();
          if (!tokenRes.ok || !tokenData.id_token) {
            errorEl.textContent = 'Microsoft login failed';
            return;
          }

          const res = await window.snfxAuthSession.signIn('/api/auth/microsoft', { idToken: tokenData.id_token });
          const data = await res.json();
          if (res.ok) {
            await fetchCsrf();
            showDashboard();
          } else {
            errorEl.textContent = data.error || 'Microsoft login failed';
          }
        };

        const storageHandler = (e) => {
          if (e.key !== 'ms_auth_result' || !e.newValue) return;
          window.removeEventListener('storage', storageHandler);
          clearInterval(pollTimer);
          handleResult(JSON.parse(e.newValue)).catch(error => { errorEl.textContent = error.message || 'Microsoft login failed'; });
        };
        window.addEventListener('storage', storageHandler);

        const pollTimer = setInterval(() => {
          const raw = localStorage.getItem('ms_auth_result');
          if (raw) {
            clearInterval(pollTimer);
            window.removeEventListener('storage', storageHandler);
            handleResult(JSON.parse(raw)).catch(error => { errorEl.textContent = error.message || 'Microsoft login failed'; });
          }
          if (popup && popup.closed && !localStorage.getItem('ms_auth_result')) {
            clearInterval(pollTimer);
            window.removeEventListener('storage', storageHandler);
          }
        }, 500);
      } catch (err) {
        console.error('[MS Auth]', err);
        errorEl.textContent = err.message || 'Microsoft login failed';
      }
    }
    msBtn.addEventListener('click', () => signInMicrosoft());
    window.SNFXMicrosoftSignIn = () => signInMicrosoft(true);
  }

  // ---- LOGOUT ----
  document.getElementById('logout-btn').addEventListener('click', async () => {
    clearTimeout(copilotAccountTimer);
    if (copilotAccountFlow) {
      await cancelCopilotAccount();
    }
    await fetch('/api/logout', { method: 'POST', credentials: 'same-origin', cache: 'no-store' });
    window.location.reload();
  });

  // ---- ADMIN NAV ----
  const adminPanelGroups = {
    dashboard: 'overview',
    content: 'content',
    blog: 'content',
    command: 'frost',
    widgets: 'frost',
    layout: 'content',
    integrations: 'connections',
    logs: 'operations',
    'session-archive': 'operations',
    audit: 'operations',
    users: 'administration',
    identity: 'administration',
    design: 'content',
    music: 'administration',
    settings: 'administration',
    updates: 'administration',
    modules: 'administration',
  };

  const panelLabels = {
    dashboard: 'Dashboard',
    content: 'Site Content',
    blog: 'Blog Posts',
    command: 'Boards',
    integrations: 'Integrations',
    widgets: 'Widgets',
    database: 'Database & Services',
    logs: 'Logs',
    'session-archive': 'Session History',
    audit: 'Audit Trail',
    users: 'Users',
    identity: 'Identity',
    design: 'Layout & Theme',
    layout: 'Pages & Order',
    music: 'Sound & Music',
    settings: 'Settings',
    updates: 'Updates',
    modules: 'Modules',
  };

  function activateAdminPanel(panel, updateLocation = true) {
    if (panel === 'appearance') panel = 'design';
    if (panel === 'database') {
      activateIntegrationGroup('database', false);
      panel = 'integrations';
    }
    const target = document.getElementById(`panel-${panel}`);
    if (!target) return;

    document.querySelectorAll('.sidebar-link[data-panel]').forEach(link => {
      const isActive = link.dataset.panel === panel;
      link.classList.toggle('active', isActive);
      if (isActive) link.setAttribute('aria-current', 'page');
      else link.removeAttribute('aria-current');
    });
    document.querySelectorAll('.panel').forEach(candidate => {
      candidate.classList.toggle('active', candidate === target);
    });
    const activeGroup = adminPanelGroups[panel] || 'overview';
    document.querySelectorAll('.admin-primary-link').forEach(link => {
      const isActive = link.dataset.adminGroup === activeGroup;
      link.classList.toggle('active', isActive);
      if (isActive) link.setAttribute('aria-current', 'page');
      else link.removeAttribute('aria-current');
    });
    document.querySelectorAll('[data-admin-tabs]').forEach(tablist => {
      tablist.hidden = tablist.dataset.adminTabs !== activeGroup;
    });
    const sectionTabs = document.querySelector('.admin-section-tabs');
    const hasSectionTabs = activeGroup !== 'overview';
    sectionTabs?.classList.toggle('is-empty', !hasSectionTabs);
    document.getElementById('admin-dashboard')?.classList.toggle('has-section-tabs', hasSectionTabs);

    const currentPanel = document.getElementById('admin-current-panel');
    if (currentPanel) currentPanel.textContent = panelLabels[panel] || panel;
    if (updateLocation) {
      const integrationGroup = panel === 'integrations'
        ? document.querySelector('.integration-section-nav .active')?.dataset.integrationGroup
        : '';
      window.history.replaceState(null, '', integrationGroup ? `#${panel}/${integrationGroup}` : `#${panel}`);
    }
    if (panel === 'session-archive') void loadSessionArchiveEditor();

    closeMobileMenu();
    window.scrollTo({ top: 0, behavior: 'auto' });
  }

  document.querySelectorAll('.sidebar-link[data-panel]').forEach(link => {
    link.addEventListener('click', (e) => {
      if (e.button || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      e.preventDefault();
      activateAdminPanel(link.dataset.panel);
    });
  });

  document.querySelectorAll('.admin-primary-link').forEach(link => {
    link.addEventListener('click', (event) => {
      if (event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      activateAdminPanel(link.dataset.defaultPanel);
    });
  });

  const brandMenuButton = document.getElementById('admin-brand-menu-button');
  const brandMenu = document.getElementById('admin-brand-menu');
  function setBrandMenuOpen(open) {
    brandMenu.classList.toggle('hidden', !open);
    brandMenuButton.setAttribute('aria-expanded', String(open));
  }
  brandMenuButton.addEventListener('click', () => {
    setBrandMenuOpen(brandMenuButton.getAttribute('aria-expanded') !== 'true');
  });

  document.addEventListener('click', (event) => {
    if (!brandMenuButton.contains(event.target) && !brandMenu.contains(event.target)) setBrandMenuOpen(false);
  });

  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && brandMenuButton.getAttribute('aria-expanded') === 'true') {
      setBrandMenuOpen(false);
      brandMenuButton.focus();
    }
  });

  // ---- INTEGRATION GROUPS ----
  const integrationGroupCopy = {
    github: 'One connection. Clear scope. Native execution stays native.',
    communication: 'Accounts, calls and private messaging.',
    assistant: 'Native AI Gateway, provider accounts, writing assistance and site knowledge. Service settings and database-backed knowledge use their existing separate save controls.',
    voice: 'Speech providers, local synthesis/transcription endpoints, turn-taking and wake detection.',
    media: 'Plex-backed Curator connections with TMDb people and validated Radarr import-list management.',
    'home-automation': 'Home, household mappings, vehicle telemetry and camera viewing. Module availability is managed in Modules; saved configuration is retained while disabled.',
    tools: 'Architecture discovery, service probes, and observability sources. Frost tools and web search are managed in OpenClaw.',
    social: 'LinkedIn and Instagram publishing credentials and account connections. Analytics permission saves separately from OAuth credentials.',
    analytics: 'Google Analytics tracking and read-only report access. The measurement ID and report credentials retain their separate save controls.',
    database: 'PostgreSQL storage and Redis publishing queues. AI embeddings are under AI & Knowledge; publishing accounts are under Social Accounts.',
  };

  function activateIntegrationGroup(group, updateLocation = true) {
    if (group === 'identity') group = 'analytics';
    const buttons = Array.from(document.querySelectorAll('[data-integration-group]'));
    if (![...document.querySelectorAll('.integration-section-nav [data-integration-group]')]
      .some(link => link.dataset.integrationGroup === group)) group = 'assistant';
    buttons.forEach(button => {
      const isActive = button.dataset.integrationGroup === group;
      button.classList.toggle('active', isActive);
      if (isActive) button.setAttribute('aria-current', 'page');
      else button.removeAttribute('aria-current');
    });
    document.querySelectorAll('[data-integration-section]').forEach(section => {
      section.hidden = section.dataset.integrationSection !== group
        || ['social', 'media', 'home-automation', 'communication'].includes(group) && !moduleInstalled(group)
        || group === 'home-automation' && !productModuleStates['home-automation']?.enabled;
    });
    const summary = document.getElementById('integration-group-summary');
    if (summary) summary.textContent = assistantText(integrationGroupCopy[group]);
    document.getElementById('integration-save-actions').hidden = ['database', 'social', 'home-automation', 'communication', 'github'].includes(group);
    document.getElementById('github-save-actions').hidden = group !== 'github';
    document.getElementById('database-save-actions').hidden = !['assistant', 'database', 'social'].includes(group);
    if (group === 'home-automation' && productModuleStates['home-automation']?.enabled) void loadHomeAutomation();
    if (group === 'github') {
      const host = document.getElementById('github-integration');
      if (!host.dataset.mounting) {
        host.dataset.mounting = 'true';
        import('/js/githubAdmin.js?v=2').then(module => module.mountGithubAdmin(
          document.getElementById('panel-integrations'), {
            headers: async () => { if (!csrfToken) await fetchCsrf(); return headers(); }, initHelp: initAdminHelp,
          })).catch(() => {
          delete host.dataset.mounting;
          document.getElementById('github-status').textContent = 'GitHub setup could not load. Reopen this page to retry.';
        });
      }
    }
    if (updateLocation && document.getElementById('panel-integrations')?.classList.contains('active')) {
      window.history.replaceState(null, '', `#integrations/${group}`);
    }
    if (group === 'communication' && moduleInstalled('communication')) {
      const host = document.getElementById('communication-admin');
      if (host && !host.dataset.mounting) {
        host.dataset.mounting = 'true';
        import('/js/communication/admin.js?v=9').then(module => module.mountCommunicationAdmin(host, {
          headers: async refresh => { if (refresh || !csrfToken) await fetchCsrf(); return headers(); },
          createHelp: createAdminHelp, initHelp: initAdminHelp,
        })).catch(error => {
          delete host.dataset.mounting;
          host.textContent = 'Communication setup could not be loaded: ' + error.message;
        });
      }
    }
  }

  function initializeIntegrationCards() {
    const groupIndexes = {};
    document.querySelectorAll('[data-integration-section]').forEach(section => {
      const heading = section.querySelector(':scope > h3');
      if (!heading) return;

      const group = section.dataset.integrationSection;
      const index = groupIndexes[group] || 0;
      groupIndexes[group] = index + 1;

      const header = document.createElement('div');
      header.className = 'integration-card-heading';
      section.insertBefore(header, heading);
      header.appendChild(heading);
      const help = section.querySelector(':scope > .report-field-help');
      const description = section.querySelector(':scope > p.block-desc:not([id])');
      if (help) header.append(help);
      else if (description) header.append(createAdminHelp(heading.textContent.trim(), description));

      const body = document.createElement('div');
      body.className = 'integration-card-body';
      body.id = `integration-card-${group}-${index}`;
      while (header.nextSibling) body.appendChild(header.nextSibling);
      section.appendChild(body);

      const toggle = document.createElement('button');
      toggle.type = 'button';
      toggle.className = 'integration-card-toggle';
      toggle.setAttribute('aria-controls', body.id);
      toggle.setAttribute('aria-label', `Collapse ${heading.textContent.trim()}`);
      toggle.innerHTML = '<span aria-hidden="true"></span>';
      header.appendChild(toggle);

      const setExpanded = expanded => {
        body.hidden = !expanded;
        section.classList.toggle('is-collapsed', !expanded);
        toggle.setAttribute('aria-expanded', String(expanded));
        toggle.setAttribute('aria-label', `${expanded ? 'Collapse' : 'Expand'} ${heading.textContent.trim()}`);
      };
      setExpanded(true);
      toggle.addEventListener('click', () => {
        setExpanded(toggle.getAttribute('aria-expanded') !== 'true');
      });
    });
  }

  initializeIntegrationCards();
  document.querySelectorAll('.integration-section-nav [data-integration-group]').forEach(link => {
    link.addEventListener('click', event => {
      if (event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      activateIntegrationGroup(link.dataset.integrationGroup, false);
      activateAdminPanel('integrations', false);
      window.history.pushState(null, '', link.getAttribute('href'));
      window.scrollTo({ top: 0, behavior: 'auto' });
    });
  });
  function navigateAdminHash() {
    let [panel, group] = window.location.hash.replace(/^#/, '').split('/');
    panel = panel || 'dashboard';
    if (panel === 'database') {
      panel = 'integrations';
      group = 'database';
    }
    if (panel === 'integrations') {
      activateIntegrationGroup(group || 'assistant', false);
    }
    activateAdminPanel(panel);
  }
  window.addEventListener('hashchange', navigateAdminHash);
  window.addEventListener('popstate', navigateAdminHash);
  const [, requestedIntegrationGroup] = window.location.hash.replace(/^#/, '').split('/');
  activateIntegrationGroup(requestedIntegrationGroup || 'assistant', false);

  // ---- MOBILE HAMBURGER MENU ----
  const menuToggle = document.getElementById('admin-menu-toggle');
  const menuBackdrop = document.getElementById('admin-menu-backdrop');
  const sidebar = document.getElementById('admin-sidebar');
  const adminMain = document.getElementById('admin-main');
  const adminTopbar = document.querySelector('.admin-topbar');
  const adminSectionTabs = document.querySelector('.admin-section-tabs');
  let menuReturnFocus = null;

  function mobileMenuFocusable() {
    if (!sidebar) return [];
    return [...sidebar.querySelectorAll('a[href], button:not([disabled]), [tabindex]:not([tabindex="-1"])')];
  }

  function openMobileMenu() {
    if (!menuToggle || !sidebar) return;
    menuReturnFocus = document.activeElement;
    menuToggle.classList.add('active');
    menuToggle.setAttribute('aria-label', 'Close admin navigation');
    menuToggle.setAttribute('aria-expanded', 'true');
    sidebar.classList.add('open');
    sidebar.setAttribute('role', 'dialog');
    sidebar.setAttribute('aria-modal', 'true');
    if (adminMain) adminMain.inert = true;
    if (adminTopbar) adminTopbar.inert = true;
    if (adminSectionTabs) adminSectionTabs.inert = true;
    if (menuBackdrop) {
      menuBackdrop.classList.add('active');
      menuBackdrop.setAttribute('aria-hidden', 'false');
    }
    document.body.classList.add('admin-menu-open');
    (sidebar.querySelector('.sidebar-link.active') || mobileMenuFocusable()[0])?.focus();
  }

  function closeMobileMenu({ restoreFocus = true } = {}) {
    if (!menuToggle || !sidebar) return;
    menuToggle.classList.remove('active');
    menuToggle.setAttribute('aria-label', 'Open admin navigation');
    menuToggle.setAttribute('aria-expanded', 'false');
    sidebar.classList.remove('open');
    sidebar.setAttribute('role', 'navigation');
    sidebar.removeAttribute('aria-modal');
    if (adminMain) adminMain.inert = false;
    if (adminTopbar) adminTopbar.inert = false;
    if (adminSectionTabs) adminSectionTabs.inert = false;
    if (menuBackdrop) {
      menuBackdrop.classList.remove('active');
      menuBackdrop.setAttribute('aria-hidden', 'true');
    }
    document.body.classList.remove('admin-menu-open');
    if (restoreFocus && menuReturnFocus instanceof HTMLElement) menuReturnFocus.focus();
  }

  if (menuToggle) {
    menuToggle.addEventListener('click', () => {
      if (sidebar.classList.contains('open')) closeMobileMenu();
      else openMobileMenu();
    });
  }
  if (menuBackdrop) {
    menuBackdrop.addEventListener('click', closeMobileMenu);
  }
  const desktopMenuQuery = window.matchMedia('(min-width: 769px)');
  desktopMenuQuery.addEventListener('change', (event) => {
    if (event.matches && sidebar?.classList.contains('open')) {
      closeMobileMenu({ restoreFocus: false });
    }
  });
  // Escape key closes admin mobile menu
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && sidebar && sidebar.classList.contains('open')) {
      closeMobileMenu();
      return;
    }
    if (e.key === 'Tab' && sidebar && sidebar.classList.contains('open')) {
      const focusable = mobileMenuFocusable();
      if (!focusable.length) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    }
  });

  // ---- DASHBOARD ----
  let meshAnimId = null;
  let contentChart = null;
  const chartMotionAllowed = !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const themeMutedColor = () => getComputedStyle(document.documentElement).getPropertyValue('--muted').trim() || '#666';
  const chartFontSize = () => (44 / 3) * Number(getComputedStyle(document.documentElement).getPropertyValue('--site-font-scale').trim() || 1);
  const snfxChartGlow = {
    id: 'snfxChartGlow',
    beforeDatasetDraw(chart, args) {
      const dataset = chart.data.datasets[args.index];
      const colors = Array.isArray(dataset.backgroundColor) ? dataset.backgroundColor : [dataset.backgroundColor];
      chart.ctx.save();
      chart.ctx.shadowColor = colors.find(Boolean) || 'rgba(108, 99, 255, 0.6)';
      chart.ctx.shadowBlur = 14;
      chart.ctx.shadowOffsetX = 0;
      chart.ctx.shadowOffsetY = 0;
    },
    afterDatasetDraw(chart) {
      chart.ctx.restore();
    },
  };

  async function loadDashboard() {
    setDashboardServerState('checking', 'Checking', 'Waiting for data');
    try {
      const response = await fetch('/api/admin/dashboard', { headers: headers() });
      if (!response.ok) throw new Error(`Dashboard request failed with HTTP ${response.status}`);
      const data = await response.json();
      const processDot = document.querySelector('#dash-server-badge .dash-dot');
      if (processDot) {
        processDot.dataset.statusState = 'live';
        processDot.setAttribute('aria-label', 'This app process served the dashboard response');
      }

      // ---- Animated counters ----
      animateCounter('ds-posts', data.posts.total);
      animateCounter('ds-published', data.posts.published);
      animateCounter('ds-drafts', data.posts.drafts);
      animateCounter('ds-pages', data.pages.visible);
      document.getElementById('ds-pages')?.closest('.dash-stat-card')?.setAttribute(
        'aria-label',
        `${data.pages.visible} of ${data.pages.total} pages visible`,
      );

      // ---- Ring progress (only where a measured denominator exists) ----
      const maxPosts = Math.max(data.posts.total, 1);
      setRing('ring-published', data.posts.published / maxPosts,
        `${data.posts.published} of ${data.posts.total} posts published`);
      setRing('ring-drafts', data.posts.drafts / maxPosts,
        `${data.posts.drafts} of ${data.posts.total} posts in draft`);
      setRing('ring-pages', data.pages.visible / Math.max(data.pages.total, 1),
        `${data.pages.visible} of ${data.pages.total} pages visible`);

      // ---- Uptime ----
      const sec = Math.floor(data.server.uptime);
      const d = Math.floor(sec / 86400);
      const h = Math.floor((sec % 86400) / 3600);
      const m = Math.floor((sec % 3600) / 60);
      const uptime = d > 0 ? `${d}d ${h}h` : h > 0 ? `${h}h ${m}m` : `${m}m`;
      setDashboardServerState('online', 'Online', uptime);

      // ---- Server info chips ----
      document.getElementById('ds-node').textContent = data.server.nodeVersion;
      document.getElementById('ds-platform').textContent = data.server.platform;
      document.getElementById('ds-arch').textContent = data.server.cpuArch;
      document.getElementById('ds-infra').textContent = data.infra.configured;

      // ---- Resource bars ----
      const heapPct = Math.min((data.server.memHeapUsed / data.server.memHeapTotal) * 100, 100);
      const infraPct = (data.infra.configured / data.infra.total) * 100;
      animateBar('bar-heap', heapPct);
      animateBar('bar-infra', infraPct);
      document.getElementById('bar-heap-label').textContent = `${data.server.memHeapUsed} / ${data.server.memHeapTotal} MB`;
      document.getElementById('bar-rss-label').textContent = `${data.server.memRss} MB`;
      document.getElementById('bar-infra-label').textContent = `${data.infra.configured} / ${data.infra.total}`;

      // ---- Content donut chart ----
      const ctx = document.getElementById('chart-content-donut');
      if (ctx) {
        if (contentChart) contentChart.destroy();
        contentChart = new Chart(ctx, {
          type: 'doughnut',
          data: {
            labels: ['Published', 'Drafts', 'Pages Visible', 'Pages Hidden'],
            datasets: [{
              data: [data.posts.published, data.posts.drafts, data.pages.visible, data.pages.hidden],
              backgroundColor: [
                'rgba(74, 222, 128, 0.88)',
                'rgba(245, 158, 11, 0.88)',
                'rgba(56, 189, 248, 0.88)',
                'rgba(108, 99, 255, 0.62)',
              ],
              borderColor: 'transparent',
              borderWidth: 0,
              hoverBorderColor: 'transparent',
              hoverBorderWidth: 0,
              hoverOffset: 7,
            }],
          },
          plugins: [snfxChartGlow],
          options: {
            responsive: true,
            maintainAspectRatio: false,
            cutout: '65%',
            font: { size: chartFontSize() },
            plugins: {
              legend: {
                position: 'bottom',
                labels: { color: themeMutedColor(), font: { family: "'Space Grotesk', sans-serif", size: chartFontSize() }, padding: 16, usePointStyle: true, pointStyleWidth: 8 },
              },
            },
            animation: chartMotionAllowed
              ? { animateRotate: true, animateScale: true, duration: 1200, easing: 'easeOutQuart' }
              : false,
            transitions: {
              active: { animation: { duration: chartMotionAllowed ? 220 : 0, easing: 'easeOutQuart' } },
            },
          },
        });
      }

      // ---- Recent posts ----
      const listEl = document.getElementById('dash-recent-posts');
      if (data.posts.latest.length === 0) {
        listEl.innerHTML = '<div class="dash-empty">No posts yet — create your first one!</div>';
      } else {
        listEl.innerHTML = data.posts.latest.map((p, i) => `
          <div class="dash-recent-item" style="animation-delay: ${i * 80}ms">
            <span class="dash-recent-dot" data-status-state="${p.published ? 'configured' : 'standby'}"
              role="img" aria-label="${p.published ? 'Published' : 'Draft'}"></span>
            <span class="dash-recent-title">${escapeHtml(p.title)}</span>
            <span class="dash-recent-date">${p.date || '—'}</span>
          </div>
        `).join('');
      }

      // ---- Animated mesh background ----
      initMeshBackground();

      // ---- 3D tilt on cards ----
      initCardTilt();

      // ---- Database & Services status ----
      loadDashboardDbStatus();

      // ---- Database storage info ----
      loadDashboardDbStorage();

    } catch (e) {
      const processDot = document.querySelector('#dash-server-badge .dash-dot');
      if (processDot) {
        processDot.dataset.statusState = 'unknown';
        processDot.setAttribute('aria-label', 'App process status could not be measured');
      }
      console.error('Dashboard load error:', e);
      setDashboardServerState('unavailable', 'Unavailable', 'No dashboard data');
    }
  }

  function setDashboardServerState(state, label, detail) {
    const badge = document.getElementById('dash-server-badge');
    const status = document.getElementById('dash-server-status');
    const uptime = document.getElementById('dash-uptime');
    if (badge) badge.dataset.state = state;
    if (status) status.textContent = label;
    if (uptime) uptime.textContent = detail;
  }

  async function loadDashboardDbStatus() {
    const pgEl = document.getElementById('dash-db-pg');
    const pgDot = document.getElementById('dash-db-pg-dot');
    const redisEl = document.getElementById('dash-db-redis');
    const redisDot = document.getElementById('dash-db-redis-dot');
    const postsEl = document.getElementById('dash-db-posts');
    const accountsEl = document.getElementById('dash-db-accounts');
    if (!pgEl) return;

    try {
      const res = await fetch(moduleInstalled('social') ? '/social/api/status' : '/api/admin/storage/status', { headers: headers() });
      if (!res.ok) throw new Error('Failed');
      const status = await res.json();

      if (status.postgres && status.tables) {
        pgEl.textContent = 'Connected & migrated';
        setStatusIndicator(pgDot, 'live', 'PostgreSQL connected and migrated');
      } else if (status.postgres) {
        pgEl.textContent = 'Connected — needs migration';
        setStatusIndicator(pgDot, 'degraded', 'PostgreSQL connected but migrations are incomplete');
      } else {
        pgEl.textContent = 'Not connected';
        setStatusIndicator(pgDot, 'down', 'PostgreSQL connection check failed');
      }

      if (status.redis) {
        redisEl.textContent = 'Connected';
        setStatusIndicator(redisDot, 'live', 'Redis connection check passed');
      } else {
        redisEl.textContent = 'Not running';
        setStatusIndicator(redisDot, 'standby', 'Redis is not running');
      }

      if (status.counts) {
        postsEl.textContent = status.counts.posts != null ? `${status.counts.posts} scheduled` : 'Tables not ready';
        accountsEl.textContent = status.counts.accounts != null ? `${status.counts.accounts} linked` : 'Tables not ready';
      } else {
        postsEl.textContent = 'Unavailable';
        accountsEl.textContent = 'Unavailable';
      }
    } catch {
      pgEl.textContent = 'Unable to check';
      setStatusIndicator(pgDot, 'unknown', 'PostgreSQL status could not be measured');
      redisEl.textContent = 'Unable to check';
      setStatusIndicator(redisDot, 'unknown', 'Redis status could not be measured');
      postsEl.textContent = 'Unavailable';
      accountsEl.textContent = 'Unavailable';
    }

    function setStatusIndicator(element, state, label) {
      if (!element) return;
      element.dataset.statusState = state;
      element.setAttribute('aria-label', label);
      element.setAttribute('title', label);
    }
  }

  // Animated number counter
  function animateCounter(id, target) {
    const el = document.getElementById(id);
    if (!el) return;
    const duration = 1200;
    const start = performance.now();
    const from = 0;
    function tick(now) {
      const t = Math.min((now - start) / duration, 1);
      const ease = 1 - Math.pow(1 - t, 3); // easeOutCubic
      el.textContent = Math.round(from + (target - from) * ease);
      if (t < 1) requestAnimationFrame(tick);
    }
    requestAnimationFrame(tick);
  }

  // SVG ring animation
  function setRing(id, fraction, label) {
    const el = document.getElementById(id);
    if (!el) return;
    if (label) el.closest('[role="img"]')?.setAttribute('aria-label', label);
    const circumference = 2 * Math.PI * 17; // r=17
    const offset = circumference * (1 - Math.max(0, Math.min(1, fraction)));
    el.style.strokeDasharray = circumference;
    el.style.strokeDashoffset = circumference; // start empty
    requestAnimationFrame(() => {
      el.style.transition = 'stroke-dashoffset 1.2s cubic-bezier(0.4, 0, 0.2, 1)';
      el.style.strokeDashoffset = offset;
    });
  }

  // Animated progress bar
  function animateBar(id, pct) {
    const el = document.getElementById(id);
    if (!el) return;
    el.style.width = '0%';
    requestAnimationFrame(() => {
      el.style.transition = 'width 1.2s cubic-bezier(0.4, 0, 0.2, 1)';
      el.style.width = Math.min(pct, 100) + '%';
    });
  }

  // Animated gradient mesh background
  function initMeshBackground() {
    const canvas = document.getElementById('dash-mesh-bg');
    if (!canvas || meshAnimId) return;
    const ctx = canvas.getContext('2d');
    const particles = [];
    const count = 40;

    function resize() {
      canvas.width = canvas.offsetWidth * window.devicePixelRatio;
      canvas.height = canvas.offsetHeight * window.devicePixelRatio;
      ctx.scale(window.devicePixelRatio, window.devicePixelRatio);
    }
    resize();
    window.addEventListener('resize', resize);

    for (let i = 0; i < count; i++) {
      particles.push({
        x: Math.random() * canvas.offsetWidth,
        y: Math.random() * canvas.offsetHeight,
        vx: (Math.random() - 0.5) * 0.3,
        vy: (Math.random() - 0.5) * 0.3,
        r: Math.random() * 2 + 1,
        color: ['#6c63ff', '#00d4aa', '#38bdf8', '#f59e0b'][Math.floor(Math.random() * 4)],
      });
    }

    function draw() {
      const w = canvas.offsetWidth;
      const h = canvas.offsetHeight;
      ctx.clearRect(0, 0, w, h);

      // Update & draw particles
      particles.forEach(p => {
        p.x += p.vx;
        p.y += p.vy;
        if (p.x < 0 || p.x > w) p.vx *= -1;
        if (p.y < 0 || p.y > h) p.vy *= -1;
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
        ctx.fillStyle = p.color + '60';
        ctx.fill();
      });

      // Draw connecting lines
      for (let i = 0; i < particles.length; i++) {
        for (let j = i + 1; j < particles.length; j++) {
          const dx = particles[i].x - particles[j].x;
          const dy = particles[i].y - particles[j].y;
          const dist = Math.sqrt(dx * dx + dy * dy);
          if (dist < 120) {
            ctx.beginPath();
            ctx.moveTo(particles[i].x, particles[i].y);
            ctx.lineTo(particles[j].x, particles[j].y);
            ctx.strokeStyle = `rgba(108, 99, 255, ${0.12 * (1 - dist / 120)})`;
            ctx.lineWidth = 0.5;
            ctx.stroke();
          }
        }
      }

      meshAnimId = requestAnimationFrame(draw);
    }
    draw();
  }

  // 3D tilt effect on hover
  function initCardTilt() {
    document.querySelectorAll('[data-tilt]').forEach(card => {
      card.addEventListener('mousemove', (e) => {
        const rect = card.getBoundingClientRect();
        const x = (e.clientX - rect.left) / rect.width - 0.5;
        const y = (e.clientY - rect.top) / rect.height - 0.5;
        card.style.transform = `perspective(600px) rotateX(${-y * 8}deg) rotateY(${x * 8}deg) scale(1.02)`;
      });
      card.addEventListener('mouseleave', () => {
        card.style.transform = 'perspective(600px) rotateX(0) rotateY(0) scale(1)';
      });
    });
  }

  // Quick action buttons → navigate to panels
  document.querySelectorAll('.dash-quick-btn[data-goto], .dash-action-btn[data-goto]').forEach(btn => {
    btn.addEventListener('click', () => {
      const panel = btn.dataset.goto;
      activateAdminPanel(panel);
      if (panel === 'integrations' && btn.dataset.integrationGroup) {
        activateIntegrationGroup(btn.dataset.integrationGroup);
      }
      if (panel === 'blog') {
        document.getElementById('new-post-btn').click();
      }
    });
  });

  // ---- CONTENT EDITOR ----

  const quillAvailable = typeof Quill !== 'undefined';
  if (!quillAvailable) {
    console.warn('[Admin] Quill editor not available. Rich text editing disabled.');
  }

  let SizeStyle, quillToolbar, fontList;
  if (quillAvailable) {
  // Register pixel-based font sizes instead of Quill's default small/normal/large/huge
  SizeStyle = Quill.import('attributors/style/size');
  SizeStyle.whitelist = [
    '10px', '12px', '14px', '16px', '18px', '20px', '24px', '28px',
    '32px', '36px', '42px', '48px', '56px', '64px', '72px', '84px', '96px',
  ];
  Quill.register(SizeStyle, true);

  // Register font families via style attributor (renders as inline font-family)
  const FontStyle = Quill.import('attributors/style/font');
  fontList = [
    'Arial', 'Georgia', 'Helvetica', 'Times New Roman', 'Courier New', 'Verdana',
    'Inter', 'Roboto', 'Open Sans', 'Montserrat', 'Poppins', 'Lato',
    'Space Grotesk', 'Playfair Display', 'DM Sans', 'JetBrains Mono',
  ];
  FontStyle.whitelist = fontList;
  Quill.register(FontStyle, true);

  // Load Google Fonts for the editor
  if (!document.getElementById('quill-google-fonts')) {
    const link = document.createElement('link');
    link.id = 'quill-google-fonts';
    link.rel = 'stylesheet';
    link.href = 'https://fonts.googleapis.com/css2?family=Inter&family=Roboto&family=Open+Sans&family=Montserrat&family=Poppins&family=Lato&family=Space+Grotesk&family=Playfair+Display&family=DM+Sans&family=JetBrains+Mono&display=swap';
    document.head.appendChild(link);
  }

  // Register custom "gradient" inline format
  const Inline = Quill.import('blots/inline');
  class GradientBlot extends Inline {
    static create() {
      const node = super.create();
      node.classList.add('text-gradient');
      return node;
    }
    static formats(node) {
      return node.classList.contains('text-gradient') || undefined;
    }
  }
  GradientBlot.blotName = 'gradient';
  GradientBlot.tagName = 'span';
  GradientBlot.className = 'text-gradient';
  Quill.register(GradientBlot);

  const quillToolbar = {
    container: [
      [{ font: fontList }],
      [{ size: SizeStyle.whitelist }],
      ['bold', 'italic', 'underline', 'strike'],
      [{ color: [] }, { background: [] }],
      ['gradient'],
      [{ header: [1, 2, 3, 4, false] }],
      [{ align: [] }],
      [{ list: 'ordered' }, { list: 'bullet' }],
      ['link'],
      ['clean'],
    ],
    handlers: {
      gradient: function() {
        const range = this.quill.getSelection();
        if (!range) return;
        const format = this.quill.getFormat(range);
        this.quill.format('gradient', !format.gradient);
      },
    },
  };
  } // end if (quillAvailable)

  function createQuillEditor(selector, content, opts = {}) {
    if (!quillAvailable) return { root: { innerHTML: content || '' }, getContents: () => ({ ops: [] }), getModule: () => null, on: () => {}, format: () => {}, setContents: () => {} };
    let modules;
    if (opts.toolbarSelector) {
      // Use a shared external toolbar
      modules = { toolbar: opts.toolbarSelector };
    } else if (opts.noToolbar) {
      modules = { toolbar: false };
    } else {
      modules = { toolbar: quillToolbar };
    }
    const editor = new Quill(selector, {
      theme: 'snow',
      modules,
    });
    // Label the gradient button (only if this editor owns the toolbar)
    if (!opts.noToolbar) {
      const toolbar = editor.getModule('toolbar');
      if (toolbar && toolbar.container) {
        const btn = toolbar.container.querySelector('.ql-gradient');
        if (btn) {
          btn.innerHTML = '<svg viewBox="0 0 18 18"><defs><linearGradient id="gg" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#6c63ff"/><stop offset="100%" stop-color="#00d4aa"/></linearGradient></defs><text x="2" y="14" font-size="14" font-weight="bold" fill="url(#gg)">G</text></svg>';
          btn.title = 'Gradient text';
        }
        labelToolbarControls(toolbar.container);
      }
    }
    editor.root.innerHTML = content || '';
    if (window.snfxWritingAssistant) {
      window.snfxWritingAssistant.attachQuill(editor, {
        label: editor.root.getAttribute('aria-label') || selector.replace(/^#/, '').replace(/[-_]/g, ' '),
        mount: editor.root.parentElement,
        prepend: true,
      });
    }
    return editor;
  }

  // Quill builds its toolbar dynamically with unlabelled <select>/<button>
  // elements, which trip accessibility audits. Give each one a name.
  let toolbarLabelSeq = 0;
  function labelToolbarControls(container) {
    if (!container) return;
    container.querySelectorAll('select,button,input').forEach(el => {
      const format = (Array.from(el.classList).find(c => c.startsWith('ql-')) || 'ql-control').slice(3);
      const name = format.replace(/[-_]/g, ' ').replace(/\b\w/g, s => s.toUpperCase());
      if (!el.getAttribute('aria-label')) el.setAttribute('aria-label', name);
      if (!el.getAttribute('title')) el.setAttribute('title', name);
      if (el.tagName === 'SELECT' || el.tagName === 'INPUT') {
        if (!el.id) el.id = 'ql-' + format + '-' + (++toolbarLabelSeq);
        if (!el.name) el.name = el.id;
      }
    });
  }

  // Create a section with one shared toolbar and multiple editors
  function createSectionEditors(toolbarContainerSelector, editorConfigs) {
    const editors = [];

    // First editor gets its own toolbar, then we move it into the section container
    const firstEditor = createQuillEditor(editorConfigs[0].selector, editorConfigs[0].content);
    editors.push(firstEditor);

    // Move the toolbar from inside the editor div into the section toolbar container
    const toolbarContainer = document.querySelector(toolbarContainerSelector);
    const editorWrapper = document.querySelector(editorConfigs[0].selector);
    const generatedToolbar = editorWrapper.querySelector('.ql-toolbar');
    if (toolbarContainer && generatedToolbar) {
      toolbarContainer.appendChild(generatedToolbar);
    }

    // Create remaining editors without toolbars
    for (let i = 1; i < editorConfigs.length; i++) {
      const editor = createQuillEditor(editorConfigs[i].selector, editorConfigs[i].content, { noToolbar: true });
      editors.push(editor);
    }

    // On focus, rebind the shared toolbar to the focused editor
    const toolbar = firstEditor.getModule('toolbar');
    editors.forEach((editor) => {
      editor.on('selection-change', (range) => {
        if (range && toolbar) {
          toolbar.quill = editor;
        }
      });
    });

    return editors;
  }

  // Filled from /api/content (authenticated only). Maps a section id to the
  // heading index.html shows when the stored title is empty -- see
  // lib/sectionTitleFallbacks.js. Module-scoped rather than threaded through
  // createCustomPageEditor's four parameters and its two call sites, and it is
  // always set before any editor renders because loadContent awaits the fetch
  // first. Defaults to {} so an older server, or a failed parse, degrades to
  // today's behaviour: no hint, rather than a hint that says nothing.
  let sectionTitleFallbacks = {};

  // Section id -> the version token that section had when this page loaded.
  //
  // A per-section save sends its token back, and the server refuses the write
  // if the stored section has moved on since (409). Without it, "Save this
  // section" in a tab left open since this morning would quietly overwrite an
  // edit made from another tab an hour ago -- which is the whole reason the
  // per-section route exists, so a client that does not send one is refused
  // outright rather than silently skipping the check.
  let sectionVersions = {};

  function setupSocialPreviewImage() {
    const input = document.getElementById('ce-seo-image');
    const preview = document.getElementById('ce-seo-image-preview');
    const button = document.getElementById('ce-seo-image-upload');
    const picker = document.getElementById('ce-seo-image-file');
    const status = document.getElementById('ce-seo-image-status');
    function message(text, error = false) {
      status.textContent = text;
      status.className = 'status-msg' + (error ? ' error' : '');
    }
    function refresh() {
      preview.hidden = true;
      preview.removeAttribute('src');
      const value = input.value.trim();
      if (!value) { message('No social preview image selected.'); return; }
      try {
        const url = new URL(value, window.location.origin);
        if (!/^https?:$/.test(url.protocol) || url.username || url.password
          || /[\\\s\u0000-\u001f\u007f]/.test(value) || value.startsWith('//')
          || (!value.startsWith('/') && !/^https?:\/\//i.test(value))) {
          throw new Error('Use a site-relative path or an HTTP(S) image URL.');
        }
        message('');
        preview.src = url.href;
      } catch (error) { message(error.message, true); }
    }
    preview.addEventListener('load', () => { preview.hidden = false; });
    preview.addEventListener('error', () => {
      preview.hidden = true;
      message('The image could not be loaded. Check its URL or upload a replacement.', true);
    });
    input.addEventListener('input', refresh);
    button.addEventListener('click', () => picker.click());
    picker.addEventListener('change', async () => {
      const file = picker.files[0];
      if (!file) return;
      button.disabled = true;
      picker.disabled = true;
      try {
        if (!['image/png', 'image/jpeg', 'image/gif', 'image/webp'].includes(file.type)) {
          throw new Error('Choose a PNG, JPEG, GIF or WebP image.');
        }
        if (file.size > 5 * 1024 * 1024) throw new Error('Image must be no larger than 5 MB.');
        message('Uploading image...');
        const data = await new Promise((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(reader.result);
          reader.onerror = () => reject(new Error('The selected image could not be read.'));
          reader.readAsDataURL(file);
        });
        if (!csrfToken) await fetchCsrf();
        const response = await fetch('/api/admin/upload', {
          method: 'POST', headers: headers(),
          body: JSON.stringify({ data, filename: file.name }),
        });
        const result = await response.json();
        if (!response.ok) throw new Error(result.error || `Upload failed (HTTP ${response.status}).`);
        if (typeof result.url !== 'string' || !result.url.startsWith('/uploads/')) {
          throw new Error('Upload returned no valid image URL.');
        }
        input.value = result.url;
        refresh();
        message('Image uploaded. Save All Content to publish the change.');
      } catch (error) {
        message(error.message || 'Image upload failed.', true);
      } finally {
        button.disabled = false;
        picker.disabled = false;
        picker.value = '';
      }
    });
    return refresh;
  }
  const refreshSocialPreviewImage = setupSocialPreviewImage();

  async function loadContent() {
    const response = await fetch('/api/content?editor=1', { cache: 'no-store' });
    if (!response.ok) throw new Error('Site Editor content unavailable');
    const content = await response.json();
    sectionTitleFallbacks = content.titleFallbacks || {};
    sectionVersions = content.sectionVersions || {};
    const hero = content.hero || {};
    for (const key of ['title', 'description', 'author', 'keywords', 'siteUrl', 'image']) {
      document.getElementById(`ce-seo-${key}`).value = content.seo?.[key] || '';
    }
    refreshSocialPreviewImage();
    const sections = content.sections || [
      { id: 'about', label: 'About', visible: true, sortOrder: 0, template: 'about', title: '', body: '' },
      { id: 'blog', label: 'Blog', visible: true, sortOrder: 1, template: 'builtin', title: '', body: '' },
      { id: 'shop', label: 'Shop', visible: true, sortOrder: 2, template: 'shop', title: '', body: '' },
      { id: 'contact', label: 'Contact', visible: true, sortOrder: 3, template: 'contact', title: '', body: '' },
    ];

    // Sort by sortOrder
    sections.sort((a, b) => (a.sortOrder || 0) - (b.sortOrder || 0));

    // Build page list for the page manager
    const editorSections = window.SNFXCommunication.groupSections(sections);
    groupedCommunicationSections = sections.filter(section => !editorSections.some(page => page.id === section.id));
    const pageList = editorSections.map(s => ({
      id: s.id,
      label: s.label,
      visible: s.visible,
      authOnly: s.authOnly || false,
      template: s.template,
      navImage: window.SNFXNavigationImages.imageFor(s),
    }));
    renderPageManager(pageList);

    // Set inline visibility toggles for content blocks
    const aboutSection = sections.find(s => s.id === 'about') || {};
    document.getElementById('ce-about-photo').value = aboutSection.photo || '';
    document.getElementById('ce-about-photo-alt').value = aboutSection.photoAlt || '';
    document.getElementById('ce-about-roles').value = (aboutSection.roles || []).join('\n');
    document.getElementById('ce-about-company').value = aboutSection.company || '';
    const aboutVis = document.getElementById('ce-vis-about');
    if (aboutVis) {
      aboutVis.checked = aboutSection.visible !== false;
      const aboutBlock = document.getElementById('ce-section-about');
      if (aboutBlock && !aboutSection.visible) aboutBlock.classList.add('section-hidden');
    }

    // Create Quill editors for builtin fields (hero + about)
    if (!heroMainTitleEditor) {
      const heroEditors = createSectionEditors('#ce-hero-toolbar', [
        { selector: '#ce-hero-main-title', content: hero.mainTitle },
        { selector: '#ce-hero-title', content: hero.title },
        { selector: '#ce-hero-subtitle', content: hero.subtitle },
      ]);
      heroMainTitleEditor = heroEditors[0];
      heroTitleEditor = heroEditors[1];
      heroSubtitleEditor = heroEditors[2];

      // The about section has no heading element on the page (index.html paints
      // the photo, role tags and bio only), so there is no Title editor here --
      // see SECTION_FIELDS. Its stored title is preserved on save.
      const aboutEditors = createSectionEditors('#ce-about-toolbar', [
        { selector: '#ce-about-editor', content: aboutSection.body || '' },
      ]);
      aboutEditor = aboutEditors[0];
    } else {
      heroMainTitleEditor.root.innerHTML = hero.mainTitle || '';
      heroTitleEditor.root.innerHTML = hero.title || '';
      heroSubtitleEditor.root.innerHTML = hero.subtitle || '';
      aboutEditor.root.innerHTML = aboutSection.body || '';
    }

    // About is the one section with a hand-written editor block rather than a
    // generated one, so it never got the Section Label input the others have --
    // its label could only be changed by editing content.json by hand.
    const aboutLabelInput = document.getElementById('ce-about-label');
    if (aboutLabelInput) {
      aboutLabelInput.value = aboutSection.label || 'About';
      if (!aboutLabelInput.dataset.wired) {
        aboutLabelInput.dataset.wired = '1';
        aboutLabelInput.addEventListener('input', (e) => {
          const pages = getPageData();
          const page = pages.find(p => p.id === 'about');
          if (page) {
            page.label = e.target.value.trim() || 'About';
            renderPageManager(pages);
          }
        });
      }
    }

    // Build customPages map from sections (non-builtin)
    currentCustomPages = {};
    storedSections = {};
    sections.forEach(s => {
      storedSections[s.id] = { title: s.title || '', body: s.body || '' };
      if (builtinPages.has(s.id)) return;
      currentCustomPages[s.id] = {
        title: s.title || '',
        body: s.body || '',
        template: s.template || 'text',
        ...(s.email !== undefined ? { email: s.email } : {}),
        ...(s.socials ? { socials: s.socials } : {}),
        ...(s.links ? { links: s.links } : {}),
      };
    });

    renderCustomPageEditors(currentCustomPages);

    // Set inline visibility toggles for dynamically created custom pages
    sections.forEach(s => {
      if (s.id === 'about') return; // already handled above
      const toggle = document.getElementById('ce-vis-' + s.id);
      if (toggle) {
        toggle.checked = s.visible;
        if (!s.visible) {
          const block = document.getElementById('custom-block-' + s.id);
          if (block) block.classList.add('section-hidden');
        }
      }
    });
  }

  // ---- PAGE MANAGER ----
  const builtinPages = new Set(['about']);  // Only 'about' is truly undeletable (hero+about are core)
  const pageIcons = { about: '👤', blog: '📰', shop: '🛒', tubeqr: '▶️', contact: '📬', infra: '🖥️', social: '📱' };

  // pageIcons above is keyed by section id, which works only for the builtins
  // that have a fixed id. Template cards without a data-builtin-id produce a
  // generated `page-<timestamp>` id, so no id-keyed entry can ever reach them —
  // the template is the only stable thing about such a section. Architecture is
  // one of those, and a map of one is still the honest place to put it rather
  // than an id that will never match.
  const pageTemplateIcons = { architecture: '🏗️', heart: '\u2665', forge: '\u2692',
    ...Object.fromEntries(window.SNFXCommunication.sections.map(section => [section.template, '\u25a6'])) };
  const pageTemplateNames = { architecture: 'Architecture', kometa: 'Media', heart: 'Home', forge: 'Forge',
    ...Object.fromEntries(window.SNFXCommunication.sections.map(section => [section.template, section.label])) };

  function pageTemplateName(template) {
    return pageTemplateNames[template] || template;
  }

  function pageDisplayLabel(label, template) {
    const value = String(label || '').trim();
    return value;
  }

  // Which editor fields the public site actually renders for a section.
  //
  // KEYED BY SECTION ID, NOT BY TEMPLATE. blog, infra, social and tubeqr all
  // store template:"builtin", so the template cannot tell them apart -- they all
  // fall through createCustomPageEditor's generic branch, which is exactly why
  // they each grew a Content box that nothing on the site ever paints.
  //
  // Sections absent from this map (custom pages: text, highlight, cards,
  // gallery, timeline, split) render both fields, so they are unaffected.
  //
  // Deliberately NOT wired to `builtinPages`. That set is only about which page
  // may be deleted, and the `builtinPages.has(page.id)` branch in the save
  // handler is dead code that writes empty strings; adding ids to the set would
  // bring it to life and blank those sections on the next save.
  //
  // A `false` here hides the input only. The stored value is carried through on
  // save -- see the preserve step in the save handler.
  const SECTION_FIELDS = {
    about:   { title: false, body: true  },  // no heading in the markup; body is the bio
    blog:    { title: true,  body: false },  // posts come from /api/posts
    shop:    { title: true,  body: true  },  // both painted, #shop-*-content
    infra:   { title: true,  body: false },  // cards come from /api/infra
    social:  { title: true,  body: false },  // scheduler renders itself
    tubeqr:  { title: false, body: false },  // has its own .tubeqr-logo
    contact: { title: true,  body: false },  // only title, email and socials render
  };

  // command and kometa render themselves from their own APIs, so neither heading
  // is painted (app.js: SELF_RENDERING_TEMPLATES). They cannot be listed above:
  // their template cards carry no data-builtin-id, so they are created with a
  // generated `page-<timestamp>` id and template is the only way to spot them.
  // architecture is the same shape: its body is served from /api/architecture.
  const SELF_RENDERING_TEMPLATES = new Set(['command', 'kometa', 'architecture', 'heart', 'forge', ...window.SNFXCommunication.templates]);

  // Templates that may never be made public from this editor.
  //
  // This is stronger than the authOnly default applied when a section is
  // created. Architecture renders the internal topology: host addresses, port
  // numbers, container names and the live tool plane. There is no version of
  // that page which is safe to serve anonymously, so the lock is not a default
  // that an admin can reconsider — it is a property of the template.
  //
  // The real enforcement is server-side in lib/contentSections.js, which clamps
  // authOnly to true for this template on the way in. What happens here is only
  // that the editor stops offering a switch it would refuse to honour anyway;
  // a disabled button on its own protects nothing.
  const AUTH_LOCKED_TEMPLATES = new Set(['architecture', 'heart', 'forge', ...window.SNFXCommunication.templates]);

  function sectionFields(id, template) {
    if (SELF_RENDERING_TEMPLATES.has(template)) return { title: false, body: false };
    return SECTION_FIELDS[id] || { title: true, body: true };
  }

  const templateDefaults = {
    text: {
      title: '<p>New Section</p>',
      body: '<p>Add your content here...</p>',
    },
    highlight: {
      title: '<h1><span style="font-size: 56px;">Your Big Statement</span></h1>',
      body: '<p>A supporting line beneath the headline.</p>',
    },
    split: {
      title: '<p>Section Title</p>',
      body: '<h3>Left Column</h3><p>Content for the left side.</p><hr><h3>Right Column</h3><p>Content for the right side.</p>',
    },
    cards: {
      title: '<p>Features</p>',
      body: '<h3>⚡ Card One</h3><p>Description of the first feature.</p><h3>🎯 Card Two</h3><p>Description of the second feature.</p><h3>🚀 Card Three</h3><p>Description of the third feature.</p>',
    },
    gallery: {
      title: '<p>Gallery</p>',
      body: '<p>Add images using the toolbar. Arrange your visual showcase here.</p>',
    },
    timeline: {
      title: '<p>Timeline</p>',
      body: '<h3>2024</h3><p>First milestone or event.</p><h3>2023</h3><p>Second milestone or event.</p><h3>2022</h3><p>Third milestone or event.</p>',
    },
    shop: {
      title: '<p>Shop</p>',
      body: '<p>Coming soon — check back later for products and merch.</p>',
    },
    contact: {
      title: '<p>Get In Touch</p>',
      body: '',
      email: '',
      socials: [],
    },
    blog: {
      title: '',
      body: '',
    },
    tubeqr: {
      title: '',
      body: '',
    },
    infra: {
      title: '',
      body: '',
    },
    social: {
      title: '',
      body: '',
    },
    command: {
      title: '<p>Boards</p>',
      body: '<p>Content for this section is pushed by the assistant and rendered live — this body is not displayed.</p>',
    },
    kometa: {
      title: '<p>Media</p>',
      body: '<p>This section renders the Media workspace — this body is not displayed.</p>',
    },
    heart: {
      title: '<p>Home</p>',
      body: '',
    },
    architecture: {
      title: '<p>Architecture</p>',
      body: '<p>This section renders the Grid from /api/architecture — this body is not displayed. Its content is served to signed-in callers only.</p>',
    },
  };

  let currentCustomPages = {};  // content.customPages
  let groupedCommunicationSections = [];

  // Last-loaded title/body for EVERY section, including the builtins that
  // currentCustomPages skips. The save handler builds its payload from the DOM
  // and PUT /api/admin/content replaces the whole document, so a field with no
  // input on screen would be written back as '' and deleted from disk. This is
  // what those hidden fields are restored from.
  let storedSections = {};

  function renderPageManager(pages) {
    pages.forEach(page => {
      page.label = pageDisplayLabel(page.label, page.template);
    });
    const container = document.getElementById('page-manager');
    container.innerHTML = `
      <div class="page-row page-row--header">
        <div class="page-row-left">
          <span class="page-header-label">Section</span>
        </div>
        <div class="page-row-right">
          <span class="page-header-col page-col-image">Image</span>
          <span class="page-header-col page-col-move">Order</span>
          <span class="page-header-col page-col-vis">Visible</span>
          <span class="page-header-col page-col-auth">Admin</span>
          <span class="page-header-col page-col-del"></span>
        </div>
      </div>
    ` + pages.map((p, i) => `
      <div class="page-row${p.visible ? '' : ' page-hidden'}" data-page-id="${escapeHtml(p.id)}" data-page-template="${escapeHtml(p.template || '')}" data-page-authonly="${p.authOnly ? '1' : ''}" data-page-image="${escapeHtml(window.SNFXNavigationImages.imageFor(p))}" data-page-idx="${i}" draggable="true">
        <div class="page-row-left">
          <span class="page-drag-handle" title="Drag to reorder">⠿</span>
          <span class="page-icon">${window.SNFXNavigationImages.imageFor(p)
            ? `<img src="${escapeHtml(window.SNFXNavigationImages.imageFor(p))}" alt="" width="24" height="24" />`
            : pageIcons[p.id] || pageTemplateIcons[p.template] || '📄'}</span>
          <span class="page-label">${escapeHtml(p.label)}</span>
          ${p.template ? `<span class="page-template-badge">${escapeHtml(pageTemplateName(p.template))}</span>` : ''}
        </div>
        <div class="page-row-right">
          <div class="page-col-image">
            <button type="button" class="btn-icon page-image-button" data-image-page="${escapeHtml(p.id)}" title="Change menu image" aria-label="Change menu image for ${escapeHtml(p.label)}">
              <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="3"/><circle cx="8" cy="8" r="1"/><path d="m3 17 6-6 4 4 3-3 5 5"/></svg>
            </button>
          </div>
          <div class="page-col-move">
            <button class="btn-icon" title="Move up" onclick="movePageUp(${i})"${i === 0 ? ' disabled' : ''}>▲</button>
            <button class="btn-icon" title="Move down" onclick="movePageDown(${i})"${i === pages.length - 1 ? ' disabled' : ''}>▼</button>
          </div>
          <div class="page-col-vis">
            <button class="btn-icon-toggle btn-eye${p.visible ? ' active' : ''}" title="${p.visible ? 'Visible — click to hide' : 'Hidden — click to show'}" onclick="togglePageVisibility(${i})">
              ${p.visible
                ? '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>'
                : '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2"><path d="M17.94 17.94A10.07 10.07 0 0112 20c-7 0-11-8-11-8a18.45 18.45 0 015.06-5.94M9.9 4.24A9.12 9.12 0 0112 4c7 0 11 8 11 8a18.5 18.5 0 01-2.16 3.19m-6.72-1.07a3 3 0 11-4.24-4.24"/><line x1="1" y1="1" x2="23" y2="23"/></svg>'}
            </button>
          </div>
          <div class="page-col-auth">
            <button class="btn-icon-toggle btn-lock${p.authOnly ? ' active' : ''}" title="${AUTH_LOCKED_TEMPLATES.has(p.template) ? 'Admin only — this template exposes private operational data and cannot be made public' : (p.authOnly ? 'Admin only — click to make public' : 'Public — click to restrict to admin')}" onclick="togglePageAuthOnly(${i})"${AUTH_LOCKED_TEMPLATES.has(p.template) ? ' disabled' : ''}>
              ${p.authOnly
                ? '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="11" width="18" height="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0110 0v4"/></svg>'
                : '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="11" width="18" height="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 019.9-1"/></svg>'}
            </button>
          </div>
          <div class="page-col-del">
            ${!builtinPages.has(p.id) ? `<button class="btn-icon btn-icon--danger" title="Delete page" onclick="deletePage('${escapeHtml(p.id)}')">🗑</button>` : ''}
          </div>
        </div>
      </div>
    `).join('');

    // Wire up drag-and-drop
    initPageDrag(container, pages);
    container.querySelectorAll('[data-image-page]').forEach(button => {
      button.addEventListener('click', () => {
        openPageImagePicker(button.dataset.imagePage).catch(error => {
          const status = document.getElementById('layout-status');
          status.className = 'status-msg error';
          status.textContent = 'Image picker could not be opened: ' + error.message;
        });
      });
    });

    // Wire click-to-scroll on page labels
    container.querySelectorAll('.page-row[data-page-id] .page-row-left').forEach(left => {
      left.style.cursor = 'pointer';
      left.addEventListener('click', (e) => {
        if (e.target.closest('.page-drag-handle')) return;
        const pageId = left.closest('.page-row').dataset.pageId;
        // Custom editor block (gallery, timeline, etc.)
        const customBlock = document.getElementById('custom-block-' + pageId);
        if (customBlock) {
          activateAdminPanel('content');
          customBlock.scrollIntoView({ behavior: 'smooth', block: 'start' });
          customBlock.classList.add('highlight-flash');
          setTimeout(() => customBlock.classList.remove('highlight-flash'), 1500);
          return;
        }
        // Built-in section within content panel
        const section = document.getElementById('ce-section-' + pageId);
        if (section) {
          activateAdminPanel('content');
          section.scrollIntoView({ behavior: 'smooth', block: 'start' });
          section.classList.add('highlight-flash');
          setTimeout(() => section.classList.remove('highlight-flash'), 1500);
          return;
        }
        // Separate panel (blog, tubeqr, etc.) — switch to that panel
        const panel = document.getElementById('panel-' + pageId);
        if (panel) {
          activateAdminPanel(pageId);
        }
      });
    });

    // Sync inline content-block visibility toggles
    pages.forEach(p => {
      const toggle = document.getElementById('ce-vis-' + p.id);
      if (toggle) toggle.checked = p.visible;
      const block = document.getElementById('custom-block-' + p.id) || document.getElementById('ce-section-' + p.id);
      if (block) block.classList.toggle('section-hidden', !p.visible);
    });
  }

  function initPageDrag(container, pages) {
    let dragIdx = null;
    const rows = container.querySelectorAll('.page-row[data-page-id]');

    rows.forEach(row => {
      row.addEventListener('dragstart', (e) => {
        dragIdx = parseInt(row.dataset.pageIdx);
        row.classList.add('page-row--dragging');
        e.dataTransfer.effectAllowed = 'move';
      });

      row.addEventListener('dragend', () => {
        row.classList.remove('page-row--dragging');
        container.querySelectorAll('.page-row--drag-over').forEach(r => r.classList.remove('page-row--drag-over'));
        dragIdx = null;
      });

      row.addEventListener('dragover', (e) => {
        e.preventDefault();
        e.dataTransfer.dropEffect = 'move';
        const targetIdx = parseInt(row.dataset.pageIdx);
        if (targetIdx !== dragIdx) {
          row.classList.add('page-row--drag-over');
        }
      });

      row.addEventListener('dragleave', () => {
        row.classList.remove('page-row--drag-over');
      });

      row.addEventListener('drop', (e) => {
        e.preventDefault();
        row.classList.remove('page-row--drag-over');
        const targetIdx = parseInt(row.dataset.pageIdx);
        if (dragIdx === null || dragIdx === targetIdx) return;

        const currentPages = getPageData();
        const [moved] = currentPages.splice(dragIdx, 1);
        currentPages.splice(targetIdx, 0, moved);
        renderPageManager(currentPages);
      });
    });
  }

  function getPageData() {
    const rows = document.querySelectorAll('.page-row[data-page-id]');
    return Array.from(rows).map(row => {
      const data = {
        id: row.dataset.pageId,
        label: row.querySelector('.page-label').textContent,
        visible: row.querySelector('.btn-eye') ? row.querySelector('.btn-eye').classList.contains('active') : true,
        authOnly: row.querySelector('.btn-lock') ? row.querySelector('.btn-lock').classList.contains('active') : false,
        navImage: row.dataset.pageImage || '',
      };
      if (row.dataset.pageTemplate) data.template = row.dataset.pageTemplate;
      return data;
    });
  }

  async function openPageImagePicker(pageId) {
    const page = getPageData().find(item => item.id === pageId);
    if (!page) return;
    const { enhanceFrostDialog } = await import('/js/frost/dialogWindow.js?v=4');
    const dialog = document.createElement('dialog');
    dialog.className = 'page-image-dialog';
    const title = 'Menu image - ' + page.label;
    dialog.setAttribute('aria-label', title);
    const body = document.createElement('div');
    body.innerHTML = `
      <p class="form-hint">Choose from the shared agent image library, upload a PNG, JPEG or WebP (up to 5 MB), or remove the image. Save Layout &amp; Content to publish.</p>
      <div class="page-image-options" role="group" aria-label="Menu images"></div>
      <p class="status-msg" role="status"></p>
      <div class="page-image-actions">
        <button type="button" class="btn btn-secondary" data-upload>Upload image</button>
        <input type="file" accept="image/png,image/jpeg,image/webp" hidden />
        <button type="button" class="btn btn-secondary" data-cancel>Cancel</button>
        <button type="button" class="btn btn-primary" data-apply>Use image</button>
      </div>`;
    const popup = enhanceFrostDialog(dialog, { title, content: body, close: () => dialog.close(), document });
    const options = dialog.querySelector('.page-image-options');
    const status = dialog.querySelector('[role="status"]');
    const upload = dialog.querySelector('[data-upload]');
    const input = dialog.querySelector('input');
    const apply = dialog.querySelector('[data-apply]');
    let selected = page.navImage;
    let uploading = false;
    function message(text, error = false) {
      status.textContent = text;
      status.className = 'status-msg' + (error ? ' error' : '');
    }
    function addOption(url, name) {
      if (Array.from(options.children).some(option => option.dataset.image === url)) return;
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'page-image-option';
      button.dataset.image = url;
      button.setAttribute('aria-pressed', String(url === selected));
      if (url) {
        const image = document.createElement('img');
        image.src = url;
        image.alt = '';
        image.width = 48;
        image.height = 48;
        image.addEventListener('error', () => {
          button.disabled = true;
          if (selected === url) apply.disabled = true;
          message('Could not load ' + name + '. Choose another image or upload a replacement.', true);
        });
        button.appendChild(image);
      }
      const label = document.createElement('span');
      label.textContent = name;
      button.appendChild(label);
      button.addEventListener('click', () => {
        selected = url;
        apply.disabled = uploading;
        options.querySelectorAll('button').forEach(item =>
          item.setAttribute('aria-pressed', String(item === button)));
      });
      options.appendChild(button);
    }
    addOption('', 'No image');
    if (selected) addOption(selected, selected.split('/').pop());
    apply.addEventListener('click', () => {
      const pages = getPageData();
      const current = pages.find(item => item.id === pageId);
      if (!current) { message('This page was removed. Close the picker and reload the layout.', true); return; }
      current.navImage = selected;
      renderPageManager(pages);
      const layoutStatus = document.getElementById('layout-status');
      layoutStatus.className = 'status-msg';
      layoutStatus.textContent = 'Menu image updated. Save Layout & Content to publish the change.';
      dialog.close();
    });
    dialog.querySelector('[data-cancel]').addEventListener('click', () => dialog.close());
    dialog.addEventListener('close', () => {
      dialog.remove();
      document.querySelectorAll('[data-image-page]').forEach(button => {
        if (button.dataset.imagePage === pageId) button.focus();
      });
    }, { once: true });
    upload.addEventListener('click', () => input.click());
    input.addEventListener('change', async () => {
      const file = input.files[0];
      if (!file) return;
      uploading = true;
      upload.disabled = true;
      apply.disabled = true;
      try {
        if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) throw new Error('Choose a PNG, JPEG or WebP image.');
        if (file.size > 5 * 1024 * 1024) throw new Error('Image must be no larger than 5 MB.');
        message('Uploading image...');
        if (!csrfToken) await fetchCsrf();
        const response = await fetch('/api/instance/admin/navigation/images/uploads', {
          method: 'POST',
          headers: { ...headers(), 'Content-Type': 'application/octet-stream',
            'X-Upload-Mime': file.type, 'X-Upload-Name': encodeURIComponent(file.name) },
          body: file,
        });
        const result = await response.json();
        if (!response.ok) throw new Error(result.error || 'Image upload failed.');
        if (!window.SNFXNavigationImages.valid(result.asset?.url) || !result.asset?.url) {
          throw new Error('Upload did not return a valid image-library URL.');
        }
        selected = result.asset.url;
        options.querySelectorAll('button').forEach(button => button.setAttribute('aria-pressed', 'false'));
        addOption(selected, file.name);
        message('Image uploaded. Choose Use image, then save the layout to publish.');
      } catch (error) {
        message(error.message || 'Image upload failed.', true);
      } finally {
        uploading = false;
        upload.disabled = false;
        apply.disabled = Array.from(options.children).some(option =>
          option.dataset.image === selected && option.disabled);
        input.value = '';
      }
    });
    document.body.appendChild(dialog);
    popup.show();
    message('Loading image library...');
    try {
      const response = await fetch('/api/instance/admin/navigation/images', { cache: 'no-store' });
      const result = await response.json();
      if (!response.ok || !Array.isArray(result.images)) throw new Error(result.error || 'Image library unavailable.');
      if (!dialog.isConnected) return;
      result.images.forEach(image => {
        if (image.url && window.SNFXNavigationImages.valid(image.url)) addOption(image.url, image.name);
      });
      if (selected && !result.images.some(image => image.url === selected)) addOption(selected, 'Current image');
      if (status.textContent === 'Loading image library...') message('');
    } catch (error) {
      if (dialog.isConnected) message(error.message || 'Image library unavailable.', true);
    }
  }

  window.movePageUp = function(idx) {
    const pages = getPageData();
    if (idx <= 0) return;
    [pages[idx - 1], pages[idx]] = [pages[idx], pages[idx - 1]];
    renderPageManager(pages);
  };

  window.movePageDown = function(idx) {
    const pages = getPageData();
    if (idx >= pages.length - 1) return;
    [pages[idx], pages[idx + 1]] = [pages[idx + 1], pages[idx]];
    renderPageManager(pages);
  };

  window.togglePageVisibility = function(idx) {
    const pages = getPageData();
    pages[idx].visible = !pages[idx].visible;
    renderPageManager(pages);
    // Sync the inline content-block toggle
    const page = pages[idx];
    if (page) {
      const inlineToggle = document.getElementById('ce-vis-' + page.id);
      if (inlineToggle) inlineToggle.checked = page.visible;
    }
  };

  window.togglePageAuthOnly = function(idx) {
    const pages = getPageData();
    // `disabled` on the button is a UI affordance; this is the check that
    // actually holds. The handler is reachable from the console, and a page row
    // can be re-rendered from data at any time, so the refusal has to live
    // where the mutation happens rather than only where the button is drawn.
    // The server clamps this template to authOnly regardless — see
    // sanitizeSection in lib/contentSections.js — so flipping it here would
    // only produce an editor that disagrees with what gets saved.
    if (AUTH_LOCKED_TEMPLATES.has(pages[idx] && pages[idx].template)) return;
    pages[idx].authOnly = !pages[idx].authOnly;
    renderPageManager(pages);
  };

  // Toggle section visibility from inline content-block switch
  window.toggleSectionVisibility = function(id, visible) {
    // Update page manager data directly
    const rows = document.querySelectorAll('.page-row[data-page-id]');
    let pages = getPageData();
    const idx = pages.findIndex(p => p.id === id);
    if (idx !== -1) {
      pages[idx].visible = visible;
      renderPageManager(pages);
    }
    // Dim the content block when hidden
    const block = document.getElementById('custom-block-' + id) || document.getElementById('ce-section-' + id);
    if (block) {
      block.classList.toggle('section-hidden', !visible);
    }
  };

  window.deletePage = function(id) {
    if (builtinPages.has(id)) return;
    const page = getPageData().find(page => page.id === id);
    const deletesCommunication = page?.template === 'communication';
    if (!confirm(deletesCommunication
      ? 'Delete Communication and its workspace settings? This cannot be undone.'
      : 'Delete this page? This cannot be undone.')) return;
    // Remove from page manager
    const pages = getPageData().filter(p => p.id !== id);
    renderPageManager(pages);
    // Remove editor block
    const editorBlock = document.getElementById('custom-block-' + id);
    if (editorBlock) editorBlock.remove();
    // Remove from customEditors
    delete customEditors[id];
    delete currentCustomPages[id];
    if (deletesCommunication && !pages.some(page => page.template === 'communication')) groupedCommunicationSections = [];
  };

  // ---- TEMPLATE MODAL ----
  // Modal open/close handled by the controller script in index.html.
  // The modal markup lives at <body> level *after* this script tag (so no
  // ancestor stacking context can clip it), which means the .template-card
  // elements do not exist yet when admin.js runs. Use event delegation on
  // document rather than binding to each card at load time.
  document.addEventListener('click', (ev) => {
    const card = ev.target.closest('.template-card');
    if (!card) return;
    {
      const template = card.dataset.template;
      const owner = productModuleDefinitions.find(module => module.siteTemplates.includes(template));
      if (owner && !owner.installed) { message(`Install ${owner.name} in Admin Modules before adding its page.`); return; }
      const builtinId = card.dataset.builtinId; // e.g. 'blog', 'tubeqr', 'infra', 'social'
      const builtinTemplates = new Set(['blog', 'tubeqr', 'infra', 'social']);
      // The Command cockpit and the Kometa page are private-first — neither may
      // ever default to public. Kometa exposes a Plex library editor and a run
      // log, so a section created here without authOnly would be served to
      // anonymous visitors by publicContentView() until someone noticed.
      // Architecture goes further than a default: see AUTH_LOCKED_TEMPLATES.
      const authOnlyTemplates = new Set([...builtinTemplates, 'command', 'kometa', 'architecture', 'heart', 'forge']);

      let id, name;
      if (builtinId) {
        // Builtin section — use fixed ID and label
        id = builtinId;
        name = card.querySelector('.template-name').textContent;
        // Check if already exists
        const pages = getPageData();
        if (pages.find(p => p.id === id || template === 'forge' && p.template === 'forge')) {
          alert(`"${name}" section already exists. Remove it first if you want to re-add it.`);
          return;
        }
      } else {
        name = document.getElementById('new-page-name').value.trim();
        if (!name) {
          document.getElementById('new-page-name').focus();
          document.getElementById('new-page-name').style.borderColor = '#ff4444';
          setTimeout(() => document.getElementById('new-page-name').style.borderColor = '', 1500);
          return;
        }
        id = 'page-' + Date.now();
      }

      const defaults = templateDefaults[template] || templateDefaults.text;

      // Add to page manager
      const pages = getPageData();
      const newPage = { id, label: name, visible: true, template };
      // Builtin sections default to authOnly
      if (authOnlyTemplates.has(template)) newPage.authOnly = true;
      if (template === 'forge') renderPageManager(window.SNFXForgeBoard.insertAfterMedia(pages, newPage));
      else {
        pages.push(newPage);
        renderPageManager(pages);
      }

      // Store custom page content (only for non-builtin templates)
      if (!builtinId) {
        currentCustomPages[id] = {
          title: defaults.title,
          body: defaults.body,
          template: template,
        };
        // Create editor block
        createCustomPageEditor(id, name, template, currentCustomPages[id]);
      }

      // Close modal and scroll to new entry
      document.getElementById('template-modal').close();
      setTimeout(() => {
        const block = document.getElementById('custom-block-' + id);
        if (block) {
          activateAdminPanel('content');
          block.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }
      }, 100);
    }
  });

  // ---- CUSTOM PAGE EDITORS ----
  function parseTimelineItems(html) {
    const temp = document.createElement('div');
    temp.innerHTML = html || '';
    const items = [];
    const headings = temp.querySelectorAll('h3');
    headings.forEach(h3 => {
      const year = h3.textContent.trim();
      let desc = '';
      let el = h3.nextElementSibling;
      while (el && el.tagName !== 'H3') {
        desc += el.outerHTML;
        el = el.nextElementSibling;
      }
      items.push({ year, desc });
    });
    if (items.length === 0) items.push({ year: '', desc: '' });
    return items;
  }

  function renderTimelineEditor(containerId, items) {
    const container = document.getElementById(containerId);
    container.innerHTML = '';
    items.forEach((item, i) => {
      container.insertAdjacentHTML('beforeend', `
        <div class="timeline-item-row" data-idx="${i}">
          <div class="timeline-item-fields">
            <input type="text" class="input timeline-year" value="${escapeHtml(item.year)}" placeholder="Year / Date" />
            <textarea class="input timeline-desc" rows="2" placeholder="Description">${escapeHtml(item.desc.replace(/<[^>]*>/g, ''))}</textarea>
          </div>
          <button class="btn btn-danger btn-sm" onclick="removeTimelineItem('${containerId}', ${i})">✕</button>
        </div>
      `);
    });
  }

  window.removeTimelineItem = function(containerId, idx) {
    const container = document.getElementById(containerId);
    const rows = container.querySelectorAll('.timeline-item-row');
    if (rows.length <= 1) return; // keep at least one
    rows[idx].remove();
  };

  window.addTimelineItem = function(containerId) {
    const container = document.getElementById(containerId);
    const idx = container.querySelectorAll('.timeline-item-row').length;
    container.insertAdjacentHTML('beforeend', `
      <div class="timeline-item-row" data-idx="${idx}">
        <div class="timeline-item-fields">
          <input type="text" class="input timeline-year" value="" placeholder="Year / Date" />
          <textarea class="input timeline-desc" rows="2" placeholder="Description"></textarea>
        </div>
        <button class="btn btn-danger btn-sm" onclick="removeTimelineItem('${containerId}', ${idx})">✕</button>
      </div>
    `);
  };

  function getTimelineBodyHTML(containerId) {
    const container = document.getElementById(containerId);
    const rows = container.querySelectorAll('.timeline-item-row');
    let html = '';
    rows.forEach(row => {
      const year = row.querySelector('.timeline-year').value.trim();
      const desc = row.querySelector('.timeline-desc').value.trim();
      if (year || desc) {
        html += `<h3>${escapeHtml(year)}</h3><p>${escapeHtml(desc)}</p>`;
      }
    });
    return html;
  }

  // ---- GALLERY EDITOR ----
  function parseGalleryItems(html) {
    const temp = document.createElement('div');
    temp.innerHTML = html || '';
    const items = [];
    temp.querySelectorAll('img, video').forEach(el => {
      items.push({
        type: el.tagName === 'VIDEO' ? 'video' : 'image',
        src: el.src || el.querySelector('source')?.src || '',
        caption: el.alt || el.title || '',
      });
    });
    return items;
  }

  function renderGalleryEditor(containerId, items) {
    const container = document.getElementById(containerId);
    container.innerHTML = '';
    items.forEach((item, i) => {
      const preview = item.type === 'video'
        ? `<video src="${escapeHtml(item.src)}" class="gallery-item-preview" muted></video>`
        : `<img src="${escapeHtml(item.src)}" class="gallery-item-preview" alt="" />`;
      container.insertAdjacentHTML('beforeend', `
        <div class="gallery-item-row" data-idx="${i}">
          <div class="gallery-item-thumb">${item.src ? preview : '<div class="gallery-item-placeholder">+</div>'}</div>
          <div class="gallery-item-fields">
            <input type="text" class="input gallery-caption" value="${escapeHtml(item.caption)}" placeholder="Caption (optional)" />
            <input type="hidden" class="gallery-src" value="${escapeHtml(item.src)}" />
            <input type="hidden" class="gallery-type" value="${escapeHtml(item.type)}" />
            <label class="btn btn-secondary btn-sm gallery-upload-btn">
              Upload
              <input type="file" accept="image/*,video/*" style="display:none" onchange="handleGalleryUpload('${containerId}', ${i}, this)" />
            </label>
          </div>
          <button class="btn btn-danger btn-sm" onclick="removeGalleryItem('${containerId}', ${i})">✕</button>
        </div>
      `);
    });
  }

  window.removeGalleryItem = function(containerId, idx) {
    const container = document.getElementById(containerId);
    const rows = container.querySelectorAll('.gallery-item-row');
    if (rows[idx]) rows[idx].remove();
  };

  window.addGalleryItem = function(containerId) {
    const container = document.getElementById(containerId);
    const idx = container.querySelectorAll('.gallery-item-row').length;
    container.insertAdjacentHTML('beforeend', `
      <div class="gallery-item-row" data-idx="${idx}">
        <div class="gallery-item-thumb"><div class="gallery-item-placeholder">+</div></div>
        <div class="gallery-item-fields">
          <input type="text" class="input gallery-caption" value="" placeholder="Caption (optional)" />
          <input type="hidden" class="gallery-src" value="" />
          <input type="hidden" class="gallery-type" value="image" />
          <label class="btn btn-secondary btn-sm gallery-upload-btn">
            Upload
            <input type="file" accept="image/*,video/*" style="display:none" onchange="handleGalleryUpload('${containerId}', ${idx}, this)" />
          </label>
        </div>
        <button class="btn btn-danger btn-sm" onclick="removeGalleryItem('${containerId}', ${idx})">✕</button>
      </div>
    `);
  };

  window.handleGalleryUpload = async function(containerId, idx, input) {
    const file = input.files[0];
    if (!file) return;
    const row = input.closest('.gallery-item-row');
    const reader = new FileReader();
    reader.onload = async function(e) {
      const dataUrl = e.target.result;
      const res = await fetch('/api/admin/upload', {
        method: 'POST',
        headers: headers(),
        body: JSON.stringify({ data: dataUrl, filename: file.name }),
      });
      if (res.ok) {
        const { url } = await res.json();
        const isVideo = file.type.startsWith('video/');
        row.querySelector('.gallery-src').value = url;
        row.querySelector('.gallery-type').value = isVideo ? 'video' : 'image';
        const thumb = row.querySelector('.gallery-item-thumb');
        if (isVideo) {
          thumb.innerHTML = `<video src="${url}" class="gallery-item-preview" muted></video>`;
        } else {
          thumb.innerHTML = `<img src="${url}" class="gallery-item-preview" alt="" />`;
        }
      }
    };
    reader.readAsDataURL(file);
  };

  function getGalleryBodyHTML(containerId) {
    const container = document.getElementById(containerId);
    const rows = container.querySelectorAll('.gallery-item-row');
    let html = '';
    rows.forEach(row => {
      const src = row.querySelector('.gallery-src').value.trim();
      const type = row.querySelector('.gallery-type').value;
      const caption = row.querySelector('.gallery-caption').value.trim();
      if (!src) return;
      if (type === 'video') {
        html += `<video src="${escapeHtml(src)}" title="${escapeHtml(caption)}" playsinline muted loop></video>`;
      } else {
        html += `<img src="${escapeHtml(src)}" alt="${escapeHtml(caption)}" />`;
      }
    });
    return html;
  }

  // ---- SPLIT EDITOR ----
  function parseSplitColumns(html) {
    const temp = document.createElement('div');
    temp.innerHTML = html || '';
    const hr = temp.querySelector('hr');
    let left = '', right = '';
    if (hr) {
      const before = [];
      const after = [];
      let beforeHr = true;
      temp.childNodes.forEach(node => {
        if (node === hr) { beforeHr = false; return; }
        const outerHTML = node.outerHTML || node.textContent;
        if (beforeHr) before.push(outerHTML);
        else after.push(outerHTML);
      });
      left = before.join('');
      right = after.join('');
    } else {
      left = html || '';
    }
    return { left, right };
  }

  function getSplitBodyHTML(id) {
    const leftEditor = customEditors[id]._splitLeft;
    const rightEditor = customEditors[id]._splitRight;
    const leftHTML = leftEditor.root.innerHTML;
    const rightHTML = rightEditor.root.innerHTML;
    return leftHTML + '<hr>' + rightHTML;
  }

  // The hint that makes an empty Title box readable as a deliberate state.
  //
  // Worded to be true in BOTH states rather than only appearing once the box is
  // already empty: by then the author has cleared it, seen the old heading
  // survive on the page, and drawn the obvious wrong conclusion. Saying it up
  // front is what prevents the confusion instead of explaining it afterwards.
  //
  // Returns '' for shop and contact. Their headings have no literal text behind
  // them, so clearing really does blank them and there is nothing to warn about
  // -- an unconditional hint there would be actively false.
  function titleFallbackHint(id) {
    // Object.hasOwn, not a bare lookup: `id` comes from stored content, and
    // `sectionTitleFallbacks['toString']` would otherwise resolve to a function
    // off the prototype. The typeof check below already refuses it, but the two
    // together say why rather than catching it by accident.
    if (!Object.hasOwn(sectionTitleFallbacks, id)) return '';
    const fallback = sectionTitleFallbacks[id];
    if (typeof fallback !== 'string' || !fallback.trim()) return '';
    return `<small class="form-hint">Leave this empty and the page keeps its built-in heading, `
      + `&ldquo;${escapeHtml(fallback)}&rdquo;. Clearing it does not blank the heading.</small>`;
  }

  function createCustomPageEditor(id, label, template, data) {
    const container = document.getElementById('custom-page-editors');
    const block = document.createElement('div');
    block.className = 'content-block';
    block.id = 'custom-block-' + id;

    const isTimeline = template === 'timeline';
    const isGallery = template === 'gallery';
    const isSplit = template === 'split';
    const isShop = template === 'shop';
    const isContact = template === 'contact';
    // Keyed by id, not template: infra stores template:"builtin", which it
    // shares with blog, social and tubeqr.
    const isInfra = id === 'infra';
    const fields = sectionFields(id, template);
    const timelineContainerId = 'ce-timeline-items-' + id;
    const galleryContainerId = 'ce-gallery-items-' + id;
    const infraContainerId = 'ce-infra-links-' + id;

    let bodyHTML = template === 'communication'
      ? '<p class="form-hint">Reports, Calendar, To Do, Messaging, Calls, Contacts and Email are tabs within this section.</p>'
      : '';
    if (isTimeline) {
      bodyHTML = `
      <div class="form-group">
        <label>Timeline Items</label>
        <div id="${timelineContainerId}" class="timeline-items-editor"></div>
        <button class="btn btn-secondary btn-sm" style="margin-top:8px" onclick="addTimelineItem('${timelineContainerId}')">+ Add Item</button>
      </div>`;
    } else if (isGallery) {
      bodyHTML = `
      <div class="form-group">
        <label>Gallery Items <small>(images & videos)</small></label>
        <div id="${galleryContainerId}" class="gallery-items-editor"></div>
        <button class="btn btn-secondary btn-sm" style="margin-top:8px" onclick="addGalleryItem('${galleryContainerId}')">+ Add Media</button>
      </div>`;
    } else if (isSplit) {
      bodyHTML = `
      <div class="form-group split-editor-group">
        <div class="split-col-editor">
          <label>Left Column</label>
          <div id="ce-split-left-${id}"></div>
        </div>
        <div class="split-col-editor">
          <label>Right Column</label>
          <div id="ce-split-right-${id}"></div>
        </div>
      </div>`;
    } else if (isShop) {
      bodyHTML = `
      <div class="form-group">
        <label>Shop Message</label>
        <div id="ce-custom-body-${id}"></div>
      </div>`;
    } else if (isContact) {
      bodyHTML = `
      <div class="form-group">
        <label>Email Address</label>
        <input type="email" id="ce-contact-email-${id}" class="input" value="${escapeHtml(data.email || '')}" />
      </div>
      <div class="form-group">
        <label>Social Links</label>
        <div id="ce-contact-socials-${id}"></div>
        <button class="btn btn-secondary btn-sm" style="margin-top:8px" onclick="addContactSocial('${id}')">+ Add Social Link</button>
      </div>`;
    } else if (isInfra) {
      // The Systems links, edited where the rest of the section is edited.
      // They used to have their own admin panel writing to settings.json.
      bodyHTML = `
      <div class="form-group">
        <label>System Links <small>(drag ⠿ to reorder, ✕ to remove — the icon is free-text emoji)</small></label>
        <div id="${infraContainerId}"></div>
        <button class="btn btn-secondary btn-sm" style="margin-top:8px" onclick="addInfraRow('${infraContainerId}')">+ Add System</button>
      </div>`;
    } else if (fields.body) {
      bodyHTML = `
      <div class="form-group">
        <label>Content</label>
        <div id="ce-custom-body-${id}"></div>
      </div>`;
    }

    block.innerHTML = `
      <div class="custom-block-header">
        <h3>${pageIcons[id] || pageTemplateIcons[template] || '📄'} ${escapeHtml(pageDisplayLabel(label, template))}</h3>
        <div class="custom-block-header-right">
          <label class="toggle-switch toggle-inline" title="Toggle visibility">
            <input type="checkbox" id="ce-vis-${escapeHtml(id)}" checked onchange="toggleSectionVisibility('${escapeHtml(id)}', this.checked)" />
            <span class="toggle-slider"></span>
          </label>
          <span class="page-template-badge">${escapeHtml(pageTemplateName(template))}</span>
        </div>
      </div>
      ${fields.title || fields.body ? `<div id="ce-custom-toolbar-${id}" class="section-toolbar"></div>` : ''}
      <div class="form-group">
        <label>Section Label <small>(shown as nav label and as the kicker above the section)</small></label>
        <input type="text" class="input custom-page-label" value="${escapeHtml(label)}" data-page-id="${escapeHtml(id)}" />
      </div>
      ${fields.title ? `
      <div class="form-group">
        <label>Title</label>
        <div id="ce-custom-title-${id}" class="editor-title"></div>
        ${titleFallbackHint(id)}
      </div>` : ''}
      ${bodyHTML}
      <div class="section-save-row">
        <button type="button" class="btn btn-primary btn-sm" onclick="saveContentSection('${escapeHtml(id)}', this)">💾 Save Section</button>
        <small class="section-save-hint">Saves only this section. Other sections are left exactly as they are on disk.</small>
      </div>
    `;
    container.appendChild(block);

    // Create Quill editors with shared section toolbar
    const editorConfigs = [];
    let titleIdx = -1;
    if (fields.title) {
      titleIdx = editorConfigs.length;
      editorConfigs.push({ selector: '#ce-custom-title-' + id, content: data.title || '' });
    }
    let bodyIdx = -1;
    let splitLeftIdx = -1, splitRightIdx = -1;

    if (isTimeline) {
      // timeline has no body editor
    } else if (isGallery) {
      // gallery has no body editor
    } else if (isSplit) {
      splitLeftIdx = editorConfigs.length;
      editorConfigs.push({ selector: '#ce-split-left-' + id, content: parseSplitColumns(data.body).left });
      splitRightIdx = editorConfigs.length;
      editorConfigs.push({ selector: '#ce-split-right-' + id, content: parseSplitColumns(data.body).right });
    } else if (isShop || isContact) {
      if (isShop) {
        bodyIdx = editorConfigs.length;
        editorConfigs.push({ selector: '#ce-custom-body-' + id, content: data.body || '' });
      }
    } else if (fields.body) {
      bodyIdx = editorConfigs.length;
      editorConfigs.push({ selector: '#ce-custom-body-' + id, content: data.body || '' });
    }

    // tubeqr, command and kometa show neither field, so there is nothing to
    // build a toolbar around -- the toolbar div is not emitted for them either,
    // since `.section-toolbar` is a bordered bar and an empty one just looks
    // like a rendering fault. createSectionEditors reads editorConfigs[0]
    // unconditionally and would throw on the empty array, taking the rest of
    // the content panel's render down with it.
    const sectionEditors = editorConfigs.length ? createSectionEditors('#ce-custom-toolbar-' + id, editorConfigs) : [];
    const titleEditor = titleIdx >= 0 ? sectionEditors[titleIdx] : null;
    const bodyEditor = bodyIdx >= 0 ? sectionEditors[bodyIdx] : null;

    if (isTimeline) {
      const items = parseTimelineItems(data.body);
      renderTimelineEditor(timelineContainerId, items);
      customEditors[id] = { title: titleEditor, body: null, timeline: timelineContainerId };
    } else if (isGallery) {
      const items = parseGalleryItems(data.body);
      if (items.length === 0) items.push({ type: 'image', src: '', caption: '' });
      renderGalleryEditor(galleryContainerId, items);
      customEditors[id] = { title: titleEditor, body: null, gallery: galleryContainerId };
    } else if (isSplit) {
      customEditors[id] = { title: titleEditor, body: null, _splitLeft: sectionEditors[splitLeftIdx], _splitRight: sectionEditors[splitRightIdx], split: true };
    } else if (isShop) {
      customEditors[id] = { title: titleEditor, body: bodyEditor, templateType: 'shop' };
    } else if (isContact) {
      const socials = data.socials || [];
      renderContactSocials(id, socials);
      customEditors[id] = { title: titleEditor, body: null, templateType: 'contact' };
    } else if (isInfra) {
      renderInfraEditor(infraContainerId, data.links || []);
      customEditors[id] = { title: titleEditor, body: null, infraLinks: infraContainerId };
    } else {
      customEditors[id] = { title: titleEditor, body: bodyEditor };
    }

    // Sync label changes back to page manager
    block.querySelector('.custom-page-label').addEventListener('input', (e) => {
      const pages = getPageData();
      const page = pages.find(p => p.id === id);
      if (page) {
        page.label = pageDisplayLabel(e.target.value.trim() || label, template);
        block.querySelector('.custom-block-header h3').textContent =
          `${pageIcons[id] || pageTemplateIcons[template] || '📄'} ${page.label}`;
        renderPageManager(pages);
      }
    });
  }

  function renderCustomPageEditors(customPages) {
    const container = document.getElementById('custom-page-editors');
    container.innerHTML = '';
    // Clear old editors
    Object.keys(customEditors).forEach(k => delete customEditors[k]);

    const pages = getPageData();
    pages.forEach(page => {
      if (builtinPages.has(page.id)) return;
      const data = customPages[page.id];
      if (!data) return;
      createCustomPageEditor(page.id, page.label, page.template || data.template || 'text', data);
    });
  }

  // Contact template socials editor
  //
  // The icon is a DROPDOWN of the shared set, not a free-text box, because the
  // value selects SVG markup that gets injected into the public page -- it has
  // to be a key someone already vetted, not a string the author invented.
  //
  // The Systems editor's icon field, by contrast, is deliberately free text:
  // an infra icon is an emoji that gets escaped like any other content. The two
  // being different is the point and is not an inconsistency to tidy away.
  function socialIconOptions(selected) {
    const choices = window.snfxSocialIcons.ICON_CHOICES;
    const current = choices.indexOf(selected) !== -1 ? selected : window.snfxSocialIcons.AUTO;
    return choices.map(choice => {
      const label = choice === window.snfxSocialIcons.AUTO ? 'Auto (from name)' : choice;
      return `<option value="${escapeHtml(choice)}"${choice === current ? ' selected' : ''}>${escapeHtml(label)}</option>`;
    }).join('');
  }

  function socialRowHTML(pageId, social) {
    const s = social || {};
    return `
      <div class="social-row" data-contact-page="${escapeHtml(pageId)}">
        <input type="text" value="${escapeHtml(s.name || '')}" placeholder="Name" data-field="name" />
        <input type="text" value="${escapeHtml(s.url || '')}" placeholder="URL" data-field="url" />
        <select class="input social-icon-select" data-field="icon" title="Icon">${socialIconOptions(s.icon)}</select>
        <button class="btn btn-danger" onclick="this.parentElement.remove()">✕</button>
      </div>
    `;
  }

  function renderContactSocials(pageId, socials) {
    const container = document.getElementById('ce-contact-socials-' + pageId);
    if (!container) return;
    container.innerHTML = socials.map(s => socialRowHTML(pageId, s)).join('');
  }

  window.addContactSocial = function(pageId) {
    const container = document.getElementById('ce-contact-socials-' + pageId);
    if (!container) return;
    container.insertAdjacentHTML('beforeend', socialRowHTML(pageId, {}));
  };

  function getContactData(pageId) {
    const email = document.getElementById('ce-contact-email-' + pageId);
    const rows = document.querySelectorAll('.social-row[data-contact-page="' + pageId + '"]');
    const socials = [];
    rows.forEach(row => {
      const name = row.querySelector('[data-field="name"]').value.trim();
      const url = row.querySelector('[data-field="url"]').value.trim();
      const iconEl = row.querySelector('[data-field="icon"]');
      // Rows rendered before this field existed have no select; 'auto' is what
      // they have always meant, so that is what they keep meaning.
      const icon = iconEl ? iconEl.value : window.snfxSocialIcons.AUTO;
      if (name || url) socials.push({ name, url, icon });
    });
    return { email: email ? email.value : '', socials };
  }

  // Build the payload for ONE section, from the page manager row and whatever
  // editors that section has on screen.
  //
  // Lifted out of the "Save All Content" handler so the per-section Save button
  // sends exactly the same shape. Two builders would have meant a field that
  // survives one button and not the other -- and since the whole-document save
  // is a replace, "does not survive" means "erased".
  function buildSectionPayload(page, i) {
    const section = {
      id: page.id,
      label: page.label,
      visible: page.visible,
      authOnly: page.authOnly || false,
      sortOrder: i,
      template: page.template || (builtinPages.has(page.id) ? 'builtin' : 'text'),
      navImage: page.navImage,
      title: '',
      body: '',
    };

    if (page.id === 'about') {
      section.body = aboutEditor.root.innerHTML;
      section.photo = document.getElementById('ce-about-photo').value.trim();
      section.photoAlt = document.getElementById('ce-about-photo-alt').value.trim();
      section.roles = document.getElementById('ce-about-roles').value.split('\n').map(value => value.trim()).filter(Boolean);
      section.company = document.getElementById('ce-about-company').value.trim();
    } else if (builtinPages.has(page.id)) {
      // blog, tubeqr — no editable content here
    } else {
      // Custom pages
      const editors = customEditors[page.id];
      if (editors) {
        // Guarded exactly like `editors.body` below. Sections whose Title
        // field is hidden (tubeqr, command, kometa) have no title editor, and
        // reading `.root` off undefined throws inside this sections.map() --
        // which does not lose one section, it aborts the whole map and takes
        // "Save All Content" down for every section at once.
        if (editors.title) section.title = editors.title.root.innerHTML;
        if (editors.timeline) {
          section.body = getTimelineBodyHTML(editors.timeline);
        } else if (editors.gallery) {
          section.body = getGalleryBodyHTML(editors.gallery);
        } else if (editors.split) {
          section.body = getSplitBodyHTML(page.id);
        } else if (editors.templateType === 'contact') {
          section.body = '';
          const contactInfo = getContactData(page.id);
          section.email = contactInfo.email;
          section.socials = contactInfo.socials;
        } else if (editors.body) {
          section.body = editors.body.root.innerHTML;
        }
        // The Systems links, now that they live in this document rather than
        // in settings.json. Read from the rows the infra editor renders inside
        // this section's block.
        if (editors.infraLinks) section.links = getInfraLinkRows(editors.infraLinks);
      } else if (currentCustomPages[page.id]) {
        section.title = currentCustomPages[page.id].title || '';
        section.body = currentCustomPages[page.id].body || '';
        if (currentCustomPages[page.id].email !== undefined) section.email = currentCustomPages[page.id].email;
        if (currentCustomPages[page.id].socials) section.socials = currentCustomPages[page.id].socials;
        if (currentCustomPages[page.id].links) section.links = currentCustomPages[page.id].links;
      }
    }

    // Carry through every field the editor does not show. `title` and `body`
    // default to '' above and this payload is a whole-document replace, so
    // without this a hidden field is not merely left alone -- it is written
    // back empty and the stored value is gone from disk.
    const fields = sectionFields(page.id, section.template);
    const stored = storedSections[page.id];
    if (stored) {
      if (!fields.title) section.title = stored.title || '';
      if (!fields.body) section.body = stored.body || '';
    }

    return section;
  }

  // Save ONE section.
  //
  // Not a shortcut for the whole-document save with a smaller payload -- that
  // would still be a whole-document write, and would push this tab's stale copy
  // of every OTHER section over whatever is on disk. It targets a route that
  // replaces exactly one entry.
  //
  // A 409 is reported verbatim and the button is left in an error state rather
  // than retried: the point of the check is that somebody must look.
  // WHAT THE PUBLIC WILL NOT SEE, SHOWN TO THE ONLY PERSON WHO CAN FIX IT.
  //
  // The public payload guard skips authenticated requests, which is right --
  // but it means the author is the one person who never sees the scrub. He
  // previews his own site and reads exactly the text the public lost. The
  // server now reports the field paths on the save response; this renders them.
  //
  // It does NOT auto-clear. Every other status here vanishes after 2.5s, which
  // is correct for "Saved" and wrong for this: a warning that erases itself
  // before it has been read is the same silence it exists to break. The flag
  // below is what the save timer checks before blanking the element.
  //
  // Nothing is repaired and nothing is re-saved. The author's copy is stored
  // intact; this only tells him the two copies differ.
  //
  // `targetId` exists because the blog editor cannot use the content panel's
  // element. #post-status lives INSIDE #post-editor, which the save handler
  // hides on success -- rendering this warning there would write it into a
  // hidden container and reproduce exactly the silence it exists to break. The
  // blog panel gets its own element, outside the editor, which survives.
  //
  // `clearWhenClean` is opt-in for a reason that is easy to get backwards. The
  // blog element is DEDICATED to this warning, so a save with nothing to report
  // must blank it -- otherwise a fixed post keeps showing the old warning and
  // the tool starts lying in the safe-looking direction. #content-status is
  // SHARED with the save status, and its call site writes '✓ Saved' into it
  // BEFORE calling this, so blanking there would erase a message this function
  // did not write. Same element, opposite correct behaviour.
  function showPublicScrubWarning(paths, options) {
    const opts = options || {};
    const el = document.getElementById(opts.targetId || 'content-status');
    if (!el) return;
    if (!Array.isArray(paths) || paths.length === 0) {
      delete el.dataset.scrubWarning;
      if (opts.clearWhenClean) {
        el.textContent = '';
        el.className = 'status-msg';
      }
      return;
    }
    const many = paths.length !== 1;
    el.dataset.scrubWarning = '1';
    el.className = 'status-msg warning';
    el.textContent =
      '⚠ Saved — but ' + paths.length + (many ? ' fields' : ' field') +
      ' will be EMPTY for logged-out visitors, because ' +
      (many ? 'they contain' : 'it contains') +
      ' a private network address: ' + paths.join(', ') +
      '. You can still see the text because you are signed in; the public cannot.';
  }

  window.saveContentSection = async function(pageId, btn) {
    const pages = getPageData();
    const index = pages.findIndex(p => p.id === pageId);
    if (index === -1) return;

    const payload = buildSectionPayload(pages[index], index);
    payload.baseVersion = sectionVersions[pageId] || '';

    const original = btn ? btn.textContent : '';
    if (btn) { btn.disabled = true; btn.textContent = 'Saving...'; }

    let res;
    let body = {};
    try {
      res = await fetch('/api/admin/content/section/' + encodeURIComponent(pageId), {
        method: 'PUT',
        headers: headers(),
        body: JSON.stringify(payload),
      });
      body = await res.json().catch(() => ({}));
    } catch (err) {
      if (btn) { btn.textContent = '✕ Network error'; btn.classList.add('is-conflict'); btn.disabled = false; }
      return;
    }

    if (res.ok) {
      // Keep the token current so a second save from this same tab is not
      // rejected by the change this one just made.
      if (body.version) sectionVersions[pageId] = body.version;
      showPublicScrubWarning(body.publicScrubWarnings);
      if (body.section) {
        storedSections[pageId] = {
          title: body.section.title || '',
          body: body.section.body || '',
        };
      }
      if (btn) {
        btn.textContent = '✓ Saved';
        btn.classList.add('btn-saved');
        btn.classList.remove('is-conflict');
        setTimeout(() => {
          btn.textContent = original || '💾 Save Section';
          btn.classList.remove('btn-saved');
          btn.disabled = false;
        }, 2500);
      }
      return;
    }

    // Loud, and it stays on screen: a conflict that faded after two seconds
    // would be a conflict nobody read.
    const message = res.status === 409
      ? '⚠ Changed elsewhere — reload'
      : `✕ ${(body && body.error) || 'Failed'}`;
    if (btn) {
      btn.textContent = message;
      btn.classList.add('is-conflict');
      btn.disabled = false;
    }
    if (res.status === 409) {
      alert((body && body.error) ||
        'This section changed since you loaded the page. Reload before saving.');
    } else if (body && body.error) {
      alert(body.error);
    }
  };

  async function saveContentAndLayout(event) {
    const saveBtn = event.currentTarget;
    const statusEl = document.getElementById(saveBtn.id === 'save-layout-btn' ? 'layout-status' : 'content-status');

    // Build sections array from page manager + editors
    const pages = getPageData();
    const sections = pages.map((page, i) => buildSectionPayload(page, i));
    // Legacy workspace settings stay stored, but are no longer standalone pages in the editor.
    const communicationIndex = sections.findIndex(section => section.template === 'communication');
    if (communicationIndex !== -1) {
      sections.splice(communicationIndex + 1, 0, ...groupedCommunicationSections.map(section => ({ ...section })));
    }
    sections.forEach((section, i) => { section.sortOrder = i; });

    const content = {
      seo: Object.fromEntries(['title', 'description', 'author', 'keywords', 'siteUrl', 'image'].map(key => [
        key, document.getElementById(`ce-seo-${key}`).value.trim(),
      ])),
      hero: {
        mainTitle: heroMainTitleEditor.root.innerHTML,
        title: heroTitleEditor.root.innerHTML,
        subtitle: heroSubtitleEditor.root.innerHTML,
      },
      sections,
    };

    saveBtn.disabled = true;
    saveBtn.textContent = 'Saving...';

    const res = await fetch('/api/admin/content', {
      method: 'PUT',
      headers: headers(),
      body: JSON.stringify(content),
    });

    if (res.ok) {
      // The whole document just moved, so every per-section token this page is
      // holding is stale. Take the new ones from the response, or the next
      // per-section Save from this same tab would be refused for a conflict
      // this tab caused itself.
      const body = await res.json().catch(() => ({}));
      if (body && body.sectionVersions) sectionVersions = body.sectionVersions;
      statusEl.textContent = '✓ Saved';
      statusEl.className = 'status-msg success';
      // After the success line, so a warning replaces it rather than being
      // overwritten by it. A clean save clears the flag and the timer below
      // blanks the element as usual.
      showPublicScrubWarning(body && body.publicScrubWarnings);
      saveBtn.textContent = '✓ Saved!';
      saveBtn.classList.add('btn-saved');
    } else {
      const failure = await res.json().catch(() => ({}));
      statusEl.textContent = `✕ ${failure.error || 'Failed to save'}`;
      statusEl.className = 'status-msg error';
      saveBtn.textContent = '✕ Error';
    }
    setTimeout(() => {
      // The warning outlives the timer on purpose. Everything else here is
      // transient feedback about an action that finished; the warning is a
      // standing statement about what the site now serves.
      if (!statusEl.dataset.scrubWarning) statusEl.textContent = '';
      saveBtn.textContent = saveBtn.id === 'save-layout-btn' ? 'Save Layout & Content' : '💾 Save All Content';
      saveBtn.disabled = false;
      saveBtn.classList.remove('btn-saved');
    }, 2500);
  }
  document.getElementById('save-content-btn').addEventListener('click', saveContentAndLayout);
  document.getElementById('save-layout-btn').addEventListener('click', saveContentAndLayout);

  // ---- BLOG POSTS ----
  // The list is rendered in the order the server sends, which is the order the
  // public site uses. Never re-sort it here: the arrows below are the only
  // thing that decides order, and a client-side sort would silently disagree
  // with what a reader sees.
  async function loadPosts() {
    const posts = await (await fetch('/api/admin/posts', { headers: headers() })).json();
    const container = document.getElementById('posts-list');
    if (!posts.length) {
      container.innerHTML = '<p style="color: var(--muted)">No posts yet. Create your first one!</p>';
      return;
    }
    container.innerHTML = posts.map((post, i) => `
      <div class="post-item" data-id="${post.id}">
        <div class="post-item-order">
          <button class="btn btn-secondary btn-move" onclick="movePost('${post.id}', 'up')"
                  title="Move up" aria-label="Move &quot;${escapeHtml(post.title)}&quot; up"
                  ${i === 0 ? 'disabled' : ''}>▲</button>
          <button class="btn btn-secondary btn-move" onclick="movePost('${post.id}', 'down')"
                  title="Move down" aria-label="Move &quot;${escapeHtml(post.title)}&quot; down"
                  ${i === posts.length - 1 ? 'disabled' : ''}>▼</button>
        </div>
        <div class="post-item-info">
          <h4>${escapeHtml(post.title)}</h4>
          <span>${post.date}</span>
        </div>
        <div style="display:flex;align-items:center;gap:12px">
          <span class="post-item-status ${post.published ? 'published' : 'draft'}">${post.published ? 'Published' : 'Draft'}</span>
          <div class="post-item-actions">
            <button class="btn btn-secondary" onclick="togglePublish('${post.id}')">${post.published ? 'Unpublish' : 'Publish'}</button>
            <button class="btn btn-secondary" onclick="editPost('${post.id}')">Edit</button>
            <button class="btn btn-danger" onclick="deletePost('${post.id}')">Delete</button>
          </div>
        </div>
      </div>
    `).join('');
  }

  // Reordering is a server-side move of one place, then a re-read. The list is
  // never reordered locally first: an optimistic swap that the server rejected
  // would leave the editor showing an order the site does not have.
  window.movePost = async function(id, direction) {
    const container = document.getElementById('posts-list');
    container.querySelectorAll('.btn-move').forEach(b => { b.disabled = true; });
    try {
      await fetch(`/api/admin/posts/${id}/move`, {
        method: 'POST',
        headers: headers(),
        body: JSON.stringify({ direction }),
      });
    } finally {
      await loadPosts();
    }
  };

  // ---- BLOG POST QUILL TOOLBAR (full WYSIWYG) ----
  const postToolbar = {
    container: [
      [{ font: fontList }],
      [{ size: SizeStyle.whitelist }],
      [{ header: [1, 2, 3, 4, false] }],
      ['bold', 'italic', 'underline', 'strike'],
      [{ color: [] }, { background: [] }],
      ['gradient'],
      [{ align: [] }],
      [{ list: 'ordered' }, { list: 'bullet' }],
      ['blockquote', 'code-block'],
      ['link', 'image', 'video'],
      ['clean'],
    ],
    handlers: {
      gradient: function() {
        const range = this.quill.getSelection();
        if (!range) return;
        const format = this.quill.getFormat(range);
        this.quill.format('gradient', !format.gradient);
      },
      image: function() {
        const input = document.createElement('input');
        input.setAttribute('type', 'file');
        input.setAttribute('accept', 'image/*');
        input.click();
        input.onchange = async () => {
          const file = input.files[0];
          if (!file) return;
          const url = await uploadFile(file);
          if (url) {
            const range = this.quill.getSelection(true);
            this.quill.insertEmbed(range.index, 'image', url);
            this.quill.setSelection(range.index + 1);
          }
        };
      },
      video: function() {
        const input = document.createElement('input');
        input.setAttribute('type', 'file');
        input.setAttribute('accept', 'video/*');
        input.click();
        input.onchange = async () => {
          const file = input.files[0];
          if (!file) return;
          const url = await uploadFile(file);
          if (url) {
            const range = this.quill.getSelection(true);
            this.quill.insertEmbed(range.index, 'blogVideo', url);
            this.quill.setSelection(range.index + 1);
          }
        };
      },
    },
  };

  // ---- FILE UPLOAD HELPER ----
  async function uploadFile(file) {
    return new Promise((resolve) => {
      const reader = new FileReader();
      reader.onload = async () => {
        try {
          const res = await fetch('/api/admin/upload', {
            method: 'POST',
            headers: headers(),
            body: JSON.stringify({ data: reader.result, filename: file.name }),
          });
          if (res.ok) {
            const result = await res.json();
            resolve(result.url);
          } else {
            const err = await res.json();
            alert('Upload failed: ' + (err.error || 'Unknown error'));
            resolve(null);
          }
        } catch {
          alert('Upload failed — network error');
          resolve(null);
        }
      };
      reader.readAsDataURL(file);
    });
  }

  // ---- CUSTOM VIDEO BLOT (renders <video> tag instead of iframe) ----
  const BlockEmbed = Quill.import('blots/block/embed');
  class BlogVideoBlot extends BlockEmbed {
    static create(url) {
      const node = super.create();
      node.setAttribute('src', url);
      node.setAttribute('controls', true);
      node.setAttribute('preload', 'metadata');
      node.style.maxWidth = '100%';
      node.style.borderRadius = '12px';
      node.style.marginTop = '16px';
      node.style.marginBottom = '16px';
      return node;
    }
    static value(node) {
      return node.getAttribute('src');
    }
  }
  BlogVideoBlot.blotName = 'blogVideo';
  BlogVideoBlot.tagName = 'video';
  Quill.register(BlogVideoBlot);

  function createPostEditor(selector) {
    if (!window.linkedinFormatter) {
      throw new Error('LinkedIn formatter failed to load');
    }
    const editor = window.linkedinFormatter.createEditor(selector, {
      placeholder: 'Write your LinkedIn-ready blog post...',
      ariaLabel: 'Blog post content',
      preview: '#pe-linkedin-preview',
      counter: '#pe-linkedin-count',
      copyButton: '#pe-copy-linkedin',
    });
    if (window.snfxWritingAssistant) {
      window.snfxWritingAssistant.attachContentEditable(editor.root, {
        label: 'blog post content',
        mount: editor.root.parentElement,
        prepend: true,
      });
    }
    return editor;
  }

  function setPostEditorText(text) {
    if (!postEditor) return;
    if (typeof postEditor.setText === 'function') {
      postEditor.setText(text || '');
    } else if (postEditor.root) {
      postEditor.root.textContent = text || '';
    }
  }

  function getPostEditorText() {
    if (!postEditor) return '';
    if (window.linkedinFormatter) {
      return window.linkedinFormatter.exportPlainText(postEditor);
    }
    return postEditor.root ? (postEditor.root.textContent || '').trim() : '';
  }

  // The post's picture. Stored as the uploaded URL in a hidden input so the
  // save payload stays a plain JSON field.
  function setPostImage(url) {
    var input = document.getElementById('pe-image');
    var preview = document.getElementById('pe-image-preview');
    var img = document.getElementById('pe-image-preview-img');
    if (!input) return;
    input.value = url || '';
    if (!preview || !img) return;
    if (url) {
      img.src = url;
      preview.classList.remove('hidden');
    } else {
      img.removeAttribute('src');
      preview.classList.add('hidden');
    }
  }

  var peImageFile = document.getElementById('pe-image-file');
  if (peImageFile) {
    peImageFile.addEventListener('change', async () => {
      const file = peImageFile.files && peImageFile.files[0];
      if (!file) return;
      const statusEl = document.getElementById('post-status');
      try {
        const uploadedUrl = await uploadFile(file);
        if (uploadedUrl) setPostImage(uploadedUrl);
      } catch (e) {
        if (statusEl) {
          statusEl.textContent = '✕ Picture upload failed';
          statusEl.className = 'status-msg error';
        }
      }
      peImageFile.value = '';
    });
  }

  var peImageRemove = document.getElementById('pe-image-remove');
  if (peImageRemove) {
    peImageRemove.addEventListener('click', () => setPostImage(''));
  }

  // ---- INLINE IMAGE GALLERY ----
  //
  // Site-only. The gallery never touches `content`, which is still the plain
  // text that gets composed into a LinkedIn post below, and the cross-post
  // payload further down deliberately does not carry it. What LinkedIn gets is
  // byte-for-byte what it got before this existed.
  //
  // Held as an array in memory rather than in hidden inputs the way the cover
  // is, because reordering a list of hidden inputs is worse than reordering an
  // array and re-rendering.
  var postGalleryItems = [];

  function setPostGallery(items) {
    postGalleryItems = (Array.isArray(items) ? items : []).map(item => ({
      src: (item && item.src) ? String(item.src) : '',
      caption: (item && item.caption) ? String(item.caption) : '',
    })).filter(item => item.src);
    renderPostGallery();
  }

  function movePostGalleryItem(index, delta) {
    const target = index + delta;
    if (target < 0 || target >= postGalleryItems.length) return;
    const moved = postGalleryItems.splice(index, 1)[0];
    postGalleryItems.splice(target, 0, moved);
    renderPostGallery();
  }

  // SECURITY: createElement/textContent throughout, never innerHTML. Captions
  // are author text that also renders on the PUBLIC site, so the editor is the
  // wrong place to teach it that it can be markup.
  function renderPostGallery() {
    const host = document.getElementById('pe-gallery');
    if (!host) return;
    host.textContent = '';
    if (!postGalleryItems.length) {
      host.classList.add('hidden');
      return;
    }
    host.classList.remove('hidden');

    postGalleryItems.forEach((item, index) => {
      const row = document.createElement('div');
      row.className = 'pe-gallery-item';

      const thumb = document.createElement('img');
      thumb.className = 'pe-gallery-thumb';
      thumb.src = item.src;
      thumb.alt = '';
      row.appendChild(thumb);

      const caption = document.createElement('input');
      caption.type = 'text';
      caption.className = 'input pe-gallery-caption';
      caption.placeholder = 'Caption (optional)';
      caption.value = item.caption;
      caption.setAttribute('aria-label', 'Caption for image ' + (index + 1));
      caption.maxLength = 200;
      caption.addEventListener('input', () => { item.caption = caption.value; });
      row.appendChild(caption);

      const actions = document.createElement('div');
      actions.className = 'pe-gallery-actions';

      const up = document.createElement('button');
      up.type = 'button';
      up.className = 'btn btn-secondary btn-sm';
      up.textContent = '\u2191';
      up.title = 'Move up';
      up.disabled = index === 0;
      up.addEventListener('click', () => movePostGalleryItem(index, -1));
      actions.appendChild(up);

      const down = document.createElement('button');
      down.type = 'button';
      down.className = 'btn btn-secondary btn-sm';
      down.textContent = '\u2193';
      down.title = 'Move down';
      down.disabled = index === postGalleryItems.length - 1;
      down.addEventListener('click', () => movePostGalleryItem(index, 1));
      actions.appendChild(down);

      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'btn btn-secondary btn-sm';
      remove.textContent = 'Remove';
      remove.addEventListener('click', () => {
        postGalleryItems.splice(index, 1);
        renderPostGallery();
      });
      actions.appendChild(remove);

      row.appendChild(actions);
      host.appendChild(row);
    });
  }

  var peGalleryFile = document.getElementById('pe-gallery-file');
  if (peGalleryFile) {
    peGalleryFile.addEventListener('change', async () => {
      const files = Array.from(peGalleryFile.files || []);
      if (!files.length) return;
      const statusEl = document.getElementById('post-status');
      const limit = (window.snfxPostGallery && window.snfxPostGallery.MAX_ITEMS) || 24;
      // Uploads are rate-limited to 20 per 15 minutes (server.js uploadLimiter),
      // so they go one at a time rather than in a burst, and the first refusal
      // stops the run instead of spending the rest of the budget on failures.
      for (const file of files) {
        if (postGalleryItems.length >= limit) {
          if (statusEl) {
            statusEl.textContent = '\u2715 Gallery limit reached (' + limit + ' images)';
            statusEl.className = 'status-msg error';
          }
          break;
        }
        try {
          const uploadedUrl = await uploadFile(file);
          if (!uploadedUrl) break;
          postGalleryItems.push({ src: uploadedUrl, caption: '' });
          renderPostGallery();
        } catch (e) {
          if (statusEl) {
            statusEl.textContent = '\u2715 Inline image upload failed';
            statusEl.className = 'status-msg error';
          }
          break;
        }
      }
      peGalleryFile.value = '';
    });
  }

  document.getElementById('new-post-btn').addEventListener('click', () => {
    document.getElementById('pe-id').value = '';
    document.getElementById('pe-title').value = '';
    setPostImage('');
    setPostGallery([]);
    document.getElementById('pe-linkedin').value = '';
    document.getElementById('pe-published').checked = false;
    document.getElementById('post-editor-title').textContent = 'New Post';
    if (!postEditor) {
      postEditor = createPostEditor('#pe-content-editor');
    }
    setPostEditorText('');
    document.getElementById('post-editor').classList.remove('hidden');
  });

  window.editPost = async function(id) {
    const posts = await (await fetch('/api/admin/posts', { headers: headers() })).json();
    const post = posts.find(p => p.id === id);
    if (!post) return;

    document.getElementById('pe-id').value = post.id;
    document.getElementById('pe-title').value = post.title;
    setPostImage(post.image || '');
    setPostGallery(post.gallery || []);
    document.getElementById('pe-linkedin').value = post.linkedInUrl || '';
    document.getElementById('pe-published').checked = post.published;
    document.getElementById('post-editor-title').textContent = 'Edit Post';

    if (!postEditor) {
      postEditor = createPostEditor('#pe-content-editor');
    }
    setPostEditorText(post.content || '');
    document.getElementById('post-editor').classList.remove('hidden');
    document.getElementById('post-editor').scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  window.deletePost = async function(id) {
    if (!confirm('Delete this post?')) return;
    await fetch(`/api/admin/posts/${id}`, { method: 'DELETE', headers: headers() });
    loadPosts();
    loadDashboard();
  };

  window.togglePublish = async function(id) {
    const posts = await (await fetch('/api/admin/posts', { headers: headers() })).json();
    const post = posts.find(p => p.id === id);
    if (!post) return;
    await fetch(`/api/admin/posts/${id}`, {
      method: 'PUT',
      headers: headers(),
      body: JSON.stringify({ ...post, published: !post.published }),
    });
    loadPosts();
    loadDashboard();
  };

  document.getElementById('pe-cancel').addEventListener('click', () => {
    document.getElementById('post-editor').classList.add('hidden');
  });

  document.getElementById('pe-save').addEventListener('click', async () => {
    const id = document.getElementById('pe-id').value;
    const data = {
      title: document.getElementById('pe-title').value,
      image: document.getElementById('pe-image').value,
      // Sent on every save, including the empty case: an empty array is how the
      // author says "remove the gallery", and omitting the key would mean
      // "leave it alone" and make removal impossible from this editor.
      gallery: postGalleryItems.map(item => ({ src: item.src, caption: item.caption })),
      linkedInUrl: document.getElementById('pe-linkedin').value,
      content: getPostEditorText(),
      published: document.getElementById('pe-published').checked,
    };

    const shareLinkedIn = document.getElementById('pe-share-linkedin').checked;
    const shareInstagram = document.getElementById('pe-share-instagram').checked;

    const statusEl = document.getElementById('post-status');
    const url = id ? `/api/admin/posts/${id}` : '/api/admin/posts';
    const method = id ? 'PUT' : 'POST';

    const res = await fetch(url, { method, headers: headers(), body: JSON.stringify(data) });
    if (res.ok) {
      statusEl.textContent = '✓ Post saved';
      statusEl.className = 'status-msg success';

      // The saved post's id. Publishing to LinkedIn is ASYNCHRONOUS -- the
      // route below only enqueues a job -- so the LinkedIn URL does not exist
      // yet and cannot be written into `data.linkedInUrl` here. Handing the id
      // to the scheduler is what lets the publish worker come back and fill it
      // in once the post really exists. Discarding it, which is what this used
      // to do, is why a cross-posted blog entry never linked to its LinkedIn
      // twin.
      let savedPostId = id;
      // The save response carries the field paths the public copy will lose.
      // It is read here, from the same body that yields the id, rather than in
      // a second request -- there is no second request to make.
      try {
        const saved = await res.json();
        if (saved && saved.id) savedPostId = saved.id;
        showPublicScrubWarning(saved && saved.publicScrubWarnings, { targetId: 'post-scrub-warning', clearWhenClean: true });
      } catch {}

      // Cross-post to social platforms
      const platforms = [];
      if (shareLinkedIn) platforms.push('linkedin');
      if (shareInstagram) platforms.push('instagram');
      if (platforms.length > 0) {
        // LinkedIn has no title field: the header is the first line of the
        // text, so the blog title is composed into exactly that position.
        const socialText = window.linkedinFormatter
          ? window.linkedinFormatter.composeLinkedInPost({ title: data.title, content: data.content })
          : (data.title + (data.content ? '\n\n' + data.content : '')).trim();
        try {
          const socialRes = await fetch('/social/api/posts', {
            method: 'POST',
            headers: headers(),
            body: JSON.stringify({
              content: socialText,
              platforms,
              // The COVER only. The inline gallery is deliberately absent: a
              // LinkedIn post carries one picture, and the whole point of the
              // gallery being site-only is that this payload is unchanged by
              // it. Adding data.gallery here would break the compatibility the
              // feature was built to preserve.
              mediaUrls: data.image ? [data.image] : [],
              title: data.title,
              linkedInUrl: data.linkedInUrl,
              blogPostId: savedPostId,
            }),
          });
          const socialPost = await socialRes.json();
          if (!socialRes.ok) throw new Error(socialPost.error || 'Social scheduling was not confirmed');
          if (socialPost.id) {
            const scheduled = await fetch(`/social/api/posts/${socialPost.id}/publish-now`, { method: 'POST', headers: headers() });
            const receipt = await scheduled.json();
            if (!scheduled.ok) throw new Error(receipt.error || 'Social publishing was not queued');
            statusEl.textContent = '✓ Post saved; social publishing queued for ' + platforms.join(', ') + ' (not yet confirmed)';
          } else {
            throw new Error('Social scheduling returned no post identity');
          }
        } catch (e) {
          statusEl.textContent = 'Post saved; social share not confirmed: ' + e.message;
        }
      }

      document.getElementById('post-editor').classList.add('hidden');
      loadPosts();
      loadDashboard();
    } else {
      // Surface the server's reason. A generic "Failed to save" for a refused
      // cover would leave the author guessing, which is barely better than the
      // silent blanking this replaced.
      let reason = '';
      try { reason = ((await res.json()) || {}).error || ''; } catch {}
      statusEl.textContent = reason ? '✕ ' + reason : '✕ Failed to save';
      statusEl.className = 'status-msg error';
      setTimeout(() => { statusEl.textContent = ''; }, 6000);
      return;
    }
    setTimeout(() => { statusEl.textContent = ''; }, 3000);
  });

  // ---- SETTINGS ----
  function createAdminHelp(label, content) {
    const help = document.createElement('details');
    help.className = 'report-field-help';
    const summary = document.createElement('summary');
    summary.setAttribute('aria-label', 'Help: ' + label);
    summary.textContent = 'i';
    const body = document.createElement('div');
    body.append(content);
    help.append(summary, body);
    return help;
  }

  function initAdminHelp(root = document) {
    root.querySelectorAll('.report-field-help').forEach(help => {
      help.querySelector('summary').textContent = 'i';
      if (help.dataset.helpReady) return;
      help.dataset.helpReady = 'true';
      const label = help.previousElementSibling;
      if (label?.matches('label, h3, h4')) {
        const heading = document.createElement('div');
        heading.className = 'admin-field-heading';
        label.before(heading);
        heading.append(label, help);
      }
      help.addEventListener('toggle', () => {
        if (!help.open) return;
        const body = help.querySelector('div');
        const rect = help.getBoundingClientRect();
        const scale = rect.width / help.offsetWidth;
        if (!scale) return;
        const width = body.getBoundingClientRect().width;
        const left = Math.max(24, Math.min(rect.right - width, window.innerWidth - width - 24));
        body.style.left = `${(left - rect.left) / scale}px`;
        body.style.right = 'auto';
      });
      let openedByHover = false;
      let closeTimer;
      help.addEventListener('pointerenter', event => {
        clearTimeout(closeTimer);
        if (event.pointerType === 'mouse' && !help.open) {
          help.open = true;
          openedByHover = true;
        }
      });
      help.addEventListener('pointerleave', () => {
        closeTimer = setTimeout(() => {
          if (openedByHover && !help.matches(':hover, :focus-within')) {
            help.open = false;
            openedByHover = false;
          }
        }, 180);
      });
      help.querySelector('summary').addEventListener('click', event => {
        if (openedByHover) {
          event.preventDefault();
          openedByHover = false;
        }
      });
      help.addEventListener('keydown', event => {
        if (event.key === 'Escape') {
          help.open = false;
          openedByHover = false;
          help.querySelector('summary').focus();
        }
      });
    });
  }

  function compactAdminHelp(root) {
    root.querySelectorAll('p.block-desc, small.form-hint, p.form-hint').forEach(copy => {
      if (copy.id || copy.hasAttribute('role') || copy.hasAttribute('aria-live')
        || copy.matches('.block-warn') || copy.closest('details, [role="status"], [role="alert"]')
        || copy.querySelector('input, select, textarea, button')) return;
      const group = copy.closest('.form-group, section, fieldset, .content-block');
      const heading = group?.querySelector('label, h3, h4, legend');
      if (!heading) return;
      const existingToggle = heading.querySelector('.admin-help-button[aria-controls]');
      if (existingToggle) {
        document.getElementById(existingToggle.getAttribute('aria-controls')).prepend(copy);
        return;
      }
      let help = heading.nextElementSibling?.matches('.report-field-help')
        ? heading.nextElementSibling : heading.parentElement.querySelector(':scope > .report-field-help');
      if (!help) {
        help = createAdminHelp(heading.textContent.trim(), document.createElement('div'));
        heading.after(help);
      }
      help.querySelector('div').append(copy);
    });
  }

  function decorateAdminAction(button) {
    if (Object.hasOwn(button.dataset, 'keepLabel')) return;
    if (button.querySelector('svg:not(.admin-action-icon)')) return;
    const text = button.textContent.trim();
    const label = text.replace(/^[^\p{L}\p{N}]+/u, '').trim()
      || button.getAttribute('aria-label') || button.title;
    if (!label) return;
    // Keep contextual names (for example "Remove <track>") supplied by owners.
    if (!button.dataset.adminActionLabel) {
      button.dataset.adminActionName = button.getAttribute('aria-label') || '';
    }
    if (button.dataset.adminActionLabel === label && button.querySelector('.admin-action-icon')) return;
    button.dataset.adminActionLabel = label;
    button.setAttribute('aria-label', button.dataset.adminActionName || label);
    button.title = button.getAttribute('aria-label');
    button.dataset.tooltip = button.title;
    const icons = [
      [/^(confirm|apply)\b/i, 'm5 12 4 4L19 6'],
      [/^use (selected|image)\b/i, 'M5 12l4 4L19 6'],
      [/^(sav|update credentials\b)/i, 'M5 3h12l4 4v14H3V3h2Zm2 0v6h10V3M7 21v-8h10v8'],
      [/^(remov|delet|clear|revok|disconnect|uninstall)/i, 'M4 7h16M9 7V4h6v3M6 7l1 14h10l1-14M10 11v6m4-6v6'],
      [/^(cancel|close|hide)\b/i, 'm6 6 12 12M6 18 18 6'],
      [/^disable\b/i, 'M9 5v14m6-14v14'],
      [/^(add\b|new\b|creat|generat|set up\b)/i, 'M12 4v16M4 12h16'],
      [/^(install|download)\b/i, 'M12 3v12m-5-5 5 5 5-5M4 16v4h16v-4'],
      [/^(details|information|help)\b/i, 'M12 11v6m0-10v.01M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0'],
      [/^move\b.*\bup$/i, 'M12 19V5m-7 6 7-7 7 7'],
      [/^move\b.*\bdown$/i, 'M12 5v14m7-6-7 7-7-7'],
      [/^unpublish\b/i, 'M12 5v14m7-7-7 7-7-7'],
      [/^publish\b/i, 'M12 16V4m-5 5 5-5 5 5M5 20h14'],
      [/^edit\b/i, 'M12 20h9M16.5 3.5a2.1 2.1 0 0 1 3 3L8 18l-4 1 1-4Z'],
      [/^(prev|previous|back)\b/i, 'm14 5-7 7 7 7'],
      [/^(next|continue)\b/i, 'm10 5 7 7-7 7'],
      [/^(connect|pair|sign in|link|reauthenticate)\b/i, 'M10 13a5 5 0 0 0 7 0l3-3a5 5 0 0 0-7-7l-2 2M14 11a5 5 0 0 0-7 0l-3 3a5 5 0 0 0 7 7l2-2'],
      [/^upload\b/i, 'M12 16V3m-5 5 5-5 5 5M4 16v5h16v-5'],
      [/^copy\b/i, 'M9 9h12v12H9zM15 9V3H3v12h6'],
      [/^(test|check|validat)/i, 'm5 12 4 4L19 6'],
      [/^(preview|show|read|view)\b/i, 'M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12Zm7 0a3 3 0 1 0 6 0 3 3 0 1 0-6 0'],
      [/^(run|enable|use my)\b/i, 'm8 4 12 8-12 8Z'],
      [/^(configure|settings|preferences)\b/i, 'M4 7h10m4 0h2M4 17h2m4 0h10M14 4v6M10 14v6'],
      [/^(refresh|reload|load|rebuild|reconcil|retry|reset|updat)/i, 'M20 7v5h-5M4 17v-5h5M6 6a8 8 0 0 1 13 3M5 15a8 8 0 0 0 13 3'],
    ];
    const path = icons.find(([pattern]) => pattern.test(label))?.[1];
    button.querySelector('.admin-action-icon')?.remove();
    if (!path) {
      button.classList.remove('module-icon-button', 'admin-icon-action');
      return;
    }
    button.classList.add('module-icon-button', 'admin-icon-action');
    const icon = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    icon.classList.add('admin-action-icon');
    for (const [name, value] of Object.entries({ viewBox: '0 0 24 24', fill: 'none',
      stroke: 'currentColor', 'stroke-width': '1.8', 'stroke-linecap': 'round',
      'stroke-linejoin': 'round', 'aria-hidden': 'true', focusable: 'false' })) icon.setAttribute(name, value);
    const shape = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    shape.setAttribute('d', path);
    icon.append(shape);
    button.append(icon);
  }

  function initAdminActions(root) {
    const decorate = node => {
      if (node.nodeType !== 1) return;
      if (node.matches('button.btn, a.btn')) decorateAdminAction(node);
      node.querySelectorAll('button.btn, a.btn').forEach(decorateAdminAction);
    };
    decorate(root);
    // Other Admin modules and async receipts replace button text or add rows.
    new MutationObserver(records => {
      const buttons = new Set();
      for (const record of records) {
        const element = record.target.nodeType === 1 ? record.target : record.target.parentElement;
        const button = element?.closest('button.btn, a.btn');
        if (button) buttons.add(button);
        for (const node of record.addedNodes) decorate(node);
      }
      buttons.forEach(decorateAdminAction);
    }).observe(root, { subtree: true, childList: true, characterData: true });
  }

  function compactWidgetHelp(root) {
    const targets = new Map();
    root.querySelectorAll('p.block-desc, small.form-hint, p.form-hint').forEach(copy => {
      if (copy.getAttribute('role') || (copy.id && copy.id !== 'widget-github-token-help')) return;
      const group = copy.closest('.form-group, fieldset');
      const label = group?.querySelector('label');
      const target = label || root;
      let body = targets.get(target);
      if (!body) {
        body = document.createElement('div');
        targets.set(target, body);
      }
      body.append(copy);
    });
    targets.forEach((body, target) => {
      const help = createAdminHelp(target === root ? 'Widget setup' : target.textContent.trim(), body);
      if (target === root) {
        const heading = document.createElement('h4');
        heading.textContent = 'Connection & limits';
        root.prepend(heading, help);
      } else target.after(help);
    });
    initAdminHelp(root);
  }

  async function homeAutomationRequest(path = '', method = 'GET', body) {
    if (method !== 'GET' && !csrfToken) await fetchCsrf();
    const response = await fetch('/api/admin/home-automation' + path, {
      method, headers: headers(), cache: 'no-store', credentials: 'same-origin',
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || 'Home Automation request failed');
    return data;
  }

  function showHomeAutomation(data) {
    const host = document.getElementById('home-automation-provider-status');
    const connection = data.connection;
    const groups = connection.groups || {};
    const coverage = connection.coverage || {};
    const icons = {
      home: 'M3 10.5 12 3l9 7.5M5 9v11h14V9M9 20v-6h6v6',
      lights: 'M9 18h6M10 21h4M8 14c-1.2-1.1-2-2.7-2-4a6 6 0 0 1 12 0c0 1.3-.8 2.9-2 4-.7.7-1 1.4-1 2H9c0-.6-.3-1.3-1-2Z',
      energy: 'M13 2 5 13h6l-1 9 9-12h-6l1-8Z',
      vehicles: 'M5 16v2M19 16v2M4 13l1.5-5h13L20 13v3H4v-3ZM4 13h16M7 16h.01M17 16h.01',
      security: 'M12 3 20 6v5c0 5-3 8-8 10-5-2-8-5-8-10V6l8-3ZM9 12l2 2 4-4',
      cameras: 'M3 7h12v10H3zM15 10l5-3v10l-5-3',
      environment: 'M12 3c4 3 6 6 6 10a6 6 0 0 1-12 0c0-4 2-7 6-10ZM9 15c.4 1.2 1.4 2 3 2',
    };
    const labels = { home: 'Home', lights: 'Lights', energy: 'Energy', car: 'Car',
      security: 'Security', cameras: 'Cameras', environment: 'Environment' };
    const states = {
      ready: ['Ready', 'ready'], partial: ['Partial', 'partial'],
      unavailable: ['Unavailable', 'unavailable'], unverified: ['Not verified', 'unverified'],
      disabled: ['Disabled', 'unverified'], 'not-configured': ['Not configured', 'unverified'],
      legacy: ['Legacy', 'unverified'], reported: ['Reported', 'unverified'],
    };
    function element(tag, className, value) {
      const node = document.createElement(tag);
      if (className) node.className = className;
      if (value !== undefined) node.textContent = value;
      return node;
    }
    function icon(name) {
      const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      svg.setAttribute('viewBox', '0 0 24 24');
      svg.setAttribute('fill', 'none');
      svg.setAttribute('stroke', 'currentColor');
      svg.setAttribute('stroke-width', '1.7');
      svg.setAttribute('stroke-linecap', 'round');
      svg.setAttribute('stroke-linejoin', 'round');
      svg.setAttribute('aria-hidden', 'true');
      const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      path.setAttribute('d', Object.hasOwn(icons, name) ? icons[name] : icons.home);
      svg.append(path);
      return svg;
    }
    function label(name) {
      return Object.hasOwn(labels, name) ? labels[name]
        : name.replace(/[-_]/g, ' ').replace(/^./, char => char.toUpperCase());
    }
    function coverageText(group) {
      const item = coverage[group];
      if (Number.isSafeInteger(item?.available) && item.available >= 0
          && Number.isSafeInteger(item.total) && item.total >= 0) {
        return `${item.available} / ${item.total} sources available`;
      }
      if (Number.isSafeInteger(groups[group]) && groups[group] >= 0) {
        return `${groups[group]} exposed sources`;
      }
      return 'No source count available';
    }
    const summary = element('div', 'home-automation-summary');
    const connectionCard = element('div', 'home-automation-connection');
    const heading = element('div', 'home-automation-connection-heading');
    const brand = element('span', 'home-automation-icon');
    brand.append(icon('home'));
    const title = element('div', 'home-automation-connection-title');
    title.append(element('strong', '', 'Home Assistant'), element('span', '', 'Companion connection'));
    const connectionLabel = connection.connected ? 'Connected' : !connection.configured
      ? 'Not paired' : connection.error ? 'Unavailable' : 'Not verified';
    const badge = element('span', `home-automation-state ${connection.connected ? 'is-ready' : 'is-unverified'}`,
      connectionLabel);
    heading.append(brand, title, badge);
    connectionCard.append(heading);
    if (!connection.connected && connection.error) {
      connectionCard.append(element('p', 'home-automation-detail', connection.error));
    }
    const meta = element('dl', 'home-automation-meta');
    const updated = connection.lastSuccessfulUpdate;
    const date = updated ? new Date(updated) : null;
    const updateLabel = date && !Number.isNaN(date.getTime()) ? date.toLocaleString() : updated || 'Not yet received';
    for (const [name, value] of [['Companion version', connection.companionVersion || 'Not available'],
      ['Last successful update', updateLabel]]) {
      const item = element('div');
      item.append(element('dt', '', name), element('dd', '', value));
      meta.append(item);
    }
    connectionCard.append(meta);
    summary.append(connectionCard);
    const grid = element('div', 'home-automation-domains');
    const domains = [['home', 'home'], ['lights', 'lights'], ['energy', 'energy'],
      ['car', 'vehicles'], ['security', 'security'], ['cameras', null]];
    const knownGroups = new Set(domains.map(([, group]) => group));
    for (const group of new Set([...Object.keys(groups), ...Object.keys(coverage)])) {
      if (!knownGroups.has(group)) domains.push([group, group]);
    }
    for (const [name, group] of domains) {
      const state = Object.hasOwn(data.readiness, name) ? data.readiness[name] : 'reported';
      const [stateLabel, stateClass] = Object.hasOwn(states, state)
        ? states[state] : [String(state || 'Unknown'), 'unverified'];
      const card = element('div', 'home-automation-domain');
      const top = element('div', 'home-automation-domain-top');
      const graphic = element('span', 'home-automation-icon');
      graphic.append(icon(group || name));
      top.append(graphic, element('span', `home-automation-state is-${stateClass}`, stateLabel));
      card.append(top, element('strong', 'home-automation-domain-name', label(name)),
        element('span', 'home-automation-domain-detail', group ? coverageText(group)
          : data.cameras.description || data.cameras.status || 'Native Protect status unavailable'));
      grid.append(card);
    }
    summary.append(grid);
    const incomplete = Object.entries(coverage).filter(([, item]) => item?.complete === false);
    if (incomplete.length) {
      const warning = element('p', 'home-automation-warning',
        `Some selections need attention: ${incomplete.map(([name]) => label(name === 'vehicles' ? 'car' : name)).join(', ')}. Review exposed selections in Home Assistant.`);
      summary.append(warning);
    }
    host.replaceChildren(summary);
    document.getElementById('home-automation-provider').value = data.provider;
    document.getElementById('home-automation-pair').disabled = connection.configured;
    document.getElementById('home-automation-disconnect').disabled = !connection.configured;
    const link = document.getElementById('home-automation-reconfigure');
    link.hidden = !connection.reconfigureUrl;
    if (connection.reconfigureUrl) link.href = connection.reconfigureUrl;
    else link.removeAttribute('href');
  }

  async function loadHomeAutomation() {
    const message = document.getElementById('home-automation-connection-message');
    try { showHomeAutomation(await homeAutomationRequest()); }
    catch (error) { message.textContent = error.message; }
  }
  for (const [id, path, method, body] of [
    ['home-automation-pair', '/pair', 'POST', () => ({
      url: document.getElementById('home-automation-url').value.trim(),
      code: document.getElementById('home-automation-pair-code').value.trim(),
    })],
    ['home-automation-refresh', '/refresh', 'POST', () => ({})],
    ['home-automation-provider-save', '/provider', 'PUT', () => ({ provider: document.getElementById('home-automation-provider').value })],
    ['home-automation-disconnect', '/pair', 'DELETE', () => ({})],
  ]) {
    document.getElementById(id).addEventListener('click', async event => {
      if (id === 'home-automation-disconnect' && !window.confirm('Revoke the ATHENA Companion pairing? Existing legacy mappings and OpenClaw access are retained.')) return;
      const button = event.currentTarget;
      button.disabled = true;
      const message = document.getElementById('home-automation-connection-message');
      message.textContent = 'Working...';
      try {
        showHomeAutomation(await homeAutomationRequest(path, method, body()));
        message.textContent = 'Home Automation configuration updated.';
      } catch (error) { message.textContent = error.message; }
      finally {
        document.getElementById('home-automation-pair-code').value = '';
        button.disabled = false;
        await loadHomeAutomation();
      }
    });
  }

  let widgetsLoaded = false;
  async function loadWidgets() {
    const list = document.getElementById('widgets-list');
    const homeList = document.getElementById('home-automation-widgets-list');
    if (!list) return;
    const saveButton = document.getElementById('save-widgets-btn');
    widgetsLoaded = false;
    saveButton.disabled = true;
    document.getElementById('save-home-automation-btn').disabled = true;
    try {
      const response = await fetch('/api/admin/frost/widgets', {
        cache: 'no-store',
        credentials: 'same-origin',
        headers: headers(),
      });
      if (!response.ok) {
        const failure = await response.json().catch(() => ({}));
        throw new Error(failure.error || `HTTP ${response.status}`);
      }
      const data = await response.json();
      if (!Array.isArray(data.enabled) || !Array.isArray(data.catalog)) {
        throw new Error('Invalid widget catalogue response');
      }
      const enabled = new Set(Array.isArray(data.enabled) ? data.enabled : []);
      const catalog = Array.isArray(data.catalog) ? data.catalog : [];
      list.replaceChildren();
      homeList.replaceChildren();
      const table = document.createElement('table');
      table.className = 'widget-admin-table';
      const caption = document.createElement('caption');
      caption.textContent = 'Widget availability and setup';
      const tableHead = document.createElement('thead');
      tableHead.innerHTML = '<tr><th scope="col">Enabled</th><th scope="col">Widget</th><th scope="col">Configuration</th></tr>';
      const tableBody = document.createElement('tbody');
      table.append(caption, tableHead, tableBody);
      list.append(table);
      const homeTable = table.cloneNode(true);
      homeTable.querySelector('caption').textContent = 'Home Automation widgets and connections';
      const homeTableBody = homeTable.querySelector('tbody');
      homeList.append(homeTable);
      const homeWidgets = productModuleDefinitions.find(module => module.id === 'home-automation')?.widgets || [];
      for (const item of catalog) {
        const row = document.createElement('tr');
        const enabledCell = document.createElement('td');
        const checkbox = document.createElement('input');
        checkbox.type = 'checkbox';
        checkbox.checked = enabled.has(item.id);
        checkbox.dataset.widgetId = item.id;
        enabledCell.append(checkbox);
        const copy = document.createElement('th');
        copy.setAttribute('scope', 'row');
        const heading = document.createElement('div');
        heading.className = 'admin-field-heading';
        const title = document.createElement('strong');
        title.id = `widget-${item.id}-title`;
        title.textContent = item.title || item.id;
        checkbox.setAttribute('aria-labelledby', title.id);
        const description = document.createElement('span');
        description.textContent = item.description || '';
        heading.append(title, createAdminHelp(item.title || item.id, description));
        copy.append(heading);
        const configuration = document.createElement('td');
        const settingsTemplate = document.getElementById(`widget-${item.id}-settings-template`);
        if (moduleInstalled('communication') && ['calendar', 'microsoft-todo', 'calls', 'agent-nexus'].includes(item.id)) {
          const link = document.createElement('a');
          link.href = '#integrations/communication';
          link.textContent = 'Communication setup';
          configuration.append(link);
        } else if (settingsTemplate) {
          const setup = document.createElement('details');
          setup.className = 'widget-admin-setup';
          const summary = document.createElement('summary');
          summary.textContent = 'Setup';
          summary.setAttribute('aria-label', 'Setup: ' + (item.title || item.id));
          const fields = document.createElement('div');
          fields.append(settingsTemplate.content.cloneNode(true));
          compactWidgetHelp(fields);
          setup.append(summary, fields);
          configuration.append(setup);
        } else {
          configuration.textContent = '—';
          configuration.setAttribute('aria-label', 'No setup required');
        }
        row.append(enabledCell, copy, configuration);
        (homeWidgets.includes(item.id) ? homeTableBody : tableBody).appendChild(row);
      }
      if (!catalog.length) {
        list.innerHTML = '<p class="block-desc">No widgets are registered.</p>';
      }
      initAdminHelp(list);
      initAdminHelp(homeList);
      const settings = data.settings || {};
      const { mountMicrosoftTodoAdmin } = await import('/js/frost/microsoftTodoAdmin.js?v=2');
      mountMicrosoftTodoAdmin(list, async refresh => {
        if (refresh || !csrfToken) await fetchCsrf();
        return headers();
      });
      const { mountNavigatorAdmin } = await import('/js/frost/navigatorAdmin.js?v=7');
      mountNavigatorAdmin(list, async refresh => {
        if (refresh || !csrfToken) await fetchCsrf();
        return headers();
      });
      const { mountInfrastructureAdmin } = await import('/js/frost/infrastructureAdmin.js?v=3');
      await mountInfrastructureAdmin(document.getElementById('widget-infrastructure-setup'), async () => {
        if (!csrfToken) await fetchCsrf();
        return headers();
      });
      const setValue = (id, value) => {
        const input = document.getElementById(id);
        if (input) input.value = value == null ? '' : value;
      };
      setValue('widget-home-assistant-url',
        typeof settings.homeAssistantUrl === 'string' ? settings.homeAssistantUrl : '');
      setValue('widget-home-assistant-mapping', JSON.stringify(settings.homeAssistantMapping || {}, null, 2));
      const { vehicleMapping = {}, ...sharedControlSettings } = settings.controlWidgets || {};
      setValue('widget-control-settings', JSON.stringify(sharedControlSettings, null, 2));
      setValue('widget-vehicle-mapping', JSON.stringify(vehicleMapping, null, 2));
      setValue('widget-home-assistant-mcp-url', '');
      setValue('widget-home-assistant-mcp-token', '');
      setValue('widget-weather-location', settings.weatherLocation || '');
      setValue('widget-weather-latitude', settings.weatherLatitude ?? '');
      setValue('widget-weather-longitude', settings.weatherLongitude ?? '');
      setValue('widget-weather-timezone', settings.weatherTimezone || 'Etc/UTC');
      setValue('widget-weather-refresh', settings.weatherRefreshMinutes || '30');
      const homeAssistantMcpUrl = document.getElementById('widget-home-assistant-mcp-url');
      if (homeAssistantMcpUrl) {
        homeAssistantMcpUrl.placeholder = settings.homeAssistantMcpUrlConfigured ? 'Dedicated override configured' : 'No dedicated override';
      }
      const homeAssistantMcpToken = document.getElementById('widget-home-assistant-mcp-token');
      if (homeAssistantMcpToken) {
        homeAssistantMcpToken.placeholder = settings.homeAssistantMcpTokenConfigured ? 'Dedicated token configured' : 'No dedicated token';
      }
      const clearHomeAssistantMcpUrl = document.getElementById('widget-home-assistant-mcp-url-clear');
      if (clearHomeAssistantMcpUrl) clearHomeAssistantMcpUrl.checked = false;
      const clearHomeAssistantMcpToken = document.getElementById('widget-home-assistant-mcp-token-clear');
      if (clearHomeAssistantMcpToken) clearHomeAssistantMcpToken.checked = false;
      widgetsLoaded = true;
      saveButton.disabled = false;
      document.getElementById('save-home-automation-btn').disabled = !productModuleStates['home-automation']?.enabled;
    } catch (error) {
      list.innerHTML = '<p class="status-msg error">Unable to load the widget catalogue.</p>';
      homeList.textContent = 'Unable to load Home Automation settings: ' + error.message;
    }
  }

  async function saveWidgets(event) {
    const button = event.currentTarget;
    const home = button.id === 'save-home-automation-btn';
    const statusEl = document.getElementById(home
      ? 'home-automation-widgets-status' : 'widgets-status');
    if (!widgetsLoaded) {
      statusEl.textContent = 'Load the widget catalogue before saving. Reopen Widgets to retry.';
      statusEl.className = 'status-msg error';
      return;
    }
    const enabled = Array.from(document.querySelectorAll(
      `${home ? '#home-automation-widgets-list' : '#widgets-list'} [data-widget-id]:checked`))
      .map(input => input.dataset.widgetId);
    button.disabled = true;
    statusEl.textContent = 'Saving…';
    statusEl.className = 'status-msg';
    try {
      const body = { enabled, scope: home ? 'home-automation' : 'widgets' };
      if (home) {
        Object.assign(body, {
          homeAssistantUrl: document.getElementById('widget-home-assistant-url').value.trim(),
          homeAssistantMapping: JSON.parse(document.getElementById('widget-home-assistant-mapping').value || '{}'),
          homeAssistantMcpUrl: document.getElementById('widget-home-assistant-mcp-url').value.trim(),
          homeAssistantMcpToken: document.getElementById('widget-home-assistant-mcp-token').value.trim(),
          clearHomeAssistantMcpUrl: document.getElementById('widget-home-assistant-mcp-url-clear').checked,
          clearHomeAssistantMcpToken: document.getElementById('widget-home-assistant-mcp-token-clear').checked,
          controlWidgets: { vehicleMapping: JSON.parse(document.getElementById('widget-vehicle-mapping').value || '{}') },
        });
      } else {
        Object.assign(body, {
          controlWidgets: JSON.parse(document.getElementById('widget-control-settings').value || '{}'),
          weatherLocation: document.getElementById('widget-weather-location').value.trim(),
          weatherLatitude: document.getElementById('widget-weather-latitude').value.trim(),
          weatherLongitude: document.getElementById('widget-weather-longitude').value.trim(),
          weatherTimezone: document.getElementById('widget-weather-timezone').value.trim(),
          weatherRefreshMinutes: document.getElementById('widget-weather-refresh').value.trim(),
        });
      }
      const response = await fetch('/api/admin/frost/widgets', {
        method: 'PUT',
        credentials: 'same-origin',
        headers: headers(),
        body: JSON.stringify(body),
      });
      if (!response.ok) {
        const failure = await response.json().catch(() => ({}));
        throw new Error(failure.error || `HTTP ${response.status}`);
      }
      statusEl.textContent = '✓ Widget catalogue saved';
      statusEl.className = 'status-msg success';
      await loadWidgets();
    } catch (error) {
      statusEl.textContent = `✕ ${error.message || 'Failed to save widgets. Check the values and try again.'}`;
      statusEl.className = 'status-msg error';
    } finally {
      button.disabled = !widgetsLoaded;
      setTimeout(() => { statusEl.textContent = ''; }, 4000);
    }
  }
  document.getElementById('save-widgets-btn').addEventListener('click', saveWidgets);
  document.getElementById('save-home-automation-btn').addEventListener('click', saveWidgets);

  document.querySelectorAll('.sidebar-link[data-panel="widgets"]').forEach(link => {
    link.addEventListener('click', loadWidgets);
  });

  async function loadSettings() {
    const [response, configResponse] = await Promise.all([
      fetch('/api/admin/settings', { headers: headers() }),
      fetch('/api/ai/config', { headers: headers(), cache: 'no-store' }),
    ]);
    if (!response.ok) throw new Error(`Could not load settings (${response.status})`);
    if (!configResponse.ok) throw new Error(`Could not load the effective AI configuration (${configResponse.status})`);
    const [settings, config] = await Promise.all([response.json(), configResponse.json()]);
    if (typeof config.backgroundTasksEnabled !== 'boolean') {
      throw new Error('The server did not report the effective Background Tasks setting');
    }
    const timeSettings = window.SNFXTime.configure(settings);
    const timezone = document.getElementById('set-timezone');
    const zones = [...new Set(['UTC', timeSettings.siteTimeZone, ...Intl.supportedValuesOf('timeZone')])].sort();
    timezone.replaceChildren(...zones.map(zone => {
      const option = document.createElement('option');
      option.value = zone;
      option.textContent = zone.replace(/_/g, ' ');
      return option;
    }));
    timezone.value = timeSettings.siteTimeZone;
    document.getElementById('set-time-format').value = timeSettings.siteTimeFormat;
    document.getElementById('set-accent').value = settings.accentColor || '#6c63ff';

    // Feature defaults
    const defaults = settings.defaults || { jellyfish: true, bubbles: false, theme: 'dark', music: 'off' };
    document.getElementById('set-default-jellyfish').value = defaults.jellyfish ? 'on' : 'off';
    document.getElementById('set-default-bubbles').value = defaults.bubbles ? 'on' : 'off';
    document.getElementById('set-default-snowflakes').value = defaults.snowflakes ? 'on' : 'off';
    document.getElementById('set-default-coderain').value = defaults.coderain ? 'on' : 'off';

    document.getElementById('set-default-frost-mic').value =
      defaults.frostMicEnabled === true ? 'on' : 'off';
    document.getElementById('set-background-tasks').checked = config.backgroundTasksEnabled;
  }

  document.getElementById('save-background-tasks-btn').addEventListener('click', async () => {
    const statusEl = document.getElementById('background-tasks-status');
    const enabled = document.getElementById('set-background-tasks').checked;
    statusEl.textContent = 'Saving...';
    try {
      const response = await fetch('/api/admin/settings', {
        method: 'PUT',
        headers: headers(),
        body: JSON.stringify({ frost: { backgroundTasks: enabled } }),
      });
      const result = await response.json();
      if (!response.ok || result.success !== true || result.ignored?.length) {
        throw new Error(result.error || 'Background Tasks setting was not saved');
      }
      const readback = await fetch('/api/ai/config', { headers: headers(), cache: 'no-store' });
      if (!readback.ok) throw new Error('Setting saved, but its effective value could not be confirmed');
      const config = await readback.json();
      if (config.backgroundTasksEnabled !== enabled) {
        throw new Error('Saved Background Tasks value did not match the effective setting');
      }
      statusEl.textContent = 'Background Tasks ' + (enabled ? 'enabled.' : 'disabled.');
      statusEl.className = 'status-msg success';
    } catch (error) {
      statusEl.textContent = error.message || 'Background Tasks setting could not be confirmed';
      statusEl.className = 'status-msg error';
    }
  });

  // ---- INFRASTRUCTURE / SYSTEMS LINK EDITOR ----
  //
  // This used to be its own admin panel, saving to settings.infraLinks. The
  // links are page content -- they are the cards the Systems section paints --
  // so both the editor and the data moved into the content editor: the rows
  // below now render inside the `infra` section's block and save with it.
  //
  // The drag-to-reorder, remove and add behaviour is unchanged; only the
  // container is now per-section rather than the single page-wide #infra-editor.
  let infraDragSrcRow = null;

  function renderInfraEditor(containerId, links) {
    const container = document.getElementById(containerId);
    if (!container) return;
    container.innerHTML = links.map((link, i) => `
      <div class="infra-row" draggable="true" data-idx="${i}">
        <span class="infra-drag-handle" title="Drag to reorder">⠿</span>
        <input type="text" value="${escapeHtml(link.icon || '')}" placeholder="🔗" data-field="icon" class="infra-input-icon" />
        <input type="text" value="${escapeHtml(link.name || '')}" placeholder="Name" data-field="name" />
        <input type="text" value="${escapeHtml(link.url || '')}" placeholder="https://..." data-field="url" />
        <button type="button" class="infra-remove-btn" title="Remove">✕</button>
      </div>
    `).join('');

    container.querySelectorAll('.infra-row').forEach(row => wireInfraRow(row, containerId));
  }

  function wireInfraRow(row, containerId) {
    row.addEventListener('dragstart', infraDragStart);
    row.addEventListener('dragover', infraDragOver);
    row.addEventListener('dragenter', infraDragEnter);
    row.addEventListener('dragleave', infraDragLeave);
    row.addEventListener('drop', infraDrop);
    row.addEventListener('dragend', infraDragEnd);
    row.querySelector('.infra-remove-btn').addEventListener('click', () => {
      row.remove();
      reindexInfraRows(containerId);
    });
  }

  // The rows as a links array, in the order they are on screen.
  function getInfraLinkRows(containerId) {
    const container = document.getElementById(containerId);
    if (!container) return [];
    const links = [];
    container.querySelectorAll('.infra-row').forEach(row => {
      const icon = row.querySelector('[data-field="icon"]').value;
      const name = row.querySelector('[data-field="name"]').value;
      const url = row.querySelector('[data-field="url"]').value;
      if (name || url) links.push({ icon, name, url });
    });
    return links;
  }

  function reindexInfraRows(containerId) {
    const container = document.getElementById(containerId);
    if (!container) return;
    container.querySelectorAll('.infra-row').forEach((row, i) => {
      row.dataset.idx = i;
    });
  }

  function infraDragStart(e) {
    infraDragSrcRow = this;
    this.classList.add('infra-row--dragging');
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', this.dataset.idx);
  }
  function infraDragOver(e) { e.preventDefault(); e.dataTransfer.dropEffect = 'move'; }
  function infraDragEnter(e) {
    e.preventDefault();
    const row = e.currentTarget;
    if (row !== infraDragSrcRow) row.classList.add('infra-row--over');
  }
  function infraDragLeave(e) { e.currentTarget.classList.remove('infra-row--over'); }
  function infraDrop(e) {
    e.stopPropagation();
    const target = e.currentTarget;
    target.classList.remove('infra-row--over');
    if (infraDragSrcRow && infraDragSrcRow !== target) {
      const container = target.parentElement;
      // A drag between two different sections' editors would reparent a row
      // into a list it was never part of; there is only ever one infra section,
      // but refusing costs a line and a silent cross-list move would not be
      // obvious from the DOM afterwards.
      if (infraDragSrcRow.parentElement !== container) return;
      const rows = [...container.querySelectorAll('.infra-row')];
      const srcIdx = rows.indexOf(infraDragSrcRow);
      const tgtIdx = rows.indexOf(target);
      if (srcIdx < tgtIdx) {
        container.insertBefore(infraDragSrcRow, target.nextSibling);
      } else {
        container.insertBefore(infraDragSrcRow, target);
      }
      reindexInfraRows(container.id);
    }
  }
  function infraDragEnd() {
    document.querySelectorAll('.infra-row').forEach(r => {
      r.classList.remove('infra-row--dragging', 'infra-row--over');
    });
    infraDragSrcRow = null;
  }

  window.addInfraRow = function(containerId) {
    const container = document.getElementById(containerId);
    if (!container) return;
    const div = document.createElement('div');
    div.className = 'infra-row';
    div.draggable = true;
    div.dataset.idx = container.querySelectorAll('.infra-row').length;
    div.innerHTML = `
      <span class="infra-drag-handle" title="Drag to reorder">⠿</span>
      <input type="text" value="" placeholder="🔗" data-field="icon" class="infra-input-icon" />
      <input type="text" value="" placeholder="Name" data-field="name" />
      <input type="text" value="" placeholder="https://..." data-field="url" />
      <button type="button" class="infra-remove-btn" title="Remove">✕</button>
    `;
    container.appendChild(div);
    wireInfraRow(div, containerId);
    div.querySelector('[data-field="name"]').focus();
  };

  document.getElementById('save-settings-btn').addEventListener('click', async () => {
    const statusEl = document.getElementById('settings-status');
    const data = {
      siteTimeZone: document.getElementById('set-timezone').value,
      siteTimeFormat: document.getElementById('set-time-format').value,
    };
    statusEl.textContent = 'Saving...';
    try {
      const res = await fetch('/api/admin/settings', { method: 'PUT', headers: headers(), body: JSON.stringify(data) });
      const result = await res.json();
      if (!res.ok || result.success !== true || result.ignored?.length) {
        throw new Error(result.error || 'Settings were not saved completely');
      }
      const readback = await fetch('/api/settings/public', { cache: 'no-store' });
      if (!readback.ok) throw new Error('Settings saved, but confirmation could not be loaded');
      const saved = await readback.json();
      const expected = window.SNFXTime.resolve(data);
      if (saved.siteTimeZone !== expected.siteTimeZone || saved.siteTimeFormat !== expected.siteTimeFormat) {
        throw new Error('Saved time settings did not match');
      }
      window.SNFXTime.configure(saved);
      window.dispatchEvent(new CustomEvent('snfx:time-settings'));
      statusEl.textContent = 'Settings saved.';
      statusEl.className = 'status-msg success';
    } catch (error) {
      statusEl.textContent = error.message;
      statusEl.className = 'status-msg error';
    }
  });

  async function saveVisualSettings(data, statusId, source) {
    const statusEl = document.getElementById(statusId);
    statusEl.textContent = 'Saving...';
    try {
      const res = await fetch('/api/admin/settings', { method: 'PUT', headers: headers(), body: JSON.stringify(data) });
      if (!res.ok) throw new Error(`Save failed (${res.status})`);
      statusEl.textContent = 'Settings saved.';
      statusEl.className = 'status-msg success';
      window.dispatchEvent(new CustomEvent('snfx:instance-settings-saved', { detail: { source } }));
    } catch (error) {
      statusEl.textContent = error.message;
      statusEl.className = 'status-msg error';
    }
  }

  document.getElementById('save-appearance-btn').addEventListener('click', () => {
    void saveVisualSettings({
      accentColor: document.getElementById('set-accent').value,
    }, 'appearance-status');
  });

  async function saveDefaultFields(fields, statusId, source) {
    const statusEl = document.getElementById(statusId);
    try {
      const response = await fetch('/api/settings/public', { cache: 'no-store' });
      if (!response.ok) throw new Error(`Could not load current defaults (${response.status})`);
      const settings = await response.json();
      await saveVisualSettings({ defaults: { ...settings.defaults, ...fields } }, statusId, source);
    } catch (error) {
      statusEl.textContent = error.message;
      statusEl.className = 'status-msg error';
    }
  }
  window.addEventListener('snfx:instance-settings-saved', () => {
    void loadSettings().catch(error => {
      const status = document.getElementById('appearance-status');
      status.textContent = `Could not refresh visual settings: ${error.message}`;
      status.className = 'status-msg error';
    });
  });

  document.getElementById('save-visual-defaults-btn').addEventListener('click', () => {
    void saveDefaultFields({
      jellyfish: document.getElementById('set-default-jellyfish').value === 'on',
      bubbles: document.getElementById('set-default-bubbles').value === 'on',
      snowflakes: document.getElementById('set-default-snowflakes').value === 'on',
      coderain: document.getElementById('set-default-coderain').value === 'on',
    }, 'visual-defaults-status');
  });

  document.getElementById('save-defaults-btn').addEventListener('click', async () => {
    await saveDefaultFields({
      frostMicEnabled: document.getElementById('set-default-frost-mic').value === 'on',
    }, 'defaults-status', 'microphone');
  });

  // The old `save-infra-btn` handler lived here and PUT settings.infraLinks.
  // It is gone with the panel: the links are saved by the content editor now,
  // through the infra section's own Save (or "Save All Content").

  // ---- INTEGRATIONS ----
  let cachedModels = null; // Keep models loaded across interactions
  let frostNativeMode = null;
  let integrationsLoaded = false;
  const FROST_LEGACY_KEYS = [
    'cloudProvider', 'aiProviderName', 'voiceChatProvider', 'localaiPipelineModel', 'localaiChatModel',
    'openaiModel', 'anthropicApiKey', 'anthropicModel',
    'copilotEnabled', 'copilotUrl', 'copilotToken', 'hermesEnabled', 'hermesUrl', 'hermesApiKey', 'hermesTimeoutMs',
    'mcpEnabledProviders', 'mcpDefaultEnabled', 'mcpTimeoutMs', 'webSearchDefaultEnabled', 'localaiVadModel',
  ];
  function filterFrostIntegrationPayload(data, nativeMode) {
    if (typeof nativeMode !== 'boolean') throw new Error('Runtime selection is unavailable; reload before saving integrations.');
    const payload = { ...data };
    for (const key of FROST_LEGACY_KEYS) delete payload[key];
    return payload;
  }

  function applyFrostIntegrationMode(nativeMode) {
    frostNativeMode = typeof nativeMode === 'boolean' ? nativeMode : null;
    document.getElementById('save-integrations-btn').disabled = frostNativeMode === null || !integrationsLoaded;
    document.getElementById('int-runtime-save-status').textContent = frostNativeMode === null
      ? 'Runtime selection unavailable; integration saving is disabled. Check the connection or reload.'
      : 'Connection changes take effect after Save Integrations. Models, tools and skills are managed in OpenClaw.';
  }

  async function refreshFrostRuntime() {
    const status = document.getElementById('int-frost-runtime-status');
    const button = document.getElementById('int-frost-runtime-refresh');
    button.disabled = true;
    status.textContent = 'Checking saved runtime selection and Gateway evidence...';
    const read = async path => {
      const response = await fetch(path, {
        headers: headers(), credentials: 'same-origin', cache: 'no-store',
        signal: AbortSignal.timeout(15000),
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const data = await response.json();
      if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('Invalid runtime response');
      return data;
    };
    try {
      const [config, gateway] = await Promise.allSettled([
        read('/api/ai/config'), read('/api/frost/gateway/status'),
      ]);
      applyFrostIntegrationMode(config.status === 'fulfilled' ? config.value.nativeAgentModeEnabled : null);
      const lines = [];
      if (config.status === 'fulfilled' && typeof config.value.nativeAgentModeEnabled === 'boolean') {
        lines.push(config.value.nativeAgentModeEnabled
          ? 'Native admission selected for Agent + OpenClaw.'
          : 'Native admission is disabled.');
        lines.push(`Saved interaction default: ${config.value.cloudProvider || 'unknown'}. Existing conversations keep their selection.`);
      } else {
        lines.push('Native path unavailable/unknown: ' + (config.reason?.message || 'server did not report nativeAgentModeEnabled') + '.');
      }
      const measured = gateway.status === 'fulfilled' ? gateway.value.openclaw : null;
      if (measured?.reachable === true) {
        lines.push('Gateway reachable; health: ' + (measured.healthy === true ? 'healthy' : measured.healthy === false ? 'degraded' : 'unknown')
          + '. Reachability does not prove tool scope or model readiness.');
      } else {
        lines.push('Gateway unavailable/unknown: ' + (measured?.reason || gateway.reason?.message || 'no reachability evidence') + '.');
      }
      status.textContent = lines.join('\n\n') + '\n\nChecked ' + window.SNFXTime.dateTime(new Date()) + '.';
    } catch (error) {
      applyFrostIntegrationMode(null);
      status.textContent = 'Runtime evidence unavailable: ' + error.message;
    } finally {
      button.disabled = false;
    }
  }

  function collectElevenlabsSettings() {
    const data = {
      elevenlabsVoiceId: document.getElementById('int-elevenlabs-voice').value.trim(),
      elevenlabsTtsModel: document.getElementById('int-elevenlabs-tts-model').value.trim(),
      elevenlabsSttModel: document.getElementById('int-elevenlabs-stt-model').value,
    };
    const key = document.getElementById('int-elevenlabs-key').value.trim();
    if (key) data.elevenlabsApiKey = key;
    if (document.getElementById('int-elevenlabs-clear-key').checked) data.elevenlabsApiKeyCleared = true;
    return data;
  }

  function collectAzureSpeechSettings() {
    const data = {
      sttFallbackProvider: document.getElementById('int-stt-fallback').value,
      azureSpeechRegion: document.getElementById('int-azure-speech-region').value.trim(),
      azureSpeechLocales: document.getElementById('int-azure-speech-locales').value.split(',').map(value => value.trim()).filter(Boolean),
    };
    const key = document.getElementById('int-azure-speech-key').value.trim();
    if (key) data.azureSpeechApiKey = key;
    if (document.getElementById('int-azure-speech-clear-key').checked) data.azureSpeechApiKeyCleared = true;
    return data;
  }

  document.getElementById('int-elevenlabs-check').addEventListener('click', async () => {
    const button = document.getElementById('int-elevenlabs-check');
    const status = document.getElementById('int-elevenlabs-status');
    button.disabled = true;
    status.textContent = 'Checking key and voice access; no speech is generated...';
    try {
      if (!csrfToken) await fetchCsrf();
      const response = await fetch('/api/admin/integrations/test-elevenlabs', {
        method: 'POST', headers: headers(), credentials: 'same-origin',
        signal: AbortSignal.timeout(35000), body: JSON.stringify(collectElevenlabsSettings()),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'HTTP ' + response.status);
      if (data.voiceAvailable !== true || data.synthesisVerified !== false || data.transcriptionVerified !== false) {
        throw new Error('Invalid voice-access response');
      }
      status.textContent = 'Key and selected voice are accessible. Synthesis and transcription have not been tested. Changes are not saved.';
    } catch (error) {
      status.textContent = 'ElevenLabs access check failed: ' + error.message;
    } finally { button.disabled = false; }
  });

  document.getElementById('int-frost-runtime-refresh').addEventListener('click', () => void refreshFrostRuntime());
  applyFrostIntegrationMode(null);

  let forgeHealthRevision = 0;
  async function refreshForgeHealth() {
    const revision = ++forgeHealthRevision;
    const names = ['token', 'tools', 'turn', 'timeout'];
    const show = health => {
      if (revision !== forgeHealthRevision) return;
      names.forEach(name => {
        const element = document.getElementById('forge-health-' + name);
        element.dataset.state = health[name].state;
        element.querySelector('small').textContent = health[name].label
          + (health[name].state === 'unverified' ? ': ' + health[name].detail : '');
        element.title = health[name].detail;
      });
    };
    show(Object.fromEntries(names.map(name => [name, {
      state: 'running', label: 'Checking', detail: 'Health check pending',
    }])));
    try {
      const response = await fetch('/api/admin/forge/health', { headers: headers(), cache: 'no-store' });
      if (!response.ok) throw new Error('Forge health unavailable');
      const { health, tokenSource } = await response.json();
      if (!health || names.some(name => !health[name]
          || !['ready', 'failed', 'unverified'].includes(health[name].state)
          || typeof health[name].label !== 'string' || typeof health[name].detail !== 'string')) {
        throw new Error('Invalid Forge health');
      }
      show(health);
      if (revision === forgeHealthRevision) showForgeTokenSource(tokenSource);
    } catch {
      console.warn('Forge health unavailable');
      show(Object.fromEntries(names.map(name => [name, {
        state: 'unverified', label: 'Unverified', detail: 'Health check unavailable',
      }])));
      if (revision === forgeHealthRevision) showForgeTokenSource();
    }
  }
  function showForgeTokenSource(source) {
    const labels = {
      saved: 'Configured in Admin',
      environment: 'Configured by server environment',
      cleared: 'Cleared; environment fallback disabled',
      unset: 'Not configured',
      unavailable: 'Saved credential unavailable',
    };
    document.getElementById('int-forge-token-status').textContent =
      Object.hasOwn(labels, source) ? labels[source] : 'Token configuration unavailable';
  }

  document.getElementById('forge-health-refresh').addEventListener('click', () => void refreshForgeHealth());

  async function loadIntegrations() {
    if (moduleInstalled('social')) void loadSocialReportAccess('google');
    void loadNativeInventorySettings();
    void refreshForgeHealth();
    integrationsLoaded = false;
    await refreshFrostRuntime();
    const statusEl = document.getElementById('integrations-status');
    statusEl.textContent = 'Loading saved integration settings...';
    statusEl.className = 'status-msg';
    try {
      const response = await fetch('/api/admin/integrations', { headers: headers(), cache: 'no-store' });
      if (!response.ok) throw new Error('HTTP ' + response.status);
      const data = await response.json();
      if (!data || typeof data !== 'object' || Array.isArray(data) || typeof data.openclawEnabled !== 'boolean') {
        throw new Error('Invalid integration settings response');
      }
      readLlamaConnection();

      // Configured local pipeline
      document.getElementById('int-tts-provider').value = data.ttsProvider || '';
      document.getElementById('int-stt-provider').value = data.sttProvider || '';
      document.getElementById('int-elevenlabs-key').value = '';
      document.getElementById('int-elevenlabs-key').placeholder = data.elevenlabsApiKey || '(not set)';
      document.getElementById('int-elevenlabs-clear-key').checked = false;
      document.getElementById('int-elevenlabs-voice').value = data.elevenlabsVoiceId || '';
      document.getElementById('int-elevenlabs-tts-model').value = data.elevenlabsTtsModel || '';
      document.getElementById('int-elevenlabs-stt-model').value = data.elevenlabsSttModel || 'scribe_v2';
      document.getElementById('int-stt-fallback').value = data.sttFallbackProvider || '';
      document.getElementById('int-azure-speech-key').value = '';
      document.getElementById('int-azure-speech-key').placeholder = data.azureSpeechApiKey || '(not set)';
      document.getElementById('int-azure-speech-clear-key').checked = false;
      document.getElementById('int-azure-speech-region').value = data.azureSpeechRegion || '';
      document.getElementById('int-azure-speech-locales').value = (data.azureSpeechLocales || ['en-US']).join(', ');
      document.getElementById('int-stt-allowed-languages').value = (data.sttAllowedLanguages || []).join(', ');
      // Empty when unset, so the field shows the placeholder (1500) rather
      // than a number the operator never chose. `|| ''` is safe here because
      // 0 is not a legal value -- the server floor is 500.
      document.getElementById('int-voice-silence-after-speech').value = data.voiceSilenceAfterSpeechMs || '';
      document.getElementById('int-voice-follow-up-enabled').checked = data.voiceFollowUpEnabled !== false;
      document.getElementById('int-voice-follow-up-seconds').value = data.voiceFollowUpSeconds || '';
      // `=== true` so an absent key loads as unchecked, matching the server's
      // migration default (see sttStreaming in /api/ai/config).
      document.getElementById('int-stt-streaming').checked = data.sttStreaming === true;
      document.getElementById('int-spotify-browser-client-id').value = data.spotifyBrowserClientId || '';
      document.getElementById('int-localai-url').value = data.llamaUrl || data.localaiUrl || '';
      document.getElementById('int-localai-key').value = '';
      document.getElementById('int-localai-key').placeholder = data.llamaKey || data.localaiKey || '(not set)';
      document.getElementById('int-writing-url').value = data.writingUrl || '';
      document.getElementById('int-writing-model').value = data.writingModel || '';
      document.getElementById('int-writing-key').value = '';
      document.getElementById('int-writing-key').placeholder = data.writingApiKey || '(not set)';
      document.getElementById('int-localai-tts-voice').value = data.localaiTtsVoice || '';
      document.getElementById('int-localai-tts-url').value = data.localaiTtsUrl || '';
      document.getElementById('int-localai-speech-speed').value = data.localaiSpeechSpeed || '';
      document.getElementById('int-localai-wakeword-threshold').value = data.localaiWakewordThreshold || '';
      document.getElementById('int-stt-url').value = data.sttUrl || '';
      document.getElementById('int-coqui-tts-url').value = data.coquiTtsUrl || '';

      // OpenAI
      document.getElementById('int-openai-key').value = '';
      document.getElementById('int-openai-key').placeholder = data.openaiApiKey || '(not set)';
      if (data.openaiTtsVoice) document.getElementById('int-openai-tts-voice').value = data.openaiTtsVoice;

      // SearXNG
      document.getElementById('int-searxng-url').value = data.searxngUrl || '';

      // Microsoft Auth

      // Google Analytics
      document.getElementById('int-ga-id').value = data.gaId || '';
      document.getElementById('int-openclaw-enabled').checked = data.openclawEnabled === true;
      document.getElementById('int-openclaw-url').value = data.openclawUrl || '';
      document.getElementById('int-openclaw-password').value = '';
      document.getElementById('int-openclaw-password').placeholder = data.openclawPassword || '(not set)';
      document.getElementById('int-openclaw-timeout').value = data.openclawTimeoutMs || '4000';
      const forgeQuickTimeout = data.forgeQuickTimeoutMinutes ?? 10;
      document.getElementById('int-forge-quick-timeout').value = forgeQuickTimeout;
      const forgeQuickModel = document.getElementById('int-forge-quick-model');
      const forgeModelStatus = document.getElementById('int-forge-model-status');
      forgeQuickModel.replaceChildren(new Option('Runtime default', ''));
      try {
        const modelResponse = await fetch('/api/frost/code/models', {
          headers: headers(), cache: 'no-store',
        });
        if (!modelResponse.ok) throw new Error('HTTP ' + modelResponse.status);
        const catalogue = await modelResponse.json();
        if (!Array.isArray(catalogue.models)) throw new Error('Invalid Gateway model catalogue');
        catalogue.models.forEach(model => {
          if (!model || typeof model.id !== 'string' || typeof model.name !== 'string') return;
          forgeQuickModel.add(new Option(model.name, model.id));
        });
        forgeModelStatus.textContent = 'Gateway-advertised models only.';
      } catch (error) {
        forgeModelStatus.textContent = 'Model catalogue unavailable: ' + error.message + '. Saved selection retained.';
      }
      if (data.forgeQuickModel) {
        if (!Array.from(forgeQuickModel.options).some(option => option.value === data.forgeQuickModel)) {
          const saved = new Option(data.forgeQuickModel + ' (unverified)', data.forgeQuickModel);
          saved.disabled = true;
          forgeQuickModel.add(saved);
          forgeModelStatus.textContent += ' Saved model is not in the current catalogue; availability is unverified.';
        }
        forgeQuickModel.value = data.forgeQuickModel;
      }
      document.getElementById('int-seerr-url').value = data.seerrUrl || '';
      document.getElementById('int-seerr-key').value = '';
      document.getElementById('int-seerr-key').placeholder = data.seerrApiKey || '(not set)';
      document.getElementById('int-radarr-url').value = data.radarrUrl || '';
      document.getElementById('int-radarr-key').value = '';
      document.getElementById('int-radarr-key').placeholder = data.radarrApiKey || '(not set)';
      document.getElementById('int-sonarr-url').value = data.sonarrUrl || '';
      document.getElementById('int-sonarr-key').value = '';
      document.getElementById('int-sonarr-key').placeholder = data.sonarrApiKey || '(not set)';
      applyAdditionalCuratorFields(data);
      document.getElementById('int-sabnzbd-monitoring').checked = data.sabnzbdMonitoringEnabled === true;
      const monitoring = data.connectionMonitoring || {};
      document.getElementById('int-connections-source').value = monitoring.sourceKind || 'direct';
      document.getElementById('int-connections-source-server').value = monitoring.sourceServerId || '';
      document.getElementById('int-connections-enabled').checked = monitoring.enabled === true;
      document.getElementById('int-connections-groups').value = (monitoring.groupIds || []).join(', ');
      document.getElementById('int-connections-interval').value = monitoring.intervalMs ?? 300000;
      document.getElementById('int-connections-host').value = monitoring.host || '';
      document.getElementById('int-connections-signal').checked = monitoring.signalEnabled === true;
      document.getElementById('int-connections-whatsapp-mux').checked = monitoring.whatsappMultiplexed === true;

      applyMcpToForm(data);

      // Architecture probe endpoints. Blank means "use the .env default", which
      // is the normal state — these are only filled in when a host moves.
      document.getElementById('int-arch-loki').value = data.lokiUrl || '';
      document.getElementById('int-arch-grafana').value = data.grafanaUrl || '';
      document.getElementById('int-arch-alloy').value = data.alloyUrl || '';
      document.getElementById('int-arch-openclaw').value = data.openclawHttpUrl || '';
      document.getElementById('int-arch-unifi').checked = data.architectureDiscovery?.unifi === true;
      document.getElementById('int-arch-portainer').checked = data.architectureDiscovery?.portainer === true;
      document.getElementById('int-arch-overlays').value = JSON.stringify(data.architectureOverlays || { manualNodes: [], manualEdges: [] }, null, 2);

      // Status badges
      updateSearchIntegrationStatus(data);
      updateArchIntegrationStatus(data);
      updateIntegrationStatus('int-ga-status', data.gaId ? 'configured' : 'standby', data.gaId ? 'Tracking ID configured' : 'Not configured');
      updateCuratorIntegrationStatus(data);
      updateRedisIntegrationStatus(data.redis);

      // Auto-connect to LocalAI and populate model dropdowns
      await connectLocalAI(data);
      integrationsLoaded = true;
      statusEl.textContent = '';
    } catch (e) {
      console.error('Failed to load integrations:', e);
      statusEl.textContent = 'Integration settings could not be loaded: ' + e.message + '. Reload before saving; nothing was written.';
      statusEl.className = 'status-msg error';
    } finally {
      applyFrostIntegrationMode(frostNativeMode);
    }
  }

  // The badge deliberately does not say "connected" or "OK". Nothing here has
  // been probed at the moment this renders — these are configuration fields, and
  // the only honest thing they can report is how many of them are set. Whether
  // the endpoints actually answer is what the Architecture page itself measures.
  function updateArchIntegrationStatus(data) {
    const evidence = data.architectureEndpoints || {};
    const entries = Object.entries(evidence);
    const effective = entries.filter(([, item]) => item?.origin || item?.origins?.length).length;
    const overrides = ['lokiUrl', 'grafanaUrl', 'alloyUrl', 'openclawHttpUrl']
      .filter(key => evidence[key]?.source === 'stored setting').length;
    updateIntegrationStatus(
      'int-arch-status',
      effective ? 'configured' : 'unknown',
      effective ? `${effective} effective endpoint groups; ${overrides} stored probe override${overrides === 1 ? '' : 's'}`
        : 'No effective Architecture endpoint origins'
    );
    const list = document.getElementById('int-arch-effective');
    if (!list) return;
    const labels = {
      llamaUrl: 'Llama', searxngUrl: 'SearXNG', sttUrl: 'Whisper', xttsUrl: 'XTTS',
      lokiUrl: 'Loki', grafanaUrl: 'Grafana', alloyUrl: 'Alloy', openclawHttpUrl: 'OpenClaw HTTP',
      mcpHub: 'MCP hub candidates',
    };
    list.innerHTML = entries.map(([key, item]) => {
      const value = item?.origin || (item?.origins || []).join(', ') || 'not configured';
      return `<div><dt>${escapeHtml(labels[key] || key)}</dt><dd>${escapeHtml(value)}</dd>`
        + `<dd class="arch-endpoint-source">${escapeHtml(item?.source || 'unknown source')}</dd></div>`;
    }).join('');
  }

  async function readLlamaConnection() {
    const output = document.getElementById('int-llama-connection');
    const button = document.getElementById('int-llama-read');
    button.disabled = true;
    output.textContent = 'Reading saved effective connection (no model generation)...';
    try {
      const response = await fetch('/api/architecture/llama', {
        headers: headers(), cache: 'no-store', signal: AbortSignal.timeout(30000),
      });
      const data = await response.json();
      if (!response.ok || !data.connection) throw new Error(data.reason || 'HTTP ' + response.status);
      const connection = data.connection;
      output.textContent = connection.source + ' | ' + connection.origin + ' | OpenAI-compatible catalogue'
        + ' | observed ' + window.SNFXTime.dateTime(connection.verifiedAt)
        + ' | credential ' + (connection.credentialConfigured ? 'configured (not exposed)' : 'not configured')
        + (data.state === 'partial' ? ' | model inventory or residency partially unavailable; inspect Architecture for details.' : '');
    } catch (error) {
      output.textContent = 'Effective Llama connection unavailable: ' + error.message
        + '. No settings were changed or guessed.';
    } finally { button.disabled = false; }
  }
  document.getElementById('int-llama-read').addEventListener('click', readLlamaConnection);

  document.getElementById('int-arch-refresh').addEventListener('click', async event => {
    const button = event.currentTarget;
    const result = document.getElementById('int-arch-discovery-result');
    button.disabled = true;
    result.textContent = 'Rebuilding all views from saved source configuration...';
    try {
      const response = await fetch('/api/architecture/status/refresh', {
        method: 'POST', headers: headers(), signal: AbortSignal.timeout(20000),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'HTTP ' + response.status);
      result.textContent = 'Revision ' + data.revision + '; ' + data.discovery.completeness + ' coverage. '
        + data.discovery.sources.map(source => source.id + ': ' + source.state
          + (source.stale ? ' (stale)' : '') + '; ' + source.reason).join(' | ');
    } catch (error) {
      result.textContent = 'Architecture discovery failed: ' + error.message;
    } finally { button.disabled = false; }
  });

  document.getElementById('int-arch-save-overlays').addEventListener('click', async () => {
    const result = document.getElementById('int-arch-discovery-result');
    try {
      const overlays = JSON.parse(document.getElementById('int-arch-overlays').value);
      const response = await fetch('/api/admin/architecture/config', {
        method: 'PUT', headers: headers(), body: JSON.stringify({ overlays }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'HTTP ' + response.status);
      result.textContent = 'Manual overlays saved. Rebuild Architecture to observe configured sources.';
    } catch (error) {
      result.textContent = 'Manual overlays were not saved: ' + error.message;
    }
  });

  const nativeInventoryStates = new Map();
  const nativeInventoryField = (provider, name) => document.getElementById('int-native-' + provider + '-' + name);

  function updateNativeInventoryControls(panel, state) {
    const ready = state.revision !== null;
    nativeInventoryField(panel.dataset.nativeInventory, 'fields').disabled = state.busy || !ready;
    panel.querySelectorAll('[data-native-inventory-action]').forEach(button => {
      button.disabled = state.busy || (button.dataset.nativeInventoryAction !== 'load' && !ready);
    });
    panel.setAttribute('aria-busy', String(state.busy));
  }

  function showNativeInventorySettings(provider, data) {
    if (!data || data.provider !== provider || data.owner !== 'openclaw-native'
        || typeof data.revision !== 'string' || !data.revision
        || !['deployment', 'override'].includes(data.mode) || typeof data.configured !== 'boolean'
        || typeof data.secretConfigured !== 'boolean' || typeof data.origin !== 'string'
        || typeof data.certificateSha256 !== 'string'
        || provider === 'unifi' && (typeof data.site !== 'string' || typeof data.username !== 'string')) {
      throw new Error('Invalid saved configuration response. Refresh status before editing.');
    }
    const field = name => nativeInventoryField(provider, name);
    field('state').textContent = data.configured ? 'Configured'
      : 'Not configured - complete the connection details below';
    field('effective-origin').textContent = data.origin || 'No origin configured';
    field('source').textContent = data.mode === 'deployment' ? 'Deployment configuration' : 'Saved native override';
    const credential = provider === 'unifi' ? 'Password' : 'API token';
    field('credential').textContent = data.secretConfigured
      ? credential + ' saved securely; not displayed' : 'No ' + credential.toLowerCase() + ' configured';
    field('secret').placeholder = data.secretConfigured ? 'Leave empty to keep the saved credential' : 'Enter a new credential';
    field('origin').value = data.origin;
    field('pin').value = data.certificateSha256;
    field('clear').checked = false;
    field('secret').value = '';
    if (provider === 'unifi') {
      field('site').value = data.site;
      field('username').value = data.username;
      field('account').textContent = (data.username || 'No username configured') + ' / ' + data.site;
    }
    field('edit').open = !data.configured;
  }

  async function runNativeInventoryAction(panel, action, automatic = false) {
    const provider = panel.dataset.nativeInventory;
    const state = nativeInventoryStates.get(provider);
    if (state.busy || automatic && state.dirty) return;
    const field = name => nativeInventoryField(provider, name);
    const status = field('status');
    const secret = field('secret');
    if (action !== 'load' && state.revision === null) {
      status.textContent = 'Current configuration is unavailable. Refresh status before editing or testing.';
      return;
    }
    if (action === 'load' && state.dirty
        && !window.confirm('Discard your unsaved connection changes and reload the saved configuration?')) return;
    if (action === 'reset' && !window.confirm('Remove this saved connection override and return to deployment configuration? Read access may stop.')) return;
    if (action === 'save' && field('clear').checked
        && !window.confirm('Remove the saved read credential? This disables access without falling back to deployment credentials.')) return;
    state.busy = true;
    updateNativeInventoryControls(panel, state);
    status.className = 'status-msg';
    status.textContent = action === 'load' ? 'Loading saved native configuration...'
      : action === 'test' ? 'Testing the saved connection with an authenticated inventory read...'
        : 'Saving native connection...';
    if (action === 'load') field('state').textContent = 'Loading saved connection...';
    try {
      const base = '/api/admin/architecture/bindings/' + provider;
      let body;
      if (action === 'save' || action === 'reset') {
        body = { expectedRevision: state.revision };
        if (action === 'reset') body.resetToDeployment = true;
        else {
          body.values = { origin: field('origin').value.trim(), certificateSha256: field('pin').value.trim() };
          if (provider === 'unifi') {
            body.values.site = field('site').value.trim();
            body.values.username = field('username').value.trim();
          }
          body.values[provider === 'unifi' ? 'password' : 'apiKey'] = secret.value;
          body.clearCredentials = field('clear').checked;
        }
      }
      const pending = fetch(base + (action === 'test' ? '/test' : ''), {
        method: action === 'load' ? 'GET' : action === 'test' ? 'POST' : 'PUT',
        headers: headers(), credentials: 'same-origin', cache: 'no-store',
        ...(body ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(20000),
      });
      if (body) secret.value = '';
      body = null;
      const response = await pending;
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'Native setup unavailable');
      if (action === 'test') {
        if (data?.ok !== true || data.complete !== true || !Number.isInteger(data.count) || data.count < 0
            || !Number.isFinite(Date.parse(data.observedAt))) throw new Error('Inventory read was not verified.');
        field('state').textContent = 'Saved read access verified';
        status.textContent = 'Authenticated inventory read: ' + data.count + ' records; observed '
          + window.SNFXTime.dateTime(data.observedAt)
          + '. Tests use saved settings, not unsaved edits. Running state is not application health.';
      } else {
        showNativeInventorySettings(provider, data);
        state.revision = data.revision;
        state.dirty = false;
        status.textContent = (action === 'load' ? 'Configuration loaded. ' : 'Connection saved. ')
          + 'Secrets remain private. Use Test saved access to verify connectivity.';
      }
    } catch (error) {
      if (action === 'test') {
        field('state').textContent = 'Saved read access could not be verified';
      } else {
        state.revision = null;
        secret.value = '';
        field('state').textContent = 'Configuration status unavailable - not evidence of an empty setup';
      }
      status.className = 'status-msg error';
      status.textContent = 'Native inventory setup: ' + error.message
        + (action === 'test' ? ' Saved configuration was not changed.' : ' Refresh status to read the current native configuration before editing.');
    } finally {
      state.busy = false;
      updateNativeInventoryControls(panel, state);
    }
  }

  function loadNativeInventorySettings() {
    return Promise.all([...document.querySelectorAll('[data-native-inventory]')]
      .map(panel => runNativeInventoryAction(panel, 'load', true)));
  }

  document.querySelectorAll('[data-native-inventory]').forEach(panel => {
    const state = { revision: null, dirty: false, busy: false };
    nativeInventoryStates.set(panel.dataset.nativeInventory, state);
    updateNativeInventoryControls(panel, state);
    panel.addEventListener('input', () => { state.dirty = true; });
    panel.addEventListener('change', () => { state.dirty = true; });
    panel.addEventListener('click', event => {
      const button = event.target.closest('[data-native-inventory-action]');
      if (button && !button.disabled) return runNativeInventoryAction(panel, button.dataset.nativeInventoryAction);
    });
  });

  function updateSearchIntegrationStatus(data) {
    const endpoint = data.architectureEndpoints?.searxngUrl;
    updateIntegrationStatus(
      'int-searxng-status',
      endpoint?.origin ? 'configured' : 'unknown',
      endpoint?.origin ? `Effective origin: ${endpoint.origin} (${endpoint.source})` : 'No effective search origin'
    );
  }

  function applyAdditionalCuratorFields(data) {
    document.getElementById('int-media-subtitle-language').value = data.mediaSubtitleLanguage || '';
    document.getElementById('int-media-worker-url').value = data.mediaWorkerUrl || '';
    document.getElementById('int-media-worker-token').value = '';
    document.getElementById('int-media-worker-token').placeholder = data.mediaWorkerToken || '(not set)';
    document.getElementById('int-media-keep-languages').value = (data.mediaKeepLanguages || []).join(', ');
    document.getElementById('int-media-device-profiles').value = JSON.stringify(data.mediaDeviceProfiles || [], null, 2);
    document.getElementById('int-media-index-options').value = JSON.stringify(data.mediaIndexOptions || {
      extensions: ['mkv', 'mp4', 'm4v', 'avi', 'mov', 'wmv', 'flv', 'webm', 'ts', 'm2ts', 'mpg', 'mpeg'],
      ignoreDirectories: ['@eaDir', '@Recently-Snapshot', '#recycle', '_downloads', '_plextemp'],
    }, null, 2);
    const policy = data.mediaBatchPolicy || { dailyLimit: null, concurrency: 1, timeZone: 'UTC',
      automatic: false, weekdays: { start: '01:00', end: '07:00' }, weekend: { start: '01:00', end: '07:00' } };
    document.getElementById('int-media-daily-limit').value = policy.dailyLimit === null ? '' : policy.dailyLimit;
    document.getElementById('int-media-runtime-hours').value = policy.maxRuntimeHours === undefined ? 0 : policy.maxRuntimeHours;
    document.getElementById('int-media-stall-minutes').value = policy.stallMinutes === undefined ? 60 : policy.stallMinutes;
    document.getElementById('int-media-input-read-rate').value = policy.inputReadRate ?? 2;
    document.getElementById('int-media-concurrency').value = policy.concurrency;
    document.getElementById('int-media-time-zone').value = policy.timeZone;
    document.getElementById('int-media-automatic').checked = policy.automatic;
    for (const [prefix, key] of [['weekday', 'weekdays'], ['weekend', 'weekend']]) {
      for (const field of ['start', 'end']) {
        const input = document.getElementById(`int-media-${prefix}-${field}`);
        input.type = window.SNFXTime.preferences.siteTimeFormat === '12' ? 'text' : 'time';
        input.value = window.SNFXTime.clockInput(policy[key][field]);
      }
    }
    for (const id of ['sabnzbd', 'bazarr', 'profilarr', 'prowlarr']) {
      document.getElementById(`int-${id}-url`).value = data[`${id}Url`] || '';
      document.getElementById(`int-${id}-key`).value = '';
      document.getElementById(`int-${id}-key`).placeholder = data[`${id}ApiKey`] || '(not set)';
    }
  }

  function collectAdditionalCuratorFields(data) {
    data.mediaSubtitleLanguage = document.getElementById('int-media-subtitle-language').value.trim().toLowerCase();
    data.mediaWorkerUrl = document.getElementById('int-media-worker-url').value.trim();
    const token = document.getElementById('int-media-worker-token').value.trim();
    if (token) data.mediaWorkerToken = token;
    data.mediaKeepLanguages = document.getElementById('int-media-keep-languages').value
      .split(',').map(value => value.trim().toLowerCase()).filter(Boolean);
    try { data.mediaIndexOptions = JSON.parse(document.getElementById('int-media-index-options').value); }
    catch { throw Object.assign(new Error('Invalid JSON in Media inventory filters'), { code: 'MEDIA_ADMIN_JSON' }); }
    try { data.mediaDeviceProfiles = JSON.parse(document.getElementById('int-media-device-profiles').value); }
    catch { throw Object.assign(new Error('Invalid JSON in Media player assumptions'), { code: 'MEDIA_ADMIN_JSON' }); }
    const dailyLimit = document.getElementById('int-media-daily-limit').value.trim();
    const runtimeHours = document.getElementById('int-media-runtime-hours').value.trim();
    const stallMinutes = document.getElementById('int-media-stall-minutes').value.trim();
    if (!runtimeHours || !stallMinutes) throw new Error('Enter a Media runtime (0: no deadline) and a stall interval');
    data.mediaBatchPolicy = {
      dailyLimit: dailyLimit === '' ? null : Number(dailyLimit),
      maxRuntimeHours: Number(runtimeHours),
      stallMinutes: Number(stallMinutes),
      inputReadRate: Number(document.getElementById('int-media-input-read-rate').value),
      concurrency: Number(document.getElementById('int-media-concurrency').value),
      timeZone: document.getElementById('int-media-time-zone').value.trim(),
      automatic: document.getElementById('int-media-automatic').checked,
      weekdays: { start: window.SNFXTime.parseClockInput(document.getElementById('int-media-weekday-start').value),
        end: window.SNFXTime.parseClockInput(document.getElementById('int-media-weekday-end').value) },
      weekend: { start: window.SNFXTime.parseClockInput(document.getElementById('int-media-weekend-start').value),
        end: window.SNFXTime.parseClockInput(document.getElementById('int-media-weekend-end').value) },
    };
    for (const id of ['sabnzbd', 'bazarr', 'profilarr', 'prowlarr']) {
      data[`${id}Url`] = document.getElementById(`int-${id}-url`).value.trim();
      const key = document.getElementById(`int-${id}-key`);
      if (key.value.trim()) data[`${id}ApiKey`] = key.value.trim();
    }
  }

  function updateCuratorIntegrationStatus(data) {
    const services = [
      data.seerrUrl && data.seerrApiKey,
      data.radarrUrl && data.radarrApiKey,
      data.sonarrUrl && data.sonarrApiKey,
      data.sabnzbdUrl && data.sabnzbdApiKey,
      data.bazarrUrl && data.bazarrApiKey,
      data.profilarrUrl && data.profilarrApiKey,
      data.prowlarrUrl && data.prowlarrApiKey,
    ].filter(Boolean).length;
    updateIntegrationStatus(
      'int-curator-status',
      services ? 'configured' : 'not-configured',
      services ? `${services} of 7 services have an effective URL and key (not a health test)` : 'Not configured'
    );
  }

  // ---------------------------------------------------------------------------
  // MCP
  // ---------------------------------------------------------------------------
  // This retained probe inventory does not grant native OpenClaw tool access.
  function applyMcpToForm(data) {
    renderMcpServers(Array.isArray(data.mcpServers) ? data.mcpServers : []);
  }

  function renderMcpServers(servers) {
    const list = document.getElementById('int-mcp-servers');
    list.innerHTML = '';
    if (!servers.length) {
      const empty = document.createElement('div');
      empty.className = 'mcp-servers-empty';
      empty.textContent = 'No MCP probe endpoints configured. Native agent tools are configured in OpenClaw.';
      list.appendChild(empty);
      return;
    }
    servers.forEach((server) => list.appendChild(buildMcpServerRow(server)));
  }

  function buildMcpServerRow(server) {
    const row = document.createElement('div');
    row.className = 'mcp-server-row';
    row.dataset.id = server.id || '';

    // Built with DOM calls, not an innerHTML template: name and url are
    // operator-supplied strings and would otherwise be parsed as markup.
    const name = document.createElement('input');
    name.type = 'text';
    name.className = 'input mcp-server-name';
    name.placeholder = 'NAS hub';
    name.maxLength = 80;
    name.value = server.name || '';

    const url = document.createElement('input');
    url.type = 'text';
    url.className = 'input mcp-server-url';
    url.placeholder = 'http://mcp-hub.example.com:10550/mcp';
    url.maxLength = 300;
    url.value = server.url || '';

    const token = document.createElement('input');
    token.type = 'password';
    token.className = 'input mcp-server-token';
    token.placeholder = server.hasBearerToken ? 'Bearer token saved; blank keeps it' : 'Bearer token (optional)';
    token.setAttribute('aria-label', 'MCP bearer token');
    token.autocomplete = 'new-password';
    token.maxLength = 4096;
    const clearLabel = document.createElement('label');
    clearLabel.className = 'mcp-server-enable';
    const clearToken = document.createElement('input');
    clearToken.type = 'checkbox';
    clearToken.className = 'mcp-server-clear-token';
    clearLabel.append(clearToken, document.createTextNode('Remove saved token'));

    const enableLabel = document.createElement('label');
    enableLabel.className = 'mcp-server-enable';
    const enable = document.createElement('input');
    enable.type = 'checkbox';
    enable.className = 'mcp-server-enabled';
    enable.checked = server.enabled === true;
    enableLabel.appendChild(enable);
    enableLabel.appendChild(document.createTextNode('Enabled'));

    const testBtn = document.createElement('button');
    testBtn.type = 'button';
    testBtn.className = 'btn btn-secondary';
    testBtn.textContent = '🔍 Test';

    const removeBtn = document.createElement('button');
    removeBtn.type = 'button';
    removeBtn.className = 'btn btn-danger';
    removeBtn.textContent = '🗑️';
    removeBtn.title = 'Remove this server';

    const result = document.createElement('div');
    result.className = 'mcp-server-result';
    const idHint = document.createElement('small');
    idHint.className = 'mcp-server-result';
    idHint.textContent = server.id ? 'Monitoring ID: ' + server.id : 'Save and reload to get this server monitoring ID.';

    testBtn.addEventListener('click', () => testMcpServer({
      id: row.dataset.id || '', url: url.value.trim(),
      bearerToken: token.value.trim(), clearBearerToken: clearToken.checked,
    }, result, testBtn));
    removeBtn.addEventListener('click', () => {
      const list = document.getElementById('int-mcp-servers');
      row.remove();
      if (!list.querySelector('.mcp-server-row')) renderMcpServers([]);
    });

    row.append(name, url, token, clearLabel, enableLabel, testBtn, removeBtn, result, idHint);
    return row;
  }

  function collectMcpServers() {
    return Array.from(document.querySelectorAll('#int-mcp-servers .mcp-server-row')).map((row) => ({
      id: row.dataset.id || '',
      name: row.querySelector('.mcp-server-name').value.trim(),
      url: row.querySelector('.mcp-server-url').value.trim(),
      enabled: row.querySelector('.mcp-server-enabled').checked,
      bearerToken: row.querySelector('.mcp-server-token').value.trim(),
      clearBearerToken: row.querySelector('.mcp-server-clear-token').checked,
    })).filter((s) => s.url);
  }

  async function testMcpServer(server, resultEl, btn) {
    resultEl.className = 'mcp-server-result';
    resultEl.textContent = 'Testing…';
    btn.disabled = true;
    try {
      const res = await fetch('/api/admin/integrations/test-mcp', {
        method: 'POST', headers: headers(), body: JSON.stringify(server),
      });
      const data = await res.json();
      if (data.ok) {
        resultEl.className = 'mcp-server-result is-ok';
        // The tool COUNT, from a real tools/list. A green dot that nobody
        // derived from an actual call tells the operator nothing.
        const who = [data.serverName, data.serverVersion].filter(Boolean).join(' ');
        const warn = (data.warnings || []).length ? `\n⚠️ ${data.warnings.join('\n⚠️ ')}` : '';
        resultEl.textContent = `✓ ${data.toolCount} tool${data.toolCount === 1 ? '' : 's'} available`
          + (who ? ` — ${who}` : '')
          + (data.protocolVersion ? ` (protocol ${data.protocolVersion})` : '')
          + warn;
      } else {
        resultEl.className = 'mcp-server-result is-error';
        // The stage matters: a handshake that succeeds and a tools/list that
        // fails is a different problem from a host that never answered.
        resultEl.textContent = `✗ ${data.stage ? `${data.stage}: ` : ''}${data.error || 'Failed'}`;
      }
    } catch (e) {
      resultEl.className = 'mcp-server-result is-error';
      resultEl.textContent = `✗ ${e.message}`;
    } finally {
      btn.disabled = false;
    }
  }

  document.getElementById('int-mcp-add-btn').addEventListener('click', () => {
    const list = document.getElementById('int-mcp-servers');
    const empty = list.querySelector('.mcp-servers-empty');
    if (empty) empty.remove();
    // New rows start DISABLED. An operator pasting a URL should not have the
    // chat reach a half-typed host on the next turn.
    list.appendChild(buildMcpServerRow({ id: '', name: '', url: '', enabled: false }));
  });

  async function connectLocalAI(savedData) {
    const statusEl = document.getElementById('int-localai-status');
    statusEl.innerHTML = integrationBadge('testing', 'Connecting to model service...');
    try {
      const res = await fetch('/api/admin/integrations/test-localai', { method: 'POST', headers: headers() });
      const data = await res.json();
      if (data.ok && data.models) {
        cachedModels = data.models;
        statusEl.innerHTML = integrationBadge('live', `Connected — ${data.models.length} model(s) available`);
        populateModelDropdowns(data.models, savedData);
      } else {
        statusEl.innerHTML = integrationBadge('down', data.error || 'Cannot reach the model service');
        // Still set saved values even if not connected
        setModelDropdownValues(savedData);
      }
    } catch (e) {
      statusEl.innerHTML = integrationBadge('unknown', 'Connection error');
      setModelDropdownValues(savedData);
    }
  }

  // The model dropdowns, defined once and used by both the "connected" and
  // "not connected" paths so the two cannot drift.
  //
  const MODEL_FIELDS = [
    { id: 'int-localai-whisper-model', key: 'localaiWhisperModel', defaultModel: 'Systran/faster-whisper-large-v3' },
    { id: 'int-localai-tts-model', key: 'localaiTtsModel', defaultModel: 'tts-1' },
  ];

  function modelEmptyOption(field) {
    const label = field.defaultModel ? `(default: ${field.defaultModel})` : '(none)';
    return `<option value="">${escapeHtml(label)}</option>`;
  }

  function populateModelDropdowns(models, savedData) {
    for (const field of MODEL_FIELDS) {
      const select = document.getElementById(field.id);
      if (!select) continue;
      const currentVal = savedData ? (savedData[field.key] || '') : '';
      const savedUnavailable = currentVal && models.indexOf(currentVal) === -1
        ? `<option value="${escapeHtml(currentVal)}" selected disabled data-model-state="unavailable">`
          + `${escapeHtml(currentVal)} (unavailable)</option>`
        : '';
      select.innerHTML = modelEmptyOption(field) +
        savedUnavailable +
        models.map(m => `<option value="${escapeHtml(m)}" ${m === currentVal ? 'selected' : ''}>${escapeHtml(m)}</option>`).join('');
    }
  }

  function setModelDropdownValues(savedData) {
    if (!savedData) return;
    for (const field of MODEL_FIELDS) {
      const select = document.getElementById(field.id);
      if (!select) continue;
      const val = savedData[field.key] || '';
      if (val) {
        // The catalogue is unavailable, so the saved value is shown as
        // unverified rather than reintroduced as if it were a valid choice.
        if (!select.querySelector(`option[value="${CSS.escape(val)}"]`)) {
          select.innerHTML = modelEmptyOption(field) +
            `<option value="${escapeHtml(val)}" selected disabled data-model-state="unknown">`
            + `${escapeHtml(val)} (availability unknown)</option>`;
        } else {
          select.value = val;
        }
      }
    }
  }

  function updateIntegrationStatus(elementId, state, label) {
    const el = document.getElementById(elementId);
    if (!el) return;
    el.innerHTML = integrationBadge(state, label);
  }

  function integrationBadge(state, label) {
    const normalized = {
      'not-configured': 'standby',
      error: 'down',
    }[state] || state;
    return `<span class="int-status-badge" data-status-state="${escapeHtml(normalized)}">${escapeHtml(label)}</span>`;
  }

  function updateRedisIntegrationStatus(redis) {
    const statusEl = document.getElementById('int-redis-status');
    const configEl = document.getElementById('int-redis-config');
    if (!statusEl) return;
    // This line READS OUT a host, so a fallback here is not a default -- it is
    // a claim. The old loopback fallback rendered a host:port pair whenever the
    // server had told us nothing, which states a fact we do not have. Say "not
    // configured" instead, which is the thing we actually know. (The address is
    // not quoted here on purpose: this file is served anonymously.)
    const host = redis?.host || '';
    const port = redis?.port || 6379;
    if (redis?.connected) {
      statusEl.innerHTML = integrationBadge('live', 'Connected');
    } else {
      statusEl.innerHTML = integrationBadge(redis?.error ? 'down' : 'standby', redis?.error || 'Not connected');
    }
    if (configEl) configEl.textContent = host ? `${host}:${port}` : 'not configured';
  }

  // Save integrations
  document.getElementById('save-integrations-btn').addEventListener('click', async () => {
    const statusEl = document.getElementById('integrations-status');
    const saveBtn = document.getElementById('save-integrations-btn');
    if (!integrationsLoaded) {
      statusEl.textContent = 'Reload integration settings before saving; nothing was written.';
      statusEl.className = 'status-msg error';
      return;
    }
    const loadedMode = frostNativeMode;
    await refreshFrostRuntime();
    if (frostNativeMode === null || loadedMode !== frostNativeMode) {
      statusEl.textContent = 'Runtime selection is unavailable or changed. Reload integration settings before saving; nothing was written.';
      statusEl.className = 'status-msg error';
      return;
    }
    saveBtn.disabled = true;
    saveBtn.textContent = 'Saving...';
    const data = {
      ...collectElevenlabsSettings(),
      ...collectAzureSpeechSettings(),
      ttsProvider: document.getElementById('int-tts-provider').value,
      sttProvider: document.getElementById('int-stt-provider').value,
      sttAllowedLanguages: document.getElementById('int-stt-allowed-languages').value
        .split(',').map(code => code.trim()).filter(Boolean),
      // Sent as the raw trimmed string. Deliberately NOT parsed here: the
      // server is the only validator, so a browser that disagrees about what
      // counts as a number cannot smuggle a value past the range check or
      // mangle one into something the operator did not type.
      voiceSilenceAfterSpeechMs: document.getElementById('int-voice-silence-after-speech').value.trim(),
      voiceFollowUpEnabled: document.getElementById('int-voice-follow-up-enabled').checked,
      voiceFollowUpSeconds: document.getElementById('int-voice-follow-up-seconds').value.trim(),
      sttStreaming: document.getElementById('int-stt-streaming').checked,
      spotifyBrowserClientId: document.getElementById('int-spotify-browser-client-id').value.trim(),
      localaiUrl: document.getElementById('int-localai-url').value.trim(),
      localaiKey: document.getElementById('int-localai-key').value.trim(),
      writingUrl: document.getElementById('int-writing-url').value.trim(),
      writingModel: document.getElementById('int-writing-model').value.trim(),
      writingApiKey: document.getElementById('int-writing-key').value.trim(),
      localaiWhisperModel: document.getElementById('int-localai-whisper-model').value,
      localaiTtsModel: document.getElementById('int-localai-tts-model').value,
      localaiTtsVoice: document.getElementById('int-localai-tts-voice').value.trim(),
      localaiTtsUrl: document.getElementById('int-localai-tts-url').value.trim(),
      localaiSpeechSpeed: document.getElementById('int-localai-speech-speed').value.trim(),
      localaiWakewordThreshold: document.getElementById('int-localai-wakeword-threshold').value.trim(),
      sttUrl: document.getElementById('int-stt-url').value.trim(),
      coquiTtsUrl: document.getElementById('int-coqui-tts-url').value.trim(),
      openaiApiKey: document.getElementById('int-openai-key').value.trim(),
      openaiTtsVoice: document.getElementById('int-openai-tts-voice').value,
      searxngUrl: document.getElementById('int-searxng-url').value.trim(),
      gaId: document.getElementById('int-ga-id').value.trim(),
      openclawEnabled: document.getElementById('int-openclaw-enabled').checked,
      openclawUrl: document.getElementById('int-openclaw-url').value.trim(),
      openclawPassword: document.getElementById('int-openclaw-password').value.trim(),
      openclawTimeoutMs: document.getElementById('int-openclaw-timeout').value,
      forgeQuickTimeoutMinutes: Number(document.getElementById('int-forge-quick-timeout').value),
      forgeQuickModel: document.getElementById('int-forge-quick-model').value,
      seerrUrl: document.getElementById('int-seerr-url').value.trim(),
      seerrApiKey: document.getElementById('int-seerr-key').value.trim(),
      radarrUrl: document.getElementById('int-radarr-url').value.trim(),
      radarrApiKey: document.getElementById('int-radarr-key').value.trim(),
      sonarrUrl: document.getElementById('int-sonarr-url').value.trim(),
      sonarrApiKey: document.getElementById('int-sonarr-key').value.trim(),
      sabnzbdMonitoringEnabled: document.getElementById('int-sabnzbd-monitoring').checked,
      connectionMonitoring: {
        sourceKind: document.getElementById('int-connections-source').value,
        sourceServerId: document.getElementById('int-connections-source-server').value.trim(),
        enabled: document.getElementById('int-connections-enabled').checked,
        groupIds: document.getElementById('int-connections-groups').value.split(',').map(id => id.trim()).filter(Boolean),
        intervalMs: Number(document.getElementById('int-connections-interval').value),
        host: document.getElementById('int-connections-host').value.trim(),
        signalEnabled: document.getElementById('int-connections-signal').checked,
        whatsappMultiplexed: document.getElementById('int-connections-whatsapp-mux').checked,
      },
      mcpServers: collectMcpServers(),
      lokiUrl: document.getElementById('int-arch-loki').value.trim(),
      grafanaUrl: document.getElementById('int-arch-grafana').value.trim(),
      alloyUrl: document.getElementById('int-arch-alloy').value.trim(),
      openclawHttpUrl: document.getElementById('int-arch-openclaw').value.trim(),
      architectureDiscovery: { unifi: document.getElementById('int-arch-unifi').checked,
        portainer: document.getElementById('int-arch-portainer').checked },
    };

    // Don't send empty keys (means keep current)
    if (!data.localaiKey) delete data.localaiKey;
    if (!data.writingApiKey) delete data.writingApiKey;
    if (!data.openaiApiKey) delete data.openaiApiKey;
    if (!data.openclawPassword) delete data.openclawPassword;
    if (!data.seerrApiKey) delete data.seerrApiKey;
    if (!data.radarrApiKey) delete data.radarrApiKey;
    if (!data.sonarrApiKey) delete data.sonarrApiKey;

    try {
      collectAdditionalCuratorFields(data);
      const res = await fetch('/api/admin/integrations', {
        method: 'PUT', headers: headers(), body: JSON.stringify(filterFrostIntegrationPayload(data, frostNativeMode)),
      });
      if (res.ok) {
        statusEl.textContent = '✓ Integrations saved';
        statusEl.className = 'status-msg success';
        saveBtn.textContent = '✓ Saved!';
        saveBtn.classList.add('btn-saved');
        // Refresh without full reload to maintain connection
        const refreshed = await (await fetch('/api/admin/integrations', { headers: headers() })).json();
        document.getElementById('int-elevenlabs-key').value = '';
        document.getElementById('int-elevenlabs-key').placeholder = refreshed.elevenlabsApiKey || '(not set)';
        document.getElementById('int-elevenlabs-clear-key').checked = false;
        document.getElementById('int-azure-speech-key').value = '';
        document.getElementById('int-azure-speech-key').placeholder = refreshed.azureSpeechApiKey || '(not set)';
        document.getElementById('int-azure-speech-clear-key').checked = false;
        applyAdditionalCuratorFields(refreshed);
        updateSearchIntegrationStatus(refreshed);
        updateIntegrationStatus('int-ga-status', refreshed.gaId ? 'configured' : 'standby', refreshed.gaId ? 'Tracking ID configured' : 'Not configured');
        updateCuratorIntegrationStatus(refreshed);
        updateRedisIntegrationStatus(refreshed.redis);
        updateArchIntegrationStatus(refreshed);
        void refreshFrostRuntime();
        void refreshForgeHealth();
        // Re-rendered from the SAVED state, not from the form. New rows get the
        // id the server assigned, and anything the server rejected or trimmed
        // disappears from the panel instead of sitting there looking accepted.
        applyMcpToForm(refreshed);
      } else {
        const err = await res.json();
        statusEl.textContent = '✕ ' + (err.error || 'Failed');
        statusEl.className = 'status-msg error';
        saveBtn.textContent = '✕ Error';
      }
    } catch (e) {
      statusEl.textContent = '✕ ' + (e.code === 'MEDIA_ADMIN_JSON' ? e.message : 'Connection error');
      statusEl.className = 'status-msg error';
      saveBtn.textContent = '✕ Error';
    }
    setTimeout(() => {
      statusEl.textContent = '';
      saveBtn.textContent = '💾 Save Service Integrations';
      saveBtn.disabled = frostNativeMode === null || !integrationsLoaded;
      saveBtn.classList.remove('btn-saved');
    }, 2500);
  });

  // The model refresh also verifies the configured service connection.
  document.getElementById('refresh-models-btn').addEventListener('click', async () => {
    const btn = document.getElementById('refresh-models-btn');
    const statusEl = document.getElementById('int-localai-status');
    const currentSelections = getCurrentModelSelections();
    statusEl.innerHTML = integrationBadge('testing', 'Connecting to model service...');
    btn.disabled = true;
    btn.textContent = '⏳ Loading...';
    try {
      const res = await fetch('/api/admin/integrations/test-localai', { method: 'POST', headers: headers() });
      const data = await res.json();
      if (data.ok && data.models) {
        cachedModels = data.models;
        populateModelDropdowns(data.models, currentSelections);
        statusEl.innerHTML = integrationBadge('live', `Connected — ${data.models.length} model(s) available`);
        btn.textContent = `✓ ${data.models.length} models loaded`;
        btn.classList.add('btn-saved');
      } else {
        statusEl.innerHTML = integrationBadge('down', data.error || 'Cannot reach the model service');
        btn.textContent = '✕ Failed to load';
      }
    } catch {
      statusEl.innerHTML = integrationBadge('unknown', 'Connection error');
      btn.textContent = '✕ Connection error';
    }
    setTimeout(() => {
      btn.textContent = '🔄 Refresh Models';
      btn.disabled = false;
      btn.classList.remove('btn-saved');
    }, 2500);
  });

  function getCurrentModelSelections() {
    return {
      localaiWhisperModel: document.getElementById('int-localai-whisper-model').value,
      localaiTtsModel: document.getElementById('int-localai-tts-model').value,
    };
  }

  // Test SearXNG
  document.getElementById('test-searxng-btn').addEventListener('click', async () => {
    const statusEl = document.getElementById('int-searxng-status');
    statusEl.innerHTML = integrationBadge('testing', 'Testing...');
    try {
      const res = await fetch('/api/admin/integrations/test-searxng', { method: 'POST', headers: headers() });
      const data = await res.json();
      if (data.ok) {
        statusEl.innerHTML = integrationBadge('live', 'Saved search endpoint responded (HTTP only)');
      } else {
        statusEl.innerHTML = integrationBadge('down', `Failed: ${data.error}`);
      }
    } catch (e) {
      statusEl.innerHTML = integrationBadge('unknown', 'Connection error');
    }
  });

  // Reveal/hide secret fields
  document.querySelectorAll('.btn-reveal').forEach(btn => {
    btn.addEventListener('click', () => {
      const target = document.getElementById(btn.dataset.target);
      if (target) {
        target.type = target.type === 'password' ? 'text' : 'password';
        const label = target.labels?.[0]?.textContent.trim() || 'secret';
        btn.setAttribute('aria-label', (target.type === 'password' ? 'Show ' : 'Hide ') + label);
        btn.setAttribute('aria-pressed', String(target.type === 'text'));
      }
    });
    const target = document.getElementById(btn.dataset.target);
    btn.setAttribute('aria-label', 'Show ' + (target?.labels?.[0]?.textContent.trim() || 'secret'));
    btn.setAttribute('aria-pressed', 'false');
  });

  // Load integrations when panel is shown
  document.querySelectorAll('.sidebar-link[data-panel="integrations"]').forEach(link => {
    link.addEventListener('click', () => {
      if (!integrationsLoaded) loadIntegrations();
    });
  });

  // ---- CREDENTIALS ----
  document.getElementById('save-creds-btn').addEventListener('click', async () => {
    const statusEl = document.getElementById('creds-status');
    const data = {
      currentPassword: document.getElementById('cred-current').value,
      newUsername: document.getElementById('cred-username').value.trim(),
      newPassword: document.getElementById('cred-password').value,
      ...window.snfxAuthSession.factor(document.getElementById('cred-factor').value),
    };

    if (!data.currentPassword) {
      statusEl.textContent = 'Please enter your current password';
      statusEl.className = 'status-msg error';
      return;
    }

    const res = await fetch('/api/admin/credentials', { method: 'PUT', headers: headers(), body: JSON.stringify(data) });
    const result = await res.json();

    if (res.ok) {
      await fetchCsrf();
      void loadUsers();
      statusEl.textContent = '✓ Credentials updated';
      statusEl.className = 'status-msg success';
      document.getElementById('cred-current').value = '';
      document.getElementById('cred-username').value = '';
      document.getElementById('cred-password').value = '';
      document.getElementById('cred-factor').value = '';
      window.SNFXAccountSecurity.clearSecrets();
      void window.SNFXAccountSecurity.load();
    } else {
      statusEl.textContent = '✕ ' + (result.error || 'Failed');
      statusEl.className = 'status-msg error';
    }
    setTimeout(() => { statusEl.textContent = ''; }, 4000);
  });

  const socialReportState = {
    google: { loaded: false, busy: false, dirty: false },
    linkedin: { loaded: false, busy: false, dirty: false },
  };
  const socialReportElement = (group, name) => document.getElementById(
    (group === 'google' ? 'int-ga-report-' : 'db-li-report-') + name);

  function updateSocialReportControls(group) {
    const state = socialReportState[group];
    const disabled = !state.loaded || state.busy;
    socialReportElement(group, 'save').disabled = disabled;
    socialReportElement(group, 'reload').disabled = state.busy;
    if (group === 'google') {
      document.getElementById('int-ga-property').disabled = disabled;
      socialReportElement(group, 'key').disabled = disabled;
      socialReportElement(group, 'clear').disabled = disabled;
    } else {
      for (const id of ['db-li-client-id', 'db-li-client-secret', 'db-li-redirect-uri', 'db-li-profile-access', 'db-li-analytics', 'db-li-shared', 'db-li-link-btn']) {
        document.getElementById(id).disabled = disabled;
      }
    }
  }

  function linkedInSettingsFromForm() {
    return {
      clientId: document.getElementById('db-li-client-id').value.trim(),
      clientSecret: document.getElementById('db-li-client-secret').value,
      redirectUri: document.getElementById('db-li-redirect-uri').value.trim(),
      profileAccess: document.getElementById('db-li-profile-access').value,
      analyticsEnabled: document.getElementById('db-li-analytics').checked,
      sharedConnection: document.getElementById('db-li-shared').checked,
    };
  }

  async function socialReportRequest(body, group = 'google') {
    if (body !== undefined && !csrfToken) await fetchCsrf();
    const response = await fetch(group === 'linkedin' ? '/social/api/admin/settings' : '/social/api/insights/settings', {
      method: body === undefined ? 'GET' : 'PUT', headers: headers(), cache: 'no-store',
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || 'Report access could not be loaded or saved.');
    if (group === 'linkedin') {
      const settings = result?.linkedin;
      if (!settings || typeof settings.clientId !== 'string' || typeof settings.clientSecret !== 'string'
          || typeof settings.redirectUri !== 'string' || !['openid', 'basic'].includes(settings.profileAccess)
          || typeof settings.analyticsEnabled !== 'boolean' || typeof settings.sharedConnection !== 'boolean') {
        throw new Error('Invalid LinkedIn settings response. Reload before saving.');
      }
      return settings;
    }
    if (!result || typeof result.propertyId !== 'string'
      || typeof result.credentialsConfigured !== 'boolean'
      || typeof result.linkedinAnalyticsEnabled !== 'boolean') {
      throw new Error('Invalid report settings response. Reload before saving.');
    }
    return result;
  }

  function applySocialReportAccess(group, settings) {
    if (group === 'google') {
      document.getElementById('int-ga-property').value = settings.propertyId;
      socialReportElement(group, 'key').value = '';
      socialReportElement(group, 'key-state').textContent = settings.credentialsConfigured
        ? 'A report key is stored. Leave blank to keep it; paste JSON only to replace it.'
        : 'No report key is stored. Website tracking is independent and stays unchanged.';
    } else {
      document.getElementById('db-li-client-id').value = settings.clientId;
      document.getElementById('db-li-client-secret').value = settings.clientSecret;
      document.getElementById('db-li-redirect-uri').value = settings.redirectUri;
      document.getElementById('db-li-profile-access').value = settings.profileAccess;
      document.getElementById('db-li-analytics').checked = settings.analyticsEnabled;
      document.getElementById('db-li-shared').checked = settings.sharedConnection;
    }
  }

  async function loadSocialReportAccess(group) {
    const state = socialReportState[group];
    if (state.busy || state.dirty) return;
    state.busy = true;
    state.loaded = false;
    updateSocialReportControls(group);
    const status = socialReportElement(group, 'status');
    status.className = 'status-msg';
    status.textContent = group === 'linkedin' ? 'Loading connection...' : 'Loading report access...';
    try {
      applySocialReportAccess(group, await socialReportRequest(undefined, group));
      state.loaded = true;
      status.textContent = '';
    } catch (error) {
      status.className = 'status-msg error';
      status.textContent = error.message + (group === 'linkedin'
        ? ' Nothing was written. Use Reload settings to retry.'
        : ' Nothing was written. Use Reload Report Settings to retry.');
    } finally {
      state.busy = false;
      updateSocialReportControls(group);
    }
  }

  async function saveSocialReportAccess(group, clear = false) {
    const state = socialReportState[group];
    if (!state.loaded || state.busy) return false;
    if (clear && !window.confirm('Remove the Google report key? Website tracking stays enabled.')) return false;
    const body = group === 'linkedin'
      ? { linkedin: linkedInSettingsFromForm() }
      : clear ? { clearCredentials: true } : {
        propertyId: document.getElementById('int-ga-property').value.trim(),
        serviceAccountJson: socialReportElement(group, 'key').value,
      };
    state.busy = true;
    updateSocialReportControls(group);
    const status = socialReportElement(group, 'status');
    status.className = 'status-msg';
    status.textContent = group === 'linkedin' ? 'Saving connection...' : 'Saving report access...';
    try {
      applySocialReportAccess(group, await socialReportRequest(body, group));
      state.dirty = false;
      if (group === 'linkedin') void checkDbStatus();
      status.className = 'status-msg success';
      status.textContent = group === 'linkedin'
        ? 'Connection saved. Reconnect only for changed credentials or permissions.'
        : clear ? 'Report key removed. Website tracking is unchanged.'
          : 'Saved securely. Open Website Insights to verify property access; a saved key is not proof reports can be read.';
      return true;
    } catch (error) {
      status.className = 'status-msg error';
      status.textContent = error.message + ' Your input has been kept for correction or retry.';
      return false;
    } finally {
      state.busy = false;
      updateSocialReportControls(group);
    }
  }

  for (const group of ['google', 'linkedin']) {
    socialReportElement(group, 'save').addEventListener('click', () => void saveSocialReportAccess(group));
    socialReportElement(group, 'reload').addEventListener('click', () => {
      const state = socialReportState[group];
      if (state.dirty && !window.confirm(group === 'linkedin'
        ? 'Discard unsaved LinkedIn changes and reload?' : 'Discard unsaved report-access changes and reload?')) return;
      state.dirty = false;
      void loadSocialReportAccess(group);
    });
    const inputs = group === 'google'
      ? [document.getElementById('int-ga-property'), socialReportElement(group, 'key')]
      : ['db-li-client-id', 'db-li-client-secret', 'db-li-redirect-uri', 'db-li-profile-access', 'db-li-analytics', 'db-li-shared']
        .map(id => document.getElementById(id));
    inputs.forEach(input => input.addEventListener('input', () => { socialReportState[group].dirty = true; }));
  }
  socialReportElement('google', 'clear').addEventListener('click', () => void saveSocialReportAccess('google', true));
  compactAdminHelp(document.getElementById('admin-dashboard'));
  initAdminHelp();
  initAdminActions(document.getElementById('admin-dashboard'));

  // ---- DATABASE & SERVICES PANEL ----
  let databaseSettingsLoaded = false;
  let databaseSettingsBusy = false;
  let databaseSettingsDirty = false;
  let databaseSettingsRevision = 0;
  async function loadDatabaseSettings() {
    if (databaseSettingsBusy || databaseSettingsDirty) return;
    databaseSettingsBusy = true;
    databaseSettingsLoaded = false;
    document.getElementById('db-save-btn').disabled = true;
    document.getElementById('db-reload-btn').disabled = true;
    if (moduleInstalled('social')) void loadSocialReportAccess('linkedin');
    const statusEl = document.getElementById('db-save-status');
    statusEl.className = 'status-msg';
    statusEl.textContent = 'Loading database and social settings...';
    try {
      const res = await fetch('/api/admin/storage/settings', { headers: headers(), cache: 'no-store' });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const settings = await res.json();
      if (!settings || typeof settings !== 'object' || Array.isArray(settings)
        || !['postgres', 'redis', 'linkedin', 'instagram', 'embeddings'].some(key => key in settings)
        || ['postgres', 'redis', 'linkedin', 'instagram', 'embeddings'].some(key =>
          settings[key] !== undefined && (!settings[key] || typeof settings[key] !== 'object' || Array.isArray(settings[key])))) {
        throw new Error('Invalid database and social settings response');
      }
      if (databaseSettingsDirty) {
        throw new Error('Unsaved edits were made while settings were loading');
      }

      // NO CLIENT-SIDE FALLBACK ADDRESS. These two fields used to fall back to
      // hardcoded LAN addresses, which was a leak with teeth rather than a
      // display hint: the value is written INTO the form field, so an author
      // who saved without noticing stored the LAN host as real configuration.
      //
      // Empty is correct, and it is not a new default -- the server already
      // owns one. social/db.js resolves the postgres host from opts, then
      // PG_HOST, then its own constant; redis goes through lib/redisDefaults.
      // An empty string is falsy, so it falls through to exactly the same
      // answer the fallback was hardcoding. The effective behaviour is
      // unchanged; what changes is that the address is no longer disclosed to
      // anyone who can fetch this file, and no longer silently persisted.
      //
      // Substituting a non-routable example instead would be worse than either:
      // it looks like a hint but is a real value, so saving it would break the
      // database connection for real.
      //
      // The addresses are deliberately not quoted in this comment. This file is
      // served to anonymous clients, so a comment naming them would reintroduce
      // the exact disclosure the change removes -- which the static-surface
      // sweep caught when this comment was first written with them in.
      //
      // `|| ''` is already the established pattern in this function -- the
      // password field two lines down has always used it.
      document.getElementById('db-pg-host').value = settings.postgres?.host || '';
      document.getElementById('db-pg-port').value = settings.postgres?.port || 5432;
      document.getElementById('db-pg-database').value = settings.postgres?.database || '';
      document.getElementById('db-pg-user').value = settings.postgres?.user || '';
      document.getElementById('db-pg-password').value = settings.postgres?.password || '';

      document.getElementById('db-redis-host').value = settings.redis?.host || '';
      document.getElementById('db-redis-port').value = settings.redis?.port || 6379;

      document.getElementById('db-emb-enabled').checked = !!settings.embeddings?.enabled;
      document.getElementById('db-emb-model').value = settings.embeddings?.model || 'nomic-embed-text:latest';
      document.getElementById('db-emb-dimensions').value = settings.embeddings?.dimensions || 768;

      document.getElementById('db-ig-client-id').value = settings.instagram?.clientId || '';
      document.getElementById('db-ig-client-secret').value = settings.instagram?.clientSecret || '';
      document.getElementById('db-ig-redirect-uri').value = settings.instagram?.redirectUri || '';
      databaseSettingsLoaded = true;
      statusEl.textContent = '';
    } catch (error) {
      console.error('Failed to load database and social settings:', error);
      statusEl.className = 'status-msg error';
      statusEl.textContent = 'Settings could not be loaded: ' + error.message + '. Nothing was written. Reload before saving.';
    } finally {
      databaseSettingsBusy = false;
      document.getElementById('db-save-btn').disabled = !databaseSettingsLoaded;
      document.getElementById('db-reload-btn').disabled = false;
    }

    // Auto-check live connection status
    checkDbStatus();
  }

  // The badge for a token, not for a config block. `status.linkedin` is
  // computed server-side by lib/oauthAccountStatus.js from the stored token's
  // expiry — client id being filled in means nothing here, because a token
  // expires while the credentials that fetched it sit there looking healthy.
  // Colours are borrowed from the PostgreSQL/Redis badges above deliberately:
  // green live, yellow needs attention but still works, red broken.
  function renderLinkedInStatus(el, li, atRisk) {
    if (!el) return;
    const info = li || { state: 'not_linked' };
    const who = info.accountName ? ` as ${escapeHtml(info.accountName)}` : '';
    const expiry = info.expiresAt ? formatTokenExpiry(info.expiresAt) : '';
    // A scheduled post due AFTER the token dies is a certain failure that is
    // knowable now. Rendered only for a real number: `null` means the count
    // could not be taken, and silence is the honest rendering of that —
    // printing "0 at risk" from a failed query would be the same lie this
    // badge was built to stop telling.
    const risk = (typeof atRisk === 'number' && atRisk > 0)
      ? ` <strong>${atRisk === 1 ? '1 scheduled post is' : `${atRisk} scheduled posts are`} due after it expires and will fail.</strong>`
      : '';

    if (info.state === 'connected') {
      el.innerHTML = `<span class="status-dot green"></span> Connected${who}${expiry ? ` — token valid until ${escapeHtml(expiry)}` : ''}${risk}`;
      el.className = risk ? 'integration-status warning' : 'integration-status connected';
    } else if (info.state === 'expiring') {
      const days = info.expiresInDays === 1 ? '1 day' : `${info.expiresInDays} days`;
      el.innerHTML = `<span class="status-dot yellow"></span> Connected${who} — token expires in ${escapeHtml(days)} (${escapeHtml(expiry)}), reconnect soon${risk}`;
      el.className = 'integration-status warning';
    } else if (info.state === 'unknown_expiry') {
      el.innerHTML = `<span class="status-dot yellow"></span> Connected${who} — no expiry recorded`;
      el.className = 'integration-status warning';
    } else if (info.state === 'expired') {
      el.innerHTML = `<span class="status-dot red"></span> Token expired${expiry ? ` on ${escapeHtml(expiry)}` : ''} — reconnect to resume posting${risk}`;
      el.className = 'integration-status error';
    } else if (info.state === 'unavailable') {
      el.innerHTML = '<span class="status-dot red"></span> Unable to check LinkedIn connection';
      el.className = 'integration-status error';
    } else {
      el.innerHTML = '<span class="status-dot yellow"></span> Not connected — authorise LinkedIn to enable posting';
      el.className = 'integration-status warning';
    }
  }

  function formatTokenExpiry(iso) {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '';
    return window.SNFXTime.date(iso, { day: 'numeric', month: 'short', year: 'numeric' }, 'en-GB');
  }

  let dbStatusRevision = 0;
  async function checkDbStatus() {
    const revision = ++dbStatusRevision;
    const pgStatus = document.getElementById('db-pg-status');
    const redisStatus = document.getElementById('db-redis-status');
    const liStatus = document.getElementById('db-li-status');
    const embStatus = document.getElementById('db-emb-status');
    try {
      const res = await fetch(moduleInstalled('social') ? '/social/api/status' : '/api/admin/storage/status', { headers: headers(), cache: 'no-store' });
      if (!res.ok) throw new Error('Status check failed');
      const status = await res.json();
      if (revision !== dbStatusRevision) return;

      if (status.postgres && status.tables) {
        pgStatus.innerHTML = '<span class="status-dot green"></span> Connected &amp; migrated';
        pgStatus.className = 'integration-status connected';
      } else if (status.postgres) {
        pgStatus.innerHTML = '<span class="status-dot yellow"></span> Connected — run migration';
        pgStatus.className = 'integration-status warning';
      } else {
        pgStatus.innerHTML = '<span class="status-dot red"></span> Not connected';
        pgStatus.className = 'integration-status error';
      }

      if (status.redis) {
        redisStatus.innerHTML = '<span class="status-dot green"></span> Connected';
        redisStatus.className = 'integration-status connected';
      } else {
        redisStatus.innerHTML = `<span class="status-dot yellow"></span> ${escapeHtml(status.redisError || 'Not running (scheduling unavailable)')}`;
        redisStatus.className = 'integration-status warning';
      }
      updateRedisIntegrationStatus({
        ...(status.redisConfig || {}),
        connected: !!status.redis,
        error: status.redisError || '',
      });

      renderLinkedInStatus(liStatus, status.linkedin, status.linkedinScheduledAtRisk);
      const connectionScope = document.getElementById('db-li-scope');
      if (connectionScope) connectionScope.textContent = status.linkedin?.connectionScope === 'shared'
        ? 'Shared across signed-in users' : status.linkedin?.connectionScope === 'personal' ? 'Per site login' : 'Unavailable';
      const reportStatus = document.getElementById('db-li-report-access');
      if (reportStatus) {
        const access = status.linkedinReporting;
        reportStatus.textContent = access?.state === 'granted'
          ? 'Read permission granted — verify reports in Insights'
          : access?.state === 'permission_required' ? 'Reconnect to grant analytics permission'
            : access?.state === 'expired' ? 'Reconnect to renew report access'
              : access?.state === 'not_linked' ? 'No linked account'
                : 'Report permission unavailable';
      }
      if (embStatus) {
        const presentation = window.SNFXEmbeddingStatus.format(status.embeddings);
        embStatus.textContent = presentation.text;
        embStatus.className = presentation.className;
      }
    } catch {
      if (revision !== dbStatusRevision) return;
      pgStatus.innerHTML = '<span class="status-dot red"></span> Unable to check status';
      pgStatus.className = 'integration-status error';
      if (liStatus) {
        liStatus.innerHTML = '<span class="status-dot red"></span> Unable to check status';
        liStatus.className = 'integration-status error';
      }
      const reportStatus = document.getElementById('db-li-report-access');
      if (reportStatus) reportStatus.textContent = 'Unable to check report permission';
      const connectionScope = document.getElementById('db-li-scope');
      if (connectionScope) connectionScope.textContent = 'Unavailable';
    }
  }
  document.getElementById('db-li-refresh-btn').addEventListener('click', () => void checkDbStatus());

  document.querySelectorAll('#panel-integrations [id^="db-"]').forEach(input => {
    if (input.matches('input, select, textarea') && !input.id.startsWith('db-li-')) {
      input.addEventListener('input', () => {
        databaseSettingsDirty = true;
        databaseSettingsRevision++;
      });
    }
  });
  document.getElementById('db-reload-btn').addEventListener('click', () => {
    if (databaseSettingsDirty && !window.confirm('Discard unsaved database and social settings and reload?')) return;
    databaseSettingsDirty = false;
    void loadDatabaseSettings();
  });
  window.addEventListener('beforeunload', event => {
    if (databaseSettingsDirty || Object.values(socialReportState).some(state => state.dirty)) {
      event.preventDefault();
      event.returnValue = '';
    }
  });

  // Test PostgreSQL connection
  if (document.getElementById('db-test-pg-btn')) {
    document.getElementById('db-test-pg-btn').addEventListener('click', async () => {
      const statusEl = document.getElementById('db-pg-status');
      statusEl.textContent = 'Testing...';
      statusEl.className = 'integration-status';
      try {
        const body = {
          host: document.getElementById('db-pg-host').value,
          port: parseInt(document.getElementById('db-pg-port').value, 10),
          database: document.getElementById('db-pg-database').value,
          user: document.getElementById('db-pg-user').value,
          password: document.getElementById('db-pg-password').value || '••••••••',
        };
        const res = await fetch('/api/admin/storage/test-db', {
          method: 'POST',
          headers: headers(),
          body: JSON.stringify(body),
        });
        const result = await res.json();
        if (result.success) {
          statusEl.innerHTML = '<span class="status-dot green"></span> Connected';
          statusEl.className = 'integration-status connected';
        } else {
          statusEl.innerHTML = '<span class="status-dot red"></span> ' + (result.error || 'Failed');
          statusEl.className = 'integration-status error';
        }
      } catch (e) {
        statusEl.innerHTML = '<span class="status-dot red"></span> ' + e.message;
        statusEl.className = 'integration-status error';
      }
    });
  }

  // Test Redis connection
  if (document.getElementById('db-test-redis-btn')) {
    document.getElementById('db-test-redis-btn').addEventListener('click', async () => {
      const statusEl = document.getElementById('db-redis-status');
      statusEl.textContent = 'Testing...';
      statusEl.className = 'integration-status';
      try {
        const body = {
          host: document.getElementById('db-redis-host').value,
          port: parseInt(document.getElementById('db-redis-port').value, 10),
        };
        const res = await fetch('/api/admin/integrations/test-redis', {
          method: 'POST',
          headers: headers(),
          body: JSON.stringify(body),
        });
        const result = await res.json();
        if (result.ok) {
          statusEl.innerHTML = '<span class="status-dot green"></span> Connected — PONG received';
          statusEl.className = 'integration-status connected';
          updateRedisIntegrationStatus({ host: result.host || body.host, port: result.port || body.port, connected: true });
        } else {
          statusEl.innerHTML = '<span class="status-dot red"></span> ' + (result.error || 'Failed');
          statusEl.className = 'integration-status error';
          updateRedisIntegrationStatus({ host: body.host, port: body.port, connected: false, error: result.error || 'Failed' });
        }
      } catch (e) {
        statusEl.innerHTML = '<span class="status-dot red"></span> ' + e.message;
        statusEl.className = 'integration-status error';
      }
    });
  }

  // Save database settings
  if (document.getElementById('db-save-btn')) {
    document.getElementById('db-save-btn').addEventListener('click', async () => {
      if (!databaseSettingsLoaded || databaseSettingsBusy) return;
      databaseSettingsBusy = true;
      const savedRevision = databaseSettingsRevision;
      const statusEl = document.getElementById('db-save-status');
      const saveBtn = document.getElementById('db-save-btn');
      saveBtn.disabled = true;
      document.getElementById('db-reload-btn').disabled = true;
      saveBtn.textContent = 'Saving...';
      const settings = {
        postgres: {
          host: document.getElementById('db-pg-host').value,
          port: parseInt(document.getElementById('db-pg-port').value, 10),
          database: document.getElementById('db-pg-database').value,
          user: document.getElementById('db-pg-user').value,
          password: document.getElementById('db-pg-password').value,
        },
        redis: {
          host: document.getElementById('db-redis-host').value,
          port: parseInt(document.getElementById('db-redis-port').value, 10),
        },
        embeddings: {
          enabled: document.getElementById('db-emb-enabled').checked,
          model: document.getElementById('db-emb-model').value,
          dimensions: parseInt(document.getElementById('db-emb-dimensions').value, 10),
        },
        instagram: {
          clientId: document.getElementById('db-ig-client-id').value,
          clientSecret: document.getElementById('db-ig-client-secret').value,
          redirectUri: document.getElementById('db-ig-redirect-uri').value,
        },
      };

      if (!moduleInstalled('social')) delete settings.instagram;
      try {
        const res = await fetch('/api/admin/storage/settings', {
          method: 'PUT',
          headers: headers(),
          body: JSON.stringify(settings),
        });
        if (res.ok) {
          const result = await res.json();
          databaseSettingsDirty = databaseSettingsRevision !== savedRevision;
          statusEl.textContent = result.embeddingsRebuildStarted
            ? '✓ Settings saved — site knowledge rebuild started'
            : '✓ Settings saved';
          if (databaseSettingsDirty) statusEl.textContent += ' — newer edits are still unsaved';
          statusEl.className = 'status-msg success';
          saveBtn.textContent = '✓ Saved!';
          saveBtn.classList.add('btn-saved');
          await checkDbStatus();
        } else {
          const err = await res.json();
          statusEl.textContent = '✕ ' + (err.error || 'Failed');
          statusEl.className = 'status-msg error';
          saveBtn.textContent = '✕ Error';
        }

      } catch (e) {
        statusEl.textContent = '✕ ' + e.message;
        statusEl.className = 'status-msg error';
        saveBtn.textContent = '✕ Error';
      }
      setTimeout(() => {
        if (statusEl.classList.contains('success') && !databaseSettingsDirty) statusEl.textContent = '';
        saveBtn.textContent = '💾 Save Database & Social Settings';
        databaseSettingsBusy = false;
        saveBtn.disabled = !databaseSettingsLoaded;
        document.getElementById('db-reload-btn').disabled = false;
        saveBtn.classList.remove('btn-saved');
      }, 2500);
    });
  }

  if (document.getElementById('db-emb-rebuild-btn')) {
    document.getElementById('db-emb-rebuild-btn').addEventListener('click', async () => {
      const button = document.getElementById('db-emb-rebuild-btn');
      const statusEl = document.getElementById('db-emb-status');
      const embeddingSettings = {
        enabled: document.getElementById('db-emb-enabled').checked,
        model: document.getElementById('db-emb-model').value,
        dimensions: parseInt(document.getElementById('db-emb-dimensions').value, 10),
      };
      if (!embeddingSettings.enabled) {
        statusEl.textContent = 'Error — enable embeddings before rebuilding';
        statusEl.className = 'integration-status error';
        return;
      }
      button.disabled = true;
      statusEl.textContent = 'Validating settings and starting the site knowledge rebuild...';
      statusEl.className = 'integration-status warning';
      try {
        const saveRes = await fetch('/api/admin/storage/settings', {
          method: 'PUT',
          headers: headers(),
          body: JSON.stringify({ embeddings: embeddingSettings }),
        });
        const saveResult = await saveRes.json();
        if (!saveRes.ok) throw new Error(saveResult.error || 'Embedding settings could not be saved');

        if (!saveResult.embeddingsRebuildStarted) {
          const rebuildRes = await fetch('/api/admin/storage/embeddings/rebuild', {
            method: 'POST',
            headers: headers(),
            body: JSON.stringify({ limit: 500 }),
          });
          const rebuildResult = await rebuildRes.json();
          if (!rebuildRes.ok) throw new Error(rebuildResult.error || 'Rebuild failed');
        }

        statusEl.textContent = 'Indexing — rebuild started in the background';
        statusEl.className = 'integration-status warning';
        await checkDbStatus();
      } catch (err) {
        statusEl.textContent = 'Error — ' + err.message;
        statusEl.className = 'integration-status error';
      } finally {
        button.disabled = false;
      }
    });
  }

  // A Link button that sits directly beneath a credentials form and then ignores
  // what is typed there is a trap: the browser shows the new client id, the
  // server redirects using the previously saved one, and the error comes back
  // from the PROVIDER pointing at nothing the author can see on screen. That
  // cost most of a day once. So Link saves this provider's credentials first,
  // then starts the flow.
  //
  // Only this provider's section is sent. PUT /social/api/admin/settings merges
  // per section and skips sections the body omits, so Postgres and Redis are
  // untouched -- important, because those fields may be half-edited, and saving
  // them as a side effect of clicking "Link" would be its own silent damage.
  // A masked secret is discarded server-side, so re-sending the mask is a no-op
  // rather than a way to overwrite the real secret with bullets.
  async function linkSocialAccount(provider, opts) {
    const statusEl = document.getElementById(opts.statusId);
    const creds = provider === 'linkedin' ? linkedInSettingsFromForm() : {
      clientId: (document.getElementById(opts.clientIdId) || {}).value || '',
      clientSecret: (document.getElementById(opts.clientSecretId) || {}).value || '',
      redirectUri: (document.getElementById(opts.redirectUriId) || {}).value || '',
    };

    // Refuse before saving anything if the form is obviously incomplete. The
    // provider's own error for this is generic and arrives after a redirect.
    if (!creds.clientId || !creds.clientSecret) {
      statusEl.textContent = '✕ Enter the Client ID and Client Secret first';
      statusEl.className = 'status-msg error';
      return;
    }

    try {
      if (provider === 'linkedin') {
        const report = socialReportState.linkedin;
        if (!report.loaded || report.busy) {
          throw new Error('Load LinkedIn settings before connecting.');
        }
      }
      statusEl.textContent = 'Saving credentials...';
      statusEl.className = 'status-msg';
      if (provider === 'linkedin') {
        if (!await saveSocialReportAccess('linkedin')) {
          throw new Error(socialReportElement('linkedin', 'status').textContent + ' Connection was not started.');
        }
      } else {
        const saved = await fetch('/social/api/admin/settings', {
          method: 'PUT',
          headers: headers(),
          body: JSON.stringify({ [provider]: creds }),
        });
        if (!saved.ok) {
          let reason = '';
          try { reason = ((await saved.json()) || {}).error || ''; } catch {}
          statusEl.textContent = '✕ Could not save credentials' + (reason ? ': ' + reason : '');
          statusEl.className = 'status-msg error';
          return;
        }
      }

      const res = await fetch('/social/api/oauth/' + provider, { headers: headers() });
      const data = await res.json();
      if (data.url) {
        statusEl.textContent = 'Redirecting to ' + opts.label + '...';
        statusEl.className = 'status-msg success';
        window.location.href = data.url;
      } else {
        statusEl.textContent = '✕ ' + (data.error || 'No OAuth URL — check the credentials above');
        statusEl.className = 'status-msg error';
      }
    } catch (e) {
      statusEl.textContent = '✕ ' + e.message;
      statusEl.className = 'status-msg error';
    }
  }

  // Link LinkedIn Account (triggers OAuth flow)
  if (document.getElementById('db-li-link-btn')) {
    document.getElementById('db-li-link-btn').addEventListener('click', () =>
      linkSocialAccount('linkedin', {
        label: 'LinkedIn',
        statusId: 'db-li-link-status',
        clientIdId: 'db-li-client-id',
        clientSecretId: 'db-li-client-secret',
        redirectUriId: 'db-li-redirect-uri',
      }));
  }

  // Link Instagram Account (triggers OAuth flow)
  if (document.getElementById('db-ig-link-btn')) {
    document.getElementById('db-ig-link-btn').addEventListener('click', () =>
      linkSocialAccount('instagram', {
        label: 'Instagram',
        statusId: 'db-ig-link-status',
        clientIdId: 'db-ig-client-id',
        clientSecretId: 'db-ig-client-secret',
        redirectUriId: 'db-ig-redirect-uri',
      }));
  }

  // ---- OAUTH CALLBACK RESULT ----
  // social/router.js redirects back here after an OAuth callback and puts the
  // outcome in the query string.
  //
  // --- SECURITY: `oauth_detail` and `oauth_error` are text the OAuth PROVIDER
  // supplied (LinkedIn / Facebook). They are attacker-influenceable and are
  // written with textContent ONLY. Never innerHTML, and deliberately not via
  // escapeHtml into a template either -- textContent is a guarantee the DOM
  // enforces, whereas an escaping convention is something a later edit can
  // forget. The server already bounds both values; they are re-bounded here so
  // this holds regardless of what reaches the page. ---
  (function showOAuthResult() {
    const params = new URLSearchParams(window.location.search);
    const connected = params.get('connected');
    const oauthError = params.get('oauth_error');
    if (!connected && !oauthError) return;

    const STATUS_EL = new Map([
      ['linkedin', 'db-li-link-status'],
      ['instagram', 'db-ig-link-status'],
    ]);
    const LABEL = new Map([['linkedin', 'LinkedIn'], ['instagram', 'Instagram']]);
    // --- Maps rather than object literals, because the REASONS lookup key comes
    // straight from the query string. `REASONS['toString']` on a literal returns
    // a FUNCTION, which then stringifies into the page as "function toString() {
    // [native code] }". Cosmetic rather than dangerous -- it is written with
    // textContent like everything else -- but it is the same own-property
    // confusion that lib/oauthTokenError.js uses Object.hasOwn to avoid, and
    // leaving it here while writing that module would be incoherent.
    //
    // STATUS_EL and LABEL are keyed on `provider` and were NOT reachable this
    // way: an unrecognised provider resolves no status element and returns
    // early. They are Maps for uniformity, not because they were exploitable. ---
    const REASONS = new Map([
      ['invalid_state', 'the security check failed — the link request expired, was already used, ' +
        'or did not start from this page. Click Link again.'],
      ['missing_code', 'the provider returned no authorization code.'],
      ['linkedin_failed', 'the token exchange with LinkedIn failed.'],
      ['instagram_failed', 'the token exchange with Instagram failed.'],
    ]);
    // Only offered when the server had nothing to add. A named cause REPLACES
    // the pointer to the log rather than sitting beside it: "see the server log"
    // next to an explanation reads as though the message is incomplete, and
    // sends the reader to a machine to re-read what is already on screen.
    const NO_DETAIL_HINT = new Map([
      ['linkedin_failed', ' See the server log.'],
      ['instagram_failed', ' See the server log.'],
    ]);

    const which = connected || params.get('provider') || '';
    const statusEl = document.getElementById(STATUS_EL.get(which));
    if (!statusEl) return;

    if (connected) {
      statusEl.textContent = '✓ ' + (LABEL.get(connected) || connected) + ' account linked';
      statusEl.className = 'status-msg success';
    } else {
      const detail = (params.get('oauth_detail') || '').slice(0, 200);
      const reason = REASONS.get(oauthError) ||
        ('the provider reported "' + oauthError.slice(0, 64) + '".');
      const tail = detail ? ' ' + detail : (NO_DETAIL_HINT.get(oauthError) || '');
      statusEl.textContent = '✕ ' + (LABEL.get(which) || 'Account') + ' link failed — ' + reason + tail;
      statusEl.className = 'status-msg error';
    }

    // Drop the parameters so a refresh does not re-show a stale outcome.
    window.history.replaceState(null, '', window.location.pathname + window.location.hash);
  })();

  // ---- HELPERS ----
  /*
   * SECURITY: escapes quotes as well, because every call site below builds a
   * double-quoted attribute (`value="..."`, `data-page-id="..."`, `src="..."`).
   * The text-node serialiser behind textContent -> innerHTML escapes `&`, `<`
   * and `>` but not `"`, so without this a stored value containing a quote
   * closes the attribute and injects its own -- the admin panel renders
   * author-supplied gallery sources, link URLs and page ids this way.
   */
  function escapeHtml(str) {
    if (!str) return '';
    const div = document.createElement('div');
    div.textContent = str;
    return div.innerHTML.replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  window.SNFXNavigation.init(window.SNFXTime.ready.then(settings => settings.defaults));

  // ---- USER MANAGEMENT ----
  document.getElementById('ms-redirect-uri').textContent = window.location.origin + '/auth-redirect.html';
  document.getElementById('ms-setup-help-toggle').addEventListener('click', (event) => {
    const button = event.currentTarget;
    const expanded = button.getAttribute('aria-expanded') !== 'true';
    button.setAttribute('aria-expanded', String(expanded));
    document.getElementById('ms-setup-help').hidden = !expanded;
  });
  document.getElementById('users-ms-save').addEventListener('click', async () => {
    const status = document.getElementById('users-ms-save-status');
    try {
      const res = await fetch('/api/admin/users/microsoft', {
        method: 'PUT', headers: headers(), body: JSON.stringify({
          msClientId: document.getElementById('users-ms-client-id').value.trim(),
          msAllowedEmail: document.getElementById('users-ms-allowed-email').value.trim(),
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Save failed');
      status.textContent = 'Microsoft authentication saved';
      await loadUsers();
    } catch (error) { status.textContent = 'Save failed: ' + error.message; }
  });

  async function loadUsers() {
    const listEl = document.getElementById('users-list');
    if (!listEl) return;
    try {
      const res = await fetch('/api/admin/users', { headers: headers() });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to load accounts');
      document.getElementById('users-ms-client-id').value = data.microsoft.clientId;
      document.getElementById('users-ms-allowed-email').value = data.microsoft.allowedEmail;
      const configured = data.microsoft.clientId && data.microsoft.allowedEmail;
      updateIntegrationStatus('users-ms-status', configured ? 'configured' : 'not-configured',
        configured ? 'Personal Microsoft sign-in configured' : 'Client ID and primary allowed email required');
      const accounts = [
        ...data.localUsers.map(user => ({ label: user.username, type: 'Local account (' + user.role + ')'
          + (user.must_change_credentials ? ' - initial setup required' : '') })),
        ...(data.microsoft.allowedEmail ? [{ label: data.microsoft.allowedEmail, type: 'Primary Microsoft account' }] : []),
        ...data.allowedEmails.map(user => ({ label: user.email, type: 'Linked Microsoft account', removable: true })),
      ];
      listEl.innerHTML = accounts.length ? accounts.map(u => `
          <div class="user-item">
            <div>
              <span class="user-item-email">${escapeHtml(u.label)}</span>
              <span class="user-item-date">${escapeHtml(u.type)}</span>
            </div>
            ${u.removable ? `<button class="user-item-remove" data-email="${escapeHtml(u.label)}">Remove</button>` : ''}
          </div>
        `).join('') : '<div class="users-empty">No accounts configured.</div>';
    } catch {
      listEl.innerHTML = '<div class="users-empty">Failed to load users.</div>';
    }
  }

  // Add user
  const addUserBtn = document.getElementById('add-user-btn');
  if (addUserBtn) {
    addUserBtn.addEventListener('click', async () => {
      const emailInput = document.getElementById('add-user-email');
      const statusEl = document.getElementById('users-status');
      const email = emailInput.value.trim();
      if (!email) return;

      const res = await fetch('/api/admin/users', {
        method: 'POST', headers: headers(), body: JSON.stringify({ email }),
      });
      const data = await res.json();
      if (res.ok) {
        statusEl.textContent = '✓ User added';
        statusEl.className = 'status-msg success';
        emailInput.value = '';
        loadUsers();
      } else {
        statusEl.textContent = '✕ ' + (data.error || 'Failed');
        statusEl.className = 'status-msg error';
      }
      setTimeout(() => { statusEl.textContent = ''; }, 4000);
    });
  }

  // Remove user (delegated)
  const usersListEl = document.getElementById('users-list');
  if (usersListEl) {
    usersListEl.addEventListener('click', async (e) => {
      const btn = e.target.closest('.user-item-remove');
      if (!btn) return;
      const email = btn.dataset.email;
      if (!confirm(`Remove ${email} from allowed users?`)) return;

      const res = await fetch(`/api/admin/users/${encodeURIComponent(email)}`, {
        method: 'DELETE', headers: headers(),
      });
      if (res.ok) loadUsers();
      else {
        const data = await res.json();
        document.getElementById('users-status').textContent = data.error || 'Failed to remove user';
      }
    });
  }

  // ---- DATABASE STORAGE (Dashboard) ----
  let dbTablesChart = null;

  window.addEventListener('snfx-theme-change', () => {
    const color = themeMutedColor();
    for (const chart of [contentChart, dbTablesChart]) {
      if (!chart) continue;
      chart.options.plugins.legend.labels.color = color;
      chart.update('none');
    }
  });

  async function loadDashboardDbStorage() {
    const valueIds = ['db-size-total', 'db-size-tables', 'db-size-indexes'];
    const detailsEl = document.getElementById('dash-storage-details');
    const showUnavailable = () => {
      for (const id of valueIds) document.getElementById(id).textContent = 'Unavailable';
      if (detailsEl) detailsEl.textContent = 'Database storage metrics unavailable.';
    };
    try {
      const res = await fetch('/api/admin/db-stats', { headers: headers() });
      if (!res.ok) throw new Error(`DB stats request failed with HTTP ${res.status}`);
      const data = await res.json();
      if (!data.available) {
        showUnavailable();
        return;
      }

      function formatBytes(bytes) {
        if (bytes < 1024) return bytes + ' B';
        if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
        return (bytes / 1024 / 1024).toFixed(2) + ' MB';
      }

      document.getElementById('db-size-total').textContent = formatBytes(data.totalSize);
      document.getElementById('db-size-tables').textContent = formatBytes(data.totalTableBytes);
      document.getElementById('db-size-indexes').textContent = formatBytes(data.totalIndexBytes);

      // Storage bars (scale relative to total)
      const maxBytes = data.totalSize || 1;
      animateBar('bar-db-total', 100);
      animateBar('bar-db-tables', (data.totalTableBytes / maxBytes) * 100);
      animateBar('bar-db-indexes', (data.totalIndexBytes / maxBytes) * 100);

      // Details chips
      if (detailsEl && data.tables.length > 0) {
        detailsEl.innerHTML = data.tables.map(t => `
          <div class="dash-storage-chip">
            <span class="dash-storage-chip-name">${escapeHtml(t.name)}</span>
            <span class="dash-storage-chip-val">${t.rows} rows</span>
          </div>
        `).join('');
      }

      // Table sizes chart
      const ctx = document.getElementById('chart-db-tables');
      if (ctx && data.tables.length > 0) {
        if (dbTablesChart) dbTablesChart.destroy();
        dbTablesChart = new Chart(ctx, {
          type: 'doughnut',
          data: {
            labels: data.tables.map(t => t.name),
            datasets: [{
              data: data.tables.map(t => t.totalBytes),
              backgroundColor: [
                'rgba(108, 99, 255, 0.84)',
                'rgba(0, 212, 170, 0.84)',
                'rgba(56, 189, 248, 0.84)',
                'rgba(245, 158, 11, 0.84)',
                'rgba(239, 68, 68, 0.84)',
                'rgba(168, 85, 247, 0.84)',
                'rgba(34, 197, 94, 0.84)',
              ],
              borderColor: 'transparent',
              borderWidth: 0,
              hoverBorderColor: 'transparent',
              hoverBorderWidth: 0,
              hoverOffset: 6,
            }],
          },
          plugins: [snfxChartGlow],
          options: {
            responsive: true,
            maintainAspectRatio: false,
            cutout: '60%',
            font: { size: chartFontSize() },
            plugins: {
              legend: {
                position: 'bottom',
                labels: { color: themeMutedColor(), font: { family: "'Space Grotesk', sans-serif", size: chartFontSize() }, padding: 12, usePointStyle: true, pointStyleWidth: 8 },
              },
              tooltip: {
                callbacks: { label: (ctx) => `${ctx.label}: ${formatBytes(ctx.raw)}` }
              },
            },
            animation: chartMotionAllowed
              ? { animateRotate: true, animateScale: true, duration: 1000, easing: 'easeOutQuart' }
              : false,
            transitions: {
              active: { animation: { duration: chartMotionAllowed ? 220 : 0, easing: 'easeOutQuart' } },
            },
          },
        });
      }
    } catch (e) {
      console.warn('[Dashboard] DB storage load error:', e.message);
      showUnavailable();
    }
  }

  // ---- LOGS PANEL ----
  let logsPage = 0;
  const LOGS_PER_PAGE = 100;
  async function loadVoiceTextRetention() {
    const status = document.getElementById('logs-retention-status');
    try {
      const response = await fetch('/api/admin/settings', { headers: headers() });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'Failed to load voice retention');
      document.getElementById('logs-voice-text-retention').value = data.voiceTextRetentionDays;
      status.textContent = '';
    } catch (error) {
      status.textContent = error.message;
      console.error('[Logs] Voice retention load failed:', error.message);
    }
  }
  document.getElementById('logs-retention-save-btn').addEventListener('click', async () => {
    const status = document.getElementById('logs-retention-status');
    const button = document.getElementById('logs-retention-save-btn');
    button.disabled = true;
    status.textContent = 'Saving...';
    try {
      const response = await fetch('/api/admin/settings', {
        method: 'PUT', headers: headers(),
        body: JSON.stringify({ voiceTextRetentionDays: Number(document.getElementById('logs-voice-text-retention').value) }),
      });
      const data = await response.json();
      if (!response.ok || !data.success) throw new Error(data.error || 'Failed to save voice retention');
      status.textContent = 'Saved. Older text has been removed.';
      loadLogs();
    } catch (error) {
      status.textContent = error.message;
      console.error('[Logs] Voice retention save failed:', error.message);
    } finally { button.disabled = false; }
  });

  async function loadLogsVersionInfo() {
    try {
      const data = await (await fetch('/api/admin/dashboard', { headers: headers() })).json();
      const badge = document.getElementById('logs-version-badge');
      const nodeEl = document.getElementById('logs-version-node');
      const platEl = document.getElementById('logs-version-platform');
      const uptimeEl = document.getElementById('logs-version-uptime');
      if (badge) badge.textContent = 'v' + (data.version || '—');
      if (nodeEl) nodeEl.textContent = 'Node ' + (data.server.nodeVersion || '—');
      if (platEl) platEl.textContent = data.server.platform + '/' + data.server.cpuArch;
      const sec = Math.floor(data.server.uptime);
      const d = Math.floor(sec / 86400);
      const h = Math.floor((sec % 86400) / 3600);
      const m = Math.floor((sec % 3600) / 60);
      if (uptimeEl) uptimeEl.textContent = 'Up ' + (d > 0 ? d + 'd ' + h + 'h' : h > 0 ? h + 'h ' + m + 'm' : m + 'm');
    } catch (e) {
      console.warn('[Logs] Version info load error:', e.message);
    }
  }

  async function loadLogs() {
    const category = document.getElementById('logs-filter-category').value;
    const level = document.getElementById('logs-filter-level').value;
    const search = document.getElementById('logs-filter-search').value.trim();
    const offset = logsPage * LOGS_PER_PAGE;

    const params = new URLSearchParams({ limit: LOGS_PER_PAGE, offset });
    if (category) params.set('category', category);
    if (level) params.set('level', level);
    if (search) params.set('search', search);

    try {
      const res = await fetch('/api/admin/logs?' + params.toString());
      const data = await res.json();

      const tbody = document.getElementById('logs-tbody');
      const summary = document.getElementById('logs-summary');
      const pageInfo = document.getElementById('logs-page-info');
      const prevBtn = document.getElementById('logs-prev-btn');
      const nextBtn = document.getElementById('logs-next-btn');

      if (!data.available) {
        tbody.innerHTML = '<tr><td colspan="5" style="text-align:center;color:var(--text-muted)">Database unavailable — logs not active</td></tr>';
        summary.textContent = '';
        return;
      }

      const totalPages = Math.ceil(data.total / LOGS_PER_PAGE);
      summary.textContent = `${data.total} total entries`;
      pageInfo.textContent = `Page ${logsPage + 1} of ${totalPages || 1}`;
      prevBtn.disabled = logsPage === 0;
      nextBtn.disabled = logsPage >= totalPages - 1;

      if (data.entries.length === 0) {
        tbody.innerHTML = '<tr><td colspan="5" style="text-align:center;color:var(--text-muted)">No log entries</td></tr>';
        return;
      }

      tbody.innerHTML = data.entries.map(entry => {
        const time = window.SNFXTime.dateTime(entry.created_at, {
          month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit'
        });
        return `<tr>
          <td>${time}</td>
          <td><span class="log-level log-level--${escapeHtml(entry.level)}">${escapeHtml(entry.level)}</span></td>
          <td><span class="log-cat">${escapeHtml(entry.category)}</span></td>
          <td class="log-msg" title="${escapeHtml(entry.message || '')}">${escapeHtml((entry.message || '').slice(0, 200))}</td>
          <td>${escapeHtml(entry.ip || '—')}</td>
        </tr>`;
      }).join('');
    } catch (e) {
      console.warn('[Logs] Load error:', e.message);
    }
  }

  // Logs event listeners
  document.getElementById('logs-refresh-btn').addEventListener('click', loadLogs);
  document.getElementById('logs-filter-category').addEventListener('change', () => { logsPage = 0; loadLogs(); });
  document.getElementById('logs-filter-level').addEventListener('change', () => { logsPage = 0; loadLogs(); });
  document.getElementById('logs-filter-search').addEventListener('keydown', (e) => { if (e.key === 'Enter') { logsPage = 0; loadLogs(); } });
  document.getElementById('logs-prev-btn').addEventListener('click', () => { if (logsPage > 0) { logsPage--; loadLogs(); } });
  document.getElementById('logs-next-btn').addEventListener('click', () => { logsPage++; loadLogs(); });

  document.getElementById('logs-clear-btn').addEventListener('click', async () => {
    // The prompt says what the server will actually do. It used to say "ALL",
    // which was true then and would be a lie now: an unfiltered clear spares the
    // voice corpus, because those rows are the measured evidence behind
    // SPEECH_LEVEL_THRESHOLD rather than operational noise. A confirm dialog
    // that overstates the damage is the mirror of one that understates it --
    // both leave the operator with a wrong model of what they just did.
    if (!confirm('Delete all operational log entries?\n\nThe voice corpus is kept — select the "Voice corpus" category and clear that if you really want it gone.\n\nThis cannot be undone.')) return;
    try {
      const res = await fetch('/api/admin/logs', {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json', 'x-csrf-token': csrfToken },
      });
      const data = await res.json();
      if (data.success) {
        logsPage = 0;
        loadLogs();
      }
    } catch (e) {
      console.warn('[Logs] Clear error:', e.message);
    }
  });

  // Load logs when panel becomes active
  document.querySelectorAll('.sidebar-link[data-panel="logs"]').forEach(link => {
    link.addEventListener('click', () => {
      logsPage = 0;
      loadLogs();
      loadLogsVersionInfo();
      loadVoiceTextRetention();
    });
  });

  // ---- SESSION ARCHIVE PANEL ----
  let sessionArchiveReviewId = '';
  let sessionArchiveCurrentEnabled = null;
  let sessionArchiveNative = null;

  function clearSessionArchiveReview() {
    sessionArchiveReviewId = '';
    document.getElementById('session-archive-review').hidden = true;
    document.getElementById('session-archive-confirm').checked = false;
    document.getElementById('session-archive-apply').disabled = true;
  }

  function sessionArchiveDuration(milliseconds) {
    if (!Number.isSafeInteger(milliseconds) || milliseconds <= 0) return 'Unavailable';
    const day = 24 * 60 * 60 * 1000;
    const hour = 60 * 60 * 1000;
    const minute = 60 * 1000;
    if (milliseconds % day === 0) return `${milliseconds / day} days`;
    if (milliseconds % hour === 0) return `${milliseconds / hour} hours`;
    if (milliseconds % minute === 0) return `${milliseconds / minute} minutes`;
    return `${milliseconds} ms`;
  }

  function sessionArchiveCleanupDescription(native) {
    if (!native?.cleanup) return 'Unavailable';
    const cleanup = native.cleanup;
    return `${cleanup.mode}; reset archive retention: ${cleanup.resetArchiveRetention}; archive dashboard after: ${cleanup.archiveDashboardAfter}`;
  }

  async function loadSessionArchiveEditor() {
    const status = document.getElementById('session-archive-status');
    const checkbox = document.getElementById('session-archive-enabled');
    const reviewButton = document.getElementById('session-archive-review-btn');
    const reloadButton = document.getElementById('session-archive-reload');
    clearSessionArchiveReview();
    reviewButton.disabled = true;
    checkbox.disabled = true;
    reloadButton.disabled = true;
    status.textContent = 'Loading current archive settings…';
    try {
      const response = await fetch('/api/admin/session-archive', {
        headers: headers(), cache: 'no-store',
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'Session archive status is unavailable.');
      sessionArchiveCurrentEnabled = data.enabled === true;
      sessionArchiveNative = data.native || null;
      checkbox.checked = sessionArchiveCurrentEnabled;
      checkbox.disabled = false;
      const source = data.source === 'admin' ? 'saved Admin choice'
        : data.source === 'deployment' ? 'deployment default' : 'off by default';
      status.textContent = `Current setting: ${sessionArchiveCurrentEnabled ? 'on' : 'off'} (${source}).`;

      const nativeStatus = document.getElementById('session-archive-native-status');
      if (sessionArchiveNative?.status === 'ready') {
        nativeStatus.textContent = 'Policy valid; native cleanup safeguards are explicitly disabled.';
      } else if (sessionArchiveNative?.status === 'unqualified') {
        nativeStatus.textContent = sessionArchiveNative.reason === 'native_cleanup_not_explicitly_disabled'
          ? 'Native cleanup is not explicitly disabled. ATHENA archiving cannot be enabled.'
          : 'OpenClaw archive windows are invalid or incomplete. ATHENA archiving cannot be enabled.';
      } else {
        nativeStatus.textContent = 'OpenClaw policy is unavailable. ATHENA archiving cannot be enabled; disabling remains available.';
      }

      const policy = sessionArchiveNative?.policy;
      document.getElementById('session-archive-subagent-window').textContent =
        sessionArchiveDuration(policy?.completedTaskAfterMs);
      document.getElementById('session-archive-conversation-window').textContent =
        sessionArchiveDuration(policy?.conversationAfterMs);
      document.getElementById('session-archive-retention-window').textContent =
        sessionArchiveDuration(policy?.archivedRetentionMs);
      document.getElementById('session-archive-cleanup-mode').textContent =
        sessionArchiveCleanupDescription(sessionArchiveNative);
      document.getElementById('session-archive-disk-cleanup').textContent =
        sessionArchiveNative?.cleanup?.diskLimit || 'Unavailable';
      document.getElementById('session-archive-storage-cleanup').textContent = sessionArchiveNative?.cleanup
        ? `Cold storage: ${sessionArchiveNative.cleanup.coldStorage}; cron session retention: ${sessionArchiveNative.cleanup.cronSessionRetention}`
        : 'Unavailable';
      reviewButton.disabled = checkbox.checked === sessionArchiveCurrentEnabled
        || (checkbox.checked && sessionArchiveNative?.safeForLocalSweep !== true);
    } catch (error) {
      status.textContent = error.message;
      checkbox.disabled = true;
      console.warn('[Session archive] Status load failed:', error.message);
    } finally {
      reloadButton.disabled = false;
    }
  }

  document.getElementById('session-archive-enabled').addEventListener('change', () => {
    clearSessionArchiveReview();
    const checkbox = document.getElementById('session-archive-enabled');
    document.getElementById('session-archive-review-btn').disabled =
      checkbox.checked === sessionArchiveCurrentEnabled
      || (checkbox.checked && sessionArchiveNative?.safeForLocalSweep !== true);
  });
  document.getElementById('session-archive-reload').addEventListener('click', loadSessionArchiveEditor);
  document.getElementById('session-archive-review-btn').addEventListener('click', async () => {
    const button = document.getElementById('session-archive-review-btn');
    const status = document.getElementById('session-archive-status');
    button.disabled = true;
    try {
      const response = await fetch('/api/admin/session-archive/review', {
        method: 'POST', headers: headers(),
        body: JSON.stringify({ enabled: document.getElementById('session-archive-enabled').checked }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'Review could not be created.');
      if (typeof data.reviewId !== 'string' || typeof data.enabled !== 'boolean') {
        throw new Error('Review response was incomplete. Reload status before continuing.');
      }
      sessionArchiveReviewId = data.reviewId;
      const target = data.enabled ? 'enable' : 'disable';
      const policy = data.native?.policy;
      const windows = policy
        ? `Current policy windows: sub-agents ${sessionArchiveDuration(policy.completedTaskAfterMs)}, conversations ${sessionArchiveDuration(policy.conversationAfterMs)}, archived retention ${sessionArchiveDuration(policy.archivedRetentionMs)}.`
        : 'The OpenClaw policy is unavailable; this review only permits disabling ATHENA archiving.';
      document.getElementById('session-archive-review-summary').textContent = data.enabled
        ? `This will ${target} ATHENA's local sweep. It archives eligible ATHENA conversation and settled task rows only; it does not delete content or change native Gateway sessions or cleanup settings. ${windows}`
        : `This will ${target} ATHENA's local sweep. Existing archived rows remain available; an in-flight sweep may finish. Native Gateway settings are unchanged.`;
      document.getElementById('session-archive-review').hidden = false;
      document.getElementById('session-archive-confirm').checked = false;
      document.getElementById('session-archive-apply').disabled = true;
      status.textContent = 'Review the exact change below. Nothing has been applied.';
    } catch (error) {
      status.textContent = error.message;
    } finally {
      button.disabled = false;
    }
  });
  document.getElementById('session-archive-confirm').addEventListener('change', event => {
    document.getElementById('session-archive-apply').disabled =
      !event.target.checked || !sessionArchiveReviewId;
  });
  document.getElementById('session-archive-cancel').addEventListener('click', () => {
    clearSessionArchiveReview();
    document.getElementById('session-archive-status').textContent = 'Review canceled. No changes were made.';
  });
  document.getElementById('session-archive-apply').addEventListener('click', async () => {
    const button = document.getElementById('session-archive-apply');
    const status = document.getElementById('session-archive-status');
    const reviewId = sessionArchiveReviewId;
    button.disabled = true;
    status.textContent = 'Applying the reviewed setting once…';
    try {
      const response = await fetch('/api/admin/session-archive/apply', {
        method: 'POST', headers: headers(),
        body: JSON.stringify({ reviewId, confirmed: document.getElementById('session-archive-confirm').checked }),
      });
      const data = await response.json();
      if (!response.ok || data.verified !== true) {
        throw new Error(data.error || 'Apply outcome is unconfirmed. Reload status before reviewing again.');
      }
      clearSessionArchiveReview();
      await loadSessionArchiveEditor();
      status.textContent = `Saved and read back. ATHENA will observe this before its next scheduled sweep; archived content is retained.`;
    } catch (error) {
      clearSessionArchiveReview();
      await loadSessionArchiveEditor();
      status.textContent = `${error.message} Do not retry the old review; inspect the current status first.`;
      console.warn('[Session archive] Apply was not confirmed:', error.message);
    } finally {
      button.disabled = true;
    }
  });

  // ---- AUDIT TRAIL PANEL ----
  let auditPage = 0;
  const AUDIT_PER_PAGE = 100;

  async function loadAudit() {
    const action = document.getElementById('audit-filter-action').value;
    const offset = auditPage * AUDIT_PER_PAGE;

    const params = new URLSearchParams({ limit: AUDIT_PER_PAGE, offset });
    if (action) params.set('action', action);

    try {
      const res = await fetch('/api/admin/audit?' + params.toString());
      const data = await res.json();

      const tbody = document.getElementById('audit-tbody');
      const summary = document.getElementById('audit-summary');
      const pageInfo = document.getElementById('audit-page-info');
      const prevBtn = document.getElementById('audit-prev-btn');
      const nextBtn = document.getElementById('audit-next-btn');

      if (!data.available) {
        tbody.innerHTML = '<tr><td colspan="6" style="text-align:center;color:var(--text-muted)">Audit log unavailable</td></tr>';
        summary.textContent = '';
        return;
      }

      const totalPages = Math.ceil(data.total / AUDIT_PER_PAGE);
      summary.textContent = `${data.total} total entries`;
      pageInfo.textContent = `Page ${auditPage + 1} of ${totalPages || 1}`;
      prevBtn.disabled = auditPage === 0;
      nextBtn.disabled = auditPage >= totalPages - 1;

      if (data.entries.length === 0) {
        tbody.innerHTML = '<tr><td colspan="6" style="text-align:center;color:var(--text-muted)">No audit entries</td></tr>';
        return;
      }

      tbody.innerHTML = data.entries.map(entry => {
        const time = window.SNFXTime.dateTime(entry.timestamp, {
          month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit'
        });
        const details = entry.details ? escapeHtml(JSON.stringify(entry.details)).slice(0, 200) : '—';
        const actionLabel = escapeHtml((entry.action || '').replace(/_/g, ' '));
        return `<tr>
          <td>${time}</td>
          <td>${escapeHtml(entry.username || '—')}</td>
          <td><span class="log-cat">${actionLabel}</span></td>
          <td class="log-msg" title="${details}">${details}</td>
          <td>${escapeHtml(entry.ip || '—')}</td>
          <td><button class="btn btn-danger btn-sm audit-delete-btn" data-audit-id="${entry.id}">Delete</button></td>
        </tr>`;
      }).join('');

      tbody.querySelectorAll('.audit-delete-btn').forEach(btn => {
        btn.addEventListener('click', async () => {
          if (!confirm('Delete this audit entry?')) return;
          btn.disabled = true;
          const res = await fetch(`/api/admin/audit/${encodeURIComponent(btn.dataset.auditId)}`, {
            method: 'DELETE',
            headers: headers(),
          });
          if (res.ok) loadAudit();
          else btn.disabled = false;
        });
      });
    } catch (e) {
      console.warn('[Audit] Load error:', e.message);
    }
  }

  document.getElementById('audit-refresh-btn').addEventListener('click', loadAudit);
  document.getElementById('audit-clear-btn').addEventListener('click', async () => {
    if (!confirm('Delete all audit entries?')) return;
    const btn = document.getElementById('audit-clear-btn');
    btn.disabled = true;
    try {
      const res = await fetch('/api/admin/audit', { method: 'DELETE', headers: headers() });
      if (res.ok) {
        auditPage = 0;
        loadAudit();
      }
    } finally {
      btn.disabled = false;
    }
  });
  document.getElementById('audit-apply-btn').addEventListener('click', () => { auditPage = 0; loadAudit(); });
  document.getElementById('audit-filter-action').addEventListener('change', () => { auditPage = 0; loadAudit(); });
  document.getElementById('audit-prev-btn').addEventListener('click', () => { if (auditPage > 0) { auditPage--; loadAudit(); } });
  document.getElementById('audit-next-btn').addEventListener('click', () => { auditPage++; loadAudit(); });

  document.querySelectorAll('.sidebar-link[data-panel="audit"]').forEach(link => {
    link.addEventListener('click', () => {
      auditPage = 0;
      loadAudit();
    });
  });

  // ---- FROST COMMAND CENTER PANEL ----
  let commandBoards = [];
  let commandTabs = [];

  function commandTabName(key) {
    const tab = commandTabs.find(t => t.key === key);
    return tab ? tab.name : (key || '—');
  }

  async function loadCommand() {
    const tbody = document.getElementById('command-tbody');
    const summary = document.getElementById('command-summary');
    try {
      const res = await fetch('/api/frost/boards', { cache: 'no-store', credentials: 'same-origin' });
      if (!res.ok) {
        tbody.innerHTML = '<tr><td colspan="6" style="text-align:center;color:var(--text-muted)">Unable to load boards</td></tr>';
        return;
      }
      const data = await res.json();
      commandBoards = data.boards || [];
      commandTabs = data.tabs || [];

      // Populate the tab filter once, preserving the current choice.
      const agentSel = document.getElementById('command-filter-agent');
      const chosen = agentSel.value;
      agentSel.innerHTML = '<option value="">All tabs</option>' +
        commandTabs.map(t => `<option value="${escapeHtml(t.key)}">${escapeHtml(t.name)}</option>`).join('');
      agentSel.value = chosen;

      const stats = await fetch('/api/admin/frost/stats', { cache: 'no-store' }).then(r => r.json()).catch(() => null);
      if (stats) {
        summary.innerHTML =
          `<strong>${stats.total}</strong> boards · ` +
          `private access only · ` +
          `ingest ${stats.ingestConfigured
            ? '<span style="color:#4ade80">configured</span>'
            : '<span style="color:#f59e0b">not configured (set FROST_INGEST_TOKEN)</span>'}`;
      }

      renderCommandTable();
      loadCommandLog();
    } catch (e) {
      console.warn('[Command] Load error:', e.message);
    }
  }

  function renderCommandTable() {
    const tbody = document.getElementById('command-tbody');
    const agent = document.getElementById('command-filter-agent').value;
    const visibility = document.getElementById('command-filter-visibility').value;

    const rows = commandBoards.filter(b =>
      (!agent || b.agent_key === agent) && (!visibility || b.visibility === visibility));

    if (!rows.length) {
      tbody.innerHTML = '<tr><td colspan="6" style="text-align:center;color:var(--text-muted)">' +
        escapeHtml(assistantText('No boards yet — waiting for a push from Frost')) + '</td></tr>';
      return;
    }

    tbody.innerHTML = rows.map(b => {
      const when = b.updated_at ? window.SNFXTime.dateTime(b.updated_at, {
        month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit',
      }) : '—';
      return `<tr>
        <td><strong>${escapeHtml(b.title || b.slug)}</strong><br><small style="color:var(--text-muted)">${escapeHtml(b.slug)}</small></td>
        <td>${escapeHtml(commandTabName(b.agent_key))}</td>
        <td><span class="log-level log-level--info">private</span></td>
        <td>${when}</td>
        <td><small style="color:var(--text-muted)">${escapeHtml((b.source_path || '—').slice(0, 48))}</small></td>
        <td>
          <button class="btn btn-danger btn-sm" data-command-delete="${escapeHtml(b.slug)}">✕</button>
        </td>
      </tr>`;
    }).join('');
  }

  async function loadCommandLog() {
    const tbody = document.getElementById('command-log-tbody');
    try {
      const res = await fetch('/api/admin/logs?category=security&limit=50', { cache: 'no-store' });
      const data = await res.json();
      if (!data.available) {
        tbody.innerHTML = '<tr><td colspan="3" style="text-align:center;color:var(--text-muted)">Database unavailable — logs not active</td></tr>';
        return;
      }
      const entries = (data.entries || []).filter(e => /frost ingest/i.test(e.message || ''));
      if (!entries.length) {
        tbody.innerHTML = '<tr><td colspan="3" style="text-align:center;color:var(--text-muted)">No ingest activity recorded</td></tr>';
        return;
      }
      tbody.innerHTML = entries.map(e => {
        const time = window.SNFXTime.dateTime(e.created_at, {
          month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit',
        });
        return `<tr>
          <td>${time}</td>
          <td class="log-msg">${escapeHtml((e.message || '').slice(0, 200))}</td>
          <td>${escapeHtml(e.ip || '—')}</td>
        </tr>`;
      }).join('');
    } catch (e) {
      console.warn('[Command] Log load error:', e.message);
    }
  }

  document.getElementById('command-tbody').addEventListener('click', async (ev) => {
    const del = ev.target.closest('[data-command-delete]');

    if (del) {
      const slug = del.dataset.commandDelete;
      if (!confirm(`Delete board "${slug}"? ` + assistantText('The next push from Frost would recreate it.'))) return;
      del.disabled = true;
      try {
        const res = await fetch('/api/admin/frost/boards/' + encodeURIComponent(slug), {
          method: 'DELETE',
          headers: headers(),
        });
        if (res.ok) loadCommand(); else del.disabled = false;
      } catch { del.disabled = false; }
    }
  });

  document.getElementById('command-refresh-btn').addEventListener('click', loadCommand);
  document.getElementById('command-filter-agent').addEventListener('change', renderCommandTable);
  document.getElementById('command-filter-visibility').addEventListener('change', renderCommandTable);
  document.querySelectorAll('.sidebar-link[data-panel="command"]').forEach(link => {
    link.addEventListener('click', loadCommand);
  });

  // Genuine editorial prose fields that are plain inputs or textareas. Rich
  // editors are attached at construction time above. Dynamic rows are observed
  // because timeline items and image captions can be added after page load.
  const writingFieldSelectors = {
    '#pe-title': 'blog post title',
    '.timeline-desc': 'timeline description',
    '.gallery-caption': 'gallery image caption and alt text',
    '.pe-gallery-caption': 'blog image caption',
  };

  function wireWritingFields(root = document) {
    if (!window.snfxWritingAssistant) return;
    Object.entries(writingFieldSelectors).forEach(([selector, label]) => {
      if (root.matches && root.matches(selector)) {
        window.snfxWritingAssistant.attachTextControl(root, { label });
      }
      if (root.querySelectorAll) {
        root.querySelectorAll(selector).forEach(element => {
          window.snfxWritingAssistant.attachTextControl(element, { label });
        });
      }
    });
  }

  wireWritingFields();
  const writingFieldObserver = new MutationObserver(records => {
    records.forEach(record => record.addedNodes.forEach(node => {
      if (node.nodeType === Node.ELEMENT_NODE) wireWritingFields(node);
    }));
  });
  writingFieldObserver.observe(document.body, { childList: true, subtree: true });

  // ---- INIT ----
  bootAuth();
})();
