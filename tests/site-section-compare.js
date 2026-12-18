'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { test } = require('node:test');
const { snapshot, compare } = require('../scripts/compare-site-sections');
const { mapSections } = require('../scripts/map-site-section-sources');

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

test('complete coverage requires every section and every known field', () => {
  const content = makeContent();
  for (const section of content.sections) delete section.unapproved;
  const fields = [
    'label', 'visible', 'authOnly', 'sortOrder', 'template', 'title', 'body',
    'email', 'socials', 'links', 'photo', 'photoAlt', 'roles', 'company', 'navImage',
  ];
  const manifest = {
    complete: true, expectedSections: 19, expectedSourceSections: 19,
    sections: content.sections.map(({ id }) => ({ id, fields })),
  };
  const before = snapshot(content, manifest, key);
  assert.deepEqual(compare(before, snapshot(content, manifest, key), key), []);
  content.sections[18].visible = false;
  assert.deepEqual(compare(before, snapshot(content, manifest, key), key), ['section-18']);
  const incomplete = structuredClone(manifest);
  incomplete.sections[0].fields.pop();
  assert.throws(() => snapshot(content, incomplete, key), /all fields/);
  const fewer = structuredClone(manifest);
  fewer.expectedSections = 18;
  fewer.sections.pop();
  assert.throws(() => snapshot(content, fewer, key), /all sections/);
  content.sections[0].unapproved = 'not silently excluded';
  assert.throws(() => snapshot(content, manifest, key), /Unknown source section field/);
  assert.throws(() => snapshot(content, { ...manifest, complete: false }, key), /must be true/);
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

test('source inventory maps actual groups without inventing sixteen identities', () => {
  const content = { sections: [
    { id: 'blog', template: 'builtin', body: 'private fixture' },
    { id: 'page-1', template: 'heart', email: 'private fixture' },
    { id: 'page-2', template: 'communication-contacts' },
    { id: 'page-3', template: 'unknown' },
  ] };
  const report = mapSections(content);
  assert.equal(report.status, 'unmapped-renderer');
  assert.equal(report.membership, 'requested-count-not-established');
  assert.deepEqual(report.counts, { storedRecords: 4, pageGroups: 4, groupedRecords: 0, requestedPageGroups: 16 });
  assert.ok(report.rows[0].sources.includes('blog'));
  assert.ok(report.rows[1].sources.includes('home'));
  assert.ok(report.rows[2].sources.includes('corpusMessages'));
  assert.ok(report.rows[3].unsupported.includes('unrecognized-section-renderer'));
  assert.deepEqual(report.rows.slice(0, 3).map(row => row.unsupported), [[], [], []]);
  assert.ok(!JSON.stringify(report).includes('private fixture'));
  assert.equal(mapSections({ sections: [{ id: 'page', template: '' }] }).rows[0].kind, 'editable');
  assert.throws(() => mapSections({ sections: [content.sections[0], content.sections[0]] }), /Duplicate/);
  assert.throws(() => mapSections({ sections: [{ id: 'ok', template: {} }] }), /Invalid section template/);
  assert.throws(() => mapSections({}), /Invalid content sections/);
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
    const mapper = path.join(__dirname, '..', 'scripts', 'map-site-section-sources.js');
    const map = spawnSync(process.execPath, [mapper, path.join(dir, 'content.json'), path.join(dir, 'map.json')],
      { encoding: 'utf8' });
    assert.equal(map.status, 1, 'incomplete inventory must not pass a release gate');
    assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'map.json'))).status, 'mapped');
    assert.ok(!map.stdout.includes('Private fixture'));
    const overwrite = spawnSync(process.execPath, [mapper, path.join(dir, 'content.json'), path.join(dir, 'map.json')],
      { encoding: 'utf8' });
    assert.equal(overwrite.status, 1);
    assert.match(overwrite.stderr, /Cannot create source inventory output/);
    assert.ok(!overwrite.stderr.includes(dir));
  } finally {
    fs.rmSync(dir, { recursive: true });
  }
});

