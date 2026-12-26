'use strict';

const { isIP } = require('node:net');
const { lookup } = require('node:dns/promises');

function connectionBase(value) {
  let url;
  if (typeof value !== 'string' || value.trim() !== value) throw new Error('llama_endpoint_invalid');
  try { url = new URL(value); } catch { throw new Error('llama_endpoint_invalid'); }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password
      || url.search || url.hash || !['', '/', '/v1', '/v1/'].includes(url.pathname)) {
    throw new Error('llama_endpoint_invalid');
  }
  url.pathname = '/v1';
  return url.href.replace(/\/$/, '');
}

function privateAddress(value) {
  if (typeof value !== 'string') return false;
  const address = value.replace(/^\[|\]$/g, '');
  if (isIP(address) === 6) return address === '::1';
  return isIP(address) === 4
    && /^(?:127\.|10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.)/.test(address);
}

async function resolveEndpoint(value, { configuredEndpoint, lookupImpl = lookup, lookupTimeoutMs = 1000 } = {}) {
  const baseUrl = connectionBase(value);
  const configured = typeof configuredEndpoint === 'function' ? configuredEndpoint() : configuredEndpoint;
  if (configured) connectionBase(configured);
  const host = new URL(baseUrl).hostname.replace(/^\[|\]$/g, '');
  let timer;
  let addresses;
  try {
    addresses = isIP(host) ? [{ address: host }] : await Promise.race([
      lookupImpl(host, { all: true }),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('llama_endpoint_lookup_timeout')), lookupTimeoutMs);
      }),
    ]);
  } finally { clearTimeout(timer); }
  if (!Array.isArray(addresses) || !addresses.length || addresses.some(row => !privateAddress(row?.address))) {
    throw new Error('llama_endpoint_not_local');
  }
  return { baseUrl, addresses: addresses.map(row => ({ address: row.address, family: isIP(row.address) })) };
}

async function admitEndpoint(value, options) {
  return (await resolveEndpoint(value, options)).baseUrl;
}

async function localModel(modelRef, response, options = {}) {
  if (response?.valid !== true || !response.config) throw new Error('native_config_unavailable');
  if (typeof modelRef !== 'string' || !modelRef.startsWith('llama/')) return null;
  if (!modelRef.slice(6) || /[\s\u0000-\u001f\u007f]/.test(modelRef)
      || modelRef.split('/').some(part => !part || part === '.' || part === '..')) {
    throw new Error('llama_model_configuration_invalid');
  }
  const provider = response.config.models?.providers?.llama;
  if (!provider || provider.api !== 'openai-completions'
      || !Array.isArray(provider.models)
      || provider.models.filter(row => row?.id === modelRef.slice(6)).length !== 1) {
    throw new Error('llama_model_configuration_invalid');
  }
  await admitEndpoint(provider.baseUrl, options);
  return modelRef;
}

async function loadLocalModel(modelRef, connect, options = {}) {
  const connection = await connect({ scopes: ['operator.admin'], requireExistingScopes: true,
    clientDisplayName: 'Athena local model endpoint admission' });
  try { return await localModel(modelRef, await connection.request('config.get', {}), options); }
  finally { await connection.stop(); }
}

async function fetchLocalInference(baseUrl, route, init = {}, { fetchImpl = globalThis.fetch, ...options } = {}) {
  if (!['/health', '/slots', '/models', '/chat/completions', '/embeddings'].includes(route)) {
    throw new Error('llama_endpoint_route_unsupported');
  }
  init.signal?.throwIfAborted();
  const admitted = await resolveEndpoint(baseUrl, options);
  init.signal?.throwIfAborted();
  const { Agent } = require('undici');
  const expectedHost = new URL(admitted.baseUrl).hostname.replace(/^\[|\]$/g, '').toLowerCase();
  const dispatcher = new Agent({ connect: { lookup(hostname, lookupOptions, callback) {
    if (hostname.toLowerCase() !== expectedHost) return callback(new Error('llama_endpoint_host_changed'));
    if (lookupOptions.all) return callback(null, admitted.addresses.map(row => ({ ...row })));
    callback(null, admitted.addresses[0].address, admitted.addresses[0].family);
  } } });
  const url = ['/health', '/slots'].includes(route)
    ? new URL(admitted.baseUrl).origin + route : admitted.baseUrl + route;
  try {
    return await fetchImpl(url, { ...init, redirect: 'error', dispatcher });
  } finally {
    void dispatcher.close().catch(() => console.error('llama_transport_cleanup_failed'));
  }
}

