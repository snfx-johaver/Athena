(function(root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.SNFXNativeReplyMedia = api;
}(typeof globalThis !== 'undefined' ? globalThis : this, function() {
  'use strict';
  function source(item, metadata) {
    if (item.artifactId && metadata.nativeConversationId) {
      const params = new URLSearchParams({ artifactId: item.artifactId });
      const runId = item.runId || metadata.nativeRunId;
      if (runId) params.set('runId', runId);
      return '/api/frost/native-conversations/' + encodeURIComponent(metadata.nativeConversationId)
        + '/media?' + params;
    }
    if (typeof item.url !== 'string') return null;
    if (/^data:image\/(?:png|jpeg|webp|gif|avif|apng);base64,[A-Za-z0-9+/]+={0,2}$/i.test(item.url)
        && item.url.length <= 2_000_000) return item.url;
    try {
      const url = new URL(item.url);
      if (['https:', 'http:'].includes(url.protocol) && !url.username && !url.password) return url.href;
    } catch { /* Unsafe and local paths are shown as unavailable below. */ }
    return null;
  }
  function append(element, metadata, document = element.ownerDocument) {
    if (!Array.isArray(metadata?.replyMedia) || !metadata.replyMedia.length) return;
    const group = document.createElement('div');
    group.className = 'frost-msg-media';
    for (const item of metadata.replyMedia) {
      const tile = document.createElement('figure');
      const label = document.createElement('figcaption');
      label.textContent = item.label || 'Attachment';
      const url = source(item, metadata);
      if (!url || item.status !== 'available') {
        const error = document.createElement('p');
        error.setAttribute('role', 'status');
        error.textContent = item.error || 'This native attachment is unavailable.';
        tile.appendChild(error);
      } else {
        if (['image', 'audio', 'video'].includes(item.kind)) {
          const media = document.createElement(item.kind === 'image' ? 'img' : item.kind);
          if (item.kind === 'image') {
            media.alt = item.label || 'Generated image';
            media.loading = 'lazy';
            media.referrerPolicy = 'no-referrer';
          } else {
            media.controls = true;
            media.preload = 'metadata';
          }
          media.addEventListener('error', function() {
            const error = document.createElement('p');
            error.setAttribute('role', 'status');
            error.textContent = 'This attachment could not be loaded. Use its download link to retry.';
            media.replaceWith(error);
          }, { once: true });
          media.src = url;
          tile.appendChild(media);
        }
        const link = document.createElement('a');
        link.href = url;
        link.textContent = 'Open / download ' + (item.label || 'attachment');
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        tile.appendChild(link);
      }
      tile.appendChild(label);
      group.appendChild(tile);
    }
    element.appendChild(group);
    element.hidden = false;
  }
  return { append, source };
}));
