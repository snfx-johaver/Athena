import { widgetIcon } from '../frost/widgetIcons.js?v=5';

export function communicationAdminUi(document, options = {}) {
  function node(tag, text = '', parent, className = '') {
    const element = document.createElement(tag);
    if (text) element.textContent = text;
    if (className) element.className = className;
    parent?.append(element);
    return element;
  }
  function help(parent, label, text, links = []) {
    const content = node('div');
    node('p', text, content);
    for (const [title, href] of links) {
      const link = node('a', title, node('p', '', content));
      link.href = href; link.target = '_blank'; link.rel = 'noopener noreferrer';
    }
    let details;
    if (options.createHelp) details = options.createHelp(label, content);
    else {
      details = node('details', '', null, 'report-field-help');
      const summary = node('summary', '?', details);
      summary.setAttribute('aria-label', 'Help: ' + label);
      node('div', '', details).append(content);
      details.addEventListener('keydown', event => {
        if (event.key === 'Escape') { details.open = false; summary.focus(); }
      });
    }
    parent.append(details);
    return details;
  }
  function title(parent, label, icon = 'connect', level = 'h4') {
    const heading = node(level === 'span' ? 'span' : 'div', '', parent, 'communication-admin-heading');
    const name = node(level, '', heading);
    name.append(widgetIcon(icon, document), node('span', label));
    return heading;
  }
  function card(parent, label, icon, state) {
    const element = node('article', '', parent, 'communication-admin-card');
    const heading = title(element, label, icon);
    if (state) node('span', state, heading, 'communication-state');
    return { element, heading };
  }
  function field(form, label, name, value = '', type = 'text') {
    const wrapper = node('label', label, form, 'form-group');
    const input = node('input', '', wrapper, 'input');
    input.name = name; input.type = type; input.value = value || '';
    input.autocomplete = type === 'password' ? 'new-password' : 'off';
    input.maxLength = type === 'password' ? 8192 : 254;
    return input;
  }
  function action(element, label, icon = 'save', variant = '') {
    element.className = 'btn btn-sm' + (variant ? ' btn-' + variant : '');
    element.setAttribute('aria-label', label);
    element.title = label;
    element.textContent = '';
    element.append(widgetIcon(icon, document), node('span', label));
    return element;
  }
  function disclosure(parent, label) {
    const details = node('details', '', parent, 'integration-details communication-admin-details');
    node('summary', label, details);
    return details;
  }
  return { node, help, title, card, field, action, disclosure,
    enhance(root) { options.initHelp?.(root); } };
}
