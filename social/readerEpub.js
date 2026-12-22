'use strict';

const yauzl = require('yauzl');
const { crc32 } = require('node:zlib');
const { createHash } = require('node:crypto');
const { XMLParser, XMLValidator } = require('fast-xml-parser');
const sanitize = require('sanitize-html');
const { convert } = require('html-to-text');

const MAX_ARCHIVE_BYTES = 3 * 1024 * 1024;
const MAX_EXTRACTED_BYTES = 12 * 1024 * 1024;
const MAX_FILE_BYTES = 2 * 1024 * 1024;
const MAX_FILES = 1000;
const MAX_CHAPTERS = 200;
const parser = new XMLParser({ ignoreAttributes: false, removeNSPrefix: true, parseTagValue: false });
const markupParser = new XMLParser({ ignoreAttributes: false, preserveOrder: true, trimValues: false, parseTagValue: false });
const list = value => value == null ? [] : Array.isArray(value) ? value : [value];
const invalid = message => Object.assign(new Error(message), { status: 422 });

function readArchive(bytes) {
  if (!Buffer.isBuffer(bytes) || !bytes.length || bytes.length > MAX_ARCHIVE_BYTES) {
    return Promise.reject(invalid('EPUB file is empty or too large.'));
  }
  return new Promise((resolve, reject) => {
    yauzl.fromBuffer(bytes, { lazyEntries: true, validateEntrySizes: true }, (error, zip) => {
      if (error) return reject(invalid('EPUB archive is invalid.'));
      const files = new Map();
      const names = new Set();
      let total = 0, count = 0, done = false;
      function fail(message) {
        if (done) return;
        done = true;
        zip.close();
        reject(invalid(message));
      }
      zip.on('error', () => fail('EPUB archive could not be read.'));
      zip.on('end', () => { if (!done) { done = true; resolve(files); } });
      zip.on('entry', entry => {
        if (++count > MAX_FILES) return fail('EPUB contains too many files.');
        const name = entry.fileName;
        if (name.includes('\\') || name.startsWith('/') || name.split('/').includes('..')
            || names.has(name)) return fail('EPUB contains an unsafe or duplicate path.');
        names.add(name);
        if (entry.isEncrypted()) return fail('Encrypted EPUB files are not supported.');
        if (/\/$/.test(name)) return zip.readEntry();
        if (name === 'META-INF/encryption.xml') return fail('DRM or encrypted EPUB files are not supported.');
        if (entry.uncompressedSize > MAX_FILE_BYTES || total + entry.uncompressedSize > MAX_EXTRACTED_BYTES) {
          return fail('EPUB content is too large.');
        }
        zip.openReadStream(entry, (openError, stream) => {
          if (openError) return fail('EPUB content could not be read.');
          const chunks = [];
          let size = 0, checksum = 0;
          stream.on('data', chunk => {
            size += chunk.length;
            if (size > MAX_FILE_BYTES || total + size > MAX_EXTRACTED_BYTES) {
              stream.destroy();
              fail('EPUB content is too large.');
              return;
            }
            checksum = crc32(chunk, checksum);
            chunks.push(chunk);
          });
          stream.on('error', () => fail('EPUB content could not be read.'));
          stream.on('end', () => {
            if (done) return;
            if (size !== entry.uncompressedSize || checksum !== entry.crc32) return fail('EPUB content is corrupt.');
            total += size;
            files.set(name, Buffer.concat(chunks));
            zip.readEntry();
          });
        });
      });
      zip.readEntry();
    });
  });
}

function parseXml(raw) {
  if (Buffer.isBuffer(raw)) raw = raw.toString('utf8');
  if (typeof raw !== 'string' || /<!DOCTYPE|<!ENTITY/i.test(raw) || XMLValidator.validate(raw) !== true) {
    throw invalid('EPUB metadata is invalid.');
  }
  return parser.parse(raw);
}

function valueText(value) {
  if (typeof value === 'string') return value.trim();
  if (!value || typeof value !== 'object') return '';
  return Object.entries(value).filter(([key]) => !key.startsWith('@_'))
    .flatMap(([, child]) => list(child).map(valueText)).filter(Boolean).join(' ').trim();
}

function target(base, href, chapters) {
  if (typeof href !== 'string' || !href || href.startsWith('//')) return null;
  let url;
  try { url = new URL(href, 'https://epub.invalid/' + base.split('/').map(encodeURIComponent).join('/')); } catch { return null; }
  if (url.origin !== 'https://epub.invalid' || url.search) return null;
  let path, fragment;
  try {
    path = decodeURIComponent(url.pathname.slice(1));
    fragment = decodeURIComponent(url.hash.slice(1));
  } catch { return null; }
  if (path.includes('\\') || path.split('/').includes('..')) return null;
  const chapter = chapters.get(path);
  return chapter === undefined ? null : { chapter, fragment: fragment || null };
}

