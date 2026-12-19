'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { canonical, mac, validKey } = require('../scripts/compare-site-sections');
const { mapSurfaces, configuredViews, SOURCES, CONTRACT_FILES } = require('./siteSurfaceSources');
const { ASSET_ALIASES } = require('./builtInAssetAliases');
const navigationImages = require('../public/utils/navigationImages');

const FORMAT = 'athena-site-surfaces-v1';
const HASH = /^[a-f0-9]{64}$/;
const MEDIA = /\.(?:avif|gif|ico|jpe?g|png|svg|webp|mp3|mp4|ogg|wav|webm|glb|gltf|woff2?)(?:[?#].*)?$/i;
const ordered = values => [...values].sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b), 'en'));
const sourceIds = map => [...new Set([...map.rows.flatMap(row => row.sources),
  ...map.documentComponents.flatMap(row => row.sources)])].sort();
const safeError = code => new Error(`Surface capture failed: ${code}`);
const PUBLIC_CONTENT_FIELDS = new Set([
  'id', 'label', 'visible', 'authOnly', 'sortOrder', 'template', 'title', 'body', 'email',
  'socials', 'links', 'photo', 'photoAlt', 'roles', 'company', 'navImage', 'present', 'value',
  'hero', 'seo',
]);

function fieldsFor(spec) {
  return [...spec.columns, ...Object.entries(spec.jsonFields || {})
    .flatMap(([column, fields]) => fields.map(field => `${column}.${field}`))];
}

function projectionSql(id) {
  const spec = SOURCES[id];
  assert.ok(spec && ['table', 'setting'].includes(spec.type), 'Unknown database source');
  if (spec.type === 'setting') {
    const projection = spec.fields
      ? `jsonb_build_object(${spec.fields.map(field => `'${field}', jsonb_build_array(value ? '${field}', value->'${field}')`).join(',')}) AS value`
      : 'value';
    return { text: `SELECT ${projection} FROM instance_settings WHERE scope = $1 AND setting_key = $2`,
      values: [spec.scope, spec.key] };
  }
  const extra = Object.entries(spec.jsonFields || {}).flatMap(([column, fields]) =>
    fields.map(field => `jsonb_build_array(${column} ? '${field}', ${column}->'${field}') AS "${column}.${field}"`));
  return { text: `SELECT ${[...spec.columns.map(column => `"${column}"`), ...extra].join(', ')} FROM public."${spec.table}"`,
    values: [] };
}

function fingerprintRows(id, rows, key) {
  const spec = SOURCES[id];
  assert.ok(Array.isArray(rows), 'Database rows required');
  const fields = spec.type === 'setting' ? ['value'] : fieldsFor(spec);
  if (spec.type === 'setting') assert.equal(rows.length, 1, 'Required setting must exist exactly once');
  const seen = new Set();
  return ordered(rows.map(input => {
    const row = JSON.parse(JSON.stringify(input));
    assert.deepEqual(Object.keys(row).sort(), [...fields].sort(), 'Database projection fields differ');
    const identity = spec.type === 'setting' ? [spec.scope, spec.key] : [].concat(spec.key).map(field => {
      assert.ok(row[field] !== undefined && row[field] !== null, 'Database identity missing');
      return row[field];
    });
    const token = mac(key, { domain: FORMAT, id, identity });
    assert.ok(!seen.has(token), 'Duplicate database identity');
    seen.add(token);
    return { identity: token, fields: Object.fromEntries(fields.map(field =>
      [field, mac(key, { domain: FORMAT, id, identity, field, value: row[field] })])) };
  }));
}

