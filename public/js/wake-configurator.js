(function () {
  'use strict';

  const root = document.getElementById('wake-configurator');
  if (!root) return;
  const api = window.FrostWakeProfiles;
  const base = '/api/instance/voice';
  const state = { config: null, models: [], savedModelId: 'builtin', previewId: '', hour: new Date().getHours(), exampleIssues: 3, saving: false };
  const icons = {
    wave: '<path d="M3 10v4m4-8v12m5-16v20m5-16v12m4-8v4"/>',
    sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1 1m12 12 1 1M5 19l1-1M18 6l1-1"/>',
    moon: '<path d="M20 14A8 8 0 0 1 10 4a8 8 0 1 0 10 10Z"/>',
    chat: '<path d="M4 4h16v12H9l-5 4V4Z"/><path d="M8 8h8m-8 4h5"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    trash: '<path d="M4 6h16M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7m4-7v7"/>',
    upload: '<path d="M12 16V3m-5 5 5-5 5 5M4 16v5h16v-5"/>',
    github: '<circle cx="12" cy="12" r="9"/><path d="M8 20v-3c-3-1-3-6-1-7L7 6l4 2h2l4-2v4c2 1 2 6-1 7v3"/>',
    snow: '<path d="M12 2v20M3 7l18 10M3 17 21 7M8 4l4 3 4-3M8 20l4-3 4 3"/>',
  };
  function node(tag, className, value) {
    const element = document.createElement(tag);
    if (className) element.className = className;
    if (value !== undefined) element.textContent = value;
    return element;
  }
  function icon(name) {
    const holder = node('span', 'wake-icon');
    holder.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${icons[name] || icons.wave}</svg>`;
    return holder;
  }
  function button(label, name, handler, className = '') {
    const element = node('button', 'btn wake-button ' + className);
    element.type = 'button';
    element.append(icon(name), node('span', '', label));
    element.addEventListener('click', handler);
    return element;
  }
  function removeButton(label, handler) {
    const element = button('', 'trash', handler, 'wake-icon-button');
    element.setAttribute('aria-label', label);
    element.title = label;
    return element;
  }
  function field(label, control) {
    const holder = node('label', 'wake-field');
    holder.append(node('span', 'wake-field-label', label), control);
    return holder;
  }
  function input(value, label, onInput, maxLength = 360) {
    const element = node('input', 'input');
    element.type = 'text';
    element.value = value;
    element.maxLength = maxLength;
    element.setAttribute('aria-label', label);
    element.addEventListener('input', () => { onInput(element.value); preview(); });
    return element;
  }
  function select(options, selected, label, change) {
    const element = node('select', 'input');
    element.setAttribute('aria-label', label);
    options.forEach(([value, title]) => {
      const option = node('option', '', title);
      option.value = value;
      element.append(option);
    });
    element.value = selected;
    element.addEventListener('change', () => { change(element.value); preview(); });
    return element;
  }
  function message(value, error = false) {
    const element = document.getElementById('wake-config-status');
    element.textContent = value;
    element.className = 'status-msg ' + (error ? 'error' : 'success');
  }
  async function request(url, options = {}) {
    const response = await fetch(url, { credentials: 'same-origin', cache: 'no-store', ...options });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || `Request failed (${response.status})`);
    return data;
  }
  function csrf() { return { 'X-CSRF-Token': window.snfxAdminCsrfToken || '' }; }
  function identity() {
    return { name: window.FrostPersona?.userName() || 'Operator', assistant: window.FrostPersona?.assistantName() || 'Frost' };
  }
  function options() { return [['', 'No spoken reply'], ...state.config.profiles.map(profile => [profile.id, profile.title])]; }

  function preview() {
    const bubble = document.getElementById('wake-preview-text');
    if (!bubble || !state.config) return;
    const profile = state.config.profiles.find(item => item.id === state.previewId);
    const response = profile && api.selectResponse(profile, state.hour, {
      github: { available: state.config.github.enabled, issueCount: state.exampleIssues },
    });
    bubble.textContent = response ? api.render(response.text, {
      ...identity(), timeOfDay: api.period(state.hour), issueCount: state.exampleIssues,
      repositories: state.config.github.repositories.join(', ') || 'your connected repository',
      hours: state.config.github.hours,
    }) : 'No spoken reply for this card and time. The assistant still opens.';
    document.getElementById('wake-preview-time').textContent =
      `${String(state.hour).padStart(2, '0')}:00 / ${api.period(state.hour)}`;
  }

  function renderPreview() {
    const aside = node('aside', 'wake-preview');
    aside.append(node('div', 'wake-eyebrow', 'REPLY STUDIO'));
    const visual = node('div', 'wake-preview-orb');
    visual.append(icon('wave'));
    aside.append(visual, node('div', 'wake-preview-time'));
    aside.lastChild.id = 'wake-preview-time';
    const bubble = node('p', 'wake-preview-bubble');
    bubble.id = 'wake-preview-text';
    bubble.setAttribute('aria-live', 'polite');
    aside.append(bubble);
    aside.append(field('Preview card', select(options(), state.previewId, 'Preview card', value => {
      state.previewId = value;
    })));
    const times = node('div', 'wake-time-pills');
    [['Morning', 8, 'sun'], ['Afternoon', 14, 'sun'], ['Evening', 19, 'moon'], ['Night', 23, 'moon']]
      .forEach(([label, hour, name]) => times.append(button(label, name, () => { state.hour = hour; preview(); })));
    aside.append(times, button('Another variant', 'chat', preview));
    aside.append(node('p', 'wake-caption', 'Preview uses example GitHub data, not a live check. Time follows the device opening the assistant.'));
    const count = node('input', 'input');
    count.type = 'number';
    count.min = '0';
    count.max = '999';
    count.value = String(state.exampleIssues);
    count.addEventListener('input', () => { state.exampleIssues = Math.max(0, Math.min(999, Number(count.value) || 0)); preview(); });
    aside.append(field('Example new issues', count));
    return aside;
  }

  function renderProfile(profile) {
    const card = node('section', 'wake-card');
    const header = node('div', 'wake-card-header');
    header.append(icon(profile.id === 'briefing' ? 'github' : 'chat'));
    const remove = removeButton('Delete ' + profile.title, () => {
      state.config.profiles = state.config.profiles.filter(item => item !== profile);
      if (state.config.modelProfileId === profile.id) state.config.modelProfileId = '';
      if (state.previewId === profile.id) state.previewId = state.config.profiles[0]?.id || '';
      render();
    });
    header.append(input(profile.title, 'Wake card title', value => {
      profile.title = value;
      remove.setAttribute('aria-label', 'Delete ' + value);
      remove.title = 'Delete ' + value;
      root.querySelectorAll('select[aria-label="Preview card"], select[aria-label="Model reply card"]').forEach(control => {
        Array.from(control.options).filter(option => option.value === profile.id).forEach(option => { option.textContent = value; });
      });
    }, 80), remove);
    card.append(header);
    const phrases = node('div', 'wake-phrases');
    profile.phrases.forEach((phrase, index) => {
      const chip = node('div', 'wake-phrase');
      chip.append(icon('wave'), input(phrase, 'Wake phrase', value => { profile.phrases[index] = value; }, 100),
        removeButton('Remove wake phrase', () => { profile.phrases.splice(index, 1); render(); }));
      phrases.append(chip);
    });
    if (profile.phrases.length < 8) phrases.append(button('Phrase', 'plus', () => { profile.phrases.push(''); render(); }));
    card.append(node('p', 'wake-caption', 'WHEN YOU SAY'), phrases);
    const replies = node('div', 'wake-replies');
    profile.responses.forEach((response, index) => {
      const row = node('div', 'wake-reply');
      const conditions = node('div', 'wake-reply-conditions');
      conditions.append(icon(response.period === 'night' || response.period === 'evening' ? 'moon' : 'sun'));
      conditions.append(select(api.PERIODS.map(value => [value, value === 'any' ? 'Any time' : value[0].toUpperCase() + value.slice(1)]),
        response.period, 'Reply time', value => { response.period = value; }));
      conditions.append(select([['always', 'Always'], ['github-issues', 'New GitHub issues']],
        response.condition, 'Reply condition', value => { response.condition = value; }));
      conditions.append(removeButton('Remove reply variant', () => { profile.responses.splice(index, 1); render(); }));
      const reply = node('textarea', 'input');
      reply.rows = 2;
      reply.maxLength = 360;
      reply.value = response.text;
      reply.setAttribute('aria-label', 'Spoken reply variant');
      reply.addEventListener('input', () => { response.text = reply.value; preview(); });
      row.append(conditions, reply);
      replies.append(row);
    });
    card.append(node('p', 'wake-caption', 'THE ASSISTANT REPLIES'), replies);
    if (profile.responses.length < 12) card.append(button('Reply variant', 'plus', () => {
      profile.responses.push({ text: '', period: 'any', condition: 'always' });
      render();
    }));
    return card;
  }

  async function validateModel(buffer) {
    const module = await import('/js/frost/WakeWordDetector.js?v=18');
    await module.validateCustomWakeModel(buffer);
  }
  async function upload(file) {
    if (!file) return;
    const element = document.getElementById('wake-model-upload');
    element.disabled = true;
    message('Checking model compatibility locally...');
    try {
      if (!/\.onnx$/i.test(file.name) || !file.size || file.size > 16 * 1024 * 1024) {
        throw new Error('Choose a self-contained .onnx classifier of at most 16 MB');
      }
      const buffer = await file.arrayBuffer();
      await validateModel(buffer);
      const data = await request(base + '/admin/models', {
        method: 'POST', headers: { ...csrf(), 'Content-Type': 'application/octet-stream',
          'X-Upload-Name': encodeURIComponent(file.name) }, body: buffer,
      });
      state.models.push(data.model);
      state.config.modelId = data.model.id;
      state.config.modelPhrase = '';
      render();
      message('Model checked and uploaded. Enter its trained wake phrase, then save to activate it.');
    } catch (error) { message(error.message, true); } finally { element.disabled = false; }
  }

  function renderModel() {
    const box = node('section', 'wake-model-box');
    const heading = node('div', 'wake-card-header');
    heading.append(icon('wave'), node('h3', '', 'Wake model'), node('span', 'wake-badge', 'ONE ACTIVE MODEL'));
    box.append(heading);
    const choices = node('div', 'wake-model-choices');
    [['builtin', 'Built-in Frost', 'snow'], ...state.models.map(model => [model.id, model.title, 'wave'])]
      .forEach(([id, title, name]) => {
        const choice = button(title, name, () => {
          if (state.config.modelId !== id) state.config.modelPhrase = id === 'builtin' ? 'Frost' : '';
          state.config.modelId = id;
          render();
        }, 'wake-model-choice');
        choice.setAttribute('aria-pressed', String(state.config.modelId === id));
        choices.append(choice);
      });
    box.append(choices);
    if (state.config.modelId !== 'builtin') {
      box.append(field('The phrase this model was trained to hear',
        input(state.config.modelPhrase, 'Trained wake phrase', value => { state.config.modelPhrase = value; }, 80)));
      const remove = button('Remove this model', 'trash', async () => {
        try {
          await request(base + '/admin/models/' + state.config.modelId, { method: 'DELETE', headers: csrf() });
          state.models = state.models.filter(model => model.id !== state.config.modelId);
          state.config.modelId = 'builtin';
          state.config.modelPhrase = 'Frost';
          render();
          message('Unused model removed.');
        } catch (error) { message(error.message, true); }
      });
      remove.disabled = state.config.modelId === state.savedModelId;
      remove.title = remove.disabled ? 'Save another active model before deleting this one' : 'Remove this unused uploaded model';
      box.append(remove);
    }
    box.append(field('Reply card used by the trained model', select(options(), state.config.modelProfileId,
      'Model reply card', value => { state.config.modelProfileId = value; })));
    const uploadInput = node('input', 'input');
    uploadInput.type = 'file';
    uploadInput.accept = '.onnx';
    uploadInput.id = 'wake-model-upload';
    uploadInput.addEventListener('change', () => { void upload(uploadInput.files[0]); });
    box.append(field('Upload your trained model', uploadInput));
    box.append(node('p', 'wake-caption', 'openWakeWord classifier / float32 [1,16,96] / one probability / self-contained ONNX / 16 MB maximum'));
    const details = node('details', 'wake-help');
    details.append(node('summary', '', 'Model and phrase modes'));
    details.append(node('p', '', 'A display name does not retrain a wake word. Upload a compatible trained classifier, select its reply card, and choose Wake word model in the Voice trigger setting. Speech confirmation instead matches the phrase cards below. Uploads are checked locally before saving; test your model with real speech and room noise before relying on it. External weight files and arbitrary audio/model formats are not supported.'));
    box.append(details);
    return box;
  }

  function renderGithub() {
    const box = node('section', 'wake-model-box');
    const heading = node('div', 'wake-card-header');
    heading.append(icon('github'), node('h3', '', 'On-wake briefing'));
    box.append(heading);
    const toggle = node('input');
    toggle.type = 'checkbox';
    toggle.checked = state.config.github.enabled;
    toggle.addEventListener('change', () => { state.config.github.enabled = toggle.checked; preview(); });
    const label = node('label', 'checkbox-label');
    label.append(toggle, node('span', '', 'Mention newly opened GitHub issues'));
    box.append(label);
    const repositories = node('div', 'wake-repositories');
    repositories.append(node('p', 'wake-field-label', 'Repositories (up to 5)'));
    const accessStatus = node('p', 'wake-caption');
    accessStatus.setAttribute('role', 'status');
    function changed() { accessStatus.textContent = 'Repository settings changed. Check GitHub access again.'; }
    state.config.github.repositories.forEach((repository, index) => {
      const row = node('div', 'wake-repository-row');
      const control = input(repository, `Briefing repository ${index + 1}`, value => {
        state.config.github.repositories[index] = value;
        control.setCustomValidity('');
        changed();
      }, 240);
      control.placeholder = 'owner/repository or https://github.com/owner/repository';
      control.spellcheck = false;
      control.autocomplete = 'off';
      control.addEventListener('change', () => {
        try {
          control.value = api.repositoryName(control.value);
          state.config.github.repositories[index] = control.value;
          control.setCustomValidity('');
          preview();
        } catch (error) {
          control.setCustomValidity(error.message);
          control.reportValidity();
        }
      });
      row.append(control, removeButton(`Remove repository ${index + 1}`, () => {
        state.config.github.repositories.splice(index, 1);
        render();
      }));
      repositories.append(row);
    });
    const add = button('Add repository', 'plus', () => {
      state.config.github.repositories.push('');
      render();
      root.querySelector('.wake-repository-row:last-child input')?.focus();
    });
    add.disabled = state.config.github.repositories.length >= 5;
    box.append(repositories, add);
    box.append(node('p', 'wake-caption', 'Add one repository per field, or paste its GitHub URL. Remove all entries to use the connected repository from Admin Widgets.'));
    const hours = node('input', 'input');
    hours.type = 'number';
    hours.min = '1';
    hours.max = '168';
    hours.value = String(state.config.github.hours);
    hours.addEventListener('input', () => { state.config.github.hours = Number(hours.value); changed(); preview(); });
    box.append(field('New within the last hours', hours));
    const check = button('Check GitHub access', 'github', async () => {
      check.disabled = true;
      accessStatus.textContent = 'Checking repository access and new issues...';
      accessStatus.className = 'wake-caption';
      const selected = JSON.stringify(state.config.github);
      try {
        const github = api.normalize({ ...api.defaults(), github: state.config.github }).github;
        const result = await request(base + '/admin/github/check', { method: 'POST',
          headers: { ...csrf(), 'Content-Type': 'application/json' }, body: JSON.stringify({ github }) });
        accessStatus.textContent = selected === JSON.stringify(state.config.github)
          ? `Access verified for ${result.github.repositories.join(', ')}. ${result.github.issueCount} new open issues in the last ${github.hours} hours. Save to apply these settings.`
          : 'Repository settings changed. Check GitHub access again.';
      } catch (error) {
        accessStatus.textContent = error.message;
        accessStatus.className = 'wake-caption error';
      } finally { check.disabled = false; }
    });
    box.append(check, accessStatus);
    box.append(node('p', 'wake-caption', 'Public repositories can be read without a token, with lower GitHub rate limits. Private repositories use the saved GitHub token in Admin Widgets: select every briefing repository and grant read-only Issues and Metadata access (plus organization approval if required). Check access before saving. Read-only, on wake only; no idle interruptions. New means created within this window and still open, not unread since your last visit. A failed check is reported, never called zero issues.'));
    return box;
  }

  function renderCommunication() {
    const box = node('section', 'wake-model-box');
    box.append(node('h3', '', 'Communication briefing'));
    [['calendar', 'Upcoming calendar'], ['mail', 'Unread email'], ['openLoops', 'Open tasks']]
      .forEach(([key, title]) => {
        const toggle = node('input');
        toggle.type = 'checkbox';
        toggle.checked = state.config.communication[key];
        toggle.addEventListener('change', () => { state.config.communication[key] = toggle.checked; });
        const label = node('label', 'checkbox-label');
        label.append(toggle, node('span', '', title));
        box.append(label);
      });
    box.append(node('p', 'wake-caption', 'Selected sources are read on wake and added to the chosen reply. Clear all replies on a card to open silently.'));
    return box;
  }

  function addProfile(example) {
    if (state.config.profiles.length >= 12) return message('A maximum of 12 wake cards is supported.', true);
    const profile = example ? structuredClone(api.defaults().profiles[1])
      : { title: 'New wake card', phrases: [''], responses: [{ text: '', period: 'any', condition: 'always' }] };
    profile.id = 'wake-' + crypto.randomUUID();
    if (example) profile.phrases = [];
    state.config.profiles.push(profile);
    state.previewId = profile.id;
    render();
  }

  function render() {
    root.replaceChildren();
    const flow = node('div', 'wake-flow');
    [['wave', 'Hear your phrase'], ['sun', 'Read the moment'], ['chat', 'Pick a reply']]
      .forEach(([name, label]) => {
        const step = node('div', 'wake-flow-step');
        step.append(icon(name), node('span', '', label));
        flow.append(step);
      });
    root.append(flow, renderModel());
    const layout = node('div', 'wake-studio-layout'), cards = node('div', 'wake-cards');
    state.config.profiles.forEach(profile => cards.append(renderProfile(profile)));
    const actions = node('div', 'wake-card-actions');
    actions.append(button('Wake card', 'plus', () => addProfile(false)),
      button('GitHub example', 'github', () => addProfile(true)));
    cards.append(actions, node('p', 'wake-caption', 'Tokens: {name}, {assistant}, {timeOfDay}, {issueCount}, {repositories}, {hours}. Specific times and available issue briefings take priority; equally suitable replies vary randomly. Delete all replies to open without speaking.'));
    layout.append(cards, renderPreview());
    root.append(layout, renderCommunication(), renderGithub());
    async function saveExperience() {
      if (state.saving) return;
      state.saving = true;
      state.saveButtons.forEach(control => { control.disabled = true; });
      try {
        const config = api.normalize(state.config);
        if (config.modelId !== 'builtin') {
          const model = state.models.find(item => item.id === config.modelId);
          if (!model) throw new Error('Select a stored model');
          const response = await fetch(model.url, { credentials: 'same-origin', cache: 'no-store' });
          if (!response.ok) throw new Error(`Selected model is unavailable (${response.status})`);
          await validateModel(await response.arrayBuffer());
        }
        const result = await request(base + '/admin/config', { method: 'PUT',
          headers: { ...csrf(), 'Content-Type': 'application/json' }, body: JSON.stringify({
            config, triggerMode: document.getElementById('int-voice-trigger-mode').value,
            preListenerSilenceMs: document.getElementById('int-prelistener-silence').value,
            followUpEnabled: document.getElementById('int-voice-follow-up-enabled').checked,
            followUpSeconds: document.getElementById('int-voice-follow-up-seconds').value,
          }) });
        state.config = result.config;
        state.savedModelId = result.config.modelId;
        render();
        message('Saved and read back. Reload open assistant tabs to use this wake experience.');
      } catch (error) { message(error.message, true); } finally {
        state.saving = false;
        state.saveButtons.forEach(control => { control.disabled = false; });
      }
    }
    const topSave = button('Save wake experience', 'wave', saveExperience, 'btn-primary');
    const bottomSave = button('Save wake experience', 'wave', saveExperience, 'btn-primary');
    state.saveButtons = [topSave, bottomSave];
    topSave.disabled = bottomSave.disabled = state.saving;
    document.getElementById('wake-save-top').replaceChildren(topSave);
    root.append(bottomSave);
    preview();
  }

  async function initialize() {
    try {
      if (!api) throw new Error('Wake configurator did not load. Reload this page.');
      const data = await request(base + '/config');
      state.config = api.normalize(data.config);
      state.models = data.models;
      state.savedModelId = state.config.modelId;
      state.previewId = state.config.modelProfileId || state.config.profiles[0]?.id || '';
      document.getElementById('int-voice-trigger-mode').value = data.triggerMode;
      document.getElementById('int-prelistener-silence').value = data.preListenerSilenceMs;
      render();
      document.getElementById('int-voice-trigger-mode').disabled = false;
      document.getElementById('int-prelistener-silence').disabled = false;
    } catch (error) { message(error.message, true); }
  }
  void initialize();
}());
