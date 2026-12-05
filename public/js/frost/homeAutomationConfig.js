(function(root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.FrostHomeAutomationConfig = api;
})(globalThis, function() {
  'use strict';
  const KINDS = Object.freeze({
    'home-assistant': 'home', home: 'home', lights: 'lights', energy: 'energy',
    audi: 'car', car: 'car', 'system-security': 'security', security: 'security',
    'unifi-cameras': 'cameras', cameras: 'cameras',
  });
  const SECTIONS = Object.freeze({
    home: ['areas', 'lights', 'climate', 'security', 'media', 'people', 'energy', 'weather', 'downloads', 'household'],
    lights: ['areas', 'members', 'scenes'],
    energy: ['flow', 'readings', 'freshness'],
    car: ['indicators', 'range', 'images', 'map', 'buttons'],
    security: ['overview', 'alarm', 'locks', 'openings', 'motion', 'smoke', 'water', 'camera-privacy', 'actions'],
    cameras: ['viewer', 'privacy'],
  });
  const label = id => id.replace(/-/g, ' ').replace(/^\w/, value => value.toUpperCase());
  const record = value => value && typeof value === 'object' && !Array.isArray(value);
  function bounded(value, depth = 0) {
    if (depth > 6) throw new Error('Widget presentation is nested too deeply.');
    if (value === null || typeof value === 'boolean') return value;
    if (typeof value === 'number' && Number.isFinite(value) && Math.abs(value) <= 1e9) return value;
    if (typeof value === 'string' && value.length <= 2048) return value;
    if (Array.isArray(value) && value.length <= 200) return value.map(item => bounded(item, depth + 1));
    if (record(value) && Object.keys(value).length <= 80) {
      const result = {};
      for (const [key, item] of Object.entries(value)) {
        if (!/^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/.test(key) || ['constructor', 'prototype', '__proto__'].includes(key)) {
          throw new Error('Invalid presentation field.');
        }
        result[key] = bounded(item, depth + 1);
      }
      return result;
    }
    throw new Error('Invalid widget presentation value.');
  }
  function validatePresentation(value) {
    if (!record(value) || JSON.stringify(value).length > 32000) throw new Error('Invalid widget presentation.');
    const result = bounded(value);
    for (const [key, options] of Object.entries({
      density: ['comfortable', 'compact'], layout: ['auto', 'single', 'grid'],
      appearance: ['default', 'muted', 'accent'], unavailable: ['show', 'hide'],
    })) {
      if (result[key] !== undefined && !options.includes(result[key])) throw new Error('Invalid presentation ' + key + '.');
    }
    if (result.visible !== undefined && typeof result.visible !== 'boolean') throw new Error('Invalid widget visibility.');
    if (result.sections !== undefined) {
      if (!Array.isArray(result.sections) || result.sections.length > 100) throw new Error('Invalid sections.');
      const ids = new Set();
      for (const section of result.sections) {
        if (!record(section) || typeof section.id !== 'string' || !section.id || section.id.length > 160
            || ids.has(section.id) || typeof section.visible !== 'boolean'
            || typeof section.label !== 'string' || section.label.length > 100) throw new Error('Invalid section presentation.');
        ids.add(section.id);
      }
    }
    return result;
  }
  function normalizePresentation(kind, input = {}, definitions) {
    const value = validatePresentation(input);
    const source = definitions || (SECTIONS[KINDS[kind] || kind] || []).map(id => ({ id, label: label(id) }));
    const available = new Map(source.map(item => [item.id, item]));
    const ordered = [];
    for (const saved of value.sections || []) {
      ordered.push({ id: saved.id, label: saved.label || available.get(saved.id)?.label || label(saved.id), visible: saved.visible });
      available.delete(saved.id);
    }
    for (const item of available.values()) ordered.push({ id: item.id, label: item.label || label(item.id), visible: value.sections === undefined });
    return { visible: true, density: 'comfortable', layout: 'auto', appearance: 'default', unavailable: 'show',
      ...value, sections: ordered };
  }
  function applyPresentation(element, config) {
    element.dataset.density = config.density;
    element.dataset.layout = config.layout;
    element.dataset.appearance = config.appearance;
    element.dataset.presentationVisible = String(config.visible);
  }
  return { KINDS, SECTIONS, normalizePresentation, validatePresentation, applyPresentation };
});
