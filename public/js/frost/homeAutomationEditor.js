import './homeAutomationConfig.js?v=2';
import { enhanceFrostDialog } from './dialogWindow.js?v=3';

let editorSequence = 0;
export function attachHomeAutomationEditor({ element, kind, sections, fields = [], getConfig, onSave, onPreview }) {
  const doc = element.ownerDocument;
  const button = doc.createElement('button');
  button.type = 'button';
  button.className = 'frost-ha-configure';
  button.textContent = 'Customize';
  button.setAttribute('aria-label', 'Customize ' + (element.querySelector('h2')?.textContent || kind));
  element.append(button);
  const dialog = doc.createElement('dialog');
  dialog.className = 'frost-ha-editor';
  const body = doc.createElement('div');
  const description = doc.createElement('p');
  description.textContent = 'Choose how exposed capabilities appear. Data mappings and device permissions stay in Home Assistant.';
  const form = doc.createElement('form');
  form.id = 'frost-ha-editor-form-' + ++editorSequence;
  const controls = doc.createElement('div');
  const status = doc.createElement('p');
  status.setAttribute('role', 'status');
  const preview = doc.createElement('div');
  preview.className = 'frost-ha-editor-preview';
  preview.setAttribute('aria-label', 'Presentation preview');
  preview.inert = true;
  const previewButton = doc.createElement('button');
  previewButton.type = 'button';
  previewButton.textContent = 'Preview';
  const save = doc.createElement('button');
  save.type = 'submit';
  save.setAttribute('form', form.id);
  save.textContent = 'Apply';
  const cancel = doc.createElement('button');
  cancel.type = 'button';
  cancel.textContent = 'Cancel';
  cancel.addEventListener('click', () => dialog.close());
  const actions = doc.createElement('div');
  actions.className = 'frost-dialog-actions';
  actions.append(previewButton, save, cancel);
  form.append(controls, status, preview);
  body.append(description, form);
  const editorWindow = enhanceFrostDialog(dialog, { title: 'Widget presentation', content: body,
    footer: actions, close: () => dialog.close(), document: doc });
  let draft;
  const definitions = () => typeof sections === 'function' ? sections() : sections;
  function normalize(value) {
    return globalThis.FrostHomeAutomationConfig.normalizePresentation(kind, value, definitions());
  }
  function fieldControl(field, host, value, change) {
    if (field.type === 'items') {
      const group = doc.createElement('fieldset');
      const legend = doc.createElement('legend');
      legend.textContent = field.label;
      group.append(legend);
      const choices = typeof field.options === 'function' ? field.options() : field.options || [];
      const saved = Array.isArray(value) ? value.map(item => ({ ...item })) : [];
      const items = [...saved, ...choices.filter(choice => !saved.some(item => item.id === choice.value))
        .map(choice => ({ id: choice.value, label: choice.label, visible: true }))];
      const update = () => { change(items); };
      const entries = doc.createElement('fieldset');
      const custom = field.allowCustom || ['images', 'buttons'].includes(field.key);
      if (!custom) {
        entries.disabled = saved.length === 0;
        fieldControl({ label: 'Use custom selection and order', type: 'checkbox' }, group, saved.length > 0, enabled => {
          entries.disabled = !enabled;
          change(enabled ? items : []);
        });
      }
      function renderItems() {
        entries.querySelectorAll('.frost-ha-section-editor').forEach(node => node.remove());
        items.forEach((item, index) => {
          const row = doc.createElement('div');
          row.className = 'frost-ha-section-editor';
          const choice = choices.find(option => option.value === item.id);
          fieldControl({ label: choice?.label || item.label || 'Unavailable saved item', type: 'checkbox' },
            row, item.visible !== false, next => { item.visible = next; update(); });
          fieldControl({ label: 'Label', type: 'text' }, row, item.label || choice?.label || '',
            next => { item.label = next; update(); });
          for (const extra of field.itemFields || []) fieldControl(extra, row,
            item[extra.key] ?? (extra.type === 'checkbox' && /^show/.test(extra.key) ? true : undefined),
            next => { item[extra.key] = next; update(); });
          for (const [label, offset] of [['Move up', -1], ['Move down', 1]]) {
            const move = doc.createElement('button');
            move.type = 'button';
            move.textContent = label;
            move.setAttribute('aria-label', label + ': ' + (item.label || choice?.label || 'Item'));
            move.disabled = index + offset < 0 || index + offset >= items.length;
            move.addEventListener('click', () => {
              [items[index], items[index + offset]] = [items[index + offset], items[index]];
              update();
              renderItems();
            });
            row.append(move);
          }
          if (custom) {
            const remove = doc.createElement('button');
            remove.type = 'button';
            remove.textContent = 'Remove';
            remove.addEventListener('click', () => { items.splice(index, 1); update(); renderItems(); });
            row.append(remove);
          }
          entries.append(row);
        });
      }
      renderItems();
      group.append(entries);
      if (custom) {
        const add = doc.createElement('button');
        add.type = 'button';
        add.textContent = 'Add ' + field.label.toLowerCase();
        add.addEventListener('click', () => {
          items.push({ id: 'custom-' + globalThis.crypto.randomUUID(), label: 'New item', visible: true });
          update();
          renderItems();
        });
        group.append(add);
      }
      host.append(group);
      return;
    }
    const row = doc.createElement('label');
    row.className = 'frost-ha-editor-field';
    const name = doc.createElement('span');
    name.textContent = field.label;
    const input = doc.createElement(field.type === 'select' ? 'select' : 'input');
    if (field.type === 'select') {
      for (const item of field.options || []) {
        const option = doc.createElement('option');
        option.value = typeof item === 'string' ? item : item.value;
        option.textContent = typeof item === 'string' ? item : item.label;
        input.append(option);
      }
      input.value = String(value ?? (typeof field.options?.[0] === 'string' ? field.options[0] : field.options?.[0]?.value) ?? '');
    } else {
      input.type = field.type || 'text';
      if (input.type === 'checkbox') input.checked = value === true;
      else input.value = String(value ?? '');
      for (const key of ['min', 'max', 'step']) if (field[key] !== undefined) input[key] = field[key];
      if (input.type === 'text' || input.type === 'url') input.maxLength = field.maxLength || (/url/i.test(field.key || '') ? 2048 : 100);
    }
    input.addEventListener('change', () => {
      change(input.type === 'checkbox' ? input.checked : input.type === 'number' ? Number(input.value) : input.value);
      preview.replaceChildren();
    });
    row.append(name, input);
    host.append(row);
  }
  function render() {
    controls.replaceChildren();
    fieldControl({ label: 'Visible', type: 'checkbox' }, controls, draft.visible, value => { draft.visible = value; });
    for (const [key, label, options] of [
      ['density', 'Density', ['comfortable', 'compact']],
      ['layout', 'Layout', ['auto', 'single', 'grid']],
      ['appearance', 'Appearance', ['default', 'muted', 'accent']],
      ['unavailable', 'Unavailable capabilities', [{ value: 'show', label: 'Show unavailable state' }, { value: 'hide', label: 'Hide unavailable items' }]],
    ]) fieldControl({ key, label, options, type: 'select' }, controls, draft[key], value => { draft[key] = value; });
    const group = doc.createElement('fieldset');
    const legend = doc.createElement('legend');
    legend.textContent = kind === 'home' ? 'Badges: visibility, labels and order' : 'Sections: visibility, labels and order';
    group.append(legend);
    draft.sections.forEach((section, index) => {
      const row = doc.createElement('div');
      row.className = 'frost-ha-section-editor';
      fieldControl({ label: section.label, type: 'checkbox' }, row, section.visible, value => { section.visible = value; });
      fieldControl({ label: 'Label', type: 'text' }, row, section.label, value => { section.label = value; });
      for (const [text, offset] of [['Move up', -1], ['Move down', 1]]) {
        const move = doc.createElement('button');
        move.type = 'button';
        move.textContent = text;
        move.setAttribute('aria-label', text + ': ' + section.label);
        move.disabled = index + offset < 0 || index + offset >= draft.sections.length;
        move.addEventListener('click', () => {
          const next = index + offset;
          [draft.sections[index], draft.sections[next]] = [draft.sections[next], draft.sections[index]];
          render();
        });
        row.append(move);
      }
      group.append(row);
    });
    controls.append(group);
    for (const field of typeof fields === 'function' ? fields() : fields) {
      fieldControl(field, controls, draft[field.key], value => { draft[field.key] = value; });
    }
  }
  previewButton.addEventListener('click', () => {
    try {
      const config = normalize(draft);
      preview.replaceChildren();
      globalThis.FrostHomeAutomationConfig.applyPresentation(preview, config);
      if (onPreview) onPreview(preview, config);
      else {
        const copy = element.cloneNode(true);
        copy.querySelectorAll('button, input, select, video, audio, iframe, .frost-cc-widget-controls').forEach(node => node.remove());
        preview.append(copy);
      }
      preview.querySelectorAll('[id]').forEach(node => node.removeAttribute('id'));
      status.textContent = 'Preview only. No controls are executed.';
    } catch (error) { status.textContent = error.message; }
  });
  form.addEventListener('submit', async event => {
    event.preventDefault();
    save.disabled = true;
    try { await onSave(normalize(draft)); dialog.close(); }
    catch (error) { status.textContent = error.message; }
    finally { save.disabled = false; }
  });
  button.addEventListener('click', () => {
    try {
      draft = normalize(getConfig());
      status.textContent = '';
      preview.replaceChildren();
      render();
      if (!dialog.isConnected) doc.body.append(dialog);
      editorWindow.show();
    } catch (error) { button.title = error.message; console.error('[Home Automation] Editor failed:', error); }
  });
  dialog.addEventListener('close', () => { dialog.remove(); button.focus(); });
  return { button, close() { if (dialog.open) dialog.close(); dialog.remove(); } };
}
