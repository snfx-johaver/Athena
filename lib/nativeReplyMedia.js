'use strict';

const IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/avif', 'image/apng']);
const MEDIA_TYPES = new Set(['image', 'input_image', 'image_url', 'audio', 'video', 'attachment', 'attachment_error']);

function isLocalProvider(provider) {
  return provider === 'ollama' || provider === 'vllm';
}

function kindFor(mimeType, kind) {
  if (IMAGE_TYPES.has(mimeType)) return 'image';
  if (mimeType?.startsWith('audio/')) return 'audio';
  if (mimeType?.startsWith('video/')) return 'video';
  return ['image', 'audio', 'video'].includes(kind) ? kind : 'document';
}

function displayUrl(value) {
  if (typeof value !== 'string') return null;
  const data = /^data:(image\/[a-z0-9.+-]+);base64,([A-Za-z0-9+/]+={0,2})$/i.exec(value);
  if (data && IMAGE_TYPES.has(data[1].toLowerCase()) && value.length <= 2_000_000) return value;
  try {
    const url = new URL(value);
    if (['https:', 'http:'].includes(url.protocol) && !url.username && !url.password
        && value.length <= 8192) return url.href;
  } catch { /* Local media must use native artifact authority, not browser paths. */ }
  return null;
}

function artifactMedia(artifacts, { sessionKey, runId }) {
  if (!Array.isArray(artifacts) || artifacts.some(item => !item || typeof item.id !== 'string'
      || !item.id || item.id.length > 2048 || item.sessionKey !== sessionKey
      || runId && item.runId !== runId || typeof item.title !== 'string'
      || item.mimeType !== undefined && typeof item.mimeType !== 'string'
      || !['bytes', 'url', 'unsupported'].includes(item.download?.mode))) {
    throw new Error('Native artifact response did not match this conversation and turn.');
  }
  return artifacts.map(item => ({
    artifactId: item.id, kind: kindFor(item.mimeType, item.type),
    label: item.title.slice(0, 200), mimeType: item.mimeType || 'application/octet-stream',
    ...(item.runId ? { runId: item.runId } : {}),
    status: item.download.mode === 'unsupported' ? 'unavailable' : 'available',
    ...(item.download.mode === 'unsupported' ? { error: 'OpenClaw cannot download this attachment.' } : {}),
  }));
}

function messageMedia(message) {
  const blocks = Array.isArray(message?.content) ? message.content : [];
  return blocks.filter(block => MEDIA_TYPES.has(block?.type)).map(block => {
    const item = block.type === 'attachment' ? block.attachment || {} : block;
    const mimeType = item.mimeType || item.source?.media_type || 'application/octet-stream';
    const kind = kindFor(mimeType, block.type === 'input_image' || block.type === 'image_url'
      ? 'image' : item.kind || block.type);
    const imageUrl = typeof item.image_url === 'string' ? item.image_url : item.image_url?.url;
    const source = item.url || imageUrl || item.audio_url || item.video_url || item.source?.url
      || (typeof (item.data || item.source?.data) === 'string'
        ? `data:${mimeType};base64,${item.data || item.source.data}` : null);
    const url = displayUrl(source);
    return { kind, mimeType, label: String(item.label || item.alt || 'Attachment').slice(0, 200),
      status: url && block.type !== 'attachment_error' ? 'available' : 'unavailable',
      ...(url ? { url } : { error: 'This native attachment requires a downloadable OpenClaw artifact.' }) };
  });
}

async function readReplyMedia(message, { methods, request, sessionKey, agentId, runId, modelProvider }) {
  const inline = messageMedia(message);
  if (isLocalProvider(modelProvider) && !inline.length) return [];
  if (!methods.includes('artifacts.list')) return inline;
  try {
    const raw = await request('artifacts.list', { sessionKey, agentId, runId, messageRole: 'assistant' });
    const media = artifactMedia(raw?.artifacts, { sessionKey, runId });
    const output = media.length ? media : inline;
    if (raw.omittedOversized || raw.nextCursor) output.push({ kind: 'document',
      label: 'Additional native attachments', status: 'unavailable',
      error: 'OpenClaw did not include all attachments in this artifact listing.' });
    return output;
  } catch {
    return [...inline, { kind: 'document', label: 'Native attachments', status: 'unavailable',
      error: 'OpenClaw attachment discovery failed. Reopen this conversation to check its media.' }];
  }
}

