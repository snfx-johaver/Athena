'use strict';

const ID = /^[a-z0-9][a-z0-9-]{0,39}$/;
const BOARD_ID = /^[a-z0-9][a-z0-9-]{0,119}$/;
const VISIBILITY = new Set(['private']);
const products = require('../public/js/frost/boardProducts');
const ROLE_FIELDS = ['name', 'tagline', 'image_url', 'accent_color', 'sort_order', 'visible'];
const BOARD_FIELDS = ['title', 'summary', 'category', 'pinned', 'sort_order', 'visibility', 'status'];

function object(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function presentation(value, kind) {
  if (!object(value)) throw new Error('presentation must be an object');
  const allowed = kind === 'role' ? ROLE_FIELDS : BOARD_FIELDS;
  const result = {};
  for (const [key, input] of Object.entries(value)) {
    if (!allowed.includes(key)) throw new Error(`Unsupported presentation field: ${key}`);
    if (key === 'sort_order') {
      if (!Number.isInteger(input) || Math.abs(input) > 9999) throw new Error('Invalid display order');
    } else if (key === 'visible' || key === 'pinned') {
      if (typeof input !== 'boolean') throw new Error(`${key} must be boolean`);
    } else {
      const max = key === 'summary' || key === 'tagline' ? 1000 : key === 'title' ? 300
        : key === 'image_url' ? 255 : 80;
      if (typeof input !== 'string' || input.length > max) throw new Error(`Invalid ${key}`);
      if (key === 'name' && !input.trim()) throw new Error('Role name is required');
      if (key === 'accent_color' && !/^#[0-9a-f]{6}$/i.test(input)) throw new Error('Use a six-digit hex color');
      if (key === 'image_url' && input && !/^\/(?!\/)[a-z0-9/_.-]+$/i.test(input)) {
        throw new Error('Avatar must be a same-origin asset path');
      }
      if (key === 'visibility' && !VISIBILITY.has(input)) throw new Error('All boards must remain private');
      if (key === 'status' && !['', 'active', 'attention', 'archived'].includes(input)) {
        throw new Error('Invalid board status');
      }
    }
    result[key] = input;
  }
  return result;
}

function role(value) {
  if (!object(value) || !ID.test(value.id || '')) throw new Error('Role requires a stable lowercase id (max 40)');
  if (['overview', 'mcp', 'governance', 'council-map'].includes(value.id)) throw new Error('Reserved legacy tab id');
  const config = presentation({
    name: value.name, tagline: value.description || '',
    image_url: value.avatar || '', accent_color: value.color || '#6c63ff',
    sort_order: value.order ?? 0, visible: value.visible ?? true,
  }, 'role');
  return { key: value.id, ...config };
}

function effective(row, kind) {
  const fields = kind === 'role' ? ROLE_FIELDS : BOARD_FIELDS;
  const overrides = object(row.presentation) ? row.presentation : {};
  const result = { ...row, ...Object.fromEntries(
    Object.entries(overrides).filter(([key]) => fields.includes(key)),
  ) };
  if (kind === 'board') result.visibility = 'private';
  if (kind === 'role' && products.retiredRoles.includes(row.key)) result.visible = false;
  return result;
}

function publication(value) {
  if (!object(value) || !BOARD_ID.test(value.boardId || '')) throw new Error('A stable boardId is required');
  if (!ID.test(value.roleId || '')) throw new Error('A registered roleId is required');
  if (!object(value.publisher) || !BOARD_ID.test(value.publisher.id || '')
      || typeof value.publisher.name !== 'string' || !value.publisher.name.trim()
      || value.publisher.name.length > 160) throw new Error('Publisher id and name are required');
  const visibility = value.visibility ?? 'private';
  const publicationError = products.publicationError({
    agent_key: value.roleId, slug: value.boardId, metadata: value.metadata, visibility, public: value.public,
  });
  if (publicationError) throw new Error(publicationError);
  if (typeof value.title !== 'string' || !value.title.trim() || value.title.length > 300) throw new Error('A bounded title is required');
  if (typeof value.content !== 'string') throw new Error('content must be Markdown text');
  if (value.source !== undefined && (typeof value.source !== 'string' || value.source.length > 500)) throw new Error('Invalid source');
  if (value.metadata !== undefined && !object(value.metadata)) throw new Error('metadata must be an object');
  if (value.metadata?.hub_team && visibility !== 'private') throw new Error('HUB team data must remain private');
  if (value.publishedAt !== undefined && (typeof value.publishedAt !== 'string'
      || !Number.isFinite(Date.parse(value.publishedAt)))) throw new Error('Invalid publishedAt');
  const display = presentation({
    title: value.title, summary: value.summary ?? '', category: value.category ?? '',
    pinned: value.pinned ?? false, sort_order: value.sort_order ?? 0,
  }, 'board');
  return {
    ...display,
    slug: value.boardId,
    agent_key: value.roleId,
    body_md: value.content,
    source_path: value.source || '',
    published_at: value.publishedAt,
    synopsis: value.synopsis,
    public: visibility === 'public',
    metadata: {
      ...(object(value.metadata) ? value.metadata : {}),
      publisher: { id: value.publisher.id, name: value.publisher.name },
      authorization_source: 'frost-ingest-token',
    },
  };
}

module.exports = { role, presentation, effective, publication, ID, BOARD_ID };