const { SOURCES, configuredViews } = require('../lib/siteSurfaceSources');
const { capture, compareSurfaces, projectionSql, fingerprintRows, captureAssets } = require('../lib/siteSurfaceSnapshot');

function databaseFixture(overrides = {}) {
  const calls = [];
  return {
    calls,
    async query(text, values) {
      calls.push({ text, values });
      if (text.startsWith('SELECT to_regclass')) return { rows: [{ present: !overrides.missingRelation }] };
      if (!text.startsWith('SELECT')) return { rows: [] };
      const entry = Object.entries(SOURCES).find(([, source]) =>
        ['table', 'setting'].includes(source.type) && projectionSql(Object.keys(SOURCES)
          .find(id => SOURCES[id] === source)).text === text
          && (source.type !== 'setting' || source.key === values[1]));
      assert.ok(entry, 'fixture must recognize actual projection query');
      const [id, source] = entry;
      if (Object.hasOwn(overrides, id)) return { rows: overrides[id] };
      if (source.type === 'setting') return { rows: [{ value: id === 'modules'
        ? { version: 1, modules: {} } : { fixture: id } }] };
      return { rows: [] };
    },
  };
}

test('communication grouping follows shared renderer including hidden and absent children', () => {
  const content = { sections: [
    { id: 'one', template: 'communication', visible: true },
    { id: 'two', template: 'communication-calendar', visible: false },
    { id: 'three', template: 'communication-contacts', visible: true },
    { id: 'four', template: 'gallery', visible: false },
  ] };
  const report = mapSections(content);
  assert.equal(report.counts.pageGroups, 2);
  assert.deepEqual(report.rows[0].members, ['one', 'three', 'two'], 'hidden saved children are preserved too');
  assert.equal(report.rows[0].views.length, 7, 'renderer supplies all seven child views');
  assert.equal(report.rows[0].views.find(view => view.template === 'communication-history').storedId, null);
  assert.deepEqual(report.rows[1].members, ['four']);
  assert.deepEqual(report.rows[0].modules, ['communication']);
  assert.deepEqual(report.documentComponents.map(row => row.id), ['hero', 'seo', 'document']);
  const moduleSelection = enabled => ({ version: 1, modules: { communication: { installed: true, enabled } } });
  assert.equal(configuredViews(content, moduleSelection(false)).moduleFilteredPageGroups, 1);
  assert.equal(configuredViews(content, moduleSelection(true)).moduleFilteredPageGroups, 2);
  assert.equal(configuredViews(content).status, 'module-selection-unavailable');
  content.sections.shift();
  assert.equal(mapSections(content).counts.pageGroups, 3, 'children stand alone without a parent');
});

test('positive SQL projections never request credential stores or opaque provider payloads', () => {
  for (const [id, source] of Object.entries(SOURCES)) {
    if (!['table', 'setting'].includes(source.type)) continue;
    const query = projectionSql(id);
    assert.doesNotMatch(query.text, /SELECT \*|access_token|refresh_token|token_expires|retrieval_reference|provenance|ciphertext/);
    if (source.type === 'setting') {
      assert.notEqual(query.values[0], 'secrets');
      assert.notEqual(query.values[1], 'settings');
      assert.notEqual(query.values[1], 'communicationAccounts');
    }
  }
  assert.match(projectionSql('blog').text, /metadata->'gallery'/);
  assert.doesNotMatch(projectionSql('blog').text, /"metadata",/);
  const make = time => [{ slug: 'fixture', ...Object.fromEntries(SOURCES.shortLinks.columns
    .filter(field => field !== 'slug').map(field => [field, field === 'updated_at' ? time : null])) }];
  const before = fingerprintRows('shortLinks', make(new Date('2026-01-01')), key);
  const after = fingerprintRows('shortLinks', make(new Date('2026-01-02')), key);
  assert.notDeepEqual(before, after, 'Date values must not canonicalize to empty objects');
  assert.throws(() => fingerprintRows('shortLinks', [...make(null), ...make(null)], key), /Duplicate/);
  assert.throws(() => fingerprintRows('shortLinks', [{ slug: 'fixture' }], key), /fields differ/);
});

