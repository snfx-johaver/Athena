(function (root) {
  'use strict';
  const escape = value => String(value ?? '').replace(/[&<>"']/g, character =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]);

  function render(book, collections, matches, dictionary, providerSettings) {
    const metadata = book.metadata || {};
    const toc = book.toc?.length ? book.toc : book.chapters.map((chapter, index) =>
      ({ chapter: index, label: chapter.title, depth: 0 }));
    return `<div class="book-reader-tools">
      <details><summary>Contents</summary><div class="book-popover"><div data-book-panel>${toc.map((entry, index) =>
        Number.isInteger(entry.chapter)
          ? `<button type="button" data-book-toc="${index}" style="padding-left:${Math.min(5, entry.depth || 0) * 12 + 8}px">${escape(entry.label)}</button>`
          : `<strong>${escape(entry.label)}</strong>`).join('')}</div></div></details>
      <details><summary>Search this book</summary><div class="book-popover"><form data-book-search><label>Find text
        <input name="query" type="search" maxlength="200" required></label><button>Search</button></form>
        <div data-book-panel>${matches.map((match, index) => `<button type="button" data-book-match="${index}">
          Chapter ${match.chapter + 1} · ${escape(match.preview)}</button>`).join('')}</div></div></details>
      <details><summary>English dictionary</summary><div class="book-popover">
        ${providerSettings?.dictionary_url ? `<form data-book-dictionary><label>Word
          <input name="word" maxlength="80" required value="${escape(dictionary?.word || '')}"></label>
          <button type="button" data-book-dictionary-selection>Use selected word</button><button>Look up</button>
          <small>The word is sent to your configured dictionary provider.</small></form>
          <div data-book-panel>${dictionary ? dictionary.definitions.map(item =>
    `<div><strong>${escape(item.part)}</strong><p>${escape(item.definition)}</p>
        ${item.example ? `<p>${escape(item.example)}</p>` : ''}</div>`).join('') : ''}</div>`
    : providerSettings ? '<p data-book-panel>English dictionary is not configured. Configure it in the Books library.</p>'
      : '<p data-book-panel>Dictionary settings are unavailable.</p>'}</div></details>
      <details><summary>Bookmarks &amp; notes (${book.notes.length})</summary><div class="book-popover"><div data-book-panel>
        <div class="reader-actions"><button type="button" data-book-note="bookmark">Bookmark</button>
        <button type="button" data-book-note="highlight">Highlight selection</button>
        <button type="button" data-book-note="note">Note</button></div>
        ${book.notes.map(note => `<div class="book-note"><button type="button" data-open-note="${escape(note.id)}">
          Chapter ${note.chapter + 1} · ${escape(note.kind)}${note.quote ? ` · ${escape(note.quote)}` : ''}${note.body ? ` · ${escape(note.body)}` : ''}${note.anchor_stale ? ' · position is stale' : ''}</button>
          <button type="button" data-edit-note="${escape(note.id)}">Edit</button>
          <button type="button" data-delete-note="${escape(note.id)}">Delete</button></div>`).join('')}</div></div></details>
      <details><summary>Book details</summary><div class="book-popover"><form data-book-metadata>
        <label>Title <input name="title" maxlength="500" required value="${escape(book.title)}"></label>
        <label>Authors (one per line) <textarea name="authors">${escape((metadata.authors || []).join('\n'))}</textarea></label>
        <label>Other creators (one per line) <textarea name="creators">${escape((metadata.creators || []).join('\n'))}</textarea></label>
        <label>Series <input name="series" maxlength="200" value="${escape(metadata.series?.name || '')}"></label>
        <label>Series position <input name="seriesPosition" maxlength="40" value="${escape(metadata.series?.position || '')}"></label>
        <button>Save details</button></form>
        <div data-book-panel><strong>Collections</strong>${collections.map(row => `<label><input type="checkbox" data-book-collection="${escape(row.id)}"
          ${book.collections.some(item => item.id === row.id) ? 'checked' : ''}> ${escape(row.name)}</label>`).join('')}</div></div></details>
      <button type="button" data-book-lights>Lights out</button>
      <button type="button" data-offline-book>Save offline</button><button type="button" data-speak-book>Read aloud</button>
      <button type="button" data-book-delete>Remove book</button></div>`;
  }
  root.SNFXReaderBookTools = { render };
})(window);