function applicationEndpoint(integrations = {}, env = process.env) {
  const canonical = integrations.llamaUrl || env.LLAMA_BASE_URL;
  if (integrations.localInferenceProvider === 'llama') {
    if (!canonical) throw new Error('llama_application_endpoint_required');
    const envAlias = integrations.llamaUrl ? null : env.LOCALAI_BASE_URL;
    for (const alias of [integrations.localaiUrl, envAlias].filter(Boolean)) {
      if (connectionBase(alias) !== connectionBase(canonical)) throw new Error('llama_application_alias_mismatch');
    }
  }
  const value = canonical || integrations.localaiUrl || env.LOCALAI_BASE_URL || '';
  return value ? connectionBase(value).replace(/\/v1$/, '') : '';
}

function applicationKey(integrations = {}, env = process.env) {
  if (integrations.llamaKeyCleared === true) return '';
  const endpoint = applicationEndpoint(integrations, env);
  if (!endpoint) return '';
  const matches = value => value && connectionBase(value).replace(/\/v1$/, '') === endpoint;
  if (integrations.llamaKey && matches(integrations.llamaUrl)) return integrations.llamaKey;
  if (env.LLAMA_API_KEY && matches(env.LLAMA_BASE_URL)) return env.LLAMA_API_KEY;
  if (integrations.localaiKey && matches(integrations.localaiUrl)) return integrations.localaiKey;
  if (env.LOCALAI_API_KEY && matches(env.LOCALAI_BASE_URL)) return env.LOCALAI_API_KEY;
  return '';
}

// A dedicated embedding server (own llama-server process) is addressed separately from chat.
function embeddingEndpoint(integrations = {}, env = process.env) {
  if (env.ATHENA_DEDICATED_EMBEDDING_ENABLED === 'true') {
    if (!env.ATHENA_DEDICATED_EMBEDDING_URL) throw new Error('dedicated_embedding_endpoint_required');
    const dedicated = connectionBase(env.ATHENA_DEDICATED_EMBEDDING_URL);
    const chat = applicationEndpoint(integrations, env);
    if (chat && dedicated === connectionBase(chat)) throw new Error('dedicated_embedding_endpoint_matches_chat');
    return dedicated.replace(/\/v1$/, '');
  }
  const dedicated = integrations.llamaEmbeddingUrl || env.LLAMA_EMBEDDING_BASE_URL;
  return dedicated ? connectionBase(dedicated).replace(/\/v1$/, '') : applicationEndpoint(integrations, env);
}

function embeddingKey(integrations = {}, env = process.env) {
  if (env.ATHENA_DEDICATED_EMBEDDING_ENABLED === 'true') {
    embeddingEndpoint(integrations, env);
    return '';
  }
  const dedicated = integrations.llamaEmbeddingUrl || env.LLAMA_EMBEDDING_BASE_URL;
  return dedicated ? '' : applicationKey(integrations, env);
}

function applicationSettingsPatch(integrations, body, env = process.env) {
  const updated = { ...integrations };
  if (Object.hasOwn(body, 'llamaUrl') || Object.hasOwn(body, 'localaiUrl')) {
    const raw = String(body.llamaUrl ?? body.localaiUrl ?? '').trim();
    const next = raw ? connectionBase(raw).replace(/\/v1$/, '') : '';
    if (body.llamaUrl && body.localaiUrl && connectionBase(body.llamaUrl) !== connectionBase(body.localaiUrl)) {
      throw new Error('llama_application_alias_mismatch');
    }
    if (next !== applicationEndpoint(integrations, env)) {
      updated.llamaKeyCleared = true;
      updated.llamaKey = '';
      updated.localaiKey = '';
    }
    updated.llamaUrl = next;
    updated.localaiUrl = next;
    updated.localInferenceProvider = next ? 'llama' : '';
  }
  if (Object.hasOwn(body, 'llamaKey') || Object.hasOwn(body, 'localaiKey')) {
    const key = String(body.llamaKey ?? body.localaiKey ?? '').trim();
    if (key.length > 500) throw new Error('llama_application_key_invalid');
    if (!key.startsWith('\u2022\u2022')) {
      updated.llamaKey = key;
      updated.localaiKey = key;
      updated.llamaKeyCleared = !key;
    }
  }
  return updated;
}

module.exports = { connectionBase, privateAddress, admitEndpoint, localModel, loadLocalModel, fetchLocalInference,
  applicationEndpoint, applicationKey, applicationSettingsPatch, embeddingEndpoint, embeddingKey };