test('surface export compares DB rows, document fields and asset bytes without raw output', async () => {
  const root = path.join(__dirname, '..', '.tmp');
  fs.mkdirSync(root, { recursive: true });
  const dir = fs.mkdtempSync(path.join(root, 'surface-compare-'));
  try {
    fs.mkdirSync(path.join(dir, 'uploads'));
    const asset = path.join(dir, 'uploads', 'fixture.png');
    fs.writeFileSync(asset, 'first bytes');
    const contentFile = path.join(dir, 'content.json');
    const content = { hero: { title: 'Private hero' }, seo: { title: 'Private SEO' },
      sections: [{ id: 'blog', template: 'builtin', body: '<img src="/uploads/fixture.png">' }] };
    const write = () => fs.writeFileSync(contentFile, JSON.stringify(content));
    write();
    const makePost = title => Object.fromEntries([...SOURCES.blog.columns,
      ...Object.entries(SOURCES.blog.jsonFields).flatMap(([column, fields]) => fields.map(field => `${column}.${field}`))]
      .map(field => [field, field === 'id' ? 'private-post-identity' : field === 'title' ? title : null]));
    const take = client => capture({ contentFile, publicRoot: dir, repoRoot: path.join(__dirname, '..'), client, key });
    const client = databaseFixture({ blog: [makePost('Private post')] });
    const before = await take(client);
    assert.equal(client.calls[0].text, 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    assert.equal(client.calls.at(-1).text, 'COMMIT');
    assert.doesNotMatch(JSON.stringify(before), /Private hero|Private SEO|Private post|private-post-identity|first bytes/);
    const equal = compareSurfaces(before, await take(databaseFixture({ blog: [makePost('Private post')] })), key);
    assert.equal(equal.capturedDataMatches, true);
    assert.equal(equal.g7Accepted, false);
    assert.equal(equal.status, 'incomplete');
    assert.ok(equal.unavailable.some(source => source.source === 'blogMetadata'));
    assert.equal(equal.sourceCoverage.find(source => source.source === 'blog').before.observations, 1);
    const changedDb = compareSurfaces(before, await take(databaseFixture({ blog: [makePost('Changed private post')] })), key);
    assert.deepEqual(changedDb.differences.find(diff => diff.source === 'blog').changes,
      [{ change: 'modified', fields: ['title'] }]);
    assert.deepEqual(changedDb.surfaces[0].changedSources, ['blog']);
    const removed = compareSurfaces(before, await take(databaseFixture()), key);
    assert.deepEqual(removed.differences.find(diff => diff.source === 'blog').changes, [{ change: 'removed' }]);
    const missing = compareSurfaces(before, await take(databaseFixture({ missingRelation: true })), key);
    assert.ok(missing.unavailable.some(source => source.source === 'blog' && source.after === 'missing-relation'));
    assert.equal(missing.capturedDataMatches, null, 'unavailable measurable data must not report a match');
    fs.writeFileSync(asset, 'other bytes');
    content.hero.title = 'Changed hero';
    content.seo.title = 'Changed SEO';
    write();
    const changed = compareSurfaces(before, await take(databaseFixture()), key);
    assert.deepEqual(changed.differences.map(diff => diff.source).sort(), ['assets', 'blog', 'content.hero', 'content.seo']);
    assert.doesNotMatch(JSON.stringify(changed), /Private|fixture.png|private-post-identity/);
    const cli = path.join(__dirname, '..', 'scripts', 'compare-site-surfaces.js');
    fs.writeFileSync(path.join(dir, 'before'), JSON.stringify(before));
    fs.writeFileSync(path.join(dir, 'after'), JSON.stringify(await take(databaseFixture())));
    fs.writeFileSync(path.join(dir, 'key'), key);
    const invoke = output => spawnSync(process.execPath, [cli, 'compare', ...['before', 'after', 'key', output]
      .map(file => path.join(dir, file))], { encoding: 'utf8' });
    const compared = invoke('report');
    assert.equal(compared.status, 1, 'differences/incomplete G7 must never pass a shell gate');
    assert.equal(compared.stderr, '', 'nonzero comparison must still produce its explicit difference report');
    assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'report'))).g7Accepted, false);
    assert.doesNotMatch(compared.stdout, /private-post-identity|fixture.png|Private/);
    assert.equal(invoke('report').status, 1, 'report overwrite must fail');
    content['private-field-name-canary'] = 'private value';
    write();
    const redacted = compareSurfaces(before, await take(databaseFixture()), key);
    assert.doesNotMatch(JSON.stringify(redacted), /private-field-name-canary|private value/);
    assert.ok(redacted.differences.find(diff => diff.source === 'content.document').changes[0].fields.includes('unrecognized-field'));
    const tampered = structuredClone(before);
    tampered.sources.blog.rows = [];
    assert.throws(() => compareSurfaces(before, tampered, key), /authentication failed/);
    assert.throws(() => compareSurfaces(before, before, Buffer.alloc(32, 9)), /authentication failed/);
    fs.unlinkSync(asset);
    const missingAsset = captureAssets(['/uploads/fixture.png'], dir, key);
    assert.equal(missingAsset[0].reason, 'missing-local-asset');
    const assetCoverage = compareSurfaces(before, await take(databaseFixture()), key).sourceCoverage.find(source => source.source === 'assets');
    assert.equal(assetCoverage.after.status, 'partial');
    assert.equal(assetCoverage.after.capturedObservations, 0);
    assert.equal(assetCoverage.after.unavailableObservations, 1);
    assert.throws(() => captureAssets(['<img src="/uploads/../content.json">'], dir, key), /unsafe-asset-path/);
    assert.equal(captureAssets(['https://example.test/a.png'], dir, key)[0].reason, 'external-reference-bytes-not-fetched');
    const differentRepo = path.join(dir, 'other-repo', 'lib');
    fs.mkdirSync(differentRepo, { recursive: true });
    fs.writeFileSync(path.join(differentRepo, 'builtInAssetAliases.js'), 'different alias contract');
    await assert.rejects(() => capture({ contentFile, publicRoot: dir, repoRoot: path.dirname(differentRepo),
      client: databaseFixture(), key }), /asset-alias-contract-differs/);
  } finally { fs.rmSync(dir, { recursive: true }); }
});

