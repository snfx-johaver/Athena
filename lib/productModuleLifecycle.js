'use strict';

const { DEFINITIONS, normalizeSelection, migrateSelection } = require('./productModules');

function createProductModuleLifecycle({ repository, hooks = {}, readiness = async () => ({ status: 'unverified' }), provision }) {
  let selection = null;
  let pending = Promise.resolve();
  const failures = new Map();
  const reconciliationFailures = new Set();
  const reconciliations = new Map();

  function get(id) {
    if (!DEFINITIONS.some(definition => definition.id === id)) throw new TypeError(`Unknown product module: ${id}`);
    return selection ? { ...selection.modules[id] } : { installed: false, enabled: false };
  }
  const isInstalled = id => get(id).installed;
  const isEnabled = id => get(id).enabled && !failures.has(id);

  async function initialize(evidence) {
    const stored = await repository.setIfAbsent('modules', 'selection', migrateSelection(evidence));
    selection = normalizeSelection(stored);
    if (!Object.hasOwn(stored.modules, 'home-automation') || !Object.hasOwn(stored.modules, 'communication')) {
      if (!Object.hasOwn(stored.modules, 'communication')) {
        selection.modules.communication = migrateSelection(evidence).modules.communication;
      }
      selection = normalizeSelection(await repository.set('modules', 'selection', selection));
    }
    return snapshot();
  }

  function snapshot() {
    if (!selection) throw new Error('Product modules have not been initialized');
    return normalizeSelection(selection);
  }

  async function list() {
    return Promise.all(DEFINITIONS.map(async definition => {
      const state = get(definition.id);
      const health = failures.has(definition.id)
        ? { status: 'degraded', error: failures.get(definition.id) }
        : state.installed ? await readiness(definition.id) : { status: 'available' };
      return { ...definition, ...state, state: !state.installed ? 'available' : state.enabled ? 'enabled' : 'disabled', health };
    }));
  }

  async function startEnabled() {
    const errors = [];
    for (const { id } of DEFINITIONS) {
      if (!isInstalled(id)) continue;
      try {
        if (hooks[id]?.install) await hooks[id].install();
        failures.delete(id);
        reconciliationFailures.delete(id);
        if (get(id).enabled && hooks[id]?.start) await hooks[id].start({ startup: true });
      }
      catch (error) {
        await failActivation(id, error, undefined, { persistDisabled: false });
        errors.push(`${id}: ${failures.get(id)}`);
      }
    }
    if (errors.length) throw new Error(errors.join('; '));
  }

  async function failActivation(id, error, actor, { persistDisabled = true } = {}) {
    reconciliationFailures.delete(id);
    failures.set(id, error.message);
    // Startup health cannot revoke the operator's saved selection.
    if (persistDisabled) {
      const updated = snapshot();
      updated.modules[id].enabled = false;
      try { selection = normalizeSelection(await repository.set('modules', 'selection', updated, actor)); }
      catch (persistError) { failures.set(id, `${failures.get(id)}; disabling persistence failed: ${persistError.message}`); }
    }
    try { if (hooks[id]?.stop) await hooks[id].stop(); }
    catch (stopError) { failures.set(id, `${failures.get(id)}; cleanup failed: ${stopError.message}`); }
    error.message = failures.get(id);
  }

  function transition(id, action, actor) {
    const operation = pending.then(async () => {
      const previous = get(id);
      if (!['install', 'enable', 'disable', 'uninstall'].includes(action)) throw new TypeError('Unsupported module action');
      if (action === 'enable' && !previous.installed) throw new TypeError('Install the module before enabling it');
      const next = action === 'install' ? (previous.installed ? previous : { installed: true, enabled: false })
        : action === 'enable' ? { installed: true, enabled: true }
          : action === 'disable' ? { ...previous, enabled: false } : { installed: false, enabled: false };
      if (previous.installed === next.installed && previous.enabled === next.enabled && !failures.has(id)) return get(id);
      if (provision && ['install', 'enable'].includes(action)) await provision(id, action);
      if (next.installed && ['install', 'enable'].includes(action) && hooks[id]?.install) await hooks[id].install();
      // Withdraw admission before stopping work. A failed stop remains visibly
      // disabled/degraded rather than admitting more work or claiming success.
      const interim = { ...next, enabled: false };
      const updated = snapshot();
      updated.modules[id] = interim;
      try {
        if (hooks[id]?.beforeTransition) await hooks[id].beforeTransition(action, next);
        selection = normalizeSelection(await repository.set('modules', 'selection', updated, actor));
      } catch (error) {
        await failActivation(id, error, actor);
        throw error;
      }
      try {
        if ((previous.enabled || failures.has(id)) && hooks[id]?.stop) await hooks[id].stop();
        if (next.enabled) {
          updated.modules[id] = next;
          selection = normalizeSelection(await repository.set('modules', 'selection', updated, actor));
          failures.delete(id);
          reconciliationFailures.delete(id);
          if (hooks[id]?.start) await hooks[id].start();
        }
        if (provision && ['disable', 'uninstall'].includes(action)) await provision(id, action);
        failures.delete(id);
        reconciliationFailures.delete(id);
      } catch (error) {
        reconciliationFailures.delete(id);
        failures.set(id, error.message);
        if (next.enabled) await failActivation(id, error, actor);
        throw error;
      }
      return get(id);
    });
    pending = operation.catch(() => {});
    return operation;
  }

  function reconcile(id) {
    if (reconciliations.has(id)) return reconciliations.get(id);
    const operation = pending.then(async () => {
      if (!get(id).enabled || !hooks[id]?.reconcile) return get(id);
      if (failures.has(id) && !reconciliationFailures.has(id)) {
        throw new Error(`Retry the failed ${id} module transition before reconciling activity: ${failures.get(id)}`);
      }
      try {
        await hooks[id].reconcile();
        failures.delete(id);
        reconciliationFailures.delete(id);
      } catch (error) {
        reconciliationFailures.add(id);
        failures.set(id, error.message);
        throw error;
      }
      return get(id);
    });
    reconciliations.set(id, operation);
    operation.then(() => reconciliations.delete(id), () => reconciliations.delete(id));
    pending = operation.catch(() => {});
    return operation;
  }

  function guard(id, { installedOnly = false } = {}) {
    return (req, res, next) => {
      if (installedOnly ? isInstalled(id) : isEnabled(id)) return next();
      const installed = isInstalled(id);
      return res.status(installed ? 409 : 404).json({
        error: installed ? `${id} is disabled` : `${id} is not installed`,
        code: installed ? 'MODULE_DISABLED' : 'MODULE_NOT_INSTALLED', module: id,
      });
    };
  }

  function templateEnabled(template) {
    const owner = DEFINITIONS.find(definition => definition.siteTemplates.includes(template));
    return !owner || isEnabled(owner.id);
  }
  function widgetEnabled(id) {
    const owner = widgetModule(id);
    return !owner || isEnabled(owner);
  }
  function widgetInstalled(id) {
    const owner = widgetModule(id);
    return !owner || isInstalled(owner);
  }
  const widgetModule = id => DEFINITIONS.find(definition => definition.widgets.includes(id))?.id || null;
  function compositionError(next, current = {}) {
    const owner = section => DEFINITIONS.find(definition => definition.siteTemplates.includes(section.template)
      || definition.siteTemplates.includes(section.id));
    for (const section of next.sections || []) {
      const module = owner(section);
      if (!module || isInstalled(module.id)) continue;
      const retained = (current.sections || []).some(previous => previous.id === section.id && owner(previous)?.id === module.id);
      if (!retained) return `Install ${module.name} in Admin Modules before adding its Site Editor composition`;
    }
    return null;
  }

  return { initialize, get, isInstalled, isEnabled, snapshot, list, transition, reconcile, startEnabled, guard, templateEnabled, widgetEnabled, widgetInstalled, widgetModule, compositionError };
}

module.exports = { createProductModuleLifecycle };
