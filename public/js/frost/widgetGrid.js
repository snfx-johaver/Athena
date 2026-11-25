export function packWidgetColumns(items, count, gap = 12) {
  const queues = Array.from({ length: count }, () => []);
  for (const item of items) {
    const span = item.span === 'full' ? count : Math.min(item.span, count);
    const column = Math.min(item.column, count - span);
    queues[column].push({ ...item, column, span });
  }
  const bottoms = Array(count).fill(0);
  const placed = [];
  while (queues.some(queue => queue.length)) {
    const candidates = queues.flatMap(queue => queue.length ? [{
      item: queue[0],
      top: Math.max(...bottoms.slice(queue[0].column, queue[0].column + queue[0].span)),
    }] : []);
    candidates.sort((a, b) => a.top - b.top || b.item.span - a.item.span || a.item.column - b.item.column);
    const { item, top } = candidates[0];
    queues[item.column].shift();
    placed.push({ ...item, top });
    for (let column = item.column; column < item.column + item.span; column++) {
      bottoms[column] = top + item.height + gap;
    }
  }
  return placed;
}

export function createWidgetGrid() {
  const rails = new Map();
  const observed = new WeakSet();
  let frame = null;
  function schedule() {
    if (frame !== null) return;
    frame = requestAnimationFrame(() => {
      frame = null;
      for (const [rail, { count, items }] of rails) {
        if (!rail.classList.contains('is-spanning')) continue;
        const measured = items.map(item => ({ ...item, height: Math.ceil(item.panel.offsetHeight) }));
        for (const item of packWidgetColumns(measured, count)) {
          item.panel.style.gridRow = `${item.top + 1} / span ${Math.max(1, item.height)}`;
        }
      }
    });
  }
  const observer = new ResizeObserver(schedule);
  return {
    layout(rail, count, placements) {
      const items = placements.map(item => ({
        ...item,
        span: item.span === 'full' ? count : Math.min(item.span, count),
        column: Math.min(item.column, count - (item.span === 'full' ? count : Math.min(item.span, count))),
      }));
      const spanning = items.some(item => item.span > 1);
      rail.classList.toggle('is-spanning', spanning);
      rail.style.setProperty('--frost-grid-columns', String(count));
      rails.set(rail, { count, items });
      for (const item of items) {
        item.panel.style.gridColumn = spanning ? `${item.column + 1} / span ${item.span}` : '';
        if (!spanning) item.panel.style.gridRow = '';
        if (!observed.has(item.panel)) { observer.observe(item.panel); observed.add(item.panel); }
      }
      schedule();
    },
    destroy() {
      if (frame !== null) cancelAnimationFrame(frame);
      observer.disconnect();
      rails.clear();
    },
  };
}
