(function (root) {
  'use strict';

  function create(viewport, initial, onChange) {
    const content = viewport.querySelector('[data-flow-content]');
    const progress = viewport.parentElement.querySelector('[data-flow-label]');
    const remaining = viewport.parentElement.querySelector('[data-flow-remaining]');
    const words = content.textContent.trim().split(/\s+/).filter(Boolean).length;
    let index = 0, count = 1, frame = 0, saved = initial, lastAnchor = null;
    function stepWidth() {
      return viewport.clientWidth + (parseFloat(root.getComputedStyle(content).columnGap) || 0);
    }
    function showProgress() {
      progress.textContent = `Page ${index + 1} of ${count}`;
      const minutes = Math.ceil(words * (count - index) / count / 200);
      remaining.textContent = minutes ? `About ${minutes} min left in available text` : '';
    }

    function locate() {
      const bounds = viewport.getBoundingClientRect();
      const paragraphs = [...content.querySelectorAll('[data-paragraph]')];
      for (const paragraph of paragraphs) {
        const node = paragraph.firstChild;
        if (!node || node.nodeType !== 3 || !node.length) continue;
        const range = document.createRange();
        let low = 0, high = node.length;
        while (low < high) {
          const middle = Math.floor((low + high) / 2);
          range.setStart(node, middle); range.setEnd(node, Math.min(middle + 1, node.length));
          const rect = range.getBoundingClientRect();
          if (rect.right < bounds.left) low = middle + 1;
          else high = middle;
        }
        range.setStart(node, low); range.setEnd(node, Math.min(low + 1, node.length));
        const rect = range.getBoundingClientRect();
        if (rect.left < bounds.right && rect.right >= bounds.left) {
          if (low > 0 && /[\uDC00-\uDFFF]/.test(node.data[low]) && /[\uD800-\uDBFF]/.test(node.data[low - 1])) low--;
          return { paragraph: paragraph.dataset.paragraph, offset: low };
        }
      }
      return null;
    }

    function measure() {
      const width = viewport.clientWidth;
      if (!width) return;
      const step = stepWidth();
      count = Math.max(1, Math.ceil((viewport.scrollWidth + step - width - 1) / step));
      if (saved?.paragraph != null) {
        const paragraph = [...content.querySelectorAll('[data-paragraph]')].find(item => item.dataset.paragraph === saved.paragraph);
        const node = paragraph?.firstChild;
        if (node?.nodeType === 3) {
          const range = document.createRange(), offset = Math.min(saved.offset || 0, node.length);
          range.setStart(node, offset); range.setEnd(node, Math.min(offset + 1, node.length));
          const bounds = viewport.getBoundingClientRect();
          const left = (range.getBoundingClientRect().left - bounds.left) * width / bounds.width + viewport.scrollLeft;
          index = Math.floor(Math.max(0, left + 1) / step);
        }
      } else if (typeof saved?.fraction === 'number') index = Math.floor(saved.fraction * count);
      index = Math.max(0, Math.min(index, count - 1));
      viewport.scrollLeft = index * step;
      showProgress();
      saved = null;
      lastAnchor = locate();
    }
    function reflow() {
      saved = lastAnchor || saved;
      root.cancelAnimationFrame(frame);
      frame = root.requestAnimationFrame(measure);
    }
    const observer = new root.ResizeObserver(reflow);
    observer.observe(viewport);
    frame = root.requestAnimationFrame(measure);
    return {
      turn(direction) {
        const next = Math.max(0, Math.min(count - 1, index + direction));
        if (next === index) return false;
        index = next;
        viewport.scrollLeft = index * stepWidth();
        showProgress();
        lastAnchor = locate();
        onChange({ anchor: lastAnchor, fraction: count <= 1 ? 1 : index / (count - 1) });
        return true;
      },
      reflow,
      destroy() {
        const anchor = lastAnchor || locate();
        observer.disconnect();
        root.cancelAnimationFrame(frame);
        return anchor;
      },
    };
  }
  root.SNFXReaderFlow = { create };
})(window);
