'use strict';

const ENTITY = /^[a-z_][a-z0-9_]*\.[a-z0-9_]+$/;
const SUMMARY_KEYS = ['temperatureEntity', 'shoppingListEntity', 'trashTodayEntity', 'trashTomorrowEntity', 'securityEntity',
  'energyEntity', 'downloadsEntity', 'infrastructureUptimeEntity'];

function validateHomeAssistantWidgetConfig(value = {}) {
  if (!value || typeof value !== 'object' || Array.isArray(value)
      || Object.keys(value).some(key => !['badges', 'infrastructureQuery', 'physicalLightGroups', ...SUMMARY_KEYS].includes(key))) {
    throw new Error('Home Assistant mapping contains an unsupported field');
  }
  const out = { badges: [] };
  if (value.infrastructureQuery !== undefined) {
    if (typeof value.infrastructureQuery !== 'string' || value.infrastructureQuery.length > 200
        || /[\u0000-\u001f]/.test(value.infrastructureQuery)) throw new Error('Invalid Home Assistant infrastructureQuery');
    out.infrastructureQuery = value.infrastructureQuery.trim();
  }
  for (const key of SUMMARY_KEYS) {
    const entity = value[key] ?? '';
    if (typeof entity !== 'string' || entity.length > 255 || entity && !ENTITY.test(entity)) throw new Error(`Invalid Home Assistant ${key}`);
    out[key] = entity;
  }
  if (value.badges !== undefined && (!Array.isArray(value.badges) || value.badges.length > 30)) {
    throw new Error('Home Assistant badges must be a list of at most 30 entries');
  }
  const entities = new Set();
  for (const spec of value.badges || []) {
    if (!spec || typeof spec !== 'object' || typeof spec.entity !== 'string'
        || spec.entity.length > 255 || !ENTITY.test(spec.entity) || entities.has(spec.entity)
        || Object.keys(spec).some(key => ![
          'entity', 'name', 'icon', 'fallbackIcon', 'color', 'path', 'fields', 'is', 'not', 'conditionEntity',
          'hideName', 'units', 'alert',
        ].includes(key))) throw new Error('Home Assistant badges require unique entity IDs and supported presentation fields');
    entities.add(spec.entity);
    const badge = { entity: spec.entity };
    for (const key of ['name', 'icon', 'fallbackIcon', 'color', 'path', 'is', 'not', 'conditionEntity']) {
      if (spec[key] === undefined) continue;
      if (typeof spec[key] !== 'string' || spec[key].length > 200) throw new Error(`Invalid badge ${key}`);
      badge[key] = spec[key];
    }
    if (badge.path && !/^\/(?![/\\])[^\\\s\u0000-\u001f]*$/.test(badge.path)) throw new Error('Badge path must be site-relative');
    if (badge.conditionEntity && !ENTITY.test(badge.conditionEntity)) throw new Error('Invalid badge conditionEntity');
    for (const key of ['hideName', 'alert']) {
      if (spec[key] !== undefined) {
        if (typeof spec[key] !== 'boolean') throw new Error(`Invalid badge ${key}`);
        badge[key] = spec[key];
      }
    }
    if (spec.fields !== undefined) {
      if (!Array.isArray(spec.fields) || spec.fields.length > 5
          || spec.fields.some(field => !['state', 'temperature', 'last_changed', 'last_updated'].includes(field))) {
        throw new Error('Invalid badge fields');
      }
      badge.fields = [...spec.fields];
    }
    if (spec.units !== undefined) {
      if (!Array.isArray(spec.units) || !spec.units.length || spec.units.length > 20
          || spec.units.some(unit => typeof unit !== 'string' || unit.length > 20)) throw new Error('Invalid badge units');
      badge.units = [...spec.units];
    }
    out.badges.push(badge);
  }
  if (value.physicalLightGroups !== undefined) {
    if (!Array.isArray(value.physicalLightGroups) || value.physicalLightGroups.length > 10) {
      throw new Error('Home Assistant physicalLightGroups must contain at most 10 groups');
    }
    const groupedEntities = new Set();
    out.physicalLightGroups = value.physicalLightGroups.map(group => {
      if (!Array.isArray(group) || group.length < 2 || group.length > 30) {
        throw new Error('Home Assistant physical light groups require 2 to 30 entities');
      }
      const members = new Set();
      for (const entity of group) {
        if (typeof entity !== 'string' || !entity.startsWith('light.') || !ENTITY.test(entity)
            || !entities.has(entity) || members.has(entity) || groupedEntities.has(entity)) {
          throw new Error('Home Assistant physical light groups require unique mapped light entities');
        }
        members.add(entity);
        groupedEntities.add(entity);
      }
      return [...group];
    });
  }
  return out;
}

function configuredEntityIds(config) {
  return [...new Set(config.badges.flatMap(spec => [spec.entity, spec.conditionEntity])
    .concat((config.physicalLightGroups || []).flat(), SUMMARY_KEYS.map(key => config[key])).filter(Boolean))];
}

module.exports = { validateHomeAssistantWidgetConfig, configuredEntityIds };
