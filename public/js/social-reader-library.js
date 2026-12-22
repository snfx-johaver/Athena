(function (root) {
  'use strict';

  const escape = value => String(value ?? '').replace(/[&<>"']/g, character =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]);
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const hash = /^[0-9a-f]{64}$/;

  function cover(book) {
    const id = book.metadata?.cover;
    const path = `/social/api/reader/books/${book.id}/assets/${id}`;
    return uuid.test(book.id) && hash.test(id || '') && book.cover_url === path
      ? `<img src="${escape(path)}" alt="" loading="lazy">`
      : '<span aria-hidden="true">✦</span>';
  }

  function create(container, { request, openBook, onPreferences }) {
    const listeners = new AbortController();
    const state = { books: [], collections: [], stats: null, next: null, search: '', status: '',
      sort: 'updated', collection: '', loading: false, error: '', settings: null, settingsError: '', catalog: null };
    let generation = 0;
    const options = (values, selected) => values.map(([value, label]) =>
      `<option value="${escape(value)}"${value === selected ? ' selected' : ''}>${escape(label)}</option>`).join('');
    function render() {
      const stats = state.stats;
      const current = state.books.find(book => book.status === 'in_progress');
      const openSettings = container.querySelector('[data-provider-settings]')?.open;
      const openCatalog = container.querySelector('[data-catalog-panel]')?.open;
      container.innerHTML = `<div class="book-library"><fieldset class="book-library-fields"${state.loading ? ' disabled' : ''}>
        <header class="book-library-intro"><div><span class="reader-eyebrow">YOUR COLLECTION</span>
          <h2>Books for a quieter moment.</h2><p>Your reading, all in one place.</p></div>
          <label class="book-import">Import EPUB <input type="file" data-book-upload accept=".epub,application/epub+zip"></label></header>
        ${current ? `<section class="book-featured"><div><span class="reader-eyebrow">CONTINUE READING</span>
          <h3>${escape(current.title)}</h3><p>${escape((current.metadata?.authors || []).join(', ') || (current.metadata?.creators || []).join(', ') || 'Unknown author')}</p>
          <progress max="1" value="${Number(current.whole_progress) || 0}" aria-label="Book progress"></progress>
          <p>${Math.round((current.whole_progress || 0) * 100)}% read</p>
          <button type="button" data-library-continue="${escape(current.id)}">Continue reading</button></div>
          <div class="book-featured-cover"><span class="book-cover">${cover(current)}</span></div></section>` : ''}
        <div class="book-library-stats">${stats ? `<span><strong>${stats.total}</strong> books</span>
          <span><strong>${stats.in_progress}</strong> reading</span><span><strong>${stats.completed_this_year}</strong> finished in ${stats.year}</span>
          <form data-library-goal><label>Annual goal <input name="goal" type="number" min="0" max="10000" value="${stats.annual_goal}"></label>
            <button type="submit">Save goal</button></form>` : ''}</div>
        <form class="book-library-filters" data-library-filters>
          <label>Search books <input name="search" type="search" maxlength="200" value="${escape(state.search)}"></label>
          <label>Status <select name="status">${options([['', 'All books'], ['unread', 'Unread'], ['in_progress', 'Reading'], ['completed', 'Finished']], state.status)}</select></label>
          <label>Sort <select name="sort">${options([['updated', 'Recently read'], ['created', 'Recently added'], ['title', 'Title'], ['author', 'Author'], ['progress', 'Progress']], state.sort)}</select></label>
          <label>Collection <select name="collection">${options([['', 'All collections'], ...state.collections.map(row => [row.id, row.name])], state.collection)}</select></label>
          <button type="submit">Apply</button></form>
        <details class="book-collections"><summary>Manage collections</summary>
          <form data-collection-create><label>New collection <input name="name" maxlength="80" required></label><button>Create</button></form>
          ${state.collections.map(row => `<div><span>${escape(row.name)} · ${row.book_count ?? 0} books</span>
            <button type="button" data-collection-rename="${escape(row.id)}">Rename</button>
            <button type="button" data-collection-delete="${escape(row.id)}">Delete</button></div>`).join('')}</details>
        <details class="book-providers" data-provider-settings${openSettings ? ' open' : ''}><summary>Optional book providers</summary>
          <p>These are off until configured. Catalog requests and dictionary words are sent to the configured providers.
          Only public, credential-free URLs are supported.</p>
          ${state.settings ? `<form data-provider-form><label>OPDS catalog URL
            <input name="catalog" type="url" maxlength="2000" value="${escape(state.settings?.catalog_url || '')}"></label>
            <label>English dictionary JSON URL template (use {word})
            <input name="dictionary" type="text" maxlength="2000" value="${escape(state.settings?.dictionary_url || '')}"></label>
            <button type="submit">Save providers</button></form>`
    : `<p role="status">${escape(state.settingsError || 'Provider settings are unavailable.')}</p>`}</details>
        <details class="book-providers" data-catalog-panel${openCatalog ? ' open' : ''}><summary>Browse OPDS catalog</summary>
          ${!state.settings ? '<p>Provider settings are unavailable.</p>'
    : state.settings.catalog_url ? '<button type="button" data-catalog-root>Open catalog</button>'
      : '<p>OPDS catalog is not configured.</p>'}
          ${state.catalog ? `<h3>${escape(state.catalog.title)}</h3>
            <div class="book-catalog-nav">${state.catalog.navigation.map((link, index) =>
    `<button type="button" data-catalog-page="${index}">${escape(link.title)}</button>`).join('')}</div>
            ${state.catalog.books.map((item, index) => `<div class="book-catalog-item"><strong>${escape(item.title)}</strong>
              <span>${escape(item.author)}</span><p>${escape(item.description)}</p>
              ${item.acquisition_url ? `<button type="button" data-catalog-import="${index}">Import open-access EPUB</button>`
    : '<span>Open-access EPUB unavailable</span>'}</div>`).join('')}` : ''}</details>
        <p class="book-library-status" role="status" aria-live="polite">${escape(state.error || (state.loading ? 'Loading books…' : ''))}</p>
        <div class="book-grid">${state.books.map(book => `<button type="button" class="book-card" data-library-open="${escape(book.id)}">
          <span class="book-cover">${cover(book)}</span><strong>${escape(book.title)}</strong>
          <span>${escape((book.metadata?.authors || []).join(', ') || (book.metadata?.creators || []).join(', ') || 'Unknown author')}</span>
          ${book.metadata?.series?.name ? `<span>${escape(book.metadata.series.name)}${book.metadata.series.position ? ` · ${escape(book.metadata.series.position)}` : ''}</span>` : ''}
          <span>${Math.round((book.whole_progress || 0) * 100)}% · ${book.status === 'in_progress' ? 'Reading' : book.status === 'completed' ? 'Finished' : 'Unread'}</span>
          <progress max="1" value="${Number(book.whole_progress) || 0}" aria-label="Book progress"></progress></button>`).join('')}</div>
        ${!state.loading && !state.books.length ? '<p class="reader-muted">No books match this view.</p>' : ''}
        ${state.next !== null ? '<button type="button" data-library-more>Load more books</button>' : ''}</fieldset></div>`;
    }
    async function refresh(append = false) {
      const token = ++generation;
      state.loading = true; state.error = ''; render();
      const query = new URLSearchParams({ limit: '24', offset: String(append ? state.next : 0), sort: state.sort });
      if (state.search) query.set('search', state.search);
      if (state.status) query.set('status', state.status);
      if (state.collection) query.set('collection_id', state.collection);
      try {
        const [result, collections, stats, preferences] = await Promise.all([
          request('/books?' + query), request('/books/collections'), request('/books/stats'),
          request('/preferences').then(value => ({ value }), error => ({ error: error.message })),
        ]);
        if (token !== generation || listeners.signal.aborted) return;
        state.books = append ? [...state.books, ...result.books] : result.books;
        state.next = result.next_offset;
        state.collections = collections.collections;
        state.stats = stats;
        const settings = preferences.value?.preferences?.books || null;
        if (state.settings?.catalog_url !== settings?.catalog_url) state.catalog = null;
        state.settings = settings;
        state.settingsError = preferences.error ? `Provider settings unavailable: ${preferences.error}` : '';
      } catch (error) {
        if (token === generation && !listeners.signal.aborted) state.error = error.message;
      } finally {
        if (token === generation && !listeners.signal.aborted) { state.loading = false; render(); }
      }
    }
    async function operation(work) {
      if (state.loading) return;
      state.loading = true; state.error = ''; render();
      try { await work(); await refresh(); }
      catch (error) {
        if (!listeners.signal.aborted) { state.loading = false; state.error = error.message; render(); }
      }
    }
    container.addEventListener('submit', event => {
      if (event.target.matches('[data-library-filters]')) {
        event.preventDefault();
        const data = new FormData(event.target);
        Object.assign(state, { search: String(data.get('search')).trim(), status: data.get('status'),
          sort: data.get('sort'), collection: data.get('collection') });
        void refresh();
      } else if (event.target.matches('[data-collection-create]')) {
        event.preventDefault();
        const name = new FormData(event.target).get('name');
        void operation(() => request('/books/collections', 'POST', { name }));
      } else if (event.target.matches('[data-library-goal]')) {
        event.preventDefault();
        const goal = Number(new FormData(event.target).get('goal'));
        void operation(async () => {
          if (!Number.isInteger(goal) || goal < 0 || goal > 10000) throw new Error('Enter a goal between 0 and 10000.');
          const current = await request('/preferences');
          const updated = await request('/preferences', 'PATCH',
            { revision: current.revision, changes: { books: { annual_goal: goal } } });
          onPreferences(updated);
        });
      } else if (event.target.matches('[data-provider-form]')) {
        event.preventDefault();
        const data = new FormData(event.target);
        const catalog_url = String(data.get('catalog')).trim();
        const dictionary_url = String(data.get('dictionary')).trim();
        void operation(async () => {
          const current = await request('/preferences');
          const updated = await request('/preferences', 'PATCH',
            { revision: current.revision, changes: { books: { catalog_url, dictionary_url } } });
          state.catalog = null;
          onPreferences(updated);
        });
      }
    }, { signal: listeners.signal });
    container.addEventListener('click', event => {
      const open = event.target.closest('[data-library-open]');
      const resume = event.target.closest('[data-library-continue]');
      const rename = event.target.closest('[data-collection-rename]');
      const remove = event.target.closest('[data-collection-delete]');
      const catalogPage = event.target.closest('[data-catalog-page]');
      const catalogImport = event.target.closest('[data-catalog-import]');
      if (open) openBook(open.dataset.libraryOpen);
      if (resume) openBook(resume.dataset.libraryContinue);
      if (event.target.closest('[data-library-more]') && state.next !== null && !state.loading) void refresh(true);
      if (event.target.closest('[data-catalog-root]')) void operation(async () => {
        state.catalog = await request('/books/provider/catalog', 'POST', {});
      });
      if (catalogPage && state.catalog) {
        const page = state.catalog.navigation[Number(catalogPage.dataset.catalogPage)];
        if (page) void operation(async () => {
          state.catalog = await request('/books/provider/catalog', 'POST', { url: page.url });
        });
      }
      if (catalogImport && state.catalog) {
        const item = state.catalog.books[Number(catalogImport.dataset.catalogImport)];
        if (item?.acquisition_url) void operation(async () => {
          const added = await request('/books/provider/catalog/import', 'POST',
            { url: state.catalog.url, acquisition_url: item.acquisition_url });
          openBook(added.id);
        });
      }
      if (rename || remove) {
        const row = state.collections.find(item => item.id === (rename || remove).dataset[rename ? 'collectionRename' : 'collectionDelete']);
        if (!row) return;
        if (rename) {
          const name = root.prompt('Collection name', row.name);
          if (name !== null && name.trim()) void operation(() => request('/books/collections/' + encodeURIComponent(row.id),
            'PATCH', { name: name.trim(), revision: row.revision }));
        } else if (root.confirm(`Delete collection “${row.name}”? Books will remain in your library.`)) {
          void operation(async () => {
            await request('/books/collections/' + encodeURIComponent(row.id), 'DELETE', { revision: row.revision });
            if (state.collection === row.id) state.collection = '';
          });
        }
      }
    }, { signal: listeners.signal });
    return { refresh, collections() { return state.collections; }, settings() { return state.settings; },
      destroy() { generation++; listeners.abort(); container.replaceChildren(); } };
  }

  root.SNFXReaderLibrary = { create };
})(window);
