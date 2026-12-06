'use strict';

const MAX_FORGE_OBJECTIVE = 8000;
const MAX_FORGE_DRAFT = 4000;
const FORGE_DRAFT_APPROVAL = 'forge-draft';
const SECTIONS = ['goal', 'acceptance checks', 'out of scope', 'repo', 'label'];

function isCompleteForgeDraft(value, repository, label) {
  if (typeof value !== 'string' || value.length > MAX_FORGE_DRAFT
      || !String(repository || '').trim() || !String(label || '').trim()) return false;
  const lines = value.replace(/\r\n?/g, '\n').trim().split('\n');
  if (!/^#\s+\S/.test(lines[0] || '')) return false;
  const content = {};
  let section = '';
  let next = 0;
  for (const line of lines.slice(1)) {
    const heading = line.match(/^##\s+(.+?)\s*$/);
    if (heading && SECTIONS.includes(heading[1].toLowerCase())) {
      section = heading[1].toLowerCase();
      if (section !== SECTIONS[next++]) return false;
      content[section] = [];
    } else if (section) {
      content[section].push(line);
    }
  }
  if (next !== SECTIONS.length) return false;
  const text = key => content[key].join('\n').trim();
  const plain = key => text(key).replace(/^`|`$/g, '').trim().toLowerCase();
  return Boolean(text('goal') && text('out of scope')
    && /^\s*[-*]\s+\S/m.test(text('acceptance checks'))
    && plain('repo') === String(repository || '').trim().toLowerCase()
    && plain('label') === String(label || '').trim().toLowerCase());
}

module.exports = { MAX_FORGE_OBJECTIVE, MAX_FORGE_DRAFT, FORGE_DRAFT_APPROVAL, isCompleteForgeDraft };
