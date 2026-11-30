(function () {
  'use strict';

  const byId = id => document.getElementById(id);
  const configUrl = '/api/instance/admin/config';
  let config = null;
  let catalogue = [];
  let models = [];
  let textures = [];
  let previewRevision = 0;
  function greetingPreview() {
    const first = byId('instance-greetings').querySelector('input');
    const name = byId('instance-user-display-name').value.trim();
    byId('instance-greeting-preview').textContent = name && first
      ? 'Preview: ' + first.value.replace(/\{name\}/g, () => name) : 'Enter a user display name to preview greetings.';
  }
  function addGreeting(value = '') {
    const list = byId('instance-greetings');
    const index = list.children.length + 1;
    if (index > 20) {
      status('instance-identity-status', 'A maximum of 20 greetings is supported.', false);
      return;
    }
    const row = document.createElement('div');
    row.className = 'form-group';
    const label = document.createElement('label');
    label.textContent = `Greeting ${index}`;
    const input = document.createElement('input');
    input.type = 'text';
    input.className = 'input';
    input.maxLength = 200;
    input.required = true;
    input.value = value;
    label.appendChild(input);
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'btn btn-danger';
    remove.textContent = 'Remove Greeting';
    remove.addEventListener('click', () => { row.remove(); greetingPreview(); });
    input.addEventListener('input', greetingPreview);
    row.append(label, remove);
    list.appendChild(row);
    greetingPreview();
    return input;
  }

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
      renderAssetOptions('instance-model-override', models, profile.design.modelOverride, 'Theme default');
      renderAssetOptions('instance-spine-model-override', models, profile.design.spineModelOverride, 'Procedural spine');
      renderAssetOptions('instance-texture-override', textures, profile.design.modelTextureOverride, 'Theme default');
      byId('instance-glowing-eyes').checked = profile.glowingEyes;
    }
    previewRevision++;
    window.SNFXThemePreview?.clear();
    status('instance-preview-status', '');
    renderThemeDescription();
  }

  function renderAssetOptions(id, assets, selected, defaultLabel) {
    const select = byId(id);
    select.replaceChildren();
    addOption(select, '', defaultLabel);
    if (id === 'instance-spine-model-override') addOption(select, 'none', 'None (hide spine)');
    if (id === 'instance-texture-override') addOption(select, 'none', 'None (use model materials)');
    assets.forEach(name => addOption(select, name, name));
    // Keep saved customizations even if their files are temporarily unavailable.
    if (selected && selected !== 'none' && !assets.includes(selected)) addOption(select, selected, `${selected} (unavailable)`);
    select.value = selected || '';
  }

  function selectedDesign() {
    return {
      themeId: byId('instance-theme').value,
      colorMode: byId('instance-color-mode').value,
      modelOverride: byId('instance-model-override').value,
      spineModelOverride: byId('instance-spine-model-override').value,
      modelTextureOverride: byId('instance-texture-override').value,
      glowingEyes: byId('instance-glowing-eyes').checked,
    };
  }

  async function previewDesign() {
    const revision = ++previewRevision;
    status('instance-preview-status', 'Loading selected theme models and texture...');
    try {
      const design = selectedDesign();
      const theme = config.themes.find(item => item.id === design.themeId);
      await window.SNFXThemePreview.show(design, theme);
      if (revision === previewRevision) status('instance-preview-status', 'Selected theme preview loaded.', true);
    } catch (error) {
      if (revision === previewRevision) status('instance-preview-status', `Preview failed: ${error.message}`, false);
    }
  }

  function notifyMusicCatalogue() {
    window.dispatchEvent(new CustomEvent('snfx:music-catalogue', {
      detail: catalogue.map(window.SNFXMusicTracks.songFilename),
    }));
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
    }
    const removed = (config.music.removedPlatformTracks || []).map(filename => ({
      id: `platform:${filename}`,
      title: window.SNFXMusicTracks.title(filename),
      source: 'platform',
      removed: true,
    }));
    [...catalogue, ...removed].forEach(track => {
      const item = document.createElement('div');
      item.className = 'instance-music-track';
      const title = document.createElement('span');
      title.textContent = track.title;
      const source = document.createElement('span');
      source.className = 'block-desc';
      source.textContent = track.removed ? 'Built in (removed)' : track.source === 'instance' ? 'Uploaded' : 'Built in';
      const remove = document.createElement('button');
      remove.type = 'button';
      const action = track.removed ? 'Add' : 'Remove';
      remove.className = track.removed ? 'btn btn-primary' : 'btn btn-danger';
      remove.textContent = action;
      remove.setAttribute('aria-label', `${action} ${track.title}`);
      remove.addEventListener('click', async () => {
        if (!window.confirm(`${action} "${track.title}" ${track.removed ? 'to' : 'from'} the music catalogue?`)) return;
        remove.disabled = true;
        status('instance-music-upload-status', track.removed ? 'Adding track...' : 'Removing track...');
        try {
          const data = await request(`/api/instance/admin/music/tracks/${encodeURIComponent(track.id)}`, {
            method: track.removed ? 'POST' : 'DELETE',
            headers: headers(),
          });
          config.music = data.music;
          byId('instance-music-mode').value = data.music.mode;
          catalogue = (await request('/api/instance/music/tracks')).tracks || [];
          renderTracks(data.music.defaultTrackId);
          notifyMusicCatalogue();
          status('instance-music-upload-status', track.removed ? 'Track added.' : 'Track removed.', true);
        } catch (error) {
          status('instance-music-upload-status', error.message, false);
          remove.disabled = false;
        }
      });
      item.append(title, source, remove);
      list.appendChild(item);
    });
  }

  function populate(data) {
    config = data;
    byId('instance-system-name').value = data.identity.systemName;
    byId('instance-subtitle').value = data.identity.subtitle;
    byId('instance-assistant-name').value = data.identity.assistantName;
    byId('instance-user-display-name').value = data.identity.userDisplayName;
    byId('instance-greetings').replaceChildren();
    data.identity.greetings.forEach(addGreeting);
    byId('instance-icon-preview').src = data.identity.iconUrl;
    byId('instance-theme').value = data.design.themeId;
    byId('instance-color-mode').value = data.design.colorMode;
    byId('instance-music-mode').value = data.music.mode;
    byId('instance-music-logged-in').checked = data.music.playWhenLoggedIn;
    renderThemeOptions(data.themes, data.design.themeId);
    selectThemeProfile();
  }

  async function load() {
    byId('instance-design-save').disabled = true;
    byId('instance-design-preview').disabled = true;
    try {
      const [data, musicData, modelData, textureData] = await Promise.all([
        request(configUrl),
        request('/api/instance/music/tracks'),
        request('/api/models'),
        request('/api/textures'),
      ]);
      models = modelData.filter(name => /\.(glb|gltf)$/i.test(name));
      textures = textureData;
      catalogue = musicData.tracks || [];
      populate(data);
      renderTracks(data.music.defaultTrackId);
      byId('instance-design-save').disabled = false;
      byId('instance-design-preview').disabled = false;
    } catch (error) {
      status('instance-identity-status', `Could not load identity settings: ${error.message}`, false);
      status('instance-design-status', `Could not load design settings: ${error.message}`, false);
      status('instance-music-status', `Could not load music settings: ${error.message}`, false);
    }
  }

  async function saveIdentity() {
    const displayName = byId('instance-user-display-name');
    if (!displayName.value.trim()) {
      displayName.focus();
      throw new Error('User display name is required');
    }
    const payload = {
      systemName: byId('instance-system-name').value,
      subtitle: byId('instance-subtitle').value,
      assistantName: byId('instance-assistant-name').value,
      userDisplayName: byId('instance-user-display-name').value,
      greetings: Array.from(byId('instance-greetings').querySelectorAll('input')).map(input => input.value),
    };
    const data = await request('/api/instance/admin/identity', {
      method: 'PUT',
      headers: headers(),
      body: JSON.stringify(payload),
    });
    const saved = data.identity;
    if (!saved || saved.userDisplayName !== payload.userDisplayName.trim()
      || saved.systemName !== payload.systemName.trim()
      || saved.assistantName !== payload.assistantName.trim()
      || !Array.isArray(saved.greetings) || saved.greetings.length !== payload.greetings.length
      || saved.greetings.some((value, index) => value !== payload.greetings[index].trim())) {
      throw new Error('Saved identity and greetings were not confirmed');
    }
    config.identity = saved;
    status('instance-identity-status', 'Identity saved.', true);
    window.dispatchEvent(new CustomEvent('snfx:instance-identity', { detail: config.identity }));
  }
  byId('instance-greeting-add').addEventListener('click', () => addGreeting('Hello, {name}.')?.focus());
  byId('instance-user-display-name').addEventListener('input', greetingPreview);

  async function saveDesign() {
    const payload = selectedDesign();
    const data = await request('/api/instance/admin/design', {
      method: 'PUT',
      headers: headers(),
      body: JSON.stringify(payload),
    });
    config.design = data.design;
    status('instance-design-status', 'Design saved. Reload the site to see model changes.', true);
    window.dispatchEvent(new CustomEvent('snfx:instance-presentation', { detail: data }));
    await load();
    window.dispatchEvent(new CustomEvent('snfx:instance-settings-saved', { detail: { source: 'design' } }));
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
        notifyMusicCatalogue();
        status(target, 'Track uploaded and saved.', true);
      }
      input.value = '';
    } catch (error) {
      status(target, error.message, false);
    }
  }

  async function uploadDesignAsset(file, kind) {
    if (!file) return;
    const input = byId(`instance-${kind}-upload`);
    input.disabled = true;
    status('instance-asset-upload-status', 'Uploading...');
    try {
      const data = await request(`/api/instance/admin/${kind === 'model' ? 'models' : 'textures'}/uploads`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/octet-stream',
          'X-CSRF-Token': window.snfxAdminCsrfToken || '',
          'X-Upload-Mime': file.type || '',
          'X-Upload-Name': encodeURIComponent(file.name),
        },
        body: file,
      });
      const assets = kind === 'model' ? models : textures;
      assets.push(data.asset.name);
      const ids = kind === 'model'
        ? ['instance-model-override', 'instance-spine-model-override'] : ['instance-texture-override'];
      for (const id of ids) addOption(byId(id), data.asset.name, `${file.name} (uploaded)`);
      status('instance-asset-upload-status', 'Upload saved. Select it above and Save Design to apply it.', true);
      input.value = '';
    } catch (error) {
      status('instance-asset-upload-status', error.message, false);
    } finally {
      input.disabled = false;
    }
  }

  byId('instance-identity-save').addEventListener('click', async () => {
    status('instance-identity-status', 'Saving…');
    try { await saveIdentity(); } catch (error) {
      status('instance-identity-status', error.message, false);
    }
  });
  byId('instance-design-save').addEventListener('click', async () => {
    byId('instance-design-save').disabled = true;
    status('instance-design-status', 'Saving…');
    try { await saveDesign(); } catch (error) {
      status('instance-design-status', error.message, false);
      byId('instance-design-save').disabled = false;
    }
  });
  byId('instance-music-save').addEventListener('click', async () => {
    status('instance-music-status', 'Saving…');
    try { await saveMusic(); } catch (error) {
      status('instance-music-status', error.message, false);
    }
  });
  byId('instance-theme').addEventListener('change', selectThemeProfile);
  byId('instance-design-preview').addEventListener('click', previewDesign);
  for (const id of ['instance-model-override', 'instance-spine-model-override',
    'instance-texture-override', 'instance-glowing-eyes']) {
    byId(id).addEventListener('change', () => {
      previewRevision++;
      window.SNFXThemePreview?.clear();
      status('instance-preview-status', 'Selections changed. Preview again to inspect them.');
    });
  }
  window.addEventListener('snfx:instance-settings-saved', event => {
    if (!['design', 'microphone'].includes(event.detail?.source)) void load();
  });
  byId('instance-icon').addEventListener('change', event => upload(event.target.files[0], 'icon'));
  byId('instance-music-upload').addEventListener('change', event => upload(event.target.files[0], 'music'));
  byId('instance-model-upload').addEventListener('change', event => uploadDesignAsset(event.target.files[0], 'model'));
  byId('instance-texture-upload').addEventListener('change', event => uploadDesignAsset(event.target.files[0], 'texture'));

  byId('instance-design-save').disabled = true;
  byId('instance-design-preview').disabled = true;
  window.SNFXInstanceAdmin = Object.freeze({ load });
}());
