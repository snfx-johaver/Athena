(function (root) {
  'use strict';

  function create(viewport, initial, onChange) {
    const content = viewport.querySelector('[data-flow-content]');
    const progress = viewport.parentElement.querySelector('[data-flow-label]');
    const remaining = viewport.parentElement.querySelector('[data-flow-remaining]');
    const words = content.textContent.trim().split(/\s+/).filter(Boolean).length;
    const scrolling = viewport.dataset.mode === 'scroll';
    let index = 0, count = 1, frame = 0, saved = initial, lastAnchor = null, settleTimer = 0, scrollTimer = 0, ignoreScroll = false;
    function stepWidth() {
      return viewport.clientWidth + (parseFloat(root.getComputedStyle(content).columnGap) || 0);
    }
    function showProgress() {
      const fraction = scrolling ? scrollFraction() : index / count;
      progress.textContent = scrolling ? `${Math.round(fraction * 100)}% through available text` : `Page ${index + 1} of ${count}`;
      const minutes = Math.ceil(words * (1 - fraction) / 200);
      remaining.textContent = minutes ? `About ${minutes} min left in available text` : '';
    }
    function scrollFraction() {
      const maximum = viewport.scrollHeight - viewport.clientHeight;
      return maximum > 0 ? Math.max(0, Math.min(1, viewport.scrollTop / maximum)) : 0;
    }
    function textNodes(paragraph) {
      const result = [], walker = document.createTreeWalker(paragraph, root.NodeFilter.SHOW_TEXT);
      while (walker.nextNode()) result.push(walker.currentNode);
      return result;
    }
    function nodeAt(paragraph, offset) {
      const nodes = textNodes(paragraph);
      for (const node of nodes) {
        if (offset < node.length) return { node, offset };
        offset -= node.length;
      }
      const node = nodes[nodes.length - 1];
      return node ? { node, offset: node.length } : null;
    }

    function locate() {
      const bounds = viewport.getBoundingClientRect();
      const paragraphs = [...content.querySelectorAll('[data-paragraph]')];
      for (const paragraph of paragraphs) {
        let preceding = 0;
        for (const node of textNodes(paragraph)) {
          if (!node.length) continue;
          const range = document.createRange();
          let low = 0, high = node.length;
          while (low < high) {
            const middle = Math.floor((low + high) / 2);
            range.setStart(node, middle); range.setEnd(node, Math.min(middle + 1, node.length));
            const rect = range.getBoundingClientRect();
            if (scrolling ? rect.bottom < bounds.top : rect.right < bounds.left) low = middle + 1;
            else high = middle;
          }
          range.setStart(node, low); range.setEnd(node, Math.min(low + 1, node.length));
          const rect = range.getBoundingClientRect();
          if (rect.left < bounds.right && rect.right >= bounds.left && rect.top < bounds.bottom && rect.bottom >= bounds.top) {
            let offset = preceding + low;
            const text = paragraph.textContent;
            if (offset > 0 && /[\uDC00-\uDFFF]/.test(text[offset]) && /[\uD800-\uDBFF]/.test(text[offset - 1])) offset--;
            return { paragraph: paragraph.dataset.paragraph, offset };
          }
          preceding += node.length;
        }
      }
      return null;
    }

    function measure() {
      const width = viewport.clientWidth;
      if (!width) return;
      const step = stepWidth();
      count = scrolling ? 1 : Math.max(1, Math.ceil((viewport.scrollWidth + step - width - 1) / step));
      ignoreScroll = true;
      if (saved?.paragraph != null) {
        const paragraph = [...content.querySelectorAll('[data-paragraph]')].find(item => item.dataset.paragraph === saved.paragraph);
        const point = paragraph && nodeAt(paragraph, saved.offset || 0);
        if (point) {
          const range = document.createRange(), { node, offset } = point;
          range.setStart(node, offset); range.setEnd(node, Math.min(offset + 1, node.length));
          const bounds = viewport.getBoundingClientRect();
          const rect = range.getBoundingClientRect();
          if (scrolling) viewport.scrollTop += (rect.top - bounds.top) * viewport.clientHeight / bounds.height;
          else {
            const left = (rect.left - bounds.left) * width / bounds.width + viewport.scrollLeft;
            const maximum = viewport.scrollWidth - width;
            index = maximum > 0 && left >= maximum - 2 ? count - 1 : Math.floor(Math.max(0, left + 2) / step);
          }
        }
      } else if (typeof saved?.fraction === 'number') {
        if (scrolling) viewport.scrollTop = saved.fraction * (viewport.scrollHeight - viewport.clientHeight);
        else index = Math.floor(saved.fraction * count);
      }
      index = Math.max(0, Math.min(index, count - 1));
      if (!scrolling) viewport.scrollLeft = index * step;
      showProgress();
      saved = null;
      lastAnchor = locate();
      root.requestAnimationFrame(() => { ignoreScroll = false; });
    }
    function reflow() {
      cancelPreview();
      saved = lastAnchor || saved;
      root.cancelAnimationFrame(frame);
      frame = root.requestAnimationFrame(measure);
    }
    function cancelPreview() {
      root.clearTimeout(settleTimer);
      settleTimer = 0;
      content.style.transition = '';
      content.style.transform = '';
    }
    function turn(direction) {
      if (scrolling) {
        const previous = viewport.scrollTop;
        viewport.scrollTop += direction * viewport.clientHeight;
        return viewport.scrollTop !== previous;
      }
      const next = Math.max(0, Math.min(count - 1, index + direction));
      if (next === index) return false;
      index = next;
      viewport.scrollLeft = index * stepWidth();
      showProgress();
      lastAnchor = locate();
      onChange({ anchor: lastAnchor, fraction: count <= 1 ? 1 : index / (count - 1) });
      return true;
    }
    const observer = new root.ResizeObserver(reflow);
    observer.observe(viewport);
    function onScroll() {
      if (!scrolling || ignoreScroll) return;
      lastAnchor = locate();
      showProgress();
      root.clearTimeout(scrollTimer);
      scrollTimer = root.setTimeout(() => {
        scrollTimer = 0;
        onChange({ anchor: lastAnchor, fraction: scrollFraction() });
      }, 200);
    }
    viewport.addEventListener('scroll', onScroll, { passive: true });
    frame = root.requestAnimationFrame(measure);
    return {
      turn,
      preview(dx) {
        if (scrolling) return;
        const bounds = viewport.getBoundingClientRect();
        if (!bounds.width) return;
        const direction = dx < 0 ? 1 : -1;
        const valid = index + direction >= 0 && index + direction < count;
        content.style.transition = '';
        content.style.transform = `translateX(${dx * viewport.clientWidth / bounds.width * (valid ? 1 : .2)}px)`;
      },
      settle(dx, commit, animate) {
        if (scrolling) { if (commit) turn(dx < 0 ? 1 : -1); return; }
        const direction = dx < 0 ? 1 : -1;
        const valid = index + direction >= 0 && index + direction < count;
        commit = commit && valid;
        if (!animate) {
          cancelPreview();
          if (commit) turn(direction);
          return;
        }
        content.style.transition = 'transform 220ms ease';
        content.style.transform = `translateX(${commit ? -direction * stepWidth() : 0}px)`;
        settleTimer = root.setTimeout(() => {
          cancelPreview();
          if (commit) turn(direction);
        }, 220);
      },
      progress() { return scrolling ? scrollFraction() : count <= 1 ? 1 : index / (count - 1); },
      atEnd() { return scrolling ? scrollFraction() >= 0.999 : index === count - 1; },
      anchor() { return lastAnchor || locate(); },
      cancelPreview,
      reflow,
      destroy() {
        const anchor = lastAnchor || locate();
        cancelPreview();
        if (scrollTimer) { root.clearTimeout(scrollTimer); onChange({ anchor, fraction: scrollFraction() }); }
        viewport.removeEventListener('scroll', onScroll);
        observer.disconnect();
        root.cancelAnimationFrame(frame);
        return anchor;
      },
    };
  }
  root.SNFXReaderFlow = { create };
})(window);
