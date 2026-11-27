export function resizeIcon(icon) {
  const svg = icon('expand');
  svg.children[0].setAttribute('d', 'M4 4 20 20 M4 11V4h7 M13 20h7v-7');
  return svg;
}