async function collectDatabase(client, ids, key, assetValues, observed) {
  const result = {};
  let activeSource = 'transaction';
  await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
  try {
    await client.query("SET LOCAL statement_timeout = '30s'");
    for (const id of ids) {
      activeSource = id;
      const spec = SOURCES[id];
      if (!['table', 'setting'].includes(spec.type)) continue;
      const table = spec.type === 'setting' ? 'instance_settings' : spec.table;
      const exists = await client.query('SELECT to_regclass($1) IS NOT NULL AS present', [`public.${table}`]);
      if (exists.rows[0]?.present !== true) {
        result[id] = { status: 'unavailable', reason: 'missing-relation' };
        continue;
      }
      const query = projectionSql(id);
      const { rows } = await client.query(query.text, query.values);
      if (spec.type === 'setting' && rows.length === 0) {
        result[id] = { status: 'unavailable', reason: 'missing-setting' };
        continue;
      }
      result[id] = { status: 'captured', rows: fingerprintRows(id, rows, key) };
      if (id === 'modules') observed.selection = rows[0].value;
      for (const row of rows) assetValues.push(row);
    }
    await client.query('COMMIT');
  } catch (error) {
    try { await client.query('ROLLBACK'); }
    catch { throw safeError('database-rollback'); }
    const type = ['AssertionError', 'RangeError', 'TypeError'].includes(error.name) ? error.name : 'Error';
    throw safeError(`database-projection:${activeSource}:${type}`);
  }
  return result;
}

function objectFields(id, value, key) {
  const fields = value && typeof value === 'object' && !Array.isArray(value)
    ? Object.entries(value) : [['$value', value]];
  return Object.fromEntries(fields.sort(([a], [b]) => a.localeCompare(b, 'en')).map(([field, entry]) =>
    [field, mac(key, { domain: FORMAT, id, field, entry })]));
}

function assetReferences(values) {
  const urls = new Set();
  function visit(value) {
    if (typeof value === 'string') {
      if ((/^(?:\/(?!\/)|https?:\/\/)/i.test(value) && MEDIA.test(value)) || /^data:/i.test(value)) urls.add(value);
      for (const match of value.matchAll(/(?:src|poster)\s*=\s*["']([^"']+)["']|url\(\s*["']?([^)"']+)["']?\s*\)/gi)) {
        urls.add((match[1] || match[2]).trim());
      }
      for (const match of value.matchAll(/srcset\s*=\s*["']([^"']+)["']/gi)) {
        const entries = match[1];
        let index = 0;
        while (index < entries.length) {
          while (index < entries.length && /[\s,]/.test(entries[index])) index++;
          const start = index;
          while (index < entries.length && !/\s/.test(entries[index])) index++;
          const candidate = entries.slice(start, index);
          const trailingComma = candidate.endsWith(',');
          const url = candidate.replace(/,+$/, '');
          if (url) urls.add(url);
          if (!trailingComma) {
            while (index < entries.length && entries[index] !== ',') index++;
            if (index < entries.length) index++;
          }
        }
      }
    } else if (Array.isArray(value)) value.forEach(visit);
    else if (value && typeof value === 'object') Object.values(value).forEach(visit);
  }
  values.forEach(visit);
  return [...urls].sort();
}

function dataBytes(url) {
  const comma = url.indexOf(',');
  if (comma < 5) throw safeError('invalid-embedded-asset');
  const metadata = url.slice(5, comma);
  const encoded = Buffer.from(url.slice(comma + 1), 'utf8');
  const decoded = Buffer.allocUnsafe(encoded.length);
  let length = 0;
  for (let i = 0; i < encoded.length; i++) {
    if (encoded[i] === 37) {
      const hex = encoded.subarray(i + 1, i + 3).toString('ascii');
      if (hex.length !== 2 || !/^[0-9a-f]{2}$/i.test(hex)) throw safeError('invalid-embedded-asset');
      decoded[length++] = parseInt(hex, 16);
      i += 2;
    } else decoded[length++] = encoded[i];
  }
  const bytes = decoded.subarray(0, length);
  if (!/;base64$/i.test(metadata)) return bytes;
  const text = bytes.toString('latin1');
  if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}(?:==)?|[A-Za-z0-9+/]{3}=?)?$/.test(text)) {
    throw safeError('invalid-embedded-asset');
  }
  return Buffer.from(text, 'base64');
}

