(function (root) {
  'use strict';

  const tags = new Set(['DIV', 'P', 'SPAN', 'BR', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6',
    'UL', 'OL', 'LI', 'BLOCKQUOTE', 'PRE', 'EM', 'STRONG', 'B', 'I', 'U', 'S',
    'SUP', 'SUB', 'A', 'IMG']);
  const commonAttributes = new Set(['data-epub-id', 'data-epub-paragraph']);
  const extraAttributes = {
    A: new Set(['data-epub-chapter', 'data-epub-fragment', 'data-epub-external']),
    IMG: new Set(['data-epub-asset', 'alt']),
  };
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const assetId = /^[0-9a-f]{64}$/;

  function render(container, chapter, book, options = {}) {
    const content = chapter.reading_content;
    if (!content || !Array.isArray(content.paragraphs) || typeof content.revision !== 'string') {
      throw new Error('Book anchors are unavailable. Reload before reading.');
    }
    const fragment = document.createDocumentFragment();
    if (typeof chapter.html === 'string') {
      const template = document.createElement('template');
      template.innerHTML = chapter.html;
      const nodes = template.content.querySelectorAll('*');
      const anchors = new Map(content.paragraphs.map(item => [item.id, item.text]));
      if (anchors.size !== content.paragraphs.length) throw new Error('Book anchors are invalid.');
      const seen = new Set();
      for (const node of nodes) {
        if (!tags.has(node.tagName) || [...node.attributes].some(attribute =>
          !commonAttributes.has(attribute.name) && !extraAttributes[node.tagName]?.has(attribute.name))) {
          throw new Error('Book content contains unsupported markup.');
        }
        if (node.hasAttribute('data-epub-paragraph')) {
          const number = node.getAttribute('data-epub-paragraph');
          const id = `epub:${number}`;
          if (!/^(0|[1-9]\d*)$/.test(number) || seen.has(id)
              || !anchors.has(id) || node.textContent !== anchors.get(id)) {
            throw new Error('Book text does not match its saved anchors. Reload before reading.');
          }
          seen.add(id);
          node.dataset.paragraph = id;
        }
      }
      if (seen.size !== anchors.size || !seen.has('epub:0')) {
        throw new Error('Book text does not match its saved anchors. Reload before reading.');
      }
      if (!uuid.test(book.id)) throw new Error('Invalid book identity.');
      const assets = new Map((book.assets || []).map(asset => [asset.id, asset]));
      for (const image of template.content.querySelectorAll('img[data-epub-asset]')) {
        const id = image.dataset.epubAsset;
        const asset = assets.get(id);
        const expected = `/social/api/reader/books/${book.id}/assets/${id}`;
        if (assetId.test(id) && asset?.url === expected
            && ['image/png', 'image/jpeg', 'image/gif', 'image/webp'].includes(asset.type)) {
          if (options.resolveAsset) {
            const resolved = options.resolveAsset(id);
            if (resolved) {
              const url = new URL(resolved);
              if (url.protocol !== 'blob:' || url.origin !== root.location.origin) {
                throw new Error('Invalid offline book image.');
              }
              image.src = resolved;
            } else image.dataset.offlineUnavailable = 'true';
          } else image.src = expected;
        }
      }
      fragment.append(template.content);
    } else {
      for (const paragraph of content.paragraphs) {
        const node = document.createElement('p');
        node.dataset.paragraph = paragraph.id;
        node.textContent = paragraph.text;
        fragment.append(node);
      }
    }
    container.replaceChildren(fragment);
  }

  function selection(container, content, selected = root.getSelection()) {
    if (!selected || selected.rangeCount !== 1 || selected.isCollapsed) {
      throw new Error('Select text in this chapter first.');
    }
    const range = selected.getRangeAt(0);
    if (!container.contains(range.startContainer) || !container.contains(range.endContainer)) {
      throw new Error('Select text in this chapter first.');
    }
    const paragraphs = [...container.querySelectorAll('[data-paragraph]')];
    const paragraph = paragraphs.find(node => node.contains(range.startContainer) && node.contains(range.endContainer));
    if (!paragraph) throw new Error('Select text within one paragraph.');
    const before = document.createRange();
    before.selectNodeContents(paragraph);
    before.setEnd(range.startContainer, range.startOffset);
    const start = before.toString().length;
    const quote = range.toString();
    const end = start + quote.length;
    const canonical = content.paragraphs.find(item => item.id === paragraph.dataset.paragraph);
    if (!quote || quote.length > 1000 || !canonical || canonical.text.slice(start, end) !== quote) {
      throw new Error('The selected text cannot be anchored exactly.');
    }
    for (const offset of [start, end]) {
      const left = canonical.text.charCodeAt(offset - 1), right = canonical.text.charCodeAt(offset);
      if (left >= 0xd800 && left <= 0xdbff && right >= 0xdc00 && right <= 0xdfff) {
        throw new Error('The selected text splits a character.');
      }
    }
    return { quote, anchor: { paragraph_id: canonical.id, start, end, content_revision: content.revision } };
  }

  function fragmentPosition(container, fragment, content) {
    const target = [...container.querySelectorAll('[data-epub-id]')].find(node => node.dataset.epubId === fragment);
    const paragraph = target?.closest('[data-paragraph="epub:0"]') || target?.closest('[data-paragraph]');
    if (!target || !paragraph) return null;
    const canonical = content.paragraphs.find(item => item.id === paragraph.dataset.paragraph);
    if (!canonical) return null;
    const range = document.createRange();
    range.selectNodeContents(paragraph);
    if (target === paragraph) range.collapse(true);
    else range.setEndBefore(target);
    return { paragraph_id: canonical.id, offset: range.toString().length, content_revision: content.revision };
  }

  function showHighlights(container, book) {
    if (!root.CSS?.highlights || !root.Highlight) return;
    const ranges = [];
    const content = book.chapters[book.chapter].reading_content;
    const nodes = [...container.querySelectorAll('[data-paragraph]')];
    function point(paragraph, offset) {
      const walker = document.createTreeWalker(paragraph, root.NodeFilter.SHOW_TEXT);
      let node;
      while ((node = walker.nextNode())) {
        if (offset <= node.length) return { node, offset };
        offset -= node.length;
      }
      return null;
    }
    for (const note of book.notes) {
      const anchor = note.anchor;
      if (note.chapter !== book.chapter || note.anchor_stale || !anchor || anchor.start === anchor.end
          || anchor.content_revision !== content.revision) continue;
      const paragraph = nodes.find(node => node.dataset.paragraph === anchor.paragraph_id);
      const canonical = content.paragraphs.find(item => item.id === anchor.paragraph_id);
      if (!paragraph || !canonical || canonical.text.slice(anchor.start, anchor.end) !== note.quote) continue;
      const start = point(paragraph, anchor.start), end = point(paragraph, anchor.end);
      if (!start || !end) continue;
      const range = document.createRange();
      range.setStart(start.node, start.offset); range.setEnd(end.node, end.offset); ranges.push(range);
    }
    root.CSS.highlights.set('reader-book-highlights', new root.Highlight(...ranges));
  }
  function clearHighlights() {
    root.CSS?.highlights?.delete('reader-book-highlights');
  }
  root.SNFXReaderBookContent = { render, selection, fragmentPosition, showHighlights, clearHighlights };
})(window);
