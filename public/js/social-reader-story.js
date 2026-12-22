(function (root) {
  'use strict';
  const colors = ['yellow', 'green', 'blue', 'pink', 'purple', 'orange'];
  function clear() {
    if (!root.CSS?.highlights) return;
    for (const color of colors) root.CSS.highlights.delete('reader-story-' + color);
  }
  function point(element, offset) {
    const walker = document.createTreeWalker(element, root.NodeFilter.SHOW_TEXT);
    let node;
    while ((node = walker.nextNode())) {
      if (offset <= node.length) return { node, offset };
      offset -= node.length;
    }
    return null;
  }
  function show(container, content, annotations) {
    clear();
    if (!root.CSS?.highlights || !root.Highlight || !content) return;
    const groups = new Map(colors.map(color => [color, []]));
    for (const note of annotations) {
      const anchor = note.anchor;
      if (note.anchor_stale || !anchor || anchor.content_revision !== content.revision || !groups.has(note.color)) continue;
      const paragraph = content.paragraphs.find(item => item.id === anchor.paragraph_id);
      const element = [...container.querySelectorAll('[data-paragraph]')].find(item => item.dataset.paragraph === anchor.paragraph_id);
      if (!paragraph || !element || element.textContent !== paragraph.text || !Number.isInteger(anchor.start)
          || !Number.isInteger(anchor.end) || anchor.start < 0 || anchor.end <= anchor.start
          || anchor.end > paragraph.text.length || paragraph.text.slice(anchor.start, anchor.end) !== note.quote) continue;
      const start = point(element, anchor.start), end = point(element, anchor.end);
      if (!start || !end) continue;
      const range = document.createRange();
      range.setStart(start.node, start.offset);
      range.setEnd(end.node, end.offset);
      groups.get(note.color).push(range);
    }
    for (const [color, ranges] of groups) if (ranges.length) {
      root.CSS.highlights.set('reader-story-' + color, new root.Highlight(...ranges));
    }
  }
  root.SNFXReaderStory = { show, clear };
})(window);
