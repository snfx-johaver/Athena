'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { test } = require('node:test');
const { snapshot, compare } = require('../scripts/compare-site-sections');

const key = Buffer.alloc(32, 7);
const makeContent = () => ({
  sections: Array.from({ length: 19 }, (_, i) => ({
    id: `section-${i}`, title: `Title ${i}`, body: `Private fixture ${i}`,
    links: [{ name: 'Link', url: 'https://example.test/' }], unapproved: 'excluded fixture',
  })),
});
const makeManifest = () => ({
  expectedSections: 16,
  expectedSourceSections: 19,
  sections: Array.from({ length: 16 }, (_, i) => ({ id: `section-${i}`, fields: ['title', 'body', 'links'] })),
});

test('sixteen selected projections compare without exporting content', () => {
  const content = makeContent();
  const before = snapshot(content, makeManifest(), key);
  assert.equal(before.rows.length, 16);
  assert.ok(!JSON.stringify(before).includes('Private fixture'));
  assert.ok(!JSON.stringify(before).includes('example.test'));
  const reordered = makeContent();
  reordered.sections.reverse();
  reordered.sections.find(section => section.id === 'section-0').links[0] = {
    url: 'https://example.test/', name: 'Link',
  };
  reordered.sections.find(section => section.id === 'section-0').unapproved = 'not compared';
  reordered.sections.find(section => section.id === 'section-18').body = 'not compared';
  assert.deepEqual(compare(before, snapshot(reordered, makeManifest(), key), key), []);
  reordered.sections.find(section => section.id === 'section-3').body = 'changed';
  assert.deepEqual(compare(before, snapshot(reordered, makeManifest(), key), key), ['section-3']);
  reordered.sections.find(section => section.id === 'section-3').body = null;
  const withNull = snapshot(reordered, makeManifest(), key);
  delete reordered.sections.find(section => section.id === 'section-3').body;
  assert.deepEqual(compare(withNull, snapshot(reordered, makeManifest(), key), key), ['section-3']);
});

test('counts, missing or duplicate IDs and invalid projections fail closed', () => {
  const content = makeContent();
  const manifest = makeManifest();
  assert.throws(() => snapshot(content, { ...manifest, expectedSections: 15 }, key), /count mismatch/);
  assert.throws(() => snapshot(content, { ...manifest, expectedSourceSections: 20 }, key), /count mismatch/);
  const missing = makeContent();
  missing.sections[0].id = 'not-selected';
  assert.throws(() => snapshot(missing, manifest, key), /missing/);
  const duplicate = makeContent();
  duplicate.sections[18].id = duplicate.sections[0].id;
  assert.throws(() => snapshot(duplicate, manifest, key), /Duplicate source/);
  const duplicateManifest = makeManifest();
  duplicateManifest.sections[1].id = duplicateManifest.sections[0].id;
  assert.throws(() => snapshot(content, duplicateManifest, key), /Duplicate manifest/);
  const invalidFields = makeManifest();
  invalidFields.sections[0].fields.push('unapproved');
  assert.throws(() => snapshot(content, invalidFields, key), /Unknown projection/);
  assert.throws(() => snapshot(content, manifest, Buffer.alloc(31)), /32 raw bytes/);
});

test('authenticated snapshots reject altered data, different keys and different manifests', () => {
  const original = snapshot(makeContent(), makeManifest(), key);
  const tampered = structuredClone(original);
  tampered.rows[0].fingerprint = '0'.repeat(64);
  assert.throws(() => compare(original, tampered, key), /authentication failed/);
  assert.throws(() => compare(original, original, Buffer.alloc(32, 8)), /authentication failed/);
  const manifest = makeManifest();
  manifest.sections[0].fields = ['title'];
  assert.throws(() => compare(original, snapshot(makeContent(), manifest, key), key), /manifests differ/);
});

test('CLI reports matching and changed projections and refuses overwrite', () => {
  const root = path.join(__dirname, '..', '.tmp');
  fs.mkdirSync(root, { recursive: true });
  const dir = fs.mkdtempSync(path.join(root, 'section-compare-'));
  try {
    const write = (name, value) => fs.writeFileSync(path.join(dir, name), value);
    const content = makeContent();
    write('content.json', JSON.stringify(content));
    write('manifest.json', JSON.stringify(makeManifest()));
    write('key', key);
    const cli = path.join(__dirname, '..', 'scripts', 'compare-site-sections.js');
    const run = (...args) => spawnSync(process.execPath, [cli, ...args.map(arg => path.join(dir, arg))], { encoding: 'utf8' });
    const runMode = (mode, ...args) => spawnSync(process.execPath, [cli, mode, ...args.map(arg => path.join(dir, arg))], { encoding: 'utf8' });
    assert.equal(runMode('snapshot', 'content.json', 'manifest.json', 'key', 'before.json').status, 0);
    assert.equal(runMode('snapshot', 'content.json', 'manifest.json', 'key', 'before.json').status, 1);
    content.sections[5].title = 'changed';
    write('content.json', JSON.stringify(content));
    assert.equal(runMode('snapshot', 'content.json', 'manifest.json', 'key', 'after.json').status, 0);
    const equal = runMode('compare', 'before.json', 'before.json', 'key');
    assert.equal(equal.status, 0);
    assert.match(equal.stdout, /other data was not compared/);
    const changed = runMode('compare', 'before.json', 'after.json', 'key');
    assert.equal(changed.status, 1);
    assert.match(changed.stderr, /section-5/);
    assert.ok(!changed.stderr.includes('changed'));
    write('invalid.json', '{"secret fixture":');
    const invalid = runMode('snapshot', 'invalid.json', 'manifest.json', 'key', 'invalid-output.json');
    assert.equal(invalid.status, 1);
    assert.match(invalid.stderr, /Invalid JSON in content/);
    assert.ok(!invalid.stderr.includes('secret fixture'));
    assert.equal(run('not-a-mode').status, 1);
  } finally {
    fs.rmSync(dir, { recursive: true });
  }
});
