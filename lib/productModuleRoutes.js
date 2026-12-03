'use strict';

function routeRequirement(req) {
  const path = req.path;
  const read = ['GET', 'HEAD'].includes(req.method);
  if (/^\/api\/(?:admin\/home-automation|frost\/home-automation)(?:\/|$)/.test(path)) {
    return { id: 'home-automation' };
  }
  if (/^\/api\/frost\/(?:cameras|widgets\/home-assistant|widgets\/control\/audi)(?:\/|$)/.test(path)) {
    return { id: 'home-automation' };
  }
  if (/^\/api\/admin\/communication(?:\/|$)/.test(path)) return { id: 'communication', installedOnly: true };
  if (/^\/api\/communication(?:\/|$)/.test(path)
      || /^\/api\/frost\/(?:calendar|todo|calls|communication)(?:\/|$)/.test(path)) return { id: 'communication' };
  if (/^\/api\/admin\/frost\/todo(?:\/|$)/.test(path)) return { id: 'communication', installedOnly: true };
  if (/^\/(?:tubeqr|apps\/tubeqr)(?:\/|$)/.test(path)) return { id: 'tubeqr' };
  if (/^\/social(?:\/|$)/.test(path)) {
    const configuration = /^\/social\/(?:admin|accounts|api\/(?:accounts|status|insights\/settings|admin\/(?:settings|test-db|embeddings)))(?:\/|$)/.test(path);
    const history = read && /^\/social\/api\/(?:posts|calendar)(?:\/|$)/.test(path);
    const cancel = req.method === 'DELETE' && /^\/social\/api\/posts\/[^/]+$/.test(path);
    return { id: 'social', installedOnly: configuration || history || cancel };
  }
  // Model management and native inventory bindings are independently owned
  // Core capabilities, despite their historical architecture URL prefix.
  if (/^\/api\/architecture\/(?:topology|status)(?:\/|$)/.test(path)) return { id: 'architecture' };
  if (/^\/api\/admin\/architecture\/config(?:\/|$)/.test(path)) return { id: 'architecture', installedOnly: true };
  if (/^\/api\/(?:curator|kometa)(?:\/|$)/.test(path)) {
    const cancel = req.method === 'POST' && (
      /\/cancel$/.test(path)
      || /\/(?:review|batches\/action)$/.test(path) && ['cancel', 'decline'].includes(req.body?.action));
    const configuration = /^\/api\/kometa\/(?:config-summary|definitions\/editor)(?:\/|$)/.test(path);
    const retained = read && (/^\/api\/curator\/processing(?:\/|$)/.test(path)
      || /^\/api\/kometa\/(?:jobs|logs|definitions|config-summary|people|separators)(?:\/|$)/.test(path));
    const historyCleanup = req.method === 'POST' && path === '/api/curator/processing/history/action';
    const backupCleanup = req.method === 'POST' && path === '/api/curator/processing/backups';
    return { id: 'media', installedOnly: retained || cancel || configuration || historyCleanup || backupCleanup };
  }
  return null;
}

function createProductModuleAdmission(lifecycle, { reconcileEnabled, logError = console.error } = {}) {
  return (req, res, next) => {
    const requirement = routeRequirement(req);
    if (!requirement) return next();
    const admit = () => lifecycle.guard(requirement.id, requirement)(req, res, next);
    if (!reconcileEnabled || !lifecycle.get(requirement.id).enabled) return admit();
    return Promise.resolve().then(() => reconcileEnabled(req, requirement)).then(admit).catch(error => {
      logError(error, requirement.id);
      return res.status(503).json({ error: error.message, code: 'MODULE_LIFECYCLE_UNCONFIRMED', module: requirement.id });
    });
  };
}

module.exports = { routeRequirement, createProductModuleAdmission };
