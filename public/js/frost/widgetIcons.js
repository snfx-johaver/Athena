const paths = {
  todo: 'M9 5H5v16h14V5h-4M9 3h6v4H9ZM8 12l1 1 2-2M13 12h3M8 17l1 1 2-2M13 17h3',
  plus: 'M12 5v14M5 12h14',
  refresh: 'M20 5v6h-6M4 19v-6h6M6 7a7 7 0 0 1 12-1l2 5M18 17a7 7 0 0 1-12 1l-2-5',
  circle: 'M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0',
  check: 'M20 6 9 17l-5-5',
  edit: 'm16 3 5 5-12 12-6 1 1-6ZM13 6l5 5',
  star: 'm12 3 2.8 5.7 6.2.9-4.5 4.4 1.1 6.2-5.6-3-5.6 3 1.1-6.2L3 9.6l6.2-.9Z',
  down: 'm6 9 6 6 6-6',
  close: 'm6 6 12 12M18 6 6 18',
  save: 'M5 3h12l4 4v14H3V3ZM7 3v6h10V3M7 21v-8h10v8',
  trash: 'M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7M14 10v7',
  camera: 'M3 6h18v14H3ZM7 6l2-3h6l2 3M16 13a4 4 0 1 1-8 0 4 4 0 0 1 8 0',
  grid: 'M3 3h7v7H3ZM14 3h7v7h-7ZM3 14h7v7H3ZM14 14h7v7h-7Z',
  eye: 'M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12ZM15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0',
  hidden: 'm3 3 18 18M10 5a12 12 0 0 1 2 0c6 0 10 7 10 7a21 21 0 0 1-3 4M6 6a24 24 0 0 0-4 6s4 7 10 7a12 12 0 0 0 5-1M10 10a3 3 0 0 0 4 4',
  expand: 'M8 3H3v5M16 3h5v5M3 16v5h5M21 16v5h-5',
  previous: 'm15 6-6 6 6 6',
  next: 'm9 6 6 6-6 6',
  connect: 'M10 13a5 5 0 0 0 7 0l4-4a5 5 0 0 0-7-7l-2 2M14 11a5 5 0 0 0-7 0l-4 4a5 5 0 0 0 7 7l2-2',
};
export function widgetIcon(name, doc = document) {
  const svg = doc.createElementNS('http://www.w3.org/2000/svg', 'svg');
  for (const [key, value] of Object.entries({ viewBox: '0 0 24 24', 'aria-hidden': 'true', focusable: 'false',
    fill: 'none', stroke: 'currentColor', 'stroke-width': '1.8', 'stroke-linecap': 'round', 'stroke-linejoin': 'round' })) {
    svg.setAttribute(key, value);
  }
  const path = doc.createElementNS('http://www.w3.org/2000/svg', 'path');
  path.setAttribute('d', paths[name] || paths.circle);
  svg.appendChild(path);
  return svg;
}
export function widgetIconButton(label, name, handler, doc = document) {
  const button = doc.createElement('button');
  button.type = 'button';
  button.className = 'frost-native-icon-button';
  button.title = label;
  button.setAttribute('aria-label', label);
  button.appendChild(widgetIcon(name, doc));
  button.addEventListener('click', handler);
  return button;
}
