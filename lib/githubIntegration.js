'use strict';

const { applyForgeSettings } = require('./forgeSettings');
const { createHash } = require('node:crypto');

const GITHUB_INTEGRATION_FIELDS = ['forgeRepositories', 'forgeDefaultRepository', 'forgeIssueLabel', 'githubExcludedRepositories'];
const GITHUB_WIDGET_FIELDS = ['githubRepository', 'githubRepositoryExplicit',
  'githubToken', 'githubTokenEncrypted', 'githubTokenDisabled'];

function invalid(message, status = 400) {
  return Object.assign(new Error(message), { code: 'GITHUB_SETTINGS_INVALID', status });
}

function githubConfiguration(settings, env = process.env) {
  const widgets = settings.frostWidgets || {};
  return {
    repositories: settings.integrations?.forgeRepositories || [],
    defaultRepository: settings.integrations?.forgeDefaultRepository || '',
    excludedRepositories: settings.integrations?.githubExcludedRepositories || [],
    widgetRepository: String(widgets.githubRepositoryExplicit === true
      ? widgets.githubRepository || ''
      : widgets.githubRepository || env.GITHUB_WIDGET_REPOSITORY || '').trim(),
  };
}

function githubChange(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)
      || Object.keys(body).some(key => !['revision', 'token', 'source', 'clear',
        'repositories', 'defaultRepository', 'widgetRepository', 'excludedRepositories'].includes(key))
      || typeof body.revision !== 'string'
      || (Object.hasOwn(body, 'token') && typeof body.token !== 'string')
      || (Object.hasOwn(body, 'source') && typeof body.source !== 'string')
      || (Object.hasOwn(body, 'clear') && typeof body.clear !== 'boolean')) {
    throw invalid('Invalid GitHub settings.');
  }
  const token = body.token?.trim() || '';
  const masked = token && /^\u2022{4,}$/.test(token);
  if (token && !masked && !/^[A-Za-z0-9_-]{1,500}$/.test(token)) {
    throw invalid('Enter a valid GitHub personal access token.');
  }
  const source = body.source || '';
  if ([Boolean(token && !masked), Boolean(source), body.clear === true].filter(Boolean).length > 1) {
    throw invalid('Choose one credential action: replace, reuse or remove.');
  }
  return { ...body, token: masked ? '' : token, source };
}

function applyGithubConfiguration(settings, body) {
  const updated = { ...settings, integrations: { ...settings.integrations },
    frostWidgets: { ...settings.frostWidgets } };
  const forge = {};
  if (Object.hasOwn(body, 'excludedRepositories')) {
    if (!Array.isArray(body.excludedRepositories) || body.excludedRepositories.length > 10000
        || body.excludedRepositories.some(name => typeof name !== 'string'
          || !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(name)
          || name.split('/').some(part => part === '.' || part === '..'))) {
      throw invalid('Use owner/repo entries for repository exclusions.');
    }
    updated.integrations.githubExcludedRepositories = [...new Set(body.excludedRepositories.map(name => name.toLowerCase()))];
  }
  if (Object.hasOwn(body, 'repositories')) forge.forgeRepositories = body.repositories;
  if (Object.hasOwn(body, 'defaultRepository')) {
    if (typeof body.defaultRepository !== 'string') throw invalid('Choose a default repository.');
    forge.forgeDefaultRepository = body.defaultRepository;
  } else if (Object.hasOwn(body, 'repositories')) {
    forge.forgeDefaultRepository = settings.integrations?.forgeDefaultRepository || '';
  }
  try { updated.integrations = applyForgeSettings(updated.integrations, forge); }
  catch { throw invalid('Use up to 25 unique Private or Work owner/repo entries; choose a default from that scope.'); }
  if (Object.hasOwn(body, 'widgetRepository')) {
    if (typeof body.widgetRepository !== 'string') throw invalid('Use owner/repo for the widget repository.');
    const repository = body.widgetRepository.trim();
    if (repository && (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repository)
        || repository.split('/').some(part => part === '.' || part === '..'))) {
      throw invalid('Use owner/repo for the widget repository.');
    }
    updated.frostWidgets.githubRepository = repository;
    updated.frostWidgets.githubRepositoryExplicit = true;
  }
  return updated;
}

function preserveGithubConfiguration(incoming, current) {
  for (const [section, fields] of [
    ['integrations', GITHUB_INTEGRATION_FIELDS], ['frostWidgets', GITHUB_WIDGET_FIELDS],
  ]) {
    incoming[section] ||= {};
    for (const key of fields) {
      if (Object.hasOwn(current[section] || {}, key)) incoming[section][key] = current[section][key];
      else if (section === 'frostWidgets' && key !== 'githubRepository') delete incoming[section][key];
    }
  }
}

