'use strict';

function forgeTokenChange(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)
      || Object.keys(body).some(key => !['token', 'clear'].includes(key))
      || (Object.hasOwn(body, 'clear') && typeof body.clear !== 'boolean')
      || (Object.hasOwn(body, 'token') && typeof body.token !== 'string')) {
    throw Object.assign(new Error('Invalid Forge token settings.'), { code: 'FORGE_INVALID_TOKEN' });
  }
  if (body.clear === true) return '';
  const token = body.token?.trim() || '';
  if (!token || token === '••••') return null;
  if (!/^[A-Za-z0-9_-]{1,500}$/.test(token)) {
    throw Object.assign(new Error('Enter a valid GitHub token.'), { code: 'FORGE_INVALID_TOKEN' });
  }
  return token;
}

function normalizeForgeRepositories(value) {
  if (!Array.isArray(value) || value.length > 25) {
    throw Object.assign(new Error('Add up to 25 scoped repositories.'), { code: 'FORGE_INVALID_REPOSITORIES' });
  }
  const seen = new Set();
  return value.map(item => {
    if (!item || typeof item !== 'object' || Array.isArray(item)
        || typeof item.repository !== 'string'
        || !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(item.repository)
        || item.repository.split('/').some(part => part === '.' || part === '..')
        || !['Private', 'Work'].includes(item.domain)
        || Object.keys(item).some(key => !['repository', 'domain'].includes(key))
        || seen.has(item.repository.toLowerCase())) {
      throw Object.assign(new Error('Use unique owner/repo entries with a Private or Work badge.'), {
        code: 'FORGE_INVALID_REPOSITORIES',
      });
    }
    seen.add(item.repository.toLowerCase());
    return { repository: item.repository, domain: item.domain };
  });
}

function migrateForgeSettings(settings) {
  if (!settings || typeof settings !== 'object' || Array.isArray(settings)) {
    throw new Error('Forge settings require a settings object');
  }
  if (!settings.integrations) settings.integrations = {};
  const integrations = settings.integrations;
  if (typeof integrations !== 'object' || Array.isArray(integrations)) {
    throw new Error('Forge settings require an integrations object');
  }
  const removed = [];
  let changed = false;
  if (!Object.hasOwn(integrations, 'forgeQuickTimeoutMinutes')) {
    integrations.forgeQuickTimeoutMinutes = 10;
    changed = true;
  }
  if (!Object.hasOwn(integrations, 'forgeRepositories')) {
    integrations.forgeRepositories = [];
    changed = true;
  }
  if (!Object.hasOwn(integrations, 'forgeDefaultRepository')) {
    integrations.forgeDefaultRepository = '';
    changed = true;
  }
  if (!Object.hasOwn(integrations, 'forgeIssueLabel')) {
    integrations.forgeIssueLabel = 'forge';
    changed = true;
  }
  if (!Object.hasOwn(integrations, 'forgeQuickModel')) {
    integrations.forgeQuickModel = '';
    changed = true;
  }
  return { changed, removed };
}

function applyForgeSettings(current = {}, body = {}) {
  const updated = { ...current };
  if ('forgeRepositories' in body) updated.forgeRepositories = normalizeForgeRepositories(body.forgeRepositories);
  if ('forgeIssueLabel' in body) {
    const label = String(body.forgeIssueLabel || '').trim();
    if (!/^[A-Za-z0-9][A-Za-z0-9 _-]{0,49}$/.test(label)) {
      throw Object.assign(new Error('Use an issue label of 1 to 50 letters, numbers, spaces, _ or -.'), {
        code: 'FORGE_INVALID_LABEL',
      });
    }
    updated.forgeIssueLabel = label;
  }
  if ('forgeQuickModel' in body) {
    const model = String(body.forgeQuickModel || '').trim();
    if (model.length > 256 || /[\u0000-\u001f\u007f]/.test(model)) {
      throw Object.assign(new Error('Choose a valid Quick model.'), { code: 'FORGE_INVALID_MODEL' });
    }
    updated.forgeQuickModel = model;
  }
  if ('forgeDefaultRepository' in body) {
    const repository = String(body.forgeDefaultRepository || '').trim();
    const entries = normalizeForgeRepositories(updated.forgeRepositories || current.forgeRepositories || []);
    if (repository && !entries.some(entry => entry.repository === repository)) {
      throw Object.assign(new Error('Choose a default from the scoped repositories.'), {
        code: 'FORGE_INVALID_DEFAULT_REPOSITORY',
      });
    }
    updated.forgeDefaultRepository = repository;
  }
  return updated;
}

module.exports = { applyForgeSettings, forgeTokenChange, migrateForgeSettings, normalizeForgeRepositories };
