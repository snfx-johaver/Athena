'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const express = require('express');
const profiles = require('../public/js/frost/wakeProfiles');
const { persistUpload, removePersistedUpload, safeDisplayName } = require('./instanceMedia');
const { readTriggerMode, resolveTriggerMode, readPreListenerSilenceMs } = require('./preListener');
const { MAX_WAKE_MODEL_BYTES } = require('./wakeModel');
const { readFollowUpSeconds, resolveFollowUpSeconds } = require('./voiceTuning');

class GithubBriefingError extends Error {}

function createWakeProfilesRouter({ repository, requireAuth, verifyCsrf, uploadsDir, uploadMountCheck,
  readGithubCredentials = () => ({}), readCommunicationBrief, saveConfiguration, fetchImpl = globalThis.fetch }) {
  const router = express.Router();
  let mutations = Promise.resolve();
  const githubCache = new Map();
  const privateHeaders = (_req, res, next) => {
    res.set('Cache-Control', 'no-store, private');
    res.set('Vary', 'Cookie');
    next();
  };
  router.use(requireAuth, privateHeaders);

  function failure(res, error) {
    const status = Number(error.status);
    if (![400, 404, 409, 413].includes(status)) console.error('[WAKE] Configuration operation failed:', error.message);
    res.status([400, 404, 409, 413, 503].includes(status) ? status : 500)
      .json({ error: status && status < 500 ? error.message : 'Wake configuration is unavailable; no success was recorded' });
  }
  function invalid(message, status = 400) {
    const error = new Error(message);
    error.status = status;
    throw error;
  }
  function mutate(handler) {
    return (req, res) => {
      const operation = mutations.then(() => handler(req, res));
      mutations = operation.then(() => undefined, () => undefined);
      operation.catch(error => failure(res, error));
    };
  }
  async function configuration() {
    const value = await repository.get('system', 'wakeProfiles');
    return profiles.normalize(value === null ? profiles.defaults() : value);
  }
  async function catalogue() {
    const models = await repository.get('system', 'wakeModels');
    if (models === null) return [];
    if (!Array.isArray(models) || models.length > 5 || models.some(model =>
      !model || !/^[a-f0-9-]{36}\.onnx$/.test(model.id)
      || model.url !== `/uploads/wake/${model.id}`)) throw new Error('Stored wake model catalogue is invalid');
    return models;
  }
  async function snapshot() {
    const [config, models, settings] = await Promise.all([configuration(), catalogue(), repository.get('system', 'settings')]);
    const model = config.modelId === 'builtin' ? null : models.find(item => item.id === config.modelId);
    if (config.modelId !== 'builtin' && !model) invalid('The selected custom wake model is missing', 503);
    return { config, models, model, triggerMode: resolveTriggerMode(settings?.integrations || {}),
      preListenerSilenceMs: settings?.integrations?.voicePreListenerSilenceMs || '',
      followUpEnabled: settings?.integrations?.voiceFollowUpEnabled !== false,
      followUpSeconds: resolveFollowUpSeconds(settings?.integrations || {}) };
  }

  function verifyModelFile(model) {
    try {
      const file = path.join(uploadsDir, 'wake', model.id);
      const stat = fs.statSync(file);
      if (!stat.isFile() || !Number.isSafeInteger(model.size) || model.size < 16
        || model.size > MAX_WAKE_MODEL_BYTES || stat.size !== model.size
        || crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex') !== model.sha256) {
        invalid('Stored wake model changed; upload and check it again before activation', 409);
      }
    } catch (error) {
      if (error.code === 'ENOENT') invalid('Stored wake model is missing; upload it again before activation', 409);
      throw error;
    }
  }

  router.get('/config', async (_req, res) => {
    try { res.json(await snapshot()); } catch (error) { failure(res, error); }
  });

  router.put('/admin/config', verifyCsrf, mutate(async (req, res) => {
    const config = profiles.normalize(req.body?.config);
    const mode = readTriggerMode(req.body?.triggerMode);
    const silence = readPreListenerSilenceMs(req.body?.preListenerSilenceMs);
    const followUp = readFollowUpSeconds(req.body?.followUpSeconds);
    const currentSettings = await repository.get('system', 'settings') || {};
    if (Object.hasOwn(req.body || {}, 'followUpEnabled')
      && typeof req.body.followUpEnabled !== 'boolean') {
      invalid('Follow-up listening must be on or off');
    }
    if (mode.state === 'invalid' || silence.state === 'invalid' || followUp.state === 'invalid') {
      invalid('Wake trigger or endpoint timing is invalid');
    }
    if (config.modelId !== 'builtin') {
      const model = (await catalogue()).find(item => item.id === config.modelId);
      if (!model) invalid('Upload and select a stored wake model first');
      verifyModelFile(model);
    }
    const triggerMode = mode.state === 'valid' ? mode.value : '';
    const preListenerSilenceMs = silence.state === 'valid' ? String(silence.value) : '';
    const followUpEnabled = Object.hasOwn(req.body || {}, 'followUpEnabled')
      ? req.body.followUpEnabled
      : currentSettings.integrations?.voiceFollowUpEnabled !== false;
    const followUpSeconds = followUp.state === 'valid'
      ? String(followUp.value)
      : followUp.state === 'absent'
        ? String(currentSettings.integrations?.voiceFollowUpSeconds || '')
        : '';
    if (saveConfiguration) {
      await saveConfiguration(config, {
        voiceTriggerMode: triggerMode,
        voicePreListenerSilenceMs: preListenerSilenceMs,
        voiceFollowUpEnabled: followUpEnabled,
        voiceFollowUpSeconds: followUpSeconds,
      }, req.session?.username);
    } else {
      const current = await repository.get('system', 'settings') || {};
      if (typeof repository.setMany !== 'function') throw new Error('Atomic wake settings persistence is required');
      await repository.setMany([
        { scope: 'system', key: 'settings', value: { ...current, integrations: { ...current.integrations,
          voiceTriggerMode: triggerMode,
          voicePreListenerSilenceMs: preListenerSilenceMs,
          voiceFollowUpEnabled: followUpEnabled,
          voiceFollowUpSeconds: followUpSeconds } } },
        { scope: 'system', key: 'wakeProfiles', value: config },
      ], req.session?.username);
    }
    const stored = await configuration();
    if (JSON.stringify(stored) !== JSON.stringify(config)) throw new Error('Wake settings readback did not match');
    const storedSettings = await repository.get('system', 'settings');
    if ((storedSettings?.integrations?.voiceTriggerMode || '') !== triggerMode
      || (storedSettings?.integrations?.voicePreListenerSilenceMs || '') !== preListenerSilenceMs
      || (storedSettings?.integrations?.voiceFollowUpEnabled !== false) !== followUpEnabled
      || (storedSettings?.integrations?.voiceFollowUpSeconds || '') !== followUpSeconds) {
      throw new Error('Wake trigger readback did not match');
    }
    res.json({ config: stored });
  }));

  router.post('/admin/models', verifyCsrf,
    express.raw({ type: 'application/octet-stream', limit: '16mb' }),
    mutate(async (req, res) => {
      const models = await catalogue();
      if (models.length >= 5) invalid('Remove an unused model before uploading another (maximum 5)');
      let filename;
      try { filename = decodeURIComponent(String(req.headers['x-upload-name'] || '')); }
      catch { invalid('Upload filename encoding is invalid'); }
      let stored, registered = false;
      try {
        stored = persistUpload({ uploadsDir, kind: 'wake', buffer: req.body, filename,
          mimeType: 'application/octet-stream', mountCheck: uploadMountCheck });
        const model = { id: stored.id, url: stored.url, title: safeDisplayName(filename, 'Custom wake model'),
          size: stored.size, sha256: crypto.createHash('sha256').update(req.body).digest('hex') };
        await repository.set('system', 'wakeModels', [...models, model], req.session?.username);
        registered = true;
        res.status(201).json({ model });
      } catch (error) {
        if (stored && !registered) {
          try { removePersistedUpload(stored.path, uploadsDir); } catch (cleanupError) {
            console.error('[WAKE] Could not remove unregistered model:', cleanupError.message);
          }
        }
        throw error;
      }
    }));

  router.delete('/admin/models/:id', verifyCsrf, mutate(async (req, res) => {
    const config = await configuration();
    if (config.modelId === req.params.id) invalid('Select and save another active model before removing this one', 409);
    const models = await catalogue(), model = models.find(item => item.id === req.params.id);
    if (!model) invalid('Wake model not found', 404);
    try { removePersistedUpload(path.join(uploadsDir, 'wake', model.id), uploadsDir); } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      console.warn('[WAKE] Removing catalogue entry for missing model:', model.id);
    }
    await repository.set('system', 'wakeModels', models.filter(item => item.id !== model.id), req.session?.username);
    res.json({ removed: model.id });
  }));

  async function githubSummary(config, { refresh = false } = {}) {
    const credentials = readGithubCredentials();
    const repositories = (config.repositories.length ? config.repositories : credentials.repository ? [credentials.repository] : [])
      .map(profiles.repositoryName);
    if (!repositories.length) throw new GithubBriefingError('Add a briefing repository or configure the connected repository in Admin Widgets.');
    const tokenId = crypto.createHash('sha256').update(credentials.token || '').digest('hex');
    const key = JSON.stringify([tokenId, repositories, config.hours]);
    const cached = githubCache.get(key);
    if (!refresh && cached && cached.expiresAt > Date.now()) return cached.promise;
    const signal = AbortSignal.timeout(3000);
    async function githubRequest(url, label, options = {}) {
      let response;
      try {
        response = await fetchImpl(url, {
          ...options,
          headers: { Accept: 'application/vnd.github+json',
            ...(options.body ? { 'Content-Type': 'application/json' } : {}),
            ...(credentials.token ? { Authorization: `Bearer ${credentials.token}` } : {}),
            'User-Agent': 'Athena-wake-briefing' },
          signal: options.signal || signal,
        });
      } catch {
        throw new GithubBriefingError(`Could not reach GitHub for ${label}. Check network access and try again.`);
      }
      if (!response.ok) {
        if (response.status === 401) throw new GithubBriefingError('The saved GitHub token is invalid or expired. Replace it in Admin Widgets.');
        if (response.status === 403 || response.status === 429) {
          throw new GithubBriefingError(`GitHub denied ${label} (HTTP ${response.status}). Check the token's repository access, read-only Issues permission, Pull requests permission and organization approval in Admin Widgets, or retry after the rate limit resets.`);
        }
        if (response.status === 404 || response.status === 422) {
          throw new GithubBriefingError(`GitHub cannot read ${label} (HTTP ${response.status}). Check the repository name. Private repositories need a token in Admin Widgets with access to every selected repository and read-only Issues permission.`);
        }
        throw new GithubBriefingError(`GitHub returned HTTP ${response.status} for ${label}. Try again later.`);
      }
      try { return await response.json(); } catch {
        throw new GithubBriefingError(`GitHub returned an unreadable response for ${label}. Try again.`);
      }
    }
    const load = async () => {
      // Search can omit inaccessible repositories when others are visible.
      const active = await Promise.all(repositories.map(async repository => {
        const data = await githubRequest(`https://api.github.com/repos/${repository}/issues?state=open&per_page=1`, repository);
        if (!Array.isArray(data)) {
          throw new GithubBriefingError(`GitHub did not verify issue access for ${repository}. Check its current name and access.`);
        }
        return data.length > 0;
      }));
      const activeRepositories = repositories.filter((_repository, index) => active[index]);
      if (!activeRepositories.length) {
        return { available: true, issueCount: 0, openPullRequests: 0, failingPullRequests: 0,
          reviewRequests: credentials.token ? 0 : null, assignedItems: credentials.token ? 0 : null,
          ciChecks: { failing: 0, reviewed: 0, incomplete: false },
          repositories: [], checkedAt: new Date().toISOString() };
      }
      const since = new Date(Date.now() - config.hours * 3600000).toISOString();
      const query = activeRepositories.map(repository => `repo:${repository}`).join(' ')
        + ` is:issue is:open created:>=${since}`;
      async function count(queryText, label) {
        const data = await githubRequest(`https://api.github.com/search/issues?q=${encodeURIComponent(queryText)}&per_page=1`, label);
        if (!data || !Number.isSafeInteger(data.total_count) || data.total_count < 0 || data.incomplete_results !== false) {
          throw new GithubBriefingError(`GitHub did not return a complete count for ${label}`);
        }
        return data.total_count;
      }
      const scope = activeRepositories.map(repository => `repo:${repository}`).join(' ');
      const identity = credentials.token ? githubRequest('https://api.github.com/user', 'the signed-in GitHub user')
        : Promise.resolve(null);
      const ciRead = Promise.all(activeRepositories.map(async repository => {
        try {
          const [owner, name] = repository.split('/');
          const data = await githubRequest('https://api.github.com/graphql', `CI checks for ${repository}`, {
            method: 'POST',
            signal: AbortSignal.timeout(2000),
            body: JSON.stringify({ query: `query WakeChecks($owner: String!, $name: String!) {
              repository(owner: $owner, name: $name) {
                pullRequests(first: 50, states: OPEN) {
                  pageInfo { hasNextPage }
                  nodes { commits(last: 1) { nodes { commit { statusCheckRollup { state } } } } }
                }
              }
            }`, variables: { owner, name } }),
          });
          const pulls = data?.data?.repository?.pullRequests;
          if ((data?.errors !== undefined && (!Array.isArray(data.errors) || data.errors.length))
              || !Array.isArray(pulls?.nodes)
              || typeof pulls.pageInfo?.hasNextPage !== 'boolean' || pulls.nodes.length > 50) throw new Error('incomplete CI response');
          let failing = 0, reviewed = 0;
          let incomplete = pulls.pageInfo.hasNextPage;
          for (const pull of pulls.nodes) {
            const commits = pull?.commits?.nodes;
            const state = Array.isArray(commits) && commits.length === 1
              ? commits[0]?.commit?.statusCheckRollup?.state : null;
            if (!['SUCCESS', 'FAILURE', 'ERROR', 'PENDING', 'EXPECTED'].includes(state)) {
              incomplete = true;
              continue;
            }
            reviewed++;
            if (state === 'FAILURE' || state === 'ERROR') failing++;
          }
          return { failing, reviewed, incomplete };
        } catch (error) {
          console.warn('[WAKE] GitHub CI checks unavailable:', error.message);
          return { failing: 0, reviewed: 0, incomplete: true };
        }
      }));
      const [issueCount, openPullRequests, failingPullRequests, user, ciRepositories] = await Promise.all([
        count(query, 'issues in the selected repositories'),
        count(`${scope} is:pr is:open`, 'open pull requests'),
        count(`${scope} is:pr is:open status:failure`, 'pull requests with failing commit status').catch(error => {
          console.warn('[WAKE] GitHub commit status unavailable:', error.message);
          return null;
        }),
        identity,
        ciRead,
      ]);
      if (user && (typeof user.login !== 'string' || !/^[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,38})$/.test(user.login))) {
        throw new GithubBriefingError('GitHub did not return a valid signed-in user');
      }
      const [reviewRequests, assignedIssues, assignedPullRequests] = user ? await Promise.all([
        count(`${scope} is:pr is:open review-requested:${user.login}`, 'requested reviews'),
        count(`${scope} is:issue is:open assignee:${user.login}`, 'assigned issues'),
        count(`${scope} is:pr is:open assignee:${user.login}`, 'assigned pull requests'),
      ]) : [null, null, null];
      const assignedItems = user ? assignedIssues + assignedPullRequests : null;
      const ciChecks = ciRepositories.reduce((total, item) => ({
        failing: total.failing + item.failing, reviewed: total.reviewed + item.reviewed,
        incomplete: total.incomplete || item.incomplete,
      }), { failing: 0, reviewed: 0, incomplete: false });
      if (ciChecks.reviewed !== openPullRequests) ciChecks.incomplete = true;
      return { available: true, issueCount, openPullRequests, failingPullRequests, reviewRequests, assignedItems, ciChecks,
        repositories: activeRepositories, checkedAt: new Date().toISOString() };
    };
    const promise = load();
    if (githubCache.size >= 20) githubCache.delete(githubCache.keys().next().value);
    githubCache.set(key, { promise, expiresAt: Date.now() + 45000 });
    try { return await promise; } catch (error) {
      if (githubCache.get(key)?.promise === promise) githubCache.delete(key);
      throw error;
    }
  }

  router.post('/admin/github/check', verifyCsrf, async (req, res) => {
    try {
      const config = profiles.normalize({ ...profiles.defaults(), github: req.body?.github });
      const github = await githubSummary(config.github, { refresh: true });
      res.json({ github });
    } catch (error) {
      if (!(error instanceof GithubBriefingError) && error.status !== 400) return failure(res, error);
      console.warn('[WAKE] GitHub access check failed:', error.message);
      res.status(400).json({ error: error.message });
    }
  });

  router.get('/communication-briefing', async (req, res) => {
    if (!readCommunicationBrief) return res.status(404).json({ error: 'Live communication briefing is not configured' });
    const controller = new AbortController();
    const closed = () => { if (!res.writableEnded) controller.abort(); };
    res.on('close', closed);
    try {
      const config = await configuration();
      const brief = await readCommunicationBrief(AbortSignal.any([controller.signal, AbortSignal.timeout(55000)]),
        config.communication);
      if (!res.destroyed) res.json(brief);
    } catch (error) {
      if (!res.destroyed) failure(res, error);
    } finally { res.off('close', closed); }
  });

  router.get('/greeting', async (req, res) => {
    const wakeRunId = typeof req.query.wakeRunId === 'string'
      && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(req.query.wakeRunId)
      ? req.query.wakeRunId : null;
    if (wakeRunId && ['briefing', 'short'].includes(req.query.mode)) {
      const event = { runId: wakeRunId, mode: req.query.mode };
      console.log('[WAKE] greeting requested', JSON.stringify(event));
      res.once('finish', () => console.log('[WAKE] greeting response', JSON.stringify({
        ...event, status: res.statusCode,
      })));
    }
    try {
      const config = await configuration();
      const hour = Number(req.query.hour);
      const period = profiles.period(hour);
      const short = req.query.mode === 'short';
      const profileId = req.query.profile || config.modelProfileId;
      const profile = config.profiles.find(item => item.id === profileId);
      if (!profile) {
        if (profileId) invalid('Wake reply card not found', 404);
        return res.json({ text: '', greeting: '', items: [], warning: null, profileId: '' });
      }
      if (!profile.responses.some(response => response.period === 'any' || response.period === period)) {
        return res.json({ text: '', greeting: '', items: [], warning: null, profileId: profile.id });
      }
      const context = {}, warnings = [];
      const wantsGithub = profile.id === config.modelProfileId || profile.responses.some(response =>
        response.condition === 'github-issues' && (response.period === 'any' || response.period === period));
      if (!short && config.github.enabled && wantsGithub) {
        try { context.github = await githubSummary(config.github); } catch (error) {
          console.warn('[WAKE] GitHub briefing unavailable:', error.message);
          warnings.push('GitHub unavailable.');
        }
      }
      const response = profiles.selectResponse(profile, hour, context);
      const identity = await repository.get('system', 'identity');
      const values = {
        name: identity?.userDisplayName || 'Operator', assistant: identity?.assistantName || 'Frost',
        timeOfDay: period, issueCount: context.github?.issueCount ?? '',
        repositories: context.github?.repositories.join(', ') || '', hours: config.github.hours,
      };
      const github = context.github;
      const githubItems = [];
      if (github) {
        if (github.failingPullRequests > 0) githubItems.push(`Fix ${github.failingPullRequests} pull requests with failing commit status.`);
        if (github.ciChecks.failing > 0) githubItems.push(`Fix ${github.ciChecks.failing} failing CI checks.`);
        if (github.reviewRequests > 0) githubItems.push(`Complete ${github.reviewRequests} requested reviews.`);
        if (github.assignedItems > 0 && githubItems.length < 3) githubItems.push(`Work on ${github.assignedItems} assigned GitHub items.`);
        if (github.openPullRequests > 0 && githubItems.length < 3) githubItems.push(`Review ${github.openPullRequests} open pull requests.`);
      }
      const greeting = response ? profiles.render(response.text, values) : '';
      const githubText = response ? githubItems.join(' ') : '';
      res.json({
        text: [greeting, githubText, ...warnings].filter(Boolean).join(' '),
        greeting, items: response ? githubItems : [],
        warning: warnings.join(' ') || null, profileId: profile.id,
        github: context.github || null,
      });
    } catch (error) { failure(res, error); }
  });

  router.use((error, _req, res, _next) => {
    failure(res, error);
  });
  return router;
}

module.exports = { createWakeProfilesRouter };