test('asset aliases use target bytes and embedded data is distinct from unfetched external references', async () => {
  const root = path.join(__dirname, '..', '.tmp');
  fs.mkdirSync(root, { recursive: true });
  const dir = fs.mkdtempSync(path.join(root, 'surface-alias-'));
  try {
    const agents = path.join(dir, 'images', 'agents');
    fs.mkdirSync(agents, { recursive: true });
    const alias = '/images/agents/grid-tag.png';
    const target = path.join(agents, 'grid.png');
    const literal = path.join(agents, 'grid-tag.png');
    fs.writeFileSync(literal, 'not served');
    assert.equal(captureAssets([alias], dir, key)[0].reason, 'missing-local-asset',
      'a literal alias file must not hide a missing target');
    const contentFile = path.join(dir, 'content.json');
    fs.writeFileSync(contentFile, JSON.stringify({ sections: [{ id: 'grid', template: 'architecture' }] }));
    const missing = await capture({ contentFile, publicRoot: dir, repoRoot: path.join(__dirname, '..'),
      client: databaseFixture(), key });
    const missingReport = compareSurfaces(missing, missing, key);
    assert.equal(missingReport.capturedDataMatches, null);
    assert.ok(missingReport.unavailable.some(source => source.source === 'assets'));
    assert.equal(missingReport.g7Accepted, false);
    fs.writeFileSync(target, 'first target');
    const before = captureAssets([alias], dir, key)[0];
    assert.equal(before.status, 'captured');
    fs.writeFileSync(literal, 'still not served');
    assert.deepEqual(captureAssets([alias], dir, key)[0], before);
    fs.writeFileSync(target, 'changed target');
    assert.notEqual(captureAssets([alias], dir, key)[0].fingerprint, before.fingerprint);
    const base64 = captureAssets(['<img src="data:image/png;base64,AP8=">'], dir, key)[0];
    const encoded = captureAssets(['data:image/png,%00%FF'], dir, key)[0];
    assert.equal(base64.status, 'captured');
    assert.equal(base64.bytes, 2);
    assert.equal(base64.fingerprint, encoded.fingerprint);
    assert.notEqual(base64.fingerprint, captureAssets(['data:image/png;base64,AQA='], dir, key)[0].fingerprint);
    assert.equal(captureAssets(['data:image/png;base64,AP8'], dir, key)[0].fingerprint, base64.fingerprint);
    const srcset = captureAssets(['<img srcset="data:image/png;base64,AP8= 1x, /images/agents/grid-tag.png 2x">'], dir, key);
    assert.equal(srcset.length, 2);
    assert.equal(srcset.find(row => row.bytes === 2).fingerprint, base64.fingerprint);
    assert.throws(() => captureAssets(['data:image/png;base64,%%%'], dir, key), /invalid-embedded-asset/);
    const remote = captureAssets(['https://example.test/image.png'], dir, key)[0];
    assert.equal(remote.reason, 'external-reference-bytes-not-fetched');
    assert.notEqual(remote.identity, captureAssets(['https://example.test/other.png'], dir, key)[0].identity);
    const take = () => capture({ contentFile, publicRoot: dir, repoRoot: path.join(__dirname, '..'),
      client: databaseFixture(), key });
    const writeReference = url => fs.writeFileSync(contentFile, JSON.stringify({
      sections: [{ id: 'grid', template: 'architecture', body: `<img src="${url}">` }],
    }));
    writeReference('https://example.test/image.png');
    const externalBefore = await take();
    const sameReference = compareSurfaces(externalBefore, await take(), key);
    assert.equal(sameReference.capturedDataMatches, null, 'unchanged remote URL is not equal remote bytes');
    assert.equal(sameReference.differences.some(diff => diff.source === 'assets'), false);
    writeReference('https://example.test/other.png');
    const changedReference = compareSurfaces(externalBefore, await take(), key);
    assert.deepEqual(changedReference.differences.find(diff => diff.source === 'assets').changes
      .map(change => change.change).sort(), ['added', 'removed']);
  } finally { fs.rmSync(dir, { recursive: true }); }
});