function captureAssets(values, publicRoot, key, resolveAliases = true) {
  const root = fs.realpathSync(publicRoot);
  return assetReferences(values).map(url => {
    const identity = mac(key, { domain: FORMAT, asset: url });
    if (/^data:/i.test(url)) {
      const bytes = dataBytes(url);
      return { identity, status: 'captured', bytes: bytes.length,
        fingerprint: crypto.createHmac('sha256', key).update(bytes).digest('hex') };
    }
    if (!url.startsWith('/') || url.startsWith('//')) {
      return { identity, status: 'unavailable', reason: 'external-reference-bytes-not-fetched' };
    }
    let relative;
    try {
      const pathname = decodeURIComponent(url.split(/[?#]/)[0]);
      relative = (resolveAliases && Object.hasOwn(ASSET_ALIASES, pathname) ? ASSET_ALIASES[pathname] : pathname).slice(1);
    }
    catch { throw safeError('invalid-asset-path'); }
    if (!MEDIA.test(relative) || relative.includes('\\') || relative.includes('\0')
        || relative.split('/').some(part => ['.', '..', ''].includes(part))) {
      throw safeError('unsafe-asset-path');
    }
    const parts = relative.split('/');
    let file = root;
    for (const part of parts) {
      file = path.join(file, part);
      let stat;
      try { stat = fs.lstatSync(file); }
      catch (error) {
        if (error.code !== 'ENOENT') throw safeError('asset-stat');
        return { identity, status: 'unavailable', reason: 'missing-local-asset' };
      }
      if (stat.isSymbolicLink()) throw safeError('symlink-asset');
    }
    const stat = fs.statSync(file);
    if (!stat.isFile() || stat.nlink !== 1) throw safeError('unsafe-asset-file');
    const fd = fs.openSync(file, 'r');
    const digest = crypto.createHmac('sha256', key);
    const buffer = Buffer.alloc(1024 * 1024);
    try {
      let size;
      while ((size = fs.readSync(fd, buffer, 0, buffer.length, null))) digest.update(buffer.subarray(0, size));
      const after = fs.fstatSync(fd);
      if (stat.size !== after.size || stat.mtimeMs !== after.mtimeMs || stat.ino !== after.ino) {
        throw safeError('asset-changed-during-read');
      }
    } finally { fs.closeSync(fd); }
    return { identity, status: 'captured', bytes: stat.size, fingerprint: digest.digest('hex') };
  });
}

function captureFiles(repoRoot, key) {
  return CONTRACT_FILES.map(file => ({
    identity: file,
    fingerprint: mac(key, { domain: FORMAT, file, bytes: fs.readFileSync(path.join(repoRoot, ...file.split('/'))).toString('base64') }),
  }));
}

function captureDirectory(root, key) {
  const refs = [];
  let excludedFiles = 0;
  function walk(dir, prefix) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.isSymbolicLink()) throw safeError('symlink-asset-directory');
      const file = path.join(dir, entry.name);
      const relative = prefix + entry.name;
      if (entry.isDirectory()) walk(file, relative + '/');
      else if (entry.isFile() && MEDIA.test(entry.name)) refs.push('/' + relative);
      else excludedFiles++;
    }
  }
  if (fs.lstatSync(root).isSymbolicLink()) throw safeError('symlink-asset-directory');
  walk(root, '');
  return { status: 'captured', rows: captureAssets(refs, root, key, false), excludedFiles };
}

