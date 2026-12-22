'use strict';

const yauzl = require('yauzl');
const { crc32 } = require('node:zlib');
const { XMLParser, XMLValidator } = require('fast-xml-parser');
const sanitize = require('sanitize-html');
const { convert } = require('html-to-text');

const MAX_ARCHIVE_BYTES = 3 * 1024 * 1024;
const MAX_EXTRACTED_BYTES = 12 * 1024 * 1024;
const MAX_FILE_BYTES = 2 * 1024 * 1024;
const MAX_FILES = 1000;
const MAX_CHAPTERS = 200;
const parser = new XMLParser({ ignoreAttributes: false, removeNSPrefix: true, parseTagValue: false });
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
            || files.has(name)) return fail('EPUB contains an unsafe or duplicate path.');
        if (entry.isEncrypted()) return fail('Encrypted EPUB files are not supported.');
        if (/\/$/.test(name)) return zip.readEntry();
        if (name === 'META-INF/encryption.xml') return fail('DRM or encrypted EPUB files are not supported.');
        if (!/\.(?:xml|opf|xhtml|html|htm)$/i.test(name)) return zip.readEntry();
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
            files.set(name, Buffer.concat(chunks).toString('utf8'));
            zip.readEntry();
          });
        });
      });
      zip.readEntry();
    });
  });
}

function parseXml(raw) {
  if (typeof raw !== 'string' || /<!DOCTYPE|<!ENTITY/i.test(raw) || XMLValidator.validate(raw) !== true) {
    throw invalid('EPUB metadata is invalid.');
  }
  return parser.parse(raw);
}

function archivePath(base, relative) {
  if (typeof relative !== 'string' || !relative || relative.includes('\\')) throw invalid('EPUB has an invalid chapter path.');
  let url, pathname;
  try {
    url = new URL(relative, 'https://epub.invalid/' + base);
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
  for (const item of list(book.manifest.item)) {
    if (item?.['@_id'] && item?.['@_href']) manifest.set(item['@_id'], item);
  }
  const titleValue = list(book.metadata?.title)[0];
  const title = convert(sanitize(typeof titleValue === 'string' ? titleValue : String(titleValue?.['#text'] || ''),
    { allowedTags: [], allowedAttributes: {} }), { wordwrap: false }).trim().slice(0, 500) || 'Untitled book';
  const chapters = [];
  let length = 0;
  for (const ref of list(book.spine.itemref)) {
    if (ref?.['@_linear'] === 'no') continue;
    const item = manifest.get(ref?.['@_idref']);
    if (!item || !['application/xhtml+xml', 'text/html'].includes(item['@_media-type'])) {
      throw invalid('EPUB contains an unsupported reading-order item.');
    }
    const path = archivePath(opfPath, item['@_href']);
    const html = files.get(path);
    if (typeof html !== 'string') throw invalid('EPUB chapter is missing.');
    const clean = convert(sanitize(html, { allowedTags: ['p', 'br', 'div', 'h1', 'h2', 'h3', 'h4', 'li', 'ul', 'ol'],
      allowedAttributes: {} }), { wordwrap: false }).trim();
    if (!clean) continue;
    length += clean.length;
    if (length > MAX_EXTRACTED_BYTES || chapters.length >= MAX_CHAPTERS) throw invalid('EPUB book is too large.');
    chapters.push({ title: `Chapter ${chapters.length + 1}`, text: clean });
  }
  if (!chapters.length) throw invalid('EPUB contains no readable chapters.');
  return { title, chapters };
}

module.exports = { MAX_ARCHIVE_BYTES, parseEpub };
