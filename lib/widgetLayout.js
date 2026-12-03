'use strict';

const crypto = require('crypto');
const express = require('express');
const { CATALOG } = require('./widgetCatalog');
const { validateCalendarConfig } = require('../public/js/frost/calendarConfig');
const { validateTodoConfig } = require('../public/js/frost/todoConfig');
const { validateContactsConfig } = require('../public/js/communication/contactsConfig');
const { KINDS: homeAutomationKinds, validatePresentation } = require('../public/js/frost/homeAutomationConfig');
const { normalizeConfig: normalizeDomainPresentation } = require('../public/js/frost/homeAutomationWidgets');
const widgetIds = new Set(CATALOG.map(item => item.id));
const legacyWidgetIds = Object.freeze({
  site: 'pulse',
  service: 'pulse',
  sonos: 'spotify',
  'agent-nexus-life': 'agent-nexus',
  'agent-sentinel-life': 'agent-sentinel',
  'agent-forge-life': 'agent-forge',
  'agent-keeper-life': 'agent-keeper',
});
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
function validFloatingWidget(value) {
  return record(value) && Object.keys(value).length === 4
    && ['x', 'y'].every(key => Number.isInteger(value[key]) && value[key] >= 0 && value[key] <= 100000)
    && Number.isInteger(value.width) && value.width >= 240 && value.width <= 1400
    && Number.isInteger(value.height) && value.height >= 120 && value.height <= 1200;
}

function widgetAccountScope(userId) {
  return crypto.createHash('sha256').update(JSON.stringify(['frost-widget-account-v1', userId])).digest('hex');
}

function microsoftWidgetOwner(payload) {
  if (typeof payload.sub !== 'string' || !payload.sub || typeof payload.iss !== 'string' || !payload.iss) {
    throw new Error('Microsoft identity is missing its stable subject');
  }
  return 'microsoft:' + crypto.createHash('sha256').update(JSON.stringify([payload.iss, payload.sub])).digest('hex');
}

function validateWidgetLayout(value) {
  if (!record(value) || !record(value.columns) || !record(value.widgets)
      || !['left', 'right'].every(side => Number.isInteger(value.columns[side])
        && value.columns[side] >= 1 && value.columns[side] <= 6)) {
    throw new Error('Widget layout requires one to six columns on each side and a widgets object');
  }
  const columns = { left: value.columns.left, right: value.columns.right };
  const widgets = {};
  for (const [storedId, entry] of Object.entries(value.widgets)) {
    const id = legacyWidgetIds[storedId] || storedId;
    if (storedId !== id && Object.prototype.hasOwnProperty.call(value.widgets, id)) continue;
    if (!widgetIds.has(id) || !record(entry) || !['left', 'right'].includes(entry.rail)
        || !Number.isInteger(entry.order) || entry.order < 0 || entry.order > 1000
        || !Number.isInteger(entry.column) || entry.column < 0 || entry.column > 5
        || typeof entry.minimized !== 'boolean' || typeof entry.removed !== 'boolean'
        || entry.floating !== undefined && !validFloatingWidget(entry.floating)
        || (entry.span !== undefined && ![1, 2, 3, 4, 5, 6, 'full'].includes(entry.span))
        || (entry.height !== undefined && (!Number.isInteger(entry.height) || entry.height < 120 || entry.height > 1200))) {
      throw new Error('Invalid widget placement: ' + id);
    }
    if (Object.prototype.hasOwnProperty.call(widgets, id)) continue;
    widgets[id] = {
      rail: entry.rail, column: entry.column, order: entry.order,
      minimized: entry.minimized, removed: entry.removed,
      ...(entry.span === undefined ? {} : { span: entry.span }),
      ...(entry.height === undefined ? {} : { height: entry.height }),
      ...(entry.floating === undefined ? {} : { floating: { ...entry.floating } }),
      ...(id === 'calendar' && entry.calendar !== undefined ? { calendar: validateCalendarConfig(entry.calendar) } : {}),
      ...(id === 'microsoft-todo' && entry.todo !== undefined ? { todo: validateTodoConfig(entry.todo) } : {}),
      ...(homeAutomationKinds[id] && entry.homeAutomation !== undefined ? {
        homeAutomation: validatePresentation(['lights', 'energy', 'audi'].includes(id)
          ? normalizeDomainPresentation(homeAutomationKinds[id], entry.homeAutomation) : entry.homeAutomation),
      } : {}),
    };
  }
  const layout = { columns, widgets };
  if (value.contacts !== undefined) layout.contacts = validateContactsConfig(value.contacts);
  if (value.savedLayouts !== undefined) {
    if (!Array.isArray(value.savedLayouts) || value.savedLayouts.length > 20) {
      throw new Error('Saved widget layouts must contain no more than 20 entries');
    }
    const ids = new Set();
    layout.savedLayouts = value.savedLayouts.map(saved => {
      if (!record(saved) || typeof saved.id !== 'string' || !/^saved-[a-f0-9-]{36}$/.test(saved.id)
          || ids.has(saved.id) || typeof saved.name !== 'string' || !saved.name.trim()
          || saved.name.length > 48 || typeof saved.subtitle !== 'string' || saved.subtitle.length > 120) {
        throw new Error('Invalid saved widget layout metadata');
      }
      ids.add(saved.id);
      const nested = validateWidgetLayout({ columns: saved.columns, widgets: saved.widgets });
      return { id: saved.id, name: saved.name.trim(), subtitle: saved.subtitle, ...nested };
    });
  }
  if (value.activeLayoutId !== undefined) {
    if (typeof value.activeLayoutId !== 'string'
        || !['custom', 'preset:balanced', 'preset:focus', 'preset:wide'].includes(value.activeLayoutId)
          && !layout.savedLayouts?.some(saved => saved.id === value.activeLayoutId)) {
      throw new Error('Invalid active widget layout');
    }
    layout.activeLayoutId = value.activeLayoutId;
  }
  return layout;
}

