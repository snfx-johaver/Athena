'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');

const FORMAT = 'athena-site-section-projection-v1';
const FIELDS = new Set([
  'label', 'visible', 'authOnly', 'sortOrder', 'template', 'title', 'body',
  'email', 'socials', 'links', 'photo', 'photoAlt', 'roles', 'company', 'navImage',
]);

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])]));
  }
  return value;
}

function mac(key, value) {
  return crypto.createHmac('sha256', key).update(JSON.stringify(canonical(value))).digest('hex');
}

function validKey(key) {
  assert.ok(Buffer.isBuffer(key) && key.length === 32, 'Key must be exactly 32 raw bytes');
}

function manifestSpec(manifest) {
  assert.ok(manifest && typeof manifest === 'object' && !Array.isArray(manifest), 'Invalid manifest');
  const complete = Object.hasOwn(manifest, 'complete');
  assert.deepEqual(Object.keys(manifest).sort(), complete
    ? ['complete', 'expectedSections', 'expectedSourceSections', 'sections']
    : ['expectedSections', 'expectedSourceSections', 'sections']);
  if (complete) assert.equal(manifest.complete, true, 'Complete coverage must be true');
  const { expectedSections, expectedSourceSections, sections } = manifest;
  assert.ok(Number.isSafeInteger(expectedSections) && expectedSections > 0, 'Invalid selected section count');
  assert.ok(Number.isSafeInteger(expectedSourceSections) && expectedSourceSections >= expectedSections, 'Invalid source section count');
  if (complete) assert.equal(expectedSections, expectedSourceSections, 'Complete coverage requires all sections');
  assert.ok(Array.isArray(sections) && sections.length === expectedSections, 'Selected section count mismatch');
  const ids = new Set();
  const selected = sections.map(section => {
    assert.ok(section && typeof section === 'object' && !Array.isArray(section), 'Invalid manifest section');
    assert.deepEqual(Object.keys(section).sort(), ['fields', 'id']);
    assert.ok(typeof section.id === 'string' && /^[a-zA-Z0-9_-]{1,120}$/.test(section.id), 'Invalid section ID');
    assert.ok(!ids.has(section.id), 'Duplicate manifest section ID');
    ids.add(section.id);
    assert.ok(Array.isArray(section.fields) && section.fields.length > 0, 'Section projection must not be empty');
    assert.ok(section.fields.every(field => typeof field === 'string' && FIELDS.has(field)), 'Unknown projection field');
    assert.equal(new Set(section.fields).size, section.fields.length, 'Duplicate projection field');
    if (complete) assert.equal(section.fields.length, FIELDS.size, 'Complete coverage requires all fields');
    return { id: section.id, fields: [...section.fields].sort() };
  });
  selected.sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  return { ...(complete ? { complete: true } : {}), expectedSections, expectedSourceSections, sections: selected };
}

function snapshot(content, manifest, key) {
  validKey(key);
  const spec = manifestSpec(manifest);
  assert.ok(content && typeof content === 'object' && Array.isArray(content.sections), 'Invalid content sections');
  assert.equal(content.sections.length, spec.expectedSourceSections, 'Source section count mismatch');
  const source = new Map();
  for (const section of content.sections) {
    assert.ok(section && typeof section === 'object' && !Array.isArray(section) &&
      typeof section.id === 'string' && section.id.length > 0, 'Invalid source section');
    assert.ok(!source.has(section.id), 'Duplicate source section ID');
    if (spec.complete) {
      assert.ok(Object.keys(section).every(field => field === 'id' || FIELDS.has(field)),
        'Unknown source section field in complete coverage');
    }
    source.set(section.id, section);
  }
  const rows = spec.sections.map(({ id, fields }) => {
    assert.ok(source.has(id), 'Selected section is missing');
    const section = source.get(id);
    const projection = fields.map(field => Object.hasOwn(section, field)
      ? [field, true, section[field]]
      : [field, false]);
    return { id, fingerprint: mac(key, { domain: FORMAT, id, projection }) };
  });
  const unsigned = { format: FORMAT, manifest: spec, rows };
  return { ...unsigned, authentication: mac(key, unsigned) };
}

function verify(snapshotValue, key) {
  validKey(key);
  assert.ok(snapshotValue && typeof snapshotValue === 'object' && !Array.isArray(snapshotValue), 'Invalid snapshot');
  assert.deepEqual(Object.keys(snapshotValue).sort(), ['authentication', 'format', 'manifest', 'rows']);
  assert.equal(snapshotValue.format, FORMAT, 'Unsupported snapshot format');
  const spec = manifestSpec(snapshotValue.manifest);
  assert.deepEqual(snapshotValue.manifest, spec, 'Snapshot manifest is not canonical');
  assert.ok(Array.isArray(snapshotValue.rows) && snapshotValue.rows.length === spec.expectedSections, 'Snapshot count mismatch');
  snapshotValue.rows.forEach((row, i) => {
    assert.ok(row && typeof row === 'object' && !Array.isArray(row), 'Invalid snapshot row');
    assert.deepEqual(Object.keys(row).sort(), ['fingerprint', 'id']);
    assert.equal(row.id, spec.sections[i].id, 'Snapshot identity mismatch');
    assert.match(row.fingerprint, /^[a-f0-9]{64}$/, 'Invalid fingerprint');
  });
  assert.match(snapshotValue.authentication, /^[a-f0-9]{64}$/, 'Invalid snapshot authentication');
  const { authentication, ...unsigned } = snapshotValue;
  assert.ok(crypto.timingSafeEqual(Buffer.from(authentication, 'hex'), Buffer.from(mac(key, unsigned), 'hex')),
    'Snapshot authentication failed');
}

function compare(before, after, key) {
  verify(before, key);
  verify(after, key);
  assert.deepEqual(after.manifest, before.manifest, 'Snapshot manifests differ');
  return before.rows.filter((row, index) => row.fingerprint !== after.rows[index].fingerprint).map(row => row.id);
}

function readJson(path, label) {
  let text;
  try { text = fs.readFileSync(path, 'utf8'); } catch { throw new Error(`Cannot read ${label}`); }
  try { return JSON.parse(text); } catch { throw new Error(`Invalid JSON in ${label}`); }
}

function main(args) {
  const [mode, ...files] = args;
  if ((mode !== 'snapshot' || files.length !== 4) && (mode !== 'compare' || files.length !== 3)) {
    throw new Error('Usage: snapshot CONTENT MANIFEST KEY OUTPUT | compare BEFORE AFTER KEY');
  }
  if (mode === 'snapshot') {
    const [contentFile, manifestFile, keyFile, output] = files;
    const result = snapshot(readJson(contentFile, 'content'), readJson(manifestFile, 'manifest'), fs.readFileSync(keyFile));
    fs.writeFileSync(output, JSON.stringify(result, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
    console.log(`Captured ${result.rows.length} selected section projections; no raw content exported.`);
  } else {
    const [beforeFile, afterFile, keyFile] = files;
    const changed = compare(readJson(beforeFile, 'before snapshot'), readJson(afterFile, 'after snapshot'), fs.readFileSync(keyFile));
    if (changed.length) {
      console.error(`Changed selected sections: ${changed.join(', ')}`);
      process.exitCode = 1;
    } else {
      console.log('PASS: selected section projections match; other data was not compared.');
    }
  }
}

if (require.main === module) {
  try { main(process.argv.slice(2)); } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}

module.exports = { snapshot, compare, canonical, mac, validKey };