async function downloadReplyMedia(raw, gatewayUrl, { range, signal, fetch: fetchImpl = fetch } = {}) {
  const maxBytes = 64 * 1024 * 1024;
  const mimeType = raw.artifact.mimeType || 'application/octet-stream';
  if (!/^[\w.+-]+\/[\w.+-]+$/.test(mimeType)) throw new Error('Invalid native attachment content type.');
  if (raw.encoding === 'base64') {
    if (typeof raw.data !== 'string' || !raw.data || raw.data.length > Math.ceil(maxBytes / 3) * 4
        || raw.data.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(raw.data)) {
      throw new Error('Invalid native attachment bytes.');
    }
    const body = Buffer.from(raw.data, 'base64');
    if (body.length > maxBytes) throw new Error('Native attachment exceeds the 64 MB download limit.');
    if (raw.artifact.sizeBytes !== undefined && raw.artifact.sizeBytes !== body.length) {
      throw new Error('Native attachment byte count did not match its artifact.');
    }
    return { body, mimeType, status: 200 };
  }
  const gateway = new URL(gatewayUrl);
  gateway.protocol = gateway.protocol === 'wss:' ? 'https:' : gateway.protocol === 'ws:' ? 'http:' : gateway.protocol;
  if (!['http:', 'https:'].includes(gateway.protocol) || gateway.username || gateway.password) {
    throw new Error('Native media requires the configured Gateway endpoint.');
  }
  const url = new URL(raw.url, gateway);
  if (url.origin !== gateway.origin && /^https?:\/\//i.test(raw.url || '') && displayUrl(raw.url)) {
    if (raw.expiresAt && (!Number.isFinite(Date.parse(raw.expiresAt)) || Date.parse(raw.expiresAt) <= Date.now())) {
      throw new Error('The native attachment download URL expired.');
    }
    return { redirectUrl: url.href, status: 302 };
  }
  if (url.origin !== gateway.origin || url.username || url.password
      || !/^\/(?:api\/chat\/media\/outgoing|__openclaw__|media)\//.test(url.pathname)
      || !raw.expiresAt || !Number.isFinite(Date.parse(raw.expiresAt))
      || Date.parse(raw.expiresAt) <= Date.now()) {
    throw new Error('OpenClaw did not return a current Gateway attachment download ticket.');
  }
  const response = await fetchImpl(url, { redirect: 'error',
    signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(30000)]) : AbortSignal.timeout(30000),
    headers: range ? { Range: range } : {} });
  if (![200, 206].includes(response.status) || !response.body) {
    throw new Error(`Native attachment download failed (HTTP ${response.status}).`);
  }
  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) throw new Error('Native attachment exceeds the 64 MB download limit.');
      chunks.push(Buffer.from(value));
    }
  } finally {
    await reader.cancel();
    reader.releaseLock();
  }
  if (!size) throw new Error('OpenClaw returned an empty attachment.');
  const contentRange = response.headers.get('content-range');
  if (response.status === 206) {
    const parsed = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(contentRange || '');
    if (!parsed || Number(parsed[2]) - Number(parsed[1]) + 1 !== size
        || Number(parsed[2]) >= Number(parsed[3])) throw new Error('OpenClaw returned an invalid partial attachment.');
  } else if (raw.artifact.sizeBytes !== undefined && raw.artifact.sizeBytes !== size) {
    throw new Error('Native attachment byte count did not match its artifact.');
  }
  return { body: Buffer.concat(chunks), mimeType, status: response.status, contentRange };
}

module.exports = { artifactMedia, messageMedia, readReplyMedia, downloadReplyMedia, isLocalProvider };