async function capture({ contentFile, publicRoot, repoRoot, client, key, fileRoots = {} }) {
  validKey(key);
  assert.ok(Object.keys(fileRoots).every(id => ['downloads', 'mediaPosters'].includes(id)), 'Unknown file source');
  if (!fs.readFileSync(path.join(repoRoot, 'lib', 'builtInAssetAliases.js'))
    .equals(fs.readFileSync(path.join(__dirname, 'builtInAssetAliases.js')))) {
    throw safeError('asset-alias-contract-differs');
  }
  let bytes, content;
  try { bytes = fs.readFileSync(contentFile); content = JSON.parse(bytes); }
  catch { throw safeError('content-json'); }
  const map = mapSurfaces(content);
  const values = [content, ...content.sections.map(section => navigationImages.imageFor(section))];
  const ids = sourceIds(map);
  const observed = {};
  const sources = await collectDatabase(client, ids, key, values, observed);
  map.configuredViews = configuredViews(content, observed.selection);
  for (const id of ids) {
    if (sources[id]) continue;
    const spec = SOURCES[id];
    if (spec.type === 'assets') {
      sources[id] = { status: 'captured', rows: captureAssets(values, publicRoot, key) };
    } else if (spec.type === 'asset-directory') {
      sources[id] = fileRoots[id] ? captureDirectory(fileRoots[id], key)
        : { status: 'unavailable', reason: 'file-root-not-supplied' };
    } else if (spec.type === 'files') {
      sources[id] = { status: 'captured', rows: captureFiles(repoRoot, key) };
    } else {
      sources[id] = { status: 'unavailable', reason: spec.reason };
    }
  }
  if (!fs.readFileSync(contentFile).equals(bytes)) throw safeError('content-changed-during-read');
  const { sections, hero, seo, ...rest } = content;
  const unsigned = {
    format: FORMAT, map,
    toolFingerprint: mac(key, ['siteSurfaceSources.js', 'siteSurfaceSnapshot.js', 'builtInAssetAliases.js']
      .map(file => fs.readFileSync(path.join(__dirname, file), 'utf8'))),
    consistency: 'database-repeatable-read; files-observed-not-atomic-with-database',
    content: {
      sections: sections.map(section => ({ id: section.id, fields: objectFields(section.id, section, key) })),
      hero: objectFields('hero', { present: Object.hasOwn(content, 'hero'), value: hero ?? null }, key),
      seo: objectFields('seo', { present: Object.hasOwn(content, 'seo'), value: seo ?? null }, key),
      document: objectFields('document', rest, key),
    },
    sources,
  };
  return { ...unsigned, authentication: mac(key, unsigned) };
}

function verify(snapshot, key) {
  validKey(key);
  assert.ok(snapshot && snapshot.format === FORMAT && HASH.test(snapshot.authentication), 'Invalid surface snapshot');
  const { authentication, ...unsigned } = snapshot;
  assert.ok(crypto.timingSafeEqual(Buffer.from(authentication, 'hex'), Buffer.from(mac(key, unsigned), 'hex')),
    'Surface snapshot authentication failed');
  assert.deepEqual(Object.keys(snapshot.sources).sort(), sourceIds(snapshot.map), 'Surface source inventory differs');
  assert.deepEqual(snapshot.map.sources, SOURCES, 'Surface source contract differs');
}

function changedFields(before = {}, after = {}) {
  return [...new Set([...Object.keys(before), ...Object.keys(after)])].sort()
    .filter(field => before[field] !== after[field]);
}

function compareRows(before, after) {
  const left = new Map(before.map(row => [row.identity || row.id, row]));
  const right = new Map(after.map(row => [row.identity || row.id, row]));
  const changes = [];
  for (const id of new Set([...left.keys(), ...right.keys()])) {
    const a = left.get(id), b = right.get(id);
    if (!a || !b) changes.push({ change: a ? 'removed' : 'added' });
    else {
      const fields = changedFields(a.fields || a, b.fields || b);
      if (fields.length) changes.push({ change: 'modified', fields });
    }
  }
  return changes;
}

