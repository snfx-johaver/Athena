'use strict';

const { CATALOG } = require('./widgetCatalog');

const targets = new Map();
function addTarget(name, widget) {
  const key = name.toLowerCase().replace(/[-_]+/g, ' ').replace(/\s+/g, ' ').trim();
  const matches = targets.get(key) || new Map();
  matches.set(widget.id, widget);
  targets.set(key, matches);
}
for (const widget of CATALOG) {
  addTarget(widget.id, widget);
  addTarget(widget.title, widget);
}
for (const [alias, id] of [
  ['weer', 'weather'], ['agenda', 'calendar'], ['kalender', 'calendar'],
  ['todo', 'microsoft-todo'], ['to do', 'microsoft-todo'], ['tasks', 'microsoft-todo'],
  ['taken', 'microsoft-todo'], ['takenlijst', 'microsoft-todo'],
  ['lampen', 'lights'], ['lichten', 'lights'],
]) addTarget(alias, CATALOG.find(widget => widget.id === id));

function widgetOpenIntent(normalized) {
  const command = /^(?:show|open|toon)\s+(?:me\s+)?(.+)$/.exec(normalized)
    || /^laat\s+(.+)\s+zien$/.exec(normalized);
  if (!command) return null;
  const target = command[1].replace(/^(?:the|my|het|de|mijn)\s+/, '');
  const explicitWidget = /\s+widget$/.test(target);
  const name = target.replace(/\s+widget$/, '').replace(/[-_]+/g, ' ').replace(/\s+/g, ' ').trim();
  const matches = targets.get(name);
  if (!matches) return explicitWidget ? { kind: 'unknown' } : null;
  if (matches.size !== 1) return { kind: 'ambiguous' };
  const widget = matches.values().next().value;
  return { kind: 'matched', widgetId: widget.id, title: widget.title };
}

module.exports = { widgetOpenIntent };