function validImage(type, bytes) {
  if (!Buffer.isBuffer(bytes)) return false;
  if (type === 'image/png') return bytes.length >= 24 && bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'));
  if (type === 'image/jpeg') return bytes.length >= 4 && bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255;
  if (type === 'image/gif') return bytes.length >= 13 && /^GIF8[79]a$/.test(bytes.toString('ascii', 0, 6));
  if (type === 'image/webp') return bytes.length >= 20 && bytes.toString('ascii', 0, 4) === 'RIFF'
    && bytes.toString('ascii', 8, 12) === 'WEBP';
  return false;
}

function richChapter(html, path, chapters, assetsByPath) {
  let nextParagraph = 1;
  let hasImages = false;
  const blocks = new Set(['html', 'body', 'div', 'p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'li', 'blockquote', 'pre']);
  const tags = ['html', 'body', 'p', 'div', 'span', 'br', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'ul', 'ol', 'li',
    'blockquote', 'pre', 'em', 'strong', 'b', 'i', 'u', 's', 'sup', 'sub', 'a', 'img'];
  const clean = sanitize(html.replace(/\r\n?/g, '\n'), {
    allowedTags: tags,
    allowedAttributes: { '*': ['data-epub-id', 'data-epub-paragraph'], a: ['data-epub-chapter', 'data-epub-fragment', 'data-epub-external'],
      img: ['data-epub-asset', 'alt'] },
    nonTextTags: ['style', 'script', 'textarea', 'option', 'head'],
    transformTags: Object.fromEntries(tags.map(tag => [tag, (name, attrs) => {
      const result = {};
      if (attrs.id) result['data-epub-id'] = attrs.id;
      if (blocks.has(name)) result['data-epub-paragraph'] = String(nextParagraph++);
      if (name === 'a' && attrs.href) {
        const destination = target(path, attrs.href, chapters);
        if (destination) {
          result['data-epub-chapter'] = String(destination.chapter);
          if (destination.fragment) result['data-epub-fragment'] = destination.fragment;
        } else {
          try {
            const external = new URL(attrs.href);
            if (['http:', 'https:'].includes(external.protocol) && !external.username && !external.password) {
              result['data-epub-external'] = external.href;
            }
          } catch { /* Relative and invalid links are inert. */ }
        }
      }
      if (name === 'img') {
        let asset;
        try { asset = assetsByPath.get(archivePath(path, attrs.src)); } catch { /* An unsafe image is inert. */ }
        if (asset) result['data-epub-asset'] = asset.id;
        if (attrs.alt) result.alt = attrs.alt.slice(0, 1000);
      }
      return { tagName: name === 'html' || name === 'body' ? 'div' : name, attribs: result };
    }])),
  }).replace(/\r\n?/g, '\n').replace(/\0/g, '');
  const wrapped = `<div data-epub-paragraph="0">${clean}</div>`;
  const tree = markupParser.parse(`<root>${wrapped}</root>`);
  const paragraphs = [];
  function walk(nodes, skipLeadingLineFeed = false) {
    let text = '';
    for (const [index, node] of (nodes || []).entries()) {
      if (typeof node['#text'] === 'string') {
        const content = node['#text'];
        // HTML parsing ignores one LF immediately after a pre start tag.
        text += skipLeadingLineFeed && index === 0 && content.startsWith('\n') ? content.slice(1) : content;
        continue;
      }
      const tag = Object.keys(node).find(key => key !== ':@');
      if (!tag) continue;
      if (tag === 'img' && node[':@']?.['@_data-epub-asset']) hasImages = true;
      const inner = walk(node[tag], tag === 'pre');
      const id = node[':@']?.['@_data-epub-paragraph'];
      if (id !== undefined) paragraphs.push({ id: Number(id), text: inner });
      text += inner;
    }
    return text;
  }
  walk(tree);
  paragraphs.sort((a, b) => a.id - b.id);
  return { html: wrapped, paragraphs, hasImages };
}

function archivePath(base, relative) {
  if (typeof relative !== 'string' || !relative || relative.includes('\\')) throw invalid('EPUB has an invalid chapter path.');
  let url, pathname;
  try {
    url = new URL(relative, 'https://epub.invalid/' + base.split('/').map(encodeURIComponent).join('/'));
    pathname = decodeURIComponent(url.pathname.slice(1));
  } catch { throw invalid('EPUB has an invalid chapter path.'); }
  if (url.origin !== 'https://epub.invalid' || url.search || pathname.includes('\\')
      || pathname.split('/').includes('..')) throw invalid('EPUB has an invalid chapter path.');
  return pathname;
}

async function parseEpub(bytes) {
  const files = await readArchive(bytes);
  const container = parseXml(files.get('META-INF/container.xml'));
  const rootfile = list(container.container?.rootfiles?.rootfile)[0]?.['@_full-path'];
  const opfPath = archivePath('', rootfile);
  const book = parseXml(files.get(opfPath)).package;
  if (!book?.manifest || !book?.spine) throw invalid('EPUB is missing its reading order.');
  const manifest = new Map();
  const manifestPaths = new Map();
  for (const item of list(book.manifest.item)) {
    if (!item?.['@_id'] || !item?.['@_href']) throw invalid('EPUB manifest item is invalid.');
    const path = archivePath(opfPath, item['@_href']);
    if (manifest.has(item['@_id']) || manifestPaths.has(path)) throw invalid('EPUB manifest contains duplicate items.');
    manifest.set(item['@_id'], item);
    manifestPaths.set(path, item);
  }
  const titleValue = list(book.metadata?.title)[0];
  const title = convert(sanitize(typeof titleValue === 'string' ? titleValue : String(titleValue?.['#text'] || ''),
    { allowedTags: [], allowedAttributes: {} }), { wordwrap: false }).trim().slice(0, 500) || 'Untitled book';
  const metadata = book.metadata || {};
  const meta = list(metadata.meta);
  const creatorItems = list(metadata.creator);
  const creators = creatorItems.map(valueText).filter(Boolean);
  const authors = creatorItems.filter(creator => {
    const role = creator?.['@_role'] || (creator?.['@_id']
      && valueText(meta.find(item => item?.['@_refines'] === `#${creator['@_id']}` && item?.['@_property'] === 'role')));
    return typeof role === 'string' && /^(?:aut|author)$/i.test(role);
  }).map(valueText).filter(Boolean);
  const language = valueText(list(metadata.language)[0]) || null;
  const identifiers = list(metadata.identifier).map(valueText).filter(Boolean);
  const collection = meta.find(item => item?.['@_property'] === 'belongs-to-collection' && item['@_id']
    && meta.some(ref => ref?.['@_refines'] === `#${item['@_id']}`
      && ref?.['@_property'] === 'collection-type' && valueText(ref) === 'series'));
  const legacySeries = meta.find(item => item?.['@_name'] === 'calibre:series');
  const seriesName = valueText(collection) || legacySeries?.['@_content'] || null;
  const seriesNumber = collection?.['@_id']
    ? valueText(meta.find(item => item?.['@_refines'] === `#${collection['@_id']}` && item?.['@_property'] === 'group-position'))
    : meta.find(item => item?.['@_name'] === 'calibre:series_index')?.['@_content'];
  const series = seriesName ? { name: seriesName, position: seriesNumber || null } : null;
  const assets = [], assetsByPath = new Map();
  for (const [path, item] of manifestPaths) {
    const type = item['@_media-type'];
    if (!['image/png', 'image/jpeg', 'image/gif', 'image/webp'].includes(type)) continue;
    const data = files.get(path);
    if (!validImage(type, data)) throw invalid('EPUB image is missing or invalid.');
    const id = createHash('sha256').update(data).digest('hex');
    let asset = assets.find(entry => entry.id === id);
    if (asset && asset.type !== type) throw invalid('EPUB image types conflict.');
    if (!asset) {
      asset = { id, type, data: data.toString('base64') };
      assets.push(asset);
    }
    assetsByPath.set(path, asset);
  }
  const coverId = meta.find(item => item?.['@_name'] === 'cover')?.['@_content'];
  const coverItem = [...manifest.values()].find(item => (item['@_properties'] || '').split(/\s+/).includes('cover-image'))
    || manifest.get(coverId);
  if (coverId && !coverItem) throw invalid('EPUB cover is missing.');
  const cover = coverItem ? assetsByPath.get(archivePath(opfPath, coverItem['@_href']))?.id : null;
  if (coverItem && !cover) throw invalid('EPUB cover is missing or unsupported.');
  const pending = [];
  let length = 0;
  for (const ref of list(book.spine.itemref)) {
    if (ref?.['@_linear'] === 'no') continue;
    const item = manifest.get(ref?.['@_idref']);
    if (!item || !['application/xhtml+xml', 'text/html'].includes(item['@_media-type'])) {
      throw invalid('EPUB contains an unsupported reading-order item.');
    }
    const path = archivePath(opfPath, item['@_href']);
    const content = files.get(path);
    if (!content) throw invalid('EPUB chapter is missing.');
    const html = content.toString('utf8');
    const clean = convert(sanitize(html, { allowedTags: ['p', 'br', 'div', 'h1', 'h2', 'h3', 'h4', 'li', 'ul', 'ol'],
      allowedAttributes: {} }), { wordwrap: false }).trim();
    if (!clean && !richChapter(html, path, new Map(), assetsByPath).hasImages) continue;
    length += clean.length;
    if (length > MAX_EXTRACTED_BYTES || pending.length >= MAX_CHAPTERS) throw invalid('EPUB book is too large.');
    if (pending.some(chapter => chapter.path === path)) throw invalid('EPUB reading order contains duplicate chapters.');
    pending.push({ path, html, text: clean });
  }
  if (!pending.length) throw invalid('EPUB contains no readable chapters.');
  const chapterPaths = new Map(pending.map((chapter, index) => [chapter.path, index]));
  const toc = [];
  function addToc(label, href, base, depth) {
    if (depth > 64 || toc.length >= 10000) throw invalid('EPUB table of contents is too large.');
    const destination = target(base, href, chapterPaths);
    if (!destination || !label) throw invalid('EPUB table of contents contains an unsupported target.');
    toc.push({ label, ...destination, depth });
  }
  const nav = [...manifest.values()].find(item => (item['@_properties'] || '').split(/\s+/).includes('nav'));
  if (nav) {
    const navPath = archivePath(opfPath, nav['@_href']);
    const raw = files.get(navPath);
    parseXml(raw);
    const document = markupParser.parse(raw.toString('utf8'));
    const nameOf = node => Object.keys(node).find(key => key !== ':@');
    const children = node => node[nameOf(node)] || [];
    function findNav(nodes, depth = 0) {
      if (depth > 128) throw invalid('EPUB navigation is too deep.');
      for (const node of nodes) {
        const name = nameOf(node);
        const attrs = node[':@'] || {};
        if (name === 'nav' && (attrs['@_epub:type'] || attrs['@_type'] || '').split(/\s+/).includes('toc')) return node;
        if (name !== '#text') {
          const found = findNav(children(node), depth + 1);
          if (found) return found;
        }
      }
      return null;
    }
    function textContent(nodes) {
      return nodes.map(node => {
        const name = nameOf(node);
        return name === '#text' ? node[name] : textContent(children(node));
      }).join('');
    }
    function navList(ol, depth) {
      if (depth > 64) throw invalid('EPUB navigation is too deep.');
      for (const item of children(ol).filter(node => nameOf(node) === 'li')) {
        const content = children(item);
        const link = content.find(node => nameOf(node) === 'a');
        const span = content.find(node => nameOf(node) === 'span');
        if (link) addToc(textContent(children(link)).trim(), link[':@']?.['@_href'], navPath, depth);
        else if (span) {
          const label = textContent(children(span)).trim();
          if (!label) throw invalid('EPUB table of contents contains an empty label.');
          if (toc.length >= 10000) throw invalid('EPUB table of contents is too large.');
          toc.push({ label, chapter: null, fragment: null, depth });
        } else throw invalid('EPUB table of contents contains an invalid entry.');
        for (const child of content.filter(node => nameOf(node) === 'ol')) navList(child, depth + 1);
      }
    }
    const tocNav = findNav(document);
    if (!tocNav) throw invalid('EPUB navigation has no table of contents.');
    for (const ol of children(tocNav).filter(node => nameOf(node) === 'ol')) navList(ol, 0);
  } else if (book.spine['@_toc']) {
    const ncx = manifest.get(book.spine['@_toc']);
    if (!ncx || ncx['@_media-type'] !== 'application/x-dtbncx+xml') throw invalid('EPUB navigation is invalid.');
    const ncxPath = archivePath(opfPath, ncx['@_href']);
    const document = parseXml(files.get(ncxPath));
    if (!document.ncx?.navMap) throw invalid('EPUB navigation is invalid.');
    function navPoints(points, depth) {
      if (depth > 64) throw invalid('EPUB navigation is too deep.');
      for (const point of list(points)) {
        addToc(valueText(point?.navLabel?.text), point?.content?.['@_src'], ncxPath, depth);
        navPoints(point?.navPoint, depth + 1);
      }
    }
    navPoints(document.ncx.navMap.navPoint, 0);
  }
  if ((nav || book.spine['@_toc']) && !toc.length) throw invalid('EPUB table of contents is empty.');
  const chapters = pending.map((chapter, index) => {
    const { html, paragraphs } = richChapter(chapter.html, chapter.path, chapterPaths, assetsByPath);
    return {
      title: toc.find(entry => entry.chapter === index && !entry.fragment)?.label || `Chapter ${index + 1}`,
      text: chapter.text,
      html,
      paragraphs,
    };
  });
  if (chapters.reduce((sum, chapter) => sum + chapter.html.length, 0) > MAX_EXTRACTED_BYTES) {
    throw invalid('EPUB rich content is too large.');
  }
  return { title, chapters, creators, authors, language, identifiers, series, cover: cover || null, assets, toc };
}

module.exports = { MAX_ARCHIVE_BYTES, parseEpub };
