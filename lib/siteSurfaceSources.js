'use strict';

const assert = require('node:assert/strict');
const communication = require('../public/js/communication/config');
const { DEFINITIONS, normalizeSelection } = require('./productModules');

const table = (key, columns, evidence) => ({ type: 'table', key, columns: columns.split(' '), evidence });
const setting = (key, evidence, fields) => ({
  type: 'setting', scope: key === 'selection' ? 'modules' : 'system', key, ...(fields ? { fields } : {}), evidence,
});
const unavailable = (type, evidence, reason) => ({ type, evidence, reason });

// Projections are deliberately positive lists. In particular account metadata,
// provider config, integration settings and credentials are never selected.
const SOURCES = {
  modules: setting('selection', 'lib/productModules.js'),
  identity: setting('identity', 'lib/instancePresentation.js'),
  design: setting('design', 'lib/instancePresentation.js'),
  music: setting('music', 'lib/instancePresentation.js'),
  architecture: setting('architecture', 'lib/architecture/config.js', ['version', 'instance', 'discovery', 'knowledgeDiscovery']),
  blog: table('id', 'id user_id title slug excerpt content published published_at linkedin_url author_id created_at updated_at',
    'migrate/schema.sql; migrate/dal.js'),
  agents: table('key', 'key role_key name tagline accent_color image_url sort_order visible presentation runtimes tools',
    'migrate/schema.sql; server.js:/api/frost/boards'),
  boards: table('id', 'id slug agent_key title summary body_md body_html visibility source_path checksum published_at updated_at presentation history_limit created_at category pinned sort_order synopsis',
    'migrate/schema.sql; server.js:/api/frost/boards'),
  boardSettings: table('key', 'key value', 'migrate/schema.sql; migrate/dal.js:boardSettings'),
  publications: table('id', 'id board_slug received_at', 'migrate/schema.sql:athena_board_publications'),
  boardActions: table('id', 'id board_slug board_checksum item_id item_label runtime agent_key action_type capability authorization_mode requested_by status requested_at not_before expires_at completed_at updated_at',
    'migrate/schema.sql:frost_board_actions'),
  socialPosts: table('id', 'id user_id content media_urls platforms status scheduled_at published_at created_at updated_at',
    'social/db.js'),
  socialAccounts: table('id', 'id user_id provider provider_account_id account_name connected_at updated_at',
    'social/db.js'),
  publishLogs: table('id', 'id post_id platform status provider_post_id attempt_number published_at created_at',
    'social/db.js'),
  shortLinks: table('slug', 'id slug target_url note enabled hit_count last_used_at created_at updated_at created_by',
    'migrate/schema.sql:short_links'),
  corpusSources: table('id', 'id owner account_id source_type provider label implementation implementation_version enabled connected authoritative coverage complete earliest_at latest_at last_success_at created_at updated_at',
    'migrate/009_communication_corpus.sql'),
  corpusConversations: table('id', 'id owner source_id external_id conversation_type title first_at latest_at revision deleted expires_at',
    'migrate/009_communication_corpus.sql'),
  corpusMessages: table('id', 'id owner source_id conversation_id external_id scope direction sender subject body occurred_at revision reply_reference provider_url content_hash deleted deleted_at expires_at disappearing ingested_at synced_at',
    'migrate/009_communication_corpus.sql'),
  corpusParticipants: table(['owner', 'message_id', 'role', 'identity'],
    'owner message_id role identity display_name provider_identity entity_id', 'migrate/009_communication_corpus.sql'),
  corpusAttachments: table(['owner', 'message_id', 'external_id'],
    'owner message_id external_id filename content_type size inline content_hash deleted expires_at',
    'migrate/009_communication_corpus.sql'),
  corpusSync: table(['owner', 'source_id', 'scope'],
    'owner source_id scope schema_version status error_code last_attempt_at last_success_at coverage_start coverage_end complete',
    'migrate/009_communication_corpus.sql'),
  corpusIdentities: table(['owner', 'identity'], 'owner identity entity_id evidence created_at',
    'migrate/009_communication_corpus.sql'),
  assets: { type: 'assets', evidence: 'public/js/app.js; public/utils/navigationImages.js; lib/siteMetadata.js' },
  rendering: { type: 'files', evidence: 'public/index.html; public/js/app.js; public/js/admin.js' },
  mediaFiles: unavailable('excluded', 'server.js:KOMETA_PEOPLE_FILE,KOMETA_JOB_DIR; apps/media-worker',
    'mixed-credential-kometa-config-and-unstructured-job-history-not-read'),
  mediaPosters: { type: 'asset-directory', evidence: 'server.js:KOMETA_SEPARATOR_DIR' },
  contactJournal: unavailable('unavailable-local', 'lib/communicationContacts.js:createContactsJournal',
    'contact-write-journal-requires-separate-safe-projection'),
  downloads: { type: 'asset-directory', evidence: 'apps/tubeqr/router.js:DOWNLOAD_TEMP=bin/downloads' },
  boardPayloads: unavailable('excluded', 'migrate/schema.sql:frost_boards.metadata,athena_board_publications.snapshot,frost_board_actions',
    'unstructured-metadata-publication-bodies-and-action-payloads-not-read'),
  accountSecrets: unavailable('excluded', 'lib/communicationAccounts.js; lib/instanceSettingsPersistence.js; social/db.js',
    'credentials-account-envelopes-and-integration-settings-never-read'),
  corpusPayloads: unavailable('excluded', 'migrate/009_communication_corpus.sql',
    'source-config-metadata-provenance-retrieval-references-and-sync-checkpoints-not-read'),
  blogMetadata: unavailable('excluded', 'migrate/dal.js:blog; migrate/schema.sql:blog_posts.metadata',
    'unstructured-blog-metadata-not-read'),
  socialMetadata: unavailable('excluded', 'social/db.js:social_posts.metadata,social_accounts.metadata,publish_logs.error_message',
    'unstructured-social-metadata-and-provider-errors-not-read'),
  providers: unavailable('external', 'lib/communicationCalendar.js; lib/communicationTodo.js; lib/communicationMail.js; lib/communicationContacts.js',
    'provider-authoritative-calendar-tasks-contacts-mail-not-in-athena-checkpoint'),
  nativeCommunication: unavailable('external', 'lib/communicationMessaging.js; lib/frostCalls.js',
    'native-openclaw-channel-call-history-and-provider-state-not-in-athena-checkpoint'),
  mediaProviders: unavailable('external', 'server.js:/api/kometa/*; lib/productModules.js:media',
    'media-provider-libraries-and-runtime-state-not-in-athena-checkpoint'),
  home: unavailable('external', 'lib/homeAssistantWidget.js; lib/homeAssistantOpenclaw.js',
    'home-assistant-unifi-and-device-state-not-in-athena-checkpoint'),
  infrastructure: unavailable('external', 'server.js:/api/infra; lib/architectureService.js',
    'live-infrastructure-status-not-in-athena-checkpoint'),
  architectureRuntime: unavailable('external', 'lib/architectureService.js; lib/architecture/config.js',
    'topology-discovery-knowledge-graph-telemetry-and-endpoint-state-not-captured'),
  boardRuntime: unavailable('external', 'public/js/frost/forgeBoard.js; server.js:/api/frost/*',
    'native-agent-tasks-tools-and-live-runtime-projections-not-captured'),
  widgetSettings: unavailable('excluded', 'lib/instanceSettingsPersistence.js:system/settings',
    'mixed-secret-widget-and-integration-settings-require-leaf-projections'),
};

