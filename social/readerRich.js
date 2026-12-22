'use strict';

const { createHash } = require('node:crypto');
const parse5 = require('parse5');
const sanitize = require('sanitize-html');
const { readingContent } = require('./readerContent');

const tags = ['div', 'p', 'span', 'br', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'ul', 'ol',
  'li', 'blockquote', 'pre', 'em', 'strong', 'b', 'i', 'u', 's', 'sup', 'sub', 'a', 'img'];
const hash = value => createHash('sha256').update(value).digest('hex');

function* nodes(root) {
  const pending = [root];
  while (pending.length) {
    const node = pending.pop();
    yield node;
    const children = node.childNodes || [];
    for (let index = children.length - 1; index >= 0; index--) pending.push(children[index]);
  }
}

function nodeText(root) {
  const parts = [];
  for (const node of nodes(root)) if (node.nodeName === '#text') parts.push(node.value);
  return parts.join('');
}

function url(value, base) {
  if (typeof value !== 'string' || !value.trim()) return '';
  try {
    const result = new URL(value, base);
    return ['http:', 'https:'].includes(result.protocol) && !result.username && !result.password ? result.href : '';
  } catch { return ''; }
}

function richArticle(input, base) {
  const images = {};
  const html = sanitize(typeof input === 'string' ? input.replace(/\r\n?/g, '\n') : '', {
    allowedTags: tags,
    allowedAttributes: { a: ['data-reader-href'], img: ['data-reader-asset', 'alt'] },
    nonTextTags: ['style', 'script', 'textarea', 'option', 'head'],
    transformTags: {
      a(name, attrs) {
        const href = url(attrs.href, base);
        return { tagName: name, attribs: href ? { 'data-reader-href': href } : {} };
      },
      img(name, attrs) {
        const src = url(attrs.src, base);
        const id = src && hash(src);
        if (id) images[id] = src;
        const attribs = {};
        if (id) attribs['data-reader-asset'] = id;
        if (attrs.alt) attribs.alt = attrs.alt.slice(0, 1000);
        return { tagName: name, attribs };
      },
    },
  });
  return { html, images };
}

function domText(html) {
  return nodeText(parse5.parseFragment(html));
}

function articleContent(plain, rich, entryId) {
  if (!rich || typeof rich.html !== 'string' || !rich.images || typeof rich.images !== 'object') {
    return readingContent(plain);
  }
  const text = domText(rich.html);
  const revision = hash(JSON.stringify({ version: 1, html: rich.html, text }));
  const html = rich.html.replace(/data-reader-asset="([0-9a-f]{64})"/g, (match, id) =>
    Object.hasOwn(rich.images, id)
      ? `${match} src="/social/api/reader/entries/${entryId}/assets/${id}"` : match);
  return { revision, paragraphs: [{ id: 'rich:0', text }], html };
}

function entryContent(entry) {
  const full = entry.fulltext_policy !== 'rss_only' && !!entry.full_content;
  return articleContent(full ? entry.full_content : entry.content, full ? entry.full_content_rich : entry.content_rich, entry.id);
}

function extractMarkup(raw) {
  const tree = parse5.parse(raw, { sourceCodeLocationInfo: true });
  const elements = [...nodes(tree)];
  const node = elements.find(item => item.tagName === 'article' && item.sourceCodeLocation?.startTag)
    || elements.find(item => item.tagName === 'main' && item.sourceCodeLocation?.startTag);
  if (!node) return '';
  return raw.slice(node.sourceCodeLocation.startTag.endOffset,
    node.sourceCodeLocation.endTag?.startOffset ?? node.sourceCodeLocation.endOffset);
}

function extractTitle(raw) {
  const tree = parse5.parse(raw);
  const elements = [...nodes(tree)];
  const title = elements.find(node => node.tagName === 'h1') || elements.find(node => node.tagName === 'title');
  return title ? nodeText(title).trim().slice(0, 500) : '';
}

function extractMetadata(raw, base) {
  const tree = parse5.parse(raw);
  const metadata = { author_name: '', author_url: '', discussion_url: '' };
  for (const node of nodes(tree)) {
    const attrs = Object.fromEntries((node.attrs || []).map(attr => [attr.name.toLowerCase(), attr.value]));
    const rel = (attrs.rel || '').toLowerCase().split(/\s+/);
    if (node.tagName === 'meta' && (attrs.name || '').toLowerCase() === 'author' && !metadata.author_name) {
      metadata.author_name = (attrs.content || '').trim().slice(0, 500);
    }
    if (['a', 'link'].includes(node.tagName) && rel.includes('author')) {
      if (!metadata.author_url) metadata.author_url = url(attrs.href, base);
      if (!metadata.author_name && node.tagName === 'a') {
        metadata.author_name = nodeText(node).trim().slice(0, 500);
      }
    }
    if (['a', 'link'].includes(node.tagName) && (rel.includes('discussion') || rel.includes('replies'))
        && (!attrs.type || /^text\/html(?:;|$)/i.test(attrs.type)) && !metadata.discussion_url) {
      metadata.discussion_url = url(attrs.href, base);
    }
  }
  return metadata;
}

module.exports = { articleContent, domText, entryContent, extractMarkup, extractMetadata, extractTitle, richArticle };
