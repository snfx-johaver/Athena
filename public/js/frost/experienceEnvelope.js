(function(root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.SNFXFrostExperiences = api;
}(typeof self !== 'undefined' ? self : this, function() {
  'use strict';

  var UI_REFERENCE = /\b(?:this|that|current|visible|selected|on[- ]screen)\s+(?:screen|widget|route|board|object|page|tab|browser|camera|journey|map|destination)\b|\b(?:dit|dat|deze|huidige|zichtbare|geselecteerde)\s+(?:scherm|widget|route|bord|object|pagina|tabblad|browser|camera|reis|kaart|bestemming)\b/i;
  var MAX_UI_CHARS = 2048;

  function normalizeExperience(value) {
    if (value === undefined || value === null || value === '') return 'chat';
    if (!['chat', 'agent', 'code'].includes(value)) throw new Error('Choose Chat, Agent or Code.');
    return value;
  }

  function compact(value, depth) {
    if (depth > 4 || value === null || value === undefined) return undefined;
    if (typeof value === 'string') return value.trim() ? value.slice(0, 240) : undefined;
    if (typeof value === 'number') return Number.isFinite(value) ? value : undefined;
    if (typeof value === 'boolean') return value;
    if (Array.isArray(value)) {
      var items = value.slice(0, 8).map(function(item) { return compact(item, depth + 1); })
        .filter(function(item) { return item !== undefined; });
      return items.length ? items : undefined;
    }
    if (typeof value !== 'object') return undefined;
    var result = {};
    Object.keys(value).sort().slice(0, 24).forEach(function(key) {
      if (!/^[a-zA-Z][a-zA-Z0-9_-]{0,47}$/.test(key)
          || /token|password|credential|secret|latitude|longitude|coordinates|bounds/i.test(key)) return;
      var item = compact(value[key], depth + 1);
      if (item !== undefined) result[key] = item;
    });
    return Object.keys(result).length ? result : undefined;
  }

  function selectNavigatorContext(message, context) {
    if (typeof message !== 'string' || !UI_REFERENCE.test(message)
        || !context || Array.isArray(context) || typeof context !== 'object') return null;
    var selected = compact(context, 0);
    if (!selected) return null;
    while (JSON.stringify(selected).length > MAX_UI_CHARS) {
      var keys = Object.keys(selected);
      if (!keys.length) return null;
      delete selected[keys[keys.length - 1]];
    }
    return Object.keys(selected).length ? selected : null;
  }

  return { normalizeExperience: normalizeExperience, selectNavigatorContext: selectNavigatorContext };
}));
