(function (root) {
  'use strict';

  function layout(entries, width, metadata, options = {}) {
    const height = options.height || 600;
    const measureCard = options.measureCard || ((entry, cardWidth) =>
      75 + Math.ceil((entry.title || '').length / Math.max(8, cardWidth / 12)) * 24);
    const measureHeader = options.measureHeader || (() => 115);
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
      const available = Math.max(1, height - measureHeader(section) - 32);
      for (let i = 0; i < section.entries.length;) {
        const remaining = section.entries.slice(i);
        const templates = i === 0
          ? [{ name: 'opener', columns: [1, 1, 1], rows: 1 }]
          : [{ name: 'mosaic', columns: [1, 1], rows: 2 },
            { name: 'lead', columns: [2, 1, 1], rows: 1 },
            ...(remaining.slice(0, 3).every(entry => !entry.has_image)
              ? [{ name: 'briefing', columns: [1], rows: 3 }] : [])];
        templates.push({ name: 'duo', columns: [1, 1], rows: 1 });
        if (available < 260 && width >= 500 && remaining[0].has_image) {
          templates.push({ name: 'compact', columns: [1], rows: 1 });
        }
        if (available < 260) templates.push({ name: 'briefing-single', columns: [1], rows: 1 });
        templates.push({ name: 'spotlight', columns: [1], rows: 1 });
        const fit = template => {
          const slots = template.columns.length * template.rows;
          if (remaining.length < slots) return false;
          const total = template.columns.reduce((sum, part) => sum + part, 0);
          const usable = width - (template.columns.length - 1) * 12;
          const cellHeight = (available - (template.rows - 1) * 12) / template.rows;
          return remaining.slice(0, slots).every((entry, index) => {
            const cellWidth = usable * template.columns[index % template.columns.length] / total;
            const minimum = measureCard(entry, template.name === 'compact' ? cellWidth * .65 : cellWidth, template.name) +
              (entry.has_image && template.name !== 'compact' && template.name !== 'briefing-single' ? 80 : 0);
            return cellWidth >= 180 && minimum <= cellHeight;
          });
        };
        const chosen = templates.find(fit) || templates[templates.length - 1];
        const count = Math.min(remaining.length, chosen.columns.length * chosen.rows);
        pages.push({ kind: 'section', section, entries: remaining.slice(0, count), offset: i, template: chosen.name });
        i += count;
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
