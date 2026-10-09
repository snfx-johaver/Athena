'use strict';

const crypto = require('crypto');
const { validateBrowserTaskInitialUrl } = require('./browserTaskUrl');

const TASK_TTL_MS = 30 * 60_000;

function createBrowserTaskRequestHandler(options) {
  const {
    activeBrowserTasks,
    auditCreated,
    browserTasks,
    isCutoverEnabled,
    ownerFromRequest,
  } = options;

  return async function createBrowserTask(req, res) {
    if (!isCutoverEnabled()) {
      return res.status(409).json({
        error: 'Browser worker cutover is disabled',
        reason: 'cutover_disabled',
      });
    }
    const prompt = String(req.body && req.body.prompt || '').trim().slice(0, 8000);
    if (!prompt) return res.status(400).json({ error: 'A browser task is required' });
    const validatedUrl = validateBrowserTaskInitialUrl(req.body && req.body.initialUrl);
    if (!validatedUrl.ok) return res.status(validatedUrl.status).json(validatedUrl.body);

    const initialUrl = validatedUrl.value;
    const owner = ownerFromRequest(req);
    const active = activeBrowserTasks.get(owner);
    if (active) {
      const existing = await browserTasks.get(owner, active.id);
      const status = existing.ok && existing.value && existing.value.status;
      if (status && !['completed', 'failed', 'stopped'].includes(status)) {
        active.lastSeenAt = Date.now();
        return res.status(409).json({ error: 'A browser task is already active', task: existing.value });
      }
      activeBrowserTasks.delete(owner);
    }

    const result = await browserTasks.create(owner, prompt, { initialUrl });
    if (result.ok) {
      activeBrowserTasks.set(owner, { id: result.value.id, lastSeenAt: Date.now() });
      auditCreated(owner, result.value.id, req.ip);
    }
    if (!result.ok) return res.status(result.status || 503).json({ error: result.error });
    return res.status(result.status || 200).json(result.value);
  };
}

function createBrowserTaskClient(options = {}) {
  const baseUrl = String(options.baseUrl || process.env.BROWSER_WORKER_URL || '').replace(/\/+$/, '');
  const token = String(options.token || process.env.BROWSER_WORKER_TOKEN || '');
  const fetchImpl = options.fetchImpl || fetch;
  const owners = new Map();

  function available() {
    return Boolean(baseUrl && token);
  }

  function remember(taskId, owner) {
    owners.set(taskId, { owner, expiresAt: Date.now() + TASK_TTL_MS });
  }

  function owns(taskId, owner) {
    const record = owners.get(taskId);
    if (!record || record.expiresAt <= Date.now()) {
      owners.delete(taskId);
      return false;
    }
    const expected = crypto.createHash('sha256').update(String(record.owner)).digest();
    const actual = crypto.createHash('sha256').update(String(owner)).digest();
    return crypto.timingSafeEqual(expected, actual);
  }

  async function request(pathname, init = {}) {
    if (!available()) return { ok: false, status: 503, error: 'Browser worker is not configured' };
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), options.timeoutMs || 15_000);
    try {
      const response = await fetchImpl(baseUrl + pathname, {
        ...init,
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer ' + token,
          ...(init.headers || {}),
        },
        signal: controller.signal,
      });
      const payload = await response.json().catch(() => ({}));
      return response.ok
        ? { ok: true, status: response.status, value: payload }
        : { ok: false, status: response.status, error: payload.error || `Browser worker HTTP ${response.status}` };
    } catch (error) {
      return { ok: false, status: 503, error: error.name === 'AbortError' ? 'Browser worker timed out' : 'Browser worker is unreachable' };
    } finally {
      clearTimeout(timer);
    }
  }

  async function create(owner, prompt, options = {}) {
    const validatedUrl = validateBrowserTaskInitialUrl(options.initialUrl);
    if (!validatedUrl.ok) {
      return {
        ok: false,
        status: validatedUrl.status,
        error: validatedUrl.body.error,
        code: validatedUrl.body.code,
      };
    }
    const initialUrl = validatedUrl.value;
    const response = await request('/jobs', {
      method: 'POST',
      body: JSON.stringify({
        prompt,
        ...(initialUrl ? { initialUrl } : {}),
      }),
    });
    if (response.ok && response.value && response.value.id) remember(response.value.id, owner);
    return response;
  }

  async function access(owner, taskId, operation, payload) {
    if (!owns(taskId, owner)) return { ok: false, status: 404, error: 'Browser task not found' };
    const suffix = operation ? `/${operation}` : '';
    return request(`/jobs/${encodeURIComponent(taskId)}${suffix}`, operation ? {
      method: 'POST',
      body: JSON.stringify(payload || {}),
    } : { method: 'GET' });
  }

  return {
    available,
    create,
    get: (owner, taskId) => access(owner, taskId, '', null),
    approve: (owner, taskId, payload) => access(owner, taskId, 'approval', payload),
    pause: (owner, taskId, paused) => access(owner, taskId, 'pause', { paused }),
    takeover: (owner, taskId, active) => access(owner, taskId, 'takeover', { active }),
    manual: (owner, taskId, payload) => access(owner, taskId, 'manual', payload),
    followUp: (owner, taskId, prompt) => access(owner, taskId, 'follow-up', { prompt }),
    stop: (owner, taskId) => access(owner, taskId, 'stop', {}),
  };
}

module.exports = { createBrowserTaskClient, createBrowserTaskRequestHandler };
