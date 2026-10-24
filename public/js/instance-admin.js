(function () {
  'use strict';

  const byId = id => document.getElementById(id);
  const configUrl = '/api/instance/admin/config';
  let config = null;
  let catalogue = [];

  function status(id, message, success) {
    const node = byId(id);
    if (!node) return;
    node.textContent = message;
    node.className = 'status-msg' + (success == null ? '' : success ? ' success' : ' error');
  }

  function headers() {
    return {
      'Content-Type': 'application/json',
      'X-CSRF-Token': window.snfxAdminCsrfToken || '',
    };
  }

  async function request(url, options = {}) {
    const response = await fetch(url, {
      credentials: 'same-origin',
      cache: 'no-store',
      ...options,
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || `Request failed (${response.status})`);
    return data;
  }

  function addOption(select, value, label) {
    const option = document.createElement('option');
    option.value = value;
    option.textContent = label;
    select.appendChild(option);
  }

  function renderThemeOptions(themes, selectedId) {
    const select = byId('instance-theme');
    select.replaceChildren();
    themes.forEach(theme => addOption(select, theme.id, theme.name));
    select.value = selectedId;
    renderThemeDescription();
  }

  function renderThemeDescription() {
    const selected = config?.themes?.find(theme => theme.id === byId('instance-theme').value);
    byId('instance-theme-description').textContent = selected
      ? `${selected.description} Effects: ${selected.effects.join(', ')}.`
      : '';
  }

  function selectThemeProfile() {
    const profile = config?.themeProfiles?.[byId('instance-theme').value];
    if (profile) {
      byId('instance-color-mode').value = profile.design.colorMode;
      byId('instance-model-override').value = profile.design.modelOverride;
      byId('instance-spine-model-override').value = profile.design.spineModelOverride;
      byId('instance-texture-override').value = profile.design.modelTextureOverride;
    }
    renderThemeDescription();
  }

  function renderTracks(selectedId) {
    const select = byId('instance-music-track');
    select.replaceChildren();
    catalogue.forEach(track => addOption(select, track.id, `${track.title} (${track.source})`));
    if (selectedId && !catalogue.some(track => track.id === selectedId)) {
      addOption(select, selectedId, 'Unavailable track');
    }
    select.value = selectedId || '';

    const list = byId('instance-music-tracks');
    list.replaceChildren();
    if (!catalogue.length) {
      const empty = document.createElement('p');
      empty.className = 'block-desc';
      empty.textContent = 'No music tracks are available.';
      list.appendChild(empty);
      return;
    }
    catalogue.forEach(track => {
      const item = document.createElement('div');
      item.className = 'instance-music-track';
      const title = document.createElement('span');
      title.textContent = track.title;
      const source = document.createElement('span');
      source.className = 'block-desc';
      source.textContent = track.source === 'instance' ? 'Uploaded' : 'Built in';
      item.append(title, source);
      list.appendChild(item);
    });
  }

  function populate(data) {
    config = data;
    byId('instance-system-name').value = data.identity.systemName;
    byId('instance-subtitle').value = data.identity.subtitle;
    byId('instance-assistant-name').value = data.identity.assistantName;
    byId('instance-user-display-name').value = data.identity.userDisplayName;
    byId('instance-icon-preview').src = data.identity.iconUrl;
    byId('instance-theme').value = data.design.themeId;
    byId('instance-color-mode').value = data.design.colorMode;
    byId('instance-model-override').value = data.design.modelOverride;
    byId('instance-spine-model-override').value = data.design.spineModelOverride;
    byId('instance-texture-override').value = data.design.modelTextureOverride;
    byId('instance-music-mode').value = data.music.mode;
    byId('instance-music-logged-in').checked = data.music.playWhenLoggedIn;
    renderThemeOptions(data.themes, data.design.themeId);
  }

  async function load() {
    try {
      const [data, musicData] = await Promise.all([
        request(configUrl),
        request('/api/instance/music/tracks'),
      ]);
      catalogue = musicData.tracks || [];
      populate(data);
      renderTracks(data.music.defaultTrackId);
    } catch (error) {
      status('instance-identity-status', `Could not load identity settings: ${error.message}`, false);
      status('instance-design-status', `Could not load design settings: ${error.message}`, false);
      status('instance-music-status', `Could not load music settings: ${error.message}`, false);
    }
  }

  async function saveIdentity() {
    const payload = {
      systemName: byId('instance-system-name').value,
      subtitle: byId('instance-subtitle').value,
      assistantName: byId('instance-assistant-name').value,
      userDisplayName: byId('instance-user-display-name').value,
    };
    const data = await request('/api/instance/admin/identity', {
      method: 'PUT',
      headers: headers(),
      body: JSON.stringify(payload),
    });
    config.identity = { ...config.identity, ...payload, ...data.identity };
    status('instance-identity-status', 'Identity saved.', true);
    window.dispatchEvent(new CustomEvent('snfx:instance-identity', { detail: config.identity }));
  }

  async function saveDesign() {
    const payload = {
      themeId: byId('instance-theme').value,
      colorMode: byId('instance-color-mode').value,
      modelOverride: byId('instance-model-override').value,
      spineModelOverride: byId('instance-spine-model-override').value,
      modelTextureOverride: byId('instance-texture-override').value,
    };
    const data = await request('/api/instance/admin/design', {
      method: 'PUT',
      headers: headers(),
      body: JSON.stringify(payload),
    });
    config.design = data.design;
    status('instance-design-status', 'Design saved. Reload the site to see model changes.', true);
    window.dispatchEvent(new CustomEvent('snfx:instance-presentation', { detail: data }));
    await load();
    window.dispatchEvent(new CustomEvent('snfx:instance-settings-saved'));
  }

  async function saveMusic() {
    const mode = byId('instance-music-mode').value;
    const payload = {
      mode,
      defaultTrackId: mode === 'specific' ? byId('instance-music-track').value : '',
      playWhenLoggedIn: byId('instance-music-logged-in').checked,
    };
    const data = await request('/api/instance/admin/music', {
      method: 'PUT',
      headers: headers(),
      body: JSON.stringify(payload),
    });
    config.music = data.music;
    status('instance-music-status', 'Music settings saved.', true);
  }

  async function upload(file, kind) {
    if (!file) return;
    const isIcon = kind === 'icon';
    const input = byId(isIcon ? 'instance-icon' : 'instance-music-upload');
    const target = isIcon ? 'instance-identity-status' : 'instance-music-upload-status';
    status(target, 'Uploading…');
    try {
      const response = await fetch(
        isIcon ? '/api/instance/admin/icon' : '/api/instance/admin/music/uploads',
        {
          method: 'POST',
          credentials: 'same-origin',
          cache: 'no-store',
          headers: {
            'Content-Type': 'application/octet-stream',
            'X-CSRF-Token': window.snfxAdminCsrfToken || '',
            'X-Upload-Mime': file.type || '',
            'X-Upload-Name': encodeURIComponent(file.name),
          },
          body: file,
        },
      );
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || `Upload failed (${response.status})`);
      if (isIcon) {
        config.identity = { ...config.identity, ...data.identity };
        byId('instance-icon-preview').src = `${data.identity.iconUrl}?v=${Date.now()}`;
        status(target, 'Icon saved.', true);
      } else {
        config.music = data.music;
        catalogue = (await request('/api/instance/music/tracks')).tracks || [];
        renderTracks(data.track.id ? `instance:${data.track.id}` : '');
        status(target, 'Track uploaded and saved.', true);
      }
      input.value = '';
    } catch (error) {
      status(target, error.message, false);
    }
  }

  byId('instance-identity-save').addEventListener('click', async () => {
    status('instance-identity-status', 'Saving…');
    try { await saveIdentity(); } catch (error) {
      status('instance-identity-status', error.message, false);
    }
  });
  byId('instance-design-save').addEventListener('click', async () => {
    status('instance-design-status', 'Saving…');
    try { await saveDesign(); } catch (error) {
      status('instance-design-status', error.message, false);
    }
  });
  byId('instance-music-save').addEventListener('click', async () => {
    status('instance-music-status', 'Saving…');
    try { await saveMusic(); } catch (error) {
      status('instance-music-status', error.message, false);
    }
  });
  byId('instance-theme').addEventListener('change', selectThemeProfile);
  window.addEventListener('snfx:instance-settings-saved', () => void load());
  byId('instance-icon').addEventListener('change', event => upload(event.target.files[0], 'icon'));
  byId('instance-music-upload').addEventListener('change', event => upload(event.target.files[0], 'music'));

  window.SNFXInstanceAdmin = Object.freeze({ load });
}());