function compareSurfaces(before, after, key) {
  verify(before, key); verify(after, key);
  assert.equal(after.toolFingerprint, before.toolFingerprint, 'Surface capture tool differs');
  const differences = [];
  const unavailable = [];
  const add = (source, changes) => { if (changes.length) differences.push({ source, changes }); };
  add('content.sections', compareRows(before.content.sections, after.content.sections));
  for (const component of ['hero', 'seo', 'document']) {
    const fields = changedFields(before.content[component], after.content[component]);
    if (fields.length) add(`content.${component}`, [{ change: 'modified', fields }]);
  }
  if (JSON.stringify(canonical(before.map.rows)) !== JSON.stringify(canonical(after.map.rows))) {
    add('surface-membership', [{ change: 'modified' }]);
  }
  for (const id of new Set([...Object.keys(before.sources), ...Object.keys(after.sources)])) {
    const a = before.sources[id], b = after.sources[id];
    if (!a || !b) {
      add(id, [{ change: a ? 'removed-source' : 'added-source' }]);
    } else if (a.status !== 'captured' || b.status !== 'captured') {
      unavailable.push({ source: id, before: a.reason || a.status, after: b.reason || b.status });
    } else {
      add(id, compareRows(a.rows, b.rows));
      if (['assets', 'asset-directory'].includes(SOURCES[id].type)) {
        const missing = [...a.rows, ...b.rows].filter(row => row.status !== 'captured');
        if (missing.length) unavailable.push({ source: id, affectedObservations: missing.length,
          reasons: [...new Set(missing.map(row => row.reason))].sort() });
        if (a.excludedFiles || b.excludedFiles) unavailable.push({ source: id,
          reason: 'non-media-files-not-read', before: a.excludedFiles || 0, after: b.excludedFiles || 0 });
      }
    }
  }
  const counts = { before: before.map.counts, after: after.map.counts };
  const publicView = view => Object.fromEntries(Object.entries(view).filter(([field]) => field !== 'ids'));
  const unmapped = [...before.map.rows, ...after.map.rows].filter(row => row.unsupported.length).length;
  const sectionBefore = new Map(before.content.sections.map(row => [row.id, row.fields]));
  const sectionAfter = new Map(after.content.sections.map(row => [row.id, row.fields]));
  const surfaces = after.map.rows.map((row, index) => ({
    surface: index + 1,
    kind: row.kind,
    storedRecords: row.members.length,
    configurationChanged: row.members.some(id => !sectionBefore.has(id) || !sectionAfter.has(id)
      || changedFields(sectionBefore.get(id), sectionAfter.get(id)).length > 0),
    changedSources: differences.filter(diff => row.sources.includes(diff.source)).map(diff => diff.source),
    unavailableSources: unavailable.filter(entry => row.sources.includes(entry.source)).map(entry => entry.source),
  }));
  const measured = source => {
    if (!source) return { status: 'not-required', observations: null };
    if (source.status !== 'captured') return { status: source.status, observations: null };
    const unavailableObservations = source.rows.filter(row => row.status && row.status !== 'captured').length;
    return { status: unavailableObservations || source.excludedFiles ? 'partial' : 'captured',
      observations: source.rows.length, capturedObservations: source.rows.length - unavailableObservations,
      unavailableObservations,
      ...(source.excludedFiles === undefined ? {} : { excludedFiles: source.excludedFiles }) };
  };
  const sourceCoverage = [...new Set([...Object.keys(before.sources), ...Object.keys(after.sources)])].sort()
    .map(id => ({ source: id, type: SOURCES[id].type,
      before: measured(before.sources[id]), after: measured(after.sources[id]) }));
  const missingCapture = unavailable.some(entry => ['table', 'setting', 'assets', 'asset-directory', 'files']
    .includes(SOURCES[entry.source].type));
  return {
    format: 'athena-site-surface-comparison-v1',
    status: differences.length ? 'different' : 'incomplete',
    capturedDataMatches: differences.length ? false : missingCapture ? null : true,
    g7Accepted: false,
    counts,
    configuredViews: { before: publicView(before.map.configuredViews), after: publicView(after.map.configuredViews) },
    sourceCoverage,
    membership: { before: before.map.membership, after: after.map.membership, unmappedObservations: unmapped },
    surfaces, differences: differences.map(diff => diff.source.startsWith('content.')
      ? { ...diff, changes: diff.changes.map(change => change.fields ? { ...change,
        fields: [...new Set(change.fields.map(field => PUBLIC_CONTENT_FIELDS.has(field) ? field : 'unrecognized-field'))] } : change) }
      : diff), unavailable,
    limitations: ['requested-16-identities-not-established', 'no-owner-field-exceptions-applied',
      'files-and-database-not-atomic', 'external-and-excluded-sources-not-compared'],
  };
}

module.exports = { capture, compareSurfaces, projectionSql, fingerprintRows, captureAssets, assetReferences };
