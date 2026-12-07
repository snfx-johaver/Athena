(function(root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.SNFXNavigationImages = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function() {
  'use strict';
  const DIRECTORY = '/images/agents/';
  const defaults = Object.freeze({
    kometa: 'curator-tag.png',
    architecture: 'grid-tag.png',
    heart: 'heart-tag.png',
    social: 'envoy.png',
    forge: 'forge.png',
  });
  function valid(value) {
    return typeof value === 'string'
      && (value === '' || /^\/images\/agents\/[a-z0-9][a-z0-9_-]*\.(?:png|jpe?g|webp)$/i.test(value));
  }
  function imageFor(section) {
    if (Object.prototype.hasOwnProperty.call(section, 'navImage')) {
      return valid(section.navImage) ? section.navImage : '';
    }
    const key = Object.prototype.hasOwnProperty.call(defaults, section.template) ? section.template : section.id;
    const name = Object.prototype.hasOwnProperty.call(defaults, key) ? defaults[key] : '';
    return name ? DIRECTORY + name : '';
  }
  return Object.freeze({ DIRECTORY, valid, imageFor });
});
