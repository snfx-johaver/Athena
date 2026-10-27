(function(root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.SNFXNativeAttachments = api;
}(typeof globalThis !== 'undefined' ? globalThis : this, function() {
  'use strict';
  // Base64 plus metadata must fit the existing 5 MB JSON request body.
  const MAX_TOTAL_BYTES = 3 * 1024 * 1024;
  function normalize(attachments) {
    if (attachments === undefined) return [];
    if (!Array.isArray(attachments)) throw new Error('Attachments must be a list of files');
    let total = 0;
    return attachments.map(file => {
      if (!file || typeof file !== 'object' || Array.isArray(file)
          || Object.keys(file).some(key => !['type', 'origin', 'fileName', 'mimeType', 'content', 'sizeBytes'].includes(key))
          || !['file', 'image'].includes(file.type) || file.origin !== 'file'
          || typeof file.fileName !== 'string' || !file.fileName.trim() || file.fileName.length > 255
          || /[\\/\u0000-\u001f\u007f]/.test(file.fileName)
          || typeof file.mimeType !== 'string' || !/^[\w.+-]+\/[\w.+-]+$/.test(file.mimeType)
          || typeof file.content !== 'string' || !file.content || file.content.length % 4 !== 0
          || !/^[A-Za-z0-9+/]*={0,2}$/.test(file.content)) {
        throw new Error('Invalid attachment: choose a local file with a name and base64 contents');
      }
      const sizeBytes = file.content.length / 4 * 3
        - (file.content.endsWith('==') ? 2 : file.content.endsWith('=') ? 1 : 0);
      if (sizeBytes <= 0 || file.sizeBytes !== undefined && file.sizeBytes !== sizeBytes) {
        throw new Error('Attachment size does not match its contents');
      }
      total += sizeBytes;
      if (total > MAX_TOTAL_BYTES) throw new Error('Attachments exceed the 3 MB total message upload limit');
      return { type: file.type, origin: 'file', fileName: file.fileName,
        mimeType: file.mimeType, content: file.content, sizeBytes };
    });
  }
  return { MAX_TOTAL_BYTES, normalize };
}));
