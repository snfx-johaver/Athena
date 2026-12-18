'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const communication = require('../public/js/communication/config');

const SECTION_SOURCE = 'content.json:sections[id]';
const MODULE_SOURCE = 'instance_settings:(modules,selection)';
const builtin = {
  about: [],
  blog: ['blog_posts:id,slug'],
  shop: [],
  contact: [],
  infra: ['content.json:sections[id].links'],
  social: ['social_posts:id', 'social_accounts:id (metadata only)'],
  tubeqr: ['short_links:slug'],
};
const selfRendering = {
  command: ['frost_boards:id,slug', 'frost_agents:key', 'athena_board_settings', '/api/frost/boards'],
  forge: ['frost_boards:id,slug', 'frost_agents:key', 'athena_board_settings', '/api/frost/boards'],
  kometa: ['/api/kometa/*', 'external:media providers'],
  heart: ['/api/frost/widgets/home-assistant', 'external:home assistant'],
  architecture: ['/api/architecture/topology', '/api/architecture/status', 'lib/architecture/'],
};
const generic = new Set(['text', 'highlight', 'split', 'cards', 'gallery', 'timeline', 'shop', 'contact']);
const communicationSources = {
  communication: ['/api/frost/boards', '/api/communication/*'],
  'communication-calendar': ['/api/communication/calendar'],
  'communication-todo': ['/api/communication/todo'],
  'communication-messaging': ['/api/communication/messaging'],
  'communication-calls': ['/api/communication/calls/history'],
  'communication-contacts': ['/api/communication/contacts', '/api/communication/corpus'],
  'communication-email': ['/api/communication/mail'],
  'communication-history': ['/api/communication/corpus'],
};

function mapSections(content) {
  assert.ok(content && typeof content === 'object' && !Array.isArray(content)
    && Array.isArray(content.sections), 'Invalid content sections');
  const ids = new Set();
  const rows = content.sections.map(section => {
    assert.ok(section && typeof section === 'object' && !Array.isArray(section)
      && typeof section.id === 'string' && /^[a-zA-Z0-9_-]{1,120}$/.test(section.id),
    'Invalid section identity');
    assert.ok(!ids.has(section.id), 'Duplicate section identity');
    ids.add(section.id);
    assert.ok(section.template === undefined || typeof section.template === 'string'
      && (section.template === '' || /^[a-zA-Z0-9_-]{1,120}$/.test(section.template)),
    'Invalid section template');
    const template = section.template || 'text';
    const sources = [SECTION_SOURCE, MODULE_SOURCE];
    let kind = 'unmapped';
    if (communication.templates.includes(template)) {
      kind = 'communication';
      sources.push(...communicationSources[template]);
    } else if (Object.hasOwn(selfRendering, template)) {
      kind = 'self-rendering';
      sources.push(...selfRendering[template]);
    } else if (Object.hasOwn(builtin, section.id)) {
      kind = 'builtin';
      sources.push(...builtin[section.id]);
    } else if (generic.has(template)) {
      kind = 'editable';
    }
    return {
      id: section.id,
      template,
      kind,
      sources,
      unsupported: [
        ...(kind === 'unmapped' ? ['unrecognized-section-renderer'] : []),
        'complete-surface-dependencies',
        'assets-and-external-state',
        'owner-field-exceptions',
      ],
    };
  });
  return {
    status: 'incomplete',
    unsupported: ['authoritative-16-surface-membership', 'owner-field-exceptions',
      'complete-surface-dependencies', 'hero-and-seo', 'assets-and-external-state'],
    rows,
  };
}

function main(args) {
  assert.equal(args.length, 2, 'Usage: map-site-section-sources CONTENT OUTPUT');
  let content;
  try { content = JSON.parse(fs.readFileSync(args[0], 'utf8')); }
  catch { throw new Error('Cannot read valid content JSON'); }
  const report = mapSections(content);
  try { fs.writeFileSync(args[1], JSON.stringify(report, null, 2) + '\n', { flag: 'wx', mode: 0o600 }); }
  catch { throw new Error('Cannot create source inventory output'); }
  console.log(`Mapped known dependencies for ${report.rows.length} stored records; full G7 coverage is unsupported.`);
  process.exitCode = 1;
}

if (require.main === module) {
  try { main(process.argv.slice(2)); }
  catch (error) { console.error(error.message); process.exitCode = 1; }
}

module.exports = { mapSections };
