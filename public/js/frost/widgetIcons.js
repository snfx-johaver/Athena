const paths = {
  mic: 'M9 5a3 3 0 0 1 6 0v7a3 3 0 0 1-6 0ZM5 10v2a7 7 0 0 0 14 0v-2M12 19v3M8 22h8',
  keyboard: 'M2 5h20v14H2ZM6 9h.01M10 9h.01M14 9h.01M18 9h.01M6 12h.01M10 12h.01M14 12h.01M18 12h.01M7 16h10',
  compass: 'M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0ZM16 8l-3 5-5 3 3-5Z',
  globe: 'M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0M2 12h20M12 2c5 5 5 15 0 20-5-5-5-15 0-20',
  snowflake: 'M12 2v20M3.3 7l17.4 10M3.3 17 20.7 7M9 4l3 3 3-3M9 20l3-3 3 3M3 10l4-1-1-4M18 19l-1-4 4-1M3 14l4 1-1 4M18 5l-1 4 4 1',
  briefcase: 'M3 7h18v14H3ZM8 7V3h8v4M3 12c6 4 12 4 18 0M10 12h4v4h-4Z',
  hourglass: 'M5 2h14M5 22h14M7 2v5l10 10v5M17 2v5L7 17v5',
  copy: 'M9 8h12v14H9ZM15 8V2H3v14h6',
  grounded: 'M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0M16 12a4 4 0 1 1-8 0 4 4 0 0 1 8 0',
  foreground: 'M3 12h17M14 6l6 6-6 6M3 7h4M3 17h4',
  pulse: 'M2 12h5l3-8 4 16 3-8h5',
  attention: 'm12 3 10 18H2ZM12 9v5M12 18h.01',
  minus: 'M5 12h14',
  tool: 'M14 6a5 5 0 0 0-6 6L2 18l4 4 6-6a5 5 0 0 0 6-6l-4 4-4-4Z',
  pause: 'M8 5v14M16 5v14',
  play: 'm8 5 11 7-11 7Z',
  lock: 'M5 10h14v11H5ZM8 10V7a4 4 0 0 1 8 0v3M12 14v3',
  'mdi:lock': 'M5 10h14v11H5ZM8 10V7a4 4 0 0 1 8 0v3M12 14v3',
  'mdi:lock-open-variant': 'M5 10h14v11H5ZM8 10V7a4 4 0 0 1 8 0M12 14v3',
  'mdi:shield-home': 'M12 2 4 5v6c0 5 3 8 8 11 5-3 8-6 8-11V5ZM8 13l4-3 4 3M9 12v4h6v-4',
  'mdi:shield-lock': 'M12 2 4 5v6c0 5 3 8 8 11 5-3 8-6 8-11V5ZM9 12h6v5H9ZM10 12v-2a2 2 0 0 1 4 0v2',
  'mdi:shield-moon': 'M12 2 4 5v6c0 5 3 8 8 11 5-3 8-6 8-11V5ZM14 8a4 4 0 1 0 3 6 4 4 0 0 1-3-6Z',
  'mdi:shield-airplane': 'M12 2 4 5v6c0 5 3 8 8 11 5-3 8-6 8-11V5ZM12 7v10M8 13l4-2 4 2M10 17l2-1 2 1',
  'mdi:shield-off': 'M12 2 4 5v6c0 5 3 8 8 11 5-3 8-6 8-11V5ZM3 3l18 18',
  charge: 'M8 3v5M16 3v5M6 8h12v4a6 6 0 0 1-12 0ZM12 18v4',
  power: 'm13 2-9 12h7l-1 8 10-13h-7Z',
  info: 'M12 11v6M12 7h.01M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0',
  fox: 'm3 3 4 3h10l4-3-2 13-7 6-7-6ZM7 11l2 2M17 11l-2 2M10 17h4l-2 2Z',
  cpu: 'M6 6h12v12H6ZM9 9h6v6H9ZM9 2v4M15 2v4M9 18v4M15 18v4M2 9h4M2 15h4M18 9h4M18 15h4',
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
  moon: 'M20.5 14.5A8.5 8.5 0 0 1 9.5 3.5a8.6 8.6 0 1 0 11 11Z',
  sun: 'M12 3v2M12 19v2M3 12h2M19 12h2M5.64 5.64l1.42 1.42m9.88 9.88 1.42 1.42m0-12.72-1.42 1.42m-9.88 9.88-1.42 1.42M16 12a4 4 0 1 1-8 0 4 4 0 0 1 8 0Z',
  auto: 'M12 3a9 9 0 1 0 9 9 9 9 0 0 0-9-9Zm0 0v9l6 6',
  grip: 'M7 5a1 1 0 1 1-2 0 1 1 0 0 1 2 0Zm7 0a1 1 0 1 1-2 0 1 1 0 0 1 2 0ZM7 12a1 1 0 1 1-2 0 1 1 0 0 1 2 0Zm7 0a1 1 0 1 1-2 0 1 1 0 0 1 2 0ZM7 19a1 1 0 1 1-2 0 1 1 0 0 1 2 0Zm7 0a1 1 0 1 1-2 0 1 1 0 0 1 2 0Z',
  previous: 'm15 6-6 6 6 6',
  next: 'm9 6 6 6-6 6',
  connect: 'M10 13a5 5 0 0 0 7 0l4-4a5 5 0 0 0-7-7l-2 2M14 11a5 5 0 0 0-7 0l-4 4a5 5 0 0 0 7 7l2-2',
  contacts: 'M16 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0M4 21v-2a8 8 0 0 1 16 0v2',
  mail: 'M3 5h18v14H3Zm0 0 9 7 9-7',
  phone: 'M5 3h4l2 5-3 2a14 14 0 0 0 6 6l2-3 5 2v4a2 2 0 0 1-2 2A18 18 0 0 1 3 5a2 2 0 0 1 2-2Z',
  message: 'M21 11a9 9 0 0 1-9 9H3l2-5a9 9 0 1 1 16-4ZM8 10h8M8 14h5',
  cloud: 'M6 19h12a4 4 0 0 0 1-8 7 7 0 0 0-13-2 5 5 0 0 0 0 10Z',
  map: 'm3 5 6-2 6 2 6-2v16l-6 2-6-2-6 2ZM9 3v16M15 5v16',
  route: 'M6 8a3 3 0 1 1 0-6 3 3 0 0 1 0 6M18 22a3 3 0 1 1 0-6 3 3 0 0 1 0 6M9 5h6a4 4 0 0 1 0 8H9a4 4 0 0 0 0 8h6',
  search: 'M17 10a7 7 0 1 1-14 0 7 7 0 0 1 14 0m-2 5 6 6',
  location: 'M18 12a6 6 0 1 1-12 0 6 6 0 0 1 12 0M12 2v4M12 18v4M2 12h4M18 12h4',
  pin: 'M19 9c0 5-7 12-7 12S5 14 5 9a7 7 0 0 1 14 0ZM15 9a3 3 0 1 1-6 0 3 3 0 0 1 6 0',
  compare: 'M4 7h16m-4-4 4 4-4 4M20 17H4m4-4-4 4 4 4',
  toll: 'M20 12a8 8 0 1 1-16 0 8 8 0 0 1 16 0M12 6v12M15 9h-5a2 2 0 0 0 0 4h4a2 2 0 0 1 0 4H9M3 3l18 18',
  weather: 'M8 9a4 4 0 1 1 7-4M11 1v2M3 5l2 1M19 3l-2 2M7 20h11a4 4 0 0 0 0-8 6 6 0 0 0-11 1 3.5 3.5 0 0 0 0 7Z',
  home: 'm3 11 9-8 9 8M5 9v12h14V9M9 21v-8h6v8',
  driving: 'm5 9 2-5h10l2 5M4 9h16v10H4ZM7 13h1M16 13h1M6 19v2M18 19v2',
  transit: 'M5 3h14v14H5ZM5 10h14M8 14h1M15 14h1M8 17l-3 5M16 17l3 5M7 20h10',
  walking: 'M15 5a2 2 0 1 1-4 0 2 2 0 0 1 4 0M7 11l4-3 3 3 4 1M11 8l-1 7-4 6M10 15l5 1 2 5',
  cycling: 'M9 17a4 4 0 1 1-8 0 4 4 0 0 1 8 0M23 17a4 4 0 1 1-8 0 4 4 0 0 1 8 0M5 17l4-8 5 8H5l8-8h4l2 8M8 6h4M15 4h3l2 4',
  prepare: 'm4 12 2-5h10l2 5M3 12h16v8H3ZM6 16h1M15 16h1M5 20v2M17 20v2M19 2v6M16 5h6',
  monitor: 'M3 3h18v14H3ZM9 21h6M12 17v4M6 12l4-5 4 4 4-6',
  navigation: 'm12 3 8 18-8-4-8 4Z',
  clock: 'M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0M12 6v6l4 2',
  calendar: 'M4 5h16v16H4ZM8 3v4M16 3v4M4 10h16M8 14h2M14 14h2',
  leaf: 'M20 3c0 12-5 18-11 18a6 6 0 0 1-6-6C3 8 10 3 20 3ZM5 19 16 8',
  sparkles: 'm12 3 2 6 6 3-6 2-2 7-2-7-6-2 6-3ZM20 2v4M18 4h4',
};
export function widgetIcon(name, doc = document) {
  const svg = doc.createElementNS('http://www.w3.org/2000/svg', 'svg');
  for (const [key, value] of Object.entries({ viewBox: '0 0 24 24', 'aria-hidden': 'true', focusable: 'false',
    fill: 'none', stroke: 'currentColor', 'stroke-width': '1.8', 'stroke-linecap': 'round', 'stroke-linejoin': 'round' })) {
    svg.setAttribute(key, value);
  }
  const path = doc.createElementNS('http://www.w3.org/2000/svg', 'path');
  path.setAttribute('d', Object.hasOwn(paths, name) ? paths[name] : paths.circle);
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
