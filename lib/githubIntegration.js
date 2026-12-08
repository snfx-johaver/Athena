'use strict';

const { applyForgeSettings } = require('./forgeSettings');

const GITHUB_INTEGRATION_FIELDS = ['forgeRepositories', 'forgeDefaultRepository', 'forgeIssueLabel'];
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
    widgetRepository: String(widgets.githubRepositoryExplicit === true
      ? widgets.githubRepository || ''
      : widgets.githubRepository || env.GITHUB_WIDGET_REPOSITORY || '').trim(),
  };
}

function githubChange(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)
      || Object.keys(body).some(key => !['revision', 'token', 'source', 'clear',
        'repositories', 'defaultRepository', 'widgetRepository'].includes(key))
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

module.exports = { githubConfiguration, githubChange, applyGithubConfiguration,
  preserveGithubConfiguration, testGithubAccess };
