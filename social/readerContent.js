'use strict';

const { createHash } = require('node:crypto');

function readingContent(text) {
  const source = typeof text === 'string' ? text : '';
  return {
    revision: createHash('sha256').update(source).digest('hex'),
    paragraphs: source.split(/\r?\n\s*\r?\n/).map(part => part.trim()).filter(Boolean)
      .map((part, index) => ({ id: `p${index}`, text: part })),
  };
}

function validPosition(position, content) {
  if (!position || typeof position !== 'object' || Array.isArray(position)
      || typeof position.paragraph_id !== 'string' || !Number.isInteger(position.offset)
      || position.offset < 0 || position.content_revision !== content.revision) return false;
  const paragraph = content.paragraphs.find(item => item.id === position.paragraph_id);
  if (!paragraph || position.offset > paragraph.text.length) return false;
  const before = paragraph.text.charCodeAt(position.offset - 1);
  const after = paragraph.text.charCodeAt(position.offset);
  return !(before >= 0xd800 && before <= 0xdbff && after >= 0xdc00 && after <= 0xdfff);
}

function positionState(position, content) {
  const present = position !== null && position !== undefined;
  const valid = present && !!content && validPosition(position, content);
  return { position: valid ? position : null, position_stale: present && !valid };
}

module.exports = { readingContent, validPosition, positionState };
