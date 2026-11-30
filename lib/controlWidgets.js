'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const models = require('./controlWidgetModels');

function createControlWidgets({ dataDir, settings, actions, home, readVehicle, callNative, onError,
  homeAutomationEnabled = () => true, now = Date.now }) {
  const cache = new Map(), pending = new Map();
  const config = () => models.controlWidgetSettings(settings().controlWidgets || {});
  async function cached(key, load, ttl = 45000) {
    const entry = cache.get(key);
    if (entry && entry.until > now()) return structuredClone(entry.value);
    if (!pending.has(key)) {
      const promise = load().then(value => {
        if (cache.size >= 100) cache.delete(cache.keys().next().value);
        cache.set(key, { value, until: Math.min(now() + ttl, value.expiresAt ? Date.parse(value.expiresAt) : Infinity) });
        return value;
      }).finally(() => pending.delete(key));
      pending.set(key, promise);
    }
    return structuredClone(await pending.get(key));
  }
  async function network() {
    return cached('network:' + config().staleSeconds, async () => {
      const receipts = await Promise.all(['health', 'devices', 'clients', 'networks'].map(async operation => ({
        operation, receipt: await callNative('tools.invoke', { name: 'unifi_network__read',
          args: { operation }, conversationReadOrigin: 'direct-operator' }),
      })));
      return models.networkSnapshot(receipts, now(), config().staleSeconds);
    });
  }
  async function vehicle() {
    const settings = config();
    return cached('vehicle:' + JSON.stringify(settings), async () => {
      const states = Object.keys(settings.vehicleMapping).length ? await readVehicle(settings.vehicleMapping) : new Map();
      return models.vehicleSnapshot(states, settings.vehicleMapping, now(), settings.staleSeconds);
    });
  }
  async function awareness(owner, refresh) {
    const includeHome = homeAutomationEnabled();
    const settingsFingerprint = crypto.createHash('sha256').update(JSON.stringify([config(), includeHome])).digest('hex');
    const hash = crypto.createHash('sha256').update(owner).digest('hex');
    const directory = path.join(dataDir, 'control-widget-awareness');
    const filename = path.join(directory, hash + '.json');
    const key = 'awareness:' + hash + ':' + settingsFingerprint;
    if (refresh) cache.delete(key);
    const value = await cached(key, async () => {
      if (!refresh) {
        try {
          const stat = await fs.stat(filename);
          if (stat.size > 256000) throw new Error('Awareness cache exceeds size limit');
          const persisted = JSON.parse(await fs.readFile(filename, 'utf8'));
          if (persisted.settingsFingerprint !== settingsFingerprint) throw new Error('Awareness source configuration changed');
          const stored = models.validateAwareness(persisted.awareness);
          if (Date.parse(stored.expiresAt) > now()) return stored;
        } catch (error) {
          if (error.code !== 'ENOENT') onError({ widget: 'frost-awareness', reason: 'Stored evidence could not be read' });
        }
      }
      const observations = [];
      async function collect(domain, load) {
        try { observations.push(...await load()); }
        catch { onError({ widget: 'frost-awareness', reason: domain + ' source unavailable' }); }
      }
      await Promise.all([
        collect('home', async () => {
          if (!includeHome) return [];
          const source = await home();
          const observations = source.alertSignals.filter(item => item.state !== null).map(item => ({
            id: 'home:' + item.id, domain: 'home', text: item.label + ': ' + (item.state === 'on' ? 'active configured alert.' : 'configured alert inactive.'),
            severity: item.state === 'on' ? 'attention' : 'normal', observedAt: item.checkedAt,
            source: 'Configured Home Assistant alert state', type: 'fact',
          }));
          if (source.security && source.securityObservedAt) observations.push({
            id: 'home:security', domain: 'security', text: 'Configured home security state: ' + source.security + '.',
            severity: source.security === 'triggered' ? 'critical' : source.security === 'pending' ? 'attention' : 'normal',
            observedAt: source.securityObservedAt, source: 'Configured Home Assistant security entity', type: 'fact',
          });
          for (const reading of source.measurements || []) if (reading.id === 'configured-energy') observations.push({
            id: 'home:energy', domain: 'energy', text: `Configured home energy reading: ${reading.value} ${reading.unit}.`,
            observedAt: reading.source_updated_at, source: 'Configured Home Assistant energy entity', type: 'fact',
          });
          return observations;
        }),
        collect('vehicle', async () => {
          if (!includeHome) return [];
          const source = await vehicle();
          if (!source.lastUpdated) return [];
          return [{ id: 'vehicle:charge', domain: 'vehicle', observedAt: source.lastUpdated,
            text: source.batterySoc === null ? 'Vehicle battery reading is unavailable.'
              : `Last confirmed vehicle battery: ${source.batterySoc}%.` + (source.charging === true ? ' Charging was active.' : ''),
            source: 'Mapped Home Assistant vehicle states', type: 'fact' }];
        }),
        collect('infrastructure', async () => {
          const source = await network();
          if (!source.freshness.observedAt || source.wan.state === 'unknown') return [];
          return [{ id: 'network:wan', domain: 'infrastructure', observedAt: source.freshness.observedAt,
            text: 'Network controller reported WAN status: ' + source.wan.state + '.',
            severity: source.wan.state === 'error' ? 'attention' : 'normal', source: 'Native UniFi health receipt', type: 'fact' }];
        }),
      ]);
      if (homeAutomationEnabled() !== includeHome) throw new Error('Home Automation availability changed; refresh Awareness.');
      const value = models.validateAwareness(models.buildAwareness(observations, now(), config().staleSeconds));
      value.disabledDomains = includeHome ? [] : ['home', 'vehicle', 'security', 'energy'];
      await fs.mkdir(directory, { recursive: true, mode: 0o700 });
      const temporary = filename + '.' + crypto.randomUUID() + '.tmp';
      try {
        await fs.writeFile(temporary, JSON.stringify({ settingsFingerprint, awareness: value }), { mode: 0o600, flag: 'wx' });
        await fs.rename(temporary, filename);
      } catch (error) {
        await fs.rm(temporary, { force: true });
        throw error;
      }
      return value;
    }, 5000);
    if (homeAutomationEnabled() !== includeHome) throw new Error('Home Automation availability changed; refresh Awareness.');
    return value;
  }
  async function snapshot(id, owner, period, refresh) {
    const selected = config();
    if (id === 'network') return network();
    if (id === 'audi') return vehicle();
    if (id === 'frost-awareness') return awareness(owner, refresh);
    if (id === 'autonomous-actions') return {
      actions: models.meaningfulActions(await actions(owner), now()),
      checkedAt: new Date(now()).toISOString(),
      coverage: 'Only stored, explicitly autonomous, evidence-backed action receipts. Operator requests and low-level monitoring are excluded; absent receipts do not prove no activity.',
    };
    if (id === 'ai-cost-usage') {
      const window = models.periodWindow(period || selected.period, now());
      return cached('usage:' + (period || selected.period) + ':' + window.start + ':' + window.end.slice(0, 10) + ':' + JSON.stringify(selected), async () => models.nativeUsage(
        await callNative('sessions.usage', { startDate: window.start.slice(0, 10), endDate: window.end.slice(0, 10),
          agentScope: 'all', limit: 1000, includeContextWeight: false }), period || selected.period, selected, now()));
    }
    throw new Error('Unknown control widget');
  }
  return { snapshot, config };
}

