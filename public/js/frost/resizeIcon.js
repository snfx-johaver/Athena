export function resizeIcon(icon) {
  const svg = icon('expand');
  svg.children[0].setAttribute('d', 'M4 20 20 4 M13 4h7v7 M4 13v7h7');
  return svg;
}
