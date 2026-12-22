'use strict';

const assert = require('node:assert/strict');
const { crc32 } = require('node:zlib');
const { parseEpub, MAX_ARCHIVE_BYTES } = require('../social/readerEpub');

function zip(entries) {
  const local = [], central = [];
  let offset = 0;
  for (const [name, value] of entries) {
    const file = Buffer.from(name), data = Buffer.from(value), checksum = crc32(data);
    const header = Buffer.alloc(30), directory = Buffer.alloc(46);
    header.writeUInt32LE(0x04034b50, 0); header.writeUInt16LE(20, 4); header.writeUInt16LE(0x800, 6);
    header.writeUInt32LE(checksum, 14); header.writeUInt32LE(data.length, 18); header.writeUInt32LE(data.length, 22);
    header.writeUInt16LE(file.length, 26);
    directory.writeUInt32LE(0x02014b50, 0); directory.writeUInt16LE(20, 4); directory.writeUInt16LE(20, 6);
    directory.writeUInt16LE(0x800, 8); directory.writeUInt32LE(checksum, 16);
    directory.writeUInt32LE(data.length, 20); directory.writeUInt32LE(data.length, 24);
    directory.writeUInt16LE(file.length, 28); directory.writeUInt32LE(offset, 42);
    local.push(header, file, data); central.push(directory, file);
    offset += header.length + file.length + data.length;
  }
  const directory = Buffer.concat(central), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(directory.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, directory, end]);
}

const container = ['META-INF/container.xml', '<container><rootfiles><rootfile full-path="OEBPS/book.opf"/></rootfiles></container>'];
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
const chapter1 = '<html><body><h1 id="start">First</h1><p>Hello <em>😀world</em>!</p><p>Line\r\none\rtwo&#13;three\0four</p><ul><li>Item</li></ul><p><a href="two.xhtml#part">next</a><img src="pic.png" alt="Picture"/><script>alert(1)</script></p></body></html>';
const chapter2 = '<html><body><h1 id="part">Second</h1><p>More.</p></body></html>';

function fixture(opf, extra = [], first = chapter1, image = png) {
  return zip([container, ['OEBPS/book.opf', opf], ['OEBPS/one.xhtml', first],
    ['OEBPS/two.xhtml', chapter2], ['OEBPS/pic.png', image], ...extra]);
}

