(function(root) {
  'use strict';
  const defaults = {
    agentId: 'nexus', googleAgentId: 'nexus', googleAccount: '', sources: ['outlook'], accountIds: [],
    view: 'list', days_to_show: 7, first_day_of_week: 'monday',
    show_location: true, show_description: false, show_end_time: true,
    show_empty_days: false, show_past_events: false, filter_duplicates: true,
    refresh_interval: 5, entities: [],
    list: { compact_events_to_show: 8 },
    column: { days_to_show: 3 },
    time_grid: { days_to_show: 7 },
    month: { weeks: 6 },
    toolbar: { show: true, navigation: true, search: true, legend: 'menu', add_event: false,
      view_switcher: false, refresh: false },
  };
  function validateCalendarConfig(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value)
        || JSON.stringify(value).length > 60000) throw new Error('Calendar settings are too large or invalid.');
    function check(item, depth = 0) {
      if (depth > 12) throw new Error('Calendar settings are too deeply nested.');
      if (typeof item === 'string' && item.length <= 8192 || typeof item === 'boolean'
          || item === null || typeof item === 'number' && Number.isFinite(item)) return;
      if (Array.isArray(item) && item.length <= 100) { item.forEach(entry => check(entry, depth + 1)); return; }
      if (item && typeof item === 'object' && !Array.isArray(item)) {
        for (const [key, entry] of Object.entries(item)) {
          if (!/^[a-zA-Z][a-zA-Z0-9_-]{0,79}$/.test(key)
              || ['constructor', 'prototype', '__proto__'].includes(key)) throw new Error('Invalid calendar option.');
          check(entry, depth + 1);
        }
        return;
      }
      throw new Error('Invalid calendar option value.');
    }
    check(value);
    const config = { ...defaults, ...JSON.parse(JSON.stringify(value)) };
    if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,99}$/.test(config.agentId)
        || !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,99}$/.test(config.googleAgentId)
        || typeof config.googleAccount !== 'string' || config.googleAccount.length > 254
        || !/^[A-Za-z0-9._+@-]*$/.test(config.googleAccount)
        || !Array.isArray(config.accountIds) || config.accountIds.length > 20
        || config.accountIds.some(id => typeof id !== 'string' || !/^[A-Za-z0-9._:-]{1,120}$/.test(id))
        || new Set(config.accountIds).size !== config.accountIds.length
        || !Array.isArray(config.sources) || (!config.sources.length && !config.accountIds.length) || config.sources.length > 2
        || new Set(config.sources).size !== config.sources.length
        || config.sources.some(source => !['outlook', 'google'].includes(source))
        || !['list', 'column', 'grid', 'month'].includes(config.view)
        || !Array.isArray(config.entities) || config.entities.length > 20
        || config.entities.some(entry => {
          const id = typeof entry === 'string' ? entry : entry?.entity;
          return typeof id !== 'string' || !/^calendar\.frost_[a-f0-9]{24}$/.test(id);
        })) throw new Error('Choose a valid agent, layout and calendars.');
    for (const block of [config, config.list, config.column, config.time_grid, config.month]) {
      if (!block || typeof block !== 'object' || Array.isArray(block)) throw new Error('Layout overrides must be objects.');
      if (block.days_to_show !== undefined && (!Number.isInteger(block.days_to_show)
          || block.days_to_show < 1 || block.days_to_show > 62)
          || block.weeks !== undefined && (!Number.isInteger(block.weeks) || block.weeks < 1 || block.weeks > 8)) {
        throw new Error('Use 1–62 days or 1–8 weeks.');
      }
      if (!['monday', 'sunday', 'system'].includes(config.first_day_of_week)
          || ![null, 'iso', 'simple'].includes(config.show_week_numbers ?? null)) throw new Error('Invalid week settings.');
      for (const block of [config, config.time_grid]) {
        for (const key of ['start_time', 'end_time']) {
          const time = block[key];
          if (time !== undefined && (typeof time !== 'string'
              || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time) && !(key === 'end_time' && time === '24:00'))) {
            throw new Error('Use HH:mm for grid times.');
          }
        }
      }
      for (const key of ['weather', 'weather_entity', 'tap_action', 'hold_action', 'day_tap_action',
        'event_tap_action', 'event_hold_action', 'open_links', 'allow_event_edit', 'allow_event_delete']) {
        if (Object.hasOwn(value, key)) throw new Error('Weather, Home Assistant actions and direct edits are not available. Use the assistant for changes.');
      }
    }
    if (!Number.isFinite(config.refresh_interval) || config.refresh_interval < 1 || config.refresh_interval > 1440) {
      throw new Error('Refresh must be between 1 and 1440 minutes.');
    }
    return config;
  }
  const api = { calendarDefaults: defaults, validateCalendarConfig };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.FrostCalendarConfig = api;
})(typeof window === 'object' ? window : globalThis);