test('optional media directories preserve bytes but never read non-media settings', async () => {
  const root = path.join(__dirname, '..', '.tmp');
  fs.mkdirSync(root, { recursive: true });
  const dir = fs.mkdtempSync(path.join(root, 'surface-file-roots-'));
  try {
    const contentFile = path.join(dir, 'content.json');
    fs.writeFileSync(contentFile, JSON.stringify({ sections: [{ id: 'tubeqr', template: 'builtin' }] }));
    const downloads = path.join(dir, 'downloads');
    fs.mkdirSync(downloads);
    fs.writeFileSync(path.join(downloads, 'fixture.mp4'), 'private media bytes');
    fs.writeFileSync(path.join(downloads, 'settings.json'), 'credential-canary-do-not-read');
    const take = fileRoots => capture({ contentFile, publicRoot: dir, repoRoot: path.join(__dirname, '..'),
      client: databaseFixture(), key, fileRoots });
    const absent = await take({});
    assert.equal(absent.sources.downloads.reason, 'file-root-not-supplied');
    const before = await take({ downloads });
    assert.equal(before.sources.downloads.rows.length, 1);
    assert.equal(before.sources.downloads.excludedFiles, 1);
    assert.doesNotMatch(JSON.stringify(before), /private media bytes|credential-canary/);
    fs.writeFileSync(path.join(downloads, 'fixture.mp4'), 'modified private media bytes');
    const report = compareSurfaces(before, await take({ downloads }), key);
    assert.deepEqual(report.differences.find(diff => diff.source === 'downloads').changes[0].fields, ['bytes', 'fingerprint']);
    assert.ok(report.unavailable.some(source => source.source === 'downloads' && source.reason === 'non-media-files-not-read'));
    assert.equal(report.sourceCoverage.find(source => source.source === 'downloads').before.status, 'partial');
    await assert.rejects(() => take({ secrets: dir }), /Unknown file source/);
  } finally { fs.rmSync(dir, { recursive: true }); }
});

