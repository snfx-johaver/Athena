'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');

const reference = /(["'`(\s])((?:\/(?!\/)|\.\.?\/)[\w./-]+\.(?:js|css))\?v=\d+/g;
const rewrite = (text, version) => text.replace(reference, (_match, prefix, asset) => `${prefix}${asset}?v=${version}`);

function readSources(directory) {
  const files = new Map();
  function walk(relative) {
    const root = path.join(directory, relative);
    for (const entry of fs.readdirSync(root, { withFileTypes: true }).sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0)) {
      const name = relative ? `${relative}/${entry.name}` : entry.name;
      if (entry.isDirectory()) walk(name);
      else if (entry.isFile() && /\.(?:html|js|css)$/.test(entry.name)) files.set(name, fs.readFileSync(path.join(directory, name), 'utf8'));
    }
  }
  walk('');
  if (!files.size) throw new Error('No browser assets found');
  return files;
}

function renderSources(files) {
  const hash = createHash('sha256');
  for (const [name, text] of [...files].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)) {
    hash.update(JSON.stringify([name, rewrite(text, '0')]));
  }
  const version = BigInt(`0x${hash.digest('hex').slice(0, 32)}`).toString();
  return new Map([...files].map(([name, text]) => [name, rewrite(text, version)]));
}

if (require.main === module) {
  const directory = process.argv[2];
  if (!directory) throw new Error('Public asset directory is required');
  const sources = readSources(directory), rendered = renderSources(sources);
  let changed = 0;
  for (const [name, text] of rendered) {
    if (text !== sources.get(name)) { fs.writeFileSync(path.join(directory, name), text); changed++; }
  }
  if (!changed) throw new Error('No versioned browser references found');
  console.log(`Generated browser asset keys in ${changed} files`);
}

module.exports = { readSources, renderSources };
