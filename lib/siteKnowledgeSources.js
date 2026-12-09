'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { retiredEngagement } = require('../public/js/frost/boardProducts');

const SOURCE_BLOG_POST = 'blog_post';
const SOURCE_SITE_CONTENT = 'site_content';
const SOURCE_FROST_BOARD = 'frost_board';
const SOURCE_MARKDOWN = 'markdown';
const SOURCE_GRID = 'grid';
const SOURCE_KNOWLEDGE_DOCUMENT = 'knowledge_document';
const SUPPORTED_SOURCE_TYPES = [
  SOURCE_BLOG_POST,
  SOURCE_SITE_CONTENT,
  SOURCE_FROST_BOARD,
  SOURCE_MARKDOWN,
  SOURCE_GRID,
  SOURCE_KNOWLEDGE_DOCUMENT,
];

function stableUuid(key) {
  const hex = crypto.createHash('sha256').update(String(key)).digest('hex').slice(0, 32).split('');
  hex[12] = '5';
  hex[16] = ['8', '9', 'a', 'b'][Number.parseInt(hex[16], 16) % 4];
  const value = hex.join('');
  return `${value.slice(0, 8)}-${value.slice(8, 12)}-${value.slice(12, 16)}-${value.slice(16, 20)}-${value.slice(20)}`;
}

function readableValue(value, prefix = '') {
  if (value == null || value === '') return [];
  if (Array.isArray(value)) {
    return value.flatMap((item, index) => readableValue(item, `${prefix}${prefix ? '.' : ''}${index + 1}`));
  }
  if (typeof value === 'object') {
    return Object.entries(value).flatMap(([key, item]) =>
      readableValue(item, `${prefix}${prefix ? '.' : ''}${key}`)
    );
  }
  return [`${prefix ? `${prefix}: ` : ''}${String(value)}`];
}

function siteContentSources(dataDir) {
  const contentPath = path.join(dataDir, 'content.json');
  if (!fs.existsSync(contentPath)) return [];
  const content = JSON.parse(fs.readFileSync(contentPath, 'utf8'));
  const updatedAt = fs.statSync(contentPath).mtime;
  const sources = [];
  const overview = {
    heroTitle: content.heroTitle,
    heroSubtitle: content.heroSubtitle,
    about: content.about,
  };
  sources.push({
    sourceType: SOURCE_SITE_CONTENT,
    sourceId: stableUuid('site-content:overview'),
    title: 'Site overview and about',
    content: readableValue(overview).join('\n'),
    slug: '/#home',
    visibility: 'private',
    updatedAt,
    metadata: { url: '/#home', section: 'overview' },
  });
  for (const [index, section] of (Array.isArray(content.sections) ? content.sections : []).entries()) {
    if (!section || typeof section !== 'object') continue;
    const id = String(section.id || `section-${index + 1}`).slice(0, 120);
    sources.push({
      sourceType: SOURCE_SITE_CONTENT,
      sourceId: stableUuid(`site-content:${id}`),
      title: String(section.title || section.name || id).slice(0, 500),
      content: readableValue(section).join('\n'),
      slug: `/#${encodeURIComponent(id)}`,
      visibility: 'private',
      updatedAt,
      metadata: { url: `/#${encodeURIComponent(id)}`, section: id },
    });
  }
  return sources.filter(source => source.content.trim());
}

function walkMarkdown(rootDir) {
  const roots = [
    path.join(rootDir, 'docs'),
  ];
  const files = [];
  for (const base of roots) {
    if (!fs.existsSync(base)) continue;
    const pending = [base];
    while (pending.length) {
      const current = pending.pop();
      for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
        const absolute = path.join(current, entry.name);
        if (entry.isDirectory()) pending.push(absolute);
        else if (entry.isFile() && /\.md$/i.test(entry.name)) files.push(absolute);
      }
    }
  }
  for (const name of ['CHANGELOG.md', 'readme.txt']) {
    const absolute = path.join(rootDir, name);
    if (fs.existsSync(absolute)) files.push(absolute);
  }
  return [...new Set(files)].sort();
}

