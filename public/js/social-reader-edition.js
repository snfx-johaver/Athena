(function (root) {
  'use strict';

  function layout(entries, width, metadata) {
    const capacity = Math.max(1, Math.min(5, Math.floor((Math.max(0, width) + 16) / 260)));
    const sections = [];
    if (metadata?.sections) {
      const byId = new Map(entries.map(entry => [entry.id, entry])), used = new Set();
      for (const item of metadata.sections) {
        const sectionEntries = item.entry_ids.map(id => {
          if (!byId.has(id) || used.has(id)) throw new Error('Edition section metadata does not match its stories.');
          used.add(id);
          return byId.get(id);
        });
        if (sectionEntries.length) sections.push({ name: item.title, id: item.id, entries: sectionEntries, start: 0, count: 0 });
      }
      if (used.size !== entries.length) throw new Error('Edition section metadata omits stories.');
    } else {
      for (const entry of entries) {
        const name = entry.folder || 'Stories';
        let section = sections[sections.length - 1];
        if (!section || section.name !== name) {
          section = { name, id: entry.id, entries: [], start: 0, count: 0 };
          sections.push(section);
        }
        section.entries.push(entry);
      }
    }
    const pages = [{ kind: 'cover' }];
    for (const section of sections) {
      section.start = pages.length;
      for (let i = 0; i < section.entries.length; i += capacity) {
        pages.push({ kind: 'section', section, entries: section.entries.slice(i, i + capacity), offset: i });
      }
      section.count = pages.length - section.start;
    }
    pages.push({ kind: 'end' });
    const segments = [{ name: 'Cover', start: 0, count: 1 },
      ...sections.map(section => ({ name: section.name, start: section.start, count: section.count })),
      { name: 'The end', start: pages.length - 1, count: 1 }];
    return { pages, sections, segments };
  }

  function anchor(page) {
    if (!page || page.kind === 'cover') return { kind: 'cover' };
    if (page.kind === 'end') return { kind: 'end' };
    return page.offset === 0 ? { kind: 'section', id: page.section.id }
      : { kind: 'story', id: page.entries[0].id };
  }

  function restore(model, saved) {
    if (!saved || saved.kind === 'cover') return 0;
    if (saved.kind === 'end') return model.pages.length - 1;
    const index = model.pages.findIndex(page => page.kind === 'section' &&
      (saved.kind === 'section' ? page.section.id === saved.id && page.offset === 0
        : page.entries.some(entry => entry.id === saved.id)));
    return index < 0 ? 0 : index;
  }

  root.SNFXReaderEdition = { layout, anchor, restore };
})(typeof window === 'undefined' ? globalThis : window);
