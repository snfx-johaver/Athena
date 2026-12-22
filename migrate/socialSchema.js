'use strict';

const fs = require('node:fs');
const path = require('node:path');

function socialSchemaSection(name, sql = fs.readFileSync(path.join(__dirname, 'schema.sql'), 'utf8')) {
  if (!['USERS', 'READER', 'BLOG', 'BLOG UPGRADE', 'EMBEDDINGS', 'EMBEDDINGS INDEXES'].includes(name)) {
    throw new Error(`Unknown social schema section: ${name}`);
  }
  const begin = `-- >>> SOCIAL ${name} BEGIN`;
  const end = `-- <<< SOCIAL ${name} END`;
  const start = sql.indexOf(begin);
  const stop = sql.indexOf(end);
  if (start < 0 || stop <= start || sql.indexOf(begin, start + begin.length) >= 0
      || sql.indexOf(end, stop + end.length) >= 0) {
    throw new Error(`Cannot isolate canonical social schema section: ${name}`);
  }
  const section = sql.slice(start + begin.length, stop).trim();
  if (!section) throw new Error(`Empty canonical social schema section: ${name}`);
  return section;
}

module.exports = { socialSchemaSection };