function markdownSources(rootDir) {
  return walkMarkdown(rootDir).map((absolute) => {
    const relative = path.relative(rootDir, absolute).replace(/\\/g, '/');
    const content = fs.readFileSync(absolute, 'utf8');
    const heading = content.match(/^#\s+(.+)$/m);
    return {
      sourceType: SOURCE_MARKDOWN,
      sourceId: stableUuid(`markdown:${relative}`),
      title: String(heading?.[1] || path.basename(relative)).slice(0, 500),
      content,
      slug: relative,
      visibility: 'private',
      updatedAt: fs.statSync(absolute).mtime,
      metadata: { url: '', path: relative },
    };
  });
}

function gridSources(rootDir) {
  const tabsDir = path.join(rootDir, 'lib', 'architecture', 'tabs');
  if (!fs.existsSync(tabsDir)) return [];
  return fs.readdirSync(tabsDir)
    .filter(name => /\.html$/i.test(name))
    .sort()
    .map((name) => {
      const absolute = path.join(tabsDir, name);
      const id = path.basename(name, '.html');
      return {
        sourceType: SOURCE_GRID,
        sourceId: stableUuid(`grid:${id}`),
        title: `Grid: ${id.replace(/-/g, ' ')}`,
        content: fs.readFileSync(absolute, 'utf8'),
        slug: '/#architecture',
        visibility: 'private',
        updatedAt: fs.statSync(absolute).mtime,
        metadata: { url: '/#architecture', tab: id },
      };
    });
}

async function blogSources(db) {
  const { rows } = await db.query(
    `SELECT bp.id, bp.title, bp.slug, bp.content, bp.published, bp.updated_at,
            su.session_username AS owner_username
       FROM blog_posts bp
       LEFT JOIN social_users su ON su.id = bp.user_id
      WHERE bp.content IS NOT NULL AND bp.content <> ''
      ORDER BY bp.id`
  );
  return rows.map(post => ({
    sourceType: SOURCE_BLOG_POST,
    sourceId: post.id,
    title: post.title,
    content: post.content,
    slug: post.slug ? `/#blog/${post.slug}` : '/#blog',
    visibility: post.published === true ? 'public' : 'private',
    ownerUsername: post.owner_username || null,
    updatedAt: post.updated_at,
    metadata: { url: '/#blog', published: post.published === true },
  }));
}

function frostBoardSource(board) {
  return {
    sourceType: SOURCE_FROST_BOARD,
    sourceId: board.id,
    title: board.title || board.slug,
    content: [board.summary, board.body_md].filter(Boolean).join('\n\n'),
    slug: '/#frost-command-center',
    visibility: 'private',
    updatedAt: board.updated_at,
    metadata: {
      ...(board.metadata || {}),
      url: '/#frost-command-center',
      board_slug: board.slug,
      agent_key: board.agent_key || '',
      category: board.category || '',
    },
  };
}

async function frostBoardSources(db) {
  const { rows } = await db.query(
    `SELECT id, slug, agent_key, title, summary, body_md, visibility,
            category, metadata, updated_at
       FROM frost_boards
      WHERE COALESCE(body_md, '') <> '' OR COALESCE(summary, '') <> ''
      ORDER BY slug`
  );
  return rows.filter(board => !retiredEngagement(board)).map(frostBoardSource);
}

function knowledgeDocumentSource(row) {
  return {
    sourceType: SOURCE_KNOWLEDGE_DOCUMENT,
    sourceId: row.id,
    title: String(row.title || row.source_key || 'Knowledge document').slice(0, 500),
    content: String(row.content || ''),
    slug: String(row.source_path || row.source_key || '').slice(0, 500),
    visibility: row.visibility === 'public' ? 'public' : 'private',
    updatedAt: row.source_updated_at || row.updated_at,
    metadata: {
      ...(row.metadata || {}),
      source_system: row.source_system,
      source_key: row.source_key,
      document_type: row.document_type,
      agent_key: row.agent_key,
      trust_domain: row.trust_domain,
      source_path: row.source_path,
      source_hash: row.source_hash,
    },
  };
}

async function knowledgeDocumentSources(db) {
  const { rows } = await db.query(
    `SELECT id, source_system, source_key, document_type, agent_key, title, content,
            visibility, trust_domain, source_path, source_hash, source_updated_at,
            metadata, updated_at
       FROM knowledge_documents
      ORDER BY updated_at DESC`
  );
  return rows.map(knowledgeDocumentSource);
}

async function collectSiteSources(config = {}, options = {}) {
  const db = config.db;
  if (!db || typeof db.query !== 'function') throw new Error('Site knowledge source collection requires a database');
  const rootDir = config.rootDir || path.join(__dirname, '..');
  const dataDir = config.dataDir || process.env.DATA_DIR || path.join(rootDir, 'data');
  const requested = new Set(options.sourceTypes || SUPPORTED_SOURCE_TYPES);
  const sources = [];
  if (requested.has(SOURCE_BLOG_POST)) sources.push(...await blogSources(db));
  if (requested.has(SOURCE_SITE_CONTENT)) sources.push(...siteContentSources(dataDir));
  if (requested.has(SOURCE_FROST_BOARD)) sources.push(...await frostBoardSources(db));
  if (requested.has(SOURCE_MARKDOWN)) sources.push(...markdownSources(rootDir));
  if (requested.has(SOURCE_GRID)) sources.push(...gridSources(rootDir));
  if (requested.has(SOURCE_KNOWLEDGE_DOCUMENT)) {
    sources.push(...await knowledgeDocumentSources(db));
  }
  return sources;
}

module.exports = {
  SOURCE_BLOG_POST,
  SOURCE_SITE_CONTENT,
  SOURCE_FROST_BOARD,
  SOURCE_MARKDOWN,
  SOURCE_GRID,
  SOURCE_KNOWLEDGE_DOCUMENT,
  SUPPORTED_SOURCE_TYPES,
  collectSiteSources,
  frostBoardSource,
  knowledgeDocumentSource,
  stableUuid,
};