function createControlWidgetRouter({ widgets, enabled, onError }) {
  const router = require('express').Router();
  router.get('/:id', async (req, res) => {
    res.set({ 'Cache-Control': 'no-store, private', Vary: 'Cookie' });
    const id = req.params.id;
    if (!models.IDS.includes(id)) return res.status(404).json({ error: 'Unknown control widget' });
    if (!enabled().includes(id)) return res.status(403).json({ error: 'This widget is disabled by the administrator' });
    if (req.query.period && !['today', 'week', 'month'].includes(req.query.period)) return res.status(400).json({ error: 'Invalid period' });
    try {
      const data = await widgets.snapshot(id, req.session.username, req.query.period, false);
      res.json({ id, data, settings: widgets.config() });
    } catch {
      onError({ widget: id, reason: 'Read or evidence validation failed' });
      res.status(503).json({ error: 'Verified data unavailable. Check integration configuration and native read authority, then refresh.' });
    }
  });
  router.post('/frost-awareness/refresh', async (req, res) => {
    res.set({ 'Cache-Control': 'no-store, private', Vary: 'Cookie' });
    if (!enabled().includes('frost-awareness')) return res.status(403).json({ error: 'Awareness is disabled' });
    try {
      res.json({ id: 'frost-awareness', data: await widgets.snapshot('frost-awareness', req.session.username, null, true), settings: widgets.config() });
    } catch {
      onError({ widget: 'frost-awareness', reason: 'Awareness refresh or persistence failed' });
      res.status(503).json({ error: 'Awareness could not be regenerated and saved. Refresh was not confirmed.' });
    }
  });
  return router;
}

module.exports = { createControlWidgets, createControlWidgetRouter };