const TABLES = {
  blog: 'blog_posts', agents: 'frost_agents', boards: 'frost_boards',
  boardSettings: 'athena_board_settings', publications: 'athena_board_publications',
  boardActions: 'frost_board_actions', socialPosts: 'social_posts',
  socialAccounts: 'social_accounts', publishLogs: 'publish_logs', shortLinks: 'short_links',
  corpusSources: 'communication_sources', corpusConversations: 'communication_conversations',
  corpusMessages: 'communication_messages', corpusParticipants: 'communication_participants',
  corpusAttachments: 'communication_attachments', corpusSync: 'communication_sync_state',
  corpusIdentities: 'communication_identity_links',
};
for (const [id, name] of Object.entries(TABLES)) SOURCES[id].table = name;
SOURCES.blog.jsonFields = { metadata: ['image', 'imageWebp', 'imageWebpThumb', 'gallery', 'position'] };

const BOARD = ['agents', 'boards', 'boardSettings', 'publications', 'boardActions', 'boardPayloads'];
const CORPUS = ['corpusSources', 'corpusConversations', 'corpusMessages', 'corpusParticipants',
  'corpusAttachments', 'corpusSync', 'corpusIdentities', 'corpusPayloads'];
const BUILTIN = {
  about: [], shop: [], contact: [],
  blog: ['blog', 'blogMetadata'],
  infra: ['infrastructure'],
  social: ['socialPosts', 'socialAccounts', 'publishLogs', 'socialMetadata', 'accountSecrets', 'providers'],
  tubeqr: ['shortLinks', 'downloads'],
};
const TEMPLATES = {
  command: [...BOARD, 'boardRuntime', 'widgetSettings'],
  forge: [...BOARD, 'boardRuntime'],
  kometa: ['mediaFiles', 'mediaPosters', 'mediaProviders', 'widgetSettings'],
  heart: ['home', 'widgetSettings'],
  architecture: ['architecture', 'architectureRuntime', 'widgetSettings'],
};
const GENERIC = new Set(['text', 'highlight', 'split', 'cards', 'gallery', 'timeline', 'shop', 'contact']);
const BASE = ['modules', 'assets', 'rendering', 'identity', 'design', 'music'];
const CONTRACT_FILES = [
  'public/index.html', 'public/js/app.js', 'public/js/admin.js',
  'public/js/communication/config.js', 'public/js/communication/index.js',
  'public/js/communication/contacts.js', 'public/js/communication/history.js',
  'public/js/communication/calls.js', 'public/js/communication/messaging.js', 'public/js/communication/mail.js',
  'public/js/frost/forgeBoard.js', 'public/js/frost/boardProducts.js',
  'public/css/style.css', 'public/css/heart.css', 'public/css/executive-boards.css',
  'public/css/media-executive.css', 'public/css/media-workbench.css',
  'public/utils/navigationImages.js', 'lib/builtInAssetAliases.js', 'lib/contentSections.js', 'lib/productModules.js',
  'lib/productModuleLifecycle.js', 'lib/instancePresentation.js', 'lib/siteMetadata.js',
  'lib/boardFramework.js', 'lib/architectureService.js', 'lib/architecture/config.js',
  'lib/communicationCalendar.js', 'lib/communicationTodo.js', 'lib/communicationContacts.js',
  'lib/communicationMail.js', 'lib/communicationMessaging.js', 'lib/frostCalls.js',
  'lib/communicationCorpusRepository.js', 'lib/homeAssistantWidget.js', 'lib/homeAssistantOpenclaw.js',
  'lib/kometaPeople.js', 'lib/kometaSeparators.js', 'apps/tubeqr/router.js',
  'public/apps/tubeqr/tubeqr.js',
  'migrate/schema.sql', 'migrate/dal.js', 'migrate/009_communication_corpus.sql',
  'social/db.js', 'social/router.js', 'server.js',
];

