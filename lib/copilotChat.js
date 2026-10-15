'use strict';

function copilotChatConfig(env = process.env) {
  const baseUrl = String(env.COPILOT_CHAT_URL || '').replace(/\/+$/, '');
  const apiKey = String(env.COPILOT_CHAT_API_TOKEN || '');
  if (!baseUrl || !apiKey) return { configured: false };
  const url = new URL(baseUrl);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password
    || url.search || url.hash || !['', '/', '/v1'].includes(url.pathname)) {
    throw new Error('Invalid Copilot chat endpoint');
  }
  return { configured: true, baseUrl: url.origin, apiKey };
}

async function loadCopilotChatModels({ signal, env, fetchImpl = fetch } = {}) {
  const config = copilotChatConfig(env);
  if (!config.configured) return { ok: false, reason: 'not_configured', models: [] };
  const deadline = AbortSignal.timeout(5000);
  try {
    const response = await fetchImpl(config.baseUrl + '/v1/models', {
      headers: { Authorization: `Bearer ${config.apiKey}` },
      signal: signal ? AbortSignal.any([signal, deadline]) : deadline,
    });
    if (!response.ok) return { ok: false, reason: 'model_catalog_unavailable', models: [] };
    const data = await response.json();
    if (!Array.isArray(data.data) || data.data.some(model => !model
      || typeof model.id !== 'string' || !/^copilot\/[A-Za-z0-9._:/-]+$/.test(model.id))) {
      return { ok: false, reason: 'model_catalog_unavailable', models: [] };
    }
    const entries = data.data.map(model => ({
      id: model.id,
      name: typeof model.name === 'string' ? model.name.slice(0, 200) : model.id,
      owned_by: 'github-copilot',
    }));
    return { ok: true, entries, models: entries.map(model => model.id) };
  } catch (error) {
    if (signal?.aborted) throw error;
    return { ok: false, reason: deadline.aborted ? 'model_catalog_timeout' : 'model_catalog_unavailable', models: [] };
  }
}

module.exports = { copilotChatConfig, loadCopilotChatModels };