async function main() {
  const opf3 = `<package xmlns:dc="http://purl.org/dc/elements/1.1/">
    <metadata><dc:title>Book</dc:title><dc:creator id="author">Author</dc:creator><dc:creator>Unknown role</dc:creator><dc:language>en</dc:language>
    <meta refines="#author" property="role">aut</meta>
    <dc:identifier>urn:test:1</dc:identifier><meta id="series" property="belongs-to-collection">Series</meta>
    <meta refines="#series" property="collection-type">series</meta>
    <meta refines="#series" property="group-position">2</meta></metadata>
    <manifest><item id="one" href="one.xhtml" media-type="application/xhtml+xml"/>
    <item id="two" href="two.xhtml" media-type="application/xhtml+xml"/>
    <item id="pic" href="pic.png" media-type="image/png" properties="cover-image"/>
    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/></manifest>
    <spine><itemref idref="one"/><itemref idref="two"/></spine></package>`;
  const nav = '<html xmlns:epub="http://www.idpf.org/2007/ops"><body><nav epub:type="toc"><ol><li><a href="two.xhtml">Second <em>label</em></a><ol><li><a href="one.xhtml#start">Start</a></li></ol></li><li><a href="one.xhtml">First label</a></li></ol></nav></body></html>';
  const book = await parseEpub(fixture(opf3, [['OEBPS/nav.xhtml', nav]]));
  assert.deepEqual(book.authors, ['Author']);
  assert.deepEqual(book.creators, ['Author', 'Unknown role']);
  assert.equal(book.language, 'en');
  assert.deepEqual(book.identifiers, ['urn:test:1']);
  assert.deepEqual(book.series, { name: 'Series', position: '2' });
  assert.deepEqual(book.toc, [
    { label: 'Second label', chapter: 1, fragment: null, depth: 0 },
    { label: 'Start', chapter: 0, fragment: 'start', depth: 1 },
    { label: 'First label', chapter: 0, fragment: null, depth: 0 },
  ]);
  assert.deepEqual(book.chapters.map(chapter => chapter.title), ['First label', 'Second label']);
  assert.equal(book.assets.length, 1);
  assert.equal(book.cover, book.assets[0].id);
  assert.deepEqual(Buffer.from(book.assets[0].data, 'base64'), png);
  assert.match(book.chapters[0].html, /<em>😀world<\/em>/);
  assert.match(book.chapters[0].html, /data-epub-chapter="1"/);
  assert.match(book.chapters[0].html, new RegExp(`data-epub-asset="${book.cover}"`));
  assert.doesNotMatch(book.chapters[0].html, /script|alert|src=|href=/);
  assert.ok(book.chapters[0].paragraphs.some(paragraph => paragraph.text === 'Hello 😀world!'));
  assert.ok(book.chapters[0].paragraphs.some(paragraph => paragraph.text === 'Line\none\ntwo\nthreefour'));
  assert.match(book.chapters[0].text, /Hello/);

  const opf2 = `<package><metadata><title>Legacy</title><creator>A</creator><meta name="cover" content="pic"/>
    <meta name="calibre:series" content="Saga"/><meta name="calibre:series_index" content="3"/></metadata>
    <manifest><item id="one" href="one.xhtml" media-type="application/xhtml+xml"/>
    <item id="two" href="two.xhtml" media-type="application/xhtml+xml"/>
    <item id="pic" href="pic.png" media-type="image/png"/>
    <item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/></manifest>
    <spine toc="ncx"><itemref idref="two"/><itemref idref="one"/></spine></package>`;
  const ncx = '<ncx><navMap><navPoint><navLabel><text>First</text></navLabel><content src="one.xhtml#start"/></navPoint></navMap></ncx>';
  const legacy = await parseEpub(fixture(opf2, [['OEBPS/toc.ncx', ncx]]));
  assert.equal(legacy.cover, legacy.assets[0].id);
  assert.deepEqual(legacy.series, { name: 'Saga', position: '3' });
  assert.deepEqual(legacy.toc, [{ label: 'First', chapter: 1, fragment: 'start', depth: 0 }]);
  assert.equal(legacy.language, null);
  assert.deepEqual(legacy.identifiers, []);

  const minimal = '<package><metadata><title>Minimal</title></metadata><manifest><item id="one" href="one.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="one"/></spine></package>';
  const plain = await parseEpub(fixture(minimal));
  assert.deepEqual([plain.creators, plain.authors, plain.identifiers, plain.language, plain.series, plain.cover, plain.toc],
    [[], [], [], null, null, null, []]);
  for (const [markup, expected] of [
    ['<pre>\nfirst\nsecond</pre>', 'first\nsecond'],
    ['<pre>\n\nfirst\nsecond</pre>', '\nfirst\nsecond'],
    ['<pre>&#10;first &#x1f600;</pre>', 'first 😀'],
    ['<pre>\n<em>first</em></pre>', 'first'],
    ['<pre><em>\nfirst</em></pre>', '\nfirst'],
    ['<pre><br/>\nfirst</pre>', '\nfirst'],
    ['<pre> \nfirst</pre>', ' \nfirst'],
    ['<pre>first\nsecond</pre>', 'first\nsecond'],
  ]) {
    const parsed = await parseEpub(fixture(minimal, [], `<html><body>${markup}</body></html>`));
    assert.deepEqual(parsed.chapters[0].paragraphs.map(paragraph => paragraph.text), Array(4).fill(expected), markup);
  }
  const notSeries = await parseEpub(fixture(opf3.replace('>series</meta>', '>set</meta>'), [['OEBPS/nav.xhtml', nav]]));
  assert.equal(notSeries.series, null);
  const hostile = '<html><body><p onclick="evil()">Safe <a href="javascript:evil()">bad</a><a href="https://example.com/">external</a><img src="https://example.com/pic.png" onerror="evil()"/><iframe src="https://example.com/">frame</iframe><style>body{display:none}</style><script>evil()</script></p></body></html>';
  const sanitized = await parseEpub(fixture(minimal, [], hostile));
  assert.match(sanitized.chapters[0].html, /data-epub-external="https:\/\/example.com\/"/);
  assert.doesNotMatch(sanitized.chapters[0].html, /javascript:|onclick|onerror|iframe|style|script|src=/);
  const illustrated = await parseEpub(fixture(opf3, [['OEBPS/nav.xhtml', nav]],
    '<html><body><img src="pic.png" alt="Cover"/></body></html>'));
  assert.equal(illustrated.chapters[0].text, '');
  assert.match(illustrated.chapters[0].html, /data-epub-asset=/);
  await assert.rejects(parseEpub(fixture(opf3)), /metadata|navigation/);
  await assert.rejects(parseEpub(fixture(opf3.replace('pic.png', 'missing.png'), [['OEBPS/nav.xhtml', nav]])), /image/);
  await assert.rejects(parseEpub(fixture(opf3, [['OEBPS/nav.xhtml', nav]], chapter1, Buffer.from('not png'))), /image/);
  await assert.rejects(parseEpub(fixture(opf3, [['OEBPS/nav.xhtml', nav.replace('two.xhtml', 'missing.xhtml')]])), /contents/);
  const corrupted = fixture(minimal);
  const payload = corrupted.indexOf(Buffer.from(chapter1));
  assert.notEqual(payload, -1);
  corrupted[payload] ^= 1;
  await assert.rejects(parseEpub(corrupted), /corrupt/);
  await assert.rejects(parseEpub(zip([container, ['OEBPS/book.opf', '<!DOCTYPE package><package/>']])), /metadata/);
  await assert.rejects(parseEpub(zip([['META-INF/encryption.xml', '<encryption/>']])), /encrypted|DRM/);
  await assert.rejects(parseEpub(zip([['ignored.bin', 'a'], ['ignored.bin', 'b']])), /duplicate/);
  await assert.rejects(parseEpub(Buffer.alloc(MAX_ARCHIVE_BYTES + 1)), /large/);
  console.log('social reader rich EPUB tests passed');
}

main().catch(error => { console.error(error); process.exitCode = 1; });