function createWidgetLayoutRepository(pool) {
  async function get(ownerId) {
    const { rows } = await pool.query(
      'SELECT revision, layout FROM frost_widget_layouts WHERE owner_id = $1', [ownerId],
    );
    return rows.length ? { revision: rows[0].revision, layout: validateWidgetLayout(rows[0].layout) }
      : { revision: 0, layout: null };
  }

  async function save(ownerId, revision, layout) {
    const value = JSON.stringify(validateWidgetLayout(layout));
    const result = revision === 0
      ? await pool.query(
        `INSERT INTO frost_widget_layouts (owner_id, revision, layout)
         VALUES ($1, 1, $2::jsonb) ON CONFLICT (owner_id) DO NOTHING RETURNING revision`,
        [ownerId, value],
      )
      : await pool.query(
        `UPDATE frost_widget_layouts SET layout = $2::jsonb, revision = revision + 1, updated_at = NOW()
         WHERE owner_id = $1 AND revision = $3 RETURNING revision`,
        [ownerId, value, revision],
      );
    return result.rows[0] || null;
  }
  return { get, save };
}

function createWidgetLayoutRouter({ pool, users }) {
  const router = express.Router();
  const repository = createWidgetLayoutRepository(pool);
  router.use(async (req, res, next) => {
    res.set('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    res.set('Vary', 'Cookie');
    try {
      if (!req.session.userId) {
        const username = String(req.session.username || '');
        const user = username && !username.includes('@') ? await users.getByUsername(username) : null;
        if (!user) return res.status(401).json({
          code: 'WIDGET_REAUTH_REQUIRED', error: 'Sign in again to save widget settings to your account.',
        });
        req.session.userId = `admin:${user.id}`;
        await new Promise((resolve, reject) => req.session.save(error => error ? reject(error) : resolve()));
      }
      next();
    } catch (error) {
      console.error('[Frost] Widget account lookup failed:', error.message);
      res.status(503).json({ error: 'Widget account settings are temporarily unavailable.' });
    }
  });
  router.get('/', async (req, res) => {
    try {
      res.json({ accountScope: widgetAccountScope(req.session.userId), ...await repository.get(req.session.userId) });
    } catch (error) {
      console.error('[Frost] Widget layout read failed:', error.message);
      res.status(503).json({ error: 'Widget settings could not be loaded.' });
    }
  });
  router.put('/', async (req, res) => {
    const body = req.body || {};
    if (body.expectedAccountScope !== widgetAccountScope(req.session.userId)) {
      return res.status(409).json({ code: 'WIDGET_ACCOUNT_CHANGED', error: 'The signed-in account changed. Reload its widget settings.' });
    }
    if (!Number.isInteger(body.revision) || body.revision < 0 || body.revision >= 2147483647) {
      return res.status(400).json({ error: 'Invalid widget layout revision' });
    }
    let layout;
    try {
      layout = validateWidgetLayout(body.layout);
    } catch (error) {
      return res.status(400).json({ error: error.message });
    }
    try {
      const saved = await repository.save(req.session.userId, body.revision, layout);
      if (!saved) {
        const current = await repository.get(req.session.userId);
        return res.status(409).json({
          code: 'WIDGET_LAYOUT_CONFLICT', revision: current.revision,
          error: 'Widget settings changed in another tab or device. Reload the saved layout before editing.',
        });
      }
      return res.json({ accountScope: widgetAccountScope(req.session.userId), revision: saved.revision });
    } catch (error) {
      console.error('[Frost] Widget layout write failed:', error.message);
      return res.status(503).json({ error: 'Widget settings were not confirmed saved. Your recovery copy is retained.' });
    }
  });
  return router;
}

module.exports = { createWidgetLayoutRepository, createWidgetLayoutRouter, microsoftWidgetOwner, validateWidgetLayout, widgetAccountScope };
