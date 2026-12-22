(function (root) {
  'use strict';

  const escape = value => String(value ?? '').replace(/[&<>"']/g, c =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

  function create(options) {
    let snapshot = null, history = [], past = false, undoWeight = null, stopped = false;
    const anchors = new Map();
    const key = `snfx-reader-places:${options.accountScope}`;

    function active() {
      if (stopped || !options.active()) throw new Error('The active Reader session changed.');
    }
    function online() {
      if (!options.online()) throw new Error('This edition action is unavailable offline.');
    }
    function anchorFor(id) {
      return anchors.get(id) || null;
    }
    function remember() {
      if (!snapshot?.edition?.id) return;
      const anchor = options.anchor();
      if (!anchor) return;
      anchors.set(snapshot.edition.id, anchor);
      if (options.storage) {
        try {
          options.storage.setItem(key, JSON.stringify(Object.fromEntries(anchors)));
        } catch (error) {
          options.storageError(error);
        }
      }
    }
    if (options.storage) {
      try {
        const saved = JSON.parse(options.storage.getItem(key) || '{}');
        if (saved && typeof saved === 'object' && !Array.isArray(saved)) {
          for (const [id, anchor] of Object.entries(saved)) {
            if (anchor && ['cover', 'end', 'section', 'story'].includes(anchor.kind) &&
                (anchor.kind === 'cover' || anchor.kind === 'end' || typeof anchor.id === 'string')) anchors.set(id, anchor);
          }
        }
      } catch (error) {
        options.storageError(error);
      }
    }
    function accept(result, restore = false, switchView = false) {
      active();
      if (!result?.edition || !Array.isArray(result.entries)) throw new Error('The server did not return an edition.');
      snapshot = result;
      options.apply(result, restore ? anchorFor(result.edition.id) : null, switchView);
      options.changed();
    }
    async function request(path, method, body) {
      active();
      const result = await options.request(path, method, body);
      active();
      return result;
    }
    async function switchTo(id, isPast) {
      online();
      remember();
      const result = await request('/edition?issue=' + encodeURIComponent(id));
      past = isPast;
      accept(result, true, true);
    }
    function issue() {
      if (!snapshot?.edition) throw new Error('No edition is open.');
      return snapshot.edition;
    }
    async function mutate(operation, entryId) {
      online();
      const edition = issue();
      const anchor = options.anchor();
      const result = await request('/edition/' + operation, 'POST', {
        edition_id: edition.id, revision: edition.revision, ...(entryId ? { entry_id: entryId } : {}),
      });
      if (anchor) anchors.set(edition.id, anchor);
      accept(result, true);
    }
    async function weights(body) {
      online();
      const revision = options.preferences()?.revision;
      if (!Number.isInteger(revision)) throw new Error('Edition preferences are unavailable.');
      const result = await request('/edition/weights', 'PUT', { ...body, revision });
      if (!result.preferences?.today || !Number.isInteger(result.revision)) throw new Error('The server did not confirm edition preferences.');
      options.setPreferences(result);
      return result;
    }
    return {
      initial(result) {
        past = false;
        accept(result, true);
      },
      receive(result) { accept(result); },
      async observe() {
        const id = issue().id, revision = issue().revision;
        const result = await request('/edition?issue=' + encodeURIComponent(id));
        if (issue().id !== id || issue().revision !== revision) return;
        if (!result?.edition || result.edition.id !== id) throw new Error('The server did not return the open edition.');
        Object.assign(snapshot, { new_count: result.new_count, new_edition: result.new_edition,
          reading_week: result.reading_week, held_for_tomorrow: result.held_for_tomorrow });
        snapshot.edition.ai_note = result.edition.ai_note;
        options.aiChanged?.(result.edition);
        options.changed();
      },
      async reload() {
        const result = await request('/edition?issue=' + encodeURIComponent(issue().id));
        accept(result);
      },
      async loadHistory() {
        online();
        const result = await request('/editions');
        if (!Array.isArray(result.editions)) throw new Error('The server did not return edition history.');
        history = result.editions;
        options.changed();
      },
      async open(id) {
        if (!history.some(item => item.id === id)) throw new Error('That edition is not in your history.');
        await switchTo(id, true);
      },
      async current() {
        online();
        remember();
        const result = await request('/edition');
        past = false;
        accept(result, true, true);
      },
      async refresh() {
        online();
        if (past || snapshot?.new_edition) throw new Error('Return to the current edition before binding a new issue.');
        remember();
        const result = await request('/edition/refresh', 'POST');
        past = false;
        accept(result, true, true);
      },
      async add() { await mutate('add'); },
      async lead(id) { await mutate('lead', id); },
      async hold(id) { await mutate('hold', id); },
      async unhold(id) { await mutate('unhold', id); },
      async savePreferences(today) {
        online();
        const revision = options.preferences()?.revision;
        if (!Number.isInteger(revision)) throw new Error('Edition preferences are unavailable.');
        const result = await request('/preferences', 'PATCH', { revision, changes: { today } });
        if (!result.preferences?.today || !Number.isInteger(result.revision)) throw new Error('The server did not confirm edition preferences.');
        options.setPreferences(result);
        options.changed();
      },
      async less(feedId) {
        const result = await weights({ feed_id: feedId, bump: true });
        if (!Number.isFinite(result.before)) throw new Error('The server did not return the previous feed weight.');
        undoWeight = { feedId, weight: result.before };
        options.changed();
      },
      async undoLess() {
        if (!undoWeight) throw new Error('There is no feed preference to undo.');
        await weights({ feed_id: undoWeight.feedId, weight: undoWeight.weight });
        undoWeight = null;
        options.changed();
      },
      remember,
      stop() { stopped = true; },
      get past() { return past; },
      get snapshot() { return snapshot; },
      markup(feeds) {
        if (!snapshot) return '';
        const issue = snapshot.edition, prefs = options.preferences()?.preferences?.today;
        const disabled = !options.online() ? ' disabled' : '';
        const count = snapshot.new_count;
        const completion = snapshot.completion && { total: snapshot.entries.length,
          read: snapshot.entries.filter(entry => entry.is_read).length };
        const week = snapshot.reading_week || [];
        const held = snapshot.held_for_tomorrow || [];
        const folders = [...new Set(feeds.map(feed => feed.folder).filter(Boolean))].sort();
        return `<div class="reader-today-tools">
          ${snapshot.new_edition && !past ? `<span>A new edition is ready. <button type="button" data-today-current${disabled}>Open it</button></span>` : ''}
          ${past ? `<span>Earlier edition <button type="button" data-today-current${disabled}>Return to current</button></span>` : ''}
          ${count > 0 ? `<span>${count} new ${count === 1 ? 'story' : 'stories'} <button type="button" data-today-add${disabled}>Add arrivals</button></span>` : ''}
          <details data-today-menu><summary>Edition</summary><div class="reader-today-panel">
            <div class="reader-today-summary"><strong>${completion ? `${completion.read} of ${completion.total} stories read` : 'Reading progress unavailable'}</strong>
            ${week.length ? `<span>Reading week</span><div class="reader-today-week">${week.map(day => `<span title="${escape(day.date)}">${escape(day.date.slice(5))}<b>${day.read}</b></span>`).join('')}</div>` : ''}</div>
            <button type="button" data-today-refresh${!options.online() || past || snapshot.new_edition ? ' disabled' : ''}>Bind a new issue</button>
            <details data-today-group="history"><summary>Earlier issues</summary>
            <button type="button" data-today-history${disabled}>Show earlier issues</button>
            ${history.map(item => `<button type="button" data-today-issue="${escape(item.id)}"${disabled}${item.id === issue.id ? ' aria-current="true"' : ''}>${escape(item.date)} · ${escape(item.kind)} · ${item.stories} stories</button>`).join('')}
            </details>
            <details data-today-group="curate"><summary>Shape this edition${held.length ? ` · ${held.length} held` : ''}</summary>
            ${held.length ? `<strong>Held for tomorrow</strong>${held.map(item => `<p>${escape(item.title)}${item.edition_id === issue.id ? ` <button type="button" data-today-unhold="${escape(item.entry_id)}"${disabled}>Undo hold</button>` : ''}</p>`).join('')}` : ''}
            ${snapshot.entries.length ? `<label>Story <select data-today-story>${snapshot.entries.map(item => `<option value="${escape(item.id)}">${escape(item.title)}</option>`).join('')}</select></label>
              <div><button type="button" data-today-lead${disabled}>Make lead</button>
              <button type="button" data-today-hold${disabled}>Hold for tomorrow</button>
              <button type="button" data-today-less${disabled}>Less like this</button></div>` : ''}
            ${undoWeight ? `<button type="button" data-today-undo-less${disabled}>Undo less like this</button>` : ''}
            </details>
            ${prefs ? `<details data-today-group="options"><summary>Future editions</summary><form data-today-options>
              <label><input type="checkbox" name="evening"${prefs.evening ? ' checked' : ''}> Evening edition</label>
              <label><input type="checkbox" name="weekend"${prefs.weekend ? ' checked' : ''}> Weekend edition</label>
              ${folders.length ? `<fieldset><legend>Exclude folders</legend>${folders.map(folder => `<label><input type="checkbox" name="folder" value="${escape(folder)}"${prefs.excluded_folders.includes(folder) ? ' checked' : ''}> ${escape(folder)}</label>`).join('')}</fieldset>` : ''}
              ${feeds.length ? `<fieldset><legend>Exclude feeds</legend>${feeds.map(feed => `<label><input type="checkbox" name="feed" value="${escape(feed.id)}"${prefs.excluded_feed_ids.includes(feed.id) ? ' checked' : ''}> ${escape(feed.title)}</label>`).join('')}</fieldset>` : ''}
              <button type="submit"${disabled}>Save edition options</button></form></details>` : ''}
          </div></details></div>`;
      },
    };
  }
  root.SNFXReaderToday = { create };
})(typeof window === 'undefined' ? globalThis : window);