test('large dependent sources do not overflow the function argument limit', async () => {
  const root = path.join(__dirname, '..', '.tmp');
  fs.mkdirSync(root, { recursive: true });
  const dir = fs.mkdtempSync(path.join(root, 'surface-large-source-'));
  try {
    const contentFile = path.join(dir, 'content.json');
    fs.writeFileSync(contentFile, JSON.stringify({ sections: [{ id: 'command', template: 'command' }] }));
    const rows = Array.from({ length: 130000 }, (_, i) => ({ key: String(i), value: null }));
    const result = await capture({ contentFile, publicRoot: dir, repoRoot: path.join(__dirname, '..'),
      client: databaseFixture({ boardSettings: rows }), key });
    assert.equal(result.sources.boardSettings.rows.length, rows.length);
  } finally { fs.rmSync(dir, { recursive: true }); }
});

test('failed database projections roll back and expose no database error values', async () => {
  const root = path.join(__dirname, '..', '.tmp');
  fs.mkdirSync(root, { recursive: true });
  const dir = fs.mkdtempSync(path.join(root, 'surface-db-failure-'));
  try {
    const contentFile = path.join(dir, 'content.json');
    fs.writeFileSync(contentFile, JSON.stringify({ sections: [{ id: 'blog' }] }));
    const client = databaseFixture();
    const query = client.query.bind(client);
    client.query = async (text, values) => {
      if (text.includes('FROM public."blog_posts"')) throw new Error('private database detail');
      return query(text, values);
    };
    await assert.rejects(() => capture({ contentFile, publicRoot: dir, repoRoot: path.join(__dirname, '..'), client, key }),
      /^Error: Surface capture failed: database-projection:blog:Error$/);
    assert.equal(client.calls.at(-1).text, 'ROLLBACK');
  } finally { fs.rmSync(dir, { recursive: true }); }
});

test('all positive projections execute against disposable PostgreSQL with actual source DDL', async () => {
  const { PGlite } = require('@electric-sql/pglite');
  const { uuid_ossp } = require('@electric-sql/pglite/contrib/uuid_ossp');
  const db = new PGlite({ extensions: { uuid_ossp } });
  try {
    await db.waitReady;
    for (const migration of ['schema.sql', '006_instance_settings.sql', '009_communication_corpus.sql']) {
      await db.exec(fs.readFileSync(path.join(__dirname, '..', 'migrate', migration), 'utf8'));
    }
    const social = fs.readFileSync(path.join(__dirname, '..', 'social', 'db.js'), 'utf8');
    for (const table of ['social_accounts', 'social_posts', 'publish_logs']) {
      const match = social.match(new RegExp(`CREATE TABLE IF NOT EXISTS ${table} \\([\\s\\S]*?\\n    \\)`));
      assert.ok(match, `actual ${table} DDL must be found`);
      await db.exec(match[0]);
    }
    for (const [id, source] of Object.entries(SOURCES)) {
      if (['table', 'setting'].includes(source.type)) {
        const query = projectionSql(id);
        await db.query(query.text, query.values);
      }
    }
    await db.query("INSERT INTO blog_posts(title, metadata) VALUES ('fixture', '{}')");
    const absent = await db.query(projectionSql('blog').text);
    await db.exec("UPDATE blog_posts SET metadata='{\"image\":null}'");
    const explicitNull = await db.query(projectionSql('blog').text);
    assert.notDeepEqual(fingerprintRows('blog', absent.rows, key), fingerprintRows('blog', explicitNull.rows, key),
      'missing and explicit null JSON leaves differ');
    await assert.rejects(db.exec('BEGIN READ ONLY; CREATE TABLE forbidden_write(id integer);'));
    await db.exec('ROLLBACK');
    await db.exec('BEGIN READ ONLY');
    await assert.rejects(db.exec("INSERT INTO frost_agents(key,name) VALUES ('reject','reject')"));
    await db.exec('ROLLBACK');
  } finally { await db.close(); }
});