function mapSurfaces(content) {
  assert.ok(content && typeof content === 'object' && !Array.isArray(content)
    && Array.isArray(content.sections), 'Invalid content sections');
  const ids = new Set();
  for (const section of content.sections) {
    assert.ok(section && typeof section === 'object' && !Array.isArray(section)
      && typeof section.id === 'string' && /^[a-zA-Z0-9_-]{1,120}$/.test(section.id), 'Invalid section identity');
    assert.ok(!ids.has(section.id), 'Duplicate section identity');
    ids.add(section.id);
    assert.ok(section.template === undefined || typeof section.template === 'string'
      && (!section.template || /^[a-zA-Z0-9_-]{1,120}$/.test(section.template)), 'Invalid section template');
  }
  const grouped = communication.groupSections([...content.sections].sort((a, b) => (a.sortOrder || 0) - (b.sortOrder || 0)));
  const rows = grouped.map(section => {
    const template = section.template || 'text';
    const isCommunication = communication.templates.includes(template);
    const members = template === 'communication'
      ? content.sections.filter(s => communication.templates.includes(s.template))
      : [section];
    let dependencies, kind;
    if (isCommunication) {
      kind = 'communication';
      dependencies = [...BOARD, ...CORPUS, 'providers', 'nativeCommunication', 'contactJournal', 'accountSecrets'];
    } else if (Object.hasOwn(TEMPLATES, template)) {
      kind = 'self-rendering';
      dependencies = TEMPLATES[template];
    } else if (Object.hasOwn(BUILTIN, section.id)) {
      kind = 'builtin';
      dependencies = BUILTIN[section.id];
    } else {
      kind = GENERIC.has(template) ? 'editable' : 'unmapped';
      dependencies = [];
    }
    return {
      id: section.id, template, kind, members: members.map(s => s.id).sort(),
      visible: section.visible === true,
      authOnly: section.authOnly === undefined ? ['tubeqr', 'infra', 'social'].includes(section.id) : section.authOnly,
      ...(template === 'communication' ? {
        views: communication.sections.slice(1).map(entry => {
          const saved = content.sections.find(s => s.template === entry.template);
          return { template: entry.template, storedId: saved?.id || null, visible: saved?.visible !== false };
        }),
      } : {}),
      modules: DEFINITIONS.filter(d => members.some(s => d.siteTemplates.includes(s.template)
        || d.siteTemplates.includes(s.id))).map(d => d.id),
      sources: [...new Set([...BASE, ...dependencies])],
      unsupported: kind === 'unmapped' ? ['unrecognized-section-renderer'] : [],
    };
  });
  return {
    format: 'athena-site-surface-map-v1',
    status: rows.some(row => row.kind === 'unmapped') ? 'unmapped-renderer' : 'mapped',
    counts: { storedRecords: content.sections.length, pageGroups: rows.length,
      groupedRecords: content.sections.length - rows.length, requestedPageGroups: 16 },
    membership: rows.length === 16 ? 'count-only-not-owner-identity-approval' : 'requested-count-not-established',
    rows,
    documentComponents: [
      { id: 'hero', source: 'content.json:hero', sources: ['assets', 'rendering'] },
      { id: 'seo', source: 'content.json:seo', sources: ['assets', 'rendering'] },
      { id: 'document', source: 'content.json:all-other-top-level-keys', sources: ['modules', 'identity', 'design', 'music'] },
    ],
    sources: SOURCES,
  };
}

function configuredViews(content, selection) {
  if (!selection) return { status: 'module-selection-unavailable' };
  const normal = normalizeSelection(selection);
  const enabled = template => {
    const owner = DEFINITIONS.find(definition => definition.siteTemplates.includes(template));
    return !owner || normal.modules[owner.id].enabled;
  };
  const filtered = { ...content, sections: content.sections.filter(section => enabled(section.template) && enabled(section.id)) };
  const rows = mapSurfaces(filtered).rows;
  return {
    status: 'configured-only-runtime-health-not-observed',
    moduleFilteredPageGroups: rows.length,
    authenticatedVisibleGroups: rows.filter(row => row.visible).length,
    anonymousVisibleGroups: rows.filter(row => row.visible && !row.authOnly && row.template !== 'heart').length,
    ids: rows.map(row => row.id),
  };
}

module.exports = { mapSurfaces, configuredViews, SOURCES, CONTRACT_FILES };
