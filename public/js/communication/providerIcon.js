export function providerIcon(provider, doc = document) {
  const svg = doc.createElementNS('http://www.w3.org/2000/svg', 'svg');
  for (const [key, value] of Object.entries({ viewBox: '0 0 24 24', 'aria-hidden': 'true', focusable: 'false' })) svg.setAttribute(key, value);
  const add = (tag, attributes) => {
    const item = doc.createElementNS('http://www.w3.org/2000/svg', tag);
    for (const [key, value] of Object.entries(attributes)) item.setAttribute(key, value);
    svg.append(item);
  };
  if (provider === 'microsoft') {
    ['#f25022', '#7fba00', '#00a4ef', '#ffb900'].forEach((fill, index) =>
      add('rect', { x: index % 2 ? 12.5 : 1, y: index > 1 ? 12.5 : 1, width: 10.5, height: 10.5, fill }));
  } else if (provider === 'google') {
    add('path', { fill: '#4285f4', d: 'M22.56 12.25c0-.73-.06-1.42-.19-2.09H12v3.96h5.92a5.06 5.06 0 0 1-2.2 3.32v2.76h3.56c2.08-1.92 3.28-4.74 3.28-7.95Z' });
    add('path', { fill: '#34a853', d: 'M12 23c2.97 0 5.46-.98 7.28-2.8l-3.56-2.76c-.98.66-2.24 1.06-3.72 1.06-2.87 0-5.3-1.94-6.17-4.54H2.15v2.85A11 11 0 0 0 12 23Z' });
    add('path', { fill: '#fbbc05', d: 'M5.83 13.96A6.6 6.6 0 0 1 5.48 12c0-.68.12-1.34.35-1.96V7.19H2.15A11 11 0 0 0 1 12c0 1.77.42 3.44 1.15 4.81Z' });
    add('path', { fill: '#ea4335', d: 'M12 5.5c1.62 0 3.07.56 4.21 1.65l3.16-3.16C17.46 2.21 14.97 1 12 1a11 11 0 0 0-9.85 6.19l3.68 2.85C6.7 7.44 9.13 5.5 12 5.5Z' });
  } else if (provider === 'apple') {
    add('path', { fill: 'currentColor', d: 'M17.05 12.54c.02 3.01 2.64 4.02 2.67 4.03-.02.07-.42 1.43-1.38 2.84-.83 1.22-1.69 2.43-3.05 2.46-1.34.03-1.77-.8-3.3-.8-1.52 0-2 .78-3.27.83-1.31.05-2.3-1.32-3.14-2.53-1.7-2.47-3-6.98-1.25-10.02a4.87 4.87 0 0 1 4.12-2.5c1.29-.02 2.51.88 3.3.88.8 0 2.29-1.09 3.85-.93.65.03 2.47.26 3.63 1.96-.09.06-2.17 1.27-2.18 3.78ZM14.54 5.16c.69-.84 1.15-2.01 1.02-3.16-.99.04-2.19.66-2.9 1.5-.64.75-1.2 1.96-1.05 3.09 1.11.09 2.24-.57 2.93-1.43Z' });
  } else {
    add('circle', { cx: 12, cy: 12, r: 9, fill: 'none', stroke: 'currentColor' });
  }
  return svg;
}