async function testGithubAccess({ token, configuration, fetchImpl = fetch }) {
  if (!token) return { state: 'failed', label: 'No usable token', detail: 'Save or reuse a credential first.' };
  try { applyGithubConfiguration({}, configuration); }
  catch { return { state: 'failed', label: 'Invalid scope', detail: 'Correct and save repository settings before testing.' }; }
  const repositories = [...new Set([...configuration.repositories.map(entry => entry.repository),
    configuration.widgetRepository].filter(Boolean))];
  const deadline = AbortSignal.timeout(10000);
  try {
    for (const path of ['/user', ...repositories.map(repository => `/repos/${repository}`)]) {
      const response = await fetchImpl(`https://api.github.com${path}`, {
        headers: { Accept: 'application/vnd.github+json', Authorization: `Bearer ${token}`,
          'X-GitHub-Api-Version': '2022-11-28' },
        redirect: 'error', signal: AbortSignal.any([deadline, AbortSignal.timeout(5000)]),
      });
      if (!response.ok) {
        const status = response.status;
        if (status === 429 || status === 403 && response.headers?.get('x-ratelimit-remaining') === '0') {
          return { state: 'failed', label: 'Rate limited', detail: 'GitHub rate limit reached. Wait before testing again.' };
        }
        if (status === 401) return { state: 'failed', label: 'Authentication failed',
          detail: 'Check the token and its expiry, then replace it if needed.' };
        if (status === 404) return { state: 'failed', label: 'Repository unavailable',
          detail: 'A repository is missing or not visible to this token. Check its name and token access.' };
        if (status >= 500 && status <= 599) return { state: 'failed', label: 'GitHub unavailable',
          detail: 'GitHub reported a service failure. Test again later.' };
        return { state: 'failed', label: 'Request denied',
          detail: 'GitHub refused the request. Check token permissions, organization approval and SSO.' };
      }
      const data = await response.json();
      if (path === '/user' ? !Number.isSafeInteger(data?.id) || typeof data?.login !== 'string'
        : data?.full_name?.toLowerCase() !== path.slice(7).toLowerCase()) {
        return { state: 'failed', label: 'Unconfirmed', detail: 'GitHub returned an unexpected response.' };
      }
    }
    return { state: 'unverified', label: repositories.length ? 'Repository visibility confirmed' : 'Identity confirmed',
      detail: `${repositories.length} repositories checked. Board, Contents, Issues, Pull requests, Actions, write permissions and Copilot assignment remain unverified. No writes performed.` };
  } catch {
    return { state: 'failed', label: 'Check unavailable', detail: 'GitHub could not be reached or its response could not be verified.' };
  }
}

async function discoverGithubRepositories({ token, fetchImpl = fetch, signal } = {}) {
  if (!token) throw invalid('GitHub credential unavailable. Select a credential in GitHub settings.', 503);
  const deadline = AbortSignal.timeout(20000);
  const repositories = new Map();
  for (let page = 1; page <= 100; page += 1) {
    let response, data;
    try {
      response = await fetchImpl(`https://api.github.com/user/repos?affiliation=owner&sort=full_name&direction=asc&per_page=100&page=${page}`, {
        headers: { Accept: 'application/vnd.github+json', Authorization: `Bearer ${token}`,
          'X-GitHub-Api-Version': '2022-11-28' }, redirect: 'error',
        signal: AbortSignal.any([deadline, AbortSignal.timeout(5000), ...(signal ? [signal] : [])]),
      });
      if (!response.ok) throw invalid(`GitHub repository discovery failed (HTTP ${Number.isInteger(response.status) ? response.status : 'unknown'}). Check token access and retry.`, 503);
      data = await response.json();
    } catch (error) {
      if (error?.code === 'GITHUB_SETTINGS_INVALID') throw error;
      throw invalid('GitHub repository discovery unavailable or timed out. Retry refresh; saved settings are unchanged.', 503);
    }
    if (!Array.isArray(data) || data.length > 100 || data.some(entry => typeof entry?.full_name !== 'string'
        || !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(entry.full_name)
        || entry.full_name.split('/').some(part => part === '.' || part === '..'))) {
      throw invalid('GitHub repository discovery returned invalid data. Retry refresh.', 503);
    }
    for (const entry of data) {
      const key = entry.full_name.toLowerCase();
      if (repositories.has(key)) throw invalid('GitHub repository pagination changed. Retry refresh.', 503);
      repositories.set(key, { repository: entry.full_name, domain: 'Private' });
    }
    if (data.length < 100) return [...repositories.values()];
  }
  throw invalid('GitHub repository discovery exceeded its page limit. No complete list is available.', 503);
}

function createGithubRepositoryDiscovery({ fetchImpl, now = Date.now } = {}) {
  let current = null;
  return async ({ token, revision = '', refresh = false } = {}) => {
    if (!token) {
      current = null;
      return discoverGithubRepositories({ token, fetchImpl });
    }
    const key = createHash('sha256').update(JSON.stringify([token, revision])).digest('hex');
    if (current?.key === key && (current.promise || !refresh && current.expiresAt > now())) {
      return structuredClone(current.promise ? await current.promise : current.value);
    }
    const entry = { key };
    current = entry;
    entry.promise = discoverGithubRepositories({ token, fetchImpl }).then(value => {
      if (current === entry) {
        entry.value = value;
        entry.expiresAt = now() + 30000;
        entry.promise = null;
      }
      return value;
    }, error => {
      if (current === entry) current = null;
      throw error;
    });
    return structuredClone(await entry.promise);
  };
}

const cachedGithubRepositories = createGithubRepositoryDiscovery();

function visibleGithubRepositories(approved, discovered, excluded = []) {
  const hidden = new Set(excluded.map(name => name.toLowerCase()));
  const entries = new Map();
  for (const entry of [...discovered, ...approved]) {
    if (!hidden.has(entry.repository.toLowerCase())) entries.set(entry.repository.toLowerCase(), entry);
  }
  return [...entries.values()];
}

module.exports = { githubConfiguration, githubChange, applyGithubConfiguration, discoverGithubRepositories, visibleGithubRepositories,
  cachedGithubRepositories, createGithubRepositoryDiscovery, preserveGithubConfiguration, testGithubAccess };
